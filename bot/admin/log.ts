import { findTemplates, getTemplateArrayData } from '../wiki/newTemplateParser';
import { IWikiApi } from '../wiki/WikiApi';
import { getUsersFromTagParagraph, Paragraph } from '../wiki/paragraphParser';
import { getInnerLinks } from '../wiki/wikiLinkParser';
import { appendSignedLog, formatLogEntries, getLogTitleData } from '../wiki/runLog';
import { ArticleLog } from './types';

export { getLogTitleData } from '../wiki/runLog';

const tagsPage = `משתמש:${process.env.BOT_NAME}/תיוג משתמשים`;

function isParagraphArray(logs: ArticleLog[] | Paragraph[]): logs is Paragraph[] {
  const firstElement = logs[0];

  return firstElement && 'content' in firstElement && 'name' in firstElement;
}

function getContentFromNeedProtectLogs(logs: ArticleLog[]): string {
  if (!logs.length) {
    return '';
  }

  return `* ${logs.map(({ title, text }) => `{{בקשת הגנה|${title}|${text}}}`).join('\n* ')}\n`;
}

let tagsPageContent: string | undefined;

async function getAdminUsersToTag(api: IWikiApi, users: string[] = []): Promise<string[]> {
  if (tagsPageContent == null) {
    const articleContent = await api.articleContent(tagsPage);
    tagsPageContent = articleContent.content;
  }
  if (!tagsPageContent) {
    return [];
  }
  const dynamicTagUsers = getInnerLinks(tagsPageContent);
  if (!dynamicTagUsers.length && !users.length) {
    return [];
  }
  return dynamicTagUsers.map(({ link, text }) => {
    if (link === text || !text) {
      return `[[${link}]]`;
    }
    return `[[${link}|${text}]]`;
  });
}

async function getUsersToTagFromSpecialPage(content?: string): Promise<string[]> {
  if (!content) {
    return [];
  }
  return getUsersFromTagParagraph(content, 'פסקת תיוג');
}

const REQUEST_PROTECTION_TEMPLATE_NAME = 'בקשת הגנה';
export function filterDuplicateLog(logs: ArticleLog[], logPageTitle: string, articleContent = ''): ArticleLog[] {
  const requestProtectionTemplates = findTemplates(
    articleContent,
    REQUEST_PROTECTION_TEMPLATE_NAME,
    logPageTitle,
  ).map(
    (template) => getTemplateArrayData(template, REQUEST_PROTECTION_TEMPLATE_NAME, logPageTitle),
  );
  const innerLinks = getInnerLinks(articleContent);
  const withoutLinks = logs.filter((log) => !innerLinks.some(({ link }) => link === log.title));
  if (!requestProtectionTemplates.length) {
    return withoutLinks;
  }
  return withoutLinks.filter(
    (log) => !requestProtectionTemplates.some(([file]) => file === log.title),
  );
}

function parseLogs(
  logs: ArticleLog[],
  logPageTitle: string,
  subParagraphCode: string,
  logPageContent = '',
) {
  const success = logs.filter((log) => !log.error && !log.skipped && !log.needProtection);
  const errors = logs.filter((log) => log.error);
  const skipped = filterDuplicateLog(
    logs.filter((log) => log.skipped),
    logPageTitle,
    logPageContent,
  );
  const needProtection = filterDuplicateLog(
    logs.filter((log) => log.needProtection),
    logPageTitle,
    logPageContent,
  );

  if (!success.length && !errors.length && !skipped.length && !needProtection.length) {
    return '';
  }

  const successContent = formatLogEntries(success);
  const errorContent = `${errors.length ? `${subParagraphCode}שגיאות${subParagraphCode}\n` : ''}${formatLogEntries(errors)}`;
  const skippedContent = `${skipped.length ? `${subParagraphCode}דפים שדולגו${subParagraphCode}\n` : ''}${formatLogEntries(skipped)}`;
  const needProtectionContent = `${needProtection.length ? `${subParagraphCode}דפים בעמוד הראשי שזקוקים להגנה${subParagraphCode}\n` : ''}${getContentFromNeedProtectLogs(needProtection)}`;

  return `${successContent}${errorContent}${skippedContent}${needProtectionContent}`;
}

function parseParagraphs(logs: Paragraph[], subParagraphCode: string) {
  return logs.reduce((acc, { content, name }) => `${acc}${subParagraphCode}${name}${subParagraphCode}\n${content}\n`, '');
}

export default async function writeAdminBotLogs(
  api: IWikiApi,
  logs: ArticleLog[] | Paragraph[],
  logPageTitle: string,
  tagAdminUsers = true,
) {
  const { content: logPageContent, revid } = await api.articleContent(logPageTitle);
  const { title, nightRun, titleAndSummary } = getLogTitleData(logPageContent ?? '');

  const subParagraphCode = nightRun ? '====' : '===';

  const content = isParagraphArray(logs) ? parseParagraphs(logs, subParagraphCode)
    : parseLogs(logs, logPageTitle, subParagraphCode, logPageContent);

  if (!content.length) {
    return;
  }
  const adminUsersToTag = tagAdminUsers ? await getAdminUsersToTag(api) : [];
  const specificUsersToTag = await getUsersToTagFromSpecialPage(logPageContent);
  await api.edit(
    logPageTitle,
    titleAndSummary,
    appendSignedLog(logPageContent, title, content, [...adminUsersToTag, ...specificUsersToTag]),
    revid,
  );
}
