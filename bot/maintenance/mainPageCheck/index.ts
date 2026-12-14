import { JSDOM } from 'jsdom';
import { runIdFromEvent, withRun } from '../../runHistory/identity';
import { getLocalDate } from '../../utilities';
import WikiApi, { IWikiApi } from '../../wiki/WikiApi';
import mainPageTemplates from '../../wiki/mainPageTemplates';

const SUMMARY = 'התראה על תוכן חסר בעמוד הראשי';
const QUOTE_DISCUSSION = 'ויקיפדיה:ציטוט יומי/הוספת ציטוט יומי/דיונים';
const IMAGE_DISCUSSION = 'ויקיפדיה:תמונה מומלצת/הוספה למומלצות/דיונים';
const sections = [
  {
    template: mainPageTemplates.didYouKnow,
    ownersPage: 'תבנית:אחראי הידעת?',
    discussion: 'שיחת ויקיפדיה:הידעת?',
  },
  {
    template: mainPageTemplates.featuredArticle,
    ownersPage: 'תבנית:אחראי על הערכים המומלצים',
    discussion: 'שיחת פורטל:ערכים מומלצים',
  },
  {
    template: mainPageTemplates.dailyQuote,
    ownersPage: QUOTE_DISCUSSION,
    discussion: QUOTE_DISCUSSION,
  },
  {
    template: mainPageTemplates.featuredImage,
    ownersPage: IMAGE_DISCUSSION,
    discussion: IMAGE_DISCUSSION,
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
  const fragment = JSDOM.fragment(await api.getParsedContent(section.ownersPage));
  const container = section.ownersPage === section.discussion
    ? [...fragment.querySelectorAll('li, p')].find(({ textContent }) => (
      /^\s*אחראי(?:ת|ם)? המיזם\s*:/u.test(String(textContent))
    ))
    : fragment;
  const userLinks = container?.querySelectorAll<HTMLAnchorElement>(
    'a[title^="משתמש:"], a[title^="משתמשת:"]',
  ) ?? [];
  const usernames = [...new Set([...userLinks].map(({ title }) => (
    title.replace(/^משתמשת?:| \(הדף אינו קיים\)$/gu, '')
  )))];
  if (!usernames.length) throw new Error(`No listed owners found on ${section.ownersPage}`);
  return usernames;
}

const noticeMarker = (title: string) => `<!-- main-page-check: ${title} -->`;

async function notifyOwners(api: IWikiApi, section: ReturnType<typeof getSlots>[number], dryRun: boolean) {
  const { content, revid } = await api.articleContent(section.discussion);
  const unreportedSlots = section.slots.filter(({ title }) => !content.includes(noticeMarker(title)));
  if (!unreportedSlots.length) return undefined;

  const owners = await getOwners(api, section);
  const heading = `חסר תוכן בעמוד הראשי – ${unreportedSlots[0].date}`;
  const tags = owners.map((owner) => `[[משתמש:${owner}|${owner}]]`).join(', ');
  const links = unreportedSlots.map(({ date, title }) => `[[:${title}|${date}]]`).join(', ');
  const markers = unreportedSlots.map(({ title }) => noticeMarker(title)).join('\n');
  const notice = `== ${heading} ==\n${markers}\n${tags}, חסר תוכן במדור בעמוד הראשי בתאריכים ${links}. ~~~~\n`;

  if (!dryRun) {
    await api.edit(section.discussion, SUMMARY, `${content}\n\n${notice}`, revid);
  }
  return { discussion: section.discussion, owners, notice };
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

  const notices = [];
  const errors = [];
  for (const section of missing) {
    try {
      const notice = await notifyOwners(api, section, dryRun);
      if (notice) notices.push(notice);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, `Failed to process ${errors.length} main page notice(s)`);

  return { missing: missing.flatMap(({ slots }) => slots.map(({ title }) => title)), notices };
}

export default checkMainPage;

export function main(event?: { dryRun?: boolean; runId?: string }, context?: { getRemainingTimeInMillis(): number }) {
  return withRun(runIdFromEvent(event), () => checkMainPage(WikiApi(), new Date(), event?.dryRun === true), {
    botName: 'בוט בדיקת תוכן בעמוד הראשי',
    remainingMs: context?.getRemainingTimeInMillis(),
  });
}
