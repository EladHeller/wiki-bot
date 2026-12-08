import getAcceptedPrivateBillCount from '../../API/knessetLegislationApi';
import { WikiPage } from '../../types';
import { contentFromPage } from '../../utilities';
import { logger } from '../../utilities/logger';
import { getTemplateData } from '../../wiki/newTemplateParser';
import { IWikiApi } from '../../wiki/WikiApi';
import { IWikiDataAPI } from '../../wiki/WikidataAPI';
import { parseWikiStructures } from '../../wiki/WikiParser';

const SEARCH = 'insource:"<!-- לדף זה ניתן להוסיף את התבנית: {{יוזמות חקיקה|"';
const SUMMARY = 'עדכון מזהה חבר הכנסת ומספר הצעות החוק הפרטיות שהתקבלו ב[[תבנית:יוזמות חקיקה]]';
// eslint-disable-next-line max-len
const COMMENT_VALUES = /^(<!--\s*לדף זה ניתן להוסיף את התבנית:\s*\{\{\s*יוזמות[ _]+חקיקה\s*\|\s*(?:1\s*=\s*)?)\d+(\s*\|\s*(?:2\s*=\s*)?)\d+(?=\s*(?:\||\}\}))/;
const KNESSET_LINKS = /^\{\{\s*((?:תבנית\s*:\s*)?קישורי[ _]+ח["״]כ)\s*(?=[|}])/;

type Wikipedia = Pick<IWikiApi, 'search' | 'getWikiDataItem' | 'edit'>;
type Wikidata = Pick<IWikiDataAPI, 'readEntity'>;

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^\d+$/.test(value);
}

function templateId(template: string, title: string): string | undefined {
  const match = template.match(KNESSET_LINKS);
  return match ? getTemplateData(template, match[1], title).arrayData?.[0] : undefined;
}

async function wikidataIds(api: Wikipedia, wikidata: Wikidata, title: string): Promise<string[]> {
  const qid = await api.getWikiDataItem(title);
  if (!qid) {
    return [];
  }

  const entity = await wikidata.readEntity(qid, 'claims');
  const claims = entity.claims?.P9770 ?? [];
  const bestRank = claims.some(({ rank }) => rank === 'preferred') ? 'preferred' : 'normal';
  return claims.filter(({ rank }) => rank === bestRank)
    .map(({ mainsnak }) => mainsnak.datavalue?.value)
    .filter(isId);
}

async function processPage(api: Wikipedia, wikidata: Wikidata, page: WikiPage, apply: boolean) {
  const { content, revid } = contentFromPage(page);
  if (!content || !revid) {
    logger.logWarning(`Missing content or revision for ${page.title}`);
    return false;
  }

  const structures = parseWikiStructures(content, 0, page.title);
  const comments = structures.filter(({ type, start, end }) => type === 'comment'
    && COMMENT_VALUES.test(content.slice(start, end)));
  if (!comments.length) {
    return false;
  }

  const localIds = structures.filter(({ type }) => type === 'template')
    .map(({ start, end }) => templateId(content.slice(start, end), page.title))
    .filter(isId);
  const ids = new Set(localIds.length ? localIds : await wikidataIds(api, wikidata, page.title));
  if (ids.size !== 1) {
    logger.logWarning(`No unique Knesset ID for ${page.title}`);
    return false;
  }

  const [id] = ids;
  const count = await getAcceptedPrivateBillCount(id);
  const newContent = comments.toReversed().reduce((text, { start, end }) => {
    const comment = text.slice(start, end).replace(
      COMMENT_VALUES,
      (_, prefix: string, separator: string) => `${prefix}${id}${separator}${count}`,
    );
    return text.slice(0, start) + comment + text.slice(end);
  }, content);
  if (newContent === content) {
    return false;
  }

  if (apply) {
    await api.edit(page.title, SUMMARY, newContent, revid);
  }
  console.log(`${apply ? 'Updated' : 'Would update'} ${page.title}: ${id}, ${count} accepted private bills`);
  return true;
}

export default async function migrateLegislationInitiativeIds(
  api: Wikipedia,
  wikidata: Wikidata,
  apply = false,
): Promise<number> {
  let changes = 0;
  for await (const pages of api.search(SEARCH)) {
    for (const page of pages) {
      if (await processPage(api, wikidata, page, apply)) {
        changes += 1;
      }
    }
  }
  return changes;
}
