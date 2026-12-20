import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
import './style.css';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  api,
  type Language,
  type Line,
  type Model,
  type Phrase,
  type Prefs,
  type Status,
} from './api';
import { h, icon, ruby, type Icon } from './dom';
import { locale, setLocale, size, t } from './i18n';

type Page = 'home' | 'files' | 'phrases' | 'settings';
const PAGES: Page[] = ['home', 'files', 'phrases', 'settings'];
const VIDEO = [
  'mp4',
  'm4v',
  'mkv',
  'webm',
  'mov',
  'avi',
  'wmv',
  'ts',
  'mp3',
  'm4a',
  'aac',
  'wav',
  'flac',
  'ogg',
  'opus',
  'wma',
];
const SUBTITLES = ['srt', 'vtt', 'ass', 'ssa'];

interface Task {
  id: number;
  path: string;
  step: 'waiting' | 'listening' | 'translating' | 'done' | 'failed';
  ratio: number;
  note: string;
  output?: string;
}

const root = document.querySelector<HTMLDivElement>('#app')!;
const main = h('main', { tabindex: '-1' });
const toast = h('div', { class: 'toast', role: 'status' });
let page: Page = 'home';
let prefs: Prefs;
let status: Status;
let languages: Language[] = [];
let phrases: Phrase[] = [];
let autostart = false;
let keepSource = false;
let tryText = '';
let tryLine: Line | null = null;
let tryRun = 0;
const tasks: Task[] = [];
let working = false;

const name = (path: string): string => path.split(/[\\/]/).pop() ?? path;
const native = (code: string): string => languages.find((l) => l.code === code)?.native ?? code;
const model = (kind: Model['kind']): Model | undefined =>
  status.models.find((m) => m.kind === kind && m.selected);

let toastTimer = 0;
function say(text: string): void {
  toast.textContent = text;
  toast.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('on'), 5000);
}
async function attempt(work: Promise<unknown>): Promise<boolean> {
  try {
    await work;
    return true;
  } catch (error) {
    say(t('failed', { reason: String(error) }));
    return false;
  }
}

async function savePrefs(change: Partial<Prefs>): Promise<void> {
  const next = { ...prefs, ...change };
  if (!(await attempt(api.setPrefs(next)))) return render();
  prefs = next;
  applyLook();
  await refresh();
  render();
}

function applyLook(): void {
  setLocale(prefs.locale);
  if (prefs.theme) document.documentElement.dataset.theme = prefs.theme;
  else delete document.documentElement.dataset.theme;
}

// ---------------------------------------------------------------- Accueil

function caption(code: string, index: number): HTMLElement | null {
  const text = tryLine?.lines[code];
  if (!text) return null;
  const reading = tryLine?.readings?.[code];
  return h(
    'p',
    { class: `caption c${index + 1}`, lang: code },
    h('span', {}, reading ? ruby(reading) : text),
  );
}

let tryTimer = 0;
function scheduleTry(delay: number): void {
  clearTimeout(tryTimer);
  const run = ++tryRun;
  tryTimer = window.setTimeout(async () => {
    const text = tryText.trim() || t('sample');
    const screen = document.querySelector('.screen');
    screen?.setAttribute('aria-busy', 'true');
    let failure = '';
    try {
      const line = await api.translate(text, prefs.targets);
      if (run !== tryRun) return;
      tryLine = line;
    } catch (error) {
      if (run !== tryRun) return;
      failure = String(error);
    }
    screen?.removeAttribute('aria-busy');
    drawCaptions(failure);
  }, delay);
}
function drawCaptions(failure = ''): void {
  const box = document.querySelector('.captions');
  if (!box) return;
  const lines = prefs.targets.map(caption).filter((c): c is HTMLElement => c !== null);
  box.replaceChildren(...(failure ? [h('p', { class: 'screen-error' }, failure)] : lines));
}

function languageSelect(index: 0 | 1): HTMLElement {
  const label = t(index === 0 ? 'first' : 'second');
  const other = prefs.targets[1 - index];
  const options = languages
    .filter((l) => l.code !== other)
    .map((l) =>
      h('option', { value: l.code, selected: l.code === prefs.targets[index] }, l.native),
    );
  if (index === 1)
    options.unshift(h('option', { value: '', selected: !prefs.targets[1] }, t('none')));
  const onchange = (event: Event): void => {
    const value = (event.target as HTMLSelectElement).value;
    const targets = [...prefs.targets];
    if (value) targets[index] = value;
    else targets.length = 1;
    void savePrefs({ targets }).then(() => scheduleTry(0));
  };
  return h(
    'label',
    { class: `pick c${index + 1}` },
    h('span', {}, label),
    h('select', { onchange }, ...options),
  );
}

function installer(m: Model, primary = true): HTMLElement {
  const kind = primary ? 'primary' : '';
  if (m.install && !m.install.error) {
    const ratio = m.install.done / m.install.total;
    const bar = h('progress', { max: 1, value: ratio, 'aria-label': m.name });
    const text = t('downloading', { done: size(m.install.done), total: size(m.install.total) });
    return h(
      'div',
      { class: 'installing' },
      bar,
      h('span', { class: 'muted num' }, text),
      h('button', { onclick: () => void attempt(api.pause(m.id)).then(tick) }, t('pause')),
    );
  }
  const label = m.install?.error ? t('resume') : `${t('install')} (${size(m.bytes)})`;
  return h(
    'div',
    { class: 'installing' },
    h('button', { class: kind, onclick: () => void attempt(api.install(m.id)).then(tick) }, label),
    m.install?.error && h('span', { class: 'bad' }, m.install.error),
  );
}

function engineText(): [tone: string, title: string, detail: string] {
  const where = status.gpu
    ? t('onGpu', { gpu: status.gpu[0].replace('NVIDIA GeForce ', '') })
    : t('onCpu');
  const label = `${model('translate')?.name ?? ''} ${where}`;
  switch (status.translator.state) {
    case 'ready':
      return ['good', t('engineReady'), label];
    case 'starting':
      return ['wait', t('engineStarting'), label];
    case 'failed':
      return ['bad', t('engineFailed'), status.translator.reason];
    default:
      return ['', t('engineStopped'), label];
  }
}
function extensionText(): [tone: string, title: string] {
  if (status.serverError) return ['bad', t('portBusy', { reason: status.serverError })];
  const seen = status.extensionSeen;
  if (seen === null) return ['', t('extensionMissing')];
  if (seen < 120) return ['good', t('extensionSeen')];
  return ['', t('extensionIdle', { minutes: Math.round(seen / 60) })];
}

function facts(): HTMLElement {
  const [engineTone, engineTitle, engineDetail] = engineText();
  const [extensionTone, extensionTitle] = extensionText();
  return h(
    'dl',
    { class: 'facts' },
    h(
      'div',
      {},
      h('dt', {}, t('engine')),
      h('dd', { class: engineTone }, engineTitle),
      h('dd', { class: 'muted' }, engineDetail),
    ),
    h(
      'div',
      {},
      h('dt', {}, t('extension')),
      h('dd', { class: extensionTone }, extensionTitle),
      h(
        'dd',
        {},
        h('button', { class: 'link', onclick: () => void extensionGuide() }, t('extensionInstall')),
      ),
    ),
    h(
      'div',
      {},
      h('dt', {}, t('memory')),
      h(
        'dd',
        { class: 'muted' },
        status.remembered
          ? t('memoryText', { n: status.remembered.toLocaleString(locale) })
          : t('memoryEmpty'),
      ),
    ),
  );
}

function home(): HTMLElement[] {
  const translator = model('translate');
  const ready = translator?.installed;
  const swap = (): void =>
    void savePrefs({ targets: [...prefs.targets].reverse() }).then(() => drawCaptions());
  const input = h('input', {
    class: 'try',
    value: tryText,
    placeholder: t('sample'),
    maxlength: 400,
    'aria-label': t('tryPlaceholder'),
    oninput: (event: Event) => {
      tryText = (event.target as HTMLInputElement).value;
      scheduleTry(350);
    },
  });
  const screen = ready
    ? h(
        'section',
        { class: 'screen' },
        input,
        h('div', { class: 'captions', 'aria-live': 'polite' }),
      )
    : h(
        'section',
        { class: 'screen setup' },
        h('h1', {}, t('setupTitle')),
        h('p', {}, t('setupText')),
        translator && installer(translator),
      );
  return [
    screen,
    h(
      'div',
      { class: 'pair' },
      languageSelect(0),
      h(
        'button',
        {
          class: 'icon',
          title: t('swap'),
          'aria-label': t('swap'),
          disabled: prefs.targets.length < 2,
          onclick: swap,
        },
        icon('swap'),
      ),
      languageSelect(1),
    ),
    ready && !autostart && !prefs.startupAsked ? startupOffer() : null,
    facts(),
  ].filter((part): part is HTMLElement => part !== null);
}

function startupOffer(): HTMLElement {
  const answer = async (enable: boolean): Promise<void> => {
    if (enable && !(await attempt(api.setAutostart(true)))) return;
    autostart ||= enable;
    await savePrefs({ startupAsked: true });
  };
  return h(
    'div',
    { class: 'notice' },
    h('p', {}, t('startupAsk')),
    h(
      'div',
      { class: 'row' },
      h('button', { class: 'primary', onclick: () => void answer(true) }, t('startupYes')),
      h('button', { onclick: () => void answer(false) }, t('startupNo')),
    ),
  );
}

async function extensionGuide(): Promise<void> {
  let path = '';
  if (!(await attempt(api.extensionDir(false).then((p) => (path = p))))) return;
  const copy = h(
    'button',
    {
      onclick: () =>
        void navigator.clipboard.writeText(path).then(() => (copy.textContent = t('copied'))),
    },
    t('copy'),
  );
  dialog(
    h('h2', {}, t('extTitle')),
    h(
      'ol',
      {},
      h('li', {}, t('ext1')),
      h('li', {}, t('ext2')),
      h('li', {}, t('ext3'), h('code', {}, path)),
    ),
    h(
      'div',
      { class: 'row' },
      copy,
      h('button', { onclick: () => void attempt(api.extensionDir(true)) }, t('openFolder')),
    ),
  );
}

function dialog(...content: Node[]): HTMLDialogElement {
  const box = h('dialog', {}, ...content);
  box.append(
    h(
      'button',
      { class: 'icon x', 'aria-label': t('close'), onclick: () => box.close() },
      icon('close'),
    ),
  );
  box.addEventListener('close', () => box.remove());
  document.body.append(box);
  box.showModal();
  return box;
}

// --------------------------------------------------------------- Fichiers

function addFiles(paths: string[]): void {
  for (const path of paths) {
    const extension = path.split('.').pop()?.toLowerCase() ?? '';
    if ([...VIDEO, ...SUBTITLES].includes(extension))
      tasks.unshift({ id: Date.now() + tasks.length, path, step: 'waiting', ratio: 0, note: '' });
  }
  render();
  void work();
}

async function work(): Promise<void> {
  if (working) return;
  working = true;
  for (let task = next(); task; task = next()) {
    try {
      task.step = 'translating';
      const output = await api.processFile(task.id, task.path, prefs.targets, keepSource);
      task.step = 'done';
      task.output = output.path;
      task.note =
        t('done', { n: output.cues }) +
        (output.missed ? `, ${t('missed', { n: output.missed })}` : '');
    } catch (error) {
      task.step = 'failed';
      task.note = String(error);
    }
    if (page === 'files') render();
  }
  working = false;
}
const next = (): Task | undefined => tasks.findLast((task) => task.step === 'waiting');

function taskRow(task: Task): HTMLElement {
  const label = {
    waiting: t('waiting'),
    listening: t('listening'),
    translating: t('translatingFile'),
    done: task.note,
    failed: task.note,
  }[task.step];
  const busy = task.step === 'listening' || task.step === 'translating';
  return h(
    'li',
    { 'data-id': task.id },
    h('span', { class: 'file', title: task.path }, name(task.path)),
    h('span', { class: task.step === 'failed' ? 'bad' : 'muted' }, label),
    busy && h('progress', { max: 1, value: task.ratio, 'aria-label': label }),
    task.output &&
      h(
        'button',
        { class: 'link', onclick: () => void attempt(api.reveal(task.output!)) },
        t('show'),
      ),
  );
}

function filesPage(): HTMLElement[] {
  const listener = model('listen');
  const choose = async (): Promise<void> => {
    const picked = await open({
      multiple: true,
      filters: [{ name: 'SRT, VTT, ASS, MP4, MKV…', extensions: [...SUBTITLES, ...VIDEO] }],
    });
    if (picked) addFiles(picked);
  };
  return [
    h(
      'section',
      { class: 'drop' },
      h('h1', {}, t('dropTitle')),
      h('p', {}, t('dropText')),
      h('button', { class: 'primary', onclick: () => void choose() }, t('choose')),
    ),
    h(
      'div',
      { class: 'options' },
      h(
        'p',
        { class: 'langs' },
        ...prefs.targets.map((code, i) => h('span', { class: `tag c${i + 1}` }, native(code))),
      ),
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: keepSource,
          onchange: (e: Event) => (keepSource = (e.target as HTMLInputElement).checked),
        }),
        t('keepSource'),
      ),
      h('p', { class: 'muted' }, t('outputNote')),
    ),
    ...(listener && !listener.installed
      ? [
          h(
            'div',
            { class: 'notice' },
            h('p', {}, t('needListener', { size: size(listener.bytes) })),
            installer(listener, false),
          ),
        ]
      : []),
    h('ul', { class: 'tasks' }, ...tasks.map(taskRow)),
  ];
}

// ---------------------------------------------------------------- Phrases

function phrasesPage(): HTMLElement[] {
  if (!phrases.length)
    return [
      h(
        'section',
        { class: 'empty' },
        h('h1', {}, t('phrasesEmpty')),
        h('p', {}, t('phrasesEmptyText')),
      ),
    ];
  const list = h('ul', { class: 'phrases' });
  const draw = (filter: string): void => {
    const wanted = filter.toLowerCase();
    const shown = phrases.filter((p) =>
      `${p.source} ${p.target} ${p.title}`.toLowerCase().includes(wanted),
    );
    list.replaceChildren(...shown.map(phraseRow));
  };
  draw('');
  const exportAll = async (): Promise<void> => {
    const path = await save({
      defaultPath: 'SubTranslateAI-anki.txt',
      filters: [{ name: 'Anki', extensions: ['txt'] }],
    });
    if (path) await attempt(api.exportPhrases(path).then((n) => say(t('exported', { n }))));
  };
  return [
    h(
      'div',
      { class: 'bar' },
      h('input', {
        type: 'search',
        placeholder: t('search'),
        'aria-label': t('search'),
        oninput: (e: Event) => draw((e.target as HTMLInputElement).value),
      }),
      h('button', { onclick: () => void exportAll() }, t('exportAnki')),
    ),
    list,
  ];
}
const clock = (ms: number): string => {
  const [h, m, s] = [ms / 3.6e6, (ms / 6e4) % 60, (ms / 1e3) % 60].map(Math.floor) as [
    number,
    number,
    number,
  ];
  const two = (n: number): string => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
};
function phraseRow(p: Phrase): HTMLElement {
  const read = (code: string, text: string): Node | string =>
    code === 'zh' && p.reading.length ? ruby(p.reading) : text;
  const remove = async (): Promise<void> => {
    if (!(await attempt(api.deletePhrase(p.id)))) return;
    phrases = phrases.filter((other) => other.id !== p.id);
    render();
  };
  return h(
    'li',
    {},
    h('p', { class: 'said', lang: p.sourceLang }, read(p.sourceLang, p.source)),
    h('p', { class: 'meant', lang: p.targetLang }, read(p.targetLang, p.target)),
    h(
      'p',
      { class: 'muted' },
      p.title,
      ' ',
      p.linked &&
        h(
          'button',
          { class: 'link', onclick: () => void attempt(api.openPhrase(p.id)) },
          t('watch', { time: clock(p.timeMs) }),
        ),
      ' ',
      h('button', { class: 'link', onclick: () => void remove() }, t('delete')),
    ),
  );
}

// --------------------------------------------------------------- Réglages

function modelRow(m: Model): HTMLElement {
  const total = status.gpu?.[1] ?? 0;
  const tight = total > 0 && m.vramMb + 1200 > total;
  const use = (): void =>
    void savePrefs(m.kind === 'translate' ? { translateModel: m.id } : { listenModel: m.id });
  const remove = (): void => {
    const box = dialog(
      h('p', {}, t('removeConfirm', { name: m.name })),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'danger',
            onclick: () => {
              box.close();
              void attempt(api.remove(m.id)).then(tick);
            },
          },
          t('remove'),
        ),
        h('button', { onclick: () => box.close() }, t('cancel')),
      ),
    );
  };
  return h(
    'li',
    { class: m.selected ? 'model on' : 'model' },
    h(
      'div',
      {},
      h('h3', {}, m.name),
      h('p', {}, t(m.id)),
      h('p', { class: 'muted' }, `${size(m.bytes)}, ${t('vram', { size: size(m.vramMb * 1e6) })}`),
      tight && h('p', { class: 'bad' }, t('tooBig', { size: size(total * 1e6) })),
    ),
    m.installed
      ? h(
          'div',
          { class: 'row' },
          m.selected
            ? h('span', { class: 'good' }, t('inUse'))
            : h('button', { onclick: use }, t('use')),
          h('button', { class: 'link', onclick: remove }, t('remove')),
        )
      : installer(m, false),
  );
}

function choice(
  label: string,
  value: string,
  options: [string, string][],
  onpick: (value: string) => void,
  hint?: string,
): HTMLElement {
  const select = h('select', {
    onchange: (e: Event) => onpick((e.target as HTMLSelectElement).value),
  });
  select.append(
    ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)),
  );
  return h(
    'label',
    { class: 'setting' },
    h('span', {}, label, hint && h('small', { class: 'muted' }, hint)),
    select,
  );
}

function settingsPage(): HTMLElement[] {
  const rows = (kind: Model['kind']): HTMLElement =>
    h('ul', { class: 'models' }, ...status.models.filter((m) => m.kind === kind).map(modelRow));
  const changeDir = async (): Promise<void> => {
    const dir = await open({ directory: true, defaultPath: status.modelsDir });
    if (dir) await savePrefs({ modelsDir: dir });
  };
  const toggleStart = async (event: Event): Promise<void> => {
    const enabled = (event.target as HTMLInputElement).checked;
    if (await attempt(api.setAutostart(enabled))) autostart = enabled;
    else render();
  };
  return [
    h('section', {}, h('h2', {}, t('translator')), rows('translate')),
    h(
      'section',
      {},
      h('h2', {}, t('listener')),
      h('p', { class: 'muted' }, t('listenerText')),
      rows('listen'),
    ),
    h(
      'section',
      {},
      h('h2', {}, t('general')),
      choice(
        t('language'),
        prefs.locale ?? '',
        [
          ['', t('auto')],
          ['fr', 'Français'],
          ['en', 'English'],
        ],
        (v) => void savePrefs({ locale: v || null }),
      ),
      choice(
        t('theme'),
        prefs.theme ?? '',
        [
          ['', t('auto')],
          ['light', t('light')],
          ['dark', t('dark')],
        ],
        (v) => void savePrefs({ theme: v || null }),
      ),
      h(
        'label',
        { class: 'setting' },
        h('span', {}, t('startup'), h('small', { class: 'muted' }, t('startupText'))),
        h('input', {
          type: 'checkbox',
          checked: autostart,
          onchange: (e: Event) => void toggleStart(e),
        }),
      ),
      choice(
        t('idle'),
        String(prefs.idleMinutes),
        [5, 15, 30, 60].map((n) => [String(n), t('minutes', { n })]),
        (v) => void savePrefs({ idleMinutes: Number(v) }),
      ),
    ),
    h(
      'section',
      {},
      h('h2', {}, t('storage')),
      h(
        'div',
        { class: 'setting' },
        h('span', {}, t('modelsDir'), h('small', { class: 'muted path' }, status.modelsDir)),
        h(
          'span',
          { class: 'row' },
          status.freeBytes !== null &&
            h('span', { class: 'muted num' }, t('free', { size: size(status.freeBytes) })),
          h('button', { onclick: () => void attempt(api.openModelsDir()) }, t('openFolder')),
          h('button', { onclick: () => void changeDir() }, t('change')),
        ),
      ),
      h(
        'div',
        { class: 'setting' },
        h(
          'span',
          {},
          t('memory'),
          h(
            'small',
            { class: 'muted' },
            t('memoryText', { n: status.remembered.toLocaleString(locale) }),
          ),
        ),
        h(
          'button',
          {
            disabled: !status.remembered,
            onclick: () =>
              void attempt(api.forget().then((n) => say(t('forgotten', { n })))).then(tick),
          },
          t('forget'),
        ),
      ),
      h('p', { class: 'muted' }, t('privacy')),
      h('p', { class: 'muted num' }, `SubTranslateAI ${status.version}`),
    ),
  ];
}

// --------------------------------------------------------------- Structure

function render(): void {
  const pages = { home, files: filesPage, phrases: phrasesPage, settings: settingsPage };
  const link = (p: Page): HTMLElement =>
    h(
      'button',
      { 'aria-current': p === page ? 'page' : undefined, onclick: () => void go(p) },
      icon(p as Icon),
      h('span', {}, t(p)),
    );
  const scroll = main.scrollTop;
  main.className = page;
  main.replaceChildren(...pages[page]());
  main.scrollTop = scroll;
  const brand = h(
    'div',
    { class: 'brand' },
    h('img', { src: '/logo.svg', alt: '', width: 32, height: 32 }),
    h('span', {}, 'SubTranslateAI'),
  );
  root.replaceChildren(h('nav', {}, brand, ...PAGES.map(link)), main, toast);
  if (page === 'home') drawCaptions();
}

async function go(target: Page): Promise<void> {
  page = target;
  if (target === 'phrases') await attempt(api.phrases().then((all) => (phrases = all)));
  if (target === 'settings') await attempt(api.autostart().then((on) => (autostart = on)));
  main.scrollTop = 0;
  render();
  if (target === 'home' && !tryLine) scheduleTry(0);
}

async function refresh(): Promise<void> {
  status = await api.status();
}

let lastShape = '';
/** Ne redessine que ce qui change, pour ne jamais voler le focus ou fermer une liste ouverte. */
async function tick(): Promise<void> {
  const before = model('translate')?.installed;
  await refresh();
  const { translator, models, extensionSeen, serverError, remembered, freeBytes } = status;
  const shape = JSON.stringify([
    translator,
    models,
    serverError,
    remembered,
    Math.round((extensionSeen ?? -60) / 60),
    Math.round((freeBytes ?? 0) / 1e9),
  ]);
  if (shape === lastShape) return;
  lastShape = shape;
  if (before !== model('translate')?.installed) {
    render();
    return void scheduleTry(0);
  }
  if (page === 'home' && before) document.querySelector('.facts')?.replaceWith(facts());
  else if (page !== 'phrases' && document.activeElement?.tagName !== 'SELECT') render();
}

async function start(): Promise<void> {
  [prefs, languages] = await Promise.all([api.prefs(), api.languages()]);
  await refresh();
  autostart = await api.autostart().catch(() => true);
  applyLook();
  render();
  if (model('translate')?.installed) scheduleTry(0);
  setInterval(() => void (document.hidden || tick().catch(() => undefined)), 1500);

  await listen<{ id: number; step: 'listening' | 'translating'; ratio: number }>(
    'file-progress',
    ({ payload }) => {
      const task = tasks.find((other) => other.id === payload.id);
      if (!task || task.step === 'done') return;
      Object.assign(task, { step: payload.step, ratio: payload.ratio });
      document.querySelector(`.tasks li[data-id="${task.id}"]`)?.replaceWith(taskRow(task));
    },
  );
  await getCurrentWebview().onDragDropEvent(({ payload }) => {
    document.body.classList.toggle('dropping', payload.type === 'enter' || payload.type === 'over');
    document.body.dataset.drop = t('dropNow');
    if (payload.type === 'drop') void go('files').then(() => addFiles(payload.paths));
  });
}

start().catch((error: unknown) => {
  root.textContent = String(error);
});
