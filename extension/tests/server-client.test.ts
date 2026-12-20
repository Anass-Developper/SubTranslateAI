import { ServerClient, callServer, type TranslateRequest } from '../src/client/server-client';
import { translated } from './fake-client';

const request: TranslateRequest = {
  cues: [{ id: '1', text: 'Hi', context: [] }],
  targets: ['fr'],
  priority: 'now',
  romanize: false,
};

function background(reply: unknown) {
  const sendMessage = vi.fn().mockResolvedValue(reply);
  vi.stubGlobal('chrome', { runtime: { id: 'abc', sendMessage } });
  return sendMessage;
}

describe("client de l'application locale", () => {
  it("passe par le service d'arrière-plan", async () => {
    const sendMessage = background({
      status: 200,
      data: { lines: [translated('1', 'Salut', '嗨')] },
    });
    const [line] = await new ServerClient().translate(request);
    expect(line?.lines.fr).toBe('Salut');
    expect(sendMessage.mock.calls[0]![0]).toMatchObject({
      type: 'SERVER_REQUEST',
      path: '/v2/translate',
    });
  });

  it.each([
    [{ status: 0 }, 'offline'],
    [{ status: -1 }, 'timeout'],
    [{ status: 503, data: { error: 'panne' } }, 'server'],
    [{ status: 200, data: { lines: [] } }, 'server'],
    [
      {
        status: 200,
        data: { lines: [{ id: '1', error: "Le modèle Hy-MT3 1.8B n'est pas installé." }] },
      },
      'setup',
    ],
    [
      {
        status: 200,
        data: { lines: [{ id: '1', error: 'The Hy-MT3 1.8B model is not installed.' }] },
      },
      'setup',
    ],
  ])('classe la panne %j', async (reply, kind) => {
    background(reply);
    await expect(new ServerClient().translate(request)).rejects.toMatchObject({ kind });
  });

  it("demande de recharger la page quand l'extension a été remplacée", async () => {
    const sendMessage = vi.fn().mockRejectedValue(new Error('Extension context invalidated.'));
    vi.stubGlobal('chrome', { runtime: { id: undefined, sendMessage } });
    await expect(new ServerClient().translate(request)).rejects.toMatchObject({ kind: 'reload' });
  });

  it("garde les répliques réussies d'un lot abîmé", async () => {
    background({
      status: 200,
      data: { lines: [translated('1', 'a', 'b'), { id: '2', error: 'x' }] },
    });
    const two = { ...request, cues: [...request.cues, { id: '2', text: 'Yo', context: [] }] };
    expect(await new ServerClient().translate(two)).toHaveLength(1);
  });

  it('annule aussi côté application', async () => {
    const sendMessage = background({ status: -1 });
    const controller = new AbortController();
    const result = new ServerClient().translate(request, controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject({ kind: 'aborted' });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'CANCEL_SERVER_REQUEST' }),
    );
  });

  it('ne contacte que les adresses prévues de 127.0.0.1', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const { signal } = new AbortController();
    await callServer('/health', undefined, signal);
    expect(fetchMock.mock.calls[0]![0]).toBe('http://127.0.0.1:47841/health');
    expect((await callServer('/etc' as never, undefined, signal)).status).toBe(400);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
