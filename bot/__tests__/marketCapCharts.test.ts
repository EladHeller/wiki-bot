import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import {
  buildChartDefinition,
  buildSeriesByCompany,
  buildTabularData,
  chartPageTitle,
  Company,
  CompanySeries,
  MarketCapPoint,
  correctionDateToIsoDate,
  dataPageTitle,
  eligibleCompanies,
  fillMissingPoints,
  formatReport,
  hasYearOfHistory,
  mayaValueToBillions,
  mergePoints,
  oneYearBefore,
  parseDataTemplateData,
  parseHebrewValueDate,
  parsePrettyMarketValue,
  parseTabularPoints,
} from '../marketCapCharts/core';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';

const wikiApiFactoryMock: any = jest.fn(() => WikiApiMock());
const baseWikiApiMock: any = jest.fn(() => ({}));
const getMarketValueByIdMock: any = jest.fn();
const markRunFailedMock = jest.fn();

jest.unstable_mockModule('../API/mayaMarketValue', () => ({
  getMarketValueById: getMarketValueByIdMock,
}));
jest.unstable_mockModule('../decorators/shabathProtector', () => ({
  default: (cb: any) => cb,
}));
jest.unstable_mockModule('../runHistory/identity', () => ({
  withRun: async (_runId: string, fn: any) => fn(),
  currentRun: () => undefined,
  runIdFromEvent: (event: any) => event?.runId,
  markRunFailed: markRunFailedMock,
}));
jest.unstable_mockModule('../wiki/BaseWikiApi', () => ({ default: baseWikiApiMock }));
jest.unstable_mockModule('../wiki/WikiApi', () => ({ default: wikiApiFactoryMock }));

const {
  applyPlans,
  COMMONS_APPROVAL,
  createMarketCapChartsDeps,
  main,
  planCompanies,
  readCompanies,
  readSeedSeries,
  runMarketCapCharts,
  selectChunk,
} = await import('../marketCapCharts');

const bezeq: Company = {
  mayaId: 230,
  articleTitle: 'בזק',
  companyName: 'בזק החברה הישראלית לתקשורת בע"מ',
  wikidataId: 'Q123456',
};
const young: Company = { mayaId: 2443, articleTitle: 'י.ד. ברזאני', companyName: 'י.ד. ברזאני בע"מ' };
const company: CompanySeries = {
  ...bezeq,
  points: [['2024-02-29', 13.3], ['2026-12-25', 20.3]],
};

const editSuccess = { edit: { result: 'Success' } };

function writingApiMock() {
  const api = WikiApiMock();
  api.edit.mockResolvedValue(editSuccess as any);
  api.create.mockResolvedValue(editSuccess);
  return api;
}

function makeDeps(overrides: Record<string, any> = {}) {
  return {
    heApi: writingApiMock(),
    commonsApi: writingApiMock(),
    fetchMaya: jest.fn(async (mayaId: number) => ({
      id: mayaId,
      marketValue: 20_400_000,
      correctionDate: '2026-12-28T00:00:00.000Z',
    })),
    sleepMs: jest.fn(async () => undefined),
    today: '2026-12-28',
    ...overrides,
  } as any;
}

function existingBoth(deps: any, tabPoints = company.points, chart = buildChartDefinition(bezeq)) {
  deps.commonsApi.info.mockResolvedValue([
    { title: dataPageTitle(230), lastrevid: 1 },
    { title: chartPageTitle(230), lastrevid: 2 },
  ]);
  deps.commonsApi.pagesContent.mockResolvedValue({
    [dataPageTitle(230)]: buildTabularData(bezeq, tabPoints),
    [chartPageTitle(230)]: chart,
  });
}

function templateContent(data: Record<string, string>) {
  return `{{#switch: {{{ID}}}\n${Object.entries(data).map(([k, v]) => `|${k}=${v}`).join('\n')}\n}}`;
}

function weeklyPoints(): MarketCapPoint[] {
  return Array.from({ length: 53 }, (_, index) => [
    new Date(Date.parse('2025-12-28') + index * 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    10,
  ]);
}

function mockRunInputs(deps: any, companiesData: Record<string, string>) {
  const contents: Record<string, string> = {
    'תבנית:חברות מאיה/נתונים': templateContent(companiesData),
    'תבנית:חברות מאיה/שם מלא/נתונים': templateContent({}),
    'תבנית:חברות מאיה/ויקינתונים/נתונים': templateContent({}),
  };
  deps.heApi.articleContent.mockImplementation(async (title: string) => ({
    content: contents[title] ?? '', revid: 1,
  }));
  const points = weeklyPoints();
  deps.heApi.info.mockResolvedValue([{ title: 'תבנית:שווי שוק חברה בורסאית/נתונים', lastrevid: points.length }]);
  const values = Object.fromEntries(Object.keys(companiesData)
    .filter((key) => /^\d+$/.test(key))
    .map((key) => [key, '10 [[מיליארד]] [[שקל חדש|ש"ח]]']));
  deps.heApi.getArticleRevisions.mockImplementation(async function* revisions() {
    yield points.map(([date], index) => ({
      revid: index + 1,
      slots: {
        main: {
          '*': templateContent({
            timestamp: new Date(date).toLocaleDateString('he-IL', {
              day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
            }),
            ...values,
          }),
        },
      },
    })).reverse();
  });
  deps.commonsApi.info.mockImplementation(async (titles: string[]) => titles.map((title) => ({ title, missing: '' })));
}

function statefulCommons(deps: any, state: Map<string, string>, chartFailures = 0) {
  let failuresLeft = chartFailures;
  deps.commonsApi.info.mockImplementation(async (titles: string[]) => titles.map((title) => (
    state.has(title) ? { title, lastrevid: 1 } : { title, missing: '' }
  )));
  deps.commonsApi.pagesContent.mockImplementation(async (titles: string[]) => Object.fromEntries(
    titles.map((title) => [title, state.get(title)]),
  ));
  deps.commonsApi.create.mockImplementation(async (title: string, _s: string, content: string) => {
    if (title.endsWith('.chart') && failuresLeft > 0) {
      failuresLeft -= 1;
      throw new Error('chart failed');
    }
    state.set(title, content);
    return editSuccess;
  });
}

function pageWithContent(title: string, content: string) {
  return {
    title,
    revisions: [{ revid: 7, slots: { main: { '*': content } } }],
  };
}

describe('market cap charts core', () => {
  it('parses Hebrew value dates with and without the ב prefix', () => {
    expect(parseHebrewValueDate('25 בדצמבר 2026')).toBe('2026-12-25');
    expect(parseHebrewValueDate('1 במרץ 2024')).toBe('2024-03-01');
    expect(parseHebrewValueDate('29 בפברואר 2024')).toBe('2024-02-29');
    expect(parseHebrewValueDate('25 בחודש 2026')).toBeNull();
    expect(parseHebrewValueDate('לא תאריך')).toBeNull();
  });

  it('parses pretty market values in all units to billions', () => {
    expect([
      parsePrettyMarketValue('20.3 [[מיליארד]] [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue('471 [[מיליון]] [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue('900 [[1000 (מספר)|אלף]] [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue('1,234 [[מיליארד]] [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue('2 [[טריליון]] [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue('0 [[מיליארד]] [[שקל חדש|ש"ח]]'),
      parsePrettyMarketValue(''),
    ]).toStrictEqual([20.3, 0.471, 0.0009, 1234, 2000, null, null]);
  });

  it('keeps the earliest revision value per global value date', () => {
    const revisions = [
      parseDataTemplateData({ timestamp: '8 בינואר 2026', 230: '20.1 [[מיליארד]] [[שקל חדש|ש"ח]]' }),
      parseDataTemplateData({ timestamp: '8 בינואר 2026', 230: '20.2 [[מיליארד]] [[שקל חדש|ש"ח]]' }),
      parseDataTemplateData({
        timestamp: '7 בינואר 2026', 230: '20.2 [[מיליארד]] [[שקל חדש|ש"ח]]', '#default': '',
      }),
    ].filter((revision) => revision != null);

    expect(buildSeriesByCompany(revisions).get(230)).toStrictEqual([
      ['2026-01-07', 20.2],
      ['2026-01-08', 20.2],
    ]);
  });

  it('prefers the per-company date and latest dated revision', () => {
    const revisions = [
      parseDataTemplateData({
        timestamp: '8 בינואר 2026',
        230: '20.4 [[מיליארד]] [[שקל חדש|ש"ח]]',
        '230/date': '9 בינואר 2026',
        155: '1.2 [[מיליארד]] [[שקל חדש|ש"ח]]',
      }),
      parseDataTemplateData({
        230: '20.3 [[מיליארד]] [[שקל חדש|ש"ח]]',
        '230/date': '8 בינואר 2026',
      }),
      parseDataTemplateData({
        timestamp: '8 בינואר 2026',
        230: '20.2 [[מיליארד]] [[שקל חדש|ש"ח]]',
        '230/date': '8 בינואר 2026',
      }),
      parseDataTemplateData({
        timestamp: '8 בינואר 2026',
        230: '99 [[מיליארד]] [[שקל חדש|ש"ח]]',
      }),
    ].filter((revision) => revision != null);

    expect(buildSeriesByCompany(revisions).get(230)).toStrictEqual([
      ['2026-01-08', 20.3],
      ['2026-01-09', 20.4],
    ]);
    expect(buildSeriesByCompany(revisions).get(155)).toStrictEqual([['2026-01-08', 1.2]]);
    expect(parseDataTemplateData({ 230: '20.3 [[מיליארד]] [[שקל חדש|ש"ח]]' })).toBeNull();
    expect(parseDataTemplateData({ timestamp: '8 בינואר 2026', 230: 'junk' })).toBeNull();
  });

  it('requires at least one year of history with gaps of at most seven days', () => {
    const points = weeklyPoints();

    expect(hasYearOfHistory(points, '2026-12-28')).toBe(true);
    expect(hasYearOfHistory([...points].reverse(), '2026-12-28')).toBe(true);
    expect(hasYearOfHistory(points.slice(1), '2026-12-28')).toBe(false);
    expect(hasYearOfHistory(points.filter((_, index) => index !== 25), '2026-12-28')).toBe(false);
    expect(hasYearOfHistory([points[0], points[52]], '2026-12-28')).toBe(false);
  });

  it('rejects an empty history', () => {
    expect(hasYearOfHistory([], '2026-12-28')).toBe(false);
  });

  it('checks both edges of the recent year and ignores older gaps and future points', () => {
    const points = weeklyPoints();

    expect(hasYearOfHistory(points, '2027-01-03')).toBe(true);
    expect(hasYearOfHistory(points, '2027-01-04')).toBe(false);
    expect(hasYearOfHistory([...points, ['2027-01-05', 10]], '2027-01-04')).toBe(false);
    expect(hasYearOfHistory([['2020-01-01', 10], ...points], '2026-12-28')).toBe(true);
    expect(hasYearOfHistory([['2020-01-01', 10], ...points.slice(1)], '2026-12-28')).toBe(false);
  });

  it('uses the previous February 28 as the anniversary of leap day', () => {
    expect(oneYearBefore('2024-02-29')).toBe('2023-02-28');
    expect(oneYearBefore('2026-12-28')).toBe('2025-12-28');
  });

  it('only selects companies with continuous history', () => {
    const series = new Map([
      [230, weeklyPoints()],
      [2443, [['2025-12-28', 0.5], ['2026-12-27', 1]] as MarketCapPoint[]],
    ]);

    expect(eligibleCompanies([young, bezeq], series, '2026-12-28').map((c) => c.mayaId))
      .toStrictEqual([230]);
    expect(eligibleCompanies([young], new Map(), '2026-12-28')).toStrictEqual([]);
  });

  it('converts Maya thousands of ILS to billions', () => {
    expect([
      mayaValueToBillions(108_205_961),
      mayaValueToBillions(20_345_679),
      mayaValueToBillions(null),
      mayaValueToBillions(0),
      mayaValueToBillions(-1),
      mayaValueToBillions(Number.NaN),
      correctionDateToIsoDate('2026-12-25T00:00:00.000Z'),
      correctionDateToIsoDate('junk'),
    ]).toStrictEqual([108.205961, 20.345679, null, null, null, null, '2026-12-25', null]);
  });

  it('builds page names, tabular data and chart definitions', () => {
    expect([dataPageTitle(230), chartPageTitle(230)]).toStrictEqual([
      'Data:Market capitalization/TASE/230.tab',
      'Data:Market capitalization/TASE/230.chart',
    ]);

    const tab = JSON.parse(buildTabularData(bezeq, [['2024-02-29', 13.3]]));

    expect([tab.license, tab.sources, tab.description.en]).toStrictEqual([
      'CC0-1.0',
      expect.stringContaining('maya.tase.co.il/company/230'),
      expect.stringContaining('Maya ID 230, Wikidata Q123456'),
    ]);

    const tabNoQid = JSON.parse(buildTabularData(young, [['2026-11-13', 0.5]]));

    expect(tabNoQid.description.en).not.toContain('Wikidata');

    const chart = JSON.parse(buildChartDefinition(bezeq));

    expect([chart.source, chart.title.he])
      .toStrictEqual(['Market capitalization/TASE/230.tab', 'שווי השוק של בזק']);
    expect(() => buildTabularData(bezeq, [])).toThrow('No market-cap points');
  });

  it('merges, fills missing points and parses tabular data', () => {
    expect(mergePoints(
      [['2026-12-24', 20.8], ['2026-12-25', 20.3]],
      [['2026-12-25', 20.35], ['2026-12-28', 20.4]],
    )).toStrictEqual([['2026-12-24', 20.8], ['2026-12-25', 20.35], ['2026-12-28', 20.4]]);
    expect(fillMissingPoints(
      [['2026-12-25', 20.345679]],
      [['2026-12-01', 19.1], ['2026-12-25', 20.3]],
    )).toStrictEqual([['2026-12-01', 19.1], ['2026-12-25', 20.345679]]);
    expect(parseTabularPoints('{"data":[["2026-12-25",20.3]]}'))
      .toStrictEqual([['2026-12-25', 20.3]]);
    expect([
      parseTabularPoints('not json'),
      parseTabularPoints('{}'),
      parseTabularPoints('{"data":[["2026-12-25","x"]]}'),
      parseTabularPoints('{"data":[[1,20.3]]}'),
    ]).toStrictEqual([null, null, null, null]);
  });

  it('formats reports for planning and applied runs', () => {
    const plan = {
      company,
      action: 'create' as const,
      tabAction: 'create' as const,
      chartAction: 'create' as const,
      fillPoints: company.points,
      currentPoint: null,
      newPoints: company.points,
      mergedPoints: company.points,
      totalPoints: 2,
    };

    expect(formatReport([plan], '2026-12-28', false)).toContain('ליצירה: 1');

    const applied = formatReport([plan], '2026-12-28', true, 284);

    expect(applied).toContain('דוח ריצת');
    expect(applied).toContain('חברות זכאיות (ערך בוויקיפדיה ושנה ומעלה של היסטוריה עם פערים של עד שבעה ימים): 284');
    expect(applied).toContain('[[בזק]]');
  });
});

describe('market cap charts planning', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    COMMONS_APPROVAL.approved = false;
  });

  afterEach(() => {
    COMMONS_APPROVAL.approved = false;
  });

  it('plans creation when the Commons pages are missing', async () => {
    const deps = makeDeps();
    deps.commonsApi.info.mockResolvedValue([
      { title: dataPageTitle(230), missing: '' },
      { title: chartPageTitle(230), missing: '' },
    ]);
    const [plan] = await planCompanies(deps, [company]);

    expect(plan.action).toBe('create');
    expect(plan.tabAction).toBe('create');
    expect(plan.chartAction).toBe('create');
    expect(plan.mergedPoints).toStrictEqual([
      ['2024-02-29', 13.3],
      ['2026-12-25', 20.3],
      ['2026-12-28', 20.4],
    ]);
    expect(deps.commonsApi.create).not.toHaveBeenCalled();
  });

  it('batches info titles by 50 for more than 25 companies', async () => {
    const deps = makeDeps();
    const companies = Array.from({ length: 30 }, (_, i) => ({
      ...bezeq, mayaId: 1000 + i, points: company.points,
    }));
    deps.commonsApi.info.mockImplementation(async (titles: string[]) => titles.map((title) => ({ title, missing: '' })));
    await planCompanies(deps, companies);

    expect(deps.commonsApi.info.mock.calls.map(([titles]: any) => titles.length))
      .toStrictEqual([50, 10]);
  });

  it('fills gaps without overwriting raw points and current raw wins', async () => {
    const deps = makeDeps();
    const history: CompanySeries = {
      ...bezeq,
      points: [
        ['2024-02-29', 13.3],
        ['2026-11-01', 19.1],
        ['2026-12-25', 20.3],
        ['2026-12-28', 20.3],
      ],
    };
    existingBoth(deps, [['2024-02-29', 13.3], ['2026-12-25', 20.345679]]);
    const [plan] = await planCompanies(deps, [history]);

    expect(plan.tabAction).toBe('update');
    expect(plan.mergedPoints).toStrictEqual([
      ['2024-02-29', 13.3],
      ['2026-11-01', 19.1],
      ['2026-12-25', 20.345679],
      ['2026-12-28', 20.4],
    ]);
    expect(plan.newPoints).toStrictEqual([['2026-11-01', 19.1], ['2026-12-28', 20.4]]);
  });

  it('plans chart creation and stale-chart update independently of the tab', async () => {
    const deps = makeDeps();
    deps.fetchMaya.mockResolvedValue({ id: 230, marketValue: null, correctionDate: 'junk' });
    deps.commonsApi.info.mockResolvedValue([
      { title: dataPageTitle(230), lastrevid: 1 },
      { title: chartPageTitle(230), missing: '' },
    ]);
    deps.commonsApi.pagesContent.mockResolvedValue({
      [dataPageTitle(230)]: buildTabularData(bezeq, company.points),
    });
    const [missingChart] = await planCompanies(deps, [company]);

    expect([missingChart.tabAction, missingChart.chartAction, missingChart.action])
      .toStrictEqual(['unchanged', 'create', 'create']);

    existingBoth(deps, company.points, '{"stale":true}');
    const [staleChart] = await planCompanies(deps, [company]);

    expect([staleChart.tabAction, staleChart.chartAction, staleChart.action])
      .toStrictEqual(['unchanged', 'update', 'update']);
  });

  it('plans unchanged and skip-no-current-value', async () => {
    const deps = makeDeps();
    existingBoth(deps, [...company.points, ['2026-12-28', 20.4]]);
    const [unchanged] = await planCompanies(deps, [company]);

    expect(unchanged.action).toBe('unchanged');

    deps.fetchMaya.mockResolvedValue({ id: 230, marketValue: 0, correctionDate: '2026-12-28' });
    existingBoth(deps);
    const [skip] = await planCompanies(deps, [company]);

    expect(skip.action).toBe('skip-no-current-value');
    expect(skip.currentPoint).toBeNull();
  });

  it('reports existing titles without returned content as errors', async () => {
    const deps = makeDeps();
    deps.commonsApi.info.mockResolvedValue([
      { title: dataPageTitle(230), lastrevid: 1 },
      { title: chartPageTitle(230), lastrevid: 2 },
    ]);
    deps.commonsApi.pagesContent.mockResolvedValue({});
    const [plan] = await planCompanies(deps, [company]);

    expect([plan.action, plan.tabAction, plan.chartAction]).toStrictEqual(['error', 'error', 'error']);
  });

  it('reports unparseable existing tab content as an error', async () => {
    const deps = makeDeps();
    deps.commonsApi.info.mockResolvedValue([
      { title: dataPageTitle(230), lastrevid: 1 },
      { title: chartPageTitle(230), lastrevid: 2 },
    ]);
    deps.commonsApi.pagesContent.mockResolvedValue({
      [dataPageTitle(230)]: 'not json',
      [chartPageTitle(230)]: buildChartDefinition(bezeq),
    });
    const [plan] = await planCompanies(deps, [company]);

    expect([plan.action, plan.tabAction, plan.chartAction]).toStrictEqual(['error', 'error', 'error']);
  });

  it('never treats an omitted info result or missing chart content as a confirmed missing page', async () => {
    const deps = makeDeps();
    deps.commonsApi.info.mockResolvedValue([
      { title: dataPageTitle(230), lastrevid: 1 },
    ]);
    deps.commonsApi.pagesContent.mockResolvedValue({
      [dataPageTitle(230)]: buildTabularData(bezeq, company.points),
    });
    const [omitted] = await planCompanies(deps, [company]);

    expect(omitted.action).toBe('error');

    deps.commonsApi.info.mockResolvedValue([
      { title: dataPageTitle(230), lastrevid: 1 },
      { title: chartPageTitle(230), lastrevid: 2 },
    ]);
    const [unreadable] = await planCompanies(deps, [company]);

    expect(unreadable.action).toBe('error');
    expect(deps.fetchMaya).not.toHaveBeenCalled();
  });

  it('compares chart definitions semantically rather than by whitespace', async () => {
    const deps = makeDeps();
    existingBoth(deps, [...company.points, ['2026-12-28', 20.4]], JSON.stringify(JSON.parse(buildChartDefinition(bezeq))));
    const [plan] = await planCompanies(deps, [company]);

    expect(plan.action).toBe('unchanged');
  });

  it('isolates a failed Maya request and still plans the next company', async () => {
    const deps = makeDeps();
    const second = { ...company, mayaId: 231 };
    statefulCommons(deps, new Map());
    deps.fetchMaya.mockRejectedValueOnce(new Error('Maya unavailable'));
    const plans = await planCompanies(deps, [company, second]);

    expect(plans.map(({ action }) => action)).toStrictEqual(['error', 'create']);
    await expect(applyPlans(deps, plans)).resolves.toStrictEqual({
      edits: 2,
      outcomes: [
        { mayaId: 230, edits: 0, status: 'failed' },
        { mayaId: 231, edits: 2, status: 'completed' },
      ],
    });
    expect(deps.commonsApi.create.mock.calls.map(([title]: any) => title))
      .toStrictEqual([dataPageTitle(231), chartPageTitle(231)]);
  });
});

describe('market cap charts applying', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    COMMONS_APPROVAL.approved = false;
  });

  afterEach(() => {
    COMMONS_APPROVAL.approved = false;
  });

  async function planned(deps: any, setup: (d: any) => void) {
    setup(deps);
    return planCompanies(deps, [company]);
  }

  it('creates both pages with edit spacing, then replans unchanged', async () => {
    const deps = makeDeps();
    const state = new Map<string, string>();
    statefulCommons(deps, state);
    const [plan] = await planCompanies(deps, [company]);

    await expect(applyPlans(deps, [plan])).resolves.toMatchObject({ edits: 2 });
    expect(deps.sleepMs).toHaveBeenCalledWith(5000);

    const [second] = await planCompanies(deps, [company]);

    expect(second.action).toBe('unchanged');
    await expect(applyPlans(deps, [second])).resolves.toMatchObject({ edits: 0 });
  });

  it('retries chart creation after partial creation', async () => {
    const deps = makeDeps();
    const state = new Map<string, string>();
    statefulCommons(deps, state, 1);
    const [plan] = await planCompanies(deps, [company]);

    await expect(applyPlans(deps, [plan])).resolves.toStrictEqual({
      edits: 1, outcomes: [{ mayaId: 230, edits: 1, status: 'failed' }],
    });
    expect(state.has(dataPageTitle(230))).toBe(true);

    const [retry] = await planCompanies(deps, [company]);

    expect([retry.tabAction, retry.chartAction]).toStrictEqual(['unchanged', 'create']);
    await expect(applyPlans(deps, [retry])).resolves.toMatchObject({ edits: 1 });
    expect(state.has(chartPageTitle(230))).toBe(true);
  });

  it('updates tab and stale chart, preserving raw points at apply time', async () => {
    const deps = makeDeps();
    const plans = await planned(deps, (d) => existingBoth(
      d,
      [['2024-02-29', 13.3], ['2026-12-25', 20.345679]],
      '{"stale":true}',
    ));
    const pages = new Map([
      [dataPageTitle(230), buildTabularData(bezeq, [['2024-02-29', 13.3], ['2026-12-25', 20.345679]])],
      [chartPageTitle(230), '{"stale":true}'],
    ]);
    deps.commonsApi.getPage.mockImplementation(
      async (title: string) => pageWithContent(title, pages.get(title) as string),
    );

    await expect(applyPlans(deps, plans)).resolves.toMatchObject({ edits: 2 });

    const tabEdit = deps.commonsApi.edit.mock.calls.find(([title]: any) => title.endsWith('.tab'));

    expect(JSON.parse(tabEdit[2]).data).toContainEqual(['2026-12-25', 20.345679]);
    expect(JSON.parse(tabEdit[2]).data).toContainEqual(['2026-12-28', 20.4]);
  });

  it('updates a tab from fill points when there is no current Maya point', async () => {
    const deps = makeDeps();
    deps.fetchMaya.mockResolvedValue({ id: 230, marketValue: null, correctionDate: 'junk' });
    const history = { ...company, points: [...company.points, ['2026-11-01', 19.1]] as [string, number][] };
    existingBoth(deps);
    const plans = await planCompanies(deps, [history]);
    deps.commonsApi.getPage.mockResolvedValue({
      title: dataPageTitle(230),
      revisions: [{ revid: 7, slots: { main: { '*': buildTabularData(bezeq, company.points) } } }],
    });

    await expect(applyPlans(deps, plans)).resolves.toMatchObject({ edits: 1 });
    expect(JSON.parse(deps.commonsApi.edit.mock.calls[0][2]).data)
      .toContainEqual(['2026-11-01', 19.1]);
  });

  it('records a failure when tab or chart revision is missing at apply time', async () => {
    const deps = makeDeps();
    const tabPlans = await planned(deps, (d) => existingBoth(d));
    deps.commonsApi.getPage.mockResolvedValue({ title: dataPageTitle(230), missing: '' });

    await expect(applyPlans(deps, tabPlans)).resolves.toStrictEqual({
      edits: 0, outcomes: [{ mayaId: 230, edits: 0, status: 'failed' }],
    });

    const chartDeps = makeDeps();
    chartDeps.fetchMaya.mockResolvedValue({ id: 230, marketValue: null, correctionDate: 'junk' });
    const chartPlans = await planned(chartDeps, (d) => existingBoth(d, company.points, '{"stale":true}'));
    chartDeps.commonsApi.getPage.mockResolvedValue({ title: chartPageTitle(230), missing: '' });

    await expect(applyPlans(chartDeps, chartPlans)).resolves.toStrictEqual({
      edits: 0, outcomes: [{ mayaId: 230, edits: 0, status: 'failed' }],
    });
  });

  it('defers remaining edits when the invocation approaches its deadline and can resume', async () => {
    const remainingMs = jest.fn().mockReturnValue(200000);
    const deps = makeDeps({ remainingMs });
    const state = new Map<string, string>();
    statefulCommons(deps, state);
    const second = { ...company, mayaId: 231 };
    const plans = await planCompanies(deps, [company, second]);
    remainingMs.mockReturnValueOnce(200000).mockReturnValueOnce(200000).mockReturnValue(80000);

    await expect(applyPlans(deps, plans)).resolves.toStrictEqual({
      edits: 1,
      outcomes: [
        { mayaId: 230, edits: 1, status: 'deferred' },
        { mayaId: 231, edits: 0, status: 'deferred' },
      ],
    });
    expect([...state.keys()]).toStrictEqual([dataPageTitle(230)]);

    remainingMs.mockReturnValue(200000);
    const retry = await planCompanies(deps, [company, second]);

    await expect(applyPlans(deps, retry)).resolves.toMatchObject({ edits: 3 });
    expect(state.size).toBe(4);
  });

  it('does not count a successful no-op response as an edit', async () => {
    const deps = makeDeps();
    existingBoth(deps);
    const plans = await planCompanies(deps, [company]);
    deps.commonsApi.getPage.mockResolvedValue(
      pageWithContent(dataPageTitle(230), buildTabularData(bezeq, company.points)),
    );
    deps.commonsApi.edit.mockResolvedValue({ edit: { result: 'Success', nochange: '' } });

    await expect(applyPlans(deps, plans)).resolves.toStrictEqual({
      edits: 0, outcomes: [{ mayaId: 230, edits: 0, status: 'completed' }],
    });
  });

  it.each([{ edit: { result: 'Failure' } }, {}, undefined])(
    'does not count an unconfirmed write as a successful edit (%o)',
    async (response) => {
      const deps = makeDeps();
      statefulCommons(deps, new Map());
      const second = { ...company, mayaId: 231 };
      const plans = await planCompanies(deps, [company, second]);
      deps.commonsApi.create.mockResolvedValueOnce(response);

      await expect(applyPlans(deps, plans)).resolves.toStrictEqual({
        edits: 2,
        outcomes: [
          { mayaId: 230, edits: 0, status: 'failed' },
          { mayaId: 231, edits: 2, status: 'completed' },
        ],
      });
      expect(deps.commonsApi.create.mock.calls.map(([title]: any) => title))
        .toStrictEqual([dataPageTitle(230), dataPageTitle(231), chartPageTitle(231)]);
    },
  );

  it('continues after a write failure and rate-limits subsequent attempts', async () => {
    const deps = makeDeps();
    statefulCommons(deps, new Map());
    const second = { ...company, mayaId: 231 };
    const plans = await planCompanies(deps, [company, second]);
    deps.commonsApi.create.mockRejectedValueOnce(new Error('create failed'));

    await expect(applyPlans(deps, plans)).resolves.toStrictEqual({
      edits: 2,
      outcomes: [
        { mayaId: 230, edits: 0, status: 'failed' },
        { mayaId: 231, edits: 2, status: 'completed' },
      ],
    });
    expect(deps.sleepMs.mock.calls).toStrictEqual([[5000], [5000]]);
  });
});

describe('market cap charts reading and running', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    COMMONS_APPROVAL.approved = false;
  });

  afterEach(() => {
    COMMONS_APPROVAL.approved = false;
  });

  it('reads companies with fallbacks and filters', async () => {
    const deps = makeDeps();
    const contents: Record<string, string> = {
      'תבנית:חברות מאיה/נתונים': templateContent({
        230: 'בזק', 155: 'מנרב', abc: 'x', 999: '',
      }),
      'תבנית:חברות מאיה/שם מלא/נתונים': templateContent({ 230: 'בזק בע"מ' }),
      'תבנית:חברות מאיה/ויקינתונים/נתונים': templateContent({ 230: 'Q1', 155: 'junk' }),
    };
    deps.heApi.articleContent.mockImplementation(async (title: string) => ({ content: contents[title] }));

    await expect(readCompanies(deps.heApi)).resolves.toStrictEqual([
      {
        mayaId: 155, articleTitle: 'מנרב', companyName: 'מנרב', wikidataId: undefined,
      },
      {
        mayaId: 230, articleTitle: 'בזק', companyName: 'בזק בע"מ', wikidataId: 'Q1',
      },
    ]);
  });

  it('reads seed series across revision batches and skips empty revisions', async () => {
    const deps = makeDeps();
    deps.heApi.getArticleRevisions.mockImplementation(async function* revisions() {
      yield [
        { slots: { main: { '*': templateContent({ timestamp: '25 בדצמבר 2026', 230: '20.3 [[מיליארד]] [[שקל חדש|ש"ח]]' }) } } },
        { slots: { main: {} } },
        {},
      ];
      yield [
        { slots: { main: { '*': templateContent({ timestamp: '29 בפברואר 2024', 230: '13.3 [[מיליארד]] [[שקל חדש|ש"ח]]' }) } } },
      ];
    });
    const series = await readSeedSeries(deps.heApi);

    expect(series.get(230)).toStrictEqual([['2024-02-29', 13.3], ['2026-12-25', 20.3]]);
  });

  it('stops planning Maya requests before the deadline and defers remaining companies', async () => {
    let remaining = 200_000;
    const deps = makeDeps({ remainingMs: () => remaining });
    const second = { ...company, mayaId: 231 };
    statefulCommons(deps, new Map());
    deps.fetchMaya.mockImplementationOnce(async () => {
      remaining = 80_000;
      return { id: 230, marketValue: 20_400_000, correctionDate: '2026-12-28' };
    });

    const plans = await planCompanies(deps, [company, second]);

    expect(plans.map(({ action }) => action)).toStrictEqual(['create', 'deferred']);
    expect(deps.fetchMaya).toHaveBeenCalledTimes(1);
    expect((await applyPlans(deps, plans)).outcomes.map(({ status }) => status))
      .toStrictEqual(['deferred', 'deferred']);
  });

  it('does not hide an unexpected error when reading Commons pages', async () => {
    const deps = makeDeps();
    deps.commonsApi.info.mockRejectedValue(new Error('API unavailable'));

    await expect(planCompanies(deps, [company])).rejects.toThrow('API unavailable');
  });

  it('fails before reading the history when the initial time budget is exhausted', async () => {
    const deps = makeDeps({ remainingMs: () => 20_000 });

    await expect(runMarketCapCharts(deps)).rejects.toThrow('Not enough time remaining');
    expect(deps.heApi.getArticleRevisions).not.toHaveBeenCalled();
  });

  it('refuses apply before approval and dryRun with apply', async () => {
    const deps = makeDeps();

    await expect(runMarketCapCharts(deps, { apply: true })).rejects.toThrow('not approved yet');
    await expect(runMarketCapCharts(deps, { apply: true, dryRun: true }))
      .rejects.toThrow('dryRun cannot be combined');
    await expect(main({ apply: true, dryRun: true }, undefined, deps))
      .rejects.toThrow('dryRun cannot be combined');
    expect(deps.commonsApi.create).not.toHaveBeenCalled();
  });

  it('report-only run plans all eligible and reports the full total', async () => {
    const deps = makeDeps();
    mockRunInputs(deps, { 230: 'בזק', 155: 'מנרב' });
    const result = await runMarketCapCharts(deps);

    expect(result.eligible).toBe(2);
    expect(result.plans).toHaveLength(2);
    expect(result.edits).toBe(0);
    expect(result.report).toContain('שבעה ימים): 2');
  });

  it('applies the same eligibility rule to history returned by a cache reader', async () => {
    const readHistory = jest.fn(async () => new Map<number, MarketCapPoint[]>([
      [230, weeklyPoints()],
      [155, [['2025-12-28', 10], ['2026-12-27', 10]]],
    ]));
    const deps = makeDeps({ readHistory });
    mockRunInputs(deps, { 230: 'בזק', 155: 'מנרב' });

    const result = await runMarketCapCharts(deps);

    expect(result.eligible).toBe(1);
    expect(result.plans.map(({ company: item }) => item.mayaId)).toStrictEqual([230]);
    expect(deps.heApi.getArticleRevisions).not.toHaveBeenCalled();
    expect(deps.fetchMaya).toHaveBeenCalledTimes(1);
  });

  it('approved chunked apply covers growth beyond 300 across partitions', async () => {
    const items = Array.from({ length: 350 }, (_, i) => ({ mayaId: i }));
    const covered = [0, 1, 2, 3, 4, 5].flatMap(
      (chunkIndex) => selectChunk(items, { chunkIndex, chunkCount: 6 }),
    );

    expect([
      new Set(covered).size,
      selectChunk(items, { offset: 340 }).length,
      selectChunk(items, { offset: 10, limit: 5 }).map(({ mayaId }) => mayaId),
      selectChunk(items, {}).length,
      selectChunk(items, { chunkCount: 6 }).length,
      selectChunk(items, { chunkIndex: 0 }).length,
    ]).toStrictEqual([350, 10, [10, 11, 12, 13, 14], 50, 59, 350]);
    expect([
      () => selectChunk(items, { chunkIndex: 6, chunkCount: 6 }),
      () => selectChunk(items, { chunkIndex: -1, chunkCount: 6 }),
      () => selectChunk(items, { chunkCount: 0 }),
      () => selectChunk(items, { chunkIndex: 0.5, chunkCount: 6 }),
    ].map((fn) => {
      try {
        fn();
        return 'no throw';
      } catch (error: any) {
        return error.message;
      }
    })).toStrictEqual([
      'Invalid chunk 6/6', 'Invalid chunk -1/6', 'Invalid chunk 0/0', 'Invalid chunk 0.5/6',
    ]);

    COMMONS_APPROVAL.approved = true;
    const deps = makeDeps();
    const companiesData = Object.fromEntries(
      Array.from({ length: 350 }, (_, i) => [1000 + i, `חברה ${i}`]),
    );
    mockRunInputs(deps, companiesData);
    const result = await runMarketCapCharts(deps, { apply: true, chunkIndex: 5, chunkCount: 6 });

    expect([
      result.eligible,
      result.plans.length,
      result.plans.length > 0,
      result.edits === result.plans.length * 2,
      result.report.includes('שבעה ימים): 350'),
    ]).toStrictEqual([350, 59, true, true, true]);
  });

  it('uses a stable partition when eligibility changes and rejects invalid slice options', () => {
    const items = [230, 231, 232, 233, 234].map((mayaId) => ({ mayaId }));
    const partition = { chunkIndex: 0, chunkCount: 2 };
    const selected = selectChunk(items, partition);

    expect(selected.map(({ mayaId }) => mayaId)).toStrictEqual([230, 232, 234]);
    expect(selectChunk([{ mayaId: 229 }, ...items.slice(0, 1), ...items.slice(2)], partition))
      .toStrictEqual(selected);
    expect(() => selectChunk(items, { offset: -1 })).toThrow('Invalid offset/limit');
    expect(() => selectChunk(items, { limit: 0 })).toThrow('Invalid offset/limit');
  });

  it('does not fetch or plan companies outside the assigned partition', async () => {
    COMMONS_APPROVAL.approved = true;
    const deps = makeDeps();
    mockRunInputs(deps, { 230: 'בזק', 231: 'אחר' });
    deps.fetchMaya.mockRejectedValue(new Error('Maya unavailable'))
      .mockResolvedValueOnce({ id: 230, marketValue: 20_400_000, correctionDate: '2026-12-28' });
    const result = await runMarketCapCharts(deps, { apply: true, chunkIndex: 0, chunkCount: 2 });

    expect(result.eligible).toBe(2);
    expect(result.plans.map(({ company: item }) => item.mayaId)).toStrictEqual([230]);
    expect(deps.fetchMaya.mock.calls).toStrictEqual([[230]]);
    expect(deps.commonsApi.info.mock.calls).toStrictEqual([[[dataPageTitle(230), chartPageTitle(230)]]]);
    expect(result.edits).toBe(2);
  });

  it('limits a default apply invocation to 50 companies', async () => {
    COMMONS_APPROVAL.approved = true;
    const deps = makeDeps();
    mockRunInputs(deps, Object.fromEntries(Array.from({ length: 60 }, (_, i) => [1000 + i, `חברה ${i}`])));
    deps.heApi.getPage.mockResolvedValue({ missing: '' });
    const result = await main({ apply: true }, undefined, deps);

    expect(result).toMatchObject({
      eligible: 60, planned: 50, edits: 100, failed: 0, deferred: 0,
    });
    expect(result.reportPage).toContain('/חברות 1–50');
    expect(deps.fetchMaya).toHaveBeenCalledTimes(50);
  });

  it('publishes separate, accurate apply reports for successive partitions over shared state', async () => {
    COMMONS_APPROVAL.approved = true;
    const deps = makeDeps();
    mockRunInputs(deps, { 230: 'בזק', 231: 'אחר' });
    statefulCommons(deps, new Map(), 1);
    deps.heApi.getPage.mockResolvedValue({ missing: '' });
    const first = await main({ apply: true, chunkCount: 2 }, undefined, deps);
    const second = await main({ apply: true, chunkIndex: 1, chunkCount: 2 }, undefined, deps);

    expect([first, second]).toMatchObject([
      { edits: 1, failed: 1, planned: 1 },
      { edits: 2, failed: 0, planned: 1 },
    ]);
    expect([
      first.report.includes('שגיאה || 1'),
      first.report.includes('[[אחר]]'),
      second.report.includes('הושלם || 2'),
      second.report.includes('[[בזק]]'),
    ]).toStrictEqual([true, false, true, false]);
    expect(deps.heApi.create.mock.calls.map(([title]: any) => title))
      .toStrictEqual([first.reportPage, second.reportPage]);
    expect(first.reportPage).not.toBe(second.reportPage);

    const retry = await main({ apply: true, chunkIndex: 0, chunkCount: 2 }, undefined, deps);

    expect(retry).toMatchObject({ edits: 1, failed: 0, report: expect.stringContaining('הושלם || 1') });
  });

  it('uses the implicit single partition for an explicit zero chunk index', async () => {
    COMMONS_APPROVAL.approved = true;
    const deps = makeDeps();
    mockRunInputs(deps, { 230: 'בזק' });
    deps.heApi.getPage.mockResolvedValue({ missing: '' });
    const result = await main({ apply: true, chunkIndex: 0 }, undefined, deps);

    expect(result).toMatchObject({ edits: 2, reportPage: expect.stringContaining('/חלק 1 מתוך 1') });
  });

  it('reports deferred work in the handler response with its actual deadline', async () => {
    COMMONS_APPROVAL.approved = true;
    const deps = makeDeps();
    mockRunInputs(deps, { 230: 'בזק' });
    deps.heApi.getPage.mockResolvedValue({ missing: '' });
    const result = await main({ apply: true, offset: 0, limit: 1 }, { getRemainingTimeInMillis: () => 80000 }, deps);

    expect(result).toMatchObject({ deferred: 1, edits: 0, failed: 0 });
    expect(result.report).toContain('נדחה עקב מגבלת זמן || 0');
    expect(markRunFailedMock).toHaveBeenCalledTimes(1);
    expect(deps.commonsApi.create).not.toHaveBeenCalled();
  });

  it('marks a report-only planning failure in the run history and publishes its error log', async () => {
    const deps = makeDeps();
    mockRunInputs(deps, { 230: 'בזק' });
    deps.heApi.getPage.mockResolvedValue({ missing: '' });
    deps.fetchMaya.mockRejectedValue(new Error('Maya unavailable'));

    const result = await main({}, undefined, deps);

    expect(result.failed).toBe(1);
    expect(markRunFailedMock).toHaveBeenCalledTimes(1);
    expect(deps.heApi.edit).toHaveBeenCalledWith(
      expect.stringContaining('לוג ריצות'),
      expect.any(String),
      expect.stringContaining('Maya unavailable'),
      1,
    );

    await main({ dryRun: true }, undefined, deps);

    expect(deps.heApi.edit).toHaveBeenCalledTimes(1);
  });

  it('marks a partially deferred report-only run as incomplete', async () => {
    const deps = makeDeps();
    mockRunInputs(deps, { 230: 'בזק' });
    const result = await main({ dryRun: true }, { getRemainingTimeInMillis: () => 80_000 }, deps);

    expect(result).toMatchObject({ failed: 0, deferred: 1 });
    expect(result.report).toContain('נדחו עקב מגבלת זמן: 1');
    expect(markRunFailedMock).toHaveBeenCalledTimes(1);
    expect(deps.fetchMaya).not.toHaveBeenCalled();
  });

  it('rejects an unconfirmed report publication', async () => {
    const deps = makeDeps();
    mockRunInputs(deps, { 230: 'בזק' });
    deps.heApi.getPage.mockResolvedValue({ missing: '' });
    deps.heApi.create.mockResolvedValue({ edit: { result: 'Failure' } });

    await expect(main({}, undefined, deps)).rejects.toThrow('MediaWiki did not confirm the edit');
  });

  it('returns a compact report-only Lambda response at realistic history size', async () => {
    const deps = makeDeps();
    const companiesData = Object.fromEntries(Array.from({ length: 284 }, (_, i) => [1000 + i, `חברה ${i}`]));
    mockRunInputs(deps, companiesData);
    const points = Array.from({ length: 250 }, (_, i): [string, number] => [
      new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10), 10,
    ]);
    const state = new Map<string, string>(Object.entries(companiesData).flatMap(([id, title]) => {
      const item = { mayaId: Number(id), companyName: title, articleTitle: title };
      return [
        [dataPageTitle(item.mayaId), buildTabularData(item, points)],
        [chartPageTitle(item.mayaId), buildChartDefinition(item)],
      ];
    }));
    statefulCommons(deps, state);
    const result = await main({ dryRun: true }, undefined, deps);

    expect(result).toMatchObject({
      eligible: 284, planned: 284, edits: 0, failed: 0,
    });
    expect(result.report).toContain('|| 304 ||');
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(200_000);
    expect(result).not.toHaveProperty('plans');
  });

  it('guards Commons writes for Shabbat and reports the skip', async () => {
    COMMONS_APPROVAL.approved = true;
    const deps = makeDeps({ guardWrites: jest.fn(async () => undefined) });
    mockRunInputs(deps, { 230: 'בזק' });
    const result = await runMarketCapCharts(deps, { apply: true });

    expect(result.skippedForShabbat).toBe(true);
    expect(result.edits).toBe(0);
    expect(deps.commonsApi.create).not.toHaveBeenCalled();

    const guarded = makeDeps({
      guardWrites: jest.fn(async (write: any) => write()),
    });
    mockRunInputs(guarded, { 230: 'בזק' });
    const applied = await runMarketCapCharts(guarded, { apply: true, offset: 0, limit: 1 });

    expect(applied.edits).toBe(2);
    expect(applied.skippedForShabbat).toBe(false);
  });

  it('main publishes, creates, skips unchanged and honours dryRun', async () => {
    const deps = makeDeps();
    mockRunInputs(deps, { 230: 'בזק' });
    deps.heApi.getPage.mockResolvedValue({ title: 'ויקיפדיה:בוט/גרפי שווי שוק', missing: '' });
    await main({ dryRun: true }, { getRemainingTimeInMillis: () => 200000 }, deps);

    expect(deps.heApi.create).not.toHaveBeenCalled();

    await main({}, undefined, deps);

    expect(deps.heApi.create).toHaveBeenCalledTimes(1);

    const report = deps.heApi.create.mock.calls[0][2];

    deps.heApi.getPage.mockResolvedValue({
      title: 'ויקיפדיה:בוט/גרפי שווי שוק',
      revisions: [{ revid: 3, slots: { main: { '*': report } } }],
    });
    await main(undefined, undefined, deps);

    expect(deps.heApi.edit).not.toHaveBeenCalled();

    deps.heApi.getPage.mockResolvedValue({
      title: 'ויקיפדיה:בוט/גרפי שווי שוק',
      revisions: [{ revid: 3, slots: { main: { '*': 'old' } } }],
    });
    await main({}, undefined, deps);

    expect(deps.heApi.edit).toHaveBeenCalledTimes(1);

    deps.heApi.getPage.mockResolvedValue({
      title: 'ויקיפדיה:בוט/גרפי שווי שוק',
      revisions: [{ slots: { main: { '*': 'old' } } }],
    });

    await expect(main({}, undefined, deps)).rejects.toThrow('Missing revision for report page');
  });

  it('creates default deps', async () => {
    const heApi = WikiApiMock();
    const deps = createMarketCapChartsDeps(heApi);

    expect([deps.heApi === heApi, deps.fetchMaya === getMarketValueByIdMock,
      /^\d{4}-\d{2}-\d{2}$/.test(deps.today)]).toStrictEqual([true, true, true]);
    await expect(deps.sleepMs(1)).resolves.toBeUndefined();

    wikiApiFactoryMock.mockReturnValue(heApi);
    const defaultDeps = createMarketCapChartsDeps();
    getMarketValueByIdMock.mockResolvedValue({ id: 230, marketValue: 20_400_000, correctionDate: '2026-12-28' });
    mockRunInputs({ heApi, commonsApi: heApi }, { 230: 'בזק' });
    await main({ dryRun: true });

    process.env.MARKET_CAP_HISTORY_BUCKET = 'test-bucket';
    try {
      expect(createMarketCapChartsDeps().readHistory).toBeInstanceOf(Function);
    } finally {
      delete process.env.MARKET_CAP_HISTORY_BUCKET;
    }

    expect(defaultDeps.heApi).toBe(heApi);
    expect(baseWikiApiMock).toHaveBeenCalledWith(expect.objectContaining({
      baseUrl: 'https://commons.wikimedia.org/w/api.php',
    }));
  });
});
