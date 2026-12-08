import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, freemem, totalmem, uptime } from 'node:os';
import { join, resolve } from 'node:path';

import { DEFAULT_SERVER_SETTINGS, type ServerSettings, type Stats } from '@dual-subtitles/shared';
import { app, BrowserWindow, clipboard, ipcMain, nativeTheme, shell } from 'electron';
import type { FastifyInstance } from 'fastify';

import { loadConfig } from '../../local-server/src/config.js';
import { buildServer } from '../../local-server/src/server.js';
import type {
  AppPreferences,
  ControlPanelState,
  DesktopStatus,
  EditableServerSettings,
  InstallResult,
  SaveControlSettingsInput,
  UpdateStatus,
} from './contracts.js';
import { redactDiagnosticText } from './diagnostic-redaction.js';
import { isInterfaceLanguage, resolveInterfaceLocale, translate, type MessageKey } from './i18n.js';
import {
  LOCAL_ENGINES,
  activeLocalEngineId,
  isLocalEngineId,
  type LocalEngineId,
} from './local-engine.js';
import {
  downloadOllamaInstaller,
  InstallerSignatureError,
  type InstallerSignatureFailure,
  runOllamaInstaller,
  verifyOllamaInstaller,
} from './ollama-installer.js';
import { disableOllamaLaunchAtLogin, stopOllamaProcesses } from './ollama-lifecycle.js';
import { ollamaModelNames } from './ollama-status.js';
import { DEFAULT_APP_PREFERENCES, readPreferences, writePreferences } from './preferences.js';
import { readUpdateUrl, UpdateManager } from './update-manager.js';

const enginePreviewAvailable = !app.isPackaged && process.argv.includes('--local-engine-preview');
const OLLAMA_TAGS_URL = 'http://127.0.0.1:11434/api/tags';
const OLLAMA_PS_URL = 'http://127.0.0.1:11434/api/ps';
const OLLAMA_VERSION_URL = 'http://127.0.0.1:11434/api/version';
const SERVER_URL = 'http://127.0.0.1:47831';
const currentDirectory = __dirname;
const hiddenLaunch = process.argv.includes('--hidden');
const smokeTest = process.argv.includes('--smoke-test');
const smokePort = process.env.SUBTRANSLATE_SMOKE_PORT;
const smokeDataDirectory = process.env.SUBTRANSLATE_SMOKE_DATA_DIR;

if (smokeTest && smokePort && /^\d{2,5}$/u.test(smokePort)) {
  app.commandLine.appendSwitch('remote-debugging-port', smokePort);
}
if (smokeTest && smokeDataDirectory) {
  app.setPath('userData', smokeDataDirectory);
}

type SetupStage = 'download' | 'signature' | 'install' | 'start' | 'model';
type ServerErrorKey = 'serverReused' | 'serverStartFailed' | 'appStartFailed';

interface SetupFailure {
  occurredAt: string;
  stage: SetupStage;
  message: string;
  technicalDetails: string;
  signatureReason?: InstallerSignatureFailure;
}

let mainWindow: BrowserWindow | null = null;
let server: FastifyInstance | null = null;
let serverReady = false;
let serverErrorKey: ServerErrorKey | null = null;
let serverTechnicalError: string | null = null;
let lastSetupError: SetupFailure | null = null;
let setupBusy = false;
let engineSwitching = false;
let preferenceWriteInProgress = false;
let engineProfile: LocalEngineId = 'standard';
let quitting = false;
let preferences: AppPreferences = { ...DEFAULT_APP_PREFERENCES };
let updateManager: UpdateManager | null = null;
let ollamaServerProcess: ChildProcess | null = null;

console.error(`[SubTranslateAI] Démarrage (Electron ${process.versions.electron}).`);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
  void app
    .whenReady()
    .then(async () => {
      const storedPreferences = await readPreferences(preferencesPath());
      preferences = { ...storedPreferences, launchAtLogin: false };
      engineProfile = activeLocalEngineId(preferences.localEngine, app.isPackaged, process.argv);
      if (storedPreferences.launchAtLogin) await writePreferences(preferencesPath(), preferences);
      lastSetupError = await readLastSetupError();
      applyLoginPreference(false);
      await disableOllamaLaunchAtLogin();
      registerIpcHandlers();
      await syncExtensionFiles();
      await startServer();
      createWindow();
      await initializeUpdates();
      void ensureOllamaRunning(false);
      if (preferences.automaticUpdates) {
        setTimeout(() => void updateManager?.check(), 5_000);
      }
    })
    .catch((error: unknown) => {
      console.error('[SubTranslateAI] Initialisation impossible.', error);
      serverErrorKey = 'appStartFailed';
    });
}

app.on('window-all-closed', () => void shutdown());

async function startServer(): Promise<void> {
  try {
    const config = loadConfig({
      ...process.env,
      OPENCODE_GO_API_KEY: '',
      TRANSLATION_PROVIDER: 'ollama',
      OLLAMA_ENDPOINT: 'http://127.0.0.1:11434/api/chat',
      OLLAMA_MODEL: LOCAL_ENGINES[engineProfile].modelId,
      OLLAMA_MODEL_TYPE: LOCAL_ENGINES[engineProfile].modelType,
      OLLAMA_CONCURRENCY: '2',
      DATABASE_PATH: join(app.getPath('userData'), LOCAL_ENGINES[engineProfile].database),
      LOG_LEVEL: 'warn',
      PORT: '47831',
      REQUEST_TIMEOUT_MS: '45000',
    });
    server = await buildServer({ config });
    await server.listen({ host: config.host, port: config.port });
    serverReady = true;
    serverErrorKey = null;
    serverTechnicalError = null;
  } catch (error) {
    console.error("[SubTranslateAI] Le serveur local n'a pas pu démarrer.", error);
    serverTechnicalError = error instanceof Error ? (error.stack ?? error.message) : String(error);
    if (engineProfile === 'standard' && (await existingServerIsHealthy())) {
      server = null;
      serverReady = true;
      serverErrorKey = 'serverReused';
      return;
    }
    serverErrorKey = 'serverStartFailed';
    if (server) await server.close().catch(() => undefined);
    server = null;
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1_020,
    height: 780,
    minWidth: 760,
    minHeight: 640,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#181c20' : '#f5f6f7',
    title: 'SubTranslateAI',
    icon: join(currentDirectory, 'icon.png'),
    webPreferences: {
      preload: join(currentDirectory, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.once('ready-to-show', () => {
    if (!hiddenLaunch) mainWindow?.show();
  });
  mainWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    void shutdown();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  void mainWindow.loadFile(join(currentDirectory, 'index.html'));
}

function showMainWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function registerIpcHandlers(): void {
  ipcMain.handle('desktop:get-status', async (): Promise<DesktopStatus> => getStatus());
  ipcMain.handle('desktop:setup-everything', async (): Promise<InstallResult> => setupEverything());
  ipcMain.handle('desktop:install-model', async (): Promise<InstallResult> => installModel());
  ipcMain.handle(
    'desktop:switch-local-engine',
    async (event, input: unknown): Promise<InstallResult> => {
      if (
        event.sender !== mainWindow?.webContents ||
        event.senderFrame !== mainWindow?.webContents.mainFrame
      ) {
        return { ok: false };
      }
      return switchLocalEngine(input);
    },
  );
  ipcMain.handle('desktop:get-control-panel', async (): Promise<ControlPanelState> =>
    getControlPanel(),
  );
  ipcMain.handle(
    'desktop:save-control-panel',
    async (_event, input: unknown): Promise<ControlPanelState> => saveControlPanel(input),
  );
  ipcMain.handle('desktop:clear-cache', async (): Promise<InstallResult> => clearCache());
  ipcMain.handle('desktop:get-update-status', (): UpdateStatus => updateStatus());
  ipcMain.handle('desktop:check-updates', async (): Promise<UpdateStatus> => {
    return (await updateManager?.check(true)) ?? updateStatus();
  });
  ipcMain.handle('desktop:install-update', () => updateManager?.install());
  ipcMain.handle('desktop:open-extension-folder', async () => shell.openPath(extensionPath()));
  ipcMain.handle('desktop:open-extensions-page', async (_event, browser: unknown) => {
    if (browser === 'chrome' || browser === 'edge') await openExtensionsPage(browser);
  });
  ipcMain.handle('desktop:open-ollama-download', async () => {
    await shell.openExternal('https://ollama.com/download/windows');
  });
  ipcMain.handle('desktop:copy-diagnostics', async () => copyDiagnostics());
}

async function initializeUpdates(): Promise<void> {
  const updateUrl = await readUpdateUrl(join(currentDirectory, 'update-config.json'));
  updateManager = new UpdateManager({
    currentVersion: app.getVersion(),
    updateUrl,
    packaged: app.isPackaged,
    locale: activeLocale(),
    notify: (status) => mainWindow?.webContents.send('desktop:update-status', status),
  });
  updateManager.setEnabled(preferences.automaticUpdates);
}

async function getStatus(): Promise<DesktopStatus> {
  const ollamaExecutable = findOllamaExecutable();
  const tags = await fetchOllamaTags();
  return {
    serverReady,
    serverError: serverErrorKey ? translate(activeLocale(), serverErrorKey) : null,
    ollamaReachable: tags !== null,
    ollamaInstalled: ollamaExecutable !== null,
    modelInstalled: tags?.includes(LOCAL_ENGINES[engineProfile].modelId) ?? false,
    model: LOCAL_ENGINES[engineProfile].modelId,
    engineProfile,
    enginePreviewAvailable,
    extensionPath: extensionPath(),
    version: app.getVersion(),
    setupBusy,
    ...(!ollamaExecutable && lastSetupError?.stage === 'signature'
      ? { setupRecovery: 'ollama-manual' as const }
      : {}),
  };
}

async function setupEverything(): Promise<InstallResult> {
  if (setupBusy || engineSwitching)
    return { ok: false, error: translate(activeLocale(), 'setupAlreadyRunning') };
  setupBusy = true;
  let stage: SetupStage = 'download';
  try {
    let executable = findOllamaExecutable();
    if (!executable) {
      sendProgressMessage('ollamaDownloadOfficial');
      const installerPath = join(app.getPath('temp'), 'SubTranslateAI-OllamaSetup.exe');
      try {
        await downloadOllamaInstaller(installerPath, (percent) => {
          sendProgress(
            percent === null
              ? translate(activeLocale(), 'ollamaDownloadOfficial')
              : translate(activeLocale(), 'ollamaDownloadProgress', {
                  percent: Math.round(percent),
                }),
          );
        });
        stage = 'signature';
        sendProgressMessage('ollamaSignatureCheck');
        await verifyOllamaInstaller(installerPath);
        stage = 'install';
        sendProgressMessage('ollamaInstalling');
        await runOllamaInstaller(installerPath);
        await disableOllamaLaunchAtLogin();
      } finally {
        await rm(installerPath, { force: true }).catch(() => undefined);
      }
      executable = await waitForOllamaExecutable(90_000);
      if (!executable) throw new Error(translate(activeLocale(), 'ollamaExecutableMissing'));
    }
    stage = 'start';
    await ensureOllamaRunning(true);
    stage = 'model';
    await pullModel(executable);
    lastSetupError = null;
    await rm(setupErrorPath(), { force: true }).catch(() => undefined);
    sendProgressMessage(
      engineProfile === 'light' ? 'experimentalInstalledMessage' : 'setupFinished',
    );
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const occurredAt = new Date().toISOString();
    lastSetupError = {
      occurredAt,
      stage,
      message: message.slice(0, 300),
      technicalDetails: readableDiagnosticError(error),
      ...(error instanceof InstallerSignatureError ? { signatureReason: error.reason } : {}),
    };
    // Persist only a fixed summary. Network and process errors can contain local paths,
    // URLs or upstream text; their bounded details remain in memory until the app exits.
    const persistedFailure: SetupFailure = {
      occurredAt,
      stage,
      message: setupFailureSummary(stage),
      technicalDetails: translate(activeLocale(), 'technicalDetailsNotStored'),
      ...(lastSetupError.signatureReason
        ? { signatureReason: lastSetupError.signatureReason }
        : {}),
    };
    await writeFile(
      setupErrorPath(),
      `${JSON.stringify(persistedFailure, null, 2)}\n`,
      'utf8',
    ).catch(() => undefined);
    const summary = setupFailureSummary(stage);
    sendProgress(summary);
    return { ok: false, error: summary };
  } finally {
    setupBusy = false;
  }
}

async function installModel(): Promise<InstallResult> {
  const executable = findOllamaExecutable();
  if (!executable) return setupEverything();
  if (setupBusy || engineSwitching)
    return { ok: false, error: translate(activeLocale(), 'setupAlreadyRunning') };
  setupBusy = true;
  try {
    await ensureOllamaRunning(true);
    await pullModel(executable);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendProgress(message);
    return { ok: false, error: message };
  } finally {
    setupBusy = false;
  }
}

async function pullModel(executable: string): Promise<void> {
  const model = LOCAL_ENGINES[engineProfile];
  const values = {
    model: model.name,
    size: new Intl.NumberFormat(activeLocale()).format(model.downloadGb),
  };
  const tags = await fetchOllamaTags();
  if (tags?.includes(model.modelId)) {
    sendProgressMessage('modelAlreadyInstalled', values);
    return;
  }
  sendProgressMessage('modelDownloadStart', values);
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(executable, ['pull', model.modelId], {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', () => sendProgressMessage('modelDownloadRunning', values));
    child.stderr.on('data', (chunk: Buffer) => {
      const match = chunk.toString('utf8').match(/(\d{1,3})%/u);
      sendProgress(
        match
          ? translate(activeLocale(), 'modelDownloadProgress', { ...values, percent: match[1] })
          : translate(activeLocale(), 'modelChecking'),
      );
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolvePromise();
      else
        reject(
          new Error(
            translate(activeLocale(), 'ollamaStopped', {
              code: code ?? translate(activeLocale(), 'unknown'),
            }),
          ),
        );
    });
  });
  sendProgressMessage(
    engineProfile === 'light' ? 'modelReadyExperimental' : 'modelInstalled',
    values,
  );
}

async function ensureOllamaRunning(required: boolean): Promise<boolean> {
  if ((await fetchOllamaTags()) !== null) return true;
  const executable = findOllamaExecutable();
  if (!executable) {
    if (required) throw new Error(translate(activeLocale(), 'ollamaNotInstalled'));
    return false;
  }
  sendProgressMessage('ollamaEngineStarting');
  const child = spawn(executable, ['serve'], {
    detached: false,
    env: { ...process.env, OLLAMA_NO_CLOUD: '1' },
    windowsHide: true,
    shell: false,
    stdio: 'ignore',
  });
  ollamaServerProcess = child;
  const stoppedBeforeReady = new Promise<boolean>((resolvePromise) => {
    child.once('error', (error) => {
      if (ollamaServerProcess === child) ollamaServerProcess = null;
      console.error('[SubTranslateAI] Ollama could not start.', error);
      resolvePromise(false);
    });
    child.once('exit', () => {
      if (ollamaServerProcess === child) ollamaServerProcess = null;
      resolvePromise(false);
    });
  });
  const ready = await Promise.race([waitForOllama(45_000), stoppedBeforeReady]);
  if (!ready && required) throw new Error(translate(activeLocale(), 'ollamaServiceFailed'));
  return ready;
}

async function fetchOllamaTags(): Promise<string[] | null> {
  try {
    const response = await fetch(OLLAMA_TAGS_URL, { signal: AbortSignal.timeout(2_500) });
    if (!response.ok) return null;
    return ollamaModelNames(await response.json());
  } catch {
    return null;
  }
}

async function waitForOllama(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await fetchOllamaTags()) !== null) return true;
    await delay(1_000);
  }
  return false;
}

async function waitForOllamaExecutable(timeoutMs: number): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const executable = findOllamaExecutable();
    if (executable) return executable;
    await delay(1_000);
  }
  return null;
}

function findOllamaExecutable(): string | null {
  const localAppData = process.env.LOCALAPPDATA;
  const candidates = [
    localAppData ? join(localAppData, 'Programs', 'Ollama', 'ollama.exe') : null,
    ...(process.env.PATH ?? '')
      .split(';')
      .filter(Boolean)
      .map((entry) => join(entry, 'ollama.exe')),
  ];
  return (
    candidates.find((candidate): candidate is string =>
      Boolean(candidate && existsSync(candidate)),
    ) ?? null
  );
}

async function getControlPanel(): Promise<ControlPanelState> {
  const [serverSettings, stats] = await Promise.all([fetchServerSettings(), fetchStats()]);
  return {
    preferences: { ...preferences },
    systemLocale: resolveInterfaceLocale('auto', app.getLocale()),
    serverSettings: editableServerSettings(serverSettings),
    stats: stats
      ? {
          translatedLines: stats.translatedLines,
          cacheHits: stats.cacheHits,
          errors: stats.errors,
          cacheEntries: stats.cacheEntries,
          cacheHitRate: stats.cacheHitRate,
        }
      : null,
  };
}

async function saveControlPanel(input: unknown): Promise<ControlPanelState> {
  if (engineSwitching || preferenceWriteInProgress) {
    throw new Error(translate(activeLocale(), 'settingsBusy'));
  }
  const next = validateControlInput(input);
  const updatedPreferences = {
    ...preferences,
    automaticUpdates: next.automaticUpdates,
    launchAtLogin: false,
    interfaceLanguage: next.interfaceLanguage,
  };
  preferenceWriteInProgress = true;
  try {
    await writePreferences(preferencesPath(), updatedPreferences);
    preferences = updatedPreferences;
  } finally {
    preferenceWriteInProgress = false;
  }
  applyLoginPreference(false);
  updateManager?.setEnabled(preferences.automaticUpdates);
  updateManager?.setLocale(activeLocale());
  await serverRequest('/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requestTimeoutMs: next.requestTimeoutMs,
      maxRetries: next.maxRetries,
      memoryCacheEntries: next.memoryCacheEntries,
    }),
  });
  sendProgressMessage('settingsSaved');
  return getControlPanel();
}

function validateControlInput(value: unknown): SaveControlSettingsInput {
  if (typeof value !== 'object' || value === null) {
    throw new Error(translate(activeLocale(), 'invalidSettings'));
  }
  const input = value as Partial<SaveControlSettingsInput>;
  if (typeof input.automaticUpdates !== 'boolean' || typeof input.launchAtLogin !== 'boolean') {
    throw new Error(translate(activeLocale(), 'invalidStartupOptions'));
  }
  if (!isInterfaceLanguage(input.interfaceLanguage)) {
    throw new Error(translate(activeLocale(), 'invalidLanguage'));
  }
  return {
    automaticUpdates: input.automaticUpdates,
    launchAtLogin: input.launchAtLogin,
    interfaceLanguage: input.interfaceLanguage,
    requestTimeoutMs: boundedInteger(input.requestTimeoutMs, 5_000, 120_000),
    maxRetries: boundedInteger(input.maxRetries, 0, 5),
    memoryCacheEntries: boundedInteger(input.memoryCacheEntries, 100, 20_000),
  };
}

function boundedInteger(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(translate(activeLocale(), 'boundedValue', { minimum, maximum }));
  }
  return value;
}

async function fetchServerSettings(): Promise<ServerSettings> {
  try {
    return (await serverRequest('/settings')) as ServerSettings;
  } catch {
    return { ...DEFAULT_SERVER_SETTINGS };
  }
}

async function fetchStats(): Promise<Stats | null> {
  try {
    return (await serverRequest('/stats')) as Stats;
  } catch {
    return null;
  }
}

function editableServerSettings(settings: ServerSettings): EditableServerSettings {
  return {
    requestTimeoutMs: settings.requestTimeoutMs,
    maxRetries: settings.maxRetries,
    memoryCacheEntries: settings.memoryCacheEntries,
  };
}

async function clearCache(): Promise<InstallResult> {
  try {
    const result = (await serverRequest('/cache', { method: 'DELETE' })) as { cleared?: unknown };
    const cleared = typeof result.cleared === 'number' ? result.cleared : 0;
    sendProgressMessage('cacheCleared', { count: cleared });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function serverRequest(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(`${SERVER_URL}${path}`, {
    ...init,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(translate(activeLocale(), 'serverHttpError', { status: response.status }));
  }
  return response.json();
}

async function copyDiagnostics(): Promise<void> {
  const [status, controls, serverStats, ollamaRuntime, gpu] = await Promise.all([
    getStatus(),
    getControlPanel(),
    fetchStats(),
    getOllamaRuntimeDiagnostics(),
    app.getGPUInfo('basic').catch((error: unknown) => ({
      error: error instanceof Error ? error.message : String(error),
    })),
  ]);
  const processors = cpus();
  const diagnosticJson = JSON.stringify(
    {
      app: 'SubTranslateAI',
      diagnosticFormatVersion: 2,
      generatedAt: new Date().toISOString(),
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      system: {
        cpuModel: processors[0]?.model ?? null,
        logicalProcessors: processors.length,
        totalMemoryBytes: totalmem(),
        freeMemoryBytes: freemem(),
        systemUptimeSeconds: Math.floor(uptime()),
        gpu,
      },
      status,
      ollamaRuntime,
      serverTechnicalError,
      lastSetupError,
      update: updateStatus(),
      settings: controls.serverSettings,
      stats: serverStats ?? controls.stats,
    },
    null,
    2,
  );
  clipboard.writeText(
    redactDiagnosticText(diagnosticJson, [
      { value: app.getPath('userData'), replacement: '<APP_DATA>' },
      { value: app.getPath('temp'), replacement: '<TEMP>' },
      { value: app.getPath('home'), replacement: '<USER_HOME>' },
    ]),
  );
  sendProgressMessage('diagnosticsCopied');
}

async function getOllamaRuntimeDiagnostics(): Promise<unknown> {
  const [versionResult, processesResult] = await Promise.allSettled([
    fetchLocalJson(OLLAMA_VERSION_URL),
    fetchLocalJson(OLLAMA_PS_URL),
  ]);
  return {
    version:
      versionResult.status === 'fulfilled' ? stringProperty(versionResult.value, 'version') : null,
    loadedModels:
      processesResult.status === 'fulfilled' ? sanitizeLoadedModels(processesResult.value) : [],
    versionError:
      versionResult.status === 'rejected' ? readableDiagnosticError(versionResult.reason) : null,
    processesError:
      processesResult.status === 'rejected'
        ? readableDiagnosticError(processesResult.reason)
        : null,
  };
}

async function fetchLocalJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(2_500) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function sanitizeLoadedModels(payload: unknown): unknown[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const models = (payload as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  return models.slice(0, 10).map((entry) => {
    const model =
      typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
    const details =
      typeof model.details === 'object' && model.details !== null
        ? (model.details as Record<string, unknown>)
        : {};
    return {
      name: typeof model.name === 'string' ? model.name : null,
      sizeBytes: finiteNumber(model.size),
      vramBytes: finiteNumber(model.size_vram),
      expiresAt: typeof model.expires_at === 'string' ? model.expires_at : null,
      family: typeof details.family === 'string' ? details.family : null,
      parameterSize: typeof details.parameter_size === 'string' ? details.parameter_size : null,
      quantization:
        typeof details.quantization_level === 'string' ? details.quantization_level : null,
    };
  });
}

function stringProperty(value: unknown, key: string): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const property = (value as Record<string, unknown>)[key];
  return typeof property === 'string' ? property : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readableDiagnosticError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

function setupFailureSummary(stage: SetupStage): string {
  const keys: Record<SetupStage, MessageKey> = {
    download: 'setupDownloadFailed',
    signature: 'setupSignatureFailed',
    install: 'setupInstallFailed',
    start: 'setupStartFailed',
    model: 'setupModelFailed',
  };
  return translate(activeLocale(), keys[stage]);
}

async function openExtensionsPage(browser: 'chrome' | 'edge'): Promise<void> {
  const executable = findBrowserExecutable(browser);
  const url = browser === 'chrome' ? 'chrome://extensions' : 'edge://extensions';
  if (!executable) {
    clipboard.writeText(url);
    sendProgressMessage('browserUrlCopied', { url });
    return;
  }
  spawn(executable, [url], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
}

function findBrowserExecutable(browser: 'chrome' | 'edge'): string | null {
  const programFiles = [
    process.env.PROGRAMFILES,
    process.env['PROGRAMFILES(X86)'],
    process.env.LOCALAPPDATA,
  ];
  const relative =
    browser === 'chrome'
      ? join('Google', 'Chrome', 'Application', 'chrome.exe')
      : join('Microsoft', 'Edge', 'Application', 'msedge.exe');
  return (
    programFiles
      .filter((entry): entry is string => Boolean(entry))
      .map((entry) => join(entry, relative))
      .find(existsSync) ?? null
  );
}

function applyLoginPreference(enabled: boolean): void {
  if (!app.isPackaged || smokeTest) return;
  app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
}

function preferencesPath(): string {
  return join(app.getPath('userData'), 'preferences.json');
}

function setupErrorPath(): string {
  return join(app.getPath('userData'), 'last-setup-error.json');
}

async function readLastSetupError(): Promise<SetupFailure | null> {
  try {
    const value = JSON.parse(await readFile(setupErrorPath(), 'utf8')) as Partial<SetupFailure>;
    if (
      typeof value.occurredAt !== 'string' ||
      !['download', 'signature', 'install', 'start', 'model'].includes(value.stage ?? '') ||
      typeof value.message !== 'string' ||
      typeof value.technicalDetails !== 'string'
    ) {
      return null;
    }
    return value as SetupFailure;
  } catch {
    return null;
  }
}

function extensionPath(): string {
  return join(app.getPath('userData'), 'extension');
}

function bundledExtensionPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'extension')
    : resolve(app.getAppPath(), '../extension/dist');
}

async function syncExtensionFiles(): Promise<void> {
  await cp(bundledExtensionPath(), extensionPath(), { recursive: true, force: true });
}

function sendProgress(message: string): void {
  mainWindow?.webContents.send('desktop:progress', message);
}

function sendProgressMessage(
  key: MessageKey,
  values: Readonly<Record<string, string | number>> = {},
): void {
  sendProgress(translate(activeLocale(), key, values));
}

function activeLocale() {
  return resolveInterfaceLocale(preferences.interfaceLanguage, app.getLocale());
}

function updateStatus(): UpdateStatus {
  return (
    updateManager?.getStatus() ?? {
      supported: false,
      phase: 'disabled',
      currentVersion: app.getVersion(),
      availableVersion: null,
      progressPercent: null,
      message: translate(activeLocale(), 'updatesNotInitialized'),
    }
  );
}

async function existingServerIsHealthy(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`, { signal: AbortSignal.timeout(1_500) });
    if (!response.ok) return false;
    const health = (await response.json()) as { provider?: unknown; model?: unknown } | null;
    return health?.provider === 'ollama' && health?.model === LOCAL_ENGINES[engineProfile].modelId;
  } catch {
    return false;
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

async function switchLocalEngine(input: unknown): Promise<InstallResult> {
  const language = activeLocale();
  if (!enginePreviewAvailable || !isLocalEngineId(input)) {
    return { ok: false, error: translate(language, 'invalidEngine') };
  }
  if (setupBusy || engineSwitching || preferenceWriteInProgress || quitting) {
    return { ok: false, error: translate(language, 'setupAlreadyRunning') };
  }
  if (input === engineProfile) return { ok: true };
  engineSwitching = true;
  try {
    await writePreferences(preferencesPath(), { ...preferences, localEngine: input });
    preferences = { ...preferences, localEngine: input };
    // Finish delivering this IPC response before closing the renderer.
    setTimeout(() => void shutdown(true), 100);
    return { ok: true };
  } catch {
    engineSwitching = false;
    return { ok: false, error: translate(language, 'engineSwitchFailed') };
  }
}

async function shutdown(relaunch = false): Promise<void> {
  if (quitting) return;
  quitting = true;
  if (server) await server.close().catch(() => undefined);
  await disableOllamaLaunchAtLogin();
  if (ollamaServerProcess && !ollamaServerProcess.killed) ollamaServerProcess.kill();
  if (!relaunch)
    await stopOllamaProcesses(findOllamaExecutable(), LOCAL_ENGINES[engineProfile].modelId);
  ollamaServerProcess = null;
  if (relaunch) app.relaunch();
  app.quit();
}
