import { parseArgs } from 'node:util';

import { translateSrt } from './srt-export.js';

const HELP = `Translate an existing UTF-8 SRT with the running local SubTranslateAI engine.

Usage:
  npm run translate:srt -- input.srt --to fr --output output.fr.srt
  npm run translate:srt -- input.srt --from en --to zh --output output.zh.srt

Options:
  --from en|fr|zh    Give the local engine a source-language hint (optional).
  --to fr|zh         Output language (required, zh = Simplified Chinese).
  --output PATH      New .srt path (required; existing files are never replaced).
  --port NUMBER      Local server port (default: 47831).
  --help             Show usage.
`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      to: { type: 'string' },
      from: { type: 'string' },
      output: { type: 'string' },
      port: { type: 'string', default: '47831' },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  const [input] = positionals;
  if (!input || positionals.length !== 1 || !values.output) {
    throw new Error('Provide exactly one input .srt and an --output path. See --help.');
  }
  if (values.to !== 'fr' && values.to !== 'zh') throw new Error('Use --to fr or --to zh.');
  if (values.from !== undefined && !['en', 'fr', 'zh'].includes(values.from)) {
    throw new Error('Use --from en, --from fr or --from zh.');
  }
  if (!/^\d{1,5}$/.test(values.port)) throw new Error('Use a numeric --port (1–65535).');
  const source = values.from;
  const count = await translateSrt({
    input,
    output: values.output,
    target: values.to,
    port: Number(values.port),
    ...(source === 'en' || source === 'fr' || source === 'zh' ? { source } : {}),
    onProgress: (done, total) => process.stderr.write(`Translated ${done}/${total} cues.\n`),
  });
  process.stdout.write(`Saved ${count} translated cues to ${values.output}.\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `translate:srt: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
