import type { CueCandidate } from './parser-utils';

export interface Word {
  startMs: number;
  text: string;
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u;
const SENTENCE_END = /[.?!…。？！]["'»”’)]*$/u;
const SOFT_BREAK = /[,;:，、；：]$/u;
const NOISE = /^\s*(?:\[[^\]]*\]|♪+)\s*$/u;
const SPEAKER = /^\s*(?:>>|&gt;&gt;)+\s*/u;
/** Silence au-delà duquel on change de phrase même sans ponctuation. */
const PAUSE_MS = 1_500;
const LINGER_MS = 1_200;

/**
 * Les sous-titres automatiques arrivent par bouts de ligne, coupés n'importe où.
 * On repart des mots minutés pour former de vraies phrases : elles se traduisent bien
 * mieux, et restent assez courtes pour être lues.
 */
export function toSentences(words: readonly Word[]): CueCandidate[] {
  const sentences: Word[][] = [];
  let current: Word[] = [];
  const flush = (count = current.length): void => {
    if (count > 0) sentences.push(current.slice(0, count));
    current = current.slice(count);
  };

  for (const word of words) {
    if (NOISE.test(word.text)) {
      flush();
      continue;
    }
    const text = word.text.replace(SPEAKER, '');
    if (text !== word.text) flush();
    if (!text.trim()) continue;
    const previous = current.at(-1);
    if (previous && word.startMs - previous.startMs > PAUSE_MS) flush();

    const cjk = CJK.test(text);
    const [shortest, longest] = cjk ? [8, 32] : [20, 84];
    if (current.length > 1 && lengthOf(current) + text.length > longest) flush(breakPoint(current));
    current.push({ startMs: word.startMs, text });
    if (SENTENCE_END.test(text.trim()) && lengthOf(current) >= shortest) flush();
  }
  flush();

  return sentences.map((sentence, index) => {
    const last = sentence.at(-1)!;
    const next = sentences[index + 1]?.[0]?.startMs ?? Number.POSITIVE_INFINITY;
    return {
      startMs: sentence[0]!.startMs,
      endMs: Math.min(next, last.startMs + LINGER_MS),
      text: sentence.map(({ text }) => text).join(''),
    };
  });
}

/** Coupe de préférence après une virgule, sinon au plus long silence de la seconde moitié. */
function breakPoint(words: readonly Word[]): number {
  let best = words.length;
  let bestScore = -1;
  for (let index = Math.ceil(words.length / 2); index < words.length; index += 1) {
    const gap = words[index]!.startMs - words[index - 1]!.startMs;
    const score = gap + (SOFT_BREAK.test(words[index - 1]!.text.trim()) ? 10_000 : 0);
    if (score > bestScore) [best, bestScore] = [index, score];
  }
  return best;
}

function lengthOf(words: readonly Word[]): number {
  return words.reduce((total, { text }) => total + text.length, 0);
}
