import {
  describe, expect, it, jest,
} from '@jest/globals';
import {
  lineDiff,
  runArchivePrefixConfigPageUpdate,
  updateArchivePrefixConfigPage,
  validateArchivePrefixTransform,
} from '../maintenance/closedDiscussionsArchiveBot/archivePrefixConfigPageUpdate';
import { parseArchiveConfiguration } from '../maintenance/closedDiscussionsArchiveBot/ClosedDiscussionsArchiveBotModel';

const page = [
  'בוט ארכוב דיונים מופעל מדי יום.',
  '',
  '== הגדרת דף לארכוב ==',
  '{| class="wikitable"',
  '! עמודה !! הסבר',
  '|-',
  '| קישור לדף || קישור לדף הדיונים שהבוט יטפל בו.',
  '|-',
  '| הוספת תבנית מצב לדיונים חדשים || הערך <code>כן</code> מפעיל הוספה אוטומטית של תבנית מצב לדיונים שאין בהם תבנית כזו. האפשרות חלה גם על דיונים שכבר קיימים בדף.',
  '|-',
  '| עדכון מצב ל„בדיון” || הערך <code>כן</code> מפעיל שינוי אוטומטי של מצב „חדש” ל„בדיון” כאשר מזוהים בדיון לפחות שני משתמשים שונים.',
  '|}',
  '',
  'בשתי העמודות האחרונות, תא ריק או כל ערך שאינו <code>כן</code> משאיר את האפשרות כבויה. עדכון תבניות המצב מתבצע גם כשאין דיונים שהגיע זמנם להתארכב.',
  '',
  '== בחירת הארכיון מתוך דף הניווט ==',
  'הבוט בוחר את הקישור האחרון בתיבה שמפנה לדף קיים שהוא דף משנה של דף הדיונים.',
  '',
  'אם נדרשים ארכיונים נפרדים למצבים שונים, יש להפנות כל קבוצת מצבים לדף ניווט מתאים. שתי שורות המפנות לאותה תיבה יבחרו באותו ארכיון.',
  '',
  '{| class="wikitable" id="archive-config"',
  '|+ דפים עם {{תב|דיווח מצב}} לארכוב אוטומטי',
  '! קישור לדף !! מצבים לארכוב !! ימים מסיום הדיון !! סוג ארכיונים !! מיקום ניווט ארכיונים (חובה בתבנית ארכיון) !! התנהגות ארכוב עם יעד !! הוספת תבנית מצב לדיונים חדשים !! עדכון מצב ל״בדיון״ ',
  '|-',
  '| [[ויקיפדיה:מפעיל נולד]] || בוצע, טופל, לא טופל, לא בוצע|| 7 || רבעון || || || כן || כן ',
  '|-',
  '| [[ויקיפדיה:סדנה לגרפיקה]] || טופל, בוצע || 9999 || תבנית ארכיון || [[ויקיפדיה:סדנה לגרפיקה/ארכיונים]] || תבנית הועבר || כן ||',
  '|-',
  '| [[ויקיפדיה:סדנה לגרפיקה]] || לא טופל, לא בוצע || 9999 || תבנית ארכיון || [[ויקיפדיה:סדנה לגרפיקה/ארכיונים]] || תבנית הועבר || כן ||',
  '|-',
  '| [[ויקיפדיה:בקשות מגמדים]] || בוצע, טופל, לא בוצע, לא יבוצע || 7 || תבנית ארכיון || [[ויקיפדיה:בקשות מגמדים]] || || ||',
  '|}',
].join('\n');

describe('archive prefix config page update', () => {
  it('appends the prefix column to the config table', () => {
    const { content } = updateArchivePrefixConfigPage(page);

    expect(content).toContain('!! עדכון מצב ל״בדיון״ !! תחילית ארכיון');
    expect(content).toContain('| [[ויקיפדיה:מפעיל נולד]] || בוצע, טופל, לא טופל, לא בוצע|| 7 || רבעון || || || כן || כן ||');
    expect(content).toContain('טופל, בוצע || 9999 || תבנית ארכיון || [[ויקיפדיה:סדנה לגרפיקה/ארכיונים]] || תבנית הועבר || כן || || ארכיון');
    expect(content).toContain('לא טופל, לא בוצע || 9999 || תבנית ארכיון || [[ויקיפדיה:סדנה לגרפיקה/ארכיונים]] || תבנית הועבר || כן || || ארכיון בקשות שלא טופלו');
    expect(content).toContain('| [[ויקיפדיה:בקשות מגמדים]] || בוצע, טופל, לא בוצע, לא יבוצע || 7 || תבנית ארכיון || [[ויקיפדיה:בקשות מגמדים]] || || || ||');
  });

  it('updates the documentation', () => {
    const { content } = updateArchivePrefixConfigPage(page);

    expect(content).toContain('| תחילית ארכיון || עמודה אופציונלית.');
    expect(content).toContain('„ארכיון בקשות שלא טופלו 2”');
    expect(content).toContain('בעמודות „הוספת תבנית מצב לדיונים חדשים” ו„עדכון מצב לבדיון”, תא ריק');
    expect(content).toContain('אפשר לציין „תחילית ארכיון” שונה בכל שורה');
    expect(content).toContain('שתי שורות המפנות לאותה תיבה בלי תחילית ארכיון יבחרו באותו ארכיון.');
  });

  it('keeps every other parsed field unchanged', () => {
    const { content, changed } = updateArchivePrefixConfigPage(page);

    expect(changed).toBe(true);
    expect(content).not.toContain('בשתי העמודות האחרונות');

    expect(parseArchiveConfiguration(content).map(({ archivePrefix }) => archivePrefix))
      .toStrictEqual([null, 'ארכיון', 'ארכיון בקשות שלא טופלו', null]);
    expect(parseArchiveConfiguration(content).map(({ daysAfterLastActivity }) => daysAfterLastActivity))
      .toStrictEqual([7, 9999, 9999, 7]);
  });

  it('is idempotent', () => {
    const once = updateArchivePrefixConfigPage(page);

    expect(updateArchivePrefixConfigPage(once.content)).toStrictEqual({ content: once.content, changed: false });
  });

  it('aborts on unexpected workshop rows', () => {
    expect(() => updateArchivePrefixConfigPage(page.replace('טופל, בוצע || 9999', 'חדש || 9999')))
      .toThrow('Unexpected workshop statuses: חדש');
    expect(() => updateArchivePrefixConfigPage(page.replace('טופל, בוצע', 'לא טופל, לא בוצע')))
      .toThrow('Expected exactly one handled and one unhandled workshop row');
    expect(() => updateArchivePrefixConfigPage(page.split('\n')
      .filter((line) => !line.includes('לא טופל, לא בוצע || 9999')).join('\n')))
      .toThrow('Expected exactly one handled and one unhandled workshop row');
    expect(() => updateArchivePrefixConfigPage(page.replace('בוצע || 9999', 'בוצע || 14')))
      .toThrow('Workshop rows must still have 9999 days');
  });

  it('aborts on unexpected table shape', () => {
    expect(() => updateArchivePrefixConfigPage(page.replace(
      '{| class="wikitable" id="archive-config"',
      'x{| class="wikitable" id="archive-config"',
    ))).toThrow('Archive configuration table not found exactly once');
    expect(() => updateArchivePrefixConfigPage(`${page}\n{| id="archive-config"\n|}`))
      .toThrow('Archive configuration table not found exactly once');
    expect(() => updateArchivePrefixConfigPage(page.replace(
      '| [[ויקיפדיה:בקשות מגמדים]] || בוצע, טופל, לא בוצע, לא יבוצע || 7 || תבנית ארכיון || [[ויקיפדיה:בקשות מגמדים]] || || ||\n|}',
      '| [[ויקיפדיה:בקשות מגמדים]] || בוצע, טופל, לא בוצע, לא יבוצע || 7 || תבנית ארכיון || [[ויקיפדיה:בקשות מגמדים]] || || || |}',
    ))).toThrow('Archive configuration table not found exactly once');
    expect(() => updateArchivePrefixConfigPage(page.replace(
      '! קישור לדף !! מצבים לארכוב',
      '! קישור לדף !! מצבים לארכוב\n! עוד כותרת',
    ))).toThrow('Unexpected archive configuration table shape');
    expect(() => updateArchivePrefixConfigPage(page.replace(
      '| [[ויקיפדיה:בקשות מגמדים]]',
      '| [[ויקיפדיה:חממה]] || בוצע\n|-\n| [[ויקיפדיה:בקשות מגמדים]]',
    ))).toThrow('Unexpected archive configuration table shape');
  });

  it('aborts on unexpected table cells', () => {
    expect(() => updateArchivePrefixConfigPage(page.replace(' !! עדכון מצב ל״בדיון״ ', '')))
      .toThrow('Unexpected archive configuration header cell count: 7');
    expect(() => updateArchivePrefixConfigPage(page.replace(
      '| [[ויקיפדיה:מפעיל נולד]] || בוצע, טופל, לא טופל, לא בוצע|| 7 || רבעון || || || כן || כן ',
      '| [[ויקיפדיה:מפעיל נולד]] || בוצע, טופל, לא טופל, לא בוצע|| 7 || רבעון || || || כן',
    ))).toThrow('Unexpected cell count in archive configuration row 1: 7');
  });

  it('aborts on pre-existing different prefix column or values', () => {
    const once = updateArchivePrefixConfigPage(page).content;

    expect(() => updateArchivePrefixConfigPage(once.replace('!! תחילית ארכיון', '!! תחילית אחרת')))
      .toThrow('Unexpected ninth archive configuration header: תחילית אחרת');
    expect(() => updateArchivePrefixConfigPage(once.replace('|| כן || || ארכיון\n', '|| כן || || אחר\n')))
      .toThrow('Unexpected existing archive prefix in row 2: "אחר", expected "ארכיון"');
    expect(() => updateArchivePrefixConfigPage(once.replace('|| כן || כן ||\n', '|| כן || כן || ארכיון\n')))
      .toThrow('Unexpected existing archive prefix in row 1: "ארכיון", expected ""');
  });

  it('aborts on missing or ambiguous documentation anchors', () => {
    expect(() => updateArchivePrefixConfigPage(page.replace(
      'אם נדרשים ארכיונים נפרדים למצבים שונים, יש להפנות כל קבוצת מצבים לדף ניווט מתאים. שתי שורות המפנות לאותה תיבה יבחרו באותו ארכיון.',
      'טקסט אחר.',
    ))).toThrow('Unexpected documentation anchor for navigation archive selection paragraph: old=0, new=0');

    const yesSentence = 'בשתי העמודות האחרונות, תא ריק או כל ערך שאינו <code>כן</code> משאיר את האפשרות כבויה.';

    expect(() => updateArchivePrefixConfigPage(page.replace(yesSentence, `${yesSentence}\n${yesSentence}`)))
      .toThrow('Unexpected documentation anchor for yes columns sentence: old=2, new=0');

    const once = updateArchivePrefixConfigPage(page).content;

    expect(() => updateArchivePrefixConfigPage(`${once}\n${yesSentence}`))
      .toThrow('Unexpected documentation anchor for yes columns sentence: old=1, new=1');
    expect(() => updateArchivePrefixConfigPage(page.replace(
      '| קישור לדף || קישור לדף הדיונים שהבוט יטפל בו.',
      '| תחילית ארכיון || הסבר אחר.\n|-\n| קישור לדף || קישור לדף הדיונים שהבוט יטפל בו.',
    ))).toThrow('Unexpected existing archive prefix documentation row');
  });

  it('validates the transform against the bot parser', () => {
    const prefixes = [null, 'ארכיון', 'ארכיון בקשות שלא טופלו', null];
    const once = updateArchivePrefixConfigPage(page).content;

    expect(() => validateArchivePrefixTransform(page, once, prefixes)).not.toThrow();
    expect(() => validateArchivePrefixTransform(once, once, prefixes)).not.toThrow();
    expect(() => validateArchivePrefixTransform(page, page, prefixes))
      .toThrow('does not validate');
    expect(() => validateArchivePrefixTransform(page, once.replace('9999', '14'), prefixes))
      .toThrow('does not validate');
    expect(() => validateArchivePrefixTransform(
      once.replace('|| ארכיון בקשות שלא טופלו', '|| אחר'),
      once,
      prefixes,
    )).toThrow('does not validate');
  });

  it('rejects a transform with fewer rows', () => {
    const prefixes = [null, 'ארכיון', 'ארכיון בקשות שלא טופלו', null];
    const once = updateArchivePrefixConfigPage(page).content;
    const fewerRows = once.split('\n').filter((line) => !line.includes('בקשות מגמדים')).join('\n');

    expect(() => validateArchivePrefixTransform(page, fewerRows, prefixes)).toThrow('does not validate');
  });

  it('builds a line diff', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc\nd')).toBe('- b\n+ x\n+ d');
    expect(lineDiff('a\nb', 'a')).toBe('- b');
    expect(lineDiff('a', 'a')).toBe('');
  });
});

describe('archive prefix config page update runner', () => {
  function api(content: string, editResult: any = { edit: { result: 'Success' } }) {
    return {
      articleContent: jest.fn(async () => ({ content, revid: 42 })),
      edit: jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue(editResult),
    };
  }

  it('dry-runs by default and prints the diff and warning', async () => {
    const wiki = api(page);
    const report = jest.fn();

    await expect(runArchivePrefixConfigPageUpdate(wiki, false, report))
      .resolves.toStrictEqual({ changed: true, applied: false });
    expect(wiki.edit).not.toHaveBeenCalled();
    expect(report.mock.calls[0][0]).toContain('WARNING: run this one-time script only after PR #1362');
    expect(report.mock.calls[1][0]).toContain('+ | תחילית ארכיון ||');
    expect(report.mock.calls[2][0]).toContain('Dry run only');
  });

  it('defaults to a dry run reporting to the console', async () => {
    const log = jest.spyOn(console, 'log').mockReturnValue(undefined);

    const result = await runArchivePrefixConfigPageUpdate(api(page));
    const { calls } = log.mock;

    log.mockRestore();

    expect(calls[0][0]).toContain('WARNING');
    expect(result).toStrictEqual({ changed: true, applied: false });
  });

  it('applies with base revid and a Hebrew summary', async () => {
    const wiki = api(page);
    const report = jest.fn();

    await expect(runArchivePrefixConfigPageUpdate(wiki, true, report))
      .resolves.toStrictEqual({ changed: true, applied: true });
    expect(wiki.edit).toHaveBeenCalledWith(
      'ויקיפדיה:בוט/ארכוב דיונים',
      'הוספת עמודת „תחילית ארכיון” לטבלת ההגדרות ולתיעוד',
      updateArchivePrefixConfigPage(page).content,
      42,
    );
    expect(report.mock.calls.at(-1)?.[0]).toContain('Updated');
  });

  it('does not edit when already applied', async () => {
    const wiki = api(updateArchivePrefixConfigPage(page).content);
    const report = jest.fn();

    await expect(runArchivePrefixConfigPageUpdate(wiki, true, report))
      .resolves.toStrictEqual({ changed: false, applied: false });
    expect(wiki.edit).not.toHaveBeenCalled();
    expect(report.mock.calls.at(-1)?.[0]).toContain('already updated');
  });

  it('throws when the page cannot be read or the edit fails', async () => {
    const report = jest.fn();

    await expect(runArchivePrefixConfigPageUpdate(api(''), true, report)).rejects.toThrow('Unable to read');

    const noRevid = {
      articleContent: jest.fn(async () => ({ content: page, revid: 0 })),
      edit: jest.fn<(...args: any[]) => Promise<any>>(),
    };

    await expect(runArchivePrefixConfigPageUpdate(noRevid, true, report)).rejects.toThrow('Unable to read');
    await expect(runArchivePrefixConfigPageUpdate(api(page, { error: { code: 'editconflict' } }), true, report))
      .rejects.toThrow('update failed');
    await expect(runArchivePrefixConfigPageUpdate(api(page, { edit: { result: 'Failure' } }), true, report))
      .rejects.toThrow('update failed');
    await expect(runArchivePrefixConfigPageUpdate(api(page, {}), true, report))
      .rejects.toThrow('update failed');
  });
});
