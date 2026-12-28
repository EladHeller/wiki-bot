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
  daysBefore,
  EDIT_INTERVAL_MS,
  eligibleCompanies,
  formatReport,
  MARKET_CAP_DATA_TEMPLATE,
  MarketCapPoint,
  MAYA_COMPANIES_TEMPLATE,
  MAYA_COMPANY_NAMES_TEMPLATE,
  MAYA_WIKIDATA_TEMPLATE,
  mayaValueToBillions,
  mergePoints,
  parseDataTemplateData,
  parseTabularPoints,
  ParsedRevision,
  recentPoints,
} from './core';

const COMMONS_API_URL = 'https://commons.wikimedia.org/w/api.php';
const REPORT_PAGE = 'ויקיפדיה:בוט/גרפי שווי שוק';
const REPORT_SUMMARY = 'עדכון דוח גרפי שווי שוק';
const CREATE_SUMMARY = 'יצירת נתוני גרף שווי שוק';
const UPDATE_SUMMARY = 'עדכון נתוני גרף שווי שוק';
const RECENT_DAYS = 14;
const DEFAULT_CHUNK_SIZE = 100;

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
};

export type MarketCapChartsOptions = {
  apply?: boolean;
  offset?: number;
  limit?: number;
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
  chartContents: Map<number, string>;
};

async function readExistingPages(
  commonsApi: IWikiApi,
  companies: CompanySeries[],
): Promise<ExistingPages> {
  const titles = companies.flatMap(({ mayaId }) => [dataPageTitle(mayaId), chartPageTitle(mayaId)]);
  const infos = [];
  for (let index = 0; index < titles.length; index += 500) {
    infos.push(...await commonsApi.info(titles.slice(index, index + 500)));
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
    chartContents: new Map(companies
      .filter(({ mayaId }) => existingTitles.has(chartPageTitle(mayaId)))
      .map(({ mayaId }) => [mayaId, contents[chartPageTitle(mayaId)] ?? ''])),
  };
}

export async function planCompanies(
  deps: MarketCapChartsDeps,
  companies: CompanySeries[],
): Promise<CompanyPlan[]> {
  const existing = await readExistingPages(deps.commonsApi, companies);
  const plans: CompanyPlan[] = [];
  for (const company of companies) {
    const point = await mayaPoint(deps, company.mayaId);
    const additions = mergePoints(
      recentPoints(company.points, daysBefore(deps.today, RECENT_DAYS)),
      point ? [point] : [],
    );
    const existingPoints = existing.tabPoints.get(company.mayaId);
    if (existingPoints == null) {
      const merged = mergePoints(company.points, additions);
      plans.push({
        company,
        action: 'create',
        newPoints: merged,
        totalPoints: merged.length,
      });
    } else {
      const merged = mergePoints(existingPoints, additions);
      const changed = JSON.stringify(merged) !== JSON.stringify(existingPoints);
      let action: CompanyPlan['action'] = 'unchanged';
      if (changed) {
        action = 'update';
      } else if (!point) {
        action = 'skip-no-current-value';
      }
      plans.push({
        company,
        action,
        newPoints: changed ? additions : [],
        totalPoints: merged.length,
      });
    }
  }
  return plans;
}

async function applyPlans(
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
    if (plan.action === 'create') {
      await edit(() => deps.commonsApi.create(
        dataPageTitle(company.mayaId),
        CREATE_SUMMARY,
        buildTabularData(company, plan.newPoints),
      ));
    } else if (plan.action === 'update') {
      const page = await deps.commonsApi.getPage(dataPageTitle(company.mayaId));
      const { content, revid } = contentFromPage(page);
      const existingPoints = parseTabularPoints(content ?? '');
      if (!revid || !existingPoints) {
        throw new Error(`Cannot update ${dataPageTitle(company.mayaId)}: missing revision or data`);
      }
      const merged = mergePoints(existingPoints, plan.newPoints);
      await edit(() => deps.commonsApi.edit(
        dataPageTitle(company.mayaId),
        UPDATE_SUMMARY,
        buildTabularData(company, merged),
        revid,
      ));
    }
    if (plan.action === 'create' || plan.action === 'update') {
      const chartTitle = chartPageTitle(company.mayaId);
      const definition = buildChartDefinition(company);
      const [info] = await deps.commonsApi.info([chartTitle]);
      if (info?.missing != null) {
        await edit(() => deps.commonsApi.create(chartTitle, CREATE_SUMMARY, definition));
      } else {
        const page = await deps.commonsApi.getPage(chartTitle);
        const { content, revid } = contentFromPage(page);
        if (revid && content !== definition) {
          await edit(() => deps.commonsApi.edit(chartTitle, UPDATE_SUMMARY, definition, revid));
        }
      }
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

export async function runMarketCapCharts(
  deps: MarketCapChartsDeps,
  options: MarketCapChartsOptions = {},
) {
  const apply = options.apply ?? false;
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
  const offset = apply ? (options.offset ?? 0) : 0;
  const limit = apply ? (options.limit ?? DEFAULT_CHUNK_SIZE) : eligible.length;
  const plans = await planCompanies(deps, eligible.slice(offset, offset + limit));
  const edits = apply ? await applyPlans(deps, plans) : 0;
  const report = formatReport(plans, deps.today, apply);
  console.log(
    `Market-cap charts: ${eligible.length} eligible companies, `
    + `${plans.length} planned in this run, ${edits} Commons edits`,
  );
  return {
    eligible: eligible.length,
    plans,
    edits,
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
  event?: MarketCapChartsOptions & { dryRun?: boolean; runId?: string },
  context?: { getRemainingTimeInMillis(): number },
) {
  const { dryRun = false, runId, ...options } = event ?? {};
  return withRun(runId, async () => {
    const deps = createMarketCapChartsDeps();
    const result = await runMarketCapCharts(deps, options);
    if (!dryRun) {
      await publishReport(deps.heApi, result.report);
    }
    return result;
  }, {
    botName: 'בוט גרפי שווי שוק',
    remainingMs: context?.getRemainingTimeInMillis(),
  });
}
