import { botNames } from '../../runHistory/botNames';
import { withRun } from '../../runHistory/identity';
import { contentFromPage } from '../../utilities';
import WikiApi, { IWikiApi } from '../../wiki/WikiApi';
import shabathProtectorDecorator from '../../decorators/shabathProtector';
import {
  analyzeTemplate, formatReport, invokedModules, mergeScopeTitles, TemplateAnalysis, TemplateWithoutData,
} from './core';
import { deriveLuaProfiles, LUA_MODULE_PAGES } from './luaProfiles';
import { loadLuaAudit } from './moduleAudit';
import { applySafeAdditions } from './update';

const REPORT_PAGE = 'ויקיפדיה:בוט/רענון maps ב-TemplateData';
const SUMMARY = 'עדכון דוח רענון maps ב-TemplateData';
const CATEGORY = 'תבניות מידע שמשתמשות בוויקינתונים';
const SEARCH = 'insource:"#invoke:תבנית מידע"';
const TEMPLATE_NAMESPACE = 10;

type ReportApi = Pick<IWikiApi, 'categroyTitles' | 'searchPages' | 'pagesContent' | 'templateData'>;

async function collectTitles(api: ReportApi): Promise<string[]> {
  const categoryTitles: string[] = [];
  for await (const batch of api.categroyTitles(CATEGORY, 500, String(TEMPLATE_NAMESPACE))) {
    categoryTitles.push(...batch.map(({ title }) => title));
  }
  const searchTitles: string[] = [];
  for await (const batch of api.searchPages(SEARCH, [TEMPLATE_NAMESPACE], 500)) {
    searchTitles.push(...batch.map(({ title }) => title));
  }
  return mergeScopeTitles(categoryTitles, searchTitles);
}

export async function buildReport(
  api: ReportApi,
  date: string,
  apply?: { api: IWikiApi; remainingMs: () => number },
) {
  const titles = await collectTitles(api);
  const [templateData, contents] = await Promise.all([
    api.templateData(titles),
    api.pagesContent([...titles, ...LUA_MODULE_PAGES]),
  ]);

  const profiles = deriveLuaProfiles(contents);
  const units = titles.flatMap((title) => invokedModules(contents[title] ?? ''));
  const audit = await loadLuaAudit(api, units, contents);
  const results: TemplateAnalysis[] = [];
  const withoutTemplateData: TemplateWithoutData[] = [];
  for (const title of titles) {
    const data = templateData[title];
    const analysis = analyzeTemplate(title, contents[title] ?? '', data ?? {}, profiles, audit.modules);
    if (!data || data.missing != null || data.params === undefined) {
      withoutTemplateData.push({ title, unassigned: analysis.unassigned });
    } else {
      results.push(analysis);
    }
  }

  let updates: Map<string, string | null> | undefined;
  if (apply) {
    updates = new Map();
    const { api: editApi, remainingMs } = apply;
    for (const result of results.filter(({ additions }) => additions.length)) {
      const { title } = result;
      const reason = await applySafeAdditions(editApi, result, contents[title], templateData[title], remainingMs);
      updates.set(result.title, reason);
    }
  }
  const report = formatReport(results, withoutTemplateData, date, audit.unavailable, updates);
  const additions = results.reduce((sum, result) => sum + result.additions.length, 0);
  return {
    templates: results.length,
    withoutTemplateData: withoutTemplateData.length,
    additions,
    applied: results.filter(({ title }) => updates?.get(title) === null)
      .reduce((sum, result) => sum + result.additions.length, 0),
    report,
  };
}

async function publishReport(api: IWikiApi, report: string) {
  const page = await api.getPage(REPORT_PAGE);
  if (page.missing != null) {
    await api.create(REPORT_PAGE, SUMMARY, report);
    return;
  }
  const { content, revid } = contentFromPage(page);
  if (!revid) throw new Error(`Missing revision for report page: ${REPORT_PAGE}`);
  if (content !== report) await api.edit(REPORT_PAGE, SUMMARY, report, revid);
}

const updateAndPublish = shabathProtectorDecorator(async (api: IWikiApi, date: string, remainingMs: () => number) => {
  const result = await buildReport(api, date, { api, remainingMs });
  await publishReport(api, result.report);
  return result;
});

async function reportTemplateDataMaps(dryRun: boolean, remainingMs: () => number) {
  const date = new Date().toISOString().slice(0, 10);
  const api = WikiApi();
  const updated = dryRun ? undefined : await updateAndPublish(api, date, remainingMs);
  const result: Awaited<ReturnType<typeof buildReport>> = updated ?? await buildReport(api, date);
  console.log(
    `TemplateData maps report: ${result.applied} applied of ${result.additions} proposed additions `
    + `across ${result.templates} templates `
    + `(${result.withoutTemplateData} without TemplateData)`,
  );
  return result;
}

export async function main(
  event?: { dryRun?: boolean; runId?: string },
  context?: { getRemainingTimeInMillis(): number },
) {
  const { dryRun = false, runId } = event ?? {};
  return withRun(runId, () => reportTemplateDataMaps(dryRun, () => context?.getRemainingTimeInMillis() ?? Infinity), {
    botName: botNames.templateDataMaps.he, remainingMs: context?.getRemainingTimeInMillis(),
  });
}
