import {
  describe, expect, it, jest,
} from '@jest/globals';
import WikiApi from '../wiki/WikiApi';
import BaseWikiApiMock from '../../testConfig/mocks/baseWikiApi.mock';

describe('wiki API search pagination', () => {
  it('requests a stable title order and preserves all search batches', async () => {
    const baseWikiApi = BaseWikiApiMock();
    const responses = [
      { query: { pages: { 1: { pageid: 1, title: 'שיחת קטגוריה:א' } } } },
      { query: { pages: { 2: { pageid: 2, title: 'שיחת קטגוריה:ב' } } } },
    ];
    baseWikiApi.continueQuery.mockImplementation(async function* query(_path, selector) {
      yield* responses.map((response) => selector?.(response));
    });
    const batches = [];
    for await (const batch of WikiApi(baseWikiApi).searchPages('creationdate:2025', [15], 25)) {
      batches.push(batch);
    }
    const params = new URLSearchParams(baseWikiApi.continueQuery.mock.calls[0][0]);

    expect(params.get('gsrsort')).toBe('title_natural_asc');
    expect(params.get('gsrlimit')).toBe('25');
    expect(params.get('gsrsearch')).toBe('creationdate:2025');
    expect(params.get('gsrnamespace')).toBe('15');
    expect(batches).toStrictEqual(responses.map((response) => Object.values(response.query.pages)));
  });
});

describe('wiki API edit assertions', () => {
  it('asserts bot rights and marks edits as bot edits by default', async () => {
    const baseWikiApi = BaseWikiApiMock({
      login: jest.fn<() => Promise<string>>().mockResolvedValue('token'),
      request: jest.fn<() => Promise<any>>().mockResolvedValue({ edit: { result: 'Success' } }),
    });

    const wikiApi = WikiApi(baseWikiApi);
    await wikiApi.edit('Page', 'Summary', 'Content', 1);
    await wikiApi.create('New page', 'Summary', 'Content');

    expect(baseWikiApi.request).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('&assert=bot&bot=true'),
      'post',
      expect.any(URLSearchParams),
    );
    expect(baseWikiApi.request).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('&assert=bot&bot=true'),
      'post',
      expect.any(URLSearchParams),
    );
  });

  it('asserts user rights without marking the edit when bot rights are disabled', async () => {
    const baseWikiApi = BaseWikiApiMock({
      assertBot: false,
      login: jest.fn<() => Promise<string>>().mockResolvedValue('token'),
      request: jest.fn<() => Promise<any>>().mockResolvedValue({ edit: { result: 'Success' } }),
    });

    const wikiApi = WikiApi(baseWikiApi);
    await wikiApi.edit('Page', 'Summary', 'Content', 1);
    await wikiApi.create('New page', 'Summary', 'Content');

    const paths = baseWikiApi.request.mock.calls.map(([path]) => path);

    expect(paths).toStrictEqual([
      expect.stringContaining('&assert=user'),
      expect.stringContaining('&assert=user'),
    ]);
    expect(paths).toStrictEqual([
      expect.not.stringContaining('bot=true'),
      expect.not.stringContaining('bot=true'),
    ]);
  });
});

describe('wiki API authenticated username', () => {
  it('reads the username from the authenticated session', async () => {
    const base = BaseWikiApiMock();
    base.request.mockResolvedValue({ query: { userinfo: { name: 'Authenticated account' } } });

    await expect(WikiApi(base).getAuthenticatedUsername()).resolves.toBe('Authenticated account');
    expect(base.request).toHaveBeenCalledWith(
      '?action=query&meta=userinfo&assert=user&format=json',
      undefined,
      undefined,
    );
  });

  it('rejects a response without an authenticated username', async () => {
    const base = BaseWikiApiMock();
    base.request.mockResolvedValue({ query: { userinfo: {} } });

    await expect(WikiApi(base).getAuthenticatedUsername()).rejects.toThrow('authenticated username');
  });
});

describe('wiki API page moves', () => {
  it('keeps the default talk-page move and can move only the given page', async () => {
    const base = BaseWikiApiMock();
    const api = WikiApi(base);
    await api.movePage('Source', 'Target', 'Reason');
    await api.movePage('Source', 'Target', 'Reason', { moveTalk: false, watchlist: 'nochange' });

    const [[defaultPath], [singlePagePath, method, body]] = base.request.mock.calls;
    const params = new URLSearchParams(singlePagePath);

    expect(new URLSearchParams(defaultPath).get('movetalk')).toBe('true');
    expect(Object.fromEntries(params)).toStrictEqual({ action: 'move', format: 'json', watchlist: 'nochange' });
    expect(method).toBe('post');
    expect(Object.fromEntries(body as unknown as URLSearchParams)).toMatchObject({
      from: 'Source', to: 'Target', reason: 'Reason',
    });
  });

  it('loads the most recent move from the exact title', async () => {
    const base = BaseWikiApiMock();
    const move = { user: 'Bot', params: { target_title: 'User talk:Example/Archive 1' } };
    base.request.mockResolvedValue({ query: { logevents: [move] } });
    const result = await WikiApi(base).getLatestPageMove('User:Example/Watch source');

    const params = new URLSearchParams(base.request.mock.calls[0][0]);

    expect(result).toBe(move);
    expect(Object.fromEntries(params)).toMatchObject({
      list: 'logevents',
      letitle: 'User:Example/Watch source',
      letype: 'move',
      lelimit: '1',
      leprop: 'user|comment|details',
    });
  });
});

describe('wiki API knowledge-expert lookups', () => {
  it('filters all-pages at the source and keeps each batch within the revision limit', async () => {
    const base = BaseWikiApiMock();
    base.continueQuery.mockImplementation(async function* query(_path, selector) {
      yield selector?.({ query: { pages: { 1: { title: 'Template:A/B' } } } });
    });
    const api = WikiApi(base);
    const result = await api.allPages(10, '', 'A/').next();
    const params = new URLSearchParams(base.continueQuery.mock.calls[0][0]);

    expect(Object.fromEntries(params)).toMatchObject({
      generator: 'allpages', gapnamespace: '10', gaplimit: '50', gapprefix: 'A/', gapfilterredir: 'nonredirects',
    });
    expect(result.value).toStrictEqual([{ title: 'Template:A/B' }]);
  });

  it('loads page source and author together without following redirects', async () => {
    const page = { title: 'User talk:Alice', redirect: '', revisions: [{ revid: 12, user: 'Alice' }] };
    const base = BaseWikiApiMock();
    base.request.mockResolvedValue({ query: { pages: { 1: page } } });

    await expect(WikiApi(base).getPage(page.title)).resolves.toBe(page);

    const params = new URLSearchParams(base.request.mock.calls[0][0]);

    expect(Object.fromEntries(params)).toMatchObject({
      prop: 'info|revisions', rvprop: 'content|ids|user', rvslots: 'main', titles: page.title,
    });
    expect(params.has('redirects')).toBe(false);
  });

  it('batches user lookups and drops unregistered accounts', async () => {
    const base = BaseWikiApiMock();
    base.request
      .mockResolvedValueOnce({
        query: {
          users: [
            { name: 'User 0', userid: 4, registration: null }, { name: 'Unregistered', missing: '' },
          ],
        },
      })
      .mockResolvedValueOnce({ query: { users: [{ name: 'Space & Co', userid: 7, registration: '2020-01-01T01:00:00Z' }] } });
    const names = [...Array.from({ length: 50 }, (_, i) => `User ${i}`), 'Space & Co'];
    const result = await WikiApi(base).registeredUsers(names);

    expect(result).toStrictEqual([
      { name: 'User 0', registration: null }, { name: 'Space & Co', registration: '2020-01-01T01:00:00Z' },
    ]);
    expect(base.request.mock.calls.map(([path]) => new URLSearchParams(path).get('ususers')?.split('|')))
      .toStrictEqual([names.slice(0, 50), ['Space & Co']]);
  });

  it('resolves user-page redirects in 50-name batches without using talk-page redirects', async () => {
    const base = BaseWikiApiMock();
    base.request
      .mockResolvedValueOnce({
        query: {
          redirects: [
            { from: 'משתמש:Old alias', to: 'משתמש:Alice' },
            { from: 'משתמש:Other', to: 'ויקיפדיה:Project' },
            { from: 'משתמש:Fragment', to: 'משתמש:Alice', tofragment: 'section' },
            { from: 'משתמש:Not requested', to: 'משתמש:Alice' },
          ],
        },
      })
      .mockResolvedValueOnce({ query: { redirects: [{ from: 'משתמש:Old 51', to: 'משתמש:Bob' }] } });
    const names = [
      'Old alias', 'Other', 'Fragment',
      ...Array.from({ length: 47 }, (_, index) => `Name ${index}`),
      'Old 51',
    ];
    const redirects = await WikiApi(base).userPageRedirects(names);

    expect([...redirects]).toStrictEqual([['Old alias', 'Alice'], ['Old 51', 'Bob']]);
    expect(base.request.mock.calls.map(([path]) => new URLSearchParams(path).get('titles')?.split('|')))
      .toStrictEqual([
        names.slice(0, 50).map((name) => `משתמש:${name}`),
        ['משתמש:Old 51'],
      ]);
  });

  it('keeps the original alias when MediaWiki normalizes the source title', async () => {
    const base = BaseWikiApiMock();
    base.request.mockResolvedValue({
      query: {
        normalized: [
          { from: 'משתמש:old_name', to: 'משתמש:Old name' },
          { from: 'משתמש:Other', to: 'משתמש:Else' },
        ],
        redirects: [{ from: 'משתמש:Old name', to: 'משתמש:Current name' }],
      },
    });
    const result = await WikiApi(base).userPageRedirects(['old_name']);

    expect([...result]).toStrictEqual([['old_name', 'Current name']]);
  });

  it('accepts an API response without redirects', async () => {
    const base = BaseWikiApiMock();
    base.request.mockResolvedValue({ query: {} });

    await expect(WikiApi(base).userPageRedirects(['Existing'])).resolves.toStrictEqual(new Map());
  });

  it('bounds recovery history by bot author and earliest date', async () => {
    const base = BaseWikiApiMock();
    base.continueQuery.mockImplementation(async function* query(_path, selector) {
      yield selector?.({ query: { pages: { 1: { revisions: [{ revid: 2 }] } } } });
    });
    const since = new Date('2026-08-01T00:00Z');
    const api = WikiApi(base);
    const result = await api.getArticleRevisions('Page', 25, 'ids', { user: 'A & B', since }).next();

    expect(Object.fromEntries(new URLSearchParams(base.continueQuery.mock.calls[0][0]))).toMatchObject({
      rvuser: 'A & B', rvend: since.toISOString(), rvlimit: '25',
    });
    expect(result.value).toStrictEqual([{ revid: 2 }]);
  });

  it('bounds the source snapshot by revision IDs', async () => {
    const base = BaseWikiApiMock();
    base.continueQuery.mockImplementation(async function* query() { yield []; });
    const api = WikiApi(base);

    await api.getArticleRevisions('Page', 500, 'ids|content', {
      startRevisionId: 20, endRevisionId: 10,
    }).next();

    expect(Object.fromEntries(new URLSearchParams(base.continueQuery.mock.calls[0][0]))).toMatchObject({
      rvstartid: '20', rvendid: '10',
    });
  });
});

describe('wiki API template data batches', () => {
  const titles = Array.from({ length: 51 }, (_, index) => `תבנית:דוגמה${index}`);
  const titlesOf = (path: string) => new URLSearchParams(path).get('titles')?.split('|') ?? [];

  it('fetches page contents in batches of 50', async () => {
    const base = BaseWikiApiMock();
    base.request.mockImplementation(async (path: string) => ({
      query: {
        pages: Object.fromEntries(titlesOf(path).map((title, index) => [index, {
          title,
          revisions: [{ revid: 1, slots: { main: { '*': `content of ${title}` } } }],
        }])),
      },
    }));

    const contents = await WikiApi(base).pagesContent(titles);

    expect(Object.keys(contents)).toHaveLength(51);
    expect(contents['תבנית:דוגמה50']).toBe('content of תבנית:דוגמה50');
    expect(base.request).toHaveBeenCalledTimes(2);
  });

  it('fetches TemplateData in batches of 50, including missing titles', async () => {
    const base = BaseWikiApiMock();
    base.request.mockImplementation(async (path: string) => ({
      pages: Object.fromEntries(titlesOf(path).map((title, index) => [index, { title, params: {} }])),
    }));

    const data = await WikiApi(base).templateData(titles);

    expect(Object.keys(data)).toHaveLength(51);
    expect(base.request).toHaveBeenCalledTimes(2);
    expect(base.request.mock.calls[0][0]).toContain('action=templatedata');
    expect(base.request.mock.calls[0][0]).toContain('includeMissingTitles=1');
  });
});

describe('wiki API article content at a date', () => {
  it('requests the latest revision at or before the given date', async () => {
    const base = BaseWikiApiMock();
    base.request.mockResolvedValue({
      query: {
        pages: {
          1: {
            title: 'שיחת משתמש:דוגמה',
            revisions: [{
              revid: 42,
              timestamp: '2026-12-10T08:00:00Z',
              slots: { main: { '*': 'old content' } },
            }],
          },
        },
      },
    });
    const date = new Date('2026-12-10T12:00:00Z');

    await expect(WikiApi(base).articleContentAt('שיחת משתמש:דוגמה', date))
      .resolves.toStrictEqual({ content: 'old content', revid: 42 });

    const params = new URLSearchParams(base.request.mock.calls[0][0]);

    expect(Object.fromEntries(params)).toMatchObject({
      action: 'query',
      prop: 'revisions',
      rvprop: 'content|ids|timestamp',
      rvslots: 'main',
      rvlimit: '1',
      rvdir: 'older',
      rvstart: date.toISOString(),
      titles: 'שיחת משתמש:דוגמה',
    });
  });

  it('returns null when the page has no revision at or before the date', async () => {
    const base = BaseWikiApiMock();
    base.request.mockResolvedValue({
      query: { pages: { '-1': { title: 'שיחת משתמש:חדש', missing: '' } } },
    });

    await expect(WikiApi(base).articleContentAt('שיחת משתמש:חדש', new Date('2026-12-10T12:00:00Z')))
      .resolves.toBeNull();
  });

  it('returns null when the response has no pages', async () => {
    const base = BaseWikiApiMock();
    base.request.mockResolvedValue({ query: {} });

    await expect(WikiApi(base).articleContentAt('Page', new Date('2026-12-10T12:00:00Z')))
      .resolves.toBeNull();
  });

  it('returns null when the revision has no revid', async () => {
    const base = BaseWikiApiMock();
    base.request.mockResolvedValue({
      query: { pages: { 1: { title: 'Page', revisions: [{ slots: { main: { '*': 'content' } } }] } } },
    });

    await expect(WikiApi(base).articleContentAt('Page', new Date('2026-12-10T12:00:00Z')))
      .resolves.toBeNull();
  });

  it('returns empty content when the revision has no main slot', async () => {
    const base = BaseWikiApiMock();
    base.request.mockResolvedValue({
      query: { pages: { 1: { title: 'Page', revisions: [{ revid: 7 }] } } },
    });

    await expect(WikiApi(base).articleContentAt('Page', new Date('2026-12-10T12:00:00Z')))
      .resolves.toStrictEqual({ content: '', revid: 7 });
  });
});
