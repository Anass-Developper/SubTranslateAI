import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
import '../ui/ui.css';
import { ServerClient, type Language } from '../client/server-client';
import { PLATFORM_NAMES, translator, uiLanguage, type Key } from '../i18n';
import { loadSettings, subscribeToSettings, updateSettings } from '../storage';
import type { ExtensionSettings, PlatformId, TranslatedLine } from '../types';
import { h, languagePair, toggle } from '../ui/dom';
import { SubtitleOverlay } from '../ui/overlay';

const root = document.querySelector<HTMLElement>('#app')!;
const client = new ServerClient();
const SAMPLE: Pick<TranslatedLine, 'lines' | 'readings'> = {
  lines: { fr: "On t'attendait.", en: "We've been waiting for you.", zh: '我们一直在等你。' },
  readings: {
    zh: [
      ['我', 'wǒ'],
      ['们', 'men'],
      ['一', 'yī'],
      ['直', 'zhí'],
      ['在', 'zài'],
      ['等', 'děng'],
      ['你', 'nǐ'],
      ['。', ''],
    ],
  },
};

let settings: ExtensionSettings;
let languages: Language[] = Object.entries({ fr: 'Français', en: 'English', zh: '简体中文' }).map(
  ([code, native]) => ({ code, native }),
);
const stage = h('div', { class: 'stage' });
const preview = new SubtitleOverlay(document, stage);
let sampleRun = 0;

async function change(patch: Partial<ExtensionSettings>, redraw = true): Promise<void> {
  const retranslate = patch.targets !== undefined;
  settings = await updateSettings(patch);
  preview.applySettings(settings);
  if (redraw) render();
  if (retranslate) void drawSample();
}

/** L'exemple est traduit pour de vrai dès qu'une autre langue est choisie. */
async function drawSample(): Promise<void> {
  const run = ++sampleRun;
  preview.showTranslation(SAMPLE);
  if (settings.targets.every((code) => SAMPLE.lines[code])) return;
  const cue = { id: 'sample', text: 'We’ve been waiting for you.', context: [] };
  const request = {
    cues: [cue],
    source: 'en',
    targets: settings.targets,
    priority: 'now',
    romanize: true,
  } as const;
  const [line] = await client.translate({ ...request, cues: [cue] }).catch(() => []);
  if (line && run === sampleRun) preview.showTranslation(line);
}

function range(
  label: string,
  name: 'fontSize' | 'verticalPosition' | 'backgroundOpacity',
  [min, max, step]: [number, number, number],
  show: (value: number) => string,
): HTMLElement {
  const output = h('output', {}, show(settings[name]));
  const input = h('input', {
    type: 'range',
    min,
    max,
    step,
    'aria-label': label,
    oninput: () => {
      output.textContent = show(Number(input.value));
      void change({ [name]: Number(input.value) }, false);
    },
  });
  input.value = String(settings[name]);
  return h('label', { class: 'range' }, h('span', {}, label), input, output);
}

function render(): void {
  const language = uiLanguage(settings);
  const t = translator(language);
  document.documentElement.lang = language;
  const percent = (value: number): string => `${Math.round(value)} %`;
  const flag = (
    name:
      | 'hideNativeSubtitles'
      | 'preloadEnabled'
      | 'pauseOnInitialWarmup'
      | 'debug'
      | 'shortcuts'
      | 'pinyin',
    label: Key,
    hint?: Key,
  ): HTMLElement =>
    toggle(t(label), settings[name], (on) => void change({ [name]: on }), hint && t(hint));
  const platform = (id: PlatformId, label: string): HTMLElement =>
    toggle(
      label,
      settings.platforms[id],
      (on) => void change({ platforms: { ...settings.platforms, [id]: on } }),
    );
  const key = (keys: string, label: Key): HTMLElement =>
    h('div', { class: 'setting' }, h('span', {}, t(label)), h('kbd', {}, keys));
  const locales: [ExtensionSettings['locale'], string][] = [
    ['auto', t('auto')],
    ['fr', 'Français'],
    ['en', 'English'],
  ];
  const locale = h(
    'select',
    { onchange: () => void change({ locale: locale.value as ExtensionSettings['locale'] }) },
    ...locales.map(([value, label]) =>
      h('option', { value, selected: value === settings.locale }, label),
    ),
  );

  root.replaceChildren(
    h('header', {}, h('img', { src: 'icons/logo.svg', alt: '' }), h('h1', {}, 'SubTranslateAI')),
    h(
      'section',
      {},
      h('h2', {}, t('look')),
      stage,
      languagePair(
        languages,
        settings.targets,
        { first: t('first'), second: t('second'), none: t('none'), swap: t('swap') },
        (targets) => void change({ targets }),
      ),
      range(t('size'), 'fontSize', [16, 56, 1], (v) => `${v} px`),
      range(t('position'), 'verticalPosition', [2, 45, 1], percent),
      range(t('background'), 'backgroundOpacity', [0, 1, 0.05], (v) => percent(v * 100)),
      flag('hideNativeSubtitles', 'hideNative'),
    ),
    h(
      'section',
      {},
      h('h2', {}, t('learning')),
      flag('pinyin', 'pinyin', 'pinyinText'),
      flag('shortcuts', 'shortcuts'),
      ...(settings.shortcuts
        ? [
            key('Alt+R', 'replayKey'),
            key('Alt+N', 'nextKey'),
            key('Alt+S', 'saveKey'),
            key('Alt+P', 'pinyinKey'),
          ]
        : []),
      key(language === 'fr' ? 'Alt+Maj+S' : 'Alt+Shift+S', 'toggleKey'),
    ),
    h(
      'section',
      {},
      h('h2', {}, t('sites')),
      ...Object.entries(PLATFORM_NAMES).map(([id, label]) => platform(id as PlatformId, label)),
      platform('generic', t('generic')),
    ),
    h(
      'section',
      {},
      h('h2', {}, t('advanced')),
      flag('preloadEnabled', 'preload', 'preloadText'),
      flag('pauseOnInitialWarmup', 'warmup', 'warmupText'),
      h('label', { class: 'setting' }, h('span', {}, t('language')), locale),
      flag('debug', 'debug'),
    ),
  );
}

async function start(): Promise<void> {
  settings = await loadSettings();
  preview.applySettings(settings);
  preview.mount();
  render();
  void drawSample();
  const known = await client.languages().catch(() => null);
  if (known) {
    languages = known;
    render();
  }
  // Le pinyin peut aussi changer depuis le raccourci ou la fenêtre de l'extension.
  subscribeToSettings((next) => {
    if (JSON.stringify(next) === JSON.stringify(settings)) return;
    settings = next;
    preview.applySettings(next);
    render();
    void drawSample();
  });
}

void start();
