import { Readable } from 'node:stream';
import { botNames } from '../../runHistory/botNames';
import { withRun } from '../../runHistory/identity';
import { contentFromPage, getUserAgent } from '../../utilities';
import BaseWikiApi from '../../wiki/BaseWikiApi';
import WikiApi from '../../wiki/WikiApi';
import shabathProtectorDecorator from '../../decorators/shabathProtector';
import { loadJudiDomains } from './judi';
import { Finding, scanDumps } from './scan';

const REPORT_PAGE = 'ויקיפדיה:בוט/קישורים חשודים';
const SUMMARY = 'עדכון דוח קישורים חשודים לפי JUDI';

export function formatReport(findings: Finding[], sourceDomains: number): string {
  const rows = findings.map(({ domain, articles }) => {
    const links = articles.map(({ title }) => `[[${title}]]`);
    return `* <code><nowiki>${domain}</nowiki></code> — ${links.join(', ')}`;
  });

  return [
    'הדוח מרכז קישורים מערכים בוויקיפדיה העברית לדומיינים שמופיעים ב־[[:en:Wikipedia:JUDI|JUDI]].',
    'ההתאמות מיועדות לבדיקה ידנית. הן מבוססות על דאמפים וייתכן שחלק מהקישורים כבר הוסרו.',
    `נבדקו ${sourceDomains} דומיינים מרשימות JUDI ונמצאו ${findings.length} דומיינים מקושרים.`,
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
  if (content !== report) await api.edit(REPORT_PAGE, SUMMARY, report, revid);
});

async function reportDomains(dryRun: boolean) {
  const sourceApi = WikiApi(BaseWikiApi({
    baseUrl: 'https://en.wikipedia.org/w/api.php',
    assertBot: false,
  }));
  const domains = await loadJudiDomains(async (title) => (await sourceApi.articleContent(title)).content);

  const findings = await scanDumps(async (table) => {
    const url = `https://dumps.wikimedia.org/hewiki/latest/hewiki-latest-${table}.sql.gz`;
    const response = await fetch(url, {
      headers: { 'User-Agent': getUserAgent() },
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (!response.ok) throw new Error(`Could not fetch ${url}: HTTP ${response.status}`);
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

export async function main(
  event?: { dryRun?: boolean; runId?: string },
  context?: { getRemainingTimeInMillis(): number },
) {
  const { dryRun = false, runId } = event ?? {};
  return withRun(runId, () => reportDomains(dryRun), {
    botName: botNames.usurpedDomains.he, remainingMs: context?.getRemainingTimeInMillis(),
  });
}
