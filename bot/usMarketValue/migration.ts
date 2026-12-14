import { contentFromPage } from '../utilities';
import { getTemplateData } from '../wiki/newTemplateParser';
import { IWikiApi } from '../wiki/WikiApi';
import { parseWikiStructures } from '../wiki/WikiParser';
import {
  dataTitle, isTickerKey, migrateMarketValueData, readData, templateName, templateTitle,
} from './templateData';

type MigrationWiki = Pick<IWikiApi, 'articleContent' | 'getArticlesWithTemplate' | 'edit'>;
type Change = { title: string; revid: number; before: string; after: string };

const legacyCall = `{{${dataTitle}|ID={{{ID}}}}}`;
const include = `<includeonly>${legacyCall}</includeonly>`;
const upgraded = [
  '<includeonly>{{#switch: {{{field|marketCap}}}',
  `|date={{${dataTitle}|ID={{{ID}}}/date}}`,
  `|close={{${dataTitle}|ID={{{ID}}}/close}}`,
  `|close-date={{${dataTitle}|ID={{{ID}}}/close-date}}`,
  `|#default=${legacyCall}`,
  '}}</includeonly>',
].join('\n');

export function migrateWrapper(content: string): string {
  if (!content.includes(include) && !content.includes(upgraded)) {
    throw new Error('The market-cap wrapper has an unexpected includeonly block');
  }
  return content.replace(include, () => upgraded)
    .replace(
      'הנתונים נלקחים מאתר [[גוגל פיננסים]].',
      'נתוני המניות נלקחים מ־StocksScores ומ־[[גוגל פיננסים]].',
    )
    .replace(
      '* \'\'\'ID\'\'\' - סימול המניה. לקבלת תאריך עדכון הנתונים יש להעביר את הערך timestamp.',
      [
        '* \'\'\'ID\'\'\' - סימול המניה.',
        '* \'\'\'field\'\'\' - הנתון המבוקש. ברירת המחדל היא שווי שוק. '
          + '<code>date</code> מחזיר את תאריך שווי השוק של המניה, <code>close</code> את מחיר הסגירה ו־'
          + '<code>close-date</code> את תאריך מחיר הסגירה.',
        '* הקריאה עם <code>ID=timestamp</code> מחזירה את התאריך הכללי הישן.',
      ].join('\n'),
    );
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
  const templates = parseWikiStructures(content, 0, title).filter(({ type }) => type === 'template');
  const calls = templates.flatMap(({ start, end }) => {
    const invocation = content.slice(start, end);
    const name = invocation.slice(2, invocation.indexOf('|')).trim();
    const normalized = name.replaceAll('_', ' ').replace(/^תבנית\s*:\s*/, '');
    if (normalized !== templateName) return [];
    const { keyValueData } = getTemplateData(invocation, name, title);
    const id = keyValueData?.ID;
    if (!id || keyValueData.field || (!isTickerKey(id) && id !== 'timestamp')) return [];
    const enclosing = templates.find((candidate) => candidate.start < start && candidate.end >= end);
    return [{
      id, name, start, end, parent: enclosing?.start,
    }];
  });
  const caps = calls.filter(({ id }) => id !== 'timestamp');
  const skipped: string[] = [];
  const missing = [...new Set(caps.map(({ id }) => resolveTicker(id, available))
    .filter((id) => !available.has(id)))];
  const after = calls.sort((a, b) => b.start - a.start).reduce((text, target) => {
    let id = resolveTicker(target.id, available);
    let field = '';
    if (target.id === 'timestamp') {
      const nearby = caps.filter(({ parent }) => parent === target.parent);
      const possible = new Set((nearby.length ? nearby : caps).map((cap) => resolveTicker(cap.id, available)));
      if (possible.size !== 1) {
        skipped.push(possible.size ? 'ambiguous ticker' : 'no ticker');
        return text;
      }
      [id] = possible;
      field = '|field=date';
    } else if (id === target.id) {
      return text;
    }
    return `${text.slice(0, target.start)}{{${target.name}|ID=${id}${field}}}${text.slice(target.end)}`;
  }, content);
  return { after, skipped, missing };
}

export async function migrateUsMarketValues(api: MigrationWiki, apply = false, report = console.log) {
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
    if (apply) {
      const result = await api.edit(change.title, 'התאמת תבנית שווי השוק לנתונים לפי מניה', change.after, change.revid);
      if ('error' in result || result.edit?.result !== 'Success') {
        throw new Error(`Market-cap migration failed for ${change.title}: ${JSON.stringify(result)}`);
      }
    }
    report(JSON.stringify(apply ? { title: change.title, revid: change.revid } : change));
  }
  const summary = {
    pages, edits: edits.length, skipped, missingData,
  };
  report(JSON.stringify(summary));
  return summary;
}
