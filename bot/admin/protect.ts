import { botNames } from '../runHistory/botNames';
/* eslint-disable import/prefer-default-export */
import { getLocalDate, promiseSequence } from '../utilities';
import writeAdminBotLogs from './log';
import runLogicalBots from '../decorators/runLogicalBots';
import shabathProtectorDecorator from '../decorators/shabathProtector';
import { ArticleLog } from './types';
import pagesWithoutProtectInMainPage from './pagesWithoutProtectInMainPage';
import pagesWithCopyrightIssuesInMainPage from './pagesWithCopyrightIssuesInMainPage';
import { IWikiApi } from '../wiki/WikiApi';
import mainPageTemplates from '../wiki/mainPageTemplates';
import { logger } from '../utilities/logger';
import { type PageInfo } from '../types';

function getMonthTemplates(month: number, year: number, startWithDay = 1) {
  const dates: string[] = [];
  for (let i = startWithDay; i <= 31; i += 1) {
    const date = getLocalDate(`${year}-${month}-${i}`);
    if (date.startsWith(i.toString())) {
      dates.push(getLocalDate(`${year}-${month}-${i}`));
    }
  }
  return dates;
}

const templates = Object.values(mainPageTemplates);

const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

const runChecks = false;
const validProtects = ['autoconfirmed', 'sysop', 'editautopatrolprotected', 'templateeditor'];

const MAIN_PAGE_PROTECT = 'edit=editautopatrolprotected|move=editautopatrolprotected';
const UNIT_NAMESPACE_PROTECT = 'edit=autoconfirmed|move=autoconfirmed';

const TEMPLATE_NAMESPACE = 10;
const MODULE_NAMESPACE = 828;
const TEMPLATE_CSS_SEARCH = 'contentmodel:sanitized-css';

async function needProtectFromTitles(api: IWikiApi, titles: string[]): Promise<string[]> {
  const promises: Array<Promise<PageInfo[]>> = [];
  for (let i = 0; i < titles.length; i += 50) {
    promises.push(api.info(titles.slice(i, i + 50)));
  }
  const pagesInfo = (await Promise.all(promises)).flat();
  return pagesInfo
    .filter((pageInfo) => {
      if (('missing' in pageInfo) || !pageInfo.title) {
        return false;
      }
      const editProtect = pageInfo.protection?.some(({ level, type, expiry }) => type === 'edit' && validProtects.includes(level) && expiry === 'infinity');
      const moveProtect = pageInfo.protection?.some(({ level, type, expiry }) => type === 'move' && validProtects.includes(level) && expiry === 'infinity');
      return (!editProtect || !moveProtect);
    })
    .map<string>(({ title }) => title || '');
}

async function getTemplatesByDate(api: IWikiApi) {
  const needToProtect: string[] = [];
  const currMonth = new Date().getMonth() + 1;
  const currDay = new Date().getDate();
  const currYear = new Date().getFullYear();
  const nextYear = currYear + 1;

  await Promise.all(months.map(async (month) => {
    const monthDates = getMonthTemplates(
      month,
      month < currMonth ? nextYear : currYear,
      month === currMonth ? currDay : 1,
    );
    await Promise.all(templates.map(async (template) => {
      const needProtection = await needProtectFromTitles(api, monthDates.map((date) => `${template} ${date}`));
      needToProtect.push(...needProtection);
    }));
  }));
  return needToProtect;
}

export async function getTemplatesByCategory(api: IWikiApi, category: string, exceptCategryFormat?: string) {
  const generator = api.listCategory(category);
  const needToProtect: string[] = [];
  for await (const pages of generator) {
    const relevent = pages.filter((page: any) => !page.sortkeyprefix.startsWith('*')) ?? [];
    const releventToProtect = relevent.filter((page) => !page.title.startsWith('קטגוריה:'));
    const batches: any[] = [];
    for (let i = 0; i < releventToProtect.length; i += 25) {
      batches.push(releventToProtect.slice(i, i + 25));
    }
    await promiseSequence(10, batches.map((batch) => async () => {
      const needProtection = await needProtectFromTitles(api, batch.map((page: any) => page.title));
      needToProtect.push(...needProtection);
    }));
    const categories = relevent
      .filter((page: any) => page.title.startsWith('קטגוריה:') && (!exceptCategryFormat || !page.title.includes(exceptCategryFormat)))
      .map(({ title }) => title.replace('קטגוריה:', ''));
    for (const cat of categories) {
      console.log(`Getting ${cat}`);
      const categoryNeedToProtect = await getTemplatesByCategory(api, cat);
      needToProtect.push(...categoryNeedToProtect);
    }
  }
  return needToProtect;
}

async function getUnitPagesToProtect(api: IWikiApi) {
  const generator = api.allPages(MODULE_NAMESPACE);
  const needToProtect: string[] = [];
  for await (const pages of generator) {
    const titles = pages.map((p) => p.title).filter((title) => !title.endsWith('/תיעוד') && !title.startsWith('יחידה:ארגז חול'));
    const needProtection = await needProtectFromTitles(api, titles);
    needToProtect.push(...needProtection);
  }
  return needToProtect;
}

async function getTemplateCssPagesToProtect(api: IWikiApi) {
  const needToProtect: string[] = [];
  for await (const pages of api.searchPages(TEMPLATE_CSS_SEARCH, [TEMPLATE_NAMESPACE])) {
    const titles = pages.map((p) => p.title).filter((title): title is string => title?.endsWith('.css'));
    const needProtection = await needProtectFromTitles(api, titles);
    needToProtect.push(...needProtection);
  }
  return needToProtect;
}

function isConvertBotPageToProtect(template: string): boolean {
  return template.startsWith('שיחת תבנית:')
    || template.startsWith('שיחת קטגוריה:')
    || template.includes('הסבה')
    || template.includes('הסרה')
    || template.includes('הסרת')
    || template.includes('תיקון')
    || template.includes('דפים')
    || template.includes('הסבת')
    || template.includes('פרמטר')
    || template.includes('ניקיון')
    || template.includes('שאילתות')
    || template.startsWith('משתמש:בורה בורה/')
    || template.startsWith('משתמש:עמד/')
    || template.startsWith('משתמש:Kotz/');
}

function filterConvertBotPages(allConvertPages: string[]): string[] {
  return allConvertPages.filter(isConvertBotPageToProtect);
}

async function collectMainPagePagesToProtect(api: IWikiApi): Promise<string[]> {
  const didYouKnowTemplates = await getTemplatesByCategory(api, 'תבניות הידעת?');
  let needToProtect = didYouKnowTemplates.filter((template) => template.startsWith('תבנית:הידעת?'));

  const portalTemplates = await getTemplatesByCategory(api, 'פורטלים: קטעי "ערך מומלץ"');
  needToProtect = needToProtect.concat(portalTemplates.filter(
    (template) => template.startsWith('פורטל:ערכים מומלצים/ערכים') || template.startsWith('תבנית:ערך מומלץ'),
  ));

  const articleGroups = await getTemplatesByCategory(api, 'תבניות ניווט - מקבצי ערכים');
  needToProtect = needToProtect.concat(articleGroups.filter((template) => template.startsWith('תבנית:מקבץ ערכים')));

  const dailyQuoteTemplates = await getTemplatesByCategory(api, 'תבניות ציטוט יומי');
  needToProtect = needToProtect.concat(
    dailyQuoteTemplates.filter((template) => template.match(/ציטוט יומי \d{1,2} ב[א-ת]{3,7} \d{4}/)),
  );

  const recomendedImages = await getTemplatesByCategory(api, 'תבניות תמונה מומלצת');
  needToProtect = needToProtect.concat(
    recomendedImages.filter((template) => template.match(/תמונה מומלצת \d{1,2} ב[א-ת]{3,7} \d{4}/)),
  );

  const templatesByDate = await getTemplatesByDate(api);
  return needToProtect.concat(templatesByDate);
}

async function getConvertBotPagesToProtect(api: IWikiApi): Promise<string[]> {
  return getTemplatesByCategory(
    api,
    'ויקיפדיה/בוט/בוט ההסבה/דפי מפרט',
    'ויקיפדיה/בוט/בוט ההסבה/דפי פלט',
  );
}

async function protectPages(
  api: IWikiApi,
  titles: string[],
  protections: string,
  reason: string,
): Promise<string[]> {
  const errors: string[] = [];
  for (const title of titles) {
    try {
      console.log(`Protecting ${title}`);
      await api.protect(title, protections, 'never', reason);
    } catch (e) {
      console.log(`Failed to protect ${title}`);
      logger.logError(e);
      errors.push(title);
    }
  }
  return errors;
}

function articleLogsFromTitles(
  titles: string[],
  errors: string[],
  getSkipped?: (title: string) => boolean,
): ArticleLog[] {
  return titles.map((title) => ({
    title,
    text: `[[${title}]]`,
    error: errors.includes(title),
    ...(getSkipped ? { skipped: getSkipped(title) } : {}),
  }));
}

async function writeConvertPageLogs(
  api: IWikiApi,
  allConvertPages: string[],
  convertPages: string[],
  convertErrors: string[],
) {
  if (!allConvertPages.length) {
    return;
  }
  const logs = articleLogsFromTitles(
    allConvertPages,
    convertErrors,
    (title) => !convertPages.includes(title),
  );
  await writeAdminBotLogs(api, logs, `משתמש:${process.env.BOT_NAME}/הגנת דפי מפרט של בוט ההסבה`);
}

async function writeUnitPageLogs(api: IWikiApi, unitPages: string[], unitErrors: string[]) {
  if (!unitPages.length) {
    return;
  }
  const logs = articleLogsFromTitles(unitPages, unitErrors);
  await writeAdminBotLogs(api, logs, `משתמש:${process.env.BOT_NAME}/הגנת דפי מרחב יחידה`);
}

async function writeTemplateCssPageLogs(api: IWikiApi, templateCssPages: string[], templateCssErrors: string[]) {
  if (!templateCssPages.length) {
    return;
  }
  const logs = articleLogsFromTitles(templateCssPages, templateCssErrors);
  await writeAdminBotLogs(api, logs, `משתמש:${process.env.BOT_NAME}/הגנת דפי CSS במרחב תבנית`);
}

async function writeMainPageProtectionLogs(
  api: IWikiApi,
  needToProtect: string[],
  errors: string[],
) {
  const needProtectLogs = runChecks ? await pagesWithoutProtectInMainPage() : [];
  if (!needToProtect.length && !needProtectLogs.length) {
    return;
  }
  const logs = articleLogsFromTitles(needToProtect, errors);
  await writeAdminBotLogs(api, [...logs, ...needProtectLogs], `משתמש:${process.env.BOT_NAME}/הגנת דפים שמופיעים בעמוד הראשי`);
}

async function writeCopyrightLogsIfNeeded(api: IWikiApi) {
  if (!runChecks) {
    return;
  }
  const pagesWithCopyrightIssues = await pagesWithCopyrightIssuesInMainPage();
  if (pagesWithCopyrightIssues.length) {
    await writeAdminBotLogs(api, pagesWithCopyrightIssues, `משתמש:${process.env.BOT_NAME}/זכויות יוצרים`);
  }
}

async function protectMainPage(api: IWikiApi) {
  const titles = await collectMainPagePagesToProtect(api);
  const errors = await protectPages(api, titles, MAIN_PAGE_PROTECT, 'מופיע בעמוד הראשי');
  await writeMainPageProtectionLogs(api, titles, errors);
  await writeCopyrightLogsIfNeeded(api);
}

async function protectConvertPages(api: IWikiApi) {
  const allPages = await getConvertBotPagesToProtect(api);
  const titles = filterConvertBotPages(allPages);
  const errors = await protectPages(api, titles, MAIN_PAGE_PROTECT, 'דפי מפרט של בוט ההסבה');
  await writeConvertPageLogs(api, allPages, titles, errors);
}

async function protectUnitPages(api: IWikiApi) {
  const titles = await getUnitPagesToProtect(api);
  const errors = await protectPages(api, titles, UNIT_NAMESPACE_PROTECT, 'הגנה על מרחב יחידה');
  await writeUnitPageLogs(api, titles, errors);
}

async function protectTemplateCssPages(api: IWikiApi) {
  const titles = await getTemplateCssPagesToProtect(api);
  const errors = await protectPages(api, titles, UNIT_NAMESPACE_PROTECT, 'הגנה על דפי CSS במרחב תבנית');
  await writeTemplateCssPageLogs(api, titles, errors);
}

export async function protectBot(event?: unknown, context?: { getRemainingTimeInMillis(): number }) {
  return runLogicalBots([
    { botId: 'protect-main-page', botName: botNames.protectMainPage.he, run: protectMainPage },
    { botId: 'protect-convert-specs', botName: botNames.protectConvertSpecs.he, run: protectConvertPages },
    { botId: 'protect-unit-namespace', botName: botNames.protectUnitNamespace.he, run: protectUnitPages },
    { botId: 'protect-template-css', botName: botNames.protectTemplateCss.he, run: protectTemplateCssPages },
  ], event, context);
}

export const main = shabathProtectorDecorator(protectBot);
