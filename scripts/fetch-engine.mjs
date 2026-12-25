// Récupère le moteur llama.cpp livré avec l'application : Vulkan sous Windows (NVIDIA, AMD et
// Intel), Metal sur les Mac Apple. Aucun binaire n'est publié pour les Mac Intel : on le compile.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';

const BUILD = 'b13546';
const REPOSITORY = 'https://github.com/ggml-org/llama.cpp';
const ENGINES = {
  'win32-x64': {
    archive: `llama-${BUILD}-bin-win-vulkan-x64.zip`,
    sha256: '981893c93f73f1007b223c509b0b9c413bf810b52d29d92515c44be6aec63af6',
    needed:
      /^(llama-server(-impl)?\.(exe|dll)|llama(-common)?\.dll|mtmd\.dll|ggml(-base|-cpu-.+|-vulkan)?\.dll|libomp\.dll|LICENSE.*)$/,
  },
  'darwin-arm64': {
    archive: `llama-${BUILD}-bin-macos-arm64.tar.gz`,
    sha256: '6f759624a0ade5488b1ca745b7c5a4ac44815dadfd4cdfad76263ecd2410b339',
    // Le programme demande « libggml.1.dylib », un lien vers « libggml.1.3.0.dylib » : on copie
    // le fichier sous le nom demandé, pour ne dépendre d'aucun lien dans l'application.
    needed:
      /^(llama-server|libllama-server-impl\.dylib|lib(llama|llama-common|mtmd|ggml|ggml-(base|cpu|blas|metal|rpc))\.1\.dylib|LICENSE.*)$/,
  },
};

const target = join(import.meta.dirname, '../app/src-tauri/engine');
const platform = `${process.platform}-${process.arch}`;
const work = mkdtempSync(join(tmpdir(), 'engine-'));
try {
  if (ENGINES[platform]) await download(ENGINES[platform]);
  else if (platform === 'darwin-x64') compile();
  else throw new Error(`Aucun moteur prévu pour ${platform}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`Moteur ${BUILD} prêt : ${readdirSync(target).length} fichiers`);

async function download({ archive, sha256, needed }) {
  const url = `${REPOSITORY}/releases/download/${BUILD}/${archive}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} : ${response.status}`);
  const content = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(content).digest('hex');
  if (digest !== sha256) throw new Error(`Empreinte inattendue : ${digest}`);

  writeFileSync(join(work, archive), content);
  const out = join(work, 'out');
  mkdirSync(out);
  const tar =
    process.platform === 'win32' ? join(process.env.SystemRoot, 'System32/tar.exe') : 'tar';
  execFileSync(tar, ['-xf', join(work, archive), '-C', out]);
  const found = readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory() && needed.test(entry.name))
    .map((entry) => [entry.name, join(entry.parentPath, entry.name)]);
  install(found);
}

function compile() {
  const run = (command, ...parameters) =>
    execFileSync(command, parameters, { stdio: ['ignore', 'inherit', 'inherit'] });
  try {
    execFileSync('cmake', ['--version'], { stdio: 'ignore' });
  } catch {
    throw new Error('Il faut CMake pour compiler le moteur sur un Mac Intel : brew install cmake');
  }
  const source = join(work, 'llama.cpp');
  const build = join(work, 'build');
  run('git', 'clone', '--quiet', '--depth', '1', '--branch', BUILD, REPOSITORY, source);
  run(
    'cmake',
    ...['-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF'],
    // Metal donne des résultats faux sur beaucoup de cartes de Mac Intel : le processeur est sûr.
    ...['-DGGML_METAL=OFF', '-DLLAMA_BUILD_TESTS=OFF', '-DLLAMA_BUILD_EXAMPLES=OFF'],
    ...['-DLLAMA_OPENSSL=OFF', '-DLLAMA_CURL=OFF', '-DCMAKE_OSX_DEPLOYMENT_TARGET=13.3'],
  );
  run('cmake', '--build', build, '--target', 'llama-server', '-j', String(cpus().length));
  install([
    ['llama-server', join(build, 'bin/llama-server')],
    ['LICENSE', join(source, 'LICENSE')],
  ]);
}

function install(files) {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  for (const [name, path] of files) {
    cpSync(realpathSync(path), join(target, name));
    if (name === 'llama-server') chmodSync(join(target, name), 0o755);
  }
}
