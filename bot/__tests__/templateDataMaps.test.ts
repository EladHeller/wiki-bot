import {
  describe, expect, it, jest,
} from '@jest/globals';
import {
  analyzeTemplate as analyze, deriveMappings as derive, formatReport, mergeScopeTitles,
  TemplateDataLike,
} from '../maintenance/templateDataMaps/core';
import { deriveLuaProfiles } from '../maintenance/templateDataMaps/luaProfiles';
import luaSources from './fixtures/templateDataMapsLua.json' with { type: 'json' };
import type { IWikiApi } from '../wiki/WikiApi';

const wikiApi = {
  categroyTitles: jest.fn<() => AsyncGenerator<{ title: string }[]>>(),
  searchPages: jest.fn<() => AsyncGenerator<{ title: string }[]>>(),
  templateData: jest.fn<() => Promise<Record<string, unknown>>>(),
  pagesContent: jest.fn<() => Promise<Record<string, string>>>(),
  getPage: jest.fn<(title: string) => Promise<unknown>>(),
  create: jest.fn<IWikiApi['create']>(),
  edit: jest.fn<IWikiApi['edit']>(),
};
jest.unstable_mockModule('../wiki/WikiApi', () => ({ default: () => wikiApi }));
jest.unstable_mockModule('../decorators/shabathProtector', () => ({
  default: (publish: unknown) => publish,
}));
const { buildReport, main } = await import('../maintenance/templateDataMaps');

const profiles = deriveLuaProfiles(luaSources);
const deriveMappings = (source: string, names: Map<string, string>) => derive(source, names, profiles);
const analyzeTemplate = (title: string, source: string, data: TemplateDataLike) => (
  analyze(title, source, data, profiles)
);
const params = (...names: string[]) => new Map(names.map((name) => [name, name]));
const byProperty = (wikitext: string, names: Map<string, string>) => Object.fromEntries(
  deriveMappings(wikitext, names).map((mapping) => [mapping.property, mapping]),
);

describe('explicit -ויקינתונים parameters', () => {
  it('derives plain, מרובה (comma and slash), פשוט and גובר mappings', () => {
    const wikitext = [
      '{{#invoke:תבנית מידע|מידע|',
      '|תווית-מידע10=מדינה',
      '|מדינה-ויקינתונים=P17',
      '|תווית-מידע20=שפות',
      '|שפות-ויקינתונים-מרובה=P37, P103',
      '|תווית-מידע30=סוג',
      '|סוג-ויקינתונים-מרובה=P366/P279',
      '|תווית-מידע40=שם קצר',
      '|שם קצר-ויקינתונים-פשוט=P1813',
      '|תווית-מידע50=בירה',
      '|בירה-ויקינתונים-גובר=P36',
      '|תפקיד-ויקינתונים-מרובה=P39',
      '|תפקיד-ויקינתונים-פרטים=P580, P582',
      '|תפקיד-ויקינתונים-מגדר=כן',
      '}}',
    ].join('\n');
    const derived = byProperty(wikitext, params('מדינה', 'שפות', 'סוג', 'שם קצר', 'בירה', 'תפקיד'));

    expect(Object.fromEntries(Object.entries(derived).map(
      ([property, mapping]) => [property, mapping.param],
    ))).toMatchObject({
      P17: 'מדינה',
      P37: 'שפות',
      P103: 'שפות',
      P366: 'סוג',
      P279: 'סוג',
      P1813: 'שם קצר',
      P36: 'בירה',
      P39: 'תפקיד',
    });
    expect(derived.P17).toMatchObject({ kind: 'safe', source: 'explicit' });
    // Qualifiers and modifiers are not mappings of their own.
    expect('P580' in derived).toBe(false);
    expect('P582' in derived).toBe(false);
  });

  it('marks -מפורש as conditional', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|\n|תווית-מידע10=עיסוק\n|עיסוק-ויקינתונים-מפורש=P106\n}}';

    expect(byProperty(wikitext, params('עיסוק')).P106.kind).toBe('conditional');
  });

  it('resolves a label to its parameter via מידע-פרמטרי and מידע references', () => {
    const wikitext = [
      '{{#invoke:תבנית מידע|מידע|',
      '|תווית67=תלמידי דוקטורט',
      '|מידע-פרמטרי67=מונחה לדוקטורט',
      '|מונחה לדוקטורט-ויקינתונים-מרובה=P185',
      '|תווית70=תקופת שירות',
      '|מידע70={{{שירות|}}}',
      '|תקופת שירות-ויקינתונים=P729',
      '}}',
    ].join('\n');
    const derived = byProperty(wikitext, params('מונחה לדוקטורט', 'שירות'));

    expect(derived.P185.param).toBe('מונחה לדוקטורט');
    expect(derived.P729.param).toBe('שירות');
  });

  it('resolves image slots to the referenced user parameter', () => {
    const wikitext = [
      '{{#invoke:תבנית מידע|מידע|',
      '|תמונה ימין={{{סמל<includeonly>|</includeonly>}}}',
      '|תמונה ימין-ויקינתונים=P154',
      '|תמונה שמאל={{{דגל|}}}',
      '|תמונה שמאל-ויקינתונים=P41',
      '}}',
    ].join('\n');
    const derived = byProperty(wikitext, params('סמל', 'דגל'));

    expect(derived.P154.param).toBe('סמל');
    expect(derived.P41.param).toBe('דגל');
  });

  it('binds nested טווח זמנים internal names to user parameters', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|\n'
      + '|מידע70={{#invoke:טווח זמנים|טווח זמנים|תאריך התחלה={{{כניסה לשירות<includeonly>|</includeonly>}}}'
      + '|תאריך סיום={{{הוצאה משירות|}}}|תאריך התחלה-ויקינתונים=P729|תאריך סיום-ויקינתונים=P730|נמשך=כן}}\n}}';
    const derived = byProperty(wikitext, params('כניסה לשירות', 'הוצאה משירות'));

    expect(derived.P729.param).toBe('כניסה לשירות');
    expect(derived.P730.param).toBe('הוצאה משירות');
  });

  it('keeps all date properties on their own invoke and skips disabled fetching', () => {
    const wikitext = [
      '{{#invoke:תבנית מידע|מידע',
      '|מידע10={{#invoke:טווח זמנים|טווח זמנים|תאריך התחלה={{{תאריך השקה|}}}',
      `|הווה=${'א'.repeat(650)}|תאריך התחלה-ויקינתונים=P729, P571}}`,
      '|מידע20={{#invoke:טווח זמנים|טווח זמנים|תאריך סיום={{{תאריך סיום|}}}}}',
      '|מידע30={{#invoke:טווח זמנים|טווח זמנים|תאריך התחלה={{{התחלת כהונה|}}}|qid=-}}',
      '|מידע40={{#invoke:טווח זמנים|טווח זמנים|תאריך התחלה={{{תחילת שימוש|}}}',
      '|תאריך התחלה-ויקינתונים=ערך לא מוכר}}',
      '}}',
    ].join('\n');
    const derived = byProperty(wikitext, params('תאריך השקה', 'תאריך סיום', 'התחלת כהונה', 'תחילת שימוש'));

    expect(derived.P729.param).toBe('תאריך השקה');
    expect(derived.P571.param).toBe('תאריך השקה');
    expect(derived.P582.param).toBe('תאריך סיום');
    expect(derived).not.toHaveProperty('P580');
  });

  it('ignores examples in documentation, comments and nowiki', () => {
    const wikitext = [
      '<noinclude>{{#invoke:תבנית מידע|מידע|בירה-ויקינתונים=P36}}</noinclude>',
      '{{#invoke:תבנית מידע|מידע',
      '<!--|שפה-ויקינתונים=P37-->',
      '|מידע12=<nowiki>{{{מוטת כנפיים|{{#property:P2050}}}}}</nowiki>',
      '|מידע13={{דוגמה|מדינה-ויקינתונים=P17}}',
      '}}',
      '{{#invoke:דוגמה|מידע|בירה-ויקינתונים=P36}}',
    ].join('\n');
    const derived = byProperty(wikitext, params('בירה', 'שפה', 'מוטת כנפיים', 'מדינה'));

    expect(derived).not.toHaveProperty('P36');
    expect(derived).not.toHaveProperty('P37');
    expect(derived).not.toHaveProperty('P2050');
    expect(derived).not.toHaveProperty('P17');
  });

  it('keeps a live invocation between a literal comment opener and a real comment', () => {
    const wikitext = [
      '<nowiki><!--</nowiki>',
      '{{#invoke:תבנית מידע|מידע|מדינה-ויקינתונים=P17<!-- תיעוד פרמטר -->}}',
      '<!-- הערת תיעוד -->',
    ].join('\n');
    const derived = byProperty(wikitext, params('מדינה'));

    expect(derived.P17.param).toBe('מדינה');
  });

  it('derives the {{{param|{{#property:P}}}} fallback', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|\n|מידע160={{{מוטת כנפיים|{{#property:P2050}}}}}\n}}';

    expect(byProperty(wikitext, params('מוטת כנפיים')).P2050.param).toBe('מוטת כנפיים');
  });

  it('derives P856 for the official-website module', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|\n|מידע320={{#invoke:תבנית מידע/אתר|אתר|{{{אתר אינטרנט|}}}}}\n}}';

    expect(byProperty(wikitext, params('אתר אינטרנט')).P856).toMatchObject({
      param: 'אתר אינטרנט', kind: 'safe',
    });
  });
});

describe('generic infobox profile', () => {
  const base = '{{#invoke:תבנית מידע|מידע|\n|תמונה={{{תמונה|}}}\n}}';

  it('adds image and native-name mappings', () => {
    const derived = byProperty(base, params('תמונה', 'שם בשפת המקור'));

    expect(derived.P18).toMatchObject({ param: 'תמונה', source: 'generic' });
    expect(derived.P1705.param).toBe('שם בשפת המקור');
    expect(derived.P1476.param).toBe('שם בשפת המקור');
    expect(derived.P1559.param).toBe('שם בשפת המקור');
  });

  it('respects the image opt-out and a custom title', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|\n|כותרת תבנית=ממדים\n|תמונה ללא שאיבה אוטומטית=כן\n}}';
    const derived = byProperty(wikitext, params('תמונה', 'שם בשפת המקור'));

    expect('P18' in derived).toBe(false);
    expect('P1705' in derived).toBe(false);
  });

  it('uses the configured image property for a slot such as מפה', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|תמונה={{{מפה|}}}|תמונה-ויקינתונים=P242}}';
    const derived = byProperty(wikitext, params('תמונה', 'מפה'));

    expect(derived.P242.param).toBe('מפה');
    expect(derived).not.toHaveProperty('P18');
  });

  it('reports unsupported image modifiers without proposing them as image mappings', () => {
    const source = '{{#invoke:תבנית מידע|מידע|תמונה={{{תמונה|}}}|תמונה-ויקינתונים-מרובה=P18/P3311/P1442'
      + '|תמונה ימין={{{סמל|}}}|תמונה ימין-ויקינתונים-מפורש=P154'
      + '|תמונה שמאל={{{דגל|}}}|תמונה שמאל-ויקינתונים-פשוט=P41}}';
    const result = analyzeTemplate('תבנית:קבר', source, { params: { תמונה: {}, סמל: {}, דגל: {} } });

    expect(result.additions).toStrictEqual([
      {
        property: 'P18', param: 'תמונה', kind: 'safe', source: 'generic',
      },
    ]);
    expect(result.unassigned.map(({ property }) => property)).toStrictEqual(['P41', 'P154', 'P1442', 'P3311']);
  });

  it('still recognizes an image-named field when it is explicitly rendered as a regular row', () => {
    const source = '{{#invoke:תבנית מידע|מידע|תמונה={{{סמל|}}}|מידע-פרמטרי30=תמונה'
      + '|תמונה-ויקינתונים-מרובה=P1442/P3311}}';
    const result = analyzeTemplate('תבנית:דוגמה', source, { params: { תמונה: {}, סמל: {} } });

    expect(result.additions).toStrictEqual([
      {
        property: 'P18', param: 'סמל', kind: 'safe', source: 'generic',
      },
      {
        property: 'P1442', param: 'תמונה', kind: 'safe', source: 'explicit',
      },
      {
        property: 'P3311', param: 'תמונה', kind: 'safe', source: 'explicit',
      },
    ]);
  });

  it('recognizes literal properties in a conditional image configuration', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|תמונה-ויקינתונים={{#תנאי:{{ויקינתונים|P2910}}|P2910|P18}}}}';
    const derived = byProperty(wikitext, params('תמונה'));

    expect(derived.P2910).toMatchObject({ param: 'תמונה', source: 'explicit' });
    expect(derived.P18).toMatchObject({ param: 'תמונה', source: 'explicit' });
  });

  it.each(['תמונה', 'כותרת תבנית'])('respects an explicit dash in %s', (field) => {
    const derived = byProperty(`{{#invoke:תבנית מידע|מידע|${field}=-}}`, params('תמונה'));

    expect(derived).not.toHaveProperty('P18');
  });

  it('skips explicit properties for image slots turned off with a dash', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|תמונה=-|תמונה-ויקינתונים=P18|תמונה ימין=-|תמונה ימין-ויקינתונים=P154}}';
    const derived = byProperty(wikitext, params('תמונה', 'תמונה ימין'));

    expect(derived).not.toHaveProperty('P18');
    expect(derived).not.toHaveProperty('P154');
  });

  it('skips the generic profile for subtemplates', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|\n|תת-תבנית=כן\n|תמונה=\n}}';
    const derived = byProperty(wikitext, params('תמונה', 'שם בשפת המקור'));

    expect('P18' in derived).toBe(false);
    expect('P1559' in derived).toBe(false);
  });

  it('adds coordinates only when the parameter is wired in the invocation', () => {
    const withRow = '{{#invoke:תבנית מידע|מידע|\n|קואורדינטות={{{קואורדינטות|}}}\n}}';
    const withLabel = '{{#invoke:תבנית מידע|מידע|תווית-מידע45=קואורדינטות}}';

    expect(byProperty(withRow, params('קואורדינטות')).P625.param).toBe('קואורדינטות');
    expect(byProperty(withLabel, params('קואורדינטות')).P625.param).toBe('קואורדינטות');
    expect('P625' in byProperty(base, params('קואורדינטות'))).toBe(false);
  });
});

describe('personality profile', () => {
  const wikitext = '{{#invoke:תבנית מידע/אישיות|מידע|\n|מפלגה=-\n}}';

  it('adds safe fields and flags conditional and ambiguous ones', () => {
    const derived = byProperty(wikitext, params('מדינה', 'עיסוק', 'מעסיק', 'בן זוג', 'בת זוג'));

    expect(derived.P27).toMatchObject({ param: 'מדינה', kind: 'safe', source: 'person' });
    expect(derived.P106.kind).toBe('conditional');
    expect(derived.P108.kind).toBe('conditional');
    expect(derived.P26.kind).toBe('ambiguous');
    expect(derived.P451.kind).toBe('ambiguous');
  });

  it('derives both dates of the period of activity', () => {
    const derived = byProperty(wikitext, params('התחלת פעילות', 'סיום פעילות'));

    expect(derived.P2031.param).toBe('התחלת פעילות');
    expect(derived.P2032.param).toBe('סיום פעילות');
  });

  it('skips fields disabled with - in the invocation', () => {
    expect('P102' in byProperty(wikitext, params('מפלגה'))).toBe(false);
  });
});

describe('analyzeTemplate', () => {
  it('classifies additions, conflicts, missing params and not-derived entries', () => {
    const wikitext = [
      '{{#invoke:תבנית מידע|מידע|',
      '|מדינה-ויקינתונים=P17',
      '|בירה-ויקינתונים=P36',
      '|שפה-ויקינתונים=P37',
      '}}',
    ].join('\n');
    const analysis = analyzeTemplate('תבנית:דוגמה', wikitext, {
      params: { מדינה: {}, בירה: {} },
      maps: { wikidata: { P36: 'עיר בירה', P999: 'ידני' } },
    });

    expect(analysis.additions.map(({ property }) => property)).toContain('P17');
    expect(analysis.conflicts).toStrictEqual([{
      property: 'P36', current: 'עיר בירה', derived: 'בירה', source: 'explicit',
    }]);
    expect(analysis.missingParam.map(({ property }) => property)).toContain('P37');
    expect(analysis.notDerived).toStrictEqual([{ property: 'P999', param: 'ידני' }]);
  });

  it('normalizes aliases to canonical names before comparison and export', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|\n|מדינה-ויקינתונים=P17\n}}';
    const analysis = analyzeTemplate('תבנית:דוגמה', wikitext, {
      params: { ארץ: { aliases: ['מדינה'] } },
    });

    expect(analysis.additions).toContainEqual({
      property: 'P17', param: 'ארץ', kind: 'safe', source: 'explicit',
    });
    expect(analysis.missingParam.map(({ property }) => property)).not.toContain('P17');
    expect(analyzeTemplate('תבנית:דוגמה', wikitext, {
      params: { ארץ: { aliases: ['מדינה'] } },
      maps: { wikidata: { P17: 'ארץ' } },
    }).conflicts).toStrictEqual([]);
  });

  it('shows both targets of a property even when one of them is already mapped', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|תאריך שיגור-ויקינתונים=P619|טיסה ראשונה-ויקינתונים-מרובה=P606/P619}}';
    const analysis = analyzeTemplate('תבנית:חללית', wikitext, {
      params: { 'תאריך שיגור': {}, 'טיסה ראשונה': {} },
      maps: { wikidata: { P619: 'תאריך שיגור' } },
    });

    expect(analysis.ambiguous).toContainEqual({
      property: 'P619', param: 'תאריך שיגור / טיסה ראשונה', kind: 'ambiguous', source: 'explicit',
    });
    expect(analysis.conflicts).toStrictEqual([]);
    expect(analysis.additions.map(({ property }) => property)).toStrictEqual(['P606']);
  });
});

describe('תבנית:מדען fixture', () => {
  const wikitext = [
    '{{#invoke:תבנית מידע/אישיות|מידע|',
    '|טבלה-עיצוב = width: 20em; font-size: 95%;',
    '| סיווג = מדען',
    '|תמונה = {{{תמונה<includeonly>|</includeonly>}}}',
    '|כיתוב={{{כיתוב<includeonly>|</includeonly>}}}',
    '| תווית-מידע32=ענף מדעי',
    '| ענף מדעי-ויקינתונים-מרובה=P101',
    '| תווית-מידע46=מנחה לדוקטורט',
    '| מנחה לדוקטורט-ויקינתונים-מרובה=P184',
    '|תווית-מידע57=תפקיד',
    '|תפקיד-ויקינתונים-מרובה=P39',
    '|תפקיד-ויקינתונים-מגדר=כן',
    '|תפקיד-ויקינתונים-מרובה-הפרדה=*',
    '|תפקיד-ויקינתונים-פרטים=P580, P582',
    '|תפקיד-ויקינתונים-פרטים-הפרדה=–',
    '| תווית67=תלמידי דוקטורט',
    '|מידע-פרמטרי67=מונחה לדוקטורט',
    '| מונחה לדוקטורט-ויקינתונים-מרובה=P185|תווית-מידע71=אב',
    '|אב-ויקינתונים=P22',
    '|תווית-מידע72=אם',
    '|אם-ויקינתונים=P25',
    '| תווית-מידע125=הערות',
    '| כותרת330=תרומות עיקריות',
    '|מידע-פרמטרי340=תרומות עיקריות',
    '|ידוע בשל=-',
    '|פעילות בולטת=-',
    '}}',
  ].join('\n');
  const paramNames = [
    'שם', 'שם בשפת המקור', 'תמונה', 'כיתוב', 'תאריך לידה', 'מקום לידה', 'שם מלא',
    'שם לידה', 'תאריך פטירה', 'מקום פטירה', 'סיבת המוות', 'מקום קבורה',
    'תאריך עלייה', 'ענף מדעי', 'מקום מגורים', 'מדינה', 'סוג ישות', 'השכלה',
    'מנחה לדוקטורט', 'עיסוק', 'מעסיק', 'מונחה לדוקטורט', 'פרסים והוקרה',
    'הערות', 'תרומות עיקריות', 'תאריך לידה עברי', 'תאריך פטירה עברי', 'אב',
    'אם', 'בת זוג', 'בן זוג', 'תואר', 'תפקיד', 'מפלגה', 'השקפה דתית',
    'כינוי', 'ילדים', 'מספר ילדים', 'חתימה', 'מדיה', 'אתר אינטרנט', 'qid',
  ];
  const analysis = analyzeTemplate('תבנית:מדען', wikitext, {
    params: Object.fromEntries(paramNames.map((name) => [name, {}])),
    maps: {
      wikidata: {
        P1559: 'שם בשפת המקור',
        P18: 'תמונה',
        P19: 'מקום לידה',
        P20: 'מקום פטירה',
        P569: 'תאריך לידה',
        P570: 'תאריך פטירה',
        P1477: 'שם לידה',
        P119: 'מקום קבורה',
        P101: 'ענף מדעי',
        P551: 'מקום מגורים',
        P69: 'השכלה',
        P184: 'מנחה לדוקטורט',
        P185: 'מונחה לדוקטורט',
        P22: 'אב',
        P25: 'אם',
        P166: 'פרסים והוקרה',
        P109: 'חתימה',
      },
    },
  });

  it('proposes exactly the 14 expected additions', () => {
    expect(analysis.additions.map(({ property }) => property)).toStrictEqual([
      'P27', 'P39', 'P40', 'P97', 'P102', 'P512', 'P811', 'P812',
      'P856', 'P1449', 'P1476', 'P1705', 'P1971', 'P2962',
    ]);
  });

  it('flags P106/P108/P140 as conditional and P26/P451 as ambiguous', () => {
    expect(analysis.conditional.map(({ property }) => property)).toStrictEqual(['P106', 'P108', 'P140']);
    expect(analysis.ambiguous.map(({ property }) => property)).toStrictEqual(['P26', 'P451']);
    expect(analysis.conflicts).toHaveLength(0);
    expect(analysis.missingParam.map(({ property }) => property)).toStrictEqual(['P2031', 'P2032']);
    expect(analysis.notDerived).toHaveLength(0);
  });
});

describe('scope and report', () => {
  it('merges category and search titles, excluding doc and sandbox subpages', () => {
    expect(mergeScopeTitles(
      ['תבנית:מדען', 'תבנית:אישיות'],
      ['תבנית:מדען', 'תבנית:מדען/תיעוד', 'תבנית:אישיות/ארגז חול', 'יחידה:תבנית מידע', 'תבנית:עיר'],
    )).toStrictEqual(['תבנית:אישיות', 'תבנית:מדען', 'תבנית:עיר']);
  });

  it('formats a report with summary and per-template details', () => {
    const analysis = analyzeTemplate(
      'תבנית:דוגמה',
      '{{#invoke:תבנית מידע|מידע|\n|מדינה-ויקינתונים=P17\n}}',
      { params: { מדינה: {} }, maps: { wikidata: {} } },
    );
    const report = formatReport([analysis], [{ title: 'תבנית:בלי נתונים', unassigned: [] }], '2026-12-17');

    expect(report).toContain('לא בוצעו עריכות בתבניות');
    expect(report).toContain('<code><nowiki>{{{פרמטר|{{#property:P}}}}</nowiki></code>');
    expect(report).toContain('[[תבנית:דוגמה]]');
    expect(report).toContain('P17←מדינה');
    expect(report).toContain('[[תבנית:בלי נתונים]]');
  });

  it('buildReport unions the scope and lists templates without TemplateData', async () => {
    const api = {
      categroyTitles: async function* category() {
        yield [{ title: 'תבנית:מדען' }, { title: 'תבנית:בלי נתונים' }];
      },
      searchPages: async function* search() {
        yield [{ title: 'תבנית:מדען' }, { title: 'תבנית:מדען/תיעוד' }];
      },
      templateData: async () => ({
        'תבנית:מדען': { title: 'תבנית:מדען', params: { מדינה: {} }, maps: { wikidata: {} } },
        'תבנית:בלי נתונים': { title: 'תבנית:בלי נתונים' },
      }),
      pagesContent: async () => ({
        ...luaSources,
        'תבנית:מדען': '{{#invoke:תבנית מידע/אישיות|מידע|}}',
        'תבנית:בלי נתונים': '',
      }),
    };
    const result = await buildReport(api as never, '2026-12-17');

    expect(result.templates).toBe(1);
    expect(result.withoutTemplateData).toBe(1);
    expect(result.additions).toBeGreaterThan(0);
    expect(result.report).toContain('P27←מדינה');
  });
});

describe('derivation edge cases', () => {
  it('ignores malformed args, nested suffixes and non-property values', () => {
    const wikitext = [
      '{{#invoke:תבנית מידע|מידע|',
      '| =ריק',
      '|מדינה-ויקינתונים-ויקינתונים=P17',
      '|בירה-ויקינתונים=123',
      '|תאריך התחלה-ויקינתונים=P580',
      '}}',
    ].join('\n');
    const derived = byProperty(wikitext, params('מדינה', 'בירה', 'תאריך התחלה'));

    expect('P17' in derived).toBe(false);
    expect(derived.P580.param).toBe('תאריך התחלה');
  });

  it('prefers an explicit safe mapping when two sources use the same target', () => {
    const wikitext = [
      '{{#invoke:תבנית מידע/אישיות|מידע|',
      '|תמונה-ויקינתונים=P154',
      '|עיסוק-ויקינתונים=P106',
      '}}',
    ].join('\n');
    const derived = byProperty(wikitext, params('תמונה', 'עיסוק'));

    expect(derived.P154).toMatchObject({ param: 'תמונה', source: 'explicit' });
    expect(derived.P106).toMatchObject({ kind: 'safe', source: 'explicit' });
  });

  it('resolves the generic image through the image slot parameter', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|\n|תמונה={{{סמל|}}}\n}}';

    expect(byProperty(wikitext, params('סמל')).P18.param).toBe('סמל');
  });

  it('handles incomplete טווח זמנים invokes and website param variants', () => {
    const wikitext = [
      '{{#invoke:תבנית מידע|מידע|',
      '|מידע10={{#invoke:טווח זמנים|טווח זמנים|תאריך התחלה={{{התחלה|}}}}}',
      '|מידע20={{#invoke:טווח זמנים|טווח זמנים|תאריך סיום-ויקינתונים=P582}}',
      '|מידע30={{#invoke:תבנית מידע/אתר|אתר|{{{אתר רשמי|}}}}}',
      '}}',
    ].join('\n');
    const derived = byProperty(wikitext, params('התחלה', 'אתר רשמי'));

    expect(derived.P580.param).toBe('התחלה');
    expect('P582' in derived).toBe(false);
    expect(derived.P856.param).toBe('אתר רשמי');
    expect('P856' in byProperty(wikitext, params())).toBe(false);
  });

  it('tolerates missing or malformed TemplateData shapes', () => {
    const wikitext = '{{#invoke:תבנית מידע|מידע|\n|מדינה-ויקינתונים=P17\n}}';

    expect(analyzeTemplate('תבנית:א', wikitext, { params: [] }).missingParam).toHaveLength(5);
    expect(analyzeTemplate('תבנית:ב', wikitext, {}).currentMaps).toBe(0);
    expect(analyzeTemplate('תבנית:ג', wikitext, {
      params: { מדינה: null as never },
    }).additions.map(({ property }) => property)).toContain('P17');
  });

  it('formats an empty report and full per-template details', () => {
    expect(formatReport([], [], '2026-12-17')).toContain("תבניות שנבדקו: '''0'''");

    const analysis = analyzeTemplate(
      'תבנית:מלאה',
      '{{#invoke:תבנית מידע/אישיות|מידע|}}',
      { params: { מדינה: {} }, maps: { wikidata: { P999: 'ידני' } } },
    );
    const report = formatReport([analysis], [], '2026-12-17');

    expect(report).toContain('מותנים: P106←עיסוק');
    expect(report).toContain('דו־משמעיים: P26←בן זוג / בת זוג');
    expect(report).toContain('פרמטר חסר:');
    expect(report).toContain('לא נגזרו: P999←ידני');
  });
});

describe('main handler', () => {
  const reportPage = 'ויקיפדיה:בוט/רענון maps ב-TemplateData';
  const title = 'תבנית:מדען';
  const source = '{{#invoke:תבנית מידע/אישיות|מידע|}}<noinclude><templatedata>{"params":{"מדינה":{}}}</templatedata></noinclude>';
  const page = (content: string) => ({
    revisions: [{ revid: 7, slots: { main: { '*': content } } }],
  });
  const mockReportPage = (report: unknown) => {
    wikiApi.getPage.mockImplementation(async (name) => (name === title ? page(source) : report));
  };

  const setupApi = () => {
    wikiApi.categroyTitles.mockImplementation(async function* category() {
      yield [{ title: 'תבנית:מדען' }];
    });
    wikiApi.searchPages.mockImplementation(async function* search() {
      yield [];
    });
    wikiApi.templateData.mockResolvedValue({
      'תבנית:מדען': { title: 'תבנית:מדען', params: { מדינה: {} }, maps: { wikidata: {} } },
    });
    wikiApi.pagesContent.mockResolvedValue({
      ...luaSources,
      [title]: source,
    });
    wikiApi.getPage.mockReset();
    wikiApi.create.mockReset();
    wikiApi.edit.mockReset();
    wikiApi.edit.mockResolvedValue({ edit: { result: 'Success' } } as never);
  };

  it('returns the report without publishing in a dry run', async () => {
    setupApi();
    const result = await main({ dryRun: true });

    expect(result.templates).toBe(1);
    expect(result.report).toContain('P27←מדינה');
    expect(wikiApi.getPage).not.toHaveBeenCalled();
  });

  it('creates the report page when missing', async () => {
    setupApi();
    mockReportPage({ missing: '' });
    const { report, applied } = await main({});

    expect(wikiApi.create).toHaveBeenCalledWith(reportPage, expect.any(String), report);
    expect(wikiApi.edit).toHaveBeenCalledTimes(1);
    expect(wikiApi.edit).toHaveBeenCalledWith(title, expect.any(String), expect.stringContaining('"P27":"מדינה"'), 7);
    expect(applied).toBe(1);
    expect(report).toMatch(/נוספו: P27←מדינה[\s\S]*מותנים:[\s\S]*דו־משמעיים:[\s\S]*פרמטר חסר:/);
  });

  it('updates the report page and skips identical output', async () => {
    setupApi();
    mockReportPage(page('Previous output'));
    const { report } = await main();

    expect(wikiApi.edit).toHaveBeenCalledWith(reportPage, expect.any(String), report, 7);

    mockReportPage(page(report));
    await main();

    expect(wikiApi.edit.mock.calls.filter(([name]) => name === reportPage)).toHaveLength(1);
  });

  it('continues after a failed template edit and reports both outcomes', async () => {
    setupApi();
    const secondTitle = 'תבנית:תלמיד';
    wikiApi.categroyTitles.mockImplementation(async function* category() {
      yield [{ title }, { title: secondTitle }];
    });
    wikiApi.templateData.mockResolvedValue(Object.fromEntries([title, secondTitle].map((name) => [
      name, { title: name, params: { מדינה: {} }, maps: { wikidata: {} } },
    ])));
    wikiApi.pagesContent.mockResolvedValue({ ...luaSources, [title]: source, [secondTitle]: source });
    const pages = new Map<string, unknown>([
      [title, page(source)], [secondTitle, page(source)], [reportPage, { missing: '' }],
    ]);
    wikiApi.getPage.mockImplementation(async (name) => pages.get(name));
    wikiApi.edit.mockRejectedValueOnce(new Error('edit conflict'));

    const { report, applied } = await main();

    expect(applied).toBe(1);
    expect(wikiApi.edit).toHaveBeenCalledTimes(2);
    expect(report).toContain('לא נוספו (העריכה נכשלה; יש לנסות שוב או לבדוק ידנית): P27←מדינה');
    expect(report).toContain('נוספו: P27←מדינה');
    expect(wikiApi.create).toHaveBeenCalledWith(reportPage, expect.any(String), report);
  });

  it('does not repeat a mapping already added by a previous run', async () => {
    setupApi();
    wikiApi.templateData.mockResolvedValue({
      [title]: { title, params: { מדינה: {} }, maps: { wikidata: { P27: 'מדינה' } } },
    });
    mockReportPage({ missing: '' });
    const { additions, applied } = await main();

    expect(additions).toBe(0);
    expect(applied).toBe(0);
    expect(wikiApi.getPage).toHaveBeenCalledTimes(1);
    expect(wikiApi.edit).not.toHaveBeenCalled();
  });

  it('reports deferred additions without editing the template when the run is nearly out of time', async () => {
    setupApi();
    mockReportPage({ missing: '' });
    const { report, applied } = await main({}, { getRemainingTimeInMillis: () => 10_000 });

    expect(applied).toBe(0);
    expect(report).toContain('לא נוספו (לא נותר די זמן בריצה): P27←מדינה');
    expect(wikiApi.edit).not.toHaveBeenCalled();
    expect(wikiApi.create).toHaveBeenCalledWith(reportPage, expect.any(String), report);
  });

  it('rejects overwriting the report without a readable revision', async () => {
    setupApi();
    wikiApi.getPage.mockResolvedValue({});

    await expect(main()).rejects.toThrow('Missing revision');
    expect(wikiApi.edit).not.toHaveBeenCalled();
  });
});

describe('report formatting branches', () => {
  const empty = {
    title: 'תבנית:ריקה',
    currentMaps: 0,
    additions: [],
    conditional: [],
    ambiguous: [],
    conflicts: [],
    missingParam: [],
    notDerived: [],
    unassigned: [],
  };
  const mapping = {
    property: 'P17', param: 'מדינה', kind: 'safe' as const, source: 'explicit' as const,
  };

  it('covers each detailed-section category and sort ties', () => {
    const results = [
      empty,
      { ...empty, title: 'תבנית:ב', conditional: [{ ...mapping, kind: 'conditional' as const }] },
      { ...empty, title: 'תבנית:א', ambiguous: [{ ...mapping, kind: 'ambiguous' as const }] },
      { ...empty, title: 'תבנית:ג', missingParam: [mapping] },
      { ...empty, title: 'תבנית:ד', notDerived: [{ property: 'P999', param: 'ידני' }] },
      {
        ...empty,
        title: 'תבנית:ה',
        conflicts: [{
          property: 'P17', current: 'ארץ', derived: 'מדינה', source: 'explicit' as const,
        }],
      },
    ];
    const report = formatReport(results, [], '2026-12-17');

    expect(report).toContain('קונפליקטים עם maps קיים: 1');
    expect(report).toContain('P17 ממופה כיום ל־ארץ');
    expect(report.indexOf('[[תבנית:א]]')).toBeLessThan(report.indexOf('[[תבנית:ב]]'));
  });

  it('derives nothing without an infobox invoke and keeps explicit image mappings', () => {
    expect(deriveMappings('טקסט חופשי', params('מדינה'))).toStrictEqual([]);
    expect(deriveMappings('{{#invoke:תבנית מידע}}', params('תמונה'))).toStrictEqual([]);

    const wikitext = '{{#invoke:תבנית מידע|מידע|\n|תמונה-ויקינתונים=P18\n}}';

    expect(byProperty(wikitext, params('תמונה')).P18.source).toBe('explicit');
  });

  it('reports an unassigned property even without TemplateData', async () => {
    const title = 'תבנית:בלי נתונים';
    const api = {
      categroyTitles: async function* category() { yield [{ title }]; },
      searchPages: async function* search() { yield []; },
      templateData: async () => ({}),
      pagesContent: async () => ({ ...luaSources, [title]: '{{#property:P54}}' }),
    };
    const result = await buildReport(api as never, '2026-12-20');

    expect(result.withoutTemplateData).toBe(1);
    expect(result.report).toContain('מאפיינים ללא שיוך לשדה: P54 (קוד התבנית)');
  });

  it('tolerates missing page content in buildReport', async () => {
    const api = {
      categroyTitles: async function* category() { yield [{ title: 'תבנית:מדען' }]; },
      searchPages: async function* search() { yield []; },
      templateData: async () => ({
        'תבנית:מדען': { title: 'תבנית:מדען', params: {}, maps: { wikidata: {} } },
      }),
      pagesContent: async () => luaSources,
    };
    const result = await buildReport(api as never, '2026-12-17');

    expect(result.templates).toBe(1);
    expect(result.additions).toBe(0);
  });
});
