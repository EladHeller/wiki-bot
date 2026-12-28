import {
  beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import {
  buildChartDefinition,
  buildSeriesByCompany,
  buildTabularData,
  chartPageTitle,
  Company,
  correctionDateToIsoDate,
  dataPageTitle,
  eligibleCompanies,
  formatReport,
  hasYearOfHistory,
  mayaValueToBillions,
  mergePoints,
  parseDataTemplateData,
  parseHebrewValueDate,
  parsePrettyMarketValue,
  parseTabularPoints,
} from '../marketCapCharts/core';
import {
  MarketCapChartsDeps,
  planCompanies,
  runMarketCapCharts,
} from '../marketCapCharts';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';

const bezeq: Company = {
  mayaId: 230,
  articleTitle: 'בזק',
  companyName: 'בזק החברה הישראלית לתקשורת בע"מ',
  wikidataId: 'Q123456',
};
const young: Company = { mayaId: 2443, articleTitle: 'י.ד. ברזאני', companyName: 'י.ד. ברזאני בע"מ' };

describe('market cap charts core', () => {
  it('parses Hebrew value dates with and without the ב prefix', () => {
    expect(parseHebrewValueDate('25 בדצמבר 2026')).toBe('2026-12-25');
    expect(parseHebrewValueDate('1 במרץ 2024')).toBe('2024-03-01');
    expect(parseHebrewValueDate('29 בפברואר 2024')).toBe('2024-02-29');
    expect(parseHebrewValueDate('לא תאריך')).toBeNull();
  });

  it('parses pretty market values in all units to billions', () => {
    expect([
      parsePrettyMarketValue('20.3 [[מיליארד]] [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue('471 [[מיליון]] [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue('900 [[1000 (מספר)|אלף]] [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue('1,234 [[מיליארד]] [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue('0 [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue(''),
    ]).toStrictEqual([20.3, 0.471, 0.0009, 1234, null, null]);
  });

  it('keeps the earliest revision value per value date', () => {
    const revisions = [
      parseDataTemplateData({
        timestamp: '8 בינואר 2026',
        230: '20.1 [[מיליארד]] [[שקל חדש|ש"ח]]',
      }),
      parseDataTemplateData({
        timestamp: '8 בינואר 2026',
        230: '20.2 [[מיליארד]] [[שקל חדש|ש"ח]]',
      }),
      parseDataTemplateData({
        timestamp: '7 בינואר 2026',
        230: '20.2 [[מיליארד]] [[שקל חדש|ש"ח]]',
        '#default': '',
      }),
    ].filter((revision) => revision != null);

    expect(buildSeriesByCompany(revisions).get(230)).toStrictEqual([
      ['2026-01-07', 20.2],
      ['2026-01-08', 20.2],
    ]);
  });

  it('prefers the per-company date over the global timestamp', () => {
    const revisions = [
      parseDataTemplateData({
        timestamp: '8 בינואר 2026',
        230: '20.4 [[מיליארד]] [[שקל חדש|ש"ח]]',
        '230/date': '9 בינואר 2026',
        155: '1.2 [[מיליארד]] [[שקל חדש|ש"ח]]',
      }),
      parseDataTemplateData({
        230: '20.2 [[מיליארד]] [[שקל חדש|ש"ח]]',
        '230/date': '8 בינואר 2026',
      }),
    ].filter((revision) => revision != null);

    expect(buildSeriesByCompany(revisions).get(230)).toStrictEqual([
      ['2026-01-08', 20.2],
      ['2026-01-09', 20.4],
    ]);
    expect(buildSeriesByCompany(revisions).get(155)).toStrictEqual([
      ['2026-01-08', 1.2],
    ]);
  });

  it('keeps the latest revision value for a per-company date', () => {
    const revisions = [
      parseDataTemplateData({
        timestamp: '8 בינואר 2026',
        230: '20.3 [[מיליארד]] [[שקל חדש|ש"ח]]',
        '230/date': '8 בינואר 2026',
      }),
      parseDataTemplateData({
        timestamp: '8 בינואר 2026',
        230: '20.2 [[מיליארד]] [[שקל חדש|ש"ח]]',
        '230/date': '8 בינואר 2026',
      }),
    ].filter((revision) => revision != null);

    expect(buildSeriesByCompany(revisions).get(230)).toStrictEqual([
      ['2026-01-08', 20.3],
    ]);
    expect(parseDataTemplateData({ 230: '20.3 [[מיליארד]] [[שקל חדש|ש"ח]]' })).toBeNull();
  });

  it('requires at least one year of history', () => {
    expect(hasYearOfHistory([['2025-12-27', 1]], '2026-12-27')).toBe(true);
    expect(hasYearOfHistory([['2025-12-28', 1]], '2026-12-27')).toBe(false);
    expect(hasYearOfHistory([], '2026-12-27')).toBe(false);

    const series = new Map([
      [230, [['2024-02-29', 13.3]] as [string, number][]],
      [2443, [['2026-11-13', 0.5]] as [string, number][]],
    ]);

    expect(eligibleCompanies([young, bezeq], series, '2026-12-27').map((c) => c.mayaId))
      .toStrictEqual([230]);
  });

  it('converts Maya values and correction dates', () => {
    expect(mayaValueToBillions(20_345_678_901)).toBe(20.345679);
    expect(mayaValueToBillions(null)).toBeNull();
    expect(mayaValueToBillions(0)).toBeNull();
    expect(correctionDateToIsoDate('2026-12-25T00:00:00.000Z')).toBe('2026-12-25');
    expect(correctionDateToIsoDate('junk')).toBeNull();
  });

  it('builds descriptive production page names and definitions', () => {
    expect([dataPageTitle(230), chartPageTitle(230)]).toStrictEqual([
      'Data:Market capitalization/TASE/230.tab',
      'Data:Market capitalization/TASE/230.chart',
    ]);

    const tab = JSON.parse(buildTabularData(bezeq, [['2024-02-29', 13.3]]));

    expect(tab.license).toBe('CC0-1.0');
    expect(tab.sources).toContain('maya.tase.co.il/company/230');
    expect(tab.description.en).toContain('Maya ID 230, Wikidata Q123456');
    expect(tab.data).toStrictEqual([['2024-02-29', 13.3]]);
  });

  it('builds a chart definition pointing at the data page', () => {
    const chart = JSON.parse(buildChartDefinition(bezeq));

    expect(chart.source).toBe('Market capitalization/TASE/230.tab');
    expect(chart.title.he).toBe('שווי השוק של בזק');
    expect(() => buildTabularData(bezeq, [])).toThrow('No market-cap points');
  });

  it('merges points by date and parses existing tabular data', () => {
    expect(mergePoints(
      [['2026-12-24', 20.8], ['2026-12-25', 20.3]],
      [['2026-12-25', 20.35], ['2026-12-28', 20.4]],
    )).toStrictEqual([
      ['2026-12-24', 20.8],
      ['2026-12-25', 20.35],
      ['2026-12-28', 20.4],
    ]);
    expect(parseTabularPoints('{"data":[["2026-12-25",20.3]]}'))
      .toStrictEqual([['2026-12-25', 20.3]]);
    expect(parseTabularPoints('not json')).toBeNull();
    expect(parseTabularPoints('{"data":[["2026-12-25","x"]]}')).toBeNull();
  });
});

describe('market cap charts planning', () => {
  const heApi = WikiApiMock();
  const commonsApi = WikiApiMock();
  const deps: MarketCapChartsDeps = {
    heApi,
    commonsApi,
    fetchMaya: jest.fn(async (mayaId: number) => ({
      id: mayaId,
      marketValue: 20_400_000_000,
      correctionDate: '2026-12-28T00:00:00.000Z',
    })),
    sleepMs: jest.fn(async () => undefined),
    today: '2026-12-28',
  };
  const company = {
    ...bezeq,
    points: [['2024-02-29', 13.3], ['2026-12-25', 20.3]] as [string, number][],
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('plans creation when the Commons pages are missing', async () => {
    commonsApi.info.mockResolvedValue([
      { title: dataPageTitle(230), missing: '' },
      { title: chartPageTitle(230), missing: '' },
    ]);
    const [plan] = await planCompanies(deps, [company]);

    expect(plan.action).toBe('create');
    expect(plan.newPoints).toStrictEqual([
      ['2024-02-29', 13.3],
      ['2026-12-25', 20.3],
      ['2026-12-28', 20.4],
    ]);
    expect(commonsApi.create).not.toHaveBeenCalled();
    expect(commonsApi.edit).not.toHaveBeenCalled();
  });

  it('plans an update only when a new point arrives', async () => {
    commonsApi.info.mockResolvedValue([
      { title: dataPageTitle(230), lastrevid: 1 },
      { title: chartPageTitle(230), lastrevid: 2 },
    ]);
    commonsApi.pagesContent.mockResolvedValue({
      [dataPageTitle(230)]: buildTabularData(bezeq, company.points),
      [chartPageTitle(230)]: buildChartDefinition(bezeq),
    });
    const [plan] = await planCompanies(deps, [company]);

    expect(plan.action).toBe('update');
    expect(plan.newPoints).toContainEqual(['2026-12-28', 20.4]);
    expect(plan.totalPoints).toBe(3);
  });

  it('refuses to apply before Commons approval', async () => {
    await expect(runMarketCapCharts(deps, { apply: true }))
      .rejects.toThrow('not approved yet');
    expect(commonsApi.create).not.toHaveBeenCalled();
    expect(commonsApi.edit).not.toHaveBeenCalled();
  });

  it('formats a Hebrew report with action counts', () => {
    const report = formatReport([{
      company,
      action: 'create',
      newPoints: company.points,
      totalPoints: 2,
    }], '2026-12-28', false);

    expect(report).toContain('חברות זכאיות');
    expect(report).toContain('[[בזק]]');
    expect(report).toContain('ליצירה: 1');
  });
});
