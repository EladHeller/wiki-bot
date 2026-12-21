import type { ActionReference } from './wiki';

export type RunStats = {
  edits: number;
  creations: number;
  protections: number;
  unprotections: number;
  deletions: number;
  moves: number;
  otherLogs: number;
  pages: number;
  editsWithPage: number;
  bytesAdded: number;
  bytesRemoved: number;
  editsWithSize: number;
  estimatedSizes: number;
};

export type Invocation = {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'completed' | 'failed';
  stats?: RunStats;
  ownsIndex?: boolean;
  historyFailures?: number;
  apiRequests?: number;
  failedWrites?: number;
  noChanges?: number;
};

export function actionIdentity({ wiki, kind, id }: ActionReference) {
  return `${wiki}#${kind}#${id}`;
}

export function uniqueActions(actions: ActionReference[]) {
  const unique = new Map<string, ActionReference>();
  actions.forEach((action) => {
    const key = actionIdentity(action);
    const previous = unique.get(key);
    if (!previous) unique.set(key, action);
    else {
      const { sizeDiff, estimated, ...rest } = action;
      const merged = { ...previous, ...rest };
      if (sizeDiff !== undefined && (previous.sizeDiff === undefined || !estimated || previous.estimated)) {
        merged.sizeDiff = sizeDiff;
        merged.estimated = estimated;
      }
      unique.set(key, merged);
    }
  });
  return [...unique.values()];
}

export function summarize(actions: ActionReference[]): RunStats {
  const pages = new Set<string>();
  const stats: RunStats = {
    edits: 0,
    creations: 0,
    protections: 0,
    unprotections: 0,
    deletions: 0,
    moves: 0,
    otherLogs: 0,
    pages: 0,
    editsWithPage: 0,
    bytesAdded: 0,
    bytesRemoved: 0,
    editsWithSize: 0,
    estimatedSizes: 0,
  };
  uniqueActions(actions).forEach((action) => {
    if (action.kind === 'edit') {
      stats.edits += 1;
      if (action.operation === 'create') stats.creations += 1;
      if (action.pageId) {
        pages.add(`${action.wiki}#${action.pageId}`);
        stats.editsWithPage += 1;
      }
      if (action.sizeDiff !== undefined) {
        stats.editsWithSize += 1;
        if (action.estimated) stats.estimatedSizes += 1;
        stats.bytesAdded += Math.max(0, action.sizeDiff);
        stats.bytesRemoved += Math.max(0, -action.sizeDiff);
      }
    } else {
      switch (action.operation) {
      case 'protect': stats.protections += 1; break;
      case 'unprotect': stats.unprotections += 1; break;
      case 'delete': stats.deletions += 1; break;
      case 'move': stats.moves += 1; break;
      default: stats.otherLogs += 1;
      }
    }
  });
  stats.pages = pages.size;
  return stats;
}
