import {
  beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import type { MarketValue } from '../usMarketValue/templateData';
import type { WikiPage } from '../types';

jest.unstable_mockModule('../API/googleFinanceApi', () => ({
  getTickerFromWikiPage: jest.fn((page: WikiPage) => page.title),
}));
jest.unstable_mockModule('../usMarketValue/sources', () => ({ default: jest.fn() }));
jest.unstable_mockModule('../wiki/WikiApi', () => ({ default: jest.fn() }));
jest.unstable_mockModule('../wiki/SharedWikiApiFunctions', () => ({ getGoogleFinanceLinks: jest.fn() }));
jest.unstable_mockModule('../wiki/WikidataSparql', () => ({ companiesWithTicker: jest.fn() }));
jest.unstable_mockModule('../decorators/botLoggerDecorator', () => ({ default: jest.fn((fn) => fn) }));

const { getTickerFromWikiPage } = await import('../API/googleFinanceApi');
const { default: collectMarketValues } = await import('../usMarketValue/sources');
const { getGoogleFinanceLinks } = await import('../wiki/SharedWikiApiFunctions');
const { companiesWithTicker } = await import('../wiki/WikidataSparql');
const { default: WikiApi } = await import('../wiki/WikiApi');
const { default: usMarketValueBot, checkWikidata } = await import('../usMarketValue/index');
const { getTemplateKeyValueData, findTemplate } = await import('../wiki/newTemplateParser');

const template = 'תבנית:שווי שוק חברה בורסאית (ארצות הברית)/נתונים';
const value: MarketValue = {
  marketCap: '1 [[מיליארד]]', currency: 'USD', day: '2026-09-22', close: 30,
};
const apple = { title: 'AAPL' } as WikiPage;
const microsoft = { title: 'MSFT' } as WikiPage;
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
    jest.mocked(collectMarketValues).mockResolvedValue(new Map([['AAPL', value], ['MSFT', value]]));
    jest.mocked(companiesWithTicker).mockResolvedValue([]);
    jest.mocked(getTickerFromWikiPage).mockImplementation((page) => page.title);
    jest.spyOn(console, 'log').mockImplementation(() => {});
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
        'AAPL/close': '30 [[דולר אמריקאי|דולר]]',
        'AAPL/close-date': '22 בספטמבר 2026',
        'AAPL/date': '22 בספטמבר 2026',
        MSFT: '1 [[מיליארד]] [[דולר אמריקאי|דולר]]',
        'MSFT/close': '30 [[דולר אמריקאי|דולר]]',
        'MSFT/close-date': '22 בספטמבר 2026',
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
      jest.mocked(collectMarketValues).mockResolvedValue(new Map([
        ['AAPL', value], ['MSFT', value], ['META', value],
      ]));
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

      jest.mocked(collectMarketValues).mockResolvedValue(new Map());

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
