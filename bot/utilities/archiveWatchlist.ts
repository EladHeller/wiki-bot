import { PageInfo } from '../types';
import { contentFromPage } from '../utilities';
import { logger } from './logger';
import { IWikiApi } from '../wiki/WikiApi';
import { getInnerLink } from '../wiki/wikiLinkParser';

export const DEFAULT_WATCHLIST_SOURCE = 'ויקיפדיה:בוט/בוט ארכוב אוטומטי/דף מעקב';

const BOT_LINK = '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]';
const COPY_WATCHLIST_REASON = `${BOT_LINK}: העתקת מעקב לארכיון חדש`;
const RESTORE_SOURCE_REASON = `${BOT_LINK}: החזרת דף המקור למקומו`;
const MOVE_OPTIONS = { moveTalk: false, watchlist: 'nochange' } as const;

function getTalkPageOwner(title: string) {
  return /^שיחת משתמש:([^/]+)(?:\/|$)/u.exec(title)?.[1];
}

function getUserSubpageOwner(title: string) {
  return /^(?:משתמש|שיחת משתמש):([^/]+)\/.+/u.exec(title)?.[1];
}

async function moveAndConfirm(
  api: IWikiApi,
  from: string,
  to: string,
  reason: string,
  pageId: number,
): Promise<void> {
  const [current] = await api.info([from]);
  if (current?.pageid !== pageId || current.redirect != null) {
    throw new Error(`Source changed before move from ${from} to ${to}`);
  }
  try {
    await api.movePage(from, to, reason, MOVE_OPTIONS);
  } catch (error) {
    const [destination] = await api.info([to]);
    if (destination?.pageid !== pageId) {
      throw error;
    }
  }
  const [destination] = await api.info([to]);
  if (destination?.pageid !== pageId || destination.redirect != null) {
    throw new Error(`Could not confirm move from ${from} to ${to}`);
  }
}

async function wasMovedByBot(api: IWikiApi, from: string, to: string, reason: string): Promise<boolean> {
  const move = await api.getLatestPageMove(from);
  return move?.params?.target_title?.replaceAll('_', ' ') === to
    && move.comment?.startsWith(reason) === true
    && move.user === await api.getAuthenticatedUsername();
}

async function getBotRedirectRevision(api: IWikiApi, from: string, to: string): Promise<number> {
  const page = await api.getPage(from);
  const { content = '', revid } = contentFromPage(page);
  if (page.redirect == null || !revid || getInnerLink(content)?.link.replaceAll('_', ' ') !== to
    || page.revisions?.[0]?.user !== await api.getAuthenticatedUsername()) {
    throw new Error(`Expected a bot-created redirect from ${from} to ${to}`);
  }
  return revid;
}

export default async function prepareWatchedArchive(
  api: IWikiApi,
  talkPage: string | null,
  source: PageInfo | undefined,
  archive: PageInfo | undefined,
  summary: string,
  archiveHeader: string,
): Promise<boolean> {
  const owner = talkPage && getTalkPageOwner(talkPage);
  const sourceTitle = source?.title;
  const archiveTitle = archive?.title;
  if (!sourceTitle || !archiveTitle || sourceTitle === talkPage || sourceTitle === archiveTitle
    || (sourceTitle !== DEFAULT_WATCHLIST_SOURCE && (!owner
      || getUserSubpageOwner(sourceTitle) !== owner || !archiveTitle.startsWith(`שיחת משתמש:${owner}/`)))) {
    logger.logWarning(`Invalid archive watchlist source for ${talkPage}`);
    return false;
  }

  if (source.redirect != null && archive.pageid != null && archive.redirect == null
    && await wasMovedByBot(api, sourceTitle, archiveTitle, COPY_WATCHLIST_REASON)) {
    await getBotRedirectRevision(api, sourceTitle, archiveTitle);
    await moveAndConfirm(api, archiveTitle, sourceTitle, RESTORE_SOURCE_REASON, archive.pageid);
  } else if (archive.missing != null) {
    if (source.pageid == null || source.redirect != null) {
      logger.logWarning(`Archive watchlist source is missing or a redirect: ${sourceTitle}`);
      return false;
    }
    await moveAndConfirm(api, sourceTitle, archiveTitle, COPY_WATCHLIST_REASON, source.pageid);
    await moveAndConfirm(api, archiveTitle, sourceTitle, RESTORE_SOURCE_REASON, source.pageid);
  } else if (archive.redirect == null) {
    return false;
  } else if (!await wasMovedByBot(api, archiveTitle, sourceTitle, RESTORE_SOURCE_REASON)) {
    throw new Error(`Archive ${archiveTitle} is an unrelated redirect`);
  }

  const redirectRevision = await getBotRedirectRevision(api, archiveTitle, sourceTitle);
  const result = await api.edit(archiveTitle, summary, archiveHeader, redirectRevision);
  if (result.edit?.result !== 'Success') {
    throw new Error(`Failed to initialize watched page ${archiveTitle}`);
  }
  return true;
}

type WatchlistSource = { title: string; talkPage: string };

async function preparePage(
  api: IWikiApi,
  title: string,
  summary: string,
  content: string,
  sourceConfig?: WatchlistSource,
  recoverOnly = false,
): Promise<boolean> {
  const [archive] = await api.info([title]);
  if (!archive?.title) {
    throw new Error(`Missing page metadata for ${title}`);
  }
  if (recoverOnly && archive.missing != null) {
    return false;
  }
  const [source] = await api.info([sourceConfig?.title ?? DEFAULT_WATCHLIST_SOURCE]);
  if (archive.title === source?.title) {
    throw new Error(`Cannot archive into watchlist source ${title}`);
  }
  const prepared = await prepareWatchedArchive(api, sourceConfig?.talkPage ?? null, source, archive, summary, content);
  if (!prepared) {
    if (!recoverOnly || archive.redirect != null) {
      throw new Error(`Could not create watched page ${title}`);
    }
    if (source?.title && source.redirect != null) {
      const { content: redirectContent } = contentFromPage(await api.getPage(source.title));
      const pendingTarget = getInnerLink(redirectContent ?? '')?.link.replaceAll('_', ' ');
      if (!pendingTarget || pendingTarget === archive.title) {
        throw new Error(`Could not recover watched page ${title}`);
      }
    }
  }
  return prepared;
}

const archiveWatchlist = {
  async createPage(
    api: IWikiApi,
    title: string,
    summary: string,
    content: string,
    sourceConfig?: WatchlistSource,
  ): Promise<void> {
    await preparePage(api, title, summary, content, sourceConfig);
  },
  recoverPage(
    api: IWikiApi,
    title: string,
    summary: string,
    content: string,
    sourceConfig?: WatchlistSource,
  ): Promise<boolean> {
    return preparePage(api, title, summary, content, sourceConfig, true);
  },
};

export { archiveWatchlist };
