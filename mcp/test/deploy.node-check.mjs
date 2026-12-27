import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('../deploy.sh', import.meta.url));

function deploy(envOverrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'wiki-mcp-deploy-'));
  try {
    writeFileSync(join(directory, 'aws'), `#!/usr/bin/env node
console.log(JSON.stringify(process.argv.slice(2)));
if (process.env.FAIL_DEPLOY && process.argv[3] === 'deploy') process.exit(1);
`, { mode: 0o755 });
    const env = {
      ...process.env,
      PATH: directory + delimiter + process.env.PATH,
      DOMAIN_PREFIX: 'example-mcp',
      COGNITO_OWNER: 'owner',
      WIKIMEDIA_OWNER: 'wiki-owner',
      CONTACT_URL: 'https://example.org/contact',
      CHATGPT_CALLBACK: '',
      FAIL_DEPLOY: '',
      ...envOverrides,
    };
    const result = spawnSync('bash', [script], { env, encoding: 'utf8' });
    const calls = result.stdout.trim().split('\n').filter(Boolean).map(JSON.parse);
    return { ...result, calls };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('deployment with no callback override retains the existing stack parameter', () => {
  const result = deploy();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls.map((call) => call.slice(0, 2)), [
    ['cloudformation', 'validate-template'],
    ['cloudformation', 'deploy'],
    ['cloudformation', 'describe-stacks'],
  ]);
  const args = result.calls[1];
  assert.deepEqual(args.slice(args.indexOf('--parameter-overrides') + 1), [
    'CognitoDomainPrefix=example-mcp',
    'OwnerUsername=owner',
    'WikimediaOwnerUsername=wiki-owner',
    'WikimediaContactUrl=https://example.org/contact',
  ]);
});

test('an explicitly supplied callback is passed through exactly once', () => {
  const callback = 'https://chatgpt.com/connector/oauth/example_callback';
  const result = deploy({ CHATGPT_CALLBACK: callback });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls[1].filter((arg) => arg.startsWith('ChatGPTCallback=')), [
    `ChatGPTCallback=${callback}`,
  ]);
});

test('missing owner configuration fails before any AWS command', () => {
  for (const field of ['COGNITO_OWNER', 'WIKIMEDIA_OWNER']) {
    const result = deploy({ [field]: '' });
    assert.equal(result.status, 1);
    assert.deepEqual(result.calls, []);
  }
});

test('a failed deployment does not proceed to describe the stack', () => {
  const result = deploy({ FAIL_DEPLOY: '1' });
  assert.equal(result.status, 1);
  assert.deepEqual(result.calls.map((call) => call[1]), ['validate-template', 'deploy']);
});
