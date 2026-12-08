import { addRunMarker, currentRun, isWikiHost } from './identity';
import { registerWindow } from './windows';

const summaryFields = new Map([
  ['edit', 'summary'], ['rollback', 'summary'], ['discussiontoolsedit', 'summary'],
  ['wbsetclaimvalue', 'summary'], ['wbsetclaim', 'summary'], ['wbsetreference', 'summary'],
  ['move', 'reason'], ['protect', 'reason'], ['delete', 'reason'],
]);

const WINDOW_MS = 60_000;
export const WIKI_WRITE_TIMEOUT_MS = 30_000;
export default async function trackWrite(
  apiUrl: string,
  path: string,
  method: string | undefined,
  data: unknown,
  username: () => Promise<string>,
  register = registerWindow,
) {
  const run = currentRun();
  const { RUN_HISTORY_TOOL_NAME: tool, RUN_HISTORY_TABLE: table } = process.env;
  if (!run || method?.toUpperCase() !== 'POST' || !(data instanceof URLSearchParams)) return undefined;
  const url = new URL(apiUrl + path);
  const action = data.get('action') ?? url.searchParams.get('action');
  const field = summaryFields.get(action ?? '');
  if (!field) return undefined;
  const stamped = new URLSearchParams(data);
  stamped.set(field, addRunMarker(stamped.get(field) ?? '', run.id, tool));
  if (!table) {
    if (tool) throw new Error('Missing RUN_HISTORY_TABLE');
    return stamped;
  }
  if (url.protocol !== 'https:' || !isWikiHost(url.hostname)) {
    throw new Error('Run history only supports HTTPS Wikimedia wikis');
  }

  const actor = await username();
  const minute = Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
  const key = JSON.stringify([url.hostname, actor, minute]);
  let pending = run.pendingWindows.get(key);
  if (!pending) {
    pending = register(table, {
      runId: run.id, wiki: url.hostname, actor, minute,
    }).catch((error) => {
      run.pendingWindows.delete(key);
      throw error;
    });
    run.pendingWindows.set(key, pending);
  }
  await pending;
  return stamped;
}
