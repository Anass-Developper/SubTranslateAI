import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';

const execute = promisify(execFile);
const CLI = fileURLToPath(new URL('../src/translate-srt.ts', import.meta.url));
const inputText =
  '\uFEFF007\r\n00:00:01,010 --> 00:00:02,020 X1:10 X2:50\r\nHello there.\r\n\r\n007\r\n00:00:03,000 --> 00:00:04,500\r\nHow are you?';
const cleanup: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function files(content: string | Buffer = inputText) {
  const temp = await mkdtemp(join(tmpdir(), 'subtranslate-srt-test-'));
  cleanup.push(() => rm(temp, { recursive: true, force: true }));
  const input = join(temp, 'source with spaces.srt');
  const output = join(temp, 'translated.srt');
  await writeFile(input, content);
  return { temp, input, output };
}

function run(input: string, output: string, port: number, target = 'fr') {
  return execute(
    process.execPath,
    [
      '--import',
      'tsx',
      CLI,
      input,
      '--to',
      target,
      '--output',
      output,
      '--port',
      String(port),
      '--from',
      'en',
    ],
    { timeout: 7_000 },
  );
}

async function fixtureServer(handle: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handle);
  cleanup.push(() => new Promise((resume) => server.close(resume)));
  await new Promise<void>((resume, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resume);
  });
  return (server.address() as AddressInfo).port;
}

function json(response: ServerResponse, payload: unknown) {
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(payload));
}

const health = {
  status: 'ok',
  provider: 'ollama',
  model: 'hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M',
};

describe('translate:srt CLI', () => {
  it('uses the running Fastify /translate/batch endpoint and preserves headers and BOM exactly', async () => {
    const { input, output } = await files();
    const app = await buildServer({
      config: loadConfig({ DATABASE_PATH: ':memory:' }),
      logger: false,
      provider: {
        name: 'fake-ollama',
        async translate() {
          throw new Error('The single endpoint should not be used by the CLI');
        },
        async translateBatch(inputs) {
          expect(inputs.map((cue) => cue.detectedLanguage)).toEqual(['en', 'en']);
          expect(inputs[1]?.previousLines).toEqual(['Hello there.']);
          return inputs.map((cue) => ({
            cueId: cue.cueId,
            sourceLanguage: 'en',
            fr: cue.cueId === '1' ? 'Bonjour !' : 'Comment vas-tu ?',
            zh: cue.cueId === '1' ? '你好！' : '你怎么样？',
          }));
        },
      },
    });
    cleanup.push(() => app.close());
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as AddressInfo).port;

    const { stdout, stderr } = await run(input, output, port, 'zh');
    expect(stderr).toContain('Translated 2/2 cues.');
    expect(stdout).toContain('Saved 2 translated cues');
    expect(await readFile(output, 'utf8')).toBe(
      inputText.replace('Hello there.', '你好!').replace('How are you?', '你怎么样?'),
    );
    expect(await readFile(input, 'utf8')).toBe(inputText);
  }, 10_000);

  it('matches reordered batch results to their cues and carries context across batches', async () => {
    const source = Array.from(
      { length: 13 },
      (_, index) => `${index + 1}\n00:00:01,000 --> 00:00:02,000\nOriginal ${index + 1}`,
    ).join('\n\n');
    const { input, output } = await files(source);
    const batches: Array<Array<{ cueId: string; previousLines: string[] }>> = [];
    const port = await fixtureServer((request, response) => {
      if (request.url === '/health') return json(response, health);
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const { cues } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          cues: (typeof batches)[number];
        };
        batches.push(cues);
        json(response, {
          results: [...cues].reverse().map(({ cueId }) => ({
            cueId,
            sourceLanguage: 'en',
            fr: `Traduction ${cueId}`,
            zh: '你好',
            cached: false,
          })),
        });
      });
    });
    await run(input, output, port);
    expect(batches.map(({ length }) => length)).toEqual([12, 1]);
    expect(batches[1]?.[0]?.previousLines).toEqual([
      'Original 9',
      'Original 10',
      'Original 11',
      'Original 12',
    ]);
    expect(await readFile(output, 'utf8')).toBe(source.replaceAll('Original', 'Traduction'));
  });

  it('rejects cloud/hybrid before it posts subtitle text', async () => {
    const { input, output } = await files();
    const paths: Array<string | undefined> = [];
    const port = await fixtureServer((request, response) => {
      paths.push(request.url);
      json(response, { ...health, provider: 'hybrid' });
    });
    await expect(run(input, output, port)).rejects.toMatchObject({
      stderr: expect.stringContaining('No subtitles were sent.'),
    });
    expect(paths).toEqual(['/health']);
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not follow a redirect from the translation endpoint', async () => {
    const { input, output } = await files();
    const paths: Array<string | undefined> = [];
    const port = await fixtureServer((request, response) => {
      paths.push(request.url);
      if (request.url === '/health') return json(response, health);
      response.writeHead(307, { location: '/must-not-follow' }).end();
    });
    await expect(run(input, output, port)).rejects.toMatchObject({
      stderr: expect.stringContaining('HTTP 307'),
    });
    expect(paths).toEqual(['/health', '/translate/batch']);
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports the missing cue without producing a partial output', async () => {
    const { input, output } = await files();
    const port = await fixtureServer((request, response) => {
      if (request.url === '/health') return json(response, health);
      json(response, {
        results: [{ cueId: '1', sourceLanguage: 'en', fr: 'Bonjour', zh: '你好', cached: false }],
      });
    });
    await expect(run(input, output, port)).rejects.toMatchObject({
      stderr: expect.stringContaining('Missing translation for cue #007'),
    });
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not touch existing output or contact the server for oversized/invalid files', async () => {
    const { input, output } = await files();
    const requests: string[] = [];
    const port = await fixtureServer((request, response) => {
      requests.push(request.url ?? '');
      json(response, health);
    });
    await writeFile(output, 'existing text');
    await expect(run(input, output, port)).rejects.toMatchObject({
      stderr: expect.stringContaining('The output already exists'),
    });
    expect(await readFile(output, 'utf8')).toBe('existing text');
    await rm(output);
    await writeFile(input, 'not a subtitle');
    await expect(run(input, output, port)).rejects.toMatchObject({
      stderr: expect.stringContaining('Invalid or empty SRT cue'),
    });
    await writeFile(input, Buffer.from([0xff, 0xfe, 0xff]));
    await expect(run(input, output, port)).rejects.toMatchObject({
      stderr: expect.stringContaining('not valid UTF-8'),
    });
    await truncate(input, 2 * 1_024 * 1_024 + 1);
    await expect(run(input, output, port)).rejects.toMatchObject({
      stderr: expect.stringContaining('exceeds the 2 MiB limit'),
    });
    expect(requests).toEqual([]);
  }, 10_000);

  it('does not clobber a destination created during translation', async () => {
    const { input, output, temp } = await files();
    const port = await fixtureServer((request, response) => {
      if (request.url === '/health') return json(response, health);
      void writeFile(output, 'concurrent writer')
        .then(() =>
          json(response, {
            results: ['1', '2'].map((cueId) => ({
              cueId,
              sourceLanguage: 'en',
              fr: 'Bonjour',
              zh: '你好',
              cached: false,
            })),
          }),
        )
        .catch(() => response.writeHead(500).end());
    });
    await expect(run(input, output, port)).rejects.toMatchObject({
      stderr: expect.stringContaining('The output already exists'),
    });
    expect(await readFile(output, 'utf8')).toBe('concurrent writer');
    expect((await readdir(temp)).sort()).toEqual(['source with spaces.srt', 'translated.srt']);
  });
});
