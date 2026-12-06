// Verify npm's actual tarball file list against an independent, explicit allowlist.
// This check never uploads, tags, commits or publishes anything.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const expected = [
  'CHANGELOG.md', 'LICENSE', 'README.md', 'cordis.patch.yml', 'icon.svg', 'package.json',
  'lib/README.md', 'lib/config.mjs', 'lib/errors.mjs', 'lib/fetcher.mjs', 'lib/http.mjs', 'lib/index.mjs',
  'lib/pdf-delivery.mjs', 'lib/publisher.mjs', 'lib/selector.mjs', 'lib/state.mjs', 'lib/text.mjs',
  'locale/en.json', 'locale/zh.json',
].sort();
for (const target of ['.', './dist']) {
  const result = spawnSync('npm', ['pack', target, '--dry-run', '--json', '--ignore-scripts'], {
    cwd: root, encoding: 'utf8', shell: process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || `npm pack failed (${result.status})`);
  const [info] = JSON.parse(result.stdout);
  assert.deepEqual(info.files.map((entry) => entry.path).sort(), expected, `Unexpected files in ${target}`);
  process.stdout.write(`${target}: ${info.filename}, ${info.entryCount} allowed files\n`);
}
