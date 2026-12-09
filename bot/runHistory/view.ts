import { isRunId } from './identity';
import { isActionCursor, loadActions } from './store';
import { PublicAction, visibleActions } from './wiki';
import { logger } from '../utilities/logger';

const dateFormat = new Intl.DateTimeFormat('he-IL', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Jerusalem',
});

const escaped: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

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

function page(statusCode: number, heading: string, content: string) {
  return {
    statusCode,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
    body: `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading} · Sapper-bot</title>
<style>
:root{color-scheme:light dark;font:100%/1.6 system-ui,sans-serif}
body{margin:0}main{max-width:54rem;margin:auto;padding:2rem 1rem}h1{font-size:1.65rem;margin-top:0;overflow-wrap:anywhere}
ul{padding:0;list-style:none}li{display:grid;grid-template-columns:7rem 1fr;gap:.15rem 1rem;padding:.7rem 0;border-block-end:1px solid GrayText}
li small{grid-column:2}a{overflow-wrap:anywhere}nav{display:flex;gap:1.25rem;margin-block-start:1.25rem}
</style><main><h1>${heading}</h1>${content}</main></html>`,
  };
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
  const runId = /^\/run\/([^/]+)\/?$/.exec(event.rawPath ?? '')?.[1];
  if (!isRunId(runId)) return page(404, 'הריצה לא נמצאה', '<p>פתחו את קישור הריצה מתוך תקציר העריכה.</p>');
  const cursor = event.queryStringParameters?.cursor;
  if (cursor !== undefined && !isActionCursor(cursor)) return page(400, 'קישור דפדוף שגוי', '');
  const heading = `ריצה ${runId}`;
  const tableName = process.env.RUN_HISTORY_TABLE;
  try {
    if (!tableName) throw new Error('Missing RUN_HISTORY_TABLE');
    const { actions, botName, next } = await loadActions(runId, cursor, tableName);
    const visible = await visibleActions(actions);
    const content = visible.length
      ? `<ul>${visible.map(listItem).join('')}</ul>`
      : '<p>אין פעולות זמינות בעמוד הזה. פעולות עשויות להופיע בהמשך הריצה.</p>';
    const previousLink = cursor ? `<a href="/run/${runId}">לראש הרשימה</a>` : '';
    const nextLink = next ? `<a href="?cursor=${encodeURIComponent(next)}">עוד פעולות</a>` : '';
    const title = botName ? `${escapeHtml(botName)} · ${heading}` : heading;
    return page(200, title, `${content}<nav>${previousLink}${nextLink}</nav>`);
  } catch (error) {
    logger.logError(error);
    return page(503, heading, '<p>רשימת הפעולות אינה זמינה כרגע. נסו לטעון את הדף שוב בהמשך.</p>');
  }
}
