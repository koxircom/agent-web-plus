/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Lazy-loaded sidebar group ordering, section header sync, and search annotation engine
 * extracted from enhancement module 02.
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
  getLatestKnownSessionGroups: () => any[] | null;
  scheduleImmediateSidebarRowsSync: () => void;
  getCurrentProjectStatusKey: () => string;
  getSessionProjectStatusKey: (session: any) => string;
  isDisposed: () => boolean;
  removeSessionSectionHeaders: (target?: any) => void;
  resolveVirtualContainerSessionGroups: (entries: any[]) => any;
  getPinnedSessionCount: (groups: any[]) => number;
  getSessionSectionLayout: (groups: any[]) => { recentsTop: number | null };
  withMutationGuard?: (fn: () => void) => void;
  sessionPinnedHeaderHeight: number;
  sessionRecentsHeaderHeight: number;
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
  getSessionProjectStatusKey: (session: any) => string,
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
  deps.scheduleImmediateSidebarRowsSync();
  return result;
}

export function applySessionSectionHeaderStyle(
  el: any,
  section: string,
  topPx: string,
  pinnedHeaderHeight: number,
  recentsHeaderHeight: number,
): void {
  if (!el || !el.style) return;
  const isPinned = section === "pinned";
  const expectedHeight = `${isPinned ? pinnedHeaderHeight : recentsHeaderHeight}px`;
  const expectedTop = isPinned ? "0px" : topPx;
  const expectedAlign = isPinned ? "center" : "flex-end";
  const expectedText = isPinned ? "Pinned" : "Recents";

  if (el.style.position !== "absolute") el.style.position = "absolute";
  if (el.style.top !== expectedTop) el.style.top = expectedTop;
  if (el.style.left !== "0px") el.style.left = "0px";
  if (el.style.right !== "0px") el.style.right = "0px";
  if (el.style.height !== expectedHeight) el.style.height = expectedHeight;
  if (el.style.display !== "flex") el.style.display = "flex";
  if (el.style.alignItems !== expectedAlign) el.style.alignItems = expectedAlign;
  if (el.style.paddingLeft !== "14px") el.style.paddingLeft = "14px";
  if (el.style.paddingRight !== "8px") el.style.paddingRight = "8px";
  if (!isPinned && el.style.paddingBottom !== "5px") el.style.paddingBottom = "5px";
  if (el.style.fontSize !== "12px") el.style.fontSize = "12px";
  if (el.style.fontWeight !== "500") el.style.fontWeight = "500";
  if (el.style.color !== "var(--text, #f4f4f5)") el.style.color = "var(--text, #f4f4f5)";
  if (el.style.userSelect !== "none") el.style.userSelect = "none";
  if (el.style.pointerEvents !== "none") el.style.pointerEvents = "none";
  if (el.style.letterSpacing !== "0.01em") el.style.letterSpacing = "0.01em";
  if (el.textContent !== expectedText) el.textContent = expectedText;
}

export function syncSessionSectionHeaders(deps: SidebarGroupsDeps): void {
  if (deps.isDisposed() || typeof document === "undefined") return;
  const win = typeof window !== "undefined" ? (window as any) : null;
  let latest = deps.getLatestKnownSessionGroups();
  if (!Array.isArray(latest) || !latest.length) {
    if (Array.isArray(win?.__PI_ENH_EARLY_SESSION_GROUPS__) && win.__PI_ENH_EARLY_SESSION_GROUPS__.length > 0) {
      latest = processSessionGroups(win.__PI_ENH_EARLY_SESSION_GROUPS__, deps);
    }
  }

  const rows = document.querySelectorAll(".pi-enh-session-row-host[data-pi-enh-session-id]");
  if (!rows || rows.length === 0) {
    deps.removeSessionSectionHeaders();
    return;
  }

  const containerMap = new Map<any, any[]>();
  for (const row of rows as any) {
    const sid = row.getAttribute("data-pi-enh-session-id") || row.dataset?.piEnhSessionId;
    if (!sid) continue;
    const wrapper = row.parentElement;
    if (!wrapper || wrapper.tagName !== "DIV" || wrapper.style.position !== "absolute") continue;
    const container = wrapper.parentElement;
    if (!container || container.tagName !== "DIV" || container.style.position !== "relative") continue;
    if (typeof container.closest === "function" && container.closest(".settings-dialog-backdrop, [role='dialog']")) continue;
    let list = containerMap.get(container);
    if (!list) {
      list = [];
      containerMap.set(container, list);
    }
    list.push({ row, wrapper, sid });
  }

  if (containerMap.size === 0) {
    deps.removeSessionSectionHeaders();
    return;
  }

  const headersFeatureActive = deps.isPluginEnabled("session-pin-archive") && deps.isPluginEnabled("session-section-headers");

  const syncDom = () => {
    const activePinnedContainers = new Set<any>();

    for (const [container, entries] of containerMap.entries()) {
      if (container.getAttribute("data-pi-native-session-list-root") === "true") continue;
      const childHeaders = Array.from(container.children).filter(
        (el: any) => el.classList && el.classList.contains("pi-enh-session-section-header"),
      ) as any[];
      const nativeHeaders = childHeaders.filter((el) => el.getAttribute("data-pi-enh-fallback") !== "true");
      const fallbackHeaders = childHeaders.filter((el) => el.getAttribute("data-pi-enh-fallback") === "true");

      if (nativeHeaders.length > 0) {
        for (const fh of fallbackHeaders) fh.remove();
        continue;
      }

      const resolved = headersFeatureActive ? deps.resolveVirtualContainerSessionGroups(entries) : null;
      if (!resolved) {
        for (const fh of fallbackHeaders) fh.remove();
        continue;
      }

      const groups = resolved.groups;
      const pinnedCount = deps.getPinnedSessionCount(groups);
      const total = groups.length;

      if (pinnedCount <= 0) {
        for (const fh of fallbackHeaders) fh.remove();
        continue;
      }

      activePinnedContainers.add(container);

      const pinnedCandidates = fallbackHeaders.filter(
        (el) => el.classList.contains("pi-enh-session-section-pinned") || el.getAttribute("data-pi-enh-section") === "pinned",
      );
      let pinnedEl = pinnedCandidates[0] || null;
      for (let i = 1; i < pinnedCandidates.length; i += 1) {
        pinnedCandidates[i].remove();
      }
      if (!pinnedEl) {
        pinnedEl = document.createElement("div");
        pinnedEl.className = "pi-enh-session-section-header pi-enh-session-section-pinned";
        pinnedEl.setAttribute("data-pi-enh-section", "pinned");
        pinnedEl.setAttribute("data-pi-enh-fallback", "true");
      }
      applySessionSectionHeaderStyle(pinnedEl, "pinned", "0px", deps.sessionPinnedHeaderHeight, deps.sessionRecentsHeaderHeight);
      if (pinnedEl.parentElement !== container) {
        container.insertBefore(pinnedEl, container.firstChild);
      }

      const recentsCandidates = fallbackHeaders.filter(
        (el) => el.classList.contains("pi-enh-session-section-recents") || el.getAttribute("data-pi-enh-section") === "recents",
      );
      let recentsEl = recentsCandidates[0] || null;
      for (let i = 1; i < recentsCandidates.length; i += 1) {
        recentsCandidates[i].remove();
      }

      const { recentsTop } = deps.getSessionSectionLayout(groups);
      if (recentsTop !== null && pinnedCount < total) {
        const recentsTopPx = `${recentsTop}px`;
        if (!recentsEl) {
          recentsEl = document.createElement("div");
          recentsEl.className = "pi-enh-session-section-header pi-enh-session-section-recents";
          recentsEl.setAttribute("data-pi-enh-section", "recents");
          recentsEl.setAttribute("data-pi-enh-fallback", "true");
        }
        applySessionSectionHeaderStyle(recentsEl, "recents", recentsTopPx, deps.sessionPinnedHeaderHeight, deps.sessionRecentsHeaderHeight);
        if (recentsEl.parentElement !== container) {
          container.insertBefore(recentsEl, pinnedEl.nextSibling);
        }
      } else if (recentsEl) {
        recentsEl.remove();
        recentsEl = null;
      }

      for (const fh of fallbackHeaders) {
        if (fh !== pinnedEl && fh !== recentsEl && fh.parentElement === container) {
          fh.remove();
        }
      }
    }

    for (const stray of document.querySelectorAll('.pi-enh-session-section-header[data-pi-enh-fallback="true"]') as any) {
      if (!stray.parentElement || !activePinnedContainers.has(stray.parentElement)) {
        stray.remove();
      }
    }
  };

  if (typeof deps.withMutationGuard === "function") {
    deps.withMutationGuard(syncDom);
  } else {
    syncDom();
  }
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

export interface NativeSidebarGroupsEngineApi {
  getSessionProjectKey: typeof getSessionProjectKey;
  isSessionInCurrentProject: typeof isSessionInCurrentProject;
  processSessionGroups: typeof processSessionGroups;
  applySessionSectionHeaderStyle: typeof applySessionSectionHeaderStyle;
  syncSessionSectionHeaders: typeof syncSessionSectionHeaders;
  processSearchResults: typeof processSearchResults;
}

export function createNativeSidebarGroupsEngine(): NativeSidebarGroupsEngineApi {
  return {
    getSessionProjectKey,
    isSessionInCurrentProject,
    processSessionGroups,
    applySessionSectionHeaderStyle,
    syncSessionSectionHeaders,
    processSearchResults,
  };
}

export function installNativeSidebarGroupsEngine(): NativeSidebarGroupsEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as { __PI_ENH_SIDEBAR_GROUPS_ENGINE__?: NativeSidebarGroupsEngineApi };
  if (win.__PI_ENH_SIDEBAR_GROUPS_ENGINE__) return win.__PI_ENH_SIDEBAR_GROUPS_ENGINE__;
  const api = createNativeSidebarGroupsEngine();
  win.__PI_ENH_SIDEBAR_GROUPS_ENGINE__ = api;
  window.dispatchEvent(new Event("pi-enh-sidebar-groups-ready"));
  return api;
}
