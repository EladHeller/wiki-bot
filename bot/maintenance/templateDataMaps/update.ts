import { isDeepStrictEqual } from 'node:util';
import { contentFromPage } from '../../utilities';
import { logger } from '../../utilities/logger';
import { IWikiApi } from '../../wiki/WikiApi';
import { findStructureAtIndex, parseWikiStructures } from '../../wiki/WikiParser';
import { DerivedMapping, TemplateAnalysis, TemplateDataLike } from './core';

const EDIT_SUMMARY = 'הוספת מיפויים בטוחים לוויקינתונים ב-TemplateData';
const RESERVE_MS = 20_000;
const SOURCE_UNAVAILABLE = 'לא נמצא מקטע TemplateData יחיד בתבנית או בדף התיעוד שלה שאפשר לערוך בבטחה';
const SOURCE_MISMATCH = 'הנתונים בקוד התבנית אינם תואמים לנתוני TemplateData שהתקבלו';
const TIME_LIMIT = 'לא נותר די זמן בריצה';
const INERT_TAG = /<(nowiki|pre|syntaxhighlight|source|math|code)\b[^>]*>([\s\S]*?)(?:<\/\1\s*>|$)/gi;

type UpdateApi = Pick<IWikiApi, 'getPage' | 'edit'>;
const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);
const aliases = (params: Record<string, unknown>) => Object.fromEntries(Object.entries(params)
  .map(([name, definition]) => [name, isRecord(definition) ? definition.aliases ?? [] : []]));

function usesLocalDocumentation(source: string): boolean {
  return !/<\/?templatedata\b/i.test(source) && parseWikiStructures(source)
    .some(({ type, start, end }) => type === 'template'
      && /^{{\s*(?:תיעוד|\/תיעוד|תיעוד\/תבנית מידע\s*\|\s*סוף)\s*}}$/.test(source.slice(start, end)));
}

function appendFields(json: string, opening: number, fields: Record<string, unknown>) {
  const before = json.slice(0, opening + 1);
  const after = json.slice(opening + 1);
  const multiline = json.includes('\n');
  const indent = `${before.slice(before.lastIndexOf('\n') + 1).replace(/^([\t ]*).*$/, '$1')}\t`;
  const separator = multiline ? `\n${indent}` : '';
  const entries = Object.entries(fields).map(([key, value]) => {
    const serialized = JSON.stringify(value, null, multiline ? '\t' : undefined)
      .replaceAll('<', '\\u003c').replaceAll('\n', separator);
    return `${JSON.stringify(key)}: ${serialized}`;
  });
  const comma = after.trimStart().startsWith('}') ? '' : ',';
  return before + separator + entries.join(`,${separator}`) + comma + after;
}

export function addMappingsToSource(
  source: string,
  data: TemplateDataLike,
  additions: DerivedMapping[],
): { content: string } | { reason: string } {
  const tags = [...source.matchAll(/<\/?templatedata\b[^>]*>/gi)];
  if (tags.length !== 2 || !/^<templatedata\s*>$/i.test(tags[0][0])
    || !/^<\/templatedata\s*>$/i.test(tags[1][0])
    || findStructureAtIndex(parseWikiStructures(source), tags[0].index + 1, true)) {
    return { reason: SOURCE_UNAVAILABLE };
  }
  const start = tags[0].index + tags[0][0].length;
  const json = source.slice(start, tags[1].index);
  const insideInertTag = [...source.matchAll(INERT_TAG)]
    .some((match) => match.index < tags[0].index && match.index + match[0].length > tags[0].index);
  if (insideInertTag) return { reason: SOURCE_UNAVAILABLE };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { reason: SOURCE_UNAVAILABLE };
  }
  if (!isRecord(raw) || !isRecord(raw.params)
    || !isRecord(raw.maps ?? {}) || !isRecord((raw.maps as Record<string, unknown> | undefined)?.wikidata ?? {})) {
    return { reason: SOURCE_MISMATCH };
  }
  const maps = (raw.maps ?? {}) as Record<string, unknown>;
  const wikidata = (maps.wikidata ?? {}) as Record<string, unknown>;
  if (!isRecord(data.params) || !isDeepStrictEqual(aliases(raw.params), aliases(data.params))
    || !isDeepStrictEqual(wikidata, data.maps?.wikidata ?? {})
    || additions.some(({ property, param, kind }) => kind !== 'safe'
      || !Object.hasOwn(raw.params as object, param) || Object.hasOwn(wikidata, property))) {
    return { reason: SOURCE_MISMATCH };
  }

  const newFields = Object.fromEntries(additions.map(({ property, param }) => [property, param]));
  const expected = { ...raw, maps: { ...maps, wikidata: { ...wikidata, ...newFields } } };
  let pattern = /^\s*\{/g;
  let fields: Record<string, unknown> = { maps: { wikidata: newFields } };
  if (Object.hasOwn(maps, 'wikidata')) {
    pattern = /"wikidata"\s*:\s*\{/g;
    fields = newFields;
  } else if (Object.hasOwn(raw, 'maps')) {
    pattern = /"maps"\s*:\s*\{/g;
    fields = { wikidata: newFields };
  }
  const openings = [...json.matchAll(pattern)];
  if (openings.length !== 1) return { reason: SOURCE_MISMATCH };
  const opening = openings[0].index + openings[0][0].length - 1;
  const updatedJson = appendFields(json, opening, fields);
  if (!isDeepStrictEqual(JSON.parse(updatedJson), expected)) return { reason: SOURCE_MISMATCH };
  return { content: source.slice(0, start) + updatedJson + source.slice(start + json.length) };
}

export async function applySafeAdditions(
  api: UpdateApi,
  analysis: TemplateAnalysis,
  source: string,
  data: TemplateDataLike,
  remainingMs: () => number,
): Promise<string | null> {
  if (remainingMs() < RESERVE_MS) return TIME_LIMIT;
  const { title, additions } = analysis;
  try {
    const page = await api.getPage(title);
    const { content, revid } = contentFromPage(page);
    if (!revid || page.missing != null || content !== source) {
      return 'קוד התבנית השתנה מאז הניתוח או שלא ניתן היה לקרוא את הגרסה הנוכחית';
    }
    const target = usesLocalDocumentation(source) ? `${title}/תיעוד` : title;
    const targetPage = target === title ? page : await api.getPage(target);
    const targetRevision = contentFromPage(targetPage);
    if (!targetRevision.revid || targetPage.missing != null || !targetRevision.content) return SOURCE_UNAVAILABLE;
    const updated = addMappingsToSource(targetRevision.content, data, additions);
    if ('reason' in updated) return updated.reason;
    if (remainingMs() < RESERVE_MS) return TIME_LIMIT;
    const response = await api.edit(target, EDIT_SUMMARY, updated.content, targetRevision.revid);
    if (response.edit.result !== 'Success') throw new Error('Edit was not successful');
    return null;
  } catch (error) {
    logger.logError(`Failed to update TemplateData maps for ${title}: ${error}`);
    return 'העריכה נכשלה; יש לנסות שוב או לבדוק ידנית';
  }
}
