import {
  beforeEach, describe, expect, it, jest,
} from '@jest/globals';

const api = {
  articleContent: jest.fn<() => Promise<{ content: string; revid: number }>>(),
  edit: jest.fn(),
  purge: jest.fn(),
};
const getCasualties = jest.fn<() => Promise<Record<string, number>>>();
const getWarData = jest.fn();
const logError = jest.fn();

jest.unstable_mockModule('../wiki/WikiApi', () => ({ default: () => api }));
jest.unstable_mockModule('../decorators/botLoggerDecorator', () => ({ default: jest.fn((fn) => fn) }));
jest.unstable_mockModule('../utilities', () => ({ getLocalDate: () => '2 בינואר 2026' }));
jest.unstable_mockModule('../ironSwords/idfSiteScraper', () => ({ default: getCasualties }));
jest.unstable_mockModule('../ironSwords/inssSiteScraper', () => ({ default: getWarData }));
jest.unstable_mockModule('../utilities/logger', () => ({ logger: { logError } }));

const { default: ironSwordsBot } = await import('../ironSwords');

describe('iron Swords bot', () => {
  const template = 'תבנית:אבדות במלחמת חרבות ברזל';
  const content = [
    '|חיילים=1',
    '|מקור חיילים=1 בינואר 2026',
    '| חיילים בעזה=1',
    '|חיילים פצועים=4',
    '|הרוגים ישראלים=2',
    '|מקור הרוגים ישראלים=1 בינואר 2026',
  ].join('\n');

  beforeEach(() => {
    jest.clearAllMocks();
    api.articleContent.mockResolvedValue({ content, revid: 1 });
  });

  it('updates IDF data and leaves INSS values and dates unchanged', async () => {
    getCasualties.mockResolvedValue({
      soldiersKilled: 3,
      soldiersKilledManeuver: 5,
      soldiersWounded: 0,
      soldiersWoundedManeuver: 6,
    });

    await ironSwordsBot();

    expect(getWarData).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
    expect(api.edit).toHaveBeenCalledWith(
      `${template}/נתונים`,
      'בוט: עדכון נתוני אבדות',
      content
        .replace('|חיילים=1', '|חיילים=3')
        .replace('|מקור חיילים=1', '|מקור חיילים=2')
        .replace('| חיילים בעזה=1', '|חיילים בעזה=5'),
      1,
    );
    expect(api.purge).toHaveBeenCalledWith([template]);
  });

  it('does not edit or purge when IDF data has not changed', async () => {
    getCasualties.mockResolvedValue({ soldiersKilled: 1 });

    await ironSwordsBot();

    expect(getWarData).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
    expect(api.edit).not.toHaveBeenCalled();
    expect(api.purge).not.toHaveBeenCalled();
  });

  it('logs an error without editing when the template is empty', async () => {
    getCasualties.mockResolvedValue({ soldiersKilled: 3 });
    api.articleContent.mockResolvedValue({ content: '', revid: 1 });

    await ironSwordsBot();

    expect(logError).toHaveBeenCalledWith(new Error('Failed to get template content'));
    expect(api.edit).not.toHaveBeenCalled();
    expect(api.purge).not.toHaveBeenCalled();
  });

  it('logs an error without editing when an active field has an invalid source date', async () => {
    getCasualties.mockResolvedValue({ soldiersKilled: 3 });
    api.articleContent.mockResolvedValue({
      content: content.replace('1 בינואר 2026', 'invalid date'),
      revid: 1,
    });

    await ironSwordsBot();

    expect(logError).toHaveBeenCalledWith(new Error('Failed to update date'));
    expect(api.edit).not.toHaveBeenCalled();
    expect(api.purge).not.toHaveBeenCalled();
  });

  it('logs a scraper failure without editing', async () => {
    const error = new Error('IDF scraper unavailable');
    getCasualties.mockRejectedValue(error);

    await ironSwordsBot();

    expect(logError).toHaveBeenCalledWith(error);
    expect(api.articleContent).not.toHaveBeenCalled();
    expect(api.edit).not.toHaveBeenCalled();
    expect(api.purge).not.toHaveBeenCalled();
  });
});
