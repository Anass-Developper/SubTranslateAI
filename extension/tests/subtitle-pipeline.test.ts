import { ServerClientError } from '../src/client/server-client';
import { DEFAULT_SETTINGS } from '../src/config';
import { SubtitlePipeline } from '../src/core/subtitle-pipeline';
import { fakeClient, translated } from './fake-client';

function events() {
  return {
    onPending: vi.fn(),
    onTranslation: vi.fn(),
    onEmpty: vi.fn(),
    onError: vi.fn(),
    onServerState: vi.fn(),
  };
}

describe('pipeline de sous-titres', () => {
  beforeEach(() => void vi.useFakeTimers());

  it("regroupe une réplique qui s'écrit mot à mot en une seule demande", async () => {
    const { client, translate } = fakeClient();
    const pipeline = new SubtitlePipeline(DEFAULT_SETTINGS, events(), client);
    pipeline.observe('H');
    await vi.advanceTimersByTimeAsync(50);
    pipeline.observe('He');
    await vi.advanceTimersByTimeAsync(40);
    pipeline.observe('Hello');
    await vi.advanceTimersByTimeAsync(200);
    expect(translate).toHaveBeenCalledOnce();
    expect(translate.mock.calls[0]![0]).toMatchObject({
      cues: [{ text: 'Hello', context: [] }],
      targets: ['fr', 'zh'],
      priority: 'now',
    });
    pipeline.dispose();
  });

  it('ignore une réponse arrivée après la réplique suivante', async () => {
    const { client, pending } = fakeClient();
    const seen = events();
    const pipeline = new SubtitlePipeline(DEFAULT_SETTINGS, seen, client);
    pipeline.observe('First subtitle');
    await vi.advanceTimersByTimeAsync(200);
    pipeline.observe('Second subtitle');
    await vi.advanceTimersByTimeAsync(200);
    expect(pending).toHaveLength(2);

    pending[0]!.resolve([translated('1', 'Ancien', '旧')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.onTranslation).not.toHaveBeenCalled();

    pending[1]!.resolve([translated('2', 'Nouveau', '新')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.onTranslation).toHaveBeenCalledOnce();
    expect(seen.onTranslation.mock.calls[0]![0].lines.fr).toBe('Nouveau');
    expect(pipeline.getDiagnostics()).toMatchObject({
      observedCues: 2,
      requestsStarted: 2,
      completedTranslations: 1,
      cancelledRequests: 1,
      lastOutcome: 'translated',
    });
    pipeline.dispose();
  });

  it('retraduit la réplique affichée quand les langues changent', async () => {
    const { client, translate } = fakeClient(({ cues }) => [translated(cues[0]!.id, 'a', 'b')]);
    const pipeline = new SubtitlePipeline(DEFAULT_SETTINGS, events(), client);
    pipeline.observe('Hello');
    await vi.advanceTimersByTimeAsync(200);
    pipeline.updateSettings({ ...DEFAULT_SETTINGS, fontSize: 40 });
    expect(translate).toHaveBeenCalledOnce();
    pipeline.updateSettings({ ...DEFAULT_SETTINGS, targets: ['es'] });
    expect(translate).toHaveBeenCalledTimes(2);
    expect(translate.mock.calls[1]![0]).toMatchObject({ targets: ['es'] });
    pipeline.dispose();
  });

  it("donne les répliques précédentes comme contexte, sans répéter l'actuelle", async () => {
    const { client, translate } = fakeClient(({ cues }) => [translated(cues[0]!.id, 'a', 'b')]);
    const pipeline = new SubtitlePipeline(DEFAULT_SETTINGS, events(), client);
    for (const line of ['One.', 'Two.', 'Three.', 'Four.', 'Five.']) {
      pipeline.observe(line);
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(translate.mock.calls[4]![0].cues[0]!.context).toEqual(['Two.', 'Three.', 'Four.']);
    pipeline.dispose();
  });

  it("dit pourquoi rien ne s'affiche", async () => {
    const { client } = fakeClient(() => {
      throw new ServerClientError('Application fermée', 'offline');
    });
    const seen = events();
    const pipeline = new SubtitlePipeline(DEFAULT_SETTINGS, seen, client);
    pipeline.observe('Hello');
    await vi.advanceTimersByTimeAsync(200);
    expect(seen.onError).toHaveBeenCalledWith('offline');
    expect(seen.onServerState).toHaveBeenLastCalledWith(false);
    pipeline.dispose();
  });
});
