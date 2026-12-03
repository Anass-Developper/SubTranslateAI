import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const temp = process.argv[2];
if (
  process.platform !== 'win32' ||
  process.env.GITHUB_ACTIONS !== 'true' ||
  !temp ||
  !isAbsolute(temp)
) {
  throw new Error('Use smoke-installer.ps1 -IncludeTranslation on a disposable Windows CI runner.');
}

const port = '47832';
const host = '127.0.0.1';

async function waitFor(test, duration, message) {
  const end = Date.now() + duration;
  do {
    const result = await test();
    if (result) return result;
    await sleep(600);
  } while (Date.now() < end);
  throw new Error(message);
}

const debuggerUrl = await waitFor(
  async () => {
    try {
      const response = await fetch(`http://${host}:${port}/json/list`, {
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) return null;
      const targets = await response.json();
      const page = targets.find(
        (target) => target.type === 'page' && /\/index\.html$/u.test(new URL(target.url).pathname),
      );
      const endpoint = new URL(page?.webSocketDebuggerUrl);
      if (endpoint.protocol !== 'ws:' || endpoint.hostname !== host || endpoint.port !== port) {
        return null;
      }
      return endpoint;
    } catch {
      return null;
    }
  },
  15_000,
  'The installed Electron page did not expose a loopback test session.',
);

const ws = new WebSocket(debuggerUrl);
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    ws.close();
    reject(new Error('Timed out connecting to the installed Electron page.'));
  }, 5000);
  ws.addEventListener(
    'open',
    () => {
      clearTimeout(timer);
      resolve();
    },
    { once: true },
  );
  ws.addEventListener(
    'error',
    () => {
      clearTimeout(timer);
      reject(new Error('Could not connect to the installed Electron page.'));
    },
    { once: true },
  );
});

let nextId = 0;
const pending = new Map();
let accepted = false;
let confirmation;
function command(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timed out in ${method}.`));
    }, 10_000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
ws.addEventListener('message', ({ data }) => {
  const event = JSON.parse(data);
  const request = pending.get(event.id);
  if (request) {
    pending.delete(event.id);
    clearTimeout(request.timer);
    if (event.error) request.reject(new Error(event.error.message));
    else request.resolve(event.result);
  } else if (event.method === 'Page.javascriptDialogOpening' && event.params.type === 'confirm') {
    // The test is explicitly opting into the real setup from a disposable runner.
    confirmation = command('Page.handleJavaScriptDialog', { accept: true }).then(
      () => {
        accepted = true;
        return null;
      },
      (error) => error,
    );
  }
});

async function evaluate(expression) {
  const result = await command('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.text);
  return result.result.value;
}

const setupSummaries = {
  download: 'The desktop could not download the official Ollama installer.',
  signature: 'The desktop rejected the official Ollama installer signature.',
  install: 'The desktop could not complete the Ollama installation.',
  start: 'The desktop could not start the local Ollama service.',
  model: 'The desktop could not download its selected translation model.',
};
let lastStatus;
let firstRunDiagnostic = 'stage=unavailable';

async function setupDiagnostic() {
  const snapshot = lastStatus ?? {};
  const state = {
    installed: snapshot.ollamaInstalled === true,
    reachable: snapshot.ollamaReachable === true,
    modelInstalled: snapshot.modelInstalled === true,
    busy: snapshot.setupBusy === true,
  };
  let stage;
  let signatureReason;
  const knownSignatureReasons = new Set([
    'NotSigned',
    'HashMismatch',
    'NotTrusted',
    'UnknownError',
    'NotSupportedFileFormat',
    'Incompatible',
    'PublisherMismatch',
    'PowerShellProcessFailed',
    'AuthenticodeCommandFailed',
    'SecurityModuleLoadFailed',
    'AuthenticodeObjectNotFound',
    'AuthenticodePermissionDenied',
    'AuthenticodeResourceUnavailable',
    'InvalidVerificationOutput',
    'VerificationFailed',
  ]);
  try {
    // The production app already persists safe summaries. Never print raw messages,
    // paths, URLs, stdout, environment values, or upstream details from this file.
    const failure = JSON.parse(
      await readFile(join(temp, 'profile', 'last-setup-error.json'), 'utf8'),
    );
    if (typeof failure.stage === 'string' && Object.hasOwn(setupSummaries, failure.stage)) {
      stage = failure.stage;
      if (stage === 'signature' && knownSignatureReasons.has(failure.signatureReason)) {
        signatureReason = failure.signatureReason;
      }
    }
  } catch {
    // A renderer or runner failure can occur before the app persists a stage.
  }
  return `stage=${stage ?? 'unavailable'}; ${stage ? setupSummaries[stage] + ' ' : ''}signature=${signatureReason ?? 'unavailable'}; status=${JSON.stringify(state)}`;
}

try {
  await command('Page.enable');
  await waitFor(
    () => evaluate(`Boolean(document.querySelector('#setup-everything') && window.subTranslate)`),
    10_000,
    'The local installation button was not rendered.',
  );
  const initial = await evaluate('window.subTranslate.getStatus()');
  lastStatus = initial;
  assert.equal(initial.ollamaInstalled, false, 'The runner already had an Ollama executable.');
  assert.equal(initial.ollamaReachable, false, 'The runner already had a running Ollama server.');
  assert.equal(initial.modelInstalled, false, 'The initial model was not absent.');

  // Queue the click so the JS evaluation returns before the confirmation dialog opens.
  await evaluate(`setTimeout(() => document.querySelector('#setup-everything').click(), 0)`);
  await waitFor(
    async () => {
      if (confirmation) {
        const error = await confirmation;
        if (error) throw error;
      }
      return accepted;
    },
    10_000,
    'The actual setup button did not ask for confirmation.',
  );
  const readyAfter = Date.now() + 5000;
  let observedBusy = false;
  await waitFor(
    async () => {
      const status = await evaluate('window.subTranslate.getStatus()');
      lastStatus = status;
      if (status.modelInstalled && !status.setupBusy) return status.ollamaReachable;
      observedBusy ||= status.setupBusy;
      if (!status.setupBusy && (observedBusy || Date.now() > readyAfter)) {
        firstRunDiagnostic = await setupDiagnostic();
        throw new Error(
          `Desktop setup stopped before the real local model became ready (${firstRunDiagnostic}).`,
        );
      }
      return false;
    },
    27 * 60_000,
    'Ollama and the requested model did not become ready.',
  );
  console.log('Verified: desktop button, confirmation, Ollama installation, and model download.');

  const dir = join(temp, 'translation-fixture');
  await mkdir(dir);
  const source = join(dir, 'sample.srt');
  const times = ['00:00:00,000 --> 00:00:01,900', '00:00:02,100 --> 00:00:04,500'];
  const sample = `1\n${times[0]}\nThe red train arrives at noon.\n\n2\n${times[1]}\nThe blue ticket is on the table.\n`;
  await writeFile(source, sample, 'utf8');
  async function translate(language, output) {
    return exec(
      process.execPath,
      [
        'apps/local-server/dist/translate-srt.js',
        source,
        '--from',
        'en',
        '--to',
        language,
        '--output',
        output,
      ],
      { timeout: 120_000 },
    );
  }

  const fr = join(dir, 'sample.fr.srt');
  const zh = join(dir, 'sample.zh.srt');
  for (const [language, output] of [
    ['fr', fr],
    ['zh', zh],
  ]) {
    await translate(language, output);
    const text = await readFile(output, 'utf8');
    assert.deepEqual(text.match(/^\d\d:\d\d:\d\d,\d{3} --> .+$/gmu), times);
    const blocks = text.trim().split(/\r?\n\r?\n/u);
    assert.deepEqual(
      blocks.map((block) => block.split(/\r?\n/u)[0]),
      ['1', '2'],
      'Expected both cues with the original numbering.',
    );
    for (const [index, block] of blocks.entries()) {
      const line = block.split(/\r?\n/u).slice(2).join(' ');
      assert.notEqual(line, sample.split(/\r?\n\r?\n/u)[index].split(/\r?\n/u)[2]);
      if (language === 'zh') assert.match(line, /\p{Script=Han}/u);
      if (language === 'fr') assert.match(line, index === 0 ? /train/iu : /billet|ticket/iu);
    }
  }
  const saved = await readFile(fr, 'utf8');
  await assert.rejects(translate('fr', fr), (error) => error.code === 1);
  assert.equal(await readFile(fr, 'utf8'), saved);
  assert.equal(await readFile(source, 'utf8'), sample);
  console.log('Verified: original EN SRT translated to FR and zh, preserving timing and files.');
} catch (error) {
  // If the app died or hung, also report a status snapshot, without claiming a success.
  if (!lastStatus?.modelInstalled && firstRunDiagnostic === 'stage=unavailable') {
    console.error(`First-run diagnostic: ${await setupDiagnostic()}`);
  }
  throw error;
} finally {
  ws.close();
}
