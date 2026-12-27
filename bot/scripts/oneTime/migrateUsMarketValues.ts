import { contentFromPage } from '../../utilities';
import { templateFromArrayData } from '../../wiki/newTemplateParser';
import { IWikiApi } from '../../wiki/WikiApi';
import migrateMarketValueArticle from './marketValueArticleMigration';
import {
  alternateId, dataTitle, isTickerKey, readData, templateName, templateTitle, writeData,
} from '../../usMarketValue/templateData';

type Change = { title: string; revid: number; before: string; after: string };

const legacyCall = `{{${dataTitle}|ID={{{ID}}}}}`;
const include = `<includeonly>${legacyCall}</includeonly>`;
const previousUpgrade = [
  '<includeonly>{{#switch: {{{field|marketCap}}}',
  `|date={{${dataTitle}|ID={{{ID}}}/date}}`,
  `|close={{${dataTitle}|ID={{{ID}}}/close}}`,
  `|close-date={{${dataTitle}|ID={{{ID}}}/close-date}}`,
  `|#default=${legacyCall}`,
  '}}</includeonly>',
].join('\n');
const idParam = '{{{1|{{{ID|}}}}}}';
const readValue = (suffix = '') => `{{${dataTitle}|ID=${idParam}${suffix}}}`;
const upgraded = [
  '<includeonly>{{#switch: {{{2|{{{field|}}}}}}',
  '|תאריך',
  `|date=${readValue('/date')}`,
  '|marketCap',
  `|=${readValue()}`,
  '}}</includeonly>',
].join('\n');
const dateParam = 'תאריך';

function marketValueCall(name: string, id: string, date: boolean) {
  return templateFromArrayData(date ? [id, dateParam] : [id], name);
}

const previousDoc = [
  '* \'\'\'ID\'\'\' - סימול המניה.',
  '* \'\'\'field\'\'\' - הנתון המבוקש. ברירת המחדל היא שווי שוק. '
    + '<code>date</code> מחזיר את תאריך שווי השוק של המניה, <code>close</code> את מחיר הסגירה ו־'
    + '<code>close-date</code> את תאריך מחיר הסגירה.',
  '* הקריאה עם <code>ID=timestamp</code> מחזירה את התאריך הכללי הישן.',
].join('\n');
const legacyDoc = '* \'\'\'ID\'\'\' - סימול המניה. לקבלת תאריך עדכון הנתונים יש להעביר את הערך timestamp.';
const positionalDoc = [
  '* הפרמטר הראשון הוא סימול המניה.',
  '* כדי לקבל את תאריך שווי השוק של המניה, יש להעביר <code>תאריך</code> כפרמטר שני.',
].join('\n');

export function migrateWrapper(content: string): string {
  const oldInclude = [include, previousUpgrade, upgraded].find((block) => content.includes(block));
  if (!oldInclude) {
    throw new Error('The market-cap wrapper has an unexpected includeonly block');
  }
  return content.replace(oldInclude, () => upgraded)
    .replace(
      'הנתונים נלקחים מאתר [[גוגל פיננסים]].',
      'נתוני המניות נלקחים מ־StocksScores ומ־[[גוגל פיננסים]].',
    )
    .replace(previousDoc, positionalDoc)
    .replace(legacyDoc, positionalDoc)
    .replaceAll(`{{${templateName}|ID=META}}`, marketValueCall(templateName, 'META', false))
    .replaceAll(`{{${templateName}|ID=timestamp}}`, marketValueCall(templateName, 'META', true));
}

export function migrateMarketValueData(content: string): string {
  const { markup, values } = readData(content);
  const next = Object.fromEntries(Object.entries(values).filter(([key]) => !/\/close(?:-date)?$/.test(key)));
  Object.keys(values).filter(isTickerKey).forEach((id) => {
    if (values.timestamp) next[`${id}/date`] ??= values.timestamp;
    const alias = alternateId(id);
    if (!alias || Object.hasOwn(values, alias)) return;
    ['', '/date'].forEach((suffix) => {
      if (Object.hasOwn(next, `${id}${suffix}`)) next[`${alias}${suffix}`] ??= next[`${id}${suffix}`];
    });
  });
  const changed = Object.keys(next).length !== Object.keys(values).length
    || Object.keys(next).some((key) => !Object.hasOwn(values, key));
  return changed ? writeData(content, markup, next) : content;
}

const exchanges = new Set(['NYSE', 'NASDAQ', 'NYSEAMERICAN', 'NYSEARCA', 'OTCMKTS', 'EPA', 'TYO', 'SHA']);

function stockKey(id: string) {
  const [left, right] = id.toUpperCase().split(':');
  const [ticker, exchange] = exchanges.has(left) ? [right, left] : [left, right];
  return { symbol: ticker?.replaceAll('.', '-'), exchange };
}

function resolveTicker(id: string, available: ReadonlySet<string>): string {
  if (available.has(id)) return id;
  const given = stockKey(id);
  const candidates = [...available].filter((candidate) => {
    const other = stockKey(candidate);
    return other.symbol === given.symbol && (!given.exchange || !other.exchange || given.exchange === other.exchange);
  });
  return candidates.length === 1 ? candidates[0] : id;
}

export function migrateArticle(content: string, title: string, available: ReadonlySet<string>) {
  return migrateMarketValueArticle(content, title, available, {
    templateName, isId: isTickerKey, resolveId: resolveTicker,
  });
}

export default async function migrateUsMarketValues(api: IWikiApi) {
  const data = await api.articleContent(dataTitle);
  const wrapper = await api.articleContent(templateTitle);
  if (!data.content || !data.revid || !wrapper.content || !wrapper.revid) {
    throw new Error('Unable to read both market-cap templates');
  }
  const newData = migrateMarketValueData(data.content);
  const newWrapper = migrateWrapper(wrapper.content);
  const available = new Set(Object.keys(readData(newData).values).filter(isTickerKey));
  const changes: Change[] = [
    {
      title: dataTitle, revid: data.revid, before: data.content, after: newData,
    },
    {
      title: templateTitle, revid: wrapper.revid, before: wrapper.content, after: newWrapper,
    },
  ];
  const skipped = [];
  const missingData = [];
  let pages = 0;
  for await (const batch of api.getArticlesWithTemplate(templateName)) {
    for (const page of batch) {
      pages += 1;
      const { content, revid } = contentFromPage(page);
      if (!content || !revid) {
        skipped.push({ title: page.title, reasons: ['missing content or revision'] });
      } else {
        const result = migrateArticle(content, page.title, available);
        if (result.skipped.length) skipped.push({ title: page.title, reasons: result.skipped });
        if (result.missing.length) missingData.push({ title: page.title, tickers: result.missing });
        if (result.after !== content) {
          changes.push({
            title: page.title, revid, before: content, after: result.after,
          });
        }
      }
    }
  }

  const edits = changes.filter(({ before, after }) => before !== after);
  for (const change of edits) {
    const result = await api.edit(change.title, 'התאמת תבנית שווי השוק לנתונים לפי מניה', change.after, change.revid);
    if ('error' in result || result.edit?.result !== 'Success') {
      throw new Error(`Market-cap migration failed for ${change.title}: ${JSON.stringify(result)}`);
    }
    console.log(JSON.stringify({ title: change.title, revid: change.revid }));
  }
  const summary = {
    pages, edits: edits.length, skipped, missingData,
  };
  console.log(JSON.stringify(summary));
  return summary;
}
