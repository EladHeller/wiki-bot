import { botNames } from '../runHistory/botNames';
import WikiApi from '../wiki/WikiApi';
import botLoggerDecorator from '../decorators/botLoggerDecorator';
import { getLocalDate } from '../utilities';
import getCasualties from './idfSiteScraper';
import { logger } from '../utilities/logger';

const baseTemplatePageName = 'תבנית:אבדות במלחמת חרבות ברזל';
const templatePageName = `${baseTemplatePageName}/נתונים`;

const keysMapping: Record<string, string> = {
  חיילים: 'soldiersKilled',
  'חיילים בעזה': 'soldiersKilledManeuver',
  'חיילים פצועים': 'soldiersWounded',
  'חיילים פצועים בעזה': 'soldiersWoundedManeuver',
  'הרוגים ישראלים': 'הרוגים ישראלים',
  // 'חטופים שנהרגו': 'סך החטופים ההרוגים',
  'פלסטינים ביהודה ושומרון': 'הרוגים פלסטינים באיו"ש',
  // 'עצורים ביהודה ושומרון': 'עצורים פלסטינים**',
  'פצועים ישראלים': 'פצועים',
  'פצועים פלסטינים בעזה': 'פצועים בעזה (ע"פ חמאס)',
  'פלסטינים בעזה': 'הרוגים בעזה (ע"פ חמאס)',
  // 'סהכ לבנון': 'הרוגים בלבנון',
  // 'חטופים בעזה': 'חטופים שנותרו בשבי',
  // 'חטופים ששוחררו': 'שוחררו או חולצו',
};

function replaceData(content: string, rows: string[], fieldName: string, newData?: number | null): string {
  const templateRow = rows.find((row) => row.startsWith(`|${fieldName}=`) || row.startsWith(`| ${fieldName}=`));
  if (!templateRow || !newData) {
    return content;
  }
  return content.replace(templateRow, `|${fieldName}=${newData}`);
}

function updateDate(content: string, rows: string[], fieldName: string): string {
  const templateRow = rows.find((row) => row.startsWith(`|מקור ${fieldName}=`));
  if (!templateRow) {
    return content;
  }
  const date = getLocalDate(new Date().toString());
  const oldDate = templateRow.match(/\d{1,2} ב[א-ת]{3,7} \d{4}/)?.[0];
  if (!oldDate) {
    throw new Error('Failed to update date');
  }
  const newRow = templateRow.replace(oldDate, date);
  return content.replace(templateRow, newRow);
}

export default async function ironSwordsBot() {
  try {
    const api = WikiApi();
    const allData = await getCasualties();
    const activeMappings = Object.entries(keysMapping).filter(([, value]) => Object.hasOwn(allData, value));

    const { revid, content } = await api.articleContent(templatePageName);
    if (!content) {
      throw new Error('Failed to get template content');
    }
    const rows = content.split('\n').filter((row) => row.trim().startsWith('|'));
    let newContent = content;
    activeMappings.forEach(([key, value]) => {
      newContent = replaceData(newContent, rows, key, allData[value as keyof typeof allData]);
    });
    if (newContent === content) {
      console.log('No changes');
      return;
    }
    activeMappings.forEach(([key]) => {
      newContent = updateDate(newContent, rows, key);
    });
    const editResult = await api.edit(templatePageName, 'בוט: עדכון נתוני אבדות', newContent, revid);
    console.log(editResult);
    await api.purge([baseTemplatePageName]);
  } catch (error) {
    logger.logError(error);
  }
}

export const main = botLoggerDecorator(ironSwordsBot, { botName: botNames.ironSwords.he });
