import { findTemplates, getTemplateData } from '../../wiki/newTemplateParser';

export const REPAIR_REQUEST_HEADERS = new Headers({
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
  'accept-encoding': 'gzip, deflate, br, zstd',
  'accept-language': 'he-IL,he;q=0.9,en-US;q=0.8,en;q=0.7',
  'cache-control': 'no-cache',
  pragma: 'no-cache',
  priority: 'u=0, i',
  'sec-ch-ua': '"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"macOS"',
  'sec-fetch-dest': 'document',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-site': 'none',
  'sec-fetch-user': '?1',
  'upgrade-insecure-requests': '1',
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
});

export type Episode = { url: string; title: string };

export function sitePath(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (!['osimhistoria.com', 'www.osimhistoria.com'].includes(parsed.hostname)
      || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
      || parsed.port) return undefined;
    return decodeURIComponent(parsed.pathname).replace(/^\/+|\/+$/g, '');
  } catch {
    return undefined;
  }
}

export type WaybackKind = 'html' | 'audio';
export type WaybackCapture = { timestamp: string; original: string };

const CDX_FIELDS = 'timestamp,original,statuscode,mimetype';

export function waybackIndexUrl(url: string, kind: WaybackKind): string {
  const lookup = new URL('https://web.archive.org/cdx/search/cdx');
  lookup.searchParams.set('url', url);
  lookup.searchParams.set('matchType', 'exact');
  lookup.searchParams.set('output', 'json');
  lookup.searchParams.set('fl', CDX_FIELDS);
  lookup.searchParams.append('filter', 'statuscode:200');
  lookup.searchParams.append('filter', kind === 'audio' ? 'mimetype:audio/.*' : 'mimetype:text/html');
  lookup.searchParams.set('collapse', 'digest');
  lookup.searchParams.set('limit', '-5');
  return lookup.href;
}

export function selectWaybackCapture(rows: string[][], url: string, kind: WaybackKind): WaybackCapture | undefined {
  if (!Array.isArray(rows)) throw new Error('Unexpected CDX response');
  if (!rows.length) return undefined;
  const [header, ...captures] = rows;
  if (header.join(',') !== CDX_FIELDS) throw new Error('Unexpected CDX response fields');

  const requested = new URL(url);
  const requestedPath = sitePath(url);
  const matching = captures.filter(([timestamp, original, status, mime]) => {
    if (!/^\d{14}$/.test(timestamp) || status !== '200') return false;
    const validMime = kind === 'audio' ? /^audio\//.test(mime) : mime === 'text/html';
    if (!validMime) return false;
    const captured = new URL(original);
    const exact = captured.href === requested.href;
    return exact || (kind === 'html' && requestedPath !== undefined
      && sitePath(original) === requestedPath && captured.search === requested.search);
  }).sort((a, b) => b[0].localeCompare(a[0]));

  const [latest] = matching;
  return latest ? { timestamp: latest[0], original: latest[1] } : undefined;
}

export type WaybackRequester = (url: string) => Promise<Response>;

export class WaybackRateLimitError extends Error {}

export function createWaybackRequester(transport: WaybackRequester): WaybackRequester {
  let blocked: string | undefined;
  return async (url) => {
    if (blocked) throw new WaybackRateLimitError(blocked);
    const response = await transport(url);
    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after');
      const retryInfo = retryAfter ? `; Retry-After: ${retryAfter}` : '';
      blocked = `Wayback HTTP 429${retryInfo}; archive requests deferred for the rest of this run`;
      throw new WaybackRateLimitError(blocked);
    }
    return response;
  };
}

export function shouldInspectArchive(url: string, enabled: boolean): boolean {
  return enabled && (sitePath(url)?.split('/').length ?? 0) > 1;
}

export function isArchiveUrl(url: string, replayOnly = false): boolean {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)
      || parsed.username || parsed.password || parsed.port) return false;
    return parsed.hostname === 'web.archive.org' || (!replayOnly && parsed.hostname === 'archive.org');
  } catch {
    return false;
  }
}

export function hasWaybackLink(content: string, original?: string): boolean {
  return [...content.matchAll(/https?:\/\/[^\s<>{}[\]|]+/gi)].some(([url]) => {
    if (!isArchiveUrl(url, true)) return false;
    if (!original) return true;
    const archived = url.match(/\/web\/[^/]+\/(https?:\/\/.+)$/i)?.[1];
    const path = sitePath(original);
    return !!archived && path !== undefined && sitePath(archived) === path
      && new URL(archived).search === new URL(original).search;
  });
}

export function citationTitles(content: string, url: string, page: string): string[] {
  const name = 'קישור כללי';
  return findTemplates(content, name, page)
    .map((template) => getTemplateData(template, name, page).keyValueData ?? {})
    .filter((data) => data.כתובת === url && !!data.כותרת)
    .map((data) => data.כותרת);
}

export function readableTarget(url: string): string {
  return url.replace(/^[^?#]+/, (path) => path.replace(/%D[67]%[89AB][0-9A-F]/gi, decodeURIComponent));
}

export function episodeNumber(value: string): number | undefined {
  const found = value.match(/(?:^|[-_/])(?:oh[-_])?ep(?:isode)?[-_]?(\d+)(?!\d)/i)
    ?? value.match(/^(\d{1,3})(?:[-–_: ]|$)/)
    ?? value.match(/^(?:\[?עושים[- ]היסטוריה\]?|פרק)[\s-]*[-–:]?\s*(\d{1,3})(?:[-–_: .]|$)/);
  return found ? Number(found[1]) : undefined;
}

export function normalizeTitle(title: string): string {
  return title.normalize('NFKC').toLowerCase()
    .replace(/^\[[^\]]*\]\s*/, '')
    .replace(/\[[^\]]*\]\s*$/, '')
    .replace(/^(?:עושים היסטוריה\s*[-–:]?\s*)?(?:פרק\s*)?\d{1,3}\s*[-–:._]\s*/, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

export function matchEpisode(oldPath: string, titles: string[], episodes: Episode[]): Episode[] {
  const [show, ...parts] = oldPath.split('/');
  const slug = parts.join('/');
  const normalizedTitles = new Set(titles.map(normalizeTitle).filter((t) => t.length >= 8));
  const oldNumber = show === 'osimhistoria' ? episodeNumber(slug) : undefined;
  const matching = episodes.filter((episode) => {
    const newPath = sitePath(episode.url);
    if (!newPath?.startsWith('podcast/')) return false;
    const newSlug = newPath.slice('podcast/'.length);
    const titleNumber = episodeNumber(episode.title);
    const hasExplicitNumber = /^(?:\[?עושים היסטוריה\]?|פרק)\s*[-–:]?\s*\d/i.test(episode.title)
      || (titleNumber !== undefined && episodeNumber(newSlug) === titleNumber);
    const explicitNumber = hasExplicitNumber ? titleNumber : undefined;
    // A conflicting episode number rules out even an exact title.
    if (oldNumber !== undefined && explicitNumber !== undefined && oldNumber !== explicitNumber) return false;
    return slug.toLowerCase() === newSlug.toLowerCase()
      || normalizedTitles.has(normalizeTitle(episode.title))
      || (oldNumber !== undefined && oldNumber === explicitNumber);
  });
  return [...new Map(matching.map((episode) => [episode.url, episode])).values()];
}

// Extract meaningful article text, not navigation, recommendations, ads or the Wayback toolbar.
export function transcriptLength(document: Document): number {
  const blocks = [...document.querySelectorAll('article, .entry-content, .elementor-widget-theme-post-content, main')];
  return Math.max(0, ...blocks.map((block) => {
    const copy = block.cloneNode(true) as Element;
    copy.querySelectorAll('nav, header, footer, aside, script, style, form, #wm-ipp, .related, .podcast, .elementor-widget-heading')
      .forEach((node) => node.remove());
    const paragraphs = [...copy.querySelectorAll('p')].map((p) => String(p.textContent).trim())
      .filter((p) => p.length >= 80);
    const words = paragraphs.join(' ').match(/\p{L}+/gu)?.length ?? 0;
    return words;
  }));
}

export function replaceDirectUrl(content: string, url: string, target: string): string {
  // Never replace a URL within an existing Wayback URL, a comment or a literal code block.
  const protectedPart = /<!--[\s\S]*?-->|<(nowiki|pre|source|syntaxhighlight)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
  const pattern = new RegExp(String.raw`(?<![\w/:.%?-])${RegExp.escape(url)}(?![^\s\]\[{}<>|])`, 'g');
  let offset = 0;
  let result = '';
  for (const match of content.matchAll(protectedPart)) {
    result += content.slice(offset, match.index).replace(pattern, () => target) + match[0];
    offset = match.index + match[0].length;
  }
  return result + content.slice(offset).replace(pattern, () => target);
}
