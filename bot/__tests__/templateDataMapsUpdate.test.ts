import {
  describe, expect, it, jest,
} from '@jest/globals';
import { addMappingsToSource, applySafeAdditions } from '../maintenance/templateDataMaps/update';
import { DerivedMapping, TemplateAnalysis } from '../maintenance/templateDataMaps/core';
import { IWikiApi } from '../wiki/WikiApi';

const addition: DerivedMapping = {
  property: 'P17', param: 'מדינה', kind: 'safe', source: 'explicit',
};
const params = { מדינה: {}, עיר: {} };
const title = 'תבנית:דוגמה';
const source = (json: string) => `{{תבנית מידע}}<noinclude><templatedata>${json}</templatedata></noinclude>`;
const raw = { params, maps: { wikidata: { P36: 'עיר' }, other: { item: 'Value' } } };
const data = { params, maps: raw.maps };
const original = source(`\n${JSON.stringify(raw, null, '\t')}\n`);
const analysis = {
  title,
  additions: [addition],
  currentMaps: 1,
  conditional: [],
  ambiguous: [],
  conflicts: [],
  missingParam: [],
  notDerived: [],
  unassigned: [],
} satisfies TemplateAnalysis;
const page = (content: string) => ({
  title, revisions: [{ revid: 12, slots: { main: { '*': content } } }],
});
const mockApi = () => ({
  getPage: jest.fn<IWikiApi['getPage']>().mockResolvedValue(page(original) as never),
  edit: jest.fn<IWikiApi['edit']>().mockResolvedValue({ edit: { result: 'Success' } } as never),
});
const remaining = () => 100_000;

describe('safe TemplateData source updates', () => {
  it('inserts properties without altering existing JSON formatting or other source text', () => {
    expect(addMappingsToSource(original, data, [addition])).toStrictEqual({
      content: original.replace('"wikidata": {', '"wikidata": {\n\t\t\t"P17": "מדינה",'),
    });
  });

  it('creates only the missing maps or wikidata object', () => {
    expect(addMappingsToSource(source(JSON.stringify({ params })), { params }, [addition])).toStrictEqual({
      content: source('{"maps": {"wikidata":{"P17":"מדינה"}},"params":{"מדינה":{},"עיר":{}}}'),
    });
    expect(addMappingsToSource(source(JSON.stringify({ params, maps: { other: {} } })), { params }, [addition]))
      .toStrictEqual({
        content: source('{"params":{"מדינה":{},"עיר":{}},"maps":{"wikidata": {"P17":"מדינה"},"other":{}}}'),
      });
  });

  it('adds multiple mappings to an empty object', () => {
    expect(addMappingsToSource(source('{"params":{"מדינה":{},"עיר":{}},"maps":{"wikidata":{}}}'), { params }, [
      addition, { ...addition, property: 'P36', param: 'עיר' },
    ])).toStrictEqual({
      content: source('{"params":{"מדינה":{},"עיר":{}},"maps":{"wikidata":{"P17": "מדינה","P36": "עיר"}}}'),
    });
  });

  it.each([
    'no data', source('{}') + source('{}'), `<!--${source('{}')}-->`, source('not JSON'),
    `<pre>${source('{}')}</pre>`, '</templatedata><templatedata>', '<templatedata foo="bar">{}</templatedata>',
    '<templatedata><templatedata>',
  ])('refuses absent, ambiguous, inert or invalid TemplateData: %s', (text) => {
    expect(addMappingsToSource(text, data, [addition])).toHaveProperty('reason');
  });

  it.each([
    'null', '{}', '{"params":[]}', '{"params":{},"maps":[]}', '{"params":{},"maps":{"wikidata":[]}}',
    '{"params":{"מדינה":{}},"maps":null}', '{"params":{"מדינה":{}},"maps":{"wikidata":null}}',
  ])('rejects unsupported JSON shapes: %s', (json) => {
    expect(addMappingsToSource(source(json), { params: { מדינה: {} } }, [addition])).toHaveProperty('reason');
  });

  it('does not change conflicts, missing params, unsafe mappings or stale API data', () => {
    expect(addMappingsToSource(original, data, [{ ...addition, property: 'P36' }])).toHaveProperty('reason');
    expect(addMappingsToSource(original, data, [{ ...addition, param: 'חסר' }])).toHaveProperty('reason');
    expect(addMappingsToSource(original, data, [{ ...addition, kind: 'conditional' }])).toHaveProperty('reason');
    expect(addMappingsToSource(original, { params }, [addition])).toHaveProperty('reason');
  });

  it('accepts a valid block following an unrelated inert tag', () => {
    expect(addMappingsToSource(`<pre>example</pre>${original}`, data, [addition])).toHaveProperty('content');
  });

  it('requires the raw parameter names and aliases to agree with the API', () => {
    expect(addMappingsToSource(original, { ...data, params: undefined }, [addition])).toHaveProperty('reason');
    expect(addMappingsToSource(original, { ...data, params: { מדינה: { aliases: ['ארץ'] }, עיר: {} } }, [addition]))
      .toHaveProperty('reason');
    expect(addMappingsToSource(original, { ...data, params: { מדינה: {}, עיר: {}, אחר: {} } }, [addition]))
      .toHaveProperty('reason');
  });

  it('ignores API-normalized parameter metadata other than aliases', () => {
    const rawParams = { מדינה: { aliases: ['ארץ'] }, עיר: null };
    const updated = addMappingsToSource(source(JSON.stringify({ params: rawParams })), {
      params: { מדינה: { aliases: ['ארץ'], label: 'מדינה' }, עיר: {} },
    }, [addition]);

    expect(updated).toHaveProperty('content');
  });

  it('escapes tag-like characters in new JSON values', () => {
    const param = '</templatedata>';
    const json = '{"params":{"\\u003c/templatedata>":{}}}';
    const updated = addMappingsToSource(source(json), { params: { [param]: {} } }, [{ ...addition, param }]);

    expect(updated).toStrictEqual({
      content: source('{"maps": {"wikidata":{"P17":"\\u003c/templatedata>"}},"params":{"\\u003c/templatedata>":{}}}'),
    });
  });

  it('refuses a non-unique object location', () => {
    const json = JSON.stringify({ ...raw, description: { wikidata: {} } });

    expect(addMappingsToSource(source(json), data, [addition])).toHaveProperty('reason');
  });

  it('refuses an object location that is not the intended JSON key', () => {
    const json = '{"params":{"מדינה":{}},"maps":{"wikidata":null},"description":{"wikidata":{}}}';

    expect(addMappingsToSource(source(json), { params: { מדינה: {} } }, [addition])).toHaveProperty('reason');
  });
});

describe('templateData edits', () => {
  it('uses the analyzed source and current revision for a single additive edit', async () => {
    const api = mockApi();

    await expect(applySafeAdditions(api, analysis, original, data, remaining)).resolves.toBeNull();
    expect(api.edit).toHaveBeenCalledWith(title, expect.any(String), expect.stringContaining('"P17": "מדינה"'), 12);
  });

  it.each([
    {}, { ...page(original), missing: '' }, page('new revision'),
  ])('does not overwrite an unreadable or changed page', async (result) => {
    const api = mockApi();
    api.getPage.mockResolvedValue(result as never);

    await expect(applySafeAdditions(api, analysis, original, data, remaining)).resolves.toContain('קוד התבנית השתנה');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it('reports unavailable local source without editing', async () => {
    const api = mockApi();
    api.getPage.mockResolvedValue(page('no templatedata') as never);

    await expect(applySafeAdditions(api, analysis, 'no templatedata', data, remaining)).resolves.toContain('לא נמצא');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it('updates a recognized local documentation page using its own revision', async () => {
    const api = mockApi();
    const documented = '{{תבנית מידע}}<noinclude>{{תיעוד/תבנית מידע|סוף}}</noinclude>';
    const docTitle = `${title}/תיעוד`;
    api.getPage.mockResolvedValueOnce(page(documented) as never)
      .mockResolvedValueOnce({ title: docTitle, revisions: [{ revid: 13, slots: { main: { '*': original } } }] } as never);

    await expect(applySafeAdditions(api, analysis, documented, data, remaining)).resolves.toBeNull();
    expect(api.getPage).toHaveBeenCalledWith(docTitle);
    expect(api.edit).toHaveBeenCalledWith(docTitle, expect.any(String), expect.stringContaining('"P17": "מדינה"'), 13);
  });

  it.each([
    {}, { ...page(original), missing: '' }, page(''),
  ])('does not edit a missing or unreadable documentation page', async (docPage) => {
    const api = mockApi();
    const documented = '{{תבנית מידע}}<noinclude>{{תיעוד}}</noinclude>';
    api.getPage.mockResolvedValueOnce(page(documented) as never).mockResolvedValueOnce(docPage as never);

    await expect(applySafeAdditions(api, analysis, documented, data, remaining)).resolves.toContain('לא נמצא');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it('does not edit a custom documentation target or a source without TemplateData', async () => {
    const api = mockApi();
    const documented = '{{{מדינה|}}}{{תיעוד|תבנית:תיעוד משותף}}';
    api.getPage.mockResolvedValue(page(documented) as never);

    await expect(applySafeAdditions(api, analysis, documented, data, remaining)).resolves.toContain('לא נמצא');
    expect(api.getPage).toHaveBeenCalledTimes(1);
    expect(api.edit).not.toHaveBeenCalled();
  });

  it('stops before reading or editing if there is not enough time', async () => {
    const api = mockApi();
    const time = jest.fn<() => number>().mockReturnValueOnce(100_000).mockReturnValue(1_000);

    await expect(applySafeAdditions(api, analysis, original, data, time)).resolves.toContain('לא נותר');
    expect(api.edit).not.toHaveBeenCalled();
    await expect(applySafeAdditions(api, analysis, original, data, time)).resolves.toContain('לא נותר');
    expect(api.getPage).toHaveBeenCalledTimes(1);
  });

  it('reports API errors and unsuccessful edits', async () => {
    const api = mockApi();
    api.edit.mockResolvedValueOnce({ edit: { result: 'Failure' } } as never);

    await expect(applySafeAdditions(api, analysis, original, data, remaining)).resolves.toContain('העריכה נכשלה');

    api.getPage.mockRejectedValueOnce(new Error('Network'));

    await expect(applySafeAdditions(api, analysis, original, data, remaining)).resolves.toContain('העריכה נכשלה');
  });
});
