import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const root = new URL('../', import.meta.url);
const templates = ['build/t01.cf.yaml', 'build/t02.cf.yaml'];

process.env.BASE_URL ??= 'https://he.wikipedia.org';
process.env.BOT_NAME ??= 'Sapper-bot';
process.env.OPENAI_API_KEY ??= 'smoke-test';
process.env.VECTOR_STORE_ID ??= 'smoke-test';

export function getEntryPoints(contents, zipOnly) {
  const pattern = zipOnly ? /\bHandler:\s+(dist\/[A-Za-z0-9/_-]+)\.main\b/g : /\b(dist\/[A-Za-z0-9/_-]+)\.main\b/g;
  const handlers = contents.flatMap((content) => [...content.matchAll(pattern)].map((match) => match[1]));
  if (!handlers.length) throw new Error('No production handlers found');
  return [...new Set(handlers)].map((handler) => `${handler}.js`);
}

async function runSmokeTest(zipOnly) {
  const files = zipOnly ? templates : [...templates, 'build/wiki-bot-playwright/Dockerfile'];
  const contents = await Promise.all(files.map((file) => readFile(new URL(file, root), 'utf8')));
  console.log('Starting production dependency smoke test...', process.version, process.features.require_module);

  const dom = new JSDOM('<!DOCTYPE html><p>Hello</p>');
  try {
    if (dom.window.document.querySelector('p')?.textContent !== 'Hello') {
      throw new Error('JSDOM basic functionality failed');
    }
  } finally {
    dom.window.close();
  }
  console.log('JSDOM basic check passed');

  const entryPoints = getEntryPoints(contents, zipOnly);
  for (const entry of entryPoints) {
    const module = await import(new URL(entry, root));
    if (typeof module.main !== 'function') {
      throw new Error(`${entry} does not export a main function`);
    }
    console.log(`Imported ${entry}`);
  }

  return { ok: true, handlers: entryPoints.length, node: process.version, requireModule: process.features.require_module };
}

export const main = () => runSmokeTest(true);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSmokeTest(false).then(console.log).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
