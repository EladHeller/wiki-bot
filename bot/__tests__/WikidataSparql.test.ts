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
    expect(fetchMock).toHaveBeenCalledTimes(1);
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

  it.each([502, 503, 504])('tries Blazegraph once when the Maya query gets HTTP %i from QLever', async (status) => {
    fetchMock
      .mockResolvedValueOnce(new Response('no healthy upstream', { status }))
      .mockResolvedValueOnce(Response.json({
        results: { bindings: [{ entityId: { value: 'Q1' }, mayaId: { value: '10' } }] },
      }));

    const results = await companiesWithMayaId();
    const [[primaryUrl, requestOptions]] = fetchMock.mock.calls;
    const expectedFallbackUrl = String(primaryUrl).replace(
      'https://query-next.wikidata.org',
      'https://query.wikidata.org',
    );

    expect(results).toStrictEqual([
      { entityId: 'Q1', mayaId: '10', articleName: undefined },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(2, expectedFallbackUrl, requestOptions);
  });

  it('reports an error from the fallback endpoint', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('no healthy upstream', { status: 503 }))
      .mockResolvedValueOnce(new Response('query deadline exceeded', { status: 504 }));

    await expect(companiesWithMayaId()).rejects.toThrow(
      'Wikidata SPARQL query failed (HTTP 504): query deadline exceeded',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports a bad Maya query without falling back', async () => {
    fetchMock.mockResolvedValueOnce(new Response('invalid query', { status: 400 }));

    await expect(companiesWithMayaId()).rejects.toThrow('Wikidata SPARQL query failed (HTTP 400): invalid query');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['birthdays', () => personWithBirthdayInDay(1, 1)],
    ['stock tickers', companiesWithTicker],
  ])('reports an outage without falling back for %s', async (name, query) => {
    fetchMock.mockResolvedValueOnce(new Response('no healthy upstream', { status: 503 }));

    await expect(query()).rejects.toThrow('Wikidata SPARQL query failed (HTTP 503): no healthy upstream');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
