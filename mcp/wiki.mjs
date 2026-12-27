import { ReadError } from './errors.mjs';

const tokenEndpoint = 'https://meta.wikimedia.org/w/rest.php/oauth2/access_token';

export function wikiEndpoint(wiki) {
  const projects = {
    commons: 'commons.wikimedia.org',
    meta: 'meta.wikimedia.org',
    wikidata: 'www.wikidata.org',
    mediawiki: 'www.mediawiki.org',
  };
  if (Object.hasOwn(projects, wiki)) return 'https://' + projects[wiki] + '/w/api.php';
  if (typeof wiki !== 'string' || !/^[a-z][a-z0-9-]{0,30}$/.test(wiki)) {
    throw new ReadError('Invalid wiki project');
  }
  return 'https://' + wiki + '.wikipedia.org/w/api.php';
}

async function jsonRequest(fetcher, userAgent, url, options) {
  if (!userAgent) throw new ReadError('Wikimedia User-Agent is not configured');
  const response = await fetcher(url, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
    headers: { 'User-Agent': userAgent, ...options.headers },
  });
  if (!response.ok) throw new ReadError('Wikimedia request failed (HTTP ' + response.status + ')');
  const body = await response.json();
  if (body.error) throw new ReadError('Wikimedia API returned an error; check the request and permissions');
  return body;
}

export function createWikiClient({ fetcher, loadCredentials, now, owner, userAgent }) {
  let access;
  let pending;
  async function authenticate() {
    const { clientId, clientSecret } = await loadCredentials();
    if (!clientId || !clientSecret) throw new ReadError('Wikimedia OAuth credentials are not configured');
    const token = await jsonRequest(fetcher, userAgent, tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret,
      }),
    });
    if (typeof token.access_token !== 'string' || !token.access_token
      || !Number.isFinite(token.expires_in) || token.expires_in <= 0) {
      throw new ReadError('Invalid Wikimedia access token response');
    }
    access = {
      token: token.access_token,
      expires: now() + Math.min(300_000, token.expires_in * 1000 - 10_000),
    };
    return access.token;
  }
  async function getToken() {
    if (access && access.expires > now()) return access.token;
    pending ??= authenticate().finally(() => { pending = undefined; });
    return pending;
  }
  async function query(wiki, params, personal = false) {
    if (personal && !owner?.trim()) throw new ReadError('Wikimedia owner is not configured');
    const url = new URL(wikiEndpoint(wiki));
    const queryParams = {
      ...params,
      format: 'json',
      formatversion: '2',
      maxlag: '5',
      ...(personal ? { assert: 'user', assertuser: owner } : {}),
    };
    url.search = new URLSearchParams(queryParams).toString();
    // Only dedicated private tools can send a Wikimedia bearer token.
    const headers = personal ? { Authorization: 'Bearer ' + await getToken() } : {};
    return jsonRequest(fetcher, userAgent, url, { method: 'GET', headers });
  }
  async function sparql(queryText) {
    const url = new URL('https://query.wikidata.org/sparql');
    url.search = new URLSearchParams({ query: queryText, format: 'json' }).toString();
    return jsonRequest(fetcher, userAgent, url, {
      method: 'GET', headers: { Accept: 'application/sparql-results+json' },
    });
  }
  return { query, sparql };
}
