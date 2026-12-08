import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';

const callWiki = jest.fn<(request: any) => Promise<any>>();
const dynamoSend = jest.fn<(command: { input: any }) => Promise<any>>();
const wait = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);

class TestCommand {
  readonly input: any;

  constructor(input: any) {
    this.input = input;
  }
}

jest.unstable_mockModule('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({ send: dynamoSend })),
  BatchWriteItemCommand: TestCommand,
  QueryCommand: TestCommand,
  PutItemCommand: TestCommand,
  UpdateItemCommand: TestCommand,
  DeleteItemCommand: TestCommand,
}));
jest.unstable_mockModule('node:timers/promises', () => ({ setTimeout: wait }));
jest.unstable_mockModule('axios', () => ({ default: { create: () => callWiki } }));
jest.unstable_mockModule('axios-cookiejar-support', () => ({ wrapper: (client: unknown) => client }));
jest.unstable_mockModule('../wiki/wikiLogin', () => ({
  baseLogin: () => Promise.resolve('token'),
  getToken: () => Promise.resolve({}),
}));

const {
  addRunMarker, currentRun, runIdFromEvent, summaryRunId, withRun, withoutRunMarker,
} = await import('../runHistory/identity');
const { default: trackWrite } = await import('../runHistory/trackWrite');
const {
  readWindowPage, publicWikiQuery, visibleActions,
} = await import('../runHistory/wiki');
const { isActionCursor, loadActions, storeActions } = await import('../runHistory/store');
const { main: collect } = await import('../runHistory/collect');
const { main: view } = await import('../runHistory/view');
const { default: BaseWikiApi } = await import('../wiki/BaseWikiApi');
const { default: WikiApi } = await import('../wiki/WikiApi');

const runId = 'repair-123';
const site = 'he.wikipedia.org';
const apiUrl = `https://${site}/w/api.php`;
const time = '2026-12-08T09:10:00Z';
const minute = Date.parse(time);
const marker = `[[:toolforge:sapper-runs/run/${runId}|ריצה ${runId}]]`;
const plainMarker = `[ריצה ${runId}]`;
const wikiActor = jest.fn<() => Promise<string>>().mockResolvedValue('Sapper-bot');
const windowMessage = {
  runId, wiki: site, actor: 'Sapper-bot', minute,
};
const pendingAction = `${minute + 150_000}#${runId}#${site}#Sapper-bot`;
const pendingItem = {
  runId: { S: '!windows' },
  action: { S: pendingAction },
  window: { S: JSON.stringify(windowMessage) },
};
const edit = {
  wiki: site, kind: 'edit' as const, id: 81, timestamp: time,
};
const log = { ...edit, kind: 'log' as const, id: 13 };
const cursor = `${time}#${site}#edit#81`;
const urlEvent = {
  rawPath: `/run/${runId}`,
  requestContext: { http: { method: 'GET' } },
};

let fetchWiki: jest.SpiedFunction<typeof fetch>;
let originalEnv: typeof process.env;

function json(data: object) {
  return Response.json(data);
}

describe('wiki bot run history', () => {
  beforeEach(() => {
    originalEnv = process.env;
    process.env = {
      ...originalEnv,
      RUN_HISTORY_TOOL_NAME: 'sapper-runs',
      RUN_HISTORY_TABLE: 'history',
    };
    jest.useFakeTimers({ now: minute });
    dynamoSend.mockReset().mockResolvedValue({});
    wait.mockClear();
    callWiki.mockReset();
    wikiActor.mockClear();
    fetchWiki = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('run identity and MediaWiki writes', () => {
    it('isolates simultaneous runs and reuses the surrounding ID when nested', async () => {
      const jobs = ['first', undefined].map((id) => withRun(id, async () => {
        await Promise.resolve();
        return withRun(undefined, () => currentRun()?.id);
      }));

      await expect(Promise.all(jobs)).resolves.toStrictEqual(['first', expect.stringMatching(/^[0-9a-f]{24}$/)]);
      expect([currentRun(), runIdFromEvent(undefined), runIdFromEvent({ runId })])
        .toStrictEqual([undefined, undefined, runId]);
      expect(() => withRun('host/path', () => {})).toThrow('runId');
      expect(() => withRun(123, () => {})).toThrow('runId');
      expect(() => withRun('double__underscore', () => {})).toThrow('runId');
    });

    it('preserves section and summary text and recognizes only complete run markers', () => {
      const summary = '/* כותרת */  שינוי טקסט';
      const stamped = addRunMarker(summary, runId, 'sapper-runs');

      expect([
        stamped,
        withoutRunMarker(stamped),
        withoutRunMarker('old summary'),
        summaryRunId(stamped),
        summaryRunId(undefined),
        summaryRunId(marker.replace('ריצה repair-123', 'ריצה other')),
        addRunMarker('', runId, 'sapper-runs'),
      ]).toStrictEqual([
        `/* כותרת */  ${marker} שינוי טקסט`, summary, 'old summary', runId, undefined, undefined, marker,
      ]);
      expect(() => addRunMarker('', runId, 'invalid/wiki')).toThrow('RUN_HISTORY_TOOL_NAME');

      const clipped = addRunMarker('★'.repeat(500), runId, 'sapper-runs');

      expect([...clipped]).toHaveLength(500);
      expect(addRunMarker(`/* ${'X'.repeat(500)} */ change`, runId, 'sapper-runs')).toBe(`${marker} change`);
    });

    it('registers one durable lookup before sending concurrent edits and log actions', async () => {
      const editData = new URLSearchParams({ summary: 'edit text' });
      const logData = new URLSearchParams({ action: 'move', reason: 'move text' });
      await withRun(runId, async () => {
        const results = await Promise.all([
          trackWrite(apiUrl, '?action=edit', 'post', editData, wikiActor),
          trackWrite(apiUrl, '', 'POST', logData, wikiActor),
          trackWrite(apiUrl, '', 'POST', new URLSearchParams({ action: 'wbsetclaim' }), wikiActor),
        ]);

        const [writeEdit, writeLog, writeClaim] = results;

        expect([writeEdit?.get('summary'), writeLog?.get('reason'), writeClaim?.get('summary')]).toStrictEqual([
          `${marker} edit text`, `${marker} move text`, marker,
        ]);
        expect(editData.get('summary')).toBe('edit text');
        expect(dynamoSend).toHaveBeenCalledTimes(1);
        expect(dynamoSend.mock.calls[0][0].input).toMatchObject({
          TableName: 'history',
          Item: pendingItem,
        });

        jest.setSystemTime(minute + 60_000);
        await trackWrite(apiUrl, '?action=protect', 'post', logData, wikiActor);
      });

      expect(dynamoSend).toHaveBeenCalledTimes(2);
    });

    it('stamps and registers real WikiApi requests using the authenticated account', async () => {
      callWiki.mockResolvedValueOnce({ data: { query: { userinfo: { name: 'Actual wiki account' } } } });
      callWiki.mockImplementation(async (request) => {
        expect({ registered: dynamoSend.mock.calls.length, signal: request.signal })
          .toMatchObject({ registered: 1, signal: expect.any(AbortSignal) });

        return { data: { edit: { result: 'Success' } } };
      });
      const api = WikiApi(BaseWikiApi({ baseUrl: apiUrl, userName: 'Login@BotPassword', password: 'not-a-real-password' }));
      await withRun(runId, async () => {
        await api.edit('Page title', 'Change text', 'New page content', 1);
        await api.movePage('Page title', 'New title', 'Move reason');
      });

      expect(callWiki.mock.calls[0][0].url).toContain('meta=userinfo');
      expect(callWiki.mock.calls[1][0].data.get('summary')).toBe(`${marker} Change text`);
      expect(callWiki.mock.calls[2][0].data.get('reason')).toBe(`${marker} Move reason`);
      expect(JSON.parse(dynamoSend.mock.calls[0][0].input.Item.window.S).actor).toBe('Actual wiki account');
    });

    it('recognizes plain run IDs and strips them for summary matching', () => {
      const stamped = addRunMarker('שינוי טקסט', runId);

      expect([
        stamped,
        summaryRunId(stamped),
        withoutRunMarker(stamped),
        summaryRunId(`[${plainMarker}]`),
        summaryRunId(`${plainMarker}]`),
      ]).toStrictEqual([`${plainMarker} שינוי טקסט`, runId, 'שינוי טקסט', undefined, undefined]);
    });

    it('ignores reads and non-public mutations', async () => {
      const data = new URLSearchParams({ summary: 'edit text' });

      await expect(trackWrite(apiUrl, '?action=edit', 'post', data, wikiActor)).resolves.toBeUndefined();

      await withRun(runId, async () => {
        await expect(Promise.all([
          trackWrite(apiUrl, '?action=edit', 'get', data, wikiActor),
          trackWrite(apiUrl, '?action=edit', undefined, data, wikiActor),
          trackWrite(apiUrl, '?action=edit', 'post', {}, wikiActor),
          trackWrite(apiUrl, '?action=purge', 'post', data, wikiActor),
          trackWrite(apiUrl, '', 'post', data, wikiActor),
        ])).resolves.toStrictEqual([undefined, undefined, undefined, undefined, undefined]);
      });

      expect(dynamoSend).not.toHaveBeenCalled();
    });

    it('indexes plain IDs for edits and log actions when the tool name is empty', async () => {
      process.env.RUN_HISTORY_TOOL_NAME = '';
      const [editParams, logParams] = await withRun(runId, () => Promise.all([
        trackWrite(apiUrl, '?action=edit', 'post', new URLSearchParams({ summary: 'Change' }), wikiActor),
        trackWrite(apiUrl, '?action=delete', 'post', new URLSearchParams({ reason: 'Delete' }), wikiActor),
      ]));

      expect([editParams?.get('summary'), logParams?.get('reason')])
        .toStrictEqual([`${plainMarker} Change`, `${plainMarker} Delete`]);
      expect(dynamoSend).toHaveBeenCalledTimes(1);
      expect(dynamoSend.mock.calls[0][0].input.Item.window.S).toBe(JSON.stringify(windowMessage));
    });

    it('writes a plain marker locally without a table or a wiki account lookup', async () => {
      delete process.env.RUN_HISTORY_TOOL_NAME;
      delete process.env.RUN_HISTORY_TABLE;
      callWiki.mockResolvedValue({ data: { edit: { result: 'Success' } } });
      const api = WikiApi(BaseWikiApi({ baseUrl: apiUrl, userName: 'Bot', password: 'not-a-real-password' }));
      await withRun(runId, () => api.edit('Page', 'Change', 'Content', 1));

      expect(callWiki).toHaveBeenCalledTimes(1);
      expect(callWiki.mock.calls[0][0].data.get('summary')).toBe(`${plainMarker} Change`);
      expect(callWiki.mock.calls[0][0]).not.toHaveProperty('signal');
      expect(dynamoSend).not.toHaveBeenCalled();
    });

    it('stops affected writes on registration failure and allows a subsequent write to retry the window', async () => {
      const data = new URLSearchParams();
      await withRun(runId, async () => {
        await expect(trackWrite('http://he.wikipedia.org/w/api.php', '?action=edit', 'post', data, wikiActor))
          .rejects.toThrow('HTTPS');
        await expect(trackWrite('https://example.com/w/api.php', '?action=edit', 'post', data, wikiActor))
          .rejects.toThrow('HTTPS');

        const table = process.env.RUN_HISTORY_TABLE;
        delete process.env.RUN_HISTORY_TABLE;
        const write = () => trackWrite(apiUrl, '?action=rollback', 'post', data, wikiActor);

        await expect(write()).rejects.toThrow('RUN_HISTORY_TABLE');

        process.env.RUN_HISTORY_TABLE = table;
        dynamoSend.mockRejectedValueOnce(new Error('table unavailable'));

        await expect(write()).rejects.toThrow('table unavailable');
        await expect(write()).resolves.toBeInstanceOf(URLSearchParams);
      });

      expect(dynamoSend).toHaveBeenCalledTimes(2);
    });
  });

  describe('run history collection', () => {
    it('follows MediaWiki continuation and selects only exact marker matches', async () => {
      fetchWiki
        .mockResolvedValueOnce(json({
          continue: { continue: '-||', uccontinue: 'page-2' },
          query: {
            usercontribs: [
              { revid: edit.id, timestamp: time, comment: marker },
              { revid: 82, timestamp: time, comment: 'no marker' },
              { timestamp: time, comment: marker },
            ],
          },
        }))
        .mockResolvedValueOnce(json({}));
      const first = await readWindowPage(windowMessage, 'edit');
      const second = await readWindowPage(windowMessage, 'edit', first.next);

      expect([first.actions, second.actions]).toStrictEqual([[edit], []]);

      const query = fetchWiki.mock.calls.map(([url]) => new URL(url as string).searchParams);

      expect(query[0].get('ucuser')).toBe('Sapper-bot');
      expect(query[0].get('ucstart')).toBe('2026-12-08T09:09:55.000Z');
      expect(query[0].get('ucend')).toBe('2026-12-08T09:12:00.000Z');
      expect(query[1].get('uccontinue')).toBe('page-2');
    });

    it('collects both edits and logs, checkpoints progress and deletes the completed window', async () => {
      dynamoSend.mockResolvedValueOnce({ Items: [pendingItem] });
      fetchWiki
        .mockResolvedValueOnce(json({ query: { usercontribs: [{ revid: 81, timestamp: time, comment: marker }] } }))
        .mockResolvedValueOnce(json({ query: { logevents: [{ logid: 13, timestamp: time, comment: plainMarker }] } }));
      await collect();

      const [query, editWrite, checkpoint, logWrite, deletion] = dynamoSend.mock.calls.map(([cmd]) => cmd.input);

      expect(query.ExpressionAttributeValues).toStrictEqual({
        ':partition': { S: '!windows' }, ':until': { S: `${minute}~` },
      });
      expect([editWrite.RequestItems.history, logWrite.RequestItems.history]).toStrictEqual([
        [{ PutRequest: { Item: { runId: { S: runId }, action: { S: cursor } } } }],
        [{ PutRequest: { Item: { runId: { S: runId }, action: { S: `${time}#${site}#log#13` } } } }],
      ]);
      expect(checkpoint).toMatchObject({
        ConditionExpression: 'attribute_exists(#action)',
        ExpressionAttributeValues: { ':progress': { S: '{"kind":"log"}' } },
      });
      expect(deletion.Key).toStrictEqual({ runId: { S: '!windows' }, action: { S: pendingAction } });
      expect(new URL(fetchWiki.mock.calls[1][0] as string).searchParams.get('leprop')).toBe('ids|timestamp|comment');
    });

    it('saves a cursor before yielding to the next scheduled invocation', async () => {
      dynamoSend.mockResolvedValueOnce({ Items: [pendingItem] });
      fetchWiki.mockImplementationOnce(async () => {
        jest.setSystemTime(minute + 31_000);
        return json({ continue: { uccontinue: 'page-2' } });
      });
      await collect();

      const saved = dynamoSend.mock.calls[1][0].input.ExpressionAttributeValues[':progress'];

      expect(saved.S).toBe('{"kind":"edit","continuation":{"uccontinue":"page-2"}}');
      expect(dynamoSend).toHaveBeenCalledTimes(2);

      dynamoSend.mockResolvedValueOnce({ Items: [{ ...pendingItem, progress: saved }] });
      fetchWiki.mockImplementation(async () => json({}));
      await collect();

      expect(new URL(fetchWiki.mock.calls[1][0] as string).searchParams.get('uccontinue')).toBe('page-2');
      expect(dynamoSend.mock.calls.at(-1)?.[0].input.Key.action).toStrictEqual({ S: pendingAction });
    });

    it('leaves failed or unprocessed windows available for the next schedule', async () => {
      dynamoSend.mockResolvedValueOnce({ Items: [pendingItem, pendingItem] });
      fetchWiki.mockImplementationOnce(async () => {
        jest.setSystemTime(minute + 31_000);
        return new Response(null, { status: 503 });
      });

      await expect(collect()).rejects.toThrow('Failed to collect run history');
      expect(dynamoSend).toHaveBeenCalledTimes(1);

      await collect();

      expect(dynamoSend).toHaveBeenCalledTimes(2);

      delete process.env.RUN_HISTORY_TABLE;

      await expect(collect()).rejects.toThrow('RUN_HISTORY_TABLE');
    });

    it('rejects invalid wiki hosts and upstream API failures', async () => {
      await expect(publicWikiQuery('example.com', {})).rejects.toThrow('Unsupported');

      fetchWiki.mockResolvedValueOnce(new Response(null, { status: 503 }));

      await expect(publicWikiQuery(site, {})).rejects.toThrow('HTTP 503');

      fetchWiki.mockResolvedValueOnce(json({ error: { code: 'maxlag' } }));

      await expect(publicWikiQuery(site, {})).rejects.toThrow('maxlag');
    });

    it('deduplicates actions and writes large sets in batches of 25', async () => {
      const actions = Array.from({ length: 50_013 }, (_, id) => ({ ...edit, id: id + 1 }));
      await storeActions(runId, [...actions, actions[0]], 'history');

      expect(dynamoSend).toHaveBeenCalledTimes(2_001);
      expect(dynamoSend.mock.calls.at(-1)?.[0].input.RequestItems.history).toHaveLength(13);
      expect(wait).not.toHaveBeenCalled();
    });

    it('retries only unprocessed items and fails after bounded attempts', async () => {
      const item = { PutRequest: { Item: { runId: { S: runId }, action: { S: cursor } } } };
      dynamoSend.mockResolvedValueOnce({ UnprocessedItems: { history: [item] } });
      await storeActions(runId, [edit, log], 'history');

      expect(dynamoSend.mock.calls[1][0].input.RequestItems.history).toStrictEqual([item]);
      expect(wait).toHaveBeenCalledTimes(1);

      dynamoSend.mockResolvedValue({ UnprocessedItems: { history: [item] } });

      await expect(storeActions(runId, [edit], 'history')).rejects.toThrow('did not store');
      expect(wait).toHaveBeenCalledTimes(8);
    });
  });

  describe('run history viewer', () => {
    it('uses a limited DynamoDB query with an exact cursor', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [{ action: { S: cursor } }], LastEvaluatedKey: { action: { S: cursor } },
      });

      await expect(loadActions(runId, cursor, 'history')).resolves.toStrictEqual({ actions: [edit], next: cursor });
      expect(dynamoSend.mock.calls[0][0].input).toMatchObject({
        KeyConditionExpression: 'runId = :run',
        ExclusiveStartKey: { runId: { S: runId }, action: { S: cursor } },
        Limit: 50,
        ScanIndexForward: false,
      });
      expect(isActionCursor('x'.repeat(151))).toBe(false);
      expect(isActionCursor('invalid')).toBe(false);
      expect(isActionCursor(cursor)).toBe(true);
    });

    it('checks the public visibility of actions and recognizes log types', async () => {
      const logs = Array.from({ length: 7 }, (_, id) => ({ ...log, id: id + 1 }));
      fetchWiki
        .mockResolvedValueOnce(json({
          query: {
            pages: [
              { title: 'Visible', revisions: [{ revid: edit.id, comment: plainMarker }] },
              { title: 'Empty page' },
            ],
          },
        }))
        .mockResolvedValueOnce(json({
          query: {
            logevents: [
              {
                logid: 1, title: 'Moved', type: 'move', action: 'move', comment: marker,
              },
              {
                logid: 2, title: 'Protected', type: 'protect', action: 'modify', comment: marker,
              },
              {
                logid: 3, title: 'Other', type: 'other', comment: marker,
              },
              { logid: 4, title: 'Other', comment: marker },
              { logid: 5, title: 'Hidden comment' },
              { logid: 6, comment: marker },
            ],
          },
        }));
      const result = await visibleActions([edit, ...logs], runId);

      expect(result.map(({ label }) => label)).toStrictEqual(['עריכה', 'העברה', 'הגנה', 'פעולת יומן', 'פעולת יומן']);
      expect(new URL(fetchWiki.mock.calls[1][0] as string).searchParams.get('lelimit')).toBe('max');

      fetchWiki
        .mockResolvedValueOnce(json({ query: {} }))
        .mockResolvedValueOnce(json({}));

      await expect(visibleActions([edit, log], runId)).resolves.toStrictEqual([]);
    });

    it('renders escaped titles, edit and log permalinks, and pagination', async () => {
      const logKey = `${time}#${site}#log#13`;
      dynamoSend.mockResolvedValueOnce({
        Items: [{ action: { S: cursor } }, { action: { S: logKey } }],
        LastEvaluatedKey: { action: { S: logKey } },
      });
      fetchWiki
        .mockResolvedValueOnce(json({
          query: {
            pages: [
              { title: '<a href="unsafe">\'&</a>', revisions: [{ revid: edit.id, comment: marker }] },
            ],
          },
        }))
        .mockResolvedValueOnce(json({
          query: {
            logevents: [{
              logid: 13, title: 'Target title', action: 'delete', comment: marker,
            }],
          },
        }));
      const res = await view({ ...urlEvent, queryStringParameters: { cursor } });

      expect(res.statusCode).toBe(200);

      const parts = [
        'Special:Diff/81',
        'Special:Redirect/logid/13',
        '&lt;a href=&quot;unsafe&quot;&gt;&#39;&amp;&lt;/a&gt;',
        `href="/run/${runId}"`,
        `?cursor=${encodeURIComponent(logKey)}`,
      ];

      expect(parts.filter((part) => !res.body.includes(part))).toHaveLength(0);
    });

    it('rejects invalid paths, cursors and methods before querying DynamoDB', async () => {
      const results = await Promise.all([
        view({}),
        view({ ...urlEvent, requestContext: {} }),
        view({ ...urlEvent, rawPath: undefined }),
        view({ ...urlEvent, rawPath: '/run/%2e%2e' }),
        view({ ...urlEvent, queryStringParameters: { cursor: 'bad' } }),
      ]);

      expect(results.map((result) => result.statusCode)).toStrictEqual([405, 405, 404, 404, 400]);
      expect(results[0].headers).toMatchObject({ allow: 'GET' });
      expect(dynamoSend).not.toHaveBeenCalled();
    });

    it('handles empty runs and unavailable data', async () => {
      await expect(view(urlEvent)).resolves.toMatchObject({
        statusCode: 200,
        body: expect.stringContaining('אין פעולות זמינות'),
      });

      dynamoSend.mockRejectedValueOnce(new Error('DynamoDB unavailable'));

      await expect(view(urlEvent)).resolves.toMatchObject({ statusCode: 503 });

      delete process.env.RUN_HISTORY_TABLE;

      await expect(view(urlEvent)).resolves.toMatchObject({ statusCode: 503 });
    });
  });
});
