import { describe, expect, it } from '@jest/globals';
import { createLocale, preferredLanguage, type MessageKey } from '../site/runLocale';

describe('run history locale', () => {
  it.each([
    ['iw-IL,en;q=0.8', 'he'],
    ['he;q=1.1,en;q=0.5', 'en'],
    ['en;q=0.5,he;q=0.5', 'en'],
    ['en;q=0,he;q=0', 'en'],
  ])('negotiates language for %s', (acceptLanguage, expected) => {
    expect(preferredLanguage({ headers: { 'accept-language': acceptLanguage } })).toBe(expected);
  });

  it.each<[number, MessageKey, string]>([
    [1, 'edits', '1 edit'],
    [2, 'edits', '2 edits'],
    [1, 'noChanges', '1 unchanged'],
  ])('formats quantity %s for %s in English', (value, key, expected) => {
    expect(createLocale('en').quantity(value, key)).toBe(expected);
  });

  it('retains Hebrew quantities', () => {
    expect(createLocale('he').quantity(1, 'edits')).toBe('1 עריכות');
  });

  it.each([
    ['עריכה', 'Edit'],
    ['העברה', 'Move'],
    ['פעולה מקורית', 'פעולה מקורית'],
  ])('translates only known action labels: %s', (label, expected) => {
    expect(createLocale('en').actionLabel(label)).toBe(expected);
  });

  it.each([
    ['יעד: הדף המקורי', 'Target: הדף המקורי'],
    ['edit: sysop · תפוגה: ללא הגבלה', 'edit: sysop · Expiry: Indefinite'],
    ['edit: sysop · תפוגה: 2027-01-01T00:00:00Z', 'edit: sysop · Expiry: 2027-01-01T00:00:00Z'],
    ['פרט מקורי', 'פרט מקורי'],
  ])('translates only generated action details: %s', (detail, expected) => {
    expect(createLocale('en').actionDetail(detail)).toBe(expected);
  });
});
