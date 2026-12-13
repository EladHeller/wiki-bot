import { getTickerFromWikiPage } from '../API/googleFinanceApi';
import botLoggerDecorator from '../decorators/botLoggerDecorator';
import WikiApi from '../wiki/WikiApi';
import { getGoogleFinanceLinks } from '../wiki/SharedWikiApiFunctions';
import { buildTable } from '../wiki/wikiTableParser';
import { companiesWithTicker } from '../wiki/WikidataSparql';
import collectMarketValues from './sources';
import {
  dataTitle, readData, templateTitle, updateMarketValueData,
} from './templateData';

export async function checkWikidata() {
  const api = WikiApi();
  await api.login();
  console.log('Login success');
  const wikidataResults = await companiesWithTicker();
  const results = await getGoogleFinanceLinks(api);
  const companiesWithTickers: Record<string, {
    wikiDataTickers: { companyId: string, exchange: string, ticker: string }[], templateTicker: string
  }> = {};
  for (const result of wikidataResults) {
    const {
      articleName, ticker, exchangeLabel, companyId,
    } = result;
    if (!companiesWithTickers[articleName]) {
      companiesWithTickers[articleName] = {
        wikiDataTickers: [],
        templateTicker: '',
      };
    }
    companiesWithTickers[articleName].wikiDataTickers.push({
      companyId,
      ticker,
      exchange: exchangeLabel,
    });
  }
  for (const page of Object.values(results)) {
    const x = getTickerFromWikiPage(page);
    if (x) {
      if (!companiesWithTickers[page.title]) {
        companiesWithTickers[page.title] = {
          wikiDataTickers: [],
          templateTicker: '',
        };
      }
      companiesWithTickers[page.title].templateTicker = x;
    }
  }
  const table = Object.entries(companiesWithTickers).map(
    ([articleName, { wikiDataTickers, templateTicker }]) => [
      `[[${articleName}]]`,
      templateTicker,
      wikiDataTickers[0]?.companyId ? `[[:d:${wikiDataTickers[0].companyId}|${wikiDataTickers[0].companyId}]]` : '',
      wikiDataTickers.map(({ exchange, ticker }) => `${exchange}:${ticker}`).join('{{ש}}'),
    ],
  );
  const tableText = buildTable(['קישור לערך', 'מזהה מניה בוויקיפדיה', 'מזהה ויקינתונים', 'מזהה מניה בוויקינתונים'], table);
  const botPage = `user:${process.env.BOT_NAME}/מניות ארצות הברית`;
  const info = await api.info([botPage]);
  if (!info[0].lastrevid) {
    throw new Error('Failed to get revid');
  }
  await api.edit(botPage, 'עדכון', tableText, info[0].lastrevid);
}

export default async function usMarketValueBot() {
  const api = WikiApi();
  await api.login();
  console.log('Login success');

  const results = await getGoogleFinanceLinks(api);
  const tickers = [...new Set(Object.values(results).map(getTickerFromWikiPage).filter((id) => id != null))];
  if (!tickers.length) throw new Error('No valid market-cap tickers; aborting template update.');
  const { content, revid } = await api.articleContent(dataTitle);
  if (!content || !revid) throw new Error('Failed to read market-cap template');
  const updates = await collectMarketValues(tickers, readData(content).values);
  const updated = updateMarketValueData(content, updates);
  if (!updated.applied) throw new Error('No valid market caps received; aborting template update.');
  if (updated.content === content) return;

  const response = await api.edit(dataTitle, 'עדכון', updated.content, revid);
  if ('error' in response) throw new Error(JSON.stringify(response.error));
  await api.purge([templateTitle]);
}

export const main = botLoggerDecorator(usMarketValueBot, { botName: 'בוט שווי שוק אמריקאי' });
