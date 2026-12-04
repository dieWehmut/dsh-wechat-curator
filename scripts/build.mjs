import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'dist');
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

// No transpilation or third-party bundler is needed for native Node.js ESM.
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

for (const entry of manifest.files) {
  // npm expands files globs; Node's fs.cp treats them literally.
  const source = entry.includes('*') ? path.dirname(entry) : entry;
  await cp(path.join(root, source), path.join(output, source), { recursive: true });
}

// The tarball is installable from a trusted local file, but not publishable.
const { scripts: _scripts, devDependencies: _devDependencies, ...distributableManifest } = manifest;
await writeFile(
  path.join(output, 'package.json'),
  `${JSON.stringify(distributableManifest, null, 2)}\n`,
);

console.log(`Built ${manifest.name}@${manifest.version} in ${output}`);
