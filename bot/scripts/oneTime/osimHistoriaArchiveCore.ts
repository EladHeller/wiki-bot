import { JSDOM } from 'jsdom';
import { findTemplates, getTemplateData, templateFromTemplateData } from '../../wiki/newTemplateParser';
import {
  sitePath, WaybackRequester, WaybackRateLimitError, waybackIndexUrl, selectWaybackCapture,
  hasWaybackLink, replaceDirectUrl,
} from './osimHistoriaRepairCore';

export type ArchiveDecision = {
  status: 'archive' | 'unresolved' | 'error';
  reason: string;
  archive?: string;
  target?: string;
  retryable?: boolean;
  rateLimited?: boolean;
};

export type ArchiveEntry = { url: string; pages: string[]; decision: ArchiveDecision };
export type PagePlan = { title: string; revid: number; before: string; after: string };

const MIN_ARCHIVED_WORDS = 500;

type PreviousEntry = {
  url: string;
  decision: { status: string; reason: string; archive?: string };
};

export function archiveReplayUrl(url: string, archive: string): string | undefined {
  const match = archive.match(/^https:\/\/web\.archive\.org\/web\/(\d{14})\/(https?:\/\/.+)$/);
  if (!match) return undefined;
  const [, timestamp, original] = match;
  const path = sitePath(url);
  if (!path || sitePath(original) !== path || new URL(original).search !== new URL(url).search) return undefined;
  return `https://web.archive.org/web/${timestamp}id_/${original}`;
}

export function prepareArchiveEntries(
  source: PreviousEntry[],
  inventory: Map<string, Set<string>>,
  checkpoint: ArchiveEntry[],
): ArchiveEntry[] {
  const previous = new Map(checkpoint.map((entry) => [entry.url, entry.decision]));
  return source.filter(({ url, decision }) => decision.status === 'unresolved' && inventory.has(url))
    .map(({ url, decision }) => {
      const cached = previous.get(url);
      const pages = [...(inventory.get(url) as Set<string>)];
      const { archive } = decision;
      if (!archive) {
        return { url, pages, decision: { status: 'unresolved', reason: 'No archive capture in the previous report' } };
      }
      if (cached?.archive === archive) return { url, pages, decision: cached };
      return {
        url,
        pages,
        decision: {
          status: 'unresolved', archive, reason: 'Awaiting archive inspection', retryable: true,
        },
      };
    });
}

export function archivedTextLength(document: Document): number {
  const blocks = [...document.querySelectorAll('article, main, #content, .entry-content, .post-content, .wp-block-post-content')];
  return Math.max(0, ...blocks.map((block) => {
    const copy = block.cloneNode(true) as Element;
    copy.querySelectorAll('nav, header, footer, aside, script, style, form, #wm-ipp, .related, .podcast, .sidebar')
      .forEach((node) => node.remove());
    const text = [...copy.querySelectorAll('p, li')]
      .filter((element) => !element.querySelector('p, li'))
      .map((element) => String(element.textContent).trim())
      .filter((paragraph) => paragraph.length >= 30).join(' ');
    return text.match(/\p{L}+/gu)?.length ?? 0;
  }));
}

function failed(archive: string, error: unknown): ArchiveDecision {
  return {
    status: 'error',
    archive,
    reason: String(error),
    retryable: true,
    rateLimited: error instanceof WaybackRateLimitError,
  };
}

export async function inspectArchivedLink(
  url: string,
  archive: string,
  request: WaybackRequester,
): Promise<ArchiveDecision> {
  const raw = archiveReplayUrl(url, archive);
  if (!raw) return { status: 'unresolved', archive, reason: 'Archive does not match the original URL' };
  try {
    const page = await request(raw);
    if (page.status >= 500 || page.status === 403) {
      return {
        status: 'error', archive, reason: `Wayback replay HTTP ${page.status}`, retryable: true,
      };
    }
    if (!page.ok || new URL(page.url).href !== new URL(raw).href) {
      return { status: 'unresolved', archive, reason: `Archive replay unavailable or redirected (HTTP ${page.status})` };
    }
    const { window: { document } } = new JSDOM(await page.text(), { url: page.url });
    const heading = document.querySelector('main h1, article h1, h1');
    const title = heading ? String(heading.textContent).trim() : '';
    const missing = /(?:^|\s)404(?:\s|$)|העמוד לא נמצא|הדף לא נמצא|page not found|wayback machine|not available/i;
    if (!title || missing.test(`${title} ${document.title}`)) {
      return { status: 'unresolved', archive, reason: 'Archived page missing or lacking an article title' };
    }
    const words = archivedTextLength(document);
    if (words >= 100) {
      return {
        status: 'archive', archive, target: archive, reason: `Useful archived text (${words} words); title: ${title}`,
      };
    }
    const original = archive.replace(/^https:\/\/web\.archive\.org\/web\/\d{14}\//, '');
    const media = [...document.querySelectorAll('audio[src], audio source[src]')].slice(0, 3);
    for (const item of media) {
      const src = String(item.getAttribute('src'));
      if (src && URL.canParse(src, original)) {
        const audio = new URL(src, original);
        if (['http:', 'https:'].includes(audio.protocol) && !audio.username && !audio.password) {
          const response = await request(waybackIndexUrl(audio.href, 'audio'));
          if (!response.ok) throw new Error(`Wayback audio CDX HTTP ${response.status}`);
          if (selectWaybackCapture(await response.json() as string[][], audio.href, 'audio')) {
            return {
              status: 'archive', archive, target: archive, reason: 'CDX indexes an audio capture; playback not tested',
            };
          }
        }
      }
    }
    return {
      status: 'unresolved', archive, reason: `Only ${words} substantial words; no indexed audio capture; review manually`,
    };
  } catch (error) {
    return failed(archive, error);
  }
}

export function replaceWithArchive(content: string, page: string, url: string, archive: string): string {
  if (!archiveReplayUrl(url, archive) || hasWaybackLink(content, url)) return content;
  const timestamp = archive.slice('https://web.archive.org/web/'.length);
  const archiveParams = {
    'archive-url': archive,
    'archive-date': `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}`,
    'url-status': 'dead',
  };
  const general = 'קישור כללי';
  const legacy = 'עושים היסטוריה';
  const replacements = new Map<string, string>();
  for (const template of findTemplates(content, general, page)) {
    const data = getTemplateData(template, general, page);
    const named = data.keyValueData ?? {};
    if (named.כתובת === url) {
      const existingArchive = named['archive-url'] || (data.arrayData as string[]).length;
      const replacement = existingArchive ? template : templateFromTemplateData({
        keyValueData: { ...named, ...archiveParams },
      }, general);
      replacements.set(template, replacement);
    }
  }
  for (const template of findTemplates(content, legacy, page)) {
    const data = getTemplateData(template, legacy, page);
    const args = data.arrayData ?? [];
    if (args.length === 2 && args[0] && args[1] && !Object.keys(data.keyValueData as Record<string, string>).length
      && sitePath(url) === `osimhistoria/${args[1].trim().replace(/^osimhistoria\//, '').replace(/\/$/, '')}`) {
      replacements.set(template, templateFromTemplateData({
        keyValueData: {
          כתובת: url, כותרת: args[0], אתר: legacy, ...archiveParams,
        },
      }, general));
    }
  }
  const protectedPart = /<!--[\s\S]*?-->|<(nowiki|pre|source|syntaxhighlight)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
  const patterns = [protectedPart.source, ...[...replacements.keys()].map((template) => RegExp.escape(template))];
  const tokens = new RegExp(patterns.join('|'), 'gi');
  let result = '';
  let offset = 0;
  for (const match of content.matchAll(tokens)) {
    result += replaceDirectUrl(content.slice(offset, match.index), url, archive)
      + (replacements.get(match[0]) ?? match[0]);
    offset = match.index + match[0].length;
  }
  return result + replaceDirectUrl(content.slice(offset), url, archive);
}

export function filterArchivePagePlans(plans: PagePlan[], decisions: ArchiveEntry[]): PagePlan[] {
  const eligible = decisions.flatMap(({ url, pages, decision }) => {
    const { status, target, reason } = decision;
    const words = reason.match(/^Useful archived text \((\d+) words\); title: /);
    return status === 'archive' && target && words && Number(words[1]) >= MIN_ARCHIVED_WORDS
      ? [{ url, pages, target }] : [];
  });
  return plans.flatMap((plan) => {
    const { title, before } = plan;
    const after = eligible.filter(({ pages }) => pages.includes(title))
      .reduce((content, { url, target }) => replaceWithArchive(content, title, url, target), before);
    return before === after ? [] : [{ ...plan, after }];
  });
}
