import {
  LogEvent,
  RecentChange,
  Revision,
  UserContribution,
  WikiPage,
  FileWithGlobalUsage,
  WikiRedirectData,
  EditResponse,
  PageInfo,
  FlowTopicListResponse,
} from '../types';
import { contentFromPage, objectToFormData } from '../utilities';
import BaseWikiApi, { defaultConfig } from './BaseWikiApi';

type RegisteredUser = { name: string; registration: string | null };
export type TemplateDataPage = {
  title: string;
  missing?: string | boolean;
  params?: unknown;
  maps?: { wikidata?: Record<string, string> };
};
type RevisionFilters = { user?: string; since?: Date; startRevisionId?: number; endRevisionId?: number };
type MoveOptions = { moveTalk?: boolean; watchlist?: 'nochange' };

export interface IWikiApi {
  login(): Promise<void>;
  getAuthenticatedUsername(): Promise<string>;
  request(path: string, method?: string, data?: Record<string, any>): Promise<any>;
  continueQuery(path: string, resultSelector?: (result: any) => any[], continueObject?: Record<string, string>):
    AsyncGenerator<any, void, void>;
  recursiveSubCategories(category: string, limit?: number): AsyncGenerator<WikiPage, void, void>;
  backlinksTo(target: string, namespace?: string): AsyncGenerator<WikiPage[], void, void>;
  edit(
    articleTitle: string, summary: string, content: string, baseRevId: number, newSectionTitle?: string, minor?: boolean
  ): Promise<EditResponse>;
  create(
    articleTitle: string, summary: string, content: string, minor?: boolean
  ): Promise<any>;
  getPage(title: string): Promise<WikiPage>;
  registeredUsers(usernames: string[]): Promise<RegisteredUser[]>;
  userPageRedirects(usernames: string[]): Promise<Map<string, string>>;
  articleContent(title: string): Promise<{ content: string, revid: number }>;
  articleContentAt(title: string, date: Date): Promise<{ content: string, revid: number } | null>;
  pagesContent(titles: string[]): Promise<Record<string, string>>;
  templateData(titles: string[]): Promise<Record<string, TemplateDataPage>>;
  externalUrl(link: string, protocol?: string, namespace?: string): AsyncGenerator<WikiPage[], void, void>;
  info(titles: string[]): Promise<PageInfo[]>;
  purge(titles: string[]): Promise<any>;
  rollback(title: string, user: string, summary: string): Promise<any>;
  undo(title: string, summary: string, revision: number): Promise<any>;
  categroyPages(category: string, limit?: number): AsyncGenerator<WikiPage[], void, void>;
  categroyTitles(category: string, limit?: number, namespace?: string): AsyncGenerator<WikiPage[], void, void>;
  protect(title: string, protections: string, expiry: string, reason: string): Promise<any>;
  deletePage(title: string, reason: string): Promise<any>;
  getArticlesWithTemplate(
    templateName: string, continueObject?: Record<string, string>, prefix?: string, namespace?: string
  ): AsyncGenerator<WikiPage[], void, void>;
  search(text: string, exact?: boolean, namespace?: string): AsyncGenerator<WikiPage[], void, void>;
  searchPages(searchText: string, namespaces?: number[], limit?: number): AsyncGenerator<WikiPage[], void, void>;
  getRedirectsFrom(namespace: number, toNamespace: number, limit?: number, templates?: string, categories?: string):
    AsyncGenerator<WikiPage[], void, void>;
  userContributes(
    user: string, startTime: Date, endTime: Date, limit?: number
  ): AsyncGenerator<UserContribution[], void, void>;
  listCategory(category: string, limit?: number, type?: string): AsyncGenerator<WikiPage[], void, void>;
  categoriesStartsWith(prefix: string): AsyncGenerator<WikiPage[], void, void>;
  fileUsage(pageIds: string[], limit?: number): AsyncGenerator<WikiPage[], void, void>;
  filesWithGlobalUsage(
    category: string, site?: string, type?: string, limit?: number
  ): AsyncGenerator<FileWithGlobalUsage[], void, void>;
  getWikiDataItem(title: string): Promise<string | undefined>;
  recentChanges(
    namespaces: number[], endTimestamp: string, limit?: number, type?: string, props?: string
  ): AsyncGenerator<RecentChange[], void, void>;
  getArticleRevisions(title: string, limit: number, props?: string, filters?: RevisionFilters):
    AsyncGenerator<Revision[], void, void>;
  logs(
    type: string, namespaces: number[], endTimestamp: string, limit?: number
  ): AsyncGenerator<LogEvent[], void, void>;
  getLatestPageMove(title: string): Promise<LogEvent | undefined>;
  movePage(from: string, to: string, reason: string, options?: MoveOptions): Promise<void>;
  getRedirecTarget: (title: string) => Promise<{
    page?: WikiPage, redirect?: WikiRedirectData
  }>;
  markRead(): Promise<any>;
  getNotifications(readStatus?: string): Promise<any>;
  addComment(page: string, summary: string, content: string, commentid: string): Promise<any>;
  allPages(namespace?: number, from?: string, prefix?: string): AsyncGenerator<WikiPage[], void, void>;
  getParsedContent(title: string): Promise<string>;
  getRedirectsTo(toNamespace: number, limit?: number, templates?: string, categories?: string):
    AsyncGenerator<WikiPage[], void, void>;
  getUserGroups(username: string): Promise<string[]>;
  viewFlowTopicList(title: string): Promise<FlowTopicListResponse>;
}

export default function WikiApi(baseWikiApi = BaseWikiApi(defaultConfig)): IWikiApi {
  let token: string;
  const editRights = baseWikiApi.assertBot ? '&assert=bot&bot=true' : '&assert=user';

  async function init() {
    token = await baseWikiApi.login();
  }
  const tokenPromise = init();

  function login() {
    return tokenPromise;
  }

  async function request(path: string, method?: string, data?: Record<string, any>): Promise<any> {
    await tokenPromise;
    return baseWikiApi.request(path, method, data);
  }

  async function getAuthenticatedUsername(): Promise<string> {
    const result = await request('?action=query&meta=userinfo&assert=user&format=json');
    const name: unknown = result.query?.userinfo?.name;
    if (typeof name !== 'string' || !name) {
      throw new Error('MediaWiki did not return the authenticated username');
    }
    return name;
  }

  async function markRead(section = 'message') {
    return request(`?action=echomarkread&format=json&all=1&sections=${section}`, 'post', objectToFormData({
      token,
    }));
  }

  async function getNotifications(readStatus = '!read') {
    return request(`?action=query&meta=notifications&format=json&notformat=model&notfilter=${readStatus}`);
  }

  async function addComment(page: string, summary: string, content: string, commentid: string) {
    return request('?action=discussiontoolsedit&format=json', 'post', objectToFormData({
      token,
      paction: 'addcomment',
      page,
      summary,
      wikitext: content,
      commentid,
    }));
  }
  async function* allPages(namespace = 0, from = '', prefix = '') {
    const props = encodeURIComponent('revisions');
    const rvprops = encodeURIComponent('content|ids');
    const pageFilter = prefix
      ? `&gaplimit=50&gapfilterredir=nonredirects&gapprefix=${encodeURIComponent(prefix)}`
      : '&gaplimit=500';
    const path = `?action=query&format=json&generator=allpages&gapnamespace=${namespace}${pageFilter}${from ? `&gapfrom=${encodeURIComponent(from)}` : ''}`
      + `&prop=${props}`
      + `&rvprop=${rvprops}&rvslots=*`;

    yield* baseWikiApi.continueQuery(path, (result) => Object.values(result?.query?.pages ?? {}));
  }

  async function getWikiDataItem(title: string): Promise<string | undefined> {
    const path = `?action=query&format=json&prop=pageprops&titles=${encodeURIComponent(title)}`;
    const result = await request(path);
    const res: Record<string, Partial<WikiPage>> = result.query.pages;

    return Object.values(res)[0]?.pageprops?.wikibase_item;
  }

  async function* getArticlesWithTemplate(
    templateName: string,
    continueObject?: Record<string, string>,
    prefix = 'תבנית',
    namespace = '0',
  ): AsyncGenerator<WikiPage[], void, void> {
    const template = encodeURIComponent(`${prefix ? `${prefix}:` : ''}${templateName}`);
    const props = encodeURIComponent('revisions');
    const rvprops = encodeURIComponent('content|ids');
    const path = '?action=query&format=json'
      // Pages with template
      + `&generator=embeddedin&geinamespace=${namespace}&geilimit=50&geititle=${template}`
      + `&prop=${props}`
      // Get content of page
      + `&rvprop=${rvprops}&rvslots=*`;
    yield* baseWikiApi.continueQuery(
      path,
      (result) => Object.values(result?.query?.pages ?? {}),
      continueObject,
    );
  }

  async function* backlinksTo(target: string, namespace = '0') {
    const rvProps = encodeURIComponent('content|ids');
    const path = `?action=query&format=json&generator=backlinks&gblnamespace=${namespace}&gbltitle=${encodeURIComponent(target)}&gbllimit=500`
      + `&gblfilterredir=nonredirects&prop=revisions&rvprop=${rvProps}&rvslots=*`;
    yield* baseWikiApi.continueQuery(path, (result) => Object.values(result?.query?.pages ?? {}));
  }

  async function edit(
    articleTitle: string,
    summary: string,
    content: string,
    baseRevId: number,
    newSectionTitle?: string,
    minor = false,
  ) {
    const data: Record<string, string> = {
      title: articleTitle, text: content, token, summary, baserevid: baseRevId.toString(),
    };
    if (newSectionTitle) {
      data.sectiontitle = newSectionTitle;
      data.section = 'new';
    }

    return request(`?action=edit&format=json${editRights}&nocreate=true${minor ? '&minor=true' : ''}`, 'post', objectToFormData(data));
  }

  async function viewFlowTopicList(pageTitle: string) {
    return request(`?action=flow&format=json&submodule=view-topiclist&page=${encodeURIComponent(pageTitle)}`, 'GET');
  }

  async function create(
    articleTitle: string,
    summary: string,
    content: string,
    minor = false,
  ) {
    const data: Record<string, string> = {
      title: articleTitle, text: content, token, summary, createonly: 'true',
    };

    return request(`?action=edit&format=json${editRights}${minor ? '&minor=true' : ''}`, 'post', objectToFormData(data));
  }

  async function getPage(title: string): Promise<WikiPage> {
    const path = `?action=query&format=json&prop=info%7Crevisions&rvprop=content%7Cids%7Cuser&rvslots=main&titles=${encodeURIComponent(title)}`;
    const result = await request(path);
    const [page] = Object.values(result.query.pages as Record<string, WikiPage>);
    return page;
  }

  async function userPageRedirects(usernames: string[]): Promise<Map<string, string>> {
    const redirects = new Map<string, string>();
    const userTitle = /^(?:משתמש|משתמשת|User):(.+)$/iu;
    for (let index = 0; index < usernames.length; index += 50) {
      const batch = usernames.slice(index, index + 50);
      const titles = batch.map((name) => `משתמש:${name}`);
      const result = await request(`?action=query&format=json&redirects=1&titles=${encodeURIComponent(titles.join('|'))}`);
      const originals = new Map(titles.map((title, i) => [title, batch[i]]));
      const normalized = result.query?.normalized as { from: string; to: string }[] | undefined;
      normalized?.forEach(({ from, to }) => {
        const original = originals.get(from);
        if (original) originals.set(to, original);
      });
      const entries = result.query?.redirects as { from: string; to: string; tofragment?: string }[] | undefined;
      entries?.forEach(({ from, to, tofragment }) => {
        const source = originals.get(from);
        const target = userTitle.exec(to)?.[1];
        if (source && target && !tofragment) redirects.set(source, target);
      });
    }
    return redirects;
  }

  async function registeredUsers(usernames: string[]): Promise<RegisteredUser[]> {
    const registered: RegisteredUser[] = [];
    for (let index = 0; index < usernames.length; index += 50) {
      const batch = encodeURIComponent(usernames.slice(index, index + 50).join('|'));
      const result = await request(`?action=query&format=json&list=users&usprop=registration&ususers=${batch}`);
      const { users } = result.query as { users: (RegisteredUser & { userid?: number })[] };
      registered.push(...users.filter((user) => user.userid).map(({ name, registration }) => ({ name, registration })));
    }
    return registered;
  }

  async function articleContent(
    title: string,
  ): Promise<{ content: string, revid: number }> {
    const props = encodeURIComponent('content|ids');
    const path = `?action=query&format=json&rvprop=${props}&rvslots=*&prop=revisions&titles=${encodeURIComponent(title)}`;
    const result = await request(path);
    const wikiPages: Record<string, WikiPage> = result.query.pages;

    const { content, revid } = contentFromPage(Object.values(wikiPages)[0]);
    if (!revid) {
      throw new Error(`No revid for ${title}`);
    }

    return {
      content: content ?? '',
      revid,
    };
  }

  async function articleContentAt(
    title: string,
    date: Date,
  ): Promise<{ content: string, revid: number } | null> {
    const props = encodeURIComponent('content|ids|timestamp');
    const path = '?action=query&format=json&prop=revisions'
      + `&rvprop=${props}&rvslots=main&rvlimit=1&rvdir=older`
      + `&rvstart=${encodeURIComponent(date.toISOString())}&titles=${encodeURIComponent(title)}`;
    const result = await request(path);
    const wikiPages: Record<string, WikiPage> = result.query?.pages ?? {};
    const revision = Object.values(wikiPages)[0]?.revisions?.[0];
    if (!revision?.revid) {
      return null;
    }

    return {
      content: revision.slots?.main['*'] ?? '',
      revid: revision.revid,
    };
  }

  async function pagesContent(titles: string[]): Promise<Record<string, string>> {
    const contents: Record<string, string> = {};
    for (let index = 0; index < titles.length; index += 50) {
      const batch = encodeURIComponent(titles.slice(index, index + 50).join('|'));
      const path = `?action=query&format=json&prop=revisions&rvprop=content%7Cids&rvslots=main&titles=${batch}`;
      const result = await request(path);
      const pages: Record<string, WikiPage> = result.query?.pages ?? {};
      for (const page of Object.values(pages)) {
        contents[page.title] = contentFromPage(page).content ?? '';
      }
    }
    return contents;
  }

  async function templateData(titles: string[]): Promise<Record<string, TemplateDataPage>> {
    const data: Record<string, TemplateDataPage> = {};
    for (let index = 0; index < titles.length; index += 50) {
      const batch = encodeURIComponent(titles.slice(index, index + 50).join('|'));
      const path = `?action=templatedata&format=json&includeMissingTitles=1&titles=${batch}`;
      const result = await request(path);
      const pages: Record<string, TemplateDataPage> = result.pages ?? {};
      for (const page of Object.values(pages)) {
        data[page.title] = page;
      }
    }
    return data;
  }

  async function* getArticleRevisions(
    title: string,
    limit: number,
    props = 'content|user|size|comment',
    {
      user, since, startRevisionId, endRevisionId,
    }: RevisionFilters = {},
  ): AsyncGenerator<Revision[], void, void> {
    const encodedProps = encodeURIComponent(props);
    const batchLimit = Math.min(500, limit);
    const params = new URLSearchParams();
    if (user) params.set('rvuser', user);
    if (since) params.set('rvend', since.toISOString());
    if (startRevisionId != null) params.set('rvstartid', String(startRevisionId));
    if (endRevisionId != null) params.set('rvendid', String(endRevisionId));
    const path = `?action=query&format=json&rvslots=*&prop=revisions&titles=${encodeURIComponent(title)}&rvlimit=${batchLimit}&rvprop=${encodedProps}&${params}`;

    yield* baseWikiApi.continueQuery(
      path,
      (result) => {
        const pages = result.query?.pages;
        if (result.query?.interwiki) {
          console.log(`${title} interwiki`, result.query.interwiki);
        }
        const page = Object.values(pages ?? {})[0] as any;
        return page?.revisions ?? [];
      },
    );
  }

  async function* externalUrl(link: string, protocol: string = 'https', namespace = '0') {
    const props = encodeURIComponent('revisions');
    const rvprops = encodeURIComponent('content|ids');
    const path = '?action=query&format=json&'
      + `generator=exturlusage&geuprotocol=${protocol}&geunamespace=${encodeURIComponent(namespace)}&geuquery=${encodeURIComponent(link)}&geulimit=100`
      + `&prop=${props}`
      + `&rvprop=${rvprops}&rvslots=*`;
    yield* baseWikiApi.continueQuery(
      path,
      (result) => Object.values(result?.query?.pages ?? {}),
    );
  }

  async function* searchPages(
    searchText: string,
    namespaces: number[] = [0],
    limit = 500,
  ) {
    const ns = namespaces.join('|');
    const path = '?action=query&format=json'
      + `&generator=search&gsrsearch=${encodeURIComponent(searchText)}`
      + `&gsrnamespace=${ns}`
      + `&gsrlimit=${Math.min(limit, 500)}`
      + '&gsrsort=title_natural_asc'
      + '&prop=info';

    yield* baseWikiApi.continueQuery(path, (result) => Object.values(result?.query?.pages ?? {}));
  }

  async function* search(text: string, exact = false, namespace = '0') {
    const props = encodeURIComponent('revisions');
    const rvprops = encodeURIComponent('content|ids');

    const path = `?action=query&generator=search&format=json&gsrnamespace=${namespace}&gsrsearch=${encodeURIComponent(text)}&gsrlimit=50&${exact ? 'gsrwhat=nearmatch' : ''}`
      + `&prop=${props}`
      + `&rvprop=${rvprops}&rvslots=*`;

    yield* baseWikiApi.continueQuery(path, (result) => Object.values(result?.query?.pages ?? {}));
  }

  async function* getRedirectsFrom(namespace: number, toNamespace: number, limit = 100, templates = '', categories = '') {
    const props = encodeURIComponent('links|templates|categories|revisions');
    const template = encodeURIComponent(templates);
    const templateString = template ? `&tltemplates=${template}&tllimit=${limit}` : '';
    const category = encodeURIComponent(categories);
    const categoryString = category ? `&clcategories=${category}&cllimit=${limit}` : '';
    const path = `?action=query&format=json&generator=allpages&gapfilterredir=redirects&gaplimit=${limit}&gapnamespace=${namespace}`
      + `&prop=${props}&plnamespace=${toNamespace}&pllimit=${limit}&rvprop=timestamp${templateString}${categoryString}`;
    yield* baseWikiApi.continueQuery(path, (result) => Object.values(result?.query?.pages ?? {}));
  }

  async function* getRedirectsTo(toNamespace: number, limit = 100, templates = '', categories = '') {
    const props = encodeURIComponent('links|templates|categories|revisions');
    const template = encodeURIComponent(templates);
    const templateString = template ? `&tltemplates=${template}&tllimit=${limit}` : '';
    const category = encodeURIComponent(categories);
    const categoryString = category ? `&clcategories=${category}&cllimit=${limit}` : '';
    const path = `?action=query&format=json&generator=allredirects&garlimit=${limit}&garnamespace=${toNamespace}`
      + `&prop=${props}${templateString}${categoryString}&pllimit=${limit}&rvprop=timestamp`;
    yield* baseWikiApi.continueQuery(path, (result) => Object.values(result?.query?.pages ?? {}));
  }

  async function info(titles: string[]) {
    if (titles.length > 500) {
      throw new Error('Too many titles');
    }
    const props = encodeURIComponent('protection');
    const encodedTitles = encodeURIComponent(titles.join('|'));
    const path = `?action=query&format=json&prop=info&inprop=${props}&titles=${encodedTitles}`;
    const result = await request(path);
    const res: Record<string, PageInfo> = result.query?.pages ?? {};
    return Object.values(res);
  }

  async function purge(titles: string[]) {
    if (titles.length > 500) {
      throw new Error('Too many titles');
    }
    return request('?action=purge&format=json', 'post', objectToFormData({
      titles: titles.join('|'),
    }));
  }

  async function rollback(title: string, user: string, summary: string) {
    const { rollbacktoken } = await baseWikiApi.getToken('rollback');
    const path = '?action=rollback&format=json';

    return request(path, 'post', objectToFormData({
      token: rollbacktoken,
      summary,
      user,
      title,
      markbot: true,
    }));
  }

  async function undo(title: string, summary: string, revision: number) {
    const path = '?action=edit&format=json';

    return request(path, 'post', objectToFormData({
      token,
      summary,
      title,
      undo: revision,
      bot: true,
    }));
  }

  async function* userContributes(user: string, startTime: Date, endTime: Date, limit = 500) {
    const props = encodeURIComponent('title|ids|comment|sizediff');
    const path = `?action=query&format=json&list=usercontribs&ucuser=${encodeURIComponent(user)}&uclimit=${limit}&ucprop=${props}`
      + `&ucstart=${endTime.toISOString()}&ucend=${startTime.toISOString()}`;
    yield* baseWikiApi.continueQuery(path, (result) => Object.values(result?.query?.usercontribs ?? {}));
  }

  async function* listCategory(category: string, limit = 500, type = 'page|subcat|file') {
    const props = encodeURIComponent('title|sortkeyprefix');
    const path = `?action=query&format=json&list=categorymembers&cmtype=${encodeURIComponent(type)}&cmtitle=Category:${encodeURIComponent(category)}&cmlimit=${limit}&cmprop=${props}`;
    yield* baseWikiApi.continueQuery(path, (result) => Object.values(
      result?.query?.categorymembers ?? {},
    ));
  }

  async function* recursiveSubCategories(
    category: string,
    limit = 500,
    seen = new Set<string>(),
  ): AsyncGenerator<WikiPage, void, void> {
    const generator = listCategory(category, limit, 'subcat');

    for await (const subCategory of generator) {
      for (const page of subCategory) {
        const title = page.title.replace(/^(Category|קטגוריה):/i, '');
        if (!seen.has(title)) {
          seen.add(title);
          yield page;
          yield* recursiveSubCategories(title, limit, seen);
        }
      }
    }
  }

  async function* categroyPages(category: string, limit = 50) {
    const rvprops = encodeURIComponent('content|size|ids');
    const props = encodeURIComponent('title|sortkeyprefix');
    const path = `?action=query&format=json&generator=categorymembers&gcmtitle=Category:${encodeURIComponent(category)}&gcmlimit=${limit}&gcmprop=${props}`
      + `&prop=revisions&rvprop=${rvprops}&rvslots=*`;

    yield* baseWikiApi.continueQuery(path, (result) => Object.values(result?.query?.pages ?? {}));
  }

  async function* categroyTitles(category: string, limit = 50, namespace = '*') {
    const props = encodeURIComponent('title|sortkeyprefix');
    const path = `?action=query&format=json&list=categorymembers&cmnamespace=${namespace}&cmtitle=Category:${encodeURIComponent(category)}&cmlimit=${limit}&cmprop=${props}`;

    yield* baseWikiApi.continueQuery(path, (result) => Object.values(result?.query?.categorymembers ?? {}));
  }

  async function* categoriesStartsWith(prefix: string) {
    const path = `?action=query&format=json&list=allcategories&acprop=size&acprefix=${encodeURIComponent(prefix)}&aclimit=5000`;
    yield* baseWikiApi.continueQuery(path, (result) => Object.values(result?.query?.allcategories ?? {}));
  }

  async function* fileUsage(pageIds: string[], limit = 500) {
    const props = encodeURIComponent('title|ids');
    const pageIdsString = encodeURIComponent(pageIds.join('|'));
    const path = `?action=query&format=json&list=fileusage&fuprop=${props}&fulimit=${limit}&pageids=${pageIdsString}`;

    yield* baseWikiApi.continueQuery(path);
  }

  async function* filesWithGlobalUsage(
    category: string,
    site?: string,
    type = 'file',
    limit = 500,
  ) {
    const encodedType = encodeURIComponent(type);
    const siteParam = site ? `&gusite=${encodeURIComponent(site)}` : '';
    const path = `?action=query&format=json&generator=categorymembers&gcmtitle=Category:${encodeURIComponent(category)}`
      + `&gcmtype=${encodedType}&gcmlimit=${limit}&prop=globalusage`
      + `${siteParam}`;

    yield* baseWikiApi.continueQuery(
      path,
      (result) => Object.values(result?.query?.pages ?? {}),
    );
  }

  async function protect(title: string, protections: string, expiry: string, reason: string) {
    return request('?action=protect&format=json&assert=bot', 'post', objectToFormData({
      title, token, expiry, reason, protections,
    }));
  }

  async function deletePage(title: string, reason: string) {
    const queryDetails = {
      method: 'post',
      data: objectToFormData({
        title, token, reason,
      }),
      url: '?action=delete&format=json&assert=bot',
    };
    return request(queryDetails.url, queryDetails.method, queryDetails.data);
  }

  async function* recentChanges(
    namespaces: number[],
    endTimestamp: string,
    limit = 500,
    type = 'edit|new',
    props = 'title|sizes',
  ) {
    const path = `?action=query&format=json&list=recentchanges&rcprop=${encodeURIComponent(props)}&rcnamespace=${namespaces.join('|')}&rctype=${encodeURIComponent(type)}&rcshow=!bot&rclimit=${limit}&rcend=${endTimestamp}`;
    yield* baseWikiApi.continueQuery(path, (result) => Object.values(
      result?.query?.recentchanges ?? {},
    ));
  }

  async function* logs(type: string, namespaces: number[], endTimestamp: string, limit = 100) {
    for (const namespace of namespaces) {
      const path = `?action=query&format=json&list=logevents&letype=${encodeURIComponent(type)}&lenamespace=${namespace}&leend=${endTimestamp}&lelimit=${limit}`;
      yield* baseWikiApi.continueQuery(path, (result) => Object.values(
        result?.query?.logevents ?? {},
      ));
    }
  }

  async function getLatestPageMove(title: string): Promise<LogEvent | undefined> {
    const path = '?action=query&format=json&list=logevents&letype=move&lelimit=1&leprop=user%7Ccomment%7Cdetails'
      + `&letitle=${encodeURIComponent(title)}`;
    const result = await request(path);
    return result.query?.logevents?.[0];
  }

  async function movePage(from: string, to: string, reason: string, options: MoveOptions = {}) {
    const moveTalk = options.moveTalk === false ? '' : '&movetalk=true';
    const watchlist = options.watchlist ? `&watchlist=${options.watchlist}` : '';
    return request(`?action=move&format=json${moveTalk}${watchlist}`, 'post', objectToFormData({
      from, to, token, reason,
    }));
  }

  async function getRedirecTarget(title: string) {
    const res = await request(`?action=query&format=json&redirects=1&titles=${encodeURIComponent(title)}`);
    const page = Object.values(res.query.pages ?? {})[0] as WikiPage ?? null;
    const redirect = res.query.redirects?.[0] ?? null;
    return {
      page,
      redirect,
    };
  }

  async function getParsedContent(title: string) {
    const res = await request(`?action=parse&format=json&page=${encodeURIComponent(title)}`);
    return res.parse.text['*'];
  }

  async function getUserGroups(username: string): Promise<string[]> {
    const path = `?action=query&format=json&list=users&usprop=groups&ususers=${encodeURIComponent(username)}`;
    const result = await request(path);
    return result?.query?.users?.[0]?.groups ?? [];
  }

  return {
    login,
    getAuthenticatedUsername,
    request: baseWikiApi.request,
    continueQuery: baseWikiApi.continueQuery,
    recursiveSubCategories,
    backlinksTo,
    articleContent,
    articleContentAt,
    pagesContent,
    templateData,
    getPage,
    registeredUsers,
    userPageRedirects,
    externalUrl,
    categroyTitles,
    info,
    purge,
    markRead,
    rollback,
    undo,
    categroyPages,
    protect,
    deletePage,
    getArticlesWithTemplate,
    search,
    searchPages,
    getRedirectsFrom,
    getRedirectsTo,
    userContributes,
    listCategory,
    categoriesStartsWith,
    fileUsage,
    getWikiDataItem,
    getArticleRevisions,
    logs,
    getLatestPageMove,
    movePage,
    getRedirecTarget,
    edit,
    create,
    getNotifications,
    addComment,
    allPages,
    getParsedContent,
    getUserGroups,
    recentChanges,
    filesWithGlobalUsage,
    viewFlowTopicList,
  };
}
