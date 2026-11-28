import { IWikiApi } from '../wiki/WikiApi';
import parseTableText, { buildTableWithStyle } from '../wiki/wikiTableParser';

interface SongData {
  title: string;
  artist: string;
  position: string;
}

interface WeeklyChartData {
  entries: SongData[];
  week: string;
}

interface ChartWeek {
  year: number;
  week: number;
  from: string;
  to: string;
}

interface RadioChart {
  charts: {
    songs_il: { entries: (Pick<SongData, 'title' | 'artist'> & { rank: number })[] };
  };
}

type GroupChartEntry = Pick<SongData, 'title' | 'artist'> & { track_country: string };

interface IMediaForestBotModel {
  getMediaForestData(group?: string): Promise<WeeklyChartData>;
  updateChartTable(data: WeeklyChartData[]): Promise<void>;
  getOldData(start: number, end: number, group?: string): Promise<WeeklyChartData[]>;
}

interface MediaForestConfig {
  baseUrl: string;
  page: string;
}

const lastWeekPath = 'שבוע אחרון';

function formatDate(isoDate: string, separator: string) {
  const [year, month, day] = isoDate.split('-');
  return [day, month, year.slice(-2)].join(separator);
}

function formatWeek(week: ChartWeek) {
  return `${formatDate(week.from, '.')}-${formatDate(week.to, '.')}`;
}

async function getContent(wikiApi: IWikiApi, title: string) {
  const result = await wikiApi.articleContent(title);
  if (!result || !result.content) {
    throw new Error(`Missing content for ${title}`);
  }
  if (!result.revid) {
    throw new Error(`Missing revid for ${title}`);
  }

  return result;
}

export default function MediaForestBotModel(
  wikiApi: IWikiApi,
  config: MediaForestConfig,
  dataFetcher: (url: string) => Promise<unknown>,
): IMediaForestBotModel {
  const currentFullYear = new Date().getFullYear();

  async function getRadioData(week: ChartWeek): Promise<WeeklyChartData> {
    const url = `${config.baseUrl}api/weekly_charts/week?y=${week.year}&w=${week.week}`;
    const chart = await dataFetcher(url) as RadioChart;
    return {
      entries: chart.charts.songs_il.entries.map(({ title, artist, rank }) => ({
        title,
        artist,
        position: String(rank),
      })),
      week: formatWeek(week),
    };
  }

  async function getWeeks(): Promise<ChartWeek[]> {
    const response = await dataFetcher(`${config.baseUrl}api/weekly_charts/weeks`) as { weeks: ChartWeek[] } | null;
    if (!response?.weeks?.length) {
      throw new Error('No data found');
    }
    return response.weeks.toSorted((a, b) => a.from.localeCompare(b.from));
  }

  async function getWeekData(week: ChartWeek, group: string): Promise<WeeklyChartData> {
    const from = `${week.from}T00:00:00`;
    const to = `${week.to}T23:59:59`;
    const url = `${config.baseUrl}api/charts/by_tracks_with_top_channels?count=50&countries=ISR&from=${from}&group=${group}&media_type=songs&play_type=full&to=${to}`;
    const chart = await dataFetcher(url) as GroupChartEntry[];
    const relevantEntries = chart.filter((entry) => entry.track_country === 'ISR').slice(0, 10);
    return {
      entries: relevantEntries.map(({ title, artist }, index) => ({
        title,
        artist,
        position: (index + 1).toString(),
      })),
      week: formatWeek(week),
    };
  }

  async function getMediaForestData(group?: string): Promise<WeeklyChartData> {
    const weeks = await getWeeks();
    const lastWeek = weeks.findLast((week) => week.year === currentFullYear);
    if (!lastWeek) {
      throw new Error('No last week found');
    }
    const weekPage = `${config.page}/${lastWeekPath}`;
    const weekMarker = `${lastWeek.week} ${formatDate(lastWeek.from, '-')} ${formatDate(lastWeek.to, '-')}`;
    const { content: weekContent, revid } = await getContent(wikiApi, weekPage);
    if (weekContent === weekMarker) {
      console.log('No changes');
      return {
        entries: [],
        week: formatWeek(lastWeek),
      };
    }

    const chart = group ? await getWeekData(lastWeek, group) : await getRadioData(lastWeek);
    if (chart.entries.length) {
      await wikiApi.edit(weekPage, 'עדכון מדיה פורסט', weekMarker, revid);
    }
    return chart;
  }

  async function getOldData(start: number, end: number, group?: string) {
    const weeks = (await getWeeks()).filter(({ year }) => year >= start && year <= end);
    const data: WeeklyChartData[] = [];
    for (const week of weeks) {
      const chart = group ? await getWeekData(week, group) : await getRadioData(week);
      data.push(chart);
    }
    return data;
  }

  async function updateChartTable(weeklyCharts: WeeklyChartData[]) {
    const { content, revid } = await getContent(wikiApi, config.page);

    const tablesData = parseTableText(content);
    if (tablesData.length !== 1) {
      throw new Error('Table not found');
    }
    const tableData = tablesData[0];
    for (const weeklyChart of weeklyCharts) {
      tableData.rows.push({
        fields: [weeklyChart.week, ...weeklyChart.entries.map((d) => `"${d.title}" - (${d.artist})`)],
      });
    }

    const newTableText = buildTableWithStyle(
      tableData.rows[0].fields.map((f) => f.toString().trim()),
      tableData.rows.slice(1),
      false,
    );
    const newContent = content.replace(tableData.text, newTableText);
    await wikiApi.edit(config.page, 'עדכון מדיה פורסט', newContent, revid);
  }
  return {
    getMediaForestData,
    updateChartTable,
    getOldData,
  };
}
