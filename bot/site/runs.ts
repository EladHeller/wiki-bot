import { createHash } from 'node:crypto';
import isBotId from '../runHistory/botId';
import { isRunId } from '../runHistory/identity';
import {
  isActionCursor, loadActions, loadBotDirectory, loadRunBot, loadRunIndex, type RunIndexEntry,
} from '../runHistory/store';
import { PublicAction, visibleActions } from '../runHistory/wiki';
import { logger } from '../utilities/logger';

const dateFormat = new Intl.DateTimeFormat('he-IL', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Jerusalem',
});

const escaped: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

const indexCursorPattern = /^date#\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#([a-zA-Z0-9-]{1,64})$/;

const scrollScript = `(() => {
  const link = document.getElementById('load-more');
  if (!link || !('IntersectionObserver' in window)) return;
  const list = document.querySelector('[data-scroll-results]');
  const empty = document.querySelector('[data-scroll-empty]');
  const status = document.getElementById('scroll-status');
  let loading = false;
  async function loadMore() {
    if (loading) return;
    loading = true;
    observer.unobserve(link);
    status.textContent = 'טוען עוד…';
    try {
      const response = await fetch(link.href);
      if (!response.ok) throw new Error('Cannot load more results');
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      list.append(...page.querySelector('[data-scroll-results]').children);
      empty.hidden = list.childElementCount > 0;
      const next = page.getElementById('load-more');
      if (next) {
        link.setAttribute('href', next.getAttribute('href'));
        observer.observe(link);
      } else {
        link.remove();
      }
      status.textContent = '';
    } catch {
      status.textContent = 'הטעינה נכשלה. אפשר לנסות שוב דרך הקישור.';
    } finally {
      loading = false;
    }
  }
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) return loadMore();
  }, { rootMargin: '240px' });
  link.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    loadMore();
  });
  observer.observe(link);
})();`;
const scrollScriptHash = createHash('sha256').update(scrollScript).digest('base64');

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => escaped[char]);
}

function listItem(action: PublicAction) {
  const {
    kind, id, wiki, timestamp, title, label,
  } = action;
  const target = kind === 'edit' ? `Special:Diff/${id}` : `Special:Redirect/logid/${id}`;
  return `<li><span>${escapeHtml(label)}</span><a href="https://${escapeHtml(wiki)}/wiki/${target}">${escapeHtml(title)}</a><small><bdi>${escapeHtml(wiki)}</bdi> · <time datetime="${escapeHtml(timestamp)}">${dateFormat.format(new Date(timestamp))}</time></small></li>`;
}

function runListItem({ id, startedAt, botName }: RunIndexEntry) {
  const link = `<a href="/run/${encodeURIComponent(id)}">${escapeHtml(botName ?? `ריצה ${id}`)}</a>`;
  return `<li>${link}<time datetime="${escapeHtml(startedAt)}">${dateFormat.format(new Date(startedAt))}</time></li>`;
}

function page(statusCode: number, heading: string, content: string, infiniteScroll = false) {
  const scrollPolicy = infiniteScroll ? `; script-src 'sha256-${scrollScriptHash}'; connect-src 'self'` : '';
  return {
    statusCode,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'${scrollPolicy}`,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
    body: `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading} · Sapper-bot</title>
<style>
:root{color-scheme:light dark;font:100%/1.6 system-ui,sans-serif}
body{margin:0}main{max-width:54rem;margin:auto;padding:2rem 1rem}h1{font-size:1.65rem;margin-top:0;overflow-wrap:anywhere}
ul{padding:0;list-style:none}li{display:grid;grid-template-columns:7rem 1fr;gap:.15rem 1rem;padding:.7rem 0;border-block-end:1px solid GrayText}
li small{grid-column:2}a{overflow-wrap:anywhere}nav{display:flex;flex-wrap:wrap;gap:.5rem 1.25rem;margin-block-start:1.25rem}
#run-list li{grid-template-columns:minmax(0,1fr) auto}#run-list time{font-size:.9rem}
#bot-list li{display:block}
</style><main><h1>${heading}</h1>${content}</main>${infiniteScroll ? `<script>${scrollScript}</script>` : ''}</html>`,
  };
}

function scrollResults({
  id, items, emptyMessage, next, moreLabel, previousLink = '',
}: {
  id: string;
  items: string[];
  emptyMessage: string;
  next: string | undefined;
  moreLabel: string;
  previousLink?: string;
}) {
  const results = `<ul id="${id}" data-scroll-results>${items.join('')}</ul>`;
  const empty = `<p data-scroll-empty${items.length ? ' hidden' : ''}>${emptyMessage}</p>`;
  const nextLink = next
    ? `<a id="load-more" rel="next" href="?cursor=${encodeURIComponent(next)}">${moreLabel}</a>` : '';
  const status = nextLink ? '<p id="scroll-status" role="status"></p>' : '';
  const pagination = previousLink || nextLink ? `<nav>${previousLink}${nextLink}</nav>` : '';
  return `${results}${empty}${status}${pagination}`;
}

const botListLink = '<nav><a href="/bots">כל הבוטים</a></nav>';
const legacyBotNames = new Map([
  ['protect-templates-function', 'בוטי ההגנה — היסטוריה משותפת'],
  ['delete-redirects-function', 'בוטי המחיקה — היסטוריה משותפת'],
  ['kineret-level-function', 'מפלסי הכנרת וים המלח — היסטוריה משותפת'],
]);

async function showRunIndex(cursor: string | undefined, botId?: string) {
  if (cursor !== undefined && !isRunId(indexCursorPattern.exec(cursor)?.[1])) {
    return page(400, 'קישור דפדוף שגוי', '');
  }
  const heading = botId ? 'ריצות הבוט' : 'ריצות בוטים';
  try {
    const tableName = process.env.RUN_HISTORY_TABLE;
    if (!tableName) throw new Error('Missing RUN_HISTORY_TABLE');
    const { runs, next } = await loadRunIndex(cursor, tableName, botId);
    const botName = runs[0]?.botName;
    if (botId && !cursor && !runs.length) return page(404, 'הבוט לא נמצא', botListLink);
    const title = botId && botName ? escapeHtml(legacyBotNames.get(botId) ?? botName) : heading;
    const items = runs.map((run) => runListItem(botId ? { ...run, botName: undefined } : run));
    const results = scrollResults({
      id: 'run-list', items, emptyMessage: 'אין ריצות להצגה.', next, moreLabel: 'ריצות קודמות',
    });
    return page(200, title, `${botListLink}${results}`, Boolean(next));
  } catch (error) {
    logger.logError(error);
    return page(503, heading, '<p>רשימת הריצות אינה זמינה כרגע. נסו לטעון את הדף שוב בהמשך.</p>');
  }
}

async function showBotDirectory() {
  const heading = 'כל הבוטים';
  const navigation = '<nav><a href="/runs">ריצות אחרונות</a></nav>';
  try {
    const tableName = process.env.RUN_HISTORY_TABLE;
    if (!tableName) throw new Error('Missing RUN_HISTORY_TABLE');
    const bots = await loadBotDirectory(tableName);
    const items = bots.map(({ id, botName }) => (
      `<li><a href="/bots/${encodeURIComponent(id)}">${escapeHtml(legacyBotNames.get(id) ?? botName)}</a></li>`
    ));
    const content = items.length ? `<ul id="bot-list">${items.join('')}</ul>` : '<p>אין בוטים להצגה.</p>';
    return page(200, heading, `${navigation}${content}`);
  } catch (error) {
    logger.logError(error);
    return page(503, heading, `${navigation}<p>רשימת הבוטים אינה זמינה כרגע.</p>`);
  }
}

async function resolveRunBot(runId: string, actionBotName: string | undefined, tableName: string) {
  try {
    const { botId, botName = actionBotName, executionId } = await loadRunBot(runId, tableName);
    if (isBotId(botId) || !botName) return { botId, botName, executionId };
    const matches = (await loadBotDirectory(tableName)).filter((bot) => bot.botName === botName && isBotId(bot.id));
    return { botId: matches.length === 1 ? matches[0].id : undefined, botName, executionId };
  } catch (error) {
    logger.logWarning(`Could not look up the bot for run history: ${error}`);
    return { botName: actionBotName };
  }
}

// eslint-disable-next-line import/prefer-default-export
export async function main(event: {
  rawPath?: string;
  queryStringParameters?: { cursor?: string };
  requestContext?: { http?: { method: string } };
}) {
  if (event.requestContext?.http?.method !== 'GET') {
    const result = page(405, 'הפעולה אינה זמינה', '');
    return { ...result, headers: { ...result.headers, allow: 'GET' } };
  }
  const cursor = event.queryStringParameters?.cursor;
  if (event.rawPath === '/') {
    const location = cursor === undefined ? '/runs' : `/runs?cursor=${encodeURIComponent(cursor)}`;
    return { statusCode: 302, headers: { location, 'cache-control': 'no-store' }, body: '' };
  }
  if (event.rawPath === '/runs' || event.rawPath === '/runs/') return showRunIndex(cursor);
  if (event.rawPath === '/bots' || event.rawPath === '/bots/') return showBotDirectory();
  const bot = /^\/bots\/([^/]+)\/?$/.exec(event.rawPath ?? '');
  if (bot) return isBotId(bot[1]) ? showRunIndex(cursor, bot[1]) : page(404, 'הבוט לא נמצא', botListLink);
  const runId = /^\/run\/([^/]+)\/?$/.exec(event.rawPath ?? '')?.[1];
  if (!isRunId(runId)) return page(404, 'הריצה לא נמצאה', '<p>פתחו את קישור הריצה מתוך תקציר העריכה.</p>');
  if (cursor !== undefined && !isActionCursor(cursor)) return page(400, 'קישור דפדוף שגוי', '');
  const heading = `ריצה ${runId}`;
  const tableName = process.env.RUN_HISTORY_TABLE;
  try {
    if (!tableName) throw new Error('Missing RUN_HISTORY_TABLE');
    const { actions, botName: actionBotName, next } = await loadActions(runId, cursor, tableName);
    const [visible, { botId, botName, executionId }] = await Promise.all([
      visibleActions(actions), resolveRunBot(runId, actionBotName, tableName),
    ]);
    const botLink = isBotId(botId) ? `<a href="/bots/${encodeURIComponent(botId)}">ריצות הבוט</a>` : '';
    const navigation = `<nav>${botLink}<a href="/runs">כל הריצות</a></nav>`;
    const results = scrollResults({
      id: 'action-list',
      items: visible.map(listItem),
      emptyMessage: 'אין פעולות זמינות להצגה. פעולות עשויות להופיע בהמשך הריצה.',
      next,
      moreLabel: 'עוד פעולות',
      previousLink: cursor ? `<a href="/run/${runId}">לראש הרשימה</a>` : undefined,
    });
    const name = (botId && legacyBotNames.get(botId)) || botName;
    const title = name ? `${escapeHtml(name)} · ${heading}` : heading;
    const execution = isRunId(executionId) ? `<p>מזהה הפעלה משותפת: <bdi>${escapeHtml(executionId)}</bdi></p>` : '';
    return page(200, title, `${navigation}${execution}${results}`, Boolean(next));
  } catch (error) {
    logger.logError(error);
    return page(503, heading, '<p>רשימת הפעולות אינה זמינה כרגע. נסו לטעון את הדף שוב בהמשך.</p>');
  }
}
