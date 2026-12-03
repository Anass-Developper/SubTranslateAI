import { constants } from 'node:fs';
import { link, lstat, mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  TranslateBatchResponseSchema,
  type TranslateBatchCue,
  type TranslateBatchResult,
} from '@dual-subtitles/shared';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_CUES = 10_000;
const MAX_CUE_LENGTH = 2_000;
const BATCH_SIZE = 12;
const BASE_PATH = 'http://127.0.0.1';
const LOCAL_MODEL = 'hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M';
const REQUEST_TIMEOUT_MS = 6 * 60_000;

type Target = 'fr' | 'zh';
type Source = 'en' | Target;

interface Cue {
  id: string;
  number: string;
  start: number;
  end: number;
  text: string;
  newline: string;
}

interface SrtLine {
  text: string;
  start: number;
  newline: string;
}

export interface TranslateSrtOptions {
  input: string;
  output: string;
  target: Target;
  source?: Source;
  port: number;
  signal?: AbortSignal;
  onProgress?: (translated: number, total: number) => void;
}

const TIMESTAMP = '[0-9]{2,}:[0-5][0-9]:[0-5][0-9],[0-9]{3}';
const TIMING = new RegExp(`^[ \t]*${TIMESTAMP}[ \t]+-->[ \t]+${TIMESTAMP}(?:[ \t]+[^\\r\\n]*)?$`);

function parseSrt(source: string): Cue[] {
  const cues: Cue[] = [];
  let block: SrtLine[] = [];
  function finishBlock() {
    if (block.length === 0) return;
    const [identifier, timing, ...body] = block;
    const first = body[0];
    const last = body.at(-1);
    const number = identifier?.text.replace(/^\uFEFF/, '').trim();
    if (
      !number ||
      !/^[0-9]+$/.test(number) ||
      !timing ||
      !TIMING.test(timing.text) ||
      !first ||
      !last
    ) {
      throw new Error(`Invalid or empty SRT cue at block ${cues.length + 1}.`);
    }
    const text = body
      .map((line) => line.text)
      .join('\n')
      .trim();
    if (text.length > MAX_CUE_LENGTH) {
      throw new Error(`SRT cue #${number} exceeds the ${MAX_CUE_LENGTH}-character limit.`);
    }
    if (cues.length >= MAX_CUES) throw new Error(`The SRT exceeds ${MAX_CUES} cues.`);
    cues.push({
      id: String(cues.length + 1),
      number,
      start: first.start,
      end: last.start + last.text.length,
      text,
      newline: first.newline || timing.newline || '\n',
    });
    block = [];
  }

  for (const match of source.matchAll(/([^\r\n]*)(\r\n|\n|\r|$)/g)) {
    const [, text = '', newline = ''] = match;
    if (!text.replace(/^\uFEFF/, '').trim()) {
      finishBlock();
    } else {
      block.push({ text, start: match.index, newline });
    }
  }
  finishBlock();
  if (cues.length === 0) throw new Error('No subtitle cues found in the SRT.');
  return cues;
}

async function readSrt(path: string): Promise<string> {
  // Open once, then validate the exact handle used for reads. On platforms that
  // support it, O_NONBLOCK also avoids waiting on a named pipe before validation.
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('The input must be a regular .srt file.');
    if (info.size > MAX_FILE_BYTES) throw new Error('The .srt file exceeds the 2 MiB limit.');

    // Bound the bytes read even if the opened file grows.
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > MAX_FILE_BYTES) throw new Error('The .srt file exceeds the 2 MiB limit.');
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        buffer.subarray(0, offset),
      );
    } catch {
      throw new Error('The .srt file is not valid UTF-8. Re-save it as UTF-8 and retry.');
    }
  } finally {
    await file.close();
  }
}

function errorCode(error: unknown): string | undefined {
  if (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code;
  }
}

function assertNoOverwrite(): never {
  throw new Error('The output already exists. Choose a different .srt path.');
}

async function checkOutput(path: string): Promise<void> {
  try {
    await lstat(path);
    assertNoOverwrite();
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  if (!(await stat(dirname(path))).isDirectory()) {
    throw new Error('The output parent must be an existing directory.');
  }
}

async function writeOutput(path: string, content: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const temporaryDirectory = await mkdtemp(join(dirname(path), '.subtranslate-'));
  const temporaryFile = join(temporaryDirectory, 'output.srt');
  try {
    await writeFile(temporaryFile, content, { encoding: 'utf8', mode: 0o600, flag: 'wx', signal });
    // Publishing the completed file with a hard link is atomic and never replaces an existing path.
    // On filesystems without hard links, fail rather than falling back to an unsafe rename.
    signal?.throwIfAborted();
    await link(temporaryFile, path).catch((error: unknown) => {
      if (errorCode(error) === 'EEXIST') assertNoOverwrite();
      if (['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'].includes(errorCode(error) ?? '')) {
        throw new Error(
          'Cannot safely create the output here. Use a local disk that supports hard links (e.g. NTFS).',
        );
      }
      throw error;
    });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

interface LocalResponse {
  status: number;
  headers: IncomingHttpHeaders;
  json: unknown;
}

function requestLocal(
  port: number,
  path: '/health' | '/translate/batch',
  timeoutMs: number,
  body?: string,
  signal?: AbortSignal,
): Promise<LocalResponse> {
  return new Promise((resolveResponse, reject) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    // Use a direct per-request socket: no proxy environment variables, DNS, or redirects.
    const wire = request(
      {
        hostname: '127.0.0.1',
        family: 4,
        port,
        path,
        method: body === undefined ? 'GET' : 'POST',
        agent: false,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        ...(body === undefined
          ? {}
          : {
              headers: {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(body),
              },
            }),
      },
      (response) => {
        let bytes = 0;
        const data: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 1_024 * 1_024) {
            wire.destroy(new Error('The local server response exceeded 1 MiB.'));
          } else {
            data.push(chunk);
          }
        });
        response.on('error', reject);
        response.on('end', () => {
          let json: unknown = null;
          try {
            json = JSON.parse(Buffer.concat(data).toString('utf8'));
          } catch {
            // HTTP status and JSON shape are validated separately by the caller.
          }
          resolveResponse({ status: response.statusCode ?? 0, headers: response.headers, json });
        });
      },
    );
    wire.on('error', reject);
    wire.end(body);
  });
}

async function requireLocalServer(port: number, signal?: AbortSignal): Promise<void> {
  let response: LocalResponse;
  try {
    response = await requestLocal(port, '/health', 5_000, undefined, signal);
  } catch {
    signal?.throwIfAborted();
    throw new Error(
      `Cannot reach SubTranslateAI at ${BASE_PATH}:${port}. Start the desktop app and local engine first.`,
    );
  }
  if (response.status !== 200) {
    throw new Error(`The local server health check failed (HTTP ${response.status}).`);
  }
  const info = response.json;
  if (
    !info ||
    typeof info !== 'object' ||
    !('status' in info) ||
    info.status !== 'ok' ||
    !('provider' in info) ||
    info.provider !== 'ollama' ||
    !('model' in info) ||
    info.model !== LOCAL_MODEL
  ) {
    throw new Error(
      'SRT export requires the standard local Ollama/Hy-MT2 engine. No subtitles were sent.',
    );
  }
}

async function postBatch(
  port: number,
  inputs: TranslateBatchCue[],
  signal?: AbortSignal,
): Promise<TranslateBatchResult[]> {
  const body = JSON.stringify({ cues: inputs });
  const send = () => requestLocal(port, '/translate/batch', REQUEST_TIMEOUT_MS, body, signal);
  let response = await send();
  if (response.status === 429) {
    const providedSeconds = Number(response.headers['retry-after'] ?? '60');
    const seconds = Number.isFinite(providedSeconds)
      ? Math.min(120, Math.max(1, providedSeconds))
      : 60;
    await sleep(seconds * 1_000, undefined, { signal });
    response = await send();
  }
  if (response.status !== 200)
    throw new Error(`Local translation failed (HTTP ${response.status}).`);
  const parsed = TranslateBatchResponseSchema.safeParse(response.json);
  if (!parsed.success)
    throw new Error('The local server returned an invalid or incomplete translation batch.');
  return parsed.data.results;
}

function safeSrtText(value: string, cue: Cue): string {
  const lines = value
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length || value.includes('\0')) {
    throw new Error(`The local server returned empty or invalid text for cue #${cue.number}.`);
  }
  return lines.join(cue.newline);
}

export async function translateSrt(options: TranslateSrtOptions): Promise<number> {
  const { signal } = options;
  signal?.throwIfAborted();
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65_535) {
    throw new Error('The local server port must be an integer between 1 and 65535.');
  }
  const input = resolve(options.input);
  const output = resolve(options.output);
  if ([input, output].some((path) => extname(path).toLowerCase() !== '.srt')) {
    throw new Error('Input and output must use the .srt extension.');
  }
  await checkOutput(output);
  const source = await readSrt(input);
  const cues = parseSrt(source);
  signal?.throwIfAborted();
  await requireLocalServer(options.port, signal);

  const translated: string[] = [];
  for (let start = 0; start < cues.length; start += BATCH_SIZE) {
    const batch = cues.slice(start, start + BATCH_SIZE);
    const results = await postBatch(
      options.port,
      batch.map((cue, index) => {
        const position = start + index;
        return {
          cueId: cue.id,
          text: cue.text,
          previousLines: cues.slice(Math.max(0, position - 4), position).map((item) => item.text),
          ...(options.source ? { detectedLanguage: options.source } : {}),
        };
      }),
      signal,
    ).catch((cause: unknown) => {
      signal?.throwIfAborted();
      const summary = cause instanceof Error ? cause.message : 'Unexpected translation failure.';
      throw new Error(
        `Could not translate blocks ${start + 1}–${start + batch.length}: ${summary}`,
      );
    });

    const byId = new Map(results.map((result) => [result.cueId, result]));
    if (byId.size !== results.length || results.length > batch.length) {
      throw new Error(`The local server returned duplicate or extra cues in batch ${start + 1}.`);
    }
    for (const cue of batch) {
      const result = byId.get(cue.id);
      if (!result)
        throw new Error(`Missing translation for cue #${cue.number}. No output was written.`);
      translated.push(safeSrtText(result[options.target], cue));
    }
    options.onProgress?.(translated.length, cues.length);
  }

  const outputParts: string[] = [];
  let cursor = 0;
  for (const [index, cue] of cues.entries()) {
    const text = translated[index];
    if (text === undefined) throw new Error(`Missing translation for cue #${cue.number}.`);
    outputParts.push(source.slice(cursor, cue.start), text);
    cursor = cue.end;
  }
  outputParts.push(source.slice(cursor));
  await writeOutput(output, outputParts.join(''), signal);
  return cues.length;
}
