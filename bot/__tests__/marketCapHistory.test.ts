import {
  describe, expect, it, jest,
} from '@jest/globals';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  createS3HistoryStore, createSeedSeriesReader, HistoryStore,
} from '../marketCapCharts/history';
import { MARKET_CAP_DATA_TEMPLATE } from '../marketCapCharts/core';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';

function revision(revid: number, date: string, value: number, dated = true, id = 230) {
  return {
    revid,
    user: 'Bot',
    size: 100,
    slots: {
      main: {
        contentmodel: 'wikitext',
        contentformat: 'text/x-wiki',
        '*': `{{#switch: {{{ID}}}\n|timestamp=${date}\n|${id}=${value} [[מיליארד]]${dated ? `\n|${id}/date=${date}` : ''}\n}}`,
      },
    },
  };
}

const oldest = revision(1, '1 בינואר 2025', 10, false);
const legacy = revision(2, '1 בינואר 2025', 11, false);
const corrected = revision(3, '1 בינואר 2025', 12);
const fallback = revision(4, '1 בינואר 2025', 13, false);
const newPoint = revision(5, '2 בינואר 2025', 14);
const newCompany = revision(6, '2 בינואר 2025', 15, true, 231);

function makeApi(head: number, ...batches: any[][]) {
  const api = WikiApiMock();
  api.info.mockResolvedValue([{ lastrevid: head }]);
  api.getArticleRevisions.mockImplementation(async function* revisions() {
    yield* batches;
  });
  return api;
}

function storeWith(initial?: string): HistoryStore & { read: any; write: any } {
  let text = initial;
  return {
    read: jest.fn(async () => text),
    write: jest.fn(async (value: string) => { text = value; }),
  };
}

function payload(revisionId: number, ...points: unknown[]) {
  return JSON.stringify({ version: 1, revision: revisionId, series: [[230, points]] });
}

const checkTime = () => undefined;

describe('persistent market-cap history', () => {
  it('builds once then reuses the persisted JSON across independent readers', async () => {
    const store = storeWith();
    const api = makeApi(2, [legacy], [oldest]);
    const first = await createSeedSeriesReader(store)(api, checkTime);

    expect(first.get(230)).toStrictEqual([['2025-01-01', 10]]);
    expect(store.write).toHaveBeenCalledWith(payload(2, ['2025-01-01', 10, false]));

    const coldApi = makeApi(2);

    await expect(createSeedSeriesReader(store)(coldApi, checkTime)).resolves.toStrictEqual(first);
    expect(coldApi.getArticleRevisions).not.toHaveBeenCalled();
    expect(store.write).toHaveBeenCalledTimes(1);
  });

  it('extends only from the checkpoint and preserves legacy/explicit precedence', async () => {
    const store = storeWith(payload(2, ['2025-01-01', 10, false]));
    const api = makeApi(6, [newCompany, newPoint, fallback], [corrected, legacy, oldest]);
    const result = await createSeedSeriesReader(store)(api, checkTime);

    expect(result).toStrictEqual(new Map([
      [230, [['2025-01-01', 12], ['2025-01-02', 14]]],
      [231, [['2025-01-02', 15]]],
    ]));
    expect(api.getArticleRevisions).toHaveBeenCalledWith(MARKET_CAP_DATA_TEMPLATE, 500, 'ids|timestamp|content', { startRevisionId: 6, endRevisionId: 2 });
    expect(JSON.parse(await store.read())).toMatchObject({ revision: 6 });

    const latest = revision(7, '1 בינואר 2025', 17, false);
    const nextApi = makeApi(7, [latest, newCompany]);

    expect((await createSeedSeriesReader(store)(nextApi, checkTime)).get(230))
      .toStrictEqual([['2025-01-01', 12], ['2025-01-02', 14]]);
  });

  it('ignores revisions before the requested snapshot head and empty revisions', async () => {
    const api = makeApi(2, [corrected, { revid: 2, slots: { main: {} } }, oldest]);
    const result = await createSeedSeriesReader(storeWith())(api, checkTime);

    expect(result.get(230)).toStrictEqual([['2025-01-01', 10]]);
  });

  it('ignores newer and empty revisions when extending an existing cache', async () => {
    const store = storeWith(payload(2, ['2025-01-01', 10, false]));
    const api = makeApi(5, [newCompany, { revid: 5, slots: { main: {} } }, corrected, legacy]);
    const result = await createSeedSeriesReader(store)(api, checkTime);

    expect(result).toStrictEqual(new Map([[230, [['2025-01-01', 12]]]]));
    expect(JSON.parse(await store.read())).toMatchObject({ version: 1, revision: 5 });
  });

  it('rebuilds if the checkpoint has disappeared from the history', async () => {
    const store = storeWith(payload(2, ['2025-01-01', 10, false]));
    const api = makeApi(3);
    api.getArticleRevisions.mockImplementationOnce(async function* partial() { yield [corrected]; });
    api.getArticleRevisions.mockImplementationOnce(async function* full() { yield [corrected, oldest]; });

    expect((await createSeedSeriesReader(store)(api, checkTime)).get(230)).toStrictEqual([['2025-01-01', 12]]);
    expect(api.getArticleRevisions).toHaveBeenCalledTimes(2);
    expect(store.write).toHaveBeenCalledTimes(1);
  });

  it('does not persist a snapshot when its head is missing or a deadline expires', async () => {
    const store = storeWith();
    const read = createSeedSeriesReader(store);

    await expect(read(makeApi(3, [oldest]), checkTime)).rejects.toThrow('incomplete');

    const deadline = jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce(undefined)
      .mockImplementation(() => { throw new Error('deadline'); });

    await expect(read(makeApi(1, [oldest]), deadline)).rejects.toThrow('deadline');
    expect(store.write).not.toHaveBeenCalled();
  });

  it('persists partial history on a deadline and resumes without returning incomplete data', async () => {
    const store = storeWith();
    const api = makeApi(6, [newCompany, newPoint, fallback], [corrected, legacy, oldest]);
    const deadline = jest.fn()
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce(undefined)
      .mockImplementation(() => { throw new Error('deadline'); });

    await expect(createSeedSeriesReader(store)(api, deadline)).rejects.toThrow('deadline');
    expect(JSON.parse(await store.read())).toMatchObject({ version: 2, revision: 6, resumeFrom: 4 });

    const nextApi = makeApi(6, [fallback, corrected, legacy, oldest]);
    const result = await createSeedSeriesReader(store)(nextApi, checkTime);

    expect(nextApi.getArticleRevisions).toHaveBeenCalledWith(MARKET_CAP_DATA_TEMPLATE, 500, 'ids|timestamp|content', { startRevisionId: 4, endRevisionId: undefined });
    expect(result).toStrictEqual(new Map([
      [230, [['2025-01-01', 12], ['2025-01-02', 14]]],
      [231, [['2025-01-02', 15]]],
    ]));
    expect(JSON.parse(await store.read())).not.toHaveProperty('resumeFrom');
  });

  it('preserves a partial checkpoint when a resumed run reaches its deadline again', async () => {
    const store = storeWith(JSON.stringify({
      version: 2, revision: 6, resumeFrom: 4, series: [[230, [['2025-01-01', 13, false]]]],
    }));
    const deadline = jest.fn()
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce(undefined)
      .mockImplementation(() => { throw new Error('deadline'); });
    const api = makeApi(6, [fallback, corrected], [legacy, oldest]);

    await expect(createSeedSeriesReader(store)(api, deadline)).rejects.toThrow('deadline');
    expect(JSON.parse(await store.read())).toMatchObject({ version: 2, revision: 6, resumeFrom: 3 });
    expect(api.getArticleRevisions).toHaveBeenCalledTimes(1);
  });

  it('rebuilds a partial checkpoint newer than the source', async () => {
    const store = storeWith(JSON.stringify({
      version: 2, revision: 6, resumeFrom: 4, series: [[230, [['2025-01-01', 13, false]]]],
    }));
    const api = makeApi(1, [oldest]);

    expect((await createSeedSeriesReader(store)(api, checkTime)).get(230)).toStrictEqual([['2025-01-01', 10]]);
    expect(JSON.parse(await store.read())).toMatchObject({ version: 1, revision: 1 });
  });

  it('finishes a partial snapshot then extends it to a newer source head', async () => {
    const store = storeWith(JSON.stringify({
      version: 2, revision: 4, resumeFrom: 4, series: [[230, [['2025-01-01', 13, false]]]],
    }));
    const api = makeApi(5);
    api.getArticleRevisions.mockImplementationOnce(async function* older() {
      yield [fallback, corrected, legacy, oldest];
    });
    api.getArticleRevisions.mockImplementationOnce(async function* newer() {
      yield [newPoint, fallback];
    });

    expect((await createSeedSeriesReader(store)(api, checkTime)).get(230))
      .toStrictEqual([['2025-01-01', 12], ['2025-01-02', 14]]);
    expect(JSON.parse(await store.read())).toMatchObject({ revision: 5 });
    expect(JSON.parse(await store.read())).not.toHaveProperty('resumeFrom');
  });

  it('rebuilds if the partial checkpoint revision disappears', async () => {
    const store = storeWith(JSON.stringify({
      version: 2, revision: 4, resumeFrom: 3, series: [[230, [['2025-01-01', 12, true]]]],
    }));
    const api = makeApi(4);
    api.getArticleRevisions.mockImplementationOnce(async function* missing() { yield [oldest]; });
    api.getArticleRevisions.mockImplementationOnce(async function* full() { yield [fallback, oldest]; });

    expect((await createSeedSeriesReader(store)(api, checkTime)).get(230))
      .toStrictEqual([['2025-01-01', 10]]);
    expect(JSON.parse(await store.read())).toMatchObject({ version: 1, revision: 4 });
  });

  it('preserves the newest explicit point and oldest fallback across batches', async () => {
    const laterCorrection = revision(7, '1 בינואר 2025', 20);
    const olderFallback = revision(1, '2 בינואר 2025', 8, false);
    const newerFallback = revision(2, '2 בינואר 2025', 9, false);
    const api = makeApi(7, [laterCorrection, fallback], [corrected, newerFallback], [olderFallback]);

    expect((await createSeedSeriesReader(storeWith())(api, checkTime)).get(230))
      .toStrictEqual([['2025-01-01', 20], ['2025-01-02', 8]]);
  });

  it('rebuilds if the stored head is newer than the source', async () => {
    const store = storeWith(payload(3, ['2025-01-01', 12, true]));
    const api = makeApi(1, [oldest]);

    expect((await createSeedSeriesReader(store)(api, checkTime)).get(230)).toStrictEqual([['2025-01-01', 10]]);
    expect(api.getArticleRevisions).toHaveBeenCalledWith(MARKET_CAP_DATA_TEMPLATE, 500, 'ids|timestamp|content', { startRevisionId: 1, endRevisionId: undefined });
  });

  it('falls back to uncached reads when source info is unavailable', async () => {
    const store = storeWith();
    const api = makeApi(1, [oldest]);
    api.info.mockResolvedValue([]);

    await expect(createSeedSeriesReader(store)(api, checkTime)).resolves.toBeInstanceOf(Map);
    expect(store.write).not.toHaveBeenCalled();
  });

  it('uses a local, reader-scoped cache when no store is configured', async () => {
    const read = createSeedSeriesReader();
    const api = makeApi(1, [oldest]);
    const first = await read(api, checkTime);

    await expect(read(api, checkTime)).resolves.toStrictEqual(first);
    expect(api.getArticleRevisions).toHaveBeenCalledTimes(1);
  });

  it.each([
    '{',
    'null',
    JSON.stringify({ version: 2, revision: 1, series: [] }),
    JSON.stringify({
      version: 1, revision: 1, resumeFrom: 1, series: [],
    }),
    JSON.stringify({
      version: 2, revision: 1, resumeFrom: 0, series: [],
    }),
    JSON.stringify({
      version: 2, revision: 1, resumeFrom: 2, series: [],
    }),
    JSON.stringify({ version: 1, revision: '1', series: [] }),
    JSON.stringify({ version: 1, revision: 0, series: [] }),
    JSON.stringify({ version: 1, revision: 1, series: {} }),
    ...[null, [], ['230', []], [0, []], [230, null]].map((company) => JSON.stringify({
      version: 1, revision: 1, series: [company],
    })),
    ...[null, [], [1, 10, true], ['bad', 10, true], ['2025-01-01', null, true],
      ['2025-01-01', 0, true], ['2025-01-01', 10, 1]].map((point) => payload(1, point)),
  ])('rebuilds invalid cache %s', async (bad) => {
    const store = storeWith(bad);
    const api = makeApi(1, [oldest]);
    const result = await createSeedSeriesReader(store)(api, checkTime);

    expect(result.get(230)).toStrictEqual([['2025-01-01', 10]]);
    expect(store.write).toHaveBeenCalledTimes(1);
  });

  it.each(['NoSuchKey', 'AccessDenied'])('recovers when S3 read throws %s', async (name) => {
    const store = storeWith();
    store.read.mockRejectedValue(Object.assign(new Error(name), { name }));
    store.write.mockRejectedValue(new Error('write failed'));
    const result = await createSeedSeriesReader(store)(makeApi(1, [oldest]), checkTime);

    expect(result.get(230)).toStrictEqual([['2025-01-01', 10]]);
    expect(store.write).toHaveBeenCalledTimes(1);
  });

  it('reads/writes the expected JSON object in S3', async () => {
    const send = jest.fn<(command: GetObjectCommand | PutObjectCommand) => Promise<any>>().mockResolvedValueOnce({ Body: { transformToString: async () => 'json' } })
      .mockResolvedValueOnce({}).mockResolvedValueOnce({});
    const store = createS3HistoryStore('bucket', { send } as unknown as S3Client);

    await expect(store.read()).resolves.toBe('json');

    await store.write('data');

    await expect(store.read()).resolves.toBeUndefined();
    expect([send.mock.calls[0][0].constructor, send.mock.calls[1][0].constructor])
      .toStrictEqual([GetObjectCommand, PutObjectCommand]);
    expect(send.mock.calls[0][0].input).toStrictEqual({
      Bucket: 'bucket', Key: 'cache/market-cap-charts-history-v1.json',
    });
    expect(send.mock.calls[1][0].input).toStrictEqual({
      Bucket: 'bucket',
      Key: 'cache/market-cap-charts-history-v1.json',
      Body: 'data',
      ContentType: 'application/json',
    });
  });
});
