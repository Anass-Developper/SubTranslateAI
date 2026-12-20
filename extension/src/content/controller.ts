import type { ServerErrorKind } from '../client/server-client';
import { createSubtitleAdapter } from '../adapters/factory';
import type { SubtitleAdapter } from '../adapters/types';
import { ServerClient, ServerClientError } from '../client/server-client';
import { isPlatformEnabled } from '../config';
import { SubtitlePipeline } from '../core/subtitle-pipeline';
import { normalizeDetectedText } from '../core/text';
import { loadSettings, subscribeToSettings, updateSettings } from '../storage';
import { TIMED_TEXT_BRIDGE_SOURCE, TIMED_TEXT_CONTENT_SOURCE } from '../tracks/track-capture';
import type {
  ContentMessage,
  DiagnosticReport,
  ExtensionSettings,
  LiveEvent,
  PageState,
  SubtitleSnapshot,
  TranslatedLine,
} from '../types';
import type { Cue } from '../tracks/types';
import { SubtitleOverlay } from '../ui/overlay';
import { CaptionsHint } from './captions-hint';
import { InitialWarmupPause } from './initial-warmup-pause';
import { LineHistory, readShortcut, seekTarget } from './learning';
import { NativeSubtitleHider } from './native-subtitle-hider';
import { SpaNavigationWatcher } from './navigation';
import { pageAddress } from './page-address';
import { SubtitlePreloadCoordinator, selectPlaybackVideo } from './subtitle-preload-coordinator';

const EMPTY: SubtitleSnapshot = { text: '', selector: null, candidates: [], capturedAt: 0 };
/** Délai habituel entre le début d'une phrase et sa première transcription. */
const LIVE_LAG_MS = 1_200;
const FOLLOW_MS = 250;
/** Le lecteur redemande parfois la piste : on ne conclut qu'après ce délai. */
const EMPTY_TRACK_MS = 3_000;
const EMPTY_NOTICE_MS = 9_000;
/** Un silence plus long que cela veut sans doute dire que les sous-titres sont coupés. */
const READING_MS = 60_000;

interface Displayed {
  text: string;
  startMs: number;
  line: Pick<TranslatedLine, 'source' | 'lines'>;
}

export class ContentController {
  private readonly client = new ServerClient();
  private readonly overlay = new SubtitleOverlay();
  private readonly hider = new NativeSubtitleHider();
  private readonly history = new LineHistory();
  private readonly warmupPause = new InitialWarmupPause(() => selectPlaybackVideo(document));
  private readonly navigation = new SpaNavigationWatcher(() => this.handleNavigation());
  private adapter: SubtitleAdapter = createSubtitleAdapter();
  private adapterStarted = false;
  private snapshot: SubtitleSnapshot = EMPTY;
  private displayed: Displayed | null = null;
  private live = false;
  /** La piste complète pilote l'affichage : le texte lu dans la page ne sert plus qu'à la reconnaître. */
  private timeline = false;
  private emptyTimer: ReturnType<typeof setTimeout> | null = null;
  private emptyExplained = false;
  private captionAt = 0;
  private readonly captionsHint = new CaptionsHint(() => {
    if (!this.emptyExplained) this.overlay.notify('captionsHint', EMPTY_NOTICE_MS);
  });
  private liveStartMs: number | null = null;
  private serverReachable: boolean | null = null;
  private lastError: string | null = null;

  private constructor(
    private settings: ExtensionSettings,
    private readonly pipeline = new SubtitlePipeline(settings, {
      onPending: (text) => {
        this.lastError = null;
        this.overlay.showPendingSource(text);
        this.warmupPause.schedule(this.settings.pauseOnInitialWarmup);
      },
      onTranslation: (line) => this.show(line),
      onEmpty: () => {
        this.lastError = null;
        this.displayed = null;
        this.overlay.clearText();
        this.overlay.setStatus(null);
        void this.warmupPause.complete();
        this.refreshDiagnostics();
      },
      onError: (kind) => this.showError(kind),
      onServerState: (reachable) => {
        this.serverReachable = reachable;
        if (reachable && this.lastError === 'offline') {
          this.lastError = null;
          this.overlay.setStatus(null);
        }
        this.refreshDiagnostics();
      },
    }),
    private readonly preload = new SubtitlePreloadCoordinator(settings, {
      onCue: (cue, line) => this.onCue(cue, line),
      onError: (kind) => this.showError(kind),
      onStatusChange: () => this.refreshDiagnostics(),
    }),
  ) {}

  static async create(): Promise<ContentController> {
    const controller = new ContentController(await loadSettings());
    controller.start();
    return controller;
  }

  private start(): void {
    this.overlay.mount();
    this.preload.start(this.adapter.platform);
    subscribeToSettings((settings) => this.applySettings(settings));
    this.navigation.start();
    chrome.runtime.onMessage.addListener(this.onMessage);
    const follow = (): void => {
      if (this.isEnabled())
        this.overlay.follow(selectPlaybackVideo(document)?.getBoundingClientRect() ?? null);
    };
    setInterval(() => {
      follow();
      if (!this.isEnabled() || this.live) return;
      const video = selectPlaybackVideo(document);
      this.captionsHint.tick(this.adapter.platform, video, this.isReading(), FOLLOW_MS);
    }, FOLLOW_MS);
    window.addEventListener('scroll', follow, { passive: true });
    window.addEventListener('resize', follow);
    window.addEventListener('message', this.onBridge);
    window.addEventListener('keydown', (event) => this.onKey(event), true);
    this.applySettings(this.settings);
  }

  private readonly onMessage = (
    message: ContentMessage,
    _sender: chrome.runtime.MessageSender,
    reply: (response?: unknown) => void,
  ): boolean => {
    if (message.type === 'PING') {
      const { total, translated } = this.preload.getStatus();
      const video = selectPlaybackVideo(document) !== null;
      const reading = this.isReading();
      reply({ live: this.live, video, reading, total, translated } satisfies PageState);
    } else if (message.type === 'GET_DIAGNOSTICS') reply(this.getDiagnostics());
    else if (message.type === 'LIVE_EVENT') this.onLive(message.event);
    return false;
  };

  private readonly onBridge = ({ source, data }: MessageEvent<unknown>): void => {
    const message = data as { source?: unknown; type?: unknown } | null;
    if (source !== window || message?.source !== TIMED_TEXT_BRIDGE_SOURCE) return;
    if (message.type !== 'TRACK_EMPTY' || this.emptyExplained || this.emptyTimer) return;
    this.emptyTimer = setTimeout(() => {
      this.emptyTimer = null;
      if (this.live || this.snapshot.text || this.history.list().length || !this.isEnabled())
        return;
      this.emptyExplained = true;
      this.overlay.notify('emptyTrack', EMPTY_NOTICE_MS);
    }, EMPTY_TRACK_MS);
  };

  private showError(kind: ServerErrorKind): void {
    if (this.live) return;
    this.lastError = kind;
    this.overlay.setErrorStatus(kind);
    void this.warmupPause.complete();
    this.refreshDiagnostics();
  }

  private onCue(cue: Cue | null, line: TranslatedLine | null): void {
    if (this.live) return;
    if (!this.timeline) {
      this.timeline = true;
      this.pipeline.reset();
    }
    if (cue && line) {
      this.show(line, cue.text, cue.startMs);
    } else if (cue) {
      this.overlay.showPendingSource(cue.text);
      this.warmupPause.schedule(this.settings.pauseOnInitialWarmup);
    } else {
      this.displayed = null;
      this.overlay.clearText();
    }
  }

  private show(
    line: TranslatedLine,
    text = normalizeDetectedText(this.snapshot.text),
    startMs = this.currentMs(),
  ): void {
    if (this.lastError) this.overlay.setStatus(null);
    this.lastError = null;
    this.serverReachable = true;
    this.displayed = { text, startMs, line };
    this.overlay.showTranslation(line);
    void this.warmupPause.complete();
    this.refreshDiagnostics();
  }

  // ------------------------------------------------------------- Écoute en direct

  private onLive(event: LiveEvent): void {
    const wasLive = this.live;
    this.live = event.type !== 'stopped';
    if (this.live !== wasLive) this.applySettings(this.settings);
    if (event.type === 'partial' || event.type === 'final') {
      this.liveStartMs ??= Math.max(0, this.currentMs() - LIVE_LAG_MS);
      if (event.type === 'final') {
        this.displayed = { text: event.text, startMs: this.liveStartMs, line: event };
        this.history.add(this.liveStartMs);
        this.liveStartMs = null;
      }
    }
    this.overlay.showLive(event);
  }

  // ----------------------------------------------------------------- Apprendre

  private onKey(event: KeyboardEvent): void {
    const shortcut = this.settings.shortcuts && this.isEnabled() ? readShortcut(event) : null;
    if (!shortcut) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (shortcut === 'pinyin') void updateSettings({ pinyin: !this.settings.pinyin });
    else if (shortcut === 'save') void this.saveLine();
    else this.seek(shortcut);
  }

  private seek(direction: 'replay' | 'next'): void {
    const video = selectPlaybackVideo(document);
    if (!video) return;
    const cues = this.live ? [] : this.preload.getCues();
    const lines = cues.length ? cues : this.history.list();
    const target = seekTarget(lines, video.currentTime * 1_000, direction);
    if (target === null) return;
    if (this.adapter.platform === 'netflix') {
      const message = { source: TIMED_TEXT_CONTENT_SOURCE, type: 'SEEK', timeMs: target };
      window.postMessage(message, window.location.origin);
    } else {
      video.currentTime = target / 1_000;
    }
    if (video.paused) void video.play().catch(() => undefined);
  }

  private async saveLine(): Promise<void> {
    const shown = this.displayed;
    if (!shown) return;
    const { source, lines } = shown.line;
    const pairs = this.settings.targets
      .map((code): [string, string | undefined] => [code, lines[code]])
      .filter((pair): pair is [string, string] => Boolean(pair[1]));
    // Deux langues affichées : c'est ce couple qu'on révise. Une seule : l'original et elle.
    if (pairs.length === 1) pairs.unshift([source ?? '', shown.text]);
    const [from, to] = pairs;
    if (!from || !to) return;
    try {
      await this.client.savePhrase({
        sourceLang: from[0],
        source: from[1],
        targetLang: to[0],
        target: to[1],
        title: document.title.slice(0, 200),
        url: pageAddress(window.location),
        timeMs: Math.round(shown.startMs),
      });
      this.overlay.notify('saved');
    } catch (error) {
      this.overlay.setErrorStatus(error instanceof ServerClientError ? error.kind : 'server');
    }
  }

  // --------------------------------------------------------------------- Suivi

  /** Le lecteur affiche des sous-titres, ou en affichait il y a peu. */
  private isReading(): boolean {
    return this.timeline || Date.now() - this.captionAt < READING_MS;
  }

  private isEnabled(): boolean {
    return isPlatformEnabled(this.settings, this.adapter.platform);
  }

  private applySettings(settings: ExtensionSettings): void {
    this.settings = settings;
    const enabled = this.isEnabled();
    const reading = enabled && !this.live;
    this.overlay.applySettings(settings);
    this.overlay.setActive(enabled);
    this.pipeline.updateSettings(settings);
    this.preload.updateSettings(settings);
    if (!settings.pauseOnInitialWarmup) void this.warmupPause.disable();
    if (!reading) {
      this.adapter.stop();
      this.adapterStarted = false;
      this.pipeline.reset();
      this.preload.pause();
      this.timeline = false;
      if (enabled) {
        this.hider.apply(this.adapter.nativeSubtitleSelectors, settings.hideNativeSubtitles);
      } else {
        this.hider.clear();
      }
      return;
    }
    if (!this.adapterStarted) {
      this.adapterStarted = true;
      this.adapter.start((snapshot) => this.handleSnapshot(snapshot));
    }
    this.hider.apply(this.adapter.nativeSubtitleSelectors, settings.hideNativeSubtitles);
    this.refreshDiagnostics();
  }

  private handleSnapshot(snapshot: SubtitleSnapshot): void {
    this.snapshot = snapshot;
    if (snapshot.text) {
      this.captionAt = Date.now();
      this.history.add(this.currentMs());
    }
    if (!this.preload.observe(snapshot.text)) {
      this.timeline = false;
      this.pipeline.observe(snapshot.text);
    }
    this.refreshDiagnostics();
  }

  private handleNavigation(): void {
    void this.warmupPause.reset();
    this.adapter.stop();
    this.adapterStarted = false;
    this.pipeline.reset();
    this.timeline = false;
    this.hider.clear();
    this.history.clear();
    if (this.emptyTimer) clearTimeout(this.emptyTimer);
    this.emptyTimer = null;
    this.emptyExplained = false;
    this.captionAt = 0;
    this.captionsHint.reset();
    this.adapter = createSubtitleAdapter();
    this.preload.reset(this.adapter.platform);
    this.snapshot = EMPTY;
    this.applySettings(this.settings);
  }

  private currentMs(): number {
    return (selectPlaybackVideo(document)?.currentTime ?? 0) * 1_000;
  }

  private refreshDiagnostics(): void {
    if (this.settings.debug) this.overlay.setDiagnostics(this.getDiagnostics());
  }

  private getDiagnostics(): DiagnosticReport {
    const { targets, pinyin, preloadEnabled, pauseOnInitialWarmup, hideNativeSubtitles } =
      this.settings;
    const { text, selector, candidates, capturedAt } = this.snapshot;
    return {
      extensionVersion: chrome.runtime.getManifest().version,
      platform: this.adapter.platform,
      pageOrigin: window.location.origin,
      pagePath: window.location.pathname,
      adapter: this.adapter.name,
      enabled: this.isEnabled(),
      detectedText: text,
      selector,
      candidates,
      serverReachable: this.serverReachable,
      lastError: this.lastError,
      live: this.live,
      settings: { targets, pinyin, preloadEnabled, pauseOnInitialWarmup, hideNativeSubtitles },
      snapshot: {
        capturedAt: new Date(capturedAt).toISOString(),
        ageMs: Math.max(0, Date.now() - capturedAt),
        textLength: text.length,
      },
      pipeline: this.pipeline.getDiagnostics(),
      preload: this.preload.getStatus(),
      capture: this.preload.getCaptureDiagnostics(),
      capturedAt: new Date().toISOString(),
    };
  }
}
