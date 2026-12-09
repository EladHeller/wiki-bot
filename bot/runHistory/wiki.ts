import { setTimeout } from 'node:timers/promises';
import { isWikiHost, summaryRunId } from './identity';

export type ActionReference = {
  wiki: string;
  kind: 'edit' | 'log';
  id: number;
  timestamp: string;
};

export type PublicAction = ActionReference & {
  title: string;
  label: string;
};

type WikiEntry = {
  revid?: number;
  logid?: number;
  timestamp: string;
  title?: string;
  comment?: string;
  commenthidden?: boolean;
  type?: string;
  action?: string;
};

type WikiQuery = {
  query?: { pages?: { title: string; revisions?: WikiEntry[] }[]; usercontribs?: WikiEntry[]; logevents?: WikiEntry[] };
  continue?: Record<string, string>;
  error?: { code: string };
};

export async function publicWikiQuery(
  wiki: string,
  params: Record<string, string>,
  signal?: AbortSignal,
): Promise<WikiQuery> {
  if (!isWikiHost(wiki)) throw new Error('Unsupported Wikimedia wiki');
  const search = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', maxlag: '5', ...params,
  });
  const timeout = AbortSignal.timeout(12_000);
  const response = await fetch(`https://${wiki}/w/api.php?${search}`, {
    headers: { 'User-Agent': 'Sapper-bot run history (https://github.com/EladHeller/wiki-bot)' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`MediaWiki returned HTTP ${response.status}`);
  const result = await response.json() as WikiQuery;
  if (result.error) throw new Error(`MediaWiki returned ${result.error.code}`);
  return result;
}

type ActionMatch = { runId: string } | { summary: string; titles: string[] };

function entryId(kind: ActionReference['kind'], entry: WikiEntry) {
  return kind === 'log' ? entry.logid : entry.revid;
}

function matchingEntries<T extends WikiEntry>(entries: T[], match: ActionMatch) {
  if ('runId' in match) return entries.filter((entry) => summaryRunId(entry.comment) === match.runId);
  const matching = entries.filter((entry) => entry.comment === match.summary);
  const byTitle = Map.groupBy(matching, (entry) => entry.title);
  return match.titles.flatMap((title) => {
    const candidates = byTitle.get(title.replaceAll('_', ' ').trim()) ?? [];
    return candidates.length === 1 ? candidates : [];
  });
}

export async function findRunActions(lookup: {
  wiki: string;
  kind: ActionReference['kind'];
  match: ActionMatch;
  actor: string;
  started: number;
  finished: number;
  logType?: string;
  signal?: AbortSignal;
}): Promise<ActionReference[]> {
  const {
    wiki, actor, started, finished, match, kind, logType, signal,
  } = lookup;
  const list = kind === 'edit' ? 'usercontribs' : 'logevents';
  const prefix = kind === 'edit' ? 'uc' : 'le';
  const params = {
    list,
    [`${prefix}user`]: actor,
    [`${prefix}dir`]: 'newer',
    [`${prefix}start`]: new Date(started - 5_000).toISOString(),
    [`${prefix}end`]: new Date(finished + 5_000).toISOString(),
    [`${prefix}limit`]: '100',
    [`${prefix}prop`]: 'ids|title|timestamp|comment',
    ...(logType && { letype: logType }),
  };
  for (const delay of [0, 1_000]) {
    const entries: (WikiEntry & { id: number })[] = [];
    if (delay) await setTimeout(delay, undefined, { signal });
    let continuation: Record<string, string> | undefined;
    do {
      const result = await publicWikiQuery(wiki, { ...params, ...continuation }, signal);
      entries.push(...(result.query?.[list] ?? []).flatMap((entry) => {
        const id = entryId(kind, entry);
        return id ? [{ ...entry, id }] : [];
      }));
      continuation = result.continue;
    } while (continuation);
    const matched = matchingEntries(entries, match);
    if (matched.length) {
      return matched.map(({ id, timestamp }) => ({
        wiki, kind, id, timestamp,
      }));
    }
  }
  return [];
}

const logLabels: Record<string, string> = {
  move: 'העברה', protect: 'הגנה', unprotect: 'ביטול הגנה', delete: 'מחיקה', restore: 'שחזור', upload: 'העלאה',
};

async function publicActionsForGroup(group: ActionReference[]): Promise<PublicAction[]> {
  const { wiki, kind } = group[0];
  const ids = group.map(({ id }) => id).join('|');
  const result = kind === 'edit'
    ? await publicWikiQuery(wiki, { revids: ids, prop: 'revisions', rvprop: 'ids|comment' })
    : await publicWikiQuery(wiki, {
      list: 'logevents', leids: ids, lelimit: 'max', leprop: 'ids|title|type|comment',
    });
  const entries = kind === 'edit'
    ? (result.query?.pages ?? []).flatMap(({ title, revisions }) => (
      (revisions ?? []).map((revision) => ({ ...revision, title }))
    ))
    : (result.query?.logevents ?? []);
  const byId = new Map(entries.map((entry) => [entryId(kind, entry), entry]));
  return group.flatMap((action): PublicAction[] => {
    const entry = byId.get(action.id);
    if (!entry?.title || entry.comment === undefined || entry.commenthidden) return [];
    const label = kind === 'edit' ? 'עריכה' : logLabels[entry.action ?? ''] ?? logLabels[entry.type ?? ''] ?? 'פעולת יומן';
    return [{ ...action, title: entry.title, label }];
  });
}

export async function visibleActions(actions: ActionReference[]): Promise<PublicAction[]> {
  const grouped = Map.groupBy(actions, ({ wiki, kind }) => `${wiki}/${kind}`);
  const results = await Promise.all(Array.from(grouped.values(), publicActionsForGroup));
  return results.flat().sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}
