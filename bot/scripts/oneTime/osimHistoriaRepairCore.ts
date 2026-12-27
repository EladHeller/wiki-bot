export const REPAIR_REQUEST_HEADERS = new Headers({
  'User-Agent': 'Sapper-bot (Hebrew Wikipedia link repair; https://he.wikipedia.org/wiki/User:Sapper-bot)',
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

export function hasWaybackLink(content: string): boolean {
  return [...content.matchAll(/https?:\/\/[^\s<>{}[\]|]+/gi)]
    .some(([url]) => isArchiveUrl(url, true));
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
