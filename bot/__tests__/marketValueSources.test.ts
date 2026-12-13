import {
  beforeEach, describe, expect, it, jest,
} from '@jest/globals';

jest.unstable_mockModule('../usMarketValue/googleFallback', () => ({ default: jest.fn() }));
jest.unstable_mockModule('../usMarketValue/stocksScores', () => ({
  fetchBulk: jest.fn(),
  fetchClosingQuote: jest.fn(),
  StocksScoresRateLimitError: class extends Error {},
}));
jest.unstable_mockModule('../usMarketValue/listings', () => ({
  fetchDirectories: jest.fn(),
  companyListing: jest.fn((id, currency) => ({ id, symbol: id, isUs: currency !== 'EUR' })),
}));
const { default: fetchGoogleValues } = await import('../usMarketValue/googleFallback');
const { companyListing, fetchDirectories } = await import('../usMarketValue/listings');
const { fetchBulk, fetchClosingQuote, StocksScoresRateLimitError } = await import('../usMarketValue/stocksScores');
const { default: collectMarketValues } = await import('../usMarketValue/sources');

const value = {
  marketCap: '1 [[מיליארד]]', currency: 'USD' as const, day: '2026-12-11', close: 100,
};
const directory = new Map([['AAPL', 'NASDAQ']]);

describe('uS market value source orchestration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(fetchDirectories).mockResolvedValue(directory);
    jest.mocked(fetchBulk).mockResolvedValue(new Map());
    jest.mocked(fetchClosingQuote).mockResolvedValue(undefined);
    jest.mocked(fetchGoogleValues).mockResolvedValue(new Map());
  });

  it('uses Google only for gaps and does not switch a foreign listing to USD', async () => {
    jest.mocked(fetchClosingQuote).mockResolvedValueOnce(value);
    jest.mocked(fetchGoogleValues).mockResolvedValue(new Map([['SAP', value]]));

    await expect(collectMarketValues(['AAPL', 'SAP', 'MSFT'], { SAP: 'value [[אירו]]' }))
      .resolves.toStrictEqual(new Map([['AAPL', value], ['SAP', value]]));
    expect(companyListing).toHaveBeenCalledWith('SAP', 'EUR', directory);
    expect(fetchClosingQuote).toHaveBeenCalledTimes(2);
    expect(fetchGoogleValues).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'SAP', symbol: 'SAP', isUs: false }),
      expect.objectContaining({ id: 'MSFT', symbol: 'MSFT', isUs: true }),
    ], expect.any(AbortSignal));
  });

  it('keeps operating if the feed, exchange directory or browser fails', async () => {
    jest.mocked(fetchBulk).mockRejectedValue(new Error('no bulk'));
    jest.mocked(fetchDirectories).mockRejectedValue(new Error('no directory'));
    jest.mocked(fetchGoogleValues).mockRejectedValue(new Error('no browser'));

    await expect(collectMarketValues(['AAPL'], {})).resolves.toStrictEqual(new Map());
    expect(fetchClosingQuote).not.toHaveBeenCalled();
  });

  it('continues to the fallback after individual provider errors or rate limits', async () => {
    jest.mocked(fetchClosingQuote).mockRejectedValueOnce(new StocksScoresRateLimitError('rate limited'))
      .mockRejectedValueOnce(new Error('other failure'));
    const tickers = Array.from({ length: 8 }, (_, i) => `Q${i}`);

    await expect(collectMarketValues(tickers, {})).resolves.toStrictEqual(new Map());
    expect(fetchClosingQuote).toHaveBeenCalledTimes(5);
    expect(jest.mocked(fetchGoogleValues).mock.calls[0][0]).toHaveLength(tickers.length);
  });
});
