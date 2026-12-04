import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [mode = 'all', ...extra] = process.argv.slice(2);
if (extra.length || !['all', 'unit', 'integration', 'check'].includes(mode)) throw new Error(`Unknown mode: ${mode}`);
const dirs = mode === 'unit' ? ['unit'] : mode === 'integration' ? ['integration'] : ['unit', 'integration'];
const list = (dir, suffix) => readdirSync(resolve(root, dir), { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(suffix)).map((entry) => `${dir}/${entry.name}`).sort();
const testFiles = dirs.flatMap((dir) => list(`tests/${dir}`, '.test.mjs'));
const run = (args) => {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
};

if (mode === 'check') {
  for (const name of [...list('lib', '.mjs'), ...list('scripts', '.mjs'), ...testFiles, ...list('tests/host', '.test.mjs')]) {
    run(['--check', name]);
  }
} else {
  // Explicit file arguments also work with Node 20's test runner.
  run(['--test', ...testFiles]);
}
