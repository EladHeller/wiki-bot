import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEntryPoints } from './smoke-test.mjs';

const template = `
    Handler: dist/marketValue/index.main
    Handler: dist/purge.main
    ImageConfig:
      Command:
        - dist/tag-bot/playwrightCheck/index.main
`;

test('ZIP smoke test selects only ZIP handlers and deduplicates them', () => {
  assert.deepEqual(getEntryPoints([template, template], true), [
    'dist/marketValue/index.js', 'dist/purge.js',
  ]);
});

test('local smoke test also selects image handlers', () => {
  assert.deepEqual(getEntryPoints([template, 'CMD ["dist/ironSwords/index.main"]'], false), [
    'dist/marketValue/index.js', 'dist/purge.js',
    'dist/tag-bot/playwrightCheck/index.js', 'dist/ironSwords/index.js',
  ]);
});

test('no handlers is a failure', () => {
  assert.throws(() => getEntryPoints(['empty'], true), /No production handlers/);
});
