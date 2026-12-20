/**
 * @vitest-environment-options {"url":"https://www.youtube.com/watch?v=test-video"}
 */

import { ServerClientError } from '../src/client/server-client';
import { DEFAULT_SETTINGS } from '../src/config';
import {
  SubtitlePreloadCoordinator,
  selectBestTrack,
  selectPlaybackVideo,
} from '../src/content/subtitle-preload-coordinator';
import type { CapturedSubtitleTrack } from '../src/tracks';
import { fakeClient, translated } from './fake-client';

describe('coordination du préchargement', () => {
  it('sélectionne uniquement la piste qui correspond au texte et au timecode courants', () => {
    const english = track('en', 'Hello', 0, 2_000);
    const french = track('fr', 'Bonjour', 0, 2_000);

    expect(selectBestTrack([french, english], 'Hello', 1_000)?.trackId).toBe('en');
    expect(selectBestTrack([english], 'Hello', 30_000)).toBeNull();
  });

  it('conserve la piste active à score égal', () => {
    const active = track('active', 'This is the complete caption', 0, 2_000);
    const duplicate = {
      ...track('duplicate', 'This is the complete caption', 0, 2_000),
      receivedAt: active.receivedAt + 1_000,
    };

    expect(
      selectBestTrack([duplicate, active], 'This is the complete caption', 1_000, 'active')
        ?.trackId,
    ).toBe('active');
  });

  it("utilise la vidéo principale visible plutôt qu'une petite preview", () => {
    const preview = mediaElement(12, 160, 90);
    const movie = mediaElement(87, 1_280, 720);
    document.body.append(preview, movie);

    expect(selectPlaybackVideo(document)).toBe(movie);
  });

  it('trouve la vidéo de lecture dans un Shadow DOM ouvert', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const movie = mediaElement(42, 1_280, 720);
    shadow.append(movie);

    expect(selectPlaybackVideo(document)).toBe(movie);
  });

  it('démarre le préchargement immédiatement pour une piste active', () => {
    vi.useFakeTimers();
    const { client, translate } = fakeClient();
    const coordinator = new SubtitlePreloadCoordinator(
      DEFAULT_SETTINGS,
      { onCue: vi.fn() },
      document,
      client,
    );
    coordinator.start('youtube');

    dispatchCapturedTrack('youtube:active', { activeHint: true });

    expect(coordinator.getStatus().trackId).toBe('youtube:active');
    expect(translate).toHaveBeenCalledOnce();
    coordinator.stop();
  });

  it("attend 400 ms avant d'activer une piste sans indice et refuse un choix ambigu", async () => {
    vi.useFakeTimers();
    const { client, translate } = fakeClient();
    const coordinator = new SubtitlePreloadCoordinator(
      DEFAULT_SETTINGS,
      { onCue: vi.fn() },
      document,
      client,
    );
    coordinator.start('youtube');

    dispatchCapturedTrack('youtube:first');
    await vi.advanceTimersByTimeAsync(399);
    expect(coordinator.getStatus().trackId).toBeNull();

    dispatchCapturedTrack('youtube:second');
    await vi.advanceTimersByTimeAsync(400);

    expect(coordinator.getStatus().trackId).toBeNull();
    expect(translate).not.toHaveBeenCalled();
    coordinator.stop();
  });

  it('active une piste réellement unique après 400 ms', async () => {
    vi.useFakeTimers();
    const { client, translate } = fakeClient();
    const coordinator = new SubtitlePreloadCoordinator(
      DEFAULT_SETTINGS,
      { onCue: vi.fn() },
      document,
      client,
    );
    coordinator.start('youtube');

    dispatchCapturedTrack('youtube:unique');
    await vi.advanceTimersByTimeAsync(399);
    expect(coordinator.getStatus().trackId).toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    expect(coordinator.getStatus().trackId).toBe('youtube:unique');
    expect(translate).toHaveBeenCalledOnce();
    coordinator.stop();
  });

  it("annule la stabilisation en pause, au reset et à l'arrêt", async () => {
    vi.useFakeTimers();
    const { client, translate } = fakeClient();

    for (const action of ['pause', 'reset', 'stop'] as const) {
      const coordinator = new SubtitlePreloadCoordinator(
        DEFAULT_SETTINGS,
        { onCue: vi.fn() },
        document,
        client,
      );
      coordinator.start('youtube');
      dispatchCapturedTrack(`youtube:${action}`);

      if (action === 'pause') coordinator.pause();
      if (action === 'reset') coordinator.reset('youtube');
      if (action === 'stop') coordinator.stop();
      await vi.advanceTimersByTimeAsync(400);

      expect(translate).not.toHaveBeenCalled();
      if (action !== 'stop') coordinator.stop();
    }
  });

  it('traduit une piste capturée par lot puis fournit la cue active sans requête live', async () => {
    const video = document.createElement('video');
    Object.defineProperty(video, 'currentTime', { configurable: true, value: 1 });
    document.body.append(video);
    const { client, translate } = fakeClient(({ cues }) =>
      cues.map((cue) => translated(cue.id, `FR:${cue.text}`, `ZH:${cue.text}`)),
    );
    const onCue = vi.fn();
    const coordinator = new SubtitlePreloadCoordinator(
      DEFAULT_SETTINGS,
      { onCue },
      document,
      client,
    );
    coordinator.start('youtube');
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        data: {
          source: 'subtranslate-page-bridge',
          type: 'TIMED_TEXT_RESOURCE',
          payload: {
            platform: 'youtube',
            trackId: 'youtube:en',
            language: 'en',
            contentType: 'text/vtt',
            body: 'WEBVTT\n\n00:00.000 --> 00:05.000\nHello',
          },
        },
      }),
    );

    expect(coordinator.observe('Hello')).toBe(true);
    const cue = expect.objectContaining({ text: 'Hello' });
    expect(onCue).toHaveBeenCalledExactlyOnceWith(cue, null);
    await vi.waitFor(() => expect(onCue).toHaveBeenCalledTimes(2));
    expect(onCue).toHaveBeenLastCalledWith(
      cue,
      expect.objectContaining({ lines: { fr: 'FR:Hello', zh: 'ZH:Hello' } }),
    );
    expect(coordinator.getStatus()).toMatchObject({ total: 1, translated: 1 });
    expect(translate.mock.calls[0]![0]).toMatchObject({ source: 'en', priority: 'now' });
    expect(translate).toHaveBeenCalledOnce();
    coordinator.stop();
  });

  it("suit l'horloge de la vidéo, sans attendre le texte de la page", async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    let time = 1;
    Object.defineProperty(video, 'currentTime', { configurable: true, get: () => time });
    Object.defineProperty(video, 'paused', { configurable: true, value: false });
    document.body.append(video);
    const { client } = fakeClient(({ cues }) =>
      cues.map((cue) => translated(cue.id, `FR:${cue.text}`, '')),
    );
    const onCue = vi.fn();
    const coordinator = new SubtitlePreloadCoordinator(
      DEFAULT_SETTINGS,
      { onCue },
      document,
      client,
    );
    const shown = (): unknown[] =>
      onCue.mock.calls.map(([cue, line]) => [cue?.text, line?.lines.fr]);
    coordinator.start('youtube');
    dispatchCapturedTrack('youtube:clock', {
      activeHint: true,
      body: 'WEBVTT\n\n00:00.000 --> 00:02.000\nUn\n\n00:05.000 --> 00:20.000\nDeux',
    });
    await vi.advanceTimersByTimeAsync(100);
    time = 3;
    await vi.advanceTimersByTimeAsync(100);
    time = 5.1;
    await vi.advanceTimersByTimeAsync(100);
    expect(shown()).toEqual([
      ['Un', undefined],
      ['Un', 'FR:Un'],
      [undefined, undefined],
      ['Deux', 'FR:Deux'],
    ]);

    // Un texte d'une autre piste ne reprend pas la main au premier écart, puis la reprend.
    const other = "Une phrase qui n'existe pas dans la piste";
    expect([1, 2, 3].map(() => coordinator.observe(other))).toEqual([true, true, false]);
    expect(coordinator.observe('Deux')).toBe(true);
    expect(shown().at(-1)).toEqual(['Deux', 'FR:Deux']);

    // Sous-titres coupés dans le lecteur : rien ne reste à l'écran.
    coordinator.observe('');
    await vi.advanceTimersByTimeAsync(4_300);
    expect(shown().at(-1)).toEqual([undefined, undefined]);
    expect(coordinator.observe('')).toBe(false);
    coordinator.stop();
  });

  it("sépare l'erreur de préchargement dans les diagnostics", async () => {
    const video = document.createElement('video');
    Object.defineProperty(video, 'currentTime', { configurable: true, value: 1 });
    document.body.append(video);
    const { client } = fakeClient(() => {
      throw new ServerClientError('Moteur en panne', 'server');
    });
    const coordinator = new SubtitlePreloadCoordinator(
      DEFAULT_SETTINGS,
      { onCue: vi.fn() },
      document,
      client,
    );
    coordinator.start('youtube');
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        data: {
          source: 'subtranslate-page-bridge',
          type: 'TIMED_TEXT_RESOURCE',
          payload: {
            platform: 'youtube',
            trackId: 'youtube:error',
            language: 'en',
            contentType: 'text/vtt',
            body: 'WEBVTT\n\n00:00.000 --> 00:05.000\nHello',
          },
        },
      }),
    );

    coordinator.observe('Hello');
    await vi.waitFor(() => expect(coordinator.getStatus().lastError).toBe('Moteur en panne'));
    coordinator.stop();
  });
});

function track(
  trackId: string,
  text: string,
  startMs: number,
  endMs: number,
): CapturedSubtitleTrack {
  return {
    platform: 'youtube',
    trackId,
    language: trackId,
    cues: [{ id: `${trackId}-cue`, startMs, endMs, text }],
    receivedAt: Date.now(),
  };
}

function dispatchCapturedTrack(
  trackId: string,
  metadata: { activeHint?: boolean; body?: string } = {},
): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      source: window,
      data: {
        source: 'subtranslate-page-bridge',
        type: 'TIMED_TEXT_RESOURCE',
        payload: {
          platform: 'youtube',
          trackId,
          language: 'en',
          contentType: 'text/vtt',
          body: `WEBVTT\n\n00:00.000 --> 00:05.000\n${trackId}`,
          ...metadata,
        },
      },
    }),
  );
}

function mediaElement(currentTime: number, width: number, height: number): HTMLVideoElement {
  const video = document.createElement('video');
  Object.defineProperties(video, {
    currentTime: { configurable: true, value: currentTime },
    paused: { configurable: true, value: false },
    ended: { configurable: true, value: false },
    readyState: { configurable: true, value: 4 },
    duration: { configurable: true, value: 7_200 },
  });
  vi.spyOn(video, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  });
  return video;
}
