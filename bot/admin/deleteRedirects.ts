import { botNames } from '../runHistory/botNames';
/* eslint-disable import/prefer-default-export */
import { WikiPage, Revision } from '../types';
import { asyncGeneratorMapWithSequence, firstPageOf } from '../utilities';
import writeAdminBotLogs from './log';
import runLogicalBots from '../decorators/runLogicalBots';
import shabathProtectorDecorator from '../decorators/shabathProtector';
import { logger } from '../utilities/logger';
import { ArticleLog } from './types';
import { IWikiApi } from '../wiki/WikiApi';
import shouldSkipRedirect from './shouldSkipRedirect';

const fixBrokenRedirectsBotNames = ['EmausBot', 'Xqbot'];

const HEADVY_NAMESPACES = [0];
const TEMPLATES_TO_SKIP = ['תבנית:הפניה לא למחוק'];
const CATEGORIES_TO_SKIP = ['קטגוריה:הפניות לא למחוק'];

async function deleteRedirects(api: IWikiApi, from: number, to: number, reasons: string[], delayDays = 0) {
  const isHeavyToNamespace = HEADVY_NAMESPACES.includes(to);
  const generator = isHeavyToNamespace ? api.getRedirectsFrom(from, to, 500, TEMPLATES_TO_SKIP.join('|'), CATEGORIES_TO_SKIP.join('|'))
    : api.getRedirectsTo(to, 500, TEMPLATES_TO_SKIP.join('|'), CATEGORIES_TO_SKIP.join('|'));

  const all: WikiPage[] = [];
  const errors: string[] = [];
  const skippedPages: WikiPage[] = [];
  try {
    await asyncGeneratorMapWithSequence(10, generator, (p: WikiPage) => async () => {
      try {
        const timestamp = p.revisions?.[0]?.timestamp;
        if (!timestamp) {
          return;
        }
        if (p.ns !== from) {
          return;
        }
        const date = new Date(timestamp);
        const now = new Date();
        date.setDate(date.getDate() + delayDays);
        const isPassedDelayDays = date < now;
        if (p.links?.length !== 1 || p.templates != null || p.categories != null || !isPassedDelayDays) {
          return;
        }
        all.push(p);
        if (shouldSkipRedirect(p)) {
          skippedPages.push(p);
          return;
        }
        const revisions: Revision[] = await firstPageOf(api.getArticleRevisions(p.title, 2, 'user'));
        const revisionsLength = revisions?.length;
        const isRevisionsLengthValid = revisionsLength === 1
          || (revisionsLength === 2 && revisions?.[0].user
            && fixBrokenRedirectsBotNames.includes(revisions?.[0].user));
        if (!isRevisionsLengthValid) {
          skippedPages.push(p);
          return;
        }
        const reason = reasons[0];
        const target = p.links?.[0].title;
        await api.deletePage(p.title, reason + (target ? ` - [[${target}]]` : ''));
      } catch (error) {
        errors.push(p.title);
        logger.logError(error);
      }
    });
  } catch (error) {
    logger.logError(error);
  }
  const unique = all.filter((v, i, a) => a.findIndex((t) => t.title === v.title) === i);
  const logs: ArticleLog[] = unique.map((x) => {
    const error = errors.includes(x.title);
    const skipped = x.links?.length !== 1 || x.templates != null || x.categories != null
      || skippedPages.includes(x);
    return {
      title: x.title,
      text: `[[${x.title}]] ${x.links?.length === 1 ? ` {{כ}}← [[${x.links?.[0].title}]]` : 'לא ברור'}${error ? ' - שגיאה' : ''}`,
      error,
      skipped,
    };
  });
  return logs;
}

async function deleteInCategory(api: IWikiApi, category: string, reason: string, match?: RegExp) {
  const logs: ArticleLog[] = [];
  try {
    const generator = api.listCategory(category);
    await asyncGeneratorMapWithSequence(10, generator, (p: WikiPage) => async () => {
      if (match && !p.title.match(match)) {
        logs.push({
          title: p.title,
          text: `[[${p.title}]]`,
          skipped: true,
        });
        return;
      }
      try {
        await api.deletePage(p.title, reason);
        logs.push({
          title: p.title,
          text: `[[${p.title}]]`,
        });
      } catch (error) {
        logs.push({
          title: p.title,
          text: `[[${p.title}]]`,
          error: true,
        });
        logger.logError(error);
      }
    });
  } catch (error) {
    logger.logError(error);
  }
  return logs;
}

async function deleteConvertPages(api: IWikiApi) {
  const convertLogs = await deleteInCategory(api, 'ויקיפדיה/בוט/בוט ההסבה/דפי פלט/למחיקה', 'דף פלט של בוט ההסבה', /\/דוגמאות|\/פלט|^שיחת ויקיפדיה:בוט\/בוט ההסבה\//);
  await writeAdminBotLogs(api, convertLogs, `משתמש:${process.env.BOT_NAME}/מחיקת דפי פלט של בוט ההסבה`);
}

async function deleteCrossNamespaceRedirects(api: IWikiApi) {
  const logs: ArticleLog[] = [];
  logs.push(...(await deleteRedirects(api, 119, 1, ['הפניה ממרחב שיחת טיוטה למרחב השיחה'], 30)));
  logs.push(...(await deleteRedirects(api, 118, 0, ['הפניה ממרחב הטיוטה למרחב הערכים'], 30)));
  logs.push(...(await deleteRedirects(api, 3, 1, ['הפניה ממרחב שיחת משתמש למרחב שיחה'], 30)));
  logs.push(...(await deleteRedirects(api, 0, 2, ['הפניה ממרחב ראשי למרחב משתמש'])));
  logs.push(...(await deleteRedirects(api, 0, 118, ['הפניה ממרחב ראשי למרחב טיוטה'])));
  await writeAdminBotLogs(api, logs, `משתמש:${process.env.BOT_NAME}/מחיקת הפניות חוצות מרחבי שם`);
}

export default async function deleteBot(event?: unknown, context?: { getRemainingTimeInMillis(): number }) {
  return runLogicalBots([
    { botId: 'delete-convert-output', botName: botNames.deleteConvertOutput.he, run: deleteConvertPages },
    { botId: 'delete-cross-namespace-redirects', botName: botNames.deleteCrossNamespaceRedirects.he, run: deleteCrossNamespaceRedirects },
  ], event, context);
}

export const main = shabathProtectorDecorator(deleteBot);
