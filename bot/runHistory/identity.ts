import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import isBotId from './botId';
import createRunWriter from './writer';

const runIdPart = '[a-zA-Z0-9][a-zA-Z0-9-]{0,63}';
const toolNamePart = '[a-z0-9][a-z0-9-]{0,31}';
const runIdPattern = new RegExp(`^${runIdPart}$`);
const toolNamePattern = new RegExp(`^${toolNamePart}$`);
const projects = 'wikipedia|wiktionary|wikisource|wikibooks|wikinews|wikivoyage|wikiquote|wikiversity|wikimedia';
const wikiHostPattern = new RegExp(`^(?:[a-z0-9-]+\\.(?:${projects})|www\\.wikidata)\\.org$`);
const hebrewMarkerLabel = 'פרטי הריצה';
const englishMarkerLabel = 'Run details';
const markerSeparator = ' · ';
const summaryLimit = 500;
const markerTarget = `\\[\\[:toolforge:${toolNamePart}/run/(${runIdPart})\\|`;
const markerSuffix = new RegExp(`(?:^|${markerSeparator})${markerTarget}(?:${hebrewMarkerLabel}|${englishMarkerLabel})\\]\\]$`);
const legacyMarker = new RegExp(
  `(?:${markerTarget}ריצה \\1\\]\\]|(?<!\\[)\\[ריצה (${runIdPart})\\](?!\\])) ?`,
);

type WikiRun = {
  id: string;
  executionId?: string;
  signal?: AbortSignal;
  deadlineMs: number;
  writer?: ReturnType<typeof createRunWriter>;
  markFailed: () => void;
};

const runs = new AsyncLocalStorage<WikiRun>();

export function isRunId(value: unknown): value is string {
  return typeof value === 'string' && runIdPattern.test(value);
}

export function isWikiHost(value: string): boolean {
  return wikiHostPattern.test(value);
}

export function runIdFromEvent(event: unknown): unknown {
  return (event as { runId?: unknown } | undefined)?.runId;
}

export function currentRun() {
  return runs.getStore();
}

export function markRunFailed() {
  currentRun()?.markFailed();
}

export async function withRun<T>(
  requestedId: unknown,
  callback: (runId: string) => T,
  {
    remainingMs, botName, botId: logicalBotId, executionId,
  }: { remainingMs?: number; botName?: string; botId?: string; executionId?: string } = {},
) {
  const existing = currentRun();
  if (requestedId === undefined && existing && logicalBotId === undefined) return callback(existing.id);
  const id = requestedId === undefined ? randomBytes(12).toString('hex') : requestedId;
  if (!isRunId(id)) throw new Error('runId must be 1–64 ASCII letters, digits or hyphens and start with a letter or digit');
  if (logicalBotId !== undefined && !isBotId(logicalBotId)) throw new Error('Invalid botId');
  if (executionId !== undefined && !isRunId(executionId)) throw new Error('Invalid executionId');
  const deadlineMs = Math.min(existing?.deadlineMs ?? Infinity, Date.now() + (remainingMs ?? Infinity));
  const table = process.env.RUN_HISTORY_TABLE;
  const signal = existing?.signal ?? (table && remainingMs !== undefined
    ? AbortSignal.timeout(Math.max(0, remainingMs - 1_000)) : undefined);
  const functionName = process.env.AWS_LAMBDA_FUNCTION_NAME?.toLowerCase();
  const botId = logicalBotId ?? (botName && isBotId(functionName) ? functionName : undefined);
  const writer = table ? createRunWriter(id, table, {
    signal, botName, botId, executionId,
  }) : undefined;
  let failed = false;
  return runs.run({
    id, signal, writer, executionId, deadlineMs, markFailed: () => { failed = true; },
  }, async () => {
    try {
      return await callback(id);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await writer?.finish(failed);
    }
  });
}

export function addRunMarker(summary: string, id: string, tool: string, wiki?: string): string {
  if (!toolNamePattern.test(tool)) throw new Error('Invalid RUN_HISTORY_TOOL_NAME');
  const label = wiki?.startsWith('he.') ? hebrewMarkerLabel : englishMarkerLabel;
  const stamp = `[[:toolforge:${tool}/run/${id}|${label}]]`;
  const section = /^\/\*.*?\*\/\s*/u.exec(summary)?.[0] ?? '';
  const available = summaryLimit - stamp.length - markerSeparator.length;
  const original = [...section].length <= available ? summary : summary.slice(section.length);
  const text = [...original].slice(0, available).join('');
  return text ? `${text}${markerSeparator}${stamp}` : stamp;
}

export function summaryRunId(summary: string | undefined): string | undefined {
  const marker = summary?.match(markerSuffix) ?? summary?.match(legacyMarker);
  return marker?.[1] ?? marker?.[2];
}

export function withoutRunMarker(summary: string): string {
  return summary.replace(markerSuffix.test(summary) ? markerSuffix : legacyMarker, '');
}
