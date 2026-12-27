import {
  describe, expect, it, jest,
} from '@jest/globals';
import migrateIsraeliMarketValues, {
  migrateArticle, migrateMarketValueData, migrateWrapper,
} from '../scripts/oneTime/migrateIsraeliMarketValues';
import { dataTitle, templateName, templateTitle } from '../marketValue/templateData';
import { WikiPage } from '../types';
import { findTemplate, getTemplateKeyValueData } from '../wiki/newTemplateParser';

const oldData = '{{#switch: {{{ID}}}|604=100|651=200|timestamp=23 בדצמבר 2026|#default=}}';
const oldWrapper = `<noinclude>Documentation</noinclude><includeonly>{{${dataTitle}|ID={{{ID}}}}}</includeonly>`;
const legacy = (id: string) => `{{${templateName}|ID=${id}}}`;
const cap = (id: string) => `{{${templateName}|${id}}}`;
const date = (id: string) => `{{${templateName}|${id}|תאריך}}`;
const article = `{{חברה מסחרית|שווי=${legacy('604')}|תאריך שווי שוק=${legacy('timestamp')}}}`;
const migrated = `{{חברה מסחרית|שווי=${cap('604')}|תאריך שווי שוק=${date('604')}}}`;

function page(title: string, content: string) {
  return { title, revisions: [{ revid: 4, slots: { main: { '*': content } } }] } as WikiPage;
}

function apiMock() {
  return {
    articleContent: jest.fn(async (name: string) => new Map([
      [dataTitle, { content: oldData, revid: 1 }],
      [templateTitle, { content: oldWrapper, revid: 2 }],
    ]).get(name)),
    async* getArticlesWithTemplate() {
      yield [
        page('Article', article),
        page('Already', migrated),
        page('Ambiguous', legacy('timestamp')),
        page('Unknown', legacy('999')),
        { title: 'Missing' } as WikiPage,
      ];
    },
    edit: jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue({ edit: { result: 'Success' } }),
  };
}

describe('israeli market value migration', () => {
  it('seeds only missing dates from the old shared date and preserves other keys', () => {
    const input = oldData.replace('|651=', '|604/date=24 בדצמבר 2026|651=');
    const result = migrateMarketValueData(`before ${input} after`);

    expect(result).toMatch(/^before .* after$/s);
    expect(getTemplateKeyValueData(findTemplate(result, '#switch: {{{ID}}}', dataTitle))).toStrictEqual({
      604: '100',
      651: '200',
      '604/date': '24 בדצמבר 2026',
      '651/date': '23 בדצמבר 2026',
      timestamp: '23 בדצמבר 2026',
      '#default': '',
    });
    expect(migrateMarketValueData(result)).toBe(result);
    expect(migrateMarketValueData('{{#switch: {{{ID}}}|604=100}}')).toBe('{{#switch: {{{ID}}}|604=100}}');
    expect(migrateMarketValueData('{{#switch: {{{ID}}}|604=100|timestamp=23 בדצמבר 2026}}'))
      .not.toContain('#default');
  });

  it('rejects missing data markup', () => {
    expect(() => migrateMarketValueData('invalid')).toThrow('Missing market-value switch');
  });

  it('supports both positional and legacy calls and keeps the original market-value formatting', () => {
    const wrapper = migrateWrapper(oldWrapper.replace('</includeonly>', ' ₪</includeonly>'));

    expect(wrapper).toContain(`|תאריך={{${dataTitle}|ID={{{ID|{{{1|}}}}}}/date}}`);
    expect(wrapper).toContain(`|#default={{${dataTitle}|ID={{{ID|{{{1|}}}}}}}} ₪`);
    expect(wrapper).toContain('Documentation');
    expect(migrateWrapper(wrapper)).toBe(wrapper);
  });

  it.each(['{{{ID|}}}', '{{{ID|{{{1}}}}}}', '{{{ID|{{{1|}}}}}}'])('migrates wrapper with ID=%s', (id) => {
    expect(migrateWrapper(oldWrapper.replace('{{{ID}}}', id))).toBe(migrateWrapper(oldWrapper));
  });

  it('rejects unexpected wrappers', () => {
    expect(() => migrateWrapper('unexpected')).toThrow('Unexpected market-cap includeonly blocks');
    expect(() => migrateWrapper('<includeonly>unexpected</includeonly>')).toThrow('Unexpected market-cap data invocation');
    expect(() => migrateWrapper(oldWrapper.replace('ID={{{ID}}}', 'ID={{{ID}}}|other=1')))
      .toThrow('Unexpected market-cap data invocation');
  });

  it('pairs the shared date to the correct Maya ID and skips ambiguous date calls', () => {
    const result = migrateArticle(article, 'Article', new Set(['604']));

    expect(result).toStrictEqual({ after: migrated, skipped: [], missing: [] });

    const ambiguous = `${legacy('604')} ${legacy('651')} ${legacy('timestamp')}`;

    expect(migrateArticle(ambiguous, 'Article', new Set(['604', '651'])).skipped).toStrictEqual(['ambiguous ticker']);
    expect(migrateArticle('{{שווי שוק חברה בורסאית|ID=ABC}}', 'Article', new Set()).after)
      .toBe('{{שווי שוק חברה בורסאית|ID=ABC}}');
  });

  it('edits data, wrapper and articles in order and reports unresolved calls', async () => {
    const api = apiMock();
    const result = await migrateIsraeliMarketValues(api as any);

    expect(api.edit.mock.calls.map(([title, , , revid]) => [title, revid])).toStrictEqual([
      [dataTitle, 1], [templateTitle, 2], ['Article', 4], ['Unknown', 4],
    ]);
    expect(result).toStrictEqual({
      pages: 5,
      edits: 4,
      skipped: [
        { title: 'Ambiguous', reasons: ['no ticker'] },
        { title: 'Missing', reasons: ['missing content or revision'] },
      ],
      missingData: [{ title: 'Unknown', ids: ['999'] }],
    });
  });

  it('stops on edit conflicts, unsuccessful edits, and missing template content', async () => {
    const api = apiMock();
    api.edit.mockResolvedValueOnce({ error: { code: 'editconflict' } });

    await expect(migrateIsraeliMarketValues(api as any)).rejects.toThrow('migration failed');

    api.edit.mockResolvedValueOnce({});

    await expect(migrateIsraeliMarketValues(api as any)).rejects.toThrow('migration failed');
    expect(api.edit).toHaveBeenCalledTimes(2);

    api.articleContent.mockResolvedValueOnce({ content: '', revid: 0 });

    await expect(migrateIsraeliMarketValues(api as any)).rejects.toThrow('Unable to read');
  });
});
