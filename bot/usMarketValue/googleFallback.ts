import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { chromium } from 'playwright';
import { parseStockDocument } from '../API/googleFinanceApi';
import { logger } from '../utilities/logger';
import getChromiumLaunchOptions from '../utilities/playwright';
import { companyListing, normalizeListing, normalizeSymbol } from './listings';
import { MarketValue } from './templateData';

type Listing = ReturnType<typeof companyListing>;
export const googleOrigin = 'https://www.google.com';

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
    const match = label.match(/^(Closed: ?)?([A-Z][a-z]{2} \d{1,2}), (\d{1,2}:\d{2}:\d{2} [AP]M GMT([+-]\d{1,2})(?::(\d{2}))?) · ([A-Z]{3})$/);
    if (!match) return undefined;

    const marketCap = parseStockDocument(document, url)?.marketCap;
    if (!marketCap || marketCap.currency !== match[6]) return undefined;
    const offset = (Number(match[4]) * 60 + (match[4][0] === '-' ? -1 : 1) * Number(match[5] ?? 0))
      * 60_000;
    const localNow = new Date(+now + offset);
    let year = localNow.getUTCFullYear();
    let quoteDate = new Date(`${match[2]}, ${year} ${match[3]}`);
    if (quoteDate > now) {
      year -= 1;
      quoteDate = new Date(`${match[2]}, ${year} ${match[3]}`);
    }
    if (!Number.isFinite(+quoteDate)) return undefined;
    const day = new Date(+quoteDate + offset).toISOString().slice(0, 10);
    const regularPrice = quoteTime?.parentElement?.querySelector('.N6SYTe')?.textContent ?? '';
    const price = Number(regularPrice.match(/\d[\d,]*(?:\.\d+)?/)?.[0].replaceAll(',', ''));
    const close = (match[1] || day < localNow.toISOString().slice(0, 10)) && price > 0 ? price : undefined;
    return {
      marketCap: marketCap.number, currency: marketCap.currency, day, close,
    };
  } finally {
    window.close();
  }
}

export default async function fetchGoogleValues(candidates: Listing[], signal: AbortSignal) {
  const values = new Map<string, MarketValue>();
  if (!candidates.length || signal.aborted) return values;

  const browser = await chromium.launch(getChromiumLaunchOptions());
  try {
    const context = await browser.newContext();
    await context.route('**/*', (route) => (
      ['font', 'image', 'media'].includes(route.request().resourceType()) ? route.abort() : route.continue()
    ));
    const page = await context.newPage();
    let nextStart = 0;
    for (const candidate of candidates) {
      if (signal.aborted) break;
      await delay(Math.max(0, nextStart - Date.now()));
      if (signal.aborted) break;
      nextStart = Date.now() + 1500;
      const url = candidate.listing
        ? `${googleOrigin}/finance/quote/${encodeURIComponent(candidate.listing).replace('%3A', ':')}?hl=en`
        : `${googleOrigin}/finance?q=${encodeURIComponent(candidate.id)}&hl=en`;
      try {
        const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 16_000 });
        if (response && ([403, 429].includes(response.status()) || response.headers()['retry-after'])) {
          logger.logWarning(`Google Finance limited requests (HTTP ${response.status()})`);
          break;
        }
        if (response?.ok()) {
          const html = await response.text();
          if (/<title[^>]*>[^<]*(verifying|before you continue|unusual traffic)/i.test(html)) {
            logger.logWarning(`Google Finance returned verification for ${candidate.id}`);
            break;
          }
          const value = readGoogleQuote(html, response.url(), candidate);
          if (value) values.set(candidate.id, value);
          else logger.logWarning(`Google Finance did not return the expected quote for ${candidate.id}`);
        }
      } catch (error) {
        logger.logWarning(`Google Finance lookup failed for ${candidate.id}: ${String(error)}`);
      }
    }
    return values;
  } finally {
    await browser.close();
  }
}
