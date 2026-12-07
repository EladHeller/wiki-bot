import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import migrateLegislationInitiativeIds from '../scripts/oneTime/legislationInitiativeIds';
import { WikiDataClaim, WikiPage } from '../types';
import { convertContentToWikiPage } from '../utilities';
import { logger } from '../utilities/logger';
import { IWikiDataAPI } from '../wiki/WikidataAPI';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';

const title = 'ערך';
const summary = 'עדכון מזהה חבר הכנסת בהערה המוסתרת של [[תבנית:יוזמות חקיקה]]';
const note = (id: string) => `<!--\nלדף זה ניתן להוסיף את התבנית:\n{{יוזמות חקיקה|${id}|3||אישה}}\n-->`;
const page = (text: string, name = title) => convertContentToWikiPage(text, 123, name);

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
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('updates only parameter one in the matching comments using the article template', async () => {
    const unchanged = ['{{יוזמות חקיקה|123|5}}', '<!-- {{קישורי ח"כ|999}} -->', '<nowiki>{{קישורי ח"כ|998}}</nowiki>'];
    const links = '{{ תבנית:קישורי_ח״כ |ערוץ=foo|1 = 692 }} {{קישורי ח"כ|692}}';
    const inlineNote = (id: string) => `<!--לדף זה ניתן להוסיף את התבנית: {{יוזמות חקיקה| 1 = ${id} |2}} -->`;
    const content = (id: string) => [...unchanged, links, note(id), inlineNote(id)].join('\n');
    const { api, wikidata } = setup(page(content('2179')));

    await expect(migrateLegislationInitiativeIds(api, wikidata, true)).resolves.toBe(1);
    expect(api.search).toHaveBeenCalledWith('insource:"<!-- לדף זה ניתן להוסיף את התבנית: {{יוזמות חקיקה|"');
    expect(api.edit).toHaveBeenCalledWith(title, summary, content('692'), 123);
    expect(api.getWikiDataItem).not.toHaveBeenCalled();
    expect(wikidata.readEntity).not.toHaveBeenCalled();
  });

  it('previews by default and visits each search batch', async () => {
    const content = `${note('2179')}\n{{קישורי ח"כ|692}}`;
    const { api, wikidata } = setup(page(content, 'ערך א'), page(content, 'ערך ב'));

    await expect(migrateLegislationInitiativeIds(api, wikidata)).resolves.toBe(2);
    expect(console.log).toHaveBeenCalledWith('Would update ערך א: 692');
    expect(console.log).toHaveBeenCalledWith('Would update ערך ב: 692');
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

  it('skips unrelated comments, nowiki, live templates, corrected IDs and stale hits', async () => {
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
});
