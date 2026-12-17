/**
 * Pure derivation/diff/report logic for the TemplateData `maps` refresh.
 *
 * Mappings (Wikidata property -> template parameter) are derived from:
 *  1. explicit `-ויקינתונים` invocation parameters in the template wikitext
 *     (including nested טווח זמנים invokes and the {{{param|{{#property:P}}}}
 *     fallback pattern),
 *  2. a generic infobox base profile (Module:תבנית מידע: image, native name,
 *     coordinates),
 *  3. a personality infobox base profile (Module:תבנית מידע/אישיות),
 *  4. the official-website module (Module:תבנית מידע/אתר, P856).
 *
 * This module is report-only: it classifies proposed additions and never
 * proposes deletions. Conditional (`+`-only) and ambiguous mappings are
 * reported separately and are not proposed as additions.
 */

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

const PERSON_PROFILE: Record<string, { param: string; kind: MappingKind }> = {
  P569: { param: 'תאריך לידה', kind: 'safe' },
  P570: { param: 'תאריך פטירה', kind: 'safe' },
  P19: { param: 'מקום לידה', kind: 'safe' },
  P20: { param: 'מקום פטירה', kind: 'safe' },
  P119: { param: 'מקום קבורה', kind: 'safe' },
  P1477: { param: 'שם לידה', kind: 'safe' },
  P27: { param: 'מדינה', kind: 'safe' },
  P551: { param: 'מקום מגורים', kind: 'safe' },
  P1449: { param: 'כינוי', kind: 'safe' },
  P69: { param: 'השכלה', kind: 'safe' },
  // Fetched only when the parameter is '+', so a maps placeholder would mislead.
  P106: { param: 'עיסוק', kind: 'conditional' },
  P108: { param: 'מעסיק', kind: 'conditional' },
  P812: { param: 'תואר', kind: 'safe' },
  P811: { param: 'תואר', kind: 'safe' },
  P512: { param: 'תואר', kind: 'safe' },
  P97: { param: 'תואר', kind: 'safe' },
  P2962: { param: 'תואר', kind: 'safe' },
  P102: { param: 'מפלגה', kind: 'safe' },
  P140: { param: 'השקפה דתית', kind: 'safe' },
  // One property feeds both בן זוג and בת זוג; needs a manual decision.
  P26: { param: 'בן זוג / בת זוג', kind: 'ambiguous' },
  P451: { param: 'בן זוג / בת זוג', kind: 'ambiguous' },
  P40: { param: 'ילדים', kind: 'safe' },
  P1971: { param: 'מספר ילדים', kind: 'safe' },
  P166: { param: 'פרסים והוקרה', kind: 'safe' },
  P109: { param: 'חתימה', kind: 'safe' },
  P856: { param: 'אתר אינטרנט', kind: 'safe' },
};

const PARAM_REF = /\{\{\{\s*([^|}<]+?)\s*(?:<includeonly>|\||\}\}\})/;
const INVOKE = /\{\{#invoke:\s*([^|}\n]+)/g;
const ARG_LINE = /^\s*\|\s*([^=|\n]+?)\s*=\s*(.*)$/gm;

function parseArgs(wikitext: string): Record<string, string> {
  const args: Record<string, string> = {};
  for (const match of wikitext.matchAll(ARG_LINE)) {
    const key = match[1].trim();
    if (key && !(key in args)) args[key] = match[2].trim();
  }
  return args;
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
  for (const slot of ['תמונה', 'תמונה ימין', 'תמונה שמאל']) {
    const ref = PARAM_REF.exec(args[slot] ?? '');
    if (ref) mapping[slot] = ref[1].trim();
  }
  return mapping;
}

const KIND_RANK: Record<MappingKind, number> = { safe: 0, conditional: 1, ambiguous: 2 };
const propertyNumber = (property: string) => Number(property.slice(1));

export function deriveMappings(wikitext: string, templateDataParams: Set<string>): DerivedMapping[] {
  const args = parseArgs(wikitext);
  const labels = labelToParam(args);
  const invokes = [...wikitext.matchAll(INVOKE)].map((match) => match[1].trim());
  const proposed = new Map<string, DerivedMapping>();

  const add = (property: string, param: string, kind: MappingKind, source: MappingSource) => {
    const old = proposed.get(property);
    // Explicit beats base profiles; safe beats conditional/ambiguous.
    if (!old
      || KIND_RANK[kind] < KIND_RANK[old.kind]
      || (KIND_RANK[kind] === KIND_RANK[old.kind] && source === 'explicit')) {
      proposed.set(property, {
        property, param, kind, source,
      });
    }
  };

  // 1. Explicit -ויקינתונים parameters, including nested invokes. Modifier
  // suffixes (-פרטים, -מגדר, -הפרדה, ...) do not match because a value of
  // property ids must follow the recognized suffix directly.
  const explicit = /\|\s*([^|={}\n]+?)-ויקינתונים(-מרובה|-פשוט|-גובר|-מפורש)?\s*=\s*([P0-9][P0-9,\s/]*)/g;
  for (const match of wikitext.matchAll(explicit)) {
    const base = match[1].trim();
    // Internal טווח זמנים parameter names are resolved separately below.
    const internalTimeRange = (base === 'תאריך התחלה' || base === 'תאריך סיום')
      && !templateDataParams.has(base);
    if (!base.includes('-ויקינתונים') && !internalTimeRange) {
      const kind: MappingKind = match[2] === '-מפורש' ? 'conditional' : 'safe';
      const param = templateDataParams.has(base) ? base : (labels[base] ?? base);
      for (const property of match[3].match(/P\d+/g) ?? []) {
        add(property, param, kind, 'explicit');
      }
    }
  }

  // 1b. Nested טווח זמנים invoke: internal start/end names are bound to user
  // parameters via תאריך התחלה={{{param}}} in the same invoke.
  for (const match of wikitext.matchAll(/#invoke:טווח זמנים\|/g)) {
    const segment = wikitext.slice(match.index, match.index + 600);
    for (const internal of ['תאריך התחלה', 'תאריך סיום']) {
      const ref = new RegExp(`${internal}=\\{\\{\\{\\s*([^|}<]+?)\\s*(?:<includeonly>|\\||\\}\\}\\})`).exec(segment);
      const prop = new RegExp(`${internal}-ויקינתונים\\s*=\\s*(P\\d+)`).exec(segment);
      if (ref && prop) add(prop[1], ref[1].trim(), 'safe', 'explicit');
    }
  }

  // 1c. {{{param|{{#property:Pxxx}}}} fallback pattern.
  const propertyFallback = /\{\{\{\s*([^|}<]+?)\s*(?:<includeonly>)?\|{{#property:(P\d+)}}/g;
  for (const match of wikitext.matchAll(propertyFallback)) {
    add(match[2], match[1].trim(), 'safe', 'explicit');
  }

  // 1d. The official-website module fetches P856.
  if (invokes.includes('תבנית מידע/אתר')) {
    const param = ['אתר אינטרנט', 'אתר רשמי'].find((name) => templateDataParams.has(name));
    if (param) add('P856', param, 'safe', 'explicit');
  }

  // 2. Generic infobox base profile, unless disabled in the invocation.
  if (invokes.some((module) => module.startsWith('תבנית מידע'))) {
    if (args['תמונה ללא שאיבה אוטומטית'] !== 'כן' && !('תת-תבנית' in args)) {
      add('P18', labels['תמונה'] ?? 'תמונה', 'safe', 'generic');
    }
    if (!('כותרת תבנית' in args) && !('תת-תבנית' in args)) {
      for (const property of ['P1705', 'P1476', 'P1559']) {
        add(property, 'שם בשפת המקור', 'safe', 'generic');
      }
    }
    if (templateDataParams.has('קואורדינטות')
      && ('קואורדינטות' in args || 'קואורדינטות-תצוגה' in args)) {
      add('P625', 'קואורדינטות', 'safe', 'generic');
    }
  }

  // 3. Personality infobox base profile.
  if (invokes.includes('תבנית מידע/אישיות')) {
    for (const [property, { param, kind }] of Object.entries(PERSON_PROFILE)) {
      if (args[param] !== '-') add(property, param, kind, 'person');
    }
  }

  return [...proposed.values()].sort((a, b) => propertyNumber(a.property) - propertyNumber(b.property));
}

export function analyzeTemplate(
  title: string,
  wikitext: string,
  templateData: TemplateDataLike,
): TemplateAnalysis {
  const params = (templateData.params && typeof templateData.params === 'object'
    && !Array.isArray(templateData.params))
    ? templateData.params as Record<string, { aliases?: string[] }>
    : {};
  const aliases = new Set(Object.values(params).flatMap((param) => param?.aliases ?? []));
  const paramNames = new Set([...Object.keys(params), ...aliases]);
  const current = templateData.maps?.wikidata ?? {};
  const derived = deriveMappings(wikitext, paramNames);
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
    if (currentParam !== undefined) {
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
    } else if (mapping.kind === 'ambiguous') {
      analysis.ambiguous.push(mapping);
    } else if (!paramNames.has(mapping.param)) {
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
    + '(כולל invoke מקונן של טווח זמנים ודפוס <code>{{{פרמטר|{{#property:P}}}}</code>), '
    + 'מפרופיל בסיס גנרי של יחידה:תבנית מידע (תמונה, שם בשפת המקור, קואורדינטות) '
    + 'ומפרופיל יחידה:תבנית מידע/אישיות. מותנים ב־<code>+</code> ודו־משמעיים אינם מוצעים כהוספה. '
    + 'מיפויים קיימים שלא נגזרו אינם בהכרח מיושנים: חלקם מגיעים ממודולים אחרים '
    + '(למשל טבלת ניווט, מפה) או נוספו ידנית, ולכן אינם מוצעים למחיקה.',
    '',
    '== סיכום ==',
    '',
    `* תבניות שנבדקו: '''${results.length}'''${
      withoutTemplateData.length ? `, ועוד ${withoutTemplateData.length} בלי TemplateData` : ''}`,
    `* תבניות עם תוספות בטוחות מוצעות: '''${templatesWith('additions')}''', `
    + `סך הכול '''${total('additions')}''' מיפויים חדשים`,
    '* תבניות בלי maps כיום שיקבלו maps לראשונה: '
    + `'''${firstMaps.filter((result) => result.additions.length > 0).length}''' מתוך ${firstMaps.length}`,
    `* מותנים ב־<code>+</code> (לא מוסיפים, לדוח): ${total('conditional')} ב־${templatesWith('conditional')} תבניות`,
    `* דו־משמעיים (בן/בת זוג): ${total('ambiguous')} ב־${templatesWith('ambiguous')} תבניות`,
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
