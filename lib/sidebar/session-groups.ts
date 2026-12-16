/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Sidebar group filtering, pin-first ordering, and search result classification.
 */

export interface SidebarGroupsDeps {
  isPluginEnabled: (id: string) => boolean;
  readStoredSessionIds: (storageKey: string) => Set<string>;
  pinnedStorageKey: string;
  archivedStorageKey: string;
  activeSessionFilterTagId: string;
  readSessionTagMappings: () => Record<string, string[]>;
  knownSessionsMap: Map<string, any>;
  knownSessionTitles: Map<string, string>;
  computeSessionTitle: (session: any) => string;
  isSessionDeleted: (id: string) => boolean;
  setLatestKnownSessionGroups: (groups: any[]) => void;
  getCurrentProjectStatusKey: () => string | null;
  getSessionProjectStatusKey: (session: any) => string | null;
}

export function getSessionProjectKey(session: any): string {
  return String(session?.projectKey || session?.projectRoot || session?.cwd || "other")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

export function isSessionInCurrentProject(
  session: any,
  currentProjectKey: string,
  getSessionProjectStatusKey: (session: any) => string | null,
): boolean {
  if (!currentProjectKey) return true;
  const sessionKey = getSessionProjectStatusKey(session);
  if (!sessionKey) return false;
  if (sessionKey === currentProjectKey) return true;
  if (sessionKey.startsWith(`${currentProjectKey}\\`)) return true;
  return false;
}

export function processSessionGroups(groups: any[], deps: SidebarGroupsDeps): any[] {
  if (!Array.isArray(groups)) return groups;
  const isPinArchiveEnabled = deps.isPluginEnabled("session-pin-archive");
  const pinnedIds = isPinArchiveEnabled ? deps.readStoredSessionIds(deps.pinnedStorageKey) : new Set<string>();
  const archivedIds = isPinArchiveEnabled ? deps.readStoredSessionIds(deps.archivedStorageKey) : new Set<string>();

  const filtered: any[] = [];
  const tagMappings = (deps.isPluginEnabled("session-tags") && deps.activeSessionFilterTagId !== "all")
    ? deps.readSessionTagMappings()
    : null;

  for (const group of groups) {
    const rootId = group?.root?.id;
    if (!rootId) continue;
    if (group.root) {
      const prev = deps.knownSessionsMap.get(rootId);
      if (!prev || !prev.modified || (group.root.modified && group.root.modified > prev.modified)) {
        deps.knownSessionsMap.set(rootId, group.root);
        deps.knownSessionTitles.set(rootId, deps.computeSessionTitle(group.root));
      } else if (!deps.knownSessionTitles.has(rootId)) {
        deps.knownSessionTitles.set(rootId, deps.computeSessionTitle(group.root));
      }
    }
    if (archivedIds.has(rootId) || deps.isSessionDeleted(rootId)) {
      continue;
    }
    if (tagMappings && deps.activeSessionFilterTagId !== "all") {
      const tIds = tagMappings[rootId];
      if (!Array.isArray(tIds) || !tIds.includes(deps.activeSessionFilterTagId)) {
        continue;
      }
    }
    if (Array.isArray(group.subagents) && group.subagents.length > 0) {
      group.subagents = group.subagents.filter((sub: any) => sub?.id && !deps.isSessionDeleted(sub.id));
    }
    filtered.push(group);
  }

  const isGroupPinned = (group: any) => {
    const gRoot = group && group.root;
    if (!gRoot || !gRoot.id) return false;
    if (gRoot.id.startsWith("codex:") || typeof gRoot.pinned === "boolean") {
      return gRoot.pinned === true;
    }
    return pinnedIds.has(gRoot.id);
  };

  const result = !isPinArchiveEnabled
    ? filtered
    : filtered.sort((left, right) => Number(isGroupPinned(right)) - Number(isGroupPinned(left)));

  deps.setLatestKnownSessionGroups(result);
  return result;
}

export function processSearchResults(
  results: any[],
  deps: Pick<SidebarGroupsDeps, "isPluginEnabled" | "readStoredSessionIds" | "archivedStorageKey" | "getCurrentProjectStatusKey" | "getSessionProjectStatusKey">,
): any[] {
  if (!Array.isArray(results) || results.length === 0) {
    return results;
  }
  const isFoldingEnabled = deps.isPluginEnabled("session-search-project-folding");
  const isArchivePluginEnabled = deps.isPluginEnabled("session-pin-archive");
  const archivedIds = isArchivePluginEnabled ? deps.readStoredSessionIds(deps.archivedStorageKey) : new Set<string>();
  const currentProjectKey = deps.getCurrentProjectStatusKey();
  const classifications = results.map((item) => {
    const sessionId = item.session?.id;
    if (sessionId && archivedIds.has(sessionId)) return { group: "archived" };
    if (isFoldingEnabled && currentProjectKey && !isSessionInCurrentProject(item.session, currentProjectKey, deps.getSessionProjectStatusKey)) {
      const projectKey = getSessionProjectKey(item.session);
      return { group: "other", projectKey, projectTitle: item.session?.projectRoot || item.session?.cwd || "其他项目" };
    }
    return { group: "current" };
  });
  const otherSearchCount = classifications.filter((value) => value.group === "other").length;
  const firstOtherIndex = classifications.findIndex((value) => value.group === "other");
  const firstProjectIndexes = new Map<string, number>();
  const projectCounts = new Map<string, number>();
  classifications.forEach((value: any, index) => {
    if (value.group !== "other") return;
    projectCounts.set(value.projectKey, (projectCounts.get(value.projectKey) || 0) + 1);
    if (!firstProjectIndexes.has(value.projectKey)) firstProjectIndexes.set(value.projectKey, index);
  });

  return results.map((item, index) => {
    const value: any = classifications[index];
    if (value.group === "archived") {
      return { ...item, isArchived: true, searchGroup: "archived" };
    }
    if (value.group === "other") {
      const isFirstInProject = firstProjectIndexes.get(value.projectKey) === index;
      return {
        ...item,
        isArchived: false,
        isOtherProject: true,
        searchGroup: "other",
        searchProjectKey: value.projectKey,
        searchProjectTitle: value.projectTitle,
        isFirstOther: index === firstOtherIndex,
        ...(index === firstOtherIndex ? { otherSearchCount } : {}),
        isFirstInProject,
        ...(isFirstInProject ? { projectSearchCount: projectCounts.get(value.projectKey), projectTitle: value.projectTitle, projectKey: value.projectKey } : {}),
      };
    }
    return { ...item, isArchived: false, isCurrentProject: true, searchGroup: "current" };
  });
}
