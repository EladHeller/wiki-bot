import { addRunMarker, currentRun, isWikiHost } from './identity';
import { findRunActions, visibleActions, type ActionReference } from './wiki';

const summaryFields = new Map([
  ['edit', 'summary'], ['rollback', 'summary'], ['discussiontoolsedit', 'summary'],
  ['wbsetclaimvalue', 'summary'], ['wbsetclaim', 'summary'], ['wbsetreference', 'summary'],
  ['move', 'reason'], ['protect', 'reason'], ['delete', 'reason'],
]);

type WriteResult = {
  edit?: {
    newrevid?: number; oldrevid?: number; pageid?: number; new?: unknown; newtimestamp?: string; nochange?: unknown;
    result?: string;
  };
  rollback?: { revid?: number };
  discussiontoolsedit?: { newrevid?: number; nochange?: unknown; result?: string };
  pageinfo?: { lastrevid?: number };
  delete?: { logid?: number; title?: string };
  move?: { logid?: number; from?: string; talkfrom?: string };
  protect?: { logid?: number; title?: string };
};

export default function trackWrite(
  apiUrl: string,
  path: string,
  method: string | undefined,
  data: unknown,
  username: (signal?: AbortSignal) => Promise<string>,
) {
  const run = currentRun();
  if (!run?.writer || method?.toUpperCase() !== 'POST' || !(data instanceof URLSearchParams)) return undefined;
  const { hostname: wiki, protocol, searchParams } = new URL(apiUrl + path);
  if (protocol !== 'https:' || !isWikiHost(wiki)) return undefined;
  const action = data.get('action') ?? searchParams.get('action');
  const field = action && summaryFields.get(action);
  if (!action || !field) return undefined;

  const { id: runId, signal, writer } = run;
  const tool = process.env.RUN_HISTORY_TOOL_NAME ?? '';
  const linked = /^[a-z0-9][a-z0-9-]{0,31}$/.test(tool);
  const summary = data.get(field) ?? '';
  const params = linked ? new URLSearchParams(data) : data;
  if (linked) params.set(field, addRunMarker(summary, runId, tool, wiki));
  const started = Date.now();

  function recordResult(result: WriteResult) {
    const discussion = result.discussiontoolsedit;
    if (result.edit?.nochange !== undefined || discussion?.nochange !== undefined) {
      writer.unchanged();
      return;
    }
    if (discussion?.result === 'Failure' || result.edit?.result === 'Failure') {
      writer.writeFailed();
      return;
    }
    const finished = Date.now();
    const kind = field === 'reason' ? 'log' : 'edit';
    const logType = action === 'move' || action === 'protect' || action === 'delete' ? action : undefined;
    const id = logType ? result[logType]?.logid : (
      result.edit?.newrevid ?? result.rollback?.revid ?? discussion?.newrevid
      ?? result.pageinfo?.lastrevid
    );
    const creation = result.edit?.new === true || result.edit?.new === '' || result.edit?.oldrevid === 0;
    const protection = params.get('protections')?.split('|');
    const unprotect = protection?.length && protection.every((item) => /=$|=all$/.test(item));
    const operation = logType === 'protect' && unprotect ? 'unprotect' : logType;
    const oldRevisionSize = result.edit?.oldrevid ? writer.getSize(wiki, result.edit.oldrevid) : undefined;
    const oldSize = creation ? 0 : oldRevisionSize;
    const text = params.get('text');
    const fullEdit = !params.has('section') && !searchParams.has('section')
      && !params.has('appendtext') && !params.has('prependtext') && !params.has('undo')
      && !searchParams.has('appendtext') && !searchParams.has('prependtext') && !searchParams.has('undo');
    const sizeDiff = oldSize !== undefined && text !== null && fullEdit
      ? Buffer.byteLength(text, 'utf8') - oldSize : undefined;
    const details: Partial<ActionReference> = {
      ...(creation && { operation: 'create' }),
      ...(operation && { operation }),
      ...(result.edit?.pageid && { pageId: result.edit.pageid }),
      ...(oldSize !== undefined && { oldSize }),
      ...(sizeDiff !== undefined && { sizeDiff, estimated: true }),
    };
    if (id) {
      const timestamp = result.edit?.newtimestamp ?? new Date(finished).toISOString().replace(/\.\d+Z$/, 'Z');
      writer.add({
        wiki, kind, id, timestamp, ...details,
      }, visibleActions);
    }
    if ((id && !result.move?.talkfrom) || !(logType ? result[logType] : discussion)) return;

    const title = result.move?.from ?? result.protect?.title ?? result.delete?.title
      ?? params.get('from') ?? params.get('title') ?? params.get('page');
    const titles = [title, result.move?.talkfrom].filter((page): page is string => Boolean(page));
    if (!linked && !titles.length) return;
    const match = linked ? { runId } : { summary, titles };
    writer.add(async () => (await findRunActions({
      wiki, kind, actor: await username(signal), started, finished, logType, signal, match,
    })).map((entry) => ({ ...(operation && { operation }), ...entry })), visibleActions);
  }

  return { params, recordResult };
}
