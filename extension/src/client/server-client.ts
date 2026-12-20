import { SERVER_URL } from '../config';
import type { TranslatedLine } from '../types';

export const ENDPOINTS = {
  '/health': 'GET',
  '/v2/languages': 'GET',
  '/v2/translate': 'POST',
  '/v2/phrases': 'POST',
} as const;
export type Endpoint = keyof typeof ENDPOINTS;

export interface ServerRequestMessage {
  type: 'SERVER_REQUEST';
  requestId: string;
  path: Endpoint;
  body?: unknown;
}
export interface ServerReply {
  /** 0 : application injoignable, -1 : délai dépassé ou annulation. */
  status: number;
  data?: unknown;
}

export type ServerErrorKind = 'aborted' | 'timeout' | 'offline' | 'reload' | 'setup' | 'server';

export class ServerClientError extends Error {
  constructor(
    message: string,
    readonly kind: ServerErrorKind,
  ) {
    super(message);
    this.name = 'ServerClientError';
  }
}

export interface CueRequest {
  id: string;
  text: string;
  context: string[];
}
export interface TranslateRequest {
  cues: CueRequest[];
  source?: string;
  targets: string[];
  priority: 'now' | 'ahead';
  romanize: boolean;
}
export interface Health {
  version: string;
  canTranslate: boolean;
  canListen: boolean;
  translator: { state: 'stopped' | 'starting' | 'ready' | 'failed'; reason?: string };
}
export interface Language {
  code: string;
  native: string;
}
export interface Phrase {
  sourceLang: string;
  source: string;
  targetLang: string;
  target: string;
  title: string;
  url: string;
  timeMs: number;
}

const TIMEOUT_MS = 25_000;

export class ServerClient {
  async health(): Promise<Health | null> {
    try {
      return await this.request<Health>('/health');
    } catch {
      return null;
    }
  }

  languages(): Promise<Language[]> {
    return this.request<Language[]>('/v2/languages');
  }

  async translate(request: TranslateRequest, signal?: AbortSignal): Promise<TranslatedLine[]> {
    const { lines } = await this.request<{ lines?: TranslatedLine[] }>(
      '/v2/translate',
      request,
      signal,
    );
    if (!Array.isArray(lines) || lines.length !== request.cues.length) {
      throw new ServerClientError('Réponse de traduction invalide', 'server');
    }
    const failed = lines.find((line) => line.error);
    // Un lot peut être bon en partie : on ne le rejette que si rien n'est utilisable.
    const usable = lines.filter((line) => !line.error);
    if (!usable.length) throw classify(failed?.error ?? '');
    return usable;
  }

  savePhrase(phrase: Phrase): Promise<void> {
    return this.request<void>('/v2/phrases', phrase);
  }

  private async request<T>(path: Endpoint, body?: unknown, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new ServerClientError('Requête annulée', 'aborted');
    const message: ServerRequestMessage = {
      type: 'SERVER_REQUEST',
      requestId: crypto.randomUUID(),
      path,
      ...(body === undefined ? {} : { body }),
    };
    const cancel = (): void => {
      void chrome.runtime.sendMessage({
        type: 'CANCEL_SERVER_REQUEST',
        requestId: message.requestId,
      });
    };
    signal?.addEventListener('abort', cancel, { once: true });
    let reply: ServerReply | undefined;
    try {
      reply = (await chrome.runtime.sendMessage(message)) as ServerReply | undefined;
    } catch {
      // L'extension vient d'être mise à jour ou rechargée : cette page parle encore à l'ancienne.
      throw new ServerClientError('Recharge la page', chrome.runtime?.id ? 'offline' : 'reload');
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
    if (signal?.aborted) throw new ServerClientError('Requête annulée', 'aborted');
    if (!reply || reply.status === 0) throw new ServerClientError('Application fermée', 'offline');
    if (reply.status === -1) throw new ServerClientError('Délai dépassé', 'timeout');
    if (reply.status >= 400) {
      const error = (reply.data as { error?: unknown } | undefined)?.error;
      throw classify(typeof error === 'string' ? error : `Erreur ${reply.status}`);
    }
    return reply.data as T;
  }
}

function classify(message: string): ServerClientError {
  return new ServerClientError(
    message,
    /n'est pas installé|is not installed/u.test(message) ? 'setup' : 'server',
  );
}

/** Exécuté par le service d'arrière-plan : une page web ne peut pas joindre 127.0.0.1. */
export async function callServer(
  path: Endpoint,
  body: unknown,
  signal: AbortSignal,
): Promise<ServerReply> {
  if (!Object.hasOwn(ENDPOINTS, path)) return { status: 400, data: { error: 'Adresse inconnue' } };
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetch(`${SERVER_URL}${path}`, {
      method: ENDPOINTS[path],
      signal: AbortSignal.any([signal, timeout]),
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = { error: text.slice(0, 200) };
    }
    return { status: response.status, data };
  } catch {
    return { status: signal.aborted || timeout.aborted ? -1 : 0 };
  }
}
