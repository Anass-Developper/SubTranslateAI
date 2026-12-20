/** Se déplacer de réplique en réplique et garder celles qu'on veut apprendre. */

export interface LineStart {
  startMs: number;
}

/** En deçà, « réécouter » vise la réplique précédente : on vient déjà de relancer celle-ci. */
const AGAIN_MS = 1_200;
const LEAD_MS = 120;
const MAX_HISTORY = 400;

/** Moment où reprendre la lecture pour réentendre une réplique, ou passer à la suivante. */
export function seekTarget(
  lines: readonly LineStart[],
  currentMs: number,
  direction: 'replay' | 'next',
): number | null {
  if (direction === 'next') {
    const next = lines.find(({ startMs }) => startMs > currentMs + LEAD_MS * 2);
    return next ? Math.max(0, next.startMs - LEAD_MS) : null;
  }
  let index = lines.findLastIndex(({ startMs }) => startMs - LEAD_MS <= currentMs);
  if (index > 0 && currentMs - lines[index]!.startMs < AGAIN_MS) index -= 1;
  const line = lines[Math.max(index, 0)];
  return line && index >= 0 ? Math.max(0, line.startMs - LEAD_MS) : null;
}

/** Répliques vues à l'écran, pour les sites dont la piste complète n'est pas lisible. */
export class LineHistory {
  private lines: LineStart[] = [];

  add(startMs: number): void {
    if (this.lines.some((line) => Math.abs(line.startMs - startMs) < 400)) return;
    this.lines.push({ startMs });
    this.lines.sort((a, b) => a.startMs - b.startMs);
    if (this.lines.length > MAX_HISTORY) this.lines.shift();
  }
  list(): readonly LineStart[] {
    return this.lines;
  }
  clear(): void {
    this.lines = [];
  }
}

export type Shortcut = 'replay' | 'next' | 'save' | 'pinyin';
const KEYS: Record<string, Shortcut> = {
  KeyR: 'replay',
  KeyN: 'next',
  KeyS: 'save',
  KeyP: 'pinyin',
};

export function readShortcut(event: KeyboardEvent): Shortcut | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat)
    return null;
  const target = event.composedPath()[0];
  const typing =
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(?:input|textarea|select)$/iu.test(target.tagName));
  return typing ? null : (KEYS[event.code] ?? null);
}
