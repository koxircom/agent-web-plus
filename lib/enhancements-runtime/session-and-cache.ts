/* eslint-disable @typescript-eslint/no-explicit-any */
import { installNativeSessionSyncHelpers } from "../native-session-sync-helpers.ts";
import { installNativeTerminalReconcileBridge } from "../native-terminal-reconcile.ts";
import { installNativeSessionCacheEngine } from "../native-session-cache-engine.ts";
import { installNativeHistoryOrderEngine } from "../native-history-order-engine.ts";
import { installNativeSessionNavigationEngine } from "../native-session-navigation-engine.ts";
import { installNativeSessionSearchEngine } from "../native-session-search-engine.ts";
import { PINNED_SESSION_STORAGE_KEY } from "./core-lifecycle.ts";
import type { EnhancementsKernelContext } from "./types.ts";

const PERSISTENT_SESSION_CACHE_NAME = "pi-enh-session-cache-v2";
const PERSISTENT_SESSION_MANIFEST_KEY = "pi-enh-session-cache-manifest-v2";


export function extractSessionIdFromUrl(urlStr: string): string | null {
  if (!urlStr) return null;
  const m = urlStr.match(/\/api\/(?:sessions|agent)\/([^/?#]+)/);
  if (!m) return null;
  const id = decodeURIComponent(m[1]);
  return ["search", "export", "running", "new", "bash-output", "lease"].includes(id) ? null : id;
}

export function applyConfirmedSessionDeleteWith(
  deletedId: string,
  deps: {
    markSessionAsDeleted: (id: string) => void;
    markSessionDeleteConfirmed: (id: string) => void;
    cleanupDeletedSessionEverywhere: (id: string) => void;
    cleanupSessionUploadedFiles: (id: string) => void;
    localStorage?: { removeItem?: (k: string) => void } | null;
  },
): void {
  deps.markSessionAsDeleted(deletedId);
  deps.markSessionDeleteConfirmed(deletedId);
  deps.cleanupDeletedSessionEverywhere(deletedId);
  Promise.resolve().then(() => {
    deps.cleanupSessionUploadedFiles(deletedId);
    try {
      deps.localStorage?.removeItem?.(`pi-enh-scroll:${deletedId}`);
      deps.localStorage?.removeItem?.(`pi-enh-draft:${deletedId}`);
    } catch {}
  }).catch(() => {});
}

export async function captureComposerModeFromGetResponse(
  response: any,
  pre: any,
  deps: {
    win: any;
    parseExtensionStatus: (data: any, key: string) => any;
    extractSessionIdFromUrl: (u: string) => string | null;
    composerModesStateMap: Map<string, any>;
  },
): Promise<void> {
  if (!deps.win.__PI_NATIVE_COMPOSER_MODE_STORE__ && response?.ok && pre.requestMethod === "GET" && /\/api\/agent\/[^/?#]+(?:[?#]|$)/.test(pre.requestUrl)) {
    const state = await response.clone().json().catch(() => null);
    const parsedMode = deps.parseExtensionStatus(state?.state, "composer-modes");
    if (parsedMode?.version === 1 && ["normal", "plan", "goal"].includes(parsedMode.mode)) {
      const sid = deps.extractSessionIdFromUrl(pre.requestUrl);
      if (sid) deps.composerModesStateMap.set(sid, parsedMode);
    }
  }
}

export function initSessionAndCache(ctx: EnhancementsKernelContext): void {
  const { win, doc, activeCleanups, addManagedListener, addManagedTimeout } = ctx;

  installNativeSessionSyncHelpers();
  installNativeTerminalReconcileBridge();
  const sessionCacheEng = installNativeSessionCacheEngine() || win.__PI_ENH_SESSION_CACHE_ENGINE__;
  const historyOrderEng = installNativeHistoryOrderEngine() || win.__PI_ENH_HISTORY_ORDER_ENGINE__;
  const sessionNavEng = installNativeSessionNavigationEngine() || win.__PI_ENH_SESSION_NAVIGATION_ENGINE__;
  const sessionSearchEng = installNativeSessionSearchEngine() || win.__PI_ENH_SESSION_SEARCH_ENGINE__;
  try { win.dispatchEvent(new Event("pi-enh-terminal-reconcile-ready")); } catch {}

  const dormantSessionEventSources = new Map<string, any>();
  const sessionHistoryReloadSignals = new Map<string, any>();
  let persistentCacheEpoch = 0;
  let persistentCacheTask = Promise.resolve();
  const queuePersistentCacheTask = (task: () => any) => {
    persistentCacheTask = persistentCacheTask.then(task, task);
    return persistentCacheTask;
  };

  try {
    const p = JSON.parse(win.localStorage?.getItem(PERSISTENT_SESSION_MANIFEST_KEY) || "{}");
    ctx.persistentSessionManifest = p && typeof p === "object" && !Array.isArray(p) ? p : {};
  } catch {
    ctx.persistentSessionManifest = {};
  }

  ctx.fn.getSessionMemoryCacheLimit = () => {
    if (ctx.fn.isMobileEnvironment()) return ctx.fn.getPluginSetting("session-memory-cache", "maxSessionsMobile") ?? 30;
    return ctx.fn.getPluginSetting("session-memory-cache", "maxSessions") ?? 100;
  };
  ctx.fn.setSessionMemoryCacheLimit = (limit) =>
    ctx.fn.setPluginSetting("session-memory-cache", ctx.fn.isMobileEnvironment() ? "maxSessionsMobile" : "maxSessions", limit);

  ctx.fn.clearSessionMemoryCache = () => { ctx.sessionMemoryCache.clear(); };
  ctx.fn.getActiveSessionId = () => { try { return new URLSearchParams(win.location.search).get("session"); } catch { return null; } };
// uses exported extractSessionIdFromUrl

  const getSessionCacheEng = () => win.__PI_ENH_SESSION_CACHE_ENGINE__ || sessionCacheEng;
  const getHistoryOrderEng = () => win.__PI_ENH_HISTORY_ORDER_ENGINE__ || historyOrderEng;
  const getSessionNavEng = () => win.__PI_ENH_SESSION_NAVIGATION_ENGINE__ || sessionNavEng;
  const getSessionSearchEng = () => win.__PI_ENH_SESSION_SEARCH_ENGINE__ || sessionSearchEng;

  const isPrimaryHistoryRequest = (url: any) => getSessionCacheEng()?.isPrimaryHistoryRequest?.(url) ?? true;
  const isRequestAborted = (err: any, init: any, input: any) => getSessionCacheEng()?.isRequestAborted?.(err, init, input) ?? false;
  const isSnapshotComplete = (d: any) => Boolean(d && typeof d === "object" && Array.isArray(d?.context?.messages));
  const createCachedResponse = (d: any, h = {}, s = "HIT") => {
    const e = getSessionCacheEng();
    return e?.createCachedResponse ? e.createCachedResponse(d, h, s) : new Response(JSON.stringify(d), { status: 200, statusText: "OK", headers: { "Content-Type": "application/json; charset=utf-8", "X-Pi-Enh-Cache": s } });
  };
  const findCompatibleSessionDetail = (e: any, u: any) => getSessionCacheEng()?.findCompatibleSessionDetail?.(e, u) ?? e?.detailRequests?.get(u) ?? null;
  const safeNativeFetch = (input: any, init?: any) => {
    const realFetch = ctx.originalWindowFetch || ctx.baseFetch || (typeof win.fetch === "function" ? win.fetch : null);
    if (!realFetch) return Promise.reject(new Error("fetch unavailable"));
    return realFetch.apply(win || globalThis, [input, init]);
  };

  const historySyncWarnState = { timer: null as any };
  const clearHistorySyncWarning = () => getSessionNavEng()?.clearHistorySyncWarning?.(historySyncWarnState);
  const showHistorySyncWarning = (sid: string) => getSessionNavEng()?.showHistorySyncWarning?.(sid, historySyncWarnState, { isPluginEnabled: ctx.fn.isPluginEnabled, getActiveSessionId: ctx.fn.getActiveSessionId });
  activeCleanups.push(clearHistorySyncWarning);

  const lastKnownSessionListPayload = { sessionListVersion: 0, runningSessionIds: [], completionNotificationSuppressedSessionIds: [] };

  const getHistoryOrderEngineDeps = (): any => ({
    isPluginEnabled: ctx.fn.isPluginEnabled,
    getActiveSessionId: ctx.fn.getActiveSessionId,
    getCurrentSessionId: ctx.fn.getCurrentSessionId,
    getSessionMemoryCache: () => ctx.sessionMemoryCache,
    getBaseFetch: () => ctx.baseFetch || ctx.originalWindowFetch,
    extractSessionIdFromUrl,
    isPrimaryHistoryRequest,
    isRequestAborted,
    showHistorySyncWarning,
    clearHistorySyncWarning,
    scheduleTerminalSyncCheck: ctx.fn.scheduleTerminalSyncCheck,
    cachedSessionFetch: ctx.fn.cachedSessionFetch,
    createCachedResponse,
    findCompatibleSessionDetail,
    isSnapshotComplete,
    readPersistentSessionDetail: (s: string, u: string) => getSessionCacheEng()?.readPersistentSessionDetail?.(s, u, getSessionCacheEngineDeps()) || Promise.resolve(null),
  });

  const getSessionCacheEngineDeps = (): any => ({
    isDisposed: () => ctx.isDisposed,
    isPluginEnabled: ctx.fn.isPluginEnabled,
    getBaseFetch: () => ctx.baseFetch,
    getOriginalWindowFetch: () => ctx.originalWindowFetch,
    getActiveSessionId: ctx.fn.getActiveSessionId,
    getCurrentSessionId: ctx.fn.getCurrentSessionId,
    getSessionMemoryCache: () => ctx.sessionMemoryCache,
    getSessionMemoryCacheLimit: ctx.fn.getSessionMemoryCacheLimit,
    getKnownSessionsMap: () => ctx.knownSessionsMap,
    getKnownSessionTitles: () => ctx.knownSessionTitles,
    getPersistentSessionCacheName: () => PERSISTENT_SESSION_CACHE_NAME,
    getPersistentSessionManifestKey: () => PERSISTENT_SESSION_MANIFEST_KEY,
    getPersistentSessionManifest: () => ctx.persistentSessionManifest,
    setPersistentSessionManifest: (m: any) => { ctx.persistentSessionManifest = m; },
    getPersistentCacheEpoch: () => persistentCacheEpoch,
    incrementPersistentCacheEpoch: () => (++persistentCacheEpoch),
    getPersistentSessionEpochs: () => ctx.persistentSessionEpochs,
    queuePersistentCacheTask,
    isChatSessionRunning: ctx.fn.isChatSessionRunning,
    isSessionUnread: ctx.fn.isSessionUnread,
    isSessionDeleted: ctx.fn.isSessionDeleted,
    computeSessionTitle: ctx.fn.computeSessionTitle,
    extractSessionIdFromUrl,
    isPrimaryHistoryRequest,
    isRequestAborted,
    showHistorySyncWarning,
    clearHistorySyncWarning,
    scheduleTerminalSyncCheck: ctx.fn.scheduleTerminalSyncCheck,
    cachedSessionFetch: ctx.fn.cachedSessionFetch,
    createCachedResponse,
    safeNativeFetch,
    getProjectStatusState: () => ctx.projectStatusState,
    getProjectStatusModel: () => ctx.projectStatusModel,
    getProjectStatusCatalog: () => ctx.projectStatusCatalog,
    clearTerminalReconcileTimers: ctx.fn.clearTerminalReconcileTimers,
    showToast: ctx.fn.showToast,
    sessionArchiveIcon: ctx.sessionArchiveIcon,
    getSessionHistoryReloadSignals: () => sessionHistoryReloadSignals,
    getLastKnownSessionListPayload: () => lastKnownSessionListPayload,
    handleEnhancedSessionSearch: ctx.fn.handleEnhancedSessionSearch,
    getPendingNewComposerMode: () => ctx.pendingNewComposerMode,
    setPendingNewComposerMode: (v: any) => { ctx.pendingNewComposerMode = v; },
    requestSwitchComposerMode: ctx.fn.requestSwitchComposerMode,
    showQueueSecurityWarningToast: ctx.fn.showQueueSecurityWarningToast,
    getCurrentProjectStatusKey: ctx.fn.getCurrentProjectStatusKey,
    recordSessionModelMetadataFromPayload: ctx.fn.recordSessionModelMetadataFromPayload,
    handleSessionWakeupIfArchived: ctx.fn.handleSessionWakeupIfArchived,
    requestProjectStatusRefresh: ctx.fn.requestProjectStatusRefresh,
    recordCapturedSubmissionAttachment: ctx.fn.recordCapturedSubmissionAttachment,
    deduplicateHistoryPage: ctx.fn.deduplicateHistoryPage,
    armHistoryScrollRestore: ctx.fn.armHistoryScrollRestore,
    handleModelSpeedStreamEvent: ctx.fn.handleModelSpeedStreamEvent,
    recordSessionTurnBaseline: ctx.fn.recordSessionTurnBaseline,
    recordSessionTurnMessageEnd: ctx.fn.recordSessionTurnMessageEnd,
    broadcastSessionUpdate: ctx.fn.broadcastSessionUpdate,
    scheduleTerminalSessionReconcile: ctx.fn.scheduleTerminalSessionReconcile,
    verifySessionStreamSettled: ctx.fn.verifySessionStreamSettled,
    resolveAskUserToolResult: ctx.fn.resolveAskUserToolResult,
    prepareStopRuntimeForPrompt,
    getPendingStopRuntimePreparations: () => pendingStopRuntimePreparations,
  });

  const canUsePersistentSessionCache = () => Boolean(win.caches?.open || win.indexedDB?.open);
  const isPersistableSessionUrl = (u: string) => Boolean(getSessionCacheEng()?.isPersistableSessionUrl?.(u));
  const isWarmSessionSnapshotUrl = (u: string) => getSessionCacheEng()?.isWarmSessionSnapshotUrl?.(u) ?? true;
  const isSimpleCoalesceableGet = (i: any, init: any) => Boolean(getSessionCacheEng()?.isSimpleCoalesceableGet?.(i, init));
  const isSessionCacheStale = (sid: string, e: any, u: string, c: any) => getSessionCacheEng()?.isSessionCacheStale?.(sid, e, u, c, getSessionCacheEngineDeps()) ?? true;
  const withSessionCacheTimestamp = (d: any, ts = Date.now()) => (!d || typeof d !== "object" || Array.isArray(d)) ? d : { ...d, _cachedAt: ts };
  const enforceSessionCacheLRU = () => getSessionCacheEng()?.enforceSessionCacheLRU?.(getSessionCacheEngineDeps());
  const persistSessionDetail = (s: string, u: string, d: any) => getSessionCacheEng()?.persistSessionDetail?.(s, u, d, getSessionCacheEngineDeps()) || Promise.resolve();
  const readPersistentSessionDetail = (s: string, u: string) => getSessionCacheEng()?.readPersistentSessionDetail?.(s, u, getSessionCacheEngineDeps()) || Promise.resolve(null);
  const invalidatePersistentSession = (s: string) => getSessionCacheEng()?.invalidatePersistentSession?.(s, getSessionCacheEngineDeps()) || Promise.resolve();
  const clearSessionCaches = () => getSessionCacheEng()?.clearSessionCaches?.(getSessionCacheEngineDeps()) || Promise.resolve();
  const commitSessionDetailSnapshot = (s: string, e: any, u: string, d: any, n = Date.now()) => getSessionCacheEng()?.commitSessionDetailSnapshot?.(s, e, u, d, n, getSessionCacheEngineDeps());
  const scheduleSessionRevalidation = (t: any, o = {}) => getSessionCacheEng()?.scheduleSessionRevalidation?.(t, o, () => ctx.isDisposed) ?? null;

  const getNativeSyncHelpersBridge = () => win.__PI_ENH_NATIVE_SYNC_HELPERS__ ?? null;
  const hasSessionDataChanged = (o: any, n: any) => getNativeSyncHelpersBridge()?.hasSessionDataChanged?.(o, n) ?? ((o?.snapshotRevision || null) !== (n?.snapshotRevision || null));
  const buildSessionSyncAnchors = (d: any) => getNativeSyncHelpersBridge()?.buildSessionSyncAnchors?.(d) ?? [];
  const buildEnhancementSyncUrl = (u: string, b: any, a: any) => getNativeSyncHelpersBridge()?.buildEnhancementSyncUrl?.(u, b, a) ?? String(u || "");
  const reconcileEnhancementSyncPayload = (b: any, p: any) => getNativeSyncHelpersBridge()?.reconcileEnhancementSyncPayload?.(b, p) || { action: "legacy", data: p };

  const markSessionNeedsIncrementalSync = (sid: string) => {
    const e = sid ? ctx.sessionMemoryCache.get(sid) : null;
    if (e) { e.needsFreshSync = true; e._lastRevalidatedAt = 0; e._skipNextRevalidationUntil = 0; }
  };
  const getSessionCacheStats = () => getSessionNavEng()?.getSessionCacheStats?.({
    isPluginEnabled: ctx.fn.isPluginEnabled,
    sessionMemoryCache: ctx.sessionMemoryCache,
    persistentSessionManifest: ctx.persistentSessionManifest,
  }) ?? { enabled: ctx.fn.isPluginEnabled("session-memory-cache"), count: ctx.sessionMemoryCache.size, detailCount: 0, immutableCount: 0, sessionIds: [], detailKeys: [], persistentCount: 0, persistentSessionIds: [] };

  const getOrCreateSessionEntry = (sid: string) =>
    getSessionCacheEng()?.getOrCreateSessionEntry?.(sid, getSessionCacheEngineDeps()) || {
      sessionId: sid, detailRequests: new Map(), state: null, immutableAssets: new Map(), lastAccessed: Date.now(),
      isRunning: false, needsFreshSync: false, hasPendingAttention: false, completedAt: null, isSettled: false, settledAt: null,
      runGeneration: 0, settledGeneration: 0,
    };
  const isSessionProtectedFromEviction = (s: string, e: any) => Boolean(getSessionCacheEng()?.isSessionProtectedFromEviction?.(s, e, getSessionCacheEngineDeps()));
  const preloadCompletedSession = (s: string, i = false) => getSessionCacheEng()?.preloadCompletedSession?.(s, i, getSessionCacheEngineDeps()) || Promise.resolve();
  const getSessionPreloadPriority = (s: string) => getSessionCacheEng()?.getSessionPreloadPriority?.(s, getSessionCacheEngineDeps()) ?? 0;
  ctx.fn.schedulePrioritySessionPreloads = () => { getSessionCacheEng()?.schedulePrioritySessionPreloads?.(getSessionCacheEngineDeps()); };
  ctx.fn.isSessionTerminallySettled = (s) => Boolean(s && ctx.sessionMemoryCache.get(s)?.isSettled);
  const markSessionSettled = (s: string) => getSessionCacheEng()?.markSessionSettled?.(s, getSessionCacheEngineDeps());
  const markSessionRunning = (s: string, r: boolean, o = {}) => getSessionCacheEng()?.markSessionRunning?.(s, r, o, getSessionCacheEngineDeps());
  const invalidateSessionCache = (s: string) => getSessionCacheEng()?.invalidateSessionCache?.(s, getSessionCacheEngineDeps()) || Promise.resolve();

  win.__PI_ENH_ENFORCE_CACHE_LRU__ = () => {
    const e = getSessionCacheEng();
    if (!e) return;
    const d = getSessionCacheEngineDeps();
    e.enforceSessionCacheLRU?.(d);
    void e.enforcePersistentSessionLRU?.(d);
  };

  const activeSingleSessionDeletes = new Set<string>();
  const applyConfirmedSessionDelete = (deletedId: string, deletedIds?: string[]) => {
    const ids = Array.isArray(deletedIds) && deletedIds.length > 0
      ? [...new Set([deletedId, ...deletedIds.filter((id) => typeof id === "string" && id.length > 0)])]
      : [deletedId];
    for (const sid of ids) {
      applyConfirmedSessionDeleteWith(sid, {
        markSessionAsDeleted: ctx.fn.markSessionAsDeleted,
        markSessionDeleteConfirmed: ctx.fn.markSessionDeleteConfirmed,
        cleanupDeletedSessionEverywhere: ctx.fn.cleanupDeletedSessionEverywhere,
        cleanupSessionUploadedFiles: ctx.fn.cleanupSessionUploadedFiles,
        localStorage: win.localStorage,
      });
    }
  };
  const isSessionIngested = (sid: string, meta = ctx.knownSessionsMap.get(sid)) => getSessionNavEng()?.isSessionIngested?.(sid, meta) ?? false;
  const ensureSessionIngestedBeforeDelete = async (sid: string) => {
    const eng = getSessionNavEng();
    if (!eng?.ensureSessionIngestedBeforeDelete) throw new Error("未完成用量封存，删除已取消：删除引擎尚未就绪");
    return eng.ensureSessionIngestedBeforeDelete(sid, { baseFetch: ctx.baseFetch, originalWindowFetch: ctx.originalWindowFetch, knownSessionsMap: ctx.knownSessionsMap, window: win });
  };
  ctx.fn.executeSessionDelete = async function (this: any, sessionId, input, init, transport) {
    const eng = getSessionNavEng();
    if (!eng?.executeSessionDelete) return eng?.sessionDeleteFailure?.("rejected", "删除引擎尚未就绪") ?? { state: "rejected", error: new Error("删除引擎尚未就绪") };
    return eng.executeSessionDelete(this, sessionId, input, init, transport, {
      activeSingleSessionDeletes,
      ensureSessionIngestedBeforeDelete,
      applyConfirmedSessionDelete,
      win,
    });
  };

  // History order guard
  activeCleanups.push(() => getHistoryOrderEng()?.clearSessionHistoryOrderState?.());
  win.__PI_ENH_SESSION_HISTORY_ORDER_GUARD__ = {
    handleStreamEvent: (s: string, d: any) => getHistoryOrderEng()?.handleSessionHistoryOrderStreamEvent?.(s, d, getHistoryOrderEngineDeps()),
    handleAction: (s: string, a: any) => getHistoryOrderEng()?.handleSessionHistoryOrderAction?.(s, a, getHistoryOrderEngineDeps()),
    wrapFetch: async (input: any, init: any, url: string, sessionId: string, fetchInitial: () => Promise<any>) => {
      const eng = getHistoryOrderEng();
      return eng?.wrapSessionHistoryOrderGuard ? eng.wrapSessionHistoryOrderGuard(input, init, url, sessionId, fetchInitial, getHistoryOrderEngineDeps()) : fetchInitial();
    },
    shouldProtect: (u: string, s: string) => Boolean(getHistoryOrderEng()?.shouldProtectSessionHistoryOrder?.(u, s, getHistoryOrderEngineDeps())),
    isMessagesUpToDate: (m: any, w: any, e: any) => getHistoryOrderEng()?.isMessagesUpToDateWithWatermark?.(m, w, e) ?? true,
    clearState: (s?: string) => getHistoryOrderEng()?.clearSessionHistoryOrderState?.(s),
    getState: (s: string) => getHistoryOrderEng()?.getOrCreateHistoryOrderState?.(s) ?? null,
    extractNormalizedHistoryKey: (u: string) => getHistoryOrderEng()?.extractNormalizedHistoryKey?.(u) || { key: String(u || ""), pathname: "", tail: 1000, search: "" },
  };

  // Search cache + UI highlights
  let searchCacheHandlersInstance: any = null;
  const getSearchCacheHandlers = () => {
    if (searchCacheHandlersInstance) return searchCacheHandlersInstance;
    const eng = getSessionSearchEng();
    if (!eng?.createSearchCacheHandlers) return null;
    searchCacheHandlersInstance = eng.createSearchCacheHandlers();
    return searchCacheHandlersInstance;
  };
  ctx.fn.invalidateSearchCache = () => getSearchCacheHandlers()?.invalidateSearchCache?.();
  const prewarmSessionSearchIndex = () =>
    getSessionCacheEng()?.prewarmSessionSearchIndex?.({
      ...getSessionCacheEngineDeps(),
      getKnownSessionTitles: () => ctx.knownSessionTitles,
      computeSessionTitle: ctx.fn.computeSessionTitle,
    }) || Promise.resolve();

  addManagedTimeout(() => { void prewarmSessionSearchIndex(); }, 1200);
  addManagedListener(win, "pointerdown", () => { void prewarmSessionSearchIndex(); }, { once: true, passive: true });

  const preloadModelsFastCache = (cwd?: string) => getSessionCacheEng()?.preloadModelsFastCache?.(cwd, getSessionCacheEngineDeps()) || Promise.resolve();
  const invalidateModelsFastCache = (p?: string) => getSessionCacheEng()?.invalidateModelsFastCache?.(p);
  win.__PI_ENH_PRELOAD_MODELS_CACHE__ = preloadModelsFastCache;
  win.__PI_ENH_INVALIDATE_MODELS_CACHE__ = invalidateModelsFastCache;

  const getSearchUiDeps = (): any => ({
    isPluginEnabled: ctx.fn.isPluginEnabled,
    getActiveSessionFilterTagId: () => ctx.activeSessionFilterTagId,
    readSessionTagMappings: () => ctx.fn.getRegHelpersCtrl()?.readSessionTagMappings?.() ?? {},
    readSessionTagsDefinitions: () => ctx.fn.getRegHelpersCtrl()?.readSessionTagsDefinitions?.() ?? [],
    getTagPaletteItem: (c: string) => (win.__PI_ENH_REGISTRY_HELPERS_ENGINE__?.getTagPaletteItem?.(c)) || { name: "天蓝", color: "#38bdf8", bg: "rgba(56, 189, 248, 0.16)", border: "rgba(56, 189, 248, 0.35)" },
    escapeHtml: ctx.fn.escapeHtml,
    getSessionSearchInput: ctx.fn.getSessionSearchInput,
    setSearchTagFilter: (id: string) => win.__PI_ENH_SET_SEARCH_TAG_FILTER__?.(id),
    requestSessionListRefresh: ctx.fn.requestSessionListRefresh,
    isDisposed: () => ctx.isDisposed,
    isMutatingInternally: () => ctx.isMutatingInternally,
    activeCleanups,
  });

  ctx.fn.handleEnhancedSessionSearch = async (input, init, requestUrl) => {
    const handlers = getSearchCacheHandlers();
    if (handlers?.handleEnhancedSessionSearch) {
      return handlers.handleEnhancedSessionSearch(input, init, requestUrl, {
        getActiveSessionFilterTagId: () => ctx.activeSessionFilterTagId,
        readSessionTagMappings: () => ctx.fn.getRegHelpersCtrl()?.readSessionTagMappings?.() ?? {},
        isPluginEnabled: ctx.fn.isPluginEnabled,
        knownSessionsMap: ctx.knownSessionsMap,
        getRealFetch: () => ctx.originalWindowFetch || ctx.baseFetch || (typeof win.fetch === "function" ? win.fetch : null),
        createCachedResponse,
        scheduleSearchResultsHighlight: ctx.fn.scheduleSearchResultsHighlight,
        prewarmSessionSearchIndex,
      });
    }
    return safeNativeFetch(input, init);
  };

  let highlightSearchDebounceTimer: any = null;
  let activeSearchFocusedCard: any = null;
  ctx.fn.scheduleSearchResultsHighlight = () => {
    if (highlightSearchDebounceTimer) clearTimeout(highlightSearchDebounceTimer);
    highlightSearchDebounceTimer = setTimeout(() => {
      ctx.fn.filterSearchResultsByTag();
      ctx.fn.highlightSearchResultsKeywords();
    }, 40);
  };
  ctx.fn.filterSearchResultsByTag = () => getSessionSearchEng()?.filterSearchResultsByTag?.(getSearchUiDeps());
  ctx.fn.highlightSearchResultsKeywords = () => getSessionSearchEng()?.highlightSearchResultsKeywords?.({ ...getSearchUiDeps(), setActiveFocusedCard: (c: any) => { activeSearchFocusedCard = c; } });
  ctx.fn.syncSessionSearchTagFilterBar = () => getSessionSearchEng()?.syncSessionSearchTagFilterBar?.(getSearchUiDeps());
  const navigateCardSnippets = (card: any, dir = 1) => getSessionSearchEng()?.navigateCardSnippets?.(card, dir);
  addManagedListener(win, "keydown", (e: any) => getSessionSearchEng()?.handleSearchSnippetKeydown?.(e, { getActiveFocusedCard: () => activeSearchFocusedCard, navigateCardSnippets }), true);
  getSessionSearchEng()?.initSearchInputObserver?.({ ...getSearchUiDeps(), syncBar: ctx.fn.syncSessionSearchTagFilterBar });

  const searchBtnSel = 'button[aria-controls="session-search-input"], button[title*="搜索对话"], button[aria-label*="搜索对话"], button[title*="Search conversations"]';
  if (doc) {
    addManagedListener(doc, "click", (e: any) => { if (e.target?.closest?.(searchBtnSel)) { void prewarmSessionSearchIndex(); setTimeout(ctx.fn.syncSessionSearchTagFilterBar, 0); } }, true);
    addManagedListener(doc, "mouseover", (e: any) => { if (e.target?.closest?.(searchBtnSel)) void prewarmSessionSearchIndex(); }, { passive: true });
  }

  // Stop fast response + fetch interception
  const pendingStopRuntimePreparations = new Map<string, any[]>();
  async function prepareStopRuntimeForPrompt(target: any, input: any, init: any) {
    return getSessionCacheEng()?.prepareStopRuntimeForPrompt?.(target, input, init, {
      baseFetch: ctx.baseFetch,
      originalWindowFetch: ctx.originalWindowFetch,
      pendingStopRuntimePreparations,
      win,
    });
  }
  const ensureStopFastResponseStyle = () => getSessionCacheEng()?.ensureStopFastResponseStyle?.();
  const removeStopFastResponseStyle = () => getSessionCacheEng()?.removeStopFastResponseStyle?.();
  const clearStopFeedback = (sid?: string, tok?: string) => getSessionCacheEng()?.clearStopFeedback?.(sid, tok);
  if (ctx.fn.isPluginEnabled("stop-fast-response")) ensureStopFastResponseStyle();
  win.__PI_ENH_CLEAR_STOP_FEEDBACK__ = clearStopFeedback;
  win.__PI_ENH_ENSURE_STOP_STYLE__ = ensureStopFastResponseStyle;
  win.__PI_ENH_REMOVE_STOP_STYLE__ = removeStopFastResponseStyle;
  activeCleanups.push(() => {
    for (const entries of pendingStopRuntimePreparations.values()) for (const entry of entries) entry.cancelled = true;
    pendingStopRuntimePreparations.clear();
    clearStopFeedback();
    removeStopFastResponseStyle();
    delete win.__PI_ENH_CLEAR_STOP_FEEDBACK__;
    delete win.__PI_ENH_ENSURE_STOP_STYLE__;
    delete win.__PI_ENH_REMOVE_STOP_STYLE__;
  });

  const isSameOriginExactAgentPost = (i: any, init: any) => getSessionCacheEng()?.isSameOriginExactAgentPost?.(i, init) ?? null;
  const peekAgentAbortTypeSync = (i: any, init: any) => getSessionCacheEng()?.peekAgentAbortTypeSync?.(i, init) ?? null;
  const resolveAgentAbortType = (i: any, init: any) => getSessionCacheEng()?.resolveAgentAbortType?.(i, init) || Promise.resolve(null);
  function dispatchDirectStopFetch(this: any, t: any, a: any, i: any, init: any) {
    const e = getSessionCacheEng();
    return e?.dispatchDirectStopFetch ? e.dispatchDirectStopFetch(this, t, a, i, init, getSessionCacheEngineDeps()) : safeNativeFetch(i, init);
  }
  async function interceptedFetchCore(this: any, input: any, init: any) {
    const engine = getSessionCacheEng();
    if (!engine?.interceptedFetchPre || !engine?.interceptedFetchPost) return safeNativeFetch(input, init);
    const pre = await engine.interceptedFetchPre(this, input, init, getSessionCacheEngineDeps(), getHistoryOrderEngineDeps());
    if (pre.earlyResponse) return pre.earlyResponse;
    const response = pre.response;
    await captureComposerModeFromGetResponse(response, pre, {
      win,
      parseExtensionStatus: ctx.fn.parseExtensionStatus,
      extractSessionIdFromUrl,
      composerModesStateMap: ctx.composerModesStateMap,
    });
    return engine.interceptedFetchPost(response, pre, getSessionCacheEngineDeps());
  }
  async function interceptedFetch(this: any, input: any, init?: any) {
    if (ctx.fn.isPluginEnabled("stop-fast-response")) {
      const agentTarget = isSameOriginExactAgentPost(input, init);
      if (agentTarget) {
        const syncAbort = peekAgentAbortTypeSync(input, init);
        if (syncAbort) return dispatchDirectStopFetch.call(this, agentTarget, syncAbort, input, init);
        let commandType: string | null = null;
        if (typeof init?.body === "string") {
          try { commandType = JSON.parse(init.body)?.type; } catch {}
        }
        if (commandType === "prompt" && !agentTarget?.sessionId?.startsWith?.("codex:")) {
          await prepareStopRuntimeForPrompt(agentTarget, input, init);
        }
        const asyncAbort = await resolveAgentAbortType(input, init);
        if (asyncAbort) return dispatchDirectStopFetch.call(this, agentTarget, asyncAbort, input, init);
      }
    }
    return interceptedFetchCore.call(this, input, init);
  }

  const isAgentGetToolsRequest = (i: any, init: any, m: any, u: any, s: any) => getSessionCacheEng()?.isAgentGetToolsRequest?.(i, init, m, u, s) || Promise.resolve(false);
  const readSessionRunningState = (payload: any) => getSessionCacheEng()?.readSessionRunningState?.(payload) ?? null;
  const hasAuthoritativeContextState = (payload: any) => {
    if (!payload || typeof payload !== "object") return false;
    if (payload.runtimeAlive === false) return true;
    return Boolean(payload.state && typeof payload.state === "object" && Object.prototype.hasOwnProperty.call(payload.state, "contextUsage"));
  };
  ctx.fn.cachedSessionFetch = async function (this: any, input, init) {
    const eng = getSessionNavEng();
    if (!eng?.cachedSessionFetch) return safeNativeFetch(input, init);
    return eng.cachedSessionFetch(input, init, {
      window: win,
      baseFetch: ctx.baseFetch,
      originalWindowFetch: ctx.originalWindowFetch,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      isPrimarySessionDetailUrl: isPersistableSessionUrl,
      isPersistableSessionUrl,
      extractSessionIdFromUrl,
      knownSessionsMap: ctx.knownSessionsMap,
      getOrCreateSessionEntry,
      isChatSessionRunning: ctx.fn.isChatSessionRunning,
      hasAuthoritativeContextState,
      createCachedResponse,
      readSessionRunningState,
      markSessionRunning,
      handleObsidianFileFetch: ctx.fn.handleObsidianFileFetch,
      executeSessionDelete: ctx.fn.executeSessionDelete,
      ensureSessionIngestedBeforeDelete,
      isAgentGetToolsRequest,
      resolveAgentAbortType,
      dormantSessionEventSources,
      invalidateSessionCache,
      findCompatibleSessionDetail,
      canUsePersistentSessionCache,
      readPersistentSessionDetail,
      isSnapshotComplete,
      commitSessionDetailSnapshot,
      enforceSessionCacheLRU,
      recordSessionModelMetadataFromPayload: ctx.fn.recordSessionModelMetadataFromPayload,
      isWarmSessionSnapshotUrl,
      getActiveSessionId: ctx.fn.getActiveSessionId,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      isSessionCacheStale,
      isDisposed: () => ctx.isDisposed,
      getPersistentCacheEpoch: () => persistentCacheEpoch,
      getPersistentSessionEpoch: (id: string) => ctx.persistentSessionEpochs.get(id) || 0,
      getSessionFromMemoryCache: (id: string) => ctx.sessionMemoryCache.get(id),
      buildSessionSyncAnchors,
      buildEnhancementSyncUrl,
      reconcileEnhancementSyncPayload,
      withSessionCacheTimestamp,
      persistSessionDetail,
      hasSessionDataChanged,
      scheduleSessionRevalidation,
      isSimpleCoalesceableGet,
      inFlightSessionDetailRequests: ctx.inFlightSessionDetailRequests,
      callThis: this,
      rawArgs: [input, init],
    });
  };

  const navigateSessionWithoutRsc = (nextUrl: string) => getSessionNavEng()?.navigateSessionWithoutRsc?.(nextUrl, ctx.fn.isPluginEnabled) ?? false;

  win.fetch = interceptedFetch as any;
  Object.assign(win, {
    __PI_ENH_IS_SESSION_INGESTED__: isSessionIngested,
    __PI_ENH_ENSURE_SESSION_INGESTED__: ensureSessionIngestedBeforeDelete,
    __PI_ENH_CLEAR_SESSION_CACHE__: clearSessionCaches,
    __PI_ENH_INVALIDATE_SESSION_CACHE__: invalidateSessionCache,
    __PI_ENH_MARK_SESSION_RUNNING__: markSessionRunning,
    __PI_ENH_IS_SESSION_TERMINALLY_SETTLED__: ctx.fn.isSessionTerminallySettled,
    __PI_ENH_MARK_SESSION_SETTLED__: markSessionSettled,
    __PI_ENH_GET_SESSION_CACHE_STATS__: getSessionCacheStats,
    __PI_ENH_GET_SESSION_CACHE_LIMIT__: ctx.fn.getSessionMemoryCacheLimit,
    __PI_ENH_SET_SESSION_CACHE_LIMIT__: ctx.fn.setSessionMemoryCacheLimit,
    __PI_ENH_PRELOAD_COMPLETED_SESSION__: preloadCompletedSession,
    __PI_ENH_IS_SESSION_PROTECTED__: isSessionProtectedFromEviction,
    __PI_ENH_SESSION_MEMORY_NAV__: navigateSessionWithoutRsc,
    __PI_ENH_SET_BASE_FETCH__: (fn: any) => { ctx.baseFetch = fn; },
    __PI_ENH_KNOWN_SESSIONS__: ctx.knownSessionsMap,
    __PI_ENH_INSPECT_SESSION_CACHE_ENTRY__: (id: string) => ctx.sessionMemoryCache.get(id),
    __PI_ENH_SCHEDULE_PRIORITY_PRELOAD__: ctx.fn.schedulePrioritySessionPreloads,
    __PI_ENH_GET_SESSION_PRELOAD_PRIORITY__: getSessionPreloadPriority,
  });

  let terminalReconcileCtrl: any = null;
  const getTermReconcileCtrl = () => {
    if (terminalReconcileCtrl) return terminalReconcileCtrl;
    const eng = getSessionNavEng();
    if (!eng?.createTerminalReconcileController) return null;
    terminalReconcileCtrl = eng.createTerminalReconcileController({
      window: win,
      isDisposed: () => ctx.isDisposed,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      getActiveSessionId: ctx.fn.getActiveSessionId,
      getChatScrollContainer: ctx.fn.getChatScrollContainer,
      getSessionMemoryCache: () => ctx.sessionMemoryCache,
      getKnownSessionsMap: () => ctx.knownSessionsMap,
      getOrCreateSessionEntry,
      findCompatibleSessionDetail,
      isSnapshotComplete,
      isSessionCacheStale,
      withSessionCacheTimestamp,
      commitSessionDetailSnapshot,
      persistSessionDetail,
      showHistorySyncWarning,
      clearHistorySyncWarning,
      getSessionHistoryReloadSignals: () => sessionHistoryReloadSignals,
      getBaseFetch: () => ctx.baseFetch || ctx.originalWindowFetch,
      readSessionRunningState,
      markSessionSettled,
      markSessionRunning,
      schedulePrioritySessionPreloads: ctx.fn.schedulePrioritySessionPreloads,
      getSessionCacheEngine: getSessionCacheEng,
      getSessionCacheEngineDeps,
      getTerminalReconcileBridge: () => win.__PI_ENH_NATIVE_TERMINAL_RECONCILE__ ?? null,
      dormantSessionEventSources,
      extractSessionIdFromUrl,
      preloadCompletedSession,
      isChatSessionRunning: ctx.fn.isChatSessionRunning,
      addManagedListener,
      activeCleanups,
      broadcastSessionUpdate: (sid: string, mod: any, src?: string) => ctx.fn.broadcastSessionUpdate(sid, mod, src),
    });
    return terminalReconcileCtrl;
  };
  ctx.fn.recordSessionTurnBaseline = (sid) => getTermReconcileCtrl()?.recordSessionTurnBaseline?.(sid);
  ctx.fn.recordSessionTurnMessageEnd = (sid, d) => getTermReconcileCtrl()?.recordSessionTurnMessageEnd?.(sid, d);
  ctx.fn.clearTerminalReconcileTimers = (sid) => getTermReconcileCtrl()?.clearTerminalReconcileTimers?.(sid);
  ctx.fn.scheduleTerminalSessionReconcile = (sid, o) => getTermReconcileCtrl()?.scheduleTerminalSessionReconcile?.(sid, o);
  ctx.fn.verifySessionStreamSettled = (sid, ev) => getTermReconcileCtrl()?.verifySessionStreamSettled?.(sid, ev);
  ctx.fn.scheduleTerminalSyncCheck = (sid, opts) => ctx.fn.scheduleTerminalSessionReconcile(sid, opts) ?? win.__PI_ENH_SCHEDULE_TERMINAL_SYNC__?.(sid, opts);
  getTermReconcileCtrl()?.registerGlobalsAndHooks?.();

  let crossDeviceCtrl: any = null;
  const getCrossDeviceCtrl = () => {
    if (crossDeviceCtrl) return crossDeviceCtrl;
    const eng = getSessionNavEng();
    if (!eng?.createCrossDeviceSyncController) return null;
    crossDeviceCtrl = eng.createCrossDeviceSyncController({
      window: win,
      getChannel: () => ctx.crossDeviceSyncChannel,
      setChannel: (c: any) => { ctx.crossDeviceSyncChannel = c; },
      getTerminalReconcileBridge: () => win.__PI_ENH_NATIVE_TERMINAL_RECONCILE__ ?? null,
      buildCrossDeviceDeps: () => ({
        getChannel: () => ctx.crossDeviceSyncChannel,
        setChannel: (c: any) => { ctx.crossDeviceSyncChannel = c; },
        isPluginEnabled: ctx.fn.isPluginEnabled,
        writeStoredSessionIds: (k: string, ids: Set<string>) => ctx.fn.getRegHelpersCtrl()?.writeStoredSessionIds?.(k, ids),
        pinnedStorageKey: PINNED_SESSION_STORAGE_KEY,
        setLocalPinnedRevision: ctx.fn.setLocalPinnedRevision,
        requestSessionListRefresh: ctx.fn.requestSessionListRefresh,
        reconcileUnreadSessions: ctx.fn.reconcileUnreadSessions,
        getLocalArchivedRevision: ctx.fn.getLocalArchivedRevision,
        setLocalArchivedRevision: ctx.fn.setLocalArchivedRevision,
        getRecentlyRestoredArchivedIds: () => ctx.recentlyRestoredArchivedSessionIds,
        writeStoredArchivedEntries: ctx.fn.writeStoredArchivedEntries,
        renderArchivedPanel: ctx.fn.renderArchivedPanel,
        setStoredQuickShortcuts: ctx.fn.setStoredQuickShortcuts,
        setLocalShortcutsRevision: ctx.fn.setLocalShortcutsRevision,
        syncBottomShortcutsBar: ctx.fn.syncBottomShortcutsBar,
        syncTabShortcutsInSettings: ctx.fn.syncTabShortcutsInSettings,
        nativeUnreadPolicy: ctx.nativeUnreadPolicy,
        markSessionNeedsIncrementalSync,
        getActiveSessionId: ctx.fn.getActiveSessionId,
        getCurrentSessionId: ctx.fn.getCurrentSessionId,
        isChatSessionRunning: ctx.fn.isChatSessionRunning,
        scheduleTerminalSyncCheck: ctx.fn.scheduleTerminalSyncCheck,
        syncManifestPinnedEntries: ctx.fn.syncManifestPinnedEntries,
        syncManifestQuickShortcuts: ctx.fn.syncManifestQuickShortcuts,
        syncManifestArchivedEntries: ctx.fn.syncManifestArchivedEntries,
        syncManifestSessionColors: ctx.fn.syncManifestSessionColors,
        syncManifestSessionTags: ctx.fn.syncManifestSessionTags,
        syncManifestReadWatermarks: ctx.fn.syncManifestReadWatermarks,
        getKnownSessionsMap: () => ctx.knownSessionsMap,
        getKnownSessionTitles: () => ctx.knownSessionTitles,
        computeSessionTitle: ctx.fn.computeSessionTitle,
      }),
      getKnownSessionsMap: () => ctx.knownSessionsMap,
      getKnownSessionTitles: () => ctx.knownSessionTitles,
      computeSessionTitle: ctx.fn.computeSessionTitle,
      clearStopFeedback,
      schedulePrioritySessionPreloads: ctx.fn.schedulePrioritySessionPreloads,
      syncManifestReadWatermarks: ctx.fn.syncManifestReadWatermarks,
      addManagedListener,
    });
    return crossDeviceCtrl;
  };
  ctx.fn.broadcastSessionUpdate = (sid, mod, src = "local") => getCrossDeviceCtrl()?.broadcastSessionUpdate?.(sid, mod, src);
  getCrossDeviceCtrl()?.mountCrossDeviceSync?.();

  activeCleanups.push(() => {
    if (win.fetch === interceptedFetch) win.fetch = ctx.originalWindowFetch;
    ctx.fn.clearSessionMemoryCache();
    getCrossDeviceCtrl()?.syncCrossDeviceSessionSync?.(false);
  });
}
