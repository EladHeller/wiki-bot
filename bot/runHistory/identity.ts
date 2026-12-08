import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

const runIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const toolNamePattern = /^[a-z0-9][a-z0-9-]{0,31}$/;
const projects = 'wikipedia|wiktionary|wikisource|wikibooks|wikinews|wikivoyage|wikiquote|wikiversity|wikimedia';
const wikiHostPattern = new RegExp(`^(?:[a-z0-9-]+\\.(?:${projects})|www\\.wikidata)\\.org$`);
const linkPattern = /\[\[:toolforge:[a-z0-9][a-z0-9-]{0,31}\/run\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\|ריצה \1\]\]/;

type WikiRun = {
  id: string;
  pendingWindows: Map<string, Promise<void>>;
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

export function withRun<T>(requestedId: unknown, callback: (runId: string) => T): T {
  const existing = currentRun();
  if (requestedId === undefined && existing) return callback(existing.id);
  const id = requestedId === undefined ? randomBytes(12).toString('hex') : requestedId;
  if (!isRunId(id)) throw new Error('runId must be 1–64 ASCII letters, digits, underscores or hyphens and start with a letter or digit');
  return runs.run({ id, pendingWindows: new Map() }, callback, id);
}

export function addRunLink(summary: string, id: string, tool: string): string {
  if (!toolNamePattern.test(tool)) throw new Error('Invalid RUN_HISTORY_TOOL_NAME');
  const stamp = `[[:toolforge:${tool}/run/${id}|ריצה ${id}]]`;
  const section = /^\/\*.*?\*\/\s*/u.exec(summary)?.[0] ?? '';
  const prefix = [...section].length + stamp.length < 500 ? section : '';
  const available = 500 - [...prefix].length - stamp.length - 1;
  const text = [...summary.slice(section.length)].slice(0, Math.max(0, available)).join('');
  return `${prefix}${stamp}${text ? ` ${text}` : ''}`;
}

export function summaryRunId(summary: string | undefined): string | undefined {
  return summary?.match(linkPattern)?.[1];
}

export function withoutRunLink(summary: string): string {
  return summary.replace(new RegExp(`${linkPattern.source} ?`), '');
}
