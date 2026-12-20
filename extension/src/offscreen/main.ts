import { SERVER_URL } from '../config';
import type { LiveEvent, LiveEventMessage, LiveStart } from '../types';

/** Capte le son de l'onglet, le laisse audible, et l'envoie à l'application locale. */
async function listen({ tabId, streamId, targets, pinyin }: LiveStart): Promise<void> {
  const send = (event: LiveEvent): void => {
    const message: LiveEventMessage = { type: 'LIVE_EVENT', tabId, event };
    void chrome.runtime.sendMessage(message).catch(() => undefined);
  };
  let ended = false;
  const stop = (): void => {
    if (!ended) send({ type: 'stopped' });
    ended = true;
  };

  const audio = { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } };
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: audio as unknown as MediaTrackConstraints,
  });
  stream.getAudioTracks()[0]?.addEventListener('ended', stop);

  // Chrome coupe le son d'un onglet capté : on le rejoue ici, sans le modifier.
  const speakers = new AudioContext();
  speakers.createMediaStreamSource(stream).connect(speakers.destination);

  const query = new URLSearchParams({ targets: targets.join(','), romanize: String(pinyin) });
  const socket = new WebSocket(`${SERVER_URL.replace('http', 'ws')}/v2/listen?${query.toString()}`);
  socket.binaryType = 'arraybuffer';
  socket.onmessage = ({ data }) => send(JSON.parse(String(data)) as LiveEvent);
  socket.onclose = stop;
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('Application fermée'));
  });

  const recorder = new AudioContext({ sampleRate: 16_000 });
  await recorder.audioWorklet.addModule(chrome.runtime.getURL('pcm-worklet.js'));
  const pcm = new AudioWorkletNode(recorder, 'pcm', { numberOfOutputs: 0 });
  pcm.port.onmessage = ({ data }) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(data as ArrayBuffer);
  };
  recorder.createMediaStreamSource(stream).connect(pcm);
}

chrome.runtime.onMessage.addListener((message: { type?: string }) => {
  if (message.type !== 'OFFSCREEN_START') return false;
  const start = message as LiveStart;
  listen(start).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    const send = (event: LiveEvent): Promise<unknown> =>
      chrome.runtime.sendMessage({ type: 'LIVE_EVENT', tabId: start.tabId, event });
    void send({ type: 'error', message: reason }).then(() => send({ type: 'stopped' }));
  });
  return false;
});
