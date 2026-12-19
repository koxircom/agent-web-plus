export interface EnhancementSidebarBridgeHandle<TSession = unknown> {
  refreshSessions: (showLoading?: boolean, force?: boolean) => unknown;
  getRawSessions: () => TSession[];
  getSessionGroups?: () => unknown[];
  getExecutionEngine?: () => "pi" | "codex" | "acp";
  rerenderSessions: () => void;
  notifySessionDeleted: (sessionId: string) => void;
  setUnreadSession: (sessionId: string, isUnread: boolean, explicit?: boolean) => void;
  isSessionUnread: (sessionId: string) => boolean;
  isUnreadReady?: () => boolean;
  toggleNativeSessionPin?: (sessionId: string) => Promise<boolean>;
}

export interface EnhancementSearchResultFields {
  searchGroup?: string;
  searchProjectKey?: string;
  searchProjectTitle?: string;
  isArchived?: boolean;
  isFirstArchived?: boolean;
  archivedSearchCount?: number;
}

export interface SearchTagFilterState {
  enabled: boolean;
  activeTagId: string;
  tags: Array<{ id: string; name: string; color: string; bg: string; border: string }>;
  mappings: Record<string, string[]>;
}

export interface EnhancementSessionSectionLayout {
  pinnedCount: number;
  pinnedHeaderHeight: number;
  recentsTop: number | null;
  recentsHeaderHeight: number;
}

const emptySearchTagFilter = (): SearchTagFilterState => ({ enabled: false, activeTagId: "all", tags: [], mappings: {} });

/** The enhancement runtime owns tag storage and selection; React only reads its snapshot. */
export function getSearchTagFilterState(): SearchTagFilterState {
  try {
    const win = getDefaultWindow();
    const getter = win?.__PI_ENH_GET_SEARCH_TAG_FILTER__;
    if (typeof getter !== "function") return emptySearchTagFilter();
    const value = getter();
    if (!value || typeof value !== "object" || !Array.isArray(value.tags) || !value.mappings || typeof value.mappings !== "object" || Array.isArray(value.mappings)) return emptySearchTagFilter();
    const tags = value.tags.flatMap((tag: unknown) => {
      if (!tag || typeof tag !== "object") return [];
      const t = tag as Record<string, unknown>;
      if (typeof t.id !== "string" || typeof t.name !== "string" || typeof t.color !== "string" || typeof t.bg !== "string" || typeof t.border !== "string") return [];
      return [{ id: t.id, name: t.name, color: t.color, bg: t.bg, border: t.border }];
    });
    const mappings: Record<string, string[]> = Object.create(null);
    for (const [id, list] of Object.entries(value.mappings)) {
      if (Array.isArray(list)) mappings[id] = list.filter((entry): entry is string => typeof entry === "string");
    }
    return { enabled: value.enabled === true, activeTagId: typeof value.activeTagId === "string" ? value.activeTagId : "all", tags, mappings };
  } catch { return emptySearchTagFilter(); }
}

export function setSearchTagFilter(id: string): void {
  try {
    const setter = getDefaultWindow()?.__PI_ENH_SET_SEARCH_TAG_FILTER__;
    if (typeof setter === "function") setter(id);
  } catch { /* The runtime remains the authority if it is unavailable. */ }
}

type WindowRecord = Record<string, unknown>;

interface SidebarBridgeState {
  handles: Set<EnhancementSidebarBridgeHandle>;
  installed: Record<string, unknown>;
}

interface OpenSettingsBridgeState {
  primaryHandlers: Set<(section: string) => void>;
  fallbackHandlers: Set<(section: string) => void>;
  installedDispatcher: (section?: string) => void;
}

const SIDEBAR_BRIDGE_KEYS = [
  "__PI_ENH_NATIVE_UNREAD_OWNER__",
  "__PI_ENH_UNREAD_READY__",
  "__PI_ENH_REFRESH_SESSIONS__",
  "__PI_ENH_GET_RAW_SESSIONS__",
  "__PI_ENH_GET_SEARCH_CATALOG__",
  "__PI_ENH_GET_SESSION_GROUPS__",
  "__PI_ENH_GET_EXECUTION_ENGINE__",
  "__PI_ENH_RERENDER_SESSIONS__",
  "__PI_ENH_SESSION_DELETED__",
  "__PI_ENH_SET_UNREAD_SESSION__",
  "__PI_ENH_IS_SESSION_UNREAD__",
  "__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__",
] as const;

/** Search membership/content identity; ordinary activity timestamps do not change it. */
export function getSessionSearchCatalogScope(sessions: readonly unknown[]): string {
  return JSON.stringify(sessions.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const session = value as Record<string, unknown>;
    if (typeof session.id !== "string" || session.transient || session.submissionPending) return [];
    return [[session.id, ...["path", "cwd", "name", "firstMessage"].map((key) =>
      typeof session[key] === "string" ? session[key] : ""),
      typeof session.messageCount === "number" && Number.isFinite(session.messageCount)
        ? session.messageCount
        : null,
    ]];
  }).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

const sidebarBridgeRegistry = new WeakMap<object, SidebarBridgeState>();
const openSettingsBridgeRegistry = new WeakMap<object, OpenSettingsBridgeState>();

function getDefaultWindow(): WindowRecord | undefined {
  return typeof window !== "undefined" ? (window as unknown as WindowRecord) : undefined;
}

function getOrCreateSidebarBridgeState(win: WindowRecord): SidebarBridgeState {
  const existing = sidebarBridgeRegistry.get(win);
  if (existing) return existing;

  const handles = new Set<EnhancementSidebarBridgeHandle>();

  const installed: Record<string, unknown> = {
    __PI_ENH_NATIVE_UNREAD_OWNER__: true,
    __PI_ENH_UNREAD_READY__: () => [...handles].every(handle => handle.isUnreadReady?.() === true),
    __PI_ENH_REFRESH_SESSIONS__: (showLoading = false, force = false) => {
      let lastResult: unknown;
      for (const handle of handles) {
        try {
          lastResult = handle.refreshSessions(Boolean(showLoading), Boolean(force));
        } catch {
          // Isolate per-pane callback errors
        }
      }
      return lastResult;
    },
    __PI_ENH_GET_RAW_SESSIONS__: () => {
      const list = [...handles];
      let fallbackArray: unknown[] = [];
      for (let i = list.length - 1; i >= 0; i -= 1) {
        try {
          const raw = list[i].getRawSessions();
          if (Array.isArray(raw)) {
            if (raw.length > 0) return raw;
            fallbackArray = raw;
          }
        } catch {
          // Ignore faulty pane getter
        }
      }
      return fallbackArray;
    },
    __PI_ENH_GET_SEARCH_CATALOG__: () => {
      const sessions = (installed.__PI_ENH_GET_RAW_SESSIONS__ as () => unknown[])();
      return { sessions, scope: getSessionSearchCatalogScope(sessions) };
    },
    __PI_ENH_GET_SESSION_GROUPS__: () => {
      const list = [...handles];
      for (let i = list.length - 1; i >= 0; i -= 1) {
        try {
          const fn = list[i].getSessionGroups;
          if (typeof fn === "function") {
            const groups = fn();
            if (Array.isArray(groups)) return groups;
          }
        } catch {
          // Ignore faulty pane getter
        }
      }
      return [];
    },
    __PI_ENH_GET_EXECUTION_ENGINE__: () => {
      const list = [...handles];
      for (let i = list.length - 1; i >= 0; i -= 1) {
        try {
          const fn = list[i].getExecutionEngine;
          if (typeof fn === "function") {
            const engine = fn();
            if (engine === "codex" || engine === "pi" || engine === "acp") return engine;
          }
        } catch {
          // Ignore faulty pane getter
        }
      }
      return "pi";
    },
    __PI_ENH_RERENDER_SESSIONS__: () => {
      for (const handle of handles) {
        try {
          handle.rerenderSessions();
        } catch {
          // Isolate per-pane rerender errors
        }
      }
    },
    __PI_ENH_SESSION_DELETED__: (sessionId: string) => {
      if (typeof sessionId !== "string" || !sessionId) return;
      for (const handle of handles) {
        try {
          handle.notifySessionDeleted(sessionId);
        } catch {
          // Isolate per-pane deletion notification errors
        }
      }
    },
    __PI_ENH_SET_UNREAD_SESSION__: (sessionId: string, isUnread: boolean, explicit = false) => {
      if (typeof sessionId !== "string" || !sessionId) return;
      const targetState = Boolean(isUnread);
      // Legacy cross-tab/delete packets have no turn identity: cannot clear or resurrect native unread.
      if (explicit !== true) return;
      for (const handle of handles) {
        try {
          handle.setUnreadSession(sessionId, targetState, explicit === true);
        } catch {
          // Isolate per-pane unread state errors
        }
      }
    },
    __PI_ENH_IS_SESSION_UNREAD__: (sessionId: string) => {
      if (typeof sessionId !== "string" || !sessionId) return false;
      for (const handle of handles) {
        try {
          if (handle.isSessionUnread(sessionId)) return true;
        } catch {
          // Ignore faulty pane unread check
        }
      }
      return false;
    },
    __PI_ENH_TOGGLE_NATIVE_SESSION_PIN__: async (sessionId: string) => {
      if (typeof sessionId !== "string" || !sessionId) {
        throw new Error("会话 ID 无效");
      }
      const isCodexSession = sessionId.startsWith("codex:");
      const list = [...handles];
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const handle = list[i];
        const fn = handle.toggleNativeSessionPin;
        if (typeof fn !== "function") continue;

        if (isCodexSession) {
          // 按真实 Codex pane 且含 id 选唯一 owner，绝不让 Pi pane 吃 Codex 命令
          const engine = handle.getExecutionEngine?.();
          if (engine !== "codex") continue;
          const raw = handle.getRawSessions?.();
          const hasSession = Array.isArray(raw) && raw.some((s) => (s as { id?: string })?.id === sessionId);
          if (!hasSession) continue;
        }

        return await fn(sessionId);
      }
      throw new Error("无可用原生置顶处理器");
    },
  };

  const state: SidebarBridgeState = { handles, installed };
  sidebarBridgeRegistry.set(win, state);
  return state;
}

export function registerEnhancementSidebarBridge<TSession = unknown>(
  handle: EnhancementSidebarBridgeHandle<TSession>,
  win: WindowRecord | undefined = getDefaultWindow(),
): () => void {
  if (!win) return () => {};

  const state = getOrCreateSidebarBridgeState(win);
  state.handles.add(handle);

  for (const key of SIDEBAR_BRIDGE_KEYS) {
    win[key] = state.installed[key];
  }

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    state.handles.delete(handle);
    if (state.handles.size === 0) {
      for (const key of SIDEBAR_BRIDGE_KEYS) {
        if (win[key] === state.installed[key]) {
          delete win[key];
        }
      }
    }
  };
}

function getOrCreateOpenSettingsState(win: WindowRecord): OpenSettingsBridgeState {
  const existing = openSettingsBridgeRegistry.get(win);
  if (existing) return existing;

  const primaryHandlers = new Set<(section: string) => void>();
  const fallbackHandlers = new Set<(section: string) => void>();

  const installedDispatcher = (rawSection?: string) => {
    const normalized = typeof rawSection === "string" && rawSection.trim()
      ? (rawSection.trim() === "settings" ? "general" : rawSection.trim())
      : "general";

    const activePrimary = [...primaryHandlers].at(-1);
    if (activePrimary) {
      try {
        activePrimary(normalized);
        return;
      } catch {
        // Fall through to fallback if primary throws
      }
    }

    const activeFallback = [...fallbackHandlers].at(-1);
    if (activeFallback) {
      try {
        activeFallback(normalized);
      } catch {
        // Ignore fallback failure
      }
    }
  };

  const state: OpenSettingsBridgeState = {
    primaryHandlers,
    fallbackHandlers,
    installedDispatcher,
  };
  openSettingsBridgeRegistry.set(win, state);
  return state;
}

export function registerEnhancementOpenSettings(
  handler: (section: string) => void,
  options?: { fallback?: boolean; win?: WindowRecord },
): () => void {
  const win = options?.win ?? getDefaultWindow();
  if (!win || typeof handler !== "function") return () => {};

  const state = getOrCreateOpenSettingsState(win);
  const bucket = options?.fallback ? state.fallbackHandlers : state.primaryHandlers;
  bucket.add(handler);

  const existingFn = win.__PI_OPEN_SETTINGS__;
  const hasExternalPrimary = typeof existingFn === "function" && existingFn !== state.installedDispatcher;

  // Sidebar fallback must never clobber an already registered external or primary setter.
  if (!options?.fallback || !hasExternalPrimary) {
    win.__PI_OPEN_SETTINGS__ = state.installedDispatcher;
    win.__PI_ENH_OPEN_SETTINGS__ = state.installedDispatcher;
  }

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    bucket.delete(handler);
    if (
      state.primaryHandlers.size === 0
      && state.fallbackHandlers.size === 0
    ) {
      if (win.__PI_OPEN_SETTINGS__ === state.installedDispatcher) {
        delete win.__PI_OPEN_SETTINGS__;
      }
      if (win.__PI_ENH_OPEN_SETTINGS__ === state.installedDispatcher) {
        delete win.__PI_ENH_OPEN_SETTINGS__;
      }
    }
  };
}

export function createSidebarShortcutsFallbackHandler(
  shortcutsHost: ParentNode,
): (section: string) => void {
  return (section: string) => {
    const buttons = shortcutsHost.querySelectorAll<HTMLButtonElement>("button:not(.pi-enh-shortcut-btn)");
    if (section === "models" && buttons[0]) {
      buttons[0].click();
      return;
    }
    if (section === "skills" && buttons[1] && !buttons[1].disabled) {
      buttons[1].click();
      return;
    }
    const settingsBtn = buttons[buttons.length - 1];
    if (settingsBtn) settingsBtn.click();
  };
}

export function hasEnhancementSessionGroupProcessor(
  win: WindowRecord | undefined = getDefaultWindow(),
): boolean {
  return typeof win?.__PI_ENH_PROCESS_SESSION_GROUPS__ === "function";
}

export function processEnhancementSessionGroups<T>(
  groups: T[],
  win: WindowRecord | undefined = getDefaultWindow(),
): T[] {
  if (!win) return groups;
  try {
    const hook = win.__PI_ENH_PROCESS_SESSION_GROUPS__;
    if (typeof hook === "function") {
      const processed = hook(groups);
      if (Array.isArray(processed)) return processed as T[];
    }
  } catch {
    // Fallback to native session groups on error
  }
  return groups;
}

export function getEnhancementSessionHeadersHeight<T>(
  groups: T[],
  win: WindowRecord | undefined = getDefaultWindow(),
): number {
  if (!win) return 0;
  try {
    const hook = win.__PI_ENH_GET_SESSION_HEADERS_HEIGHT__;
    if (typeof hook === "function") {
      const height = Number(hook(groups));
      if (Number.isFinite(height) && height >= 0) return height;
    }
  } catch {
    // Fallback to 0 on error
  }
  return 0;
}

export function getEnhancementSessionItemTop<T>(
  index: number,
  groups: T[],
  itemHeight: number,
  win: WindowRecord | undefined = getDefaultWindow(),
): number {
  const fallback = index * itemHeight;
  if (!win) return fallback;
  try {
    const hook = win.__PI_ENH_GET_SESSION_ITEM_TOP__;
    if (typeof hook === "function") {
      const top = hook(index, groups);
      if (typeof top === "number" && Number.isFinite(top)) return top;
    }
  } catch {
    // Fallback to native coordinate on error
  }
  return fallback;
}

export function getEnhancementSessionSectionLayout(
  groups: readonly unknown[],
  win: WindowRecord | undefined = getDefaultWindow(),
): EnhancementSessionSectionLayout {
  const fallback: EnhancementSessionSectionLayout = {
    pinnedCount: 0,
    pinnedHeaderHeight: 28,
    recentsTop: null,
    recentsHeaderHeight: 34,
  };
  if (!win) return fallback;
  try {
    const hook = win.__PI_ENH_GET_SESSION_SECTION_LAYOUT__;
    if (typeof hook !== "function") return fallback;
    const value = hook(groups);
    if (!value || typeof value !== "object") return fallback;
    const layout = value as Record<string, unknown>;
    const pinnedCount = layout.pinnedCount;
    const pinnedHeaderHeight = layout.pinnedHeaderHeight;
    const recentsHeaderHeight = layout.recentsHeaderHeight;
    if (
      typeof pinnedCount !== "number" || !Number.isInteger(pinnedCount) || pinnedCount < 0 || pinnedCount > groups.length
      || typeof pinnedHeaderHeight !== "number" || !Number.isFinite(pinnedHeaderHeight) || pinnedHeaderHeight <= 0
      || typeof recentsHeaderHeight !== "number" || !Number.isFinite(recentsHeaderHeight) || recentsHeaderHeight <= 0
    ) return fallback;
    const hasRecents = pinnedCount > 0 && pinnedCount < groups.length;
    const recentsTop = layout.recentsTop;
    if (hasRecents && (typeof recentsTop !== "number" || !Number.isFinite(recentsTop) || recentsTop < 0)) return fallback;
    return {
      pinnedCount,
      pinnedHeaderHeight,
      recentsTop: hasRecents ? recentsTop as number : null,
      recentsHeaderHeight,
    };
  } catch {
    return fallback;
  }
}

export interface EnhancementSessionOdooAddon {
  technical: string;
  status: string;
  isLatest: boolean;
  tone?: "latest" | "compat" | "warning" | "default";
}

// The manifest owner validates update evidence; React owns the resulting badges.
export function getEnhancementSessionOdooAddons(
  sessionId: string,
  win: WindowRecord | undefined = getDefaultWindow(),
): EnhancementSessionOdooAddon[] {
  if (!win || !sessionId) return [];
  try {
    const hook = win.__PI_ENH_GET_SESSION_ODOO_ADDONS__;
    if (typeof hook === "function") {
      const addons = hook(sessionId);
      if (Array.isArray(addons)) {
        return addons.filter((addon): addon is EnhancementSessionOdooAddon =>
          addon && typeof addon.technical === "string" && Boolean(addon.technical),
        );
      }
    }
  } catch {
    // An unavailable enhancement must not prevent the native sidebar rendering.
  }
  return [];
}

export interface EnhancementSessionTag { id: string; name: string; color?: string; }

// The durable state owner keeps revision/outbox reconciliation. React alone
// renders the tag nodes, including the server-provided initial snapshot.
export function getEnhancementSessionTags(
  sessionId: string,
  initial?: { sessionTagsDefinitions: EnhancementSessionTag[]; sessionTagMappings: Record<string, unknown> } | null,
  win: WindowRecord | undefined = getDefaultWindow(),
): EnhancementSessionTag[] {
  try {
    const hook = win?.__PI_ENH_GET_SESSION_TAGS__;
    if (typeof hook === "function") {
      const tags = hook(sessionId);
      return Array.isArray(tags) ? tags : [];
    }
  } catch { return []; }
  const ids = initial?.sessionTagMappings[sessionId];
  return Array.isArray(ids) ? ids.flatMap((id) => {
    const tag = initial?.sessionTagsDefinitions.find((tag) => tag.id === id);
    return tag ? [tag] : [];
  }) : [];
}

export function hasEnhancementSessionLayout(win: WindowRecord | undefined = getDefaultWindow()): boolean {
  return typeof win?.__PI_ENH_GET_SESSION_ITEM_TOP__ === "function";
}

/** Recalculate the existing section owner after React changes grouped heights. */
export function syncEnhancementSessionSectionHeaders(win: WindowRecord | undefined = getDefaultWindow()): void {
  try { if (typeof win?.__PI_ENH_SYNC_SESSION_SECTION_HEADERS__ === "function") win.__PI_ENH_SYNC_SESSION_SECTION_HEADERS__(); }
  catch { /* Existing header owner remains optional. */ }
}

export function getEnhancementSessionItemHeight(
  sessionId: string,
  fallback: number,
  win: WindowRecord | undefined = getDefaultWindow(),
): number {
  if (!win) return fallback;
  try {
    const hook = win.__PI_ENH_GET_SESSION_ITEM_HEIGHT__;
    if (typeof hook === "function") {
      const height = hook(sessionId);
      if (typeof height === "number" && Number.isFinite(height) && height > 0) return height;
    }
  } catch {
    // Keep the native height when enhancement state is unavailable.
  }
  return fallback;
}

export interface SearchArchiveSnapshot {
  enabled: boolean;
  ready: boolean;
  blocked: boolean;
  generation: number | null;
  ids: string[];
}

/** Read the archive owner's current snapshot without taking over its writes. */
export function getSearchArchiveSnapshot(win: WindowRecord | undefined = getDefaultWindow()): SearchArchiveSnapshot {
  const unavailable: SearchArchiveSnapshot = { enabled: true, ready: false, blocked: true, generation: null, ids: [] };
  try {
    const read = win?.__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__;
    if (typeof read !== "function") return unavailable;
    const value = read();
    if (!value || typeof value !== "object" || typeof value.enabled !== "boolean" || typeof value.ready !== "boolean" || typeof value.blocked !== "boolean" || !Array.isArray(value.ids)
      || !value.ids.every((id: unknown) => typeof id === "string" && id.length > 0)
      || (value.generation !== null && (!Number.isSafeInteger(value.generation) || value.generation < 0))) return unavailable;
    return { enabled: value.enabled, ready: value.ready, blocked: value.blocked, generation: value.generation, ids: [...new Set<string>(value.ids)] };
  } catch { return unavailable; }
}

export function processEnhancementSearchResults<T>(
  results: T[] | undefined,
  win: WindowRecord | undefined = getDefaultWindow(),
): Array<T & EnhancementSearchResultFields> {
  const fallback = (Array.isArray(results) ? results : []) as Array<T & EnhancementSearchResultFields>;
  if (!win) return fallback;
  try {
    const hook = win.__PI_ENH_PROCESS_SEARCH_RESULTS__;
    if (typeof hook === "function") {
      const processed = hook(results);
      if (Array.isArray(processed)) return processed as Array<T & EnhancementSearchResultFields>;
    }
  } catch {
    // Fallback to native search results on error
  }
  return fallback;
}

export function getEnhancementSearchResultDataProps(
  item: EnhancementSearchResultFields & { session: { id: string } },
): {
  "data-search-session-id": string;
  "data-search-group"?: string;
  "data-search-project-key"?: string;
  "data-search-project-title"?: string;
  "data-search-archived"?: "true";
  "data-search-archived-first"?: "true";
  "data-search-archive-divider"?: string;
} {
  return {
    "data-search-session-id": item.session.id,
    "data-search-group": item.searchGroup || (item.isArchived ? "archived" : undefined),
    "data-search-project-key": item.searchProjectKey || undefined,
    "data-search-project-title": item.searchProjectTitle || undefined,
    "data-search-archived": item.isArchived ? "true" : undefined,
    "data-search-archived-first": item.isFirstArchived ? "true" : undefined,
    "data-search-archive-divider": item.isFirstArchived
      ? `已归档会话 · ${item.archivedSearchCount ?? 0} 个匹配`
      : undefined,
  };
}

export interface EnhancementProjectActivity {
  running: number;
  attention: number;
  interrupted: number;
  status: "running" | "attention" | "interrupted" | "unknown" | null;
  label: string;
}

export function getEnhancementProjectActivity(projectKey: string | null, others = false): EnhancementProjectActivity | null {
  const win = getDefaultWindow();
  try {
    const hook = win?.__PI_ENH_GET_PROJECT_ACTIVITY__;
    return typeof hook === "function" ? hook(projectKey, others) : null;
  } catch { return null; }
}

export function getEnhancementSessionStatus(sessionId: string): { status: string; execution?: string; syncState?: string; unread?: boolean; unseenError?: boolean } | null {
  const win = getDefaultWindow();
  try {
    if (typeof win?.__PI_ENH_IS_PLUGIN_ENABLED__ === "function" && win.__PI_ENH_IS_PLUGIN_ENABLED__("project-status-indicator") === false) return null;
    const hook = win?.__PI_ENH_GET_EFFECTIVE_PROJECT_STATUS_ENTRY__;
    return typeof hook === "function" ? hook(sessionId) : null;
  } catch { return null; }
}

export function isEnhancementPluginEnabled(
  pluginId: string,
  win: WindowRecord | undefined = getDefaultWindow(),
): boolean {
  if (!win) return true;
  try {
    const fn = win.__PI_ENH_IS_PLUGIN_ENABLED__;
    if (typeof fn === "function") return Boolean(fn(pluginId));
  } catch {
    // Fallback to true on error
  }
  return true;
}

// Explicit navigation acknowledgement; batching, hover and automatic refresh do not consume it.
export function acknowledgeEnhancementSessionError(sessionId: string): void {
  try { const hook = getDefaultWindow()?.__PI_ENH_ACKNOWLEDGE_SESSION_ERROR__; if (typeof hook === "function") hook(sessionId); } catch { /* keep notification on failed acknowledgement */ }
}
