import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { matchDomain } from './judi';

type DumpTable = 'externallinks' | 'page';
type DumpRow = { id: number; second: number; third: string };

const quoted = String.raw`'[^'\\]*(?:\\.[^'\\]*)*'`;
const field = `(?:${quoted}|NULL|[0-9.eE+-]+|0x[\\da-fA-F]+)`;
const unescapeSql = (value: string) => value.replace(/\\(.)/g, (_, char: string) => char);

async function readDump(source: Readable, table: DumpTable, onRow: (row: DumpRow) => void): Promise<void> {
  await pipeline(source, createGunzip(), async (stream) => {
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    const insert = `INSERT INTO \`${table}\` VALUES`;
    const row = new RegExp(`\\s*\\((\\d+),(\\d+),(${quoted})(?:,${field})+\\)\\s*([,;])`, 'y');
    let readingRows = false;
    let hasRows = false;
    for await (const line of lines) {
      const startsInsert = line.startsWith(insert);
      if (readingRows || startsInsert) {
        let offset = startsInsert ? insert.length : 0;
        readingRows = true;
        while (offset < line.length) {
          row.lastIndex = offset;
          const match = row.exec(line);
          if (!match) throw new Error(`Unexpected SQL row in ${table} dump`);
          const [, id, second, third, delimiter] = match;
          onRow({ id: Number(id), second: Number(second), third: third.slice(1, -1) });
          hasRows = true;
          offset = row.lastIndex;
          readingRows = delimiter === ',';
          if (!readingRows && offset < line.length) throw new Error(`Unexpected SQL after ${table} rows`);
        }
      }
    }
    if (!hasRows || readingRows) throw new Error(`Missing or incomplete ${table} dump rows`);
  });
}

export type Finding = { domain: string; articles: { id: number; title: string }[] };

export async function scanDumps(
  openDump: (table: DumpTable) => Promise<Readable>,
  domains: Set<string>,
): Promise<Finding[]> {
  const matches = new Map<string, Set<number>>();
  const matchedIds = new Set<number>();
  await readDump(await openDump('externallinks'), 'externallinks', ({ second: pageId, third }) => {
    const domain = matchDomain(third, domains);
    if (!domain) return;

    const ids = matches.get(domain) ?? new Set<number>();
    ids.add(pageId);
    matches.set(domain, ids);
    matchedIds.add(pageId);
  });

  const titles = new Map<number, string>();
  await readDump(await openDump('page'), 'page', ({ id, second: namespace, third }) => {
    if (namespace === 0 && matchedIds.has(id)) {
      titles.set(id, unescapeSql(third).replaceAll('_', ' '));
    }
  });

  return [...matches].map(([domain, ids]) => ({
    domain,
    articles: [...ids].sort((a, b) => a - b).flatMap((id) => {
      const title = titles.get(id);
      return title === undefined ? [] : [{ id, title }];
    }),
  }))
    .filter(({ articles }) => articles.length > 0)
    .sort((a, b) => b.articles.length - a.articles.length || a.domain.localeCompare(b.domain));
}
