import { setTimeout } from 'node:timers/promises';
import { isWikiHost, summaryRunId, withoutRunMarker } from './identity';
import { uniqueActions } from './stats';

export type ActionReference = {
  wiki: string;
  kind: 'edit' | 'log';
  id: number;
  timestamp: string;
  pageId?: number;
  operation?: 'create' | 'protect' | 'unprotect' | 'delete' | 'move';
  oldSize?: number;
  sizeDiff?: number;
  estimated?: boolean;
};

export type PublicAction = ActionReference & {
  title: string;
  label: string;
  summary: string;
  size?: number;
  minor?: boolean;
  details?: string[];
};

type WikiEntry = {
  revid?: number;
  parentid?: number;
  pageid?: number;
  size?: number;
  sizediff?: number;
  new?: boolean;
  minor?: boolean;
  texthidden?: boolean;
  actionhidden?: boolean;
  params?: {
    target_title?: string;
    details?: { type?: string; level?: string; expiry?: string }[];
  };
  logid?: number;
  timestamp: string;
  title?: string;
  comment?: string;
  commenthidden?: boolean;
  type?: string;
  action?: string;
};

type WikiQuery = {
  query?: {
    pages?: { title: string; pageid?: number; revisions?: WikiEntry[] }[];
    usercontribs?: WikiEntry[];
    logevents?: WikiEntry[];
  };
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

function entryMetadata(kind: ActionReference['kind'], entry: WikiEntry): Partial<ActionReference> {
  if (entry.actionhidden || entry.texthidden) return {};
  const creation = entry.new || entry.parentid === 0 ? 'create' : undefined;
  const operation = kind === 'edit' ? creation : (['protect', 'unprotect', 'delete', 'move'] as const).find(
    (type) => type === entry.action
      || (type === 'protect' && entry.type === 'protect' && entry.action !== 'unprotect')
      || (type === 'move' && entry.action === 'move_redir'),
  );
  return {
    ...(entry.pageid && { pageId: entry.pageid }),
    ...(operation && { operation }),
    ...(typeof entry.sizediff === 'number' && { sizeDiff: entry.sizediff }),
  };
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
    [`${prefix}prop`]: kind === 'edit' ? 'ids|title|timestamp|comment|size|sizediff|flags' : 'ids|title|timestamp|comment|type',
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
      return matched.map((entry) => ({
        wiki,
        kind,
        id: entry.id,
        timestamp: entry.timestamp,
        ...entryMetadata(kind, entry),
      }));
    }
  }
  return [];
}

function actionDetails(entry: WikiEntry): string[] {
  const details: string[] = [];
  if (typeof entry.params?.target_title === 'string') details.push(`יעד: ${entry.params.target_title}`);
  if (Array.isArray(entry.params?.details)) {
    entry.params.details.forEach(({ type, level, expiry }) => {
      if (type && level) {
        details.push(`${type}: ${level}${expiry ? ` · תפוגה: ${expiry === 'infinity' ? 'ללא הגבלה' : expiry}` : ''}`);
      }
    });
  }
  return details;
}

const logLabels: Record<string, string> = {
  move: 'העברה',
  move_redir: 'העברה',
  protect: 'הגנה',
  unprotect: 'ביטול הגנה',
  delete: 'מחיקה',
  restore: 'שחזור',
  upload: 'העלאה',
};

async function publicActionsForGroup(group: ActionReference[], signal?: AbortSignal): Promise<PublicAction[]> {
  const { wiki, kind } = group[0];
  const ids = group.map(({ id }) => id).join('|');
  const result = kind === 'edit'
    ? await publicWikiQuery(wiki, { revids: ids, prop: 'revisions', rvprop: 'ids|comment|size|flags' }, signal)
    : await publicWikiQuery(wiki, {
      list: 'logevents', leids: ids, lelimit: 'max', leprop: 'ids|title|type|comment|details',
    }, signal);
  const entries = kind === 'edit'
    ? (result.query?.pages ?? []).flatMap(({ title, pageid, revisions }) => (
      (revisions ?? []).map((revision) => ({ ...revision, title, pageid }))
    ))
    : (result.query?.logevents ?? []);
  const byId = new Map(entries.map((entry) => [entryId(kind, entry), entry]));
  const missingParents = [...new Set(group.flatMap((action) => {
    const entry = byId.get(action.id);
    return kind === 'edit' && entry?.title && entry.comment !== undefined && !entry.commenthidden
      && !entry.actionhidden && !entry.texthidden && entry.parentid && action.oldSize === undefined
      && !byId.has(entry.parentid) && (action.sizeDiff === undefined || action.estimated)
      ? [entry.parentid] : [];
  }))];
  if (missingParents.length) {
    const parents = await publicWikiQuery(wiki, {
      revids: missingParents.join('|'), prop: 'revisions', rvprop: 'ids|size',
    }, signal);
    parents.query?.pages?.forEach(({ revisions }) => revisions?.forEach((revision) => {
      byId.set(revision.revid, revision);
    }));
  }
  return group.flatMap((action): PublicAction[] => {
    const entry = byId.get(action.id);
    if (!entry?.title || entry.comment === undefined || entry.commenthidden || entry.actionhidden) return [];
    const metadata = entryMetadata(kind, entry);
    const creation = kind === 'edit' && (entry.parentid === 0 || action.operation === 'create');
    const editLabel = creation ? 'יצירה' : 'עריכה';
    const label = kind === 'edit' ? editLabel
      : logLabels[entry.action ?? ''] ?? logLabels[entry.type ?? ''] ?? 'פעולת יומן';
    const parent = byId.get(entry.parentid);
    const previousSize = creation ? 0 : action.oldSize ?? (parent?.texthidden ? undefined : parent?.size);
    const size = entry.texthidden ? undefined : entry.size;
    const exactSizeDiff = size !== undefined && previousSize !== undefined ? size - previousSize : undefined;
    const sizeDiff = entry.texthidden ? undefined : exactSizeDiff ?? action.sizeDiff;
    const oldSize = previousSize
      ?? (size !== undefined && sizeDiff !== undefined && !action.estimated ? size - sizeDiff : undefined);
    return [{
      ...action,
      ...metadata,
      title: entry.title,
      label,
      summary: withoutRunMarker(entry.comment),
      size,
      oldSize: entry.texthidden ? undefined : oldSize,
      sizeDiff,
      estimated: Boolean(sizeDiff !== undefined && exactSizeDiff === undefined && action.estimated),
      minor: entry.minor,
      details: kind === 'log' ? actionDetails(entry) : undefined,
    }];
  });
}

export async function visibleActions(actions: ActionReference[], signal?: AbortSignal): Promise<PublicAction[]> {
  const grouped = Map.groupBy(uniqueActions(actions), ({ wiki, kind }) => `${wiki}/${kind}`);
  const results = await Promise.all(Array.from(grouped.values(), (group) => publicActionsForGroup(group, signal)));
  return results.flat().sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}
