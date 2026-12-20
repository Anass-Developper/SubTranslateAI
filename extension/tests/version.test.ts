import { readFileSync } from 'node:fs';

// La fenêtre compare ces deux versions : un oubli ferait réclamer une mise à jour en permanence.
it("l'extension et l'application portent la même version", () => {
  const manifest = JSON.parse(readFileSync('manifest.json', 'utf8')) as { version_name: string };
  const cargo = readFileSync('../Cargo.toml', 'utf8');
  expect(/^version = "(.+)"$/mu.exec(cargo)?.[1]).toBe(manifest.version_name);
});
