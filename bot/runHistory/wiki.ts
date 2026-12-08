import { isRunId, isWikiHost, summaryRunId } from './identity';
import type { HistoryWindow } from './trackWrite';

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
  type?: string;
  action?: string;
};

type WikiQuery = {
  query?: { pages?: { title: string; revisions?: WikiEntry[] }[]; usercontribs?: WikiEntry[]; logevents?: WikiEntry[] };
  continue?: Record<string, string>;
  error?: { code: string };
};

export async function publicWikiQuery(wiki: string, params: Record<string, string>): Promise<WikiQuery> {
  if (!isWikiHost(wiki)) throw new Error('Unsupported Wikimedia wiki');
  const search = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', maxlag: '5', ...params,
  });
  const response = await fetch(`https://${wiki}/w/api.php?${search}`, {
    headers: { 'User-Agent': 'Sapper-bot run history (https://github.com/EladHeller/wiki-bot)' },
    signal: AbortSignal.timeout(12_000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`MediaWiki returned HTTP ${response.status}`);
  const result = await response.json() as WikiQuery;
  if (result.error) throw new Error(`MediaWiki returned ${result.error.code}`);
  return result;
}

export function parseWindow(body: string): HistoryWindow {
  const value = JSON.parse(body) as HistoryWindow;
  if (!isRunId(value.runId) || !isWikiHost(value.wiki)
    || !value.actor || !Number.isSafeInteger(value.minute) || value.minute % 60_000 !== 0) {
    throw new Error('Invalid run history window');
  }
  return value;
}

export async function* actionsInWindow(window: HistoryWindow, kind: ActionReference['kind']) {
  const {
    wiki, actor, minute, runId,
  } = window;
  const start = new Date(minute - 5_000).toISOString();
  const end = new Date(minute + 120_000).toISOString();
  const list = kind === 'edit' ? 'usercontribs' : 'logevents';
  const prefix = kind === 'edit' ? 'uc' : 'le';
  const params = {
    list,
    [`${prefix}user`]: actor,
    [`${prefix}dir`]: 'newer',
    [`${prefix}start`]: start,
    [`${prefix}end`]: end,
    [`${prefix}limit`]: 'max',
    [`${prefix}prop`]: 'ids|timestamp|comment',
  };
  let continuation: WikiQuery['continue'] = {};
  while (continuation) {
    const result = await publicWikiQuery(wiki, { ...params, ...continuation });
    yield (result.query?.[list] ?? []).flatMap((entry): ActionReference[] => {
      const id = entry.revid ?? entry.logid;
      return id && summaryRunId(entry.comment) === runId ? [{
        wiki, kind, id, timestamp: entry.timestamp,
      }] : [];
    });
    continuation = result.continue;
  }
}

const logLabels: Record<string, string> = {
  move: 'העברה', protect: 'הגנה', unprotect: 'ביטול הגנה', delete: 'מחיקה', restore: 'שחזור', upload: 'העלאה',
};

async function publicActionsForGroup(group: ActionReference[], runId: string): Promise<PublicAction[]> {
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
  const byId = new Map(entries.map((entry) => [entry.revid ?? entry.logid, entry]));
  return group.flatMap((action): PublicAction[] => {
    const entry = byId.get(action.id);
    if (!entry?.title || summaryRunId(entry.comment) !== runId) return [];
    const label = kind === 'edit' ? 'עריכה' : logLabels[entry.action ?? ''] ?? logLabels[entry.type ?? ''] ?? 'פעולת יומן';
    return [{ ...action, title: entry.title, label }];
  });
}

export async function visibleActions(actions: ActionReference[], runId: string): Promise<PublicAction[]> {
  const grouped = Map.groupBy(actions, ({ wiki, kind }) => `${wiki}/${kind}`);
  const results = await Promise.all(Array.from(grouped.values(), (group) => publicActionsForGroup(group, runId)));
  return results.flat().sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}
