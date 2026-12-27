import { ReadError } from './errors.mjs';

const string = (maxLength = 500) => ({ type: 'string', minLength: 1, maxLength });
const choice = (...values) => ({ type: 'string', enum: values });
const limit = { type: 'integer', minimum: 1, maximum: 50 };
const revisionId = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const wiki = { ...string(31), description: 'Wikipedia language code, or wikidata, commons, meta, mediawiki. Default: he.' };
const continuation = {
  type: 'object',
  description: 'Exact continue object from the previous response for the same tool and arguments.',
  additionalProperties: { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }] },
};
const page = { title: string(), wiki };
const paged = { wiki, limit, continuation };
const tool = (description, properties, required, run) => ({
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  run,
});
const queries = {
  search_pages: tool('Search public wiki pages. Returns API results and continuation.',
    { query: string(), ...paged }, ['query'], (api, a) => api.query(a.wiki, {
      action: 'query', list: 'search', srsearch: a.query, srnamespace: '*', srlimit: a.limit,
      ...cursor(a, 'sroffset'),
    })),
  get_page: tool('Read the current wikitext and revision ID of an exact wiki title, following redirects.',
    page, ['title'], (api, a) => api.query(a.wiki, {
      action: 'query', prop: 'revisions|info', titles: a.title, redirects: '1',
      rvprop: 'ids|timestamp|content', rvslots: 'main',
    })),
  get_revisions: tool('Read public revision history (newest first).',
    { ...page, limit, continuation }, ['title'], (api, a) => api.query(a.wiki, {
      action: 'query', prop: 'revisions', titles: a.title, rvprop: 'ids|timestamp|user|comment|size|flags',
      rvlimit: a.limit, ...cursor(a, 'rvcontinue'),
    })),
  compare_revisions: tool('Compare two public revisions by ID.',
    { wiki, fromrev: revisionId, torev: revisionId }, ['fromrev', 'torev'], (api, a) => api.query(a.wiki, {
      action: 'compare', fromrev: a.fromrev, torev: a.torev, prop: 'ids|title|diff|size',
    })),
  get_backlinks: tool('List public pages linking to an exact title.',
    { ...page, limit, continuation }, ['title'], (api, a) => api.query(a.wiki, {
      action: 'query', list: 'backlinks', bltitle: a.title, bllimit: a.limit, ...cursor(a, 'blcontinue'),
    })),
  get_notifications: tool('Read the owner’s Echo notifications. Does not mark them read or seen.',
    { ...paged, status: choice('unread', 'read', 'all') }, [], (api, a) => api.query(a.wiki, {
      action: 'query', meta: 'notifications', notformat: 'model', notprop: 'list|count',
      notfilter: { unread: '!read', read: 'read', all: 'read|!read' }[a.status ?? 'unread'],
      notlimit: a.limit, ...cursor(a, 'notcontinue'),
    }, true)),
  get_watchlist: tool('Read recent changes to the owner’s watched pages; does not mark changes visited.',
    { ...paged, start: string(40), end: string(40) }, [], (api, a) => api.query(a.wiki, {
      action: 'query', list: 'watchlist', wlprop: 'ids|title|timestamp|user|comment|flags|sizes',
      wlallrev: '1', wllimit: a.limit, ...optional(a, 'start', 'wlstart'), ...optional(a, 'end', 'wlend'),
      ...cursor(a, 'wlcontinue'),
    }, true)),
  get_watched_pages: tool('Read the owner’s actual watchlist of page titles (not recent changes).',
    paged, [], (api, a) => api.query(a.wiki, {
      action: 'query', list: 'watchlistraw', wrlimit: a.limit, ...cursor(a, 'wrcontinue'),
    }, true)),
  get_wikidata_entity: tool('Read a Wikidata entity by its Q, P or L identifier.',
    { id: string(40) }, ['id'], (api, a) => api.query('wikidata', {
      action: 'wbgetentities', ids: a.id,
    })),
  query_wikidata: tool('Run a read-only SPARQL query on Wikidata Query Service. Use LIMIT for large results.',
    { query: string(8000) }, ['query'], (api, a) => api.sparql(a.query)),
  query_api: tool('Read public MediaWiki query modules with validated parameters. No login, edits or private modules.',
    {
      wiki, module: choice('info', 'revisions', 'categories', 'links', 'templates', 'extlinks',
        'categorymembers', 'embeddedin', 'usercontribs', 'recentchanges', 'logevents', 'allpages', 'search'),
      parameters: { type: 'object', additionalProperties: { type: 'string', maxLength: 2000 } },
    }, ['module', 'parameters'], (api, a) => api.query(a.wiki, publicQuery(a.module, a.parameters))),
};

function optional(args, key, param) {
  return args[key] === undefined ? {} : { [param]: args[key] };
}

function cursor(args, key) {
  const allowed = ['continue', key];
  const values = args.continuation ?? {};
  if (!Object.keys(values).every((name) => allowed.includes(name))) throw new ReadError('Invalid continuation key');
  return values;
}

const publicModules = {
  info: ['prop', 'titles|pageids|inprop|redirects'],
  revisions: ['prop', 'titles|pageids|rvprop|rvslots|rvlimit|rvstart|rvend|rvuser|rvdir|rvcontinue'],
  categories: ['prop', 'titles|pageids|clprop|cllimit|clcontinue'],
  links: ['prop', 'titles|pageids|plnamespace|pllimit|plcontinue'],
  templates: ['prop', 'titles|pageids|tlnamespace|tllimit|tlcontinue'],
  extlinks: ['prop', 'titles|pageids|ellimit|elcontinue'],
  categorymembers: ['list', 'cmtitle|cmnamespace|cmtype|cmprop|cmlimit|cmcontinue'],
  embeddedin: ['list', 'eititle|einamespace|eilimit|eicontinue'],
  usercontribs: ['list', 'ucuser|ucstart|ucend|ucnamespace|ucprop|uclimit|uccontinue'],
  recentchanges: ['list', 'rcstart|rcend|rcnamespace|rctype|rcprop|rclimit|rccontinue'],
  logevents: ['list', 'letype|leaction|letitle|leuser|lestart|leend|leprop|lelimit|lecontinue'],
  allpages: ['list', 'apnamespace|apprefix|apfrom|aplimit|apcontinue'],
  search: ['list', 'srsearch|srnamespace|srlimit|sroffset'],
};

function publicQuery(module, parameters) {
  const [type, keys] = publicModules[module];
  const allowed = ['continue', ...keys.split('|')];
  const defaults = Object.fromEntries(allowed.filter((key) => key.endsWith('limit')).map((key) => [key, '20']));
  if (!Object.entries(parameters).every(([key, value]) => allowed.includes(key)
    && (!key.endsWith('limit') || (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 50)))) {
    throw new ReadError('Unsupported query parameter or limit');
  }
  return { action: 'query', [type]: module, ...defaults, ...parameters };
}

function validate(value, schema) {
  if (schema.anyOf) {
    if (!schema.anyOf.some((candidate) => {
      try {
        validate(value, candidate);
        return true;
      } catch {
        return false;
      }
    })) throw new ReadError('Invalid continuation value');
    return;
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ReadError('Expected an object');
    if (schema.required?.some((key) => !Object.hasOwn(value, key))) throw new ReadError('Missing required argument');
    Object.entries(value).forEach(([key, v]) => {
      const property = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
      if (!property && !schema.additionalProperties) throw new ReadError('Unknown argument');
      validate(v, property ?? schema.additionalProperties);
    });
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length < (schema.minLength ?? 0)
      || value.length > (schema.maxLength ?? Infinity) || (schema.enum && !schema.enum.includes(value))) {
      throw new ReadError('Invalid string argument');
    }
  } else if (!Number.isSafeInteger(value) || value < schema.minimum || value > schema.maximum) {
    throw new ReadError('Invalid integer argument');
  }
}

export function listTools(scope) {
  return Object.entries(queries).map(([name, { description, inputSchema }]) => ({
    name, description, inputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    _meta: { securitySchemes: [{ type: 'oauth2', scopes: [scope] }] },
  }));
}

export async function callTool(api, name, args) {
  if (!Object.hasOwn(queries, name)) throw new ReadError('Unknown read-only tool');
  const { inputSchema, run } = queries[name];
  validate(args, inputSchema);
  const result = await run(api, { wiki: 'he', limit: 20, ...args });
  const text = JSON.stringify(result);
  if (Buffer.byteLength(text) > 750_000) throw new ReadError('Response too large; narrow the query or lower the limit');
  return { content: [{ type: 'text', text }] };
}
