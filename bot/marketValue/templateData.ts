import { MayaMarketValue } from '../API/mayaMarketValue';
import { getLocalDate, parseLocalDate } from '../utilities';
import validateDataChanges from '../utilities/dataValidation';

export const templateName = 'שווי שוק חברה בורסאית';
export const templateTitle = `תבנית:${templateName}`;
export const dataTitle = `${templateTitle}/נתונים`;
export const isCompanyId = (key: string) => /^\d+$/.test(key);

export default function buildMarketValueData(
  oldData: Record<string, string>,
  companies: MayaMarketValue[],
  values: Record<string, string>,
  title: string,
) {
  if (!companies.length) throw new Error('No valid Maya market caps received; aborting template update.');
  const next = Object.fromEntries(companies.flatMap(({ id, correctionDate }) => {
    const date = getLocalDate(correctionDate, 'Asia/Jerusalem');
    if (!date) throw new Error(`Invalid Maya market cap date for ${id}`);
    const priorDate = oldData[`${id}/date`];
    if (oldData[id] && priorDate && parseLocalDate(priorDate, false) > parseLocalDate(date)) {
      return [[id, oldData[id]], [`${id}/date`, priorDate]];
    }
    return [[id, values[id]], [`${id}/date`, date]];
  }));
  const dates = new Set(companies.map(({ id }) => next[`${id}/date`]));
  const [onlyDate] = dates;
  const timestamp = dates.size === 1 ? onlyDate : oldData.timestamp;
  validateDataChanges(
    Object.fromEntries(Object.entries(oldData).filter(([id]) => isCompanyId(id))),
    Object.fromEntries(Object.entries(next).filter(([id]) => isCompanyId(id))),
    title,
  );
  return { ...next, ...(timestamp ? { timestamp } : {}), '#default': '' };
}
