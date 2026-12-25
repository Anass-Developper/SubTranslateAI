import type { ExtensionSettings, PlatformId } from './types';

export const STORAGE_KEY = 'settings';
/** Port de l'application SubTranslateAI. */
export const SERVER_URL = 'http://127.0.0.1:47841';

export const DEFAULT_SETTINGS: ExtensionSettings = {
  enabled: true,
  platforms: {
    youtube: true,
    netflix: true,
    primeVideo: true,
    canalPlus: true,
    appleTv: true,
    paramountPlus: true,
    hboMax: true,
    bilibili: true,
    generic: true,
  },
  targets: ['fr', 'zh'],
  pinyin: false,
  locale: 'auto',
  fontSize: 30,
  verticalPosition: 10,
  backgroundOpacity: 0.85,
  hideNativeSubtitles: true,
  preloadEnabled: true,
  pauseOnInitialWarmup: false,
  shortcuts: true,
  debug: false,
};

function within(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

/** Complète et assainit des réglages venus du stockage. */
export function mergeSettings(value?: Partial<ExtensionSettings> | null): ExtensionSettings {
  const base = DEFAULT_SETTINGS;
  const flag = (name: FlagName): boolean =>
    typeof value?.[name] === 'boolean' ? value[name] : base[name];
  const targets = [...new Set(value?.targets ?? [])].filter(
    (code) => typeof code === 'string' && code,
  );
  return {
    enabled: flag('enabled'),
    platforms: { ...base.platforms, ...value?.platforms },
    targets: targets.length ? targets.slice(0, 2) : [...base.targets],
    pinyin: flag('pinyin'),
    locale: value?.locale === 'fr' || value?.locale === 'en' ? value.locale : 'auto',
    fontSize: within(value?.fontSize, 16, 56, base.fontSize),
    verticalPosition: within(value?.verticalPosition, 2, 45, base.verticalPosition),
    backgroundOpacity: within(value?.backgroundOpacity, 0, 1, base.backgroundOpacity),
    hideNativeSubtitles: flag('hideNativeSubtitles'),
    preloadEnabled: flag('preloadEnabled'),
    pauseOnInitialWarmup: flag('pauseOnInitialWarmup'),
    shortcuts: flag('shortcuts'),
    debug: flag('debug'),
  };
}
type FlagName = {
  [K in keyof ExtensionSettings]: ExtensionSettings[K] extends boolean ? K : never;
}[keyof ExtensionSettings];

export function isPlatformEnabled(settings: ExtensionSettings, platform: PlatformId): boolean {
  return settings.enabled && settings.platforms[platform];
}

/** Vrai quand une traduction déjà faite ne correspond plus à ce qu'il faut afficher. */
export function needsRetranslation(before: ExtensionSettings, after: ExtensionSettings): boolean {
  return before.targets.join() !== after.targets.join() || before.pinyin !== after.pinyin;
}
