import {
  describe, expect, it, jest,
} from '@jest/globals';
import { JSDOM } from 'jsdom';
import {
  archiveReplayUrl, prepareArchiveEntries, archivedTextLength, inspectArchivedLink, replaceWithArchive, ArchiveDecision,
  filterArchivePagePlans,
} from '../scripts/oneTime/osimHistoriaArchiveCore';
import { createWaybackRequester } from '../scripts/oneTime/osimHistoriaRepairCore';

describe('osim historia archive repair', () => {
  const original = 'https://www.osimhistoria.com/osimhistoria/oh_ep_178';
  const archive = `https://web.archive.org/web/20260125083251/${original}`;
  const raw = archive.replace('/20260125083251/', '/20260125083251id_/');
  const audio = 'https://example.org/audio.mp3';
  const title = '<h1>פרק לדוגמה</h1>';
  const header = ['timestamp', 'original', 'statuscode', 'mimetype'];

  function response(body: string, status = 200, url = raw): Response {
    const result = new Response(body, { status });
    Object.defineProperty(result, 'url', { value: url });
    return result;
  }

  it.each([
    [original, archive, raw],
    [original.replace('www.', ''), archive, raw],
    [original, archive.replace('web.archive.org', 'bad.example'), undefined],
    [original, archive.replace('20260125083251', '2026'), undefined],
    [original, archive.replace('178', '179'), undefined],
    [original, `${archive}?other=1`, undefined],
    ['invalid', archive, undefined],
  ])('validates stored replay URLs for %s', (url, capture, expected) => {
    expect(archiveReplayUrl(url, capture)).toBe(expected);
  });

  it('resumes only previous unresolved links still present in the current inventory', () => {
    const second = original.replace('178', '179');
    const missing = original.replace('178', '180');
    const changed = original.replace('178', '181');
    const noLongerPresent = original.replace('178', '182');
    const live = original.replace('178', '183');
    const decision = { status: 'unresolved', reason: 'deferred', archive };
    const saved: ArchiveDecision = {
      status: 'archive', archive, target: archive, reason: 'verified',
    };
    const source = [
      { url: original, decision },
      { url: second, decision },
      { url: missing, decision: { status: 'unresolved', reason: 'missing' } },
      { url: changed, decision },
      { url: noLongerPresent, decision },
      { url: live, decision: { status: 'live', reason: 'fixed' } },
    ];
    const inventory = new Map(source.filter(({ url }) => url !== noLongerPresent).map(({ url }) => [url, new Set(['ערך'])]));
    const checkpoint = [
      { url: original, pages: ['ישן'], decision: saved },
      { url: changed, pages: ['ישן'], decision: { ...saved, archive: 'different' } },
    ];
    const entries = prepareArchiveEntries(source, inventory, checkpoint);

    expect(entries).toStrictEqual([
      { url: original, pages: ['ערך'], decision: saved },
      {
        url: second,
        pages: ['ערך'],
        decision: {
          status: 'unresolved', archive, reason: 'Awaiting archive inspection', retryable: true,
        },
      },
      {
        url: missing,
        pages: ['ערך'],
        decision: { status: 'unresolved', reason: 'No archive capture in the previous report' },
      },
      {
        url: changed,
        pages: ['ערך'],
        decision: {
          status: 'unresolved', archive, reason: 'Awaiting archive inspection', retryable: true,
        },
      },
    ]);
  });

  it('retains retryable checkpoints without reclassifying them as verified', () => {
    const decision: ArchiveDecision = {
      status: 'error', reason: '429', archive, retryable: true, rateLimited: true,
    };
    const entries = prepareArchiveEntries([
      { url: original, decision: { ...decision, status: 'unresolved' } },
    ], new Map([[original, new Set(['ערך'])]]), [{ url: original, pages: ['ישן'], decision }]);

    expect(entries).toStrictEqual([{ url: original, pages: ['ערך'], decision }]);
  });

  it.each([
    ['<main><p>קצר</p></main>', 0],
    [`<aside><p>${'מילה '.repeat(120)}</p></aside>`, 0],
    [`<main><p>${'123 '.repeat(20)}</p></main>`, 0],
    [`<div id="content"><p>${'מילה '.repeat(20)}</p><nav><p>${'מילה '.repeat(200)}</p></nav></div>`, 20],
    [`<main><ul><li><p>${'מילה '.repeat(15)}</p></li></ul></main>`, 15],
  ])('counts substantial archived text rather than navigation: %s', (html, expected) => {
    expect(archivedTextLength(new JSDOM(html).window.document)).toBe(expected);
  });

  it('accepts substantial text from a single stored replay without CDX requests', async () => {
    const transport = jest.fn<(url: string) => Promise<Response>>()
      .mockResolvedValue(response(`<article>${title}<p>${'מילה '.repeat(110)}</p></article>`));
    const result = await inspectArchivedLink(original, archive, transport);

    expect(result).toMatchObject({ status: 'archive', target: archive, archive });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith(raw);
  });

  it('inspects a non-episode archived page when it contains substantive text', async () => {
    const url = 'https://www.osimhistoria.com/team';
    const capture = archive.replace(original, url);
    const transport = jest.fn<(requestUrl: string) => Promise<Response>>()
      .mockResolvedValue(response(`<main><h1>הצוות</h1><p>${'מילה '.repeat(100)}</p></main>`, 200, raw.replace(original, url)));

    await expect(inspectArchivedLink(url, capture, transport)).resolves.toMatchObject({ status: 'archive' });
  });

  it('does not request an invalid stored replay', async () => {
    const transport = jest.fn<(url: string) => Promise<Response>>();

    await expect(inspectArchivedLink(original, 'invalid', transport)).resolves.toMatchObject({ status: 'unresolved' });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([403, 500, 503])('defers temporary HTTP %s for retry', async (status) => {
    const transport = jest.fn<(url: string) => Promise<Response>>().mockResolvedValue(response('', status));

    await expect(inspectArchivedLink(original, archive, transport)).resolves.toMatchObject({
      status: 'error', retryable: true,
    });
  });

  it.each([response('', 404), response('', 302), response('', 200, 'https://example.org/')])(
    'leaves missing or redirected replay for review: %p',
    async (page) => {
      const transport = jest.fn<(url: string) => Promise<Response>>().mockResolvedValue(page);

      await expect(inspectArchivedLink(original, archive, transport)).resolves.toMatchObject({ status: 'unresolved' });
    },
  );

  it.each(['<main>no heading</main>', '<h1>404</h1>', '<h1>Wayback Machine</h1>'])(
    'does not accept an error or missing title: %s',
    async (html) => {
      const transport = jest.fn<(url: string) => Promise<Response>>().mockResolvedValue(response(html));

      await expect(inspectArchivedLink(original, archive, transport)).resolves.toMatchObject({ status: 'unresolved' });
    },
  );

  it('pauses on 429 and preserves the rate-limit reason', async () => {
    const transport = jest.fn<(url: string) => Promise<Response>>()
      .mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }));

    await expect(inspectArchivedLink(original, archive, createWaybackRequester(transport))).resolves.toMatchObject({
      status: 'error', rateLimited: true, retryable: true, reason: expect.stringContaining('Retry-After: 60'),
    });
  });

  it('marks a timeout as retryable rather than rejecting the capture', async () => {
    const transport = jest.fn<(url: string) => Promise<Response>>().mockRejectedValue(new Error('timeout'));

    await expect(inspectArchivedLink(original, archive, transport)).resolves.toMatchObject({
      status: 'error', retryable: true, rateLimited: false,
    });
  });

  it('uses the CDX API for audio only when the archived text is insufficient', async () => {
    const transport = jest.fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(response(`<main>${title}<audio src="${audio}"></audio></main>`))
      .mockResolvedValueOnce(response(JSON.stringify([header, ['20260125083251', audio, '200', 'audio/mpeg']])));

    await expect(inspectArchivedLink(original, archive, transport)).resolves.toMatchObject({
      status: 'archive', reason: expect.stringContaining('playback not tested'),
    });
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport).toHaveBeenNthCalledWith(2, expect.stringContaining('/cdx/search/cdx?'));
  });

  it('marks an audio index error as retryable', async () => {
    const transport = jest.fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(response(`${title}<audio src="${audio}"></audio>`))
      .mockResolvedValueOnce(response('', 503));

    await expect(inspectArchivedLink(original, archive, transport)).resolves.toMatchObject({
      status: 'error', retryable: true,
    });
  });

  it.each([
    '<audio src=""></audio><audio src="http://["></audio><audio src="javascript:alert(1)"></audio>',
    '<audio src="https://user@example.org/a"></audio><audio src="https://:pass@example.org/a"></audio>',
  ])('skips invalid audio addresses without requesting them: %s', async (media) => {
    const transport = jest.fn<(url: string) => Promise<Response>>().mockResolvedValue(response(title + media));

    await expect(inspectArchivedLink(original, archive, transport)).resolves.toMatchObject({ status: 'unresolved' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('leaves short text with no indexed audio for manual review', async () => {
    const transport = jest.fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(response(`${title}<audio src="${audio}"></audio>`))
      .mockResolvedValueOnce(response(JSON.stringify([header])));

    await expect(inspectArchivedLink(original, archive, transport)).resolves.toMatchObject({
      status: 'unresolved', reason: expect.stringContaining('no indexed audio'),
    });
  });

  it('preserves the original URL in general link citations and sets archive parameters', () => {
    const content = `{{קישור כללי|כתובת=${original}|כותרת=כותרת|תאריך=2020}}`;
    const expected = `{{קישור כללי|כתובת=${original}|כותרת=כותרת|תאריך=2020|archive-url=${archive}|archive-date=2026-01-25|url-status=dead}}`;

    expect(replaceWithArchive(content, 'ערך', original, archive)).toBe(expected);
  });

  it('converts simple legacy templates without touching complex or unrelated templates', () => {
    const content = [
      '{{עושים היסטוריה}}',
      '{{עושים היסטוריה||oh_ep_178}}',
      '{{עושים היסטוריה|פרק|}}',
      '{{עושים היסטוריה|פרק|oh_ep_178|פודקאסט=לא}}',
      '{{עושים היסטוריה|פרק|oh_ep_179}}',
      '{{עושים היסטוריה|פרק|oh_ep_178}}',
    ].join(' ');
    const expected = content.replace('{{עושים היסטוריה|פרק|oh_ep_178}}', `{{קישור כללי|כתובת=${original}|כותרת=פרק|אתר=עושים היסטוריה|archive-url=${archive}|archive-date=2026-01-25|url-status=dead}}`);

    expect(replaceWithArchive(content, 'ערך', original, archive)).toBe(expected);
  });

  it('updates direct links without modifying protected regions or other citations', () => {
    const content = `{{קישור כללי}} {{קישור כללי|כתובת=https://example.org|כותרת=אחר}} [${original} כותרת] <!-- ${original} --> <nowiki>${original}</nowiki>`;

    expect(replaceWithArchive(content, 'ערך', original, archive)).toBe(content.replace(`[${original} כותרת]`, `[${archive} כותרת]`));
  });

  it.each([
    `{{קישור כללי|כתובת=${original}|כותרת=כותרת|archive-url=https://archive.example/}}`,
    `{{קישור כללי|פרמטר|כתובת=${original}|כותרת=כותרת}}`,
    `[${archive} ארכיון] [${original} כותרת]`,
  ])('preserves a reference with existing archive or uncertain parameters: %s', (content) => {
    expect(replaceWithArchive(content, 'ערך', original, archive)).toBe(content);
  });

  it('does not modify text with an invalid archive target', () => {
    expect(replaceWithArchive(original, 'ערך', original, 'invalid')).toBe(original);
  });

  it('rebuilds mixed page plans from the scanned revision with only archives of at least 500 words', () => {
    const shortUrl = original.replace('178', '179');
    const longUrl = original.replace('178', '180');
    const shortArchive = archive.replace(original, shortUrl);
    const longArchive = archive.replace(original, longUrl);
    const before = `[${original} ראשון] [${shortUrl} שני] [${longUrl} שלישי]`;
    const plan = {
      title: 'ערך',
      revid: 123,
      before,
      after: before.replace(original, archive).replace(shortUrl, shortArchive).replace(longUrl, longArchive),
    };
    const captures: [string, string, number, string[]][] = [
      [original, archive, 500, ['ערך']],
      [shortUrl, shortArchive, 499, ['ערך', 'ערך נוסף']],
      [longUrl, longArchive, 501, ['ערך']],
    ];
    const decisions = captures.map(([url, target, words, pages]) => ({
      url,
      pages,
      decision: {
        status: 'archive' as const,
        target,
        reason: `Useful archived text (${words} words); title: ${title}`,
      },
    }));

    expect(filterArchivePagePlans([plan, { ...plan, title: 'ערך נוסף' }], decisions)).toStrictEqual([
      { ...plan, after: before.replace(original, archive).replace(longUrl, longArchive) },
    ]);
  });

  it.each<ArchiveDecision>([
    { status: 'archive', target: archive, reason: 'CDX indexes an audio capture; playback not tested' },
    { status: 'archive', target: archive, reason: 'Title: Useful archived text (600 words); title: example' },
    { status: 'archive', reason: 'Useful archived text (600 words); title: example' },
    { status: 'unresolved', target: archive, reason: 'Useful archived text (600 words); title: example' },
  ])('drops an edit without an approved archive and a recorded word count: %p', (decision) => {
    const plan = {
      title: 'ערך', revid: 123, before: original, after: archive,
    };

    expect(filterArchivePagePlans([plan], [{ url: original, pages: [plan.title], decision }])).toStrictEqual([]);
  });
});
