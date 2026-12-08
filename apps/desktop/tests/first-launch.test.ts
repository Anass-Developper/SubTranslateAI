// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DesktopApi, DesktopStatus } from '../src/contracts.js';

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
  engineProfile: 'standard',
  enginePreviewAvailable: false,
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
        localEngine: 'standard',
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

  it('hides the engine chooser during a regular launch', async () => {
    await startDesktop();
    expect(el('#engine-choice').hidden).toBe(true);
  });

  it('asks before switching and waits for restart without downloading a model', async () => {
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const switchLocalEngine = vi.fn(async () => ({ ok: true }));
    const api = await startDesktop({
      getStatus: async () => ({ ...inactiveStatus, enginePreviewAvailable: true }),
      switchLocalEngine,
    });
    const picker = el<HTMLSelectElement>('#engine-profile');
    const apply = el<HTMLButtonElement>('#apply-engine-profile');
    expect(el('#engine-choice').hidden).toBe(false);
    expect(apply.disabled).toBe(true);
    picker.value = 'light';
    picker.dispatchEvent(new Event('change'));
    apply.click();
    expect(switchLocalEngine).not.toHaveBeenCalled();
    apply.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('Hy-MT3-1.8B'));
    expect(switchLocalEngine).toHaveBeenCalledExactlyOnceWith('light');
    expect(api.setupEverything).not.toHaveBeenCalled();
    expect(apply.disabled).toBe(true);
    expect(el('#engine-profile-message').textContent).toBe('Restarting the app…');
  });

  it('shows the light profile size and model name when requesting installation', async () => {
    const confirmation = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await startDesktop({
      getStatus: async () => ({
        ...inactiveStatus,
        enginePreviewAvailable: true,
        engineProfile: 'light',
      }),
    });
    expect(el('#engine-storage-note').textContent).toContain('1.35 GB');
    expect(el('#model-state').textContent).toContain('Hy-MT3-1.8B');
    el('#setup-everything').click();
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('1.35 GB'));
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

describe('Ollama signature recovery', () => {
  it('links to official manual installation after automatic verification fails', async () => {
    const openOllamaDownload = vi.fn(async () => {});
    await startDesktop({
      getStatus: vi.fn(async () => ({ ...inactiveStatus, setupRecovery: 'ollama-manual' })),
      openOllamaDownload,
    });
    expect(el('#ollama-manual-recovery').hidden).toBe(false);
    expect(el('#ollama-recovery-text').textContent).toContain('Do not bypass');
    el<HTMLButtonElement>('#open-ollama-recovery').click();
    expect(openOllamaDownload).toHaveBeenCalledOnce();
  });

  it('keeps recovery out of the normal first-run UI', async () => {
    await startDesktop();
    expect(el('#ollama-manual-recovery').hidden).toBe(true);
  });
});
