import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
import '../ui/ui.css';
import { ServerClient, type Health, type Language } from '../client/server-client';
import { translator, uiLanguage } from '../i18n';
import { detectPlatform } from '../platforms';
import { activateSiteAccessForCurrentTab } from '../settings/site-access';
import { loadSettings, updateSettings } from '../storage';
import type { ExtensionSettings, LiveStart, PageState } from '../types';
import { h, languagePair, toggle } from '../ui/dom';

const root = document.querySelector<HTMLElement>('#app')!;
const client = new ServerClient();
const FALLBACK: Language[] = [
  { code: 'fr', native: 'Français' },
  { code: 'en', native: 'English' },
  { code: 'zh', native: '简体中文' },
];

let settings: ExtensionSettings;
let health: Health | null = null;
let languages: Language[] = FALLBACK;
let tab: chrome.tabs.Tab | undefined;
let liveTab: number | undefined;
let page: PageState | null = null;
let failure = '';
/** Version de l'application pour laquelle l'extension a déjà été rechargée, sans succès. */
let reloadedFor = '';
const VERSION = chrome.runtime.getManifest().version_name;

/** Chrome garde l'ancienne extension en mémoire quand l'application en installe une nouvelle. */
async function reload(): Promise<void> {
  await chrome.storage.local.set({ reloadedFor: health?.version });
  chrome.runtime.reload();
}

async function change(patch: Partial<ExtensionSettings>): Promise<void> {
  settings = await updateSettings(patch);
  render();
}

/** L'écoute a besoin de l'affichage dans la page, même sur un site jamais activé. */
async function ensureContent(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'PING' });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  }
}

async function startListening(): Promise<void> {
  const tabId = tab?.id;
  if (tabId === undefined) return;
  try {
    await ensureContent(tabId);
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    const { targets, pinyin } = settings;
    const message: LiveStart = { type: 'LIVE_START', tabId, streamId, targets, pinyin };
    const reply = (await chrome.runtime.sendMessage(message)) as { ok: boolean; error?: string };
    if (!reply.ok) throw new Error(reply.error);
    window.close();
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    render();
  }
}

async function stopListening(): Promise<void> {
  await chrome.runtime.sendMessage({ type: 'LIVE_STOP' });
  liveTab = undefined;
  render();
}

function render(): void {
  const t = translator(uiLanguage(settings));
  document.documentElement.lang = uiLanguage(settings);
  const state = !health
    ? h('span', { class: 'bad' }, t('closed'))
    : !health.canTranslate
      ? h('span', { class: 'bad' }, t('noModel'))
      : health.translator.state === 'starting'
        ? h('span', {}, t('starting'))
        : h('span', { class: 'good' }, settings.enabled ? t('on') : t('off'));
  const power = h('input', {
    type: 'checkbox',
    role: 'switch',
    checked: settings.enabled,
    'aria-label': t('on'),
    onchange: () => void change({ enabled: power.checked }),
  });
  const notice = !health ? t('closedText') : !health.canTranslate ? t('noModelText') : failure;

  const url = tab?.url ?? '';
  const onWeb = url.startsWith('https://') || url.startsWith('http://');
  const isGeneric = onWeb && detectPlatform(new URL(url)) === 'generic';
  const listening = liveTab !== undefined;
  const listen = h(
    'div',
    { class: 'listen' },
    listening
      ? h('button', { type: 'button', onclick: () => void stopListening() }, t('listenStop'))
      : h(
          'button',
          {
            type: 'button',
            disabled: !health?.canListen,
            onclick: () => void startListening(),
          },
          t('listen'),
        ),
    h('small', {}, health && !health.canListen ? t('listenNoModel') : t('listenText')),
  );

  const captionsOff = page?.video && !page.reading && !listening;
  const found = captionsOff
    ? h(
        'div',
        { class: 'found off' },
        h('strong', {}, t('captionsOff')),
        h('small', {}, t('captionsOffText')),
      )
    : page?.total && !listening
      ? h(
          'div',
          { class: 'found' },
          h('strong', {}, t('found')),
          h(
            'small',
            {},
            t('foundText')
              .replace('{translated}', String(page.translated))
              .replace('{total}', String(page.total)),
          ),
        )
      : null;

  root.replaceChildren(
    h(
      'header',
      {},
      h('img', { src: 'icons/logo.svg', alt: '' }),
      h('div', {}, h('strong', {}, 'SubTranslateAI'), state),
      power,
    ),
    ...(notice ? [h('p', { class: 'notice' }, notice)] : []),
    ...(health && health.version !== VERSION
      ? [
          h(
            'div',
            { class: 'notice' },
            reloadedFor === health.version ? t('mismatch') : t('update'),
            ...(reloadedFor === health.version
              ? []
              : [h('button', { type: 'button', onclick: () => void reload() }, t('updateButton'))]),
          ),
        ]
      : []),
    languagePair(
      languages,
      settings.targets,
      { first: t('first'), second: t('second'), none: t('none'), swap: t('swap') },
      (targets) => void change({ targets }),
    ),
    ...(settings.targets.includes('zh')
      ? [toggle(t('pinyin'), settings.pinyin, (pinyin) => void change({ pinyin }))]
      : []),
    ...(onWeb && settings.enabled ? [...(found ? [found] : []), listen] : []),
    ...(isGeneric && url.startsWith('https://') && !siteActive
      ? [
          h(
            'div',
            { class: 'listen' },
            h('button', { type: 'button', onclick: () => void activateSite() }, t('site')),
            h('small', {}, t('siteText')),
          ),
        ]
      : []),
    h(
      'footer',
      {},
      h(
        'button',
        { class: 'link', type: 'button', onclick: () => void chrome.runtime.openOptionsPage() },
        t('options'),
      ),
    ),
  );
}

let siteActive = false;
async function activateSite(): Promise<void> {
  try {
    siteActive = (await activateSiteAccessForCurrentTab()).granted;
    failure = '';
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  render();
}

async function readPage(): Promise<PageState | null> {
  if (tab?.id === undefined) return null;
  return chrome.tabs
    .sendMessage<unknown, PageState>(tab.id, { type: 'PING' }, { frameId: 0 })
    .catch(() => null);
}

async function refreshHealth(): Promise<void> {
  const before = JSON.stringify([health, page]);
  [health, page] = await Promise.all([client.health(), readPage()]);
  if (health && languages === FALLBACK) languages = await client.languages().catch(() => FALLBACK);
  // Redessiner fermerait une liste ouverte : on ne le fait que si l'état a changé.
  if (JSON.stringify([health, page]) !== before) render();
}

async function start(): Promise<void> {
  settings = await loadSettings();
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  ({ liveTab } = (await chrome.storage.session.get('liveTab')) as { liveTab?: number });
  ({ reloadedFor = '' } = (await chrome.storage.local.get('reloadedFor')) as {
    reloadedFor?: string;
  });
  if (tab?.url?.startsWith('https://')) {
    siteActive = await chrome.permissions.contains({ origins: [`${new URL(tab.url).origin}/*`] });
  }
  health = await client.health();
  if (health) languages = await client.languages().catch(() => FALLBACK);
  render();
  setInterval(() => void refreshHealth(), 1_500);
}

void start();
