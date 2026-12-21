import { currentRun, isWikiHost } from './identity';

type RevisionSize = { revid?: number; size?: number; texthidden?: boolean };
type ReadResult = { query?: { pages?: Record<string, { revisions?: RevisionSize[] }> } };

export default function trackRead(apiUrl: string, path: string, method?: string) {
  const writer = currentRun()?.writer;
  if (!writer || (method && method.toUpperCase() !== 'GET')) return undefined;
  const { hostname, protocol, searchParams } = new URL(apiUrl + path);
  if (protocol !== 'https:' || !isWikiHost(hostname)) return undefined;
  const props = searchParams.get('rvprop')?.split('|') ?? [];
  if (searchParams.get('action') !== 'query' || !props.includes('content')) return undefined;
  const sizePath = props.includes('size') ? path : path.replace(/([?&]rvprop=)([^&]*)/, '$1$2%7Csize');
  function record(result: ReadResult) {
    Object.values(result.query?.pages ?? {}).forEach(({ revisions }) => {
      revisions?.forEach(({ revid, size, texthidden }) => {
        if (revid && typeof size === 'number' && !texthidden) writer?.rememberSize(hostname, revid, size);
      });
    });
  }
  return { path: sizePath, record };
}
