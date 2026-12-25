import type { BridgeCaptureStats } from './tracks/track-capture';

export type PlatformId =
  | 'youtube'
  | 'netflix'
  | 'primeVideo'
  | 'canalPlus'
  | 'appleTv'
  | 'paramountPlus'
  | 'hboMax'
  | 'bilibili'
  | 'generic';

/** Un fragment de texte et sa prononciation, vide s'il n'en a pas. */
export type Ruby = [text: string, reading: string];

export interface TranslatedLine {
  id: string;
  source: string | null;
  lines: Record<string, string>;
  readings?: Record<string, Ruby[]>;
  cached: boolean;
  error?: string;
}

/** Ordre donné par la fenêtre de l'extension pour écouter un onglet. */
export interface LiveStart {
  type: 'LIVE_START' | 'OFFSCREEN_START';
  tabId: number;
  streamId: string;
  targets: string[];
  pinyin: boolean;
}
export type LiveEvent =
  | { type: 'ready' | 'stopped' }
  | { type: 'error'; message: string }
  | { type: 'partial'; startMs: number; endMs: number; text: string; source: string | null }
  | ({ type: 'final'; startMs: number; endMs: number; text: string } & Pick<
      TranslatedLine,
      'source' | 'lines' | 'readings'
    >);
export interface LiveEventMessage {
  type: 'LIVE_EVENT';
  tabId: number;
  event: LiveEvent;
}

export interface PlatformSettings {
  youtube: boolean;
  netflix: boolean;
  primeVideo: boolean;
  canalPlus: boolean;
  appleTv: boolean;
  paramountPlus: boolean;
  hboMax: boolean;
  bilibili: boolean;
  generic: boolean;
}

export interface ExtensionSettings {
  enabled: boolean;
  platforms: PlatformSettings;
  /** Une ou deux langues, dans l'ordre d'affichage. */
  targets: string[];
  pinyin: boolean;
  locale: 'auto' | 'fr' | 'en';
  fontSize: number;
  verticalPosition: number;
  backgroundOpacity: number;
  hideNativeSubtitles: boolean;
  preloadEnabled: boolean;
  pauseOnInitialWarmup: boolean;
  shortcuts: boolean;
  debug: boolean;
}

export interface CandidateDiagnostic {
  selector: string;
  tagName: string;
  className: string;
  text: string;
  visible: boolean;
}

export interface SubtitleSnapshot {
  text: string;
  selector: string | null;
  candidates: CandidateDiagnostic[];
  capturedAt: number;
}

export interface DiagnosticReport {
  extensionVersion: string;
  platform: PlatformId;
  pageOrigin: string;
  pagePath: string;
  adapter: string;
  enabled: boolean;
  detectedText: string;
  selector: string | null;
  candidates: CandidateDiagnostic[];
  serverReachable: boolean | null;
  lastError: string | null;
  live: boolean;
  settings: Pick<
    ExtensionSettings,
    'targets' | 'pinyin' | 'preloadEnabled' | 'pauseOnInitialWarmup' | 'hideNativeSubtitles'
  >;
  snapshot: {
    capturedAt: string;
    ageMs: number;
    textLength: number;
  };
  pipeline: {
    currentTextPresent: boolean;
    requestInFlight: boolean;
    currentRequestAgeMs: number | null;
    observedCues: number;
    requestsStarted: number;
    completedTranslations: number;
    cancelledRequests: number;
    failedRequests: number;
    lastRequestDurationMs: number | null;
    lastOutcome: 'none' | 'translated' | 'cancelled' | 'error';
    lastErrorKind: string | null;
  };
  preload: {
    enabled: boolean;
    trackId: string | null;
    total: number;
    translated: number;
    inFlight: number;
    failed: number;
    pending: number;
    lastError: string | null;
    playbackTimeMs: number | null;
    currentCueId: string | null;
    currentCueStartMs: number | null;
    currentCueEndMs: number | null;
    cueOffsetMs: number | null;
  };
  capture?: {
    bridge: (BridgeCaptureStats & { receivedAt: number }) | null;
    tracks: Array<{
      trackId: string;
      cues: number;
      language?: string;
      label?: string;
      activeHint?: boolean;
    }>;
  };
  capturedAt: string;
}

/** Ce que la page sait déjà, pour la fenêtre de l'extension. */
export interface PageState {
  live: boolean;
  video: boolean;
  /** Des sous-titres sont affichés par le lecteur. */
  reading: boolean;
  /** Répliques de la piste trouvée, et celles déjà traduites. */
  total: number;
  translated: number;
}

export type ContentMessage = { type: 'PING' } | { type: 'GET_DIAGNOSTICS' } | LiveEventMessage;
