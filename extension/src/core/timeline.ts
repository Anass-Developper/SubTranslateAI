import type { Cue } from '../tracks/types';

/** Les sous-titres automatiques gardent à l'écran la ligne précédente. */
const LOOK_BACK_MS = 6_000;
const LOOK_AHEAD_MS = 1_500;
/** Évite un clignotement entre deux répliques presque collées. */
const HOLD_MS = 250;
const OVERLAPS = 5;
const GRAM = 8;
const MATCH = 0.6;

/** Réplique à afficher à cet instant de la vidéo. */
export function cueAt(cues: readonly Cue[], timeMs: number): Cue | null {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cues[middle]!.startMs <= timeMs) low = middle + 1;
    else high = middle;
  }
  const last = cues[low - 1];
  if (last && timeMs < last.endMs + HOLD_MS) return last;
  // Une réplique longue peut encore courir sous une plus courte déjà finie.
  return (
    cues.slice(Math.max(0, low - OVERLAPS), low).findLast(({ endMs }) => timeMs < endMs) ?? null
  );
}

/**
 * Part du texte affiché par le site qu'on retrouve dans la piste au même moment.
 * `null` : trop court pour trancher.
 */
export function matchScore(cues: readonly Cue[], shown: string, timeMs: number): number | null {
  const nearby = cues.filter(
    ({ startMs, endMs }) => startMs <= timeMs + LOOK_AHEAD_MS && endMs >= timeMs - LOOK_BACK_MS,
  );
  const text = fingerprint(shown);
  if (!text) return null;
  if (nearby.some((cue) => fingerprint(cue.text) === text)) return 1;
  if (text.length < GRAM) return null;
  const track = fingerprint(nearby.map((cue) => cue.text).join(' '));
  let found = 0;
  const total = text.length - GRAM + 1;
  for (let index = 0; index < total; index += 1) {
    if (track.includes(text.slice(index, index + GRAM))) found += 1;
  }
  return found / total;
}

export function isMatch(score: number | null): boolean {
  return score !== null && score >= MATCH;
}

function fingerprint(text: string): string {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}
