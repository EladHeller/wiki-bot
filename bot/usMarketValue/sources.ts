import { promiseSequence } from '../utilities';
import { logger } from '../utilities/logger';
import fetchGoogleValues from './googleFallback';
import { companyListing, fetchDirectories } from './listings';
import {
  fetchBulk, fetchClosingQuote, fetchMarketSession, parseBulkMarketValue, StocksScoresRateLimitError,
} from './stocksScores';
import { MarketValue, priorCurrency } from './templateData';

export default async function collectMarketValues(tickers: string[], old: Record<string, string>) {
  const deadline = AbortSignal.timeout(12 * 60_000);
  const primaryTimeout = AbortSignal.any([deadline, AbortSignal.timeout(6 * 60_000)]);
  const [bulk, directory, session] = await Promise.all([
    fetchBulk(primaryTimeout).catch((error) => {
      logger.logWarning(`StocksScores bulk unavailable: ${String(error)}`);
      return undefined;
    }),
    fetchDirectories(primaryTimeout).catch((error) => {
      logger.logWarning(`Nasdaq symbol directories unavailable: ${String(error)}`);
      return new Map<string, string>();
    }),
    fetchMarketSession(primaryTimeout).catch((error) => {
      logger.logWarning(`StocksScores reference session unavailable: ${String(error)}`);
      return undefined;
    }),
  ]);

  const candidates = tickers.map((id) => companyListing(id, priorCurrency(old[id]), directory));
  const usListings = candidates.filter(({ isUs }) => isUs);
  const primary = new Map<string, MarketValue>();
  usListings.forEach(({ id, symbol }) => {
    const value = parseBulkMarketValue(bulk?.get(symbol), session);
    if (value) primary.set(id, value);
  });
  const feedCount = primary.size;
  const unpriced = usListings.filter(({ id }) => !primary.has(id));
  const needsClose = usListings.filter(({ id }) => primary.has(id));

  let rateLimited = false;
  async function fetchQuotes(listings: typeof candidates, signal: AbortSignal) {
    if (!bulk) return;
    await promiseSequence(8, listings.map((listing) => async () => {
      if (signal.aborted || rateLimited) return;
      try {
        const value = await fetchClosingQuote(listing.symbol, bulk.get(listing.symbol), signal);
        if (value) primary.set(listing.id, value);
      } catch (error) {
        if (error instanceof StocksScoresRateLimitError) rateLimited = true;
        logger.logWarning(`StocksScores quote failed for ${listing.id}: ${String(error)}`);
      }
    }));
  }

  const [google] = await Promise.all([
    fetchQuotes(unpriced, AbortSignal.any([primaryTimeout, AbortSignal.timeout(65_000)]))
      .then(() => fetchGoogleValues(candidates.filter(({ id }) => !primary.has(id)), deadline))
      .catch((error) => {
        logger.logWarning(`Google Finance browser unavailable: ${String(error)}`);
        return new Map<string, MarketValue>();
      }),
    fetchQuotes(needsClose, primaryTimeout),
  ]);
  console.log(`Market values: ${primary.size} StocksScores (${feedCount} bulk), ${google.size} Google Finance, ${tickers.length} tickers`);
  return new Map([...primary, ...google]);
}
