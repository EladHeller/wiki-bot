import { botNames } from '../../runHistory/botNames';
import { runIdFromEvent, withRun } from '../../runHistory/identity';
import { contentFromPage, getLocalDate } from '../../utilities';
import { logger } from '../../utilities/logger';
import WikiApi, { IWikiApi } from '../../wiki/WikiApi';
import mainPageTemplates from '../../wiki/mainPageTemplates';
import { getParagraphContent } from '../../wiki/paragraphParser';
import { appendSignedLog, formatLogEntries, getLogTitleData } from '../../wiki/runLog';
import { getInnerLinks } from '../../wiki/wikiLinkParser';
import { parseMembers } from '../inactiveKnowledgeExperts/memberships';

const LOG_PAGE = 'ויקיפדיה:בוט/בדיקת מדורים בעמוד הראשי';
const TAG_SECTION = 'פסקת תיוג';
const TAG_SIGNUP = `==${TAG_SECTION}==\nלהרשמה לתיוג, הוסיפו קישור לדף המשתמש שלכם בשורה נפרדת.\n`;
const sections = [
  {
    template: mainPageTemplates.didYouKnow,
    ownersPage: 'תבנית:אחראי הידעת?',
  },
  {
    template: mainPageTemplates.featuredArticle,
    ownersPage: 'תבנית:אחראי על הערכים המומלצים',
  },
  {
    template: mainPageTemplates.dailyQuote,
    ownersPage: 'ויקיפדיה:ציטוט יומי/הוספת ציטוט יומי/דיונים',
    ownersOnDiscussion: true,
  },
  {
    template: mainPageTemplates.featuredImage,
    ownersPage: 'ויקיפדיה:תמונה מומלצת/הוספה למומלצות/דיונים',
    ownersOnDiscussion: true,
  },
];

const israelDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jerusalem' });
const DAY_MS = 86_400_000;

function getSlots(now: Date) {
  const today = Date.parse(israelDate.format(now));
  const dates = [1, 2, 3].map((offset) => getLocalDate(new Date(today + offset * DAY_MS).toISOString(), 'UTC'));
  return sections.map((section) => ({
    ...section,
    slots: dates.map((date) => ({ date, title: `${section.template} ${date}` })),
  }));
}

async function getOwners(api: IWikiApi, section: typeof sections[number]) {
  const { content } = await api.articleContent(section.ownersPage);
  const ownerList = section.ownersOnDiscussion
    ? /^[ \t*':]*אחראי(?:ת|ם)? המיזם[ \t]*:.*$/mu.exec(content)?.[0] ?? ''
    : content;
  const owners = parseMembers(ownerList).map(({ username }) => username);
  if (!owners.length) throw new Error(`No listed owners found on ${section.ownersPage}`);
  return owners;
}

async function saveLogPage(api: IWikiApi, summary: string, content: string, revid?: number) {
  if (revid === undefined) await api.create(LOG_PAGE, summary, content);
  else await api.edit(LOG_PAGE, summary, content, revid);
}

async function checkMainPage(api: IWikiApi, now: Date, dryRun: boolean) {
  const checks = getSlots(now);
  const titles = checks.flatMap(({ slots }) => slots.map(({ title }) => title));
  const pages = new Map((await api.info(titles)).map((page) => [page.title, page]));
  const missing = checks.map((section) => ({
    ...section,
    slots: section.slots.filter(({ title }) => {
      const page = pages.get(title);
      if (!page) throw new Error(`No page info returned for ${title}`);
      return 'missing' in page;
    }),
  })).filter(({ slots }) => slots.length);

  const page = await api.getPage(LOG_PAGE);
  const { content, revid } = page.revisions?.length ? contentFromPage(page) : {};
  if (!('missing' in page) && (content === undefined || revid === undefined)) {
    throw new Error(`No revision returned for ${LOG_PAGE}`);
  }
  const currentContent = content ?? '';
  const signup = getParagraphContent(currentContent, TAG_SECTION);
  const logContent = signup === null ? `${TAG_SIGNUP}\n${currentContent}` : currentContent;
  const date = getLocalDate(now.toISOString(), 'Asia/Jerusalem');
  const { title: heading, titleAndSummary } = getLogTitleData(logContent, date);
  const today = getParagraphContent(logContent, titleAndSummary, LOG_PAGE, true);
  const reported = new Set(getInnerLinks(today ?? '').map(({ link }) => link));
  const unreported = missing.map((section) => ({
    ...section,
    slots: section.slots.filter(({ title }) => !reported.has(title)),
  })).filter(({ slots }) => slots.length);
  const missingTitles = missing.flatMap(({ slots }) => slots.map(({ title }) => title));

  if (!unreported.length) {
    if (!dryRun && signup === null) await saveLogPage(api, TAG_SECTION, logContent, revid);
    return { missing: missingTitles, log: undefined };
  }

  const ownerResults = await Promise.allSettled(unreported.map((section) => getOwners(api, section)));
  const logs = unreported.flatMap(({ slots }) => slots.map(({ title }) => ({ text: `חסרה [[:${title}]]` })));
  const owners = ownerResults.flatMap((result, index) => {
    if (result.status === 'fulfilled') return result.value;
    logger.logError(result.reason);
    const { ownersPage } = unreported[index];
    logs.push({ text: `לא ניתן לקרוא את רשימת האחראים בדף [[:${ownersPage}]]` });
    return [];
  });
  const subscribers = parseMembers(signup ?? '').map(({ username }) => username);
  const usersToTag = [...owners, ...subscribers].map((username) => `[[משתמש:${username}|${username}]]`);
  const entries = formatLogEntries(logs);
  const updatedContent = today
    ? logContent.replace(today, () => `${appendSignedLog(today.trimEnd(), heading, entries, usersToTag)}\n\n`)
    : appendSignedLog(logContent, heading, entries, usersToTag);
  const log = { title: LOG_PAGE, summary: titleAndSummary, content: updatedContent };
  if (!dryRun) await saveLogPage(api, log.summary, log.content, revid);
  return { missing: missingTitles, log };
}

export default checkMainPage;

export function main(event?: { dryRun?: boolean; runId?: string }, context?: { getRemainingTimeInMillis(): number }) {
  return withRun(runIdFromEvent(event), () => checkMainPage(WikiApi(), new Date(), event?.dryRun === true), {
    botName: botNames.mainPageCheck.he,
    remainingMs: context?.getRemainingTimeInMillis(),
  });
}
