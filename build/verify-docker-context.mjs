import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { contextDirectory, imageEntryPoints, stageDocker } from './prepare-docker.mjs';

process.env.BASE_URL ??= 'https://he.wikipedia.org';
process.env.BOT_NAME ??= 'Smoke-test-bot';
process.env.OPENAI_API_KEY ??= 'smoke-test';
process.env.VECTOR_STORE_ID ??= 'smoke-test';
const template = await readFile('build/t01.cf.yaml', 'utf8');
const dockerfile = await readFile('build/wiki-bot-playwright/Dockerfile', 'utf8');
const tag = await stageDocker();
for (const path of imageEntryPoints(template, dockerfile)) {
  const module = await import(pathToFileURL(resolve(contextDirectory, path)));
  if (typeof module.main !== 'function') throw new Error(`Missing Docker handler ${path}`);
  console.log(`Imported staged Docker handler ${path}`);
}
console.log(`Verified Docker context ${tag}`);
