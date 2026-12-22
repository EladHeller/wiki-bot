import { createHash } from 'node:crypto';
import isBotId from '../runHistory/botId';
import { isRunId } from '../runHistory/identity';
import {
  isActionCursor, loadPublicActions, loadBotDirectory, loadInvocations,
  loadRunBot, loadRunIndex, loadRunStats, type RunIndexEntry,
} from '../runHistory/store';
import { PublicAction, visibleActions } from '../runHistory/wiki';
import { logger } from '../utilities/logger';
import { actionIdentity, type Invocation, type RunStats } from '../runHistory/stats';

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
      const known = new Set([...list.children].map(item => item.dataset.actionKey).filter(Boolean));
      list.append(...[...page.querySelector('[data-scroll-results]').children].filter(item => {
        const key = item.dataset.actionKey;
        if (!key) return true;
        if (known.has(key)) return false;
        known.add(key);
        return true;
      }));
      empty.hidden = list.childElementCount > 0;
      const missing = page.getElementById('missing-actions');
      if (missing && !document.getElementById('missing-actions')) list.before(missing);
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

function renderSummary(summary: string, host: string, title: string): string {
  const parts: string[] = [];
  let from = 0;
  for (const match of summary.matchAll(/\[\[([^|[\]\r\n]+)(?:\|([^[\]\r\n]*))?\]\]/g)) {
    const [markup, rawTarget, label] = match;
    const target = rawTarget.trim().replace(/^:/, '').trim();
    parts.push(escapeHtml(summary.slice(from, match.index)));
    if (target) {
      const [pageTitle, ...section] = target.split('#');
      const path = encodeURIComponent((pageTitle || title).replaceAll(' ', '_'));
      const fragment = section.length ? `#${encodeURIComponent(section.join('#').replaceAll(' ', '_'))}` : '';
      const text = escapeHtml(label || target.replaceAll('_', ' '));
      parts.push(`<a href="${host}${path}${fragment}">${text}</a>`);
    } else {
      parts.push(escapeHtml(markup));
    }
    from = match.index + markup.length;
  }
  return parts.join('') + escapeHtml(summary.slice(from));
}

const number = (value: number) => value.toLocaleString('he-IL');
const date = (timestamp: string) => dateFormat.format(new Date(timestamp));
const signed = (value: number) => `${({ '-1': '−', 0: '', 1: '+' })[Math.sign(value)]}${number(Math.abs(value))}`;

function listItem(action: PublicAction) {
  const {
    kind, id, wiki, timestamp, title, label, summary, sizeDiff, estimated, size, minor, details,
  } = action;
  const host = `https://${escapeHtml(wiki)}/wiki/`;
  const target = kind === 'edit' ? `Special:Diff/${id}` : `Special:Redirect/logid/${id}`;
  const deltaColor = sizeDiff === undefined ? '' : ({ '-1': 'negative', 0: '', 1: 'positive' })[Math.sign(sizeDiff)];
  const delta = sizeDiff === undefined ? '' : `<bdi class="delta ${deltaColor}" title="${estimated ? 'אומדן' : 'הפרש גודל בבתים'}">${estimated ? '≈' : ''}${signed(sizeDiff)}</bdi>`;
  const detail = [renderSummary(summary, host, title), ...(details ?? []).map(escapeHtml)].filter(Boolean).join(' · ');
  const pageLink = `<a href="${host}${encodeURIComponent(title.replaceAll(' ', '_'))}">לדף</a>`;
  return `<li data-action-key="${escapeHtml(actionIdentity(action))}"><span>${escapeHtml(label)}${minor ? ' · משנית' : ''}</span><div class="action-main"><a class="action-title" href="${host}${target}">${escapeHtml(title)}</a> ${delta}</div>`
    + `${detail ? `<div class="action-detail">${detail}</div>` : ''}<small>${pageLink} · <bdi>${escapeHtml(wiki)}</bdi> · <time datetime="${escapeHtml(timestamp)}">${date(timestamp)}</time>${size === undefined ? '' : ` · ${number(size)} בתים`}</small></li>`;
}

function counts(stats: RunStats, compact = false) {
  const items: [string, number][] = [
    ['עריכות', stats.edits], ['יצירות', stats.creations], ['הגנות', stats.protections],
    ['ביטולי הגנה', stats.unprotections], ['מחיקות', stats.deletions],
    ['העברות', stats.moves], ['פעולות יומן אחרות', stats.otherLogs],
  ];
  return items.filter(([, value]) => value > 0).map(([label, value]) => (
    compact ? `${number(value)} ${label}` : `<div><strong>${number(value)}</strong><span>${label}</span></div>`
  )).join(compact ? ' · ' : '');
}

function runListItem({
  id, startedAt, botName, stats,
}: RunIndexEntry) {
  const link = `<a href="/run/${encodeURIComponent(id)}">${escapeHtml(botName ?? `ריצה ${id}`)}</a>`;
  return `<li>${link}<time datetime="${escapeHtml(startedAt)}">${date(startedAt)}</time>${stats ? `<small class="index-stats">${counts(stats, true)}</small>` : ''}</li>`;
}

function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes ? `${minutes} דק׳ ו־` : ''}${seconds % 60} שנ׳`;
}

function invocationList(invocations: Invocation[]) {
  if (!invocations.length) return '';
  const completed = invocations.flatMap(({ finishedAt, startedAt }) => (
    finishedAt ? [{ finishedAt: Date.parse(finishedAt), startedAt: Date.parse(startedAt) }] : []
  ));
  const elapsed = completed.length === invocations.length
    ? duration(Math.max(...completed.map(({ finishedAt }) => finishedAt)) - Date.parse(invocations[0].startedAt)) : '';
  const active = completed.reduce((sum, item) => sum + item.finishedAt - item.startedAt, 0);
  const rows = invocations.map((item) => {
    const status = { running: 'טרם תועד סיום', failed: 'נכשלה', completed: 'הסתיימה' }[item.status];
    const metrics = [
      item.stats && (counts(item.stats, true) || 'ללא פעולות'),
      item.apiRequests !== undefined && `${number(item.apiRequests)} קריאות API של לקוח הוויקי`,
      item.failedWrites ? `${number(item.failedWrites)} פעולות כתיבה שנכשלו` : '',
      item.noChanges ? `${number(item.noChanges)} ללא שינוי` : '',
      item.historyFailures ? `${number(item.historyFailures)} תקלות תיעוד` : '',
    ].filter(Boolean).join(' · ');
    return `<li><span>${status}</span><div>${date(item.startedAt)}${item.finishedAt ? ` · ${duration(Date.parse(item.finishedAt) - Date.parse(item.startedAt))}` : ''}</div>${metrics ? `<small>${metrics}</small>` : ''}</li>`;
  });
  const timing = elapsed ? `<p>זמן שחלף: ${elapsed} · זמן עבודה מצטבר: ${duration(active)}</p>` : '';
  return `<details class="invocations" ${invocations.length > 1 ? 'open' : ''}><summary>${number(invocations.length)} הפעלות מתועדות</summary>${timing}<ul>${rows.join('')}</ul></details>`;
}

function renderStats(stats: RunStats, partial: boolean) {
  const pages = stats.editsWithPage
    ? `<p>${stats.editsWithPage === stats.edits ? '' : 'לפחות '}${number(stats.pages)} דפים ייחודיים שנערכו (${number(stats.editsWithPage)} מתוך ${number(stats.edits)} עריכות עם מזהה דף)</p>` : '';
  const bytes = stats.editsWithSize
    ? `<p>שינוי בגודל: <bdi class="positive">+${number(stats.bytesAdded)}</bdi> · <bdi class="negative">−${number(stats.bytesRemoved)}</bdi> בתים (${number(stats.editsWithSize)} מתוך ${number(stats.edits)} עריכות${stats.estimatedSizes ? ', כולל אומדנים' : ''})</p>` : '';
  return `<section class="run-summary"><h2>סיכום פעולות שתועדו</h2>${partial ? '<p>הריצה השתנתה במהלך החישוב. הסיכום עשוי להיות חלקי.</p>' : ''}<div class="metrics">${counts(stats)}</div>${pages}${bytes}</section>`;
}

async function runOverview(runId: string, tableName: string) {
  try {
    const invocations = await loadInvocations(runId, tableName);
    const { stats, partial } = await loadRunStats(runId, tableName);
    return renderStats(stats, partial) + invocationList(invocations);
  } catch (error) {
    logger.logWarning(`Could not load run summary: ${error}`);
    return '<p>סיכום הריצה אינו זמין כרגע.</p>';
  }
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
li small,.action-detail{grid-column:2}a{overflow-wrap:anywhere}
.action-main{display:flex;align-items:baseline;justify-content:space-between;gap:.5rem;flex-wrap:wrap}
.action-detail{overflow-wrap:anywhere}.delta{font-variant-numeric:tabular-nums}
.positive{color:#16803d}.negative{color:#c32d32}
@media(prefers-color-scheme:dark){.positive{color:#79d69b}.negative{color:#ff9393}}
.run-summary,.invocations{border:1px solid GrayText;padding:1rem;margin:1rem 0}.run-summary h2{margin:0 0 .7rem;font-size:1.2rem}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(7rem,1fr));gap:1rem}
.metrics strong,.metrics span{display:block}.metrics strong{font-size:1.5rem}
.invocations summary{cursor:pointer}.index-stats{grid-column:1/-1!important}nav{display:flex;flex-wrap:wrap;gap:.5rem 1.25rem;margin-block-start:1.25rem}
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
    const {
      visible, botName: actionBotName, next, missingCount,
    } = await loadPublicActions(runId, cursor, tableName, visibleActions);
    const [{ botId, botName, executionId }, overview] = await Promise.all([
      resolveRunBot(runId, actionBotName, tableName),
      cursor === undefined ? runOverview(runId, tableName) : '',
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
    const missing = missingCount ? '<p id="missing-actions">חלק מהפעולות שתועדו בריצה אינן זמינות להצגה.</p>' : '';
    return page(200, title, `${navigation}${execution}${overview}${missing}${results}`, Boolean(next));
  } catch (error) {
    logger.logError(error);
    return page(503, heading, '<p>רשימת הפעולות אינה זמינה כרגע. נסו לטעון את הדף שוב בהמשך.</p>');
  }
}
