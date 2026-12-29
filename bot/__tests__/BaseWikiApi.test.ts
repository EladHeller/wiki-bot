import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';

process.env.BOT_NAME = 'Sapper-bot';
process.env.BASE_URL = 'https://he.wikipedia.org';

const clientMock: any = jest.fn();
const logErrorMock: any = jest.fn();

jest.unstable_mockModule('axios', () => ({ default: { create: () => ({}) } }));
jest.unstable_mockModule('axios-cookiejar-support', () => ({ wrapper: () => clientMock }));
jest.unstable_mockModule('../wiki/wikiLogin', () => ({
  baseLogin: async () => 'token',
  getToken: async () => ({}),
}));
jest.unstable_mockModule('../utilities/logger', () => ({
  logger: { logError: logErrorMock, logWarning: jest.fn() },
}));
jest.unstable_mockModule('../runHistory/trackWrite', () => ({ default: () => undefined }));

const { default: BaseWikiApi } = await import('../wiki/BaseWikiApi');
const { currentRun, withRun } = await import('../runHistory/identity');

const config = {
  baseUrl: 'https://he.wikipedia.org/w/api.php',
  userName: 'Sapper-bot',
  password: 'password',
};

const maxlagResponse = {
  data: { error: { code: 'maxlag', info: 'Waiting for a database server', lag: 7 } },
  headers: { 'retry-after': '2' },
};

describe('baseWikiApi maxlag', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('sends maxlag=5 on POST writes and not on GET reads', async () => {
    clientMock.mockResolvedValue({ data: { edit: { result: 'Success' } }, headers: {} });
    const api = BaseWikiApi(config);

    await api.request('?action=edit&format=json', 'post', new URLSearchParams({ title: 'Page' }));
    await api.request('', 'POST', new URLSearchParams({ action: 'wbsetclaim' }));
    await api.request('?action=query&format=json');

    expect(clientMock.mock.calls[0][0].url).toContain('action=edit&format=json&maxlag=5');
    expect(clientMock.mock.calls[1][0].url).toBe('https://he.wikipedia.org/w/api.php?maxlag=5');
    expect(clientMock.mock.calls[2][0].url).not.toContain('maxlag');
  });

  it('retries after a maxlag error, respecting Retry-After', async () => {
    clientMock
      .mockResolvedValueOnce(maxlagResponse)
      .mockResolvedValueOnce({ data: { edit: { result: 'Success' } }, headers: {} });
    const api = BaseWikiApi(config);

    const promise = api.request('?action=edit&format=json', 'post', new URLSearchParams({ title: 'Page' }));
    await jest.advanceTimersByTimeAsync(2000);

    await expect(promise).resolves.toStrictEqual({ edit: { result: 'Success' } });
    expect(clientMock).toHaveBeenCalledTimes(2);
  });

  it('retries a 503 maxlag response thrown by the HTTP client', async () => {
    const error: any = new Error('Request failed with status code 503');
    error.response = { status: 503, headers: { 'retry-after': '1' }, data: { error: { code: 'maxlag' } } };
    clientMock
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ data: { edit: { result: 'Success' } }, headers: {} });
    const api = BaseWikiApi(config);

    const promise = api.request('?action=edit&format=json', 'post', new URLSearchParams({ title: 'Page' }));
    await jest.advanceTimersByTimeAsync(1000);

    await expect(promise).resolves.toStrictEqual({ edit: { result: 'Success' } });
    expect(clientMock).toHaveBeenCalledTimes(2);
  });

  it('gives up after the retry bound and surfaces the error', async () => {
    clientMock.mockResolvedValue(maxlagResponse);
    const api = BaseWikiApi(config);

    const promise = api.request('?action=edit&format=json', 'post', new URLSearchParams({ title: 'Page' }));
    promise.catch(() => undefined);
    await jest.advanceTimersByTimeAsync(60_000);

    await expect(promise).rejects.toThrow('Failed to perform action');

    expect(clientMock).toHaveBeenCalledTimes(4);
    expect(logErrorMock).toHaveBeenCalledWith(expect.stringContaining('maxlag'));
  });

  it('keeps an explicit maxlag and backs off from 5 seconds without Retry-After', async () => {
    clientMock
      .mockResolvedValueOnce({ data: { error: { code: 'maxlag' } }, headers: {} })
      .mockResolvedValueOnce({ data: { edit: { result: 'Success' } }, headers: {} });
    const api = BaseWikiApi(config);

    const promise = api.request('?action=edit&maxlag=5', 'post', new URLSearchParams({ title: 'Page' }));
    await jest.advanceTimersByTimeAsync(4999);

    expect(clientMock).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);

    await expect(promise).resolves.toStrictEqual({ edit: { result: 'Success' } });
    expect(clientMock.mock.calls[0][0].url).toBe('https://he.wikipedia.org/w/api.php?action=edit&maxlag=5');
  });

  it('does not retry a non-maxlag error such as an edit conflict', async () => {
    clientMock.mockResolvedValue({
      data: { error: { code: 'editconflict', info: 'Edit conflict' } },
      headers: {},
    });
    const api = BaseWikiApi(config);

    await expect(api.request('?action=edit&format=json', 'post', new URLSearchParams({ title: 'Page' })))
      .rejects.toThrow('Failed to perform action');
    expect(clientMock).toHaveBeenCalledTimes(1);
  });
});

describe('baseWikiApi maxlag delay budget', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('fails visibly instead of sleeping beyond the budget on excessive Retry-After', async () => {
    clientMock.mockResolvedValue({
      data: { error: { code: 'maxlag', info: 'Waiting' } },
      headers: { 'retry-after': '3600' },
    });
    const api = BaseWikiApi(config);

    await expect(api.request('?action=edit&format=json', 'post', new URLSearchParams({ title: 'Page' })))
      .rejects.toThrow('Failed to perform action');
    expect(clientMock).toHaveBeenCalledTimes(1);
    expect(logErrorMock).toHaveBeenCalledWith(expect.stringContaining('maxlag delay budget exceeded'));
  });

  it('caps cumulative delay across retries', async () => {
    clientMock.mockResolvedValue({
      data: { error: { code: 'maxlag', info: 'Waiting' } },
      headers: { 'retry-after': '25' },
    });
    const api = BaseWikiApi(config);
    const promise = api.request('?action=edit&format=json', 'post', new URLSearchParams({ title: 'Page' }));
    promise.catch(() => undefined);
    await jest.advanceTimersByTimeAsync(50_000);

    await expect(promise).rejects.toThrow('Failed to perform action');
    expect(clientMock).toHaveBeenCalledTimes(3);
    expect(logErrorMock).toHaveBeenCalledWith(expect.stringContaining('maxlag delay budget exceeded'));
  });

  it('fails visibly on excessive Retry-After thrown by the HTTP client', async () => {
    const error: any = new Error('Request failed with status code 503');
    error.response = {
      status: 503,
      headers: { 'retry-after': '3600' },
      data: { error: { code: 'maxlag' } },
    };
    clientMock.mockRejectedValue(error);
    const api = BaseWikiApi(config);

    await expect(api.request('?action=edit&format=json', 'post', new URLSearchParams({ title: 'Page' })))
      .rejects.toThrow('Failed to perform action');
    expect(clientMock).toHaveBeenCalledTimes(1);
    expect(logErrorMock).toHaveBeenCalledWith(expect.stringContaining('maxlag delay budget exceeded'));
  });
});

describe('baseWikiApi invocation retry budget', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const delayedMaxlag = { ...maxlagResponse, headers: { 'retry-after': '5' } };
  const httpMaxlag = Object.assign(new Error('HTTP 503'), { response: { ...delayedMaxlag, status: 503 } });

  it.each([
    ['API error', () => clientMock.mockResolvedValue(delayedMaxlag)],
    ['HTTP error', () => clientMock.mockRejectedValue(httpMaxlag)],
  ] as const)('preserves finalization time for maxlag (%s)', async (_name, mockResponse) => {
    mockResponse();
    const api = BaseWikiApi(config);

    const run = withRun('deadline-test', async () => {
      const promise = api.request('?action=edit', 'POST');
      promise.catch(() => undefined);
      await jest.advanceTimersByTimeAsync(5_000);
      return promise;
    }, { remainingMs: 17_000 });

    await expect(run).rejects.toThrow('Failed to perform action');
    expect(clientMock).toHaveBeenCalledTimes(2);
    expect(logErrorMock).toHaveBeenCalledWith(expect.stringContaining('maxlag delay budget exceeded'));
  });

  it('allows a retry within the remaining budget and bounds its request', async () => {
    clientMock
      .mockResolvedValueOnce(maxlagResponse)
      .mockResolvedValueOnce({ data: { edit: { result: 'Success' } }, headers: {} });
    const api = BaseWikiApi(config);

    const run = withRun('deadline-test', async () => {
      const promise = api.request('?action=edit', 'POST');
      await jest.advanceTimersByTimeAsync(2_000);
      return promise;
    }, { remainingMs: 15_000 });

    await expect(run).resolves.toStrictEqual({ edit: { result: 'Success' } });
    expect(clientMock).toHaveBeenCalledTimes(2);
    expect(clientMock.mock.calls[1][0].signal).toBeInstanceOf(AbortSignal);
  });

  it('does not wait for transport retries when there is insufficient time', async () => {
    clientMock.mockRejectedValue(new Error('read ECONNRESET'));
    const api = BaseWikiApi(config);

    const run = withRun('deadline-test', () => api.request('?action=query'), { remainingMs: 10_000 });

    await expect(run).rejects.toThrow('Failed to perform action');
    expect(clientMock).toHaveBeenCalledTimes(1);
  });

  it('allows a transport retry with sufficient time', async () => {
    clientMock.mockRejectedValueOnce(new Error('read ECONNRESET')).mockResolvedValueOnce({ data: { query: {} } });
    const api = BaseWikiApi(config);

    const run = withRun('deadline-test', async () => {
      const promise = api.request('?action=query');
      await jest.advanceTimersByTimeAsync(500);
      return promise;
    }, { remainingMs: 15_000 });

    await expect(run).resolves.toStrictEqual({ query: {} });
    expect(clientMock).toHaveBeenCalledTimes(2);
  });

  it('rechecks the deadline after the retry delay', async () => {
    clientMock.mockResolvedValue(maxlagResponse);
    const api = BaseWikiApi(config);

    const run = withRun('deadline-test', async () => {
      const promise = api.request('?action=edit', 'POST');
      promise.catch(() => undefined);
      await jest.advanceTimersByTimeAsync(0);
      jest.setSystemTime(Date.now() + 10_000);
      await jest.advanceTimersByTimeAsync(2_000);
      return promise;
    }, { remainingMs: 15_000 });

    await expect(run).rejects.toThrow('Failed to perform action');
    expect(clientMock).toHaveBeenCalledTimes(1);
  });

  it('inherits the earliest deadline independently of run history storage', async () => {
    const start = Date.now();
    const deadline = () => currentRun()?.deadlineMs;
    const deadlines = await withRun('outer', async () => [
      deadline(),
      await withRun('longer', deadline, { remainingMs: 30_000 }),
      await withRun('shorter', deadline, { remainingMs: 10_000 }),
      await withRun('inherited', deadline),
    ], { remainingMs: 20_000 });
    const unlimited = await withRun('no-deadline', deadline);

    expect(deadlines).toStrictEqual([start + 20_000, start + 20_000, start + 10_000, start + 20_000]);
    expect(unlimited).toBe(Infinity);
  });
});
