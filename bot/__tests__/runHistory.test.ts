import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import { JSDOM } from 'jsdom';
import { logger } from '../utilities/logger';
import { botNames, displayBotName } from '../runHistory/botNames';

const callWiki = jest.fn<(request: any) => Promise<any>>();
const dynamoSend = jest.fn<(command: { input: any }) => Promise<any>>();
const indexSend = jest.fn<(command: { input: any }) => Promise<any>>();
const runBotSend = jest.fn<(command: { input: any }) => Promise<any>>();
const invocationSend = jest.fn<(command: { input: any }) => Promise<any>>();
const statsSend = jest.fn<(command: { input: any }) => Promise<any>>();
const cacheSend = jest.fn<(command: { input: any }) => Promise<any>>();
const summarySend = jest.fn<(command: { input: any }) => Promise<any>>();
const overviewSend = jest.fn<(command: { input: any }) => Promise<any>>();
const wait = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);

function TestCommand(input: any) {
  return { input };
}

class IndexCanceled extends Error {
  constructor(readonly CancellationReasons?: { Code?: string }[]) {
    super('Run index transaction canceled');
  }
}

jest.unstable_mockModule('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({
    send: (c: ReturnType<typeof TestCommand>) => {
      if (c.input.Item?.runId?.S?.startsWith('!inv#') || c.input.ExpressionAttributeValues?.[':invocations']) {
        return invocationSend(c);
      }
      if (c.input.ExpressionAttributeValues?.[':summaryKey'] || c.input.Key?.runId?.S?.startsWith('!summary#')) return summarySend(c);
      if (c.input.TransactItems?.[0]?.Update) return cacheSend(c);
      if (c.input.TransactItems?.[1]?.Update) return dynamoSend({ input: c.input.TransactItems[0].Put });
      if (c.input.UpdateExpression) return statsSend(c);
      if (c.input.ExpressionAttributeValues?.[':summaryRun']) return overviewSend(c);
      if (c.input.TransactItems) return indexSend(c);
      if (c.input.ExpressionAttributeValues?.[':id']) return runBotSend(c);
      return dynamoSend(c);
    },
  })),
  QueryCommand: TestCommand,
  PutItemCommand: TestCommand,
  UpdateItemCommand: TestCommand,
  ConditionalCheckFailedException: IndexCanceled,
  TransactWriteItemsCommand: TestCommand,
  TransactionCanceledException: IndexCanceled,
}));
jest.unstable_mockModule('node:timers/promises', () => ({ setTimeout: wait }));
jest.unstable_mockModule('axios', () => ({ default: { create: () => callWiki } }));
jest.unstable_mockModule('axios-cookiejar-support', () => ({ wrapper: (client: unknown) => client }));
jest.unstable_mockModule('../wiki/wikiLogin', () => ({
  baseLogin: () => Promise.resolve('token'),
  getToken: () => Promise.resolve({}),
}));

const {
  addRunMarker, currentRun, markRunFailed, runIdFromEvent, summaryRunId, withRun, withoutRunMarker,
} = await import('../runHistory/identity');
const { default: trackWrite } = await import('../runHistory/trackWrite');
const { default: trackRead } = await import('../runHistory/trackRead');
const { summarize } = await import('../runHistory/stats');
const {
  findRunActions, publicWikiQuery, visibleActions,
} = await import('../runHistory/wiki');
const {
  indexRun, isActionCursor, loadActions, loadPublicActions, loadInvocations,
  loadRunStats, storeActions, updateIndexStats,
} = await import('../runHistory/store');
const { main: view } = await import('../runHistory/view');
const { default: BaseWikiApi } = await import('../wiki/BaseWikiApi');
const { default: WikiApi } = await import('../wiki/WikiApi');
const { default: botLoggerDecorator } = await import('../decorators/botLoggerDecorator');

const runId = 'repair-123';
const site = 'he.wikipedia.org';
const apiUrl = `https://${site}/w/api.php`;
const time = '2026-12-08T09:10:00Z';
const minute = Date.parse(time);
const marker = `[[:toolforge:sapper-runs/run/${runId}|פרטי הריצה]]`;
const legacyMarker = `[[:toolforge:sapper-runs/run/${runId}|ריצה ${runId}]]`;
const plainMarker = `[ריצה ${runId}]`;
const wikiActor = jest.fn<() => Promise<string>>().mockResolvedValue('Sapper-bot');
const edit = {
  wiki: site, kind: 'edit' as const, id: 81, timestamp: time,
};
const log = { ...edit, kind: 'log' as const, id: 13 };
const cursor = `${time}#${site}#edit#81`;
const urlEvent = {
  headers: { 'accept-language': 'he' },
  rawPath: `/run/${runId}`,
  requestContext: { http: { method: 'GET' } },
};
const indexEvent = { ...urlEvent, rawPath: '/runs' };
const indexTime = new Date(minute).toISOString();
const indexCursor = `date#${indexTime}#${runId}`;
const indexPartition = { S: '!runs' };

let fetchWiki: jest.SpiedFunction<typeof fetch>;
let originalEnv: typeof process.env;

function unpack(item: { actions: { B: Uint8Array } }) {
  return inflateRawSync(item.actions.B).toString().split('\n');
}

function json(data: object) {
  return Response.json(data);
}

async function scrollingPage(body: string, path: string, fetchPage: (url: string) => Promise<Response>) {
  const dom = new JSDOM(body, { url: `https://runs.example${path}`, runScripts: 'outside-only' });
  const observer = Promise.withResolvers<(entries: { isIntersecting: boolean }[]) => Promise<void>>();
  Object.assign(dom.window, {
    IntersectionObserver: function observerConstructor(callback: Parameters<typeof observer.resolve>[0]) {
      observer.resolve(callback);
      return { observe: jest.fn(), unobserve: jest.fn() };
    },
    fetch: fetchPage,
  });
  dom.window.eval(dom.window.document.scripts[0].text);
  return { dom, handleIntersection: await observer.promise };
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
    indexSend.mockReset().mockResolvedValue({});
    runBotSend.mockReset().mockResolvedValue({});
    invocationSend.mockReset().mockResolvedValue({});
    statsSend.mockReset().mockResolvedValue({});
    overviewSend.mockReset().mockResolvedValue({});
    cacheSend.mockReset().mockResolvedValue({});
    summarySend.mockReset().mockResolvedValue({});
    wait.mockClear();
    callWiki.mockReset();
    wikiActor.mockClear();
    fetchWiki = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Public lookup unavailable'));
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
      await expect(withRun('host/path', () => {})).rejects.toThrow('runId');
      await expect(withRun(123, () => {})).rejects.toThrow('runId');
      await expect(withRun('double__underscore', () => {})).rejects.toThrow('runId');
    });

    it('can mark a partial run as failed without discarding its result', async () => {
      markRunFailed();

      await expect(withRun(runId, () => {
        markRunFailed();
        return { failed: 1 };
      })).resolves.toStrictEqual({ failed: 1 });
      expect(JSON.parse(invocationSend.mock.calls.at(-1)?.[0].input.Item.invocation.S).status).toBe('failed');

      await withRun('next-run', () => undefined);

      expect(JSON.parse(invocationSend.mock.calls.at(-1)?.[0].input.Item.invocation.S).status).toBe('completed');
    });

    it('preserves section and summary text and recognizes only complete run markers', () => {
      const summary = '/* כותרת */  שינוי טקסט';
      const stamped = addRunMarker(summary, runId, 'sapper-runs', site);

      expect([
        stamped,
        withoutRunMarker(stamped),
        withoutRunMarker('old summary'),
        summaryRunId(stamped),
        summaryRunId(undefined),
        summaryRunId(marker.slice(0, -1)),
        addRunMarker('', runId, 'sapper-runs', site),
      ]).toStrictEqual([
        `${summary} · ${marker}`, summary, 'old summary', runId, undefined, undefined, marker,
      ]);
      expect(() => addRunMarker('', runId, 'invalid/wiki')).toThrow('RUN_HISTORY_TOOL_NAME');

      const clipped = addRunMarker('🌊'.repeat(500), runId, 'sapper-runs', site);

      expect({
        length: [...clipped].length, suffix: clipped.endsWith(` · ${marker}`),
      }).toStrictEqual({ length: 500, suffix: true });
      expect(addRunMarker(`/* ${'X'.repeat(500)} */ change`, runId, 'sapper-runs', site)).toBe(`change · ${marker}`);
      expect(withoutRunMarker(addRunMarker('/* section */', runId, 'sapper-runs'))).toBe('/* section */');
    });

    it('uses an English marker for Wikidata and recognizes both languages', () => {
      const englishMarker = `[[:toolforge:sapper-runs/run/${runId}|Run details]]`;
      const summary = '/* wbsetclaim-update:2||1 */ Update elevation';
      const stamped = addRunMarker(summary, runId, 'sapper-runs', 'www.wikidata.org');

      expect([
        stamped,
        summaryRunId(stamped),
        withoutRunMarker(stamped),
        summaryRunId(englishMarker.slice(0, -1)),
        summaryRunId(`${summary} · ${marker}`),
        withoutRunMarker(`${summary} · ${marker}`),
        addRunMarker(summary, runId, 'sapper-runs', site),
      ]).toStrictEqual([
        `${summary} · ${englishMarker}`, runId, summary, undefined, runId, summary, `${summary} · ${marker}`,
      ]);
    });

    it.each([
      ['he.wikipedia.org', 'פרטי הריצה'],
      ['he.wiktionary.org', 'פרטי הריצה'],
      ['he.wikisource.org', 'פרטי הריצה'],
      ['commons.wikimedia.org', 'Run details'],
      ['en.wikipedia.org', 'Run details'],
      ['de.wikipedia.org', 'Run details'],
      [undefined, 'Run details'],
    ])('chooses the marker language for %s', (wiki, label) => {
      const stamped = addRunMarker('Change', runId, 'sapper-runs', wiki);

      expect(stamped).toBe(`Change · [[:toolforge:sapper-runs/run/${runId}|${label}]]`);
      expect(summaryRunId(stamped)).toBe(runId);
      expect(withoutRunMarker(stamped)).toBe('Change');
    });

    it.each([
      ['www.wikidata.org', 'wbsetclaim'],
      ['commons.wikimedia.org', 'edit'],
    ])('stamps %s writes with an English link without mutating the original parameters', async (wiki, action) => {
      const summary = '/* wbsetclaim-update:2||1 */ Update elevation';
      const englishMarker = `[[:toolforge:sapper-runs/run/${runId}|Run details]]`;
      const result = await withRun(runId, () => {
        const params = new URLSearchParams({ action, summary });
        const request = trackWrite(`https://${wiki}/w/api.php`, '', 'POST', params, wikiActor);
        return [request?.params.get('summary'), params.get('summary')];
      });

      expect(result).toStrictEqual([`${summary} · ${englishMarker}`, summary]);
    });

    it('recognizes and removes the old linked marker at the start or after a section', () => {
      expect([
        summaryRunId(legacyMarker),
        summaryRunId(legacyMarker.replace(`ריצה ${runId}`, 'ריצה other')),
        withoutRunMarker(`/* section */ ${legacyMarker} change`),
      ]).toStrictEqual([runId, undefined, '/* section */ change']);
    });

    it('uses the appended link if the original summary already mentions another run', () => {
      const original = 'Reverted [ריצה previous-run]';
      const stamped = addRunMarker(original, runId, 'sapper-runs');

      expect(summaryRunId(stamped)).toBe(runId);
      expect(withoutRunMarker(stamped)).toBe(original);
    });

    it('stamps successful writes and saves results in the background without looking up the username', async () => {
      callWiki.mockImplementation(async ({ data }) => ({
        data: { edit: { result: 'Success', newrevid: Number(data.get('title')), newtimestamp: time } },
      }));
      const api = WikiApi(BaseWikiApi({ baseUrl: apiUrl, userName: 'Bot', password: 'not-a-real-password' }));
      const outcome = await withRun(runId, async () => {
        await Promise.all(Array.from({ length: 101 }, (_, i) => api.edit(String(i + 1), 'Change text', 'Content', 1)));
        return dynamoSend.mock.calls.length;
      });

      expect(outcome).toBeLessThan(5);
      expect(callWiki.mock.calls.map(([req]) => req.data.get('summary'))).toStrictEqual(
        Array(101).fill(`Change text · ${marker}`),
      );
      expect(fetchWiki).toHaveBeenCalledTimes(5);
      expect(dynamoSend.mock.calls.map(([cmd]) => unpack(cmd.input.Item).length)).toStrictEqual([25, 25, 25, 25, 1]);
    });

    it('indexes a run globally and for its bot once even when it writes multiple action batches', async () => {
      process.env.AWS_LAMBDA_FUNCTION_NAME = 'Archive-function';
      await withRun(runId, () => {
        const request = trackWrite(apiUrl, '?action=edit', 'post', new URLSearchParams(), wikiActor);
        const revisionIds = Array.from({ length: 26 }, (_, i) => i + 1);
        revisionIds.forEach((newrevid) => request?.recordResult({ edit: { newrevid } }));
      }, { botName: 'Archive bot' });

      expect(indexSend).toHaveBeenCalledTimes(1);

      const [claim, listing, botRun, bot] = indexSend.mock.calls[0][0].input.TransactItems;

      expect(claim.Put).toMatchObject({
        Item: {
          runId: indexPartition,
          action: { S: `id#${runId}` },
          botId: { S: 'archive-function' },
          botName: { S: 'Archive bot' },
        },
        ConditionExpression: 'attribute_not_exists(runId)',
      });
      expect(listing.Put.Item).toStrictEqual({
        runId: indexPartition, action: { S: indexCursor }, botName: { S: 'Archive bot' },
      });
      expect(botRun.Put.Item).toStrictEqual({
        runId: { S: '!bot#archive-function' }, action: { S: indexCursor }, botName: { S: 'Archive bot' },
      });
      expect(bot.Put.Item).toStrictEqual({
        runId: { S: '!bots' }, action: { S: 'archive-function' }, botName: { S: 'Archive bot' },
      });
    });

    it('indexes distinct logical bots in the same Lambda and records the execution metadata on failure', async () => {
      process.env.AWS_LAMBDA_FUNCTION_NAME = 'shared-function';
      const record = () => {
        trackWrite(apiUrl, '?action=edit', 'post', new URLSearchParams(), wikiActor)
          ?.recordResult({ edit: { newrevid: 81, newtimestamp: time } });
      };

      await expect(withRun('first', () => {
        record();
        throw new Error('after edit');
      }, { botId: 'logical-first', botName: 'First bot', executionId: 'batch' })).rejects.toThrow('after edit');

      await withRun('second', record, { botId: 'logical-second', botName: 'Second bot', executionId: 'batch' });

      expect(dynamoSend.mock.calls.map(([{ input }]) => input.Item.runId.S)).toStrictEqual(['first', 'second']);
      expect(indexSend.mock.calls.map(([{ input }]) => input.TransactItems[0].Put.Item)).toStrictEqual([
        expect.objectContaining({ botId: { S: 'logical-first' }, executionId: { S: 'batch' } }),
        expect.objectContaining({ botId: { S: 'logical-second' }, executionId: { S: 'batch' } }),
      ]);
      expect(indexSend.mock.calls.map(([{ input }]) => input.TransactItems[2].Put.Item.runId.S))
        .toStrictEqual(['!bot#logical-first', '!bot#logical-second']);
    });

    it('validates the explicit identity and opens a separate nested logical run', async () => {
      await expect(withRun(runId, () => {}, { botId: 'Bad' })).rejects.toThrow('Invalid botId');
      await expect(withRun(runId, () => {}, { executionId: 'bad/id' })).rejects.toThrow('Invalid executionId');

      await withRun(runId, async () => {
        await withRun(undefined, () => expect(currentRun()?.id).not.toBe(runId), { botId: 'inner' });

        expect(currentRun()?.id).toBe(runId);
      });

      expect(currentRun()).toBeUndefined();
    });

    it('does not add an index entry for a run with no recorded actions', async () => {
      await withRun(runId, () => {});

      expect(indexSend).not.toHaveBeenCalled();
    });

    it('keeps the first index entry when a run ID is reused', async () => {
      indexSend.mockRejectedValueOnce(new IndexCanceled([{ Code: 'ConditionalCheckFailed' }]));

      await expect(indexRun({ id: runId, startedAt: indexTime }, 'history')).resolves.toBe(false);
    });

    it.each([
      new Error('Request failed'), new IndexCanceled(), new IndexCanceled([]),
      new IndexCanceled([{ Code: 'ProvisionedThroughputExceeded' }]),
    ])('reports an unsuccessful run indexing attempt (%s)', async (error) => {
      indexSend.mockRejectedValueOnce(error);

      await expect(indexRun({ id: runId, startedAt: indexTime }, 'history')).rejects.toBe(error);
    });

    it('shares a pending username lookup across concurrent runs using the same authenticated client', async () => {
      const usernameResponse = Promise.withResolvers<{ data: object }>();
      const byAction: Record<string, unknown> = {
        query: usernameResponse.promise, protect: { data: { protect: {} } },
      };
      callWiki.mockImplementation(async ({ url }) => byAction[String(new URL(url).searchParams.get('action'))]);
      fetchWiki.mockImplementation(async (url) => {
        const params = new URL(String(url)).searchParams;

        expect(params.get('leuser')).toBe('Actual wiki account');
        expect(params.get('letype')).toBe('protect');

        return json({ query: { logevents: [{ logid: log.id, timestamp: time, comment: marker }] } });
      });
      const api = WikiApi(BaseWikiApi({ baseUrl: apiUrl, userName: 'Login@BotPassword', password: 'not-a-real-password' }));
      const runs = [0, 1, 2].map(() => withRun(runId, () => api.protect('Page', 'edit=sysop', 'infinite', 'Reason')));
      for (let step = 0; step < 12; step += 1) await Promise.resolve();

      expect(callWiki.mock.calls.filter(([req]) => req.url.includes('meta=userinfo'))).toHaveLength(1);

      usernameResponse.resolve({ data: { query: { userinfo: { name: 'Actual wiki account' } } } });
      await Promise.all(runs);

      expect(callWiki).toHaveBeenCalledTimes(4);
      expect(dynamoSend).toHaveBeenCalledTimes(3);
    });

    it('retries username lookup after failure without failing the wiki action', async () => {
      const warning = jest.spyOn(logger, 'logWarning').mockImplementation(() => {});
      callWiki.mockResolvedValueOnce({ data: { protect: {} } })
        .mockResolvedValueOnce({ data: { query: { userinfo: {} } } })
        .mockResolvedValueOnce({ data: { protect: {} } })
        .mockResolvedValueOnce({ data: { query: { userinfo: { name: 'Bot' } } } });
      fetchWiki.mockResolvedValueOnce(json({
        query: { logevents: [{ logid: log.id, timestamp: time, comment: marker }] },
      }));
      const api = WikiApi(BaseWikiApi({ baseUrl: apiUrl, userName: 'Bot', password: 'not-a-real-password' }));
      await withRun(runId, () => api.protect('Page', 'edit=sysop', 'infinite', 'Reason'));
      await withRun(runId, () => api.protect('Page', 'edit=sysop', 'infinite', 'Reason'));

      expect(callWiki).toHaveBeenCalledTimes(4);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('authenticated username'));
      expect(dynamoSend).toHaveBeenCalledTimes(1);
    });

    it('recognizes plain run IDs and strips them for summary matching', () => {
      const stamped = `${plainMarker} שינוי טקסט`;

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

      expect(trackWrite(apiUrl, '?action=edit', 'post', data, wikiActor)).toBeUndefined();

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

    it('indexes actions without adding a marker to request summaries or log reasons', async () => {
      delete process.env.RUN_HISTORY_TOOL_NAME;
      await withRun(runId, () => {
        const entries = [
          ['edit', 'summary', { edit: { newrevid: edit.id, newtimestamp: time } }],
          ['delete', 'reason', { delete: { logid: log.id } }],
          ['rollback', 'summary', { rollback: { revid: 27 } }],
          ['discussiontoolsedit', 'summary', { discussiontoolsedit: { newrevid: 30 } }],
          ['discussiontoolsedit', 'summary', { discussiontoolsedit: { nochange: '' } }],
          ['discussiontoolsedit', 'summary', { discussiontoolsedit: { result: 'Failure' } }],
          ['wbsetclaim', 'summary', { pageinfo: { lastrevid: 42 } }],
          ['edit', 'summary', { edit: { nochange: '', newrevid: 999 } }],
          ['edit', 'summary', { edit: {} }],
        ] as const;
        entries.forEach(([action, field, response]) => {
          const data = new URLSearchParams({ [field]: 'Change' });
          const tracked = trackWrite(apiUrl, `?action=${action}`, 'POST', data, wikiActor);

          expect(tracked?.params).toBe(data);
          expect(data.get(field)).toBe('Change');

          tracked?.recordResult(response);
        });
      });

      expect(wikiActor).not.toHaveBeenCalled();
      expect(unpack(dynamoSend.mock.calls[0][0].input.Item)).toStrictEqual([
        `${time}#${site}#log#13`, cursor, `${time}#${site}#edit#42`, `${time}#${site}#edit#30`,
        `${time}#${site}#edit#27`,
      ]);
    });

    it('leaves the summary unchanged locally without a table or a wiki account lookup', async () => {
      delete process.env.RUN_HISTORY_TABLE;
      callWiki.mockResolvedValue({ data: { edit: { result: 'Success', newrevid: edit.id } } });
      const api = WikiApi(BaseWikiApi({ baseUrl: apiUrl, userName: 'Bot', password: 'not-a-real-password' }));
      await withRun(runId, () => api.edit('Page', 'Change', 'Content', 1));

      expect(callWiki).toHaveBeenCalledTimes(1);
      expect(callWiki.mock.calls[0][0].data.get('summary')).toBe('Change');
      expect(dynamoSend).not.toHaveBeenCalled();
    });

    it('leaves failed edits out and flushes completed writes even when the bot throws', async () => {
      callWiki
        .mockResolvedValueOnce({ data: { edit: { result: 'Success', newrevid: edit.id, newtimestamp: time } } })
        .mockResolvedValueOnce({ data: { error: { code: 'editconflict' } } });
      const api = WikiApi(BaseWikiApi({ baseUrl: apiUrl, userName: 'Bot', password: 'not-a-real-password' }));

      await expect(withRun(runId, async () => {
        await api.edit('Page', 'Change', 'Content', 1);
        await api.edit('Other', 'Change', 'Content', 1);
      })).rejects.toThrow('Failed to perform action');

      expect(unpack(dynamoSend.mock.calls[0][0].input.Item)).toStrictEqual([cursor]);
    });

    const callbackError = new Error('Bot failed');
    const logCases = [
      {
        tool: '', finish: () => 'done', outcome: 'done', summary: 'לוג ריצה: Test',
      },
      {
        tool: 'sapper-runs', finish: () => Promise.reject(callbackError), outcome: callbackError, summary: `לוג ריצה: Test · ${marker}`,
      },
    ];

    it.each(logCases)('indexes the diagnostic edit in the same run with tool="$tool"', async ({
      tool, finish, outcome, summary,
    }) => {
      process.env.RUN_HISTORY_TOOL_NAME = tool;
      callWiki
        .mockResolvedValueOnce({ data: { edit: { newrevid: edit.id, newtimestamp: time } } })
        .mockResolvedValueOnce({ data: { query: { pages: { 1: { revisions: [{ revid: 90 }] } } } } })
        .mockResolvedValueOnce({ data: { edit: { newrevid: 91, newtimestamp: time } } });
      const api = WikiApi(BaseWikiApi({ baseUrl: apiUrl, userName: 'Bot', password: 'not-a-real-password' }));
      const run = botLoggerDecorator(async () => {
        await api.edit('Page', 'Change', 'Content', 1);
        logger.logInfo('Run diagnostics');
        return finish();
      }, { botName: 'Test', wikiApi: api });

      await expect(run({ runId }).catch((error) => error)).resolves.toBe(outcome);

      const [diagnostic] = callWiki.mock.calls[2];
      const items = dynamoSend.mock.calls.map(([put]) => put.input.Item);

      expect(diagnostic.data.get('summary')).toBe(summary);
      expect(items.map((item) => [item.runId.S, item.botName.S])).toStrictEqual([[runId, 'Test'], [runId, 'Test']]);
      expect(items.flatMap(unpack)).toStrictEqual([cursor, `${time}#${site}#edit#91`]);
    });

    it('includes a history write warning in the diagnostic edit once', async () => {
      const warning = jest.spyOn(logger, 'logWarning');
      dynamoSend.mockRejectedValueOnce(new Error('table unavailable'));
      callWiki
        .mockResolvedValueOnce({ data: { edit: { newrevid: edit.id, newtimestamp: time } } })
        .mockResolvedValueOnce({ data: { query: { pages: { 1: { revisions: [{ revid: 90 }] } } } } })
        .mockResolvedValueOnce({ data: { edit: { newrevid: 91, newtimestamp: time } } });
      const api = WikiApi(BaseWikiApi({ baseUrl: apiUrl, userName: 'Bot', password: 'not-a-real-password' }));
      const run = botLoggerDecorator(() => api.edit('Page', 'Change', 'Content', 1), { botName: 'Test', wikiApi: api });
      await run({ runId });

      expect(callWiki.mock.calls[2][0].data.get('text')).toContain('table unavailable');
      expect(warning).toHaveBeenCalledTimes(1);
      expect(unpack(dynamoSend.mock.calls[1][0].input.Item)).toStrictEqual([`${time}#${site}#edit#91`]);
    });

    it('reports a failed history write without replacing the bot result', async () => {
      const warning = jest.spyOn(logger, 'logWarning').mockImplementation(() => {});
      dynamoSend.mockRejectedValueOnce(new Error('table unavailable'));

      await expect(withRun(runId, () => {
        const tracked = trackWrite(apiUrl, '?action=edit', 'post', new URLSearchParams(), wikiActor);
        tracked?.recordResult({ edit: { newrevid: 81, newtimestamp: time } });
        return 'success';
      })).resolves.toBe('success');

      expect(warning).toHaveBeenCalledWith(expect.stringContaining('table unavailable'));
    });

    it('does not index unsupported hosts or publish a link for an invalid tool', async () => {
      process.env.RUN_HISTORY_TOOL_NAME = 'bad/tool';
      await withRun(runId, () => {
        const data = new URLSearchParams();
        const unsupported = ['http://he.wikipedia.org', 'https://example.com'].map((host) => (
          trackWrite(`${host}/w/api.php`, '?action=edit', 'post', data, wikiActor)
        ));
        const invalidTool = trackWrite(apiUrl, '?action=edit', 'post', data, wikiActor);

        expect(unsupported).toStrictEqual([undefined, undefined]);
        expect(invalidTool?.params.has('summary')).toBe(false);
      });

      expect(dynamoSend).not.toHaveBeenCalled();
    });
  });

  describe('extended run history', () => {
    it('measures UTF-8 edits from existing revision reads and verifies the delta using the public revision size', async () => {
      callWiki.mockResolvedValueOnce({
        data: {
          query: {
            pages: { 1: { revisions: [{ revid: 80, size: 4, slots: { main: { '*': 'אב' } } }] } },
          },
        },
      }).mockResolvedValueOnce({
        data: {
          edit: {
            oldrevid: 80, newrevid: 81, pageid: 7, newtimestamp: time,
          },
        },
      });
      const api = WikiApi(BaseWikiApi({ baseUrl: apiUrl, userName: 'Bot', password: 'not-a-real-password' }));
      await withRun(runId, async () => {
        const old = await api.articleContent('Page');
        await api.edit('Page', 'Change', `${old.content}ג`, old.revid);
      });

      expect({
        calls: callWiki.mock.calls.length,
        props: new URL(callWiki.mock.calls[0][0].url).searchParams.get('rvprop'),
      }).toMatchObject({ calls: 2, props: expect.stringContaining('size') });

      const item = dynamoSend.mock.calls[0][0].input.Item;
      dynamoSend.mockResolvedValueOnce({ Items: [item] });
      const { actions } = await loadActions(runId, undefined, 'history');

      expect(actions).toStrictEqual([{
        ...edit, pageId: 7, oldSize: 4, sizeDiff: 2, estimated: true,
      }]);

      fetchWiki.mockResolvedValueOnce(json({
        query: {
          pages: [{
            title: 'Page',
            pageid: 7,
            revisions: [{
              revid: 81, parentid: 80, size: 9, comment: `Change · ${marker}`,
            }],
          }],
        },
      }));

      await expect(visibleActions(actions)).resolves.toMatchObject([{ summary: 'Change', sizeDiff: 5, estimated: false }]);

      const summary = JSON.parse(invocationSend.mock.calls.at(-1)?.[0].input.Item.invocation.S);

      expect({ summary, calls: fetchWiki.mock.calls.length }).toMatchObject({
        calls: 2,
        summary: {
          status: 'completed',
          apiRequests: 2,
          stats: {
            edits: 1, editsWithPage: 1, pages: 1, editsWithSize: 1, bytesAdded: 2, estimatedSizes: 1,
          },
        },
      });

      summarySend.mockResolvedValueOnce({ Items: [{ stats: { S: JSON.stringify(summary.stats) } }] });
      const result = await loadRunStats(runId, 'history');

      expect({ result, calls: overviewSend.mock.calls.length }).toStrictEqual({
        result: { stats: summary.stats, partial: false }, calls: 0,
      });
    });

    it('captures public details during new runs and only looks up unresolved actions on first viewing', async () => {
      const data = new URLSearchParams({ title: 'Page', summary: 'Change' });
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          pages: [{
            title: 'Page',
            pageid: 7,
            revisions: [{
              revid: 81, parentid: 0, size: 9, comment: 'Published summary',
            }],
          }],
        },
      }));
      await withRun(runId, () => {
        const tracked = trackWrite(apiUrl, '?action=edit', 'post', data, wikiActor);
        tracked?.recordResult({ edit: { newrevid: 81, oldrevid: 0, newtimestamp: time } });
        tracked?.recordResult({ edit: { newrevid: 82, newtimestamp: time } });
      });
      const item = dynamoSend.mock.calls[0][0].input.Item;

      expect({
        captured: Boolean(item.capturedDetails),
        stats: JSON.parse(invocationSend.mock.calls.at(-1)?.[0].input.Item.invocation.S).stats,
      }).toMatchObject({ captured: true, stats: { edits: 2, pages: 1, bytesAdded: 9 } });

      dynamoSend.mockResolvedValueOnce({ Items: [item] });
      fetchWiki.mockResolvedValueOnce(json({ query: { pages: [] } }));
      const first = await loadPublicActions(runId, undefined, 'history', visibleActions);

      expect(first).toMatchObject({
        visible: [{ id: 81, title: 'Page', summary: 'Published summary' }], missingCount: 1,
      });
      expect(new URL(String(fetchWiki.mock.calls[1][0])).searchParams.get('revids')).toBe('82');

      const update = cacheSend.mock.calls[0][0].input.TransactItems[0].Update;
      const cached = { ...item, publicDetails: update.ExpressionAttributeValues[':details'] };
      dynamoSend.mockResolvedValueOnce({ Items: [cached] });

      await expect(loadPublicActions(runId, undefined, 'history', visibleActions)).resolves.toStrictEqual(first);
      expect(fetchWiki).toHaveBeenCalledTimes(2);
    });

    it('saves fully captured batches without requiring any site lookup', async () => {
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          logevents: [{
            logid: 13, title: 'Page', comment: 'Reason', action: 'delete',
          }],
        },
      }));
      await withRun(runId, () => {
        trackWrite(apiUrl, '?action=delete', 'post', new URLSearchParams(), wikiActor)
          ?.recordResult({ delete: { logid: 13 } });
      });
      const item = dynamoSend.mock.calls[0][0].input.Item;

      expect(item.publicDetails).toBeDefined();

      dynamoSend.mockResolvedValueOnce({ Items: [item] });
      const result = await view(urlEvent);

      expect(result.body).toContain('Reason');
      expect(result.body).not.toContain('חלק מהפעולות שתועדו');
      expect(fetchWiki).toHaveBeenCalledTimes(1);
    });

    it('persists public details and missing revisions, then loads without contacting Wikimedia', async () => {
      const missing = { ...edit, id: 82 };
      await storeActions(runId, [edit, missing], 'history');
      const item = dynamoSend.mock.calls[0][0].input.Item;
      dynamoSend.mockResolvedValueOnce({ Items: [item] });
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          pages: [{
            title: 'Page',
            pageid: 7,
            revisions: [{
              revid: 81, parentid: 80, size: 9, comment: 'Change',
            }],
          }],
        },
      })).mockResolvedValueOnce(json({
        query: { pages: [{ revisions: [{ revid: 80, size: 12 }] }] },
      }));
      const first = await loadPublicActions(runId, undefined, 'history', visibleActions);

      expect({ visible: first.visible, parents: new URL(String(fetchWiki.mock.calls[1][0])).searchParams.get('revids') }).toMatchObject({
        visible: [{
          id: 81, oldSize: 12, sizeDiff: -3, estimated: false,
        }],
        parents: '80',
      });

      const update = cacheSend.mock.calls[0][0].input.TransactItems[0].Update;
      const cached = { ...item, publicDetails: update.ExpressionAttributeValues[':details'] };
      dynamoSend.mockResolvedValueOnce({ Items: [cached] });

      const loaded = await loadPublicActions(runId, undefined, 'history', visibleActions);

      expect(JSON.stringify(loaded)).toBe(JSON.stringify(first));
      expect([fetchWiki.mock.calls.length, cacheSend.mock.calls.length]).toStrictEqual([2, 1]);

      summarySend.mockResolvedValueOnce({ Items: [{ version: { N: '2' } }] });
      overviewSend.mockResolvedValueOnce({ Items: [cached] });
      const result = await loadRunStats(runId, 'history');

      expect({
        stats: result.stats, condition: summarySend.mock.calls.at(-1)?.[0].input.ConditionExpression,
      }).toMatchObject({
        stats: { edits: 2, editsWithSize: 1, bytesRemoved: 3 }, condition: '#version = :version',
      });

      summarySend.mockResolvedValueOnce({ Items: [{ stats: { S: JSON.stringify(result.stats) } }] });
      const again = await loadRunStats(runId, 'history');

      expect({ again, calls: overviewSend.mock.calls.length }).toStrictEqual({ again: result, calls: 1 });
    });

    it('corrects previously cached redirect moves and stale summaries without contacting Wikimedia', async () => {
      const normal = { ...log, operation: 'move' as const };
      const redirect = { ...log, id: 14 };
      const other = { ...log, id: 15 };
      const publicDetails = [
        { ...other, label: 'פעולת יומן' },
        { ...redirect, label: 'העברה' },
        { ...normal, label: 'העברה' },
      ];
      await storeActions(runId, [normal, redirect, other], 'history');
      const item = {
        ...dynamoSend.mock.calls[0][0].input.Item,
        publicDetails: { B: deflateRawSync(JSON.stringify(publicDetails)) },
      };
      const oldStats = summarize([normal, redirect, other]);
      dynamoSend.mockResolvedValueOnce({ Items: [item] });
      summarySend.mockResolvedValueOnce({ Items: [{ stats: { S: JSON.stringify(oldStats) }, version: { N: '3' } }] });
      overviewSend.mockResolvedValueOnce({ Items: [item] });

      const actions = await loadPublicActions(runId, undefined, 'history', visibleActions);
      const result = await loadRunStats(runId, 'history');

      expect(actions.visible.map(({ operation }) => operation)).toStrictEqual([undefined, 'move', 'move']);
      expect(result).toMatchObject({ stats: { moves: 2, otherLogs: 1 }, partial: false });

      const saved = summarySend.mock.calls.at(-1)?.[0].input.ExpressionAttributeValues;

      expect(saved).toMatchObject({ ':schema': { N: '2' }, ':version': { N: '3' } });

      summarySend.mockResolvedValueOnce({ Items: [{ stats: saved[':stats'], statsSchema: saved[':schema'] }] });
      const again = await loadRunStats(runId, 'history');

      expect({ again, scans: overviewSend.mock.calls.length }).toStrictEqual({ again: result, scans: 1 });
      expect(fetchWiki).not.toHaveBeenCalled();
    });

    it('classifies a move over a redirect as a normal move during public lookup', async () => {
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          logevents: [{
            logid: log.id, title: 'Moved', action: 'move_redir', comment: marker,
          }],
        },
      }));
      const actions = await visibleActions([log]);

      expect(actions).toMatchObject([{ operation: 'move', label: 'העברה' }]);
      expect(summarize(actions)).toMatchObject({ moves: 1, otherLogs: 0 });
    });

    it('does not cache temporary Wiki failures and tolerates a concurrent cache fill', async () => {
      const item = { action: { S: cursor } };
      dynamoSend.mockResolvedValue({ Items: [item] });
      fetchWiki.mockRejectedValueOnce(new Error('temporary'));

      await expect(loadPublicActions(runId, undefined, 'history', visibleActions)).rejects.toThrow('temporary');
      expect(cacheSend).not.toHaveBeenCalled();

      fetchWiki.mockImplementation(async () => json({ query: {} }));
      cacheSend.mockRejectedValueOnce(new IndexCanceled([{ Code: 'ConditionalCheckFailed' }]));

      await expect(loadPublicActions(runId, undefined, 'history', visibleActions)).resolves.toMatchObject({ visible: [] });

      cacheSend.mockRejectedValueOnce(new Error('write failure'));

      await expect(loadPublicActions(runId, undefined, 'history', visibleActions)).rejects.toThrow('write failure');
    });

    it('does not cache stale aggregates when a writer invalidates the summary during a scan', async () => {
      overviewSend.mockResolvedValue({ Items: [{ action: { S: cursor } }] });
      summarySend.mockResolvedValueOnce({}).mockRejectedValueOnce(new IndexCanceled());

      await expect(loadRunStats(runId, 'history')).resolves.toMatchObject({ partial: true });

      summarySend.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('write failure'));

      await expect(loadRunStats(runId, 'history')).rejects.toThrow('write failure');
    });

    it('keeps an estimated delta when the parent is unavailable and derives old size from a recorded exact delta', async () => {
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          pages: [{
            title: 'Page',
            revisions: [
              {
                revid: 81, parentid: 80, size: 10, comment: '',
              },
              {
                revid: 82, parentid: 79, size: 10, comment: '',
              },
            ],
          }],
        },
      })).mockResolvedValueOnce(json({}));
      const actions = await visibleActions([
        { ...edit, sizeDiff: 5, estimated: true },
        { ...edit, id: 82, sizeDiff: 2 },
      ]);

      expect(actions).toMatchObject([
        { oldSize: undefined, sizeDiff: 5, estimated: true },
        { oldSize: 8, sizeDiff: 2, estimated: false },
      ]);
    });

    it('marks the run summary partial when an aggregate write races with an action write', async () => {
      overviewSend.mockResolvedValueOnce({ Items: [{ action: { S: cursor } }] });
      summarySend.mockResolvedValueOnce({}).mockRejectedValueOnce(new IndexCanceled());
      const response = await view(urlEvent);

      expect(response.body).toContain('הסיכום עשוי להיות חלקי');
    });

    it('keeps distinct invocation records and deduplicates the logical run across repeated IDs', async () => {
      const write = (id: number) => {
        trackWrite(apiUrl, '?action=edit', 'post', new URLSearchParams({ text: 'א' }), wikiActor)
          ?.recordResult({
            edit: {
              newrevid: id, oldrevid: 0, pageid: 7, newtimestamp: time,
            },
          });
      };

      await expect(withRun(runId, () => {
        write(81);
        throw new Error('failed');
      })).rejects.toThrow('failed');

      indexSend.mockRejectedValueOnce(new IndexCanceled([{ Code: 'ConditionalCheckFailed' }]));
      runBotSend.mockResolvedValueOnce({ Items: [{ startedAt: { S: indexTime } }] });
      await withRun(runId, () => {
        write(81);
        write(82);
      });
      const invocations = invocationSend.mock.calls.filter(([{ input }]) => input.Item)
        .map(([{ input }]) => input.Item).filter((item) => JSON.parse(item.invocation.S).finishedAt);

      expect(new Set(invocations.map((item) => item.action.S)).size).toBe(2);
      expect(invocations.map((item) => JSON.parse(item.invocation.S).status)).toStrictEqual(['failed', 'completed']);
      expect(statsSend.mock.calls.at(-1)?.[0].input.UpdateExpression).toContain('REMOVE #stats');

      invocationSend.mockResolvedValueOnce({ Items: invocations });

      await loadInvocations(runId, 'history');

      overviewSend.mockResolvedValueOnce({ Items: dynamoSend.mock.calls.map(([{ input }]) => input.Item) });

      await expect(loadRunStats(runId, 'history')).resolves.toMatchObject({
        stats: {
          edits: 2, creations: 2, pages: 1, bytesAdded: 4,
        },
        partial: false,
      });
    });

    it('records a no-op invocation without adding a run index entry', async () => {
      await withRun(runId, () => {
        trackWrite(apiUrl, '?action=edit', 'post', new URLSearchParams(), wikiActor)
          ?.recordResult({ edit: { nochange: '' } });
      });
      const item = invocationSend.mock.calls[0][0].input.Item;

      expect(JSON.parse(item.invocation.S)).toMatchObject({ noChanges: 1, status: 'completed', stats: { edits: 0 } });
      expect(indexSend).not.toHaveBeenCalled();
    });

    it('suppresses hidden sizes, reports new pages and enriches public log details', async () => {
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          pages: [{
            title: 'Page',
            revisions: [
              {
                revid: 81, comment: marker, parentid: 0, size: 12,
              },
              {
                revid: 82, comment: 'Hidden', texthidden: true, size: 8,
              },
            ],
          }],
        },
      })).mockResolvedValueOnce(json({
        query: {
          logevents: [
            {
              logid: 13, title: 'Moved', action: 'move', comment: 'Reason', params: { target_title: 'Destination' },
            },
            {
              logid: 14,
              title: 'Protected',
              action: 'protect',
              comment: '',
              params: {
                details: [{ type: 'edit', level: 'sysop', expiry: 'infinity' }],
              },
            },
            {
              logid: 15, title: 'Hidden', actionhidden: true, comment: 'Reason',
            },
          ],
        },
      }));
      const result = await visibleActions([
        edit, { ...edit, id: 82, sizeDiff: 4 }, log, { ...log, id: 14 }, { ...log, id: 15 },
      ]);

      expect(result).toMatchObject([
        { label: 'יצירה', sizeDiff: 12, summary: '' },
        { size: undefined, sizeDiff: undefined },
        { summary: 'Reason', details: ['יעד: Destination'] },
        { details: ['edit: sysop · תפוגה: ללא הגבלה'] },
      ]);
    });
  });

  describe('extended metadata edge cases', () => {
    it('handles already requested size, unsupported queries, and missing revision metadata', async () => {
      const size = await withRun(runId, () => {
        const query = '?action=query&rvprop=content%7Csize';

        expect([
          trackRead('http://he.wikipedia.org/w/api.php', query),
          trackRead('https://example.com/w/api.php', query),
          trackRead(apiUrl, '?action=query'),
          trackRead(apiUrl, '?action=parse&rvprop=content'),
          trackRead(apiUrl, query, 'POST'),
        ]).toStrictEqual(Array(5).fill(undefined));

        const reading = trackRead(apiUrl, query);

        expect(reading?.path).toBe(query);

        reading?.record({});
        reading?.record({
          query: {
            pages: {
              1: {},
              2: { revisions: [{ revid: 5 }, { size: 2 }, { revid: 6, size: 3, texthidden: true }] },
            },
          },
        });

        return currentRun()?.writer?.getSize(site, 6);
      });

      expect(size).toBeUndefined();
    });

    it('deduplicates actions and prefers verified deltas even when estimated copies arrive later', () => {
      const actions = [
        { ...edit, pageId: 1, sizeDiff: -6 }, {
          ...edit, pageId: 1, sizeDiff: 10, estimated: true,
        },
        {
          ...edit, id: 82, sizeDiff: 1, estimated: true,
        }, { ...edit, id: 82, sizeDiff: 7 },
        { ...log, operation: 'unprotect' as const }, { ...log, id: 14 },
      ];

      expect(summarize(actions)).toMatchObject({
        edits: 2,
        bytesRemoved: 6,
        bytesAdded: 7,
        estimatedSizes: 0,
        unprotections: 1,
        otherLogs: 1,
      });
    });

    it('requests sizediff on an existing fallback and records unprotection', async () => {
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          usercontribs: [{
            revid: 82, timestamp: time, comment: marker, sizediff: -28, pageid: 23,
          }],
        },
      }));
      await withRun(runId, () => {
        trackWrite(apiUrl, '?action=protect', 'post', new URLSearchParams({ protections: 'edit=all|move=' }), wikiActor)
          ?.recordResult({ protect: { logid: 13 } });
        trackWrite(apiUrl, '?action=discussiontoolsedit', 'post', new URLSearchParams(), wikiActor)
          ?.recordResult({ discussiontoolsedit: {} });
      });

      expect(new URL(String(fetchWiki.mock.calls[0][0])).searchParams.get('ucprop')).toContain('sizediff');
      expect(JSON.parse(invocationSend.mock.calls.at(-1)?.[0].input.Item.invocation.S).stats)
        .toMatchObject({ unprotections: 1, bytesRemoved: 28, estimatedSizes: 0 });
    });

    it('renders a run with multiple invocation statuses, estimates, and an unbounded summary', async () => {
      const actions = [
        {
          ...edit, id: 81, pageId: 1, sizeDiff: 5, estimated: true,
        },
        { ...edit, id: 82, sizeDiff: -3 },
        {
          ...edit, id: 83, pageId: 2, sizeDiff: 0,
        },
        { ...log, operation: 'protect' as const },
      ];
      await storeActions(runId, actions, 'history');
      const batch = dynamoSend.mock.calls[0][0].input.Item;
      dynamoSend.mockResolvedValueOnce({ Items: [batch] });
      const stats = summarize(actions);
      const inv = (id: string, value: object) => ({
        invocation: { S: JSON.stringify({ id, startedAt: indexTime, ...value }) },
      });
      invocationSend.mockResolvedValueOnce({
        Items: [
          inv('1', {
            status: 'failed',
            finishedAt: new Date(minute + 65_000).toISOString(),
            stats,
            apiRequests: 5,
            failedWrites: 2,
            noChanges: 1,
            historyFailures: 1,
          }),
          inv('2', { status: 'running' }),
          {},
        ],
        LastEvaluatedKey: { action: { S: '1' } },
      }).mockResolvedValueOnce({ Items: [inv('3', { status: 'completed', finishedAt: indexTime, stats: summarize([]) })] });
      overviewSend.mockResolvedValueOnce({ Items: Array(80).fill(batch), LastEvaluatedKey: { action: { S: cursor } } })
        .mockResolvedValueOnce({ Items: Array(80).fill(batch), LastEvaluatedKey: { action: { S: cursor } } });
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          logevents: [{
            logid: 13,
            title: 'Protected',
            comment: 'Reason',
            action: 'protect',
            params: {
              details: [{ type: 'edit', level: 'sysop', expiry: '2027-01-01' }, { type: 'move', level: 'sysop' }, {}],
            },
          }],
        },
      })).mockResolvedValueOnce(json({
        query: {
          pages: [{
            title: 'Page',
            revisions: [
              {
                revid: 81, parentid: 84, comment: 'Summary', minor: true,
              },
              {
                revid: 82, comment: '', size: 7, parentid: 81,
              },
              {
                revid: 83, comment: '', size: 7, parentid: 82,
              },
              { revid: 84, comment: '', texthidden: true },
            ],
          }],
        },
      }));
      const result = await view(urlEvent);

      const snippets = [
        'לפחות', 'כולל אומדנים', 'טרם תועד סיום', 'נכשלה', 'משנית', 'Summary', '≈+5', '2027-01-01',
      ];

      expect(snippets.filter((snippet) => !result.body.includes(snippet))).toStrictEqual([]);
      expect(overviewSend).toHaveBeenCalledTimes(3);
    });

    it('renders a complete single-invocation summary and a compact index summary', async () => {
      const stats = summarize([{ ...edit, pageId: 1, sizeDiff: 2 }]);
      invocationSend.mockResolvedValueOnce({
        Items: [{
          invocation: {
            S: JSON.stringify({
              id: 'only', status: 'completed', ownsIndex: true, startedAt: indexTime, finishedAt: indexTime, stats,
            }),
          },
        }],
      });
      summarySend.mockResolvedValueOnce({ Items: [{ stats: { S: JSON.stringify(stats) } }] });
      const page = await view(urlEvent);

      expect(page.body).toContain('דפים ייחודיים שנערכו');
      expect(page.body).toContain('זמן שחלף');
      expect(page.body).not.toContain('כולל אומדנים');

      dynamoSend.mockResolvedValueOnce({
        Items: [{ action: { S: indexCursor }, stats: { S: JSON.stringify(stats) } }],
      });

      expect((await view(indexEvent)).body).toContain('1 עריכות');
    });

    it('marks conditional index updates as harmless, but reports other failures', async () => {
      statsSend.mockRejectedValueOnce(new IndexCanceled());

      await expect(updateIndexStats(runId, 'history', indexTime, undefined)).resolves.toBeUndefined();

      const error = new Error('unavailable');
      statsSend.mockRejectedValueOnce(error);

      await expect(updateIndexStats(runId, 'history', indexTime, undefined)).rejects.toBe(error);

      const warning = jest.spyOn(logger, 'logWarning').mockImplementation(() => {});
      invocationSend.mockRejectedValueOnce(error);

      const outcome = await withRun(runId, () => 'done');

      expect({ outcome, warning: warning.mock.calls[0][0] }).toMatchObject({
        outcome: 'done', warning: expect.stringContaining('could not save invocation summary'),
      });

      invocationSend.mockRejectedValueOnce(error);

      expect((await view(urlEvent)).body).toContain('סיכום הריצה אינו זמין');

      indexSend.mockRejectedValueOnce(new IndexCanceled([{ Code: 'ConditionalCheckFailed' }]));
      await withRun(runId, () => {
        trackWrite(apiUrl, '?action=edit', 'post', new URLSearchParams(), wikiActor)
          ?.recordResult({ edit: { newrevid: 81 } });
      });

      expect(statsSend).toHaveBeenCalledTimes(2);
    });
  });

  describe('in-run history lookups and persistence', () => {
    it('follows MediaWiki continuation and retries a missing log entry once', async () => {
      fetchWiki
        .mockResolvedValueOnce(json({ continue: { lecontinue: 'page-2' } }))
        .mockResolvedValueOnce(json({ query: { logevents: [{ logid: 99, timestamp: time, comment: 'other' }] } }))
        .mockResolvedValueOnce(json({
          query: {
            logevents: [
              {
                logid: log.id, revid: edit.id, timestamp: time, comment: plainMarker,
              },
              { revid: 82, timestamp: time, comment: marker },
            ],
          },
        }));
      const lookup = {
        wiki: site, kind: 'log' as const, match: { runId }, actor: 'Bot', started: minute, finished: minute, logType: 'move',
      };

      await expect(findRunActions(lookup)).resolves.toStrictEqual([log]);

      const query = fetchWiki.mock.calls.map(([url]) => new URL(String(url)).searchParams);

      expect(Object.fromEntries(query[0])).toMatchObject({
        leuser: 'Bot', lestart: '2026-12-08T09:09:55.000Z', leend: '2026-12-08T09:10:05.000Z',
      });
      expect(query[1].get('lecontinue')).toBe('page-2');
      expect(wait).toHaveBeenCalledTimes(1);
    });

    it('finds a discussion revision when its write response has no revision ID', async () => {
      fetchWiki.mockResolvedValueOnce(json({
        query: { usercontribs: [{ revid: edit.id, timestamp: time, comment: marker }] },
      }));
      await withRun(runId, () => {
        const data = new URLSearchParams({ wikitext: 'Message', summary: 'Reply' });
        const reply = trackWrite(apiUrl, '?action=discussiontoolsedit', 'post', data, wikiActor);

        expect(reply?.params.get('wikitext')).toBe('Message');
        expect(reply?.params.get('summary')).toBe(`Reply · ${marker}`);

        reply?.recordResult({ discussiontoolsedit: {} });
      }, { remainingMs: 10_000 });

      expect(unpack(dynamoSend.mock.calls[0][0].input.Item)).toStrictEqual([cursor]);
    });

    it('finds the action by title and original reason when there is no public run marker', async () => {
      process.env.RUN_HISTORY_TOOL_NAME = '';
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          logevents: [
            {
              logid: 1, title: 'Another page', timestamp: time, comment: 'Protect',
            },
            {
              logid: 2, title: 'Test page', timestamp: time, comment: 'An unrelated reason',
            },
            {
              logid: log.id, revid: edit.id, title: 'Test page', timestamp: time, comment: 'Protect',
            },
          ],
        },
      }));
      await withRun(runId, () => {
        const data = new URLSearchParams({ title: 'Test_page', reason: 'Protect' });
        trackWrite(apiUrl, '?action=protect', 'post', data, wikiActor)?.recordResult({ protect: {} });
      });

      expect(unpack(dynamoSend.mock.calls[0][0].input.Item)).toStrictEqual([`${time}#${site}#log#13`]);
    });

    it('leaves ambiguous actions unindexed when multiple entries match the same title and reason', async () => {
      process.env.RUN_HISTORY_TOOL_NAME = '';
      fetchWiki.mockImplementation(async () => json({
        query: {
          logevents: [1, 2].map((logid) => ({
            logid, title: 'Test page', timestamp: time, comment: '',
          })),
        },
      }));
      await withRun(runId, () => {
        const data = new URLSearchParams();
        const deletion = trackWrite(apiUrl, '?action=delete', 'post', data, wikiActor);
        deletion?.recordResult({ delete: { title: 'Test page' } });
        deletion?.recordResult({ delete: {} });
      });

      expect(fetchWiki).toHaveBeenCalledTimes(2);
      expect(dynamoSend).not.toHaveBeenCalled();
    });

    it('keeps the confirmed move ID and looks up the accompanying talk-page move', async () => {
      process.env.RUN_HISTORY_TOOL_NAME = '';
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          logevents: [{
            logid: 14, title: 'Talk:Old', timestamp: time, comment: 'Move',
          }],
        },
      }));
      await withRun(runId, () => {
        const data = new URLSearchParams({ reason: 'Move' });
        trackWrite(apiUrl, '?action=move', 'post', data, wikiActor)
          ?.recordResult({ move: { from: 'Old', talkfrom: 'Talk:Old', logid: log.id } });
      });

      expect(unpack(dynamoSend.mock.calls[0][0].input.Item)).toStrictEqual([
        `${time}#${site}#log#14`, `${time}#${site}#log#13`,
      ]);
    });

    it('waits for a pending history write before completing the run', async () => {
      const write = Promise.withResolvers<object>();
      const writeStarted = Promise.withResolvers<void>();
      dynamoSend.mockImplementationOnce(async () => {
        writeStarted.resolve();
        return write.promise;
      });
      const run = withRun(runId, () => {
        trackWrite(apiUrl, '?action=edit', 'post', new URLSearchParams(), wikiActor)
          ?.recordResult({ edit: { newrevid: 81, newtimestamp: time } });
      });
      await writeStarted.promise;

      await expect(Promise.race([run.then(() => 'finished'), Promise.resolve('pending')])).resolves.toBe('pending');

      write.resolve({});

      await expect(run).resolves.toBeUndefined();
    });

    it('rejects invalid wiki hosts and upstream API failures', async () => {
      await expect(publicWikiQuery('example.com', {})).rejects.toThrow('Unsupported');

      fetchWiki.mockResolvedValueOnce(new Response(null, { status: 503 }));

      await expect(publicWikiQuery(site, {})).rejects.toThrow('HTTP 503');

      fetchWiki.mockResolvedValueOnce(json({ error: { code: 'maxlag' } }));

      await expect(publicWikiQuery(site, {})).rejects.toThrow('maxlag');
    });

    it('deduplicates and packs large runs into compact DynamoDB items', async () => {
      const actions = Array.from({ length: 50_013 }, (_, id) => ({ ...edit, id: id + 1 }));
      await storeActions(runId, [...actions, actions[0]], 'history');

      expect(dynamoSend).toHaveBeenCalledTimes(2_001);

      const items = dynamoSend.mock.calls.map(([cmd]) => cmd.input.Item);

      expect(unpack(items.at(-1))).toHaveLength(13);
      expect(Math.max(...items.map((item) => item.actions.B.length))).toBeLessThan(1_000);
    });
  });

  describe('run history viewer', () => {
    const botsEvent = { ...urlEvent, rawPath: '/bots' };
    const botEvent = { ...urlEvent, rawPath: '/bots/kineret-level-function' };

    it.each([
      [undefined, 'en', 'ltr', 'All bot runs'],
      ['en-US,en;q=0.9,he;q=0.8', 'en', 'ltr', 'All bot runs'],
      ['he-IL,he;q=0.9,en;q=0.8', 'he', 'rtl', 'ריצות בוטים'],
      ['en;q=0.5,he;q=0.8', 'he', 'rtl', 'ריצות בוטים'],
      ['he;q=0,en;q=0.5', 'en', 'ltr', 'All bot runs'],
      ['he;q=invalid,fr', 'en', 'ltr', 'All bot runs'],
      ['fr-FR,fr;q=0.9', 'en', 'ltr', 'All bot runs'],
    ])('localizes the viewer for Accept-Language %s', async (acceptLanguage, language, dir, heading) => {
      const result = await view({ ...indexEvent, headers: { 'Accept-Language': acceptLanguage } });

      expect(result.statusCode).toBe(200);
      expect(result.headers).toMatchObject({
        'content-language': language, vary: 'Accept-Language, Cookie',
      });
      expect(result.body).toContain(`<html lang="${language}" dir="${dir}">`);
      expect(result.body).toContain(`<h1>${heading}</h1>`);
    });

    it('offers English and Hebrew without a browser default link', async () => {
      const result = await view(indexEvent);

      expect(result.body).toContain('href="?lang=en"');
      expect(result.body).toContain('href="?lang=he"');
      expect(result.body).not.toContain('href="?lang=auto');
    });

    it.each([
      { event: indexEvent, section: '/runs' },
      { event: botsEvent, section: '/bots' },
      { event: urlEvent, section: '/runs' },
    ])('highlights the current section for $event.rawPath', async ({ event, section }) => {
      const response = await view(event);
      const { window } = new JSDOM(response.body);
      const nav = window.document.querySelector('.sections');
      const selected = nav?.querySelector('[aria-current="page"]')?.getAttribute('href');
      const links = nav?.querySelectorAll('a').length;
      window.close();

      expect(selected).toBe(section);
      expect(links).toBe(2);
    });

    it('distinguishes runs without actions from runs without recorded statistics', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [
          { action: { S: indexCursor }, stats: { S: JSON.stringify(summarize([])) } },
          { action: { S: `${indexCursor}-older` } },
        ],
      });
      const response = await view(indexEvent);
      const { window } = new JSDOM(response.body);
      const activity = [...window.document.querySelectorAll('.index-stats')].map((item) => item.textContent);

      window.close();

      expect(activity).toStrictEqual(['ללא פעולות', '—']);
    });

    it('sets a site-wide preference without changing the permanent URL or cursor', async () => {
      const selected = await view({
        ...botEvent, queryStringParameters: { lang: 'en', cursor: indexCursor },
      });

      expect(selected).toMatchObject({
        statusCode: 303,
        headers: { location: `${botEvent.rawPath}?cursor=${encodeURIComponent(indexCursor)}` },
        cookies: ['wiki_run_lang=en; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax'],
      });
      expect(dynamoSend).not.toHaveBeenCalled();
    });

    it('redirects a language choice on the root path to the canonical runs index', async () => {
      const selected = await view({
        ...indexEvent, rawPath: '/', queryStringParameters: { lang: 'he' },
      });

      expect(selected).toMatchObject({
        statusCode: 303,
        headers: { location: '/runs' },
        cookies: ['wiki_run_lang=he; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax'],
      });
      expect(dynamoSend).not.toHaveBeenCalled();
    });

    it('uses the preference cookie across permanent paths', async () => {
      const english = await view({ ...urlEvent, cookies: ['wiki_run_lang=en'] });
      const hebrew = await view({
        ...indexEvent, headers: { 'accept-language': 'en', cookie: 'other=1; wiki_run_lang=he' },
      });

      const { window } = new JSDOM(english.body);
      const label = window.document.querySelector('.sections a[href="/runs"]')?.textContent;
      window.close();

      expect(english.body).toContain('<html lang="en" dir="ltr">');
      expect(hebrew.body).toContain('<html lang="he" dir="rtl">');
      expect(label).toBe('All runs');
    });

    it('clears a language override and rejects unsupported choices and unsafe redirects', async () => {
      await expect(view({ ...indexEvent, queryStringParameters: { lang: 'auto' } })).resolves.toMatchObject({
        statusCode: 303,
        headers: { location: '/runs' },
        cookies: ['wiki_run_lang=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax'],
      });
      await expect(view({
        ...indexEvent, rawPath: '//example.com', queryStringParameters: { lang: 'en' },
      })).resolves.toMatchObject({ statusCode: 404 });
      await expect(view({
        ...indexEvent, cookies: ['wiki_run_lang=fr'], queryStringParameters: { lang: 'fr' },
      })).resolves.toMatchObject({ body: expect.stringContaining('<html lang="he"') });
    });

    it('localizes cached action labels and details without translating wiki text or querying the wiki', async () => {
      await storeActions(runId, [log], 'history');
      const data = [{
        ...log,
        operation: 'move',
        label: 'העברה',
        title: 'הערך המקורי',
        summary: 'תקציר העריכה המקורי',
        details: ['יעד: הדף החדש'],
      }];
      const item = {
        ...dynamoSend.mock.calls[0][0].input.Item,
        publicDetails: { B: deflateRawSync(JSON.stringify(data)) },
      };
      dynamoSend.mockResolvedValueOnce({ Items: [item] });
      const result = await view({ ...urlEvent, headers: {} });
      const { window } = new JSDOM(result.body);
      const { document } = window;

      expect(document.querySelector('#action-list li span')?.textContent).toBe('Move');
      expect(document.querySelector('.action-title')?.textContent).toBe('הערך המקורי');
      expect(document.querySelector('.action-detail')?.textContent).toBe('תקציר העריכה המקורי · Target: הדף החדש');
      expect(document.querySelector('#action-list small a')?.textContent).toBe('View page');

      window.close();

      expect(fetchWiki).not.toHaveBeenCalled();
    });

    it.each([
      ['he', 'בוט ארכוב דפי שיחה', 'ריצה'],
      ['en', 'Talk Page Archiving Bot', 'Run'],
    ])('localizes stored bot names on every viewer page (%s)', async (language, expected, runLabel) => {
      const headers = { 'accept-language': language };
      const botName = { S: 'בוט ארכוב דפי שיחה' };
      const botId = 'archive-user-talk-function';
      dynamoSend
        .mockResolvedValueOnce({ Items: [{ action: { S: botId }, botName }] })
        .mockResolvedValueOnce({ Items: [{ action: { S: indexCursor }, botName }] })
        .mockResolvedValueOnce({ Items: [{ action: { S: indexCursor }, botName }] });
      runBotSend.mockResolvedValueOnce({ Items: [{ botId: { S: botId }, botName }] });

      const directory = await view({ ...botsEvent, headers });
      const index = await view({ ...indexEvent, headers });
      const bot = await view({ ...botsEvent, rawPath: `/bots/${botId}`, headers });
      const run = await view({ ...urlEvent, headers });

      expect(directory.body).toContain(`href="/bots/${botId}">${expected}</a>`);
      expect(index.body).toContain(`href="/run/${runId}">${expected}</a>`);
      expect(bot.body).toContain(`<h1>${expected}</h1>`);
      expect(run.body).toContain(`<h1>${expected}</h1>`);
      expect(bot.body).toContain(`href="/run/${runId}">${runLabel} ${runId}</a>`);
    });

    it('sorts the directory by the displayed English names and retains unknown names', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [
          { action: { S: 'archive' }, botName: { S: 'בוט ארכוב דפי שיחה' } },
          { action: { S: 'exchange' }, botName: { S: 'בוט שערי חליפין' } },
          { action: { S: 'unknown' }, botName: { S: 'Custom bot' } },
        ],
      });
      const response = await view({ ...botsEvent, headers: { 'accept-language': 'en' } });
      const { window } = new JSDOM(response.body);

      const names = [...window.document.querySelectorAll('#bot-list a')].map((link) => link.textContent);
      window.close();

      expect(names).toStrictEqual(['Custom bot', 'Exchange Rates Bot', 'Talk Page Archiving Bot']);
    });

    it('translates a historical action-only name without changing its URL', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [{ action: { S: cursor }, botName: { S: 'בוט מחיקת הפניות' } }],
      });
      fetchWiki.mockResolvedValueOnce(json({ query: { pages: [] } }));
      const response = await view({ ...urlEvent, headers: { 'accept-language': 'en' } });

      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('<h1>Deletion Bots — Shared History</h1>');
    });

    it('defines unique Hebrew names with English translations for every bot', () => {
      const names = Object.values(botNames);

      expect(new Set(names.map(({ he }) => he)).size).toBe(names.length);
      expect(names.map(({ he }) => displayBotName(he, 'en'))).toStrictEqual(names.map(({ en }) => en));
      expect(names.map(({ he }) => displayBotName(he, 'he'))).toStrictEqual(names.map(({ he }) => he));
      expect(displayBotName('Unknown bot', 'en')).toBe('Unknown bot');
    });

    it('lists bots by name and links to each permanent bot page', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [
          { action: { S: 'protect' }, botName: { S: 'הגנה' } },
          { action: { S: 'archive' }, botName: { S: 'ארכוב & שיחות' } },
        ],
      });
      const response = await view(botsEvent);
      const dom = new JSDOM(response.body);
      const links = [...dom.window.document.querySelectorAll('#bot-list a')]
        .map((link) => [link.getAttribute('href'), link.textContent]);
      dom.window.close();

      expect(response.statusCode).toBe(200);
      expect(links).toStrictEqual([['/bots/archive', 'ארכוב & שיחות'], ['/bots/protect', 'הגנה']]);
      expect(dynamoSend.mock.calls[0][0].input.ExpressionAttributeValues).toStrictEqual({
        ':directory': { S: '!bots' },
      });
    });

    it('preserves legacy bot URLs while distinguishing the old combined history', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [
          { action: { S: 'protect-templates-function' }, botName: { S: 'הגנה' } },
          { action: { S: 'protect-main-page' }, botName: { S: 'הגנה' } },
        ],
      });
      const response = await view(botsEvent);

      expect(response.body).toContain('href="/bots/protect-templates-function">בוטי ההגנה — היסטוריה משותפת');
      expect(response.body).toContain('href="/bots/protect-main-page">הגנה');
    });

    it('shows execution IDs without merging run pages', async () => {
      runBotSend.mockResolvedValueOnce({
        Items: [{ botId: { S: 'protect-main-page' }, botName: { S: 'הגנה' }, executionId: { S: 'batch-1' } }],
      });
      const response = await view(urlEvent);

      expect(response.body).toContain('מזהה הפעלה משותפת: <bdi>batch-1</bdi>');
      expect(response.body).toContain('/bots/protect-main-page');
    });

    it('reads only the requested bot and uses its partition in the pagination cursor', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [{ action: { S: indexCursor }, botName: { S: 'בוט כנרת' } }],
        LastEvaluatedKey: { action: { S: indexCursor } },
      });
      const first = await view(botEvent);
      const older = await view({ ...botEvent, queryStringParameters: { cursor: indexCursor } });

      expect(first.body).toContain('<h1>מפלסי הכנרת וים המלח — היסטוריה משותפת</h1>');
      expect(first.body).toContain(`href="/run/${runId}"`);
      expect(dynamoSend.mock.calls[1][0].input.ExclusiveStartKey).toStrictEqual({
        runId: { S: '!bot#kineret-level-function' }, action: { S: indexCursor },
      });
      expect(older.body).toContain('אין ריצות להצגה');
    });

    it('uses the new bot name for a logical bot index', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [{ action: { S: indexCursor }, botName: { S: 'בוט מפלס הכנרת' } }],
      });
      const response = await view({ ...botEvent, rawPath: '/bots/kineret-level' });

      expect(response.body).toContain('<h1>בוט מפלס הכנרת</h1>');
    });

    it('handles an empty bot directory and unknown bot URLs', async () => {
      const values = await Promise.all([
        view({ ...botsEvent, rawPath: '/bots/' }),
        view(botEvent),
        view({ ...botEvent, rawPath: '/bots/<invalid>' }),
      ]);

      expect(values.map((value) => value.statusCode)).toStrictEqual([200, 404, 404]);
      expect(values[0].body).toContain('אין בוטים להצגה');
      expect(dynamoSend).toHaveBeenCalledTimes(2);
    });

    it('reports failures to load the bot directory', async () => {
      dynamoSend.mockRejectedValueOnce(new Error('Unavailable'));

      await expect(view(botsEvent)).resolves.toMatchObject({ statusCode: 503 });

      delete process.env.RUN_HISTORY_TABLE;

      await expect(view(botsEvent)).resolves.toMatchObject({ statusCode: 503 });
    });

    it('redirects the old index URL and preserves its pagination cursor', async () => {
      const root = { ...indexEvent, rawPath: '/' };

      await expect(view(root)).resolves.toMatchObject({
        statusCode: 302, headers: { location: '/runs' },
      });
      await expect(view({ ...root, queryStringParameters: { cursor: indexCursor } })).resolves.toMatchObject({
        statusCode: 302, headers: { location: `/runs?cursor=${encodeURIComponent(indexCursor)}` },
      });
      expect(dynamoSend).not.toHaveBeenCalled();
      await expect(view({ ...indexEvent, rawPath: '/runs/' })).resolves.toMatchObject({ statusCode: 200 });
    });

    it('queries the next index page in descending date order and renders links and names', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [
          { action: { S: `${indexCursor}-other` }, botName: { S: '<Archive>' } },
          { action: { S: indexCursor } },
        ],
        LastEvaluatedKey: { action: { S: indexCursor } },
      });
      const page = await view(indexEvent);
      await view({ ...indexEvent, queryStringParameters: { cursor: indexCursor } });

      expect(dynamoSend.mock.calls[1][0].input).toMatchObject({
        KeyConditionExpression: 'runId = :index AND begins_with(#action, :date)',
        ExpressionAttributeValues: { ':index': indexPartition, ':date': { S: 'date#' } },
        ExclusiveStartKey: { runId: indexPartition, action: { S: indexCursor } },
        Limit: 25,
        ScanIndexForward: false,
      });
      expect(page.body).toContain(`<a href="/run/${runId}-other">&lt;Archive&gt;</a>`);
      expect(page.body).toContain(`<a href="/run/${runId}">ריצה ${runId}</a>`);
      expect(page.body).toContain(`rel="next" href="?cursor=${encodeURIComponent(indexCursor)}"`);
      expect(page.headers).toMatchObject({
        'content-security-policy': expect.stringMatching(/script-src 'sha256-[^']+'; connect-src 'self'/),
      });
    });

    it('loads the next index page when the link enters view and removes it on the last page', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [{ action: { S: indexCursor } }], LastEvaluatedKey: { action: { S: indexCursor } },
      }).mockResolvedValueOnce({ Items: [{ action: { S: `${indexCursor}-older` } }] });
      const first = await view(indexEvent);
      const older = await view(indexEvent);
      const { dom, handleIntersection } = await scrollingPage(first.body, '/runs', async () => new Response(older.body));
      await handleIntersection([{ isIntersecting: true }]);
      const links = [...dom.window.document.querySelectorAll('#run-list a')];
      const moreRuns = dom.window.document.querySelector('a[rel="next"]');
      dom.window.close();

      expect(links.map((link) => link.getAttribute('href'))).toStrictEqual([`/run/${runId}`, `/run/${runId}-older`]);
      expect(moreRuns).toBeNull();
    });

    it('keeps earlier actions and follows the next cursor even across a batch with no public actions', async () => {
      const hiddenKey = `${time}#${site}#edit#80`;
      const logKey = `${time}#${site}#log#13`;
      dynamoSend
        .mockResolvedValueOnce({ Items: [{ action: { S: cursor } }], LastEvaluatedKey: { action: { S: cursor } } })
        .mockResolvedValueOnce({
          Items: [{ action: { S: hiddenKey } }], LastEvaluatedKey: { action: { S: hiddenKey } },
        })
        .mockResolvedValueOnce({ Items: [{ action: { S: logKey } }] });
      fetchWiki
        .mockResolvedValueOnce(json({
          query: { pages: [{ title: 'Edited page', revisions: [{ revid: edit.id, comment: '' }] }] },
        }))
        .mockResolvedValueOnce(json({ query: { pages: [] } }))
        .mockResolvedValueOnce(json({ query: { logevents: [{ logid: log.id, title: 'Moved page', comment: '' }] } }));

      const first = await view(urlEvent);
      const fetchPage = jest.fn(async (url: string) => {
        const nextCursor = new URL(url).searchParams.get('cursor') as string;
        const page = await view({ ...urlEvent, queryStringParameters: { cursor: nextCursor } });
        return new Response(page.body, { status: page.statusCode });
      });
      const { dom, handleIntersection } = await scrollingPage(first.body, urlEvent.rawPath, fetchPage);
      const { document } = dom.window;
      await handleIntersection([{ isIntersecting: true }]);
      const afterHidden = document.querySelector('a[rel="next"]')?.getAttribute('href');
      const warning = document.getElementById('missing-actions')?.textContent;
      await handleIntersection([{ isIntersecting: true }]);
      const titles = [...document.querySelectorAll('#action-list li .action-title')].map((link) => link.textContent);
      const nextLink = document.querySelector('a[rel="next"]');
      const path = dom.window.location.pathname;
      dom.window.close();

      expect({ afterHidden, warning }).toMatchObject({
        afterHidden: `?cursor=${encodeURIComponent(hiddenKey)}`,
        warning: expect.stringContaining('חלק מהפעולות שתועדו'),
      });
      expect(fetchPage.mock.calls.map(([url]) => new URL(url).searchParams.get('cursor'))).toStrictEqual([cursor, hiddenKey]);
      expect(titles).toStrictEqual(['Edited page', 'Moved page']);
      expect(nextLink).toBeNull();
      expect(path).toBe(urlEvent.rawPath);
    });

    it('lets the reader retry a failed load in place and clears the empty message when actions arrive', async () => {
      dynamoSend
        .mockResolvedValueOnce({ LastEvaluatedKey: { action: { S: cursor } } })
        .mockResolvedValueOnce({ Items: [{ action: { S: cursor } }] });
      fetchWiki.mockResolvedValueOnce(json({
        query: { pages: [{ title: 'Edited page', revisions: [{ revid: edit.id, comment: '' }] }] },
      }));
      const first = await view(urlEvent);
      const older = await view({ ...urlEvent, queryStringParameters: { cursor } });
      const fetchPage = jest.fn<() => Promise<Response>>()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(older.body));
      const { dom, handleIntersection } = await scrollingPage(first.body, urlEvent.rawPath, fetchPage);
      const { document } = dom.window;
      await handleIntersection([{ isIntersecting: true }]);
      const status = document.getElementById('scroll-status') as HTMLElement;
      const failure = status.textContent;
      const finished = Promise.withResolvers<void>();
      const observer = new dom.window.MutationObserver(() => finished.resolve());
      observer.observe(document.getElementById('action-list') as HTMLElement, { childList: true });
      (document.querySelector('a[rel="next"]') as HTMLAnchorElement).click();
      await finished.promise;
      observer.disconnect();
      const loaded = (document.querySelector('#action-list a') as HTMLAnchorElement).textContent;
      const emptyHidden = (document.querySelector('[data-scroll-empty]') as HTMLElement).hidden;
      dom.window.close();

      expect(failure).toContain('הטעינה נכשלה');
      expect(loaded).toBe('Edited page');
      expect(emptyHidden).toBe(true);
      expect(fetchPage).toHaveBeenCalledTimes(2);
    });

    it('handles an empty run index, an invalid cursor, and failed reads', async () => {
      await expect(view(indexEvent)).resolves.toMatchObject({
        statusCode: 200, body: expect.stringContaining('אין ריצות'),
      });

      const invalid = await view({ ...indexEvent, queryStringParameters: { cursor } });

      expect(invalid.statusCode).toBe(400);

      dynamoSend.mockRejectedValueOnce(new Error('Unavailable'));

      await expect(view(indexEvent)).resolves.toMatchObject({ statusCode: 503 });

      delete process.env.RUN_HISTORY_TABLE;

      await expect(view(indexEvent)).resolves.toMatchObject({ statusCode: 503 });
    });

    it('uses a limited DynamoDB query with an exact cursor', async () => {
      dynamoSend.mockResolvedValueOnce({
        Items: [{ action: { S: cursor } }], LastEvaluatedKey: { action: { S: cursor } },
      });

      await expect(loadActions(runId, cursor, 'history')).resolves.toStrictEqual({
        actions: [edit], botName: undefined, next: cursor,
      });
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

    it('paginates compact items without splitting them or losing older single-action entries', async () => {
      await storeActions(runId, Array.from({ length: 75 }, (_, id) => ({ ...edit, id: id + 100 })), 'history');
      const batches = dynamoSend.mock.calls.map(([cmd]) => cmd.input.Item);
      dynamoSend.mockResolvedValueOnce({ Items: batches });
      const first = await loadActions(runId, undefined, 'history');

      expect(first.actions).toHaveLength(50);
      expect(first.next).toBe(batches[1].action.S);
      expect(isActionCursor(batches[1].action.S)).toBe(true);

      dynamoSend.mockResolvedValueOnce({ Items: [batches[2], { action: { S: cursor } }] });
      const second = await loadActions(runId, first.next, 'history');

      expect({
        count: second.actions.length,
        unique: new Set([...first.actions, ...second.actions].map(({ id }) => id)).size,
        next: second.next,
      }).toStrictEqual({ count: 26, unique: 76, next: undefined });
    });

    it('checks the public visibility of actions and recognizes log types', async () => {
      const logs = Array.from({ length: 7 }, (_, id) => ({ ...log, id: id + 1 }));
      fetchWiki
        .mockResolvedValueOnce(json({
          query: {
            pages: [
              { title: 'Visible', revisions: [{ revid: edit.id, comment: 'Ordinary edit summary' }] },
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
              { logid: 4, title: 'Other', comment: '' },
              { logid: 5, title: 'Hidden comment' },
              { logid: 6, comment: marker },
              {
                logid: 7, title: 'Suppressed', comment: '', commenthidden: true,
              },
            ],
          },
        }));
      const result = await visibleActions([edit, ...logs]);

      expect(result.map(({ label }) => label)).toStrictEqual(['עריכה', 'העברה', 'הגנה', 'פעולת יומן', 'פעולת יומן']);
      expect(new URL(fetchWiki.mock.calls[1][0] as string).searchParams.get('lelimit')).toBe('max');

      fetchWiki
        .mockResolvedValueOnce(json({ query: {} }))
        .mockResolvedValueOnce(json({}));

      await expect(visibleActions([edit, log])).resolves.toStrictEqual([]);
    });

    it('renders internal links in edit summaries and log reasons without interpreting HTML', async () => {
      const logKey = `${time}#${site}#log#13`;
      dynamoSend.mockResolvedValueOnce({ Items: [{ action: { S: cursor } }, { action: { S: logKey } }] });
      fetchWiki.mockResolvedValueOnce(json({
        query: {
          pages: [{
            title: 'דף שיחה',
            revisions: [{
              revid: edit.id,
              comment: '[[ויקיפדיה:בוט/בוט ארכוב אוטומטי|בוט ארכוב אוטומטי]]: ארכוב [[דף_אחר]] '
                + '[[#כותרת סעיף|סעיף]] [[ :קטגוריה:בדיקה#פרק |<img src=x>]] [[ : ]] [[לא סגור '
                + '<script>alert(1)</script>',
            }],
          }],
        },
      })).mockResolvedValueOnce(json({
        query: { logevents: [{ logid: log.id, title: 'Moved', comment: '[[יעד|העברה]] [[כותרת|]]' }] },
      }));
      const result = await view(urlEvent);
      const dom = new JSDOM(result.body);
      const doc = dom.window.document;
      const links = [...doc.querySelectorAll('.action-detail a')].map((link) => [
        link.textContent, decodeURIComponent(String(link.getAttribute('href'))),
      ]);

      expect(result.statusCode).toBe(200);
      expect(links).toStrictEqual([
        ['בוט ארכוב אוטומטי', `https://${site}/wiki/ויקיפדיה:בוט/בוט_ארכוב_אוטומטי`],
        ['דף אחר', `https://${site}/wiki/דף_אחר`],
        ['סעיף', `https://${site}/wiki/דף_שיחה#כותרת_סעיף`],
        ['<img src=x>', `https://${site}/wiki/קטגוריה:בדיקה#פרק`],
        ['העברה', `https://${site}/wiki/יעד`],
        ['כותרת', `https://${site}/wiki/כותרת`],
      ]);
      expect(doc.querySelector('.action-detail')?.textContent).toContain('[[ : ]] [[לא סגור <script>alert(1)</script>');
      expect(doc.querySelectorAll('.action-detail img, .action-detail script')).toHaveLength(0);

      dom.window.close();

      expect(fetchWiki).toHaveBeenCalledTimes(2);
    });

    it('renders the bot name, escaped titles, edit and log permalinks, and pagination', async () => {
      const logKey = `${time}#${site}#log#13`;
      dynamoSend.mockResolvedValueOnce({
        Items: [{ action: { S: cursor }, botName: { S: 'Another bot for the same run' } }, { action: { S: logKey } }],
        LastEvaluatedKey: { action: { S: logKey } },
      });
      runBotSend.mockResolvedValueOnce({
        Items: [{ botName: { S: 'בוט ארכוב & שיחות' }, botId: { S: 'archive-function' } }],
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
              logid: 13, revid: 100, title: 'Target title', action: 'delete', comment: marker,
            }],
          },
        }));
      const res = await view({ ...urlEvent, queryStringParameters: { cursor } });

      expect(res.statusCode).toBe(200);

      const parts = [
        'Special:Diff/81',
        'Special:Redirect/logid/13',
        '<h1>בוט ארכוב &amp; שיחות</h1>',
        `<p class="run-id">ריצה ${runId}</p>`,
        '&lt;a href=&quot;unsafe&quot;&gt;&#39;&amp;&lt;/a&gt;',
        `href="/run/${runId}"`,
        'href="/runs"',
        '<a href="/bots/archive-function">ריצות הבוט</a>',
        `?cursor=${encodeURIComponent(logKey)}`,
      ];

      expect(parts.filter((part) => !res.body.includes(part))).toHaveLength(0);
      expect(new URL(String(fetchWiki.mock.calls[1][0])).searchParams.get('leids')).toBe('13');
      expect({
        actionQueries: dynamoSend.mock.calls.length,
        botQuery: runBotSend.mock.calls[0][0].input,
      }).toMatchObject({
        actionQueries: 1,
        botQuery: {
          KeyConditionExpression: 'runId = :index AND #action = :id',
          ExpressionAttributeValues: { ':index': indexPartition, ':id': { S: `id#${runId}` } },
          Limit: 1,
        },
      });
    });

    it.each([
      { ids: ['archive-function', '<invalid>'], link: true },
      { ids: ['archive-function', 'other-archive-function'], link: false },
      { ids: [], link: false },
    ])('links older runs only when their bot name resolves to one valid bot ($ids)', async ({ ids, link }) => {
      const botName = { S: 'בוט ארכוב' };
      runBotSend.mockResolvedValueOnce({ Items: [{}] });
      dynamoSend.mockResolvedValueOnce({ Items: [{ action: { S: cursor }, botName }] })
        .mockResolvedValueOnce({
          Items: [...ids.map((id) => ({ action: { S: id }, botName })),
            { action: { S: 'protect-function' }, botName: { S: 'בוט הגנה' } }],
        });
      fetchWiki.mockResolvedValueOnce(json({ query: { pages: [] } }));

      const response = await view(urlEvent);

      expect(response.statusCode).toBe(200);
      expect(response.body.includes('href="/bots/archive-function"')).toBe(link);
      expect(response.body).toContain('href="/runs"');
    });

    it('shows the run when the fallback lookup for an older run fails', async () => {
      jest.spyOn(logger, 'logWarning').mockImplementation(() => {});
      dynamoSend.mockResolvedValueOnce({ Items: [{ action: { S: cursor }, botName: { S: 'בוט ארכוב' } }] })
        .mockRejectedValueOnce(new Error('Directory unavailable'));
      fetchWiki.mockResolvedValueOnce(json({ query: { pages: [] } }));

      await expect(view(urlEvent)).resolves.toMatchObject({
        statusCode: 200, body: expect.stringContaining('href="/runs"'),
      });
      expect(logger.logWarning).toHaveBeenCalledWith(expect.stringContaining('Directory unavailable'));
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
