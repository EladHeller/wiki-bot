import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import { companyListing } from '../usMarketValue/listings';

const goto = jest.fn<(...args: any[]) => Promise<any>>();
const close = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
const route = jest.fn<(...args: any[]) => Promise<void>>().mockResolvedValue(undefined);

jest.unstable_mockModule('playwright', () => ({
  chromium: {
    launch: jest.fn(async () => ({
      close,
      newContext: async () => ({
        route,
        newPage: async () => ({ goto }),
      }),
    })),
  },
}));
jest.unstable_mockModule('node:timers/promises', () => ({ setTimeout: jest.fn(async () => undefined) }));
const { default: fetchGoogleValues, readGoogleQuote } = await import('../usMarketValue/googleFallback');
const aapl = companyListing('NASDAQ:AAPL', 'USD', new Map());
const unknown = companyListing('AAPL', 'USD', new Map());
const hsbc = companyListing('HSBA', 'GBP', new Map());
const base = 'https://www.google.com/finance/quote/';
const now = new Date('2026-12-13T20:00:00Z');
const day = 'Dec 11, 4:00:01 PM GMT-5';
const html = (quote = `Closed: ${day} · USD`, price = '$338.65', amount = '5.08T') => (
  `<main><div><span class="N6SYTe">${price}</span><div class="jZZ2de">${quote}</div></div>
  <div><div>Mkt. cap</div><div>${amount}</div></div></main>`
);
const hsbcHtml = (price: string, shares: string) => html('Dec 15, 4:47:04 PM UTC · GBX', price, '2.04T')
  .replace('</main>', `<div><div>Shares outstanding</div><div>${shares}</div></div></main>`);
const found = {
  status: () => 200,
  headers: () => ({}),
  ok: () => true,
  url: () => `${base}AAPL:NASDAQ`,
  text: async () => html(),
};
const empty = { values: new Map() };

describe('google Finance fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('validates exchange and resolves local dates', () => {
    expect(readGoogleQuote(html(), `${base}AAPL:NASDAQ`, aapl, now)).toStrictEqual({
      marketCap: '5.08 [[טריליון]]', currency: 'USD', day: '2026-12-11',
    });
    expect(readGoogleQuote(html(), `${base}AAPL:NASDAQ`, unknown, now)?.marketCap).toBe('5.08 [[טריליון]]');
  });

  it('accepts UTC without a numeric offset', () => {
    const body = html('Dec 12, 4:00:01 PM UTC · USD');

    expect(readGoogleQuote(body, `${base}AAPL:NASDAQ`, aapl, now)?.day).toBe('2026-12-12');
  });

  it('calculates HSBC market cap in pounds from its London quote and ordinary shares', () => {
    const body = hsbcHtml('GBX\u00a01,208.60', '17.11B');

    expect(readGoogleQuote(body, `${base}HSBA:LON`, hsbc, new Date('2026-12-16T07:00:00Z'))).toStrictEqual({
      marketCap: '206.8 [[מיליארד]]', currency: 'GBP', day: '2026-12-15',
    });
  });

  it.each([
    hsbcHtml('USD 1,208.60', '17.11B'),
    hsbcHtml('GBX 1,208.60', '—'),
    hsbcHtml('GBX 1,208.60', '0B'),
    hsbcHtml('GBX 1,208.60', '17.11B').replace('<span class="N6SYTe">GBX 1,208.60</span>', ''),
    hsbcHtml('GBX 1,208.60', '17.11B').replace('<div>17.11B</div>', ''),
  ])('skips the London listing when a required input is unusable %#', (body) => {
    expect(readGoogleQuote(body, `${base}HSBA:LON`, hsbc, now)).toBeUndefined();
  });

  it('does not infer the currency of an unrelated GBX market cap', () => {
    const spec = companyListing('LON:VOD', 'GBP', new Map());

    expect(readGoogleQuote(hsbcHtml('GBX 80', '24.29B'), `${base}VOD:LON`, spec, now)).toBeUndefined();
  });

  it.each([
    [html(), `${base}AAPL:NYSE`, aapl],
    [html(), `${base}AA:NYSE`, unknown],
    [html(), 'https://www.google.com/finance/?q=AAPL', aapl],
    [html(), 'https://example.com/finance/quote/AAPL:NASDAQ', aapl],
    [html('unavailable'), `${base}AAPL:NASDAQ`, aapl],
    [html(undefined, undefined, '-'), `${base}AAPL:NASDAQ`, aapl],
    [html(undefined, undefined, '1B EUR'), `${base}AAPL:NASDAQ`, aapl],
    ['<main></main>', `${base}AAPL:NASDAQ`, aapl],
    [html('Dec 12, 25:00:01 PM GMT-5 · USD'), `${base}AAPL:NASDAQ`, aapl],
  ])('rejects an invalid Google quote %#', (body, link, spec) => {
    expect(readGoogleQuote(body, link, spec, now)).toBeUndefined();
  });

  it('resolves dates across time zone and year boundaries without using the share price', () => {
    const link = `${base}AAPL:NASDAQ`;

    expect(readGoogleQuote(html('Dec 14, 12:30:00 AM GMT+5:30 · USD'), link, aapl, now)?.day).toBe('2026-12-14');
    expect(readGoogleQuote(html('Dec 12, 7:00:00 AM GMT-3:30 · USD'), link, aapl, now)?.day).toBe('2026-12-12');
    expect(readGoogleQuote(html(`Closed: ${day} · USD`, 'unknown'), link, aapl, now)?.marketCap)
      .toBe('5.08 [[טריליון]]');

    const january = new Date('2027-01-01T12:00:00Z');

    expect(readGoogleQuote(html(), link, aapl, january)?.day).toBe('2026-12-11');
  });

  it('keeps prior successful values when a browser run hits a rate limit', async () => {
    goto.mockResolvedValueOnce(found).mockResolvedValueOnce({ status: () => 429, headers: () => ({}) });
    const result = await fetchGoogleValues([aapl, unknown, aapl], AbortSignal.timeout(15_000));

    expect([...result.values]).toStrictEqual([[aapl.id, expect.objectContaining({ marketCap: '5.08 [[טריליון]]' })]]);
    expect(result.pause).toStrictEqual({
      candidates: [unknown, aapl], stoppedAt: expect.any(Number), retryAfter: undefined,
    });
    expect(goto).toHaveBeenCalledTimes(2);
    expect(goto.mock.calls[1][0]).toBe('https://www.google.com/finance?q=AAPL&hl=en');
    expect(close).toHaveBeenCalledWith();

    const [, handler] = route.mock.calls[0];
    const abort = jest.fn();
    const proceed = jest.fn();
    await handler({ request: () => ({ resourceType: () => 'image' }), abort });
    await handler({ request: () => ({ resourceType: () => 'document' }), continue: proceed });

    expect(abort).toHaveBeenCalledWith();
    expect(proceed).toHaveBeenCalledWith();
  });

  it('continues after failed navigation and stops on a verification page', async () => {
    goto.mockRejectedValueOnce(new Error('network'));
    goto.mockResolvedValueOnce(null);
    goto.mockResolvedValueOnce({
      status: () => 200,
      headers: () => ({}),
      ok: () => true,
      url: () => `${base}AAPL:NASDAQ`,
      text: async () => '<main>Missing quote</main>',
    });
    goto.mockResolvedValueOnce({
      status: () => 200,
      headers: () => ({}),
      ok: () => true,
      text: async () => '<title>Verifying...</title>',
    });

    const blocked = await fetchGoogleValues([aapl, unknown, aapl, unknown, aapl], AbortSignal.timeout(15_000));

    expect(blocked).toStrictEqual({ ...empty, pause: { candidates: [unknown, aapl], stoppedAt: expect.any(Number) } });
    expect(goto).toHaveBeenCalledTimes(4);
    await expect(fetchGoogleValues([], AbortSignal.timeout(15_000))).resolves.toStrictEqual(empty);
    await expect(fetchGoogleValues([aapl], AbortSignal.abort())).resolves.toStrictEqual(empty);
  });

  it.each([
    [503, '1200', +now + 1_200_000],
    [429, 'Sun, 13 Dec 2026 20:30:00 GMT', +now + 1_800_000],
  ])('resumes after Retry-After from HTTP %s', async (status, header, retryAfter) => {
    jest.spyOn(Date, 'now').mockReturnValue(+now);
    goto.mockResolvedValueOnce({ status: () => status, headers: () => ({ 'retry-after': header }) });

    await expect(fetchGoogleValues([aapl], AbortSignal.timeout(15_000))).resolves.toStrictEqual({
      ...empty, pause: { candidates: [aapl], stoppedAt: +now, retryAfter },
    });
  });

  it('stops without a continuation on an access denial without Retry-After', async () => {
    goto.mockResolvedValueOnce({ status: () => 403, headers: () => ({}) });

    await expect(fetchGoogleValues([aapl, unknown], AbortSignal.timeout(15_000))).resolves.toStrictEqual(empty);
    expect(goto).toHaveBeenCalledTimes(1);
  });

  it('stops between lookups when the deadline is reached', async () => {
    const controller = new AbortController();
    goto.mockImplementationOnce(async () => {
      controller.abort();
      return { status: () => 404, headers: () => ({}), ok: () => false };
    });

    await expect(fetchGoogleValues([aapl, unknown], controller.signal)).resolves.toStrictEqual(empty);
  });

  it('checks the deadline again after pacing', async () => {
    const controller = new AbortController();
    const { setTimeout } = await import('node:timers/promises');
    jest.mocked(setTimeout).mockImplementationOnce(async <T = void>(_time?: number, value?: T) => {
      controller.abort();
      return value as T;
    });

    await expect(fetchGoogleValues([aapl], controller.signal)).resolves.toStrictEqual(empty);
  });
});
