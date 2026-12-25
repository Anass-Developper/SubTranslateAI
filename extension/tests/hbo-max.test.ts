/**
 * @vitest-environment-options {"url":"https://play.hbomax.com/video/watch/episode-1"}
 */
import { DEFAULT_SETTINGS } from '../src/config';
import { SubtitlePreloadCoordinator } from '../src/content/subtitle-preload-coordinator';
import { fakeClient, translated } from './fake-client';

// Forme relevée le 25 décembre 2026 : un récapitulatif dans une période à part, avec plus de langues.
const set = (lang: string, id: string, folder: string): string =>
  `<AdaptationSet contentType="text" lang="${lang}"><Role value="subtitle"/>
    <Representation id="${id}" mimeType="text/vtt">
      <SegmentTemplate media="t/${folder}/$RepresentationID$/$Number$.vtt" startNumber="1" timescale="1000">
        <SegmentTimeline><S t="0" d="600000" r="${folder === 'recap' ? 0 : 1}"/></SegmentTimeline>
      </SegmentTemplate>
    </Representation></AdaptationSet>`;
const manifest = `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static">
  <Period id="0" start="PT0S" duration="PT1M10.08S">
    ${set('it-IT', 't0', 'recap')}${set('en-US', 't18', 'recap')}${set('fr-FR', 't21', 'recap')}
  </Period>
  <Period id="1" start="PT1M10.08S" duration="PT20M">
    ${set('fr-FR', 't0', 'main')}${set('en-US', 't1', 'main')}
  </Period>
</MPD>`;
const vtt = (cues: string): string =>
  `WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:0\n\n${cues}\n`;
const FILES: Record<string, string> = {
  'recap/t18/1.vtt': vtt('00:00:05.000 --> 00:00:07.000\nPreviously, at the lake.'),
  'recap/t21/1.vtt': vtt('00:00:05.000 --> 00:00:07.000\nPrécédemment, au lac.'),
  'main/t0/1.vtt': vtt('00:00:10.000 --> 00:00:12.000\nLe hibou est en retard.'),
  'main/t0/2.vtt': vtt('00:10:30.000 --> 00:10:32.000\nFerme la porte.'),
  'main/t1/1.vtt': vtt('00:00:10.000 --> 00:00:12.000\nThe owl is late.'),
  'main/t1/2.vtt': vtt('00:10:30.000 --> 00:10:32.000\nClose the door.'),
};

it('précharge l’épisode entier au bon moment et ignore les langues du seul récapitulatif', async () => {
  const asked: string[] = [];
  const network = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url.includes('crowded/dash.mpd')) {
      const many = Array.from({ length: 98 }, (_, index) => set(`x-${index}`, `n${index}`, 'main'));
      const crowded = manifest.replace(
        set('en-US', 't1', 'main'),
        `${set('en-US', 't1', 'main')}${many.join('')}`,
      );
      return new Response(crowded, { headers: { 'content-type': 'application/dash+xml' } });
    }
    if (url.includes('dash.mpd')) {
      return new Response(manifest, { headers: { 'content-type': 'application/dash+xml' } });
    }
    // Le serveur accepte tous les sites, ce qui interdit les requêtes avec cookies.
    if (init?.credentials === 'include') throw new TypeError('Failed to fetch');
    asked.push(url);
    const file = Object.entries(FILES).find(([path]) => url.includes(path));
    if (!file) return new Response('', { status: 404 });
    return new Response(file[1], { headers: { 'content-type': 'text/vtt' } });
  });
  Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: network });

  // jsdom ne remplit pas l'expéditeur des messages, que l'extension vérifie.
  vi.spyOn(window, 'postMessage').mockImplementation((data: unknown) => {
    const message = { data, source: window, origin: window.location.origin };
    setTimeout(() => window.dispatchEvent(new MessageEvent('message', message)), 0);
  });

  const video = document.createElement('video');
  let now = 0;
  Object.defineProperty(video, 'currentTime', { get: () => now, set: (value) => (now = value) });
  document.body.append(video);

  await import('../src/page-bridge/index');
  const onCue = vi.fn();
  const coordinator = new SubtitlePreloadCoordinator(
    DEFAULT_SETTINGS,
    { onCue },
    document,
    fakeClient(({ cues }) => cues.map(({ id, text }) => translated(id, text, '中文'))).client,
  );
  coordinator.start('hboMax');

  const cdn = 'https://cdn.prd.media.max.com/episode';
  await window.fetch(`${cdn}/dash.mpd?manifest-params=abc`);
  // Le lecteur demande lui-même le premier fichier de la langue choisie.
  await window.fetch(`${cdn}/t/recap/t18/1.vtt?CMCD=x`);
  await vi.waitFor(() => expect(coordinator.getCues()).toHaveLength(3));

  expect(coordinator.getCues().map(({ startMs, text }) => [startMs, text])).toEqual([
    [5_000, 'Previously, at the lake.'],
    [80_080, 'The owl is late.'],
    [700_080, 'Close the door.'],
  ]);
  expect(
    coordinator
      .getCaptureDiagnostics()
      .tracks.map(({ language }) => language)
      .sort(),
  ).toEqual(['en-US', 'fr-FR']);
  expect(asked.some((url) => url.includes('/recap/t0/'))).toBe(false);

  now = 81;
  expect(coordinator.observe('The owl is late.')).toBe(true);
  await vi.waitFor(() =>
    expect(onCue).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'The owl is late.' }),
      expect.objectContaining({ lines: { fr: 'The owl is late.', zh: '中文' } }),
    ),
  );

  // Changement de langue dans le lecteur : l'anglais ne doit pas reprendre la main.
  await window.fetch(`${cdn}/t/main/t0/1.vtt?CMCD=x`);
  await vi.waitFor(() => expect(coordinator.getCues()[1]?.text).toBe('Le hibou est en retard.'));
  expect(coordinator.observe('Le hibou est en retard.')).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(coordinator.getCues()[1]?.text).toBe('Le hibou est en retard.');

  // Épisode suivant, même lecteur, mêmes numéros de pistes : rien ne doit rester du précédent.
  FILES['main/t1/1.vtt'] = vtt('00:00:01.000 --> 00:00:02.000\nA new morning.');
  window.history.pushState({}, '', '/video/watch/episode-2');
  coordinator.reset('hboMax');
  now = 0;
  await window.fetch('https://cdn.prd.media.max.com/next/dash.mpd?manifest-params=def');
  await window.fetch('https://cdn.prd.media.max.com/next/t/main/t1/1.vtt');
  await vi.waitFor(() =>
    expect(coordinator.getCues().map(({ text }) => text)).toEqual([
      'Previously, at the lake.',
      'A new morning.',
      'Close the door.',
    ]),
  );
  // Une piste qui ne correspond pas laisse la main au texte affiché, après trois répliques.
  const shown = ['Something it never says.', 'Another unknown sentence.', 'And yet another one.'];
  expect(shown.map((text) => coordinator.observe(text)).at(-1)).toBe(false);

  // Une centaine de langues : seule celle que le lecteur demande est chargée, en entier.
  const crowded = (): string[] => asked.filter((url) => url.includes('/crowded/'));
  window.history.pushState({}, '', '/video/watch/episode-3');
  coordinator.reset('hboMax');
  await window.fetch('https://cdn.prd.media.max.com/crowded/dash.mpd?manifest-params=ghi');
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(crowded()).toEqual([]);
  await window.fetch('https://cdn.prd.media.max.com/crowded/t/main/t1/1.vtt');
  await vi.waitFor(() => expect(coordinator.getCues()).toHaveLength(3));
  expect(crowded().every((url) => /\/(?:main\/t1|recap\/t18)\//u.test(url))).toBe(true);
  coordinator.stop();
});
