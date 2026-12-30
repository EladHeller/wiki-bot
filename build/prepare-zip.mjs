import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

export async function zipInputs(root) {
  const entries = await readdir(join(root, 'dist'), { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .filter((path) => !/^dist\/(?:scripts|ironSwords|node_modules)\//.test(path)).sort();
}

export async function zipFingerprint(root, inputs, runtime) {
  const files = [...inputs, 'package.json', 'package-lock.json', 'build/build.sh', 'build/bundle-jsdom.sh',
    'build/prepare-zip.mjs'].sort();
  const hash = createHash('sha256').update(JSON.stringify(runtime));
  for (const path of files) {
    const bytes = await readFile(join(root, path));
    hash.update(JSON.stringify([path, createHash('sha256').update(bytes).digest('hex')]));
  }
  return hash.digest('hex');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.cwd();
  const inputs = await zipInputs(root);
  const runtime = [process.version, process.platform, process.arch, execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim()];
  console.log(await zipFingerprint(root, inputs, runtime));
}
