import {
  afterEach, describe, expect, it, jest,
} from '@jest/globals';
import fixMarketValueTickers from '../scripts/oneTime/fixMarketValueTickers';
import { logger } from '../utilities/logger';
import type { IWikiApi } from '../wiki/WikiApi';

const info = 'מידע בורסאי (ארצות הברית)';
const cap = 'שווי שוק חברה בורסאית (ארצות הברית)';
const makePage = (id: string, params = '') => [
  `<!-- {{${cap}|${id}}} -->`,
  `{{חברה מסחרית|שווי={{${cap}|${id}}}|תאריך שווי שוק={{${cap}|${id}|תאריך}}}}`,
  `{{${info}${params}}}`,
].join('\n');

function wiki() {
  const pages = new Map([
    ['אמבראר', { content: makePage('ERJ'), revid: 1 }],
    ['סיקס פלאגס', { content: makePage('SIX'), revid: 2 }],
    ['אאוטבריין', { content: makePage('OB', '|OB'), revid: 3 }],
    ['ריווק רובוטיקס', { content: `${makePage('RWLK', '|RWLK|ReWalk Robotics')}\n{{נאסד"ק|RWLK}}`, revid: 4 }],
    ['HSBC', { content: makePage('NYSE:HSBC', '|HSBC||NYSE'), revid: 5 }],
  ]);
  const articleContent = jest.fn<IWikiApi['articleContent']>(async (title) => (
    pages.get(title) ?? { content: '', revid: 0 }
  ));
  const edit = jest.fn<IWikiApi['edit']>(async (title, _summary, content, revid) => {
    pages.set(title, { content, revid: revid + 10 });
    return {
      edit: {
        result: 'Success', pageid: revid, title, contentmodel: 'wikitext',
      },
    };
  });
  const report = jest.fn<(message: string) => void>();
  return { api: { articleContent, edit }, pages, report };
}

describe('fix market value ticker templates', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('previews all intended replacements without edits', async () => {
    const { api } = wiki();
    const report = jest.spyOn(console, 'log').mockImplementation(() => {});

    await fixMarketValueTickers(api);

    expect(api.edit).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledTimes(5);
    expect(JSON.parse(report.mock.calls[0][0])).toStrictEqual({
      title: 'אמבראר',
      applied: false,
      changes: [
        { before: `{{${info}}}`, after: `{{${info}|EMBJ||NYSE}}` },
        { before: `{{${cap}|ERJ}}`, after: `{{${cap}|NYSE:EMBJ}}` },
        { before: `{{${cap}|ERJ|תאריך}}`, after: `{{${cap}|NYSE:EMBJ|תאריך}}` },
      ],
    });
  });

  it('edits the current revisions and can be rerun without repeating edits', async () => {
    const { api, pages, report } = wiki();

    await fixMarketValueTickers(api, true, report);
    await fixMarketValueTickers(api, true, report);

    expect(api.edit).toHaveBeenCalledTimes(5);
    expect(api.edit).toHaveBeenNthCalledWith(4, 'ריווק רובוטיקס', expect.any(String), expect.any(String), 4);
    expect(pages.get('ריווק רובוטיקס')?.content).toBe([
      `<!-- {{${cap}|RWLK}} -->`,
      `{{חברה מסחרית|שווי={{${cap}|NASDAQ:LFWD}}|תאריך שווי שוק={{${cap}|NASDAQ:LFWD|תאריך}}}}`,
      `{{${info}|LFWD|ReWalk Robotics|NASDAQ}}`,
      '{{נאסד"ק|LFWD}}',
    ].join('\n'));
    expect(report).toHaveBeenCalledTimes(5);
  });

  it('restores HSBC market value and its date to the London listing', async () => {
    const { api, pages, report } = wiki();

    await fixMarketValueTickers(api, true, report);

    expect(pages.get('HSBC')?.content).toBe([
      `<!-- {{${cap}|NYSE:HSBC}} -->`,
      `{{חברה מסחרית|שווי={{${cap}|HSBA}}|תאריך שווי שוק={{${cap}|HSBA|תאריך}}}}`,
      `{{${info}|HSBA}}`,
    ].join('\n'));
  });

  it.each([
    ['', 0],
    [makePage('ERJ'), 0],
    [makePage('ERJ', '|ERJ|Embraer|B3'), 1],
    [makePage('ERJ', '|ERJ||NYSE|unexpected'), 1],
    [makePage('ERJ').replace('|ERJ|תאריך', '|ERJ'), 1],
    [makePage('ERJ').replace('|ERJ|תאריך', '|E170|תאריך'), 1],
    [makePage('ERJ').replace('|ERJ|תאריך', '|ERJ|תאריך|unexpected'), 1],
    [`${makePage('ERJ')} {{${info}}}`, 1],
    [makePage('ERJ').replace(`{{${cap}|ERJ|תאריך}}`, ''), 1],
  ])('skips a missing revision or an unexpected template combination %#', async (content, revid) => {
    const { api, report } = wiki();
    const warn = jest.spyOn(logger, 'logWarning');
    api.articleContent.mockResolvedValueOnce({ content, revid });

    await fixMarketValueTickers(api, true, report);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Skipped אמבראר'));
    expect(api.edit.mock.calls.map(([title]) => title)).not.toContain('אמבראר');
  });

  it.each([{ error: { code: 'editconflict' } }, { edit: { result: 'Failure' } }, {}])(
    'halts when MediaWiki does not confirm an edit (%j)',
    async (response) => {
      const { api, report } = wiki();
      api.edit.mockResolvedValueOnce(response as Awaited<ReturnType<IWikiApi['edit']>>);

      await expect(fixMarketValueTickers(api, true, report)).rejects.toThrow('Ticker update failed for אמבראר');
      expect(api.edit).toHaveBeenCalledTimes(1);
    },
  );
});
