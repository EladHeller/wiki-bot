import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import type { IWikiApi } from '../wiki/WikiApi';

const getParsedContent = jest.fn<IWikiApi['getParsedContent']>();
const articleContent = jest.fn<IWikiApi['articleContent']>();
const edit = jest.fn<IWikiApi['edit']>();
const api = { getParsedContent, articleContent, edit } as unknown as IWikiApi;
jest.unstable_mockModule('../wiki/WikiApi', () => ({ default: () => api }));

const { default: checkMainPage, main } = await import('../maintenance/mainPageCheck');

const now = new Date('2026-12-30T22:30:00Z');
const didYouKnow = 'שיחת ויקיפדיה:הידעת?';
const featuredArticle = 'שיחת פורטל:ערכים מומלצים';
const quote = 'ויקיפדיה:ציטוט יומי/הוספת ציטוט יומי/דיונים';
const image = 'ויקיפדיה:תמונה מומלצת/הוספה למומלצות/דיונים';

const quoteOwners = '<li>אחראית המיזם: <a title="משתמשת:Daryag">דריה</a></li><p><a title="משתמש:Other">מישהו</a></p>';

function wikiResponse(overrides: Record<string, string> = {}, quoteHtml = quoteOwners) {
  getParsedContent.mockImplementation(async (title, wikitext) => {
    if (wikitext) {
      return wikitext.replace(/\n\{\{[^\n]+\}\}\n/g, (match, offset: number) => {
        const id = /id="([^"]+)"[^>]*>$/u.exec(wikitext.slice(0, offset))?.[1];
        return id ? (overrides[id] ?? '<p>Scheduled content</p>') : match;
      });
    }
    if (title === quote) {
      return quoteHtml;
    }
    if (title === image) {
      return '<p><b>אחראי המיזם: <a title="משתמשת:Daryag">דריה</a> • <a title="משתמש:Tomer T">תומר</a></b></p>';
    }
    return '<p><a title="משתמש:חמויישה">חמויישה</a> ו<a title="משתמש:Tomer T">תומר</a></p>';
  });
}

describe('main page check', () => {
  beforeEach(() => {
    getParsedContent.mockReset();
    articleContent.mockReset().mockResolvedValue({ content: 'Existing discussion', revid: 42 });
    edit.mockReset();
    wikiResponse();
  });

  afterEach(() => { jest.useRealTimers(); });

  it('checks the next three Jerusalem calendar dates across New Year and uses the featured article selector', async () => {
    const report = await checkMainPage(api, now, false);
    const [[page, wikitext]] = getParsedContent.mock.calls;

    expect(report).toStrictEqual({ missing: [], notices: [] });
    expect(page).toBe('עמוד ראשי');
    expect(wikitext?.match(/^\{\{.*\}\}$/gm)).toStrictEqual([
      '{{תבנית:הידעת? 1 בינואר 2027}}', '{{תבנית:הידעת? 2 בינואר 2027}}', '{{תבנית:הידעת? 3 בינואר 2027}}',
      '{{הערך המומלץ|2027-01-01}}', '{{הערך המומלץ|2027-01-02}}', '{{הערך המומלץ|2027-01-03}}',
      '{{תבנית:ציטוט יומי 1 בינואר 2027}}', '{{תבנית:ציטוט יומי 2 בינואר 2027}}', '{{תבנית:ציטוט יומי 3 בינואר 2027}}',
      '{{תבנית:תמונה מומלצת 1 בינואר 2027}}', '{{תבנית:תמונה מומלצת 2 בינואר 2027}}',
      '{{תבנית:תמונה מומלצת 3 בינואר 2027}}',
    ]);
    expect([articleContent.mock.calls, edit.mock.calls]).toStrictEqual([[], []]);
  });

  it('groups missing slots in signed notices, includes the current owners, and accepts image-only content', async () => {
    wikiResponse({
      'main-page-slot-0-0': '<a class="new">תבנית חסרה</a>',
      'main-page-slot-0-2': '<!-- comment --><style>.test{color:red}</style><p>\u200e &nbsp;</p>',
      'main-page-slot-1-0': '',
      'main-page-slot-2-1': '<span class="error">Missing module</span>',
      'main-page-slot-3-0': '<img src="https://example.test/picture.jpg">',
      'main-page-slot-3-1': '',
    });

    const report = await checkMainPage(api, now, false);

    expect(report.missing).toStrictEqual([
      'תבנית:הידעת? 1 בינואר 2027', 'תבנית:הידעת? 3 בינואר 2027',
      'תבנית:ערך מומלץ 1 בינואר 2027',
      'תבנית:ציטוט יומי 2 בינואר 2027', 'תבנית:תמונה מומלצת 2 בינואר 2027',
    ]);
    expect(report.notices.map(({ discussion, owners }) => ({ discussion, owners }))).toStrictEqual([
      { discussion: didYouKnow, owners: ['חמויישה', 'Tomer T'] },
      { discussion: featuredArticle, owners: ['חמויישה', 'Tomer T'] },
      { discussion: quote, owners: ['Daryag'] },
      { discussion: image, owners: ['Daryag', 'Tomer T'] },
    ]);
    expect(report.notices[0].notice).toContain('[[משתמש:חמויישה|חמויישה]], [[משתמש:Tomer T|Tomer T]]');
    expect(report.notices[0].notice).toContain('[[:תבנית:הידעת? 3 בינואר 2027|3 בינואר 2027]]. ~~~~');
    expect(edit.mock.calls).toStrictEqual(report.notices.map(({ discussion, notice }) => (
      [discussion, 'התראה על תוכן חסר בעמוד הראשי', `Existing discussion\n\n${notice}`, 42]
    )));
  });

  it('keeps reported dates in the findings without tagging the owners again', async () => {
    wikiResponse({ 'main-page-slot-0-0': '', 'main-page-slot-0-2': '' });
    const previousNotice = '<!-- main-page-check: תבנית:הידעת? 1 בינואר 2027 -->';
    articleContent.mockResolvedValueOnce({ content: previousNotice, revid: 43 });
    const first = await checkMainPage(api, now, false);

    expect(first.missing).toHaveLength(2);
    expect(first.notices[0].notice).not.toContain('1 בינואר');

    articleContent.mockResolvedValueOnce({ content: `${previousNotice}\n${first.notices[0].notice}`, revid: 44 });

    await expect(checkMainPage(api, now, false)).resolves.toStrictEqual({ missing: first.missing, notices: [] });
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it('returns the planned notices from a dry-run invocation without editing Wikipedia', async () => {
    jest.useFakeTimers().setSystemTime(now);
    wikiResponse({ 'main-page-slot-2-0': '' });
    const report = await main({ dryRun: true }, { getRemainingTimeInMillis: () => 60_000 });

    expect(report.notices).toHaveLength(1);
    expect(edit).not.toHaveBeenCalled();
  });

  it('runs the configured publishing path for an evening invocation', async () => {
    jest.useFakeTimers().setSystemTime(now);
    wikiResponse({ 'main-page-slot-3-2': '' });
    await main();

    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0][0]).toBe(image);
  });

  it('treats an incomplete parse result as an API failure', async () => {
    getParsedContent.mockResolvedValueOnce('<p>Incomplete response</p>');

    await expect(checkMainPage(api, now, false)).rejects.toThrow('missing main-page-slot-0-0');
    expect(articleContent).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it('processes other sections when one owner list cannot be read', async () => {
    wikiResponse({ 'main-page-slot-0-0': '', 'main-page-slot-2-1': '' }, '<p>Unrelated discussion</p>');

    await expect(checkMainPage(api, now, false)).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: expect.stringContaining(quote) })],
    });
    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0][0]).toBe(didYouKnow);
  });
});
