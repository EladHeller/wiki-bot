import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';

const dockerDirectory = 'build/wiki-bot-playwright';
export const contextDirectory = 'build/.docker-context';

export function imageEntryPoints(template, dockerfile) {
  const imageResources = template.split(/^  \w+:\s*$/m).filter((resource) => /\bPackageType:\s*Image\b/.test(resource));
  if (!imageResources.length) throw new Error('No image functions found');
  const defaultHandler = dockerfile.match(/^CMD\s+\["(dist\/[\w/-]+)\.main"\]/m)?.[1];
  return [...new Set(imageResources.map((resource) => {
    const command = resource.match(/\bCommand:\s*\n\s*-\s*(dist\/[\w/-]+)\.main\b/)?.[1];
    if ((!command && /\bCommand:/.test(resource)) || (!command && !defaultHandler)) throw new Error('Image function has no supported handler');
    return `${command ?? defaultHandler}.js`;
  }))].sort();
}

function hasUnknownRuntimeDependency(source) {
  const file = ts.createSourceFile('module.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let unknown = false;
  function visit(node) {
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) unknown = true;
    if (ts.isIdentifier(node) && ['require', '__dirname', '__filename'].includes(node.text)) unknown = true;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && !ts.isStringLiteral(node.arguments[0])) unknown = true;
    ts.forEachChild(node, visit);
  }
  visit(file);
  return unknown;
}

async function compiledFiles(root) {
  const entries = await readdir(join(root, 'dist'), { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .filter((path) => !path.startsWith('dist/node_modules/'));
}

export async function imageFiles(root, entries) {
  const { metafile } = await build({
    absWorkingDir: root, entryPoints: entries, bundle: true, write: false, metafile: true,
    platform: 'node', format: 'esm', packages: 'external', outdir: 'image-analysis',
  });
  const inputs = Object.entries(metafile.inputs);
  if (inputs.some(([path]) => !path.startsWith('dist/'))) throw new Error('Unexpected image input outside dist');
  const unknown = await Promise.all(inputs.map(async ([path, { imports }]) => (
    imports.some((item) => /^(?:node:)?fs(?:\/|$)/.test(item.path))
      || (path.endsWith('.js') && hasUnknownRuntimeDependency(await readFile(join(root, path), 'utf8')))
  )));
  // Preserve the entire compiled tree if a runtime dependency cannot be resolved statically.
  return (unknown.some(Boolean) ? await compiledFiles(root) : inputs.map(([path]) => path)).sort();
}

export async function stageDocker(root = process.cwd(), allHandlers = false) {
  const template = await readFile(join(root, 'build/t01.cf.yaml'), 'utf8');
  const dockerfile = await readFile(join(root, dockerDirectory, 'Dockerfile'), 'utf8');
  const entries = imageEntryPoints(template, dockerfile);
  const files = allHandlers ? (await compiledFiles(root)).filter((path) => !path.startsWith('dist/scripts/')).sort()
    : await imageFiles(root, entries);
  const sources = new Map([
    ['Dockerfile', `${dockerDirectory}/Dockerfile`],
    ['entrypoint.sh', `${dockerDirectory}/entrypoint.sh`],
    ['package.json', 'package.json'], ['package-lock.json', 'package-lock.json'],
    ...files.map((path) => [path, path]),
  ]);
  const context = join(root, contextDirectory);
  await rm(context, { recursive: true, force: true });
  const hash = createHash('sha256');
  for (const [target, source] of [...sources].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const bytes = await readFile(join(root, source));
    hash.update(JSON.stringify([target, createHash('sha256').update(bytes).digest('hex')]));
    await mkdir(dirname(join(context, target)), { recursive: true });
    await copyFile(join(root, source), join(context, target));
  }
  return `sha256-${hash.digest('hex')}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(await stageDocker(process.cwd(), process.argv.includes('--all-handlers')));
}
