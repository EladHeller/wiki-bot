import { randomUUID } from 'node:crypto';
import { logger } from '../utilities/logger';
import {
  historyBatchSize, indexRun, loadRunBot, storeActions, storeInvocation, updateIndexStats, type RunWriteOptions,
} from './store';
import type { ActionReference, PublicAction } from './wiki';
import {
  actionIdentity, summarize, uniqueActions, type Invocation,
} from './stats';

type PendingAction = ActionReference | (() => Promise<ActionReference[]>);

export default function createRunWriter(runId: string, table: string, options: RunWriteOptions) {
  const seen = new Map<string, ActionReference>();
  const invocation: Invocation = { id: randomUUID(), startedAt: new Date().toISOString(), status: 'running' };
  const revisionSizes = new Map<string, number>();
  let pending: PendingAction[] = [];
  let writing = Promise.resolve();
  let indexed = false;
  let failures = 0;
  let totalFailures = 0;
  let lastError: unknown;
  let apiRequests = 0;
  let failedWrites = 0;
  let noChanges = 0;
  let capture: ((actions: ActionReference[], signal?: AbortSignal) => Promise<PublicAction[]>) | undefined;

  function recordFailure(error: unknown) {
    failures += 1;
    totalFailures += 1;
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

    const newActions = uniqueActions(actions).filter((action) => !seen.has(actionIdentity(action)));
    let captured: PublicAction[] = [];
    if (newActions.length && capture) {
      try {
        const timeout = AbortSignal.timeout(3_000);
        const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
        captured = await capture(newActions, signal);
      } catch {
        captured = [];
      }
    }
    await storeActions(runId, newActions, table, options, captured);
    uniqueActions([...newActions, ...captured]).forEach((action) => seen.set(actionIdentity(action), action));
    if (!indexed && seen.size) {
      invocation.ownsIndex = await indexRun({
        id: runId,
        startedAt: invocation.startedAt,
        botName: options.botName,
        botId: options.botId,
        executionId: options.executionId,
      }, table, options.signal);
      indexed = true;
      if (!invocation.ownsIndex) {
        const previous = await loadRunBot(runId, table);
        if (previous.startedAt) {
          await updateIndexStats(runId, table, previous.startedAt, previous.botId, undefined, options.signal);
        }
      }
      await storeInvocation(runId, invocation, table, options.signal);
    }
  }

  function enqueue() {
    const batch = pending;
    pending = [];
    writing = writing.then(() => writeBatch(batch)).catch(recordFailure);
  }

  function add(action: PendingAction, lookup: NonNullable<typeof capture>) {
    capture = lookup;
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

  async function finish(failed: boolean) {
    await flush();
    const final: Invocation = {
      ...invocation,
      finishedAt: new Date().toISOString(),
      status: failed ? 'failed' : 'completed',
      stats: summarize([...seen.values()]),
      apiRequests,
      failedWrites,
      noChanges,
      historyFailures: totalFailures,
    };
    try {
      await storeInvocation(runId, final, table, options.signal);
      if (invocation.ownsIndex && !totalFailures) {
        await updateIndexStats(runId, table, invocation.startedAt, options.botId, final.stats, options.signal);
      }
    } catch (error) {
      logger.logWarning(`Run history ${runId}: could not save invocation summary (${error})`);
    }
  }

  function rememberSize(wiki: string, id: number, size: number) {
    revisionSizes.set(`${wiki}#${id}`, size);
  }

  const getSize = (wiki: string, id: number) => revisionSizes.get(`${wiki}#${id}`);
  const requested = () => { apiRequests += 1; };
  const writeFailed = () => { failedWrites += 1; };
  const unchanged = () => { noChanges += 1; };

  return {
    add, flush, finish, rememberSize, getSize, requested, writeFailed, unchanged,
  };
}
