import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import getAcceptedPrivateBillCount from '../API/knessetLegislationApi';
import migrateLegislationInitiativeIds from '../scripts/oneTime/legislationInitiativeIds';
import { WikiDataClaim, WikiPage } from '../types';
import { convertContentToWikiPage } from '../utilities';
import { logger } from '../utilities/logger';
import { IWikiDataAPI } from '../wiki/WikidataAPI';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';

const title = 'ערך';
const summary = 'עדכון מזהה חבר הכנסת ומספר הצעות החוק הפרטיות שהתקבלו ב[[תבנית:יוזמות חקיקה]]';
const note = (id: string, count = 3) => `<!--\nלדף זה ניתן להוסיף את התבנית:\n{{יוזמות חקיקה|${id}|${count}||אישה}}\n-->`;
const page = (text: string, name = title) => convertContentToWikiPage(text, 123, name);
const countResponse = (count: unknown) => Response.json({
  TotalResults: 27,
  lgsBillResults: [{ ItemId: 147033 }],
  sideItems: [{ ResultType: 3, Count: 22 }, { ResultType: 2, Count: count }],
});

function setup(...pages: WikiPage[]) {
  const api = WikiApiMock();
  api.search.mockImplementation(async function* search() {
    yield pages.slice(0, 1);
    yield pages.slice(1);
  });
  const wikidata = { readEntity: jest.fn<IWikiDataAPI['readEntity']>() };
  return { api, wikidata };
}

function claim(value: unknown, rank: string): WikiDataClaim {
  return {
    id: 'Q1$1',
    type: 'statement',
    rank,
    'qualifiers-order': [],
    mainsnak: { snaktype: 'value', property: 'P9770', datavalue: { value, type: 'string' } },
  };
}

describe('legislation initiative IDs', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(logger, 'logWarning').mockImplementation(() => {});
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => countResponse(3));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('updates the ID and count in the matching comments and preserves the rest of the wikitext', async () => {
    const unchanged = ['{{יוזמות חקיקה|123|5}}', '<!-- {{קישורי ח"כ|999}} -->', '<nowiki>{{קישורי ח"כ|998}}</nowiki>'];
    const links = '{{ תבנית:קישורי_ח״כ |ערוץ=foo|1 = 692 }} {{קישורי ח"כ|692}}';
    const inlineNote = (id: string, count: number) => (
      `<!--לדף זה ניתן להוסיף את התבנית: {{יוזמות חקיקה| 1 = ${id} | 2 = ${count} }} -->`
    );
    const content = (id: string, count: number) => [...unchanged, links, note(id, count), inlineNote(id, count)].join('\n');
    const { api, wikidata } = setup(page(content('2179', 1)));
    jest.mocked(fetch).mockResolvedValueOnce(countResponse(5));

    await expect(migrateLegislationInitiativeIds(api, wikidata, true)).resolves.toBe(1);
    expect(api.search).toHaveBeenCalledWith('insource:"<!-- לדף זה ניתן להוסיף את התבנית: {{יוזמות חקיקה|"');
    expect(api.edit).toHaveBeenCalledWith(title, summary, content('692', 5), 123);
    expect(api.getWikiDataItem).not.toHaveBeenCalled();
    expect(wikidata.readEntity).not.toHaveBeenCalled();
  });

  it('updates the count for an ID that is already correct, including a verified count of zero', async () => {
    const links = '\n{{קישורי ח"כ|692}}';
    const { api, wikidata } = setup(page(note('692') + links));
    jest.mocked(fetch).mockResolvedValueOnce(countResponse(0));

    await expect(migrateLegislationInitiativeIds(api, wikidata, true)).resolves.toBe(1);
    expect(api.edit).toHaveBeenCalledWith(title, summary, note('692', 0) + links, 123);
  });

  it('previews by default and visits each search batch', async () => {
    const content = `${note('2179')}\n{{קישורי ח"כ|692}}`;
    const { api, wikidata } = setup(page(content, 'ערך א'), page(content, 'ערך ב'));

    await expect(migrateLegislationInitiativeIds(api, wikidata)).resolves.toBe(2);
    expect(console.log).toHaveBeenCalledWith('Would update ערך א: 692, 3 accepted private bills');
    expect(console.log).toHaveBeenCalledWith('Would update ערך ב: 692, 3 accepted private bills');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it.each(['', '\n{{קישורי ח"כ}}', '\n{{קישורי ח"כ|פתוחה=ותיק}}'])(
    'uses the preferred Wikidata identifier when the article has no ID (%s)',
    async (links) => {
      const { api, wikidata } = setup(page(note('2179') + links));
      api.getWikiDataItem.mockResolvedValue('Q1');
      wikidata.readEntity.mockResolvedValue({
        type: 'item', id: 'Q1', claims: { P9770: [claim('608', 'normal'), claim('692', 'preferred')] },
      });

      await expect(migrateLegislationInitiativeIds(api, wikidata, true)).resolves.toBe(1);
      expect(api.getWikiDataItem).toHaveBeenCalledWith(title);
      expect(wikidata.readEntity).toHaveBeenCalledWith('Q1', 'claims');
      expect(api.edit).toHaveBeenCalledWith(title, summary, note('692') + links, 123);
    },
  );

  it('accepts a normal Wikidata identifier and ignores deprecated and invalid values', async () => {
    const { api, wikidata } = setup(page(note('2179')));
    api.getWikiDataItem.mockResolvedValue('Q1');
    wikidata.readEntity.mockResolvedValue({
      type: 'item',
      id: 'Q1',
      claims: { P9770: [claim('608', 'deprecated'), claim('692', 'normal'), claim(123, 'normal'), claim('?', 'normal')] },
    });

    await expect(migrateLegislationInitiativeIds(api, wikidata, true)).resolves.toBe(1);
    expect(api.edit).toHaveBeenCalledWith(title, summary, note('692'), 123);
  });

  it('skips unrelated comments, nowiki, live templates and comments that already have the correct values', async () => {
    const content = [
      '<!-- {{יוזמות חקיקה|2179|5}} -->',
      `<nowiki>${note('2179')}</nowiki>`,
      '{{יוזמות חקיקה|2179|5}}',
      '{{קישורי ח"כ|692}}',
    ].join('\n');
    const { api, wikidata } = setup(page(content), page(`${content}\n${note('692')}`));

    await expect(migrateLegislationInitiativeIds(api, wikidata, true)).resolves.toBe(0);
    expect(api.edit).not.toHaveBeenCalled();
    expect(api.getWikiDataItem).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('skips pages missing content, a revision, or an unambiguous Knesset ID', async () => {
    const missing = { ...page(''), revisions: undefined };
    const noRevision = page(note('2179'));
    delete noRevision.revisions?.[0].revid;
    const { api, wikidata } = setup(
      missing,
      noRevision,
      page(note('2179'), 'No item'),
      page(note('2179'), 'No claims'),
      page(note('2179'), 'No property'),
      page(note('2179'), 'Ambiguous claims'),
      page(`${note('2179')}\n{{קישורי ח"כ|692}} {{קישורי ח"כ|608}}`, 'Conflicting templates'),
    );
    api.getWikiDataItem.mockResolvedValueOnce(undefined).mockResolvedValue('Q1');
    wikidata.readEntity
      .mockResolvedValueOnce({ type: 'item', id: 'Q1' })
      .mockResolvedValueOnce({ type: 'item', id: 'Q1', claims: {} })
      .mockResolvedValueOnce({ type: 'item', id: 'Q1', claims: { P9770: [claim('692', 'normal'), claim('608', 'normal')] } });

    await expect(migrateLegislationInitiativeIds(api, wikidata, true)).resolves.toBe(0);
    expect(api.edit).not.toHaveBeenCalled();
    expect(wikidata.readEntity).toHaveBeenCalledTimes(3);
    expect(logger.logWarning).toHaveBeenCalledTimes(7);
  });

  it('uses the accepted private bills bucket and requests one row', async () => {
    jest.mocked(fetch).mockResolvedValueOnce(countResponse(5));

    const count = await getAcceptedPrivateBillCount('692');
    const [[url, request]] = jest.mocked(fetch).mock.calls;

    expect(count).toBe(5);
    expect(url).toBe('https://www.knesset.gov.il/WebSiteApi/knessetapi/BillsLegislation/GetLgsFullSearchBills');
    expect(request).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(String(request?.body))).toMatchObject({
      MkIDs: '692', LgsTypes: '54', ResultType: 2, PageNumber: 1, RowsPerPage: 1,
    });
  });

  it('surfaces a failed Knesset search before editing the page', async () => {
    const { api, wikidata } = setup(page(`${note('692')}\n{{קישורי ח"כ|692}}`));
    jest.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 503 }));

    await expect(migrateLegislationInitiativeIds(api, wikidata, true)).rejects.toThrow('692 failed (HTTP 503)');
    expect(api.edit).not.toHaveBeenCalled();
  });

  it.each([
    null, {}, { sideItems: [{ ResultType: 3, Count: 22 }] },
    { sideItems: [{ ResultType: 2, Count: '5' }] },
    { sideItems: [{ ResultType: 2, Count: 1.5 }] },
    { sideItems: [{ ResultType: 2, Count: -1 }] },
  ])('rejects an invalid count response (%j)', async (response) => {
    jest.mocked(fetch).mockResolvedValueOnce(Response.json(response));

    await expect(getAcceptedPrivateBillCount('692')).rejects.toThrow('did not return a valid accepted bill count');
  });
});
