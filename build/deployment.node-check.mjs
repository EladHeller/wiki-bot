import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { imageDigest } from './docker-image.mjs';
import { contextDirectory, imageEntryPoints, stageDocker } from './prepare-docker.mjs';
import { zipFingerprint, zipInputs } from './prepare-zip.mjs';
import { findZipVersion, getEtagOfFile, upload } from './update-s3.ts';

const fixture = async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'deployment-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const write = async (path, content) => {
    const absolute = join(root, path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  };
  return { root, write };
};

const defaultDockerfile = 'FROM node:26\nCMD ["dist/one.main"]\n';
const template = `Resources:
  One:
    Type: AWS::Lambda::Function
    Properties:
      PackageType: Image
  Two:
    Type: AWS::Lambda::Function
    Properties:
      PackageType: Image
      ImageConfig:
        Command:
          - dist/nested/two.main
  Three:
    Type: AWS::Lambda::Function
    Properties:
      Handler: dist/other.main
`;

async function dockerFixture(t) {
  const { root, write } = await fixture(t);
  await Promise.all(Object.entries({
    'build/t01.cf.yaml': template,
    'build/wiki-bot-playwright/Dockerfile': defaultDockerfile,
    'build/wiki-bot-playwright/entrypoint.sh': 'entrypoint',
    'package.json': '{"type":"module"}',
    'package-lock.json': '{}',
    'dist/one.js': 'import { shared } from "./shared.js"; export const main = () => shared;',
    'dist/shared.js': 'export const shared = 1;',
    'dist/nested/two.js': 'export const main = () => 2;',
    'dist/other.js': 'export const main = () => 3;',
  }).map(([path, value]) => write(path, value)));
  return { root, write };
}

test('discovers explicit and default image commands but not ZIP handlers', () => {
  assert.deepEqual(imageEntryPoints(template, defaultDockerfile), ['dist/nested/two.js', 'dist/one.js']);
  assert.throws(() => imageEntryPoints('Resources:', defaultDockerfile), /No image functions/);
  assert.throws(() => imageEntryPoints(template, ''), /no supported handler/);
  assert.throws(() => imageEntryPoints(template.replace('- dist/nested/two.main', '- unsupported'), defaultDockerfile), /no supported handler/);
});

test('stages only reachable compiled code and fingerprints all image inputs', async (t) => {
  const { root, write } = await dockerFixture(t);
  const first = await stageDocker(root);
  assert.match(first, /^sha256-[a-f0-9]{64}$/);
  assert.equal(await readFile(join(root, contextDirectory, 'dist/shared.js'), 'utf8'), 'export const shared = 1;');
  await assert.rejects(readFile(join(root, contextDirectory, 'dist/other.js')), { code: 'ENOENT' });
  await write('dist/other.js', 'export const main = () => 4;');
  assert.equal(await stageDocker(root), first);
  await write('dist/shared.js', 'export const shared = 2;');
  const second = await stageDocker(root);
  assert.notEqual(second, first);
  await write('package-lock.json', '{"changed":true}');
  const third = await stageDocker(root);
  assert.notEqual(third, second);
  await write('build/wiki-bot-playwright/Dockerfile', `${defaultDockerfile}# changed\n`);
  assert.notEqual(await stageDocker(root), third);
});

test('local Docker build preserves the ability to invoke other handlers', async (t) => {
  const { root, write } = await dockerFixture(t);
  await write('dist/scripts/local.js', 'export const main = () => 6;');
  await stageDocker(root, true);
  assert.equal(await readFile(join(root, contextDirectory, 'dist/other.js'), 'utf8'), 'export const main = () => 3;');
  await assert.rejects(readFile(join(root, contextDirectory, 'dist/scripts/local.js')), { code: 'ENOENT' });
});

test('unresolved runtime dependencies fall back to the whole compiled tree', async (t) => {
  const { root, write } = await dockerFixture(t);
  await write('dist/one.js', 'export const main = (path) => import(path);');
  const first = await stageDocker(root);
  await write('dist/other.js', 'export const main = () => 5;');
  assert.notEqual(await stageDocker(root), first);
  assert.equal(await readFile(join(root, contextDirectory, 'dist/other.js'), 'utf8'), 'export const main = () => 5;');
  await write('dist/one.js', 'import fs from "node:fs"; export const main = () => fs;');
  await stageDocker(root);
  assert.equal(await readFile(join(root, contextDirectory, 'dist/other.js'), 'utf8'), 'export const main = () => 5;');
});

test('ECR only treats explicit image-not-found as a cache miss', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  assert.equal(imageDigest({ images: [{ imageId: { imageDigest: digest } }], failures: [] }), digest);
  assert.equal(imageDigest({ images: [], failures: [{ failureCode: 'ImageNotFound' }] }), '');
  for (const response of [{}, { images: [{ imageId: { imageDigest: 'invalid' } }] }, { failures: [{ failureCode: 'AccessDenied' }] }]) {
    assert.throws(() => imageDigest(response), /Unexpected ECR response/);
  }
});

test('ZIP fingerprint ignores excluded directories but includes build inputs and runtime', async (t) => {
  const { root, write } = await fixture(t);
  await Promise.all(Object.entries({
    'dist/bot.js': 'x', 'dist/scripts/local.js': 'x', 'dist/ironSwords/docker.js': 'x',
    'dist/node_modules/dependency/index.js': 'x', 'package.json': '{}', 'package-lock.json': '{}',
    'build/build.sh': 'build', 'build/bundle-jsdom.sh': 'bundle', 'build/prepare-zip.mjs': 'fingerprint',
  }).map(([path, value]) => write(path, value)));
  const inputs = await zipInputs(root);
  assert.deepEqual(inputs, ['dist/bot.js']);
  const first = await zipFingerprint(root, inputs, ['node26']);
  await write('dist/ironSwords/docker.js', 'y');
  assert.equal(await zipFingerprint(root, await zipInputs(root), ['node26']), first);
  assert.notEqual(await zipFingerprint(root, inputs, ['node24']), first);
  await write('dist/bot.js', 'y');
  assert.notEqual(await zipFingerprint(root, inputs, ['node26']), first);
});

test('single PUT ETag matches for ZIPs above the former 16 MiB threshold', async (t) => {
  const { root, write } = await fixture(t);
  const bytes = Buffer.alloc(18 * 1024 * 1024, 1);
  const digest = createHash('md5').update(bytes).digest('hex');
  assert.equal(getEtagOfFile(bytes), digest);
  await write('dist.zip', bytes);
  const client = {
    headObject: async () => ({ ETag: `"${digest}"`, ContentLength: bytes.length, VersionId: 'old' }),
    putObject: async () => assert.fail('identical ZIP should not be uploaded'),
  };
  assert.equal(await upload(client, 'bucket', 'dist.zip', join(root, 'dist.zip')), 'old');
});

test('changed ZIP is uploaded with fingerprint; missing objects are supported, other errors fail', async (t) => {
  const { root, write } = await fixture(t);
  await write('dist.zip', 'new content');
  const client = {
    headObject: async () => ({ ETag: '"old"', VersionId: 'old' }),
    putObject: async (request) => {
      assert.deepEqual(request.Metadata, { 'build-fingerprint': 'sha' });
      return { VersionId: 'new' };
    },
  };
  assert.equal(await upload(client, 'bucket', 'dist.zip', join(root, 'dist.zip'), 'sha'), 'new');
  client.headObject = async () => { throw Object.assign(new Error(), { name: 'NotFound' }); };
  assert.equal(await upload(client, 'bucket', 'dist.zip', join(root, 'dist.zip'), 'sha'), 'new');
  assert.equal(await findZipVersion(client, 'bucket', 'sha'), undefined);
  client.headObject = async () => { throw new Error('access denied'); };
  await assert.rejects(findZipVersion(client, 'bucket', 'sha'), /access denied/);
  client.headObject = async () => ({});
  client.putObject = async () => ({});
  await assert.rejects(upload(client, 'bucket', 'dist.zip', join(root, 'dist.zip')), /No version ID/);
});

test('an existing fingerprint reuses its exact version ID', async () => {
  const client = { headObject: async () => ({ Metadata: { 'build-fingerprint': 'sha' }, VersionId: 'current' }) };
  assert.equal(await findZipVersion(client, 'bucket', 'sha'), 'current');
  assert.equal(await findZipVersion(client, 'bucket', 'different'), undefined);
});
