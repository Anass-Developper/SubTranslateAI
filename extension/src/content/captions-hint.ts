import type { PlatformId } from '../types';

const STORAGE_KEY = 'captionsHint';
const PLAYED_MS = 20_000;
const DAY_MS = 24 * 60 * 60 * 1_000;

export type HintVideo = Pick<HTMLVideoElement, 'paused' | 'muted' | 'clientWidth' | 'duration'>;

/**
 * Sans sous-titres allumés dans le lecteur, il n'y a rien à traduire et rien ne l'explique.
 * On le dit une fois par jour et par site, après vingt secondes de vraie lecture.
 */
export class CaptionsHint {
  private playedMs = 0;
  private done = false;

  constructor(private readonly notify: () => void) {}

  reset(): void {
    this.playedMs = 0;
    this.done = false;
  }

  tick(platform: PlatformId, video: HintVideo | null, reading: boolean, elapsedMs: number): void {
    if (reading) this.done = true;
    // Les aperçus des pages d'accueil sont muets, petits ou très courts.
    const watching =
      video && !video.paused && !video.muted && video.clientWidth >= 480 && video.duration > 60;
    if (this.done || platform === 'generic' || !watching) return;
    this.playedMs += elapsedMs;
    if (this.playedMs < PLAYED_MS) return;
    this.done = true;
    void this.notifyOncePerDay(platform);
  }

  private async notifyOncePerDay(platform: PlatformId): Promise<void> {
    const stored = await chrome.storage.local.get(STORAGE_KEY).catch(() => null);
    if (!stored) return;
    const shown = (stored[STORAGE_KEY] ?? {}) as Partial<Record<PlatformId, number>>;
    if (Date.now() - (shown[platform] ?? 0) < DAY_MS) return;
    await chrome.storage.local.set({ [STORAGE_KEY]: { ...shown, [platform]: Date.now() } });
    this.notify();
  }
}
