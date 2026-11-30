import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';
import { getPublicSuffix } from 'tough-cookie';

export const JUDI_PAGE = 'Wikipedia:Long-term abuse/Judi';

function normalizeHostname(value: string): string {
  if (!/^[\p{L}\p{N}\p{M}.-]+$/u.test(value)) return '';
  const hostname = domainToASCII(value.replace(/\.$/, ''));
  const labels = hostname.split('.');
  if (labels.length < 2 || hostname.length > 253 || isIP(hostname)) return '';
  return labels.every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))
    ? hostname : '';
}

function readDomains(wikitext: string): string[] {
  return [...wikitext.matchAll(/^[:*]+[ \t]+([^\s]+)[ \t]*$/gm)]
    .map(([, entry]) => normalizeHostname(entry))
    .filter((hostname) => hostname && getPublicSuffix(hostname, { ignoreError: true }));
}

export async function loadJudiDomains(readPage: (title: string) => Promise<string>): Promise<Set<string>> {
  const main = (await readPage(JUDI_PAGE)).replace(/<!--[^]*?-->/g, '');
  const pending = /^==\s*Domains to be usurped\s*==$/m.exec(main);
  const processed = /^==\s*Domains already usurped\s*==$/m.exec(main);
  if (!pending || !processed || pending.index >= processed.index) {
    throw new Error('JUDI domain sections were not found');
  }

  const processedSection = main.slice(processed.index + processed[0].length).split(/^==[^=]/m, 1)[0];
  const archives = new Set([...processedSection.matchAll(
    /\[\[(?:WP|Wikipedia):Long[-_]term[ _]abuse\/Judi\/(DomainArchive\d+)\s*(?:\||\]\])/gi,
  )].map(([, archive]) => archive));
  if (!archives.size) throw new Error('No JUDI domain archives found');

  const domains = new Set(readDomains(main.slice(pending.index, processed.index))
    .concat(readDomains(processedSection)));
  for (const archive of archives) {
    const entries = readDomains((await readPage(`${JUDI_PAGE}/${archive}`)).replace(/<!--[^]*?-->/g, ''));
    if (!entries.length) throw new Error(`No domains found in JUDI archive ${archive}`);
    entries.forEach((entry) => domains.add(entry));
  }
  return domains;
}

export function matchDomain(domainIndex: string, domains: Set<string>): string | undefined {
  const reversed = /^(?:https?:)?\/\/([\w.-]+)\.(?::\d+)?$/i.exec(domainIndex)?.[1];
  if (!reversed) return undefined;

  const labels = reversed.toLowerCase().split('.').reverse();
  while (labels.length >= 2) {
    const hostname = labels.join('.');
    if (domains.has(hostname)) return hostname;
    labels.shift();
  }
  return undefined;
}
