import type { ServerErrorKind } from '../client/server-client';
import { errorKey, translator, uiLanguage, type Key, type Translate } from '../i18n';
import type {
  DiagnosticReport,
  ExtensionSettings,
  LiveEvent,
  Ruby,
  TranslatedLine,
} from '../types';

/** En dessous de ce délai, la traduction arrive avant qu'on ait besoin de montrer l'original. */
const PENDING_DELAY_MS = 180;
const NOTICE_MS = 2_200;

type Shown = Pick<TranslatedLine, 'lines' | 'readings'>;

export class SubtitleOverlay {
  private readonly host: HTMLDivElement;
  private readonly lines: HTMLDivElement[];
  private readonly sourceLine: HTMLDivElement;
  private readonly statusLine: HTMLDivElement;
  private readonly noticeLine: HTMLDivElement;
  private readonly debugPanel: HTMLDivElement;
  private readonly debugTitle: HTMLElement;
  private readonly debugText: HTMLPreElement;
  private readonly copyButton: HTMLButtonElement;
  private settings: ExtensionSettings | null = null;
  private shown: Shown | null = null;
  private statusKey: Key | null = null;
  private t: Translate = translator('en');
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private mounted = false;
  private readonly fullscreenHandler = (): void => this.attach();

  /** `preview` affiche les sous-titres dans un cadre (page de réglages) au lieu de la page entière. */
  constructor(
    private readonly documentRoot: Document = document,
    private readonly preview?: HTMLElement,
  ) {
    this.host = this.element('div');
    this.host.dataset.subtranslate = 'overlay';
    this.host.style.cssText = `all: initial; position: ${preview ? 'absolute' : 'fixed'}; inset: 0; container-type: size; pointer-events: none; z-index: 2147483647;`;
    const shadow = this.host.attachShadow({ mode: 'open' });

    const style = this.element('style');
    style.textContent = CSS;
    const stage = this.element('div', 'stage');
    stage.setAttribute('aria-live', 'polite');
    this.sourceLine = this.element('div', 'line source');
    this.lines = [this.element('div', 'line c1'), this.element('div', 'line c2')];
    this.statusLine = this.element('div', 'status');
    this.statusLine.setAttribute('role', 'status');
    this.noticeLine = this.element('div', 'status');
    const all = [this.sourceLine, ...this.lines, this.statusLine, this.noticeLine];
    for (const line of all) line.hidden = true;
    stage.append(...all);

    this.debugPanel = this.element('div', 'debug');
    this.debugPanel.hidden = true;
    this.debugTitle = this.element('strong');
    this.debugText = this.element('pre');
    this.copyButton = this.element('button');
    this.copyButton.type = 'button';
    this.copyButton.addEventListener('click', () => void this.copyDiagnostics());
    this.debugPanel.append(this.debugTitle, this.copyButton, this.debugText);
    shadow.append(style, stage, this.debugPanel);
  }

  mount(): void {
    if (this.mounted) return;
    this.mounted = true;
    this.documentRoot.addEventListener('fullscreenchange', this.fullscreenHandler);
    this.attach();
  }

  destroy(): void {
    this.mounted = false;
    this.documentRoot.removeEventListener('fullscreenchange', this.fullscreenHandler);
    this.clearText();
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.host.remove();
  }

  /** Cale les sous-titres sur l'image, et non sur la fenêtre, quand la vidéo n'occupe qu'une partie de la page. */
  follow(video: Pick<DOMRect, 'top' | 'left' | 'right' | 'bottom'> | null): void {
    const { innerWidth, innerHeight } = window;
    const top = Math.max(0, video?.top ?? 0);
    const left = Math.max(0, video?.left ?? 0);
    const right = Math.max(0, innerWidth - (video?.right ?? innerWidth));
    const bottom = Math.max(0, innerHeight - (video?.bottom ?? innerHeight));
    const visible = innerWidth - left - right > 200 && innerHeight - top - bottom > 120;
    const inset = visible
      ? [top, right, bottom, left].map((px) => `${Math.round(px)}px`).join(' ')
      : '0px';
    if (this.host.style.inset !== inset) this.host.style.inset = inset;
  }

  setActive(active: boolean): void {
    this.host.style.display = active ? 'block' : 'none';
  }

  applySettings(settings: ExtensionSettings): void {
    this.settings = settings;
    this.t = translator(uiLanguage(settings));
    const { style } = this.host;
    style.setProperty('--size', `${settings.fontSize * (this.preview ? 0.62 : 1)}px`);
    style.setProperty('--bottom', `${settings.verticalPosition}%`);
    style.setProperty('--box', `rgb(0 0 0 / ${settings.backgroundOpacity})`);
    // Sans fond, seul un contour garde le texte lisible sur une image claire.
    style.setProperty('--shadow', settings.backgroundOpacity < 0.6 ? OUTLINE : 'none');
    this.debugPanel.hidden = !settings.debug;
    this.debugTitle.textContent = this.t('diagnostics');
    this.copyButton.textContent = this.t('copy');
    if (this.statusKey) write(this.statusLine, this.t(this.statusKey));
    if (this.shown) this.drawLines();
  }

  /** L'original n'apparaît que si la traduction se fait attendre, pour éviter un clignotement. */
  showPendingSource(text: string): void {
    this.clearText();
    this.pendingTimer = setTimeout(() => write(this.sourceLine, text), PENDING_DELAY_MS);
  }

  showTranslation(line: Shown): void {
    this.stopTimers();
    this.shown = line;
    write(this.sourceLine, '');
    this.drawLines();
    this.setStatus(null);
  }

  showLive(event: LiveEvent): void {
    switch (event.type) {
      case 'ready':
        this.notify('listening');
        break;
      case 'partial':
        // Le début d'une nouvelle phrase remplace la traduction précédente.
        if (this.hideTimer) this.clearText();
        write(this.sourceLine, event.text);
        break;
      case 'final':
        this.showTranslation(event);
        this.hideTimer = setTimeout(() => this.clearText(), readingTime(event));
        break;
      case 'error':
        this.setStatus(null);
        write(this.statusLine, event.message);
        break;
      case 'stopped':
        this.clearText();
        this.notify('listenEnded');
    }
  }

  clearText(): void {
    this.stopTimers();
    this.shown = null;
    for (const line of [this.sourceLine, ...this.lines]) write(line, '');
  }

  setStatus(key: Key | null): void {
    this.statusKey = key;
    write(this.statusLine, key ? this.t(key) : '');
  }

  setErrorStatus(kind: ServerErrorKind): void {
    this.setStatus(errorKey(kind));
  }

  /** Message bref, par exemple « Réplique gardée » : il reste visible même si la réplique change. */
  notify(key: Key, ms = NOTICE_MS): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    write(this.noticeLine, this.t(key));
    this.noticeTimer = setTimeout(() => write(this.noticeLine, ''), ms);
  }

  setDiagnostics(report: DiagnosticReport): void {
    if (this.settings?.debug) this.debugText.textContent = JSON.stringify(report, null, 2);
  }

  private drawLines(): void {
    const targets = this.settings?.targets ?? [];
    this.lines.forEach((line, index) => {
      const code = targets[index];
      const text = code ? (this.shown?.lines[code] ?? '') : '';
      line.lang = code ?? '';
      const reading = this.settings?.pinyin && code ? this.shown?.readings?.[code] : undefined;
      write(line, text, reading);
    });
  }

  private stopTimers(): void {
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.pendingTimer = this.hideTimer = null;
  }

  private attach(): void {
    if (!this.mounted) return;
    const target =
      this.preview ?? this.documentRoot.fullscreenElement ?? this.documentRoot.documentElement;
    if (this.host.parentElement !== target) target.append(this.host);
  }

  private async copyDiagnostics(): Promise<void> {
    await navigator.clipboard.writeText(this.debugText.textContent ?? '').catch(() => undefined);
    this.copyButton.textContent = this.t('copied');
    setTimeout(() => (this.copyButton.textContent = this.t('copy')), 1_500);
  }

  private element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className = '',
  ): HTMLElementTagNameMap[K] {
    const element = this.documentRoot.createElement(tag);
    element.className = className;
    return element;
  }
}

/** Temps de lecture confortable, en restant au moins aussi long que la réplique dite. */
function readingTime(event: {
  startMs: number;
  endMs: number;
  lines: Record<string, string>;
}): number {
  const longest = Math.max(0, ...Object.values(event.lines).map((text) => text.length));
  return Math.min(8_000, Math.max(2_000, event.endMs - event.startMs, longest * 60));
}

/** Le texte vient d'une page web ou d'un modèle : il n'est jamais interprété comme du HTML. */
function write(line: HTMLElement, text: string, reading?: readonly Ruby[]): void {
  line.hidden = !text;
  line.classList.toggle('read', Boolean(text && reading?.length));
  const box = line.ownerDocument.createElement('span');
  if (!reading?.length) box.textContent = text;
  for (const [part, sound] of reading ?? []) {
    if (!sound) {
      box.append(part);
      continue;
    }
    const ruby = line.ownerDocument.createElement('ruby');
    const rt = line.ownerDocument.createElement('rt');
    rt.textContent = sound;
    ruby.append(part, rt);
    box.append(ruby);
  }
  line.replaceChildren(...(text ? [box] : []));
}

const OUTLINE = '0 0 3px #000, 0 0 3px #000, 0 2px 4px #000, 1px 1px 1px #000, -1px -1px 1px #000';

const CSS = `
  *, *::before { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .stage {
    position: absolute;
    left: 50%;
    bottom: max(var(--bottom, 10%), env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%);
    display: grid;
    justify-items: center;
    gap: 0.35em;
    width: max-content;
    max-width: min(92%, 1100px);
    font: 500 min(var(--size, 30px), 5.2cqw)/1.5 "Atkinson Hyperlegible Next", "Segoe UI",
      system-ui, "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", sans-serif;
    text-align: center;
  }
  .line { max-width: 100%; overflow-wrap: anywhere; text-wrap: balance; text-shadow: var(--shadow, none); }
  .line > span {
    padding: 0.1em 0.42em;
    background: var(--box, rgb(0 0 0 / 0.85));
    -webkit-box-decoration-break: clone;
    box-decoration-break: clone;
  }
  .c1 { color: #ffd93b; }
  .c2 { color: #2fd3ee; }
  .source { color: #fff; font-size: 0.8em; }
  .read { line-height: 2.2; }
  .read > span { padding-top: 0.6em; }
  rt { font-size: 0.5em; font-weight: 400; }
  .status { padding: 0.35em 0.8em; background: #000; color: #fff; font-size: max(13px, 0.5em); }
  .debug {
    position: fixed;
    top: 12px;
    right: 12px;
    width: min(430px, calc(100vw - 24px));
    padding: 12px;
    background: #14161b;
    color: #eef0f3;
    font: 12px/1.45 Consolas, monospace;
    pointer-events: auto;
  }
  .debug pre { max-height: 44vh; margin: 8px 0 0; overflow: auto; white-space: pre-wrap; user-select: text; }
  .debug button { float: right; padding: 4px 10px; border: 0; background: #fff; color: #14161b; font: inherit; cursor: pointer; }
`;
