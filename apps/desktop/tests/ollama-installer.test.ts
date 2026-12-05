import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  authenticodePowerShellArgs,
  authenticodePowerShellEnv,
  authenticodeVerificationScript,
  downloadPercent,
  requireValidOllamaSignature,
  verifyOllamaInstaller,
} from '../src/ollama-installer.js';

describe('downloadPercent', () => {
  it('calcule et borne la progression', () => {
    expect(downloadPercent(50, 100)).toBe(50);
    expect(downloadPercent(200, 100)).toBe(100);
    expect(downloadPercent(-10, 100)).toBe(0);
  });

  it('gère une taille serveur inconnue', () => {
    expect(downloadPercent(10, null)).toBeNull();
    expect(downloadPercent(10, 0)).toBeNull();
  });
});

describe('Ollama signature verification', () => {
  it('discards inherited module search and installer paths without mutating the parent', () => {
    const inherited = {
      PSmOdUlEpAtH: 'other modules',
      subtranslate_ollama_installer: 'old installer',
      SystemRoot: 'C:\\Windows',
    };
    expect(authenticodePowerShellEnv('own installer', inherited)).toEqual({
      SUBTRANSLATE_OLLAMA_INSTALLER: 'own installer',
      SystemRoot: 'C:\\Windows',
    });
    expect(inherited.PSmOdUlEpAtH).toBe('other modules');
  });

  it.runIf(process.platform === 'win32')(
    'rejects a real unsigned file at a Unicode path using the production verifier',
    async () => {
      const folder = await mkdtemp(join(tmpdir(), '测试 Profile '));
      const source = join(folder, "file 'test'.ps1");
      try {
        await writeFile(source, 'Write-Output "This file should never run."\r\n', 'ascii');
        await expect(verifyOllamaInstaller(source)).rejects.toMatchObject({ reason: 'NotSigned' });
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it('transports the unchanged multiline command in UTF-16LE', () => {
    const [profile, interactive, arg, encoded] = authenticodePowerShellArgs();
    expect([profile, interactive, arg]).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
    ]);
    expect(Buffer.from(encoded!, 'base64').toString('utf16le')).toBe(
      authenticodeVerificationScript(),
    );
  });

  it('accepts a trusted matching certificate', () => {
    expect(() =>
      requireValidOllamaSignature({ Status: 'Valid', Subject: 'CN=Ollama Inc.' }),
    ).not.toThrow();
  });

  it.each(['NotTrusted', 'HashMismatch', 'NotSigned', 'UnknownError', 'AuthenticodeCommandFailed'])(
    'continues to reject an official publisher with signature status %s',
    (status) => {
      expect(() =>
        requireValidOllamaSignature({ Status: status, Subject: 'CN=Ollama Inc.' }),
      ).toThrow(status);
    },
  );

  it('reports a distinct error for a valid but unrelated certificate', () => {
    expect(() =>
      requireValidOllamaSignature({ Status: 'Valid', Subject: 'CN=Unrelated Vendor' }),
    ).toThrow('PublisherMismatch');
  });
});
