import lua from 'luaparse';
import type {
  BinaryExpression, CallExpression, ElseifClause, Expression, LocalStatement, Node, TableCallExpression,
} from 'luaparse';

export const INFOBOX = 'תבנית מידע';
export const PERSON = `${INFOBOX}/אישיות`;
export const WEBSITE = `${INFOBOX}/אתר`;
export const NAVIGATION = `${INFOBOX}/טבלת ניווט`;
export const TIME_RANGE = 'טווח זמנים';
export const modulePage = (module: string) => `יחידה:${module}`;
export const LUA_MODULE_PAGES = [INFOBOX, PERSON, WEBSITE, NAVIGATION, TIME_RANGE].map(modulePage);

export const PROPERTY = /^P\d+$/;

type FieldMapping = { property: string; params: string[]; plus: boolean; conditional: boolean };
type NavigationField = { position: number; propertyArg: string; property: string; seriesArg: string };

export type LuaProfiles = {
  person: FieldMapping[];
  nativeName: { param: string; properties: string[] };
  imageProperty: string;
  coordinates: { param: string; property: string };
  dateDefaults: Record<string, string>;
  websiteProperty: string;
  navigation: NavigationField[];
};

type Entry = { node: Node; parents: Node[] };
type LuaCall = CallExpression | TableCallExpression;
type CallEntry = Entry & { node: LuaCall };

function entries(node: Node, parents: Node[] = []): Entry[] {
  const lineage = [...parents, node];
  const children = Object.values(node).flat().filter(
    (child): child is Node => child != null && typeof child === 'object' && 'type' in child,
  );
  return [{ node, parents }, ...children.flatMap((child) => entries(child, lineage))];
}

const string = (node: Expression | undefined) => (
  node?.type === 'StringLiteral' ? Buffer.from(node.value, 'latin1').toString() : ''
);
const name = (node: Expression | null | undefined) => {
  if (node?.type === 'Identifier') return node.name;
  return node?.type === 'MemberExpression' ? node.identifier.name : '';
};
const property = (node: Expression | undefined) => {
  const value = string(node);
  return PROPERTY.test(value) ? value : '';
};
const alternative = (node: Expression | undefined) => (
  node?.type === 'LogicalExpression' && node.operator === 'or' ? node : undefined
);
const fields = (node: Expression | undefined): Record<string, Expression> => Object.fromEntries(
  node?.type === 'TableConstructorExpression'
    ? node.fields.flatMap((f) => (f.type === 'TableValue' ? [] : [[name(f.key) || string(f.key), f.value]]))
    : [],
);
const args = (node: LuaCall) => (node.type === 'CallExpression' ? node.arguments : [node.arguments]);

function required<T>(value: T | undefined, context: string): T {
  if (!value) throw new Error(`Could not derive Wikidata rules from ${context}`);
  return value;
}

function readLua(sources: Record<string, string>, module: string, luaVersion: '5.1' | '5.2' = '5.1') {
  const title = modulePage(module);
  const content = required(sources[title], title);
  const tree = entries(lua.parse(Buffer.from(content).toString('latin1'), {
    luaVersion, encodingMode: 'pseudo-latin1', comments: false,
  }));
  const calls = tree.filter((entry): entry is CallEntry => (
    entry.node.type === 'CallExpression' || entry.node.type === 'TableCallExpression'
  ));
  const scope = ({ parents }: Entry): Node[] => parents.filter((node) => 'body' in node);
  const functionName = (entry: Entry) => {
    const owner = entry.parents.findLast((node) => node.type === 'FunctionDeclaration');
    return name(owner?.identifier);
  };
  const local = (variable: string, within: Entry) => {
    const parents = scope(within);
    return (tree.slice(0, tree.indexOf(within)).findLast(
      (entry) => entry.node.type === 'LocalStatement'
        && entry.node.variables[0].name === variable
        && parents.includes(scope(entry).at(-1) as Node),
    )?.node as LocalStatement | undefined)?.init[0];
  };
  const argument = (expr: Expression | undefined, within: Entry) => {
    const binding = expr?.type === 'Identifier' ? local(expr.name, within) : expr;
    const value = alternative(binding)?.left ?? binding;
    return value?.type === 'IndexExpression' ? string(value.index) : '';
  };
  return {
    calls, tree, functionName, local, argument, title,
  };
}

type Program = ReturnType<typeof readLua>;

function simpleFieldCall(call: LuaCall): FieldMapping[] {
  const callee = name(call.base);
  if (callee === 'useArgsOrWikidata' || callee === 'useArgsOrWikidataWithTimeRange') {
    const [disableFetch,, properties, parameters, options] = args(call).slice(callee.endsWith('WithTimeRange') ? 3 : 2);
    const conditional = disableFetch?.type === 'BooleanLiteral' ? disableFetch.value
      : disableFetch?.type !== 'Identifier' || disableFetch.name !== 'disableWikidataFetch';
    const params = parameters?.type === 'TableConstructorExpression'
      ? parameters.fields.map(({ value }) => string(value)) : [string(parameters)];
    const plus = fields(options).blockedByPlus;
    return properties?.type === 'TableConstructorExpression'
      ? properties.fields.map(({ value }) => ({
        property: property(value), params, plus: plus?.type === 'BooleanLiteral' && plus.value, conditional,
      }))
      : [];
  }
  if (callee === 'fillWikidataParam') {
    const [, parameter, prop] = args(call);
    return [{
      property: property(prop), params: [string(parameter)], plus: false, conditional: false,
    }];
  }
  return [];
}

function fieldMappings(program: Program, websiteProperty: string): FieldMapping[] {
  const result: FieldMapping[] = [];
  const add = (id: string, params: string[], plus = false, conditional = false) => {
    if (id && params.length && params.every(Boolean)) {
      result.push({
        property: id, params, plus, conditional,
      });
    }
  };
  program.calls.forEach((entry) => {
    const call = entry.node;
    const callee = name(call.base);
    simpleFieldCall(call).forEach(({
      property: id, params, plus, conditional,
    }) => add(id, params, plus, conditional));
    if (callee === 'addLifeEvent') {
      const config = fields(args(call)[2]);
      add(property(config.placeProperty), [string(config.placeParam)]);
    }
    if (callee === 'renderTimeRange') {
      const config = fields(program.local(name(args(call)[1]), entry));
      Object.entries(config).forEach(([key, value]) => {
        if (key.endsWith('-ויקינתונים')) {
          add(property(value), [program.argument(config[key.slice(0, -'-ויקינתונים'.length)], entry)]);
        }
      });
    }
    if (callee === 'site' && call.base.type === 'MemberExpression') {
      const module = program.local(name(call.base.base), entry);
      const child = program.local(name(args(call)[0]), entry);
      if (module?.type === 'CallExpression' && name(module.base) === 'require'
        && string(module.arguments[0]) === `Module:${WEBSITE}` && child?.type === 'TableCallExpression') {
        add(websiteProperty, [program.argument(fields(fields(child.arguments).args)['1'], entry)]);
      }
    }
  });
  return result;
}

function propertyDefaults(program: Program) {
  return program.tree.flatMap(({ node }) => {
    if (node.type !== 'LocalStatement') return [];
    const fallback = alternative(node.init[0]);
    const prop = property(fallback?.right);
    if (!prop || fallback?.left.type !== 'IndexExpression') return [];
    return [{ variable: node.variables[0].name, arg: string(fallback.left.index), property: prop }];
  });
}

function navigationFields(program: Program): NavigationField[] {
  const defaults = propertyDefaults(program);
  return program.calls.flatMap((entry) => {
    const call = entry.node;
    const assignment = entry.parents.at(-1);
    if (name(call.base) !== 'getWikidataValue' || program.functionName(entry) !== 'render'
      || assignment?.type !== 'AssignmentStatement') return [];
    const previous = program.local(name(assignment.variables[0]), entry);
    const def = defaults.find(({ variable }) => variable === name(args(call)[1]));
    const seriesArg = program.argument(args(call)[2], entry);
    if (previous?.type !== 'IndexExpression' || previous.index.type !== 'NumericLiteral' || !def || !seriesArg) {
      return [];
    }
    return [{
      position: previous.index.value, propertyArg: def.arg, property: def.property, seriesArg,
    }];
  });
}

export function deriveLuaProfiles(sources: Record<string, string>): LuaProfiles {
  const base = readLua(sources, INFOBOX);
  const person = readLua(sources, PERSON);
  const website = readLua(sources, WEBSITE);
  const nav = readLua(sources, NAVIGATION);
  const timeRange = readLua(sources, TIME_RANGE);

  const header = base.calls.filter((entry) => name(entry.node.base) === 'getBestStatements'
    && base.functionName(entry) === 'standardTitle');
  const firstHeader = required(header[0], base.title);
  const nativeName = {
    param: required(base.argument(base.local('originName', firstHeader), firstHeader), base.title),
    properties: header.map(({ node }) => required(property(args(node)[1]), base.title)),
  };
  const imageProperty = required(base.calls.map(({ node }) => (
    node.type === 'TableCallExpression' && name(node.base) === 'getValueOrWikidataImage'
      ? property(alternative(fields(node.arguments).wikidataArg)?.right) : ''
  )).find(Boolean), base.title);
  const coordinateRule = required(base.calls.flatMap((entry) => {
    const call = entry.node;
    const prop = property(args(call)[0]);
    if (!prop || base.functionName(entry) !== 'fillMissingParamFromWikidata'
      || name(call.base) !== 'getPropertyByOptions') return [];
    const branch = entry.parents.findLast((parent): parent is ElseifClause => parent.type === 'ElseifClause'
      && parent.condition.type === 'BinaryExpression' && parent.condition.operator === '=='
      && name(parent.condition.left) === 'missingParam');
    const param = string((branch?.condition as BinaryExpression | undefined)?.right);
    return param ? [{ param, property: prop }] : [];
  })[0], base.title);
  const websiteCall = required(website.calls.find((entry) => website.functionName(entry) === 'site'
    && name(entry.node.base) === 'getBestStatements'), website.title);
  const websiteProperty = required(property(args(websiteCall.node)[1]), website.title);
  const suffix = '-ויקינתונים';
  const dates = propertyDefaults(timeRange).filter(({ arg }) => arg.endsWith(suffix));
  required(dates[0], timeRange.title);
  const navigation = navigationFields(nav);
  required(navigation[0], nav.title);
  const personFields = fieldMappings(person, websiteProperty);
  required(personFields[0], person.title);
  return {
    person: personFields,
    nativeName,
    imageProperty,
    coordinates: coordinateRule,
    dateDefaults: Object.fromEntries(dates.map(({ arg, property: prop }) => [arg.slice(0, -suffix.length), prop])),
    websiteProperty,
    navigation,
  };
}

export type LuaInspection = {
  dependencies: string[];
  properties: string[];
  fields: FieldMapping[];
  usesPersonDetails: boolean;
};

export function luaModuleName(raw: string): string | undefined {
  const title = raw.trim().replace(/[_\s]+/g, ' ');
  if (!title || /[{}[\]|<>#]/.test(title)) return undefined;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

const FETCH_PROPERTY_ARG = new Map([
  ['getBestStatements', 1], ['getAllStatements', 1],
  ['getPropertyByOptions', 0], ['getItem', 0], ['getImageLink', 0], ['WikidataSimpleFill', 2],
]);

const PROPERTY_LINK_FORMATTERS = new Set(['formatQuantity', 'formatEntity', 'getFemaleLabelForEntityId']);

function readModule(source: string, module: string) {
  const sources = { [modulePage(module)]: source };
  try {
    return readLua(sources, module);
  } catch {
    return readLua(sources, module, '5.2');
  }
}

export function inspectLuaModule(source: string, module: string): LuaInspection {
  const program = readModule(source, module);
  const dependencies = program.tree.flatMap(({ node }) => {
    if (node.type !== 'StringCallExpression' && node.type !== 'CallExpression') return [];
    if (!['require', 'loadData'].includes(name(node.base))) return [];
    const title = string(node.type === 'StringCallExpression' ? node.argument : node.arguments[0]);
    const prefix = /^(?:Module|יחידה):/i.exec(title);
    if (!prefix) return [];
    const dependency = luaModuleName(title.slice(prefix[0].length));
    return dependency ? [dependency] : [];
  });
  const declared = new Set(program.tree.flatMap(({ node }) => (
    node.type === 'FunctionDeclaration' ? [name(node.identifier)] : []
  )));
  const fieldsFound = program.calls.flatMap((entry) => {
    if (!declared.has(name(entry.node.base))) return [];
    const conditional = entry.parents.some(({ type }) => (
      type === 'IfClause' || type === 'ElseifClause' || type === 'ElseClause'
    ));
    return simpleFieldCall(entry.node).flatMap((mapping) => (
      mapping.property && mapping.params.length && mapping.params.every(Boolean)
        ? [{ ...mapping, conditional: conditional || mapping.conditional }]
        : []
    ));
  });
  const properties = program.calls.flatMap((entry) => {
    if (module === 'PropertyLink' && PROPERTY_LINK_FORMATTERS.has(program.functionName(entry))) return [];
    const callee = name(entry.node.base);
    const position = FETCH_PROPERTY_ARG.get(callee);
    if (position === undefined) return simpleFieldCall(entry.node).map(({ property: id }) => id).filter(Boolean);
    const expr = args(entry.node)[position];
    const id = property(expr?.type === 'Identifier' ? program.local(expr.name, entry) : expr);
    return id ? [id] : [];
  });
  const usesPersonDetails = program.calls.some((entry) => {
    const { base } = entry.node;
    if (base.type !== 'MemberExpression' || base.identifier.name !== 'addPersonDetails') return false;
    const imported = program.local(name(base.base), entry);
    return imported?.type === 'CallExpression' && name(imported.base) === 'require'
      && string(imported.arguments[0]) === `Module:${PERSON}`;
  });
  return {
    dependencies: [...new Set(dependencies)],
    fields: fieldsFound,
    properties: [...new Set(properties)],
    usesPersonDetails,
  };
}
