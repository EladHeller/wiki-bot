import { parseWikiStructures, nextWikiText } from './WikiParser';

type TemplateData = {
  arrayData?: string[];
  keyValueData?: Record<string, string>;
};

const isStructureInsideAnother = (
  inner: { start: number; end: number },
  outer: { start: number; end: number },
): boolean => inner.start > outer.start && inner.end <= outer.end;

export function findTemplates(text: string, templateName: string, title: string): string[] {
  const structures = parseWikiStructures(text, 0, title);
  const templateStartRegex = new RegExp(`^{{\\s*${RegExp.escape(templateName)}`);
  const templateRegex = new RegExp(`^{{\\s*${RegExp.escape(templateName)}\\s*[|}]`);

  const templateStructures = structures.filter((s) => s.type === 'template' || s.type === 'parameter');
  const skipRanges: Array<{ start: number; end: number }> = [];
  const matchingTemplates: string[] = [];

  templateStructures.forEach((structure) => {
    const insideSkippedRange = skipRanges.some((range) => isStructureInsideAnother(structure, range));

    if (insideSkippedRange) {
      return;
    }

    const templateText = text.substring(structure.start, structure.end);
    const startsWithName = templateText.match(templateStartRegex);

    if (startsWithName != null) {
      const matchesRegex = templateText.match(templateRegex);

      if (matchesRegex) {
        matchingTemplates.push(templateText);
      } else {
        skipRanges.push(structure);
      }
    }
  });

  return matchingTemplates;
}

export function findTemplate(text: string, templateName: string, title: string): string {
  const templates = findTemplates(text, templateName, title);
  return templates.length ? templates[0] : '';
}

function* templatePipeIndices(text: string, startIndex: number, title?: string): Generator<number> {
  let hasUnclosedStructures = false;
  const structures = parseWikiStructures(text, startIndex, title, false, () => {
    hasUnclosedStructures = true;
  });
  if (hasUnclosedStructures) {
    // Preserve the legacy recovery behavior for malformed markup.
    let index = nextWikiText(text, startIndex, '|', false, title);
    while (index !== -1) {
      yield index;
      index = nextWikiText(text, index + 1, '|', false, title);
    }
    return;
  }

  let structureIndex = 0;
  let index = text.indexOf('|', startIndex);
  while (index !== -1) {
    while (structureIndex < structures.length && structures[structureIndex].end <= index) {
      structureIndex += 1;
    }
    const structure = structures[structureIndex];
    if (structure && structure.start < index) {
      index = text.indexOf('|', structure.end);
    } else {
      yield index;
      index = text.indexOf('|', index + 1);
    }
  }
}

function* templateParameters(content: string, title?: string): Generator<string> {
  let startIndex = content.indexOf('|') + 1;
  for (const endIndex of templatePipeIndices(content, startIndex, title)) {
    yield content.substring(startIndex, endIndex).trim();
    startIndex = endIndex + 1;
  }
  yield content.substring(startIndex).trim();
}

export function getTemplateKeyValueData(templateText: string): Record<string, string> {
  const obj: Record<string, string> = {};
  if (templateText) {
    let currIndex = templateText.indexOf('|') + 1;
    if (currIndex === 0) {
      return {};
    }

    const boundaries = [...templatePipeIndices(templateText, currIndex), templateText.length - 2];
    for (const endIndex of boundaries) {
      const equalSignIndex = templateText.indexOf('=', currIndex);
      if (equalSignIndex === -1) {
        return obj;
      }
      const key = templateText.substring(currIndex, equalSignIndex).trim();
      obj[key] = templateText.substring(equalSignIndex + 1, endIndex).trim();
      currIndex = endIndex + 1;
    }
  }
  return obj;
}

export function templateFromKeyValueData(
  data: Record<string, string>,
  templateName: string,
  newLines = true,
): string {
  const endOfValue = newLines ? '\n' : '';
  let templateStr = `{{${templateName}`;

  Object.entries(data).forEach(([key, value], index) => {
    if (index > 0) {
      templateStr += `|${key}=${value}${endOfValue}`;
    } else {
      templateStr += `${endOfValue}|${key}=${value}${endOfValue}`;
    }
  });
  templateStr += '}}';

  return templateStr;
}

export function getTemplateArrayData(
  templateText: string,
  templateName: string,
  title?: string,
  ignoreNamedParams = false,
): string[] {
  const templateContent = templateText.replace(`{{${templateName}`, '').replace(/}}$/, '');
  if (!templateContent.match(/^\s*\|/)) {
    return [];
  }
  let dataIndex = 0;
  const data: string[] = [];
  for (const value of templateParameters(templateContent, title)) {
    const equalSignIndex = nextWikiText(value, 0, '=', false, title);
    if (!ignoreNamedParams || equalSignIndex === -1) {
      data[dataIndex] = value;
      dataIndex += 1;
    } else {
      const key = value.substring(0, equalSignIndex).trim();
      if (key.match('^[0-9]+$')) {
        data[Number(key) - 1] = value.substring(equalSignIndex + 1).trim();
      }
    }
  }

  return data;
}

export function templateFromArrayData(data: string[], templateName: string): string {
  return `{{${templateName}|${data.join('|')}}}`;
}

export function getTemplateData(
  templateText: string,
  templateName: string,
  title: string,
): TemplateData {
  const templateStartRegex = new RegExp(`^{{\\s*${RegExp.escape(templateName)}`);
  const templateContent = templateText.replace(templateStartRegex, '').replace(/}}$/, '');
  if (!templateContent.match(/^\s*\|/)) {
    return {};
  }
  let dataIndex = 0;
  const keyValueData: Record<string, string> = {};
  const arrayData: string[] = [];
  for (const value of templateParameters(templateContent, title)) {
    const equalSignIndex = nextWikiText(value, 0, '=', false, title);
    if (equalSignIndex === -1) {
      arrayData[dataIndex] = value;
      dataIndex += 1;
    } else {
      const key = value.substring(0, equalSignIndex).trim();
      if (key.match(/^[0-9]+$/)) {
        arrayData[Number(key) - 1] = value.substring(equalSignIndex + 1).trim();
      } else {
        keyValueData[key] = value.substring(equalSignIndex + 1).trim();
      }
    }
  }

  return {
    arrayData,
    keyValueData,
  };
}

export function templateFromTemplateData(templateData: TemplateData, templateName: string): string {
  let templateStr = `{{${templateName}`;
  if (templateData.arrayData) {
    templateStr += `|${templateData.arrayData.join('|')}`;
  }
  if (templateData.keyValueData) {
    Object.entries(templateData.keyValueData).forEach(([key, value]) => {
      templateStr += `|${key}=${value}`;
    });
  }
  return `${templateStr}}}`;
}
