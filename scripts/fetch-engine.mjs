// Récupère le moteur llama.cpp (Vulkan : NVIDIA, AMD et Intel) livré avec l'application.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BUILD = 'b13546';
const SHA256 = '981893c93f73f1007b223c509b0b9c413bf810b52d29d92515c44be6aec63af6';
const NEEDED =
  /^(llama-server(-impl)?\.(exe|dll)|llama(-common)?\.dll|mtmd\.dll|ggml(-base|-cpu-.+|-vulkan)?\.dll|libomp\.dll|LICENSE.*)$/;
const target = join(import.meta.dirname, '../app/src-tauri/engine');

const url = `https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}/llama-${BUILD}-bin-win-vulkan-x64.zip`;
const response = await fetch(url);
if (!response.ok) throw new Error(`${url} : ${response.status}`);
const archive = Buffer.from(await response.arrayBuffer());
const digest = createHash('sha256').update(archive).digest('hex');
if (digest !== SHA256) throw new Error(`Empreinte inattendue : ${digest}`);

const work = mkdtempSync(join(tmpdir(), 'engine-'));
try {
  writeFileSync(join(work, 'engine.zip'), archive);
  mkdirSync(join(work, 'out'));
  const tar =
    process.platform === 'win32' ? join(process.env.SystemRoot, 'System32/tar.exe') : 'bsdtar';
  execFileSync(tar, ['-xf', join(work, 'engine.zip'), '-C', join(work, 'out')]);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(join(work, 'out'), { recursive: true, withFileTypes: true }))
    if (entry.isFile() && NEEDED.test(entry.name))
      cpSync(join(entry.parentPath, entry.name), join(target, entry.name));
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`Moteur ${BUILD} prêt : ${readdirSync(target).length} fichiers`);
