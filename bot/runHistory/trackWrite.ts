import { addRunMarker, currentRun, isWikiHost } from './identity';
import { findRunActions } from './wiki';

const summaryFields = new Map([
  ['edit', 'summary'], ['rollback', 'summary'], ['discussiontoolsedit', 'summary'],
  ['wbsetclaimvalue', 'summary'], ['wbsetclaim', 'summary'], ['wbsetreference', 'summary'],
  ['move', 'reason'], ['protect', 'reason'], ['delete', 'reason'],
]);

type WriteResult = {
  edit?: { newrevid?: number; newtimestamp?: string; nochange?: unknown };
  rollback?: { revid?: number };
  discussiontoolsedit?: { newrevid?: number; nochange?: unknown; result?: string };
  pageinfo?: { lastrevid?: number };
  delete?: { logid?: number };
  move?: { logid?: number; talkfrom?: string };
  protect?: { logid?: number };
};

export default function trackWrite(
  apiUrl: string,
  path: string,
  method: string | undefined,
  data: unknown,
  username: (signal?: AbortSignal) => Promise<string>,
) {
  const run = currentRun();
  if (!run || method?.toUpperCase() !== 'POST' || !(data instanceof URLSearchParams)) return undefined;
  const { hostname: wiki, protocol, searchParams } = new URL(apiUrl + path);
  const action = data.get('action') ?? searchParams.get('action');
  const field = action && summaryFields.get(action);
  if (!action || !field) return undefined;

  const { id: runId, signal } = run;
  const writer = protocol === 'https:' && isWikiHost(wiki) ? run.writer : undefined;
  const configuredTool = process.env.RUN_HISTORY_TOOL_NAME;
  const tool = writer && /^[a-z0-9][a-z0-9-]{0,31}$/.test(configuredTool ?? '') ? configuredTool : undefined;
  const params = new URLSearchParams(data);
  params.set(field, addRunMarker(params.get(field) ?? '', runId, tool));
  const started = Date.now();

  function recordResult(result: WriteResult) {
    const discussion = result.discussiontoolsedit;
    if (!writer || result.edit?.nochange !== undefined
      || discussion?.nochange !== undefined || discussion?.result === 'Failure') return;
    const finished = Date.now();
    const kind = field === 'reason' ? 'log' : 'edit';
    const logType = action === 'move' || action === 'protect' || action === 'delete' ? action : undefined;
    const id = logType ? result[logType]?.logid : (
      result.edit?.newrevid ?? result.rollback?.revid ?? discussion?.newrevid
      ?? result.pageinfo?.lastrevid
    );
    if (id && !result.move?.talkfrom) {
      const timestamp = result.edit?.newtimestamp ?? new Date(finished).toISOString().replace(/\.\d+Z$/, 'Z');
      writer.add({
        wiki, kind, id, timestamp,
      });
    } else if (logType ? result[logType] : discussion) {
      writer.add(async () => findRunActions({
        wiki, kind, runId, actor: await username(signal), started, finished, logType, signal,
      }));
    }
  }

  return { params, recordResult };
}
