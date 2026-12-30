import { createHash } from 'node:crypto';
import isBotId from '../runHistory/botId';
import { displayBotName } from '../runHistory/botNames';
import { isRunId } from '../runHistory/identity';
import {
  isActionCursor, loadPublicActions, loadBotDirectory, loadInvocations,
  loadRunBot, loadRunIndex, loadRunStats, type RunIndexEntry,
} from '../runHistory/store';
import { PublicAction, visibleActions } from '../runHistory/wiki';
import { logger } from '../utilities/logger';
import { actionIdentity, type Invocation, type RunStats } from '../runHistory/stats';

import {
  createLocale, isLanguage, languageCookie, languageName, preferredLanguage, supportedLanguages,
  type LanguageRequest, type Locale, type MessageKey,
} from './runLocale';
import runStyles from './runStyles';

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
    status.textContent = status.dataset.loading;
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
      status.textContent = status.dataset.error;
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

function listItem(locale: Locale, action: PublicAction) {
  const {
    kind, id, wiki, timestamp, title, label, summary, sizeDiff, estimated, size, minor, details,
  } = action;
  const host = `https://${escapeHtml(wiki)}/wiki/`;
  const target = kind === 'edit' ? `Special:Diff/${id}` : `Special:Redirect/logid/${id}`;
  const deltaColor = sizeDiff === undefined ? '' : ({ '-1': 'negative', 0: '', 1: 'positive' })[Math.sign(sizeDiff)];
  const delta = sizeDiff === undefined ? '' : `<bdi class="delta ${deltaColor}" title="${estimated ? locale.t('estimated') : locale.t('sizeDelta')}">${estimated ? '≈' : ''}${locale.signed(sizeDiff)}</bdi>`;
  const detail = [renderSummary(summary, host, title), ...(details ?? []).map((value) => escapeHtml(locale.actionDetail(value)))].filter(Boolean).join(' · ');
  const pageLink = `<a href="${host}${encodeURIComponent(title.replaceAll(' ', '_'))}">${locale.t('pageLink')}</a>`;
  return `<li data-action-key="${escapeHtml(actionIdentity(action))}"><span>${escapeHtml(locale.actionLabel(label))}${minor ? ` · ${locale.t('minor')}` : ''}</span><div class="action-main"><a class="action-title" dir="auto" href="${host}${target}">${escapeHtml(title)}</a> ${delta}</div>`
    + `${detail ? `<div class="action-detail" dir="auto">${detail}</div>` : ''}<small>${pageLink} · <bdi>${escapeHtml(wiki)}</bdi> · <time datetime="${escapeHtml(timestamp)}">${locale.date(timestamp)}</time>${size === undefined ? '' : ` · ${locale.quantity(size, 'bytes')}`}</small></li>`;
}

function counts(locale: Locale, stats: RunStats, compact = false) {
  const items: [MessageKey, number][] = [
    ['edits', stats.edits], ['creations', stats.creations], ['protections', stats.protections],
    ['unprotections', stats.unprotections], ['deletions', stats.deletions],
    ['moves', stats.moves], ['otherLogs', stats.otherLogs],
  ];
  return items.filter(([, value]) => value > 0).map(([label, value]) => (
    compact ? locale.quantity(value, label) : `<div><strong>${locale.number(value)}</strong><span>${locale.t(label)}</span></div>`
  )).join(compact ? ' · ' : '');
}

function runListItem(locale: Locale, {
  id, startedAt, botName, stats,
}: RunIndexEntry) {
  const link = `<a href="/run/${encodeURIComponent(id)}">${escapeHtml(botName ? displayBotName(botName, locale.language) : `${locale.t('run')} ${id}`)}</a>`;
  const activity = stats ? counts(locale, stats, true) || locale.t('noActions') : '—';
  return `<li>${link}<small class="index-stats">${activity}</small><time datetime="${escapeHtml(startedAt)}">${locale.date(startedAt)}</time></li>`;
}

function duration(locale: Locale, ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes ? `${minutes} ${locale.t('minutes')}` : ''}${seconds % 60} ${locale.t('seconds')}`;
}

function invocationList(locale: Locale, invocations: Invocation[]) {
  if (!invocations.length) return '';
  const completed = invocations.flatMap(({ finishedAt, startedAt }) => (
    finishedAt ? [{ finishedAt: Date.parse(finishedAt), startedAt: Date.parse(startedAt) }] : []
  ));
  const elapsed = completed.length === invocations.length
    ? duration(locale, Math.max(...completed.map(({ finishedAt }) => finishedAt)) - Date.parse(invocations[0].startedAt)) : '';
  const active = completed.reduce((sum, item) => sum + item.finishedAt - item.startedAt, 0);
  const rows = invocations.map((item) => {
    const status = { running: locale.t('running'), failed: locale.t('failed'), completed: locale.t('completed') }[item.status];
    const metrics = [
      item.stats && (counts(locale, item.stats, true) || locale.t('noActions')),
      item.apiRequests !== undefined && locale.quantity(item.apiRequests, 'apiRequests'),
      item.failedWrites ? locale.quantity(item.failedWrites, 'failedWrites') : '',
      item.noChanges ? `${locale.number(item.noChanges)} ${locale.t('noChanges')}` : '',
      item.historyFailures ? locale.quantity(item.historyFailures, 'historyFailures') : '',
    ].filter(Boolean).join(' · ');
    return `<li><span class="${escapeHtml(item.status)}">${status}</span><div>${locale.date(item.startedAt)}${item.finishedAt ? ` · ${duration(locale, Date.parse(item.finishedAt) - Date.parse(item.startedAt))}` : ''}</div>${metrics ? `<small>${metrics}</small>` : ''}</li>`;
  });
  const timing = elapsed ? `<p>${locale.t('elapsed')} ${elapsed} · ${locale.t('activeTime')} ${duration(locale, active)}</p>` : '';
  return `<details class="invocations" ${invocations.length > 1 ? 'open' : ''}><summary>${locale.quantity(invocations.length, 'invocations')}</summary>${timing}<ul>${rows.join('')}</ul></details>`;
}

function renderStats(locale: Locale, stats: RunStats, partial: boolean) {
  const pages = stats.editsWithPage
    ? `<p>${stats.editsWithPage === stats.edits ? '' : `${locale.t('atLeast')} `}${locale.quantity(stats.pages, 'uniquePages')} (${locale.number(stats.editsWithPage)} ${locale.t('outOf')} ${locale.quantity(stats.edits, 'editsWithPage')})</p>` : '';
  const bytes = stats.editsWithSize
    ? `<p>${locale.t('sizeChange')} <bdi class="positive">+${locale.number(stats.bytesAdded)}</bdi> · <bdi class="negative">−${locale.number(stats.bytesRemoved)}</bdi> ${locale.t('bytes')} (${locale.number(stats.editsWithSize)} ${locale.t('outOf')} ${locale.quantity(stats.edits, 'edits')}${stats.estimatedSizes ? locale.t('includingEstimated') : ''})</p>` : '';
  return `<section class="run-summary"><h2>${locale.t('summary')}</h2>${partial ? `<p>${locale.t('partial')}</p>` : ''}<div class="metrics">${counts(locale, stats)}</div>${pages}${bytes}</section>`;
}

async function runOverview(locale: Locale, runId: string, tableName: string) {
  try {
    const invocations = await loadInvocations(runId, tableName);
    const { stats, partial } = await loadRunStats(runId, tableName);
    return renderStats(locale, stats, partial) + invocationList(locale, invocations);
  } catch (error) {
    logger.logWarning(`Could not load run summary: ${error}`);
    return `<p>${locale.t('summaryUnavailable')}</p>`;
  }
}

function languageSelector(locale: Locale) {
  const cursor = locale.cursor === undefined ? '' : `&amp;cursor=${encodeURIComponent(locale.cursor)}`;
  const options = supportedLanguages.map((language) => (
    `<a href="?lang=${language}${cursor}" lang="${language}" dir="auto"${locale.language === language ? ' aria-current="true"' : ''}>${languageName(language)}</a>`
  ));
  return `<nav class="language-selector" aria-label="${locale.t('language')}">${options.join('')}</nav>`;
}

type PageOptions = {
  infiniteScroll?: boolean;
  section?: 'runs' | 'bots';
  subtitle?: string;
  botLink?: string;
};

function siteHeader(locale: Locale, section: PageOptions['section']) {
  const brand = `<a class="brand" href="/runs" dir="ltr">
    <svg viewBox="0 0 32 32" width="36" height="36" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="currentColor"/>
      <g fill="none" stroke="white" stroke-width="2" stroke-linecap="round">
        <rect x="7" y="11" width="18" height="13" rx="4"/>
        <path d="M16 11V7M12.5 16.5v2m7-2v2M4.5 16v3m23-3v3"/>
      </g>
      <circle cx="16" cy="6.5" r="1.7" fill="white"/>
    </svg>Sapper-bot</a>`;
  const pulse = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h5l3-9 5 18 3-9h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
  const grid = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
  const navigation = `<nav class="sections">
    <a${section === 'runs' ? ' aria-current="page"' : ''} href="/runs">${pulse}${locale.t('allRuns')}</a>
    <a${section === 'bots' ? ' aria-current="page"' : ''} href="/bots">${grid}${locale.t('allBots')}</a>
  </nav>`;
  return `<header><div class="wrap">${brand}${navigation}${languageSelector(locale)}</div></header>`;
}

function page(locale: Locale, statusCode: number, heading: string, content: string, {
  infiniteScroll = false, section, subtitle, botLink,
}: PageOptions = {}) {
  const title = subtitle ? `${heading} · ${subtitle}` : heading;
  const info = subtitle ? `<p class="run-id">${subtitle}</p>` : '';
  const toolbar = botLink ? `<nav class="bot-link">${botLink}</nav>` : '';
  const scrollPolicy = infiniteScroll ? `; script-src 'sha256-${scrollScriptHash}'; connect-src 'self'` : '';
  return {
    statusCode,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-language': locale.language,
      vary: 'Accept-Language, Cookie',
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'${scrollPolicy}`,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
    body: `<!doctype html><html lang="${locale.language}" dir="${locale.dir}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Sapper-bot</title>
<style>${runStyles}</style>
<body>${siteHeader(locale, section)}<main class="wrap">
<div class="heading"><div><h1>${heading}</h1>${info}</div>${toolbar}</div>${content}</main>${infiniteScroll ? `<script>${scrollScript}</script>` : ''}</body></html>`,
  };
}

function scrollResults(locale: Locale, {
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
  const status = nextLink ? `<p id="scroll-status" role="status" data-loading="${escapeHtml(locale.t('loading'))}" data-error="${escapeHtml(locale.t('loadFailed'))}"></p>` : '';
  const pagination = previousLink || nextLink ? `<nav>${previousLink}${nextLink}</nav>` : '';
  return `${results}${empty}${status}${pagination}`;
}

const legacyBotNames = new Map<string, MessageKey>([
  ['protect-templates-function', 'legacyProtection'],
  ['delete-redirects-function', 'legacyDeletion'],
  ['kineret-level-function', 'legacyLevels'],
]);

function legacyBotName(locale: Locale, id: string | undefined) {
  const key = id && legacyBotNames.get(id);
  return key ? locale.t(key) : undefined;
}

async function showRunIndex(locale: Locale, cursor: string | undefined, botId?: string) {
  if (cursor !== undefined && !isRunId(indexCursorPattern.exec(cursor)?.[1])) {
    return page(locale, 400, locale.t('badCursor'), '');
  }
  const heading = botId ? locale.t('botRuns') : locale.t('runs');
  try {
    const tableName = process.env.RUN_HISTORY_TABLE;
    if (!tableName) throw new Error('Missing RUN_HISTORY_TABLE');
    const { runs, next } = await loadRunIndex(cursor, tableName, botId);
    const botName = runs[0]?.botName;
    if (botId && !cursor && !runs.length) return page(locale, 404, locale.t('botNotFound'), '');
    const title = botId && botName
      ? escapeHtml(legacyBotName(locale, botId) ?? displayBotName(botName, locale.language)) : heading;
    const items = runs.map((run) => runListItem(locale, botId ? { ...run, botName: undefined } : run));
    const results = scrollResults(locale, {
      id: 'run-list', items, emptyMessage: locale.t('noRuns'), next, moreLabel: locale.t('olderRuns'),
    });
    const columns = `<div class="columns" aria-hidden="true"><span>${locale.t(botId ? 'run' : 'bot')}</span><span>${locale.t('actions')}</span><span>${locale.t('started')}</span></div>`;
    return page(locale, 200, title, `${columns}${results}`, {
      infiniteScroll: Boolean(next), section: botId ? 'bots' : 'runs',
    });
  } catch (error) {
    logger.logError(error);
    return page(locale, 503, heading, `<p>${locale.t('runsUnavailable')}</p>`);
  }
}

async function showBotDirectory(locale: Locale) {
  const heading = locale.t('allBots');
  try {
    const tableName = process.env.RUN_HISTORY_TABLE;
    if (!tableName) throw new Error('Missing RUN_HISTORY_TABLE');
    const bots = await loadBotDirectory(tableName);
    const items = bots.map(({ id, botName }) => ({
      id, name: legacyBotName(locale, id) ?? displayBotName(botName, locale.language),
    })).sort((a, b) => a.name.localeCompare(b.name, locale.language)).map(({ id, name }) => (
      `<li><a href="/bots/${encodeURIComponent(id)}">${escapeHtml(name)}</a></li>`
    ));
    const content = items.length ? `<ul id="bot-list">${items.join('')}</ul>` : `<p>${locale.t('noBots')}</p>`;
    return page(locale, 200, heading, content, { section: 'bots' });
  } catch (error) {
    logger.logError(error);
    return page(locale, 503, heading, `<p>${locale.t('botsUnavailable')}</p>`);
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
export async function main(event: LanguageRequest & {
  rawPath?: string;
  queryStringParameters?: { cursor?: string; lang?: string };
  requestContext?: { http?: { method: string } };
}) {
  const cursor = event.queryStringParameters?.cursor;
  const locale = createLocale(preferredLanguage(event), cursor);
  if (event.requestContext?.http?.method !== 'GET') {
    const result = page(locale, 405, locale.t('methodUnavailable'), '');
    return { ...result, headers: { ...result.headers, allow: 'GET' } };
  }
  const selected = event.queryStringParameters?.lang;
  const rawPath = event.rawPath ?? '';
  // Restrict the redirect to local paths; never reflect a protocol-relative URL.
  if ((selected === 'auto' || isLanguage(selected)) && /^\/(?!\/)[a-zA-Z0-9/_-]*$/.test(rawPath)) {
    const path = rawPath === '/' ? '/runs' : rawPath;
    const location = cursor === undefined ? path : `${path}?cursor=${encodeURIComponent(cursor)}`;
    const preference = selected === 'auto' ? '' : selected;
    const maxAge = selected === 'auto' ? 0 : 31536000;
    return {
      statusCode: 303,
      headers: { location, 'cache-control': 'no-store' },
      cookies: [`${languageCookie}=${preference}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`],
      body: '',
    };
  }
  if (event.rawPath === '/') {
    const location = cursor === undefined ? '/runs' : `/runs?cursor=${encodeURIComponent(cursor)}`;
    return { statusCode: 302, headers: { location, 'cache-control': 'no-store' }, body: '' };
  }
  if (event.rawPath === '/runs' || event.rawPath === '/runs/') return showRunIndex(locale, cursor);
  if (event.rawPath === '/bots' || event.rawPath === '/bots/') return showBotDirectory(locale);
  const bot = /^\/bots\/([^/]+)\/?$/.exec(event.rawPath ?? '');
  if (bot) return isBotId(bot[1]) ? showRunIndex(locale, cursor, bot[1]) : page(locale, 404, locale.t('botNotFound'), '');
  const runId = /^\/run\/([^/]+)\/?$/.exec(event.rawPath ?? '')?.[1];
  if (!isRunId(runId)) return page(locale, 404, locale.t('runNotFound'), `<p>${locale.t('openRunLink')}</p>`);
  if (cursor !== undefined && !isActionCursor(cursor)) return page(locale, 400, locale.t('badCursor'), '');
  const heading = `${locale.t('run')} ${runId}`;
  const tableName = process.env.RUN_HISTORY_TABLE;
  try {
    if (!tableName) throw new Error('Missing RUN_HISTORY_TABLE');
    const {
      visible, botName: actionBotName, next, missingCount,
    } = await loadPublicActions(runId, cursor, tableName, visibleActions);
    const [{ botId, botName, executionId }, overview] = await Promise.all([
      resolveRunBot(runId, actionBotName, tableName),
      cursor === undefined ? runOverview(locale, runId, tableName) : '',
    ]);
    const botLink = isBotId(botId) ? `<a href="/bots/${encodeURIComponent(botId)}">${locale.t('botRuns')}</a>` : '';
    const results = scrollResults(locale, {
      id: 'action-list',
      items: visible.map((action) => listItem(locale, action)),
      emptyMessage: locale.t('noVisibleActions'),
      next,
      moreLabel: locale.t('moreActions'),
      previousLink: cursor ? `<a href="/run/${runId}">${locale.t('top')}</a>` : undefined,
    });
    const name = legacyBotName(locale, botId) ?? (botName && displayBotName(botName, locale.language));
    const title = name ? escapeHtml(name) : heading;
    const execution = isRunId(executionId) ? `<p>${locale.t('sharedExecution')} <bdi>${escapeHtml(executionId)}</bdi></p>` : '';
    const missing = missingCount ? `<p id="missing-actions">${locale.t('missingActions')}</p>` : '';
    return page(locale, 200, title, `${execution}${overview}<h2>${locale.t('actions')}</h2>${missing}${results}`, {
      infiniteScroll: Boolean(next), section: 'runs', subtitle: name ? heading : undefined, botLink,
    });
  } catch (error) {
    logger.logError(error);
    return page(locale, 503, heading, `<p>${locale.t('actionsUnavailable')}</p>`);
  }
}
