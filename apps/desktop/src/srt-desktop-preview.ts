import { lstat } from 'node:fs/promises';
import { extname, parse, resolve } from 'node:path';

import { translateSrt } from '../../local-server/src/srt-export.js';
import type { SrtExportProgress, SrtExportRequest, SrtExportResult } from './contracts.js';

interface SrtDesktopOptions {
  port: number;
  isReady(): Promise<boolean>;
  chooseInput(): Promise<string | undefined>;
  chooseOutput(defaultPath: string): Promise<string | undefined>;
  onProgress(progress: SrtExportProgress): void;
}

function readRequest(input: unknown): SrtExportRequest | undefined {
  if (
    typeof input !== 'object' ||
    input === null ||
    Object.keys(input).some((key) => key !== 'source' && key !== 'target') ||
    !('source' in input) ||
    !('target' in input)
  ) {
    return;
  }
  const { source, target } = input;
  if (target !== 'fr' && target !== 'zh') return;
  if (source !== 'auto' && source !== 'en' && source !== 'fr' && source !== 'zh') return;
  return { source, target };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

export function createSrtDesktopPreview(
  options: SrtDesktopOptions,
  translateFile: typeof translateSrt = translateSrt,
) {
  let operation: AbortController | undefined;
  return {
    cancel(): void {
      operation?.abort();
    },
    async export(input: unknown): Promise<SrtExportResult> {
      const language = readRequest(input);
      if (!language) return { kind: 'invalid' };
      if (operation) return { kind: 'busy' };
      const controller = new AbortController();
      operation = controller;
      try {
        if (!(await options.isReady())) return { kind: 'unavailable' };
        controller.signal.throwIfAborted();
        const source = await options.chooseInput();
        if (!source) return { kind: 'cancelled' };
        controller.signal.throwIfAborted();
        const { ext, dir, name } = parse(source);
        if (ext.toLowerCase() !== '.srt') return { kind: 'invalid' };
        const target = await options.chooseOutput(resolve(dir, `${name}.${language.target}.srt`));
        if (!target) return { kind: 'cancelled' };
        controller.signal.throwIfAborted();
        if (extname(target).toLowerCase() !== '.srt') return { kind: 'invalid' };
        if (await pathExists(target)) return { kind: 'exists' };
        const count = await translateFile({
          input: source,
          output: target,
          target: language.target,
          ...(language.source === 'auto' ? {} : { source: language.source }),
          port: options.port,
          signal: controller.signal,
          onProgress: (translated, total) => options.onProgress({ translated, total }),
        });
        return { kind: 'complete', count };
      } catch {
        // Never return a raw filesystem/API error, file name, path or dialogue over IPC.
        return { kind: controller.signal.aborted ? 'cancelled' : 'failed' };
      } finally {
        operation = undefined;
      }
    },
  };
}
