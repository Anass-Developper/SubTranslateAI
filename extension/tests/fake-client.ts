import type { ServerClient, TranslateRequest } from '../src/client/server-client';
import type { TranslatedLine } from '../src/types';

export function translated(id: string, fr: string, zh: string): TranslatedLine {
  return { id, source: 'en', lines: { fr, zh }, cached: false };
}

/** Application simulée : chaque demande attend d'être résolue, ou répond aussitôt. */
export function fakeClient(answer?: (request: TranslateRequest) => TranslatedLine[]) {
  const pending: Array<{ request: TranslateRequest; resolve: (lines: TranslatedLine[]) => void }> =
    [];
  const translate = vi.fn((request: TranslateRequest, _signal?: AbortSignal) =>
    answer
      ? Promise.resolve().then(() => answer(request))
      : new Promise<TranslatedLine[]>((resolve) => pending.push({ request, resolve })),
  );
  const health = vi.fn(() => Promise.resolve(null));
  return { client: { translate, health } as unknown as ServerClient, translate, pending };
}
