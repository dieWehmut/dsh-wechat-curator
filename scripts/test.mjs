import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const testFiles = [
  'tests/unit/*.test.mjs',
  'tests/integration/*.test.mjs',
  'tests/e2e/*.test.mjs',
];

// Node's test runner expands these patterns without a package dependency.
const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...testFiles], {
  cwd: root,
  stdio: 'inherit',
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
