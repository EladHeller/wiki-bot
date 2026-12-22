import { describe, expect, it } from '@jest/globals';
import { deriveMappings } from '../maintenance/templateDataMaps/core';
import {
  deriveLuaProfiles, INFOBOX, modulePage, NAVIGATION, PERSON, TIME_RANGE, WEBSITE,
} from '../maintenance/templateDataMaps/luaProfiles';
import luaSources from './fixtures/templateDataMapsLua.json' with { type: 'json' };

describe('live Lua profiles for TemplateData', () => {
  it('derives property order, defaults, and field mappings from module source', () => {
    const profiles = deriveLuaProfiles(luaSources);

    expect(profiles.nativeName).toStrictEqual({
      param: 'שם בשפת המקור', properties: ['P1705', 'P1476', 'P1559'],
    });
    expect(profiles.imageProperty).toBe('P18');
    expect(profiles.dateDefaults).toStrictEqual({ 'תאריך התחלה': 'P580', 'תאריך סיום': 'P582' });
    expect(profiles.person).toStrictEqual(expect.arrayContaining([
      {
        property: 'P106', params: ['עיסוק'], plus: true, conditional: false,
      },
      {
        property: 'P26', params: ['בן זוג', 'בת זוג'], plus: false, conditional: false,
      },
      {
        property: 'P2031', params: ['התחלת פעילות'], plus: false, conditional: false,
      },
      {
        property: 'P856', params: ['אתר אינטרנט'], plus: false, conditional: false,
      },
      {
        property: 'P19', params: ['מקום לידה'], plus: false, conditional: false,
      },
      {
        property: 'P140', params: ['השקפה דתית'], plus: false, conditional: true,
      },
    ]));
  });

  it('reflects edits in the Lua itself, including a property delegated to a different unit', () => {
    const profiles = deriveLuaProfiles({
      ...luaSources,
      [modulePage(INFOBOX)]: luaSources[modulePage(INFOBOX) as keyof typeof luaSources].replace("'P18'", "'P9001'"),
      [modulePage(PERSON)]: luaSources[modulePage(PERSON) as keyof typeof luaSources].replace("'P106'", "'P9002'"),
      [modulePage(WEBSITE)]: luaSources[modulePage(WEBSITE) as keyof typeof luaSources].replace("'P856'", "'P9003'"),
    });
    const mappings = deriveMappings('{{#invoke:תבנית מידע/אישיות|מידע}}', new Map(), profiles);

    expect(mappings).toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ property: 'P9001', param: 'תמונה' }),
      expect.objectContaining({ property: 'P9002', param: 'עיסוק', kind: 'conditional' }),
      expect.objectContaining({ property: 'P9003', param: 'אתר אינטרנט' }),
    ]));
    expect(mappings.some(({ property }) => ['P18', 'P106', 'P856'].includes(property))).toBe(false);
  });

  it.each([INFOBOX, PERSON, WEBSITE, NAVIGATION, TIME_RANGE])('fails when the source for %s is missing', (module) => {
    const sources = { ...luaSources, [modulePage(module)]: '' };

    expect(() => deriveLuaProfiles(sources)).toThrow(modulePage(module));
  });

  it('fails when the Lua source is invalid or no longer exposes the recognized profile', () => {
    expect(() => deriveLuaProfiles({ ...luaSources, [modulePage(INFOBOX)]: 'local ???' })).toThrow(/unexpected symbol/);
    expect(() => deriveLuaProfiles({ ...luaSources, [modulePage(PERSON)]: 'return {}' })).toThrow(modulePage(PERSON));
  });

  it('keeps recognized mappings when modules also contain unrelated or computed arguments', () => {
    const person = modulePage(PERSON) as keyof typeof luaSources;
    const nav = modulePage(NAVIGATION) as keyof typeof luaSources;
    const base = modulePage(INFOBOX) as keyof typeof luaSources;
    const profiles = deriveLuaProfiles({
      ...luaSources,
      [person]: `${luaSources[person]}
        local unrelated = require('Module:Other')
        unrelated.site(child)
        function other(frame, templateArgs)
          useArgsOrWikidata(templateArgs, infoObj, false, '', dynamicProperties(), 'דינמי')
          useArgsOrWikidata(templateArgs, infoObj, false, '', {'P9991'}, {})
          useArgsOrWikidata(templateArgs, infoObj, false, '', {'P9992'}, 'ללא אפשרויות')
          fillWikidataParam(templateArgs, 'דינמי', dynamicProperty(), infoObj)
          local settings = { ['תאריך התחלה-ויקינתונים']='P9993', ['תאריך התחלה']='קבוע' }
          renderTimeRange(frame, settings)
          local values = { ['תאריך התחלה-ויקינתונים']='P9994', ['תאריך התחלה']=templateArgs['מיוחד'], 'unused' }
          renderTimeRange(frame, values)
        end`,
      [nav]: `${luaSources[nav]}
        function other() return getWikidataValue(entity, prevProp, series) end
        function render()
          return getWikidataValue(entity, prevProp, series)
        end
        function render(frame, templateArgs)
          local first = 'קבוע'
          local second = frame.args['שם']
          local third = frame.args[3]
          local fourth = frame.args[4]
          local prevProp = templateArgs['מאפיין קודם'] or 'P9980'
          local series = templateArgs['סדרה']
          first = getWikidataValue(entity, prevProp, series)
          second = getWikidataValue(entity, prevProp, series)
          third = getWikidataValue(entity, missing, series)
          fourth = getWikidataValue(entity, prevProp, '')
        end`,
      [base]: luaSources[base].replace(
        "if missingParam == '' then return",
        "if missingParam == '' then PropertyLink.getPropertyByOptions('P9981', entityId); return",
      ),
    });

    expect(profiles.person.filter(({ property }) => /^P999/.test(property))).toStrictEqual([
      {
        property: 'P9992', params: ['ללא אפשרויות'], plus: false, conditional: false,
      },
      {
        property: 'P9994', params: ['מיוחד'], plus: false, conditional: false,
      },
    ]);
    expect(profiles.navigation.map(({ position }) => position)).toStrictEqual([1, 2]);
    expect(profiles.coordinates.property).toBe('P625');
  });

  it('derives field-specific fetch guards from helper calls rather than property IDs', () => {
    const person = modulePage(PERSON) as keyof typeof luaSources;
    const profiles = deriveLuaProfiles({
      ...luaSources,
      [person]: `${luaSources[person]}
        function fieldGuards()
          useArgsOrWikidata(a, b, disableWikidataFetch, '', {'P9991'}, 'רגיל', {})
          useArgsOrWikidata(a, b, true, '', {'P9992'}, 'מושבת', {})
          useArgsOrWikidata(a, b, customGuard, '', {'P9993'}, 'מותנה', {})
          useArgsOrWikidataWithTimeRange(frame, a, b, disableWikidataFetch or customGuard, '', {'P9994'}, 'טווח', {})
          useArgsOrWikidata(a, b)
        end`,
    });
    const mappings = deriveMappings('{{#invoke:תבנית מידע/אישיות|מידע}}', new Map(), profiles);

    expect(mappings.filter(({ property }) => property.startsWith('P999'))).toStrictEqual([
      {
        property: 'P9991', param: 'רגיל', kind: 'safe', source: 'person',
      },
      {
        property: 'P9992', param: 'מושבת', kind: 'conditional', source: 'person',
      },
      {
        property: 'P9993', param: 'מותנה', kind: 'conditional', source: 'person',
      },
      {
        property: 'P9994', param: 'טווח', kind: 'conditional', source: 'person',
      },
    ]);
  });

  it('keeps the distinct image and row targets for the same property', () => {
    const profiles = deriveLuaProfiles(luaSources);
    const wikitext = '{{#invoke:תבנית מידע|מידע|מידע-פרמטרי30=תמונה|תמונה={{{חותמת|}}}|תמונה-ויקינתונים=P18}}';
    const mappings = deriveMappings(wikitext, new Map(), profiles);

    expect(mappings).toContainEqual({
      property: 'P18', param: 'חותמת / תמונה', kind: 'ambiguous', source: 'explicit',
    });
  });

  it.each(['תבנית מידע/אתר|אתר', 'תבנית מידע/טבלת ניווט|render'])(
    'ignores %s when the invoke supplies no target arguments',
    (invocation) => {
      const profiles = deriveLuaProfiles(luaSources);

      expect(deriveMappings(`{{#invoke:${invocation}}}`, new Map(), profiles)).toStrictEqual([]);
    },
  );

  it('binds navigation targets and respects explicit property overrides', () => {
    const profiles = deriveLuaProfiles(luaSources);
    const wikitext = '{{#invoke:תבנית מידע/טבלת ניווט|render|{{{הקודם|}}}|{{{הבא|}}}|מאפיין הבא=P1366}}';
    const mappings = deriveMappings(wikitext, new Map(), profiles);

    expect(mappings.map(({ property, param, kind }) => [property, param, kind])).toStrictEqual([
      ['P155', 'הקודם', 'safe'], ['P1366', 'הבא', 'safe'],
    ]);
  });

  it('skips navigation qualifiers and marks conditionally displayed navigation', () => {
    const profiles = deriveLuaProfiles(luaSources);
    const wikitext = '{{#invoke:תבנית מידע/טבלת ניווט|render|{{{הקודם|}}}|{{{הבא|}}}';
    const derive = (source: string) => deriveMappings(source, new Map(), profiles);

    expect(derive(`${wikitext}|סדרה=P3450}}`)).toStrictEqual([]);
    expect(derive(`${wikitext}|qid=-}}`)).toStrictEqual([]);
    expect(derive(`{{#תנאי:{{{סדרה|}}}|${wikitext}}}}}`).map(({ kind }) => kind))
      .toStrictEqual(['conditional', 'conditional']);
    expect(derive('{{#invoke:תבנית מידע/טבלת ניווט|render|ערך קבוע|{{{הבא|}}}|מאפיין הבא=טקסט}}')).toStrictEqual([]);
  });
});
