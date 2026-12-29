const en = {
  loading: 'Loading more…',
  loadFailed: 'Loading failed. You can try again using the link.',
  estimated: 'Estimate',
  sizeDelta: 'Size difference in bytes',
  pageLink: 'View page',
  minor: 'minor',
  bytes: 'bytes',
  edits: 'edits',
  creations: 'creations',
  protections: 'protections',
  unprotections: 'unprotections',
  deletions: 'deletions',
  moves: 'moves',
  otherLogs: 'other log actions',
  run: 'Run',
  minutes: 'min ',
  seconds: 'sec',
  running: 'No completion recorded',
  failed: 'Failed',
  completed: 'Completed',
  noActions: 'No actions',
  apiRequests: 'wiki client API requests',
  failedWrites: 'failed write operations',
  noChanges: 'unchanged',
  historyFailures: 'history recording failures',
  elapsed: 'Elapsed time:',
  activeTime: 'Total active time:',
  invocations: 'recorded invocations',
  atLeast: 'at least',
  uniquePages: 'unique pages edited',
  outOf: 'of',
  editsWithPage: 'edits with a page ID',
  sizeChange: 'Size change:',
  includingEstimated: ', including estimates',
  summary: 'Summary of recorded actions',
  partial: 'The run changed during calculation. The summary may be incomplete.',
  summaryUnavailable: 'The run summary is currently unavailable.',
  allBots: 'All bots',
  legacyProtection: 'Protection bots — shared history',
  legacyDeletion: 'Deletion bots — shared history',
  legacyLevels: 'Sea of Galilee and Dead Sea levels — shared history',
  badCursor: 'Invalid pagination link',
  botRuns: 'Bot runs',
  runs: 'All bot runs',
  botNotFound: 'Bot not found',
  noRuns: 'No runs to display.',
  olderRuns: 'Older runs',
  runsUnavailable: 'The run list is currently unavailable. Please try again later.',
  recentRuns: 'Recent runs',
  noBots: 'No bots to display.',
  botsUnavailable: 'The bot list is currently unavailable.',
  methodUnavailable: 'Method not allowed',
  runNotFound: 'Run not found',
  openRunLink: 'Open the run link from the edit summary.',
  allRuns: 'All runs',
  noVisibleActions: 'No actions are available to display. Actions may appear as the run progresses.',
  moreActions: 'More actions',
  top: 'Back to the top',
  sharedExecution: 'Shared execution ID:',
  missingActions: 'Some actions recorded in this run are unavailable to display.',
  actionsUnavailable: 'The action list is currently unavailable. Please try again later.',
  language: 'Interface language',
  automatic: 'Browser default',
  edit: 'Edit',
  creation: 'Creation',
  move: 'Move',
  protect: 'Protection',
  unprotect: 'Unprotection',
  delete: 'Deletion',
  restore: 'Restoration',
  upload: 'Upload',
  log: 'Log action',
  target: 'Target:',
  expiry: 'Expiry:',
  indefinite: 'Indefinite',
};

type Messages = typeof en;
export type MessageKey = keyof Messages;

const he: Messages = {
  loading: 'טוען עוד…',
  loadFailed: 'הטעינה נכשלה. אפשר לנסות שוב דרך הקישור.',
  estimated: 'אומדן',
  sizeDelta: 'הפרש גודל בבתים',
  pageLink: 'לדף',
  minor: 'משנית',
  bytes: 'בתים',
  edits: 'עריכות',
  creations: 'יצירות',
  protections: 'הגנות',
  unprotections: 'ביטולי הגנה',
  deletions: 'מחיקות',
  moves: 'העברות',
  otherLogs: 'פעולות יומן אחרות',
  run: 'ריצה',
  minutes: 'דק׳ ו־',
  seconds: 'שנ׳',
  running: 'טרם תועד סיום',
  failed: 'נכשלה',
  completed: 'הסתיימה',
  noActions: 'ללא פעולות',
  apiRequests: 'קריאות API של לקוח הוויקי',
  failedWrites: 'פעולות כתיבה שנכשלו',
  noChanges: 'ללא שינוי',
  historyFailures: 'תקלות תיעוד',
  elapsed: 'זמן שחלף:',
  activeTime: 'זמן עבודה מצטבר:',
  invocations: 'הפעלות מתועדות',
  atLeast: 'לפחות',
  uniquePages: 'דפים ייחודיים שנערכו',
  outOf: 'מתוך',
  editsWithPage: 'עריכות עם מזהה דף',
  sizeChange: 'שינוי בגודל:',
  includingEstimated: ', כולל אומדנים',
  summary: 'סיכום פעולות שתועדו',
  partial: 'הריצה השתנתה במהלך החישוב. הסיכום עשוי להיות חלקי.',
  summaryUnavailable: 'סיכום הריצה אינו זמין כרגע.',
  allBots: 'כל הבוטים',
  legacyProtection: 'בוטי ההגנה — היסטוריה משותפת',
  legacyDeletion: 'בוטי המחיקה — היסטוריה משותפת',
  legacyLevels: 'מפלסי הכנרת וים המלח — היסטוריה משותפת',
  badCursor: 'קישור דפדוף שגוי',
  botRuns: 'ריצות הבוט',
  runs: 'ריצות בוטים',
  botNotFound: 'הבוט לא נמצא',
  noRuns: 'אין ריצות להצגה.',
  olderRuns: 'ריצות קודמות',
  runsUnavailable: 'רשימת הריצות אינה זמינה כרגע. נסו לטעון את הדף שוב בהמשך.',
  recentRuns: 'ריצות אחרונות',
  noBots: 'אין בוטים להצגה.',
  botsUnavailable: 'רשימת הבוטים אינה זמינה כרגע.',
  methodUnavailable: 'הפעולה אינה זמינה',
  runNotFound: 'הריצה לא נמצאה',
  openRunLink: 'פתחו את קישור הריצה מתוך תקציר העריכה.',
  allRuns: 'כל הריצות',
  noVisibleActions: 'אין פעולות זמינות להצגה. פעולות עשויות להופיע בהמשך הריצה.',
  moreActions: 'עוד פעולות',
  top: 'לראש הרשימה',
  sharedExecution: 'מזהה הפעלה משותפת:',
  missingActions: 'חלק מהפעולות שתועדו בריצה אינן זמינות להצגה.',
  actionsUnavailable: 'רשימת הפעולות אינה זמינה כרגע. נסו לטעון את הדף שוב בהמשך.',
  language: 'שפת הממשק',
  automatic: 'ברירת המחדל של הדפדפן',
  edit: 'עריכה',
  creation: 'יצירה',
  move: 'העברה',
  protect: 'הגנה',
  unprotect: 'ביטול הגנה',
  delete: 'מחיקה',
  restore: 'שחזור',
  upload: 'העלאה',
  log: 'פעולת יומן',
  target: 'יעד:',
  expiry: 'תפוגה:',
  indefinite: 'ללא הגבלה',
};

const languages = {
  en: {
    messages: en, locale: 'en-US', dir: 'ltr', name: 'English',
  },
  he: {
    messages: he, locale: 'he-IL', dir: 'rtl', name: 'עברית',
  },
} as const;

export type Language = keyof typeof languages;
export const languageCookie = 'wiki_run_lang';
export const supportedLanguages = Object.keys(languages) as Language[];

export function isLanguage(value: string | undefined): value is Language {
  return value !== undefined && Object.hasOwn(languages, value);
}

export type LanguageRequest = {
  headers?: Record<string, string | undefined>;
  cookies?: string[];
};

function header(request: LanguageRequest, name: string) {
  return Object.entries(request.headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
}

export function preferredLanguage(request: LanguageRequest): Language {
  const cookies = [...(request.cookies ?? []), header(request, 'cookie') ?? ''];
  const preference = cookies.flatMap((cookie) => cookie.split(';'))
    .map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${languageCookie}=`))?.slice(languageCookie.length + 1);
  if (isLanguage(preference)) return preference;

  let best: Language = 'en';
  let bestQuality = 0;
  for (const item of (header(request, 'accept-language') ?? '').split(',')) {
    const [tag, ...parameters] = item.trim().toLowerCase().split(';');
    const primary = tag.split('-')[0];
    const language = primary === 'iw' ? 'he' : primary;
    const qualityParameter = parameters.find((parameter) => /^\s*q\s*=/.test(parameter));
    const quality = qualityParameter === undefined ? 1 : Number(qualityParameter.split('=')[1]);
    if (isLanguage(language) && Number.isFinite(quality) && quality <= 1 && quality > bestQuality) {
      best = language;
      bestQuality = quality;
    }
  }
  return best;
}

const labels = new Map<string, MessageKey>([
  [he.edit, 'edit'], [he.creation, 'creation'], [he.move, 'move'], [he.protect, 'protect'],
  [he.unprotect, 'unprotect'], [he.delete, 'delete'], [he.restore, 'restore'],
  [he.upload, 'upload'], [he.log, 'log'],
]);

const singular: Partial<Record<MessageKey, string>> = {
  edits: 'edit',
  creations: 'creation',
  protections: 'protection',
  unprotections: 'unprotection',
  deletions: 'deletion',
  moves: 'move',
  otherLogs: 'other log action',
  bytes: 'byte',
  apiRequests: 'wiki client API request',
  failedWrites: 'failed write operation',
  historyFailures: 'history recording failure',
  invocations: 'recorded invocation',
  uniquePages: 'unique page edited',
  editsWithPage: 'edit with a page ID',
};

export function createLocale(language: Language, cursor?: string) {
  const { messages, locale, dir } = languages[language];
  const dateFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Jerusalem',
  });
  const t = (key: MessageKey) => messages[key];
  const number = (value: number) => value.toLocaleString(locale);
  const quantity = (value: number, key: MessageKey) => (
    `${number(value)} ${language === 'en' && value === 1 ? singular[key] ?? t(key) : t(key)}`
  );
  return {
    language,
    dir,
    cursor,
    t,
    number,
    quantity,
    date: (timestamp: string) => dateFormat.format(new Date(timestamp)),
    signed: (value: number) => `${({ '-1': '−', 0: '', 1: '+' })[Math.sign(value)]}${number(Math.abs(value))}`,
    actionLabel: (label: string) => {
      const key = labels.get(label);
      return key ? t(key) : label;
    },
    // Translate only the fixed labels generated by runHistory/wiki.ts, including cached records.
    // Titles, summaries, and values from the wiki remain in their original language.
    actionDetail: (detail: string) => {
      if (detail.startsWith(`${he.target} `)) return `${t('target')}${detail.slice(he.target.length)}`;
      const expiry = /^([^:]+: [^·]+) · תפוגה: (.+)$/.exec(detail);
      if (expiry) {
        const value = expiry[2] === he.indefinite ? t('indefinite') : expiry[2];
        return `${expiry[1]} · ${t('expiry')} ${value}`;
      }
      return detail;
    },
  };
}

export type Locale = ReturnType<typeof createLocale>;

export function languageName(language: Language) {
  return languages[language].name;
}
