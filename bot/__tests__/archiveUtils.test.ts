import {
  beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import {
  getArchiveTitle,
  getLastActiveArchiveLink,
  getUndatedParagraphsToArchive,
  removeArchivedUndatedParagraphsFromTracker,
} from '../utilities/archiveUtils';
import { IWikiApi } from '../wiki/WikiApi';
import { Mocked } from '../../testConfig/mocks/types';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';
import { archiveWatchlist } from '../utilities/archiveWatchlist';

describe('archiveUtils', () => {
  let wikiApi: Mocked<IWikiApi>;

  beforeEach(() => {
    jest.spyOn(archiveWatchlist, 'createPage').mockImplementation(async (api, title, summary, content) => {
      await api.create(title, summary, content);
    });
    jest.spyOn(archiveWatchlist, 'recoverPage').mockResolvedValue(false);
    wikiApi = WikiApiMock();
  });

  describe('getLastActiveArchiveLink', () => {
    it('should return the last active archive link', async () => {
      const archiveBoxContent = `
[[/ארכיון 1]]
[[/ארכיון 2]]
[[/ארכיון 3]]
`;

      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(wikiApi, archiveBoxContent, 'TestPage', 'any');

      expect(result).toBe('TestPage/ארכיון 2');
    });

    it('should return null when no active archive found', async () => {
      const archiveBoxContent = `
[[/ארכיון 1]]
[[/ארכיון 2]]
`;

      wikiApi.info.mockResolvedValue([{ missing: '' }]);

      const result = await getLastActiveArchiveLink(wikiApi, archiveBoxContent, 'TestPage', 'any');

      expect(result).toBeNull();
    });

    it('should skip non-subpages when strategy is subpage-only', async () => {
      const archiveBoxContent = `
[[OtherPage/ארכיון 1]]
[[/ארכיון 1]]
[[/ארכיון 2]]
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(wikiApi, archiveBoxContent, 'TestPage', 'subpage-only');

      expect(result).toBe('TestPage/ארכיון 2');
      expect(wikiApi.info).toHaveBeenCalledTimes(1);
      expect(wikiApi.info).toHaveBeenCalledWith(['TestPage/ארכיון 2']);
    });

    it('should check all links when strategy is any', async () => {
      const archiveBoxContent = `
[[/ארכיון 1]]
[[OtherPage/ארכיון 1]]
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(wikiApi, archiveBoxContent, 'TestPage', 'any');

      expect(result).toBe('OtherPage/ארכיון 1');
    });

    it('should handle absolute links', async () => {
      const archiveBoxContent = `
[[OtherPage/ארכיון 1]]
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(wikiApi, archiveBoxContent, 'TestPage', 'any');

      expect(result).toBe('OtherPage/ארכיון 1');
    });

    it('should use any as the default strategy', async () => {
      const archiveBoxContent = `
[[/ארכיון 1]]
[[OtherPage/ארכיון 1]]
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(wikiApi, archiveBoxContent, 'TestPage');

      expect(result).toBe('OtherPage/ארכיון 1');
    });

    it('should handle archive link with trailing slash', async () => {
      const archiveBoxContent = `
[[/ארכיון 1/]]
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(wikiApi, archiveBoxContent, 'TestPage', 'any');

      expect(result).toBe('TestPage/ארכיון 1');
      expect(wikiApi.info).toHaveBeenCalledWith(['TestPage/ארכיון 1']);
    });

    it('should return null when subpage-only has no matching links', async () => {
      const archiveBoxContent = `
[[OtherPage/ארכיון 1]]
[[SomePage/ארכיון 2]]
[[DifferentPage/ארכיון 3]]
`;

      const result = await getLastActiveArchiveLink(wikiApi, archiveBoxContent, 'TestPage', 'subpage-only');

      expect(result).toBeNull();
      expect(wikiApi.info).not.toHaveBeenCalled();
    });

    it('should require a subpage boundary with subpage-only', async () => {
      const archiveBoxContent = '[[TestPage2/ארכיון 1]]';

      const result = await getLastActiveArchiveLink(
        wikiApi,
        archiveBoxContent,
        'TestPage',
        'subpage-only',
      );

      expect(result).toBeNull();
      expect(wikiApi.info).not.toHaveBeenCalled();
    });

    it('should prefer an archive subpage over a later reference link', async () => {
      const archiveBoxContent = `
#[[/ארכיון 5|איך שגלגל מסתובב לו]] <small>[[גלגל מסתובב (אלבום)|♪]]</small>
#[[/ארכיון 6|עוד חוזר הניגון]] <small>[[עוד חוזר הניגון|♪]]</small>
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(
        wikiApi,
        archiveBoxContent,
        'שיחת משתמש:החבלן',
        'prefer-subpage',
      );

      expect(result).toBe('שיחת משתמש:החבלן/ארכיון 6');
      expect(wikiApi.info).toHaveBeenCalledTimes(1);
      expect(wikiApi.info).toHaveBeenCalledWith(['שיחת משתמש:החבלן/ארכיון 6']);
    });

    it('should fall back to an external archive when preferred subpages are missing', async () => {
      const archiveBoxContent = `
[[ExternalArchive]]
[[/ארכיון 1]]
`;

      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(
        wikiApi,
        archiveBoxContent,
        'TestPage',
        'prefer-subpage',
      );

      expect(result).toBe('ExternalArchive');
      expect(wikiApi.info).toHaveBeenNthCalledWith(1, ['TestPage/ארכיון 1']);
      expect(wikiApi.info).toHaveBeenNthCalledWith(2, ['ExternalArchive']);
    });

    it('should pick the last archive matching the prefix when two series share one box', async () => {
      const archiveBoxContent = `
[[ויקיפדיה:סדנה לגרפיקה/ארכיון 52|52]]
[[ויקיפדיה:סדנה לגרפיקה/ארכיון 53|53]]
[[ויקיפדיה:סדנה לגרפיקה/ארכיון בקשות שלא טופלו 1|01]]
[[ויקיפדיה:סדנה לגרפיקה/ארכיון בקשות שלא טופלו 2|02]]
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(
        wikiApi,
        archiveBoxContent,
        'ויקיפדיה:סדנה לגרפיקה',
        'subpage-only',
        'ארכיון',
      );

      expect(result).toBe('ויקיפדיה:סדנה לגרפיקה/ארכיון 53');
      expect(wikiApi.info).toHaveBeenCalledTimes(1);
      expect(wikiApi.info).toHaveBeenCalledWith(['ויקיפדיה:סדנה לגרפיקה/ארכיון 53']);
    });

    it('should pick the last archive of the longer prefix series', async () => {
      const archiveBoxContent = `
[[ויקיפדיה:סדנה לגרפיקה/ארכיון 53|53]]
[[ויקיפדיה:סדנה לגרפיקה/ארכיון בקשות שלא טופלו 1|01]]
[[ויקיפדיה:סדנה לגרפיקה/ארכיון בקשות שלא טופלו 2|02]]
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(
        wikiApi,
        archiveBoxContent,
        'ויקיפדיה:סדנה לגרפיקה',
        'subpage-only',
        'ארכיון בקשות שלא טופלו',
      );

      expect(result).toBe('ויקיפדיה:סדנה לגרפיקה/ארכיון בקשות שלא טופלו 2');
      expect(wikiApi.info).toHaveBeenCalledTimes(1);
    });

    it('should normalize underscores and extra spaces in the prefix and links', async () => {
      const archiveBoxContent = '[[ויקיפדיה:סדנה_לגרפיקה/ארכיון_בקשות_שלא_טופלו_2|02]]';

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(
        wikiApi,
        archiveBoxContent,
        'ויקיפדיה:סדנה לגרפיקה',
        'subpage-only',
        '  ארכיון_בקשות   שלא טופלו ',
      );

      expect(result).toBe('ויקיפדיה:סדנה_לגרפיקה/ארכיון_בקשות_שלא_טופלו_2');
    });

    it('should not match archive names with a suffix after the number', async () => {
      const archiveBoxContent = `
[[/ארכיון 52]]
[[/ארכיון 53א]]
[[/ארכיון בקשות שלא טופלו 2]]
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(
        wikiApi,
        archiveBoxContent,
        'TestPage',
        'subpage-only',
        'ארכיון',
      );

      expect(result).toBe('TestPage/ארכיון 52');
      expect(wikiApi.info).toHaveBeenCalledTimes(1);
      expect(wikiApi.info).toHaveBeenCalledWith(['TestPage/ארכיון 52']);
    });

    it('should not match archives of another page with the same prefix', async () => {
      const archiveBoxContent = `
[[/ארכיון 53]]
[[OtherPage/ארכיון 9]]
[[TestPage2/ארכיון 10]]
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(
        wikiApi,
        archiveBoxContent,
        'TestPage',
        'subpage-only',
        'ארכיון',
      );

      expect(result).toBe('TestPage/ארכיון 53');
      expect(wikiApi.info).toHaveBeenCalledTimes(1);
      expect(wikiApi.info).toHaveBeenCalledWith(['TestPage/ארכיון 53']);
    });

    it('should return null when no existing archive matches the prefix', async () => {
      const archiveBoxContent = `
[[/ארכיון 53]]
[[/ארכיון בקשות שלא טופלו 2]]
`;

      const result = await getLastActiveArchiveLink(
        wikiApi,
        archiveBoxContent,
        'TestPage',
        'subpage-only',
        'ארכיון ישן',
      );

      expect(result).toBeNull();
      expect(wikiApi.info).not.toHaveBeenCalled();
    });

    it('should skip missing matching archives and use the last existing one', async () => {
      const archiveBoxContent = `
[[/ארכיון 52]]
[[/ארכיון 53]]
[[/ארכיון בקשות שלא טופלו 2]]
`;

      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getLastActiveArchiveLink(
        wikiApi,
        archiveBoxContent,
        'TestPage',
        'subpage-only',
        'ארכיון',
      );

      expect(result).toBe('TestPage/ארכיון 52');
      expect(wikiApi.info).toHaveBeenNthCalledWith(1, ['TestPage/ארכיון 53']);
      expect(wikiApi.info).toHaveBeenNthCalledWith(2, ['TestPage/ארכיון 52']);
    });
  });

  describe('getArchiveTitle', () => {
    it('should return archive title when archive box exists', async () => {
      const pageContent = `
{{תיבת ארכיון|
[[/ארכיון 1]]
[[/ארכיון 2]]
}}
Some content
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getArchiveTitle(wikiApi, pageContent, 'TestPage', 'any');

      expect(result).toStrictEqual({ archiveTitle: 'TestPage/ארכיון 2' });
    });

    it('should return error when archive box not found', async () => {
      const pageContent = 'No archive box here';

      const result = await getArchiveTitle(wikiApi, pageContent, 'TestPage', 'any');

      expect(result).toStrictEqual({ error: 'תיבת ארכיון לא נמצאה' });
    });

    it('should return error when archive box content is empty', async () => {
      const pageContent = '{{תיבת ארכיון}}';

      const result = await getArchiveTitle(wikiApi, pageContent, 'TestPage', 'any');

      expect(result).toStrictEqual({ error: 'התוכן של תיבת הארכיון לא נמצא' });
    });

    it('should return error when no active archive found', async () => {
      const pageContent = `
{{תיבת ארכיון|
[[/ארכיון 1]]
}}
`;

      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);

      const result = await getArchiveTitle(wikiApi, pageContent, 'TestPage', 'any');

      expect(result).toStrictEqual({ error: 'לא נמצא דף ארכיון פעיל' });
    });

    it('should name the prefix when no archive matches it', async () => {
      const pageContent = `
{{תיבת ארכיון|
[[/ארכיון 53]]
[[/ארכיון בקשות שלא טופלו 2]]
}}
`;

      const result = await getArchiveTitle(wikiApi, pageContent, 'TestPage', 'subpage-only', 'ארכיון ישן');

      expect(result).toStrictEqual({ error: 'לא נמצא דף ארכיון פעיל התואם לתחילית "ארכיון ישן"' });
      expect(wikiApi.info).not.toHaveBeenCalled();
    });

    it('should use subpage-only strategy when specified', async () => {
      const pageContent = `
{{תיבת ארכיון|
[[OtherPage/ארכיון 1]]
[[/ארכיון 1]]
}}
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getArchiveTitle(wikiApi, pageContent, 'TestPage', 'subpage-only');

      expect(result).toStrictEqual({ archiveTitle: 'TestPage/ארכיון 1' });
      expect(wikiApi.info).toHaveBeenCalledWith(['TestPage/ארכיון 1']);
    });

    it('should use any as the default strategy', async () => {
      const pageContent = `
{{תיבת ארכיון|
[[/ארכיון 1]]
[[OtherPage/ארכיון 1]]
}}
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getArchiveTitle(wikiApi, pageContent, 'TestPage');

      expect(result).toStrictEqual({ archiveTitle: 'OtherPage/ארכיון 1' });
    });

    it('should return archive title when auto archive box exists', async () => {
      const pageContent = `
{{תיבת ארכיון אוטומטי|
[[/ארכיון 1]]
[[/ארכיון 2]]
}}
`;

      wikiApi.info.mockResolvedValueOnce([{}]);

      const result = await getArchiveTitle(wikiApi, pageContent, 'TestPage', 'any');

      expect(result).toStrictEqual({ archiveTitle: 'TestPage/ארכיון 2' });
    });
  });

  describe('undated paragraphs tracker', () => {
    const undatedParagraph = '\n==Discussion 1==\nNo parsable date\n';
    const trackerPageTitle = 'ויקיפדיה:בוט/ארכוב פסקאות ללא תאריך';

    it('should add paragraph to tracker when first seen', async () => {
      wikiApi.info.mockResolvedValue([{ missing: '' }]);

      const result = await getUndatedParagraphsToArchive(
        wikiApi,
        'TestPage',
        [undatedParagraph],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      expect(result).toStrictEqual([]);
      expect(wikiApi.create).toHaveBeenCalledTimes(1);
      expect(wikiApi.create).toHaveBeenCalledWith(
        trackerPageTitle,
        'בוט ארכוב: עדכון טבלת פסקאות ללא תאריך',
        expect.stringContaining('TestPage'),
      );
      expect(wikiApi.create).toHaveBeenCalledWith(
        trackerPageTitle,
        'בוט ארכוב: עדכון טבלת פסקאות ללא תאריך',
        expect.stringContaining('Discussion 1'),
      );
    });

    it('should not add paragraph to tracker when title missing', async () => {
      wikiApi.info.mockResolvedValue([{ missing: '' }]);

      const result = await getUndatedParagraphsToArchive(
        wikiApi,
        'TestPage',
        ['\nNo parsable date\n'],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      expect(result).toStrictEqual([]);
      expect(wikiApi.create).not.toHaveBeenCalled();
      expect(wikiApi.edit).not.toHaveBeenCalled();
    });

    it('should return tracked paragraph when inactivity time passed', async () => {
      const trackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| TestPage || Discussion 1 || 2000-01-01
|}`;
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: trackerContent, revid: 1 });

      const result = await getUndatedParagraphsToArchive(
        wikiApi,
        'TestPage',
        [undatedParagraph],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.paragraph).toBe(undatedParagraph);
      expect(result[0]?.paragraphTitle).toBe('Discussion 1');
      expect(wikiApi.edit).not.toHaveBeenCalled();
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should keep tracked paragraph unarchived when inactivity time did not pass yet', async () => {
      const trackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| TestPage || Discussion 1 || 2999-01-01
|}`;
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: trackerContent, revid: 1 });

      const result = await getUndatedParagraphsToArchive(
        wikiApi,
        'TestPage',
        [undatedParagraph],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      expect(result).toStrictEqual([]);
      expect(wikiApi.edit).not.toHaveBeenCalled();
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should return tracked paragraph when archive month arrived', async () => {
      const trackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| TestPage || Discussion 1 || 2025-02-03
|}`;
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: trackerContent, revid: 1 });

      const result = await getUndatedParagraphsToArchive(
        wikiApi,
        'TestPage',
        [undatedParagraph],
        { type: 'archiveMonth', archiveMonthDate: new Date('2025-02-01T00:00:00Z') },
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.paragraph).toBe(undatedParagraph);
    });

    it('should remove paragraph from tracker after successful archive', async () => {
      const trackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| TestPage || Discussion 1 || 2025-02-03
|-
| TestPage || Discussion 2 || 2025-02-04
|}`;
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: trackerContent, revid: 1 });

      await removeArchivedUndatedParagraphsFromTracker(
        wikiApi,
        'TestPage',
        [undatedParagraph],
      );

      expect(wikiApi.edit).toHaveBeenCalledTimes(1);
      expect(wikiApi.edit).toHaveBeenCalledWith(
        trackerPageTitle,
        'בוט ארכוב: עדכון טבלת פסקאות ללא תאריך',
        expect.not.stringContaining('Discussion 1'),
        1,
      );
      expect(wikiApi.edit).toHaveBeenCalledWith(
        trackerPageTitle,
        'בוט ארכוב: עדכון טבלת פסקאות ללא תאריך',
        expect.stringContaining('Discussion 2'),
        1,
      );
    });

    it('should sort tracker rows by date then page title then paragraph title', async () => {
      wikiApi.info.mockResolvedValue([{ missing: '' }]);

      await getUndatedParagraphsToArchive(
        wikiApi,
        'ZetaPage',
        ['\n==Item==\nNo date\n'],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      const trackerAfterFirst = (wikiApi.create.mock.calls[0] as string[])[2];
      wikiApi.create.mockClear();
      wikiApi.info.mockReset();
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: trackerAfterFirst, revid: 1 });

      await getUndatedParagraphsToArchive(
        wikiApi,
        'AlphaPage',
        ['\n==Item==\nNo date\n'],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      const savedContent = (wikiApi.edit.mock.calls[0] as string[])[2];
      const alphaPageIndex = savedContent.indexOf('AlphaPage');
      const zetaPageIndex = savedContent.indexOf('ZetaPage');

      expect(alphaPageIndex).toBeGreaterThan(-1);
      expect(zetaPageIndex).toBeGreaterThan(-1);
      expect(alphaPageIndex).toBeLessThan(zetaPageIndex);
    });

    it('should reset invalid date in tracker row to today', async () => {
      const trackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| TestPage || Discussion 1 || not-a-date
|}`;
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: trackerContent, revid: 1 });

      const result = await getUndatedParagraphsToArchive(
        wikiApi,
        'TestPage',
        [undatedParagraph],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      expect(result).toStrictEqual([]);
      expect(wikiApi.edit).toHaveBeenCalledTimes(1);
      expect(wikiApi.edit).toHaveBeenCalledWith(
        trackerPageTitle,
        'בוט ארכוב: עדכון טבלת פסקאות ללא תאריך',
        expect.stringMatching(/\d{4}-\d{2}-\d{2}/),
        1,
      );
    });

    it('should sort by paragraph title when date and page are equal', async () => {
      wikiApi.info.mockResolvedValue([{ missing: '' }]);

      await getUndatedParagraphsToArchive(
        wikiApi,
        'TestPage',
        ['\n==Zeta==\nNo date\n', '\n==Alpha==\nNo date\n'],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      const savedContent = (wikiApi.create.mock.calls[0] as string[])[2];

      expect(savedContent.indexOf('Alpha')).toBeLessThan(savedContent.indexOf('Zeta'));
    });

    it('should sort by date before page and paragraph titles', async () => {
      const trackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| ZetaPage || Zeta || 2025-03-10
|-
| AlphaPage || Alpha || 2025-03-15
|}`;
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: trackerContent, revid: 1 });

      await getUndatedParagraphsToArchive(
        wikiApi,
        'MiddlePage',
        ['\n==Middle==\nNo date\n'],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      const savedContent = (wikiApi.edit.mock.calls[0] as string[])[2];

      expect(savedContent.indexOf('2025-03-10')).toBeLessThan(savedContent.indexOf('2025-03-15'));
    });

    it('should skip save when tracker content already matches', async () => {
      const today = new Date().toISOString().slice(0, 10);
      const alreadyUpdatedContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה

|-
|TestPage || Discussion 1 || ${today}
|}`;
      const invalidDateContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה

|-
|TestPage || Discussion 1 || not-a-date
|}`;
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: invalidDateContent, revid: 1 });
      wikiApi.articleContent.mockResolvedValueOnce({ content: alreadyUpdatedContent, revid: 2 });

      await getUndatedParagraphsToArchive(
        wikiApi,
        'TestPage',
        [undatedParagraph],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      console.log('EXPECTED:', alreadyUpdatedContent);
      console.log('ACTUAL:', wikiApi.edit.mock.calls[0]?.[2]);

      expect(wikiApi.edit).not.toHaveBeenCalled();
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should not update tracker when removing paragraphs with no parseable title', async () => {
      const trackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| TestPage || Discussion 1 || 2025-02-03
|}`;
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: trackerContent, revid: 1 });

      await removeArchivedUndatedParagraphsFromTracker(
        wikiApi,
        'TestPage',
        ['paragraph without header'],
      );

      expect(wikiApi.edit).not.toHaveBeenCalled();
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should not update tracker when removing paragraphs not found in tracker', async () => {
      const trackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| TestPage || Discussion A || 2025-02-03
|}`;
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: trackerContent, revid: 1 });

      await removeArchivedUndatedParagraphsFromTracker(
        wikiApi,
        'TestPage',
        ['\n==Discussion B==\nContent\n'],
      );

      expect(wikiApi.edit).not.toHaveBeenCalled();
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should append tracker table to non-empty content when tracker page has no table', async () => {
      const trackerContentWithoutTable = 'Some intro text without table';
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: trackerContentWithoutTable, revid: 1 });

      await getUndatedParagraphsToArchive(
        wikiApi,
        'TestPage',
        [undatedParagraph],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      expect(wikiApi.edit).toHaveBeenCalledTimes(1);
      expect(wikiApi.edit).toHaveBeenCalledWith(
        trackerPageTitle,
        'בוט ארכוב: עדכון טבלת פסקאות ללא תאריך',
        expect.stringContaining('Some intro text without table'),
        1,
      );
    });

    it('should add a paragraph to tracker when existing row has missing title value', async () => {
      const malformedTrackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| TestPage || || 2025-02-03
|}`;
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent.mockResolvedValue({ content: malformedTrackerContent, revid: 1 });

      const result = await getUndatedParagraphsToArchive(
        wikiApi,
        'TestPage',
        [undatedParagraph],
        { type: 'inactivityDays', inactivityDays: 14 },
      );

      expect(result).toStrictEqual([]);
      expect(wikiApi.edit).toHaveBeenCalledTimes(1);
      expect(wikiApi.edit).toHaveBeenCalledWith(
        trackerPageTitle,
        'בוט ארכוב: עדכון טבלת פסקאות ללא תאריך',
        expect.stringContaining('Discussion 1'),
        1,
      );
    });
  });
});
