import { Readable } from 'node:stream';
import { contentFromPage, getUserAgent } from '../../utilities';
import WikiApi from '../../wiki/WikiApi';
import shabathProtectorDecorator from '../../decorators/shabathProtector';
import { loadJudiDomains } from './judi';
import { Finding, scanDumps } from './scan';

const REPORT_PAGE = 'ויקיפדיה:בוט/קישורים חשודים';
const REPORT_MARKER = '<!-- Sapper-bot: JUDI report -->';
const SUMMARY = 'עדכון דוח קישורים חשודים לפי JUDI';
const MAX_DOMAINS = 200;
const MAX_ARTICLES_PER_DOMAIN = 10;

export function formatReport(findings: Finding[], sourceDomains: number): string {
  const rows = findings.slice(0, MAX_DOMAINS).map(({ domain, articles }) => {
    const links = articles.slice(0, MAX_ARTICLES_PER_DOMAIN).map(({ id, title }) => (
      `[[Special:Redirect/page/${id}|<nowiki>${title.replaceAll('<', '&lt;')}</nowiki>]]`
    ));
    const omitted = articles.length - links.length;
    return `* <code><nowiki>${domain}</nowiki></code> — ${links.join(', ')}${omitted ? ` ועוד ${omitted}` : ''}`;
  });

  const coverage = findings.length > rows.length ? ` מוצגים ${rows.length} הדומיינים עם מספר הערכים הגדול ביותר.` : '';
  return [
    REPORT_MARKER,
    'הדוח מרכז קישורים מערכים בוויקיפדיה העברית לדומיינים שמופיעים ב־[[:en:Wikipedia:JUDI|JUDI]].',
    'ההתאמות מיועדות לבדיקה ידנית. הן מבוססות על דאמפים וייתכן שחלק מהקישורים כבר הוסרו.',
    `נבדקו ${sourceDomains} דומיינים מרשימות JUDI ונמצאו ${findings.length} דומיינים מקושרים.${coverage}`,
    '',
    ...rows,
    '',
  ].join('\n');
}

const publishReport = shabathProtectorDecorator(async (report: string) => {
  const api = WikiApi();
  const page = await api.getPage(REPORT_PAGE);
  if (page.missing != null) {
    await api.create(REPORT_PAGE, SUMMARY, report);
    return;
  }
  const { content, revid } = contentFromPage(page);
  if (!revid) throw new Error(`Missing revision for report page: ${REPORT_PAGE}`);
  if (!content?.startsWith(REPORT_MARKER)) throw new Error(`Report marker missing from page: ${REPORT_PAGE}`);
  if (content !== report) await api.edit(REPORT_PAGE, SUMMARY, report, revid);
});

async function fetchSource(url: string, timeoutMs: number): Promise<Response> {
  const response = await fetch(url, {
    headers: { 'User-Agent': getUserAgent() },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Could not fetch ${url}: HTTP ${response.status}`);
  return response;
}

export async function main({ dryRun = false }: { dryRun?: boolean } = {}) {
  const domains = await loadJudiDomains(async (title) => {
    const params = new URLSearchParams({ title, action: 'raw' });
    return (await fetchSource(`https://en.wikipedia.org/w/index.php?${params}`, 30_000)).text();
  });

  const findings = await scanDumps(async (table) => {
    const response = await fetchSource(`https://dumps.wikimedia.org/hewiki/latest/hewiki-latest-${table}.sql.gz`, 5 * 60_000);
    if (!response.body) throw new Error(`Missing body for ${table} dump`);
    return Readable.from(response.body.values());
  }, domains);

  const matchedArticles = new Set(findings.flatMap(({ articles }) => articles.map(({ id }) => id))).size;
  const report = formatReport(findings, domains.size);
  if (!dryRun) await publishReport(report);
  console.log(`Found ${findings.length} JUDI domains linked from ${matchedArticles} articles (source: ${domains.size} domains)`);
  return {
    sourceDomains: domains.size, matchedDomains: findings.length, matchedArticles, report,
  };
}
