import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import { BotLoggerContext, loggerAsyncLocalStorage } from '../utilities/logger';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';

const wikiApi = WikiApiMock();

jest.unstable_mockModule('../wiki/WikiApi', () => ({ default: () => wikiApi }));

const { default: mediaForestBot } = await import('../recordCharts');

const week = {
  year: 2026, week: 47, from: '2026-11-15', to: '2026-11-21',
};
const radioChart = { charts: { songs_il: { entries: [{ title: 'Radio song', artist: 'Artist', rank: 1 }] } } };
const table = '{| class="wikitable"\n! שבוע !! 1\n|-\n| previous week || Previous song\n|}';
const radioPage = 'ויקיפדיה:בוט/בוט מצעדים/מדיה פורסט';
const tvPage = `${radioPage} TV`;

describe('mediaForestBot', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-29'));
    wikiApi.edit.mockReset();
    wikiApi.articleContent.mockImplementation(async (page) => ({
      content: page.endsWith('/שבוע אחרון') ? '46 08-11-26 14-11-26' : table,
      revid: 123,
    }));
    jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ weeks: [week] }))
      .mockResolvedValueOnce(Response.json(radioChart))
      .mockResolvedValueOnce(Response.json({ weeks: [week] }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('updates the radio table and logs a warning if the TV feed requires sign-in', async () => {
    jest.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'sign in required' }, { status: 401 }));
    const context: BotLoggerContext = { botName: 'Charts', logs: [] };

    await loggerAsyncLocalStorage.run(context, () => mediaForestBot());

    expect(wikiApi.edit).toHaveBeenCalledTimes(2);
    expect(wikiApi.edit).toHaveBeenLastCalledWith(radioPage, 'עדכון מדיה פורסט', expect.stringContaining('Radio song'), 123);
    expect(context.logs.map(({ level, message }) => ({ level, message }))).toStrictEqual([
      { level: 'warning', message: 'Media Forest requires sign-in for the TV chart (HTTP 401)' },
    ]);
  });

  it('updates the TV table when TV data is available', async () => {
    jest.mocked(fetch).mockResolvedValueOnce(Response.json([
      { title: 'TV song', artist: 'Artist', track_country: 'ISR' },
    ]));

    await mediaForestBot();

    expect(wikiApi.edit).toHaveBeenLastCalledWith(tvPage, 'עדכון מדיה פורסט', expect.stringContaining('TV song'), 123);
    expect(wikiApi.edit).toHaveBeenCalledTimes(4);
  });

  it('propagates unexpected TV errors', async () => {
    jest.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));

    await expect(mediaForestBot()).rejects.toThrow('Media Forest returned HTTP 503');
  });

  it('propagates TV errors that are not Error instances', async () => {
    jest.mocked(fetch).mockRejectedValueOnce('Connection dropped');

    await expect(mediaForestBot()).rejects.toBe('Connection dropped');
  });

  it('leaves the TV table and marker untouched if the feed has no Israeli entries', async () => {
    jest.mocked(fetch).mockResolvedValueOnce(Response.json([]));
    await mediaForestBot();

    expect(wikiApi.edit).toHaveBeenCalledTimes(2);
  });

  it('skips updates when the radio week is already recorded', async () => {
    wikiApi.articleContent.mockResolvedValueOnce({ content: '47 15-11-26 21-11-26', revid: 123 });
    await mediaForestBot();

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(wikiApi.edit).not.toHaveBeenCalled();
  });
});
