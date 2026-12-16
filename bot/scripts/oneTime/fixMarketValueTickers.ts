import { templateName } from '../../usMarketValue/templateData';
import { logger } from '../../utilities/logger';
import { getTemplateArrayData, templateFromArrayData } from '../../wiki/newTemplateParser';
import type { IWikiApi } from '../../wiki/WikiApi';
import { parseWikiStructures } from '../../wiki/WikiParser';

const financeTemplate = 'מידע בורסאי (ארצות הברית)';
const nasdaqTemplate = 'נאסד"ק';

const fixes = [
  {
    title: 'אמבראר', from: 'ERJ', to: 'EMBJ', exchange: 'NYSE',
  },
  {
    title: 'סיקס פלאגס', from: 'SIX', to: 'FUN', exchange: 'NYSE',
  },
  {
    title: 'אאוטבריין', from: 'OB', to: 'TEAD', exchange: 'NASDAQ',
  },
  {
    title: 'ריווק רובוטיקס', from: 'RWLK', to: 'LFWD', exchange: 'NASDAQ',
  },
  {
    title: 'HSBC', from: 'NYSE:HSBC', to: 'HSBA', exchange: '',
  },
];

type Fix = typeof fixes[number];
type Wiki = Pick<IWikiApi, 'articleContent' | 'edit'>;

function templateCalls(content: string, title: string) {
  return parseWikiStructures(content, 0, title).filter(({ type }) => type === 'template')
    .map(({ start, end }) => {
      const invocation = content.slice(start, end);
      const rawName = invocation.slice(2, -2).split('|', 1)[0];
      const name = rawName.trim().replaceAll('_', ' ').replace(/^תבנית\s*:\s*/, '');
      return {
        start, end, name, rawName, invocation,
      };
    });
}

function fixArticle(content: string, {
  title, from, to, exchange,
}: Fix) {
  const calls = templateCalls(content, title);
  const finance = calls.filter(({ name }) => name === financeTemplate);
  const market = calls.filter(({ name }) => name === templateName);
  if (finance.length !== 1 || market.length !== 2) return undefined;

  const args = ({ invocation, rawName }: typeof calls[number]) => getTemplateArrayData(invocation, rawName, title);
  const nextId = [exchange, to].filter(Boolean).join(':');
  const [info] = finance;
  const [current = '', label = '', currentExchange = '', ...extra] = args(info);
  const currentId = [currentExchange, current].filter(Boolean).join(':');
  if (extra.length || !['', from, nextId].includes(currentId)) return undefined;

  const marketArgs = market.map(args);
  const fields = marketArgs.map(([, field = '']) => field).sort();
  if (fields.join('|') !== '|תאריך' || marketArgs.some(([id, , ...rest]) => (
    rest.length || ![from, nextId].includes(id)
  ))) return undefined;

  const financeArgs = exchange ? [to, label, exchange] : [to, label].filter(Boolean);
  const changes = [
    { ...info, after: templateFromArrayData(financeArgs, info.rawName) },
    ...market.map((call, index) => ({
      ...call, after: templateFromArrayData([nextId, ...marketArgs[index].slice(1)], call.rawName),
    })),
    ...calls.filter((call) => call.name === nasdaqTemplate && exchange === 'NASDAQ' && args(call).join('|') === from)
      .map((call) => ({ ...call, after: templateFromArrayData([to], call.rawName) })),
  ].filter(({ invocation, after }) => invocation !== after);

  const after = changes.toSorted((a, b) => b.start - a.start).reduce((text, change) => (
    `${text.slice(0, change.start)}${change.after}${text.slice(change.end)}`
  ), content);
  return {
    after,
    changes: changes.map(({ invocation, after: replacement }) => ({ before: invocation, after: replacement })),
  };
}

export default async function fixMarketValueTickers(api: Wiki, apply = false, report = console.log) {
  for (const fix of fixes) {
    const { content, revid } = await api.articleContent(fix.title);
    const change = content && revid ? fixArticle(content, fix) : undefined;
    if (!change) {
      logger.logWarning(`Skipped ${fix.title}: missing page data or unexpected templates`);
    } else if (change.changes.length) {
      if (apply) {
        const summary = `עדכון הסימול הבורסאי מ־${fix.from} ל־${fix.to}`;
        const result = await api.edit(fix.title, summary, change.after, revid);
        if ('error' in result || result.edit?.result !== 'Success') {
          throw new Error(`Ticker update failed for ${fix.title}: ${JSON.stringify(result)}`);
        }
      }
      report(JSON.stringify({ title: fix.title, applied: apply, changes: change.changes }));
    }
  }
}
