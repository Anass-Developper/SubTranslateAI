import { DEFAULT_SETTINGS } from '../src/config';
import type { ExtensionSettings } from '../src/types';
import { SubtitleOverlay } from '../src/ui/overlay';

function open(settings: Partial<ExtensionSettings> = {}) {
  document.querySelector('[data-subtranslate]')?.remove();
  const overlay = new SubtitleOverlay();
  overlay.mount();
  overlay.applySettings({ ...DEFAULT_SETTINGS, locale: 'fr', ...settings });
  const host = document.querySelector<HTMLElement>('[data-subtranslate]')!;
  const visible = (): string[] =>
    [...host.shadowRoot!.querySelectorAll<HTMLElement>('.line, .status')]
      .filter((line) => !line.hidden)
      .map((line) => line.textContent ?? '');
  return { overlay, host, visible };
}
const line = {
  lines: { fr: 'Bonjour', zh: '你好' },
  readings: {
    zh: [
      ['你', 'nǐ'],
      ['好', 'hǎo'],
    ] as Array<[string, string]>,
  },
};

describe('affichage des sous-titres', () => {
  beforeEach(() => void vi.useFakeTimers());

  it("affiche les langues dans l'ordre choisi, sans capturer les clics", () => {
    const { overlay, host, visible } = open();
    overlay.showTranslation(line);
    expect(visible()).toEqual(['Bonjour', '你好']);
    expect(host.style.pointerEvents).toBe('none');
    overlay.applySettings({ ...DEFAULT_SETTINGS, targets: ['zh', 'fr'] });
    expect(visible()).toEqual(['你好', 'Bonjour']);
    overlay.applySettings({ ...DEFAULT_SETTINGS, targets: ['zh'] });
    expect(visible()).toEqual(['你好']);
  });

  it("n'interprète jamais le texte comme du HTML", () => {
    const { overlay, host, visible } = open();
    overlay.showTranslation({ lines: { fr: '<img src=x onerror=alert(1)>' } });
    expect(visible()).toEqual(['<img src=x onerror=alert(1)>']);
    expect(host.shadowRoot!.querySelector('img')).toBeNull();
  });

  it("ajoute le pinyin seulement s'il est demandé", () => {
    const { overlay, host } = open();
    overlay.showTranslation(line);
    expect(host.shadowRoot!.querySelectorAll('rt')).toHaveLength(0);
    overlay.applySettings({ ...DEFAULT_SETTINGS, pinyin: true });
    expect([...host.shadowRoot!.querySelectorAll('rt')].map((rt) => rt.textContent)).toEqual([
      'nǐ',
      'hǎo',
    ]);
  });

  it("ne montre l'original que si la traduction tarde", () => {
    const { overlay, visible } = open();
    overlay.showPendingSource('Hello');
    expect(visible()).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(visible()).toEqual(['Hello']);
    overlay.showTranslation(line);
    expect(visible()).toEqual(['Bonjour', '你好']);
  });

  it("enchaîne l'écoute en direct : provisoire, traduction, puis effacement", () => {
    const { overlay, visible } = open();
    const times = { startMs: 0, endMs: 1_000, source: 'en' };
    overlay.showLive({ type: 'partial', text: 'Hel', ...times });
    expect(visible()).toEqual(['Hel']);
    overlay.showLive({ type: 'final', text: 'Hello', ...times, ...line });
    expect(visible()).toEqual(['Bonjour', '你好']);
    overlay.showLive({ type: 'partial', text: 'How', ...times });
    expect(visible()).toEqual(['How']);
    overlay.showLive({ type: 'final', text: 'How', ...times, ...line });
    vi.advanceTimersByTime(8_000);
    expect(visible()).toEqual([]);
  });

  it("explique une panne dans la langue de l'interface", () => {
    const { overlay, visible } = open();
    overlay.setErrorStatus('offline');
    expect(visible()[0]).toContain('Ouvre SubTranslateAI');
    overlay.applySettings({ ...DEFAULT_SETTINGS, locale: 'en' });
    expect(visible()[0]).toContain('Open SubTranslateAI');
  });

  it('garde un message bref affiché même si la réplique se termine', () => {
    const { overlay, visible } = open();
    overlay.showTranslation(line);
    overlay.notify('saved');
    overlay.clearText();
    overlay.setStatus(null);
    expect(visible()).toHaveLength(1);
    vi.advanceTimersByTime(3_000);
    expect(visible()).toEqual([]);
  });

  it('se cale sur la vidéo, ou sur la fenêtre si elle est hors de vue', () => {
    const { overlay, host } = open();
    overlay.follow({ top: 50, left: 20, right: innerWidth - 300, bottom: innerHeight - 100 });
    expect(host.style.inset).toBe('50px 300px 100px 20px');
    overlay.follow({ top: -900, left: 0, right: innerWidth, bottom: -400 });
    expect(host.style.inset).toBe('0px');
  });

  it('suit le lecteur en plein écran', () => {
    const { host } = open();
    const player = document.createElement('div');
    document.body.append(player);
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: player });
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(host.parentElement).toBe(player);
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
  });
});
