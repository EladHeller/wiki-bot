import { botNames } from '../runHistory/botNames';
import botLoggerDecorator from '../decorators/botLoggerDecorator';
import { logger } from '../utilities/logger';
import WikiApi from '../wiki/WikiApi';
import MediaForestBotModel from './MediaForestModel';

const defaultDataFetcher = async (url: string) => {
  console.log(`Fetching data from ${url}`);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Media Forest returned HTTP ${res.status} for ${url}`, { cause: res.status });
  }
  return res.json();
};

export default async function mediaForestBot() {
  console.log('Starting media forest bot');
  const model = MediaForestBotModel(WikiApi(), {
    baseUrl: 'https://mediaforest-group.com/',
    page: 'ויקיפדיה:בוט/בוט מצעדים/מדיה פורסט',
  }, defaultDataFetcher);

  const data = await model.getMediaForestData();
  if (!data.entries.length) {
    console.log('No data found');
    return;
  }
  await model.updateChartTable([data]);

  console.log('Starting media forest bot TV');
  const modelTV = MediaForestBotModel(WikiApi(), {
    baseUrl: 'https://mediaforest-group.com/',
    page: 'ויקיפדיה:בוט/בוט מצעדים/מדיה פורסט TV',
  }, defaultDataFetcher);

  const dataTV = await modelTV.getMediaForestData('TV').catch((error: unknown) => {
    if (!(error instanceof Error) || error.cause !== 401) {
      throw error;
    }
    logger.logWarning('Media Forest requires sign-in for the TV chart (HTTP 401)');
    return undefined;
  });
  if (!dataTV) {
    return;
  }
  if (!dataTV.entries.length) {
    console.log('No data found');
    return;
  }
  await modelTV.updateChartTable([dataTV]);
  console.log('Media forest bot TV finished');
}

export const main = botLoggerDecorator(mediaForestBot, { botName: botNames.recordCharts.he });
