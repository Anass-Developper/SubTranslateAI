import { CaptionsHint, type HintVideo } from '../src/content/captions-hint';

const film: HintVideo = { paused: false, muted: false, clientWidth: 1280, duration: 3_600 };

function setup(stored: Record<string, unknown> = {}) {
  const get = vi.fn(async () => stored);
  const set = vi.fn(async (value: Record<string, unknown>) => void Object.assign(stored, value));
  vi.stubGlobal('chrome', { storage: { local: { get, set } } });
  const notify = vi.fn();
  return { hint: new CaptionsHint(notify), notify };
}
const flush = () => new Promise((resolve) => setTimeout(resolve));

describe('rappel des sous-titres éteints', () => {
  it('prévient après vingt secondes de lecture, une fois par jour et par site', async () => {
    const { hint, notify } = setup();
    hint.tick('youtube', film, false, 19_000);
    await flush();
    expect(notify).not.toHaveBeenCalled();
    hint.tick('youtube', film, false, 1_000);
    await flush();
    expect(notify).toHaveBeenCalledTimes(1);

    hint.reset();
    hint.tick('youtube', film, false, 20_000);
    await flush();
    expect(notify).toHaveBeenCalledTimes(1);

    hint.reset();
    hint.tick('netflix', film, false, 20_000);
    await flush();
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('se tait dès que des sous-titres ont été lus', async () => {
    const { hint, notify } = setup();
    hint.tick('youtube', film, true, 250);
    hint.tick('youtube', film, false, 60_000);
    await flush();
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    ['en pause', { paused: true }],
    ['muette', { muted: true }],
    ['en vignette', { clientWidth: 320 }],
    ['très courte', { duration: 20 }],
  ])('ignore une vidéo %s', async (_name, change) => {
    const { hint, notify } = setup();
    hint.tick('youtube', { ...film, ...change }, false, 60_000);
    await flush();
    expect(notify).not.toHaveBeenCalled();
  });
});
