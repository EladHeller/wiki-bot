import { logger } from '../utilities/logger';
import {
  historyBatchSize, indexRun, storeActions, type RunWriteOptions,
} from './store';
import type { ActionReference } from './wiki';

type PendingAction = ActionReference | (() => Promise<ActionReference[]>);

export default function createRunWriter(runId: string, table: string, options: RunWriteOptions) {
  const seen = new Set<string>();
  const startedAt = new Date().toISOString();
  let pending: PendingAction[] = [];
  let writing = Promise.resolve();
  let indexed = false;
  let failures = 0;
  let lastError: unknown;

  function recordFailure(error: unknown) {
    failures += 1;
    lastError = error;
  }

  async function writeBatch(batch: PendingAction[]) {
    options.signal?.throwIfAborted();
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
    await storeActions(runId, newActions.map(([, action]) => action), table, options);
    newActions.forEach(([key]) => seen.add(key));
    if (!indexed && seen.size) {
      await indexRun({
        id: runId, startedAt, botName: options.botName, botId: options.botId, executionId: options.executionId,
      }, table, options.signal);
      indexed = true;
    }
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
    if (failures) {
      logger.logWarning(`Run history ${runId}: ${failures} lookup or write failures (${lastError})`);
      failures = 0;
    }
  }

  return { add, flush };
}
