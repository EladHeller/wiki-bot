import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import { convertContentToWikiPage } from '../utilities';
import type { IWikiApi } from '../wiki/WikiApi';
import { appendSignedLog, formatLogEntries, getLogTitleData } from '../wiki/runLog';

const articleContent = jest.fn<IWikiApi['articleContent']>();
const getPage = jest.fn<IWikiApi['getPage']>();
const create = jest.fn<IWikiApi['create']>();
const edit = jest.fn<IWikiApi['edit']>();
const info = jest.fn<IWikiApi['info']>();
const api = {
  info, articleContent, getPage, edit, create,
} as unknown as IWikiApi;
jest.unstable_mockModule('../wiki/WikiApi', () => ({ default: () => api }));

const { default: checkMainPage, main } = await import('../maintenance/mainPageCheck');

const now = new Date('2026-12-30T22:30:00Z');
const logPage = 'ויקיפדיה:בוט/בדיקת מדורים בעמוד הראשי';
const dayTitle = 'לוג ריצה 31 בדצמבר 2026';
const didYouKnow = 'תבנית:אחראי הידעת?';
const featured = 'תבנית:אחראי על הערכים המומלצים';
const quote = 'ויקיפדיה:ציטוט יומי/הוספת ציטוט יומי/דיונים';
const image = 'ויקיפדיה:תמונה מומלצת/הוספה למומלצות/דיונים';
const signup = '==פסקת תיוג==\n* [[משתמש:Subscriber]]\n* {{א|Tomer T|תומר}}\n';
const firstMissing = 'תבנית:הידעת? 1 בינואר 2027';
const secondMissing = 'תבנית:הידעת? 2 בינואר 2027';
const pageSources: Record<string, string> = {
  [didYouKnow]: '[[משתמש:חמויישה]] ו[[משתמש:Tomer T]] ([[שיחת משתמש:Other|שיחה]])',
  [featured]: '<noinclude>[[משתמש:Other]]</noinclude>{{א|Politheory|פוליתאורי}} ו[[משתמש:ניב]]',
  [quote]: '* אחראית המיזם: [[משתמשת:Daryag|דריה]]\n== הצעה ==\n[[משתמש:Other]]',
  [image]: "'''אחראי המיזם: [[משתמש:Daryag|דריה]] {{*}} [[משתמש:Tomer T|תומר]]'''",
};

function wikiResponse(missing: string[] = [], sources = pageSources) {
  info.mockImplementation(async (titles) => titles.map((title) => (
    missing.includes(title) ? { title, missing: '' } : { title, length: 0 }
  )));
  articleContent.mockImplementation(async (title) => ({ content: sources[title], revid: 42 }));
}

function logWith(content: string) {
  return convertContentToWikiPage(content, 29, logPage);
}

describe('main page check', () => {
  beforeEach(() => {
    info.mockReset();
    articleContent.mockReset();
    getPage.mockReset().mockResolvedValue(logWith(signup));
    edit.mockReset();
    create.mockReset();
    wikiResponse();
  });

  afterEach(() => { jest.useRealTimers(); });

  it('checks all twelve dated titles in a single request and leaves an existing log alone when no templates are missing', async () => {
    const report = await checkMainPage(api, now, false);

    expect(report).toStrictEqual({ missing: [], log: undefined });
    expect(info.mock.calls).toStrictEqual([[
      [
        firstMissing, secondMissing, 'תבנית:הידעת? 3 בינואר 2027',
        'תבנית:ערך מומלץ 1 בינואר 2027', 'תבנית:ערך מומלץ 2 בינואר 2027', 'תבנית:ערך מומלץ 3 בינואר 2027',
        'תבנית:ציטוט יומי 1 בינואר 2027', 'תבנית:ציטוט יומי 2 בינואר 2027', 'תבנית:ציטוט יומי 3 בינואר 2027',
        'תבנית:תמונה מומלצת 1 בינואר 2027', 'תבנית:תמונה מומלצת 2 בינואר 2027', 'תבנית:תמונה מומלצת 3 בינואר 2027',
      ],
    ]]);
    expect([articleContent.mock.calls, edit.mock.calls, create.mock.calls]).toStrictEqual([[], [], []]);
  });

  it('lists all affected sections in one signed edit and tags owners and subscribers once', async () => {
    const missing = [
      firstMissing, secondMissing, 'תבנית:ערך מומלץ 1 בינואר 2027',
      'תבנית:ציטוט יומי 2 בינואר 2027', 'תבנית:תמונה מומלצת 2 בינואר 2027',
    ];
    wikiResponse(missing);
    const report = await checkMainPage(api, now, false);

    expect(report.missing).toStrictEqual(missing);
    expect(articleContent.mock.calls).toStrictEqual([[didYouKnow], [featured], [quote], [image]]);
    expect(report.log).toStrictEqual({
      title: logPage,
      summary: dayTitle,
      content: [
        signup,
        `==${dayTitle}==`,
        ...missing.map((title) => `* חסרה [[:${title}]]`),
        '',
        '[[משתמש:חמויישה|חמויישה]], [[משתמש:Tomer T|Tomer T]], [[משתמש:Politheory|Politheory]], [[משתמש:ניב|ניב]], [[משתמש:Daryag|Daryag]], [[משתמש:Subscriber|Subscriber]] לידיעתכם. ~~~~',
      ].join('\n'),
    });
    expect(edit.mock.calls).toStrictEqual([[logPage, dayTitle, report.log?.content, 29]]);
    expect(create).not.toHaveBeenCalled();
  });

  it('uses the existing daily section for new gaps and deduplicates within that day', async () => {
    wikiResponse([firstMissing, secondMissing]);
    getPage.mockResolvedValueOnce(logWith(
      `${signup}\n==${dayTitle}==\n* חסרה [[:${firstMissing}]]\n\n==תחזוקה==\nטקסט קיים\n`,
    ));
    await checkMainPage(api, now, false);
    const saved = edit.mock.calls[0][2];
    getPage.mockResolvedValueOnce(logWith(saved));

    expect(saved).toContain(
      `* חסרה [[:${firstMissing}]]\n===ריצת ערב===\n* חסרה [[:${secondMissing}]]`,
    );
    expect(saved).toMatch(/~~~~\n\n==תחזוקה==\nטקסט קיים\n$/u);
    await expect(checkMainPage(api, now, false)).resolves.toStrictEqual({
      missing: [firstMissing, secondMissing], log: undefined,
    });
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it('reports a persistent gap in the log for the new day', async () => {
    wikiResponse([firstMissing]);
    getPage.mockResolvedValueOnce(logWith(
      `${signup}\n==לוג ריצה 30 בדצמבר 2026==\n* חסרה [[:${firstMissing}]]\n`,
    ));
    const report = await checkMainPage(api, now, false);

    expect(report.log?.content).toContain(`==${dayTitle}==\n* חסרה [[:${firstMissing}]]`);
  });

  it('creates the log with a signup section and the first report in a single write', async () => {
    wikiResponse(['תבנית:ציטוט יומי 1 בינואר 2027']);
    getPage.mockResolvedValueOnce({ ...logWith(''), revisions: undefined, missing: '' });
    jest.useFakeTimers().setSystemTime(now);
    const report = await main();

    expect(report.log?.content).toContain('==פסקת תיוג==');
    expect(report.log?.content).toContain('[[משתמש:Daryag|Daryag]] לידיעתך. ~~~~');
    expect(create.mock.calls).toStrictEqual([[logPage, dayTitle, report.log?.content]]);
    expect(edit).not.toHaveBeenCalled();
  });

  it('adds the signup section to an existing log when there are no issues', async () => {
    getPage.mockResolvedValueOnce(logWith('Existing description'));
    await checkMainPage(api, now, false);

    expect(edit).toHaveBeenCalledWith(logPage, 'פסקת תיוג', expect.stringContaining('Existing description'), 29);
    expect(edit.mock.calls[0][2]).toContain('==פסקת תיוג==');
  });

  it('creates the signup section even if the first check finds no issues', async () => {
    getPage.mockResolvedValueOnce({ ...logWith(''), revisions: undefined, missing: '' });
    await checkMainPage(api, now, false);

    expect(create).toHaveBeenCalledWith(logPage, 'פסקת תיוג', expect.stringContaining('==פסקת תיוג=='));
  });

  it('returns the planned report through dryRun without creating or editing the log', async () => {
    jest.useFakeTimers().setSystemTime(now);
    wikiResponse([firstMissing]);
    getPage.mockResolvedValueOnce({ ...logWith(''), revisions: undefined, missing: '' });
    const report = await main({ dryRun: true }, { getRemainingTimeInMillis: () => 60_000 });

    expect(report.log?.content).toContain(`==${dayTitle}==\n* חסרה [[:${firstMissing}]]`);
    expect([edit.mock.calls, create.mock.calls]).toStrictEqual([[], []]);
  });

  it('fails before writing when the page info response is incomplete', async () => {
    info.mockResolvedValueOnce([]);

    await expect(checkMainPage(api, now, false)).rejects.toThrow(`No page info returned for ${firstMissing}`);
    expect([getPage.mock.calls, articleContent.mock.calls, edit.mock.calls]).toStrictEqual([[], [], []]);
  });

  it.each([
    { revisions: [] },
    { revisions: logWith(signup).revisions?.map((revision) => ({ ...revision, revid: undefined })) },
  ])('fails before writing if the existing log revision is unavailable', async ({ revisions }) => {
    getPage.mockResolvedValueOnce({ ...logWith(signup), revisions });

    await expect(checkMainPage(api, now, false)).rejects.toThrow(`No revision returned for ${logPage}`);
    expect([edit.mock.calls, create.mock.calls]).toStrictEqual([[], []]);
  });

  it('reports all missing templates and tags subscribers when an owner list is unavailable', async () => {
    const missingQuote = 'תבנית:ציטוט יומי 2 בינואר 2027';
    wikiResponse([firstMissing, missingQuote], { ...pageSources, [quote]: '== Unrelated discussion ==\n[[משתמש:Other]]' });
    const report = await checkMainPage(api, now, false);

    expect(report.log?.content).toContain(`* חסרה [[:${missingQuote}]]`);
    expect(report.log?.content).toContain(`לא ניתן לקרוא את רשימת האחראים בדף [[:${quote}]]`);
    expect(report.log?.content).toContain('[[משתמש:Subscriber|Subscriber]]');
    expect(report.log?.content).not.toContain('משתמש:Other');
    expect(edit).toHaveBeenCalledTimes(1);
  });
});

describe('wiki run log formatting', () => {
  afterEach(() => { jest.useRealTimers(); });

  it('uses the local date by default and signs a report without recipients', () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 11, 31, 20));
    const { title } = getLogTitleData('');

    expect(title).toBe(`==${dayTitle}==`);
    expect(appendSignedLog('Page', title, formatLogEntries([]), [])).toBe(`Page\n==${dayTitle}==\n\n~~~~`);
  });
});
