/**
 * Local release-safety check. This script never commits, tags, pushes or
 * publishes. Run `npm publish` yourself only after reviewing the package.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const result = spawnSync('npm', ['pack', '--dry-run', '--json'], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
