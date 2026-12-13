import {
  afterEach, describe, expect, it, jest,
} from '@jest/globals';
import {
  migrateArticle, migrateUsMarketValues, migrateWrapper,
} from '../usMarketValue/migration';
import {
  dataTitle, migrateMarketValueData, readData, templateName, templateTitle, updateMarketValueData,
} from '../usMarketValue/templateData';
import { WikiPage } from '../types';

const ticker = (id: string) => `{{${templateName}|ID=${id}}}`;
const date = (id: string) => `{{${templateName}|ID=${id}|field=date}}`;
const oldData = '{{#switch: {{{ID}}}|PANDORA=old|BRK.A=old|NYSE:CAT=old|timestamp=4 בדצמבר 2026|#default=}}';
const oldWrapper = `<noinclude>הנתונים נלקחים מאתר [[גוגל פיננסים]].</noinclude><includeonly>{{${dataTitle}|ID={{{ID}}}}}</includeonly>`;
const oldArticle = `{{חברה מסחרית|שווי=${ticker('CAT')}|תאריך שווי שוק=${ticker('timestamp')}}}`;
const newArticle = `{{חברה מסחרית|שווי=${ticker('NYSE:CAT')}|תאריך שווי שוק=${date('NYSE:CAT')}}}`;

function page(title: string, content: string) {
  return { title, revisions: [{ revid: 4, slots: { main: { '*': content } } }] } as WikiPage;
}

function migrationApi() {
  return {
    articleContent: jest.fn(async (name: string) => new Map([
      [dataTitle, { content: oldData, revid: 1 }],
      [templateTitle, { content: oldWrapper, revid: 2 }],
    ]).get(name)),
    async* getArticlesWithTemplate() {
      yield [page('Article', oldArticle), { title: 'Missing' } as WikiPage];
    },
    edit: jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue({ edit: { result: 'Success' } }),
  };
}

describe('uS market value migration', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('seeds the historic date and aliases while retaining every original data item', () => {
    const content = migrateMarketValueData(`before ${oldData} after`);

    expect(content).toMatch(/^before .* after$/s);
    expect(readData(content).values).toStrictEqual({
      PANDORA: 'old',
      'PANDORA/date': '4 בדצמבר 2026',
      PNDORA: 'old',
      'PNDORA/date': '4 בדצמבר 2026',
      'BRK.A': 'old',
      'BRK.A/date': '4 בדצמבר 2026',
      'NYSE:CAT': 'old',
      'NYSE:CAT/date': '4 בדצמבר 2026',
      timestamp: '4 בדצמבר 2026',
      '#default': '',
    });
    expect(migrateMarketValueData(content)).toBe(content);
    expect(migrateMarketValueData('{{#switch: {{{ID}}}|AAPL=old}}')).toBe('{{#switch: {{{ID}}}|AAPL=old}}');
    expect(() => migrateMarketValueData('wrong page')).toThrow('Missing market-value switch');
  });

  it('adds closing fields to the wrapper while keeping the old include and documenting the sources', () => {
    const wrapper = migrateWrapper(oldWrapper);

    expect(wrapper).toContain('StocksScores');
    expect(wrapper).toContain(`|close={{${dataTitle}|ID={{{ID}}}/close}}`);
    expect(wrapper).toContain(`|#default={{${dataTitle}|ID={{{ID}}}}}`);
    expect(migrateWrapper(wrapper)).toBe(wrapper);
    expect(() => migrateWrapper('wrong page')).toThrow('unexpected includeonly block');
  });

  it('pairs date calls in their own infobox and preserves unrelated text', () => {
    const input = `<!--${ticker('timestamp')}--> <nowiki>${ticker('timestamp')}</nowiki> `
      + `${oldArticle} {{חברה מסחרית|שווי=${ticker('BRK-A')}|תאריך=${ticker('timestamp')}}}`;
    const available = new Set(['NYSE:CAT', 'BRK.A']);
    const { after, skipped, missing } = migrateArticle(input, 'Test', available);

    expect(after).toBe(input.replace(oldArticle, newArticle)
      .replace(
        `שווי=${ticker('BRK-A')}|תאריך=${ticker('timestamp')}`,
        `שווי=${ticker('BRK.A')}|תאריך=${date('BRK.A')}`,
      ));
    expect(skipped).toStrictEqual([]);
    expect(missing).toStrictEqual([]);
    expect(migrateArticle(after, 'Test', available).after).toBe(after);
  });

  it('reports unknown and ambiguous tickers without guessing between multiple candidates', () => {
    const input = `${ticker('AMZN')} (${ticker('timestamp')})`;

    expect(migrateArticle(input, 'Test', new Set())).toStrictEqual({
      after: `${ticker('AMZN')} (${date('AMZN')})`, skipped: [], missing: ['AMZN'],
    });

    const ambiguous = `${ticker('AMZN')} ${ticker('MSFT')} ${ticker('timestamp')}`;

    expect(migrateArticle(ambiguous, 'Test', new Set(['AMZN', 'MSFT'])).skipped).toStrictEqual(['ambiguous ticker']);
    expect(migrateArticle(ticker('timestamp'), 'Test', new Set()).skipped).toStrictEqual(['no ticker']);
  });

  it('previews without writing and applies in dependency order using exact revisions', async () => {
    const api = migrationApi();
    const preview = jest.fn();

    await expect(migrateUsMarketValues(api as any, false, preview)).resolves.toStrictEqual({
      pages: 2, edits: 3, skipped: [{ title: 'Missing', reasons: ['missing content or revision'] }], missingData: [],
    });
    expect(api.edit).not.toHaveBeenCalled();
    expect(JSON.parse(preview.mock.calls[2][0] as string)).toMatchObject({
      title: 'Article', before: oldArticle, after: newArticle,
    });

    await migrateUsMarketValues(api as any, true, jest.fn());

    expect(api.edit.mock.calls.map((args) => [args[0], args[3]])).toStrictEqual([
      [dataTitle, 1], [templateTitle, 2], ['Article', 4],
    ]);
  });

  it('stops on edit conflicts and missing revisions', async () => {
    const api = migrationApi();
    api.edit.mockResolvedValueOnce({ error: { code: 'editconflict' } });

    await expect(migrateUsMarketValues(api as any, true, jest.fn())).rejects.toThrow('migration failed');
    expect(api.edit).toHaveBeenCalledTimes(1);

    api.articleContent.mockResolvedValueOnce({ content: '', revid: 0 });

    await expect(migrateUsMarketValues(api as any, false, jest.fn())).rejects.toThrow('Unable to read');
  });

  it('reports missing data, unmatched dates and pages that require no change', async () => {
    const api = migrationApi();
    api.getArticlesWithTemplate = async function* getArticlesWithTemplate() {
      yield [
        page('Unknown', `${ticker('AMZN')} (${ticker('timestamp')})`),
        page('Ambiguous', ticker('timestamp')),
        page('No date', ticker('CAT:NYSE')),
        page('Bare data key', ticker('PANDORA:CPH')),
        page('Already migrated', date('NYSE:CAT')),
      ];
    };
    const output = jest.spyOn(console, 'log').mockImplementation(() => {});
    const result = await migrateUsMarketValues(api as any);

    expect(result.skipped).toStrictEqual([{ title: 'Ambiguous', reasons: ['no ticker'] }]);
    expect(result.missingData).toStrictEqual([{ title: 'Unknown', tickers: ['AMZN'] }]);
    expect(output).toHaveBeenLastCalledWith(JSON.stringify(result));
  });

  it('stores aliases and leaves prior closing prices intact when the quote lacks one', () => {
    const data = '{{#switch: {{{ID}}}|SWHC/close=old price|SWHC/close-date=old date}}';
    const preview = updateMarketValueData(data, new Map([
      ['SWHC', { currency: 'USD', day: '2026-12-11', marketCap: '5 [[מיליון]]' }],
    ]));

    expect(readData(preview.content).values).toMatchObject({
      SWHC: '5 [[מיליון]] [[דולר אמריקאי|דולר]]',
      SWBI: '5 [[מיליון]] [[דולר אמריקאי|דולר]]',
      'SWHC/close': 'old price',
      'SWHC/close-date': 'old date',
    });
  });
});
