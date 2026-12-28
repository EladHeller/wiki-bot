import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Revision } from '../types';
import { logger } from '../utilities/logger';
import { findTemplate, getTemplateKeyValueData } from '../wiki/newTemplateParser';
import { IWikiApi } from '../wiki/WikiApi';
import {
  buildParsedSeries,
  buildSeriesByCompany,
  MARKET_CAP_DATA_TEMPLATE,
  MarketCapPoint,
  parseDataTemplateData,
  ParsedRevision,
  ParsedSeries,
  toMarketCapSeries,
} from './core';

const CACHE_KEY = 'cache/market-cap-charts-history-v1.json';

export type HistoryStore = {
  read: () => Promise<string | undefined>;
  write: (value: string) => Promise<void>;
};

export function createS3HistoryStore(bucket: string, client = new S3Client({})): HistoryStore {
  return {
    read: async () => {
      const { Body } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: CACHE_KEY }));
      return Body?.transformToString();
    },
    write: async (value) => {
      await client.send(new PutObjectCommand({
        Bucket: bucket, Key: CACHE_KEY, Body: value, ContentType: 'application/json',
      }));
    },
  };
}

function createLocalHistoryStore(): HistoryStore {
  let value: string | undefined;
  return {
    read: async () => value,
    write: async (content) => { value = content; },
  };
}

type HistoryCache = { revision: number; series: ParsedSeries };

type StoredPoint = [string, number, boolean];

function validPoint(point: unknown): point is StoredPoint {
  return Array.isArray(point)
    && point.length === 3
    && typeof point[0] === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(point[0])
    && Number.isFinite(point[1])
    && point[1] > 0
    && typeof point[2] === 'boolean';
}

function decodeCache(text: string): HistoryCache {
  const cache = JSON.parse(text);
  if (cache?.version !== 1 || !Number.isSafeInteger(cache.revision) || cache.revision <= 0
    || !Array.isArray(cache.series)) {
    throw new Error('Invalid market-cap history cache');
  }
  const series: ParsedSeries = new Map();
  cache.series.forEach((company: unknown) => {
    if (!Array.isArray(company) || company.length !== 2
      || !Number.isSafeInteger(company[0]) || company[0] <= 0
      || !Array.isArray(company[1]) || !company[1].every(validPoint)) {
      throw new Error('Invalid company in market-cap history cache');
    }
    const [mayaId, points] = company as [number, StoredPoint[]];
    series.set(mayaId, new Map(points.map(([date, value, dated]) => [date, { date, value, dated }])));
  });
  return { revision: cache.revision, series };
}

async function loadCache(store: HistoryStore): Promise<HistoryCache | undefined> {
  try {
    const text = await store.read();
    return text === undefined ? undefined : decodeCache(text);
  } catch (error) {
    if (error?.name !== 'NoSuchKey') {
      logger.logWarning(`Cannot read market-cap history cache: ${error}`);
    }
    return undefined;
  }
}

async function saveCache(store: HistoryStore, { revision, series }: HistoryCache) {
  try {
    const payload = JSON.stringify({
      version: 1,
      revision,
      series: [...series].map(([mayaId, points]) => [
        mayaId, [...points.values()].map(({ date, value, dated }) => [date, value, dated]),
      ]),
    });
    await store.write(payload);
    console.log(`Stored market-cap history cache at revision ${revision} (${Buffer.byteLength(payload)} bytes)`);
  } catch (error) {
    logger.logWarning(`Cannot write market-cap history cache: ${error}`);
  }
}

function parseRevision(revision: Revision): ParsedRevision | null {
  const content = revision.slots?.main?.['*'] ?? '';
  const data = getTemplateKeyValueData(
    findTemplate(content, '#switch: {{{ID}}}', MARKET_CAP_DATA_TEMPLATE),
  );
  return parseDataTemplateData(data);
}

export async function readSeedSeries(
  api: IWikiApi,
  checkTime: () => void = () => undefined,
): Promise<Map<number, MarketCapPoint[]>> {
  checkTime();
  const parsed: ParsedRevision[] = [];
  for await (const batch of api.getArticleRevisions(MARKET_CAP_DATA_TEMPLATE, 500, 'ids|timestamp|content')) {
    batch.forEach((revision) => {
      const data = parseRevision(revision);
      if (data) parsed.push(data);
    });
    checkTime();
  }
  return buildSeriesByCompany(parsed);
}

async function readSnapshot(
  api: IWikiApi,
  checkTime: () => void,
  head: number,
  checkpoint?: number,
): Promise<ParsedRevision[]> {
  const parsed: ParsedRevision[] = [];
  let foundHead = false;
  checkTime();
  for await (const batch of api.getArticleRevisions(
    MARKET_CAP_DATA_TEMPLATE,
    500,
    'ids|timestamp|content',
    { startRevisionId: head, endRevisionId: checkpoint },
  )) {
    checkTime();
    for (const revision of batch) {
      if (revision.revid === head) foundHead = true;
      if (foundHead) {
        if (revision.revid === checkpoint && checkpoint !== undefined) return parsed;
        const data = parseRevision(revision);
        if (data) parsed.push(data);
      }
    }
  }
  if (!foundHead || checkpoint !== undefined) {
    throw new Error('Market-cap source revision range was incomplete');
  }
  return parsed;
}

export function createSeedSeriesReader(store: HistoryStore = createLocalHistoryStore()) {
  return async (api: IWikiApi, checkTime: () => void) => {
    checkTime();
    const [info] = await api.info([MARKET_CAP_DATA_TEMPLATE]);
    const head = info?.lastrevid;
    if (head == null) return readSeedSeries(api, checkTime);

    const cache = await loadCache(store);
    if (cache?.revision === head) {
      console.log(`Using market-cap history cache at revision ${head}`);
      return toMarketCapSeries(cache.series);
    }

    let series: ParsedSeries | undefined;
    if (cache && cache.revision < head) {
      try {
        const parsed = await readSnapshot(api, checkTime, head, cache.revision);
        series = buildParsedSeries(parsed, cache.series);
      } catch (error) {
        logger.logWarning(`Cannot extend market-cap history cache; rebuilding: ${error}`);
      }
    }
    if (!series) {
      series = buildParsedSeries(await readSnapshot(api, checkTime, head));
    }
    checkTime();
    await saveCache(store, { revision: head, series });
    return toMarketCapSeries(series);
  };
}
