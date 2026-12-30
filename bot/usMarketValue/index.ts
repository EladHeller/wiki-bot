import { botNames } from '../runHistory/botNames';
import { getTickerFromWikiPage } from '../API/googleFinanceApi';
import botLoggerDecorator from '../decorators/botLoggerDecorator';
import { addRunMarker, currentRun } from '../runHistory/identity';
import { logger } from '../utilities/logger';
import WikiApi, { IWikiApi } from '../wiki/WikiApi';
import { getGoogleFinanceLinks } from '../wiki/SharedWikiApiFunctions';
import { buildTable } from '../wiki/wikiTableParser';
import { companiesWithTicker } from '../wiki/WikidataSparql';
import fetchGoogleValues, { GooglePause } from './googleFallback';
import scheduleGoogleRetry, { GoogleRetry } from './googleRetry';
import collectMarketValues from './sources';
import {
  dataTitle, MarketValue, readData, templateTitle, updateMarketValueData,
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

async function readMarketData(api: IWikiApi) {
  const { content, revid } = await api.articleContent(dataTitle);
  if (!content || !revid) throw new Error('Failed to read market-cap template');
  return { content, revid };
}

async function publishMarketValues(
  api: IWikiApi,
  { content, revid }: Awaited<ReturnType<typeof readMarketData>>,
  updates: ReadonlyMap<string, MarketValue>,
  rebaseOnConflict = false,
): Promise<number> {
  const updated = updateMarketValueData(content, updates);
  if (!updated.applied || updated.content === content) return updated.applied;

  const response = await api.edit(dataTitle, 'עדכון', updated.content, revid);
  if ('error' in response) {
    if (rebaseOnConflict && (response.error as { code: string }).code === 'editconflict') {
      return publishMarketValues(api, await readMarketData(api), updates);
    }
    throw new Error(JSON.stringify(response.error));
  }
  await api.purge([templateTitle]);
  return updated.applied;
}

function runReference(runId: string) {
  const tool = process.env.RUN_HISTORY_TOOL_NAME;
  return tool ? addRunMarker('', runId, tool, 'he.wikipedia.org') : runId;
}

async function scheduleRemaining(pause: GooglePause, targetArn?: string, retry?: GoogleRetry) {
  const ids = pause.candidates.map(({ id }) => id).join(', ');
  const parentRunId = retry?.parentRunId ?? currentRun()?.id;
  if (retry?.attempt === 2 || !targetArn || !parentRunId) {
    logger.logWarning(`Google Finance left ${pause.candidates.length} tickers pending: ${ids}`);
    return;
  }

  const attempt = retry ? 2 : 1;
  try {
    const firstStoppedAt = retry?.firstStoppedAt ?? pause.stoppedAt;
    const { runId, time } = await scheduleGoogleRetry(parentRunId, attempt, firstStoppedAt, pause, targetArn);
    logger.logInfo(`Google Finance retry ${attempt} scheduled for ${time} (${runReference(runId)}). Pending ${pause.candidates.length}: ${ids}`);
  } catch (error) {
    logger.logError(`Could not schedule Google Finance retry ${attempt}: ${String(error)}. Pending ${pause.candidates.length}: ${ids}`);
  }
}

async function retryGoogleValues(api: IWikiApi, retry: GoogleRetry, targetArn?: string) {
  const { values, pause } = await fetchGoogleValues(retry.candidates, AbortSignal.timeout(12 * 60_000));
  const applied = values.size ? await publishMarketValues(api, await readMarketData(api), values, true) : 0;
  const unresolved = retry.candidates.filter(({ id }) => !values.has(id)).map(({ id }) => id);
  logger.logInfo(`Google Finance retry ${retry.attempt} (${runReference(retry.parentRunId)}): ${values.size} of ${retry.candidates.length} quotes received, ${applied} accepted by the template.`);
  if (unresolved.length) logger.logInfo(`Google Finance tickers without a quote (${unresolved.length}): ${unresolved.join(', ')}`);
  if (pause) await scheduleRemaining(pause, targetArn, retry);
}

export default async function usMarketValueBot(event?: GoogleRetry, context?: { invokedFunctionArn: string }) {
  const api = WikiApi();
  await api.login();
  console.log('Login success');

  if (event?.kind === 'google-finance-retry') {
    await retryGoogleValues(api, event, context?.invokedFunctionArn);
    return;
  }

  const results = await getGoogleFinanceLinks(api);
  const tickers = [...new Set(Object.values(results).map(getTickerFromWikiPage).filter((id) => id != null))];
  if (!tickers.length) throw new Error('No valid market-cap tickers; aborting template update.');
  const data = await readMarketData(api);
  const { values, pause } = await collectMarketValues(tickers, readData(data.content).values);
  const applied = await publishMarketValues(api, data, values);
  if (pause) await scheduleRemaining(pause, context?.invokedFunctionArn);
  else if (!applied) throw new Error('No valid market caps received; aborting template update.');
}

export const main = botLoggerDecorator(usMarketValueBot, { botName: botNames.usMarketValue.he });
