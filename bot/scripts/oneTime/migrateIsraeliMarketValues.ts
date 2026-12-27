import {
  dataTitle, isCompanyId, templateName, templateTitle,
} from '../../marketValue/templateData';
import { contentFromPage } from '../../utilities';
import {
  findTemplate, getTemplateKeyValueData, templateFromKeyValueData,
} from '../../wiki/newTemplateParser';
import { IWikiApi } from '../../wiki/WikiApi';
import migrateMarketValueArticle from './marketValueArticleMigration';

const switchName = '#switch: {{{ID}}}';
const idParam = '{{{ID|{{{1|}}}}}}';
const readValue = (suffix = '') => `{{${dataTitle}|ID=${idParam}${suffix}}}`;
const dateBranch = `|תאריך=${readValue('/date')}`;

export function migrateMarketValueData(content: string) {
  const markup = findTemplate(content, switchName, dataTitle);
  if (!markup) throw new Error(`Missing market-value switch in ${dataTitle}`);
  const values = getTemplateKeyValueData(markup);
  const additions = Object.fromEntries(Object.keys(values).filter(isCompanyId)
    .filter((id) => values.timestamp && !Object.hasOwn(values, `${id}/date`))
    .map((id) => [`${id}/date`, values.timestamp]));
  if (!Object.keys(additions).length) return content;
  const next = { ...values, ...additions };
  delete next['#default'];
  return content.replace(markup, () => templateFromKeyValueData({
    ...next, ...(Object.hasOwn(values, '#default') ? { '#default': values['#default'] } : {}),
  }, switchName));
}

export function migrateWrapper(content: string) {
  if (content.includes(dateBranch)) return content;
  const includes = [...content.matchAll(/<includeonly>([\s\S]*?)<\/includeonly>/g)];
  if (includes.length !== 1) throw new Error('Unexpected market-cap includeonly blocks');
  const [block, inner] = includes[0];
  const call = findTemplate(inner, dataTitle, templateTitle);
  const params = getTemplateKeyValueData(call);
  const supportedIds = [
    '{{{ID}}}',
    '{{{ID|}}}',
    '{{{ID|{{{1}}}}}}',
    idParam,
  ];
  if (!supportedIds.includes(params.ID) || Object.keys(params).length !== 1) {
    throw new Error('Unexpected market-cap data invocation');
  }
  const original = inner.replace(call, () => readValue());
  const upgraded = `<includeonly>{{#switch: {{{2|}}}\n${dateBranch}\n|#default=${original}\n}}</includeonly>`;
  const doc = '\n<noinclude>\n'
    + '* הפרמטר הראשון הוא מזהה החברה במאיה. לקבלת התאריך של החברה יש להעביר את הערך '
    + '<code>תאריך</code> בפרמטר השני.\n</noinclude>';
  return content.replace(block, () => upgraded + doc);
}

export function migrateArticle(content: string, title: string, available: ReadonlySet<string>) {
  return migrateMarketValueArticle(content, title, available, {
    templateName, isId: isCompanyId, resolveId: (id) => id,
  });
}

export default async function migrateIsraeliMarketValues(api: IWikiApi) {
  const data = await api.articleContent(dataTitle);
  const wrapper = await api.articleContent(templateTitle);
  if (!data.content || !data.revid || !wrapper.content || !wrapper.revid) {
    throw new Error('Unable to read both market-cap templates');
  }
  const newData = migrateMarketValueData(data.content);
  const newWrapper = migrateWrapper(wrapper.content);
  const available = new Set(Object.keys(getTemplateKeyValueData(findTemplate(newData, switchName, dataTitle)))
    .filter(isCompanyId));
  const changes = [
    {
      title: dataTitle, revid: data.revid, before: data.content, after: newData,
    },
    {
      title: templateTitle, revid: wrapper.revid, before: wrapper.content, after: newWrapper,
    },
  ];
  const skipped = [];
  const missingData = [];
  let pages = 0;
  for await (const batch of api.getArticlesWithTemplate(templateName)) {
    for (const page of batch) {
      pages += 1;
      const { content, revid } = contentFromPage(page);
      if (!content || !revid) {
        skipped.push({ title: page.title, reasons: ['missing content or revision'] });
      } else {
        const result = migrateArticle(content, page.title, available);
        if (result.skipped.length) skipped.push({ title: page.title, reasons: result.skipped });
        if (result.missing.length) missingData.push({ title: page.title, ids: result.missing });
        if (result.after !== content) {
          changes.push({
            title: page.title, revid, before: content, after: result.after,
          });
        }
      }
    }
  }
  const edits = changes.filter(({ before, after }) => before !== after);
  for (const change of edits) {
    const result = await api.edit(change.title, 'התאמת תבנית שווי השוק לתאריך לפי חברה', change.after, change.revid);
    if ('error' in result || result.edit?.result !== 'Success') {
      throw new Error(`Market-cap migration failed for ${change.title}: ${JSON.stringify(result)}`);
    }
    console.log(JSON.stringify({ title: change.title, revid: change.revid }));
  }
  const summary = {
    pages, edits: edits.length, skipped, missingData,
  };
  console.log(JSON.stringify(summary));
  return summary;
}
