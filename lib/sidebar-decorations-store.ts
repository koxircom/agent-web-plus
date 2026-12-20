/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  ENHANCEMENT_SETTINGS_STORAGE_KEY,
  getEnhancementPluginSetting,
  getSearchTagFilterState as engineGetSearchTagFilterState,
  isEnhancementPluginEnabled,
  registerPreferenceSnapshotSync,
  setEnhancementPluginSetting,
  setSearchTagFilter as engineSetSearchTagFilter,
  subscribeEnhancementPreferences,
} from "./enhancement-preferences-store";
import {
  createCoreUiRuntime,
  createNotificationRuntimeController,
  safeSetLocalStorage,
} from "./native-storage";
import { installNativeDecorationsBridge } from "./native-session-decorations";
import {
  beginFastSessionDeleteImpl,
  executeSessionDeleteImpl,
  handleSessionPinArchiveActionImpl,
} from "./sidebar/session-actions";
import {
  computeSessionTitleImpl,
  createRegistryHelpersController,
  DEFAULT_TAG_PALETTE,
  deleteArchivedSessionImpl,
  extractSessionTitleFromRowImpl,
  getTagPaletteItem,
  isSessionDeletedImpl,
  markSessionAsDeletedImpl,
  restoreSessionDeleteStateImpl,
} from "./sidebar/session-helpers";
import {
  cancelSessionOdooAddonsRefresh,
  getRecentlyRestoredArchivedIds,
  getSessionOdooAddons as engineGetSessionOdooAddons,
  isSessionRecentlyArchived,
  markSessionAsRecentlyArchived,
  markSessionAsRecentlyRestored,
  refreshSessionOdooAddonsManifest as engineRefreshSessionOdooAddonsManifest,
  setupSessionOdooAddonsAutoRefresh,
  unmarkSessionAsRecentlyArchived,
  unmarkSessionAsRecentlyRestored,
} from "./sidebar/session-metadata";
import {
  createModelMetadataController,
  isDraftSessionModelId,
  readPersistedSessionModelEntry,
} from "./sidebar/session-model-cache";
import {
  persistReadWatermarksToServer,
  PINNED_SESSION_STORAGE_KEY,
  recordSessionManualUnread,
  recordSessionReadWatermark,
  SESSION_READ_WATERMARKS_STORAGE_KEY,
  syncManifestReadWatermarks,
  UNREAD_SESSION_STORAGE_KEY,
} from "./native-sidebar-watermarks";
import {
  getCurrentProjectStatusKey,
  markProjectCompletionRead,
  markProjectCompletionUnread,
  registerProjectStatusExternalDeps,
  syncProjectStatusIndicators,
} from "./project-status-store";
import {
  SESSION_TAGS_CHANGE_EVENT,
  SESSION_TAGS_STORAGE_KEY,
  SESSION_TAG_MAPPING_STORAGE_KEY,
  setNativeTagOperationsDelegate,
  type SessionTagDefinition,
  type SessionTagMappings,
} from "./session-tags";
import {
  BOOTSTRAP_PINNED_HEADER_HEIGHT,
  BOOTSTRAP_RECENTS_HEADER_HEIGHT,
  type BootstrapPinArchiveState,
} from "./sidebar-bootstrap";

export const ARCHIVED_SESSION_STORAGE_KEY = "pi-enh-session-archived";
export const ARCHIVED_REVISION_STORAGE_KEY = "pi-enh-session-archived-rev";
export const SESSION_COLOR_STORAGE_KEY = "pi-enh-session-colors-v1";
export const SESSION_COLORS_REVISION_KEY = "pi-enh-session-colors-rev";
export const SESSION_TAGS_REVISION_KEY = "pi-enh-session-tags-rev";
export const DECORATION_OP_PREFIX = "pi-enh-decoration-op-v2:";
export const DURABLE_STATE_REVISION_KEY = "pi-enh-durable-state-rev";
export const SESSION_TAG_FILTER_EVENT = "pi:session-tag-filter-change";

const SESSION_PIN_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;
const SESSION_ARCHIVE_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>`;
const SESSION_DELETE_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
const SESSION_UNREAD_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="6" fill="currentColor"/></svg>`;
const SESSION_READ_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;

export interface SidebarBridgeHandle<TSession = unknown> {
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

export interface EnhancementSessionOdooAddon {
  technical: string;
  status: string;
  isLatest: boolean;
  tone?: "latest" | "compat" | "warning" | "default";
}

export interface EnhancementSessionTag {
  id: string;
  name: string;
  color?: string;
}

export interface SearchArchiveSnapshot {
  enabled: boolean;
  ready: boolean;
  blocked: boolean;
  generation: number | null;
  ids: string[];
}

export interface SessionRowState {
  pinned: boolean;
  unread: boolean;
  color: string;
}

export interface SessionModelMetadata {
  provider: string;
  modelId: string;
  thinkingLevel: string;
}

const listeners = new Set<() => void>();
const sidebarHandles = new Set<SidebarBridgeHandle>();
let decorationsRevision = 0;
let initialized = false;
let activeSessionFilterTagId = "all";
let bootstrapPinArchiveState: BootstrapPinArchiveState = null;
let orderedBatchSessionIdsGetter: (() => string[]) | null = null;
let latestKnownSessionGroups: unknown[] = [];
let pendingDecorationOperations: any[] = [];
let pendingPersistDecorationsTimer: any = null;
let pendingPersistDecorationsResolvers: Array<(v: boolean) => void> = [];
let hasPendingArchivedPush = false;
let hasStoredConfigInitially = false;
const pendingDeletedSessionIds = new Set<string>();
const confirmedDeletedSessionIds = new Map<string, number>();
const knownSessionsMap = new Map<string, any>();
const knownSessionTitles = new Map<string, string>();
const sessionMemoryCache = new Map<string, any>();
const persistentSessionEpochs = new Map<string, any>();
const activeSingleSessionDeletes = new Set<string>();
const activeCleanups: Array<() => void> = [];
const managedTimeouts = new Set<ReturnType<typeof setTimeout>>();

let modelMetadataCtrl: ReturnType<typeof createModelMetadataController> | null = null;
let regHelpersCtrl: ReturnType<typeof createRegistryHelpersController> | null = null;
let hydratedInitialDurableState: unknown = null;
let notifCtrl: ReturnType<typeof createNotificationRuntimeController> | null = null;
let coreUiRuntime: ReturnType<typeof createCoreUiRuntime> | null = null;
let detachHostListeners: (() => void) | undefined;

function escapeHtml(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getBrowserStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function bumpDecorationsRevision(): void {
  decorationsRevision += 1;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // Isolate subscriber errors.
    }
  }
}

function getNotifCtrl() {
  if (typeof window === "undefined") return null;
  if (!notifCtrl) {
    notifCtrl = createNotificationRuntimeController({
      window,
      localStorage: getBrowserStorage(),
    });
  }
  return notifCtrl;
}

function getCoreUiRuntime() {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  if (!coreUiRuntime) {
    coreUiRuntime = createCoreUiRuntime({
      window,
      document,
      addManagedTimeout: (fn: () => void, ms: number) => {
        const id = setTimeout(() => {
          managedTimeouts.delete(id);
          fn();
        }, ms);
        managedTimeouts.add(id);
        return id;
      },
      clearManagedTimeout: (id: ReturnType<typeof setTimeout>) => {
        managedTimeouts.delete(id);
        clearTimeout(id);
      },
      recordNotificationEvent: (msg: string, level: string, channel: string, settingId: string) =>
        getNotifCtrl()?.recordNotificationEvent?.(msg, level, channel, settingId) ?? true,
    });
  }
  return coreUiRuntime;
}

function showNativeToast(message: string, iconSvg?: string, durationMs = 2400): void {
  getCoreUiRuntime()?.showToast?.(message, iconSvg, durationMs);
}

function isLoginPage(): boolean {
  try {
    return typeof window !== "undefined" && Boolean(window.location?.pathname?.startsWith?.("/login"));
  } catch {
    return false;
  }
}

function getActiveSessionId(): string | null {
  try {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location?.search || "").get("session");
  } catch {
    return null;
  }
}

function readUnreadSessionIds(): Set<string> {
  try {
    const raw = getBrowserStorage()?.getItem(UNREAD_SESSION_STORAGE_KEY);
    const parsed = JSON.parse(raw || "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function writeUnreadSessionIds(ids: Set<string>): void {
  try {
    const storage = getBrowserStorage();
    if (!storage) return;
    const arr = Array.from(ids);
    if (!arr.length) storage.removeItem(UNREAD_SESSION_STORAGE_KEY);
    else storage.setItem(UNREAD_SESSION_STORAGE_KEY, JSON.stringify(arr));
  } catch {
    // Ignore storage errors.
  }
}

export function getModelMetadataController() {
  if (typeof window === "undefined") return null;
  if (modelMetadataCtrl) return modelMetadataCtrl;
  modelMetadataCtrl = createModelMetadataController({
    window,
    localStorage: getBrowserStorage(),
    isDisposed: () => false,
    isPluginEnabled: isEnhancementPluginEnabled,
    isSessionDeleted,
    addManagedTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  });
  return modelMetadataCtrl;
}

function ensureHelpersController() {
  if (typeof window === "undefined") return null;
  if (regHelpersCtrl) return regHelpersCtrl;

  const win = window as Window & Record<string, any>;
  const storage = {
    getItem: (key: string) => getBrowserStorage()?.getItem?.(key) ?? null,
    setItem: (key: string, value: string) => { getBrowserStorage()?.setItem?.(key, value); },
    removeItem: (key: string) => { getBrowserStorage()?.removeItem?.(key); },
  };
  try {
    hasStoredConfigInitially = Boolean(storage.getItem(ENHANCEMENT_SETTINGS_STORAGE_KEY));
  } catch {
    hasStoredConfigInitially = false;
  }

  installNativeDecorationsBridge();

  regHelpersCtrl = createRegistryHelpersController({
    window: win,
    localStorage: storage,
    isDisposed: () => false,
    isLoginPage,
    isPluginEnabled: isEnhancementPluginEnabled,
    getPluginSetting: getEnhancementPluginSetting,
    setPluginSetting: setEnhancementPluginSetting,
    getBaseFetch: () => (typeof win.fetch === "function" ? win.fetch.bind(win) : fetch),
    consumeInitialDurableState: () => {
      const next = hydratedInitialDurableState;
      hydratedInitialDurableState = null;
      return next;
    },
    getPendingDecorationOperations: () => pendingDecorationOperations,
    getPendingPersistDecorationsTimer: () => pendingPersistDecorationsTimer,
    setPendingPersistDecorationsTimer: (t: any) => {
      pendingPersistDecorationsTimer = t;
    },
    getPendingPersistDecorationsResolvers: () => pendingPersistDecorationsResolvers,
    getPendingDeletedSessionIds: () => pendingDeletedSessionIds,
    getConfirmedDeletedSessionIds: () => confirmedDeletedSessionIds,
    getPendingModelMetadataQueue: () => getModelMetadataController()?.getPendingQueue?.() ?? [],
    getSessionModelControllers: () => getModelMetadataController()?.getControllers?.() ?? new Map(),
    publishSessionModelMetadata: (sid: string) => getModelMetadataController()?.publishSessionModelMetadata?.(sid),
    sessionColorIds: new Set(["blue", "green", "yellow", "orange", "red", "purple"]),
    enhancementSettingsStorageKey: ENHANCEMENT_SETTINGS_STORAGE_KEY,
    hasStoredEnhancementConfigInitially: () => hasStoredConfigInitially,
    sessionColorStorageKey: SESSION_COLOR_STORAGE_KEY,
    sessionColorsRevisionKey: SESSION_COLORS_REVISION_KEY,
    decorationOpPrefix: DECORATION_OP_PREFIX,
    durableStateRevisionKey: DURABLE_STATE_REVISION_KEY,
    sessionTagsStorageKey: SESSION_TAGS_STORAGE_KEY,
    sessionTagMappingStorageKey: SESSION_TAG_MAPPING_STORAGE_KEY,
    sessionTagsRevisionKey: SESSION_TAGS_REVISION_KEY,
    pinnedSessionStorageKey: PINNED_SESSION_STORAGE_KEY,
    archivedSessionStorageKey: ARCHIVED_SESSION_STORAGE_KEY,
    archivedRevisionStorageKey: ARCHIVED_REVISION_STORAGE_KEY,
    sessionPinnedHeaderHeight: BOOTSTRAP_PINNED_HEADER_HEIGHT,
    sessionRecentsHeaderHeight: BOOTSTRAP_RECENTS_HEADER_HEIGHT,
    sessionNormalItemHeight: 36,
    knownSessionsMap,
    knownSessionTitles,
    sessionMemoryCache,
    persistentSessionEpochs,
    activeCleanups,
    invalidatePersistentSession: () => Promise.resolve(),
    markSessionRunning: (s: string, r: boolean) => {
      win.__PI_ENH_MARK_SESSION_RUNNING__?.(s, r);
    },
    readUnreadSessionIds,
    writeUnreadSessionIds,
    onClearUnreadSession: (sid: string) => {
      for (const handle of sidebarHandles) {
        try {
          handle.setUnreadSession(sid, false);
        } catch {
          // Isolate per-pane errors.
        }
      }
    },
    showToast: showNativeToast,
    sessionArchiveIcon: SESSION_ARCHIVE_ICON,
    syncSessionTags: () => syncSessionTagsNative(),
    requestSessionListRefresh: (loading = false, force = true) => requestSessionListRefresh(loading, force),
    onRerenderSessions: rerenderSessions,
    reconcileUnreadSessions: () => {},
    getRecentlyRestoredArchivedIds: () => getRecentlyRestoredArchivedIds(),
    markSessionAsRecentlyArchived: (sid: string) => markSessionAsRecentlyArchived(sid),
    unmarkSessionAsRecentlyArchived: (sid: string) => unmarkSessionAsRecentlyArchived(sid),
    markSessionAsRecentlyRestored: (sid: string) => markSessionAsRecentlyRestored(sid),
    unmarkSessionAsRecentlyRestored: (sid: string) => unmarkSessionAsRecentlyRestored(sid),
    isSessionRecentlyArchived: (sid: string) => isSessionRecentlyArchived(sid),
    computeSessionTitle: (s: any) => computeSessionTitleImpl(s),
    getLocalArchivedRevision: () => Number(regHelpersCtrl?.getArchiveIdbRuntime?.()?.getArchiveStateCache?.()?.revision) || 0,
    setLocalArchivedRevision: async (rev: number, expectedGen?: number) => {
      const result = await regHelpersCtrl?.mutateArchiveState?.((state: any) => {
        if (state.legacy.blocked || state.operations.length || state.generation !== expectedGen) {
          return { ok: false, changed: false };
        }
        state.revision = Number.isSafeInteger(rev) && rev >= 0 ? rev : state.revision;
        return { ok: true, changed: true, value: true };
      });
      return Boolean(result?.ok);
    },
    getHasPendingArchivedPush: () => hasPendingArchivedPush,
    setHasPendingArchivedPush: (v: boolean) => {
      hasPendingArchivedPush = Boolean(v);
    },
    getLatestKnownSessionGroups: () => latestKnownSessionGroups,
    setLatestKnownSessionGroups: (g: any[]) => {
      latestKnownSessionGroups = Array.isArray(g) ? g : [];
    },
    getActiveSessionFilterTagId: () => activeSessionFilterTagId,
    getCurrentProjectStatusKey,
    getSessionProjectStatusKey: (s: any) => s?.projectKey || s?.projectRoot || s?.cwd || null,
  });

  try {
    getBrowserStorage()?.removeItem("pi-enh-session-odoo-addons-v1");
    getBrowserStorage()?.removeItem("pi-enh-session-odoo-addons-v2");
  } catch {
    // Ignore storage removal errors.
  }

  return regHelpersCtrl;
}

export function hydrateInitialEnhancementState(initialState: unknown): void {
  if (!initialState) return;
  hydratedInitialDurableState = initialState;
  if (initialized && regHelpersCtrl) {
    void regHelpersCtrl.syncDurableState?.(false);
  }
}

export function initSidebarDecorations(options?: {
  initialDecorations?: unknown;
  initialPinArchive?: BootstrapPinArchiveState;
}): void {
  if (options?.initialPinArchive !== undefined) {
    bootstrapPinArchiveState = options.initialPinArchive;
  }
  if (options?.initialDecorations && !hydratedInitialDurableState) {
    hydratedInitialDurableState = options.initialDecorations;
  }
  if (typeof window === "undefined") return;

  const win = window as Window & Record<string, any>;
  const helpers = ensureHelpersController();
  getModelMetadataController();

  if (!initialized) {
    initialized = true;

    helpers?.registerDurableLifecycle?.(null);
    void helpers?.refreshArchiveStateCache?.();
    if (!isLoginPage()) {
      void helpers?.syncManifestPinnedEntries?.(false);
      void helpers?.syncManifestArchivedEntries?.(false);
      void helpers?.syncManifestSessionColors?.(false);
      void helpers?.syncManifestSessionTags?.(false);
    }

    const smDeps = helpers?.getSidebarMetadataEngineDeps?.();
    if (smDeps) {
      setupSessionOdooAddonsAutoRefresh(smDeps);
    }

    registerPreferenceSnapshotSync(() => {
      hasStoredConfigInitially = true;
      helpers?.queuePreferencesSnapshotIfNeeded?.();
    });

    registerProjectStatusExternalDeps({
      readUnreadSessionIds,
      getActiveSessionId,
    });

    setNativeTagOperationsDelegate({
      createSessionTag: (name, color) => createSessionTagNative(name, color),
      updateSessionTag: (tagId, patch) => updateSessionTagNative(tagId, patch),
      deleteSessionTag: (tagId) => deleteSessionTagNative(tagId),
    });

    if (!detachHostListeners) {
      const onStorage = (event: StorageEvent) => {
        getModelMetadataController()?.handleStorageEvent?.(event);
        if (
          event.key === null ||
          event.key === SESSION_TAGS_STORAGE_KEY ||
          event.key === SESSION_TAG_MAPPING_STORAGE_KEY
        ) {
          syncSessionTagsNative();
        }
        if (
          event.key === null ||
          event.key === PINNED_SESSION_STORAGE_KEY ||
          event.key === ARCHIVED_SESSION_STORAGE_KEY ||
          event.key === SESSION_COLOR_STORAGE_KEY
        ) {
          rerenderSessions();
        }
      };
      const onBump = () => bumpDecorationsRevision();
      const onArchiveChanged = () => bumpDecorationsRevision();
      const onExternalArchiveChanged = () => {
        bumpDecorationsRevision();
        void ensureHelpersController()?.syncManifestArchivedEntries?.(true);
      };
      const onTagChanged = () => bumpDecorationsRevision();

      win.addEventListener?.("storage", onStorage);
      win.addEventListener?.(SESSION_TAG_FILTER_EVENT, onTagChanged);
      win.addEventListener?.(SESSION_TAGS_CHANGE_EVENT, onTagChanged);
      win.addEventListener?.("pi-enh:archive-state-changed", onArchiveChanged);
      win.addEventListener?.("pi-enh-archive-state-changed", onExternalArchiveChanged);
      win.addEventListener?.("pi:odoo-addons-change", onBump);
      win.addEventListener?.("pi-enh-durable-state-mutated", onBump);
      const unsubscribePrefs = subscribeEnhancementPreferences(() => bumpDecorationsRevision());

      detachHostListeners = () => {
        win.removeEventListener?.("storage", onStorage);
        win.removeEventListener?.(SESSION_TAG_FILTER_EVENT, onTagChanged);
        win.removeEventListener?.(SESSION_TAGS_CHANGE_EVENT, onTagChanged);
        win.removeEventListener?.("pi-enh:archive-state-changed", onArchiveChanged);
        win.removeEventListener?.("pi-enh-archive-state-changed", onExternalArchiveChanged);
        win.removeEventListener?.("pi:odoo-addons-change", onBump);
        win.removeEventListener?.("pi-enh-durable-state-mutated", onBump);
        unsubscribePrefs();
      };
    }

    bumpDecorationsRevision();
  }
}

export function subscribeSidebarDecorations(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSidebarDecorationsRevision(): number {
  return decorationsRevision;
}

export function registerSidebarBridgeHandle<TSession = unknown>(
  handle: SidebarBridgeHandle<TSession>,
): () => void {
  sidebarHandles.add(handle as SidebarBridgeHandle);
  return () => {
    sidebarHandles.delete(handle as SidebarBridgeHandle);
  };
}

export function setOrderedBatchSessionIdsGetter(getter: (() => string[]) | null): () => void {
  orderedBatchSessionIdsGetter = getter;
  return () => {
    if (orderedBatchSessionIdsGetter === getter) {
      orderedBatchSessionIdsGetter = null;
    }
  };
}

export function getOrderedBatchSessionIds(): string[] {
  try {
    return orderedBatchSessionIdsGetter ? orderedBatchSessionIdsGetter() : [];
  } catch {
    return [];
  }
}

export function refreshSessions(showLoading = false, force = false): void {
  for (const handle of sidebarHandles) {
    try {
      handle.refreshSessions(showLoading, force);
    } catch {
      // Isolate per-pane errors.
    }
  }
}

export function rerenderSessions(): void {
  for (const handle of sidebarHandles) {
    try {
      handle.rerenderSessions();
    } catch {
      // Isolate per-pane errors.
    }
  }
  bumpDecorationsRevision();
}

export function requestSessionListRefresh(showLoading = false, force = true): void {
  refreshSessions(showLoading, force);
  bumpDecorationsRevision();
}

export function notifySessionDeleted(sessionId: string): void {
  if (!sessionId) return;
  for (const handle of sidebarHandles) {
    try {
      handle.notifySessionDeleted(sessionId);
    } catch {
      // Isolate per-pane deletion notification errors.
    }
  }
}

export function getRawSessions(): unknown[] {
  for (const handle of sidebarHandles) {
    try {
      const list = handle.getRawSessions();
      if (Array.isArray(list) && list.length > 0) return list;
    } catch {
      // Ignore faulty pane.
    }
  }
  return [];
}

export function getSessionGroups(): unknown[] {
  for (const handle of sidebarHandles) {
    try {
      const groups = handle.getSessionGroups?.();
      if (Array.isArray(groups) && groups.length > 0) return groups;
    } catch {
      // Ignore faulty pane.
    }
  }
  return [];
}

// ── Session Model Metadata ──────────────────────────────────────────────────

export function getSessionModelMetadata(sessionId: string): SessionModelMetadata | null {
  if (!sessionId || isDraftSessionModelId(sessionId)) return null;
  const ctrl = getModelMetadataController();
  if (ctrl) return ctrl.getStore().get(sessionId);
  return readPersistedSessionModelEntry(getBrowserStorage(), sessionId);
}

export function requestSessionModelMetadata(sessionId: string): void {
  if (
    !sessionId ||
    isDraftSessionModelId(sessionId) ||
    isSessionDeleted(sessionId) ||
    !isEnhancementPluginEnabled("session-model-label") ||
    sessionId.startsWith("codex:")
  ) {
    return;
  }
  getModelMetadataController()?.getStore().request(sessionId);
}

export function recordSessionModelMetadataFromPayload(sessionId: string, payload: unknown): void {
  getModelMetadataController()?.recordSessionModelMetadataFromPayload?.(sessionId, payload);
}

export function stopSessionModelRequests(): void {
  getModelMetadataController()?.stopSessionModelRequests?.();
}

// ── Deletion Tombstones & Cleanup ───────────────────────────────────────────

export function isSessionDeleted(sessionId: string): boolean {
  return isSessionDeletedImpl(sessionId, pendingDeletedSessionIds, confirmedDeletedSessionIds);
}

export function markSessionAsDeleted(sessionId: string, retentionMs = 60000): void {
  markSessionAsDeletedImpl(
    sessionId,
    retentionMs,
    pendingDeletedSessionIds,
    confirmedDeletedSessionIds,
    (id: string) => getModelMetadataController()?.cancelDeletedSession?.(id),
  );
  rerenderSessions();
}

export function markSessionDeleteConfirmed(sessionId: string, retentionMs = 60000): void {
  if (!sessionId) return;
  pendingDeletedSessionIds.delete(sessionId);
  confirmedDeletedSessionIds.set(sessionId, Date.now() + retentionMs);
}

export function restoreSessionDeleteState(sessionId: string): void {
  restoreSessionDeleteStateImpl(
    sessionId,
    pendingDeletedSessionIds,
    confirmedDeletedSessionIds,
    (id: string) => getModelMetadataController()?.publishSessionModelMetadata?.(id),
  );
  rerenderSessions();
}

export function cleanupDeletedSessionEverywhere(sessionId: string) {
  return ensureHelpersController()?.cleanupDeletedSessionEverywhere?.(sessionId);
}

// ── Tags & Search Tag Filter ────────────────────────────────────────────────

export function readSessionTagsDefinitionsNative(): SessionTagDefinition[] {
  const helpers = ensureHelpersController();
  if (helpers) return helpers.readSessionTagsDefinitions();
  return [];
}

export function readSessionTagMappingsNative(): SessionTagMappings {
  const helpers = ensureHelpersController();
  if (helpers) return helpers.readSessionTagMappings();
  return {};
}

export function createSessionTagNative(name: string, color?: string | null): SessionTagDefinition | null {
  const created = ensureHelpersController()?.createSessionTag?.(name, color ?? null) ?? null;
  if (created) syncSessionTagsNative();
  return created;
}

export function updateSessionTagNative(tagId: string, updates: Partial<SessionTagDefinition>): boolean {
  const ok = Boolean(ensureHelpersController()?.updateSessionTag?.(tagId, updates));
  if (ok) syncSessionTagsNative();
  return ok;
}

export function deleteSessionTagNative(tagId: string): boolean {
  const ok = Boolean(ensureHelpersController()?.deleteSessionTag?.(tagId));
  if (ok) syncSessionTagsNative();
  return ok;
}

export function addSessionTagNative(sessionId: string, tagId: string): boolean {
  const ok = Boolean(ensureHelpersController()?.addSessionTag?.(sessionId, tagId));
  if (ok) syncSessionTagsNative();
  return ok;
}

export function toggleSessionTagNative(sessionId: string, tagId: string): boolean {
  const active = Boolean(ensureHelpersController()?.toggleSessionTag?.(sessionId, tagId));
  syncSessionTagsNative();
  return active;
}

export function clearSessionTagsNative(sessionId: string): boolean {
  const ok = Boolean(ensureHelpersController()?.clearSessionTags?.(sessionId));
  if (ok) syncSessionTagsNative();
  return ok;
}

export function persistDecorationsToServerNative(): Promise<boolean> {
  return ensureHelpersController()?.persistDecorationsToServer?.() ?? Promise.resolve(false);
}

export function syncManifestSessionTagsNative(force = false): Promise<void> {
  return ensureHelpersController()?.syncManifestSessionTags?.(force) ?? Promise.resolve();
}

export function syncSessionTagsNative(): void {
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new Event(SESSION_TAG_FILTER_EVENT));
    } catch {
      // Ignore event error.
    }
  }
  rerenderSessions();
}

export function getSessionTagsForRow(
  sessionId: string,
  initial?: { sessionTagsDefinitions: EnhancementSessionTag[]; sessionTagMappings: Record<string, unknown> } | null,
): EnhancementSessionTag[] {
  if (typeof window !== "undefined" && initialized) {
    if (!isEnhancementPluginEnabled("session-tags")) return [];
    const defs = readSessionTagsDefinitionsNative();
    const mappings = readSessionTagMappingsNative();
    const ids = mappings[sessionId];
    if (Array.isArray(ids)) {
      const validMap = new Map(defs.map((t) => [t.id, t]));
      return ids.map((id) => validMap.get(id)).filter((t): t is SessionTagDefinition => Boolean(t));
    }
    return [];
  }

  if (typeof window !== "undefined" && !isEnhancementPluginEnabled("session-tags")) {
    return [];
  }
  const ids = initial?.sessionTagMappings?.[sessionId];
  const defs = initial?.sessionTagsDefinitions;
  if (!Array.isArray(ids) || !Array.isArray(defs)) return [];
  return ids.flatMap((id) => {
    const tag = defs.find((entry) => entry.id === id);
    return tag ? [tag] : [];
  });
}

export function getSearchTagFilterState(): SearchTagFilterState {
  if (typeof window === "undefined") {
    return { enabled: false, activeTagId: "all", tags: [], mappings: {} };
  }
  if (!isEnhancementPluginEnabled("session-tags")) {
    return { enabled: false, activeTagId: "all", tags: [], mappings: {} };
  }
  const defs = readSessionTagsDefinitionsNative();
  const mappings = readSessionTagMappingsNative();
  const rawState = engineGetSearchTagFilterState({
    activeTagId: activeSessionFilterTagId === "all" ? null : activeSessionFilterTagId,
    readTags: () => defs,
  });
  const tags = (Array.isArray(rawState.tags) ? rawState.tags : [])
    .filter((tag: any) => tag && typeof tag.id === "string" && typeof tag.name === "string")
    .map((tag: any) => {
      const palette = getTagPaletteItem(tag.color);
      return {
        id: tag.id,
        name: tag.name,
        color: typeof tag.color === "string" && tag.color ? tag.color : palette.color,
        bg: palette.bg,
        border: palette.border,
      };
    });
  return {
    enabled: true,
    activeTagId: typeof rawState.activeTagId === "string" && rawState.activeTagId ? rawState.activeTagId : "all",
    tags,
    mappings,
  };
}

export function setSearchTagFilter(tagId: string): void {
  if (typeof window === "undefined") return;
  const normalized = !tagId || tagId === "all" ? null : String(tagId);
  engineSetSearchTagFilter(normalized, {
    getActiveTagId: () => (activeSessionFilterTagId === "all" ? null : activeSessionFilterTagId),
    setActiveTagId: (value: string | null) => {
      activeSessionFilterTagId = value || "all";
    },
    win: window,
    syncFilterBar: () => {},
    filterSearchResults: () => {},
  });
  bumpDecorationsRevision();
}

// ── Search Catalog Scope, Archive Snapshot, Classification & Restoration ───

export function getSessionSearchCatalogScope(sessions: readonly unknown[]): string {
  return JSON.stringify(
    sessions
      .flatMap((value) => {
        if (!value || typeof value !== "object") return [];
        const session = value as Record<string, unknown>;
        if (typeof session.id !== "string" || session.transient || session.submissionPending) return [];
        return [[
          session.id,
          ...["path", "cwd", "name", "firstMessage"].map((key) =>
            typeof session[key] === "string" ? session[key] : ""),
          typeof session.messageCount === "number" && Number.isFinite(session.messageCount)
            ? session.messageCount
            : null,
        ]];
      })
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
}

export function getSearchArchiveSnapshot(): SearchArchiveSnapshot {
  const unavailable: SearchArchiveSnapshot = {
    enabled: true,
    ready: false,
    blocked: true,
    generation: null,
    ids: [],
  };
  if (typeof window === "undefined") return unavailable;
  const helpers = ensureHelpersController();
  const enabled = isEnhancementPluginEnabled("session-pin-archive");
  const cache = helpers?.getArchiveIdbRuntime?.()?.getArchiveStateCache?.() ?? null;
  if (!cache) {
    if (!enabled) return { enabled: false, ready: false, blocked: false, generation: null, ids: [] };
    if (Array.isArray(bootstrapPinArchiveState?.archivedSessionIds)) {
      return {
        enabled: true,
        ready: true,
        blocked: false,
        generation: 0,
        ids: [...new Set(bootstrapPinArchiveState.archivedSessionIds.filter((id): id is string => typeof id === "string" && id.length > 0))],
      };
    }
    return unavailable;
  }
  const stored = enabled ? helpers?.readStoredArchivedEntries?.() ?? [] : [];
  const ids = Array.isArray(stored)
    ? [...new Set<string>(stored.map((e: any) => e?.id).filter((id: unknown): id is string => typeof id === "string" && id.length > 0))]
    : [];
  return {
    enabled,
    ready: true,
    blocked: Boolean(cache.legacy?.blocked),
    generation: typeof cache.generation === "number" ? cache.generation : null,
    ids,
  };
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

export async function restoreSearchResult(
  sessionId: string,
): Promise<{ ok?: boolean; uncertain?: boolean; error?: string }> {
  const helpers = ensureHelpersController();
  if (!helpers) return { ok: false, error: "归档服务暂不可用" };
  let result: { ok?: boolean; uncertain?: boolean; error?: string };
  try {
    result = await helpers.restoreArchivedSession(sessionId);
  } catch (err: any) {
    result = { ok: false, error: err?.message || "还原结果待确认；本地操作意图已保留" };
  }
  requestSessionListRefresh(false, true);
  if (!result?.ok && result?.uncertain) {
    showNativeToast("还原结果待核对，已刷新列表状态，请确认是否已从归档恢复", SESSION_ARCHIVE_ICON, 6500);
    return result;
  }
  if (!result?.ok) {
    showNativeToast(result?.error || "还原未确认；本地操作意图已保留", SESSION_ARCHIVE_ICON, 6500);
  } else {
    showNativeToast("已确认还原会话", SESSION_ARCHIVE_ICON);
  }
  return result;
}

// ── Pins, Archives, Unread, Row Commands, Groups & Layout ───────────────────

export function readStoredSessionIdsNative(storageKey: string): Set<string> {
  const helpers = ensureHelpersController();
  const ids = helpers?.readStoredSessionIds?.(storageKey) ?? new Set<string>();
  if (
    ids.size === 0 &&
    storageKey === PINNED_SESSION_STORAGE_KEY &&
    Array.isArray(bootstrapPinArchiveState?.pinnedSessionIds) &&
    bootstrapPinArchiveState.pinnedSessionIds.length > 0
  ) {
    const storage = getBrowserStorage();
    if (!storage?.getItem(PINNED_SESSION_STORAGE_KEY)) {
      return new Set(bootstrapPinArchiveState.pinnedSessionIds);
    }
  }
  if (
    ids.size === 0 &&
    storageKey === ARCHIVED_SESSION_STORAGE_KEY &&
    Array.isArray(bootstrapPinArchiveState?.archivedSessionIds) &&
    bootstrapPinArchiveState.archivedSessionIds.length > 0
  ) {
    return new Set(bootstrapPinArchiveState.archivedSessionIds);
  }
  return ids;
}

export function isSessionUnreadNative(sessionId: string): boolean {
  if (!sessionId) return false;
  for (const handle of sidebarHandles) {
    try {
      if (handle.isSessionUnread(sessionId)) return true;
    } catch {
      // Ignore faulty pane.
    }
  }
  return readUnreadSessionIds().has(sessionId);
}

export function toggleSessionUnreadNative(sessionId: string, forceState?: boolean): boolean {
  if (!sessionId) return false;
  const current = isSessionUnreadNative(sessionId);
  let ready = false;
  for (const handle of sidebarHandles) {
    if (handle.isUnreadReady?.()) {
      ready = true;
      break;
    }
  }
  if (!ready && sidebarHandles.size > 0) return current;
  const next = typeof forceState === "boolean" ? forceState : !current;
  if (next) {
    recordSessionManualUnread(sessionId);
    markProjectCompletionUnread(sessionId);
  } else {
    recordSessionReadWatermark(sessionId);
    markProjectCompletionRead(sessionId);
  }
  for (const handle of sidebarHandles) {
    try {
      handle.setUnreadSession(sessionId, next, true);
    } catch {
      // Ignore per-pane errors.
    }
  }
  if (!next) void persistReadWatermarksToServer();
  return next;
}

export function readSessionRowState(sessionId: string): SessionRowState {
  if (typeof window === "undefined" || !sessionId) {
    return { pinned: false, unread: false, color: "" };
  }
  const helpers = ensureHelpersController();
  return {
    pinned: readStoredSessionIdsNative(PINNED_SESSION_STORAGE_KEY).has(sessionId),
    unread: isSessionUnreadNative(sessionId),
    color: helpers?.readSessionColors?.()?.[sessionId] || "",
  };
}

export function readSessionRowStateStrict(sessionId: string): SessionRowState {
  if (typeof window === "undefined" || !sessionId) {
    throw new Error("无法读取会话状态");
  }
  const state = readSessionRowState(sessionId);
  if (typeof state.pinned !== "boolean" || typeof state.unread !== "boolean" || typeof state.color !== "string") {
    throw new Error("会话状态返回不完整");
  }
  return state;
}

export function toggleSessionPinNative(sessionId: string): boolean {
  return Boolean(ensureHelpersController()?.toggleSessionPin?.(sessionId));
}

export function persistPinnedToServerNative(): Promise<boolean> {
  const helpers = ensureHelpersController();
  if (!helpers) return Promise.resolve(false);
  const pinnedIds = helpers.readStoredSessionIds(PINNED_SESSION_STORAGE_KEY);
  return helpers.persistPinnedSessionsToServer(pinnedIds);
}

export function syncManifestPinnedEntriesNative(force = false): Promise<void> {
  return ensureHelpersController()?.syncManifestPinnedEntries?.(force) ?? Promise.resolve();
}

export function archiveSessionNative(sessionId: string, meta: Record<string, unknown> = {}) {
  return ensureHelpersController()?.archiveSession?.(sessionId, meta)
    ?? Promise.resolve({ ok: false, count: 0, error: "归档引擎未就绪" });
}

export async function archiveSessionsNative(
  entries: Array<{ id: string; name?: string; cwd?: string; archivedAt?: number }>,
): Promise<{ ok?: boolean; pending?: boolean; error?: string }> {
  const idb = ensureHelpersController()?.getArchiveIdbRuntime?.();
  if (!idb?.archiveSessions) {
    return { ok: false, error: "安全归档入口尚未就绪；未发送操作" };
  }
  return await idb.archiveSessions(entries);
}

export function getArchivedManifestNative(): Array<{ id?: string } | string> {
  const entries = ensureHelpersController()?.readStoredArchivedEntries?.();
  return Array.isArray(entries) ? entries : [];
}

export function isSessionRecentlyArchivedNative(sessionId: string): boolean {
  return isSessionRecentlyArchived(sessionId);
}

export function restoreArchivedSessionNative(sessionId: string) {
  return ensureHelpersController()?.restoreArchivedSession?.(sessionId)
    ?? Promise.resolve({ ok: false, count: 0, error: "归档引擎未就绪" });
}

export async function wakeArchivedSessionOnPrompt(sessionId: string): Promise<boolean> {
  if (!sessionId || !isEnhancementPluginEnabled("session-pin-archive")) return false;
  if (getEnhancementPluginSetting("session-pin-archive", "autoRestoreOnPrompt") === false) return false;
  if (isSessionRecentlyArchivedNative(sessionId)) return false;
  const manifest = getArchivedManifestNative();
  const isArchived = manifest.some((entry) => (typeof entry === "string" ? entry : entry?.id) === sessionId);
  if (!isArchived) return false;
  const result = await restoreArchivedSessionNative(sessionId);
  return Boolean(result?.ok);
}

export async function deleteSessionNative(sessionId: string): Promise<boolean> {
  const win = typeof window !== "undefined" ? window : undefined;
  const baseFetch = win ? win.fetch.bind(win) : fetch;
  return await deleteArchivedSessionImpl(sessionId, {
    window: win,
    executeSessionDelete: async function (this: any, sid: string, input: any, init: any, transport: any) {
      return await executeSessionDeleteImpl(this, sid, input, init, transport, {
        activeSingleSessionDeletes,
        ensureSessionIngestedBeforeDelete: async () => true,
        applyConfirmedSessionDelete: (deletedId: string, deletedIds?: string[]) => {
          const allIds = Array.isArray(deletedIds) && deletedIds.length > 0
            ? Array.from(new Set([deletedId, ...deletedIds]))
            : [deletedId];
          for (const id of allIds) {
            markSessionDeleteConfirmed(id);
            cleanupDeletedSessionEverywhere(id);
            notifySessionDeleted(id);
          }
        },
        win,
      });
    },
    baseFetch,
    getCurrentSessionId: getActiveSessionId,
    requestSessionListRefresh,
  });
}

export async function executeSessionRowCommand(
  sessionId: string,
  action: "pin" | "toggle-unread" | "rename" | "reload" | "archive" | "delete",
): Promise<unknown> {
  if (typeof sessionId !== "string" || !sessionId) throw new Error("无效的会话");
  if (action === "pin" && sessionId.startsWith("codex:")) {
    const list = [...sidebarHandles];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const handle = list[i];
      if (typeof handle.toggleNativeSessionPin !== "function") continue;
      if (handle.getExecutionEngine?.() !== "codex") continue;
      const raw = handle.getRawSessions?.();
      if (Array.isArray(raw) && raw.some((s) => (s as { id?: string })?.id === sessionId)) {
        return await handle.toggleNativeSessionPin(sessionId);
      }
    }
    throw new Error("无可用原生置顶处理器");
  }

  const win = typeof window !== "undefined" ? (window as Window & Record<string, any>) : undefined;
  const doc = typeof document !== "undefined" ? document : undefined;
  return await handleSessionPinArchiveActionImpl(sessionId, action, {
    toggleSessionPin: toggleSessionPinNative,
    reconcileUnreadSessions: () => {},
    requestSessionListRefresh,
    rerenderSessions,
    showToast: showNativeToast,
    sessionPinIcon: SESSION_PIN_ICON,
    toggleSessionUnread: toggleSessionUnreadNative,
    sessionUnreadIcon: SESSION_UNREAD_ICON,
    sessionReadIcon: SESSION_READ_ICON,
    archiveSession: archiveSessionNative,
    win,
    doc,
    getSessionRowById: (sid: string) => {
      for (const r of doc?.querySelectorAll?.(".pi-enh-session-row-host[data-pi-enh-session-id]") ?? []) {
        if (r.getAttribute("data-pi-enh-session-id") === sid) return r;
      }
      return null;
    },
    extractSessionTitleFromRow: extractSessionTitleFromRowImpl,
    sessionArchiveIcon: SESSION_ARCHIVE_ICON,
    getCurrentSessionId: getActiveSessionId,
    getActiveSessionId,
    getSessionIdFromCurrentUrl: getActiveSessionId,
    closeMenu: () => {},
    triggerSessionInlineRename: (sid: string) => {
      for (const r of doc?.querySelectorAll?.(".pi-enh-session-row-host[data-pi-enh-session-id]") ?? []) {
        if (r.getAttribute("data-pi-enh-session-id") === sid) {
          return !r.dispatchEvent(new CustomEvent("pi-web:session-row-rename", { cancelable: true }));
        }
      }
      return false;
    },
    beginFastSessionDelete: (sid: string) =>
      beginFastSessionDeleteImpl(sid, {
        win,
        showToast: showNativeToast,
        sessionDeleteIcon: SESSION_DELETE_ICON,
        deleteArchivedSession: deleteSessionNative,
        escapeHtml,
      }),
  });
}

export function hasSessionGroupProcessorNative(): boolean {
  return typeof window !== "undefined" && initialized;
}

export function processSessionGroupsNative<T>(groups: T[]): T[] {
  if (typeof window === "undefined") return groups;
  try {
    return (ensureHelpersController()?.processSessionGroups?.(groups) as T[]) ?? groups;
  } catch {
    return groups;
  }
}

export function hasSessionLayoutNative(): boolean {
  return typeof window !== "undefined" && initialized;
}

export function getSessionSectionLayoutNative(groups: readonly unknown[]): EnhancementSessionSectionLayout {
  const fallback: EnhancementSessionSectionLayout = {
    pinnedCount: 0,
    pinnedHeaderHeight: BOOTSTRAP_PINNED_HEADER_HEIGHT,
    recentsTop: null,
    recentsHeaderHeight: BOOTSTRAP_RECENTS_HEADER_HEIGHT,
  };
  if (typeof window === "undefined") return fallback;
  try {
    const layout = ensureHelpersController()?.getSessionSectionLayout?.([...groups]);
    if (!layout || typeof layout !== "object") return fallback;
    const pinnedCount = layout.pinnedCount;
    const pinnedHeaderHeight = layout.pinnedHeaderHeight;
    const recentsHeaderHeight = layout.recentsHeaderHeight;
    if (
      typeof pinnedCount !== "number" || !Number.isInteger(pinnedCount) || pinnedCount < 0 || pinnedCount > groups.length
      || typeof pinnedHeaderHeight !== "number" || !Number.isFinite(pinnedHeaderHeight) || pinnedHeaderHeight <= 0
      || typeof recentsHeaderHeight !== "number" || !Number.isFinite(recentsHeaderHeight) || recentsHeaderHeight <= 0
    ) {
      return fallback;
    }
    const hasRecents = pinnedCount > 0 && pinnedCount < groups.length;
    const recentsTop = layout.recentsTop;
    if (hasRecents && (typeof recentsTop !== "number" || !Number.isFinite(recentsTop) || recentsTop < 0)) {
      return fallback;
    }
    return {
      pinnedCount,
      pinnedHeaderHeight,
      recentsTop: hasRecents ? (recentsTop as number) : null,
      recentsHeaderHeight,
    };
  } catch {
    return fallback;
  }
}

export function getSessionItemTopNative(index: number, groups: unknown[], itemHeight: number): number {
  const fallback = index * itemHeight;
  if (typeof window === "undefined") return fallback;
  try {
    const top = ensureHelpersController()?.getSessionItemTop?.(index, groups);
    return typeof top === "number" && Number.isFinite(top) ? top : fallback;
  } catch {
    return fallback;
  }
}

export function getSessionItemHeightNative(sessionId: string, fallback: number): number {
  if (typeof window === "undefined" || !sessionId) return fallback;
  try {
    const height = ensureHelpersController()?.getSessionItemHeight?.(sessionId);
    return typeof height === "number" && Number.isFinite(height) && height > 0 ? height : fallback;
  } catch {
    return fallback;
  }
}

// ── Odoo Addons ─────────────────────────────────────────────────────────────

export function getSessionOdooAddonsNative(sessionId: string): EnhancementSessionOdooAddon[] {
  if (typeof window === "undefined" || !sessionId) return [];
  try {
    const addons = engineGetSessionOdooAddons(sessionId, isEnhancementPluginEnabled);
    if (!Array.isArray(addons)) return [];
    return addons.filter(
      (addon): addon is EnhancementSessionOdooAddon =>
        Boolean(addon && typeof addon.technical === "string" && addon.technical),
    );
  } catch {
    return [];
  }
}

export async function refreshSessionOdooAddonsManifestNative(options: Record<string, unknown> = {}) {
  const helpers = ensureHelpersController();
  const result = await engineRefreshSessionOdooAddonsManifest(options, helpers?.getSidebarMetadataEngineDeps?.());
  if (result?.changed || result?.contentChanged || result?.versionChanged) {
    rerenderSessions();
  }
  return result;
}

export { cancelSessionOdooAddonsRefresh, DEFAULT_TAG_PALETTE, safeSetLocalStorage };
