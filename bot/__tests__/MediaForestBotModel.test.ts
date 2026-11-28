import {
  beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import MediaForestBotModel from '../recordCharts/MediaForestModel';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';

describe('mediaForestBotModel', () => {
  const mockWikiApi = WikiApiMock();

  const mockDataFetcher = jest.fn<(url: string) => Promise<unknown>>();
  const mockConfig = {
    baseUrl: 'https://test.com/',
    page: 'TestPage',
  };
  jest.useFakeTimers();

  beforeEach(() => {
    jest.setSystemTime(new Date('2023-11-17'));
    jest.resetAllMocks();
  });

  const weeksUrl = `${mockConfig.baseUrl}api/weekly_charts/weeks`;
  const latestWeek = {
    year: 2023, week: 45, from: '2023-11-05', to: '2023-11-11',
  };
  const earlierWeek = {
    year: 2023, week: 44, from: '2023-10-29', to: '2023-11-04',
  };
  const previousYear = {
    year: 2022, week: 52, from: '2022-12-25', to: '2022-12-31',
  };
  const radioChart = {
    charts: {
      songs_il: { entries: [{ title: 'Song1', artist: 'Artist1', rank: 1 }] },
      songs_intl: { entries: [{ title: 'Other song', artist: 'Other artist', rank: 1 }] },
    },
  };
  const tvChart = [
    { title: 'Other song', artist: 'Other artist', track_country: 'USA' },
    { title: 'Song1', artist: 'Artist1', track_country: 'ISR' },
  ];

  describe('getMediaForestData', () => {
    it('fetches the latest Israeli radio chart and uses the existing wiki date formats', async () => {
      mockDataFetcher
        .mockResolvedValueOnce({ weeks: [latestWeek, earlierWeek, previousYear] })
        .mockResolvedValueOnce(radioChart);
      mockWikiApi.articleContent.mockResolvedValue({ content: 'old marker', revid: 123 });

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);

      await expect(model.getMediaForestData()).resolves.toStrictEqual({
        entries: [{ title: 'Song1', artist: 'Artist1', position: '1' }],
        week: '05.11.23-11.11.23',
      });
      expect(mockDataFetcher.mock.calls).toStrictEqual([
        [weeksUrl],
        [`${mockConfig.baseUrl}api/weekly_charts/week?y=2023&w=45`],
      ]);
      expect(mockWikiApi.edit).toHaveBeenCalledTimes(1);
      expect(mockWikiApi.edit).toHaveBeenCalledWith(
        `${mockConfig.page}/שבוע אחרון`,
        'עדכון מדיה פורסט',
        '45 05-11-23 11-11-23',
        123,
      );
    });

    it('skips a week already recorded in the legacy wiki marker', async () => {
      mockDataFetcher.mockResolvedValueOnce({ weeks: [latestWeek] });
      mockWikiApi.articleContent.mockResolvedValue({ content: '45 05-11-23 11-11-23', revid: 123 });

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);

      await expect(model.getMediaForestData()).resolves.toStrictEqual({ entries: [], week: '05.11.23-11.11.23' });
      expect(mockDataFetcher).toHaveBeenCalledTimes(1);
      expect(mockWikiApi.edit).not.toHaveBeenCalled();
    });

    it('uses the TV date range and preserves both years for a week spanning New Year', async () => {
      jest.setSystemTime(new Date('2024-01-07'));
      mockDataFetcher
        .mockResolvedValueOnce({
          weeks: [{
            year: 2024, week: 1, from: '2023-12-31', to: '2024-01-06',
          }],
        })
        .mockResolvedValueOnce(tvChart);
      mockWikiApi.articleContent.mockResolvedValue({ content: 'old marker', revid: 123 });

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);

      await expect(model.getMediaForestData('TV')).resolves.toStrictEqual({
        entries: [{ title: 'Song1', artist: 'Artist1', position: '1' }],
        week: '31.12.23-06.01.24',
      });

      const [, [chartUrl]] = mockDataFetcher.mock.calls;
      const query = new URL(chartUrl).searchParams;

      expect(query.get('group')).toBe('TV');
      expect(query.get('from')).toBe('2023-12-31T00:00:00');
      expect(query.get('to')).toBe('2024-01-06T23:59:59');
      expect(mockWikiApi.edit).toHaveBeenCalledWith(
        `${mockConfig.page}/שבוע אחרון`,
        'עדכון מדיה פורסט',
        '1 31-12-23 06-01-24',
        123,
      );
    });

    it('leaves the wiki marker available for retry when the chart is empty', async () => {
      mockDataFetcher
        .mockResolvedValueOnce({ weeks: [latestWeek] })
        .mockResolvedValueOnce({ charts: { songs_il: { entries: [] } } });
      mockWikiApi.articleContent.mockResolvedValue({ content: 'old marker', revid: 123 });

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);

      await expect(model.getMediaForestData()).resolves.toStrictEqual({ entries: [], week: '05.11.23-11.11.23' });
      expect(mockWikiApi.edit).not.toHaveBeenCalled();
    });
  });

  describe('getOldData', () => {
    it('loads the archive once and returns only the requested years in chronological order', async () => {
      mockDataFetcher
        .mockResolvedValueOnce({ weeks: [latestWeek, earlierWeek, previousYear] })
        .mockResolvedValueOnce(radioChart)
        .mockResolvedValueOnce(radioChart);

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);
      const result = await model.getOldData(2023, 2024);

      expect(result.map(({ week }) => week)).toStrictEqual(['29.10.23-04.11.23', '05.11.23-11.11.23']);
      expect(mockDataFetcher.mock.calls).toStrictEqual([
        [weeksUrl],
        [`${mockConfig.baseUrl}api/weekly_charts/week?y=2023&w=44`],
        [`${mockConfig.baseUrl}api/weekly_charts/week?y=2023&w=45`],
      ]);
    });

    it('can fetch historical TV charts', async () => {
      mockDataFetcher
        .mockResolvedValueOnce({ weeks: [latestWeek, previousYear] })
        .mockResolvedValueOnce(tvChart)
        .mockResolvedValueOnce(tvChart);

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);
      const result = await model.getOldData(2022, 2023, 'TV');

      expect(result.map(({ week }) => week)).toStrictEqual(['25.12.22-31.12.22', '05.11.23-11.11.23']);
      expect(mockDataFetcher).toHaveBeenCalledTimes(3);
    });
  });

  describe('updateChartTable', () => {
    it('should update table with new data', async () => {
      const mockContent = '{| class="wikitable"\n! שבוע !! 1 !! 2\n|-\n| old data || song1 || song2\n|}';

      mockWikiApi.articleContent.mockResolvedValue({
        content: mockContent,
        revid: 123,
      });

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);
      const data = [
        { title: 'New Song1', artist: 'Artist1', position: '1' },
        { title: 'New Song2', artist: 'Artist2', position: '2' },
      ];

      await model.updateChartTable([{
        entries: data,
        week: '5.1.25-11.1.25',
      }]);

      expect(mockWikiApi.edit).toHaveBeenCalledTimes(1);
      expect(mockWikiApi.edit).toHaveBeenCalledWith(
        mockConfig.page,
        'עדכון מדיה פורסט',
        '{| class="wikitable"\n! שבוע !! 1 !! 2\n|-\n|old data || song1 || song2\n|-\n|5.1.25-11.1.25 || "New Song1" - (Artist1) || "New Song2" - (Artist2)\n|}',
        123,
      );
    });

    it('should throw error when table not found', async () => {
      mockWikiApi.articleContent.mockResolvedValue({
        content: 'No table here',
        revid: 123,
      });

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);
      const data = [
        { title: 'Song1', artist: 'Artist1', position: '1' },
      ];

      await expect(model.updateChartTable([{
        entries: data,
        week: '5.1.25-11.1.25',
      }])).rejects.toThrow('Table not found');
    });
  });

  describe('error handling', () => {
    it('should throw error when weeks API fails', async () => {
      mockDataFetcher.mockRejectedValue(new Error('API Error'));

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);

      await expect(model.getMediaForestData()).rejects.toThrow('API Error');
    });

    it('should throw error when the data is from old year', async () => {
      mockDataFetcher.mockResolvedValue({ weeks: [previousYear] });
      mockWikiApi.articleContent.mockResolvedValue({
        content: 'old content',
        revid: 123,
      });

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);

      await expect(model.getMediaForestData()).rejects.toThrow('No last week found');
    });

    it.each([null, {}, { weeks: [] }])('rejects an empty weeks response (%j)', async (response) => {
      mockDataFetcher.mockResolvedValue(response);

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);

      await expect(model.getMediaForestData()).rejects.toThrow('No data found');
    });

    it('throw error on missing wiki content', async () => {
      mockWikiApi.articleContent.mockResolvedValue({ content: '', revid: 123 });

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);

      await expect(model.updateChartTable([])).rejects.toThrow('Missing content for TestPage');
    });

    it('throw error on empty wiki content', async () => {
      mockWikiApi.articleContent.mockResolvedValue({ content: '', revid: 123 });

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);

      await expect(model.updateChartTable([])).rejects.toThrow('Missing content for TestPage');
    });

    it('throw error on missing wiki revid', async () => {
      mockWikiApi.articleContent.mockResolvedValue({ content: 'content', revid: Number.NaN });

      const model = MediaForestBotModel(mockWikiApi, mockConfig, mockDataFetcher);

      await expect(model.updateChartTable([])).rejects.toThrow('Missing revid for TestPage');
    });
  });
});
