import { jest } from '@jest/globals';
import { IWikiApi } from '../../bot/wiki/WikiApi';
import { Mocked } from './types';
import {
  FileWithGlobalUsage,
  FlowTopicListResponse,
  LogEvent, PageInfo, RecentChange, UserContribution, WikiPage,
  WikiRedirectData,
} from '../../bot/types';

export default function WikiApiMock(base: Partial<Mocked<IWikiApi>> = {}): Mocked<IWikiApi> {
  return {
    login: base.login ?? jest.fn<() => Promise<void>>(),
    getAuthenticatedUsername: base.getAuthenticatedUsername ?? jest.fn<IWikiApi['getAuthenticatedUsername']>(),
    request: base.request ?? jest.fn<(path: string, method?: string, data?: Record<string, any>) => Promise<any>>(),
    continueQuery:
      base.continueQuery ?? jest.fn<(path: string,
        resultConverterCallback?: (result: any) => any,
        baseContinue?: Record<string, any>
      ) => AsyncGenerator<any, any, unknown>
      >(),
    recursiveSubCategories: base.recursiveSubCategories
      ?? jest.fn<(category: string, limit?: number) => AsyncGenerator<WikiPage, void, void>>(),
    backlinksTo:
      base.backlinksTo
      ?? jest.fn<(target: string, namespace?: string) => AsyncGenerator<WikiPage[], void, void>>(),
    getPage: base.getPage ?? jest.fn<IWikiApi['getPage']>(),
    registeredUsers: base.registeredUsers ?? jest.fn<IWikiApi['registeredUsers']>(),
    userPageRedirects: base.userPageRedirects ?? jest.fn<IWikiApi['userPageRedirects']>(),
    articleContent:
      base.articleContent
      ?? jest.fn<(title: string) => Promise<any>>(),
    articleContentAt: base.articleContentAt ?? jest.fn<IWikiApi['articleContentAt']>(),
    pagesContent: base.pagesContent ?? jest.fn<IWikiApi['pagesContent']>(),
    templateData: base.templateData ?? jest.fn<IWikiApi['templateData']>(),
    externalUrl:
      base.externalUrl
      ?? jest.fn<(link: string, protocol?: string, namespace?: string) => AsyncGenerator<WikiPage[], void, void>>(),
    info: base.info ?? jest.fn<(titles: string[]) => Promise<PageInfo[]>>(),
    purge: base.purge ?? jest.fn<(titles: string[]) => Promise<any>>(),
    rollback: base.rollback ?? jest.fn<(title: string, user: string, summary: string) => Promise<any>>(),
    undo:
      base.undo
      ?? jest.fn<(title: string, summary: string, revision: number) => Promise<any>>(),
    categroyPages:
      base.categroyPages
      ?? jest.fn<(category: string, limit?: number) => AsyncGenerator<WikiPage[], void, void>>(),
    protect:
      base.protect
      ?? jest.fn<(title: string, protections: string, expiry: string, reason: string) => Promise<any>>(),
    deletePage:
      base.deletePage
      ?? jest.fn<(title: string, reason: string) => Promise<any>>(),
    getArticlesWithTemplate:
      base.getArticlesWithTemplate
      ?? jest.fn<(templateName: string,
        continueObject?: Record<string, string>, prefix?: string, namespace?: string
      ) => AsyncGenerator<WikiPage[], void, void>>(),
    search:
      base.search
      ?? jest.fn<(text: string, exact?: boolean, namespace?: string) => AsyncGenerator<WikiPage[], void, void>>(),
    userContributes:
      base.userContributes
      ?? jest.fn<(user: string, startTime: Date, endTime: Date, limit?: number
      ) => AsyncGenerator<UserContribution[], void, void>>(),
    listCategory: base.listCategory ?? jest.fn<(category: string, limit?: number, type?: string
    ) => AsyncGenerator<WikiPage[], void, void>>(),
    categoriesStartsWith:
      base.categoriesStartsWith
      ?? jest.fn<(prefix: string) => AsyncGenerator<WikiPage[], void, void>>(),
    fileUsage:
      base.fileUsage
      ?? jest.fn<(pageIds: string[], limit?: number) => AsyncGenerator<WikiPage[], void, void>>(),
    getWikiDataItem:
      base.getWikiDataItem
      ?? jest.fn<(title: string) => Promise<string | undefined>>(),
    getArticleRevisions:
      base.getArticleRevisions
      ?? jest.fn<IWikiApi['getArticleRevisions']>(),
    logs:
      base.logs
      ?? jest.fn<(type: string, namespaces: number[], endTimestamp: string, limit?: number) =>
        AsyncGenerator<LogEvent[], void, void>>(),
    getLatestPageMove:
      base.getLatestPageMove
      ?? jest.fn<IWikiApi['getLatestPageMove']>(),
    movePage:
      base.movePage
      ?? jest.fn<IWikiApi['movePage']>(),
    edit:
      base.edit
      ?? jest.fn<(articleTitle: string,
        summary: string,
        content: string,
        baseRevId: number,
        newSectionTitle?: string,
        edit?: boolean
      ) => Promise<any>>(),
    create:
      base.create
      ?? jest.fn<(articleTitle: string, summary: string, content: string, minor?: boolean) => Promise<any>>(),
    categroyTitles:
      base.categroyTitles
      ?? jest.fn<(category: string, limit?: number, namespace?: string) => AsyncGenerator<WikiPage[], void, void>>(),
    getRedirecTarget: base.getRedirecTarget
      ?? jest.fn<(title: string) => Promise<{ page?: WikiPage, redirect?: WikiRedirectData }>>(),
    getRedirectsFrom: base.getRedirectsFrom
      ?? jest.fn<(namespace: number, toNamespace: number, limit?: number, templates?: string, categories?: string) =>
        AsyncGenerator<WikiPage[], void, void>>(),
    getRedirectsTo: base.getRedirectsTo
      ?? jest.fn<(toNamespace: number, limit?: number, templates?: string, categories?: string) =>
        AsyncGenerator<WikiPage[], void, void>>(),
    markRead: base.markRead ?? jest.fn<() => Promise<any>>(),
    getNotifications: base.getNotifications ?? jest.fn<() => Promise<any>>(),
    addComment: base.addComment
      ?? jest.fn<(page: string, summary: string, content: string, commentid: string) => Promise<any>>(),
    allPages: base.allPages ?? jest.fn<IWikiApi['allPages']>(),
    getParsedContent: base.getParsedContent ?? jest.fn<(title: string) => Promise<string>>(),
    getUserGroups: base.getUserGroups ?? jest.fn<(username: string) => Promise<string[]>>(),
    recentChanges: base.recentChanges ?? jest.fn<(namespaces: number[], endTimestamp: string, limit?: number,
      type?: string, props?: string
    ) => AsyncGenerator<RecentChange[], void, void>>(),
    filesWithGlobalUsage: base.filesWithGlobalUsage
      ?? jest.fn<(category: string, site?: string, type?: string, limit?: number) =>
        AsyncGenerator<FileWithGlobalUsage[], void, void>>(),
    searchPages: base.searchPages
      ?? jest.fn<(searchText: string, namespaces?: number[], limit?: number) =>
        AsyncGenerator<WikiPage[], void, void>>(),
    viewFlowTopicList: base.viewFlowTopicList ?? jest.fn<(title: string) => Promise<FlowTopicListResponse>>(),

  };
}
