import { ServerClient, ServerClientError, type ServerErrorKind } from '../client/server-client';
import {
  SubtitlePreloadManager,
  type PreloadBatchRequest,
  type PreloadCue,
  type SubtitlePreloadStatus,
} from '../core/preload';
import { needsRetranslation } from '../config';
import { CONTEXT_LINES } from '../core/subtitle-pipeline';
import { cueAt, isMatch, matchScore } from '../core/timeline';
import { normalizeDetectedText } from '../core/text';
import { querySelectorAllOpen } from '../dom/open-shadow-dom';
import {
  TimedTextTrackCapture,
  type BridgeCaptureStats,
  type CapturedSubtitleTrack,
  type Cue,
} from '../tracks';
import type { ExtensionSettings, PlatformId, TranslatedLine } from '../types';

const PLAYBACK_POLL_MS = 100;
const PRELOAD_BACKGROUND_BATCH_SIZE = 16;
const PRELOAD_FOREGROUND_BATCH_SIZE = 6;
const PRELOAD_FOREGROUND_WINDOW_MS = 30_000;
const PRELOAD_CONCURRENCY = 3;
const PRELOAD_LOOK_AHEAD_MS = 180_000;
/** Le site n'affiche plus rien alors que la piste a du texte : les sous-titres ont été coupés. */
const CAPTIONS_OFF_MS = 4_000;
const MISMATCHES_TO_LEAVE = 3;
const PLAYBACK_VIDEO_RESCAN_MS = 1_000;
const TRACK_STABILIZATION_MS = 400;

export interface SubtitlePreloadCoordinatorEvents {
  /** Réplique de l'instant, calée sur l'horloge de la vidéo. Sans traduction si elle n'est pas prête. */
  onCue: (cue: Cue | null, line: TranslatedLine | null) => void;
  /** La piste pilote l'affichage et le moteur ne répond pas. */
  onError?: (kind: ServerErrorKind) => void;
  onStatusChange?: () => void;
}

export interface CaptureDiagnostics {
  bridge: (BridgeCaptureStats & { receivedAt: number }) | null;
  tracks: Array<{
    trackId: string;
    cues: number;
    language?: string;
    label?: string;
    activeHint?: boolean;
  }>;
}

export class SubtitlePreloadCoordinator {
  private readonly capture: TimedTextTrackCapture;
  private manager: SubtitlePreloadManager;
  private settings: ExtensionSettings;
  private platform: PlatformId = 'generic';
  private activeTrack: CapturedSubtitleTrack | null = null;
  private currentText = '';
  private currentCue: Cue | null = null;
  /** `null` : rien n'a encore été remis, même une absence de réplique doit l'être. */
  private lastDeliveredKey: string | null = null;
  /** La piste suivie pilote l'affichage, à la place du texte lu dans la page. */
  private driving = false;
  private mismatches = 0;
  private silentSince: number | null = null;
  private lastPreloadError: string | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private trackStabilizationTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeCapture: (() => void) | null = null;
  private playbackVideo: HTMLVideoElement | null = null;
  private playbackVideoSelectedAt = 0;
  private selectionPaused = false;
  private started = false;

  constructor(
    settings: ExtensionSettings,
    private readonly events: SubtitlePreloadCoordinatorEvents,
    private readonly documentRoot: Document = document,
    private readonly client = new ServerClient(),
  ) {
    this.settings = settings;
    this.capture = new TimedTextTrackCapture(documentRoot);
    this.manager = this.createManager();
  }

  start(platform: PlatformId): void {
    if (this.started) return;
    this.started = true;
    this.platform = platform;
    this.selectionPaused = !this.settings.enabled || !this.settings.platforms[platform];
    this.unsubscribeCapture = this.capture.subscribe((track) => this.handleTrack(track));
    this.applyEnabledState();
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.selectionPaused = true;
    this.clearTrackStabilizationTimer();
    this.stopPolling();
    this.capture.stop();
    this.unsubscribeCapture?.();
    this.unsubscribeCapture = null;
    this.manager.dispose();
  }

  reset(platform: PlatformId): void {
    this.platform = platform;
    this.selectionPaused = !this.settings.enabled || !this.settings.platforms[platform];
    this.clearTrackStabilizationTimer();
    this.currentText = '';
    this.currentCue = null;
    this.driving = false;
    this.activeTrack = null;
    this.lastDeliveredKey = null;
    this.lastPreloadError = null;
    this.capture.clear();
    this.manager.cancel();
    this.events.onStatusChange?.();
  }

  pause(): void {
    this.selectionPaused = true;
    this.clearTrackStabilizationTimer();
    this.currentText = '';
    this.currentCue = null;
    this.driving = false;
    this.activeTrack = null;
    this.lastDeliveredKey = null;
    this.lastPreloadError = null;
    this.manager.cancel();
    this.events.onStatusChange?.();
  }

  updateSettings(settings: ExtensionSettings): void {
    const stale = needsRetranslation(this.settings, settings);
    const enabledChanged = settings.preloadEnabled !== this.settings.preloadEnabled;
    this.settings = settings;
    this.selectionPaused = !settings.enabled || !settings.platforms[this.platform];
    if (this.selectionPaused) this.clearTrackStabilizationTimer();

    if (stale) {
      this.lastPreloadError = null;
      this.lastDeliveredKey = null;
      this.manager.dispose();
      this.manager = this.createManager();
      if (settings.preloadEnabled && this.activeTrack) {
        this.manager.setTrack(
          this.activeTrack.trackId,
          this.activeTrack.cues,
          this.currentTimeMs(),
        );
      }
    }
    if (enabledChanged) this.applyEnabledState();
  }

  /** Texte affiché par le site. Renvoie vrai si la piste complète pilote déjà l'affichage. */
  observe(rawText: string): boolean {
    this.currentText = normalizeDetectedText(rawText);
    if (!this.settings.preloadEnabled || this.selectionPaused) return false;
    if (!this.currentText) return this.driving;

    this.silentSince = null;
    const currentTimeMs = this.currentTimeMs();
    const active = this.activeTrack;
    const score = active ? matchScore(active.cues, this.currentText, currentTimeMs) : null;
    if (active && (isMatch(score) || (score === null && this.driving))) {
      this.mismatches = 0;
      this.drive();
      return true;
    }
    const selected = selectBestTrack(
      this.capture.list(this.platform),
      this.currentText,
      currentTimeMs,
      active?.trackId,
    );
    if (selected) {
      this.activateTrack(selected, currentTimeMs);
      this.drive();
    } else if (this.driving && ++this.mismatches >= MISMATCHES_TO_LEAVE) {
      this.driving = false;
    }
    return this.driving;
  }

  getStatus(): SubtitlePreloadStatus & {
    enabled: boolean;
    lastError: string | null;
    playbackTimeMs: number | null;
    currentCueId: string | null;
    currentCueStartMs: number | null;
    currentCueEndMs: number | null;
    cueOffsetMs: number | null;
  } {
    const playbackTimeMs = this.playbackVideo?.isConnected ? this.currentTimeMs() : null;
    return {
      enabled: this.settings.preloadEnabled,
      ...this.manager.getStatus(),
      lastError: this.lastPreloadError,
      playbackTimeMs,
      currentCueId: this.currentCue?.id ?? null,
      currentCueStartMs: this.currentCue?.startMs ?? null,
      currentCueEndMs: this.currentCue?.endMs ?? null,
      cueOffsetMs:
        playbackTimeMs !== null && this.currentCue
          ? Math.round(playbackTimeMs - this.currentCue.startMs)
          : null,
    };
  }

  getCaptureDiagnostics(): CaptureDiagnostics {
    return {
      bridge: this.capture.getBridgeStats(),
      tracks: this.capture.list(this.platform).map((track) => ({
        trackId: track.trackId,
        cues: track.cues.length,
        ...(track.language ? { language: track.language } : {}),
        ...(track.label ? { label: track.label } : {}),
        ...(track.activeHint !== undefined ? { activeHint: track.activeHint } : {}),
      })),
    };
  }

  private createManager(): SubtitlePreloadManager {
    return new SubtitlePreloadManager(
      {
        translateBatch: (request, signal) => this.translateBatch(request, signal),
      },
      {
        maxBatchSize: PRELOAD_BACKGROUND_BATCH_SIZE,
        foregroundBatchSize: PRELOAD_FOREGROUND_BATCH_SIZE,
        foregroundWindowMs: PRELOAD_FOREGROUND_WINDOW_MS,
        concurrency: PRELOAD_CONCURRENCY,
        lookAheadMs: PRELOAD_LOOK_AHEAD_MS,
        onTranslation: () => {
          if (this.manager.getStatus().failed === 0) this.lastPreloadError = null;
          this.deliver();
          this.events.onStatusChange?.();
        },
        onError: (error) => {
          this.lastPreloadError =
            error instanceof Error ? error.message : 'Échec temporaire du préchargement';
          if (this.driving && this.currentCue && !this.manager.lookup(this.currentCue)) {
            this.events.onError?.(error instanceof ServerClientError ? error.kind : 'server');
          }
          this.events.onStatusChange?.();
        },
      },
    );
  }

  private async translateBatch(request: PreloadBatchRequest, signal: AbortSignal) {
    const track =
      this.activeTrack?.trackId === request.trackId
        ? this.activeTrack
        : this.capture.list(this.platform).find(({ trackId }) => trackId === request.trackId);
    const sourceCues = track?.cues ?? request.cues;
    const indexById = new Map(sourceCues.map((cue, index) => [cue.id, index]));
    const cues = request.cues.map((cue) => {
      const index = indexById.get(cue.id) ?? 0;
      const context = sourceCues
        .slice(Math.max(0, index - CONTEXT_LINES), index)
        .map(({ text }) => text);
      return { id: cue.id, text: cue.text, context };
    });
    const nearby = request.cues.some(
      (cue) => distanceFromCue(cue, this.currentTimeMs()) < PRELOAD_FOREGROUND_WINDOW_MS,
    );
    return this.client.translate(
      {
        cues,
        ...(track?.language ? { source: track.language } : {}),
        targets: this.settings.targets,
        priority: nearby ? 'now' : 'ahead',
        romanize: this.settings.pinyin,
      },
      signal,
    );
  }

  /** Répliques de la piste suivie, pour se déplacer de l'une à l'autre. */
  getCues(): readonly Cue[] {
    return this.activeTrack?.cues ?? [];
  }

  private handleTrack(track: CapturedSubtitleTrack): void {
    if (!this.settings.preloadEnabled || this.selectionPaused || track.platform !== this.platform) {
      return;
    }
    if (track.activeHint) {
      this.clearTrackStabilizationTimer();
      if (track.trackId === this.activeTrack?.trackId) {
        this.activeTrack = track;
        this.manager.setTrack(track.trackId, track.cues, this.currentTimeMs());
        this.events.onStatusChange?.();
      } else {
        this.activateTrack(track, this.currentTimeMs());
      }
      return;
    }
    if (track.trackId === this.activeTrack?.trackId) {
      this.activeTrack = track;
      this.manager.setTrack(track.trackId, track.cues, this.currentTimeMs());
    } else if (this.currentText) {
      const selected = selectBestTrack(
        this.capture.list(this.platform),
        this.currentText,
        this.currentTimeMs(),
        this.activeTrack?.trackId,
      );
      if (selected && selected.trackId !== this.activeTrack?.trackId) {
        this.activateTrack(selected, this.currentTimeMs());
        return;
      }
    }
    if (!this.activeTrack) this.scheduleUniqueTrackActivation();
    this.events.onStatusChange?.();
  }

  private activateTrack(track: CapturedSubtitleTrack, currentTimeMs: number): void {
    this.clearTrackStabilizationTimer();
    this.activeTrack = track;
    this.currentCue = null;
    this.mismatches = 0;
    this.silentSince = null;
    this.lastDeliveredKey = null;
    this.lastPreloadError = null;
    this.manager.setTrack(track.trackId, track.cues, currentTimeMs);
    // Le lecteur vient de demander cette piste : ses sous-titres sont allumés.
    if (track.activeHint) this.drive();
    this.events.onStatusChange?.();
  }

  private drive(): void {
    if (!this.driving) this.lastDeliveredKey = null;
    this.driving = true;
    this.deliver();
  }

  private tick(): void {
    if (!this.settings.preloadEnabled || !this.activeTrack) return;
    this.manager.updateCurrentTime(this.currentTimeMs());
    if (this.driving) this.deliver();
  }

  private deliver(): void {
    if (!this.driving || !this.activeTrack) return;
    // Pendant une publicité, l'horloge du lecteur est celle de la publicité.
    const advert = this.documentRoot.querySelector('.html5-video-player.ad-showing') !== null;
    const cue = advert ? null : cueAt(this.activeTrack.cues, this.currentTimeMs());
    if (cue && !this.currentText && this.playbackVideo?.paused === false) {
      this.silentSince ??= Date.now();
      if (Date.now() - this.silentSince > CAPTIONS_OFF_MS) this.driving = false;
    }
    this.currentCue = this.driving ? cue : null;
    const line = this.currentCue && this.manager.lookup(this.currentCue);
    const key = this.currentCue ? `${this.currentCue.id}:${Boolean(line)}` : '';
    if (key === this.lastDeliveredKey) return;
    this.lastDeliveredKey = key;
    this.events.onCue(this.currentCue, line);
  }

  private applyEnabledState(): void {
    if (!this.started) return;
    if (this.settings.preloadEnabled) {
      this.capture.start();
      if (this.pollTimer === null) {
        this.pollTimer = setInterval(() => this.tick(), PLAYBACK_POLL_MS);
      }
    } else {
      this.selectionPaused = true;
      this.clearTrackStabilizationTimer();
      this.driving = false;
      this.stopPolling();
      this.capture.stop();
      this.activeTrack = null;
      this.currentCue = null;
      this.lastDeliveredKey = null;
      this.manager.cancel();
    }
    this.events.onStatusChange?.();
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private scheduleUniqueTrackActivation(): void {
    this.clearTrackStabilizationTimer();
    this.trackStabilizationTimer = setTimeout(() => {
      this.trackStabilizationTimer = null;
      if (
        !this.started ||
        !this.settings.preloadEnabled ||
        this.selectionPaused ||
        this.activeTrack
      ) {
        return;
      }
      const tracks = this.capture.list(this.platform);
      if (tracks.length !== 1 || !tracks[0]) return;
      this.activateTrack(tracks[0], this.currentTimeMs());
    }, TRACK_STABILIZATION_MS);
  }

  private clearTrackStabilizationTimer(): void {
    if (this.trackStabilizationTimer !== null) {
      clearTimeout(this.trackStabilizationTimer);
      this.trackStabilizationTimer = null;
    }
  }

  private currentTimeMs(): number {
    const now = Date.now();
    if (
      !this.playbackVideo?.isConnected ||
      now - this.playbackVideoSelectedAt >= PLAYBACK_VIDEO_RESCAN_MS
    ) {
      this.playbackVideo = selectPlaybackVideo(this.documentRoot);
      this.playbackVideoSelectedAt = now;
    }
    return Math.max(0, (this.playbackVideo?.currentTime ?? 0) * 1_000);
  }
}

export function selectBestTrack(
  tracks: readonly CapturedSubtitleTrack[],
  text: string,
  currentTimeMs: number,
  preferredTrackId?: string,
): CapturedSubtitleTrack | null {
  let selected: CapturedSubtitleTrack | null = null;
  let selectedScore = 0;
  for (const track of tracks) {
    const score = matchScore(track.cues, text, currentTimeMs);
    if (score === null || !isMatch(score)) continue;
    const better =
      score > selectedScore ||
      (score === selectedScore &&
        selected?.trackId !== preferredTrackId &&
        (track.trackId === preferredTrackId || track.receivedAt > (selected?.receivedAt ?? 0)));
    if (better) [selected, selectedScore] = [track, score];
  }
  return selected;
}

/** Choisit l'horloge du lecteur principal sur les pages qui contiennent pubs ou previews. */
export function selectPlaybackVideo(documentRoot: Document = document): HTMLVideoElement | null {
  const videos = querySelectorAllOpen<HTMLVideoElement>(documentRoot, 'video');
  let selected: HTMLVideoElement | null = null;
  let selectedScore = Number.NEGATIVE_INFINITY;
  for (const video of videos) {
    if (!Number.isFinite(video.currentTime)) continue;
    const score = scorePlaybackVideo(video);
    if (score > selectedScore) {
      selected = video;
      selectedScore = score;
    }
  }
  return selected;
}

function scorePlaybackVideo(video: HTMLVideoElement): number {
  const rect = video.getBoundingClientRect();
  const width = Math.max(0, rect.width || video.clientWidth || video.videoWidth || 0);
  const height = Math.max(0, rect.height || video.clientHeight || video.videoHeight || 0);
  const area = Math.min(width * height, 10_000_000);
  const viewportWidth = video.ownerDocument.defaultView?.innerWidth ?? Number.POSITIVE_INFINITY;
  const viewportHeight = video.ownerDocument.defaultView?.innerHeight ?? Number.POSITIVE_INFINITY;
  const intersectsViewport =
    width > 0 &&
    height > 0 &&
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < viewportWidth &&
    rect.top < viewportHeight;
  const style = video.ownerDocument.defaultView?.getComputedStyle(video);
  const visiblyRendered =
    !video.hidden &&
    intersectsViewport &&
    style?.display !== 'none' &&
    style?.visibility !== 'hidden' &&
    style?.opacity !== '0';
  const playing =
    !video.paused && !video.ended && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  const durationScore = Number.isFinite(video.duration)
    ? Math.min(Math.max(0, video.duration), 86_400)
    : 0;

  return (
    Number(visiblyRendered) * 2_000_000_000_000 +
    Number(playing) * 1_000_000_000_000 +
    area * 1_000 +
    Math.max(0, video.readyState) * 1_000_000 +
    durationScore
  );
}

function distanceFromCue(
  cue: Pick<PreloadCue, 'startMs' | 'endMs'>,
  currentTimeMs: number,
): number {
  if (currentTimeMs < cue.startMs) return cue.startMs - currentTimeMs;
  if (currentTimeMs > cue.endMs) return currentTimeMs - cue.endMs;
  return 0;
}
