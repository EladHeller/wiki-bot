import {
  describe, expect, it, jest, beforeEach, afterEach,
} from '@jest/globals';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';
import { getLocalTimeAndDate } from '../utilities';
import { logger } from '../utilities/logger';
import { currentRun, withRun } from '../runHistory/identity';

const moduleMockApi = WikiApiMock();
jest.unstable_mockModule('../wiki/WikiApi', () => ({
  __esModule: true,
  default: () => moduleMockApi,
}));

process.env.BOT_NAME = 'Logger-bot';

const { default: botLoggerDecorator } = await import('../decorators/botLoggerDecorator');
const { default: runLogicalBots, logicalRunId } = await import('../decorators/runLogicalBots');

describe('botLoggerDecorator', () => {
  const mockApi = WikiApiMock();
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;
  let consoleLogSpy: jest.SpiedFunction<typeof console.log>;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2024-01-15T12:00:00Z')); // Monday - not Shabath
    jest.clearAllMocks();
    mockApi.articleContent.mockResolvedValue({ content: '', revid: 123 });
    moduleMockApi.articleContent.mockResolvedValue({ content: '', revid: 123 });
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => { });
    consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => { });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    consoleErrorSpy.mockRestore();
    consoleLogSpy.mockRestore();
  });

  it('should execute the callback and return its result', async () => {
    const callback = jest.fn<() => Promise<string>>().mockResolvedValue('success');
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    const result = await decorated();

    expect(result).toBe('success');
    expect(callback).toHaveBeenCalledWith();
  });

  it('should not write logs to wiki when there are no logs', async () => {
    const callback = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await decorated();

    expect(mockApi.edit).not.toHaveBeenCalled();
  });

  it('should write error logs to wiki', async () => {
    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logError('שגיאה ראשונה');
      logger.logError('שגיאה שנייה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await decorated();

    expect(mockApi.edit).toHaveBeenCalledTimes(1);

    const editCall = mockApi.edit.mock.calls[0];
    const content = editCall[2] as string;

    expect(content).toContain('===שגיאות===');
    expect(content).toContain('* שגיאה ראשונה');
    expect(content).toContain('* שגיאה שנייה');
  });

  it('should write warning logs to wiki', async () => {
    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logWarning('אזהרה ראשונה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await decorated();

    expect(mockApi.edit).toHaveBeenCalledTimes(1);

    const editCall = mockApi.edit.mock.calls[0];
    const content = editCall[2] as string;

    expect(content).toContain('===אזהרות===');
    expect(content).toContain('* אזהרה ראשונה');
  });

  it('should catch thrown errors and write them to logs', async () => {
    const error = new Error('שגיאה קריטית');
    const callback = jest.fn<() => Promise<void>>().mockRejectedValue(error);
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await expect(decorated()).rejects.toThrow(error);

    expect(mockApi.edit).toHaveBeenCalledTimes(1);

    const editCall = mockApi.edit.mock.calls[0];
    const content = editCall[2] as string;

    expect(content).toContain('===שגיאה שנזרקה===');
    expect(content).toContain('<div style="direction: ltr"><code>Error: שגיאה קריטית<br/>&nbsp;&nbsp;&nbsp;&nbsp;at Object.<anonymous> (');
  });

  it('should include bot name and date in heading', async () => {
    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logError('שגיאה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט מיוחד', wikiApi: mockApi });

    await decorated();

    expect(mockApi.edit).toHaveBeenCalledTimes(1);

    const editCall = mockApi.edit.mock.calls[0];
    const content = editCall[2] as string;

    expect(content).toContain('==בוט מיוחד -');
  });

  it('should add serial number to heading when same heading exists', async () => {
    const dateString = getLocalTimeAndDate(new Date().toISOString());
    mockApi.articleContent.mockResolvedValue({
      content: `==בוט בדיקה - ${dateString}==\nתוכן קודם\n`,
      revid: 123,
    });

    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logError('שגיאה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await decorated();

    expect(mockApi.edit).toHaveBeenCalledTimes(1);

    const editCall = mockApi.edit.mock.calls[0];
    const content = editCall[2] as string;

    expect(content).toMatch(/==בוט בדיקה - .* \(2\)==/);
  });

  it('should increment serial number correctly', async () => {
    const dateString = getLocalTimeAndDate(new Date().toISOString());
    mockApi.articleContent.mockResolvedValue({
      content: `==בוט בדיקה - ${dateString}==\nתוכן\n==בוט בדיקה - ${dateString} (2)==\nתוכן\n`,
      revid: 123,
    });

    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logError('שגיאה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await decorated();

    expect(mockApi.edit).toHaveBeenCalledTimes(1);

    const editCall = mockApi.edit.mock.calls[0];
    const content = editCall[2] as string;

    expect(content).toMatch(/==בוט בדיקה - .* \(3\)==/);
  });

  it('should respect Shabath protection', async () => {
    jest.setSystemTime(new Date('2024-01-20T12:00:00Z')); // Saturday - Shabath

    const callback = jest.fn<() => Promise<string>>().mockResolvedValue('success');
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    const result = await decorated();

    expect(result).toBeUndefined();
    expect(callback).not.toHaveBeenCalled();
    expect(mockApi.edit).not.toHaveBeenCalled();
  });

  it('should handle both errors and warnings together', async () => {
    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logError('שגיאה');
      logger.logWarning('אזהרה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await decorated();

    expect(mockApi.edit).toHaveBeenCalledTimes(1);

    const editCall = mockApi.edit.mock.calls[0];
    const content = editCall[2] as string;

    expect(content).toContain('===שגיאות===');
    expect(content).toContain('===אזהרות===');
  });

  it('should use correct edit summary', async () => {
    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logError('שגיאה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט ארכיון', wikiApi: mockApi });

    await decorated();

    expect(mockApi.edit).toHaveBeenCalledTimes(1);

    const editCall = mockApi.edit.mock.calls[0];
    const summary = editCall[1] as string;

    expect(summary).toBe('לוג ריצה: בוט ארכיון');
  });

  it('should write to correct log page', async () => {
    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logError('שגיאה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await decorated();

    expect(mockApi.articleContent).toHaveBeenCalledWith('משתמש:Logger-bot/לוג ריצות');

    const editCall = mockApi.edit.mock.calls[0];

    expect(editCall[0]).toBe('משתמש:Logger-bot/לוג ריצות');
  });

  it('should add signature at the end of logs', async () => {
    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logError('שגיאה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await decorated();

    const editCall = mockApi.edit.mock.calls[0];
    const content = editCall[2] as string;

    expect(content).toContain('~~~~');
  });

  it('should handle non-Error thrown values', async () => {
    const callback = jest.fn<() => Promise<void>>().mockRejectedValue('string error');
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await expect(decorated()).rejects.toBe('string error');

    expect(mockApi.edit).toHaveBeenCalledTimes(1);

    const editCall = mockApi.edit.mock.calls[0];
    const content = editCall[2] as string;

    expect(content).toContain('===שגיאה שנזרקה===');
    expect(content).toContain('<div style="direction: ltr"><code>Error: string error<br/>&nbsp;&nbsp;&nbsp;&nbsp;at ');
  });

  it('should log to console when writing logs to wiki fails', async () => {
    mockApi.edit.mockRejectedValue(new Error('Wiki API error'));

    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logError('שגיאה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await decorated();

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Failed to write logs to wiki:',
      expect.any(Error),
    );
  });

  it('should log to console when writing logs to wiki fails after callback error', async () => {
    mockApi.edit.mockRejectedValue(new Error('Wiki API error'));

    const callback = jest.fn<() => Promise<void>>().mockRejectedValue(new Error('Callback error'));
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await expect(decorated()).rejects.toThrow('Callback error');

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Failed to write logs to wiki:',
      expect.any(Error),
    );
  });

  it('should not throw when logging outside of context', () => {
    expect(() => logger.logError('שגיאה מחוץ לקונטקסט')).not.toThrow();
    expect(() => logger.logWarning('אזהרה מחוץ לקונטקסט')).not.toThrow();
  });

  it('should use default WikiApi when wikiApi option is not provided', async () => {
    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logError('שגיאה');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה' });

    await decorated();

    expect(moduleMockApi.login).toHaveBeenCalledWith();
    expect(moduleMockApi.articleContent).toHaveBeenCalledWith('משתמש:Logger-bot/לוג ריצות');
  });

  it('should log to console when NODE_ENV is development', () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    logger.logError('שגיאה');
    process.env.NODE_ENV = originalNodeEnv;

    expect(consoleLogSpy).toHaveBeenCalledWith('error: שגיאה');
  });

  it('should log info logs', async () => {
    const callback = jest.fn<() => Promise<void>>().mockImplementation(async () => {
      logger.logInfo('info');
    });
    const decorated = botLoggerDecorator(callback, { botName: 'בוט בדיקה', wikiApi: mockApi });

    await decorated();

    expect(mockApi.edit).toHaveBeenCalledTimes(1);

    const editCall = mockApi.edit.mock.calls[0];
    const content = editCall[2] as string;

    expect(content).toContain('===לוגים===');
    expect(content).toContain('info');
  });
});

describe('logical bot execution', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    moduleMockApi.login.mockResolvedValue(undefined);
    moduleMockApi.articleContent.mockResolvedValue({ content: '', revid: 123 });
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => { jest.restoreAllMocks(); });

  it('isolates diagnostics, closes a failed run and continues with the next bot', async () => {
    const failure = new Error('first failed');
    const scopes: unknown[] = [];
    const result = runLogicalBots([
      {
        botId: 'first',
        botName: 'First bot',
        run: async () => {
          scopes.push([currentRun()?.id, currentRun()?.executionId, moduleMockApi.edit.mock.calls.length]);
          logger.logInfo('First only');
          throw failure;
        },
      },
      {
        botId: 'second',
        botName: 'Second bot',
        run: async () => {
          scopes.push([currentRun()?.id, currentRun()?.executionId, moduleMockApi.edit.mock.calls.length]);
          logger.logWarning('Second only');
        },
      },
    ], { runId: 'batch' });

    await expect(result).rejects.toMatchObject({
      message: expect.stringContaining('first failed'),
      errors: [expect.objectContaining({ cause: failure })],
    });
    expect(scopes).toStrictEqual([
      [logicalRunId('batch', 'first'), 'batch', 0],
      [logicalRunId('batch', 'second'), 'batch', 1],
    ]);
    expect(currentRun()).toBeUndefined();

    const logs = moduleMockApi.edit.mock.calls.map(([, summary, content]) => ({
      summary,
      first: content.includes('First only'),
      failure: content.includes('first failed'),
      second: content.includes('Second only'),
    }));

    expect(logs).toStrictEqual([
      {
        summary: 'לוג ריצה: First bot', first: true, failure: true, second: false,
      },
      {
        summary: 'לוג ריצה: Second bot', first: false, failure: false, second: true,
      },
    ]);
  });

  it('derives stable distinct child IDs, even in a surrounding manual run', async () => {
    const ids: (string | undefined)[] = [];
    const bot = {
      botId: 'a',
      botName: 'A',
      run: async () => {
        ids.push(currentRun()?.id);

        expect(currentRun()?.executionId).toBe('manual');
      },
    };
    await withRun('manual', async () => {
      await runLogicalBots([bot, { ...bot, botId: 'b' }]);

      expect(currentRun()?.id).toBe('manual');
    });
    await runLogicalBots([bot], { runId: 'manual' });

    expect(ids).toStrictEqual([logicalRunId('manual', 'a'), logicalRunId('manual', 'b'), logicalRunId('manual', 'a')]);
    expect(ids[0]).not.toBe(ids[1]);
    expect(moduleMockApi.edit).not.toHaveBeenCalled();
  });

  it('gives runs without an explicit ID a fresh execution identity', async () => {
    const ids: (string | undefined)[] = [];
    const bot = { botId: 'a', botName: 'A', run: async () => { ids.push(currentRun()?.executionId); } };
    await runLogicalBots([bot]);
    await runLogicalBots([bot]);

    expect(ids).toHaveLength(2);
    expect(ids[0]).toMatch(/^[0-9a-f]{24}$/);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('reports a login failure and still attempts independent siblings', async () => {
    const first = jest.fn<() => Promise<void>>();
    const second = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    moduleMockApi.login.mockRejectedValueOnce(new Error('Login failed'));

    await expect(runLogicalBots([
      { botId: 'first', botName: 'First', run: first },
      { botId: 'second', botName: 'Second', run: second },
    ], { runId: 'batch' })).rejects.toThrow('Login failed');

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(moduleMockApi.edit).not.toHaveBeenCalled();
  });

  it('does not start bots that cannot run before the invocation ends', async () => {
    const first = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const second = jest.fn<() => Promise<void>>();
    const remaining = jest.fn<() => number>().mockReturnValueOnce(5_000).mockReturnValue(1_000);

    await expect(runLogicalBots([
      { botId: 'a', botName: 'A', run: first },
      { botId: 'b', botName: 'B', run: second },
    ], { runId: 'batch' }, { getRemainingTimeInMillis: remaining })).rejects.toThrow('b: insufficient invocation time');

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    expect(moduleMockApi.login).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid execution IDs and bot definitions before any wiki actions', async () => {
    const bot = { botId: 'a', botName: 'A', run: async () => {} };

    await expect(runLogicalBots([bot], { runId: 'bad/id' })).rejects.toThrow('Invalid runId');
    await expect(runLogicalBots([bot, bot])).rejects.toThrow('duplicate botId');
    await expect(runLogicalBots([{ ...bot, botId: 'Bad ID' }])).rejects.toThrow('Invalid');
    expect(moduleMockApi.login).not.toHaveBeenCalled();
  });
});
