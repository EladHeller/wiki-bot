import WikiApi, { IWikiApi } from '../wiki/WikiApi';
import { currentRun, runIdFromEvent, withRun } from '../runHistory/identity';
import { getLocalTimeAndDate } from '../utilities';
import shabathProtectorDecorator from './shabathProtector';
import { BotLoggerContext, loggerAsyncLocalStorage } from '../utilities/logger';

const BOT_LOG_PAGE = `משתמש:${process.env.BOT_NAME}/לוג ריצות`;

const findNextHeadingNumber = (content: string, baseHeading: string): number => {
  const escapedHeading = baseHeading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headingPattern = new RegExp(`^==${escapedHeading}(?: \\((\\d+)\\))?==`, 'gm');

  let maxNumber = 0;
  let match = headingPattern.exec(content);
  while (match) {
    const num = match[1] ? parseInt(match[1], 10) : 1;
    maxNumber = Math.max(maxNumber, num);
    match = headingPattern.exec(content);
  }

  return maxNumber > 0 ? maxNumber + 1 : 0;
};

const formatLogContent = (context: BotLoggerContext): string => {
  const { logs, thrownError } = context;

  const errors = logs.filter((log) => log.level === 'error');
  const warnings = logs.filter((log) => log.level === 'warning');
  const infos = logs.filter((log) => log.level === 'info');

  const lines: string[] = [];

  if (thrownError) {
    lines.push('===שגיאה שנזרקה===');
    lines.push(`<div style="direction: ltr"><code>${thrownError.stack?.replaceAll('\n', '<br/>').replaceAll('    ', '&nbsp;&nbsp;&nbsp;&nbsp;')}</code></div>`);
    lines.push('');
  }

  if (infos.length > 0) {
    lines.push('===לוגים===');
    infos.forEach((log) => {
      lines.push(`* ${log.message}`);
    });
    lines.push('');
  }

  if (errors.length > 0) {
    lines.push('===שגיאות===');
    errors.forEach((log) => {
      lines.push(`* ${log.message}`);
    });
    lines.push('');
  }

  if (warnings.length > 0) {
    lines.push('===אזהרות===');
    warnings.forEach((log) => {
      lines.push(`* ${log.message}`);
    });
    lines.push('');
  }

  return lines.join('\n');
};

const writeLogsToWiki = async (
  api: IWikiApi,
  context: BotLoggerContext,
): Promise<void> => {
  const { logs, thrownError, botName } = context;

  if (logs.length === 0 && !thrownError) {
    return;
  }

  const { content: pageContent, revid } = await api.articleContent(BOT_LOG_PAGE);

  const dateString = getLocalTimeAndDate(new Date().toISOString());
  const baseHeading = `${botName} - ${dateString}`;
  const headingNumber = findNextHeadingNumber(pageContent, baseHeading);
  const heading = headingNumber > 0 ? `${baseHeading} (${headingNumber})` : baseHeading;

  const logContent = formatLogContent(context);
  const newContent = `${pageContent}\n==${heading}==\n${logContent}.\n@[[משתמש:החבלן|החבלן]] ~~~~\n`;

  await api.edit(
    BOT_LOG_PAGE,
    `לוג ריצה: ${botName}`,
    newContent,
    revid,
  );
};

const publishLogsOnWorkingDay = shabathProtectorDecorator(writeLogsToWiki);

type BotLoggerOptions = {
  botName: string;
  botId?: string;
  executionId?: string;
  wikiApi?: IWikiApi;
  publishLogs?: boolean;
};

export function runWithBotLogger<T>(
  cb: (api: IWikiApi) => Promise<T>,
  options: BotLoggerOptions,
  requestedId: unknown,
  remainingMs?: number,
) {
  const {
    botName, botId, executionId, publishLogs = true,
  } = options;
  const context: BotLoggerContext = { botName, logs: [] };

  return loggerAsyncLocalStorage.run(context, () => withRun(requestedId, async () => {
    let api: IWikiApi | undefined;
    let loggedIn = false;
    try {
      api = options.wikiApi ?? WikiApi();
      await api.login();
      loggedIn = true;
      return await cb(api);
    } catch (error) {
      context.thrownError = error instanceof Error ? error : new Error(String(error));
      throw error;
    } finally {
      await currentRun()?.writer?.flush();
      if (api && loggedIn && publishLogs) {
        try {
          await publishLogsOnWorkingDay(api, context);
        } catch (logError) {
          console.error('Failed to write logs to wiki:', logError);
        }
      }
    }
  }, {
    remainingMs, botName, botId, executionId,
  }));
}

export default function botLoggerDecorator<T>(
  cb: (...args: any[]) => Promise<T>,
  options: BotLoggerOptions,
) {
  return shabathProtectorDecorator((...args: any[]) => runWithBotLogger(
    () => cb(...args),
    options,
    runIdFromEvent(args[0]),
    args[1]?.getRemainingTimeInMillis?.(),
  ));
}
