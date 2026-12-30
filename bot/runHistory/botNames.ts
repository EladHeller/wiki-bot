export const botNames = {
  recordCharts: { he: 'בוט מצעדי הפזמונים', en: 'Music Charts Bot' },
  marketCapCharts: { he: 'בוט גרפי שווי שוק', en: 'Market Cap Charts Bot' },
  interwikiLinks: { he: 'בוט קישורי שפה - הפניות', en: 'Interlanguage Redirect Links Bot' },
  exchangeRates: { he: 'בוט שערי חליפין', en: 'Exchange Rates Bot' },
  usMarketValue: { he: 'בוט שווי שוק אמריקאי', en: 'US Market Cap Bot' },
  marketValue: { he: 'בוט שווי שוק', en: 'Market Cap Bot' },
  kineretLevel: { he: 'בוט מפלס הכנרת', en: 'Sea of Galilee Water Level Bot' },
  deadSeaLevel: { he: 'בוט מפלס ים המלח', en: 'Dead Sea Water Level Bot' },
  ironSwords: { he: 'בוט חרבות ברזל', en: 'Swords of Iron Bot' },
  purgeBirthday: { he: 'בוט רענון דפים שחוגגים יום הולדת', en: 'Birthday Pages Purge Bot' },
  informationTemplateCleanup: { he: 'בוט ניקוי ערכי מידע חסרים בתבנית מידע', en: 'Infobox Missing Values Cleanup Bot' },
  protectMainPage: { he: 'בוט הגנת דפים שמופיעים בעמוד הראשי', en: 'Main Page Protection Bot' },
  protectConvertSpecs: { he: 'בוט הגנת דפי מפרט של בוט ההסבה', en: 'Conversion Bot Specification Protection Bot' },
  protectUnitNamespace: { he: 'בוט הגנת דפי מרחב יחידה', en: 'Module Namespace Protection Bot' },
  protectTemplateCss: { he: 'בוט הגנת דפי CSS במרחב תבנית', en: 'Template CSS Protection Bot' },
  deleteConvertOutput: { he: 'בוט מחיקת דפי פלט של בוט ההסבה', en: 'Conversion Bot Output Deletion Bot' },
  deleteCrossNamespaceRedirects: { he: 'בוט מחיקת הפניות חוצות מרחבי שם', en: 'Cross-Namespace Redirect Deletion Bot' },
  sportPersonalityTemplatesYearsFormat: { he: 'בוט פורמט שנים בתבניות אישיות ספורט', en: 'Sports Biography Infobox Year Formatting Bot' },
  localRun: { he: 'הרצה מקומית', en: 'Local Run' },
  indexes: { he: 'בוט המדדים', en: 'Stock Market Indices Bot' },
  tag: { he: 'בוט התיוג', en: 'Tagging Bot' },
  copyrightViolation: { he: 'בוט הפרת זכויות יוצרים', en: 'Copyright Violation Bot' },
  userTalkArchive: { he: 'בוט ארכוב דפי שיחה', en: 'Talk Page Archiving Bot' },
  inactiveKnowledgeExperts: { he: 'תחזוקת בעלי ידע לא פעילים', en: 'Inactive Subject-Matter Experts Maintenance' },
  mainPageCheck: { he: 'בוט בדיקת מדורים בעמוד הראשי', en: 'Main Page Sections Checker Bot' },
  aiGeneratedImages: { he: 'בוט תמונות בינה מלאכותית', en: 'AI-Generated Images Bot' },
  removeDraftsFromCategories: { he: 'בוט הסרת טיוטות מקטגוריות', en: 'Draft Category Cleanup Bot' },
  closedDiscussionsArchive: { he: 'בוט ארכוב דיונים', en: 'Discussion Archiving Bot' },
  archiveLogs: { he: 'בוט ארכוב לוגים', en: 'Log Archiving Bot' },
  usurpedDomains: { he: 'בוט קישורים חשודים', en: 'Suspicious Links Bot' },
  newCategories: { he: 'בוט קטגוריות חדשות', en: 'New Categories Bot' },
  genderedCategorySync: { he: 'בוט סנכרון קטגוריות גברים ונשים', en: 'Gendered Category Synchronization Bot' },
  templateDataMaps: { he: 'בוט רענון TemplateData', en: 'TemplateData Refresh Bot' },
  copyrightViolationEdit: { he: 'בוט הפרת זכויות יוצרים עריכות', en: 'Copyright-Violating Edits Bot' },
  playwrightCheck: { he: 'בוט בדיקת קישורים', en: 'Link Checker Bot' },
  dlq: { he: 'DLQ', en: 'Dead-Letter Queue Logger' },
  archiveBotUsers: { he: 'עדכון משתמשי בוט הארכוב', en: 'Archive Bot Users Update' },
} as const;

type Language = keyof typeof botNames.recordCharts;

const englishNames = new Map<string, string>([
  ...Object.values(botNames).map(({ he, en }): [string, string] => [he, en]),
  ['בוט כינרת', 'Sea of Galilee and Dead Sea Levels — Shared History'],
  ['בוט כנרת', 'Sea of Galilee and Dead Sea Levels — Shared History'],
  ['בוט מחיקת הפניות', 'Deletion Bots — Shared History'],
  ['בוט בדיקת תוכן בעמוד הראשי', botNames.mainPageCheck.en],
  ['בוט דיוני חשיבות', 'Notability Discussions Bot'],
]);

export function displayBotName(name: string, language: Language): string {
  return language === 'en' ? englishNames.get(name) ?? name : name;
}
