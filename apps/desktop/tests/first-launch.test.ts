// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  DesktopApi,
  DesktopStatus,
  SrtExportProgress,
  SrtExportResult,
} from '../src/contracts.js';

const html = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../src/index.html'),
  'utf8',
);
const inactiveStatus: DesktopStatus = {
  serverReady: true,
  serverError: null,
  ollamaReachable: false,
  ollamaInstalled: false,
  modelInstalled: false,
  model: 'Hy-MT2',
  extensionPath: 'extension',
  version: 'test',
  setupBusy: false,
};

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  globalThis.document.body.replaceChildren();
});

function el<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = globalThis.document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing test element: ${selector}`);
  return element;
}

async function startDesktop(overrides: Partial<DesktopApi> = {}) {
  vi.useFakeTimers();
  const body = html.split('<body>')[1].split('</body>')[0];
  globalThis.document.body.innerHTML = body;
  const api = {
    getStatus: vi.fn(async () => inactiveStatus),
    setupEverything: vi.fn(async () => ({ ok: true })),
    getControlPanel: vi.fn(async () => ({
      preferences: {
        automaticUpdates: false,
        launchAtLogin: false,
        interfaceLanguage: 'en',
      },
      systemLocale: 'en',
      serverSettings: { requestTimeoutMs: 45_000, maxRetries: 1, memoryCacheEntries: 1_000 },
      stats: null,
    })),
    getUpdateStatus: vi.fn(async () => ({
      supported: false,
      phase: 'disabled',
      currentVersion: 'test',
      availableVersion: null,
      progressPercent: null,
      message: '',
    })),
    openExtensionsPage: vi.fn(),
    getSrtPreviewEnabled: vi.fn(async () => false),
    onProgress: vi.fn(),
    onUpdateStatus: vi.fn(),
    ...overrides,
  };
  Object.defineProperty(globalThis.window, 'subTranslate', { value: api, configurable: true });
  await import('../src/renderer.js');
  await vi.advanceTimersByTimeAsync(0);
  return api;
}

describe('desktop first launch', () => {
  it('explains download size and first playback, and opens the selected browser step', async () => {
    const api = await startDesktop();
    expect(el('h2').textContent).toBe('Set up subtitles');
    expect(el('.setup-note').textContent).toMatch(/8 GB.*4\.6 GB/s);
    expect(el('.first-video').textContent).toContain('YouTube');
    expect(el('#setup-everything').textContent).toBe('Install the local engine');
    el('[data-browser="edge"]').click();
    expect(api.openExtensionsPage).toHaveBeenCalledWith('edge');
    expect(api.setupEverything).not.toHaveBeenCalled();
  });

  it('sets the current navigation page and focuses it', async () => {
    await startDesktop();
    el('[data-page-target="settings"]').click();
    expect(el('[data-page-target="settings"]').getAttribute('aria-current')).toBe('page');
    expect(el('[data-page-target="home"]').hasAttribute('aria-current')).toBe(false);
    expect(document.activeElement).toBe(el('[data-page="settings"]'));
  });

  it('shows cache failures next to the button and re-enables it', async () => {
    vi.spyOn(globalThis.window, 'confirm').mockReturnValue(true);
    await startDesktop({
      clearCache: async () => {
        throw new Error('test cache failure');
      },
    });
    el('[data-page-target="settings"]').click();
    const button = el<HTMLButtonElement>('#clear-cache');
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(el('#settings-message').textContent).toBe('test cache failure');
    expect(button.disabled).toBe(false);
  });

  it('confirms that diagnostics were copied on the help page', async () => {
    const copyDiagnostics = vi.fn(async () => {});
    await startDesktop({ copyDiagnostics });
    el('[data-page-target="help"]').click();
    el('#copy-diagnostics').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(copyDiagnostics).toHaveBeenCalledOnce();
    expect(el('#diagnostic-message').textContent).toBe('Diagnostics copied to the clipboard.');
  });

  it('does not imply the browser extension is installed when only the engine is ready', async () => {
    await startDesktop({
      getStatus: async () => ({
        ...inactiveStatus,
        ollamaReachable: true,
        ollamaInstalled: true,
        modelInstalled: true,
      }),
    });
    expect(el<HTMLButtonElement>('#setup-everything').disabled).toBe(true);
    expect(el('#setup-everything').textContent).toBe('Local engine ready ✓');
    expect(el('#global-message').textContent).toContain('load the browser extension in step 2');
    expect(el<HTMLButtonElement>('[data-browser="chrome"]').disabled).toBe(false);
  });

  it('allows retry after installation rejects without requiring an app restart', async () => {
    const confirmation = vi.spyOn(globalThis.window, 'confirm').mockReturnValue(true);
    const install = vi.fn(async () => {
      throw new Error('test failure');
    });
    await startDesktop({ setupEverything: install });
    const button = el<HTMLButtonElement>('#setup-everything');
    button.click();
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('4.6 GB'));
    expect(button.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(install).toHaveBeenCalledTimes(1);
    expect(el('#global-message').textContent).toContain('test failure');
    expect(button.disabled).toBe(false);
  });
});

describe('desktop SRT preview renderer', () => {
  it('keeps the experimental page inaccessible by default', async () => {
    await startDesktop();
    const link = el<HTMLButtonElement>('#srt-preview-link');
    expect(link.hidden).toBe(true);
    link.click();
    expect(el('[data-page="srt"]').hidden).toBe(true);
    expect(el('[data-page="home"]').hidden).toBe(false);
  });

  it('requires the local engine before opening native dialogs', async () => {
    const exportSrt = vi.fn(async (): Promise<SrtExportResult> => ({ kind: 'cancelled' }));
    await startDesktop({
      getSrtPreviewEnabled: async () => true,
      exportSrt,
      onSrtProgress: () => () => {},
    });
    const link = el<HTMLButtonElement>('#srt-preview-link');
    expect(link.hidden).toBe(false);
    link.click();
    const submit = el<HTMLButtonElement>('#srt-start');
    expect(submit.disabled).toBe(true);
    expect(el('#srt-message').textContent).toContain('Start the local engine');
    submit.click();
    expect(exportSrt).not.toHaveBeenCalled();
  });

  it('drives export from the language form, shows progress, and handles cancel', async () => {
    let reportProgress: ((progress: SrtExportProgress) => void) | undefined;
    let finishExport: ((result: SrtExportResult) => void) | undefined;
    const exportSrt = vi.fn(
      () =>
        new Promise<SrtExportResult>((resolve) => {
          finishExport = resolve;
        }),
    );
    const cancelSrt = vi.fn(async () => finishExport?.({ kind: 'cancelled' }));
    await startDesktop({
      getStatus: async () => ({
        ...inactiveStatus,
        ollamaReachable: true,
        ollamaInstalled: true,
        modelInstalled: true,
      }),
      getSrtPreviewEnabled: async () => true,
      exportSrt,
      cancelSrt,
      onSrtProgress: (callback) => {
        reportProgress = callback;
        return () => {};
      },
    });
    el('#srt-preview-link').click();
    expect(el('[data-page="srt"]').hidden).toBe(false);
    expect(document.activeElement).toBe(el('[data-page="srt"]'));
    el<HTMLSelectElement>('#srt-source').value = 'en';
    el<HTMLSelectElement>('#srt-target').value = 'zh';
    const submit = el<HTMLButtonElement>('#srt-start');
    const cancel = el<HTMLButtonElement>('#srt-cancel');
    submit.click();
    expect(exportSrt).toHaveBeenCalledWith({ source: 'en', target: 'zh' });
    expect(submit.disabled).toBe(true);
    reportProgress?.({ translated: 12, total: 15 });
    expect(el('#srt-message').textContent).toBe('12 of 15 subtitles translated.');
    expect(el<HTMLProgressElement>('#srt-progress').value).toBe(12);
    cancel.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(cancelSrt).toHaveBeenCalledOnce();
    expect(el('#srt-message').textContent).toBe('Translation cancelled. No file was created.');
    expect(submit.disabled).toBe(false);
  });
});
