import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import { companyListing } from '../usMarketValue/listings';

const request = jest.fn<typeof fetch>();

jest.unstable_mockModule('node:timers/promises', () => ({ setTimeout: jest.fn(async () => undefined) }));
const { default: fetchGoogleValues, readGoogleQuote } = await import('../usMarketValue/googleFallback');
const aapl = companyListing('NASDAQ:AAPL', 'USD', new Map());
const unknown = companyListing('AAPL', 'USD', new Map());
const base = 'https://www.google.com/finance/quote/';
const now = new Date('2026-12-13T20:00:00Z');
const day = 'Dec 11, 4:00:01 PM GMT-5';
const html = (quote = `Closed: ${day} · USD`, price = '$338.65', amount = '5.08T') => (
  `<main><div><span class="N6SYTe">${price}</span><div class="jZZ2de">${quote}</div></div>
  <div><div>Mkt. cap</div><div>${amount}</div></div></main>`
);
const reply = (
  status = 200,
  body = '',
  url = `${base}AAPL:NASDAQ`,
  headers: Record<string, string> = {},
) => {
  const response = new Response(body, { status, headers });
  Object.defineProperty(response, 'url', { value: url });
  return response;
};
const found = reply(200, html());
const empty = { values: new Map() };

describe('google Finance fallback', () => {
  beforeEach(() => {
    request.mockReset();
    jest.clearAllMocks();
    jest.spyOn(globalThis, 'fetch').mockImplementation(request);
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

  it('keeps prior successful values when an HTTP run hits a rate limit', async () => {
    request.mockResolvedValueOnce(found).mockResolvedValueOnce(reply(429));
    const result = await fetchGoogleValues([aapl, unknown, aapl], AbortSignal.timeout(15_000));

    expect([...result.values]).toStrictEqual([[aapl.id, expect.objectContaining({ marketCap: '5.08 [[טריליון]]' })]]);
    expect(result.pause).toStrictEqual({
      candidates: [unknown, aapl], stoppedAt: expect.any(Number), retryAfter: undefined,
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenNthCalledWith(1, `${base}AAPL:NASDAQ?hl=en`, expect.objectContaining({
      signal: expect.any(AbortSignal),
    }));
    expect(request.mock.calls[1][0]).toBe('https://www.google.com/finance?q=AAPL&hl=en');
  });

  it('continues after failed HTTP requests and stops without retries on a verification page', async () => {
    request.mockRejectedValueOnce(new Error('network'));
    request.mockResolvedValueOnce(reply(404));
    request.mockResolvedValueOnce(reply(200, '<main>Missing quote</main>'));
    request.mockResolvedValueOnce(reply(200, '<title>Verifying...</title>'));

    const blocked = await fetchGoogleValues([aapl, unknown, aapl, unknown, aapl], AbortSignal.timeout(15_000));

    expect(blocked).toStrictEqual(empty);
    expect(request).toHaveBeenCalledTimes(4);
    await expect(fetchGoogleValues([], AbortSignal.timeout(15_000))).resolves.toStrictEqual(empty);
    await expect(fetchGoogleValues([aapl], AbortSignal.abort())).resolves.toStrictEqual(empty);
  });

  it('stops without a continuation when redirected to the verification endpoint', async () => {
    request.mockResolvedValueOnce(reply(429, '', 'https://www.google.com/sorry/index'));

    await expect(fetchGoogleValues([aapl, unknown], AbortSignal.timeout(15_000))).resolves.toStrictEqual(empty);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    [503, '1200', +now + 1_200_000],
    [429, 'Sun, 13 Dec 2026 20:30:00 GMT', +now + 1_800_000],
  ])('resumes after Retry-After from HTTP %s', async (status, header, retryAfter) => {
    jest.spyOn(Date, 'now').mockReturnValue(+now);
    request.mockResolvedValueOnce(reply(status, '', undefined, { 'retry-after': header }));

    await expect(fetchGoogleValues([aapl], AbortSignal.timeout(15_000))).resolves.toStrictEqual({
      ...empty, pause: { candidates: [aapl], stoppedAt: +now, retryAfter },
    });
  });

  it('stops without a continuation on an access denial without Retry-After', async () => {
    request.mockResolvedValueOnce(reply(403));

    await expect(fetchGoogleValues([aapl, unknown], AbortSignal.timeout(15_000))).resolves.toStrictEqual(empty);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('stops between lookups when the deadline is reached', async () => {
    const controller = new AbortController();
    request.mockImplementationOnce(async () => {
      controller.abort();
      return reply(404);
    });

    await expect(fetchGoogleValues([aapl, unknown], controller.signal)).resolves.toStrictEqual(empty);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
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
