# Desktop SRT export prototype

This is a developer-only preview. It is not shown in packaged builds, nor in
ordinary source launches. The supported Windows preview installer is unchanged.

With the desktop's documented Node/npm prerequisites and on Windows:

```powershell
npm ci
npm run build:desktop
npx --no-install electron apps/desktop --srt-desktop-preview
```

Open **Accueil**, install or start the Ollama/Hy-MT2 engine, and wait until it
shows as ready. Choose **Traduire un SRT**, select the source and output
languages, then select a UTF-8 SRT and a new destination in the system dialogs.
The prototype recommends a name such as `source.fr.srt`. It never overwrites
the original or any existing destination. No browser extension is needed.

Cancel from either file dialog or use **Annuler la traduction** while the
engine is working. Finishing the current translation batch can take time;
cancelled and incomplete jobs do not produce an output file. Processed cues
may remain in the application's local cache.

The same restrictions as the project CLI apply: 2 MiB maximum input, French
or Simplified Chinese output, and a local disk supporting hard links for safe
export. The renderer never receives or provides filesystem paths or cue text;
native dialogs, the loopback requests, and file access remain in the main
process. On Windows, the OS may offer an overwrite confirmation in its save
dialog; the app still rejects existing targets.

Verification: unit tests exercise the production renderer against test IPC and
the main-process workflow against a local test endpoint, including cancellation
and byte-for-byte timecode preservation. Windows system dialogs and a real
Hy-MT2 translation are not covered by those tests.
