export interface WikiStructure {
  type: 'template' | 'parameter' | 'brace' | 'link' | 'wikilink' | 'nowiki' | 'comment' | 'math' | 'noinclude';
  start: number;
  end: number;
}

function findLastInStack<T extends { type: string }>(stack: T[], type: string): number {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i].type === type) {
      return i;
    }
  }
  return -1;
}

const inertClosingTags: Partial<Record<WikiStructure['type'], string>> = {
  nowiki: '</nowiki>',
  math: '</math>',
  comment: '-->',
};

const NOINCLUDE_OPEN = '<noinclude>';
const NOINCLUDE_CLOSE = '</noinclude>';

export function parseWikiStructures(
  text: string,
  startIndex?: number,
  title?: string,
  transclusion?: boolean,
  onUnclosed?: () => void,
): WikiStructure[] {
  const actualStartIndex = startIndex ?? 0;
  const structures: WikiStructure[] = [];
  const stack: Array<{ type: WikiStructure['type']; start: number }> = [];

  let i = actualStartIndex;
  while (i < text.length) {
    const currentStructure = stack.at(-1);
    const inertClosingTag = currentStructure && inertClosingTags[currentStructure.type];

    if (currentStructure && inertClosingTag) {
      if (text.substring(i, i + inertClosingTag.length) === inertClosingTag) {
        stack.pop();
        if (stack.at(-1)?.type !== 'noinclude') {
          structures.push({
            type: currentStructure.type,
            start: currentStructure.start,
            end: i + inertClosingTag.length,
          });
        }
        i += inertClosingTag.length;
      } else {
        i += 1;
      }
    } else if (text.substring(i, i + 8) === '<nowiki>') {
      stack.push({ type: 'nowiki', start: i });
      i += 8;
    } else if (text.substring(i, i + 6) === '<math>') {
      stack.push({ type: 'math', start: i });
      i += 6;
    } else if (text.substring(i, i + 4) === '<!--') {
      stack.push({ type: 'comment', start: i });
      i += 4;
    } else if (currentStructure?.type === 'noinclude') {
      if (text.substring(i, i + NOINCLUDE_CLOSE.length).toLowerCase() === NOINCLUDE_CLOSE) {
        stack.pop();
        i += NOINCLUDE_CLOSE.length;
        structures.push({ type: 'noinclude', start: currentStructure.start, end: i });
      } else {
        i += 1;
      }
    } else if (transclusion && text.substring(i, i + NOINCLUDE_OPEN.length).toLowerCase() === NOINCLUDE_OPEN) {
      stack.push({ type: 'noinclude', start: i });
      i += NOINCLUDE_OPEN.length;
    } else if (text.startsWith('{{{!}}', i)) {
      // A table opener uses a literal brace followed by the pipe magic word.
      i += 1;
    } else if (text.substring(i, i + 3) === '{{{') {
      stack.push({ type: 'parameter', start: i });
      i += 3;
    } else if (text.substring(i, i + 2) === '{{') {
      stack.push({ type: 'template', start: i });
      i += 2;
    } else if (text[i] === '{') {
      // Single brace - track it to maintain backward compatibility
      stack.push({ type: 'brace', start: i });
      i += 1;
    } else if (text.substring(i, i + 2) === '[[') {
      stack.push({ type: 'wikilink', start: i });
      i += 2;
    } else if (text[i] === '[') {
      stack.push({ type: 'link', start: i });
      i += 1;
    } else if (text[i] === '}') {
      // Close nested parameters and templates in stack order when both can close.
      let matched = false;

      if (text.substring(i, i + 3) === '}}}') {
        const lastParam = findLastInStack(stack, 'parameter');
        if (lastParam > findLastInStack(stack, 'template')) {
          const item = stack.splice(lastParam, 1)[0];
          structures.push({ type: 'parameter', start: item.start, end: i + 3 });
          i += 3;
          matched = true;
        }
      }

      if (!matched && text.substring(i, i + 2) === '}}') {
        const lastTemplate = findLastInStack(stack, 'template');
        if (lastTemplate !== -1) {
          const item = stack.splice(lastTemplate, 1)[0];
          structures.push({ type: 'template', start: item.start, end: i + 2 });
          i += 2;
          matched = true;
        }
      }

      if (!matched) {
        const lastBrace = findLastInStack(stack, 'brace');
        if (lastBrace !== -1) {
          const item = stack.splice(lastBrace, 1)[0];
          structures.push({ type: 'brace', start: item.start, end: i + 1 });
        }
        i += 1;
      }
    } else if (text.substring(i, i + 2) === ']]') {
      const lastWikilink = findLastInStack(stack, 'wikilink');
      if (lastWikilink !== -1) {
        const item = stack.splice(lastWikilink, 1)[0];
        structures.push({ type: 'wikilink', start: item.start, end: i + 2 });
      }
      i += 2;
    } else if (text[i] === ']') {
      const lastLink = findLastInStack(stack, 'link');
      if (lastLink !== -1) {
        const item = stack.splice(lastLink, 1)[0];
        structures.push({ type: 'link', start: item.start, end: i + 1 });
      }
      i += 1;
    } else {
      i += 1;
    }
  }

  // Log unclosed structures
  if (stack.length > 0) {
    onUnclosed?.();
    stack.forEach((unclosed) => {
      const preview = text.substring(unclosed.start, Math.min(unclosed.start + 100, text.length));
      console.debug(`Warning: Unclosed ${unclosed.type} in ${title ? `"${title}"` : 'text'} at position ${unclosed.start}: ${preview}...`);
    });
  }

  return structures.sort((a, b) => a.start - b.start);
}

export function parseTransclusion(wikitext: string) {
  const structures = parseWikiStructures(wikitext, 0, undefined, true);
  const visibleSections: string[] = [];
  let from = 0;
  for (const { type, start, end } of structures) {
    if (type === 'comment' || type === 'noinclude') {
      // Keep offsets and prevent syntax from forming across an excluded range.
      visibleSections.push(wikitext.slice(from, start), ' '.repeat(end - start));
      from = end;
    }
  }
  visibleSections.push(wikitext.slice(from));
  return { sourceText: visibleSections.join(''), structures };
}

export function findStructureAtIndex(
  structures: WikiStructure[],
  currentIndex: number,
  ignoreTemplates?: boolean,
): WikiStructure | undefined {
  return structures.find((s) => currentIndex > s.start && currentIndex < s.end
    && (s.type === 'nowiki' || s.type === 'comment' || s.type === 'math'
     || (!ignoreTemplates && (s.type === 'template' || s.type === 'parameter' || s.type === 'brace'
        || s.type === 'wikilink' || s.type === 'link'))));
}

export function nextWikiText(
  text: string,
  currIndex: number,
  str: string,
  ignoreTemplates?: boolean,
  title?: string,
): number {
  const structures = parseWikiStructures(text, currIndex, title);

  let index = currIndex;
  while (index < text.length) {
    const insideStructure = findStructureAtIndex(structures, index, ignoreTemplates);

    if (insideStructure) {
      index = insideStructure.end;
    } else {
      if (text.substring(index, index + str.length) === str) {
        return index;
      }
      index += 1;
    }
  }

  return -1;
}
