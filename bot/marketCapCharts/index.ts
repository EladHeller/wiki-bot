import { isDeepStrictEqual } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { getMarketValueById, MayaMarketValue } from '../API/mayaMarketValue';
import shabathProtectorDecorator from '../decorators/shabathProtector';
import { runWithBotLogger } from '../decorators/botLoggerDecorator';
import { markRunFailed } from '../runHistory/identity';
import { contentFromPage } from '../utilities';
import { logger } from '../utilities/logger';
import BaseWikiApi from '../wiki/BaseWikiApi';
import { findTemplate, getTemplateKeyValueData } from '../wiki/newTemplateParser';
import WikiApi, { IWikiApi } from '../wiki/WikiApi';
import {
  ApplyOutcome,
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
const DEFAULT_APPLY_LIMIT = 50;
const WRITE_TIME_RESERVE_MS = 90_000;
const PLANNING_TIME_RESERVE_MS = 90_000;
const HISTORY_TIME_RESERVE_MS = 45_000;
const HTTP_TIMEOUT_MS = 15_000;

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
  remainingMs?: () => number;
  readHistory?: (api: IWikiApi, checkTime: () => void) => Promise<Map<number, MarketCapPoint[]>>;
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

export async function readSeedSeries(
  api: IWikiApi,
  checkTime: () => void = () => undefined,
): Promise<Map<number, MarketCapPoint[]>> {
  checkTime();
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
    checkTime();
  }
  return buildSeriesByCompany(parsed);
}

export function createSeedSeriesReader() {
  let cache: { revision: number; series: Map<number, MarketCapPoint[]> } | undefined;
  return async (api: IWikiApi, checkTime: () => void) => {
    checkTime();
    const [info] = await api.info([MARKET_CAP_DATA_TEMPLATE]);
    const revision = info?.lastrevid;
    if (cache && cache.revision === revision) {
      return cache.series;
    }
    const series = await readSeedSeries(api, checkTime);
    if (revision != null) {
      cache = { revision, series };
    }
    return series;
  };
}

const warmHistoryReader = createSeedSeriesReader();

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
  tabPoints: Map<number, MarketCapPoint[] | null | undefined>;
  chartContents: Map<number, string | null | undefined>;
};

async function readExistingPages(
  commonsApi: IWikiApi,
  companies: CompanySeries[],
  checkTime: () => void,
): Promise<ExistingPages> {
  const titles = companies.flatMap(({ mayaId }) => [dataPageTitle(mayaId), chartPageTitle(mayaId)]);
  const infos = [];
  for (let index = 0; index < titles.length; index += TITLES_BATCH_SIZE) {
    checkTime();
    infos.push(...await commonsApi.info(titles.slice(index, index + TITLES_BATCH_SIZE)));
  }
  const byTitle = new Map(infos.map((info) => [info.title, info]));
  const existingTitles = infos.filter((info) => info.missing == null && info.title)
    .map((info) => info.title as string);
  const contents: Record<string, string> = {};
  for (let index = 0; index < existingTitles.length; index += TITLES_BATCH_SIZE) {
    checkTime();
    Object.assign(contents, await commonsApi.pagesContent(existingTitles.slice(index, index + TITLES_BATCH_SIZE)));
  }
  // Null means confirmed missing; undefined means the page could not be read.
  const read = (title: string) => {
    const info = byTitle.get(title);
    if (!info) return undefined;
    return info.missing != null ? null : contents[title] || undefined;
  };
  return {
    tabPoints: new Map(companies.map(({ mayaId }) => {
      const content = read(dataPageTitle(mayaId));
      return [mayaId, content == null ? content : parseTabularPoints(content) ?? undefined];
    })),
    chartContents: new Map(companies.map(({ mayaId }) => [mayaId, read(chartPageTitle(mayaId))])),
  };
}

function unavailablePlan(company: CompanySeries, action: 'error' | 'deferred'): CompanyPlan {
  return {
    company,
    action,
    tabAction: action,
    chartAction: action,
    fillPoints: [],
    currentPoint: null,
    newPoints: [],
    mergedPoints: company.points,
    totalPoints: company.points.length,
  };
}

async function planCompany(
  deps: MarketCapChartsDeps,
  existing: ExistingPages,
  company: CompanySeries,
): Promise<CompanyPlan> {
  const existingPoints = existing.tabPoints.get(company.mayaId);
  const chartContent = existing.chartContents.get(company.mayaId);
  if (existingPoints === undefined || chartContent === undefined) {
    logger.logError(`Cannot read Commons pages for Maya company ${company.mayaId}`);
    return unavailablePlan(company, 'error');
  }
  let currentPoint: MarketCapPoint | null;
  let chartAction: PageAction;
  try {
    currentPoint = await mayaPoint(deps, company.mayaId);
    if (chartContent === null) {
      chartAction = 'create';
    } else {
      chartAction = isDeepStrictEqual(JSON.parse(chartContent), JSON.parse(buildChartDefinition(company)))
        ? 'unchanged' : 'update';
    }
  } catch (error) {
    logger.logError(`Cannot plan market-cap charts for Maya company ${company.mayaId}: ${error}`);
    return unavailablePlan(company, 'error');
  }
  const existingByDate = new Map(existingPoints ?? []);
  const fillPoints = company.points.filter(([date]) => !existingByDate.has(date));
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
  return {
    company,
    action,
    tabAction,
    chartAction,
    fillPoints,
    currentPoint,
    newPoints,
    mergedPoints,
    totalPoints: mergedPoints.length,
  };
}

class DeadlineError extends Error {}

function hasTime(deps: MarketCapChartsDeps, reserveMs: number) {
  return (deps.remainingMs?.() ?? Infinity) > reserveMs;
}

function checkRemainingTime(deps: MarketCapChartsDeps, reserveMs: number) {
  if (!hasTime(deps, reserveMs)) {
    throw new DeadlineError('Not enough time remaining to complete the operation safely');
  }
}

export async function planCompanies(
  deps: MarketCapChartsDeps,
  companies: CompanySeries[],
): Promise<CompanyPlan[]> {
  const checkTime = () => checkRemainingTime(deps, PLANNING_TIME_RESERVE_MS);
  let existing: ExistingPages;
  try {
    existing = await readExistingPages(deps.commonsApi, companies, checkTime);
  } catch (error) {
    if (!(error instanceof DeadlineError)) throw error;
    return companies.map((company) => unavailablePlan(company, 'deferred'));
  }
  const plans: CompanyPlan[] = [];
  for (const company of companies) {
    if (hasTime(deps, PLANNING_TIME_RESERVE_MS)) {
      plans.push(await planCompany(deps, existing, company));
    } else {
      plans.push(unavailablePlan(company, 'deferred'));
    }
  }
  return plans;
}

function verifyEditResponse(response: unknown): boolean {
  const edit = (response as { edit?: { result?: string; nochange?: unknown } } | undefined)?.edit;
  if (edit?.result !== 'Success') {
    throw new Error(`MediaWiki did not confirm the edit: ${edit?.result ?? 'missing result'}`);
  }
  return edit.nochange === undefined;
}

async function applyPlan(
  deps: MarketCapChartsDeps,
  plan: CompanyPlan,
  edit: (write: () => Promise<unknown>) => Promise<void>,
  checkTime: () => void,
) {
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
    checkTime();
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

export async function applyPlans(
  deps: MarketCapChartsDeps,
  plans: CompanyPlan[],
) {
  let edits = 0;
  let attempts = 0;
  const outcomes: ApplyOutcome[] = [];
  const checkTime = () => checkRemainingTime(deps, WRITE_TIME_RESERVE_MS);
  const edit = async (write: () => Promise<unknown>) => {
    checkTime();
    if (attempts > 0) {
      await deps.sleepMs(EDIT_INTERVAL_MS);
    }
    attempts += 1;
    if (verifyEditResponse(await write())) {
      edits += 1;
    }
  };
  for (const plan of plans) {
    const before = edits;
    const { mayaId } = plan.company;
    let status: ApplyOutcome['status'] = 'completed';
    if (plan.action === 'error') {
      status = 'failed';
    } else if (plan.action === 'deferred') {
      status = 'deferred';
    } else {
      try {
        checkTime();
        await applyPlan(deps, plan, edit, checkTime);
      } catch (error) {
        if (error instanceof DeadlineError) {
          status = 'deferred';
        } else {
          status = 'failed';
          logger.logError(`Cannot apply market-cap charts for Maya company ${mayaId}: ${error}`);
        }
      }
    }
    outcomes.push({ mayaId, status, edits: edits - before });
  }
  return { edits, outcomes };
}

const publishReport = shabathProtectorDecorator(async (api: IWikiApi, reportPage: string, report: string) => {
  const page = await api.getPage(reportPage);
  if (page.missing != null) {
    verifyEditResponse(await api.create(reportPage, REPORT_SUMMARY, report));
    return;
  }
  const { content, revid } = contentFromPage(page);
  if (!revid) {
    throw new Error(`Missing revision for report page: ${reportPage}`);
  }
  if (content !== report) {
    verifyEditResponse(await api.edit(reportPage, REPORT_SUMMARY, report, revid));
  }
});

export function selectChunk<T extends { mayaId: number }>(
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
    return items.filter(({ mayaId }) => mayaId % chunkCount === chunkIndex);
  }
  const offset = options.offset ?? 0;
  const limit = options.limit ?? DEFAULT_APPLY_LIMIT;
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1) {
    throw new Error(`Invalid offset/limit ${offset}/${limit}`);
  }
  return items.slice(offset, offset + limit);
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
  const checkHistoryTime = () => checkRemainingTime(deps, HISTORY_TIME_RESERVE_MS);
  checkHistoryTime();
  const [companies, seriesByCompany] = await Promise.all([
    readCompanies(deps.heApi),
    (deps.readHistory ?? readSeedSeries)(deps.heApi, checkHistoryTime),
  ]);
  const eligible = eligibleCompanies(companies, seriesByCompany, deps.today);
  const selectedCompanies = apply ? selectChunk(eligible, options) : eligible;
  const plans = await planCompanies(deps, selectedCompanies);
  let edits = 0;
  let outcomes: ApplyOutcome[] = [];
  let skippedForShabbat = false;
  if (apply) {
    const guard = deps.guardWrites
      ?? (<T>(write: () => Promise<T>) => shabathProtectorDecorator(write)());
    const applied = await guard(() => applyPlans(deps, plans));
    if (applied == null) {
      skippedForShabbat = true;
    } else {
      ({ edits, outcomes } = applied);
    }
  }
  const report = formatReport(plans, deps.today, apply, eligible.length, outcomes);
  console.log(
    `Market-cap charts: ${eligible.length} eligible companies, `
    + `${plans.length} planned in this run, ${edits} Commons edits`
    + `${skippedForShabbat ? ', skipped for Shabbat/holiday' : ''}`,
  );
  return {
    eligible: eligible.length,
    plans,
    edits,
    outcomes,
    skippedForShabbat,
    report,
  };
}

export function createMarketCapChartsDeps(heApi?: IWikiApi): MarketCapChartsDeps {
  return {
    heApi: heApi ?? WikiApi(BaseWikiApi({ timeoutMs: HTTP_TIMEOUT_MS })),
    readHistory: heApi ? createSeedSeriesReader() : warmHistoryReader,
    commonsApi: WikiApi(BaseWikiApi({
      baseUrl: COMMONS_API_URL,
      assertBot: COMMONS_APPROVAL.assertBot,
      timeoutMs: HTTP_TIMEOUT_MS,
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
  return runWithBotLogger(async () => {
    const result = await runMarketCapCharts({
      ...deps, remainingMs: context ? () => context.getRemainingTimeInMillis() : deps.remainingMs,
    }, options);
    let reportPage = REPORT_PAGE;
    if (options.apply) {
      if (options.chunkCount != null || options.chunkIndex != null) {
        reportPage += `/חלק ${(options.chunkIndex ?? 0) + 1} מתוך ${options.chunkCount ?? 1}`;
      } else {
        const offset = options.offset ?? 0;
        reportPage += `/חברות ${offset + 1}–${offset + (options.limit ?? DEFAULT_APPLY_LIMIT)}`;
      }
    }
    if (!options.dryRun) {
      await publishReport(deps.heApi, reportPage, result.report);
    }
    const failed = options.apply
      ? result.outcomes.filter(({ status }) => status === 'failed').length
      : result.plans.filter(({ action }) => action === 'error').length;
    const deferred = options.apply
      ? result.outcomes.filter(({ status }) => status === 'deferred').length
      : result.plans.filter(({ action }) => action === 'deferred').length;
    if (failed || deferred) {
      markRunFailed();
    }
    return {
      eligible: result.eligible,
      planned: result.plans.length,
      edits: result.edits,
      failed,
      deferred,
      skippedForShabbat: result.skippedForShabbat,
      reportPage,
      report: result.report,
    };
  }, {
    botName: 'בוט גרפי שווי שוק',
    wikiApi: deps.heApi,
    publishLogs: !options.dryRun,
  }, runId, context?.getRemainingTimeInMillis());
}
