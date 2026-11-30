import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { JUDI_PAGE, loadJudiDomains, matchDomain } from '../maintenance/usurpedDomains/judi';
import { scanDumps } from '../maintenance/usurpedDomains/scan';
import type { IWikiApi } from '../wiki/WikiApi';

const articleContent = jest.fn<IWikiApi['articleContent']>();
const getPage = jest.fn<() => Promise<unknown>>();
const create = jest.fn<IWikiApi['create']>();
const edit = jest.fn<IWikiApi['edit']>();
const wikiApi = jest.fn(() => ({
  articleContent, getPage, create, edit,
}));
const baseWikiApi = jest.fn();
jest.unstable_mockModule('../wiki/BaseWikiApi', () => ({ default: baseWikiApi }));
jest.unstable_mockModule('../wiki/WikiApi', () => ({ default: wikiApi }));
jest.unstable_mockModule('../decorators/shabathProtector', () => ({
  default: (publish: unknown) => publish,
}));

const { formatReport, main } = await import('../maintenance/usurpedDomains');

const judi = [
  '==Background==',
  '* unrelated.org',
  '== Domains to be usurped ==',
  ':* Example.ORG.',
  '* SHOP.example.org',
  '* bücher.example',
  '* <!-- wrong.org -->',
  '* 127.0.0.1',
  '* org.mk',
  '* blogspot.com',
  '* personal.blogspot.com',
  '* archive.example/a-specific-path',
  '* invalid-.org',
  '* localhost',
  '==Domains already usurped==',
  ':* old.example',
  '* [[WP:Long-term abuse/Judi/DomainArchive1]]',
  '* [[Wikipedia:Long-term_abuse/Judi/DomainArchive1|duplicate]]',
  '== Batch # results ==',
  '* [[WP:Long-term abuse/Judi/DomainArchive99]]',
].join('\n');

const archive = ':* archive.example\n:* example.org';
const readJudi = (pages: Record<string, string>) => async (title: string) => pages[title];
const externalSql = [
  'INSERT INTO `externallinks` VALUES',
  "(1,1,'https://org.example.www.','/a),('),(2,1,'http://org.example.','/b'),",
  "(3,2,'http://org.example.','/quote\\'or;parenthesis)'),",
  "(4,3,'http://org.example.shop.','/'),",
  "(5,4,'http://org.example.','/'),",
  "(6,99,'http://org.example.','/'),",
  "(7,1,'https://example.old.','/'),",
  "(8,1,'https://org.notexample.',NULL);",
].join('\n');
const pagesSql = [
  'INSERT INTO `page` VALUES',
  "(2,0,'עוד_ערך',0),(1,0,'טסט_עם_גרש_\\'_(א)',0),",
  "(3,0,'חנות',0),(4,2,'דף_משתמש',0);",
].join('\n');

describe('domain source', () => {
  it('uses only the domain sections and their distinct linked archives', async () => {
    const read = jest.fn(readJudi({ [JUDI_PAGE]: judi, [`${JUDI_PAGE}/DomainArchive1`]: archive }));

    await expect(loadJudiDomains(read)).resolves.toStrictEqual(
      new Set(['example.org', 'shop.example.org', 'xn--bcher-kva.example', 'old.example', 'archive.example', 'personal.blogspot.com']),
    );
    expect(read.mock.calls.map(([title]) => title)).toStrictEqual([JUDI_PAGE, `${JUDI_PAGE}/DomainArchive1`]);
  });

  it('ignores commented domains and preserves token boundaries in the source and its archives', async () => {
    const source = [
      '<!--',
      '==Domains already usurped==',
      '-->',
      '==Domains to be usurped== <!-- heading note -->',
      '* active.org<!-- inline note -->',
      '* frag<!-- inline note -->ment.org',
      '* <!-<!-- separator -->- exposed.org',
      '==Domains already usurped==',
      '* [[WP:Long-term abuse/Judi/DomainArchive1]]',
      '* [[WP:Long-term abuse/Judi/Domain<!-- separator -->Archive2]]',
      '<!--',
      '* [[WP:Long-term abuse/Judi/DomainArchive3]]',
      '-->',
    ].join('\n');
    const archived = [
      ':* archived.org',
      ':* frag<!-- comment -->mented.org',
      '<!--',
      ':* hidden.org',
      '-->',
      '<!--',
      ':* hidden-at-end.org',
    ].join('\n');
    const read = jest.fn(readJudi({ [JUDI_PAGE]: source, [`${JUDI_PAGE}/DomainArchive1`]: archived }));

    await expect(loadJudiDomains(read)).resolves.toStrictEqual(new Set(['active.org', 'archived.org']));
    expect(read.mock.calls.map(([title]) => title)).toStrictEqual([JUDI_PAGE, `${JUDI_PAGE}/DomainArchive1`]);
  });

  it.each([
    ['missing pending section', judi.replace('Domains to be usurped', 'Pending')],
    ['missing processed section', judi.replace('Domains already usurped', 'Processed')],
    ['reordered sections', judi.replace('Domains to be usurped', 'Domains already usurped')
      .replace('==Domains already usurped==', '==Domains to be usurped==')],
  ])('rejects a changed source with %s', async (_, text) => {
    await expect(loadJudiDomains(async () => text)).rejects.toThrow('JUDI domain sections');
  });

  it('rejects missing archive links and empty archives', async () => {
    const noArchives = judi.replace(/^.*DomainArchive.*$/gm, '');

    await expect(loadJudiDomains(async () => noArchives)).rejects.toThrow('No JUDI domain archives');

    const emptyArchive = loadJudiDomains(readJudi({ [JUDI_PAGE]: judi, [`${JUDI_PAGE}/DomainArchive1`]: '' }));

    await expect(emptyArchive).rejects.toThrow('No domains found in JUDI archive');
  });

  it('matches the most specific domain on DNS label boundaries', () => {
    const domains = new Set(['example.org', 'shop.example.org']);

    expect(matchDomain('//ORG.EXAMPLE.shop.www.:443', domains)).toBe('shop.example.org');
    expect(matchDomain('http://org.example.www.', domains)).toBe('example.org');
    expect(matchDomain('http://org.notexample.', domains)).toBeUndefined();
    expect(matchDomain('ftp://org.example.', domains)).toBeUndefined();
  });
});

describe('dump scan', () => {
  const domains = new Set(['example.org', 'old.example', 'shop.example.org']);
  const dump = (value: string) => Readable.from([gzipSync(value)]);
  const readDumps = (page: string) => {
    const tables = { page, externallinks: externalSql };
    return async (table: keyof typeof tables) => dump(tables[table]);
  };

  it('joins by page id, deduplicates matches, and keeps articles only', async () => {
    const result = await scanDumps(readDumps(pagesSql), domains);

    expect(result).toStrictEqual([
      { domain: 'example.org', articles: [{ id: 1, title: "טסט עם גרש ' (א)" }, { id: 2, title: 'עוד ערך' }] },
      { domain: 'old.example', articles: [{ id: 1, title: "טסט עם גרש ' (א)" }] },
      { domain: 'shop.example.org', articles: [{ id: 3, title: 'חנות' }] },
    ]);
  });

  it.each([
    ['missing insert', 'garbage', 'Missing or incomplete'],
    ['unfinished insert', externalSql.replace(/;$/, ','), 'Missing or incomplete'],
    ['invalid row', 'INSERT INTO `externallinks` VALUES (invalid);', 'Unexpected SQL row'],
    ['extra SQL', `${externalSql}extra`, 'Unexpected SQL after'],
  ])('rejects a dump with %s', async (_, sql, error) => {
    await expect(scanDumps(async () => dump(sql), domains)).rejects.toThrow(error);
  });

  it('rejects an interrupted gzip download', async () => {
    const compressed = gzipSync(externalSql).subarray(0, -4);

    await expect(scanDumps(async () => Readable.from([compressed]), domains)).rejects.toThrow('unexpected end of file');
  });

  it('drops domains found exclusively outside the article namespace', async () => {
    const result = await scanDumps(readDumps("INSERT INTO `page` VALUES (1,2,'User_page',0);"), domains);

    expect(result).toStrictEqual([]);
  });
});

describe('report Lambda', () => {
  const baseFetch = jest.fn<typeof fetch>();
  const reportPage = 'ויקיפדיה:בוט/קישורים חשודים';

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(globalThis, 'fetch').mockImplementation(baseFetch);
    const pages = readJudi({ [JUDI_PAGE]: judi, [`${JUDI_PAGE}/DomainArchive1`]: archive });
    articleContent.mockImplementation(async (title) => ({ content: await pages(title), revid: 1 }));
    baseFetch.mockImplementation(async (input) => {
      const content = String(input).endsWith('/hewiki-latest-page.sql.gz') ? pagesSql : externalSql;
      return new Response(Uint8Array.from(gzipSync(content)).buffer);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns the report without using the editing API in a dry run', async () => {
    const result = await main({ dryRun: true });

    expect(result).toMatchObject({ sourceDomains: 6, matchedDomains: 3, matchedArticles: 3 });
    expect(result.report).toContain('[[Special:Redirect/page/1|<nowiki>טסט עם גרש \' (א)</nowiki>]]');
    expect(result.report).toContain('<nowiki>example.org</nowiki>');
    expect(result.report).not.toContain('https://example.org');
    expect(getPage).not.toHaveBeenCalled();
  });

  it('reads JUDI and its archives via the English Wikipedia client', async () => {
    await main({ dryRun: true });

    expect(baseWikiApi).toHaveBeenCalledWith({
      baseUrl: 'https://en.wikipedia.org/w/api.php',
      assertBot: false,
    });
    expect(articleContent.mock.calls).toStrictEqual([[JUDI_PAGE], [`${JUDI_PAGE}/DomainArchive1`]]);
  });

  it('includes all domains and their matching articles', () => {
    const articles = Array.from({ length: 11 }, (_, id) => ({ id: id + 1, title: '<article>' }));
    const findings = Array.from({ length: 201 }, (_, index) => ({ domain: `example${index}.org`, articles }));
    const report = formatReport(findings, 231);

    expect(report).toContain('[[Special:Redirect/page/11|');
    expect(report).toContain('<nowiki>&lt;article></nowiki>');
    expect(report).toContain('example200.org');
  });

  it('creates the report page if missing on an empty Lambda event', async () => {
    getPage.mockResolvedValueOnce({ missing: '' });
    const { report } = await main({});

    expect(create).toHaveBeenCalledWith(reportPage, expect.any(String), report);
    expect(edit).not.toHaveBeenCalled();
  });

  it('updates the report at its base revision and skips identical output', async () => {
    const page = (content: string) => ({ revisions: [{ revid: 2, slots: { main: { '*': content } } }] });
    getPage.mockResolvedValueOnce(page('Previous output'));
    const { report } = await main();

    expect(edit).toHaveBeenCalledWith(reportPage, expect.any(String), report, 2);

    getPage.mockResolvedValueOnce(page(report));
    await main();

    expect(edit).toHaveBeenCalledTimes(1);
  });

  it('rejects overwriting the report without a readable revision', async () => {
    getPage.mockResolvedValueOnce({});

    await expect(main()).rejects.toThrow('Missing revision');
    expect(edit).not.toHaveBeenCalled();
  });

  it('fails on upstream errors without publishing partial data', async () => {
    articleContent.mockRejectedValueOnce(new Error('Wiki API unavailable'));

    await expect(main()).rejects.toThrow('Wiki API unavailable');
    expect(baseFetch).not.toHaveBeenCalled();

    baseFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));

    await expect(main()).rejects.toThrow('HTTP 503');

    baseFetch.mockResolvedValueOnce(new Response(null));

    await expect(main()).rejects.toThrow('Missing body for externallinks dump');
    expect(getPage).not.toHaveBeenCalled();
  });
});
