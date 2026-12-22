import {
  describe, expect, it, jest,
} from '@jest/globals';
import { analyzeTemplate, formatReport, invokedModules } from '../maintenance/templateDataMaps/core';
import { deriveLuaProfiles, inspectLuaModule, modulePage } from '../maintenance/templateDataMaps/luaProfiles';
import { loadLuaAudit, reachableModules } from '../maintenance/templateDataMaps/moduleAudit';
import luaSources from './fixtures/templateDataMapsLua.json' with { type: 'json' };

const profiles = deriveLuaProfiles(luaSources);
const clubsSource = [
  "local clubsProperty = 'P54'",
  "local data = require 'Module:Club data'",
  "local more = mw.loadData('יחידה:Missing')",
  "local generic = require('libraryUtil')",
  'local dynamic = require(moduleName)',
  "local invalid = require('Module:')",
  "local unrelated = frame:preprocess('P731')",
  'local clubs = mw.wikibase.getBestStatements(id, clubsProperty)',
  "local city = PropertyLink.getItem('P17', id)",
  'local unresolved = PropertyLink.getPropertyByOptions(propertyName, id)',
  "-- mw.wikibase.getBestStatements(id, 'P19')",
].join('\n');

describe('wikidata mapping audit', () => {
  it('discovers live invokes and skips documentation and computed module names', () => {
    const source = [
      '{{#invoke:clubs_data|show}}',
      '{{#invoke:Clubs data|show}}',
      '<noinclude>{{#invoke:Documentation|show}}</noinclude>',
      '<nowiki>{{#invoke:Example|show}}</nowiki>',
      '{{#invoke:{{{יחידה|}}}|show}}',
    ].join('\n');

    expect(invokedModules(source)).toStrictEqual(['Clubs data']);
  });

  it('follows Lua dependencies once and identifies actual property reads instead of every string', async () => {
    const child = [
      "local parent = require('Module:Clubs')",
      "local broken = require('Module:Broken')",
      "local items = mw.wikibase.getAllStatements(id, 'P580')",
    ].join('\n');
    const pagesContent = jest.fn<(titles: string[]) => Promise<Record<string, string>>>()
      .mockResolvedValueOnce({ [modulePage('Club data')]: child })
      .mockResolvedValueOnce({ [modulePage('Broken')]: 'local ???' });
    const audit = await loadLuaAudit({ pagesContent }, ['Clubs', 'Clubs'], { [modulePage('Clubs')]: clubsSource });

    expect(audit.modules.get('Clubs')?.properties).toStrictEqual(['P54', 'P17']);
    expect(audit.modules.get('Club data')?.properties).toStrictEqual(['P580']);
    expect(audit.unavailable).toStrictEqual(['Broken', 'Missing']);
    expect(pagesContent).toHaveBeenNthCalledWith(1, [modulePage('Club data'), modulePage('Missing')]);
    expect(reachableModules(['Clubs'], audit.modules)).toStrictEqual(['Clubs', 'Club data', 'Missing', 'Broken']);
  });

  it('only maps calls to field helpers when a visible parameter can be bound', () => {
    const source = [
      'local function useArgsOrWikidata(a, b, c, d, e, f, g) end',
      "useArgsOrWikidata(args, info, false, '', {'P175'}, 'מאת', {})",
      "if isSingle then useArgsOrWikidata(args, info, false, '', {'P361'}, 'אלבום', {}) end",
      "useArgsOrWikidata(args, info, false, '', {'P990'}, dynamic, {})",
      "fillWikidataParam(args, 'שדה', 'P991', info)",
    ].join('\n');
    const modules = new Map([['Music', inspectLuaModule(source, 'Music')]]);
    const data = { params: { מאת: {}, אלבום: {} } };
    const result = analyzeTemplate('תבנית:שיר', '{{#invoke:Music|show}}', data, profiles, modules);

    expect(result.additions.map(({ property, param }) => [property, param])).toStrictEqual([['P175', 'מאת']]);
    expect(result.conditional.map(({ property, param }) => [property, param])).toStrictEqual([['P361', 'אלבום']]);
    expect(result.unassigned).toStrictEqual([
      { property: 'P990', sources: ['Music'] },
      { property: 'P991', sources: ['Music'] },
    ]);
  });

  it('reports field-specific fetch guards in custom Lua modules', () => {
    const source = [
      'local function useArgsOrWikidata(a, b, c, d, e, f, g) end',
      "useArgsOrWikidata(args, info, disableWikidataFetch or hidden, '', {'P175'}, 'מאת', {})",
    ].join('\n');
    const modules = new Map([['Music', inspectLuaModule(source, 'Music')]]);
    const result = analyzeTemplate('תבנית:שיר', '{{#invoke:Music|show}}', {
      params: { מאת: {} },
    }, profiles, modules);

    expect(result.additions).toStrictEqual([]);
    expect(result.conditional).toStrictEqual([
      {
        property: 'P175', param: 'מאת', kind: 'conditional', source: 'generic',
      },
    ]);
  });

  it('keeps unknown reads distinct from known generic fields and formatting helpers', () => {
    const generic = [
      "local name = mw.wikibase.getBestStatements(id, 'P1476')",
      "local other = mw.wikibase.getBestStatements(id, 'P3000')",
    ].join('\n');
    const library = [
      "function formatQuantity() return mw.wikibase.getBestStatements(id, 'P5061') end",
      "function actualRead() return mw.wikibase.getBestStatements(id, 'P3001') end",
      'for w in iterator do break; end',
    ].join('\n');
    const modules = new Map([
      ['תבנית מידע', inspectLuaModule(generic, 'תבנית מידע')],
      ['PropertyLink', inspectLuaModule(library, 'PropertyLink')],
    ]);
    const source = '{{#invoke:תבנית מידע|מידע|כותרת תבנית=קבוע}}{{#invoke:PropertyLink|actualRead}}';
    const result = analyzeTemplate('תבנית:דוגמה', source, { params: {} }, profiles, modules);

    expect(result.unassigned).toStrictEqual([
      { property: 'P3000', sources: ['תבנית מידע'] },
      { property: 'P3001', sources: ['PropertyLink'] },
    ]);
  });

  it('recognizes delegated personality fields only when the invocation exposes the parameter', () => {
    const source = [
      "local person = require('Module:תבנית מידע/אישיות')",
      "local other = require('Module:Other')",
      'local obj = {}',
      'other.addPersonDetails(frame, info)',
      'obj.addPersonDetails(frame, info)',
      'person.addPersonDetails(frame, info)',
    ].join('\n');
    const module = 'תבנית מידע/בעל חיים';
    const modules = new Map([[module, inspectLuaModule(source, module)]]);
    const result = analyzeTemplate('תבנית:בעל חיים', `{{#invoke:${module}|מידע}}`, {
      params: { 'תאריך לידה': {} },
    }, profiles, modules);

    expect(result.conditional).toContainEqual({
      property: 'P569', param: 'תאריך לידה', kind: 'conditional', source: 'person',
    });
    expect(result.missingParam.some(({ property }) => property === 'P570')).toBe(false);
  });

  it('includes unassigned properties and their source in the report', () => {
    const modules = new Map([['Clubs', inspectLuaModule(clubsSource, 'Clubs')]]);
    const source = [
      '{{#invoke:Clubs|show}}',
      '{{#invoke:Wikidata|claim|P9681|qualifier=P393}}',
      '{{#invoke:Wikidata|label|Q1}}',
      '{{#invoke:PropertyLink|label|P1818}}',
      '{{#invoke:Other|show|תאריך-ויקינתונים=P585|צבע=אפור}}',
      '{{#invoke:Wikidata}}',
      '{{#property:P51}}',
      '{{#property:P54}}',
      '{{#invoke:{{{יחידה|}}}|show}}',
      '{{ויקינתונים ללא קישור|P31}}',
      '{{#invoke:תבנית מידע|מידע|מידע10={{ויקינתונים|P2046|{{{שטח|}}}}}}}',
    ].join('\n');
    const result = analyzeTemplate('תבנית:דוגמה', source, {
      params: { שטח: {} },
      maps: { wikidata: { P54: 'מועדונים' } },
    }, profiles, modules);

    expect(result.additions.some(({ property }) => property === 'P2046')).toBe(true);
    expect(result.unassigned.map(({ property }) => property)).toStrictEqual(['P17', 'P31', 'P51', 'P54', 'P585', 'P1818', 'P9681']);
    expect(result.notDerived).toContainEqual({ property: 'P54', param: 'מועדונים' });

    const report = formatReport([result], [
      { title: 'תבנית:בלי נתונים', unassigned: [{ property: 'P31', sources: [''] }] },
    ], '2026-12-20', ['Missing']);

    expect(report).toContain('P54 (קוד התבנית, [[יחידה:Clubs]])');
    expect(report).toContain('[[יחידה:Missing]]');
  });
});
