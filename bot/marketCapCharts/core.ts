export const MARKET_CAP_DATA_TEMPLATE = 'תבנית:שווי שוק חברה בורסאית/נתונים';
export const MAYA_COMPANIES_TEMPLATE = 'תבנית:חברות מאיה/נתונים';
export const MAYA_COMPANY_NAMES_TEMPLATE = 'תבנית:חברות מאיה/שם מלא/נתונים';
export const MAYA_WIKIDATA_TEMPLATE = 'תבנית:חברות מאיה/ויקינתונים/נתונים';
export const COMMONS_PAGE_PREFIX = 'Data:Market capitalization/TASE';
export const EDIT_INTERVAL_MS = 5_000;

export type MarketCapPoint = [string, number];

export type Company = {
  mayaId: number;
  articleTitle: string;
  companyName: string;
  wikidataId?: string;
};

export type CompanySeries = Company & {
  points: MarketCapPoint[];
};

const HEBREW_MONTHS: Record<string, number> = {
  ינואר: 1,
  פברואר: 2,
  מרץ: 3,
  אפריל: 4,
  מאי: 5,
  יוני: 6,
  יולי: 7,
  אוגוסט: 8,
  ספטמבר: 9,
  אוקטובר: 10,
  נובמבר: 11,
  דצמבר: 12,
};

const UNIT_TO_BILLIONS: Record<string, number> = {
  אלף: 1e-6,
  מיליון: 1e-3,
  מיליארד: 1,
  טריליון: 1e3,
};

export function parseHebrewValueDate(text: string): string | null {
  const match = text.trim().match(/^(\d{1,2}) ב?([א-ת]+) (\d{4})$/);
  if (!match || !HEBREW_MONTHS[match[2]]) {
    return null;
  }
  const day = match[1].padStart(2, '0');
  const month = String(HEBREW_MONTHS[match[2]]).padStart(2, '0');
  return `${match[3]}-${month}-${day}`;
}

export function roundBillions(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export function parsePrettyMarketValue(text: string): number | null {
  const match = text.trim().match(/^([\d,]+(?:\.\d+)?)\s*\[\[(?:1000 \(מספר\)\|)?(אלף|מיליון|מיליארד|טריליון)\]\]/);
  if (!match) {
    return null;
  }
  const value = Number(match[1].replaceAll(',', '')) * UNIT_TO_BILLIONS[match[2]];
  return Number.isFinite(value) && value > 0 ? roundBillions(value) : null;
}

export function mayaValueToBillions(marketValue: number | null): number | null {
  if (marketValue == null || !Number.isFinite(marketValue) || marketValue <= 0) {
    return null;
  }
  return roundBillions(marketValue / 1e6);
}

export function correctionDateToIsoDate(correctionDate: string): string | null {
  const date = new Date(correctionDate);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
}

export type ParsedPoint = {
  date: string;
  value: number;
  dated: boolean;
};

export type ParsedRevision = {
  points: Map<number, ParsedPoint>;
};

export function parseDataTemplateData(data: Record<string, string>): ParsedRevision | null {
  const globalDate = data.timestamp ? parseHebrewValueDate(data.timestamp) : null;
  const points = new Map<number, ParsedPoint>();
  Object.entries(data).forEach(([key, text]) => {
    if (!/^\d+$/.test(key)) {
      return;
    }
    const value = parsePrettyMarketValue(text);
    const companyDate = data[`${key}/date`] ? parseHebrewValueDate(data[`${key}/date`]) : null;
    const date = companyDate ?? globalDate;
    if (value != null && date) {
      points.set(Number(key), { date, value, dated: companyDate != null });
    }
  });
  return points.size ? { points } : null;
}

export type ParsedSeries = Map<number, Map<string, ParsedPoint>>;

export function buildParsedSeries(
  revisionsNewestFirst: ParsedRevision[],
  series: ParsedSeries = new Map(),
): ParsedSeries {
  [...revisionsNewestFirst].reverse().forEach(({ points }) => {
    points.forEach((point, mayaId) => {
      const companyPoints = series.get(mayaId) ?? new Map<string, ParsedPoint>();
      if (point.dated || !companyPoints.has(point.date)) {
        companyPoints.set(point.date, point);
      }
      series.set(mayaId, companyPoints);
    });
  });
  return series;
}

export function toMarketCapSeries(series: ParsedSeries): Map<number, MarketCapPoint[]> {
  return new Map([...series.entries()].map(([mayaId, points]) => [
    mayaId,
    [...points.values()]
      .map(({ date, value }): MarketCapPoint => [date, value])
      .sort(([a], [b]) => a.localeCompare(b)),
  ]));
}

export function buildSeriesByCompany(
  revisionsNewestFirst: ParsedRevision[],
): Map<number, MarketCapPoint[]> {
  return toMarketCapSeries(buildParsedSeries(revisionsNewestFirst));
}

export function oneYearBefore(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  if (date.getUTCMonth() !== month) {
    date.setUTCDate(0);
  }
  return date.toISOString().slice(0, 10);
}

export function hasYearOfHistory(points: MarketCapPoint[], todayIsoDate: string): boolean {
  const start = oneYearBefore(todayIsoDate);
  const dates = points.map(([date]) => date).filter((date) => date <= todayIsoDate).sort();
  const startIndex = dates.findLastIndex((date) => date <= start);
  if (startIndex < 0) {
    return false;
  }
  const timestamps = [...dates.slice(startIndex), todayIsoDate].map((date) => Date.parse(date));
  const maxGapMs = 7 * 24 * 60 * 60 * 1000;
  return timestamps.slice(1).every((date, index) => date - timestamps[index] <= maxGapMs);
}

export function eligibleCompanies(
  companies: Company[],
  seriesByCompany: Map<number, MarketCapPoint[]>,
  todayIsoDate: string,
): CompanySeries[] {
  return companies
    .map((company) => ({ ...company, points: seriesByCompany.get(company.mayaId) ?? [] }))
    .filter(({ points }) => hasYearOfHistory(points, todayIsoDate))
    .sort((a, b) => a.mayaId - b.mayaId);
}

export function mergePoints(
  existing: MarketCapPoint[],
  additions: MarketCapPoint[],
): MarketCapPoint[] {
  const byDate = new Map(existing);
  additions.forEach(([date, value]) => byDate.set(date, value));
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function fillMissingPoints(
  existing: MarketCapPoint[],
  additions: MarketCapPoint[],
): MarketCapPoint[] {
  const byDate = new Map(existing);
  additions.forEach(([date, value]) => {
    if (!byDate.has(date)) {
      byDate.set(date, value);
    }
  });
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function dataPageTitle(mayaId: number): string {
  return `${COMMONS_PAGE_PREFIX}/${mayaId}.tab`;
}

export function chartPageTitle(mayaId: number): string {
  return `${COMMONS_PAGE_PREFIX}/${mayaId}.chart`;
}

export function buildTabularData(company: Company, points: MarketCapPoint[]): string {
  if (points.length === 0) {
    throw new Error(`No market-cap points for Maya company ${company.mayaId}`);
  }
  return JSON.stringify({
    license: 'CC0-1.0',
    description: {
      he: `שווי השוק של ${company.articleTitle} (${company.companyName}), `
        + `חברה הנסחרת בבורסה לניירות ערך בתל אביב (TASE), מזהה מאי״ה ${company.mayaId}`
        + `${company.wikidataId ? `, ויקינתונים ${company.wikidataId}` : ''}. `
        + 'במיליארדי ש״ח, נקודה לכל יום מסחר. '
        + 'הנקודות הראשונות שוחזרו מגרסאות דף הנתונים של Sapper-bot בוויקיפדיה העברית; '
        + 'נקודות חדשות מתווספות ישירות ממאי״ה.',
      en: `Market capitalization of ${company.companyName} (${company.articleTitle}), `
        + `a company listed on the Tel Aviv Stock Exchange (TASE), Maya ID ${company.mayaId}`
        + `${company.wikidataId ? `, Wikidata ${company.wikidataId}` : ''}. `
        + 'In billions of ILS, one point per trading day. Early points were reconstructed '
        + 'from Sapper-bot data-page revisions on Hebrew Wikipedia; new points are appended '
        + 'directly from Maya.',
    },
    sources: `[https://maya.tase.co.il/company/${company.mayaId}?view=details `
      + 'Maya (Tel Aviv Stock Exchange)], via Sapper-bot',
    schema: {
      fields: [
        {
          name: 'date',
          type: 'string',
          title: { he: 'תאריך', en: 'Date' },
        },
        {
          name: 'marketCap',
          type: 'number',
          title: { he: 'שווי שוק (מיליארד ש״ח)', en: 'Market cap (billion ILS)' },
        },
      ],
    },
    data: points,
  }, null, 2);
}

export function buildChartDefinition(company: Company): string {
  return JSON.stringify({
    license: 'CC0-1.0',
    version: 1,
    source: `Market capitalization/TASE/${company.mayaId}.tab`,
    type: 'line',
    title: {
      he: `שווי השוק של ${company.articleTitle}`,
      en: `Market capitalization of ${company.companyName}`,
    },
    xAxis: {
      title: { he: 'תאריך', en: 'Date' },
    },
    yAxis: {
      title: { he: 'שווי שוק (מיליארד ש״ח)', en: 'Market cap (billion ILS)' },
    },
  }, null, 2);
}

export function parseTabularPoints(content: string): MarketCapPoint[] | null {
  try {
    const parsed = JSON.parse(content) as { data?: unknown };
    if (!Array.isArray(parsed.data)) {
      return null;
    }
    const points = parsed.data.filter(
      (row): row is MarketCapPoint => Array.isArray(row)
        && typeof row[0] === 'string'
        && typeof row[1] === 'number'
        && Number.isFinite(row[1]),
    );
    return points.length === parsed.data.length ? points : null;
  } catch {
    return null;
  }
}

export type PageAction = 'create' | 'update' | 'unchanged' | 'error' | 'deferred';

export type ApplyOutcome = {
  mayaId: number;
  status: 'completed' | 'failed' | 'deferred' | 'skipped';
  edits: number;
};

export type CompanyPlan = {
  company: CompanySeries;
  action: 'create' | 'update' | 'unchanged' | 'skip-no-current-value' | 'error' | 'deferred';
  tabAction: PageAction;
  chartAction: PageAction;
  fillPoints: MarketCapPoint[];
  currentPoint: MarketCapPoint | null;
  newPoints: MarketCapPoint[];
  mergedPoints: MarketCapPoint[];
  totalPoints: number;
};

export function formatReport(
  plans: CompanyPlan[],
  date: string,
  applied: boolean,
  eligibleTotal = plans.length,
  outcomes: ApplyOutcome[] = [],
): string {
  const count = (action: CompanyPlan['action']) => plans.filter((plan) => plan.action === action).length;
  const byCompany = new Map(outcomes.map((outcome) => [outcome.mayaId, outcome]));
  const statusLabels: Record<ApplyOutcome['status'], string> = {
    completed: 'הושלם',
    failed: 'שגיאה',
    deferred: 'נדחה עקב מגבלת זמן',
    skipped: 'לא בוצע',
  };
  const lines = plans.map((plan) => {
    const { company } = plan;
    const first = plan.mergedPoints[0][0];
    const last = plan.mergedPoints[plan.mergedPoints.length - 1][0];
    const outcome = byCompany.get(company.mayaId);
    const execution = applied
      ? ` || ${statusLabels[outcome?.status ?? 'skipped']} || ${outcome?.edits ?? 0}`
      : '';
    return `| ${company.mayaId} || [[${company.articleTitle}]] || ${plan.tabAction} `
      + `|| ${plan.chartAction} || ${plan.newPoints.length} || ${plan.totalPoints} `
      + `|| ${first} || ${last}${execution}`;
  });
  return [
    '{{לא לארכוב}}',
    `דוח ${applied ? 'ריצת' : 'תכנון'} גרפי שווי שוק, ${date}.`,
    applied ? 'הדוח מציג רק את החברות שנבחרו לריצה זו. עמודות התכנון אינן תוצאות הביצוע.' : 'הדוח מציג תכנון בלבד.',
    '',
    `חברות זכאיות (ערך בוויקיפדיה ושנה ומעלה של היסטוריה עם פערים של עד שבעה ימים): ${eligibleTotal}. `
      + `חברות שנכללו בדוח: ${plans.length}. ליצירה: ${count('create')}, לעדכון: ${count('update')}, `
      + `ללא שינוי: ${count('unchanged')}, בלי ערך נוכחי ממאי"ה: ${count('skip-no-current-value')}, שגיאות תכנון: ${count('error')}, נדחו עקב מגבלת זמן: ${count('deferred')}.`,
    '',
    '{| class="wikitable sortable"',
    `! מזהה מאי"ה !! ערך !! תכנון נתונים !! תכנון גרף !! נקודות חדשות !! סך נקודות !! מתאריך !! עד תאריך${applied ? ' !! מצב ביצוע !! עריכות שבוצעו' : ''}`,
    '|-',
    ...lines.flatMap((line) => [line, '|-']),
    '|}',
    '',
    '[[קטגוריה:דפי בוט]]',
  ].join('\n');
}
