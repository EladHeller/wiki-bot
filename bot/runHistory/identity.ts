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
const markerPattern = new RegExp(
  `\\[\\[:toolforge:${toolNamePart}/run/(${runIdPart})\\|ריצה \\1\\]\\]|(?<!\\[)\\[ריצה (${runIdPart})\\](?!\\])`,
);

type WikiRun = {
  id: string;
  signal?: AbortSignal;
  writer?: ReturnType<typeof createRunWriter>;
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

export async function withRun<T>(
  requestedId: unknown,
  callback: (runId: string) => T,
  { remainingMs, botName }: { remainingMs?: number; botName?: string } = {},
) {
  const existing = currentRun();
  if (requestedId === undefined && existing) return callback(existing.id);
  const id = requestedId === undefined ? randomBytes(12).toString('hex') : requestedId;
  if (!isRunId(id)) throw new Error('runId must be 1–64 ASCII letters, digits or hyphens and start with a letter or digit');
  const table = process.env.RUN_HISTORY_TABLE;
  const signal = existing?.signal ?? (table && remainingMs !== undefined
    ? AbortSignal.timeout(Math.max(0, remainingMs - 1_000)) : undefined);
  const functionName = process.env.AWS_LAMBDA_FUNCTION_NAME?.toLowerCase();
  const botId = botName && isBotId(functionName) ? functionName : undefined;
  const writer = table ? createRunWriter(id, table, { signal, botName, botId }) : undefined;
  return runs.run({ id, signal, writer }, async () => {
    try {
      return await callback(id);
    } finally {
      await writer?.flush();
    }
  });
}

export function addRunMarker(summary: string, id: string, tool: string): string {
  if (!toolNamePattern.test(tool)) throw new Error('Invalid RUN_HISTORY_TOOL_NAME');
  const label = `ריצה ${id}`;
  const stamp = `[[:toolforge:${tool}/run/${id}|${label}]]`;
  const section = /^\/\*.*?\*\/\s*/u.exec(summary)?.[0] ?? '';
  const prefix = [...section].length + stamp.length < 500 ? section : '';
  const available = 500 - [...prefix].length - stamp.length - 1;
  const text = [...summary.slice(section.length)].slice(0, Math.max(0, available)).join('');
  return `${prefix}${stamp}${text ? ` ${text}` : ''}`;
}

export function summaryRunId(summary: string | undefined): string | undefined {
  const marker = summary?.match(markerPattern);
  return marker?.[1] ?? marker?.[2];
}

export function withoutRunMarker(summary: string): string {
  return summary.replace(new RegExp(`(?:${markerPattern.source}) ?`), '');
}
