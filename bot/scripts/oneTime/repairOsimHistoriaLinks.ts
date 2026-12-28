/* eslint-disable no-continue */
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { IWikiApi } from '../../wiki/WikiApi';
import { findTemplates, getTemplateData, templateFromTemplateData } from '../../wiki/newTemplateParser';
import {
  Episode, sitePath, normalizeTitle, matchEpisode, transcriptLength, replaceDirectUrl, isArchiveUrl, hasWaybackLink,
  REPAIR_REQUEST_HEADERS, WaybackKind, WaybackCapture, waybackIndexUrl, selectWaybackCapture,
  WaybackRequester, WaybackRateLimitError, createWaybackRequester, shouldInspectArchive, citationTitles, readableTarget,
} from './osimHistoriaRepairCore';
import {
  ArchiveEntry, PagePlan, prepareArchiveEntries, inspectArchivedLink, replaceWithArchive, filterArchivePagePlans,
} from './osimHistoriaArchiveCore';

const ROOT = 'https://osimhistoria.com';
const REPORT = 'osim-historia-repair.json';
const REMAINING_REPORT = 'osim-historia-repair-remaining.json';
const ARCHIVE_REPORT = 'osim-historia-repair-archive.json';
const SUMMARY = 'תיקון קישורים שבורים לרשת עושים היסטוריה';
const OLD_TEMPLATE = 'עושים היסטוריה';

type Entry = { title: string; url: string };
type Decision = {
  status: 'live' | 'unchanged' | 'archive' | 'unresolved' | 'error';
  reason: string;
  target?: string;
  archive?: string;
  candidates?: string[];
};
type Report = {
  complete: boolean;
  archiveMode: 'index-only' | 'inspect-content' | 'live-only' | 'archive-only';
  decisions: { url: string; pages: string[]; decision: Decision }[];
  pages: PagePlan[];
  manual: { page: string; url?: string; reason: string }[];
};

type ArchiveReport = Omit<Report, 'decisions'> & { decisions: ArchiveEntry[] };

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function request(url: string): Promise<Response> {
  await wait(isArchiveUrl(url) ? 750 : 200);
  return fetch(url, {
    signal: AbortSignal.timeout(20000),
    headers: REPAIR_REQUEST_HEADERS,
  });
}

async function documentAt(response: Response) {
  return new JSDOM(await response.text(), { url: response.url }).window.document;
}

function pageTitle(document: Document) {
  return document.querySelector('main h1, article h1, h1')?.textContent?.trim() ?? '';
}

function isMissing(document: Document) {
  return /(?:^|\s)404(?:\s|$)|העמוד לא נמצא|הדף לא נמצא|page not found/i
    .test(`${pageTitle(document)} ${document.title}`);
}

async function getCatalog(show: string, firstPageOnly = false): Promise<Episode[]> {
  const catalog = new Map<string, Episode>();
  // The current site has server-rendered pagination in addition to its Load more button.
  for (let page = 1; page <= 100; page += 1) {
    const url = `${ROOT}/show/${encodeURIComponent(show)}/${page === 1 ? '' : `page/${page}/`}`;
    const response = await request(url);
    if (response.status === 404 || response.status === 410) break;
    if (!response.ok) throw new Error(`Catalog HTTP ${response.status}: ${url}`);
    const final = sitePath(response.url);
    if (final !== `show/${show}` && final !== `show/${show}/page/${page}`) break;
    const document = await documentAt(response);
    if (isMissing(document)) break;
    let added = 0;
    document.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((anchor) => {
      if (!sitePath(anchor.href)?.startsWith('podcast/')) return;
      let parent = anchor.parentElement;
      while (parent && parent !== document.body) {
        const headings = parent.querySelectorAll('h3');
        if (headings.length > 1) break;
        if (headings.length === 1) {
          const title = headings[0].textContent?.trim();
          if (title && !catalog.has(anchor.href)) {
            catalog.set(anchor.href, { url: anchor.href, title });
            added += 1;
          }
          break;
        }
        parent = parent.parentElement;
      }
    });
    if (!added || firstPageOnly) break;
    if (page === 100) throw new Error(`Catalog page limit reached: ${show}`);
  }
  return [...catalog.values()];
}

async function verifyEpisode(episode: Episode): Promise<boolean> {
  const response = await request(episode.url);
  if (!response.ok || sitePath(response.url) !== sitePath(episode.url)) return false;
  const document = await documentAt(response);
  return !isMissing(document) && !!pageTitle(document)
    && normalizeTitle(pageTitle(document)) === normalizeTitle(episode.title);
}

async function findArchivedCapture(
  url: string,
  kind: WaybackKind,
  requestWayback: WaybackRequester,
): Promise<WaybackCapture | undefined> {
  const response = await requestWayback(waybackIndexUrl(url, kind));
  if (!response.ok) throw new Error(`Wayback CDX HTTP ${response.status}`);
  return selectWaybackCapture(await response.json() as string[][], url, kind);
}

async function archiveEpisode(
  url: string,
  requestWayback: WaybackRequester,
  inspectArchiveContent: boolean,
): Promise<{ title?: string; decision: Decision }> {
  let snapshot: WaybackCapture | undefined;
  try {
    snapshot = await findArchivedCapture(url, 'html', requestWayback);
  } catch (error) {
    if (error instanceof WaybackRateLimitError) {
      return { decision: { status: 'unresolved', reason: error.message } };
    }
    throw error;
  }
  if (!snapshot) return { decision: { status: 'unresolved', reason: 'No successful HTML capture in CDX index' } };
  const archive = `https://web.archive.org/web/${snapshot.timestamp}/${snapshot.original}`;
  if (!shouldInspectArchive(url, inspectArchiveContent)) {
    return {
      decision: { status: 'unresolved', archive, reason: 'CDX capture found; archived content not inspected' },
    };
  }
  const raw = `https://web.archive.org/web/${snapshot.timestamp}id_/${snapshot.original}`;
  let page: Response;
  try {
    page = await requestWayback(raw);
  } catch (error) {
    return { decision: { status: 'unresolved', archive, reason: String(error) } };
  }
  if (!page.ok) {
    return { decision: { status: 'unresolved', archive, reason: `Wayback replay HTTP ${page.status}` } };
  }
  // Do not accept a redirect to a different capture or page.
  if (new URL(page.url).href !== new URL(raw).href) return { decision: { status: 'unresolved', archive, reason: 'Archive replay redirected' } };
  const document = await documentAt(page);
  const title = pageTitle(document);
  if (!title || isMissing(document) || /wayback machine|not available/i.test(title)) {
    return { decision: { status: 'unresolved', archive, reason: 'Archived page is missing or has no episode title' } };
  }
  // Only transcripts with substantial paragraph text are auto-approved. Short summaries
  // and audio player shells are listed for review, not treated as repaired references.
  const words = transcriptLength(document);
  const main = sitePath(url)?.startsWith('osimhistoria/');
  const explicitlyTranscript = /תמלול|תמליל|טקסט מלא|תעתיק|transcript/i.test(document.body.textContent ?? '');
  if (words >= 500 && (main || explicitlyTranscript)) {
    return {
      title,
      decision: {
        status: 'archive', target: archive, archive, reason: `Substantial archived text (${words} words)`,
      },
    };
  }
  // Check the audio resource in the CDX index, without downloading or probing audio.
  const media = [...document.querySelectorAll<HTMLAudioElement | HTMLSourceElement>('audio[src], audio source[src]')];
  for (const item of media.slice(0, 3)) {
    const src = item.getAttribute('src');
    if (!src) continue;
    const original = new URL(src, snapshot.original);
    if (!['http:', 'https:'].includes(original.protocol)) continue;
    try {
      const audio = await findArchivedCapture(original.href, 'audio', requestWayback);
      if (audio) {
        return {
          title,
          decision: {
            status: 'archive', target: archive, archive, reason: 'CDX indexes a successful audio capture; playback not tested',
          },
        };
      }
    } catch (error) {
      if (error instanceof WaybackRateLimitError) {
        return { title, decision: { status: 'unresolved', archive, reason: error.message } };
      }
      console.warn('Could not verify archived audio:', String(error));
    }
  }
  return { title, decision: { status: 'unresolved', archive, reason: `Only ${words} substantial words; no successful audio capture in CDX` } };
}

function externalTitles(content: string, url: string): string[] {
  return [...content.matchAll(new RegExp(String.raw`\[${RegExp.escape(url)}\s+([^\]\n]+)\]`, 'g'))]
    .map((match) => match[1]);
}

async function decide(
  url: string,
  titles: string[],
  catalogs: Map<string, Promise<Episode[]>>,
  requestWayback: WaybackRequester,
  inspectArchiveContent: boolean,
  previous?: Decision,
): Promise<Decision> {
  const path = sitePath(url);
  if (!path || /^(podcast|show)\//.test(path)) return { status: 'unchanged', reason: 'Root or current URL format' };
  const original = new URL(url);
  if (original.search || original.hash) return { status: 'unresolved', reason: 'Query or fragment requires manual review' };
  const live = await request(url);
  if (live.ok) {
    const document = await documentAt(live);
    if (!isMissing(document) && sitePath(live.url) === path) {
      return { status: 'unchanged', reason: 'Original page still responds' };
    }
    const redirectedPath = sitePath(live.url);
    if (!isMissing(document) && redirectedPath?.startsWith('podcast/') && pageTitle(document)) {
      return { status: 'live', target: live.url, reason: 'Original URL redirects to a current episode' };
    }
    // A redirect to a generic page does not preclude a verified same-show replacement.
  } else if (![404, 410].includes(live.status)) {
    return { status: 'error', reason: `Original HTTP ${live.status}; not proven broken` };
  }
  const [show, ...rest] = path.split('/');
  if (!/^[a-z0-9-]+$/i.test(show)) return { status: 'unresolved', reason: 'Unrecognized legacy path' };
  const catalog = !rest.length ? getCatalog(show, true) : catalogs.get(show) ?? getCatalog(show);
  if (rest.length) catalogs.set(show, catalog);
  let episodes: Episode[] = [];
  let catalogError: string | undefined;
  try {
    episodes = await catalog;
  } catch (error) {
    catalogError = String(error);
  }
  if (!rest.length && episodes.length) {
    return { status: 'live', target: `${ROOT}/show/${show}/`, reason: 'Same show slug with a verified episode catalog' };
  }
  let matches = rest.length ? matchEpisode(path, titles, episodes) : [];
  if (matches.length === 1 && await verifyEpisode(matches[0])) {
    return { status: 'live', target: matches[0].url, reason: 'Unique same-show catalog match, verified episode title' };
  }
  if (previous && !inspectArchiveContent) {
    return {
      status: 'unresolved',
      archive: previous.archive,
      reason: catalogError
        ? `Catalog error: ${catalogError}` : 'No unique live replacement; archive inspection deferred',
      candidates: matches.map((match) => match.url),
    };
  }
  const archived = await archiveEpisode(url, requestWayback, inspectArchiveContent);
  if (archived.title && rest.length) {
    matches = matchEpisode(path, [...titles, archived.title], episodes);
    if (matches.length === 1 && await verifyEpisode(matches[0])) {
      return { status: 'live', target: matches[0].url, reason: 'Unique same-show catalog match using archived title' };
    }
  }
  return {
    ...archived.decision,
    reason: catalogError ? `${archived.decision.reason}; catalog error: ${catalogError}` : archived.decision.reason,
    candidates: matches.map((match) => match.url),
  };
}

async function inventory(api: IWikiApi): Promise<Map<string, Set<string>>> {
  const result = new Map<string, Set<string>>();
  for (const protocol of ['http', 'https']) {
    for (const domain of ['osimhistoria.com', 'www.osimhistoria.com']) {
      const path = '?action=query&format=json&list=exturlusage&eunamespace=0&eulimit=500'
        + `&euprotocol=${protocol}&euquery=${encodeURIComponent(domain)}`;
      for await (const entries of api.continueQuery(path, (data) => data.query?.exturlusage ?? [])) {
        (entries as Entry[]).forEach(({ title, url }) => {
          if (!result.has(url)) result.set(url, new Set());
          result.get(url)?.add(title);
        });
      }
    }
  }
  return result;
}

async function scan(api: IWikiApi, inspectArchiveContent: boolean, previousReport?: Report): Promise<Report> {
  const urls = await inventory(api);
  const previous = new Map(previousReport?.decisions.map(({ url, decision }) => [url, decision]));
  const reportFile = previousReport ? REMAINING_REPORT : REPORT;
  const report: Report = {
    complete: false,
    archiveMode: inspectArchiveContent ? 'inspect-content' : 'index-only',
    decisions: [],
    pages: [],
    manual: [],
  };
  if (previousReport) report.archiveMode = 'live-only';
  const requestWayback = createWaybackRequester(request);
  const catalogs = new Map<string, Promise<Episode[]>>();
  const pages = new Map<string, { content: string; revid: number }>();
  const changes = new Map<string, Map<string, Decision>>();
  for (const [url, titles] of urls) {
    const prior = previous.get(url);
    if (previousReport && (!prior || prior.status === 'unchanged')) continue;
    const citedTitles: string[] = [];
    for (const title of titles) {
      const page = pages.get(title) ?? await api.articleContent(title);
      pages.set(title, page);
      const { content } = page;
      citedTitles.push(...externalTitles(content, url), ...citationTitles(content, url, title));
      for (const template of findTemplates(content, OLD_TEMPLATE, title)) {
        const args = getTemplateData(template, OLD_TEMPLATE, title).arrayData ?? [];
        if (args[0] && args[1] && sitePath(url) === `osimhistoria/${args[1].trim().replace(/^osimhistoria\//, '').replace(/\/$/, '')}`) {
          citedTitles.push(args[0]);
        }
      }
    }
    let decision: Decision;
    try {
      decision = prior?.target
        ? { ...prior } : await decide(url, citedTitles, catalogs, requestWayback, inspectArchiveContent, prior);
      if (decision.status === 'live' && decision.target) decision.target = readableTarget(decision.target);
    } catch (error) {
      decision = { status: 'error', archive: prior?.archive, reason: String(error) };
    }
    if (prior?.archive && !decision.archive && !decision.target) decision.archive = prior.archive;
    report.decisions.push({ url, pages: [...titles], decision });
    console.log(decision.status, url, decision.target ?? decision.reason);
    for (const title of titles) {
      if (!changes.has(title)) changes.set(title, new Map());
      changes.get(title)?.set(url, decision);
    }
    // Checkpoint so a slow Wayback run doesn't lose all the findings.
    await fs.writeFile(reportFile, JSON.stringify(report, null, 2));
  }
  for (const [title, links] of changes) {
    const page = pages.get(title);
    if (!page) throw new Error(`Missing scanned page: ${title}`);
    const { content, revid } = page;
    let after = content;
    for (const [url, decision] of links) {
      if (!decision.target) continue;
      // An existing archive reference should retain its original URL.
      if (hasWaybackLink(content, url)) {
        report.manual.push({ page: title, url, reason: 'URL has an existing archive link; review before replacement' });
        continue;
      }
      let updated = after;
      const targetPath = sitePath(decision.target);
      if (decision.status === 'live' && sitePath(url)?.startsWith('osimhistoria/')
        && targetPath?.startsWith('podcast/')) {
        const slug = targetPath.slice('podcast/'.length);
        const escaped = RegExp.escape(url);
        const simple = new RegExp(
          String.raw`(^[ \t]*\* |<ref>|{{הערה\|)\[${escaped}\s+([^\]\n|={}<>]+)\](?=[ \t]*(?:$|</ref>|}}))`,
          'gm',
        );
        // Do not transform markup if literal/protected wiki regions are present.
        if (!/<!--|<(nowiki|pre|source|syntaxhighlight)\b/i.test(updated)) {
          updated = updated.replace(simple, (_match, prefix: string, label: string) => (
            `${prefix}{{עושים היסטוריה1|רן לוי|${label.trim()}|${slug}}}`
          ));
        }
      }
      updated = replaceDirectUrl(updated, url, decision.target);
      if (updated === after) report.manual.push({ page: title, url, reason: 'URL not literal in source (possibly a template)' });
      after = updated;
    }
    // Convert only the old template's known positional parameters, preserving title/details.
    for (const template of findTemplates(content, OLD_TEMPLATE, title)) {
      const data = getTemplateData(template, OLD_TEMPLATE, title);
      const args = data.arrayData ?? [];
      const named = data.keyValueData ?? {};
      if (!args[0] || !args[1] || args.length > 3 || Object.keys(named).length) {
        report.manual.push({ page: title, reason: `Complex or text-only template: ${template}` });
        continue;
      }
      const id = args[1].trim().replace(/^osimhistoria\//, '').replace(/\/$/, '');
      const candidate = [...links].filter(([url, decision]) => !hasWaybackLink(content, url)
        && sitePath(url) === `osimhistoria/${id}`
        && decision.status === 'live' && decision.target && sitePath(decision.target)?.startsWith('podcast/'));
      const targets = [...new Set(candidate.map(([, decision]) => decision.target))];
      const [target] = targets;
      const targetPath = target && sitePath(target);
      if (targets.length !== 1 || !targetPath) {
        report.manual.push({ page: title, reason: `No unique live template replacement: ${template}` });
        continue;
      }
      const slug = targetPath.slice('podcast/'.length);
      const replacement = templateFromTemplateData(
        { arrayData: ['רן לוי', args[0], slug, ...args.slice(2)] },
        'עושים היסטוריה1',
      );
      const protectedPart = /<!--[\s\S]*?-->|<(nowiki|pre|source|syntaxhighlight)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
      const isProtected = [...after.matchAll(protectedPart)].some((match) => match[0].includes(template));
      if (after.includes(template) && !isProtected) {
        after = after.replace(template, () => replacement);
      }
    }
    if (content !== after) {
      report.pages.push({
        title, revid, before: content, after,
      });
    }
  }
  report.complete = true;
  await fs.writeFile(reportFile, JSON.stringify(report, null, 2));
  console.log(`Report: ${reportFile}; ${report.decisions.length} unique URLs; ${report.pages.length} proposed page edits`);
  return report;
}

async function loadReport<T extends Report = Report>(file: string): Promise<T> {
  const report = JSON.parse(await fs.readFile(file, 'utf8')) as T;
  if (!report.complete) throw new Error('Scan did not finish; refusing to use incomplete report');
  return report;
}

async function applyPagePlans(api: IWikiApi, pages: PagePlan[]) {
  for (const page of pages) {
    const current = await api.articleContent(page.title);
    if (current.revid !== page.revid || current.content !== page.before) {
      console.warn('Skipping changed page:', page.title);
      continue;
    }
    if (page.before === page.after) continue;
    await api.edit(page.title, SUMMARY, page.after, page.revid);
    console.log('Updated', page.title);
  }
}

export default async function repairOsimHistoriaLinks(api: IWikiApi, apply = false, inspectArchiveContent = false) {
  if (!apply) {
    await scan(api, inspectArchiveContent);
    return;
  }
  await applyPagePlans(api, (await loadReport(REPORT)).pages);
}

export async function repairRemainingOsimHistoriaLinks(api: IWikiApi, apply = false) {
  if (!apply) {
    await scan(api, false, await loadReport(REPORT));
    return;
  }
  await applyPagePlans(api, (await loadReport(REMAINING_REPORT)).pages);
}

async function loadArchiveCheckpoint(): Promise<ArchiveEntry[]> {
  try {
    const report = JSON.parse(await fs.readFile(ARCHIVE_REPORT, 'utf8')) as ArchiveReport;
    if (report.archiveMode !== 'archive-only') throw new Error('Unexpected archive report mode');
    return report.decisions;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function saveArchiveCheckpoint(report: ArchiveReport) {
  const temp = `${ARCHIVE_REPORT}.tmp`;
  await fs.writeFile(temp, JSON.stringify(report, null, 2));
  await fs.rename(temp, ARCHIVE_REPORT);
}

async function planArchiveChanges(api: IWikiApi, report: ArchiveReport) {
  const pages = new Map<string, { title: string; revid: number; before: string; after: string }>();
  for (const { url, pages: titles, decision } of report.decisions) {
    if (!decision.target || decision.status !== 'archive') continue;
    for (const title of titles) {
      let page = pages.get(title);
      if (!page) {
        const { content, revid } = await api.articleContent(title);
        page = {
          title, revid, before: content, after: content,
        };
        pages.set(title, page);
      }
      const after = replaceWithArchive(page.after, title, url, decision.target);
      if (after === page.after) {
        report.manual.push({ page: title, url, reason: 'Existing archive or URL not safely replaceable in source' });
      }
      page.after = after;
    }
  }
  report.pages.push(...[...pages.values()].filter((page) => page.before !== page.after));
}

export async function repairArchivedOsimHistoriaLinks(api: IWikiApi, apply = false) {
  if (apply) {
    const report = await loadReport<ArchiveReport>(ARCHIVE_REPORT);
    await applyPagePlans(api, filterArchivePagePlans(report.pages, report.decisions));
    return;
  }
  const source = await loadReport(REMAINING_REPORT);
  const urls = await inventory(api);
  const checkpoint = await loadArchiveCheckpoint();
  const report: ArchiveReport = {
    complete: false,
    archiveMode: 'archive-only',
    decisions: prepareArchiveEntries(source.decisions, urls, checkpoint),
    pages: [],
    manual: [],
  };
  const requestWayback = createWaybackRequester(async (url) => {
    await wait(3000);
    return fetch(url, {
      headers: REPAIR_REQUEST_HEADERS,
      signal: AbortSignal.timeout(20000),
      redirect: 'manual',
    });
  });
  await saveArchiveCheckpoint(report);
  for (const entry of report.decisions) {
    const { url, decision } = entry;
    if (!decision.archive || !decision.retryable) continue;
    entry.decision = await inspectArchivedLink(url, decision.archive, requestWayback);
    console.log(entry.decision.status, url, entry.decision.reason);
    await saveArchiveCheckpoint(report);
    if (entry.decision.rateLimited) {
      console.log(`Archive scan paused. Resume with the same function after Retry-After: ${entry.decision.reason}`);
      return;
    }
  }
  await planArchiveChanges(api, report);
  report.complete = true;
  await saveArchiveCheckpoint(report);
  console.log(`Report: ${ARCHIVE_REPORT}; ${report.pages.length} proposed page edits`);
}
