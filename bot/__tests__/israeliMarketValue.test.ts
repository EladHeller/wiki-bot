import { describe, expect, it } from '@jest/globals';
import buildMarketValueData from '../marketValue/templateData';
import { MayaMarketValue } from '../API/mayaMarketValue';

const a = { id: 604, correctionDate: '2026-12-24', marketValue: 100 };
const b = { id: 651, correctionDate: '2026-12-25', marketValue: 200 };
const values = { 604: '100', 651: '200' };
const oldDate = '23 בדצמבר 2026';

function build(old: Record<string, string>, companies: MayaMarketValue[]) {
  return buildMarketValueData(old, companies, values, 'market data');
}

describe('israeli market value data', () => {
  it('uses the actual validity date for each company, not the first company date', () => {
    expect(build({ timestamp: oldDate }, [a, b])).toStrictEqual({
      ...values,
      '604/date': '24 בדצמבר 2026',
      '651/date': '25 בדצמבר 2026',
      timestamp: oldDate,
      '#default': '',
    });
  });

  it('advances the legacy timestamp only when every published date agrees', () => {
    expect(build({ timestamp: oldDate }, [a, { ...b, correctionDate: a.correctionDate }])).toStrictEqual({
      ...values,
      '604/date': '24 בדצמבר 2026',
      '651/date': '24 בדצמבר 2026',
      timestamp: '24 בדצמבר 2026',
      '#default': '',
    });
    expect(build({}, [a, b])).not.toHaveProperty('timestamp');
  });

  it('keeps a newer stored value and its date together', () => {
    expect(build({
      604: 'old', '604/date': '26 בדצמבר 2026', timestamp: oldDate,
    }, [a, b])).toMatchObject({ 604: 'old', '604/date': '26 בדצמבר 2026' });
    expect(build({ 604: 'old', timestamp: '26 בדצמבר 2026' }, [a, b]))
      .toMatchObject({ 604: '100', '604/date': '24 בדצמבר 2026' });
  });

  it('formats dates in Israel time', () => {
    expect(build({}, [{ ...a, correctionDate: '2026-12-24T23:00:00Z' }]))
      .toMatchObject({ '604/date': '25 בדצמבר 2026' });
  });

  it('rejects empty and invalid inputs and counts companies rather than date keys for deletion validation', () => {
    expect(() => build({}, [])).toThrow('No valid Maya market caps');
    expect(() => build({}, [{ ...a, correctionDate: 'invalid' }])).toThrow('Invalid Maya market cap date');
    expect(() => build({
      604: 'old', 651: 'old', '604/date': oldDate, timestamp: oldDate,
    }, [a]))
      .toThrow('Deleted 50.0%');
  });
});
