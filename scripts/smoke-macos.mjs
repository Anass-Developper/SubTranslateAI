// Essai réel sur macOS : l'application construite traduit une réplique, puis ne laisse aucun moteur derrière elle.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const URL = 'http://127.0.0.1:47841';
const data = resolve('data');
const app = resolve('target/release/bundle/macos/SubTranslateAI.app/Contents/MacOS/SubTranslateAI');
mkdirSync(data, { recursive: true });

const engines = () => {
  try {
    return execFileSync('pgrep', ['-x', 'llama-server'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};
const until = async (label, seconds, check) => {
  const end = Date.now() + seconds * 1_000;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`Trop long : ${label}`);
};

execFileSync(
  'cargo',
  ['run', '--quiet', '-p', 'subtranslate', '--', '--data', data, 'models', 'hy-mt3-1.8b'],
  { stdio: ['ignore', 'inherit', 'ignore'] },
);

const log = openSync(join(data, 'app.log'), 'a');
const start = () =>
  spawn(app, ['--background'], {
    env: { ...process.env, SUBTRANSLATE_DATA: data },
    stdio: ['ignore', log, log],
  });
const health = () =>
  fetch(`${URL}/health`)
    .then((response) => response.json())
    .catch(() => null);

for (const signal of ['SIGKILL', 'SIGTERM']) {
  const child = start();
  const state = await until('démarrage du serveur', 60, health);
  console.log(state);
  if (!state.canTranslate) throw new Error('Le modèle n’est pas reconnu');

  const cues = [
    { id: '1', text: `The owl brought your letter this morning (${signal}).`, context: [] },
    { id: '2', text: 'You should have told me the truth.', context: [] },
  ];
  const began = Date.now();
  const response = await fetch(`${URL}/v2/translate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cues, targets: ['fr', 'zh'], priority: 'now', romanize: true }),
    signal: AbortSignal.timeout(300_000),
  });
  const { lines, error } = await response.json();
  if (!response.ok) throw new Error(error);
  console.log(`${Date.now() - began} ms`, JSON.stringify(lines, null, 1));
  for (const line of lines) {
    if (line.error) throw new Error(line.error);
    if (!/\p{Script=Han}/u.test(line.lines.zh ?? '')) throw new Error('Pas de chinois');
    if (!/[a-zà-ÿ]{3}/iu.test(line.lines.fr ?? '')) throw new Error('Pas de français');
  }
  if (!engines()) throw new Error('Le moteur devrait tourner');
  child.kill(signal);
  await until(`arrêt du moteur après ${signal}`, 10, () => !engines());
  console.log(`Moteur arrêté après ${signal}`);
}
