import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import type { MarketValue } from '../usMarketValue/templateData';
import type { GoogleRetry } from '../usMarketValue/googleRetry';
import type { WikiPage } from '../types';
import { withRun } from '../runHistory/identity';
import { logger } from '../utilities/logger';

jest.unstable_mockModule('../API/googleFinanceApi', () => ({
  getTickerFromWikiPage: jest.fn((page: WikiPage) => page.title),
}));
jest.unstable_mockModule('../usMarketValue/sources', () => ({ default: jest.fn() }));
jest.unstable_mockModule('../usMarketValue/googleFallback', () => ({ default: jest.fn() }));
jest.unstable_mockModule('../usMarketValue/googleRetry', () => ({ default: jest.fn() }));
jest.unstable_mockModule('../wiki/WikiApi', () => ({ default: jest.fn() }));
jest.unstable_mockModule('../wiki/SharedWikiApiFunctions', () => ({ getGoogleFinanceLinks: jest.fn() }));
jest.unstable_mockModule('../wiki/WikidataSparql', () => ({ companiesWithTicker: jest.fn() }));
jest.unstable_mockModule('../decorators/botLoggerDecorator', () => ({ default: jest.fn((fn) => fn) }));

const { getTickerFromWikiPage } = await import('../API/googleFinanceApi');
const { default: collectMarketValues } = await import('../usMarketValue/sources');
const { default: fetchGoogleValues } = await import('../usMarketValue/googleFallback');
const { default: scheduleGoogleRetry } = await import('../usMarketValue/googleRetry');
const { getGoogleFinanceLinks } = await import('../wiki/SharedWikiApiFunctions');
const { companiesWithTicker } = await import('../wiki/WikidataSparql');
const { default: WikiApi } = await import('../wiki/WikiApi');
const { default: usMarketValueBot, checkWikidata } = await import('../usMarketValue/index');
const { getTemplateKeyValueData, findTemplate } = await import('../wiki/newTemplateParser');

const template = 'תבנית:שווי שוק חברה בורסאית (ארצות הברית)/נתונים';
const value: MarketValue = {
  marketCap: '1 [[מיליארד]]', currency: 'USD', day: '2026-09-22',
};
const apple = { title: 'AAPL' } as WikiPage;
const microsoft = { title: 'MSFT' } as WikiPage;
const context = { invokedFunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:US-stocks-browser-function' };
const pause = { candidates: [{ id: 'MSFT', ticker: 'MSFT', listing: 'MSFT:NASDAQ' }], stoppedAt: 500 };
const retry: GoogleRetry = {
  kind: 'google-finance-retry',
  parentRunId: 'first-run',
  runId: 'retry-run',
  attempt: 1,
  firstStoppedAt: 100,
  candidates: [{ id: 'AAPL', ticker: 'AAPL', listing: 'AAPL:NASDAQ' }, ...pause.candidates],
};
let api: any;

describe('usMarketValue', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    api = {
      login: jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue(undefined),
      articleContent: jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue({
        content: 'before {{#switch: {{{ID}}}| AAPL = old | MSFT = old | timestamp = old | #default = }} after',
        revid: 123,
      }),
      edit: jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue({ edit: { result: 'Success' } }),
      purge: jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue(undefined),
      info: jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue([{ lastrevid: 456 }]),
    };
    jest.mocked(WikiApi).mockReturnValue(api);
    jest.mocked(getGoogleFinanceLinks).mockResolvedValue({ a: apple, m: microsoft });
    jest.mocked(collectMarketValues).mockResolvedValue({ values: new Map([['AAPL', value], ['MSFT', value]]) });
    jest.mocked(scheduleGoogleRetry).mockResolvedValue({ runId: 'next-run', time: '2026-12-16T06:55:00.000Z' });
    jest.mocked(companiesWithTicker).mockResolvedValue([]);
    jest.mocked(getTickerFromWikiPage).mockImplementation((page) => page.title);
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('market cap template updates', () => {
    it('writes the closing price and per-stock dates with conflict protection', async () => {
      jest.mocked(getGoogleFinanceLinks).mockResolvedValue({ m: microsoft, a: apple, duplicate: apple });
      await usMarketValueBot();

      expect(collectMarketValues).toHaveBeenCalledWith(['MSFT', 'AAPL'], expect.objectContaining({ AAPL: 'old' }));
      expect(api.edit).toHaveBeenCalledWith(template, 'עדכון', expect.any(String), 123);

      const content = api.edit.mock.calls[0][2];

      expect(content).toMatch(/^before .* after$/s);
      expect(getTemplateKeyValueData(findTemplate(content, '#switch: {{{ID}}}', template))).toStrictEqual({
        AAPL: '1 [[מיליארד]] [[דולר אמריקאי|דולר]]',
        'AAPL/date': '22 בספטמבר 2026',
        MSFT: '1 [[מיליארד]] [[דולר אמריקאי|דולר]]',
        'MSFT/date': '22 בספטמבר 2026',
        timestamp: '22 בספטמבר 2026',
        '#default': '',
      });
      expect(api.purge).toHaveBeenCalledWith(['תבנית:שווי שוק חברה בורסאית (ארצות הברית)']);
    });

    it('keeps previous records when lookup fails or offers a stale or mismatched value', async () => {
      api.articleContent.mockResolvedValue({
        content: `{{#switch: {{{ID}}}
|AAPL=old
|MSFT=old [[אירו]]
|META=old
|META/date=23 בספטמבר 2026
|GOOG=old
|timestamp=21 בספטמבר 2026
|#default=
}}`,
        revid: 123,
      });
      jest.mocked(collectMarketValues).mockResolvedValue({
        values: new Map([['AAPL', value], ['MSFT', value], ['META', value]]),
      });
      await usMarketValueBot();
      const content = api.edit.mock.calls[0][2];

      expect(getTemplateKeyValueData(findTemplate(content, '#switch: {{{ID}}}', template))).toMatchObject({
        GOOG: 'old', MSFT: 'old [[אירו]]', META: 'old', timestamp: '21 בספטמבר 2026',
      });
    });

    it('aborts on empty input or zero usable updates', async () => {
      jest.mocked(getTickerFromWikiPage).mockReturnValueOnce(undefined);
      jest.mocked(getGoogleFinanceLinks).mockResolvedValueOnce({ a: apple });

      await expect(usMarketValueBot()).rejects.toThrow('No valid market-cap tickers');
      expect(api.articleContent).not.toHaveBeenCalled();

      jest.mocked(collectMarketValues).mockResolvedValue({ values: new Map() });

      await expect(usMarketValueBot()).rejects.toThrow('No valid market caps');
      expect(api.edit).not.toHaveBeenCalled();
    });

    it('rejects missing template content or revision', async () => {
      api.articleContent.mockResolvedValueOnce({ revid: 123 }).mockResolvedValueOnce({ content: 'text' });

      await expect(usMarketValueBot()).rejects.toThrow('Failed to read market-cap template');
      await expect(usMarketValueBot()).rejects.toThrow('Failed to read market-cap template');
      expect(api.edit).not.toHaveBeenCalled();
    });

    it('reports edit errors and skips writes when data is unchanged', async () => {
      api.edit.mockResolvedValueOnce({ error: { code: 'editconflict' } });

      await expect(usMarketValueBot()).rejects.toThrow('editconflict');
      expect(api.purge).not.toHaveBeenCalled();

      api.articleContent.mockResolvedValue({ content: api.edit.mock.calls[0][2], revid: 124 });
      await usMarketValueBot();

      expect(api.edit).toHaveBeenCalledTimes(1);
    });
  });

  describe('google Finance retries', () => {
    it('publishes the normal updates and schedules a retry for the interrupted part', async () => {
      jest.mocked(collectMarketValues).mockResolvedValue({ values: new Map([['AAPL', value]]), pause });

      await withRun('first-run', () => usMarketValueBot(undefined, context));

      expect(api.edit).toHaveBeenCalledTimes(1);
      expect(scheduleGoogleRetry).toHaveBeenCalledWith('first-run', 1, 500, pause, context.invokedFunctionArn);
    });

    it('schedules the retry even when the normal run has no values to publish', async () => {
      jest.mocked(collectMarketValues).mockResolvedValue({ values: new Map(), pause });

      await withRun('first-run', () => usMarketValueBot(undefined, context));

      expect(api.edit).not.toHaveBeenCalled();
      expect(scheduleGoogleRetry).toHaveBeenCalledWith('first-run', 1, 500, pause, context.invokedFunctionArn);
    });

    it('logs an unsuccessful schedule request with the pending symbols', async () => {
      const errorLog = jest.spyOn(logger, 'logError');
      jest.mocked(collectMarketValues).mockResolvedValue({ values: new Map(), pause });
      jest.mocked(scheduleGoogleRetry).mockRejectedValueOnce(new Error('scheduler unavailable'));

      await withRun('first-run', () => usMarketValueBot(undefined, context));

      expect(errorLog).toHaveBeenCalledWith(expect.stringMatching(/scheduler unavailable.*MSFT/));
    });

    it('logs the interrupted symbols for a local run and for an invocation without a run id', async () => {
      const warning = jest.spyOn(logger, 'logWarning');
      jest.mocked(collectMarketValues).mockResolvedValue({ values: new Map(), pause });

      await usMarketValueBot(undefined, context);
      await withRun('first-run', () => usMarketValueBot());

      expect(warning).toHaveBeenCalledTimes(2);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('1 tickers pending: MSFT'));
      expect(scheduleGoogleRetry).not.toHaveBeenCalled();
    });

    it('only looks up the pending listings and passes the new remainder to the last retry', async () => {
      const info = jest.spyOn(logger, 'logInfo');
      jest.replaceProperty(process, 'env', { ...process.env, RUN_HISTORY_TOOL_NAME: 'sapper-bot-runs' });
      jest.mocked(fetchGoogleValues).mockResolvedValue({ values: new Map([['AAPL', value]]), pause });

      await usMarketValueBot(retry, context);

      expect([getGoogleFinanceLinks, collectMarketValues].map((fn) => jest.mocked(fn).mock.calls.length))
        .toStrictEqual([0, 0]);
      expect(fetchGoogleValues).toHaveBeenCalledWith(retry.candidates, expect.any(AbortSignal));
      expect(api.edit).toHaveBeenCalledWith(template, 'עדכון', expect.stringContaining('|MSFT=old'), 123);
      expect(info.mock.calls.flat()).toStrictEqual([
        expect.stringContaining('/run/first-run|'),
        'Google Finance tickers without a quote (1): MSFT',
        expect.stringContaining('/run/next-run|'),
      ]);
      expect(scheduleGoogleRetry).toHaveBeenCalledWith('first-run', 2, 100, pause, context.invokedFunctionArn);
    });

    it('rebases a conflicting edit without repeating the Google lookups', async () => {
      jest.mocked(fetchGoogleValues).mockResolvedValue({ values: new Map([['AAPL', value], ['MSFT', value]]) });
      api.edit.mockResolvedValueOnce({ error: { code: 'editconflict' } });
      api.articleContent.mockResolvedValue({ content: '{{#switch: {{{ID}}}| GOOG = saved by another run}}', revid: 124 })
        .mockResolvedValueOnce({ content: '{{#switch: {{{ID}}}| GOOG = old}}', revid: 123 });

      await usMarketValueBot(retry, context);

      expect(fetchGoogleValues).toHaveBeenCalledTimes(1);
      expect(api.edit).toHaveBeenLastCalledWith(template, 'עדכון', expect.stringContaining('saved by another run'), 124);
      expect(api.purge).toHaveBeenCalledTimes(1);
      expect(scheduleGoogleRetry).not.toHaveBeenCalled();
    });

    it('preserves the data and ends after the second retry is blocked', async () => {
      jest.mocked(fetchGoogleValues).mockResolvedValue({ values: new Map(), pause });

      await usMarketValueBot({ ...retry, attempt: 2, candidates: pause.candidates }, context);

      expect(api.articleContent).not.toHaveBeenCalled();
      expect(api.edit).not.toHaveBeenCalled();
      expect(scheduleGoogleRetry).not.toHaveBeenCalled();
    });
  });

  describe('wikidata ticker report', () => {
    it('combines multiple Wikidata listings and template-only companies', async () => {
      jest.mocked(companiesWithTicker).mockResolvedValue([
        {
          exchangeShortName: 'NASDAQ', articleName: 'AAPL', ticker: 'AAPL', exchangeLabel: 'NASDAQ', companyId: 'Q1',
        },
        {
          exchangeShortName: 'FRA', articleName: 'AAPL', ticker: 'APC', exchangeLabel: 'Frankfurt', companyId: 'Q1',
        },
        {
          exchangeShortName: 'NYSE', articleName: 'Only Wikidata', ticker: 'WD', exchangeLabel: 'NYSE', companyId: 'Q2',
        },
      ]);
      jest.mocked(getTickerFromWikiPage).mockImplementation((page) => page.title);
      await checkWikidata();

      expect(api.edit).toHaveBeenCalledWith('user:Test-bot/מניות ארצות הברית', 'עדכון', expect.any(String), 456);

      const content = api.edit.mock.calls[0][2];

      expect(content).toContain('NASDAQ:AAPL{{ש}}Frankfurt:APC');
      expect(content).toContain('[[:d:Q1|Q1]]');
      expect(content).toContain('[[MSFT]]');
      expect(content).toContain('[[Only Wikidata]]');
    });

    it('ignores pages without tickers and reports a missing revision', async () => {
      jest.mocked(getTickerFromWikiPage).mockReturnValue(undefined);
      api.info.mockResolvedValue([{}]);

      await expect(checkWikidata()).rejects.toThrow('Failed to get revid');
      expect(api.edit).not.toHaveBeenCalled();
    });
  });
});
