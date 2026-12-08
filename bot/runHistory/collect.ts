import { storeActions } from './store';
import {
  checkpointWindow, completeWindow, readyWindows, WindowProgress,
} from './windows';
import type { HistoryWindow } from './windows';
import { readWindowPage } from './wiki';

async function collectWindow(
  table: string,
  action: string,
  window: HistoryWindow,
  initialProgress: WindowProgress,
  deadline: number,
) {
  let progress = initialProgress;
  while (Date.now() < deadline) {
    const { kind, continuation } = progress;
    const { actions, next } = await readWindowPage(window, kind, continuation);
    await storeActions(window.runId, actions, table);
    if (!next && kind === 'log') {
      await completeWindow(table, action);
      return;
    }
    progress = next ? { kind, continuation: next } : { kind: 'log' };
    await checkpointWindow(table, action, progress);
  }
}

// eslint-disable-next-line import/prefer-default-export
export async function main() {
  const table = process.env.RUN_HISTORY_TABLE;
  if (!table) throw new Error('Missing RUN_HISTORY_TABLE');
  const now = Date.now();
  const deadline = now + 30_000;
  const failures: unknown[] = [];
  for (const { action, window, progress } of await readyWindows(table, now)) {
    if (Date.now() >= deadline) break;
    try {
      await collectWindow(table, action, window, progress, deadline);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Failed to collect run history');
}
