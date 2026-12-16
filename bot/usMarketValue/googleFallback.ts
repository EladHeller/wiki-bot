import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { chromium } from 'playwright';
import { parseStockDocument } from '../API/googleFinanceApi';
import { logger } from '../utilities/logger';
import getChromiumLaunchOptions from '../utilities/playwright';
import { companyListing, normalizeListing, normalizeSymbol } from './listings';
import { formatMarketCap, MarketValue } from './templateData';

type Listing = Pick<ReturnType<typeof companyListing>, 'id' | 'ticker' | 'listing'>;

export type GooglePause = {
  candidates: Listing[];
  stoppedAt: number;
  retryAfter?: number;
};

export type GoogleResult = {
  values: Map<string, MarketValue>;
  pause?: GooglePause;
};

export const googleOrigin = 'https://www.google.com';

function readHsbcQuoteData(script: HTMLScriptElement) {
  const payload = script.textContent.match(/^AF_initDataCallback\(\{.*?data:(\[[\s\S]*\]), sideChannel: \{\}\}\);$/);
  if (!payload) return undefined;

  try {
    const quote: unknown = JSON.parse(payload[1])?.[0]?.[0];
    // The quote data carries the price currency and market-cap currency in separate fields.
    if (!Array.isArray(quote) || quote[12] !== 'GBX' || quote[13] !== 'HSBA:LON' || quote[27] !== 'GBP') return undefined;
    return typeof quote[16] === 'number' ? formatMarketCap(quote[16]) : undefined;
  } catch {
    return undefined;
  }
}

function readHsbcMarketCap(document: Document) {
  for (const script of document.querySelectorAll<HTMLScriptElement>('script[class^="ds:"]')) {
    const number = readHsbcQuoteData(script);
    if (number) return { number, currency: 'GBP' as const };
  }
  return undefined;
}

export function readGoogleQuote(
  html: string,
  url: string,
  listing: Listing,
  now = new Date(),
): MarketValue | undefined {
  const { origin, pathname } = new URL(url);
  const captured = pathname.match(/^\/finance\/quote\/([^/]+)$/);
  if (origin !== googleOrigin || !captured) return undefined;
  const actual = decodeURIComponent(captured[1]);
  const [actualTicker, actualExchange] = actual.split(':');
  if (!actualExchange || (listing.listing
    ? normalizeListing(actual) !== normalizeListing(listing.listing)
    : normalizeSymbol(actualTicker) !== normalizeSymbol(listing.ticker))) return undefined;

  const { window } = new JSDOM(html.replace(/<style[^>]*>[^<]*<\/style>/g, ''));
  try {
    const { document } = window;
    const quoteTime = document.querySelector('main .jZZ2de');
    const label = quoteTime?.textContent?.trim().replace(/\s+/g, ' ') ?? '';
    // eslint-disable-next-line max-len
    const match = label.match(/^(?:Closed: ?)?([A-Z][a-z]{2} \d{1,2}), (\d{1,2}:\d{2}:\d{2} [AP]M (?:UTC|GMT(?:([+-]\d{1,2})(?::(\d{2}))?)?)) · ([A-Z]{3})$/);
    if (!match) return undefined;

    const [, monthDay, time, hours = '+0', minutes = '0', quoteCurrency] = match;
    const hsbcInPence = actual === 'HSBA:LON' && quoteCurrency === 'GBX';
    const marketCap = hsbcInPence ? readHsbcMarketCap(document) : parseStockDocument(document, url)?.marketCap;
    if (!marketCap || marketCap.currency !== (hsbcInPence ? 'GBP' : quoteCurrency)) return undefined;
    const offset = (Number(hours) * 60 + (hours[0] === '-' ? -1 : 1) * Number(minutes)) * 60_000;
    const localNow = new Date(+now + offset);
    let year = localNow.getUTCFullYear();
    let quoteDate = new Date(`${monthDay}, ${year} ${time}`);
    if (quoteDate > now) {
      year -= 1;
      quoteDate = new Date(`${monthDay}, ${year} ${time}`);
    }
    if (!Number.isFinite(+quoteDate)) return undefined;
    const day = new Date(+quoteDate + offset).toISOString().slice(0, 10);
    return { marketCap: marketCap.number, currency: marketCap.currency, day };
  } finally {
    window.close();
  }
}

function retryAfterTime(header: string, now: number) {
  const time = /^\d+$/.test(header) ? now + Number(header) * 1_000 : Date.parse(header);
  return Number.isFinite(+new Date(time)) ? time : undefined;
}

export default async function fetchGoogleValues(candidates: Listing[], signal: AbortSignal): Promise<GoogleResult> {
  const values = new Map<string, MarketValue>();
  if (!candidates.length || signal.aborted) return { values };

  const browser = await chromium.launch(getChromiumLaunchOptions());
  try {
    const context = await browser.newContext();
    await context.route('**/*', (route) => (
      ['font', 'image', 'media'].includes(route.request().resourceType()) ? route.abort() : route.continue()
    ));
    const page = await context.newPage();
    let nextStart = 0;
    for (const [index, candidate] of candidates.entries()) {
      if (signal.aborted) break;
      await delay(Math.max(0, nextStart - Date.now()));
      if (signal.aborted) break;
      nextStart = Date.now() + 1500;
      const url = candidate.listing
        ? `${googleOrigin}/finance/quote/${encodeURIComponent(candidate.listing).replace('%3A', ':')}?hl=en`
        : `${googleOrigin}/finance?q=${encodeURIComponent(candidate.id)}&hl=en`;
      try {
        const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 16_000 });
        const status = response?.status();
        const retryAfter = response?.headers()['retry-after'];
        if (status === 429 || retryAfter) {
          logger.logWarning(`Google Finance limited requests (HTTP ${status})`);
          const stoppedAt = Date.now();
          return {
            values,
            pause: {
              candidates: candidates.slice(index), stoppedAt, retryAfter: retryAfterTime(retryAfter ?? '', stoppedAt),
            },
          };
        }
        if (status === 403) {
          logger.logWarning(`Google Finance denied access (HTTP ${status}); skipped ${candidates.length - index} tickers`);
          break;
        }
        if (response?.ok()) {
          const html = await response.text();
          if (/<title[^>]*>[^<]*(verifying|before you continue|unusual traffic)/i.test(html)) {
            logger.logWarning(`Google Finance returned verification for ${candidate.id}`);
            return { values, pause: { candidates: candidates.slice(index), stoppedAt: Date.now() } };
          }
          const value = readGoogleQuote(html, response.url(), candidate);
          if (value) values.set(candidate.id, value);
          else logger.logWarning(`Google Finance did not return the expected quote for ${candidate.id}`);
        }
      } catch (error) {
        logger.logWarning(`Google Finance lookup failed for ${candidate.id}: ${String(error)}`);
      }
    }
    return { values };
  } finally {
    await browser.close();
  }
}
