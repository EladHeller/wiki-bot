import {
  afterEach, describe, expect, it, jest,
} from '@jest/globals';
import prepareWatchedArchive, { archiveWatchlist, DEFAULT_WATCHLIST_SOURCE } from '../utilities/archiveWatchlist';
import ClosedDiscussionsArchiveBotModel from '../maintenance/closedDiscussionsArchiveBot/ClosedDiscussionsArchiveBotModel';
import { getUndatedParagraphsToArchive } from '../utilities/archiveUtils';
import UserTalkArchiveBotModel from '../maintenance/userTalkArchiveBot/UserTalkArchiveBotModel';
import { LogEvent, PageInfo } from '../types';
import { convertContentToWikiPage } from '../utilities';
import { logger } from '../utilities/logger';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';

const talk = 'שיחת משתמש:דוגמה';
const sourceTitle = 'משתמש:דוגמה/מעקב ארכיונים';
const archiveTitle = `${talk}/ארכיון 1`;
const forwardReason = '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: העתקת מעקב לארכיון חדש';
const restoreReason = '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: החזרת דף המקור למקומו';
const header = '{{ארכיון}}';
const bot = 'Archive bot';
const options = { moveTalk: false, watchlist: 'nochange' } as const;
const paragraph = '==דיון==\nתוכן';

function required<T>(value: T | undefined | null): T {
  if (value == null) throw new Error('Missing fixture data');
  return value;
}

function redirect(to: string) {
  return `#הפניה [[${to}]]`;
}

function fakeWiki() {
  const api = WikiApiMock();
  const pages = new Map<string, { id: number; text: string; revision: number; redirectsTo?: string }>();
  const moves = new Map<string, LogEvent>();
  let nextId = 1;

  function addPage(title: string, text: string, redirectsTo?: string) {
    const id = nextId;
    nextId += 1;
    pages.set(title, {
      id, revision: id, text, redirectsTo,
    });
  }

  addPage(sourceTitle, 'Watch the archives from here');
  addPage(DEFAULT_WATCHLIST_SOURCE, 'Shared watchlist source');
  api.getAuthenticatedUsername.mockResolvedValue(bot);
  api.getLatestPageMove.mockImplementation(async (title) => moves.get(title));
  api.info.mockImplementation(async (titles) => titles.map((title): PageInfo => {
    const page = pages.get(title);
    return page ? {
      title,
      pageid: page.id,
      length: Buffer.byteLength(page.text),
      ...(page.redirectsTo ? { redirect: '' } : {}),
    } : { title, missing: '' };
  }));
  api.articleContent.mockImplementation(async (title) => {
    const page = required(pages.get(title));
    return { content: page.text, revid: page.revision };
  });
  api.getPage.mockImplementation(async (title) => {
    const page = required(pages.get(title));
    const result = convertContentToWikiPage(page.text, page.revision, title);
    const [revision] = required(result.revisions);
    return {
      ...result,
      redirect: page.redirectsTo ? '' : undefined,
      revisions: [{ ...revision, user: bot }],
    };
  });
  api.movePage.mockImplementation(async (from, to, reason) => {
    if (pages.has(to) && pages.get(to)?.redirectsTo !== from) {
      throw new Error('Destination exists');
    }
    pages.set(to, required(pages.get(from)));
    addPage(from, redirect(to), to);
    moves.set(from, {
      ns: 0, pageid: 0, logpage: 0, revid: 0, action: 'move', user: bot, comment: reason, params: { target_title: to },
    });
  });
  api.edit.mockImplementation(async (title, _summary, text, revision) => {
    const page = required(pages.get(title));
    if (revision !== page.revision) {
      throw new Error('Edit conflict');
    }
    pages.set(title, { id: page.id, revision: revision + 1, text });
    return {
      edit: {
        title, pageid: page.id, result: 'Success', contentmodel: 'wikitext',
      },
    };
  });

  return {
    api, pages, addPage,
  };
}

describe('archive watchlist preparation', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function prepare(api: ReturnType<typeof WikiApiMock>, source?: PageInfo, archive?: PageInfo) {
    return prepareWatchedArchive(api, talk, source, archive, 'Create archive', header);
  }

  it('restores the original page and can recognize a move even when its response was lost', async () => {
    const { api, pages } = fakeWiki();
    const [source, archive] = await api.info([sourceTitle, archiveTitle]);
    const original = pages.get(sourceTitle);
    const move = required(api.movePage.getMockImplementation());
    api.movePage.mockImplementationOnce(async (...args) => {
      await move(...args);
      throw new Error('Response lost');
    });

    await expect(prepare(api, source, archive)).resolves.toBe(true);
    expect(pages.get(sourceTitle)).toBe(original);
    expect(pages.get(archiveTitle)?.text).toBe(header);
    expect(api.movePage.mock.calls).toStrictEqual([
      [sourceTitle, archiveTitle, forwardReason, options],
      [archiveTitle, sourceTitle, restoreReason, options],
    ]);
  });

  it('resumes the return move after an interrupted run', async () => {
    const { api, pages } = fakeWiki();
    const original = pages.get(sourceTitle);
    await api.movePage(sourceTitle, archiveTitle, forwardReason, options);
    api.movePage.mockRejectedValueOnce(new Error('Return move failed'));
    const [source, archive] = await api.info([sourceTitle, archiveTitle]);

    await expect(prepare(api, source, archive)).rejects.toThrow('Return move failed');
    expect(api.edit).not.toHaveBeenCalled();
    await expect(prepare(api, source, archive)).resolves.toBe(true);
    expect(pages.get(sourceTitle)).toBe(original);
    expect(pages.get(archiveTitle)?.text).toBe(header);
  });

  it('finishes an archive left as a redirect by a completed return move', async () => {
    const { api, pages } = fakeWiki();
    await api.movePage(sourceTitle, archiveTitle, forwardReason, options);
    await api.movePage(archiveTitle, sourceTitle, restoreReason, options);
    api.movePage.mockClear();
    const [source, archive] = await api.info([sourceTitle, archiveTitle]);

    await expect(prepare(api, source, archive)).resolves.toBe(true);
    expect(pages.get(archiveTitle)?.text).toBe(header);
    expect(api.movePage).not.toHaveBeenCalled();
  });

  it('keeps an existing archive and rejects an unrelated archive redirect', async () => {
    const { api, addPage } = fakeWiki();
    addPage(archiveTitle, 'Existing archive');
    const [source, existing] = await api.info([sourceTitle, archiveTitle]);

    await expect(prepare(api, source, existing)).resolves.toBe(false);

    addPage(archiveTitle, redirect(sourceTitle), sourceTitle);
    const [redirected] = await api.info([archiveTitle]);

    await expect(prepare(api, source, redirected)).rejects.toThrow('unrelated redirect');
    expect(api.movePage).not.toHaveBeenCalled();
    expect(api.edit).not.toHaveBeenCalled();
  });

  it('does not overwrite a redirect edited by someone else after the move', async () => {
    const { api } = fakeWiki();
    await api.movePage(sourceTitle, archiveTitle, forwardReason, options);
    await api.movePage(archiveTitle, sourceTitle, restoreReason, options);
    const [source, archive] = await api.info([sourceTitle, archiveTitle]);
    const redirectPage = await api.getPage(archiveTitle);
    api.getPage.mockResolvedValueOnce({
      ...redirectPage,
      revisions: [{ ...required(redirectPage.revisions)[0], user: 'Another editor' }],
    });

    await expect(prepare(api, source, archive)).rejects.toThrow('Expected a bot-created redirect');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it('stops when the redirect revision content is unavailable', async () => {
    const { api } = fakeWiki();
    await api.movePage(sourceTitle, archiveTitle, forwardReason, options);
    await api.movePage(archiveTitle, sourceTitle, restoreReason, options);
    const [source, archive] = await api.info([sourceTitle, archiveTitle]);
    const redirectPage = await api.getPage(archiveTitle);
    api.getPage.mockResolvedValueOnce({ ...redirectPage, revisions: undefined });

    await expect(prepare(api, source, archive)).rejects.toThrow('Expected a bot-created redirect');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    { title: talk, pageid: 1 },
    { title: archiveTitle, pageid: 1 },
    { title: 'משתמש:מישהו אחר/דף', pageid: 1 },
    { title: sourceTitle, missing: '' },
    { title: sourceTitle, pageid: 1, redirect: '' },
  ])('skips an invalid or unavailable source %j', async (source) => {
    const warning = jest.spyOn(logger, 'logWarning').mockImplementation(() => {});
    const { api } = fakeWiki();
    const prepared = await prepare(api, source, { title: archiveTitle, missing: '' });

    expect(prepared).toBe(false);
    expect(api.movePage).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledTimes(1);
  });
});

describe('user talk archive watchlist integration', () => {
  it('creates the first watched archive from the auto archive box', async () => {
    const { api, pages, addPage } = fakeWiki();
    const template = `{{תיבת ארכיון אוטומטי|גודל דף ארכיון=5|דף מקור למעקב=[[${sourceTitle}|מעקב]]}}`;
    addPage(talk, `${template}\n\n${paragraph}`);
    const model = UserTalkArchiveBotModel(api);
    const config = required(model.getConfigFromPageContent(talk, template));
    await model.archive(config, [paragraph]);
    const updatedTalk = required(pages.get(talk)).text;
    const nextConfig = model.getConfigFromPageContent(talk, updatedTalk);

    expect([config.watchlistSourcePage, nextConfig?.watchlistSourcePage]).toStrictEqual([sourceTitle, sourceTitle]);
    expect(pages.get(archiveTitle)?.text).toBe(`${header}\n\n${paragraph}`);
    expect(updatedTalk).toContain('[[/ארכיון 1|ארכיון 1]]');
    expect(updatedTalk).not.toContain(paragraph);
    expect(api.movePage).toHaveBeenCalledTimes(2);
  });

  it('moves the source only when rolling over to a new direct archive', async () => {
    const { api, pages, addPage } = fakeWiki();
    const template = '{{בוט ארכוב אוטומטי'
      + `|מיקום דף ארכיון אחרון=[[${archiveTitle}]]|גודל דף ארכיון=80|דף מקור למעקב=${sourceTitle}}}`;
    addPage(talk, `${template}\n\n${paragraph}`);
    const fullArchive = 'x'.repeat(80);
    addPage(archiveTitle, fullArchive);
    const nextArchive = `${talk}/ארכיון 2`;
    const model = UserTalkArchiveBotModel(api);
    await model.archive(required(model.getConfigFromPageContent(talk, template)), [paragraph]);

    expect(pages.get(archiveTitle)?.text).toBe(fullArchive);
    expect(pages.get(nextArchive)?.text).toBe(`${header}\n\n${paragraph}`);
    expect(pages.get(talk)?.text).toContain(`מיקום דף ארכיון אחרון=[[${nextArchive}]]`);
    expect(api.movePage.mock.calls).toStrictEqual([
      [sourceTitle, nextArchive, forwardReason, options],
      [nextArchive, sourceTitle, restoreReason, options],
    ]);
  });

  it('reads the named parameter after the list of archives in an existing box', () => {
    const { api } = fakeWiki();
    const model = UserTalkArchiveBotModel(api);
    const template = '{{תיבת ארכיון אוטומטי|\n* [[/ארכיון 1]]\n'
      + '|דף מקור למעקב=[[/מעקב]]|ימים מתגובה אחרונה=21}}';

    expect(model.getConfigFromPageContent(talk, template)).toMatchObject({
      watchlistSourcePage: `${talk}/מעקב`, inactivityDays: 21,
    });
    expect(model.getConfigFromPageContent(talk, '{{תיבת ארכיון אוטומטי|דף מקור למעקב= }}'))
      .not.toHaveProperty('watchlistSourcePage');
  });
});

describe('shared watched page creation', () => {
  const closedPage = 'ויקיפדיה:דוגמה';
  const discussion = '==דיון==\n{{מצב|טופל}}\n10:00, 1 בפברואר 2025 (IST)';
  const quarter = `${closedPage}/ארכיון ינואר-מרץ 2025`;
  const tracker = 'ויקיפדיה:בוט/ארכוב פסקאות ללא תאריך';

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function expectMoveCycle(api: ReturnType<typeof WikiApiMock>, title: string) {
    expect(api.movePage.mock.calls).toStrictEqual([
      [DEFAULT_WATCHLIST_SOURCE, title, forwardReason, options],
      [title, DEFAULT_WATCHLIST_SOURCE, restoreReason, options],
    ]);
    expect(api.create).not.toHaveBeenCalled();
  }

  it('creates the first user archive from the shared source if no parameter is configured', async () => {
    const { api, pages, addPage } = fakeWiki();
    const original = pages.get(DEFAULT_WATCHLIST_SOURCE);
    const template = '{{תיבת ארכיון אוטומטי}}';
    addPage(talk, `${template}\n\n${paragraph}`);
    const model = UserTalkArchiveBotModel(api);

    await model.archive(required(model.getConfigFromPageContent(talk, template)), [paragraph]);

    expectMoveCycle(api, archiveTitle);

    expect(pages.get(DEFAULT_WATCHLIST_SOURCE)).toBe(original);
    expect(pages.get(archiveTitle)?.text).toBe(`${header}\n\n${paragraph}`);
    expect(pages.get(talk)?.text).not.toContain(paragraph);
  });

  it('creates each new direct archive through the shared source', async () => {
    const { api, pages, addPage } = fakeWiki();
    const template = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=${archiveTitle}|גודל דף ארכיון=80}}`;
    addPage(talk, `${template}\n\n${paragraph}`);
    addPage(archiveTitle, 'x'.repeat(80));
    const model = UserTalkArchiveBotModel(api);
    const nextArchive = `${talk}/ארכיון 2`;

    await model.archive(required(model.getConfigFromPageContent(talk, template)), [paragraph]);

    expectMoveCycle(api, nextArchive);

    expect(pages.get(nextArchive)?.text).toBe(`${header}\n\n${paragraph}`);
  });

  it('creates a quarterly closed-discussion archive from the shared source', async () => {
    const { api, pages, addPage } = fakeWiki();
    addPage(closedPage, discussion);
    const model = ClosedDiscussionsArchiveBotModel(api);

    await model.archive(closedPage, [discussion], 'רבעון', null);

    expectMoveCycle(api, quarter);

    expect(pages.get(quarter)?.text).toBe(discussion);
    expect(pages.get(closedPage)?.text).toBe('');
  });

  it('creates an explicitly targeted archive and leaves existing archives alone', async () => {
    const { api, pages, addPage } = fakeWiki();
    const target = 'משתמש:דוגמה/יעד';
    const targeted = `==דיון==\n{{מצב|טופל|ארכוב=${target}}}\nתוכן`;
    addPage(closedPage, targeted);
    const model = ClosedDiscussionsArchiveBotModel(api);

    await model.archive(closedPage, [targeted], 'מחיקה', null);
    expectMoveCycle(api, target);

    expect(pages.get(target)?.text).toContain('תוכן');

    api.movePage.mockClear();
    addPage(closedPage, discussion);
    addPage(quarter, 'Existing content');
    await model.archive(closedPage, [discussion], 'רבעון', null);

    expect(api.movePage).not.toHaveBeenCalled();
    expect(pages.get(quarter)?.text).toBe(`Existing content\n\n${discussion}`);
  });

  it('recovers a closed-discussion archive after the forward move', async () => {
    const { api, pages, addPage } = fakeWiki();
    addPage(closedPage, discussion);
    await api.movePage(DEFAULT_WATCHLIST_SOURCE, quarter, forwardReason, options);

    await ClosedDiscussionsArchiveBotModel(api).archive(closedPage, [discussion], 'רבעון', null);

    expectMoveCycle(api, quarter);

    expect(pages.get(quarter)?.text).toBe(discussion);
    expect(pages.get(DEFAULT_WATCHLIST_SOURCE)?.text).toBe('Shared watchlist source');
  });

  it('creates the undated-discussion tracker through the shared source', async () => {
    const { api, pages } = fakeWiki();

    await getUndatedParagraphsToArchive(api, talk, [paragraph], { type: 'inactivityDays', inactivityDays: 30 });

    expectMoveCycle(api, tracker);

    expect(pages.get(tracker)?.text).toContain('דיון');
  });

  it.each([
    [DEFAULT_WATCHLIST_SOURCE, `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=${archiveTitle}}}`],
    [sourceTitle, `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=${archiveTitle}|דף מקור למעקב=${sourceTitle}}}`],
  ])('never creates directly if the configured source %s is missing', async (source, template) => {
    const { api, pages, addPage } = fakeWiki();
    pages.delete(source);
    addPage(talk, `${template}\n\n${paragraph}`);
    const model = UserTalkArchiveBotModel(api);
    jest.spyOn(logger, 'logWarning').mockImplementation(() => {});

    await expect(model.archive(required(model.getConfigFromPageContent(talk, template)), [paragraph]))
      .rejects.toThrow('Could not create watched page');

    expect(api.movePage).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
    expect(pages.get(talk)?.text).toContain(paragraph);
    expect(pages.has(archiveTitle)).toBe(false);
  });

  it('recovers a user archive after the forward move', async () => {
    const { api, pages, addPage } = fakeWiki();
    const template = `{{בוט ארכוב אוטומטי|מיקום דף ארכיון אחרון=${archiveTitle}}}`;
    addPage(talk, `${template}\n\n${paragraph}`);
    await api.movePage(DEFAULT_WATCHLIST_SOURCE, archiveTitle, forwardReason, options);
    const model = UserTalkArchiveBotModel(api);

    await model.archive(required(model.getConfigFromPageContent(talk, template)), [paragraph]);

    expectMoveCycle(api, archiveTitle);

    expect(pages.get(archiveTitle)?.text).toBe(`${header}\n\n${paragraph}`);
  });

  it('stops if the source changed before the move', async () => {
    const { api } = fakeWiki();
    const [source, archive] = await api.info([sourceTitle, archiveTitle]);
    api.info.mockResolvedValueOnce([{ title: sourceTitle, pageid: 999 }]);

    await expect(prepareWatchedArchive(api, talk, source, archive, 'summary', header))
      .rejects.toThrow('Source changed before move');
    expect(api.movePage).not.toHaveBeenCalled();
  });

  it('stops if a successful move response did not actually move the expected page', async () => {
    const { api } = fakeWiki();
    api.movePage.mockResolvedValueOnce();

    await expect(archiveWatchlist.createPage(api, archiveTitle, 'summary', header))
      .rejects.toThrow('Could not confirm move');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it('allows reading unrelated existing pages when the shared source is awaiting recovery elsewhere', async () => {
    const { api, addPage } = fakeWiki();
    addPage(quarter, 'Existing archive');
    await api.movePage(DEFAULT_WATCHLIST_SOURCE, archiveTitle, forwardReason, options);

    await expect(archiveWatchlist.recoverPage(api, quarter, 'summary', header)).resolves.toBe(false);
    expect(api.edit).not.toHaveBeenCalled();
  });

  it.each([
    redirect(quarter),
    '',
  ])('blocks a suspicious source redirect when the move cannot be verified: %s', async (content) => {
    const { api, addPage } = fakeWiki();
    addPage(quarter, 'Possibly displaced source');
    addPage(DEFAULT_WATCHLIST_SOURCE, content, quarter);

    await expect(archiveWatchlist.recoverPage(api, quarter, 'summary', header))
      .rejects.toThrow('Could not recover watched page');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it('blocks recovery when the source redirect content cannot be read', async () => {
    const { api, addPage } = fakeWiki();
    addPage(quarter, 'Possibly displaced source');
    addPage(DEFAULT_WATCHLIST_SOURCE, redirect(quarter), quarter);
    const sourcePage = await api.getPage(DEFAULT_WATCHLIST_SOURCE);
    api.getPage.mockResolvedValueOnce({ ...sourcePage, revisions: undefined });

    await expect(archiveWatchlist.recoverPage(api, quarter, 'summary', header))
      .rejects.toThrow('Could not recover watched page');
  });

  it('does not edit archive redirects when a custom source is invalid', async () => {
    const { api, addPage } = fakeWiki();
    addPage(archiveTitle, redirect(sourceTitle), sourceTitle);
    jest.spyOn(logger, 'logWarning').mockImplementation(() => {});

    await expect(archiveWatchlist.recoverPage(api, archiveTitle, 'summary', header, { title: talk, talkPage: talk }))
      .rejects.toThrow('Could not create watched page');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it('does not overwrite the shared source itself', async () => {
    const { api } = fakeWiki();

    await expect(archiveWatchlist.recoverPage(api, DEFAULT_WATCHLIST_SOURCE, 'summary', header))
      .rejects.toThrow('Cannot archive into watchlist source');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it('fails safely when target metadata is unavailable', async () => {
    const { api } = fakeWiki();
    api.info.mockResolvedValueOnce([]);

    await expect(archiveWatchlist.createPage(api, archiveTitle, 'summary', header))
      .rejects.toThrow('Missing page metadata');
    expect(api.movePage).not.toHaveBeenCalled();
  });

  it('does not count a failed redirect edit as archive creation', async () => {
    const { api, pages } = fakeWiki();
    api.edit.mockResolvedValueOnce({
      edit: {
        title: archiveTitle, result: 'Failure', pageid: 1, contentmodel: 'wikitext',
      },
    });

    await expect(archiveWatchlist.createPage(api, archiveTitle, 'summary', header))
      .rejects.toThrow('Failed to initialize watched page');
    expect(pages.get(DEFAULT_WATCHLIST_SOURCE)?.text).toBe('Shared watchlist source');
    expect(pages.get(archiveTitle)?.redirectsTo).toBe(DEFAULT_WATCHLIST_SOURCE);
    await expect(archiveWatchlist.recoverPage(api, archiveTitle, 'summary', header)).resolves.toBe(true);
    expect(pages.get(archiveTitle)?.text).toBe(header);
  });
});
