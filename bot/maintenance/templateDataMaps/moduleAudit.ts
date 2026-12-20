import type { IWikiApi } from '../../wiki/WikiApi';
import {
  inspectLuaModule, LuaInspection, modulePage,
} from './luaProfiles';

export type LuaAudit = {
  modules: Map<string, LuaInspection>;
  unavailable: string[];
};

export async function loadLuaAudit(
  api: Pick<IWikiApi, 'pagesContent'>,
  modules: string[],
  available: Record<string, string>,
): Promise<LuaAudit> {
  const scanned = new Map<string, LuaInspection>();
  const unavailable = new Set<string>();
  let pending = [...new Set(modules)];

  while (pending.length) {
    const missing = pending.map(modulePage).filter((title) => !Object.hasOwn(available, title));
    const fetched = missing.length ? await api.pagesContent(missing) : {};
    const next = new Set<string>();
    for (const module of pending) {
      const title = modulePage(module);
      try {
        const inspection = inspectLuaModule(available[title] ?? fetched[title], module);
        scanned.set(module, inspection);
        inspection.dependencies.forEach((dependency) => next.add(dependency));
      } catch {
        unavailable.add(module);
      }
    }
    pending = [...next].filter((module) => !scanned.has(module) && !unavailable.has(module));
  }
  return { modules: scanned, unavailable: [...unavailable].sort() };
}

export function reachableModules(roots: string[], modules: ReadonlyMap<string, LuaInspection>): string[] {
  const seen = new Set(roots);
  for (const module of seen) {
    modules.get(module)?.dependencies.forEach((dependency) => seen.add(dependency));
  }
  return [...seen];
}
