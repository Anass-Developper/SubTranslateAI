import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';

const execFileAsync = promisify(execFile);

export const OLLAMA_INSTALLER_URL = 'https://ollama.com/download/OllamaSetup.exe';

export function authenticodeVerificationScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '$OutputEncoding = [Console]::OutputEncoding = [Text.Encoding]::UTF8',
    '$installerPath = $env:SUBTRANSLATE_OLLAMA_INSTALLER',
    "if ([string]::IsNullOrWhiteSpace($installerPath)) { throw 'Installer path is missing.' }",
    'try { Import-Module -Name "$PSHOME\\Modules\\Microsoft.PowerShell.Security" }',
    "catch { [pscustomobject]@{ Status = 'SecurityModuleLoadFailed' } | ConvertTo-Json -Compress; exit }",
    'try { $signature = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $installerPath }',
    'catch {',
    "  $reason = 'AuthenticodeCommandFailed'",
    '  switch ($_.CategoryInfo.Category.ToString()) {',
    "    'ObjectNotFound' { $reason = 'AuthenticodeObjectNotFound' }",
    "    'PermissionDenied' { $reason = 'AuthenticodePermissionDenied' }",
    "    'ResourceUnavailable' { $reason = 'AuthenticodeResourceUnavailable' }",
    '  }',
    '  [pscustomobject]@{ Status = $reason } | ConvertTo-Json -Compress',
    '  exit',
    '}',
    "$subject = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '' }",
    '[pscustomobject]@{',
    '  Status = $signature.Status.ToString()',
    '  Subject = $subject',
    '} | ConvertTo-Json -Compress',
  ].join('\n');
}

export function authenticodePowerShellArgs(script = authenticodeVerificationScript()): string[] {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64'),
  ];
}

export function authenticodePowerShellEnv(
  destination: string,
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env = { ...inherited };
  for (const key of Object.keys(env)) {
    const name = key.toLowerCase();
    if (name === 'psmodulepath' || name === 'subtranslate_ollama_installer') delete env[key];
  }
  env.SUBTRANSLATE_OLLAMA_INSTALLER = destination;
  return env;
}

export function downloadPercent(receivedBytes: number, totalBytes: number | null): number | null {
  if (totalBytes === null || totalBytes <= 0) return null;
  return Math.max(0, Math.min(100, (receivedBytes / totalBytes) * 100));
}

export async function downloadOllamaInstaller(
  destination: string,
  onProgress: (percent: number | null) => void,
): Promise<void> {
  const response = await fetch(OLLAMA_INSTALLER_URL, {
    redirect: 'follow',
    signal: AbortSignal.timeout(30 * 60_000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`Téléchargement d’Ollama refusé (HTTP ${response.status}).`);
  }
  const totalHeader = Number(response.headers.get('content-length'));
  const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : null;
  let received = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      onProgress(downloadPercent(received, total));
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), counter, createWriteStream(destination));
  } catch (error) {
    await rm(destination, { force: true }).catch(() => undefined);
    throw error;
  }
}

export const INSTALLER_SIGNATURE_FAILURES = [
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
] as const;
export type InstallerSignatureFailure = (typeof INSTALLER_SIGNATURE_FAILURES)[number];

export function isInstallerSignatureFailure(value: unknown): value is InstallerSignatureFailure {
  return (
    typeof value === 'string' && (INSTALLER_SIGNATURE_FAILURES as readonly string[]).includes(value)
  );
}

export class InstallerSignatureError extends Error {
  constructor(
    public readonly reason: InstallerSignatureFailure,
    options?: ErrorOptions,
  ) {
    super(`La vérification de la signature d’Ollama a échoué (${reason}).`, options);
  }
}

export function requireValidOllamaSignature(signature: unknown): void {
  if (typeof signature !== 'object' || signature === null || !('Status' in signature)) {
    throw new InstallerSignatureError('VerificationFailed');
  }
  if (signature.Status !== 'Valid') {
    throw new InstallerSignatureError(
      isInstallerSignatureFailure(signature.Status) ? signature.Status : 'VerificationFailed',
    );
  }
  if (
    !('Subject' in signature) ||
    typeof signature.Subject !== 'string' ||
    !signature.Subject.includes('Ollama Inc.')
  ) {
    throw new InstallerSignatureError('PublisherMismatch');
  }
}

export async function verifyOllamaInstaller(destination: string): Promise<void> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync('powershell.exe', authenticodePowerShellArgs(), {
      windowsHide: true,
      timeout: 60_000,
      env: authenticodePowerShellEnv(destination),
    }));
  } catch (error) {
    throw new InstallerSignatureError('PowerShellProcessFailed', { cause: error });
  }
  let signature: unknown;
  try {
    signature = JSON.parse(stdout.trim());
  } catch (error) {
    throw new InstallerSignatureError('InvalidVerificationOutput', { cause: error });
  }
  requireValidOllamaSignature(signature);
}

export async function runOllamaInstaller(destination: string): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(destination, ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], {
      windowsHide: true,
      shell: false,
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`L’installation d’Ollama s’est arrêtée avec le code ${code ?? '?'}.`));
    });
  });
}
