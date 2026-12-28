import {
  beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';

const sleepMs = jest.fn(async () => undefined);
const runMock: any = jest.fn();
const createDepsMock: any = jest.fn(() => ({ sleepMs }));

jest.unstable_mockModule('../marketCapCharts', () => ({
  createMarketCapChartsDeps: createDepsMock,
  runMarketCapCharts: runMock,
}));
jest.unstable_mockModule('../decorators/shabathProtector', () => ({
  default: (cb: any) => cb,
}));

const { default: seed } = await import('../scripts/oneTime/seedMarketCapCharts');

describe('seed market cap charts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    runMock.mockResolvedValue({ edits: 2, skippedForShabbat: false, outcomes: [{ status: 'completed' }] });
  });

  it('uses stable partitions and spaces edits between chunks', async () => {
    const api = WikiApiMock();
    runMock.mockResolvedValueOnce({ edits: 0, skippedForShabbat: false, outcomes: [] });
    await seed(api);

    expect(createDepsMock).toHaveBeenCalledWith(api);
    expect(runMock.mock.calls.map(([, options]: any) => options)).toStrictEqual(
      Array.from({ length: 6 }, (_, chunkIndex) => ({ apply: true, chunkIndex, chunkCount: 6 })),
    );
    expect(sleepMs.mock.calls).toStrictEqual(Array.from({ length: 4 }, () => [5000]));
  });

  it('stops when the Shabbat guard skips a partition', async () => {
    runMock.mockResolvedValueOnce({ edits: 0, skippedForShabbat: true, outcomes: [] });
    await seed(WikiApiMock());

    expect(runMock).toHaveBeenCalledTimes(1);
    expect(sleepMs).not.toHaveBeenCalled();
  });

  it.each(['failed', 'deferred'])('does not claim success for an incomplete partition (%s)', async (status) => {
    runMock.mockResolvedValueOnce({ edits: 1, skippedForShabbat: false, outcomes: [{ status }] });

    await expect(seed(WikiApiMock())).rejects.toThrow('Market-cap seed incomplete');
    expect(runMock).toHaveBeenCalledTimes(1);
  });
});
