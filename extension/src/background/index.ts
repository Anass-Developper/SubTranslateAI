import { callServer, type ServerRequestMessage } from '../client/server-client';
import { loadSettings, saveSettings } from '../storage';
import type { LiveEventMessage, LiveStart } from '../types';

type Message =
  | ServerRequestMessage
  | { type: 'CANCEL_SERVER_REQUEST'; requestId: string }
  | LiveStart
  | { type: 'LIVE_STOP' }
  | LiveEventMessage;

const OFFSCREEN = 'offscreen.html';
const activeRequests = new Map<string, AbortController>();

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'toggle-subtitles') return;
  void loadSettings().then((settings) => saveSettings({ ...settings, enabled: !settings.enabled }));
});

chrome.runtime.onMessage.addListener(
  (message: Message, _sender, reply: (value?: unknown) => void) => {
    switch (message.type) {
      case 'SERVER_REQUEST': {
        const controller = new AbortController();
        activeRequests.set(message.requestId, controller);
        void callServer(message.path, message.body, controller.signal)
          .then(reply)
          .finally(() => activeRequests.delete(message.requestId));
        return true;
      }
      case 'CANCEL_SERVER_REQUEST':
        activeRequests.get(message.requestId)?.abort();
        return false;
      case 'LIVE_START':
        void startLive(message).then(
          () => reply({ ok: true }),
          (error: unknown) => reply({ ok: false, error: String(error) }),
        );
        return true;
      case 'LIVE_STOP':
        void stopLive().then(() => reply({ ok: true }));
        return true;
      case 'LIVE_EVENT':
        void chrome.tabs.sendMessage(message.tabId, message).catch(() => undefined);
        if (message.event.type === 'stopped') void stopLive();
        return false;
      default:
        return false;
    }
  },
);

/** Une seule écoute à la fois : la carte graphique ne suivrait pas plusieurs onglets. */
async function startLive(message: LiveStart): Promise<void> {
  await stopLive();
  await chrome.offscreen.createDocument({
    url: OFFSCREEN,
    reasons: [chrome.offscreen.Reason.USER_MEDIA],
    justification: "Écouter l'onglet choisi pour en écrire les sous-titres sur ce PC.",
  });
  await chrome.storage.session.set({ liveTab: message.tabId });
  await chrome.runtime.sendMessage({ ...message, type: 'OFFSCREEN_START' });
}

async function stopLive(): Promise<void> {
  const { liveTab } = (await chrome.storage.session.get('liveTab')) as { liveTab?: number };
  await chrome.storage.session.remove('liveTab');
  if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
  if (liveTab !== undefined) {
    const stopped: LiveEventMessage = {
      type: 'LIVE_EVENT',
      tabId: liveTab,
      event: { type: 'stopped' },
    };
    await chrome.tabs.sendMessage(liveTab, stopped).catch(() => undefined);
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.get('liveTab').then(({ liveTab }) => {
    if (liveTab === tabId) void stopLive();
  });
});
