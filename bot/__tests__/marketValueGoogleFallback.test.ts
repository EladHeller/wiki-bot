import {
  describe, expect, it, jest,
} from '@jest/globals';
import { companyListing } from '../usMarketValue/listings';

const goto = jest.fn<(...args: any[]) => Promise<any>>();
const title = jest.fn<() => Promise<string>>().mockResolvedValue('Apple');
const url = jest.fn<() => string>();
const content = jest.fn<() => Promise<string>>();
const close = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
const route = jest.fn<(...args: any[]) => Promise<void>>().mockResolvedValue(undefined);

jest.unstable_mockModule('playwright', () => ({
  chromium: {
    launch: jest.fn(async () => ({
      close,
      newContext: async () => ({
        route,
        newPage: async () => ({
          goto, title, url, content,
        }),
      }),
    })),
  },
}));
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

describe('google Finance fallback', () => {
  it('validates exchange, takes the regular-session price and resolves local dates', () => {
    expect(readGoogleQuote(html(), `${base}AAPL:NASDAQ`, aapl, now)).toStrictEqual({
      marketCap: '5.08 [[טריליון]]', currency: 'USD', day: '2026-12-11', close: 338.65,
    });
    expect(readGoogleQuote(html(), `${base}AAPL:NASDAQ`, unknown, now)?.close).toBe(338.65);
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

  it('rejects an invalid timestamp and does not treat an intraday quote as a closing price', () => {
    const link = `${base}AAPL:NASDAQ`;

    expect(readGoogleQuote(html('Dec 14, 12:30:00 AM GMT+5:30 · USD'), link, aapl, now)?.close).toBeUndefined();
    expect(readGoogleQuote(html('Dec 12, 7:00:00 AM GMT-3:30 · USD'), link, aapl, now)?.day).toBe('2026-12-12');
    expect(readGoogleQuote(html().replace('N6SYTe', 'unknown'), link, aapl, now)?.close).toBeUndefined();
    expect(readGoogleQuote(html(`Closed: ${day} · USD`, 'unknown'), link, aapl, now)?.close).toBeUndefined();

    const january = new Date('2027-01-01T12:00:00Z');

    expect(readGoogleQuote(html(), link, aapl, january)?.day).toBe('2026-12-11');
  });

  it('keeps prior successful values when a browser run hits a rate limit', async () => {
    goto.mockResolvedValueOnce({ status: () => 200, headers: () => ({}), ok: () => true });
    goto.mockResolvedValueOnce({ status: () => 429 });
    title.mockResolvedValue('Apple');
    url.mockReturnValue(`${base}AAPL:NASDAQ`);
    content.mockResolvedValue(html());
    const result = await fetchGoogleValues([aapl, unknown, aapl], AbortSignal.timeout(15_000));

    expect(result.size).toBe(1);
    expect(result.get(aapl.id)?.close).toBe(338.65);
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
    goto.mockResolvedValueOnce({ status: () => 200, headers: () => ({}) });
    title.mockResolvedValueOnce('No quote').mockResolvedValueOnce('Verifying...');

    const blocked = await fetchGoogleValues([aapl, unknown, aapl], AbortSignal.timeout(15_000));

    expect(blocked).toStrictEqual(new Map());
    await expect(fetchGoogleValues([], AbortSignal.timeout(15_000))).resolves.toStrictEqual(new Map());
    await expect(fetchGoogleValues([aapl], AbortSignal.abort())).resolves.toStrictEqual(new Map());
  });

  it('stops between lookups when the deadline is reached', async () => {
    const controller = new AbortController();
    title.mockResolvedValue('Apple');
    goto.mockImplementationOnce(async () => {
      controller.abort();
      return { status: () => 404, headers: () => ({}), ok: () => false };
    });

    await expect(fetchGoogleValues([aapl, unknown], controller.signal)).resolves.toStrictEqual(new Map());
  });

  it('checks the deadline again after pacing', async () => {
    const controller = new AbortController();
    const { setTimeout } = await import('node:timers/promises');
    jest.mocked(setTimeout).mockImplementationOnce(async <T = void>(_time?: number, value?: T) => {
      controller.abort();
      return value as T;
    });

    await expect(fetchGoogleValues([aapl], controller.signal)).resolves.toStrictEqual(new Map());
  });
});
