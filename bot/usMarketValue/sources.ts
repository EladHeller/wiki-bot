import { promiseSequence } from '../utilities';
import { logger } from '../utilities/logger';
import fetchGoogleValues from './googleFallback';
import { companyListing, fetchDirectories } from './listings';
import { fetchBulk, fetchClosingQuote, StocksScoresRateLimitError } from './stocksScores';
import { MarketValue, priorCurrency } from './templateData';

export default async function collectMarketValues(tickers: string[], old: Record<string, string>) {
  const deadline = AbortSignal.timeout(12 * 60_000);
  const primaryTimeout = AbortSignal.any([deadline, AbortSignal.timeout(180_000)]);
  const [bulk, directory] = await Promise.all([
    fetchBulk(primaryTimeout).catch((error) => {
      logger.logWarning(`StocksScores bulk unavailable: ${String(error)}`);
      return undefined;
    }),
    fetchDirectories(primaryTimeout).catch((error) => {
      logger.logWarning(`Nasdaq symbol directories unavailable: ${String(error)}`);
      return new Map<string, string>();
    }),
  ]);

  const candidates = tickers.map((id) => companyListing(id, priorCurrency(old[id]), directory));
  const primary = new Map<string, MarketValue>();
  let rateLimited = false;
  if (bulk) {
    await promiseSequence(5, candidates.filter(({ isUs }) => isUs).map((listing) => async () => {
      if (primaryTimeout.aborted || rateLimited) return;
      try {
        const value = await fetchClosingQuote(listing.symbol, bulk.get(listing.symbol), primaryTimeout);
        if (value) primary.set(listing.id, value);
      } catch (error) {
        if (error instanceof StocksScoresRateLimitError) rateLimited = true;
        logger.logWarning(`StocksScores quote failed for ${listing.id}: ${String(error)}`);
      }
    }));
  }

  const google = await fetchGoogleValues(candidates.filter(({ id }) => !primary.has(id)), deadline)
    .catch((error) => {
      logger.logWarning(`Google Finance browser unavailable: ${String(error)}`);
      return new Map<string, MarketValue>();
    });
  console.log(`Market values: ${primary.size} StocksScores, ${google.size} Google Finance, ${tickers.length} tickers`);
  return new Map([...primary, ...google]);
}
