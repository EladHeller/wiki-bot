import { IWikiApi } from '../../wiki/WikiApi';
import { findTemplate, getTemplateArrayData, getTemplateData } from '../../wiki/newTemplateParser';
import { getAllParagraphs } from '../../wiki/paragraphParser';
import { getInnerLink, getInnerLinks } from '../../wiki/wikiLinkParser';
import { nextWikiText } from '../../wiki/WikiParser';
import {
  extractFirstSignatureDate, extractLastSignatureDate, isInactiveForDays,
} from '../../utilities/signatureUtils';
import {
  getArchiveTitle,
  getParagraphRemovalText,
  getUndatedParagraphsToArchive,
  normalizeMultipleNewlines,
  removeArchivedUndatedParagraphsFromTracker,
  resolveArchiveTitle,
} from '../../utilities/archiveUtils';
import { asyncGeneratorMapWithSequence, contentFromPage } from '../../utilities';
import { WikiPage } from '../../types';
import { logger, stringify } from '../../utilities/logger';
import { archiveWatchlist } from '../../utilities/archiveWatchlist';

const ARCHIVE_BOX_TEMPLATE = 'תיבת ארכיון';
const AUTO_ARCHIVE_BOX_TEMPLATE = 'תיבת ארכיון אוטומטי';
const AUTO_ARCHIVE_TEMPLATE = 'בוט ארכוב אוטומטי';
const DELETE_DELIVERY_TEMPLATE = 'מחיקת הודעות תפוצה';
const NO_ARCHIVE_TEMPLATE = 'לא לארכוב';
const DIRECT_ARCHIVE_PARAMETER = 'מיקום דף ארכיון אחרון';
const WATCHLIST_SOURCE_PARAMETER = 'דף מקור למעקב';
const BOT_NOTIFICATION_HEADER = '== הודעה מבוט הארכוב ==';
const DEFAULT_INACTIVITY_DAYS = 30;
const MOVED_DISCUSSION_GRACE_DAYS = 7;
const DEFAULT_ARCHIVE_HEADER = '{{ארכיון}}';
const DEFAULT_ARCHIVE_SIZE = 150000;
const CREATE_ARCHIVE_SUMMARY = '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: יצירת דף ארכיון חדש';
const DEFAULT_DELETE_SUMMARY = '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: מחיקת הודעות תפוצה ללא ארכוב';
const SPECIAL_DELETE_SUMMARIES: Record<string, string> = {
  'ויקיפדיה:לוח מודעות': '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: מחיקת הודעות ישנות מלוח המודעות',
};

export interface UserTalkArchiveConfig {
  talkPage: string;
  inactivityDays: number;
  archiveBoxPage: string | null;
  directArchivePage: string | null;
  maxArchiveSize: number;
  archiveHeader: string;
  createNewArchive: boolean;
  watchlistSourcePage?: string;
  archiveDeliveryOnlyMessages?: boolean;
  archiveExpressions?: string;
  deleteExpressions?: string;
  shouldArchive: boolean;
}

export interface IUserTalkArchiveBotModel {
  run(): Promise<void>;
  getConfigFromPageContent(pageTitle: string, content: string): UserTalkArchiveConfig | null;
  archive(config: UserTalkArchiveConfig, paragraphs: string[]): Promise<void>;
}

async function getPageInfo(wikiApi: IWikiApi, title: string) {
  const [page] = await wikiApi.info([title]);
  return {
    exists: page?.missing == null,
    size: page?.length ?? 0,
    page,
  };
}

async function pageExists(wikiApi: IWikiApi, title: string): Promise<boolean> {
  const info = await getPageInfo(wikiApi, title);
  return info.exists;
}

async function getContentOrNull(wikiApi: IWikiApi, title: string) {
  const exists = await pageExists(wikiApi, title);
  if (!exists) {
    return null;
  }
  return wikiApi.articleContent(title);
}

async function getContent(wikiApi: IWikiApi, title: string) {
  const result = await getContentOrNull(wikiApi, title);
  if (!result) {
    throw new Error(`Missing content for ${title}`);
  }
  return result;
}

export function removeParagraphsFromContent(pageContent: string, paragraphsToRemove: string[]): string {
  const newContent = paragraphsToRemove.reduce(
    (content, paragraph) => content.replace(getParagraphRemovalText(content, paragraph), ''),
    pageContent,
  );

  const cleanedContent = normalizeMultipleNewlines(newContent);
  return cleanedContent.trimEnd();
}

export function collectBatchForArchive(
  paragraphs: string[],
  currentArchiveSize: number,
  maxArchiveSize: number,
): { batch: string[]; remaining: string[] } {
  let totalSize = currentArchiveSize;
  let batchSize = 0;

  const splitIndex = paragraphs.findIndex((paragraph) => {
    const newSize = totalSize + Buffer.byteLength(`\n\n${paragraph}`, 'utf8');
    if (newSize > maxArchiveSize && batchSize > 0) {
      return true;
    }
    totalSize = newSize;
    batchSize += 1;
    return false;
  });

  if (splitIndex === -1) {
    return { batch: paragraphs, remaining: [] };
  }

  return {
    batch: paragraphs.slice(0, splitIndex),
    remaining: paragraphs.slice(splitIndex),
  };
}

export function splitExpressions(expression?: string): string[] {
  return expression
    ? expression.split(';').map((ex) => ex.trim()).filter((ex) => ex.length > 0)
    : [];
}

function paragraphIdentity(paragraph: string): string | null {
  const heading = paragraph.match(/^[ \t]*==(?!=)[ \t]*(.+?)[ \t]*==(?!=)[ \t]*$/m)?.[1]
    .replace(/\s+/g, ' ')
    .trim();
  if (!heading) {
    return null;
  }
  const firstSignatureDate = extractFirstSignatureDate(paragraph);
  const dateKey = firstSignatureDate
    ? `${firstSignatureDate.getFullYear()}-${firstSignatureDate.getMonth() + 1}-${firstSignatureDate.getDate()}`
    : '';
  return `${heading}\u0000${dateKey}`;
}

export function filterParagraphsPresentInSnapshot(
  paragraphs: string[],
  snapshotContent: string,
  talkPage: string,
): boolean[] {
  const snapshotCounts = getAllParagraphs(snapshotContent, talkPage)
    .map(paragraphIdentity)
    .filter((identity): identity is string => identity != null)
    .reduce((counts, identity) => counts.set(identity, (counts.get(identity) ?? 0) + 1), new Map<string, number>());

  return paragraphs.map((paragraph) => {
    const identity = paragraphIdentity(paragraph);
    const count = identity ? snapshotCounts.get(identity) ?? 0 : 0;
    if (!identity || count === 0) {
      return false;
    }
    snapshotCounts.set(identity, count - 1);
    return true;
  });
}

function matchesWildcardExpression(text: string, expression?: string): boolean {
  if (!expression) {
    return true;
  }
  const expressions = splitExpressions(expression);
  if (expressions.length === 0) {
    return false;
  }
  return expressions.some((singleExpression) => {
    const escapedExpression = RegExp.escape(singleExpression).replace(/\\\*/g, '[\\s\\S]*');
    return new RegExp(escapedExpression, 'u').test(text);
  });
}

function incrementArchivePageName(archiveName: string): string | null {
  const suffix = archiveName.match(/\d+$/u)?.[0];
  return suffix ? `${archiveName.slice(0, -suffix.length)}${BigInt(suffix) + 1n}` : null;
}

function findDirectArchiveParameter(template: string, talkPage: string) {
  const parameterPattern = new RegExp(`^\\s*${DIRECT_ARCHIVE_PARAMETER}\\s*=\\s*`, 'u');
  let pipe = template.indexOf('|');
  let result: { start: number; value: string } | undefined;
  while (pipe !== -1) {
    const nextPipe = nextWikiText(template, pipe + 1, '|', false, talkPage);
    const parameter = template.slice(pipe + 1, nextPipe === -1 ? -2 : nextPipe);
    const key = parameter.match(parameterPattern)?.[0];
    if (key != null) {
      result = { start: pipe + 1 + key.length, value: parameter.slice(key.length).trimEnd() };
    }
    pipe = nextPipe;
  }
  return result;
}

function detectLinkStyle(archiveBoxContent: string, talkPage: string): string {
  const allLinks = getInnerLinks(archiveBoxContent);
  const subpageLinks = allLinks.filter(
    ({ link }) => resolveArchiveTitle(talkPage, link).startsWith(`${talkPage}/`),
  );
  const links = subpageLinks.length > 0 ? subpageLinks : allLinks;

  if (links.length === 0) {
    return '\n# ';
  }
  if (links.length < 2) {
    const [firstLink] = links;
    const firstLinkIndex = archiveBoxContent.indexOf(`[[${firstLink.link}`);
    const prefix = archiveBoxContent.slice(0, firstLinkIndex).trim().split('\n').at(-1)
      ?.trim();
    return prefix ? `\n${prefix}` : '\n#';
  }

  const lastLink = links[links.length - 1];
  const secondLastLink = links[links.length - 2];
  const lastLinkStart = archiveBoxContent.lastIndexOf(`[[${lastLink.link}`);
  const secondLastLinkEnd = archiveBoxContent.indexOf(
    ']]',
    archiveBoxContent.lastIndexOf(`[[${secondLastLink.link}`),
  ) + 2;

  const separator = archiveBoxContent.slice(secondLastLinkEnd, lastLinkStart);
  const structuralSeparator = separator.match(/((?:\r?\n|<br\s*\/?>)\s*[*#]?\s*)$/i);
  if (structuralSeparator) {
    return structuralSeparator[1];
  }

  const [, whitespaceSeparator] = separator.match(/^(\s*[*#]?\s*)/) as RegExpMatchArray;
  return whitespaceSeparator;
}

function getDisplayName(pagePath: string): string {
  const lastSlashIndex = pagePath.lastIndexOf('/');
  return lastSlashIndex >= 0 ? pagePath.slice(lastSlashIndex + 1) : pagePath;
}

export function addArchiveLinkToParameter(
  parameter: string,
  talkPage: string,
  archiveBoxPage: string,
  newArchivePage: string,
): string {
  const normalizedNewArchivePage = resolveArchiveTitle(talkPage, newArchivePage);
  const existingLinks = getInnerLinks(parameter);
  if (existingLinks.some(({ link }) => resolveArchiveTitle(talkPage, link) === normalizedNewArchivePage)) {
    return parameter;
  }

  const displayName = getDisplayName(newArchivePage);
  const archiveTitleLink = archiveBoxPage === talkPage && newArchivePage.startsWith(`${talkPage}/`)
    ? newArchivePage.slice(talkPage.length)
    : newArchivePage;
  const prefix = detectLinkStyle(parameter, talkPage);
  return `${parameter}${prefix}[[${archiveTitleLink}|${displayName}]]`;
}

async function getArchiveTitleFromBox(
  api: IWikiApi,
  archiveBoxPage: string,
  talkPage: string,
): Promise<{ archiveTitle: string } | { error: string }> {
  const boxContent = await getContent(api, archiveBoxPage);
  return getArchiveTitle(api, boxContent.content, talkPage, 'prefer-subpage');
}

async function notifyUserAboutArchive(
  api: IWikiApi,
  talkPage: string,
  message: string,
): Promise<void> {
  try {
    const { content, revid } = await getContent(api, talkPage);

    if (content.includes(BOT_NOTIFICATION_HEADER)) {
      logger.logWarning(`Skipping notification for ${talkPage}: already has bot notification`);
      return;
    }

    const notificationMessage = `\n${BOT_NOTIFICATION_HEADER}\n${message} ~~~~`;
    await api.edit(talkPage, '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הודעה מבוט הארכוב', content + notificationMessage, revid);
  } catch (error) {
    logger.logError(`Failed to notify user on ${talkPage}: ${stringify(error)}`);
  }
}

export default function UserTalkArchiveBotModel(
  wikiApi: IWikiApi,
): IUserTalkArchiveBotModel {
  function getConfigFromPageContent(pageTitle: string, content: string): UserTalkArchiveConfig | null {
    const deleteDeliveryTemplate = findTemplate(content, DELETE_DELIVERY_TEMPLATE, pageTitle);
    const template = [
      { name: AUTO_ARCHIVE_TEMPLATE, text: findTemplate(content, AUTO_ARCHIVE_TEMPLATE, pageTitle) },
      { name: AUTO_ARCHIVE_BOX_TEMPLATE, text: findTemplate(content, AUTO_ARCHIVE_BOX_TEMPLATE, pageTitle) },
      { name: DELETE_DELIVERY_TEMPLATE, text: deleteDeliveryTemplate },
    ].find(({ text }) => text);
    if (!template) {
      return null;
    }

    const { keyValueData: params = {} } = getTemplateData(template.text, template.name, pageTitle);

    const inactivityDaysStr = params['ימים מתגובה אחרונה']?.trim();
    const inactivityDays = inactivityDaysStr ? parseInt(inactivityDaysStr, 10) : DEFAULT_INACTIVITY_DAYS;

    if (deleteDeliveryTemplate) {
      return {
        talkPage: pageTitle,
        inactivityDays,
        archiveBoxPage: '',
        directArchivePage: '',
        maxArchiveSize: Number.MAX_SAFE_INTEGER,
        archiveHeader: '',
        createNewArchive: false,
        archiveDeliveryOnlyMessages: false,
        shouldArchive: false,
      };
    }

    const directArchivePageStr = params[DIRECT_ARCHIVE_PARAMETER]?.trim();
    const directArchivePage = directArchivePageStr
      ? (getInnerLink(directArchivePageStr)?.link ?? directArchivePageStr)
      : null;

    const archiveBoxPageStr = params['מיקום תבנית תיבת ארכיון']?.trim();
    let archiveBoxPage: string | null = pageTitle;
    if (directArchivePage) {
      archiveBoxPage = null;
    } else if (archiveBoxPageStr) {
      archiveBoxPage = getInnerLink(archiveBoxPageStr)?.link ?? archiveBoxPageStr;
    }

    const maxArchiveSizeStr = params['גודל דף ארכיון']?.trim().replace(/,/g, '');
    const maxArchiveSize = maxArchiveSizeStr ? parseInt(maxArchiveSizeStr, 10) : DEFAULT_ARCHIVE_SIZE;

    const archiveHeaderStr = params['ראש דף ארכיון']?.trim();
    const archiveHeader = archiveHeaderStr || DEFAULT_ARCHIVE_HEADER;

    const createNewArchiveStr = params['יצירת דף ארכיון חדש']?.trim();
    const createNewArchive = createNewArchiveStr !== 'לא';
    const watchlistSourceValue = params[WATCHLIST_SOURCE_PARAMETER]?.trim();
    const watchlistSourcePage = watchlistSourceValue && resolveArchiveTitle(
      pageTitle,
      getInnerLink(watchlistSourceValue)?.link ?? watchlistSourceValue,
    );
    const archiveDeliveryOnlyMessages = ['כן', 'yes', 'true', '1'].includes(
      params['ארכוב הודעות תפוצה']?.trim().toLowerCase() ?? '',
    );
    const archiveExpressions = params['ביטויים לארכוב']?.trim();
    const deleteExpressions = params['ביטויים למחיקה']?.trim();

    return {
      talkPage: pageTitle,
      inactivityDays,
      archiveBoxPage,
      directArchivePage,
      maxArchiveSize,
      archiveHeader,
      createNewArchive,
      ...(watchlistSourcePage ? { watchlistSourcePage } : {}),
      archiveDeliveryOnlyMessages,
      ...(archiveExpressions ? { archiveExpressions } : {}),
      ...(deleteExpressions ? { deleteExpressions } : {}),
      shouldArchive: true,
    };
  }

  function hasNoArchiveTemplate(paragraph: string): boolean {
    return findTemplate(paragraph, NO_ARCHIVE_TEMPLATE, '') !== '';
  }

  function extractYearAndWeekDate(paragraph: string): Date | null {
    const match = paragraph.match(/^[ \t]*==+[ \t]*.*?(20\d{2}) שבוע (\d{1,2})\b.*[ \t]*==+[ \t]*$/m);

    if (!match) {
      return null;
    }
    const year = parseInt(match[1], 10);
    const week = parseInt(match[2], 10);

    const date = new Date(year, 0, 1);
    date.setDate(date.getDate() + (week * 7) - 1);
    return date;
  }

  function isNewsletterHeader(paragraph: string): boolean {
    return /^[ \t]*==+[ \t]*.*חדשופדיה \d{4} שבוע \d{1,2}\b.*[ \t]*==+[ \t]*$/mu.test(paragraph);
  }

  function hasMessageDeliverySender(paragraph: string): boolean {
    return /משתמש:MediaWiki message delivery/u.test(paragraph);
  }

  function shouldDeleteOnlyParagraph(
    paragraph: string,
    archiveDeliveryOnlyMessages: boolean,
  ): boolean {
    if (archiveDeliveryOnlyMessages) {
      return false;
    }
    const signatures = paragraph.match(/(\d{1,2}):(\d{2}),\s+(\d{1,2})\s+ב([א-ת]+)\s+(\d{4})/gu) ?? [];
    const hasNoDiscussionReplies = signatures.length <= 1;
    return (hasMessageDeliverySender(paragraph) && hasNoDiscussionReplies) || isNewsletterHeader(paragraph);
  }

  function classifyArchivableParagraphs(
    allParagraphs: string[],
    inactivityDays: number,
    archiveDeliveryOnlyMessages: boolean,
    shouldArchive: boolean,
    archiveExpressions?: string,
    deleteExpressions?: string,
  ): { archive: string[]; deleteOnly: string[]; undated: string[] } {
    const paragraphsToArchive: string[] = [];
    const deleteOnly: string[] = [];
    const undated: string[] = [];
    const archiveEnabled = shouldArchive && (archiveExpressions != null || deleteExpressions == null);
    const deleteEnabled = deleteExpressions != null || archiveExpressions == null;

    allParagraphs.forEach((paragraph) => {
      if (hasNoArchiveTemplate(paragraph)) {
        return;
      }

      const lastSignatureDate = extractLastSignatureDate(paragraph) || extractYearAndWeekDate(paragraph);
      const isInactive = lastSignatureDate != null && isInactiveForDays(lastSignatureDate, inactivityDays);

      if (deleteEnabled) {
        const matchesDeleteExpressions = deleteExpressions
          ? matchesWildcardExpression(paragraph, deleteExpressions)
          : shouldDeleteOnlyParagraph(paragraph, archiveDeliveryOnlyMessages);

        if (matchesDeleteExpressions && isInactive) {
          deleteOnly.push(paragraph);
          return;
        }
      }

      if (!archiveEnabled) {
        return;
      }

      if (!matchesWildcardExpression(paragraph, archiveExpressions)) {
        return;
      }

      if (isInactive) {
        paragraphsToArchive.push(paragraph);
      } else if (lastSignatureDate == null) {
        undated.push(paragraph);
      }
    });
    return { archive: paragraphsToArchive, deleteOnly, undated };
  }

  function watchlistSource(config: UserTalkArchiveConfig) {
    return config.watchlistSourcePage
      ? { title: config.watchlistSourcePage, talkPage: config.talkPage }
      : undefined;
  }

  async function archiveParagraphs(
    config: UserTalkArchiveConfig,
    paragraphs: string[],
    archiveTitle: string,
  ): Promise<void> {
    const { talkPage, archiveHeader } = config;
    const archiveSummary = '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב אוטומטי של דיונים ישנים';
    const paragraphsContent = paragraphs.join('\n\n');

    const existingArchiveContent = await getContentOrNull(wikiApi, archiveTitle);

    if (existingArchiveContent) {
      const newContent = `${existingArchiveContent.content}\n\n${paragraphsContent}`;
      await wikiApi.edit(archiveTitle, archiveSummary, newContent, existingArchiveContent.revid);
    } else {
      const newContent = `${archiveHeader}\n\n${paragraphsContent}`;
      await archiveWatchlist.createPage(wikiApi, archiveTitle, archiveSummary, newContent, watchlistSource(config));
    }

    const { content: sourceContent, revid: sourceRevid } = await getContent(wikiApi, talkPage);
    const updatedContent = removeParagraphsFromContent(sourceContent, paragraphs);
    await wikiApi.edit(talkPage, archiveSummary, updatedContent, sourceRevid, undefined, true);
  }

  async function updateArchiveBoxWithNewPage(
    api: IWikiApi,
    talkPage: string,
    archiveBoxPage: string,
    newArchivePage: string,
  ): Promise<void> {
    const { content, revid } = await getContent(api, archiveBoxPage);
    const simpleArchiveBox = findTemplate(content, ARCHIVE_BOX_TEMPLATE, archiveBoxPage);
    const autoArchiveBox = findTemplate(content, AUTO_ARCHIVE_BOX_TEMPLATE, archiveBoxPage);
    const isSimpleArchiveBox = !!simpleArchiveBox;
    const archiveBox = simpleArchiveBox || autoArchiveBox;
    if (!archiveBox) {
      throw new Error('תיבת ארכיון לא נמצאה');
    }

    const data = getTemplateArrayData(
      archiveBox,
      isSimpleArchiveBox ? ARCHIVE_BOX_TEMPLATE : AUTO_ARCHIVE_BOX_TEMPLATE,
      archiveBoxPage,
      true,
    );

    if (data.length === 0) {
      const newArchiveLink = addArchiveLinkToParameter('', talkPage, archiveBoxPage, newArchivePage);
      const newTemplate = `${archiveBox.slice(0, -2)}|${newArchiveLink}}}`;

      await api.edit(
        archiveBoxPage,
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הוספת דף ארכיון חדש',
        content.replace(archiveBox, newTemplate),
        revid,
      );
    } else {
      const [parameter] = data;
      const newParameter = addArchiveLinkToParameter(parameter, talkPage, archiveBoxPage, newArchivePage);
      if (newParameter === parameter) {
        return;
      }

      await api.edit(
        archiveBoxPage,
        '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: הוספת דף ארכיון חדש',
        content.replace(parameter, newParameter),
        revid,
      );
    }
  }

  async function updateDirectArchiveTemplateParameter(
    talkPage: string,
    oldArchivePage: string,
    newArchivePage: string,
  ): Promise<void> {
    const { content, revid } = await getContent(wikiApi, talkPage);
    const template = findTemplate(content, AUTO_ARCHIVE_TEMPLATE, talkPage)
      || findTemplate(content, AUTO_ARCHIVE_BOX_TEMPLATE, talkPage);

    if (!template) {
      throw new Error('תבנית בוט ארכוב אוטומטי לא נמצאה');
    }

    const parameter = findDirectArchiveParameter(template, talkPage);
    const archivePage = parameter && (getInnerLink(parameter.value)?.link ?? parameter.value);
    if (archivePage === newArchivePage) {
      return;
    }
    if (!parameter || archivePage !== oldArchivePage) {
      throw new Error(`${DIRECT_ARCHIVE_PARAMETER} השתנה`);
    }
    const { start, value } = parameter;
    const updatedTemplate = template.slice(0, start)
      + value.replace(oldArchivePage, () => newArchivePage)
      + template.slice(start + value.length);

    await wikiApi.edit(
      talkPage,
      '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: עדכון דף ארכיון חדש',
      content.replace(template, () => updatedTemplate),
      revid,
    );
  }

  interface ArchiveStrategy {
    archiveTitle: string;
    maxSizeNotification: string;
    onArchiveAdvanced: (currentArchiveTitle: string, nextArchiveTitle: string) => Promise<void>;
  }

  async function getArchivePageInfo(config: UserTalkArchiveConfig, archiveTitle: string) {
    const info = await getPageInfo(wikiApi, archiveTitle);
    if (info.exists && await archiveWatchlist.recoverPage(
      wikiApi,
      archiveTitle,
      CREATE_ARCHIVE_SUMMARY,
      config.archiveHeader,
      watchlistSource(config),
    )) {
      return { exists: true, size: Buffer.byteLength(config.archiveHeader, 'utf8') };
    }
    return info;
  }

  async function createNextArchivePage(
    currentArchiveTitle: string,
    config: UserTalkArchiveConfig,
    onArchiveAdvanced: ArchiveStrategy['onArchiveAdvanced'],
  ): Promise<string | null> {
    const newArchiveTitle = incrementArchivePageName(currentArchiveTitle);
    if (!newArchiveTitle) {
      return null;
    }

    const { exists } = await getArchivePageInfo(config, newArchiveTitle);
    if (!exists) {
      await archiveWatchlist.createPage(
        wikiApi,
        newArchiveTitle,
        CREATE_ARCHIVE_SUMMARY,
        config.archiveHeader,
        watchlistSource(config),
      );
    }
    await onArchiveAdvanced(currentArchiveTitle, newArchiveTitle);

    return newArchiveTitle;
  }

  async function handleArchiveOverflow(
    config: UserTalkArchiveConfig,
    currentArchiveTitle: string,
    onArchiveAdvanced: ArchiveStrategy['onArchiveAdvanced'],
    notificationMessage: string,
  ): Promise<string | null> {
    const { talkPage } = config;
    if (!config.createNewArchive) {
      await notifyUserAboutArchive(wikiApi, talkPage, notificationMessage);
      return null;
    }

    const newArchiveTitle = await createNextArchivePage(currentArchiveTitle, config, onArchiveAdvanced);
    if (!newArchiveTitle) {
      await notifyUserAboutArchive(
        wikiApi,
        talkPage,
        `דף הארכיון [[${currentArchiveTitle}]] מלא, אך לא ניתן ליצור דף חדש אוטומטית. יש ליצור דף ארכיון חדש ידנית.`,
      );
      return null;
    }

    return newArchiveTitle;
  }

  async function performArchive(
    config: UserTalkArchiveConfig,
    paragraphs: string[],
    strategy: ArchiveStrategy,
  ): Promise<string[]> {
    const { archiveHeader, maxArchiveSize } = config;
    const headerSize = Buffer.byteLength(archiveHeader, 'utf8');
    let currentArchiveTitle = strategy.archiveTitle;
    let remainingParagraphs = paragraphs;
    const archivedParagraphs: string[] = [];

    while (remainingParagraphs.length > 0) {
      const archiveInfo = await getArchivePageInfo(config, currentArchiveTitle);

      if (archiveInfo.exists && archiveInfo.size >= maxArchiveSize && archiveInfo.size > headerSize) {
        const newTitle = await handleArchiveOverflow(
          config,
          currentArchiveTitle,
          strategy.onArchiveAdvanced,
          strategy.maxSizeNotification,
        );
        if (!newTitle) {
          return archivedParagraphs;
        }
        currentArchiveTitle = newTitle;
      } else {
        const currentSize = archiveInfo.exists ? archiveInfo.size : headerSize;
        const { batch, remaining } = collectBatchForArchive(
          remainingParagraphs,
          currentSize,
          maxArchiveSize,
        );

        await archiveParagraphs(config, batch, currentArchiveTitle);
        archivedParagraphs.push(...batch);
        remainingParagraphs = remaining;

        if (remaining.length > 0) {
          const newTitle = await handleArchiveOverflow(
            config,
            currentArchiveTitle,
            strategy.onArchiveAdvanced,
            `דף הארכיון [[${currentArchiveTitle}]] הגיע לגודל המקסימלי ויש עוד תוכן לארכוב. יש ליצור דף ארכיון חדש.`,
          );
          if (!newTitle) {
            return archivedParagraphs;
          }
          currentArchiveTitle = newTitle;
        }
      }
    }

    return archivedParagraphs;
  }

  async function archiveWithArchiveBox(
    config: UserTalkArchiveConfig,
    archiveBoxPage: string,
    paragraphs: string[],
  ): Promise<string[]> {
    const { talkPage } = config;
    const archiveTitleResult = await getArchiveTitleFromBox(wikiApi, archiveBoxPage, talkPage);

    if ('error' in archiveTitleResult) {
      if (archiveTitleResult.error === 'התוכן של תיבת הארכיון לא נמצא') {
        const firstArchiveName = 'ארכיון 1';
        const archiveTitle = `${talkPage}/${firstArchiveName}`;

        await updateArchiveBoxWithNewPage(wikiApi, talkPage, archiveBoxPage, archiveTitle);
        return performArchive(config, paragraphs, {
          archiveTitle,
          maxSizeNotification: `דף הארכיון [[${archiveTitle}]] הגיע לגודל המקסימלי. `
            + 'יש ליצור דף ארכיון חדש ולעדכן את תיבת הארכיון.',
          onArchiveAdvanced: (_currentArchiveTitle, newArchiveTitle) => updateArchiveBoxWithNewPage(
            wikiApi,
            talkPage,
            archiveBoxPage,
            newArchiveTitle,
          ),
        });
      }
      await notifyUserAboutArchive(wikiApi, talkPage, archiveTitleResult.error);
      return [];
    }

    return performArchive(config, paragraphs, {
      archiveTitle: archiveTitleResult.archiveTitle,
      maxSizeNotification: `דף הארכיון [[${archiveTitleResult.archiveTitle}]] הגיע לגודל המקסימלי. יש ליצור דף ארכיון חדש ולעדכן את תיבת הארכיון.`,
      onArchiveAdvanced: (_currentArchiveTitle, newArchiveTitle) => updateArchiveBoxWithNewPage(
        wikiApi,
        talkPage,
        archiveBoxPage,
        newArchiveTitle,
      ),
    });
  }

  async function archiveWithDirectPage(
    config: UserTalkArchiveConfig,
    directArchivePage: string,
    paragraphs: string[],
  ): Promise<string[]> {
    return performArchive(config, paragraphs, {
      archiveTitle: directArchivePage,
      maxSizeNotification: `דף הארכיון [[${directArchivePage}]] הגיע לגודל המקסימלי. יש ליצור דף ארכיון חדש ולעדכן את {{תב|בוט ארכוב אוטומטי}}.`,
      onArchiveAdvanced: (currentArchiveTitle, newArchiveTitle) => updateDirectArchiveTemplateParameter(
        config.talkPage,
        currentArchiveTitle,
        newArchiveTitle,
      ),
    });
  }

  async function archive(config: UserTalkArchiveConfig, paragraphs: string[]): Promise<void> {
    if (paragraphs.length === 0) {
      return;
    }
    let archivedParagraphs: string[] = [];

    if (config.archiveBoxPage) {
      archivedParagraphs = await archiveWithArchiveBox(
        config,
        config.archiveBoxPage,
        paragraphs,
      );
    } else if (config.directArchivePage) {
      archivedParagraphs = await archiveWithDirectPage(
        config,
        config.directArchivePage,
        paragraphs,
      );
    } else {
      throw new Error('Either archive box page or direct archive page must be provided');
    }

    await removeArchivedUndatedParagraphsFromTracker(wikiApi, config.talkPage, archivedParagraphs);
  }

  async function processPage(page: WikiPage): Promise<void> {
    if (page.title === `תבנית:${AUTO_ARCHIVE_BOX_TEMPLATE}`) {
      return;
    }
    const { content } = contentFromPage(page);
    if (!content) {
      logger.logWarning(`No content found for ${page.title}`);
      return;
    }

    const config = getConfigFromPageContent(page.title, content);
    if (!config) {
      logger.logWarning(`No valid config found for ${page.title}`);
      return;
    }

    const { content: latestContent, revid } = await getContent(wikiApi, config.talkPage);
    const allParagraphs = getAllParagraphs(latestContent, config.talkPage);
    const {
      archive: archivableByDate,
      deleteOnly: paragraphsToDeleteOnly,
      undated: undatedParagraphs,
    } = classifyArchivableParagraphs(
      allParagraphs,
      config.inactivityDays,
      Boolean(config.archiveDeliveryOnlyMessages),
      config.shouldArchive,
      config.archiveExpressions,
      config.deleteExpressions,
    );
    const datedCandidates = [...archivableByDate, ...paragraphsToDeleteOnly];
    let datedCandidateFlags = datedCandidates.map(() => false);
    if (datedCandidates.length > 0) {
      try {
        const snapshotDate = new Date(Date.now() - MOVED_DISCUSSION_GRACE_DAYS * 24 * 60 * 60 * 1000);
        const snapshot = await wikiApi.articleContentAt(config.talkPage, snapshotDate);
        if (snapshot) {
          datedCandidateFlags = filterParagraphsPresentInSnapshot(
            datedCandidates,
            snapshot.content,
            config.talkPage,
          );
        }
      } catch (error) {
        logger.logWarning(
          `Failed to load archive snapshot for ${config.talkPage}: ${stringify(error)}`,
        );
      }
    }
    const gatedArchivableByDate = archivableByDate.filter((_, index) => datedCandidateFlags[index]);
    const gatedParagraphsToDeleteOnly = paragraphsToDeleteOnly
      .filter((_, index) => datedCandidateFlags[archivableByDate.length + index]);

    const undatedParagraphsToArchive = await getUndatedParagraphsToArchive(
      wikiApi,
      config.talkPage,
      undatedParagraphs,
      { type: 'inactivityDays', inactivityDays: config.inactivityDays },
    );
    const archivableParagraphsSet = new Set([
      ...gatedArchivableByDate,
      ...undatedParagraphsToArchive.map((item) => item.paragraph),
    ]);
    const archivableParagraphs = allParagraphs.filter((paragraph) => archivableParagraphsSet.has(paragraph));

    if (gatedParagraphsToDeleteOnly.length > 0) {
      const updatedContent = removeParagraphsFromContent(latestContent, gatedParagraphsToDeleteOnly);
      await wikiApi.edit(
        config.talkPage,
        SPECIAL_DELETE_SUMMARIES[config.talkPage] ?? DEFAULT_DELETE_SUMMARY,
        updatedContent,
        revid,
        undefined,
        true,
      );
    }

    if (archivableParagraphs.length > 0) {
      await archive(config, archivableParagraphs);
    }
  }

  async function run(): Promise<void> {
    const generator = wikiApi.getArticlesWithTemplate(AUTO_ARCHIVE_TEMPLATE, undefined, 'תבנית', '*');
    const generator2 = wikiApi.getArticlesWithTemplate(AUTO_ARCHIVE_BOX_TEMPLATE, undefined, 'תבנית', '*');
    const generator3 = wikiApi.getArticlesWithTemplate(DELETE_DELIVERY_TEMPLATE, undefined, 'תבנית', '*');
    const generatorCallback = (page: WikiPage) => async () => {
      try {
        await processPage(page);
      } catch (error) {
        logger.logError(`Failed to process ${page.title}: ${stringify(error)}`);
      }
    };
    await asyncGeneratorMapWithSequence(
      1,
      generator,
      generatorCallback,
    );
    await asyncGeneratorMapWithSequence(
      1,
      generator2,
      generatorCallback,
    );
    await asyncGeneratorMapWithSequence(
      1,
      generator3,
      generatorCallback,
    );
  }

  return {
    run,
    getConfigFromPageContent,
    archive,
  };
}
