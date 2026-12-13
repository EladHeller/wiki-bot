import { MarketValue } from './templateData';

const baseUrl = 'https://api.stocksscores.com/api/analysis';
const bands = [
  [1e12, 'טריליון'], [1e9, 'מיליארד'], [1e6, 'מיליון'], [1e3, '1000 (מספר)|אלף'],
] as const;

type BulkQuote = {
  symbol: string;
  createdAt: string;
  quote?: { marketCap?: number; regularMarketPrice?: number };
};

type Quote = {
  symbol?: string;
  currency?: string;
  market?: string;
  marketState?: string;
  regularMarketTime?: string;
  regularMarketPrice?: number;
  marketCap?: number;
};

export class StocksScoresRateLimitError extends Error {}

async function readJson(path: string, signal: AbortSignal) {
  const response = await fetch(`${baseUrl}/${path}`, { signal });
  if (response.status === 429 || response.headers.has('retry-after')) {
    throw new StocksScoresRateLimitError(`StocksScores HTTP ${response.status} (${path})`);
  }
  return response.ok ? response.json() : null;
}

export async function fetchBulk(signal: AbortSignal): Promise<Map<string, BulkQuote>> {
  const data = await readJson('all', AbortSignal.any([signal, AbortSignal.timeout(45_000)]));
  if (!Array.isArray(data)) throw new Error('StocksScores returned an invalid bulk response');
  return new Map(data.filter((row) => typeof row?.symbol === 'string').map((row) => [row.symbol, row]));
}

export function parseClosingQuote(symbol: string, quote: Quote | undefined, bulk?: BulkQuote): MarketValue | undefined {
  if (quote?.symbol !== symbol || quote.currency !== 'USD' || quote.market !== 'us_market'
    || !['CLOSED', 'POST', 'POSTPOST', 'PRE', 'PREPRE'].includes(quote.marketState ?? '')) return undefined;

  const timestamp = Date.parse(quote.regularMarketTime ?? '');
  const close = quote.regularMarketPrice ?? 0;
  if (!Number.isFinite(timestamp) || timestamp > Date.now() || !Number.isFinite(close) || close <= 0) return undefined;

  const useBulk = bulk?.quote?.regularMarketPrice === close
    && Date.parse(bulk.createdAt) >= timestamp && Date.parse(bulk.createdAt) <= Date.now();
  const amount = (useBulk ? bulk.quote?.marketCap : undefined) ?? quote.marketCap ?? 0;
  const band = bands.find(([scale]) => amount >= scale);
  if (!band || !Number.isFinite(amount)) return undefined;
  const [scale, name] = band;
  return {
    marketCap: `${(amount / scale).toFixed(2)} [[${name}]]`,
    currency: 'USD',
    day: new Date(timestamp).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }),
    close,
  };
}

export async function fetchClosingQuote(symbol: string, bulk: BulkQuote | undefined, signal: AbortSignal) {
  const data = await readJson(
    `scores?symbol=${encodeURIComponent(symbol)}`,
    AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  );
  return parseClosingQuote(symbol, data?.quote, bulk);
}
