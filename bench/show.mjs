import { readFileSync } from 'node:fs';
const runs = process.argv.slice(2).flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
const scene = JSON.parse(readFileSync(new URL('./scene.json', import.meta.url), 'utf8')).cues;
for (const [i, s] of runs[0].results.entries()) {
  console.log(`\n${s.source}  [réf: ${s.reference}]`);
  for (const r of runs) console.log(`  ${r.name.padEnd(20)} ${r.results[i].out}`);
}
for (const t of ['fr', 'zh'])
  for (const [i, c] of scene.entries()) {
    console.log(`\n${c}`);
    for (const r of runs)
      console.log(
        `  ${r.name.padEnd(20)} ${r.scene[t].plain.out[i]}  || ctx: ${r.scene[t].context.out[i].slice(0, 200)}`,
      );
  }
