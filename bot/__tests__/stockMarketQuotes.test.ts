import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import { companyListing, fetchDirectories, parseDirectories } from '../usMarketValue/listings';
import {
  fetchBulk, fetchClosingQuote, parseClosingQuote, StocksScoresRateLimitError,
} from '../usMarketValue/stocksScores';

const quote = {
  symbol: 'AAPL',
  currency: 'USD',
  market: 'us_market',
  marketState: 'CLOSED',
  regularMarketTime: '2026-12-11T21:00:01.000Z',
  regularMarketPrice: 338.65,
  postMarketPrice: 339.46,
  marketCap: 4_920_000_000_000,
};
const bulk = {
  symbol: 'AAPL',
  createdAt: '2026-12-12T00:00:00Z',
  quote: { marketCap: 4_921_000_000_000, regularMarketPrice: 338.65 },
};
const nasdaq = 'Symbol|name\nAAPL|Apple|Q|N|N|100|N\nBRK-A|Berkshire|Q|Y|N|100|N\nFILE footer';
const other = 'Symbol|name\nBRK.A|Berkshire|N|BRK.A|N|100|N\nETF|Fund|P|ETF|Y|100|N\nFILE footer';
const signal = AbortSignal.timeout(200_000);

describe('uS market quote providers', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-13T20:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('uses a matching bulk snapshot and the regular close, not the after-hours quote', () => {
    expect(parseClosingQuote('AAPL', quote, bulk)).toStrictEqual({
      marketCap: '4.92 [[טריליון]]', currency: 'USD', day: '2026-12-11', close: 338.65,
    });

    const earlier = { ...bulk, createdAt: '2026-12-10T00:00:00Z' };

    expect(parseClosingQuote('AAPL', { ...quote, marketCap: 660_000 }, earlier)?.marketCap)
      .toBe('660.00 [[1000 (מספר)|אלף]]');
    expect(parseClosingQuote('AAPL', { ...quote, marketCap: 3e9 })?.marketCap).toBe('3.00 [[מיליארד]]');
    expect(parseClosingQuote('AAPL', { ...quote, marketCap: 3e6 })?.marketCap).toBe('3.00 [[מיליון]]');
  });

  it.each([
    undefined,
    { ...quote, symbol: 'AA' },
    { ...quote, currency: 'EUR' },
    { ...quote, market: 'gb_market' },
    { ...quote, marketState: 'REGULAR' },
    { ...quote, marketState: undefined },
    { ...quote, regularMarketTime: 'invalid' },
    { ...quote, regularMarketTime: '2027-12-11T21:00:01Z' },
    { ...quote, regularMarketTime: undefined },
    { ...quote, regularMarketPrice: undefined },
    { ...quote, regularMarketPrice: Infinity },
    { ...quote, marketCap: undefined },
    { ...quote, marketCap: Infinity },
  ])('rejects an invalid regular-market quote %#', (input) => {
    expect(parseClosingQuote('AAPL', input)).toBeUndefined();
  });

  it('reads the feed once and handles missing and rate-limited quote responses', async () => {
    jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json([bulk, { notASymbol: 1 }, null]))
      .mockResolvedValueOnce(Response.json({ quote }))
      .mockResolvedValueOnce(new Response(null, { status: 422 }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 503, headers: { 'Retry-After': '10' } }))
      .mockResolvedValueOnce(Response.json({}));
    const parsed = await fetchBulk(signal);

    const close = await fetchClosingQuote('AAPL', parsed.get('AAPL'), signal);

    expect([parsed.size, close?.close]).toStrictEqual([1, 338.65]);
    await expect(fetchClosingQuote('MISSING', undefined, signal)).resolves.toBeUndefined();
    await expect(fetchClosingQuote('AAPL', undefined, signal)).rejects.toBeInstanceOf(StocksScoresRateLimitError);
    await expect(fetchBulk(signal)).rejects.toThrow('HTTP 503');
    await expect(fetchBulk(signal)).rejects.toThrow('invalid bulk');
  });

  it('uses the current exchange directory and preserves exact foreign and class-share listings', async () => {
    const listings = parseDirectories(nasdaq, other);

    expect([...listings]).toStrictEqual([['AAPL', 'NASDAQ'], ['BRK-A', 'NYSE']]);
    expect(companyListing('BRK.A', 'USD', listings)).toMatchObject({
      listing: 'BRK.A:NYSE', symbol: 'BRK-A', isUs: true,
    });
    expect(companyListing('SWHC', undefined, listings)).toMatchObject({ symbol: 'SWBI', isUs: true });
    expect(companyListing('EPA:RMS', 'EUR', listings)).toMatchObject({ listing: 'RMS:EPA', isUs: false });
  });

  it('downloads the exchange directories and surfaces HTTP failures', async () => {
    const listings = parseDirectories(nasdaq, other);

    expect(companyListing('UNKNOWN', undefined, listings)).toMatchObject({ listing: undefined });

    const fetch = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(nasdaq)).mockResolvedValueOnce(new Response(other));

    await expect(fetchDirectories(signal)).resolves.toStrictEqual(listings);

    fetch.mockResolvedValue(new Response(null, { status: 503 }));

    await expect(fetchDirectories(signal)).rejects.toThrow('HTTP 503');
  });
});
