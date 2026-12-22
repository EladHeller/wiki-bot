import { findStructureAtIndex, parseTransclusion } from '../../wiki/WikiParser';
import { getTemplateArrayData, getTemplateData } from '../../wiki/newTemplateParser';
import {
  INFOBOX, LuaInspection, luaModuleName, LuaProfiles, modulePage, NAVIGATION, PERSON, PROPERTY, TIME_RANGE, WEBSITE,
} from './luaProfiles';
import { reachableModules } from './moduleAudit';

export type MappingKind = 'safe' | 'conditional' | 'ambiguous';
export type MappingSource = 'explicit' | 'generic' | 'person';

export type DerivedMapping = {
  property: string;
  param: string;
  kind: MappingKind;
  source: MappingSource;
};

export type TemplateDataLike = {
  params?: unknown;
  maps?: { wikidata?: Record<string, string> };
};

export type Conflict = {
  property: string;
  current: string;
  derived: string;
  source: MappingSource;
};

type Unassigned = { property: string; sources: string[] };
export type TemplateWithoutData = { title: string; unassigned: Unassigned[] };

export type TemplateAnalysis = {
  title: string;
  currentMaps: number;
  additions: DerivedMapping[];
  conditional: DerivedMapping[];
  ambiguous: DerivedMapping[];
  conflicts: Conflict[];
  missingParam: DerivedMapping[];
  notDerived: { property: string; param: string }[];
  unassigned: Unassigned[];
};

const PARAM_REF = /\{\{\{\s*([^|}<]+?)\s*(?:<includeonly>|\||\}\}\})/;
const DIRECT_PARAM_REF = new RegExp(`^${PARAM_REF.source}`);
const INVOKE = /^\{\{\s*(#invoke:\s*([^|}]+))(?=[|}])/;
const IMAGE_SLOTS = ['תמונה', 'תמונה ימין', 'תמונה שמאל'];
const WIKIDATA_ARG = /^(.+?)-ויקינתונים(-מרובה|-פשוט|-גובר|-מפורש)?$/;
const PROPERTY_LIST = /^P\d+(?:\s*[,/]\s*P\d+)*$/;
const DATE_PROPERTIES = /^P\d+(?:\s*,\s*P\d+)*$/;
const CONDITIONAL_INVOKE = /^{{\s*#(?:תנאי|שווה|בחר|if|ifeq|switch):/i;
const WIKIDATA_TEMPLATE = /^{{\s*(ויקינתונים(?: ללא קישור)?)\s*\|/;
const PROPERTY_FUNCTION = /^{{\s*#property:\s*(P\d+)\s*(?=[|}])/i;
const IMAGE_CONDITION = /^\{\{\s*(#תנאי|#if):/;

function templateCalls(wikitext: string) {
  const parsed = parseTransclusion(wikitext);
  const calls = parsed.structures.filter(({ type }) => type === 'template').map(({ start, end }) => ({
    start, end, text: parsed.sourceText.slice(start, end),
  }));
  return { ...parsed, calls };
}

export function invokedModules(wikitext: string): string[] {
  return [...new Set(templateCalls(wikitext).calls.flatMap(({ text }) => {
    const match = INVOKE.exec(text);
    const module = luaModuleName(match?.[2] ?? '');
    return module ? [module] : [];
  }))];
}

function wrapperArgs(text: string) {
  const wrapper = WIKIDATA_TEMPLATE.exec(text);
  return wrapper ? getTemplateArrayData(`{{${wrapper[1]}${text.slice(wrapper[0].length - 1)}`, wrapper[1]) : [];
}

function explicitProperties(arg: string, value: string): string[] {
  if (PROPERTY_LIST.test(value)) return value.split(/\s*[,/]\s*/);
  const condition = IMAGE_CONDITION.exec(value);
  if (arg !== 'תמונה-ויקינתונים' || !condition) return [];

  const invocation = value.replace(IMAGE_CONDITION, '{{$1|');
  return getTemplateArrayData(invocation, condition[1])
    .slice(1, 3).filter((branch) => /^P\d+$/.test(branch));
}

/**
 * Map row label -> parameter name via תווית-מידעN / מידע-פרמטריN pairs, or via
 * a מידעN value that references {{{param}}}. Image slots (תמונה ימין = {{{סמל}}})
 * resolve to the referenced user parameter.
 */
function labelToParam(args: Record<string, string>): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const [key, value] of Object.entries(args)) {
    const row = /^(?:תווית-מידע|תווית)(\d+)$/.exec(key);
    if (row) {
      let param: string | undefined = args[`מידע-פרמטרי${row[1]}`];
      if (!param) {
        const ref = PARAM_REF.exec(args[`מידע${row[1]}`] ?? '');
        param = ref?.[1];
      }
      if (param) mapping[value.trim()] = param.trim();
    }
  }
  for (const slot of IMAGE_SLOTS) {
    const ref = PARAM_REF.exec(args[slot] ?? '');
    if (ref) mapping[slot] = ref[1].trim();
  }
  return mapping;
}

const KIND_RANK: Record<MappingKind, number> = { safe: 0, conditional: 1, ambiguous: 2 };
const SOURCE_RANK: Record<MappingSource, number> = { explicit: 0, person: 1, generic: 2 };
const propertyNumber = (property: string) => Number(property.slice(1));

function unassignedProperties(
  wikitext: string,
  derived: ReadonlySet<string>,
  profiles: LuaProfiles,
  modules: ReadonlyMap<string, LuaInspection>,
) {
  const sources = new Map<string, Set<string>>();
  const add = (property: string, source: string) => {
    if (PROPERTY.test(property) && !derived.has(property)) {
      if (!sources.has(property)) sources.set(property, new Set());
      sources.get(property)?.add(source);
    }
  };
  const known = new Map<string, string[]>([
    [INFOBOX, [...profiles.nativeName.properties, profiles.imageProperty, profiles.coordinates.property]],
    [PERSON, profiles.person.map(({ property }) => property)],
    [TIME_RANGE, Object.values(profiles.dateDefaults)],
  ]);
  const roots = invokedModules(wikitext);
  reachableModules(roots, modules).forEach((module) => {
    modules.get(module)?.properties.forEach((property) => {
      if (!known.get(module)?.includes(property)) add(property, module);
    });
  });
  templateCalls(wikitext).calls.forEach(({ text }) => {
    const rawProperty = PROPERTY_FUNCTION.exec(text)?.[1] ?? wrapperArgs(text)[0];
    if (rawProperty) add(rawProperty, '');
    const invoke = INVOKE.exec(text);
    if (invoke) {
      const module = luaModuleName(invoke[2]) ?? '';
      const { arrayData = [], keyValueData: options = {} } = getTemplateData(text, invoke[1], '');
      const [method, property] = arrayData;
      if (module === 'Wikidata' && method === 'claim') add(property, module);
      if (module === 'PropertyLink' && ['label', 'image', 'property'].includes(method)) add(property, module);
      Object.entries(options).forEach(([key, value]) => {
        if (WIKIDATA_ARG.test(key)) explicitProperties(key, value).forEach((id) => add(id, module));
      });
    }
  });
  return [...sources].sort(([left], [right]) => propertyNumber(left) - propertyNumber(right))
    .map(([property, origins]) => ({ property, sources: [...origins].sort() }));
}

function resolveCandidates(candidates: DerivedMapping[]): DerivedMapping {
  const names = [...new Set(candidates.map(({ param }) => param))];
  const preferred = candidates.toSorted((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind]
    || SOURCE_RANK[a.source] - SOURCE_RANK[b.source])[0];
  return names.length === 1 ? preferred : {
    ...preferred,
    param: names.join(' / '),
    kind: 'ambiguous',
  };
}

export function deriveMappings(
  wikitext: string,
  templateDataParams: ReadonlyMap<string, string>,
  profiles: LuaProfiles,
  modules: ReadonlyMap<string, LuaInspection> = new Map(),
): DerivedMapping[] {
  const { sourceText, structures, calls } = templateCalls(wikitext);
  const candidates: DerivedMapping[] = [];
  const add = (property: string, param: string, kind: MappingKind, source: MappingSource) => {
    candidates.push({
      property, param: templateDataParams.get(param) ?? param, kind, source,
    });
  };

  calls.forEach(({ start, end, text }) => {
    const invoke = INVOKE.exec(text);
    if (!invoke) return;
    const module = luaModuleName(invoke[2]);
    if (!module) return;
    const { keyValueData: args, arrayData: positional = [] } = getTemplateData(text, invoke[1], '');
    if (!args) return;

    const inspection = modules.get(module);
    if (module !== PERSON) {
      inspection?.fields.forEach(({
        property, params, plus, conditional,
      }) => {
        params.filter((param) => templateDataParams.has(param) && args[param] !== '-')
          .forEach((param) => add(property, param, plus || conditional ? 'conditional' : 'safe', 'generic'));
      });
    }
    if (!module.startsWith(INFOBOX) && module !== TIME_RANGE) return;

    if (module === TIME_RANGE) {
      if (args.qid !== '-') {
        for (const [name, defaultProperty] of Object.entries(profiles.dateDefaults)) {
          const ref = DIRECT_PARAM_REF.exec(args[name] ?? '');
          const properties = args[`${name}-ויקינתונים`] || defaultProperty;
          if (ref && DATE_PROPERTIES.test(properties)) {
            for (const property of properties.split(/\s*,\s*/)) {
              add(property, ref[1].trim(), 'safe', 'explicit');
            }
          }
        }
      }
      return;
    }

    if (module === WEBSITE) {
      const ref = DIRECT_PARAM_REF.exec(positional[1] ?? '');
      if (ref && templateDataParams.has(ref[1])) add(profiles.websiteProperty, ref[1], 'safe', 'explicit');
      return;
    }

    if (module === NAVIGATION) {
      const conditional = structures.some((outer) => outer.type === 'template' && outer.start < start
        && outer.end >= end && CONDITIONAL_INVOKE.test(sourceText.slice(outer.start, outer.end)));
      for (const {
        position, propertyArg, property, seriesArg,
      } of profiles.navigation) {
        const ref = DIRECT_PARAM_REF.exec(positional[position] ?? '');
        const id = args[propertyArg] || property;
        if (ref && /^P\d+$/.test(id) && !args[seriesArg] && !args.qid) {
          add(id, ref[1], conditional ? 'conditional' : 'safe', 'explicit');
        }
      }
      return;
    }

    const labels = labelToParam(args);
    for (const [key, value] of Object.entries(args)) {
      if (/^מידע\d+$/.test(key)) {
        const [property, override = ''] = wrapperArgs(value);
        const field = DIRECT_PARAM_REF.exec(override)?.[1];
        if (PROPERTY.test(property) && field) add(property, field, 'safe', 'explicit');
      }
      const match = WIKIDATA_ARG.exec(key);
      if (match && !match[1].includes('-ויקינתונים')) {
        const [, base, modifier] = match;
        const isImage = IMAGE_SLOTS.includes(base);
        const kind = modifier === '-מפורש' ? 'conditional' : 'safe';
        const properties = explicitProperties(key, value);
        if (!isImage || (!modifier && args[base] !== '-')) {
          const param = templateDataParams.has(base) && !isImage
            ? base : (labels[base] ?? base);
          properties.forEach((property) => add(property, param, kind, 'explicit'));
        }
        if (isImage && Object.entries(args).some(([arg, val]) => /^מידע-פרמטרי\d+$/.test(arg) && val === base)) {
          properties.forEach((property) => add(property, base, kind, 'explicit'));
        }
      }
    }

    if (!('תמונה-ויקינתונים' in args) && args['תמונה'] !== '-'
      && args['תמונה ללא שאיבה אוטומטית'] !== 'כן' && !('תת-תבנית' in args)
      && args['כותרת תבנית'] !== '-') {
      add(profiles.imageProperty, labels['תמונה'] ?? 'תמונה', 'safe', 'generic');
    }
    if (!('כותרת תבנית' in args) && !('תת-תבנית' in args)) {
      for (const property of profiles.nativeName.properties) {
        add(property, profiles.nativeName.param, 'safe', 'generic');
      }
    }
    const { param: coordinates, property: coordinateProperty } = profiles.coordinates;
    if (templateDataParams.has(coordinates)
      && (coordinates in args || `${coordinates}-תצוגה` in args
        || Object.entries(args).some(([key, value]) => /^תווית-מידע\d+$/.test(key) && value === coordinates))) {
      add(coordinateProperty, coordinates, 'safe', 'generic');
    }

    if (module === PERSON || inspection?.usesPersonDetails) {
      for (const {
        property, params, plus, conditional,
      } of profiles.person) {
        const kind = plus || conditional || module !== PERSON ? 'conditional' : 'safe';
        params.filter((param) => args[param] !== '-' && (module === PERSON || templateDataParams.has(param)))
          .forEach((param) => add(property, param, kind, 'person'));
      }
    }
  });

  const propertyFallback = /\{\{\{\s*([^|}<]+?)\s*(?:<includeonly>)?\|{{#property:(P\d+)}}/g;
  for (const match of sourceText.matchAll(propertyFallback)) {
    if (!findStructureAtIndex(structures, match.index + 1, true)) {
      add(match[2], match[1].trim(), 'safe', 'explicit');
    }
  }

  return [...Map.groupBy(candidates, ({ property }) => property).values()]
    .map(resolveCandidates)
    .sort((a, b) => propertyNumber(a.property) - propertyNumber(b.property));
}

export function analyzeTemplate(
  title: string,
  wikitext: string,
  templateData: TemplateDataLike,
  profiles: LuaProfiles,
  modules: ReadonlyMap<string, LuaInspection> = new Map(),
): TemplateAnalysis {
  const params = (templateData.params && typeof templateData.params === 'object'
    && !Array.isArray(templateData.params))
    ? templateData.params as Record<string, { aliases?: string[] }>
    : {};
  const paramNames = new Map<string, string>([
    ...Object.entries(params).flatMap(([name, param]) => (param?.aliases ?? [])
      .map((alias): [string, string] => [alias, name])),
    ...Object.keys(params).map((name): [string, string] => [name, name]),
  ]);
  const current = templateData.maps?.wikidata ?? {};
  const derived = deriveMappings(wikitext, paramNames, profiles, modules);
  const derivedProperties = new Set(derived.map(({ property }) => property));

  const analysis: TemplateAnalysis = {
    title,
    currentMaps: Object.keys(current).length,
    additions: [],
    conditional: [],
    ambiguous: [],
    conflicts: [],
    missingParam: [],
    unassigned: unassignedProperties(wikitext, derivedProperties, profiles, modules),
    notDerived: Object.entries(current)
      .filter(([property]) => !derivedProperties.has(property))
      .map(([property, param]) => ({ property, param })),
  };

  for (const mapping of derived) {
    const currentParam = current[mapping.property];
    if (mapping.kind === 'ambiguous') {
      analysis.ambiguous.push(mapping);
    } else if (currentParam !== undefined) {
      if (mapping.kind === 'safe' && currentParam !== mapping.param) {
        analysis.conflicts.push({
          property: mapping.property,
          current: currentParam,
          derived: mapping.param,
          source: mapping.source,
        });
      }
    } else if (mapping.kind === 'conditional') {
      analysis.conditional.push(mapping);
    } else if (!Object.hasOwn(params, mapping.param)) {
      analysis.missingParam.push(mapping);
    } else {
      analysis.additions.push(mapping);
    }
  }
  return analysis;
}

const EXCLUDED_SUBPAGE = /\/(?:תיעוד|ארגז חול)(?:\/|$)/;

/** Union of the category and the complementary search, minus doc/sandbox subpages. */
export function mergeScopeTitles(categoryTitles: string[], searchTitles: string[]): string[] {
  const titles = new Set<string>();
  for (const title of [...categoryTitles, ...searchTitles]) {
    if (title.startsWith('תבנית:') && !EXCLUDED_SUBPAGE.test(title)) titles.add(title);
  }
  return [...titles].sort((a, b) => a.localeCompare(b, 'he'));
}

function countBy<T>(items: T[], key: (item: T) => string): [string, number][] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'he'));
}

const mappingList = (mappings: DerivedMapping[]) => mappings
  .map(({ property, param }) => `${property}←${param}`).join(', ');

const unassignedList = (entries: Unassigned[]) => entries.map(({ property, sources }) => (
  `${property} (${sources.map((module) => (module ? `[[${modulePage(module)}]]` : 'קוד התבנית')).join(', ')})`
)).join('; ');

export function formatReport(
  results: TemplateAnalysis[],
  withoutTemplateData: TemplateWithoutData[],
  date: string,
  unavailableModules: string[] = [],
  updates: ReadonlyMap<string, string | null> | undefined = undefined,
): string {
  const total = (field: 'additions' | 'conditional' | 'ambiguous' | 'conflicts' | 'missingParam' | 'notDerived' | 'unassigned') => results.reduce((sum, result) => sum + result[field].length, 0);
  const templatesWith = (field: 'additions' | 'conditional' | 'ambiguous' | 'conflicts' | 'missingParam' | 'notDerived' | 'unassigned') => results.filter((result) => result[field].length > 0).length;
  const withoutDataWithUnassigned = withoutTemplateData.filter(({ unassigned }) => unassigned.length);
  const unassignedTotal = total('unassigned') + withoutDataWithUnassigned.reduce((sum, row) => sum + row.unassigned.length, 0);
  const unassignedTemplates = templatesWith('unassigned') + withoutDataWithUnassigned.length;
  const firstMaps = results.filter((result) => result.currentMaps === 0);
  const applied = results.filter(({ title }) => updates?.get(title) === null);
  const lines: string[] = [
    updates
      ? `הדוח נוצר ב־${date}. הבוט מוסיף מיפויים בטוחים בלבד ואינו משנה מיפויים קיימים.`
      : `הדוח נוצר ב־${date} במצב דוח בלבד. לא בוצעו עריכות בתבניות.`,
    '',
    'מיפויים נגזרו מפרמטרי <code>-ויקינתונים</code> מפורשים בתבנית '
    + '(כולל invoke מקונן של טווח זמנים ודפוס <code><nowiki>{{{פרמטר|{{#property:P}}}}</nowiki></code>), '
    + 'ומקוד המקור העדכני של יחידות Lua שהתבניות מפעילות ושל היחידות שהן מייבאות. '
    + 'מאפיינים שנמצאו בקוד בלי שיוך לשדה מופיעים בדוח לעיון. הם עשויים להשתתף בבדיקות או להישלף רק בחלק מהמקרים. '
    + 'מיפויים מותנים ודו־משמעיים אינם מוצעים כהוספה. '
    + 'מיפויים קיימים שלא נגזרו אינם בהכרח מיושנים: חלקם מגיעים ממודולים אחרים '
    + '(למשל מפה) או נוספו ידנית, ולכן אינם מוצעים למחיקה.',
    '',
    '== סיכום ==',
    '',
    `* תבניות שנבדקו: '''${results.length}'''${
      withoutTemplateData.length ? `, ועוד ${withoutTemplateData.length} בלי TemplateData` : ''}`,
    `* תבניות עם תוספות בטוחות מוצעות: '''${templatesWith('additions')}''', `
    + `סך הכול '''${total('additions')}''' מיפויים חדשים`,
    ...(updates ? [
      `* נוספו בפועל: '''${applied.reduce((sum, result) => sum + result.additions.length, 0)}''' מיפויים ב־${applied.length} תבניות`,
      `* תבניות עם תוספות בטוחות שלא בוצעו: ${templatesWith('additions') - applied.length}`,
    ] : []),
    '* תבניות בלי maps לפני הריצה עם תוספות מוצעות: '
    + `'''${firstMaps.filter((result) => result.additions.length > 0).length}''' מתוך ${firstMaps.length}`,
    `* מותנים (לא מוסיפים, לדוח): ${total('conditional')} ב־${templatesWith('conditional')} תבניות`,
    `* מאפיינים עם כמה יעדים אפשריים: ${total('ambiguous')} ב־${templatesWith('ambiguous')} תבניות`,
    `* קונפליקטים עם maps קיים: ${total('conflicts')} ב־${templatesWith('conflicts')} תבניות`,
    `* פרמטר יעד חסר ב־TemplateData: ${total('missingParam')} ב־${templatesWith('missingParam')} תבניות`,
    `* מאפיינים ללא שיוך לשדה: ${unassignedTotal} ב־${unassignedTemplates} תבניות`,
    `* מיפויים קיימים שלא נגזרו מהמקורות: ${total('notDerived')} ב־${templatesWith('notDerived')} תבניות`,
    '',
    '== התוספות הנפוצות ביותר ==',
    '',
    ...countBy(results.flatMap((result) => result.additions), ({ property, param }) => `${property} ← ${param}`)
      .slice(0, 25)
      .map(([mapping, count]) => `* ${mapping}: ${count} תבניות`),
    '',
    '== פרמטרי יעד חסרים נפוצים ==',
    '',
    ...countBy(results.flatMap((result) => result.missingParam), ({ param }) => param)
      .slice(0, 25)
      .map(([param, count]) => `* ${param}: ${count}`),
    '',
    '== קונפליקטים ==',
    '',
    ...results.flatMap((result) => result.conflicts.map((conflict) => `* [[${result.title}]]: ${conflict.property} ממופה כיום ל־${conflict.current}, הנגזר הוא ${conflict.derived} (${conflict.source})`)),
  ];

  if (unavailableModules.length) {
    lines.push(
      '',
      '== יחידות שמקורן לא נותח ==',
      '',
      ...unavailableModules.map((module) => `* [[${modulePage(module)}]]`),
    );
  }

  if (withoutTemplateData.length) {
    lines.push(
      '',
      '== תבניות בלי TemplateData ==',
      '',
      'לתבניות הבאות חסר TemplateData. הדיווח עליהן כולל מאפיינים שנמצאו בלי שיוך לשדה.',
      '',
      ...withoutTemplateData.map(({ title, unassigned }) => (
        `* [[${title}]]${unassigned.length ? ` · מאפיינים ללא שיוך לשדה: ${unassignedList(unassigned)}` : ''}`
      )),
    );
  }

  lines.push('', '== פירוט לפי תבנית ==', '');
  const detailed = [...results]
    .filter((result) => result.additions.length || result.conditional.length
      || result.ambiguous.length || result.missingParam.length || result.notDerived.length || result.unassigned.length)
    .sort((a, b) => b.additions.length - a.additions.length
      || a.title.localeCompare(b.title, 'he'));
  for (const result of detailed) {
    lines.push(`=== [[${result.title}]] (maps לפני הריצה: ${result.currentMaps}) ===`);
    if (result.additions.length) {
      const status = updates?.get(result.title);
      const label = status === undefined ? 'תוספות' : `לא נוספו (${status})`;
      lines.push(`* ${status === null ? 'נוספו' : label}: ${mappingList(result.additions)}`);
    }
    if (result.conditional.length) lines.push(`* מותנים: ${mappingList(result.conditional)}`);
    if (result.ambiguous.length) lines.push(`* דו־משמעיים: ${mappingList(result.ambiguous)}`);
    if (result.missingParam.length) lines.push(`* פרמטר חסר: ${mappingList(result.missingParam)}`);
    if (result.unassigned.length) lines.push(`* מאפיינים ללא שיוך לשדה: ${unassignedList(result.unassigned)}`);
    if (result.notDerived.length) {
      lines.push(`* לא נגזרו: ${result.notDerived.map(({ property, param }) => `${property}←${param}`).join(', ')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
