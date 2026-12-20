import { LineHistory, readShortcut, seekTarget } from '../src/content/learning';

const lines = [{ startMs: 1_000 }, { startMs: 5_000 }, { startMs: 9_000 }];

describe('navigation entre répliques', () => {
  it('réécoute la réplique en cours, puis la précédente', () => {
    expect(seekTarget(lines, 7_000, 'replay')).toBe(4_880);
    expect(seekTarget(lines, 5_100, 'replay')).toBe(880);
    expect(seekTarget(lines, 1_100, 'replay')).toBe(880);
    expect(seekTarget(lines, 200, 'replay')).toBeNull();
  });

  it('passe à la suivante sans rester bloquée sur la même', () => {
    expect(seekTarget(lines, 4_880, 'next')).toBe(8_880);
    expect(seekTarget(lines, 2_000, 'next')).toBe(4_880);
    expect(seekTarget(lines, 9_500, 'next')).toBeNull();
    expect(seekTarget([], 0, 'next')).toBeNull();
  });

  it('garde un historique trié et sans doublon', () => {
    const history = new LineHistory();
    for (const start of [5_000, 1_000, 5_200]) history.add(start);
    expect(history.list()).toEqual([{ startMs: 1_000 }, { startMs: 5_000 }]);
  });

  it('laisse les raccourcis tranquilles quand on écrit', () => {
    const press = (target: HTMLElement, init: KeyboardEventInit): unknown => {
      document.body.append(target);
      let result: unknown;
      window.addEventListener('keydown', (event) => (result = readShortcut(event)), { once: true });
      target.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, composed: true, ...init }),
      );
      return result;
    };
    const page = document.createElement('div');
    expect(press(page, { code: 'KeyR', altKey: true })).toBe('replay');
    expect(press(page, { code: 'KeyR' })).toBeNull();
    expect(press(page, { code: 'KeyS', altKey: true, ctrlKey: true })).toBeNull();
    expect(press(document.createElement('input'), { code: 'KeyR', altKey: true })).toBeNull();
  });
});
