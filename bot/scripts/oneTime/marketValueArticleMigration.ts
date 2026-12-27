import { getTemplateData, templateFromArrayData } from '../../wiki/newTemplateParser';
import { parseWikiStructures } from '../../wiki/WikiParser';

const dateParam = 'תאריך';
function marketValueCall(name: string, id: string, date: boolean) {
  return templateFromArrayData(date ? [id, dateParam] : [id], name);
}

export default function migrateArticle(
  content: string,
  title: string,
  available: ReadonlySet<string>,
  { templateName, isId, resolveId }: {
    templateName: string;
    isId: (id: string) => boolean;
    resolveId: (id: string, available: ReadonlySet<string>) => string;
  },
) {
  const templates = parseWikiStructures(content, 0, title).filter(({ type }) => type === 'template');
  const calls = templates.flatMap(({ start, end }) => {
    const invocation = content.slice(start, end);
    const name = invocation.slice(2, -2).split('|', 1)[0].trim();
    const normalized = name.replaceAll('_', ' ').replace(/^תבנית\s*:\s*/, '');
    if (normalized !== templateName) return [];
    const { arrayData, keyValueData } = getTemplateData(invocation, name, title);
    const [positionalId, positionalField] = arrayData ?? [];
    const id = positionalId ?? keyValueData?.ID;
    const field = positionalField ?? keyValueData?.field;
    if (!id || (!isId(id) && id !== 'timestamp')) return [];
    if (field && ![dateParam, 'date', 'marketCap'].includes(field)) return [];
    const enclosing = templates.find((candidate) => candidate.start < start && candidate.end >= end);
    return [{
      id, name, start, end, parent: enclosing?.start, field,
    }];
  });
  const caps = calls.filter(({ id, field }) => id !== 'timestamp' && (!field || field === 'marketCap'));
  const skipped: string[] = [];
  const missing = [...new Set(calls.filter(({ id }) => id !== 'timestamp').map(({ id }) => resolveId(id, available))
    .filter((id) => !available.has(id)))];
  const after = calls.sort((a, b) => b.start - a.start).reduce((text, target) => {
    let id = resolveId(target.id, available);
    let date = target.field === dateParam || target.field === 'date';
    if (target.id === 'timestamp') {
      const nearby = caps.filter(({ parent }) => parent === target.parent);
      const possible = new Set((nearby.length ? nearby : caps).map((cap) => resolveId(cap.id, available)));
      if (possible.size !== 1) {
        skipped.push(possible.size ? 'ambiguous ticker' : 'no ticker');
        return text;
      }
      [id] = possible;
      date = true;
    }
    return `${text.slice(0, target.start)}${marketValueCall(target.name, id, date)}${text.slice(target.end)}`;
  }, content);
  return { after, skipped, missing };
}
