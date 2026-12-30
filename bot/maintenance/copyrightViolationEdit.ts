import { botNames } from '../runHistory/botNames';
import botLoggerDecorator from '../decorators/botLoggerDecorator';
import { runCopyrightViolationBot } from './copyrightViolationCore';
import copyrightViolationPages from './copyrightViolationPages';

export default async function editsCopyrightViolationBot() {
  await runCopyrightViolationBot(copyrightViolationPages.edit, 'edit');
}

export const main = botLoggerDecorator(editsCopyrightViolationBot, { botName: botNames.copyrightViolationEdit.he });
