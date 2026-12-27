import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWikiClient as createConfiguredWikiClient, wikiEndpoint } from '../wiki.mjs';
import { callTool, listTools } from '../tools.mjs';
import { createHandler } from '../server.mjs';

const ok = (data) => new Response(JSON.stringify(data), { status: 200 });
const credentials = async () => ({ clientId: 'id', clientSecret: 'secret' });
const wikiOwner = 'משתמש לדוגמה';
const userAgent = 'WikiBotMCP/1.0 (https://example.com/project)';
const createWikiClient = (config) => createConfiguredWikiClient({ owner: wikiOwner, userAgent, ...config });

test('only fixed Wikimedia domains; no arbitrary hosts or URLs', () => {
  for (const [wiki, host] of Object.entries({
    commons: 'commons.wikimedia.org', meta: 'meta.wikimedia.org', wikidata: 'www.wikidata.org',
    mediawiki: 'www.mediawiki.org', he: 'he.wikipedia.org', 'zh-min-nan': 'zh-min-nan.wikipedia.org',
  })) {
    assert.equal(wikiEndpoint(wiki), 'https://' + host + '/w/api.php');
  }
  for (const invalid of ['https://evil.test', 'he.evil.test', 'en/abc', '', 'meta@evil.test', 4]) {
    assert.throws(() => wikiEndpoint(invalid));
  }
});

test('public calls do not fetch a token; private calls assert owner, reuse token, renew after expiry', async () => {
  const calls = [];
  let time = 0;
  let loads = 0;
  const api = createWikiClient({
    fetcher: async (url, options) => {
      calls.push({ url: String(url), options });
      return String(url).includes('/oauth2/access_token')
        ? ok({ access_token: 'access', expires_in: 60 }) : ok({ query: {} });
    },
    loadCredentials: async () => { loads += 1; return credentials(); },
    now: () => time,
  });
  await api.query('he', { action: 'query', titles: 'דף' });
  assert.equal(loads, 0);
  assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.equal(calls[0].options.headers['User-Agent'], userAgent);
  await Promise.all([api.query('he', { meta: 'notifications' }, true), api.query('en', { list: 'watchlist' }, true)]);
  assert.equal(loads, 1);
  const tokenCall = calls[1];
  assert.equal(tokenCall.options.body.get('grant_type'), 'client_credentials');
  assert.equal(tokenCall.options.body.get('client_secret'), 'secret');
  for (const { url, options } of calls.slice(2)) {
    assert.equal(options.headers.Authorization, 'Bearer access');
    assert.equal(new URL(url).searchParams.get('assertuser'), wikiOwner);
    assert.equal(new URL(url).searchParams.get('assert'), 'user');
    assert.equal(options.redirect, 'error');
    assert.equal(options.method, 'GET');
  }
  await api.query('wikidata', { action: 'wbgetentities' });
  assert.equal(calls.at(-1).options.headers.Authorization, undefined);
  await api.sparql('SELECT * WHERE {} LIMIT 1');
  assert.equal(new URL(calls.at(-1).url).hostname, 'query.wikidata.org');
  assert.equal(calls.at(-1).options.headers.Authorization, undefined);
  time = 51_000;
  await api.query('he', { meta: 'notifications' }, true);
  assert.equal(loads, 2);
});

test('invalid credentials, token responses and upstream errors fail without performing protected query', async () => {
  const badTokens = [
    { access_token: null, expires_in: 60 }, { access_token: '', expires_in: 60 },
    { access_token: 't', expires_in: 'wrong' }, { access_token: 't', expires_in: 0 },
  ];
  for (const token of badTokens) {
    const api = createWikiClient({ fetcher: async () => ok(token), loadCredentials: credentials, now: () => 0 });
    await assert.rejects(api.query('he', {}, true), /Invalid Wikimedia/);
  }
  for (const creds of [{}, { clientId: 'id' }]) {
    const api = createWikiClient({
      fetcher: () => assert.fail('must not call upstream'), loadCredentials: async () => creds, now: () => 0,
    });
    await assert.rejects(api.query('he', {}, true), /not configured/);
  }
  for (const response of [new Response('', { status: 429 }), ok({ error: { info: 'private' } })]) {
    const api = createWikiClient({ fetcher: async () => response, loadCredentials: credentials, now: () => 0 });
    await assert.rejects(api.query('he', {}), /Wikimedia/);
  }
});

const recorder = () => {
  const calls = [];
  return {
    calls,
    query: async (...args) => { calls.push(args); return { continue: { continue: '-||', sroffset: 20 } }; },
    sparql: async (...args) => { calls.push(args); return { results: [] }; },
  };
};

test('each exposed tool is read-only with explicit OAuth and correct API routing', async () => {
  const api = recorder();
  const listed = listTools('scope');
  const args = {
    search_pages: { query: 'abc', continuation: { continue: '-||', sroffset: 20 } },
    get_page: { title: 'abc' }, get_revisions: { title: 'abc', limit: 2 },
    compare_revisions: { fromrev: 1, torev: 2 },
    get_backlinks: { title: 'abc', continuation: { blcontinue: '2' } },
    get_notifications: {}, get_watchlist: { start: '2026-12-01T00:00:00Z', end: '2026-11-01T00:00:00Z' },
    get_watched_pages: {}, get_wikidata_entity: { id: 'Q42' },
    query_wikidata: { query: 'SELECT * WHERE {} LIMIT 1' },
    query_api: { module: 'info', parameters: { titles: 'abc' } },
  };
  assert.deepEqual(listed.map((t) => t.name), Object.keys(args));
  for (const t of listed) {
    assert.equal(t.annotations.readOnlyHint, true);
    assert.deepEqual(t._meta.securitySchemes, [{ type: 'oauth2', scopes: ['scope'] }]);
    const result = await callTool(api, t.name, args[t.name]);
    assert.equal(result.content[0].type, 'text');
  }
  assert.equal(api.calls[0][1].sroffset, 20);
  assert.equal(api.calls[0][1].srlimit, 20);
  assert.equal(api.calls[1][1].rvslots, 'main');
  assert.equal(api.calls[2][1].rvlimit, 2);
  assert.equal(api.calls[3][1].action, 'compare');
  assert.equal(api.calls[4][1].blcontinue, '2');
  assert.equal(api.calls[5][1].notfilter, '!read');
  assert.equal(api.calls[5][2], true);
  assert.equal(api.calls[6][1].list, 'watchlist');
  assert.equal(api.calls[6][1].wlstart, args.get_watchlist.start);
  assert.equal(api.calls[6][2], true);
  assert.equal(api.calls[7][1].list, 'watchlistraw');
  assert.equal(api.calls[7][2], true);
  assert.equal(api.calls[8][0], 'wikidata');
  assert.equal(api.calls[9][0], args.query_wikidata.query);
  assert.equal(api.calls[10][1].prop, 'info');
  for (const status of ['read', 'all']) {
    await callTool(api, 'get_notifications', { status });
  }
  await callTool(api, 'get_watchlist', {});
  await callTool(api, 'query_api', { module: 'recentchanges', parameters: { rclimit: '50' } });
  assert.equal(api.calls.at(-1)[1].rclimit, '50');
  await callTool(api, 'query_api', { module: 'revisions', parameters: { titles: 'x' } });
  assert.equal(api.calls.at(-1)[1].rvlimit, '20');
});

test('reject writes, private generic calls, oversized output and malformed inputs', async () => {
  const api = recorder();
  const invalid = [
    ['edit', {}], ['constructor', {}], ['get_page', null], ['get_page', []], ['get_page', {}],
    ['get_page', { title: 12 }], ['get_page', { title: '' }], ['get_page', { title: 'x'.repeat(501) }],
    ['get_page', { title: 'x', action: 'edit' }],
    ['get_notifications', { status: 'mutate' }],
    ['get_notifications', { continuation: { action: 'edit' } }],
    ['get_notifications', { continuation: { notcontinue: false } }],
    ['get_notifications', { continuation: { notcontinue: 'x'.repeat(2001) } }],
    ['get_revisions', { title: 'x', limit: 0 }], ['get_revisions', { title: 'x', limit: 51 }],
    ['get_revisions', { title: 'x', limit: 1.5 }],
    ['query_api', { module: 'watchlist', parameters: {} }],
    ['query_api', { module: 'info', parameters: { meta: 'notifications' } }],
    ['query_api', { module: 'info', parameters: { action: 'edit' } }],
    ['query_api', { module: 'search', parameters: { srlimit: 'max' } }],
    ['query_api', { module: 'search', parameters: { srlimit: '0' } }],
    ['query_api', { module: 'search', parameters: { srlimit: '51' } }],
  ];
  for (const [name, arguments_] of invalid) {
    await assert.rejects(callTool(api, name, arguments_));
  }
  assert.equal(api.calls.length, 0);
  await assert.rejects(callTool({ query: async () => 'x'.repeat(750_001) }, 'get_page', { title: 'x' }), /large/);
});

const config = {
  resource: 'https://example.com/mcp', issuer: 'https://issuer.example.com',
  scope: 'https://example.com/mcp/read', clientId: 'client', owner: 'mcp-owner',
};
const validClaims = {
  token_use: 'access', client_id: 'client', username: config.owner, aud: config.resource, scope: config.scope,
};
const rpc = (method, params = {}, id = 1) => ({ jsonrpc: '2.0', id, method, params });
function event(body, extra = {}) {
  return {
    requestContext: { http: { method: 'POST', path: '/mcp' }, authorizer: { jwt: { claims: validClaims } } },
    headers: {}, body: JSON.stringify(body), ...extra,
  };
}
const parse = (r) => JSON.parse(r.body);
test('metadata is public but every tool call requires the correct resource-bound access token', async () => {
  const api = recorder();
  const handler = createHandler(api, config);
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const response = await handler(event({}, { requestContext: { http: { method: 'GET', path } } }));
    assert.deepEqual(parse(response), {
      resource: config.resource, authorization_servers: [config.issuer],
      scopes_supported: [config.scope], bearer_methods_supported: ['header'],
    });
  }
  for (const claims of [
    undefined, { ...validClaims, token_use: 'id' }, { ...validClaims, client_id: 'wrong' },
    { ...validClaims, username: 'wrong' }, { ...validClaims, aud: 'wrong' },
    { ...validClaims, scope: 'wrong' }, { ...validClaims, scope: undefined },
  ]) {
    const response = await handler(event(rpc('tools/call', { name: 'get_notifications' }), {
      requestContext: { http: { method: 'POST', path: '/mcp' }, authorizer: { jwt: { claims } } },
    }));
    assert.equal(response.statusCode, 401);
    assert.match(response.headers['www-authenticate'], /resource_metadata/);
  }
  assert.equal(api.calls.length, 0);
  const noOwner = createHandler(api, { ...config, owner: undefined });
  assert.equal((await noOwner(event(rpc('tools/call', { name: 'get_notifications' })))).statusCode, 401);
  assert.equal((await handler(event({}, { requestContext: { http: { method: 'GET', path: '/unknown' } } }))).statusCode, 404);
  assert.equal((await handler(event({}, {
    requestContext: { http: { method: 'GET', path: '/mcp' }, authorizer: { jwt: { claims: validClaims } } },
  }))).statusCode, 405);
});

test('stateless JSON-RPC negotiation, notifications, listing, calls and invalid requests', async () => {
  const api = recorder();
  const handler = createHandler(api, config);
  assert.equal(parse(await handler(event(rpc('initialize', { protocolVersion: '2025-06-18' })))).result.protocolVersion, '2025-06-18');
  assert.equal(parse(await handler(event(rpc('initialize')))).result.protocolVersion, '2025-11-25');
  assert.equal((await handler(event({ jsonrpc: '2.0', method: 'notifications/initialized' }))).statusCode, 202);
  assert.deepEqual(parse(await handler(event(rpc('ping')))).result, {});
  assert.equal(parse(await handler(event(rpc('tools/list')))).result.tools.length, 11);
  const read = rpc('tools/call', { name: 'get_notifications' });
  assert.equal(parse(await handler(event(read))).result.content[0].type, 'text');
  assert.equal(api.calls[0][2], true);
  const encoded = Buffer.from(JSON.stringify(read)).toString('base64');
  assert.equal(parse(await handler(event({}, { isBase64Encoded: true, body: encoded }))).id, 1);
  assert.equal(parse(await handler(event(rpc('unsupported')))).error.code, -32601);
  assert.equal(parse(await handler(event({}, { body: '{' }))).error.code, -32700);
  assert.equal(parse(await handler(event(null))).error.code, -32600);
  assert.equal(parse(await handler(event({ jsonrpc: '2.0', id: true, method: 'ping' }))).error.code, -32600);
  assert.equal(parse(await handler(event({ jsonrpc: '2.0', method: 0 }))).error.code, -32600);
  assert.equal((await handler(event(rpc('ping'), { headers: { 'mcp-protocol-version': 'invalid' } }))).statusCode, 400);
  assert.equal((await handler(event({}, { body: 'x'.repeat(32_001) }))).statusCode, 413);
  assert.equal(parse(await handler(event(rpc('tools/call', { name: 'edit' })))).result.isError, true);
  const unsafe = createHandler({ query: async () => { throw new Error('secret'); } }, config);
  assert.doesNotMatch((await unsafe(event(read))).body, /secret/);
});

test('reuse a cached Wikimedia token on subsequent sequential protected calls', async () => {
  let loads = 0;
  const api = createWikiClient({
    fetcher: async (url) => String(url).includes('access_token')
      ? ok({ access_token: 'access', expires_in: 60 }) : ok({ query: {} }),
    loadCredentials: async () => { loads += 1; return credentials(); },
    now: () => 0,
  });
  await api.query('he', {}, true);
  await api.query('he', {}, true);
  assert.equal(loads, 1);
});

test('missing bodies in both gateway encodings return parse errors', async () => {
  const handler = createHandler(recorder(), config);
  for (const isBase64Encoded of [true, false]) {
    const response = await handler(event({}, { body: undefined, isBase64Encoded }));
    assert.equal(parse(response).error.code, -32700);
  }
});

test('missing owner and user-agent configuration fail closed', async () => {
  const base = {
    fetcher: () => assert.fail('must not call upstream'),
    loadCredentials: () => assert.fail('must not load credentials'),
    now: () => 0,
  };
  for (const owner of [undefined, '   ']) {
    await assert.rejects(createWikiClient({ ...base, owner }).query('he', {}, true), /owner/);
  }
  await assert.rejects(createWikiClient({ ...base, userAgent: undefined }).query('he', {}), /User-Agent/);
});
