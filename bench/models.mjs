// Compare des modèles GGUF de traduction via llama-server.
// node bench/models.mjs --server <llama-server.exe> --model nom=chemin [--model …] --out fichier.json
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const opt = { models: [], port: 18099, parallel: 8 };
for (let i = 2; i < process.argv.length; i += 2) {
  const [k, v] = [process.argv[i].slice(2), process.argv[i + 1]];
  if (k === 'model') opt.models.push([v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)]);
  else opt[k] = v;
}
const EN = { fr: 'French', zh: 'Simplified Chinese', en: 'English' };
const read = (p) => JSON.parse(readFileSync(resolve(here, p), 'utf8'));
const samples = read('corpus.json').samples;
const scene = read('scene.json');
const base = `http://127.0.0.1:${opt.port}`;
const plain = (t, s) =>
  `Translate the following text into ${EN[t]}. Note that you should only output the translated result without any additional explanation:\n\n${s}`;
const withContext = (t, s, ctx) =>
  ctx.length
    ? `[Background Information]\nFilm dialogue. Previous lines:\n${ctx.join('\n')}\n\nPlease translate the following text into ${EN[t]}, taking the provided background information into consideration. Only output the translated result without any additional explanation.\n\n[Source Text]\n${s}`
    : plain(t, s);
async function ask(content) {
  const t0 = performance.now();
  const r = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content }],
      temperature: 0,
      top_k: 1,
      repeat_penalty: 1.05,
      max_tokens: 256,
      seed: 42,
    }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(JSON.stringify(d));
  return {
    text: d.choices[0].message.content.trim(),
    ms: performance.now() - t0,
    tps: d.timings?.predicted_per_second,
  };
}
const norm = (s) => [
  ...s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{Z}]/gu, ''),
];
function chrf(a, b) {
  const s = [];
  for (let n = 1; n <= 3; n++) {
    const g = (x) => {
      const m = new Map();
      for (let i = 0; i + n <= x.length; i++) {
        const k = x.slice(i, i + n).join('');
        m.set(k, (m.get(k) ?? 0) + 1);
      }
      return m;
    };
    const [x, y] = [g(norm(a)), g(norm(b))];
    let o = 0;
    for (const [k, c] of x) o += Math.min(c, y.get(k) ?? 0);
    const sum = (m) => [...m.values()].reduce((p, c) => p + c, 0);
    const p = o / (sum(x) || 1),
      r = o / (sum(y) || 1);
    s.push(p + r ? (2 * p * r) / (p + r) : 0);
  }
  return (100 * s.reduce((p, c) => p + c, 0)) / s.length;
}
const median = (v) => v.slice().sort((a, b) => a - b)[Math.floor(v.length / 2)];
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const vram = async () =>
  new Promise((r) => {
    let o = '';
    const p = spawn('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits']);
    p.stdout.on('data', (d) => (o += d));
    p.on('close', () => r(Number(o)));
    p.on('error', () => r(0));
  });
const runs = [];
for (const [name, path] of opt.models) {
  const before = await vram();
  const t0 = performance.now();
  const child = spawn(
    opt.server,
    [
      '-m',
      path,
      '--port',
      String(opt.port),
      '--host',
      '127.0.0.1',
      '-ngl',
      opt.ngl ?? '99',
      '-c',
      String(1024 * opt.parallel),
      '--parallel',
      String(opt.parallel),
      '--jinja',
      '--no-webui',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stderr.on('data', (d) => (log += d));
  child.stdout.on('data', (d) => (log += d));
  let up = false;
  for (let i = 0; i < 240 && !up; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (child.exitCode !== null) break;
    up = await fetch(`${base}/health`).then(
      (r) => r.ok,
      () => false,
    );
  }
  if (!up) {
    console.error(name, 'ÉCHEC', log.slice(-1500));
    child.kill();
    continue;
  }
  const loadMs = performance.now() - t0;
  await ask(plain('fr', 'Hello.'));
  const results = [];
  for (const s of samples) {
    const a = await ask(withContext(s.targetLanguage, s.source, s.previousLines));
    results.push({ ...s, out: a.text, ms: Math.round(a.ms), chrf: chrf(a.text, s.reference) });
  }
  const sc = {};
  for (const t of ['fr', 'zh']) {
    const go = async (ctx) => {
      const b = performance.now();
      const out = await Promise.all(
        scene.cues.map((c, i) =>
          ask(ctx ? withContext(t, c, scene.cues.slice(Math.max(0, i - 3), i)) : plain(t, c)),
        ),
      );
      return { ms: Math.round(performance.now() - b), out: out.map((o) => o.text) };
    };
    sc[t] = { plain: await go(false), context: await go(true) };
  }
  const by = (f) => Math.round(10 * mean(results.filter(f).map((r) => r.chrf))) / 10;
  const run = {
    name,
    loadMs: Math.round(loadMs),
    vramMb: (await vram()) - before,
    medianMs: median(results.map((r) => r.ms)),
    chrf: by(() => true),
    toFr: by((r) => r.targetLanguage === 'fr'),
    toZh: by((r) => r.targetLanguage === 'zh'),
    scene24ms: {
      fr: sc.fr.plain.ms,
      zh: sc.zh.plain.ms,
      frCtx: sc.fr.context.ms,
      zhCtx: sc.zh.context.ms,
    },
    results,
    scene: sc,
  };
  runs.push(run);
  const { results: _, scene: __, ...head } = run;
  console.log(JSON.stringify(head));
  child.kill();
  await new Promise((r) => setTimeout(r, 1500));
}
writeFileSync(opt.out, JSON.stringify(runs, null, 1));
