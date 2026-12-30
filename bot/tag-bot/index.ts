import OpenAI from 'openai';
import { botNames } from '../runHistory/botNames';
import botLoggerDecorator from '../decorators/botLoggerDecorator';
import { WikiNotification } from '../types';
import { getLocalTimeAndDate } from '../utilities';
import WikiApi, { IWikiApi } from '../wiki/WikiApi';
import { getAllParagraphs, getParagraphContent, parseParagraph } from '../wiki/paragraphParser';
import { getInnerLinks } from '../wiki/wikiLinkParser';
import archiveParagraph, { moveTo } from './actions/archive';
import askGPT from './gpt-bot/askGPT';
import tagCommandPattern from './commands';
import { answerTagHelp, createHelpClassifier } from './help/preview';
import answerFromKnowledge from './help/knowledgeAnswer';
import { DEFAULT_BOT_HELP_MODEL } from './help/model';
import ClosedDiscussionsArchiveBotModel from '../maintenance/closedDiscussionsArchiveBot/ClosedDiscussionsArchiveBotModel';
import { logger } from '../utilities/logger';
import { checkExternalLinks } from './actions/checkPage';
import { getRedirectTargetFromContent } from '../wiki/redirectParser';

const botName = process.env.BOT_NAME as string;
const escapedBotName = RegExp.escape(botName);
const botMentionRegex = new RegExp(`@\\[\\[(?:(?:משתמש|user):)?${escapedBotName}(?:\\|${escapedBotName})?\\]\\]`, 'i');
const TAG_PAGE_NAME = `משתמש:${botName}/בוט התיוג`;
const EMAILS_PAGE_NAME = `user:${botName}/אימיילים`;
const SUMMARY_PREFIX = `[[${TAG_PAGE_NAME}|בוט התיוג]]: `;

const failedMessage = 'שגיאה לא ידועה: [[משתמש:החבלן]], שים לב ותקן.';
const notAllowedUserMessage = `אני מצטער, אבל אינך מורשה להשתמש בבוט. אנא קרא את ההוראות המפורטות בדף [[${TAG_PAGE_NAME}]] ולאחר מכן הוסף בקשה להרשאות [[שיחת ${TAG_PAGE_NAME}|בדף השיחה]].`;

type AllowedConfiguration = {
  users: string[];
};

async function getAllowedConfiguration(api: IWikiApi): Promise<AllowedConfiguration> {
  const { content } = await api.articleContent(TAG_PAGE_NAME);
  const usersParagraphContent = getParagraphContent(content, 'רשימת משתמשים');
  let users: string[] = [];
  if (usersParagraphContent) {
    users = getInnerLinks(usersParagraphContent).map(({ link }) => link.replace('משתמש:', '').replace('user:', ''));
  }
  return {
    users,
  };
}

function getTimeStampOptions(timestamp: string) { // TODO: it's assumed that the Wikipedia is Hebrew
  const israelWinterDate = new Date(timestamp);
  israelWinterDate.setHours(israelWinterDate.getHours() + 2);
  const israelSummerDate = new Date(timestamp);
  israelSummerDate.setHours(israelSummerDate.getHours() + 3);

  const winterDateMinusMinute = new Date(israelWinterDate);
  winterDateMinusMinute.setMinutes(winterDateMinusMinute.getMinutes() - 1);
  const summerDateMinusMinute = new Date(israelSummerDate);
  summerDateMinusMinute.setMinutes(summerDateMinusMinute.getMinutes() - 1);
  const timestampMinusMinute = new Date(timestamp);
  timestampMinusMinute.setMinutes(timestampMinusMinute.getMinutes() - 1);
  return [
    israelWinterDate.toJSON(),
    israelSummerDate.toJSON(),
    winterDateMinusMinute.toJSON(),
    summerDateMinusMinute.toJSON(),
    timestampMinusMinute.toJSON(),
    timestamp,
  ].map((time) => getLocalTimeAndDate(time));
}

function getArchiveSummary(user: string, title: string) {
  return `${SUMMARY_PREFIX}ארכוב הנושא ''${title}'' לבקשת [[משתמש:${user}|${user}]]`;
}

function getCommentSummary(user: string) {
  return `${SUMMARY_PREFIX}תגובה ל-[[משתמש:${user}|${user}]]`;
}

function getMoveSummary(user: string, title: string) {
  return `${SUMMARY_PREFIX}העברת הנושא ''${title}'' לבקשת [[משתמש:${user}|${user}]]`;
}

function getCommentPrefix(user: string) {
  return `@[[משתמש:${user}|${user}]] `;
}

async function performAction(
  api: IWikiApi,
  notification: WikiNotification,
  actionType: 'ארכב' | 'העבר',
  argument: string,
  archiveTo = false,
) {
  const title = notification.title.full;
  const user = notification.agent.name;
  const url = new URL(notification['*'].links.primary.url);
  const commentId = decodeURIComponent(url.hash.replace('#', ''));
  const timestamp = notification.timestamp.utciso8601;
  const commentSummary = getCommentSummary(user);
  const commentPrefix = getCommentPrefix(user);

  const actionName = actionType === 'ארכב' ? 'ארכוב' : 'העברה';
  const actionRegex = actionType === 'ארכב' ? /ארכב(?:\s+ל)?:/ : /העבר:/;

  try {
    const pageContent = await api.articleContent(title);
    const paragraphs = getAllParagraphs(pageContent.content, title);
    const paragraphContent = paragraphs.find((paragraph) => paragraph.match(botMentionRegex)
      && paragraph.match(actionRegex)
      && paragraph.includes(user)
      && getTimeStampOptions(timestamp).some((time) => paragraph.includes(time)));

    if (!paragraphContent) {
      const commentRes = await api.addComment(title, commentSummary, `${commentPrefix}לא נמצאה פסקה מתאימה ל${actionName}`, commentId);
      console.log({ commentRes });
      return;
    }

    const { name: paragraphName } = parseParagraph(paragraphContent);

    if (actionType === 'ארכב') {
      const archiveSummary = getArchiveSummary(user, paragraphName);
      const oldFormatMatch = argument.match(/^יעד:\s*(.+)/);
      const isArchiveTo = archiveTo || oldFormatMatch != null;
      const target = archiveTo ? argument : oldFormatMatch?.[1].trim() ?? '';
      const res = await archiveParagraph(
        api,
        pageContent.content,
        pageContent.revid,
        title,
        paragraphContent,
        archiveSummary,
        user,
        [isArchiveTo ? 'ל' : null, target],
      );
      if ('error' in res) {
        await api.addComment(title, commentSummary, `${commentPrefix}הארכוב נכשל: ${res.error}.`, commentId);
      }
    } else {
      const moveSummary = getMoveSummary(user, paragraphName);
      if (!argument) {
        await api.addComment(title, commentSummary, `${commentPrefix}לא נמצא יעד להעברה`, commentId);
        return;
      }
      const res = await moveTo(
        api,
        user,
        paragraphContent,
        pageContent.content,
        pageContent.revid,
        title,
        moveSummary,
        argument,
      );
      if ('error' in res) {
        await api.addComment(title, commentSummary, `${commentPrefix}ההעברה נכשלה: ${res.error}.`, commentId);
      }
    }
  } catch (error) {
    logger.logError(error.message || error.data || error.toString());
    await api.addComment(title, commentSummary, failedMessage, commentId);
  }
}

export async function archiveAction(api: IWikiApi, notification: WikiNotification, argument: string) {
  return performAction(api, notification, 'ארכב', argument);
}

async function archiveToAction(api: IWikiApi, notification: WikiNotification, argument: string) {
  return performAction(api, notification, 'ארכב', argument, true);
}

export async function moveAction(api: IWikiApi, notification: WikiNotification, argument: string) {
  return performAction(api, notification, 'העבר', argument);
}

async function askAction(api: IWikiApi, notification: WikiNotification, question: string) {
  const title = notification.title.full;
  const user = notification.agent.name;
  const commentSummary = getCommentSummary(user);
  const commentPrefix = getCommentPrefix(user);
  const url = new URL(notification['*'].links.primary.url);
  const commentId = decodeURIComponent(url.hash.replace('#', ''));

  try {
    const response = await askGPT(question);

    const commentRes = await api.addComment(title, commentSummary, `${commentPrefix}\n${response}.`, commentId);
    console.log({ commentRes });
  } catch (error) {
    logger.logError(`Failed to ask gpt: ${error.message || error.data || error.toString()}`);
    const commentRes = await api.addComment(title, commentSummary, `${commentPrefix}${failedMessage}`, commentId);
    console.log({ commentRes });
  }
}

async function helpAction(api: IWikiApi, notification: WikiNotification, question: string) {
  const title = notification.title.full;
  const user = notification.agent.name;
  const url = new URL(notification['*'].links.primary.url);
  const commentId = decodeURIComponent(url.hash.replace('#', ''));
  const commentSummary = getCommentSummary(user);
  const commentPrefix = getCommentPrefix(user);
  let answer: string;
  try {
    const client = new OpenAI({ maxRetries: 0, timeout: 30_000 });
    const model = process.env.BOT_HELP_MODEL || DEFAULT_BOT_HELP_MODEL;
    const classify = createHelpClassifier(client, model);
    const archive = ClosedDiscussionsArchiveBotModel(api);
    const lookup = (query: string) => answerFromKnowledge(client, model, query);
    ({ answer } = await answerTagHelp(question, title, classify, archive.getPagesToArchive, lookup));
  } catch (error) {
    logger.logError(`Failed to answer bot help: ${String(error)}`);
    answer = failedMessage;
  }
  await api.addComment(title, commentSummary, `${commentPrefix}\n${answer}`, commentId);
}

async function checkAction(api: IWikiApi, notification: WikiNotification, checkTitle: string) {
  const title = notification.title.full;
  const user = notification.agent.name;
  const commentSummary = getCommentSummary(user);
  const commentPrefix = getCommentPrefix(user);
  const url = new URL(notification['*'].links.primary.url);
  const commentId = decodeURIComponent(url.hash.replace('#', ''));

  try {
    if (!checkTitle) {
      await api.addComment(title, commentSummary, `${commentPrefix}לא נמצא קישור לדף`, commentId);
      return;
    }
    let content: {
      content: string;
      revid: number;
    } | null = null;
    try {
      content = await api.articleContent(checkTitle);
      let redirect = getRedirectTargetFromContent(content.content, false);
      while (redirect != null) {
        content = await api.articleContent(redirect);
        redirect = getRedirectTargetFromContent(content.content, false);
      }
    } catch (e) {
      console.error(e);
      await api.addComment(title, commentSummary, `${commentPrefix}אירעה שגיאה בהבאת תוכן הדף ${checkTitle}`, commentId);
      return;
    }

    const externalLinks = await checkExternalLinks(content.content, {
      title,
      commentSummary,
      commentId,
    });

    const commentRes = await api.addComment(title, commentSummary, `${commentPrefix}\n${externalLinks}.`, commentId);
    console.log({ commentRes });
  } catch (error) {
    logger.logError(`Failed to check page: ${error.message || error.data || error.toString()}`);
    const commentRes = await api.addComment(title, commentSummary, `${commentPrefix}${failedMessage}`, commentId);
    console.log({ commentRes });
  }
}

const actions = {
  ארכב: archiveAction,
  'ארכב ל': archiveToAction,
  ענה: askAction,
  העבר: moveAction,
  בדוק: checkAction,
  עזרה: helpAction,
};
const commandRegex = tagCommandPattern(botName, Object.keys(actions));
const allowedGroups = ['autopatrolled', 'sysop', 'bureaucrat', 'patroller', 'templateeditor'];
async function handleNotification(
  api: IWikiApi,
  notification: WikiNotification,
  allowedConfiguration: AllowedConfiguration,
) {
  if (notification.type !== 'mention' || notification.wiki !== 'hewiki') {
    return;
  }
  const url = new URL(notification['*'].links.primary.url);
  if (!url.hash) {
    console.log('No hash - probably not a talk page');
    return;
  }
  const title = notification.title.full;
  console.log({ title });
  const { body } = notification['*'];
  console.log({ body });
  const match = body.match(commandRegex);
  if (!match) {
    console.log('No supported command addressed to bot');
    return;
  }
  const [, command, argument] = match;
  const user = notification.agent.name;
  const commentSummary = getCommentSummary(user);
  const commentPrefix = getCommentPrefix(user);

  const isUserInWhiteList = allowedConfiguration.users.includes(user);
  let isUserAllowed = isUserInWhiteList;
  if (!isUserAllowed) {
    const userGroups = await api.getUserGroups(user);
    isUserAllowed = userGroups.some((group) => allowedGroups.includes(group));
  }

  if (!isUserAllowed) {
    const commentRes = await api.addComment(title, commentSummary, commentPrefix + notAllowedUserMessage, decodeURIComponent(url.hash.replace('#', '')));
    console.log({ commentRes });

    return;
  }

  const action = actions[command as keyof typeof actions];
  await action(api, notification, argument.trim());
}

async function saveNotification(api: IWikiApi, notification: WikiNotification) {
  try {
    const content = `@[[משתמש:החבלן]], שים לב: [${notification['*'].links.primary.url} ${notification['*'].links.primary.label}]. ~~~~`;
    const title = notification['*'].header;
    const [info] = await api.info([EMAILS_PAGE_NAME]);
    const revid = info?.lastrevid;
    if (!revid) {
      throw new Error(`No revid for ${EMAILS_PAGE_NAME}`);
    }
    await api.edit(EMAILS_PAGE_NAME, title, content, revid, title);
  } catch (e) {
    logger.logError(`Failed to save notification: ${e.message || e.data || e.toString()}`);
  }
}

export default async function tagBot() {
  const api = WikiApi();
  await api.login();
  const allowedConfiguration = await getAllowedConfiguration(api);
  const notificationsRes = await api.getNotifications();
  const markReadRes = await api.markRead();
  console.log({ markReadRes });
  const { notifications } = notificationsRes.query;
  for (const notification of notifications.list) {
    await handleNotification(api, notification, allowedConfiguration);
    await saveNotification(api, notification);
  }
}

const runTagBot = botLoggerDecorator(tagBot, { botName: botNames.tag.he });

export function main(...args: Parameters<typeof runTagBot>) {
  console.log('Tag bot invocation event:', args[0]);
  return runTagBot(...args);
}
