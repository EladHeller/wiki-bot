import { botNames } from '../../runHistory/botNames';
import botLoggerDecorator from '../../decorators/botLoggerDecorator';
import WikiApi from '../../wiki/WikiApi';
import UserTalkArchiveBotModel from './UserTalkArchiveBotModel';

export default async function userTalkArchiveBot() {
  const api = WikiApi();
  await api.login();
  const model = UserTalkArchiveBotModel(api);
  await model.run();
}

export const main = botLoggerDecorator(userTalkArchiveBot, { botName: botNames.userTalkArchive.he });
