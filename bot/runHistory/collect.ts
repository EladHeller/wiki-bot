import { storeActions } from './store';
import { actionsInWindow, parseWindow } from './wiki';

// eslint-disable-next-line import/prefer-default-export
export async function main(event: { Records: { body: string }[] }) {
  const tableName = process.env.RUN_HISTORY_TABLE;
  if (!tableName) throw new Error('Missing RUN_HISTORY_TABLE');
  for (const record of event.Records) {
    const window = parseWindow(record.body);
    for (const kind of ['edit', 'log'] as const) {
      for await (const actions of actionsInWindow(window, kind)) {
        await storeActions(window.runId, actions, tableName);
      }
    }
  }
}
