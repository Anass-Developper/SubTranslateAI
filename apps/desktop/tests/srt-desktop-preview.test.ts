import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSrtDesktopPreview } from '../src/srt-desktop-preview.js';

const SOURCE = '1\r\n00:00:01,010 --> 00:00:02,030\r\nHello there.\r\n';
const CLEANUP: Array<() => Promise<unknown>> = [];
const HEALTH = {
  status: 'ok',
  provider: 'ollama',
  model: 'hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M',
};

afterEach(async () => {
  for (const stop of CLEANUP.splice(0).reverse()) await stop();
});

async function fixture() {
  const temp = await mkdtemp(join(tmpdir(), 'srt-desktop-preview-'));
  CLEANUP.push(() => rm(temp, { force: true, recursive: true }));
  const input = join(temp, 'source.srt');
  const output = join(temp, 'source.fr.srt');
  await writeFile(input, SOURCE);
  return { temp, input, output };
}

async function startServer(handler: RequestListener) {
  const server = createServer(handler);
  CLEANUP.push(() => new Promise((resume) => server.close(() => resume(undefined))));
  await new Promise<void>((resume, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resume);
  });
  return (server.address() as AddressInfo).port;
}

describe('desktop SRT preview workflow', () => {
  it('rejects a caller-supplied path before opening native dialogs', async () => {
    const chooseInput = vi.fn();
    const preview = createSrtDesktopPreview({
      port: 47_831,
      isReady: async () => true,
      chooseInput,
      chooseOutput: vi.fn(),
      onProgress: vi.fn(),
    });
    expect(await preview.export({ source: 'en', target: 'zh', path: 'a.srt' })).toEqual({
      kind: 'invalid',
    });
    expect(chooseInput).not.toHaveBeenCalled();
  });

  it('accepts a user cancellation before a path was selected', async () => {
    const chooseOutput = vi.fn();
    const preview = createSrtDesktopPreview({
      port: 47_831,
      isReady: async () => true,
      chooseInput: async () => undefined,
      chooseOutput,
      onProgress: vi.fn(),
    });
    expect(await preview.export({ source: 'en', target: 'zh' })).toEqual({ kind: 'cancelled' });
    expect(chooseOutput).not.toHaveBeenCalled();
  });

  it('translates via the existing loopback path and refuses to replace the saved file', async () => {
    const { input, output } = await fixture();
    const endpoint = vi.fn();
    const port = await startServer((request, response) => {
      endpoint(request.url);
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify(
          request.url === '/health'
            ? HEALTH
            : {
                results: [
                  { cueId: '1', sourceLanguage: 'en', fr: 'Bonjour !', zh: '你好', cached: false },
                ],
              },
        ),
      );
    });
    const onProgress = vi.fn();
    const chooseOutput = vi.fn(async () => output);
    const preview = createSrtDesktopPreview({
      port,
      isReady: async () => true,
      chooseInput: async () => input,
      chooseOutput,
      onProgress,
    });
    expect(await preview.export({ source: 'en', target: 'fr' })).toEqual({
      kind: 'complete',
      count: 1,
    });
    expect(chooseOutput).toHaveBeenCalledWith(output);
    expect(onProgress).toHaveBeenCalledWith({ total: 1, translated: 1 });
    expect(await readFile(output, 'utf8')).toBe(SOURCE.replace('Hello there.', 'Bonjour !'));
    expect(await readFile(input, 'utf8')).toBe(SOURCE);
    expect(await preview.export({ source: 'en', target: 'fr' })).toEqual({ kind: 'exists' });
    expect(endpoint.mock.calls).toEqual([['/health'], ['/translate/batch']]);
  });

  it('cancels the in-flight socket, writes nothing, and rejects concurrent exports', async () => {
    const { temp, input, output } = await fixture();
    let receivedBatch: () => void = () => undefined;
    const received = new Promise<void>((resolve) => {
      receivedBatch = resolve;
    });
    const port = await startServer((request, response) => {
      if (request.url === '/health') response.end(JSON.stringify(HEALTH));
      else receivedBatch();
    });
    const preview = createSrtDesktopPreview({
      port,
      isReady: async () => true,
      chooseInput: async () => input,
      chooseOutput: async () => output,
      onProgress: vi.fn(),
    });
    const task = preview.export({ source: 'en', target: 'fr' });
    await received;
    expect(await preview.export({ source: 'en', target: 'fr' })).toEqual({ kind: 'busy' });
    preview.cancel();
    expect(await task).toEqual({ kind: 'cancelled' });
    expect(await readdir(temp)).toEqual(['source.srt']);
  });
});
