import { WikiPage } from '../../types';
import { asyncGeneratorMapWithSequence, promiseSequence } from '../../utilities';
import { IWikiApi } from '../../wiki/WikiApi';

const PREFIX = 'תבנית:דרגה/';
const KEEP_TITLES = [
  'תבנית:דרגה/קבצים',
  'תבנית:דרגה/קישורים',
  'תבנית:דרגה/רשימת הדרגות',
];
const REQUEST_TITLE = 'ויקיפדיה:בוט/בקשות';
const REQUEST_SECTION = 'מחיקת תבניות משנה שאינן בשימוש לפי תבנית דרגה';
const REQUEST_FALLBACK_OLDID = 44443396;
const REPORT_TITLE = 'משתמש:Sapper-bot/מחיקת דפי המשנה של תבנית דרגה';

type CategoryMembers = Map<string, string[]>;

async function subpages(api: IWikiApi, namespace: number): Promise<WikiPage[]> {
  const path = '?action=query&format=json&generator=allpages'
    + `&gapnamespace=${namespace}&gapprefix=${encodeURIComponent('דרגה/')}&gaplimit=500`
    + '&prop=categories&cllimit=max';
  const byTitle = new Map<string, WikiPage>();
  await asyncGeneratorMapWithSequence(1, api.continueQuery(
    path,
    (result) => Object.values(result?.query?.pages ?? {}),
  ), (page: WikiPage) => async () => {
    const existing = byTitle.get(page.title);
    if (existing) {
      const categories = new Map(
        [...(existing.categories ?? []), ...(page.categories ?? [])]
          .map((category) => [category.title, category]),
      );
      existing.categories = [...categories.values()];
    } else {
      byTitle.set(page.title, page);
    }
  });
  return [...byTitle.values()];
}

function switchKeys(content: string): Set<string> {
  const keys = content.split('\n')
    .map((line) => /^\|([^=|]+?)(?:\s*=.*)?$/.exec(line)?.[1]?.trim())
    .filter((key): key is string => Boolean(key));
  return new Set(keys);
}

async function requestLink(api: IWikiApi): Promise<string> {
  let oldid = REQUEST_FALLBACK_OLDID;
  try {
    const { content, revid } = await api.articleContent(REQUEST_TITLE);
    if (content.includes(REQUEST_SECTION)) {
      oldid = revid;
    }
  } catch {
    // keep the fallback oldid
  }
  const anchor = REQUEST_SECTION.replace(/ /g, '_');
  return `[[מיוחד:קישור קבוע/${oldid}#${anchor}|${REQUEST_TITLE}]]`;
}

async function validateCandidates(api: IWikiApi, candidates: WikiPage[]) {
  const [main, files, links] = await Promise.all([
    api.articleContent('תבנית:דרגה'),
    api.articleContent('תבנית:דרגה/קבצים'),
    api.articleContent('תבנית:דרגה/קישורים'),
  ]);
  if (!main.content.includes('{{דרגה/קבצים|')
    || !main.content.includes('{{דרגה/קישורים|')
    || !main.content.includes('{{תיעוד|דרגה/רשימת הדרגות}}')) {
    throw new Error('תבנית:דרגה does not use קבצים/קישורים with רשימת הדרגות as its documentation; deleting nothing');
  }
  const fileKeys = switchKeys(files.content);
  const linkKeys = switchKeys(links.content);
  const unknown = candidates.filter((page) => {
    const name = page.title.slice(PREFIX.length);
    return name.startsWith('קישור/')
      ? !linkKeys.has(name.slice('קישור/'.length))
      : !fileKeys.has(name);
  });
  if (unknown.length > 0) {
    throw new Error(
      `Subpages missing from קבצים/קישורים, deleting nothing:\n${unknown.map((page) => page.title).join('\n')}`,
    );
  }
}

async function externalLinks(api: IWikiApi, candidates: WikiPage[]): Promise<Map<string, string[]>> {
  const candidateTitles = new Set(candidates.map((page) => page.title));
  const links = new Map<string, Set<string>>();
  for (let index = 0; index < candidates.length; index += 20) {
    const titles = candidates.slice(index, index + 20).map((page) => page.title);
    const path = '?action=query&format=json&prop=linkshere&lhlimit=max&lhprop=title'
      + `&titles=${encodeURIComponent(titles.join('|'))}`;
    await asyncGeneratorMapWithSequence(1, api.continueQuery(
      path,
      (result) => Object.values(result?.query?.pages ?? {}),
    ), (page: any) => async () => {
      (page.linkshere ?? [])
        .map((link: WikiPage) => link.title)
        .filter((title: string) => !candidateTitles.has(title))
        .forEach((title: string) => {
          if (!links.has(page.title)) {
            links.set(page.title, new Set());
          }
          links.get(page.title)?.add(title);
        });
    });
  }
  return new Map([...links.entries()].map(([title, sources]) => [title, [...sources]]));
}

async function categoryMembers(api: IWikiApi, category: string): Promise<string[]> {
  const path = '?action=query&format=json&list=categorymembers&cmlimit=500&cmprop=title'
    + `&cmtitle=${encodeURIComponent(category)}`;
  const members = await asyncGeneratorMapWithSequence(50, api.continueQuery(
    path,
    (result) => result?.query?.categorymembers ?? [],
  ), (member: WikiPage) => async () => member.title);
  return members.filter((title): title is string => Boolean(title));
}

async function parentCategories(api: IWikiApi, categories: string[]): Promise<string[]> {
  const parents = new Set<string>();
  for (let index = 0; index < categories.length; index += 20) {
    const titles = categories.slice(index, index + 20);
    const path = '?action=query&format=json&prop=categories&cllimit=max'
      + `&titles=${encodeURIComponent(titles.join('|'))}`;
    await asyncGeneratorMapWithSequence(1, api.continueQuery(
      path,
      (result) => Object.values(result?.query?.pages ?? {}),
    ), (page: WikiPage) => async () => {
      (page.categories ?? []).forEach((category) => parents.add(category.title));
    });
  }
  return [...parents];
}

async function emptyCategories(
  api: IWikiApi,
  candidates: WikiPage[],
  deletedTitles: Set<string>,
  membersCache: CategoryMembers,
): Promise<string[]> {
  const membersOf = async (category: string) => {
    if (!membersCache.has(category)) {
      membersCache.set(category, await categoryMembers(api, category));
    }
    return membersCache.get(category) ?? [];
  };
  const empty = new Set<string>();
  const checked = new Set<string>();
  let frontier = [...new Set(candidates.flatMap(
    (page) => (page.categories ?? []).map((category) => category.title),
  ))];
  while (frontier.length > 0) {
    const toCheck = frontier.filter((category) => !checked.has(category));
    toCheck.forEach((category) => checked.add(category));
    let changed = true;
    while (changed) {
      changed = false;
      for (const category of toCheck) {
        if (!empty.has(category)) {
          const members = await membersOf(category);
          if (members.every((member) => deletedTitles.has(member) || empty.has(member))) {
            empty.add(category);
            changed = true;
          }
        }
      }
    }
    const parents = await parentCategories(api, toCheck.filter((category) => empty.has(category)));
    frontier = parents.filter((category) => !checked.has(category));
  }
  return [...empty];
}

async function deleteTitles(
  api: IWikiApi,
  titles: string[],
  reason: string,
  dryRun: boolean,
): Promise<{ deleted: string[], failed: string[] }> {
  const results = await promiseSequence(10, titles.map((title) => async () => {
    try {
      if (!dryRun) {
        await api.deletePage(title, reason);
      }
      return { title, deleted: true };
    } catch {
      return { title, deleted: false };
    }
  }));
  return {
    deleted: results.filter((result) => result.deleted).map((result) => result.title),
    failed: results.filter((result) => !result.deleted).map((result) => result.title),
  };
}

function reportSection(title: string, titles: string[]): string {
  const list = titles.map((pageTitle) => `* [[:${pageTitle}]]`).join('\n');
  return `== ${title} (${titles.length}) ==\n${list}`;
}

async function writeDryRunReport(
  api: IWikiApi,
  subpagesToDelete: string[],
  talkPagesToDelete: string[],
  categoriesToDelete: string[],
  links: Map<string, string[]>,
  request: string,
) {
  const externalLinksList = [...links.entries()]
    .map(([title, sources]) => `* [[:${title}]] ← ${sources.map((source) => `[[:${source}]]`).join(', ')}`)
    .join('\n');
  const content = [
    `ריצה יבשה של מחיקת דפי המשנה של [[:תבנית:דרגה]] לפי ${request}. לא נמחק דבר; `
    + 'אלה הדפים שהיו נמחקים בריצת אמת.',
    reportSection('נשמרים', KEEP_TITLES),
    reportSection('דפי משנה שיימחקו', subpagesToDelete),
    reportSection('דפי שיחה שיימחקו', talkPagesToDelete),
    reportSection('קטגוריות שיימחקו', categoriesToDelete),
    `== קישורים נכנסים מחוץ לקבוצת המחיקה (${links.size}) ==\n${externalLinksList}`,
  ].join('\n\n');
  const summary = `דוח ריצה יבשה: מחיקת דפי המשנה של תבנית:דרגה; ${request}`;
  const [info] = await api.info([REPORT_TITLE]);
  if (info.lastrevid) {
    await api.edit(REPORT_TITLE, summary, content, info.lastrevid);
  } else {
    await api.create(REPORT_TITLE, summary, content);
  }
  console.log(`Dry run report written to ${REPORT_TITLE}`);
}

export default async function deleteDargaSubtemplates(api: IWikiApi, dryRun = false) {
  console.log(dryRun ? 'Dry run: nothing will be deleted' : 'Real run: pages will be deleted');
  const [pages, talkPages] = await Promise.all([subpages(api, 10), subpages(api, 11)]);
  const missingKeep = KEEP_TITLES.filter((title) => !pages.some((page) => page.title === title));
  if (missingKeep.length > 0) {
    throw new Error(`Pages to keep are missing, deleting nothing: ${missingKeep.join(', ')}`);
  }
  const candidates = pages.filter((page) => !KEEP_TITLES.includes(page.title));
  console.log(`תבנית:דרגה subpages: ${pages.length}, keeping ${KEEP_TITLES.length}, deleting ${candidates.length}`);
  console.log(`Keeping:\n${KEEP_TITLES.join('\n')}`);
  console.log(`Deleting:\n${candidates.map((page) => page.title).join('\n')}`);
  const keepTalkTitles = KEEP_TITLES.map((title) => `שיחת ${title}`);
  const talkCandidates = talkPages.filter((page) => !keepTalkTitles.includes(page.title));
  console.log(`Talk pages to delete: ${talkCandidates.length}\n${talkCandidates.map((page) => page.title).join('\n')}`);
  await validateCandidates(api, candidates);
  const request = await requestLink(api);

  const links = await externalLinks(api, candidates);
  console.log(`Candidates linked from outside the deletion set: ${links.size}`);
  links.forEach((sources, title) => {
    console.log(`${title} <- ${sources.join(', ')}`);
  });

  const membersCache: CategoryMembers = new Map();
  const plannedEmpty = await emptyCategories(
    api,
    candidates,
    new Set(candidates.map((page) => page.title)),
    membersCache,
  );
  const candidateCategories = [...new Set(candidates.flatMap(
    (page) => (page.categories ?? []).map((category) => category.title),
  ))];
  console.log('Categories of the candidates (members before -> remaining after):');
  const candidateTitles = new Set(candidates.map((page) => page.title));
  for (const category of candidateCategories) {
    if (!membersCache.has(category)) {
      membersCache.set(category, await categoryMembers(api, category));
    }
    const members = membersCache.get(category) ?? [];
    const remaining = members.filter(
      (member) => !candidateTitles.has(member) && !plannedEmpty.includes(member),
    );
    console.log(`${category}: ${members.length} -> ${remaining.length}${plannedEmpty.includes(category) ? ' (will delete)' : ''}`);
  }
  const plannedParents = plannedEmpty.filter((category) => !candidateCategories.includes(category));
  if (plannedParents.length > 0) {
    console.log(`Parent categories that will also become empty:\n${plannedParents.join('\n')}`);
  }

  const { deleted, failed } = await deleteTitles(
    api,
    candidates.map((page) => page.title),
    `דף משנה של תבנית:דרגה שאוחד ב[[תבנית:דרגה/קבצים]] וב[[תבנית:דרגה/קישורים]]; ${request}`,
    dryRun,
  );
  console.log(`${dryRun ? 'Would delete' : 'Deleted'} ${deleted.length} subpages, failed ${failed.length}`);
  if (failed.length > 0) {
    console.log(`Failed:\n${failed.join('\n')}`);
  }

  const failedTitles = new Set(failed);
  const talkToDelete = talkCandidates
    .map((page) => page.title)
    .filter((title) => !failedTitles.has(title.slice('שיחת '.length)));
  const talkResult = await deleteTitles(
    api,
    talkToDelete,
    `דף שיחה של דף משנה של תבנית:דרגה שנמחק לאחר איחודו ב[[תבנית:דרגה/קבצים]] וב[[תבנית:דרגה/קישורים]]; ${request}`,
    dryRun,
  );
  console.log(`${dryRun ? 'Would delete' : 'Deleted'} ${talkResult.deleted.length} talk pages, failed ${talkResult.failed.length}`);
  if (talkResult.failed.length > 0) {
    console.log(`Failed talk pages:\n${talkResult.failed.join('\n')}`);
  }

  const empty = await emptyCategories(api, candidates, new Set(deleted), membersCache);
  const categoryResult = await deleteTitles(
    api,
    empty,
    `קטגוריה ריקה לאחר מחיקת דפי המשנה של תבנית:דרגה; ${request}`,
    dryRun,
  );
  console.log(`${dryRun ? 'Would delete' : 'Deleted'} ${categoryResult.deleted.length} empty categories, failed ${categoryResult.failed.length}`);
  if (categoryResult.failed.length > 0) {
    console.log(`Failed categories:\n${categoryResult.failed.join('\n')}`);
  }

  if (dryRun) {
    await writeDryRunReport(api, deleted, talkResult.deleted, categoryResult.deleted, links, request);
  }

  if (failed.length > 0 || talkResult.failed.length > 0 || categoryResult.failed.length > 0) {
    throw new Error(
      'Deletion finished with failures; rerun to retry. '
      + `Subpages: ${failed.join(', ')}. Talk pages: ${talkResult.failed.join(', ')}. `
      + `Categories: ${categoryResult.failed.join(', ')}`,
    );
  }
}
