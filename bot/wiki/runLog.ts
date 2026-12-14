import { getLocalDate } from '../utilities';
import { getParagraphContent } from './paragraphParser';

export function getLogTitleData(content: string, date = getLocalDate(new Date().toLocaleString())) {
  const titleAndSummary = `לוג ריצה ${date}`;
  const nightRun = getParagraphContent(content, titleAndSummary) !== null;
  const title = nightRun ? '===ריצת ערב===' : `==${titleAndSummary}==`;
  return { title, nightRun, titleAndSummary };
}

export function formatLogEntries(logs: { text: string }[]): string {
  return logs.length ? `* ${logs.map(({ text }) => text).join('\n* ')}\n` : '';
}

export function appendSignedLog(page: string, heading: string, content: string, usersToTag: string[]): string {
  const users = [...new Set(usersToTag)];
  const tags = users.length ? `${users.join(', ')} ${users.length > 1 ? 'לידיעתכם' : 'לידיעתך'}. ` : '';
  return `${page}\n${heading}\n${content}\n${tags}~~~~`;
}
