import { logger } from '../utilities/logger';
import { historyBatchSize, storeActions } from './store';
import type { ActionReference } from './wiki';

type PendingAction = ActionReference | (() => Promise<ActionReference[]>);

export default function createRunWriter(runId: string, table: string, signal?: AbortSignal) {
  const seen = new Set<string>();
  let pending: PendingAction[] = [];
  let writing = Promise.resolve();
  let failures = 0;
  let lastError: unknown;

  function recordFailure(error: unknown) {
    failures += 1;
    lastError = error;
  }

  async function writeBatch(batch: PendingAction[]) {
    signal?.throwIfAborted();
    const actions: ActionReference[] = [];
    for (const entry of batch) {
      try {
        if (typeof entry === 'function') actions.push(...await entry());
        else actions.push(entry);
      } catch (error) {
        recordFailure(error);
      }
    }

    const unique = new Map(actions.map((action) => [`${action.wiki}#${action.kind}#${action.id}`, action]));
    const newActions = [...unique].filter(([key]) => !seen.has(key));
    await storeActions(runId, newActions.map(([, action]) => action), table, signal);
    newActions.forEach(([key]) => seen.add(key));
  }

  function enqueue() {
    const batch = pending;
    pending = [];
    writing = writing.then(() => writeBatch(batch)).catch(recordFailure);
  }

  function add(action: PendingAction) {
    pending.push(action);
    if (pending.length === historyBatchSize) enqueue();
  }

  async function flush() {
    if (pending.length) enqueue();
    await writing;
    if (failures) logger.logWarning(`Run history ${runId}: ${failures} lookup or write failures (${lastError})`);
  }

  return { add, flush };
}
