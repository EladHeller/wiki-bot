import { setTimeout as sleep } from 'node:timers/promises';
import { getMarketValueById, MayaMarketValue } from '../API/mayaMarketValue';
import shabathProtectorDecorator from '../decorators/shabathProtector';
import { withRun } from '../runHistory/identity';
import { contentFromPage } from '../utilities';
import BaseWikiApi from '../wiki/BaseWikiApi';
import { findTemplate, getTemplateKeyValueData } from '../wiki/newTemplateParser';
import WikiApi, { IWikiApi } from '../wiki/WikiApi';
import {
  buildChartDefinition,
  buildSeriesByCompany,
  buildTabularData,
  chartPageTitle,
  Company,
  CompanyPlan,
  CompanySeries,
  correctionDateToIsoDate,
  dataPageTitle,
  EDIT_INTERVAL_MS,
  eligibleCompanies,
  fillMissingPoints,
  formatReport,
  MARKET_CAP_DATA_TEMPLATE,
  MarketCapPoint,
  MAYA_COMPANIES_TEMPLATE,
  MAYA_COMPANY_NAMES_TEMPLATE,
  MAYA_WIKIDATA_TEMPLATE,
  mayaValueToBillions,
  mergePoints,
  PageAction,
  parseDataTemplateData,
  parseTabularPoints,
  ParsedRevision,
} from './core';

const COMMONS_API_URL = 'https://commons.wikimedia.org/w/api.php';
const REPORT_PAGE = 'ויקיפדיה:בוט/גרפי שווי שוק';
const REPORT_SUMMARY = 'עדכון דוח גרפי שווי שוק';
const CREATE_SUMMARY = 'יצירת נתוני גרף שווי שוק';
const UPDATE_SUMMARY = 'עדכון נתוני גרף שווי שוק';
const TITLES_BATCH_SIZE = 50;

// Flip both only after Commons approves the bot task and grants the bot flag:
// https://commons.wikimedia.org/wiki/Commons:Bots/Requests/Sapper-bot
export const COMMONS_APPROVAL = {
  approved: false,
  assertBot: false,
};

export type MarketCapChartsDeps = {
  heApi: IWikiApi;
  commonsApi: IWikiApi;
  fetchMaya: (mayaId: number) => Promise<MayaMarketValue>;
  sleepMs: (ms: number) => Promise<void>;
  today: string;
  guardWrites?: <T>(write: () => Promise<T>) => Promise<T | undefined>;
};

export type MarketCapChartsOptions = {
  apply?: boolean;
  dryRun?: boolean;
  offset?: number;
  limit?: number;
  chunkIndex?: number;
  chunkCount?: number;
};

async function readTemplateData(api: IWikiApi, title: string): Promise<Record<string, string>> {
  const { content } = await api.articleContent(title);
  return getTemplateKeyValueData(findTemplate(content, '#switch: {{{ID}}}', title));
}

export async function readCompanies(api: IWikiApi): Promise<Company[]> {
  const [articles, names, wikidata] = await Promise.all([
    readTemplateData(api, MAYA_COMPANIES_TEMPLATE),
    readTemplateData(api, MAYA_COMPANY_NAMES_TEMPLATE),
    readTemplateData(api, MAYA_WIKIDATA_TEMPLATE),
  ]);
  return Object.entries(articles)
    .filter(([key, title]) => /^\d+$/.test(key) && title)
    .map(([key, title]) => ({
      mayaId: Number(key),
      articleTitle: title,
      companyName: names[key] || title,
      wikidataId: /^Q\d+$/.test(wikidata[key] ?? '') ? wikidata[key] : undefined,
    }))
    .sort((a, b) => a.mayaId - b.mayaId);
}

export async function readSeedSeries(api: IWikiApi): Promise<Map<number, MarketCapPoint[]>> {
  const parsed: ParsedRevision[] = [];
  for await (const batch of api.getArticleRevisions(
    MARKET_CAP_DATA_TEMPLATE,
    500,
    'ids|timestamp|content',
  )) {
    batch.forEach((revision) => {
      const content = revision.slots?.main?.['*'] ?? '';
      const data = getTemplateKeyValueData(
        findTemplate(content, '#switch: {{{ID}}}', MARKET_CAP_DATA_TEMPLATE),
      );
      const revisionData = parseDataTemplateData(data);
      if (revisionData) {
        parsed.push(revisionData);
      }
    });
  }
  return buildSeriesByCompany(parsed);
}

async function mayaPoint(
  deps: MarketCapChartsDeps,
  mayaId: number,
): Promise<MarketCapPoint | null> {
  const result = await deps.fetchMaya(mayaId);
  const value = mayaValueToBillions(result.marketValue);
  const date = correctionDateToIsoDate(result.correctionDate);
  return value != null && date ? [date, value] : null;
}

type ExistingPages = {
  tabPoints: Map<number, MarketCapPoint[] | null>;
  chartContents: Map<number, string | null>;
};

async function readExistingPages(
  commonsApi: IWikiApi,
  companies: CompanySeries[],
): Promise<ExistingPages> {
  const titles = companies.flatMap(({ mayaId }) => [dataPageTitle(mayaId), chartPageTitle(mayaId)]);
  const infos = [];
  for (let index = 0; index < titles.length; index += TITLES_BATCH_SIZE) {
    infos.push(...await commonsApi.info(titles.slice(index, index + TITLES_BATCH_SIZE)));
  }
  const existingTitles = new Set(
    infos.filter((info) => info.missing == null && info.title).map((info) => info.title as string),
  );
  const contents = existingTitles.size
    ? await commonsApi.pagesContent([...existingTitles])
    : {};
  return {
    tabPoints: new Map(companies.map(({ mayaId }) => [
      mayaId,
      existingTitles.has(dataPageTitle(mayaId))
        ? parseTabularPoints(contents[dataPageTitle(mayaId)] ?? '')
        : null,
    ])),
    chartContents: new Map(companies.map(({ mayaId }) => [
      mayaId,
      existingTitles.has(chartPageTitle(mayaId))
        ? contents[chartPageTitle(mayaId)] ?? ''
        : null,
    ])),
  };
}

export async function planCompanies(
  deps: MarketCapChartsDeps,
  companies: CompanySeries[],
): Promise<CompanyPlan[]> {
  const existing = await readExistingPages(deps.commonsApi, companies);
  const plans: CompanyPlan[] = [];
  for (const company of companies) {
    const currentPoint = await mayaPoint(deps, company.mayaId);
    const existingPoints = existing.tabPoints.get(company.mayaId) ?? null;
    const fillPoints = existingPoints == null
      ? company.points
      : company.points.filter(([date]) => !existingPoints.some(([existingDate]) => existingDate === date));
    const filled = fillMissingPoints(existingPoints ?? [], company.points);
    const mergedPoints = currentPoint ? mergePoints(filled, [currentPoint]) : filled;
    const tabChanged = existingPoints != null
      && JSON.stringify(mergedPoints) !== JSON.stringify(existingPoints);
    let tabAction: PageAction = 'unchanged';
    if (existingPoints == null) {
      tabAction = 'create';
    } else if (tabChanged) {
      tabAction = 'update';
    }
    const chartContent = existing.chartContents.get(company.mayaId) ?? null;
    let chartAction: PageAction = 'unchanged';
    if (chartContent == null) {
      chartAction = 'create';
    } else if (chartContent !== buildChartDefinition(company)) {
      chartAction = 'update';
    }
    const existingByDate = new Map(existingPoints ?? []);
    const newPoints = mergedPoints.filter(
      ([date, value]) => existingByDate.get(date) !== value,
    );
    let action: CompanyPlan['action'] = 'unchanged';
    if (tabAction === 'create' || chartAction === 'create') {
      action = 'create';
    } else if (tabAction === 'update' || chartAction === 'update') {
      action = 'update';
    } else if (!currentPoint) {
      action = 'skip-no-current-value';
    }
    plans.push({
      company,
      action,
      tabAction,
      chartAction,
      fillPoints,
      currentPoint,
      newPoints,
      mergedPoints,
      totalPoints: mergedPoints.length,
    });
  }
  return plans;
}

export async function applyPlans(
  deps: MarketCapChartsDeps,
  plans: CompanyPlan[],
): Promise<number> {
  let edits = 0;
  const edit = async (write: () => Promise<unknown>) => {
    if (edits > 0) {
      await deps.sleepMs(EDIT_INTERVAL_MS);
    }
    await write();
    edits += 1;
  };
  for (const plan of plans) {
    const { company } = plan;
    if (plan.tabAction === 'create') {
      await edit(() => deps.commonsApi.create(
        dataPageTitle(company.mayaId),
        CREATE_SUMMARY,
        buildTabularData(company, plan.mergedPoints),
      ));
    } else if (plan.tabAction === 'update') {
      const page = await deps.commonsApi.getPage(dataPageTitle(company.mayaId));
      const { content, revid } = contentFromPage(page);
      const existingPoints = parseTabularPoints(content ?? '');
      if (!revid || !existingPoints) {
        throw new Error(`Cannot update ${dataPageTitle(company.mayaId)}: missing revision or data`);
      }
      const filled = fillMissingPoints(existingPoints, plan.fillPoints);
      const merged = plan.currentPoint ? mergePoints(filled, [plan.currentPoint]) : filled;
      await edit(() => deps.commonsApi.edit(
        dataPageTitle(company.mayaId),
        UPDATE_SUMMARY,
        buildTabularData(company, merged),
        revid,
      ));
    }
    if (plan.chartAction === 'create') {
      await edit(() => deps.commonsApi.create(
        chartPageTitle(company.mayaId),
        CREATE_SUMMARY,
        buildChartDefinition(company),
      ));
    } else if (plan.chartAction === 'update') {
      const page = await deps.commonsApi.getPage(chartPageTitle(company.mayaId));
      const { revid } = contentFromPage(page);
      if (!revid) {
        throw new Error(`Cannot update ${chartPageTitle(company.mayaId)}: missing revision`);
      }
      await edit(() => deps.commonsApi.edit(
        chartPageTitle(company.mayaId),
        UPDATE_SUMMARY,
        buildChartDefinition(company),
        revid,
      ));
    }
  }
  return edits;
}

const publishReport = shabathProtectorDecorator(async (api: IWikiApi, report: string) => {
  const page = await api.getPage(REPORT_PAGE);
  if (page.missing != null) {
    await api.create(REPORT_PAGE, REPORT_SUMMARY, report);
    return;
  }
  const { content, revid } = contentFromPage(page);
  if (!revid) {
    throw new Error(`Missing revision for report page: ${REPORT_PAGE}`);
  }
  if (content !== report) {
    await api.edit(REPORT_PAGE, REPORT_SUMMARY, report, revid);
  }
});

export function selectChunk<T>(
  items: T[],
  options: MarketCapChartsOptions,
): T[] {
  if (options.chunkCount != null || options.chunkIndex != null) {
    const chunkCount = options.chunkCount ?? 1;
    const chunkIndex = options.chunkIndex ?? 0;
    if (!Number.isInteger(chunkCount) || chunkCount < 1
      || !Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= chunkCount) {
      throw new Error(`Invalid chunk ${chunkIndex}/${chunkCount}`);
    }
    return items.filter((_, index) => index % chunkCount === chunkIndex);
  }
  const offset = options.offset ?? 0;
  return options.limit == null ? items.slice(offset) : items.slice(offset, offset + options.limit);
}

export async function runMarketCapCharts(
  deps: MarketCapChartsDeps,
  options: MarketCapChartsOptions = {},
) {
  const apply = options.apply ?? false;
  if (apply && options.dryRun) {
    throw new Error('dryRun cannot be combined with apply; refusing to edit Commons');
  }
  if (apply && !COMMONS_APPROVAL.approved) {
    throw new Error(
      'Commons bot task is not approved yet; refusing to edit Commons. '
      + 'See COMMONS_APPROVAL in bot/marketCapCharts/index.ts',
    );
  }
  const [companies, seriesByCompany] = await Promise.all([
    readCompanies(deps.heApi),
    readSeedSeries(deps.heApi),
  ]);
  const eligible = eligibleCompanies(companies, seriesByCompany, deps.today);
  const plans = await planCompanies(deps, eligible);
  const selected = apply ? selectChunk(plans, options) : plans;
  let edits = 0;
  let skippedForShabbat = false;
  if (apply) {
    const guard = deps.guardWrites
      ?? (<T>(write: () => Promise<T>) => shabathProtectorDecorator(write)());
    const guardedEdits = await guard(() => applyPlans(deps, selected));
    if (guardedEdits == null) {
      skippedForShabbat = true;
    } else {
      edits = guardedEdits;
    }
  }
  const report = formatReport(plans, deps.today, apply, eligible.length);
  console.log(
    `Market-cap charts: ${eligible.length} eligible companies, `
    + `${selected.length} planned in this run, ${edits} Commons edits`
    + `${skippedForShabbat ? ', skipped for Shabbat/holiday' : ''}`,
  );
  return {
    eligible: eligible.length,
    plans,
    selected,
    edits,
    skippedForShabbat,
    report,
  };
}

export function createMarketCapChartsDeps(heApi: IWikiApi = WikiApi()): MarketCapChartsDeps {
  return {
    heApi,
    commonsApi: WikiApi(BaseWikiApi({
      baseUrl: COMMONS_API_URL,
      assertBot: COMMONS_APPROVAL.assertBot,
    })),
    fetchMaya: getMarketValueById,
    sleepMs: async (ms) => { await sleep(ms); },
    today: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }),
  };
}

export async function main(
  event?: MarketCapChartsOptions & { runId?: string },
  context?: { getRemainingTimeInMillis(): number },
  deps: MarketCapChartsDeps = createMarketCapChartsDeps(),
) {
  const { runId, ...options } = event ?? {};
  if (options.apply && options.dryRun) {
    throw new Error('dryRun cannot be combined with apply; refusing to edit Commons');
  }
  return withRun(runId, async () => {
    const result = await runMarketCapCharts(deps, options);
    if (!options.dryRun) {
      await publishReport(deps.heApi, result.report);
    }
    return result;
  }, {
    botName: 'בוט גרפי שווי שוק',
    remainingMs: context?.getRemainingTimeInMillis(),
  });
}
