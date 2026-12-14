import { PageInfo } from '../../types';
import { contentFromPage } from '../../utilities';
import { logger } from '../../utilities/logger';
import { IWikiApi } from '../../wiki/WikiApi';
import { getInnerLink } from '../../wiki/wikiLinkParser';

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
  try {
    await api.movePage(from, to, reason, MOVE_OPTIONS);
  } catch (error) {
    const [destination] = await api.info([to]);
    if (destination?.pageid !== pageId) {
      throw error;
    }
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
  talkPage: string,
  source: PageInfo | undefined,
  archive: PageInfo | undefined,
  summary: string,
  archiveHeader: string,
): Promise<boolean> {
  const owner = getTalkPageOwner(talkPage);
  const sourceTitle = source?.title;
  const archiveTitle = archive?.title;
  if (!owner || !sourceTitle || !archiveTitle || sourceTitle === talkPage || sourceTitle === archiveTitle
    || getUserSubpageOwner(sourceTitle) !== owner || !archiveTitle.startsWith(`שיחת משתמש:${owner}/`)) {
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
  await api.edit(archiveTitle, summary, archiveHeader, redirectRevision);
  return true;
}
