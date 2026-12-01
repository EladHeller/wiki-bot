import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import WikiApiMock from '../../testConfig/mocks/wikiApi.mock';

jest.unstable_mockModule('../wiki/WikiApi', () => ({ default: jest.fn() }));
jest.unstable_mockModule('../wiki/WikidataSparql', () => ({ personWithBirthdayInDay: jest.fn() }));
jest.unstable_mockModule('../decorators/botLoggerDecorator', () => ({ default: jest.fn((fn) => fn) }));

const { default: WikiApi } = await import('../wiki/WikiApi');
const { personWithBirthdayInDay } = await import('../wiki/WikidataSparql');
const { logger } = await import('../utilities/logger');
const { default: purgeBot } = await import('../purge');

describe('birthday cache purge', () => {
  const api = WikiApiMock();
  const lookupBirthdays = jest.mocked(personWithBirthdayInDay);
  const date = new Date(2026, 11, 1, 12);

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(date);
    jest.mocked(WikiApi).mockReturnValue(api);
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('purges the daily article results before looking up Wikidata and skips duplicates', async () => {
    api.articleContent.mockResolvedValue({
      content: [
        '==נולדו==',
        '* [[1948]] – [[אדם מקומי|אדם]]',
        '* [[1948]] – [[אדם מקומי]]',
        '* [[1940]] – [[אדם שנפטר]]',
        '* [[תאריך לא תקין]]',
        '==נפטרו==',
        '* [[1990]] – [[אדם אחר]]',
      ].join('\n'),
      revid: 1,
    });
    lookupBirthdays.mockResolvedValue(
      ['אדם מקומי', 'אדם נוסף', 'אדם נוסף'].map((title) => ({
        hebrewArticle: `https://he.wikipedia.org/wiki/${encodeURIComponent(title.replace(' ', '_'))}`,
      })),
    );

    await purgeBot();

    expect(api.articleContent).toHaveBeenCalledWith('1 בדצמבר');
    expect(lookupBirthdays).toHaveBeenCalledWith(1, 12);
    expect(api.purge.mock.calls).toStrictEqual([[['אדם מקומי']], [['אדם נוסף']]]);
    expect(api.purge.mock.invocationCallOrder[0]).toBeLessThan(lookupBirthdays.mock.invocationCallOrder[0]);
  });

  it('reports partial completion when Wikidata fails', async () => {
    api.articleContent.mockResolvedValue({
      content: '== נולדו ==\n* [[1948]] – [[אדם מקומי]]\n== נפטרו ==',
      revid: 1,
    });
    lookupBirthdays.mockRejectedValue(new Error('Wikidata timeout'));
    const warn = jest.spyOn(logger, 'logWarning').mockImplementation(() => {});

    await purgeBot();

    expect(api.purge.mock.calls).toStrictEqual([[['אדם מקומי']]]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Wikidata timeout'));
  });

  it('purges Wikidata results in batches when the daily article has no content', async () => {
    api.articleContent.mockResolvedValue({ content: '', revid: 0 });
    const titles = Array.from({ length: 501 }, (_, index) => `אדם-${index}`);
    lookupBirthdays.mockResolvedValue(titles.map((title) => ({
      hebrewArticle: `https://he.wikipedia.org/wiki/${title}`,
    })));

    await purgeBot();

    expect(api.purge.mock.calls).toStrictEqual([[titles.slice(0, 500)], [titles.slice(500)]]);
  });
});
