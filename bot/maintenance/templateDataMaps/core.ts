import { findStructureAtIndex, parseTransclusion } from '../../wiki/WikiParser';
import { getTemplateArrayData, getTemplateData } from '../../wiki/newTemplateParser';
import {
  INFOBOX, LuaProfiles, NAVIGATION, PERSON, TIME_RANGE, WEBSITE,
} from './luaProfiles';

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

export type TemplateAnalysis = {
  title: string;
  currentMaps: number;
  additions: DerivedMapping[];
  conditional: DerivedMapping[];
  ambiguous: DerivedMapping[];
  conflicts: Conflict[];
  missingParam: DerivedMapping[];
  notDerived: { property: string; param: string }[];
};

const PARAM_REF = /\{\{\{\s*([^|}<]+?)\s*(?:<includeonly>|\||\}\}\})/;
const DIRECT_PARAM_REF = new RegExp(`^${PARAM_REF.source}`);
const INVOKE = /^\{\{\s*(#invoke:\s*([^|}]+))(?=[|}])/;
const IMAGE_SLOTS = ['תמונה', 'תמונה ימין', 'תמונה שמאל'];
const WIKIDATA_ARG = /^(.+?)-ויקינתונים(-מרובה|-פשוט|-גובר|-מפורש)?$/;
const PROPERTY_LIST = /^P\d+(?:\s*[,/]\s*P\d+)*$/;
const DATE_PROPERTIES = /^P\d+(?:\s*,\s*P\d+)*$/;
const CONDITIONAL_INVOKE = /^{{\s*#(?:תנאי|שווה|בחר|if|ifeq|switch):/i;
const IMAGE_CONDITION = /^\{\{\s*(#תנאי|#if):/;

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
): DerivedMapping[] {
  const { sourceText, structures } = parseTransclusion(wikitext);
  const candidates: DerivedMapping[] = [];
  const add = (property: string, param: string, kind: MappingKind, source: MappingSource) => {
    candidates.push({
      property, param: templateDataParams.get(param) ?? param, kind, source,
    });
  };

  structures.filter(({ type }) => type === 'template').forEach(({ start, end }) => {
    const text = sourceText.slice(start, end);
    const invoke = INVOKE.exec(text);
    if (!invoke) return;
    const module = invoke[2].trim().replaceAll('_', ' ');
    if (!module.startsWith(INFOBOX) && module !== TIME_RANGE) return;
    const { keyValueData: args, arrayData: positional = [] } = getTemplateData(text, invoke[1], '');
    if (!args) return;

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
      const match = WIKIDATA_ARG.exec(key);
      if (match && !match[1].includes('-ויקינתונים')) {
        const [, base, modifier] = match;
        const isImage = IMAGE_SLOTS.includes(base);
        const kind = modifier === '-מפורש' ? 'conditional' : 'safe';
        const properties = explicitProperties(key, value);
        if (!isImage || args[base] !== '-') {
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

    if (module === PERSON) {
      for (const { property, params, plus } of profiles.person) {
        const kind = plus ? 'conditional' : 'safe';
        params.filter((param) => args[param] !== '-').forEach((param) => add(property, param, kind, 'person'));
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
  const derived = deriveMappings(wikitext, paramNames, profiles);
  const derivedProperties = new Set(derived.map(({ property }) => property));

  const analysis: TemplateAnalysis = {
    title,
    currentMaps: Object.keys(current).length,
    additions: [],
    conditional: [],
    ambiguous: [],
    conflicts: [],
    missingParam: [],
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

export function formatReport(
  results: TemplateAnalysis[],
  withoutTemplateData: string[],
  date: string,
): string {
  const total = (field: 'additions' | 'conditional' | 'ambiguous' | 'conflicts' | 'missingParam' | 'notDerived') => results.reduce((sum, result) => sum + result[field].length, 0);
  const templatesWith = (field: 'additions' | 'conditional' | 'ambiguous' | 'conflicts' | 'missingParam' | 'notDerived') => results.filter((result) => result[field].length > 0).length;
  const firstMaps = results.filter((result) => result.currentMaps === 0);
  const lines: string[] = [
    `הדוח נוצר ב־${date} במצב דוח בלבד. לא בוצעו עריכות בתבניות.`,
    '',
    'מיפויים נגזרו מפרמטרי <code>-ויקינתונים</code> מפורשים בתבנית '
    + '(כולל invoke מקונן של טווח זמנים ודפוס <code><nowiki>{{{פרמטר|{{#property:P}}}}</nowiki></code>), '
    + 'ומקוד המקור העדכני של היחידות תבנית מידע, אישיות, אתר, טווח זמנים וטבלת ניווט. '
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
    '* תבניות בלי maps כיום שיקבלו maps לראשונה: '
    + `'''${firstMaps.filter((result) => result.additions.length > 0).length}''' מתוך ${firstMaps.length}`,
    `* מותנים (לא מוסיפים, לדוח): ${total('conditional')} ב־${templatesWith('conditional')} תבניות`,
    `* מאפיינים עם כמה יעדים אפשריים: ${total('ambiguous')} ב־${templatesWith('ambiguous')} תבניות`,
    `* קונפליקטים עם maps קיים: ${total('conflicts')} ב־${templatesWith('conflicts')} תבניות`,
    `* פרמטר יעד חסר ב־TemplateData: ${total('missingParam')} ב־${templatesWith('missingParam')} תבניות`,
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

  if (withoutTemplateData.length) {
    lines.push(
      '',
      '== תבניות בלי TemplateData ==',
      '',
      'התבניות הבאות נמצאו בהיקף הסריקה אך אין להן TemplateData, ולכן לא נותחו:',
      '',
      ...withoutTemplateData.map((title) => `* [[${title}]]`),
    );
  }

  lines.push('', '== פירוט לפי תבנית ==', '');
  const detailed = [...results]
    .filter((result) => result.additions.length || result.conditional.length
      || result.ambiguous.length || result.missingParam.length || result.notDerived.length)
    .sort((a, b) => b.additions.length - a.additions.length
      || a.title.localeCompare(b.title, 'he'));
  for (const result of detailed) {
    lines.push(`=== [[${result.title}]] (maps כיום: ${result.currentMaps}) ===`);
    if (result.additions.length) lines.push(`* תוספות: ${mappingList(result.additions)}`);
    if (result.conditional.length) lines.push(`* מותנים: ${mappingList(result.conditional)}`);
    if (result.ambiguous.length) lines.push(`* דו־משמעיים: ${mappingList(result.ambiguous)}`);
    if (result.missingParam.length) lines.push(`* פרמטר חסר: ${mappingList(result.missingParam)}`);
    if (result.notDerived.length) {
      lines.push(`* לא נגזרו: ${result.notDerived.map(({ property, param }) => `${property}←${param}`).join(', ')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
