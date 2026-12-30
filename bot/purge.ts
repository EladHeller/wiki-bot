import { botNames } from './runHistory/botNames';
import botLoggerDecorator from './decorators/botLoggerDecorator';
import { logger } from './utilities/logger';
import WikiApi, { IWikiApi } from './wiki/WikiApi';
import { personWithBirthdayInDay } from './wiki/WikidataSparql';

async function getWikipediaBirthdays(api: IWikiApi, today: Date): Promise<string[]> {
  const article = today.toLocaleString('he', { month: 'long', day: 'numeric' });
  const { content } = await api.articleContent(article);
  if (!content) {
    return [];
  }
  const start = content.includes('==נולדו==') ? content.indexOf('==נולדו==') : content.indexOf('== נולדו ==');
  let birthContent = content.slice(start + 2);
  birthContent = birthContent.slice(birthContent.indexOf('==') + 2);
  const nextSection = birthContent.indexOf('==');
  birthContent = birthContent.slice(0, nextSection);
  const lines = birthContent.split('\n');
  const relevent = lines.filter((line) => line.startsWith('* [[') && !line.includes('נפטר'));
  const articles = relevent
    .map((line) => line.match(/\* \[\[\d{4}\]\] – \[\[([^\]]+)\]\]/)?.[1]?.split('|')?.[0])
    .filter((x) => x != null);
  return articles;
}

async function getWikiDataArticles(today: Date) {
  const month = today.getMonth() + 1;
  const day = today.getDate();
  const results = await personWithBirthdayInDay(day, month);
  return results.map((person) => decodeURIComponent(person.hebrewArticle.replace('https://he.wikipedia.org/wiki/', '')).replace(/_/g, ' '));
}

async function purgeArticles(api: IWikiApi, articles: string[]) {
  for (let i = 0; i < articles.length; i += 500) {
    const batch = articles.slice(i, i + 500);
    console.log(await api.purge(batch));
  }
}

export default async function purgeBot() {
  const today = new Date();
  const api = WikiApi();
  await api.login();
  console.log('Login success');

  const wikipediaArticles = new Set(await getWikipediaBirthdays(api, today));
  await purgeArticles(api, [...wikipediaArticles]);

  const wikidataArticles = await getWikiDataArticles(today).catch((error: unknown) => {
    logger.logWarning(`Birthday purge ran with Wikipedia results only. Wikidata lookup failed: ${error}`);
    return [];
  });
  const additionalArticles = [...new Set(wikidataArticles)].filter((article) => !wikipediaArticles.has(article));
  await purgeArticles(api, additionalArticles);
}

export const main = botLoggerDecorator(purgeBot, { botName: botNames.purgeBirthday.he });
