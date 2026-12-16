import {
  currencyName, CurrencyCode, getLocalDate, parseLocalDate,
} from '../utilities';
import validateDataChanges from '../utilities/dataValidation';
import { findTemplate, getTemplateKeyValueData, templateFromKeyValueData } from '../wiki/newTemplateParser';

export const templateName = 'שווי שוק חברה בורסאית (ארצות הברית)';
export const templateTitle = `תבנית:${templateName}`;
export const dataTitle = `${templateTitle}/נתונים`;

const switchName = '#switch: {{{ID}}}';
export const tickerPattern = /^[0-9A-Za-z.\-:_]+$/;
const aliases: Record<string, string> = { PANDORA: 'PNDORA', SWHC: 'SWBI' };
const marketCapBands = [
  [1e12, 'טריליון'], [1e9, 'מיליארד'], [1e6, 'מיליון'], [1e3, '1000 (מספר)|אלף'],
] as const;

export type MarketValue = {
  marketCap: string;
  currency: CurrencyCode;
  day: string;
};

export function formatMarketCap(amount: number): string | undefined {
  const band = marketCapBands.find(([scale]) => amount >= scale);
  if (!band || !Number.isFinite(amount)) return undefined;
  const [scale, name] = band;
  return `${(amount / scale).toFixed(2)} [[${name}]]`;
}

export function alternateId(ticker: string): string | undefined {
  return Object.hasOwn(aliases, ticker)
    ? aliases[ticker]
    : Object.keys(aliases).find((id) => aliases[id] === ticker);
}

export function readData(content: string) {
  const markup = findTemplate(content, switchName, dataTitle);
  if (!markup) throw new Error(`Missing market-value switch in ${dataTitle}`);
  return { markup, values: getTemplateKeyValueData(markup) };
}

export function writeData(content: string, markup: string, values: Record<string, string>) {
  const keys = Object.keys(values).filter((key) => key !== '#default').sort();
  const ordered = Object.fromEntries(keys.map((key) => [key, values[key].trim()]));
  if (Object.hasOwn(values, '#default')) ordered['#default'] = values['#default'];
  return content.replace(markup, () => templateFromKeyValueData(ordered, switchName));
}

export function isTickerKey(key: string): boolean {
  return tickerPattern.test(key) && key !== 'timestamp';
}

export function priorCurrency(value = ''): string | undefined {
  return Object.keys(currencyName).find((code) => value.endsWith(`[[${currencyName[code as CurrencyCode]}]]`));
}

function formatDay(day: string): string {
  return getLocalDate(`${day}T12:00:00Z`);
}

function existingDay(value?: string): string | undefined {
  if (!value) return undefined;
  const date = parseLocalDate(value, false);
  return Number.isNaN(+date) ? undefined : date.toISOString().slice(0, 10);
}

export function updateMarketValueData(content: string, updates: ReadonlyMap<string, MarketValue>) {
  const { markup, values } = readData(content);
  const next = { ...values };
  let applied = 0;
  updates.forEach((update, ticker) => {
    const alternate = alternateId(ticker);
    const ids = alternate ? [ticker, alternate] : [ticker];
    if (ids.some((id) => {
      const currency = priorCurrency(values[id]);
      const previous = existingDay(values[`${id}/date`] || (values[id] && values.timestamp));
      const changedCurrency = currency && currencyName[currency as CurrencyCode] !== currencyName[update.currency];
      return changedCurrency || (previous && previous > update.day);
    })) return;

    const date = formatDay(update.day);
    const currency = `[[${currencyName[update.currency]}]]`;
    ids.forEach((id) => {
      next[id] = `${update.marketCap} ${currency}`;
      next[`${id}/date`] = date;
    });
    applied += 1;
  });
  const tickers = Object.keys(next).filter(isTickerKey);
  const dates = new Set<string | undefined>(tickers.map((id) => next[`${id}/date`]));
  const [onlyDate] = dates;
  if (dates.size === 1 && onlyDate) next.timestamp = onlyDate;
  validateDataChanges(values, next, dataTitle);
  const changed = Object.entries(next).some(([key, value]) => values[key] !== value);
  return { applied, content: changed ? writeData(content, markup, next) : content };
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
