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

const legacy = (id: string) => `{{${templateName}|ID=${id}}}`;
const ticker = (id: string) => `{{${templateName}|${id}}}`;
const date = (id: string) => `{{${templateName}|${id}|תאריך}}`;
const oldData = '{{#switch: {{{ID}}}|PANDORA=old|BRK.A=old|NYSE:CAT=old|timestamp=4 בדצמבר 2026|#default=}}';
const docs = `הנתונים נלקחים מאתר [[גוגל פיננסים]].\n* '''ID''' - סימול המניה. לקבלת תאריך עדכון הנתונים יש להעביר את הערך timestamp.\n${legacy('META')} (${legacy('timestamp')})`;
const oldWrapper = `<noinclude>${docs}</noinclude><includeonly>{{${dataTitle}|ID={{{ID}}}}}</includeonly>`;
const oldArticle = `{{חברה מסחרית|שווי=${legacy('CAT')}|תאריך שווי שוק=${legacy('timestamp')}}}`;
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

  it('documents the two positional calls and the sources', () => {
    const wrapper = migrateWrapper(oldWrapper);

    expect(wrapper).toContain('StocksScores');
    expect(wrapper).toContain(`${ticker('META')} (${date('META')})`);
    expect(wrapper).not.toContain('/close');
    expect(migrateWrapper(wrapper)).toBe(wrapper);
    expect(() => migrateWrapper('wrong page')).toThrow('unexpected includeonly block');
  });

  it('accepts legacy calls while articles are migrated', () => {
    const wrapper = migrateWrapper(oldWrapper);

    expect(wrapper).toContain('<includeonly>{{#switch: {{{2|{{{field|}}}}}}');
    expect(wrapper).toContain(`|תאריך\n|date={{${dataTitle}|ID={{{1|{{{ID|}}}}}}/date}}`);
    expect(wrapper).toContain(`|={{${dataTitle}|ID={{{1|{{{ID|}}}}}}}}`);
  });

  it('pairs date calls in their own infobox and preserves unrelated text', () => {
    const input = `<!--${legacy('timestamp')}--> <nowiki>${legacy('timestamp')}</nowiki> `
      + `${oldArticle} {{חברה מסחרית|שווי=${legacy('BRK-A')}|תאריך=${legacy('timestamp')}}}`;
    const available = new Set(['NYSE:CAT', 'BRK.A']);
    const { after, skipped, missing } = migrateArticle(input, 'Test', available);

    expect(after).toBe(input.replace(oldArticle, newArticle)
      .replace(
        `שווי=${legacy('BRK-A')}|תאריך=${legacy('timestamp')}`,
        `שווי=${ticker('BRK.A')}|תאריך=${date('BRK.A')}`,
      ));
    expect(skipped).toStrictEqual([]);
    expect(missing).toStrictEqual([]);
    expect(migrateArticle(after, 'Test', available).after).toBe(after);
  });

  it('converts a named per-ticker date and pairs a shared date with an already migrated value', () => {
    const input = `${ticker('AAPL')} (${legacy('timestamp')}) {{${templateName}|ID=AAPL|field=date}}`;

    expect(migrateArticle(input, 'Test', new Set(['AAPL'])).after)
      .toBe(`${ticker('AAPL')} (${date('AAPL')}) ${date('AAPL')}`);
  });

  it('leaves unspecified, dynamic and unsupported fields alone', () => {
    const input = `{{${templateName}}} {{${templateName}|ID={{foo}}}} {{${templateName}|ID=AAPL|field=close}}`;

    expect(migrateArticle(input, 'Test', new Set(['AAPL'])).after).toBe(input);
  });

  it('reports unknown and ambiguous tickers without guessing between multiple candidates', () => {
    const input = `${legacy('AMZN')} (${legacy('timestamp')})`;

    expect(migrateArticle(input, 'Test', new Set())).toStrictEqual({
      after: `${ticker('AMZN')} (${date('AMZN')})`, skipped: [], missing: ['AMZN'],
    });

    const ambiguous = `${legacy('AMZN')} ${legacy('MSFT')} ${legacy('timestamp')}`;

    expect(migrateArticle(ambiguous, 'Test', new Set(['AMZN', 'MSFT'])).skipped).toStrictEqual(['ambiguous ticker']);
    expect(migrateArticle(legacy('timestamp'), 'Test', new Set()).skipped).toStrictEqual(['no ticker']);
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
        page('Unknown', `${legacy('AMZN')} (${legacy('timestamp')})`),
        page('Ambiguous', legacy('timestamp')),
        page('No date', legacy('CAT:NYSE')),
        page('Bare data key', legacy('PANDORA:CPH')),
        page('Already migrated', date('NYSE:CAT')),
      ];
    };
    const output = jest.spyOn(console, 'log').mockImplementation(() => {});
    const result = await migrateUsMarketValues(api as any);

    expect(result.skipped).toStrictEqual([{ title: 'Ambiguous', reasons: ['no ticker'] }]);
    expect(result.missingData).toStrictEqual([{ title: 'Unknown', tickers: ['AMZN'] }]);
    expect(output).toHaveBeenLastCalledWith(JSON.stringify(result));
  });

  it('drops obsolete closing-price keys even if a date is added in the same migration', () => {
    const data = '{{#switch: {{{ID}}}|AAPL=old|AAPL/close=123|timestamp=4 בדצמבר 2026}}';

    expect(readData(migrateMarketValueData(data)).values).toStrictEqual({
      AAPL: 'old', 'AAPL/date': '4 בדצמבר 2026', timestamp: '4 בדצמבר 2026',
    });
  });

  it('removes closing-price dates without dropping any existing market-cap dates', () => {
    const data = '{{#switch: {{{ID}}}|AAPL=old|AAPL/date=4 בדצמבר 2026|AAPL/close-date=3 בדצמבר 2026}}';

    expect(readData(migrateMarketValueData(data)).values).toStrictEqual({
      AAPL: 'old', 'AAPL/date': '4 בדצמבר 2026',
    });
  });

  it('copies a legacy ticker alias without inventing a date when none is recorded', () => {
    const data = '{{#switch: {{{ID}}}|SWHC=old}}';

    expect(readData(migrateMarketValueData(data)).values).toStrictEqual({ SWHC: 'old', SWBI: 'old' });
  });

  it('stores the stock value and date for both aliases', () => {
    const data = '{{#switch: {{{ID}}}|#default=}}';
    const result = updateMarketValueData(data, new Map([
      ['SWHC', { currency: 'USD', day: '2026-12-11', marketCap: '5 [[מיליון]]' }],
    ]));

    expect(readData(result.content).values).toStrictEqual({
      SWHC: '5 [[מיליון]] [[דולר אמריקאי|דולר]]',
      SWBI: '5 [[מיליון]] [[דולר אמריקאי|דולר]]',
      'SWHC/date': '11 בדצמבר 2026',
      'SWBI/date': '11 בדצמבר 2026',
      timestamp: '11 בדצמבר 2026',
      '#default': '',
    });
  });
});
