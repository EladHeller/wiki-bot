import {
  describe, expect, it, jest,
} from '@jest/globals';
import { JSDOM } from 'jsdom';
import {
  episodeNumber, matchEpisode, replaceDirectUrl, sitePath, normalizeTitle, transcriptLength,
  isArchiveUrl, hasWaybackLink, REPAIR_REQUEST_HEADERS, waybackIndexUrl, selectWaybackCapture,
  createWaybackRequester, WaybackRateLimitError, shouldInspectArchive, citationTitles, readableTarget,
} from '../scripts/oneTime/osimHistoriaRepairCore';

describe('repair Osim Historia links', () => {
  const old = 'https://www.osimhistoria.com/osimhistoria/oh_ep_230';
  const target = 'https://osimhistoria.com/podcast/עושים-היסטוריה-230/';

  it.each(['GET', 'HEAD'])('constructs a valid HTTP %s request with the repair headers', (method) => {
    const request = new Request(old, { method, headers: REPAIR_REQUEST_HEADERS });

    expect(request.headers.get('user-agent')).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
    );
    expect(request.headers.get('cookie')).toBeNull();
  });

  it.each([
    [old, 'osimhistoria/oh_ep_230'],
    ['https://osimhistoria.com/podcast/%D7%A4%D7%A8%D7%A7/', 'podcast/פרק'],
  ])('decodes the official site path: %s', (url, expected) => {
    expect(sitePath(url)).toBe(expected);
  });

  it.each([
    'https://osimhistoria.com.evil.example/podcast/episode',
    'ftp://osimhistoria.com/episode',
    'https://user@osimhistoria.com/episode',
    'https://:password@osimhistoria.com/episode',
    'https://osimhistoria.com:8443/episode',
    'not a URL',
    'https://osimhistoria.com/%ZZ',
  ])('rejects invalid or unofficial address: %s', (url) => {
    expect(sitePath(url)).toBeUndefined();
  });

  describe('wayback rate limits and content inspection', () => {
    const cdx = 'https://web.archive.org/cdx/search/cdx';
    const replay = 'https://web.archive.org/web/20240229000000id_/https://osimhistoria.com/old';

    it.each([new Headers(), new Headers({ 'Retry-After': '120' })])('stops archive traffic on 429: %p', async (headers) => {
      const transport = jest.fn<(url: string) => Promise<Response>>()
        .mockResolvedValueOnce(new Response(null, { status: 200 }))
        .mockResolvedValueOnce(new Response(null, { status: 429, headers }));
      const requestWayback = createWaybackRequester(transport);

      await expect(requestWayback(cdx)).resolves.toHaveProperty('status', 200);
      await expect(requestWayback(replay)).rejects.toThrow(WaybackRateLimitError);
      await expect(requestWayback(cdx)).rejects.toThrow('archive requests deferred for the rest of this run');
      expect(transport).toHaveBeenCalledTimes(2);
    });

    it('includes the service Retry-After in the deferral reason', async () => {
      const transport = jest.fn<(url: string) => Promise<Response>>()
        .mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }));

      await expect(createWaybackRequester(transport)(cdx)).rejects.toThrow('Retry-After: 60');
    });

    it('does not suppress unrelated HTTP statuses', async () => {
      const transport = jest.fn<(url: string) => Promise<Response>>()
        .mockResolvedValue(new Response(null, { status: 404 }));
      const requestWayback = createWaybackRequester(transport);

      await expect(requestWayback(cdx)).resolves.toHaveProperty('status', 404);
      await expect(requestWayback(cdx)).resolves.toHaveProperty('status', 404);
      expect(transport).toHaveBeenCalledTimes(2);
    });

    it.each([
      [old, false, false],
      [old, true, true],
      ['https://www.osimhistoria.com/team', true, false],
      ['https://example.org/episode', true, false],
    ] as const)('only inspects episode paths on explicit opt-in: %s, %s', (url, enabled, expected) => {
      expect(shouldInspectArchive(url, enabled)).toBe(expected);
    });
  });

  describe('wayback CDX index', () => {
    const header = ['timestamp', 'original', 'statuscode', 'mimetype'];
    const audio = 'https://example.org/episode.mp3';

    it.each([
      ['html', 'mimetype:text/html'],
      ['audio', 'mimetype:audio/.*'],
    ] as const)('queries exact %s captures with HTTP 200', (kind, filter) => {
      const lookup = new URL(waybackIndexUrl(old, kind));

      expect(lookup.hostname).toBe('web.archive.org');
      expect(lookup.pathname).toBe('/cdx/search/cdx');
      expect(lookup.searchParams.get('url')).toBe(old);
      expect(lookup.searchParams.get('matchType')).toBe('exact');
      expect(lookup.searchParams.getAll('filter')).toStrictEqual(['statuscode:200', filter]);
    });

    it('selects the newest successful capture including a canonical site alias', () => {
      const alias = old.replace('www.', '');
      const captures = [
        header,
        ['20231201000000', old, '200', 'text/html'],
        ['20240229000000', alias, '200', 'text/html'],
        ['20240301000000', old, '404', 'text/html'],
        ['20240302000000', old, '200', 'audio/mpeg'],
        ['20240303000000', old, '200', 'application/pdf'],
        ['20240304000000', old.replace('230', '231'), '200', 'text/html'],
        ['20240305000000', `${old}?other=1`, '200', 'text/html'],
        ['invalid', old, '200', 'text/html'],
      ];

      expect(selectWaybackCapture(captures, old, 'html')).toStrictEqual({
        timestamp: '20240229000000', original: alias,
      });
    });

    it('checks audio MIME and the exact source URL without requesting the media', () => {
      const captures = [
        header,
        ['20240101000000', audio, '200', 'audio/mpeg'],
        ['20240201000000', audio, '200', 'text/html'],
        ['20240301000000', `${audio}?other=1`, '200', 'audio/mpeg'],
      ];

      expect(selectWaybackCapture(captures, audio, 'audio')).toStrictEqual({
        timestamp: '20240101000000', original: audio,
      });
    });

    it('does not accept generic URL aliases for an unknown site', () => {
      expect(selectWaybackCapture([header, ['20240101000000', old, '200', 'text/html']], audio, 'html'))
        .toBeUndefined();
    });

    it.each([{ rows: [] }, { rows: [header] }])('returns no capture for an empty index: %p', ({ rows }) => {
      expect(selectWaybackCapture(rows, old, 'html')).toBeUndefined();
    });

    it('rejects malformed API responses rather than reporting a missing capture', () => {
      expect(() => selectWaybackCapture(null as unknown as string[][], old, 'html'))
        .toThrow('Unexpected CDX response');
      expect(() => selectWaybackCapture([['wrong']], old, 'html'))
        .toThrow('Unexpected CDX response fields');
    });
  });

  describe('archive URL validation', () => {
    it.each([
      'https://archive.org/wayback/available',
      'http://web.archive.org/web/20240229113029/https://osimhistoria.com/old',
    ])('recognizes official archive host: %s', (url) => {
      expect(isArchiveUrl(url)).toBe(true);
    });

    it.each([
      'https://evil.example/archive.org',
      'https://archive.org.evil.example/',
      'https://evil.example/?url=https://web.archive.org/',
      'https://web.archive.org@evil.example/',
      'https://user@web.archive.org/',
      'https://:password@web.archive.org/',
      'https://web.archive.org:8443/',
      'ftp://web.archive.org/',
      'invalid URL',
    ])('rejects misleading or invalid archive URLs: %s', (url) => {
      expect(isArchiveUrl(url)).toBe(false);
    });

    it.each([
      '[https://web.archive.org/web/20240229113029/https://osimhistoria.com/old archive]',
      '{{קישור כללי|ארכיון=https://web.archive.org/web/20240229113029/https://osimhistoria.com/old}}',
    ])('detects actual Wayback links in citations: %s', (content) => {
      expect(hasWaybackLink(content)).toBe(true);
    });

    it.each([
      'no URL',
      'https://evil.example/web.archive.org/',
      'https://web.archive.org.evil.example/',
      'https://evil.example/?target=https://web.archive.org/',
      'https://archive.org/wayback/available',
    ])('does not detect an archive link from bare text or a different host: %s', (content) => {
      expect(hasWaybackLink(content)).toBe(false);
    });
  });

  it.each([
    [`[https://web.archive.org/web/20240229113029/${old} archive]`, old, true],
    [`[https://web.archive.org/web/20240229113029/${old.replace('www.', '')}/ archive]`, old, true],
    [`[https://web.archive.org/web/20240229113029/${old}1 archive]`, old, false],
    [`[https://web.archive.org/web/20240229113029/${old}?other=1 archive]`, old, false],
    ['https://web.archive.org/', old, false],
    [`https://web.archive.org/web/20240229113029/${old}`, 'invalid URL', false],
  ] as const)('checks whether an archive refers to the same URL: %s', (content, original, expected) => {
    expect(hasWaybackLink(content, original)).toBe(expected);
  });

  it('extracts exact citation titles from general link templates', () => {
    const content = [
      `{{קישור כללי|כתובת=${old}|כותרת=שם הפרק}}`,
      `{{קישור כללי|כתובת=${old}1|כותרת=פרק אחר}}`,
      `{{קישור כללי|כתובת=${old}}}`,
      '{{קישור כללי}}',
    ].join(' ');

    expect(citationTitles(content, old, 'ערך')).toStrictEqual(['שם הפרק']);
  });

  it('decodes Hebrew path characters without changing reserved escapes or the query', () => {
    expect(readableTarget('https://osimhistoria.com/podcast/%d7%90%2F%D7%91/?q=%D7%90'))
      .toBe('https://osimhistoria.com/podcast/א%2Fב/?q=%D7%90');
    expect(readableTarget(target)).toBe(target);
  });

  it.each([
    'oh_ep_230',
    '230: שם הפרק',
    '[עושים היסטוריה] 230: האיומה מכל המחלות',
  ])('recognizes episode 230: %s', (value) => {
    expect(episodeNumber(value)).toBe(230);
  });

  it('does not infer an episode number from an unnumbered title', () => {
    expect(episodeNumber('טיסה היסטורית')).toBeUndefined();
  });

  it('matches explicit episode numbers, not arbitrary digits in titles', () => {
    expect(matchEpisode('osimhistoria/oh_ep_230', [], [
      { url: target, title: '[עושים היסטוריה] 230: שם הפרק' },
      { url: 'https://osimhistoria.com/podcast/flight/', title: '230 – טיסה היסטורית' },
    ])).toStrictEqual([{ url: target, title: '[עושים היסטוריה] 230: שם הפרק' }]);
  });

  it('does not use episode numbers across series and reports ambiguity', () => {
    expect(matchEpisode('theanswer/ep230', [], [{ url: target, title: '[עושים היסטוריה] 230: שם הפרק' }])).toStrictEqual([]);
    expect(matchEpisode('osimhistoria/oh_ep_230', [], [
      { url: target, title: '[עושים היסטוריה] 230: שם הפרק' },
      { url: 'https://osimhistoria.com/podcast/other/', title: 'פרק 230 – פרק אחר' },
    ])).toHaveLength(2);
  });

  describe('legacy slug and title matching', () => {
    const episode = { url: 'https://osimhistoria.com/podcast/230-episode/', title: '230: סיפור היסטורי ארוך' };
    const byTitle = { url: 'https://osimhistoria.com/podcast/different/', title: '[תוכנית] סיפור היסטורי ארוך' };
    const bySlug = { url: 'https://osimhistoria.com/podcast/legacy/', title: 'שם כלשהו' };
    const irrelevant = { url: 'https://osimhistoria.com/show/osimhistoria/', title: episode.title };
    const invalid = { url: 'invalid', title: episode.title };

    it('normalizes title and broadcast annotations', () => {
      expect(normalizeTitle('[עושים היסטוריה] 230: סיפור היסטורי ארוך [שידור חוזר]')).toBe('סיפורהיסטוריארוך');
    });

    it('deduplicates verified episode number matches', () => {
      expect(matchEpisode('osimhistoria/oh_ep_230', [], [episode, episode, irrelevant, invalid]))
        .toStrictEqual([episode]);
    });

    it('rejects conflicting explicit episode numbers even when titles match', () => {
      expect(matchEpisode('osimhistoria/oh_ep_231', [episode.title], [episode])).toStrictEqual([]);
    });

    it('matches legacy slug without relying on the case', () => {
      expect(matchEpisode('theanswer/LEGACY', [], [bySlug, invalid])).toStrictEqual([bySlug]);
    });

    it('matches full normalized title and ignores very short titles', () => {
      expect(matchEpisode('theanswer/other', ['סיפור היסטורי ארוך', 'קצר'], [byTitle])).toStrictEqual([byTitle]);
    });

    it('does not infer an episode match from missing titles', () => {
      expect(matchEpisode('osimhistoria/unknown', [], [byTitle])).toStrictEqual([]);
    });
  });

  it('counts substantive text once, excludes page furniture and ignores short summaries', () => {
    const paragraph = 'מילה '.repeat(30).trim();
    const html = `<main><article><p>${paragraph}</p><p>תקציר קצר</p><aside><p>${paragraph}</p></aside></article></main>`;

    expect(transcriptLength(new JSDOM(html).window.document)).toBe(30);
    expect(transcriptLength(new JSDOM('<article><p>תקציר קצר</p></article>').window.document)).toBe(0);
    expect(transcriptLength(new JSDOM('<p>מחוץ לתוכן</p>').window.document)).toBe(0);
  });

  it('replaces an ordinary citation and leaves unmatched text intact', () => {
    expect(replaceDirectUrl(`[${old} כותרת]`, old, target)).toBe(`[${target} כותרת]`);
    expect(replaceDirectUrl('no link', old, target)).toBe('no link');
  });

  it('never rewrites longer URLs, existing archive URLs or literal wiki text', () => {
    const source = `[${old} כותרת] {{קישור כללי|כתובת=${old}}} [${old}0 אחר] https://web.archive.org/web/20240229113029/${old} <!-- ${old} --> <nowiki>${old}</nowiki>`;

    expect(replaceDirectUrl(source, old, target)).toBe(
      `[${target} כותרת] {{קישור כללי|כתובת=${target}}} [${old}0 אחר] https://web.archive.org/web/20240229113029/${old} <!-- ${old} --> <nowiki>${old}</nowiki>`,
    );
  });
});
