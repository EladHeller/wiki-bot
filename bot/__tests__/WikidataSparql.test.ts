import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import { companiesWithMayaId, companiesWithTicker, personWithBirthdayInDay } from '../wiki/WikidataSparql';

describe('queries to Wikidata over SPARQL', () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('requests SPARQL JSON from QLever and preserves optional Maya article titles', async () => {
    fetchMock.mockResolvedValue(Response.json({
      results: {
        bindings: [
          { entityId: { value: 'Q1' }, mayaId: { value: '10' }, articleName: { value: 'חברה' } },
          { entityId: { value: 'Q2' }, mayaId: { value: '20' } },
        ],
      },
    }));

    const results = await companiesWithMayaId();
    const [url, options] = fetchMock.mock.calls[0];
    const requestUrl = new URL(String(url));

    expect(results).toStrictEqual([
      { entityId: 'Q1', mayaId: '10', articleName: 'חברה' },
      { entityId: 'Q2', mayaId: '20', articleName: undefined },
    ]);

    expect(requestUrl.origin).toBe('https://query-next.wikidata.org');
    expect(requestUrl.searchParams.get('query')).toContain('wdt:P10817');
    expect(options?.headers).toStrictEqual({
      Accept: 'application/sparql-results+json',
      'User-Agent': 'Test-bot/1.0 (https://he.wikipedia.org/wiki/User:Test-bot)',
    });
  });

  it('selects distinct Hebrew articles for the given birthday', async () => {
    const article = 'https://he.wikipedia.org/wiki/דוגמה';
    fetchMock.mockResolvedValue(Response.json({
      results: { bindings: [{ hebrewArticle: { value: article } }] },
    }));

    const results = await personWithBirthdayInDay(29, 2);
    const query = new URL(String(fetchMock.mock.calls[0][0])).searchParams.get('query');

    expect(results).toStrictEqual([{ hebrewArticle: article }]);
    expect(query).toContain('SELECT DISTINCT ?hebrewArticle');
    expect(query).toContain('MONTH(?birthDate) = 2 && DAY(?birthDate) = 29');
  });

  it('preserves stock symbols and exchange names', async () => {
    fetchMock.mockResolvedValue(Response.json({
      results: {
        bindings: [{
          articleName: { value: 'חברה' },
          companyId: { value: 'Q1' },
          exchangeLabel: { value: 'New York Stock Exchange' },
          exchangeShortName: { value: 'NYSE' },
          ticker: { value: 'TEST' },
        }],
      },
    }));

    await expect(companiesWithTicker()).resolves.toStrictEqual([{
      articleName: 'חברה',
      companyId: 'Q1',
      exchangeLabel: 'New York Stock Exchange',
      exchangeShortName: 'NYSE',
      ticker: 'TEST',
    }]);
  });

  it('reports SPARQL errors with the HTTP status', async () => {
    fetchMock.mockResolvedValue(new Response('query deadline exceeded', { status: 504 }));

    await expect(companiesWithMayaId()).rejects.toThrow(
      'Wikidata SPARQL query failed (HTTP 504): query deadline exceeded',
    );
  });
});
