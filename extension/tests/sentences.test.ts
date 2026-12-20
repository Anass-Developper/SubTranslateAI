import { cueAt, matchScore } from '../src/core/timeline';
import { parseSubtitleTrack } from '../src/tracks';
import { toSentences } from '../src/tracks/sentences';

const auto = {
  events: [
    { tStartMs: 0, dDurationMs: 60_000, id: 1 },
    {
      tStartMs: 1_000,
      dDurationMs: 4_000,
      segs: [
        { utf8: 'composée' },
        { utf8: ' de', tOffsetMs: 300 },
        { utf8: ' perruches.', tOffsetMs: 500 },
        { utf8: ' Ça', tOffsetMs: 1_100 },
        { utf8: ' ça', tOffsetMs: 1_300 },
      ],
    },
    { tStartMs: 2_600, dDurationMs: 2_000, aAppend: 1, segs: [{ utf8: '\n' }] },
    {
      tStartMs: 2_610,
      dDurationMs: 3_000,
      segs: [{ utf8: 'me' }, { utf8: ' parle beaucoup.', tOffsetMs: 200 }],
    },
    { tStartMs: 9_000, dDurationMs: 1_000, segs: [{ utf8: '[Musique]' }] },
  ],
};

describe('sous-titres automatiques de YouTube', () => {
  it('reforme les phrases coupées entre deux lignes et ignore les bruits', () => {
    const cues = parseSubtitleTrack(JSON.stringify(auto), 'youtube-json');
    expect(cues.map(({ startMs, endMs, text }) => [startMs, endMs, text])).toEqual([
      [1_000, 2_100, 'composée de perruches.'],
      [2_100, 4_010, 'Ça ça me parle beaucoup.'],
    ]);
  });

  it('garde des répliques lisibles quand il n’y a aucune ponctuation', () => {
    const words = Array.from({ length: 80 }, (_, index) => ({
      startMs: index * 250 + (index > 9 ? 600 : 0),
      text: `${index ? ' ' : ''}mot${index}`,
    }));
    const cues = toSentences(words);
    expect(cues.every(({ text }) => text.length <= 84)).toBe(true);
    expect(cues.map(({ text }) => text.trim()).join(' ')).toBe(
      words.map(({ text }) => text.trim()).join(' '),
    );
    expect(cues[0]!.text.endsWith('mot9')).toBe(true);
  });

  it('change de phrase après un silence, et coupe le chinois plus court', () => {
    expect(
      toSentences([
        { startMs: 0, text: 'bonjour' },
        { startMs: 4_000, text: ' salut' },
      ]),
    ).toHaveLength(2);
    const chinese = toSentences(
      [...'我'.repeat(50)].map((text, i) => ({ startMs: i * 100, text })),
    );
    expect(chinese.every(({ text }) => text.length <= 32)).toBe(true);
  });
});

describe("réplique de l'instant", () => {
  const cues = [
    { id: 'a', startMs: 0, endMs: 9_000, text: 'La longue réplique du début' },
    { id: 'b', startMs: 1_000, endMs: 2_000, text: 'Oui.' },
    { id: 'c', startMs: 12_000, endMs: 14_000, text: 'La suite arrive ici' },
  ];

  it('choisit la dernière commencée et revient à celle qui court encore', () => {
    expect([500, 1_500, 4_000, 10_000, 12_000].map((time) => cueAt(cues, time)?.id)).toEqual([
      'a',
      'b',
      'a',
      undefined,
      'c',
    ]);
  });

  it('reconnaît un texte découpé autrement, et seulement au bon moment', () => {
    expect(matchScore(cues, 'longue réplique du', 500)).toBe(1);
    expect(matchScore(cues, 'longue réplique du', 60_000)).toBe(0);
    expect(matchScore(cues, 'Oui', 1_500)).toBe(1);
    expect(matchScore(cues, 'Non', 1_500)).toBeNull();
  });
});
