import { botNames } from '../runHistory/botNames';
import interwikiLinks from './index';
import botLoggerDecorator from '../decorators/botLoggerDecorator';
import WikiApi from '../wiki/WikiApi';

export default async function foreignWikipediaMissingLinksParsedContent() {
  const api = WikiApi();
  await api.login();
  await interwikiLinks(api);
}

export const main = botLoggerDecorator(foreignWikipediaMissingLinksParsedContent, {
  botName: botNames.interwikiLinks.he,
});
