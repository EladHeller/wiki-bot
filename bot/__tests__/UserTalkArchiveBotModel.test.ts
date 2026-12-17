import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import UserTalkArchiveBotModel, {
  addArchiveLinkToParameter,
  collectBatchForArchive,
  filterParagraphsPresentInSnapshot,
  IUserTalkArchiveBotModel,
  removeParagraphsFromContent,
  splitExpressions,
} from '../maintenance/userTalkArchiveBot/UserTalkArchiveBotModel';
import { IWikiApi } from '../wiki/WikiApi';
import { Mocked } from '../../testConfig/mocks/types';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';
import { archiveWatchlist } from '../utilities/archiveWatchlist';
import { logger } from '../utilities/logger';
import { convertContentToWikiPage } from '../utilities';

describe('userTalkArchiveBotModel', () => {
  let model: IUserTalkArchiveBotModel;
  let wikiApi: Mocked<IWikiApi>;
  const fakerTimers = jest.useFakeTimers();
  let loggerLogWarningSpy: jest.SpiedFunction<typeof logger.logWarning>;
  let loggerLogErrorSpy: jest.SpiedFunction<typeof logger.logError>;

  beforeEach(() => {
    jest.spyOn(archiveWatchlist, 'createPage').mockImplementation(async (api, title, summary, content) => {
      await api.create(title, summary, content);
    });
    jest.spyOn(archiveWatchlist, 'recoverPage').mockResolvedValue(false);
    wikiApi = WikiApiMock();
    wikiApi.info.mockResolvedValue([{}]);
    wikiApi.articleContent.mockResolvedValue({ content: '', revid: 1 });
    loggerLogWarningSpy = jest.spyOn(logger, 'logWarning').mockImplementation(() => { });
    loggerLogErrorSpy = jest.spyOn(logger, 'logError').mockImplementation(() => { });
  });

  afterEach(() => {
    jest.setSystemTime(jest.getRealSystemTime());
    jest.restoreAllMocks();
    loggerLogWarningSpy.mockRestore();
    loggerLogErrorSpy.mockRestore();
  });

  describe('getConfigFromPageContent', () => {
    it('should parse config with archive box from template', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|ימים מתגובה אחרונה=14|מיקום תבנית תיבת ארכיון=[[שיחת משתמש:דוגמה/ארכיונים]]|גודל דף ארכיון=50000|ראש דף ארכיון={{ארכיון}}}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config).toStrictEqual({
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        archiveDeliveryOnlyMessages: false,
        shouldArchive: true,
      });
    });

    it('should parse config with direct archive page', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]|ראש דף ארכיון={{ארכיון הדט}}}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config).toStrictEqual({
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 30,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון הדט}}',
        createNewArchive: true,
        archiveDeliveryOnlyMessages: false,
        shouldArchive: true,
      });
    });

    it('should use default values when optional fields are empty', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|מיקום תבנית תיבת ארכיון=שיחת משתמש:דוגמה/ארכיונים}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config?.inactivityDays).toBe(30);
      expect(config?.maxArchiveSize).toBe(150000);
      expect(config?.archiveHeader).toBe('{{ארכיון}}');
    });

    it('should default archiveBoxPage to page title when not provided', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|ימים מתגובה אחרונה=14}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config?.archiveBoxPage).toBe('שיחת משתמש:דוגמה');
    });

    it.each([
      [
        'שיחת ויקיפדיה:כיכר העיר',
        '{{תיבת ארכיון אוטומטי|הצג תבנית=כן|ימים מתגובה אחרונה=90}}',
        '<nowiki>{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=ויקיפדיה:כיכר העיר/ארכיון 191|גודל דף ארכיון=300000}}</nowiki>',
      ],
      [
        'שיחת ויקיפדיה:מזנון',
        `{{תיבת ארכיון אוטומטי|הצג תבנית=כן|ימים מתגובה אחרונה=90|
*[[/ארכיון 1/]]
*[[/ארכיון 2/]]
*[[/ארכיון 3/]]}}`,
        '<code><nowiki>{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=ויקיפדיה:מזנון/ארכיון 462|גודל דף ארכיון=300000}}</nowiki></code>',
      ],
    ])('should ignore an inert archive config on %s', (pageTitle, activeTemplate, inertTemplate) => {
      const pageContent = `${activeTemplate}
==דיון על הגדרת הבוט==
${inertTemplate}`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent(pageTitle, pageContent);

      expect(config).toMatchObject({
        talkPage: pageTitle,
        archiveBoxPage: pageTitle,
        directArchivePage: null,
        inactivityDays: 90,
      });
    });

    it('should parse maxArchiveSize with commas', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]|גודל דף ארכיון=100,000}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config?.maxArchiveSize).toBe(100000);
    });

    it('should parse createNewArchive as false when set to לא', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]|יצירת דף ארכיון חדש=לא}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config?.createNewArchive).toBe(false);
    });

    it('should parse archiveDeliveryOnlyMessages when set to כן', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|ארכוב הודעות תפוצה=כן}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config?.archiveDeliveryOnlyMessages).toBe(true);
    });

    it('should parse archive and delete expressions', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|ביטויים לארכוב=ארכיון*|ביטויים למחיקה=מחיקה*}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config).toMatchObject({
        archiveExpressions: 'ארכיון*',
        deleteExpressions: 'מחיקה*',
      });
    });

    it('should parse semicolon-delimited archive and delete expressions', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|ביטויים לארכוב=Archive*; Keep* ;  Other* |ביטויים למחיקה=Delete*; Remove*}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config).toMatchObject({
        archiveExpressions: 'Archive*; Keep* ;  Other*',
        deleteExpressions: 'Delete*; Remove*',
      });
    });

    it('should parse delete delivery template config', () => {
      const pageContent = `{{מחיקת הודעות תפוצה|ימים מתגובה אחרונה=21}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config).toStrictEqual({
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 21,
        archiveBoxPage: '',
        directArchivePage: '',
        maxArchiveSize: Number.MAX_SAFE_INTEGER,
        archiveHeader: '',
        createNewArchive: false,
        archiveDeliveryOnlyMessages: false,
        shouldArchive: false,
      });
    });

    it('should return null when template not found', () => {
      const pageContent = `==דיון==
תוכן ללא תבנית`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config).toBeNull();
    });

    it('should handle direct archive page without wiki link syntax', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=שיחת משתמש:דוגמה/ארכיון 1}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config?.directArchivePage).toBe('שיחת משתמש:דוגמה/ארכיון 1');
    });

    it('should handle template with unnamed parameters', () => {
      const pageContent = `{{בוט ארכוב אוטומטי|[[שיחת משתמש:דוגמה/ארכיון 1]]}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config?.archiveBoxPage).toBe('שיחת משתמש:דוגמה');
      expect(config?.directArchivePage).toBeNull();
    });

    it('should handle template without any parameters', () => {
      const pageContent = `{{בוט ארכוב אוטומטי}}
==דיון==
תוכן`;

      model = UserTalkArchiveBotModel(wikiApi);

      const config = model.getConfigFromPageContent('שיחת משתמש:דוגמה', pageContent);

      expect(config?.archiveBoxPage).toBe('שיחת משתמש:דוגמה');
      expect(config?.directArchivePage).toBeNull();
    });
  });

  describe('direct archive rollover', () => {
    const talkPage = 'שיחת משתמש:דוגמה';
    const archivePrefix = 'משתמש:דוגמה/ארכיון/';
    const archiveHeader = '{{ארכיון}}';
    const updateSummary = '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: עדכון דף ארכיון חדש';
    const testTemplate = (index: number) => `{{תיבת ארכיון אוטומטי|מיקום דף ארכיון אחרון=${archivePrefix}${index}|גודל דף ארכיון=100}}`;
    let pages: Map<string, { content: string; revid: number }>;

    function readConfig(content: string) {
      const config = model.getConfigFromPageContent(talkPage, content);
      if (!config) throw new Error('Missing archive configuration');
      return config;
    }

    beforeEach(() => {
      model = UserTalkArchiveBotModel(wikiApi);
      pages = new Map();
      wikiApi.info.mockImplementation(async ([title]) => {
        const page = pages.get(title);
        return page ? [{ length: Buffer.byteLength(page.content) }] : [{ missing: '' }];
      });
      wikiApi.articleContent.mockImplementation(async (title) => {
        const page = pages.get(title);
        if (!page) throw new Error(`Missing page ${title}`);
        return page;
      });
      wikiApi.create.mockImplementation(async (title, _summary, content) => {
        if (pages.has(title)) throw new Error(`Page already exists: ${title}`);
        pages.set(title, { content, revid: 1 });
      });
      wikiApi.edit.mockImplementation(async (title, _summary, content, baseRevId) => {
        if (pages.get(title)?.revid !== baseRevId) throw new Error(`Edit conflict on ${title}`);
        pages.set(title, { content, revid: baseRevId + 1 });
        return {
          edit: {
            result: 'Success', pageid: 1, title, contentmodel: 'wikitext',
          },
        };
      });
    });

    it.each([
      ['plain title', (title: string) => title],
      ['piped link', (title: string) => `[[${title}|ארכיון]]`],
    ] as const)('advances through archives 15 to 20 with a %s', async (_format, archiveLink) => {
      const paragraphs = Array.from({ length: 6 }, (_, index) => `==דיון ${index}==\n${'x'.repeat(60)}`);
      const template = (index: number) => '{{בוט ארכוב אוטומטי'
        + `|ראש דף ארכיון={{דוגמה|מיקום דף ארכיון אחרון=${archivePrefix}14}}\n`
        + `| מיקום דף ארכיון אחרון = ${archiveLink(`${archivePrefix}${index}`)} \n|גודל דף ארכיון=200}}`;
      const content = [template(14), ...paragraphs].join('\n\n');
      pages.set(talkPage, { content, revid: 1 });
      pages.set(`${archivePrefix}14`, { content: 'x'.repeat(200), revid: 1 });
      const config = readConfig(content);

      await model.archive(config, paragraphs);

      const expectedTitles = [15, 16, 17, 18, 19, 20].map((index) => `${archivePrefix}${index}`);

      expect(wikiApi.create.mock.calls.map(([title]) => title)).toStrictEqual(expectedTitles);
      expect(wikiApi.edit.mock.calls.filter(([, summary]) => summary === updateSummary)
        .map(([, , updatedContent]) => updatedContent.split('\n\n')[0]))
        .toStrictEqual([15, 16, 17, 18, 19, 20].map(template));
      expect(expectedTitles.map((title) => pages.get(title)?.content))
        .toStrictEqual(paragraphs.map((paragraph) => `${config.archiveHeader}\n\n${paragraph}`));
      expect(pages.get(talkPage)?.content).toBe(template(20));
    });

    it.each([19, 20])('handles an already-created archive 20 with the template at %s', async (index) => {
      const paragraph = '==דיון==\nתוכן';
      pages.set(talkPage, { content: `${testTemplate(index)}\n\n${paragraph}`, revid: 1 });
      pages.set(`${archivePrefix}19`, { content: 'x'.repeat(100), revid: 1 });
      pages.set(`${archivePrefix}20`, { content: archiveHeader, revid: 1 });
      await model.archive(readConfig(testTemplate(19)), [paragraph]);

      expect(pages.get(`${archivePrefix}20`)?.content).toBe(`${archiveHeader}\n\n${paragraph}`);
      expect(pages.get(talkPage)?.content).toBe(testTemplate(20));
      expect(wikiApi.edit.mock.calls.filter(([, summary]) => summary === updateSummary)).toHaveLength(20 - index);
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it.each([
      ['changed', testTemplate(21)],
      ['removed', '{{תיבת ארכיון אוטומטי|גודל דף ארכיון=100}}'],
    ])('stops when the archive parameter was %s', async (_change, template) => {
      const paragraph = '==דיון==\nתוכן';
      const content = `${template}\n\n${paragraph}`;
      pages.set(talkPage, { content, revid: 1 });
      pages.set(`${archivePrefix}19`, { content: 'x'.repeat(100), revid: 1 });
      pages.set(`${archivePrefix}20`, { content: archiveHeader, revid: 1 });

      await expect(model.archive(readConfig(testTemplate(19)), [paragraph]))
        .rejects.toThrow('מיקום דף ארכיון אחרון השתנה');

      expect(wikiApi.edit).not.toHaveBeenCalled();
      expect(wikiApi.create).not.toHaveBeenCalled();
      expect(pages.get(talkPage)?.content).toBe(content);
    });
  });

  describe('archive with archive box', () => {
    it('should throw when archive box page content is missing', async () => {
      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      model = UserTalkArchiveBotModel(wikiApi);

      await expect(model.archive(config, ['==Discussion==\nOld\n'])).rejects.toThrow(
        'Missing content for שיחת משתמש:דוגמה/ארכיונים',
      );
    });

    it('should archive to last archive page from archive box', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
* [[/ארכיון 2]] <small>[[Archive naming reference|♪]]</small>
}}`;

      const existingArchiveContent = `{{ארכיון}}

==Old Discussion==
Old content`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: existingArchiveContent, revid: 3 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.edit).toHaveBeenNthCalledWith(
        1,
        'שיחת משתמש:דוגמה/ארכיון 2',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Discussion 1'),
        3,
      );
    });

    it('should create new archive page when size limit is reached', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
* [[/ארכיון 2]]
* [[/ארכיון 3]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: יצירת דף ארכיון חדש',
        '{{ארכיון}}',
      );

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Discussion 1'),
        4,
      );
    });

    it('should not add new page in archive box when it already there', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: יצירת דף ארכיון חדש',
        '{{ארכיון}}',
      );

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיונים',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הוספת דף ארכיון חדש',
        expect.stringContaining('[[שיחת משתמש:דוגמה/ארכיון 2|ארכיון 2]]'),
        2,
      );

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Discussion 1'),
        4,
      );
    });

    it('should create new archive page and update auto archive box when size limit is reached', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון אוטומטי|
* [[/ארכיון 1]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: יצירת דף ארכיון חדש',
        '{{ארכיון}}',
      );

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיונים',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הוספת דף ארכיון חדש',
        expect.stringContaining('[[שיחת משתמש:דוגמה/ארכיון 2|ארכיון 2]]'),
        2,
      );
    });

    it('should use relative link when archive box is on the talk page', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `{{בוט ארכוב אוטומטי|ימים מתגובה אחרונה=14}}
{{תיבת ארכיון|
* [[/ארכיון 1]]
}}
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הוספת דף ארכיון חדש',
        expect.stringContaining('[[/ארכיון 2|ארכיון 2]]'),
        2,
      );
    });

    it('should notify user when archive page name cannot be incremented', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הודעה מבוט הארכוב',
        expect.stringContaining('דף הארכיון'),
        1,
      );
    });

    it('should notify user when archive box is full and createNewArchive is false', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: false,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הודעה מבוט הארכוב',
        expect.stringContaining('הגיע לגודל המקסימלי'),
        1,
      );

      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should handle archive with spaces in number format', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 5]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 6',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: יצירת דף ארכיון חדש',
        '{{ארכיון}}',
      );

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 6',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Discussion 1'),
        4,
      );
    });

    it('should handle multiple paragraphs when creating new archive', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion 1
12:42, 1 בינואר 2025 (IDT)

==Discussion 2==
Old discussion 2
13:42, 2 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [
        `==Discussion 1==
Old discussion 1
12:42, 1 בינואר 2025 (IDT)
`,
        `==Discussion 2==
Old discussion 2
13:42, 2 בינואר 2025 (IDT)
`,
      ]);

      expect(wikiApi.create).toHaveBeenCalledTimes(1);

      const editCalls = (jest.mocked(wikiApi.edit)).mock.calls;
      const archiveBoxUpdate = editCalls.find((call) => call[0] === 'שיחת משתמש:דוגמה/ארכיונים');

      expect(archiveBoxUpdate).toBeDefined();

      const archiveEdits = editCalls.filter((call) => call[0] === 'שיחת משתמש:דוגמה/ארכיון 2');

      expect(archiveEdits.length).toBeGreaterThanOrEqual(1);
    });

    it('should detect link style from existing archive box with multiple links', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון|
# [[/ארכיון 1]]
# [[/ארכיון 2]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      const editCalls = (jest.mocked(wikiApi.edit)).mock.calls;
      const archiveBoxUpdate = editCalls.find((call) => call[0] === 'שיחת משתמש:דוגמה/ארכיונים');

      expect(archiveBoxUpdate).toBeDefined();
      expect(archiveBoxUpdate?.[2]).toContain('\n# [[שיחת משתמש:דוגמה/ארכיון 3|ארכיון 3]]');
    });

    it('should use full page name as display when no slash exists', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון|
* [[ארכיון1]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      const editCalls = (jest.mocked(wikiApi.edit)).mock.calls;
      const archiveBoxUpdate = editCalls.find((call) => call[0] === 'שיחת משתמש:דוגמה/ארכיונים');

      expect(archiveBoxUpdate).toBeDefined();
      expect(archiveBoxUpdate?.[2]).toContain('[[ארכיון2|ארכיון2]]');
    });

    it('should fallback to # prefix when archive box has no prefix', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = '{{תיבת ארכיון|[[ארכיון1]]}}';

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      const editCalls = (jest.mocked(wikiApi.edit)).mock.calls;
      const archiveBoxUpdate = editCalls.find((call) => call[0] === 'שיחת משתמש:דוגמה/ארכיונים');

      expect(archiveBoxUpdate).toBeDefined();
      expect(archiveBoxUpdate?.[2]).toContain('\n#[[ארכיון2|ארכיון2]]');
    });

    it('should use existing new archive when it already exists', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;

      const newArchiveContent = `{{ארכיון}}

==Some old content==`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: newArchiveContent, revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.create).not.toHaveBeenCalled();
      expect(wikiApi.edit).toHaveBeenCalledWith(
        config.archiveBoxPage,
        expect.any(String),
        expect.stringContaining('[[שיחת משתמש:דוגמה/ארכיון 2|ארכיון 2]]'),
        2,
      );
      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Discussion 1'),
        4,
      );
    });

    it('should handle error when archive template not found', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const archiveBoxContent = 'No archive box template here';

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הודעה מבוט הארכוב',
        expect.stringContaining('תיבת ארכיון לא נמצאה'),
        1,
      );
    });

    it('should handle error when archive box content is empty', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));
      const archiveBoxContent = '{{תיבת ארכיון}}';

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });

      // NEW: updateArchiveBoxWithNewPage (Archive 1) - explicit call
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });

      // performArchive checks:
      // 1. getPageInfo(archiveTitle) -> 'שיחת משתמש:דוגמה/ארכיון 1'
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);

      // 2. archiveParagraphs checks if archive exists
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);

      // 3. archiveParagraphs gets talk page content
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'talk page content\n==Discussion 1==\nOld\n12:42, 1 בינואר 2025 (IDT)', revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`==Discussion 1==
Old
12:42, 1 בינואר 2025 (IDT)`]);

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('{{ארכיון}}'),
      );

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.not.stringContaining('Discussion 1'),
        1,
        undefined,
        true,
      );

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיונים',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הוספת דף ארכיון חדש',
        expect.stringContaining('[[שיחת משתמש:דוגמה/ארכיון 1|ארכיון 1]]'),
        2,
      );
    });

    it('should handle overflow when archive box content is empty', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));
      const archiveBoxContent = '{{תיבת ארכיון}}';

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 10,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      const p1 = '==Discussion 1==\nOld\n12:42, 1 בינואר 2025 (IDT)';
      const p2 = '==Discussion 2==\nOld\n12:42, 1 בינואר 2025 (IDT)';

      // 1. getArchiveTitleFromBox
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });

      // 2. updateArchiveBoxWithNewPage (Archive 1)
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });

      // performArchive starts
      // 3. getPageInfo(Archive 1) -> missing
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);

      // 4. archiveParagraphs(Archive 1): existingArchiveContent
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);

      // 5. archiveParagraphs(Archive 1): getContent(talkPage)
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: `${p1}\n\n${p2}`, revid: 1 });

      // 6. handleArchiveOverflow(Archive 1): createNextArchivePage(Archive 1) -> pageExists(Archive 2)
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);

      // 7. createNextArchivePage: onNewArchiveCreated -> updateArchiveBoxWithNewPage(Archive 2)
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{תיבת ארכיון|[[/ארכיון 1|ארכיון 1]]}}', revid: 3 });

      // 8. Next getPageInfo(Archive 2)
      wikiApi.info.mockResolvedValueOnce([{ length: 11 }]);

      // 9. archiveParagraphs(Archive 2): existingArchiveContent
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 10 });

      // 10. archiveParagraphs(Archive 2): getContent(talkPage)
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: `${p2}`, revid: 4 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [p1, p2]);

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        expect.any(String),
        expect.stringContaining(p1),
      );
      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        expect.any(String),
        expect.stringContaining('{{ארכיון}}'),
      );
      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיונים',
        expect.any(String),
        expect.stringContaining('[[שיחת משתמש:דוגמה/ארכיון 2|ארכיון 2]]'),
        3,
      );
    });

    it('should handle error when no active archive found', async () => {
      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'talk page content', revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`==Discussion 1==
Old discussion
`]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הודעה מבוט הארכוב',
        expect.stringContaining('לא נמצא דף ארכיון פעיל'),
        1,
      );
    });
  });

  describe('archive with direct page', () => {
    it('should archive to direct page', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const existingArchiveContent = `{{ארכיון}}

==Old Discussion==
Old content`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: existingArchiveContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: existingArchiveContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Discussion 1'),
        2,
      );
    });

    it('should auto-increment and create new archive when direct archive exceeds size limit', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]}}
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 10 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 3 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: יצירת דף ארכיון חדש',
        '{{ארכיון}}',
      );

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: עדכון דף ארכיון חדש',
        expect.stringContaining('שיחת משתמש:דוגמה/ארכיון 2'),
        1,
      );
    });

    it('should notify user when direct archive is full and createNewArchive is false', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]}}
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: false,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הודעה מבוט הארכוב',
        expect.stringContaining('הגיע לגודל המקסימלי'),
        1,
      );

      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should create new direct archive page if it does not exist', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('{{ארכיון}}'),
      );
    });

    it('should not read archive box page when direct archive page is configured', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.articleContent.mock.calls.flat()).not.toContain('שיחת משתמש:דוגמה/ארכיונים');
    });

    it('should notify user when direct archive name cannot be incremented', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון]]}}
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון',
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הודעה מבוט הארכוב',
        expect.stringContaining('לא ניתן ליצור דף חדש אוטומטית'),
        1,
      );
    });

    it('should throw when neither archive box nor direct page is provided', async () => {
      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: null,
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      model = UserTalkArchiveBotModel(wikiApi);

      await expect(model.archive(config, ['==Discussion==\nContent\n']))
        .rejects.toThrow('Either archive box page or direct archive page must be provided');
    });

    it('should use existing new archive when direct archive exceeds size limit', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]}}
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;
      const newArchiveContent = '{{ארכיון}}';

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: newArchiveContent, revid: 10 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 3 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      expect(wikiApi.create).not.toHaveBeenCalled();

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        expect.any(String),
        expect.stringContaining('Discussion 1'),
        10,
      );
    });

    it('should throw when template is missing during direct archive update', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageWithoutTemplate = `==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageWithoutTemplate, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await expect(model.archive(config, [`
==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`])).rejects.toThrow('תבנית בוט ארכוב אוטומטי לא נמצאה');
    });
  });

  describe('archive error handling', () => {
    it('should throw error when both archiveBoxPage and directArchivePage are null', async () => {
      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: null,
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      model = UserTalkArchiveBotModel(wikiApi);

      await expect(
        model.archive(config, [`==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]),
      ).rejects.toThrow('Either archive box page or direct archive page must be provided');
    });

    it('should handle error when archive box update fails due to missing template', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const archiveBoxContent = '{{תיבת ארכיון|\n* [[/ארכיון 1]]\n}}';

      const archiveBoxNoTemplate = 'No template here';

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 50001 }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxNoTemplate, revid: 4 });

      model = UserTalkArchiveBotModel(wikiApi);

      await expect(
        model.archive(config, [`==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]),
      ).rejects.toThrow('תיבת ארכיון לא נמצאה');
    });

    it('should log error when notification fails', async () => {
      const archiveBoxContent = 'No archive box template';

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.articleContent.mockRejectedValueOnce(new Error('Failed to get talk page'));

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, ['==Discussion 1==\nOld discussion\n']);

      expect(loggerLogErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to notify user'),
      );
    });

    it('should skip notification if bot message already exists on page', async () => {
      const archiveBoxContent = 'No archive box template';

      const talkPageWithBotMessage = `
==Some discussion==
Content

== הודעה מבוט הארכוב ==
Previous message from bot
`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageWithBotMessage, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, ['==Discussion 1==\nOld discussion\n']);

      expect(loggerLogWarningSpy).toHaveBeenCalledWith(
        expect.stringContaining('Skipping notification'),
      );

      expect(wikiApi.edit).not.toHaveBeenCalled();
    });
  });

  describe('getLastActiveArchiveLink edge cases', () => {
    it('should handle archive link without slash prefix', async () => {
      const archiveBoxContent = `{{תיבת ארכיון|
* [[ארכיון מלא]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'old content', revid: 3 });
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'talk page', revid: 4 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, ['==Discussion==\nOld\n']);

      expect(wikiApi.info).toHaveBeenCalledWith(['ארכיון מלא']);
    });
  });

  describe('archive with size checks', () => {
    it('should handle null existing archive content when checking size with archive box', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ length: 0 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'existing archive', revid: 3 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'talk page', revid: 4 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, ['==Discussion==\nOld\n12:42, 1 בינואר 2025 (IDT)\n']);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        expect.any(String),
        expect.stringContaining('==Discussion=='),
        3,
      );
    });

    it('should handle null existing direct archive content when checking size', async () => {
      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון',
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'talk page', revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, ['==Discussion==\nOld\n']);

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון',
        expect.any(String),
        expect.stringContaining('{{ארכיון}}'),
      );
    });

    it('should handle empty paragraphs when creating new archive', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;

      const existingArchiveContent = 'x'.repeat(50001);

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: existingArchiveContent, revid: 3 });
      wikiApi.articleContent.mockResolvedValueOnce({ content: '', revid: 0 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, []);

      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should split large content across multiple archives when content exceeds max size', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;

      const talkPageContent = `==Discussion 1==
Old discussion 1
12:42, 1 בינואר 2025 (IDT)

==Discussion 2==
Old discussion 2
12:42, 1 בינואר 2025 (IDT)

==Discussion 3==
Old discussion 3
12:42, 1 בינואר 2025 (IDT)
`;

      const largeParagraph1 = `==Discussion 1==\n${'x'.repeat(30000)}\n12:42, 1 בינואר 2025 (IDT)\n`;
      const largeParagraph2 = `==Discussion 2==\n${'y'.repeat(30000)}\n12:42, 1 בינואר 2025 (IDT)\n`;
      const largeParagraph3 = `==Discussion 3==\n${'z'.repeat(30000)}\n12:42, 1 בינואר 2025 (IDT)\n`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: 'שיחת משתמש:דוגמה/ארכיונים',
        directArchivePage: null,
        maxArchiveSize: 50000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);

      wikiApi.info.mockResolvedValueOnce([{ length: 40000 }]);

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'x'.repeat(40000), revid: 3 });

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });

      wikiApi.info.mockResolvedValueOnce([{ length: 15 }]);

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 4 });

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });

      wikiApi.info.mockResolvedValueOnce([{ length: 15 }]);

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '{{ארכיון}}', revid: 5 });

      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [largeParagraph1, largeParagraph2, largeParagraph3]);

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: יצירת דף ארכיון חדש',
        '{{ארכיון}}',
      );

      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 3',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: יצירת דף ארכיון חדש',
        '{{ארכיון}}',
      );

      const editCalls = (jest.mocked(wikiApi.edit)).mock.calls;
      const archive1Edits = editCalls.filter((call) => call[0] === 'שיחת משתמש:דוגמה/ארכיון 1');
      const archive2Edits = editCalls.filter((call) => call[0] === 'שיחת משתמש:דוגמה/ארכיון 2');
      const archive3Edits = editCalls.filter((call) => call[0] === 'שיחת משתמש:דוגמה/ארכיון 3');

      expect(archive1Edits.length).toBeGreaterThan(0);
      expect(archive2Edits.length).toBeGreaterThan(0);
      expect(archive3Edits.length).toBeGreaterThan(0);
    });

    it('should archive large paragraphs even if they exceed max size', async () => {
      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 1000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      const hugeParagraph = `==Discussion==\n${'x'.repeat(2000)}\n`;
      const talkPageContent = '==Discussion==\nContent\n';

      wikiApi.info.mockResolvedValueOnce([{ length: 100 }]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: '', revid: 1 });
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [hugeParagraph]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining(hugeParagraph.trim()),
        1,
      );
    });

    it('should notify when createNewArchive is false and more content remains after first batch', async () => {
      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 100,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: false,
        shouldArchive: true,
      };

      const paragraph1 = '==Discussion 1==\nContent 1\n';
      const paragraph2 = '==Discussion 2==\nContent 2\n';
      const talkPageContent = '==Discussion==\nContent\n';

      wikiApi.info.mockResolvedValueOnce([{ length: 50 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'existing', revid: 3 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [paragraph1, paragraph2]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הודעה מבוט הארכוב',
        expect.stringContaining('הגיע לגודל המקסימלי ויש עוד תוכן לארכוב'),
        1,
      );
    });

    it('should notify when archive name cannot be incremented during batching', async () => {
      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון',
        maxArchiveSize: 100,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      const paragraph1 = '==Discussion 1==\nContent 1\n';
      const paragraph2 = '==Discussion 2==\nContent 2\n';
      const talkPageContent = '==Discussion==\nContent\n';

      wikiApi.info.mockResolvedValueOnce([{ length: 50 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'existing', revid: 3 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [paragraph1, paragraph2]);

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הודעה מבוט הארכוב',
        expect.stringContaining('לא ניתן ליצור דף חדש אוטומטית'),
        1,
      );
    });

    it('should use existing new archive when it already exists during batching', async () => {
      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 100,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      const paragraph1 = '==Discussion 1==\nContent 1\n';
      const paragraph2 = '==Discussion 2==\nContent 2\n';
      const talkPageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=${config.directArchivePage}}}\n\n${paragraph1}\n${paragraph2}`;

      wikiApi.info.mockResolvedValueOnce([{ length: 50 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'existing', revid: 3 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{ length: 50 }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: 'existing2', revid: 4 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [paragraph1, paragraph2]);

      expect(wikiApi.create).not.toHaveBeenCalled();
      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 2',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Discussion 2'),
        4,
      );
    });
  });

  describe('archive general', () => {
    it('should not archive when no paragraphs provided', async () => {
      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, []);

      expect(wikiApi.create).not.toHaveBeenCalled();
      expect(wikiApi.edit).not.toHaveBeenCalled();
    });

    it('should clean up multiple newlines in source page', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const talkPageContent = `==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)

==Discussion 2==
Still active content

==Discussion 3==
More content`;

      const config = {
        talkPage: 'שיחת משתמש:דוגמה',
        inactivityDays: 14,
        archiveBoxPage: null,
        directArchivePage: 'שיחת משתמש:דוגמה/ארכיון 1',
        maxArchiveSize: 150000,
        archiveHeader: '{{ארכיון}}',
        createNewArchive: true,
        shouldArchive: true,
      };

      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: talkPageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.archive(config, [`==Discussion 1==
Old discussion
12:42, 1 בינואר 2025 (IDT)
`]);

      const editCalls = (jest.mocked(wikiApi.edit)).mock.calls;
      const sourceEditCall = editCalls.find((call) => call[0] === 'שיחת משתמש:דוגמה');

      expect(sourceEditCall).toBeDefined();
      expect(sourceEditCall?.[2]).not.toMatch(/\n\n\n/);
    });
  });

  describe('splitExpressions', () => {
    it('should return an empty list for empty input', () => {
      expect(splitExpressions()).toStrictEqual([]);
    });

    it('should split and trim semicolon-delimited expressions', () => {
      expect(splitExpressions('Alpha*; Beta* ; ;Gamma*')).toStrictEqual(['Alpha*', 'Beta*', 'Gamma*']);
    });
  });

  describe('archive content helpers', () => {
    it('should remove a cached paragraph after earlier batches normalized its newlines', () => {
      const cachedParagraph = `==Discussion==
Content


{{הועבר|סוף}}
`;
      const currentContent = `==Discussion==
Content

{{הועבר|סוף}}

==Active discussion==
Active content`;

      expect(removeParagraphsFromContent(currentContent, [cachedParagraph])).toBe(`
==Active discussion==
Active content`);
    });

    it('should measure archive batches using UTF-8 bytes including paragraph separators', () => {
      const firstParagraph = 'א'.repeat(4);
      const secondParagraph = 'ב'.repeat(4);

      expect(collectBatchForArchive([firstParagraph, secondParagraph], 0, 10)).toStrictEqual({
        batch: [firstParagraph],
        remaining: [secondParagraph],
      });
    });

    it('should preserve an HTML break used between archive links', () => {
      const talkPage = 'שיחת ויקיפדיה:קטגוריה';
      const parameter = `
[[שיחת ויקיפדיה:קטגוריה/ארכיון לפי נושאים|ארכיון לפי נושאים]]<br />[[/ארכיון 1/]]<br />[[/ארכיון 2/]]<br />[[/ארכיון 3/]]<br />[[/ארכיון 4/]]<br />[[/ארכיון 5|ארכיון 5]]`;

      expect(addArchiveLinkToParameter(
        parameter,
        talkPage,
        talkPage,
        `${talkPage}/ארכיון 6`,
      )).toBe(`${parameter}<br />[[/ארכיון 6|ארכיון 6]]`);
    });

    it('should recognize an existing relative archive link on a nested talk page', () => {
      const talkPage = 'שיחת ויקיפדיה:מדריך לעיצוב ערכים/ביוגרפיות';
      const parameter = `
#[[/ארכיון 1|ארכיון 1]]
#[[/ארכיון 2|ארכיון 2]]`;

      expect(addArchiveLinkToParameter(
        parameter,
        talkPage,
        talkPage,
        `${talkPage}/ארכיון 2`,
      )).toBe(parameter);
    });

    it('should infer archive separators without using adjacent reference links', () => {
      const talkPage = 'שיחת משתמש:דוגמה';
      const parameter = `
#[[/ארכיון 5|שם חמישי]] <small>[[מקור חמישי|♪]]</small>
#[[/ארכיון 6|שם שישי]] <small>[[מקור שישי|♪]]</small>`;

      expect(addArchiveLinkToParameter(
        parameter,
        talkPage,
        talkPage,
        `${talkPage}/ארכיון 7`,
      )).toBe(`${parameter}
#[[/ארכיון 7|ארכיון 7]]`);
    });

    it('should preserve whitespace between inline archive links', () => {
      const talkPage = 'שיחת משתמש:דוגמה';
      const parameter = '[[/ארכיון 1]] [[/ארכיון 2]]';

      expect(addArchiveLinkToParameter(
        parameter,
        talkPage,
        talkPage,
        `${talkPage}/ארכיון 3`,
      )).toBe(`${parameter} [[/ארכיון 3|ארכיון 3]]`);
    });
  });

  describe('run', () => {
    it('should archive legacy signatures while retaining discussions with recent replies', async () => {
      fakerTimers.setSystemTime(new Date('2026-09-02T13:00:00Z'));

      const talkPage = 'שיחת ויקיפדיה:כללים לתעתיק מערבית';
      const archivePage = `${talkPage}/ארכיון 1`;
      const legacyDiscussion = '==Legacy discussion==\n05:54, 16 דצמבר 2005 (UTC)';
      const modernDiscussion = '==Inactive modern discussion==\n12:00, 1 בינואר 2026 (IST)';
      const activeDiscussion = `==Active discussion==
05:54, 16 דצמבר 2005 (UTC)
12:00, 1 בספטמבר 2026 (IDT)`;
      const header = `{{בוט ארכוב אוטומטי|ימים מתגובה אחרונה=90|מיקום דף ארכיון אחרון=${archivePage}}}`;
      const pageContent = `${header}
${legacyDiscussion}
${modernDiscussion}
${activeDiscussion}`;

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, talkPage)];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      const pages: Record<string, { content: string; revid: number }> = {
        [talkPage]: { content: pageContent, revid: 1 },
        [archivePage]: { content: '{{ארכיון}}', revid: 2 },
        'ויקיפדיה:בוט/ארכוב פסקאות ללא תאריך': { content: '', revid: 3 },
      };
      wikiApi.articleContent.mockImplementation(async (title) => pages[title]);
      model = UserTalkArchiveBotModel(wikiApi);

      wikiApi.articleContentAt.mockResolvedValue({ content: pageContent, revid: 1 });
      await model.run();

      const archiveEdit = wikiApi.edit.mock.calls.find(([title]) => title === archivePage);

      expect(wikiApi.edit).toHaveBeenCalledTimes(2);
      expect(wikiApi.edit).toHaveBeenCalledWith(
        archivePage,
        expect.any(String),
        expect.stringContaining(legacyDiscussion),
        2,
      );
      expect(wikiApi.edit).toHaveBeenCalledWith(
        talkPage,
        expect.any(String),
        `${header}\n${activeDiscussion}`,
        1,
        undefined,
        true,
      );
      expect(archiveEdit?.[2]).toContain(modernDiscussion);
      expect(archiveEdit?.[2]).not.toContain(activeDiscussion);
    });

    it('should finish each page before starting the next across batches and templates', async () => {
      fakerTimers.setSystemTime(new Date('2026-04-21T00:00:00Z'));
      const templates = ['בוט ארכוב אוטומטי', 'תיבת ארכיון אוטומטי', 'מחיקת הודעות תפוצה'];
      const pagesByTemplate = templates.map((template, templateIndex) => [1, 2, 3].map((pageIndex) => {
        const title = `שיחת משתמש:דוגמה ${templateIndex}-${pageIndex}`;
        const content = `{{${template}}}\n==חדשופדיה 2025 שבוע 1==\nתוכן`;
        return convertContentToWikiPage(content, templateIndex * 3 + pageIndex, title);
      }));
      const pages = pagesByTemplate.flat();
      const events: string[] = [];

      wikiApi.getArticlesWithTemplate.mockImplementation(async function* generator(template) {
        const templatePages = pagesByTemplate[templates.indexOf(template)];
        yield templatePages.slice(0, 2);
        yield templatePages.slice(2);
      });
      wikiApi.articleContent.mockImplementation(async (title) => {
        events.push(`start:${title}`);
        return { content: '{{מחיקת הודעות תפוצה}}\n==חדשופדיה 2025 שבוע 1==\nתוכן', revid: 1 };
      });
      wikiApi.edit.mockImplementation(async (title) => {
        await new Promise<void>((resolve) => { setTimeout(resolve, 1); });
        events.push(`finish:${title}`);
        return {
          edit: {
            result: 'Success', pageid: 1, title, contentmodel: 'wikitext',
          },
        };
      });
      model = UserTalkArchiveBotModel(wikiApi);

      wikiApi.articleContentAt.mockResolvedValue({ content: '{{מחיקת הודעות תפוצה}}\n==חדשופדיה 2025 שבוע 1==\nתוכן', revid: 1 });
      const run = model.run();
      await jest.runAllTimersAsync();
      await run;

      expect(events).toStrictEqual(pages.flatMap(({ title }) => [`start:${title}`, `finish:${title}`]));
      expect(wikiApi.edit).toHaveBeenCalledTimes(pages.length);
      expect(loggerLogErrorSpy).not.toHaveBeenCalled();
    });

    it('should process pages from generator and archive old discussions', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|מיקום תבנית תיבת ארכיון=[[שיחת משתמש:דוגמה/ארכיונים]]}}
{{תיבת ארכיון|[[שיחת משתמש:דוגמה/ארכיון 1]]}}
==דיון ישן==
תוכן ישן
12:42, 1 בינואר 2025 (IDT)`;

      const archiveBoxContent = '{{תיבת ארכיון|[[שיחת משתמש:דוגמה/ארכיון 1]]}}';

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: pageContent, revid: 1 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 });
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]);
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: pageContent, revid: 3 });

      model = UserTalkArchiveBotModel(wikiApi);

      wikiApi.articleContentAt.mockResolvedValue({ content: pageContent, revid: 1 });
      await model.run();

      expect(wikiApi.getArticlesWithTemplate).toHaveBeenCalledWith('בוט ארכוב אוטומטי', undefined, 'תבנית', '*');
      expect(wikiApi.create).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        expect.any(String),
        expect.any(String),
      );
    });

    it('should skip pages without content', async () => {
      async function* mockGenerator() {
        yield [{
          pageid: 1,
          ns: 3,
          title: 'שיחת משתמש:דוגמה',
          extlinks: [],
        }];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      model = UserTalkArchiveBotModel(wikiApi);

      await model.run();

      expect(loggerLogWarningSpy).toHaveBeenCalledWith('No content found for שיחת משתמש:דוגמה');
    });

    it('should skip pages with content but without valid config', async () => {
      const pageContent = `==דיון==
תוכן ללא תבנית`;

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      model = UserTalkArchiveBotModel(wikiApi);

      await model.run();

      expect(loggerLogWarningSpy).toHaveBeenCalledWith('No valid config found for שיחת משתמש:דוגמה');
    });

    it('should continue processing the next page after a page fails', async () => {
      const pageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]}}
==דיון==
תוכן`;

      async function* mockGenerator() {
        yield [
          convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה'),
          convertContentToWikiPage(pageContent, 124, 'שיחת משתמש:הבא'),
        ];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      wikiApi.info.mockRejectedValueOnce(new Error('API Error'));
      model = UserTalkArchiveBotModel(wikiApi);

      await model.run();

      expect(loggerLogErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to process שיחת משתמש:דוגמה: Error: API Error'),
      );
      expect(loggerLogErrorSpy).toHaveBeenCalledTimes(1);
      expect(wikiApi.articleContent).toHaveBeenCalledTimes(1);
      expect(wikiApi.articleContent).toHaveBeenCalledWith('שיחת משתמש:הבא');
    });

    it('should process pages with no archivable paragraphs without archiving', async () => {
      fakerTimers.setSystemTime(new Date('2025-02-01T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]}}
==דיון חדש==
תוכן חדש
12:42, 30 בינואר 2025 (IDT)`;

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      wikiApi.articleContent.mockResolvedValue({ content: pageContent, revid: 1 });
      model = UserTalkArchiveBotModel(wikiApi);

      await model.run();

      expect(wikiApi.create).not.toHaveBeenCalled();
      expect(wikiApi.edit).not.toHaveBeenCalled();
    });

    it('should skip archiving regular and no-archive paragraphs for delete-delivery template', async () => {
      fakerTimers.setSystemTime(new Date('2026-04-21T00:00:00Z'));
      const pageContent = `{{מחיקת הודעות תפוצה|ימים מתגובה אחרונה=14}}
==דיון חסום==
{{לא לארכוב}}
12:00, 1 בינואר 2026 (IDT)

==דיון רגיל==
תוכן כללי
12:00, 1 בינואר 2026 (IDT)`;

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: pageContent, revid: 11 });
      model = UserTalkArchiveBotModel(wikiApi);

      await model.run();

      expect(wikiApi.edit).not.toHaveBeenCalled();
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should delete inactive newsletter by year-week header for delete-delivery template', async () => {
      fakerTimers.setSystemTime(new Date('2026-04-21T00:00:00Z'));
      const pageContent = `{{מחיקת הודעות תפוצה|ימים מתגובה אחרונה=14}}
==חדשופדיה 2025 שבוע 1==
תוכן`;

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: pageContent, revid: 12 });
      model = UserTalkArchiveBotModel(wikiApi);

      wikiApi.articleContentAt.mockResolvedValue({ content: pageContent, revid: 1 });
      await model.run();

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: מחיקת הודעות תפוצה ללא ארכוב',
        expect.any(String),
        12,
        undefined,
        true,
      );
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should delete message-delivery-only paragraph without archiving by default', async () => {
      fakerTimers.setSystemTime(new Date('2026-04-21T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]}}
==Notification==
[[משתמש:MediaWiki message delivery]] delivered a message.
12:00, 1 בינואר 2026 (IDT)`;

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: pageContent, revid: 99 });
      model = UserTalkArchiveBotModel(wikiApi);

      wikiApi.articleContentAt.mockResolvedValue({ content: pageContent, revid: 1 });
      await model.run();

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: מחיקת הודעות תפוצה ללא ארכוב',
        expect.not.stringContaining('MediaWiki message delivery'),
        99,
        undefined,
        true,
      );
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should not delete message-delivery-only paragraph before inactivity period', async () => {
      fakerTimers.setSystemTime(new Date('2026-01-10T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]|ימים מתגובה אחרונה=30}}
==Notification==
[[משתמש:MediaWiki message delivery]] delivered a message.
12:00, 1 בינואר 2026 (IDT)`;

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: pageContent, revid: 100 });
      model = UserTalkArchiveBotModel(wikiApi);

      await model.run();

      expect(wikiApi.edit).not.toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: מחיקת הודעות תפוצה ללא ארכוב',
        expect.any(String),
        expect.any(Number),
      );
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should archive delivery message when ארכוב הודעות תפוצה=כן', async () => {
      fakerTimers.setSystemTime(new Date('2026-04-21T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|מיקום תבנית תיבת ארכיון=[[שיחת משתמש:דוגמה/ארכיונים]]|ארכוב הודעות תפוצה=כן}}
==Notification==
[[משתמש:MediaWiki message delivery]] delivered a message.
12:00, 1 בינואר 2026 (IDT)`;

      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      wikiApi.info.mockResolvedValueOnce([{}]); // latest talk page exists
      wikiApi.articleContent.mockResolvedValueOnce({ content: pageContent, revid: 100 }); // latest talk page content
      wikiApi.info.mockResolvedValueOnce([{}]); // archive box exists
      wikiApi.articleContent.mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 }); // archive box content
      wikiApi.info.mockResolvedValueOnce([{}]); // archive page exists
      wikiApi.info.mockResolvedValueOnce([{ missing: '' }]); // archive page content missing => create
      wikiApi.info.mockResolvedValueOnce([{}]); // talk page exists before removal
      wikiApi.articleContent.mockResolvedValueOnce({ content: pageContent, revid: 100 }); // talk page content for removal

      model = UserTalkArchiveBotModel(wikiApi);

      wikiApi.articleContentAt.mockResolvedValue({ content: pageContent, revid: 1 });
      await model.run();

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('MediaWiki message delivery'),
        expect.any(Number),
      );
      expect(wikiApi.edit).not.toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: מחיקת הודעות תפוצה ללא ארכוב',
        expect.any(String),
        expect.any(Number),
      );
    });

    it('should skip processPage when title is תבנית:תיבת ארכיון אוטומטי', async () => {
      async function* mockGenerator() {
        yield [convertContentToWikiPage('some content', 123, 'תבנית:תיבת ארכיון אוטומטי')];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      model = UserTalkArchiveBotModel(wikiApi);

      await model.run();

      expect(wikiApi.articleContent).not.toHaveBeenCalled();
    });

    it('should archive only paragraphs that match ביטויים לארכוב', async () => {
      fakerTimers.setSystemTime(new Date('2026-04-21T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|מיקום תבנית תיבת ארכיון=[[שיחת משתמש:דוגמה/ארכיונים]]|ביטויים לארכוב=Archive*|ימים מתגובה אחרונה=14}}
==Archive me==
This should be archived
12:00, 1 בינואר 2026 (IDT)

==Keep me==
This should stay
12:00, 1 בינואר 2026 (IDT)`;
      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;
      const archivePageContent = `{{ארכיון}}

==Existing==
Content`;
      async function* emptyGenerator() {
        yield [];
      }

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate
        .mockReturnValueOnce(mockGenerator())
        .mockReturnValueOnce(emptyGenerator())
        .mockReturnValueOnce(emptyGenerator());
      wikiApi.info
        .mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([{ length: 100 }])
        .mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([{}]);
      wikiApi.articleContent
        .mockResolvedValueOnce({ content: pageContent, revid: 1 })
        .mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 })
        .mockResolvedValueOnce({ content: archivePageContent, revid: 3 })
        .mockResolvedValueOnce({ content: pageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      wikiApi.articleContentAt.mockResolvedValue({ content: pageContent, revid: 1 });
      await model.run();

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Archive me'),
        3,
      );
      expect(wikiApi.edit).not.toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: מחיקת הודעות תפוצה ללא ארכוב',
        expect.any(String),
        expect.any(Number),
      );
      expect(wikiApi.edit).not.toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        expect.any(String),
        expect.stringContaining('Keep me'),
        expect.any(Number),
      );
    });

    it('should archive paragraphs that match any semicolon-delimited archive expression', async () => {
      fakerTimers.setSystemTime(new Date('2026-04-21T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|מיקום תבנית תיבת ארכיון=[[שיחת משתמש:דוגמה/ארכיונים]]|ביטויים לארכוב=Archive*; Keep*;Other*|ימים מתגובה אחרונה=14}}
==Archive me==
This should be archived
12:00, 1 בינואר 2026 (IDT)

==Keep me==
This should also be archived
12:00, 1 בינואר 2026 (IDT)

==Leave me==
This should stay
12:00, 1 בינואר 2026 (IDT)`;
      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;
      const archivePageContent = `{{ארכיון}}

==Existing==
Content`;
      async function* emptyGenerator() {
        yield [];
      }

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate
        .mockReturnValueOnce(mockGenerator())
        .mockReturnValueOnce(emptyGenerator())
        .mockReturnValueOnce(emptyGenerator());
      wikiApi.info
        .mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([{ length: 100 }])
        .mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([{}]);
      wikiApi.articleContent
        .mockResolvedValueOnce({ content: pageContent, revid: 1 })
        .mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 })
        .mockResolvedValueOnce({ content: archivePageContent, revid: 3 })
        .mockResolvedValueOnce({ content: pageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      wikiApi.articleContentAt.mockResolvedValue({ content: pageContent, revid: 1 });
      await model.run();

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Archive me'),
        3,
      );
      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Keep me'),
        3,
      );
      expect(wikiApi.edit).not.toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        expect.any(String),
        expect.stringContaining('Leave me'),
        expect.any(Number),
      );
    });

    it('should ignore an archive expression list that only contains semicolons', async () => {
      fakerTimers.setSystemTime(new Date('2026-04-21T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|מיקום תבנית תיבת ארכיון=[[שיחת משתמש:דוגמה/ארכיונים]]|ביטויים לארכוב= ; |ימים מתגובה אחרונה=14}}
==Archive me==
This should stay archived only if the filter is valid
12:00, 1 בינואר 2026 (IDT)`;
      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;
      async function* emptyGenerator() {
        yield [];
      }

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate
        .mockReturnValueOnce(mockGenerator())
        .mockReturnValueOnce(emptyGenerator())
        .mockReturnValueOnce(emptyGenerator());
      wikiApi.info
        .mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([{ length: 100 }])
        .mockResolvedValueOnce([{}]);
      wikiApi.articleContent
        .mockResolvedValueOnce({ content: pageContent, revid: 1 })
        .mockResolvedValueOnce({ content: archiveBoxContent, revid: 2 })
        .mockResolvedValueOnce({ content: pageContent, revid: 1 });

      model = UserTalkArchiveBotModel(wikiApi);

      await model.run();

      expect(wikiApi.edit).not.toHaveBeenCalled();
    });

    it('should delete only paragraphs that match ביטויים למחיקה', async () => {
      fakerTimers.setSystemTime(new Date('2026-04-21T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=[[שיחת משתמש:דוגמה/ארכיון 1]]|ביטויים למחיקה=Delete*|ימים מתגובה אחרונה=14}}
==Delete me==
This should be deleted
12:00, 1 בינואר 2026 (IDT)

==Keep me==
This should stay
12:00, 1 בינואר 2026 (IDT)`;
      async function* emptyGenerator() {
        yield [];
      }

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate
        .mockReturnValueOnce(mockGenerator())
        .mockReturnValueOnce(emptyGenerator())
        .mockReturnValueOnce(emptyGenerator());
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: pageContent, revid: 11 });

      model = UserTalkArchiveBotModel(wikiApi);

      wikiApi.articleContentAt.mockResolvedValue({ content: pageContent, revid: 1 });
      await model.run();

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: מחיקת הודעות תפוצה ללא ארכוב',
        expect.not.stringContaining('Delete me'),
        11,
        undefined,
        true,
      );
      expect(wikiApi.create).not.toHaveBeenCalled();
      expect(wikiApi.edit).not.toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        expect.any(String),
        expect.any(String),
        expect.any(Number),
      );
    });

    it('should use the special delete summary for ויקיפדיה:לוח מודעות', async () => {
      fakerTimers.setSystemTime(new Date('2026-04-21T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|ביטויים למחיקה=*|ימים מתגובה אחרונה=14}}
==Old notice==
This should be deleted
12:00, 1 בינואר 2026 (IDT)`;
      async function* emptyGenerator() {
        yield [];
      }

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'ויקיפדיה:לוח מודעות')];
      }

      wikiApi.getArticlesWithTemplate
        .mockReturnValueOnce(mockGenerator())
        .mockReturnValueOnce(emptyGenerator())
        .mockReturnValueOnce(emptyGenerator());
      wikiApi.info.mockResolvedValueOnce([{}]);
      wikiApi.articleContent.mockResolvedValueOnce({ content: pageContent, revid: 12 });

      model = UserTalkArchiveBotModel(wikiApi);

      wikiApi.articleContentAt.mockResolvedValue({ content: pageContent, revid: 1 });
      await model.run();

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'ויקיפדיה:לוח מודעות',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: מחיקת הודעות ישנות מלוח המודעות',
        expect.not.stringContaining('Old notice'),
        12,
        undefined,
        true,
      );
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('should archive a tracked undated paragraph during run', async () => {
      fakerTimers.setSystemTime(new Date('2026-02-01T00:00:00Z'));

      const pageContent = `{{בוט ארכוב אוטומטי|מיקום תבנית תיבת ארכיון=[[שיחת משתמש:דוגמה/ארכיונים]]|ימים מתגובה אחרונה=14}}
==Discussion 1==
No signature here`;
      const archiveBoxContent = `{{תיבת ארכיון|
* [[/ארכיון 1]]
}}`;
      const trackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| שיחת משתמש:דוגמה || Discussion 1 || 2026-01-01
|}`;

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, 'שיחת משתמש:דוגמה')];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      wikiApi.info.mockResolvedValue([{}]);
      wikiApi.articleContent
        .mockResolvedValueOnce({ content: pageContent, revid: 100 })
        .mockResolvedValueOnce({ content: trackerContent, revid: 2 })
        .mockResolvedValueOnce({ content: archiveBoxContent, revid: 3 })
        .mockResolvedValueOnce({ content: pageContent, revid: 100 })
        .mockResolvedValueOnce({ content: trackerContent, revid: 2 });
      wikiApi.info
        .mockResolvedValueOnce([{}]) // talk page exists
        .mockResolvedValueOnce([{}]) // tracker page exists
        .mockResolvedValueOnce([{}]) // archive box page exists
        .mockResolvedValueOnce([{}]) // archive page exists
        .mockResolvedValueOnce([{}]) // talk page exists before removal
        .mockResolvedValueOnce([{}]) // tracker page exists before cleanup
        .mockResolvedValueOnce([{}]); // tracker page exists for save

      model = UserTalkArchiveBotModel(wikiApi);

      await model.run();

      expect(wikiApi.edit).toHaveBeenCalledWith(
        'שיחת משתמש:דוגמה/ארכיון 1',
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים',
        expect.stringContaining('Discussion 1'),
        expect.any(Number),
      );
    });
  });

  describe('moved discussion grace', () => {
    const talkPage = 'שיחת משתמש:דוגמה';
    const archivePage = `${talkPage}/ארכיון 1`;
    const header = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=${archivePage}}}`;
    const oldDiscussion = '==דיון ישן==\nתוכן ישן\n12:00, 1 בינואר 2026 (IDT)';
    const recentDiscussion = '==דיון חדש==\nתוכן חדש\n12:00, 20 בינואר 2026 (IDT)';

    async function runPage(
      pageContent: string,
      snapshot: { content: string; revid: number } | null | Error,
      trackerContent = '',
    ) {
      fakerTimers.setSystemTime(new Date('2026-02-01T00:00:00Z'));

      async function* mockGenerator() {
        yield [convertContentToWikiPage(pageContent, 123, talkPage)];
      }

      wikiApi.getArticlesWithTemplate.mockReturnValue(mockGenerator());
      const pages: Record<string, { content: string; revid: number }> = {
        [talkPage]: { content: pageContent, revid: 1 },
        [archivePage]: { content: '{{ארכיון}}', revid: 2 },
        'ויקיפדיה:בוט/ארכוב פסקאות ללא תאריך': { content: trackerContent, revid: 3 },
      };
      wikiApi.articleContent.mockImplementation(async (title) => pages[title]);
      if (snapshot instanceof Error) {
        wikiApi.articleContentAt.mockRejectedValue(snapshot);
      } else {
        wikiApi.articleContentAt.mockResolvedValue(snapshot);
      }
      model = UserTalkArchiveBotModel(wikiApi);
      await model.run();
    }

    it('keeps a moved discussion that was not on the page a week ago', async () => {
      const pageContent = `${header}\n${oldDiscussion}\n${recentDiscussion}`;

      await runPage(pageContent, { content: `${header}\n${recentDiscussion}`, revid: 1 });

      expect(wikiApi.articleContentAt).toHaveBeenCalledWith(talkPage, new Date('2026-01-25T00:00:00Z'));
      expect(wikiApi.edit).not.toHaveBeenCalled();
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('archives a discussion that was already on the page a week ago', async () => {
      const pageContent = `${header}\n${oldDiscussion}\n${recentDiscussion}`;

      await runPage(pageContent, { content: pageContent, revid: 1 });

      expect(wikiApi.edit).toHaveBeenCalledWith(
        archivePage,
        expect.any(String),
        expect.stringContaining(oldDiscussion),
        2,
      );
      expect(wikiApi.edit).toHaveBeenCalledWith(
        talkPage,
        expect.any(String),
        `${header}\n${recentDiscussion}`,
        1,
        undefined,
        true,
      );
    });

    it('does not fetch a snapshot when there are no dated candidates', async () => {
      const pageContent = `${header}\n${recentDiscussion}`;

      await runPage(pageContent, null);

      expect(wikiApi.articleContentAt).not.toHaveBeenCalled();
      expect(wikiApi.edit).not.toHaveBeenCalled();
    });

    it('archives nothing dated when there is no snapshot revision', async () => {
      const pageContent = `${header}\n${oldDiscussion}`;

      await runPage(pageContent, null);

      expect(wikiApi.edit).not.toHaveBeenCalled();
      expect(wikiApi.create).not.toHaveBeenCalled();
    });

    it('keeps dated discussions but still archives tracked undated ones when the snapshot fetch fails', async () => {
      const undatedDiscussion = '==דיון ללא תאריך==\nתוכן ללא חתימה';
      const pageContent = `${header}\n${oldDiscussion}\n${undatedDiscussion}`;
      const trackerContent = `{| class="wikitable sortable"
! דף !! כותרת פסקה !! תאריך הוספה
|-
| ${talkPage} || דיון ללא תאריך || 2026-01-01
|}`;

      await runPage(pageContent, new Error('API Error'), trackerContent);

      expect(loggerLogWarningSpy).toHaveBeenCalledWith(
        expect.stringContaining(`Failed to load archive snapshot for ${talkPage}: Error: API Error`),
      );

      const archiveEdit = wikiApi.edit.mock.calls.find(([title]) => title === archivePage);

      expect(archiveEdit?.[2]).toContain(undatedDiscussion);
      expect(archiveEdit?.[2]).not.toContain(oldDiscussion);
    });

    it('gates delete-only paragraphs by the snapshot as well', async () => {
      const notification = '==Notification==\n[[משתמש:MediaWiki message delivery]] delivered a message.\n12:00, 1 בינואר 2026 (IDT)';
      const pageContent = `${header}\n${notification}`;

      await runPage(pageContent, { content: header, revid: 1 });

      expect(wikiApi.edit).not.toHaveBeenCalled();
    });

    it('deletes a delete-only paragraph that was already on the page a week ago', async () => {
      const notification = '==Notification==\n[[משתמש:MediaWiki message delivery]] delivered a message.\n12:00, 1 בינואר 2026 (IDT)';
      const pageContent = `${header}\n${notification}`;

      await runPage(pageContent, { content: pageContent, revid: 1 });

      expect(wikiApi.edit).toHaveBeenCalledWith(
        talkPage,
        expect.any(String),
        expect.not.stringContaining('MediaWiki message delivery'),
        1,
        undefined,
        true,
      );
    });

    it('archives only as many duplicate headings as the snapshot contains', async () => {
      const first = '==שאלה==\nראשונה\n12:00, 1 בינואר 2026 (IDT)';
      const second = '==שאלה==\nשנייה\n12:00, 1 בינואר 2026 (IDT)';
      const pageContent = `${header}\n${first}\n${second}`;

      await runPage(pageContent, { content: `${header}\n${first}`, revid: 1 });

      const archiveEdit = wikiApi.edit.mock.calls.find(([title]) => title === archivePage);

      expect(archiveEdit?.[2]).toContain('ראשונה');
      expect(archiveEdit?.[2]).not.toContain('שנייה');
    });

    describe('filterParagraphsPresentInSnapshot', () => {
      it('matches duplicate headings as a multiset', () => {
        const candidate = '==שאלה==\nתוכן\n12:00, 1 בינואר 2026 (IDT)';

        expect(filterParagraphsPresentInSnapshot(
          [candidate, candidate.replace('תוכן', 'תוכן אחר')],
          candidate,
          talkPage,
        )).toStrictEqual([true, false]);
      });

      it('normalizes heading whitespace and allows equals signs in headings', () => {
        const candidate = '==שאלה = תשובה==\nתוכן\n12:00, 1 בינואר 2026 (IDT)';
        const snapshot = '==  שאלה   =  תשובה  ==\nתוכן אחר\n12:00, 1 בינואר 2026 (IDT)';

        expect(filterParagraphsPresentInSnapshot([candidate], snapshot, talkPage))
          .toStrictEqual([true]);
      });

      it('distinguishes discussions with the same heading by first signature date', () => {
        const candidate = '==שאלה==\nתוכן\n12:00, 2 בינואר 2026 (IDT)';
        const snapshot = '==שאלה==\nתוכן\n12:00, 1 בינואר 2026 (IDT)';

        expect(filterParagraphsPresentInSnapshot([candidate], snapshot, talkPage))
          .toStrictEqual([false]);
      });

      it('matches year-week newsletter headings without a signature', () => {
        const candidate = '==חדשופדיה 2025 שבוע 1==\nתוכן';

        expect(filterParagraphsPresentInSnapshot([candidate], candidate, talkPage))
          .toStrictEqual([true]);
        expect(filterParagraphsPresentInSnapshot(
          [candidate],
          '==חדשופדיה 2025 שבוע 2==\nתוכן',
          talkPage,
        )).toStrictEqual([false]);
      });

      it('rejects paragraphs without a usable heading', () => {
        expect(filterParagraphsPresentInSnapshot(
          ['תוכן בלי כותרת\n12:00, 1 בינואר 2026 (IDT)'],
          '== ==\n12:00, 1 בינואר 2026 (IDT)',
          talkPage,
        )).toStrictEqual([false]);
      });
    });
  });
});
