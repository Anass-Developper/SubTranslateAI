import { ServerClient, ServerClientError, type ServerErrorKind } from '../client/server-client';
import { needsRetranslation } from '../config';
import type { ExtensionSettings, TranslatedLine } from '../types';
import { FragmentGrouper } from './fragment-grouper';
import { normalizeDetectedText } from './text';

const DEBOUNCE_MS = 60;
const FRAGMENT_WINDOW_MS = 120;
const RECONNECT_MS = 5_000;
export const CONTEXT_LINES = 3;

export interface SubtitlePipelineEvents {
  onPending: (text: string) => void;
  onTranslation: (response: TranslatedLine) => void;
  onEmpty: () => void;
  onError: (kind: ServerErrorKind) => void;
  onServerState: (reachable: boolean) => void;
}

export interface SubtitlePipelineDiagnostics {
  readonly currentTextPresent: boolean;
  readonly requestInFlight: boolean;
  readonly currentRequestAgeMs: number | null;
  readonly observedCues: number;
  readonly requestsStarted: number;
  readonly completedTranslations: number;
  readonly cancelledRequests: number;
  readonly failedRequests: number;
  readonly lastRequestDurationMs: number | null;
  readonly lastOutcome: 'none' | 'translated' | 'cancelled' | 'error';
  readonly lastErrorKind: string | null;
}

export class SubtitlePipeline {
  private settings: ExtensionSettings;
  private readonly grouper = new FragmentGrouper(DEBOUNCE_MS, FRAGMENT_WINDOW_MS);
  private lastObservedText = '';
  private currentText = '';
  private previousLines: string[] = [];
  private sequence = 0;
  private cueGeneration = 0;
  private requestController: AbortController | null = null;
  private requestStartedAt: number | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private observedCues = 0;
  private requestsStarted = 0;
  private completedTranslations = 0;
  private cancelledRequests = 0;
  private failedRequests = 0;
  private lastRequestDurationMs: number | null = null;
  private lastOutcome: SubtitlePipelineDiagnostics['lastOutcome'] = 'none';
  private lastErrorKind: string | null = null;

  constructor(
    settings: ExtensionSettings,
    private readonly events: SubtitlePipelineEvents,
    private readonly client = new ServerClient(),
  ) {
    this.settings = settings;
  }

  updateSettings(settings: ExtensionSettings): void {
    const stale = needsRetranslation(this.settings, settings);
    this.settings = settings;
    if (stale && this.currentText) {
      this.cancelRequest();
      void this.translate(this.currentText, this.cueGeneration);
    }
  }

  observe(rawText: string): void {
    const text = normalizeDetectedText(rawText);
    if (!text) {
      if (this.lastObservedText) {
        this.cueGeneration += 1;
        this.lastObservedText = '';
        this.currentText = '';
        this.cancelRequest();
        this.grouper.clear();
        this.events.onEmpty();
      }
      return;
    }
    if (text === this.lastObservedText) {
      return;
    }

    this.cueGeneration += 1;
    this.observedCues += 1;
    const generation = this.cueGeneration;
    this.lastObservedText = text;
    this.currentText = text;
    this.cancelRequest();
    this.events.onPending(text);
    this.grouper.push(text, () => void this.translate(text, generation));
  }

  reset(): void {
    this.cueGeneration += 1;
    this.cancelRequest();
    this.grouper.clear();
    this.lastObservedText = '';
    this.currentText = '';
    this.previousLines = [];
    this.events.onEmpty();
  }

  dispose(): void {
    this.reset();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  getDiagnostics(): SubtitlePipelineDiagnostics {
    return {
      currentTextPresent: this.currentText.length > 0,
      requestInFlight: this.requestController !== null,
      currentRequestAgeMs:
        this.requestController && this.requestStartedAt !== null
          ? Math.max(0, Date.now() - this.requestStartedAt)
          : null,
      observedCues: this.observedCues,
      requestsStarted: this.requestsStarted,
      completedTranslations: this.completedTranslations,
      cancelledRequests: this.cancelledRequests,
      failedRequests: this.failedRequests,
      lastRequestDurationMs: this.lastRequestDurationMs,
      lastOutcome: this.lastOutcome,
      lastErrorKind: this.lastErrorKind,
    };
  }

  private async translate(text: string, generation: number): Promise<void> {
    if (!text || generation !== this.cueGeneration || text !== this.currentText) return;

    const controller = new AbortController();
    this.requestController = controller;
    this.requestStartedAt = Date.now();
    this.requestsStarted += 1;
    const id = String(++this.sequence);
    const context = this.previousLines.filter((line) => line !== text).slice(-CONTEXT_LINES);

    try {
      const [response] = await this.client.translate(
        {
          cues: [{ id, text, context }],
          targets: this.settings.targets,
          priority: 'now',
          romanize: this.settings.pinyin,
        },
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        generation !== this.cueGeneration ||
        this.currentText !== text ||
        !response
      ) {
        return;
      }
      this.lastRequestDurationMs = this.elapsedCurrentRequest();
      this.requestController = null;
      this.requestStartedAt = null;
      this.rememberLine(text);
      this.completedTranslations += 1;
      this.lastOutcome = 'translated';
      this.lastErrorKind = null;
      this.events.onServerState(true);
      this.events.onTranslation(response);
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      this.lastRequestDurationMs = this.elapsedCurrentRequest();
      this.requestController = null;
      this.requestStartedAt = null;
      this.failedRequests += 1;
      this.lastOutcome = 'error';
      const kind = error instanceof ServerClientError ? error.kind : 'server';
      this.lastErrorKind = kind;
      const reachable = kind === 'server' || kind === 'setup';
      this.events.onServerState(reachable);
      this.events.onError(kind);
      if (kind !== 'server') this.scheduleReconnect(RECONNECT_MS);
    }
  }

  private scheduleReconnect(delay: number): void {
    if (this.reconnectTimer !== null) {
      return;
    }
    this.reconnectTimer = setTimeout(
      () => {
        this.reconnectTimer = null;
        void this.client.health().then((health) => {
          this.events.onServerState(health !== null);
          if (!health?.canTranslate) {
            this.scheduleReconnect(RECONNECT_MS);
          } else if (this.currentText && !this.requestController) {
            void this.translate(this.currentText, this.cueGeneration);
          }
        });
      },
      Math.max(0, delay),
    );
  }

  private cancelRequest(): void {
    if (this.requestController) {
      this.lastRequestDurationMs = this.elapsedCurrentRequest();
      this.cancelledRequests += 1;
      this.lastOutcome = 'cancelled';
      this.lastErrorKind = 'aborted';
      this.requestController.abort();
    }
    this.requestController = null;
    this.requestStartedAt = null;
  }

  private elapsedCurrentRequest(): number | null {
    return this.requestStartedAt === null ? null : Math.max(0, Date.now() - this.requestStartedAt);
  }

  private rememberLine(text: string): void {
    if (this.previousLines.at(-1) === text) {
      return;
    }
    this.previousLines.push(text);
    this.previousLines = this.previousLines.slice(-CONTEXT_LINES);
  }
}
