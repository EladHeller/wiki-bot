import type { IWikiApi } from '../../wiki/WikiApi';
import { CONFIG_PAGE_TITLE, parseArchiveConfiguration } from './ClosedDiscussionsArchiveBotModel';

type UpdateWiki = Pick<IWikiApi, 'articleContent' | 'edit'>;

const WORKSHOP_PAGE = 'ויקיפדיה:סדנה לגרפיקה';
const HANDLED_STATUSES = ['טופל', 'בוצע'];
const UNHANDLED_STATUSES = ['לא טופל', 'לא בוצע'];
const HANDLED_PREFIX = 'ארכיון';
const UNHANDLED_PREFIX = 'ארכיון בקשות שלא טופלו';
const PREFIX_HEADER = 'תחילית ארכיון';
const EDIT_SUMMARY = 'הוספת עמודת „תחילית ארכיון” לטבלת ההגדרות ולתיעוד';

const LAST_DOC_ROW = '| עדכון מצב ל„בדיון” || הערך <code>כן</code> מפעיל שינוי אוטומטי של מצב „חדש” ל„בדיון” '
  + 'כאשר מזוהים בדיון לפחות שני משתמשים שונים.';
const PREFIX_DOC_ROW = '| תחילית ארכיון || עמודה אופציונלית. תא ריק: הבוט בוחר את הקישור האחרון בתיבת הארכיון '
  + 'שמפנה לארכיון קיים. כאשר מצוינת תחילית, נבחנים רק ארכיונים ששמם הוא בדיוק „<תחילית> <מספר>” '
  + '(למשל, התחילית <code>ארכיון</code> אינה מתאימה לארכיון בשם „ארכיון בקשות שלא טופלו 2”), '
  + 'ונבחר האחרון מביניהם בסדר הופעתם בתיבה. אם אין ארכיון קיים המתאים לתחילית, הבוט מדווח על שגיאה '
  + 'ואינו מארכב את הדיונים בשורה זו, בלי לעבור לארכיון אחר. תחילית בשורת „רבעון” או בשורה בלי דף ניווט '
  + 'היא שגיאת הגדרה.';
const OLD_YES_SENTENCE = 'בשתי העמודות האחרונות, תא ריק או כל ערך שאינו <code>כן</code> משאיר את האפשרות כבויה.';
const NEW_YES_SENTENCE = 'בעמודות „הוספת תבנית מצב לדיונים חדשים” ו„עדכון מצב לבדיון”, תא ריק או כל ערך '
  + 'שאינו <code>כן</code> משאיר את האפשרות כבויה.';
const OLD_NAV_PARAGRAPH = 'אם נדרשים ארכיונים נפרדים למצבים שונים, יש להפנות כל קבוצת מצבים לדף ניווט מתאים. '
  + 'שתי שורות המפנות לאותה תיבה יבחרו באותו ארכיון.';
const NEW_NAV_PARAGRAPH = 'אם נדרשים ארכיונים נפרדים למצבים שונים, אפשר לציין „תחילית ארכיון” שונה בכל שורה, '
  + 'גם כאשר כל הארכיונים רשומים באותה תיבה. כך, למשל, ב[[ויקיפדיה:סדנה לגרפיקה]] בקשות שטופלו מאורכבות '
  + 'לסדרת „ארכיון <מספר>” ובקשות שלא טופלו לסדרת „ארכיון בקשות שלא טופלו <מספר>”. לחלופין, אפשר להפנות '
  + 'כל קבוצת מצבים לדף ניווט נפרד. שתי שורות המפנות לאותה תיבה בלי תחילית ארכיון יבחרו באותו ארכיון.';

function occurrences(content: string, text: string): number {
  return content.split(text).length - 1;
}

function replaceOnce(content: string, oldText: string, newText: string, label: string): string {
  const oldCount = occurrences(content, oldText);
  const newCount = occurrences(content, newText);
  if (newCount === 1 && oldCount === 0) {
    return content;
  }
  if (oldCount !== 1 || newCount !== 0) {
    throw new Error(`Unexpected documentation anchor for ${label}: old=${oldCount}, new=${newCount}`);
  }
  return content.replace(oldText, () => newText);
}

function intendedPrefixes(content: string): (string | null)[] {
  const configs = parseArchiveConfiguration(content);
  const prefixes = configs.map((config) => {
    if (config.page !== WORKSHOP_PAGE) {
      return null;
    }
    const statuses = [...config.statuses].sort().join(',');
    if (statuses === [...HANDLED_STATUSES].sort().join(',')) {
      return HANDLED_PREFIX;
    }
    if (statuses === [...UNHANDLED_STATUSES].sort().join(',')) {
      return UNHANDLED_PREFIX;
    }
    throw new Error(`Unexpected workshop statuses: ${config.statuses.join(', ')}`);
  });
  const workshop = configs.filter((config) => config.page === WORKSHOP_PAGE);
  if (workshop.length !== 2
    || prefixes.filter((prefix) => prefix === HANDLED_PREFIX).length !== 1) {
    throw new Error('Expected exactly one handled and one unhandled workshop row');
  }
  if (workshop.some((config) => config.daysAfterLastActivity !== 9999)) {
    throw new Error('Workshop rows must still have 9999 days; run this script before lowering the wait times');
  }
  return prefixes;
}

function updateConfigTable(content: string, prefixes: (string | null)[]): string {
  const lines = content.split('\n');
  const tableStart = lines.findIndex((line) => line.startsWith('{|') && line.includes('id="archive-config"'));
  const tableEnd = lines.findIndex((line, index) => index > tableStart && line.trim() === '|}');
  if (tableStart === -1 || tableEnd === -1
    || lines.filter((line) => line.includes('id="archive-config"')).length !== 1) {
    throw new Error('Archive configuration table not found exactly once');
  }
  const headerIndexes = lines
    .map((line, index) => (index > tableStart && index < tableEnd && line.startsWith('!') ? index : -1))
    .filter((index) => index !== -1);
  const rowIndexes = lines
    .map((line, index) => (index > tableStart && index < tableEnd && line.startsWith('| ') ? index : -1))
    .filter((index) => index !== -1);
  if (headerIndexes.length !== 1 || rowIndexes.length !== prefixes.length) {
    throw new Error(
      `Unexpected archive configuration table shape: headers=${headerIndexes.length}, `
      + `rows=${rowIndexes.length}, parsed=${prefixes.length}`,
    );
  }
  const [headerIndex] = headerIndexes;
  const headerCells = lines[headerIndex].split('!!').map((cell) => cell.trim().replace(/^!/, '').trim());
  if (headerCells.length !== 8 && headerCells.length !== 9) {
    throw new Error(`Unexpected archive configuration header cell count: ${headerCells.length}`);
  }
  if (headerCells.length === 9 && headerCells[8] !== PREFIX_HEADER) {
    throw new Error(`Unexpected ninth archive configuration header: ${headerCells[8]}`);
  }
  const updated = [...lines];
  if (headerCells.length === 8) {
    updated[headerIndex] = `${lines[headerIndex].trimEnd()} !! ${PREFIX_HEADER}`;
  }
  rowIndexes.forEach((rowIndex, rowNumber) => {
    const cells = lines[rowIndex].split('||');
    if (cells.length !== headerCells.length) {
      throw new Error(`Unexpected cell count in archive configuration row ${rowNumber + 1}: ${cells.length}`);
    }
    const prefix = prefixes[rowNumber];
    if (headerCells.length === 9) {
      const existing = cells[8].trim();
      if (existing !== (prefix ?? '')) {
        throw new Error(
          `Unexpected existing archive prefix in row ${rowNumber + 1}: "${existing}", expected "${prefix ?? ''}"`,
        );
      }
    } else {
      updated[rowIndex] = `${lines[rowIndex].trimEnd()} || ${prefix ?? ''}`.trimEnd();
    }
  });
  return updated.join('\n');
}

export function validateArchivePrefixTransform(
  content: string,
  updated: string,
  prefixes: (string | null)[],
) {
  const before = parseArchiveConfiguration(content);
  const after = parseArchiveConfiguration(updated);
  const unchanged = after.length === before.length && after.every((config, index) => {
    const { archivePrefix, ...rest } = config;
    const { archivePrefix: beforePrefix, ...beforeRest } = before[index];
    return archivePrefix === prefixes[index]
      && JSON.stringify(rest) === JSON.stringify(beforeRest)
      && (beforePrefix === null || beforePrefix === prefixes[index]);
  });
  if (!unchanged) {
    throw new Error('Transformed archive configuration does not validate against the original');
  }
}

export function updateArchivePrefixConfigPage(content: string): { content: string; changed: boolean } {
  const prefixes = intendedPrefixes(content);
  let updated = updateConfigTable(content, prefixes);
  if (occurrences(updated, PREFIX_DOC_ROW) === 0 && occurrences(updated, `| ${PREFIX_HEADER} ||`) !== 0) {
    throw new Error('Unexpected existing archive prefix documentation row');
  }
  updated = replaceOnce(
    updated,
    `${LAST_DOC_ROW}\n|}`,
    `${LAST_DOC_ROW}\n|-\n${PREFIX_DOC_ROW}\n|}`,
    'archive prefix documentation row',
  );
  updated = replaceOnce(updated, OLD_YES_SENTENCE, NEW_YES_SENTENCE, 'yes columns sentence');
  updated = replaceOnce(updated, OLD_NAV_PARAGRAPH, NEW_NAV_PARAGRAPH, 'navigation archive selection paragraph');
  validateArchivePrefixTransform(content, updated, prefixes);
  return { content: updated, changed: updated !== content };
}

export function lineDiff(before: string, after: string): string {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  const lengths = Array.from(
    { length: beforeLines.length + 1 },
    () => new Array<number>(afterLines.length + 1).fill(0),
  );
  for (let i = beforeLines.length - 1; i >= 0; i -= 1) {
    for (let j = afterLines.length - 1; j >= 0; j -= 1) {
      lengths[i][j] = beforeLines[i] === afterLines[j]
        ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const diff: string[] = [];
  let i = 0;
  let j = 0;
  while (i < beforeLines.length && j < afterLines.length) {
    if (beforeLines[i] === afterLines[j]) {
      i += 1;
      j += 1;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      diff.push(`- ${beforeLines[i]}`);
      i += 1;
    } else {
      diff.push(`+ ${afterLines[j]}`);
      j += 1;
    }
  }
  diff.push(...beforeLines.slice(i).map((line) => `- ${line}`));
  diff.push(...afterLines.slice(j).map((line) => `+ ${line}`));
  return diff.join('\n');
}

export async function runArchivePrefixConfigPageUpdate(
  api: UpdateWiki,
  apply = false,
  report = console.log,
) {
  report('WARNING: run this one-time script only after PR #1362 is merged and deployed. '
    + 'The old parser ignores a ninth column, but the documentation would describe an undeployed '
    + 'feature and the prefixes have no effect until deployment.');
  const { content, revid } = await api.articleContent(CONFIG_PAGE_TITLE);
  if (!content || !revid) {
    throw new Error(`Unable to read ${CONFIG_PAGE_TITLE}`);
  }
  const updated = updateArchivePrefixConfigPage(content);
  if (!updated.changed) {
    report(`${CONFIG_PAGE_TITLE} is already updated; no edit made.`);
    return { changed: false, applied: false };
  }
  report(lineDiff(content, updated.content));
  if (!apply) {
    report('Dry run only; no edit made. Re-run with --apply to edit the page.');
    return { changed: true, applied: false };
  }
  const result = await api.edit(CONFIG_PAGE_TITLE, EDIT_SUMMARY, updated.content, revid);
  if ('error' in result || result.edit?.result !== 'Success') {
    throw new Error(`Archive prefix config page update failed: ${JSON.stringify(result)}`);
  }
  report(`Updated ${CONFIG_PAGE_TITLE}.`);
  return { changed: true, applied: true };
}
