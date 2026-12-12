/* eslint-disable @typescript-eslint/no-explicit-any */
import { createNativeCoreUiEngine } from "../native-core-ui-engine.ts";
import type { EnhancementsKernelContext } from "./types.ts";

export const ENHANCEMENT_SETTINGS_STORAGE_KEY = "pi-enh-settings-v1";
export const PINNED_SESSION_STORAGE_KEY = "pi-enh-session-pinned";
export const ARCHIVED_SESSION_STORAGE_KEY = "pi-enh-session-archived";
export const ARCHIVED_REVISION_STORAGE_KEY = "pi-enh-session-archived-rev";
export const RECENTLY_RESTORED_ARCHIVED_KEY = "pi-enh-recently-restored-archived-v1";
export const SESSION_MODEL_STORAGE_KEY = "pi-enh-session-model-meta-v1";
export const SESSION_COLOR_STORAGE_KEY = "pi-enh-session-colors-v1";
export const SESSION_COLORS_REVISION_KEY = "pi-enh-session-colors-rev";
export const DECORATION_OP_PREFIX = "pi-enh-decoration-op-v2:";
export const DURABLE_STATE_REVISION_KEY = "pi-enh-durable-state-rev";
export const SESSION_TAGS_STORAGE_KEY = "pi-enh-session-tags-definitions-v1";
export const SESSION_TAG_MAPPING_STORAGE_KEY = "pi-enh-session-tags-mapping-v1";
export const SESSION_TAGS_REVISION_KEY = "pi-enh-session-tags-rev";
export const SESSION_READ_WATERMARKS_STORAGE_KEY = "pi-enh:session-read-watermarks-v1";
export const UNREAD_SESSION_STORAGE_KEY = "pi-web:unread-session-ids";
export const SESSION_SCROLL_STORAGE_KEY = "pi-enh-session-scroll-memory-v2";

export function performUuidRouteSelfHeal(win: Window & Record<string, any>): boolean {
  try {
    if (win?.location) {
      const rawPath = String(win.location.pathname || "").replace(/^\/+|\/+$/g, "");
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawPath)) {
        const targetSearch = new URLSearchParams(win.location.search || "");
        targetSearch.set("session", rawPath);
        const nextUrl = "/?" + targetSearch.toString();
        win.location.replace(nextUrl);
        return true;
      }
    }
  } catch {}
  return false;
}

export function createKernelContext(
  win: Window & Record<string, any>,
  options: { standaloneVersion: string; officialPiVersion: string },
): EnhancementsKernelContext {
  const doc = win.document;
  const activeCleanups: Array<() => void> = [];
  const managedTimeoutCleanups = new Map<any, () => void>();

  const coreUiEngine = win.__PI_ENH_CORE_UI_ENGINE__ || createNativeCoreUiEngine();
  win.__PI_ENH_CORE_UI_ENGINE__ = coreUiEngine;

  const safeSetLocalStorage = (key: string, value: string): boolean => {
    const eng = win.__PI_ENH_CORE_UI_ENGINE__ || coreUiEngine;
    if (eng?.safeSetLocalStorage) return eng.safeSetLocalStorage(key, value);
    try {
      win.localStorage?.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  };
  win.__PI_ENH_SAFE_SET_STORAGE__ = safeSetLocalStorage;

  try {
    if (win.localStorage && !win.localStorage.getItem("pi-locale")) {
      safeSetLocalStorage("pi-locale", "zh-CN");
    }
  } catch {}

  try {
    for (const t of doc?.querySelectorAll?.(".pi-enh-toast") ?? []) {
      t.remove();
    }
  } catch {}

  let initialRawStorage: string | null = null;
  try {
    initialRawStorage = win.localStorage ? win.localStorage.getItem(ENHANCEMENT_SETTINGS_STORAGE_KEY) : null;
  } catch {
    initialRawStorage = null;
  }

  const noop = () => {};
  const ctx: EnhancementsKernelContext = {
    win,
    doc,
    standaloneVersion: options.standaloneVersion,
    officialPiVersion: options.officialPiVersion,
    nativeUnreadPolicy: true,
    isDisposed: false,
    hasDeferredSync: false,
    isMutatingInternally: false,
    pendingDomSyncMode: null,
    observedSessionId: null,
    lastRecordedRunningState: false,
    autoLoadEarlierTriggered: false,
    activeCleanups,
    managedTimeoutCleanups,
    pendingDecorationOperations: [],
    pendingPersistDecorationsTimer: null,
    pendingPersistDecorationsResolvers: [],
    pendingPersistArchivedTimer: null,
    hasPendingArchivedPush: false,
    latestKnownSessionGroups: [],
    activeSessionFilterTagId: "all",
    hasStoredEnhancementConfigInitially: Boolean(initialRawStorage),
    initialRawEnhancementStorage: initialRawStorage,
    sessionMemoryCache: new Map(),
    inFlightSessionDetailRequests: new Map(),
    persistentSessionEpochs: new Map(),
    persistentSessionManifest: {},
    baseFetch: typeof win.fetch === "function" ? win.fetch : null,
    originalWindowFetch: typeof win.fetch === "function" ? win.fetch : null,
    crossDeviceSyncChannel: null,
    activeMenu: null,
    activeSessionTagsPopover: null,
    activeSessionTagsCleanup: null,
    activeSessionTagsTriggerItem: null,
    annotationEditor: null,
    projectStatusModel: {
      list: () => [],
      entry: (id: string) => ({ id, status: "unknown", execution: "unknown", pendingRequests: [], runId: "", toolNames: [], observedAt: 0 }),
      items: () => [],
      titleOf: (s: any) => String(s?.name || s?.id || "未命名会话"),
      health: () => ({ state: "connecting", at: 0 }),
      setCatalog: noop,
      markAttention: noop,
      clearAttention: noop,
      unavailable: noop,
    },
    projectStatusState: undefined,
    projectStatusCatalog: new Map(),
    projectStatusDisposed: false,
    projectStatusLastPayload: null,
    quickActionSelection: null,
    quickActionSelectionSessionId: null,
    quickActionsDraftConfig: undefined,
    quickActionsDraftGeneration: 0,
    quickActionsSyncStatus: "synced",
    activeZoomDialog: null,
    composerQueuePanel: null,
    isComposingInput: false,
    composerModesStateMap: (win.__PI_NATIVE_COMPOSER_MODE_STORE__?.states) || new Map(),
    pendingNewComposerMode: null,
    isSessionBatchMode: false,
    selectedSessionBatchIds: new Set(),
    recentlyRestoredArchivedSessionIds: new Set(),
    durationTooltip: null,
    usageTooltip: null,
    activeTooltipType: null,
    viewerFileContentCache: new Map(),
    wasRunning: false,
    activeTurnStartTime: null,
    activeTurnEntryId: null,
    notRunningConsecutiveTicks: 0,
    sidebarObserver: null,
    sidebarSyncFrameId: null,
    sidebarSyncTimerId: null,
    liveStopwatchIntervalId: null,
    isForceReloading: false,
    archivedPanelSearchQuery: "",
    selectedArchivedIds: new Set(),
    lastCheckedArchivedIndex: null,
    isDateCleanPanelOpen: false,
    archivedDateCutoffValue: "",
    usageDashboardModal: null,
    queueAttachmentRevision: 0,
    currentQueueDetailCacheBytes: 0,
    queueDetailCacheGeneration: 0,
    queuedMessageDetailCache: new Map(),
    queuedMessageDetailInFlight: new Map(),
    knownSessionTitles: new Map(),
    knownSessionsMap: new Map(),
    pendingDeletedSessionIds: win.__PI_ENH_PENDING_DELETED_SESSION_IDS__ instanceof Set ? win.__PI_ENH_PENDING_DELETED_SESSION_IDS__ : new Set(),
    confirmedDeletedSessionIds: win.__PI_ENH_CONFIRMED_DELETED_SESSION_IDS__ instanceof Map ? win.__PI_ENH_CONFIRMED_DELETED_SESSION_IDS__ : new Map(),
    sessionPinIcon: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"></path><path d="M8 3h8"></path><path d="M9 3v5l-3 4v2h12v-2l-3-4V3"></path></svg>`,
    sessionArchiveIcon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8v13H3V8"></path><path d="M1 3h22v5H1z"></path><path d="M10 12h4"></path></svg>`,
    sessionDeleteIcon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>`,
    sessionUnreadIcon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="3.5" fill="currentColor"></circle></svg>`,
    sessionReadIcon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="m9 12 2 2 4-4"></path></svg>`,
    syncOperationErrors: new Map(),
    addManagedListener: (target, type, handler, options) => {
      if (ctx.isDisposed || !target || typeof target.addEventListener !== "function") return;
      target.addEventListener(type, handler, options);
      activeCleanups.push(() => {
        try {
          target.removeEventListener(type, handler, options);
        } catch {}
      });
    },
    addManagedInterval: (fn, ms) => {
      if (ctx.isDisposed) return null;
      const id = setInterval(fn, ms);
      activeCleanups.push(() => {
        try {
          clearInterval(id);
        } catch {}
      });
      return id;
    },
    addManagedTimeout: (fn, ms) => {
      if (ctx.isDisposed) return null;
      let id: any;
      const cleanup = () => {
        try {
          clearTimeout(id);
        } catch {}
        managedTimeoutCleanups.delete(id);
      };
      id = setTimeout(() => {
        managedTimeoutCleanups.delete(id);
        const idx = activeCleanups.indexOf(cleanup);
        if (idx !== -1) activeCleanups.splice(idx, 1);
        if (ctx.isDisposed) return;
        try {
          fn();
        } catch (err) {
          console.error("[Pi Web Enhancements] Error in managed timeout:", err);
        }
      }, ms);
      managedTimeoutCleanups.set(id, cleanup);
      activeCleanups.push(cleanup);
      return id;
    },
    clearManagedTimeout: (id) => {
      if (id == null) return;
      try {
        clearTimeout(id);
      } catch {}
      const cleanup = managedTimeoutCleanups.get(id);
      if (cleanup) {
        managedTimeoutCleanups.delete(id);
        const idx = activeCleanups.indexOf(cleanup);
        if (idx !== -1) activeCleanups.splice(idx, 1);
      }
    },
    withMutationGuard: (fn) => {
      if (ctx.isDisposed) return;
      if (ctx.isMutatingInternally) {
        fn();
        return;
      }
      ctx.isMutatingInternally = true;
      try {
        fn();
      } finally {
        Promise.resolve().then(() => {
          ctx.isMutatingInternally = false;
          if (ctx.hasDeferredSync && !ctx.isDisposed) {
            ctx.hasDeferredSync = false;
            ctx.fn.scheduleDomSync(typeof ctx.pendingDomSyncMode === "string" ? ctx.pendingDomSyncMode : "full");
          }
        });
      }
    },
    fn: {
      safeSetLocalStorage,
      isLoginPage: () => {
        try {
          const p = win.location?.pathname || "";
          if (p === "/login" || p.startsWith("/login/")) return true;
          if (doc?.querySelector?.('input[type="password"]') && !doc?.querySelector?.('textarea, [role="textbox"], .session-row')) {
            return true;
          }
        } catch {}
        return false;
      },
      isPluginEnabled: () => true,
      isModuleEnabled: () => true,
      setModuleEnabled: noop,
      isPluginSelected: () => true,
      setPluginEnabled: noop,
      getEnhancementModule: () => null,
      getModuleState: () => ({ enabled: true, selectedCount: 0, enabledCount: 0, active: 0, selected: 0, total: 0, state: "on" }),
      toggleModuleFromPanel: noop,
      resetEnhancementSettings: noop,
      getPluginSettingDefinition: () => null,
      getPluginSetting: () => undefined,
      setPluginSetting: (_f, _k, v) => v,
      showToast: noop,
      showQueueSecurityWarningToast: noop,
      copyText: noop,
      scanNativeNotices: noop,
      isNotificationEnabled: () => true,
      recordNotificationEvent: noop,
      classifyNotification: () => "native-info",
      isHardIgnoredNativeReactElement: () => false,
      scheduleDomSync: noop,
      cancelPendingDomSyncSchedule: noop,
      notifyChatStreamingEnded: noop,
      runAllSyncOperations: noop,
      executeSyncStep: noop,
      clearSessionMemoryCache: noop,
      getSessionMemoryCacheLimit: () => 100,
      setSessionMemoryCacheLimit: (l) => l,
      syncAllModelSpeedBadges: noop,
      stopSessionModelRequests: noop,
      removeSessionItemCompact: noop,
      syncSessionItemCompact: noop,
      removeComposerMarkdownFormat: noop,
      syncComposerMarkdownFormat: noop,
      syncComposerModes: noop,
      querySessionModeState: async () => {},
      handleComposerModesDisabled: noop,
      requestSwitchComposerMode: async () => false,
      syncAtMentionPluginsPluginState: noop,
      startCodeBlockScanGuard: noop,
      stopCodeBlockScanGuard: noop,
      syncComposerQueuePanel: noop,
      removeComposerQueuePanel: noop,
      setProjectStatusMonitoring: noop,
      syncImageDblClickPreview: noop,
      removeImageDblClickPreview: noop,
      syncQuickActionButtons: noop,
      removeQuickActionButtons: noop,
      refreshQuickActionSelection: async () => null,
      loadQuickActionsConfig: async () => ({ schemaVersion: 1, revision: 1, enabled: true, actions: [] }),
      saveQuickActionsConfig: async () => true,
      cloneQuickAction: (a) => (a ? { ...a } : a),
      setSessionBatchMode: noop,
      syncSessionBatchActions: noop,
      syncLocalPathLauncher: noop,
      removeLocalPathLauncher: noop,
      syncBottomShortcutsBar: noop,
      removeBottomShortcutsBar: noop,
      triggerShortcutNavigation: noop,
      getStoredQuickShortcuts: () => [],
      setStoredQuickShortcuts: noop,
      getLocalShortcutsRevision: () => 0,
      setLocalShortcutsRevision: noop,
      syncManifestQuickShortcuts: async () => {},
      syncTabShortcutsInSettings: noop,
      closeMenu: noop,
      closeSessionTagsPopover: noop,
      closeComposerAddMenu: noop,
      closeComposerImageZoomModal: noop,
      restoreRunningModelSwitch: noop,
      syncRunningModelSwitch: noop,
      syncComposerImageZoom: noop,
      removeComposerImageZoom: noop,
      removeComposerCleanPlaceholder: noop,
      syncComposerGoalBar: noop,
      removeComposerGoalBar: noop,
      restoreComposerModesBottomStatus: noop,
      syncComposerModesBottomStatus: noop,
      syncComposerDraftSessionContext: noop,
      handleComposerGoalAction: async () => false,
      parseExtensionStatus: () => null,
      getEffectiveComposerSessionId: () => null,
      readNativeComposerDraft: () => null,
      findComposerTextarea: () => null,
      findActiveStopButton: () => null,
      getComposerEffectivePlaceholder: () => "",
      isRunningPlaceholderText: () => false,
      isComposerIndicatingRunning: () => false,
      isComposerExplicitlyIdle: () => false,
      isServerRunningForSession: () => false,
      isChatSessionRunning: () => false,
      isLiveRunning: () => false,
      isComposingCompletionKey: () => false,
      isMobileEnvironment: () => false,
      isPwaStandaloneMode: () => false,
      getCurrentSessionId: () => null,
      getActiveSessionId: () => null,
      getActiveSessionCleanId: () => null,
      getSessionIdFromCurrentUrl: () => null,
      invalidateSearchCache: noop,
      handleEnhancedSessionSearch: async () => null,
      scheduleSearchResultsHighlight: noop,
      syncSessionSearchTagFilterBar: noop,
      highlightSearchResultsKeywords: noop,
      filterSearchResultsByTag: noop,
      syncSearchResultsArchivedDecoration: noop,
      isSessionSearchOpen: () => false,
      getSessionSearchButton: () => null,
      getSessionSearchInput: () => null,
      getChatScrollContainer: () => null,
      getChatContentContainer: () => null,
      saveCurrentSessionScrollForReload: () => null,
      saveCurrentComposerDraft: () => false,
      scheduleTerminalSyncCheck: noop,
      clearTerminalReconcileTimers: noop,
      handleObsidianFileFetch: async (_i, _init, _u, af) => af(),
      cachedSessionFetch: async () => null,
      executeSessionDelete: async () => ({ state: "rejected" }),
      deleteArchivedSession: async () => null,
      requestSessionListRefresh: noop,
      reconcileUnreadSessions: noop,
      isSessionUnread: () => false,
      isSessionDeleted: () => false,
      markSessionAsDeleted: noop,
      markSessionDeleteConfirmed: noop,
      restoreSessionDeleteState: noop,
      cleanupDeletedSessionEverywhere: noop,
      cleanupSessionUploadedFiles: noop,
      recordCapturedSubmissionAttachment: noop,
      deduplicateHistoryPage: async (_u, res) => res,
      armHistoryScrollRestore: noop,
      handleModelSpeedStreamEvent: noop,
      recordSessionTurnBaseline: noop,
      recordSessionTurnMessageEnd: noop,
      broadcastSessionUpdate: noop,
      scheduleTerminalSessionReconcile: noop,
      verifySessionStreamSettled: noop,
      resolveAskUserToolResult: () => false,
      computeSessionTitle: (s) => s?.name || s?.id?.slice?.(0, 12) || "",
      extractSessionTitleFromRow: (_r, f) => (f ? f.slice(0, 12) : ""),
      readStoredSessionIds: () => new Set(),
      readUnreadSessionIds: () => new Set(),
      writeUnreadSessionIds: noop,
      readSessionReadWatermarks: () => ({}),
      syncManifestReadWatermarks: async () => {},
      markSessionAsRead: noop,
      toggleSessionUnread: () => false,
      markProjectCompletionRead: noop,
      markProjectCompletionUnread: noop,
      syncProjectStatusIndicators: noop,
      requestProjectStatusRefresh: noop,
      getProjectStatusCtrl: () => null,
      getCurrentProjectStatusKey: () => null,
      getSessionProjectStatusKey: undefined,
      requestDesktopAttentionPermission: noop,
      syncApprovalSound: noop,
      syncDesktopAttention: noop,
      syncSessionColorEffects: noop,
      syncSessionSectionHeaders: noop,
      syncSessionTags: noop,
      syncManifestSessionColors: async () => {},
      syncManifestSessionTags: async () => {},
      syncManifestPinnedEntries: async () => {},
      syncManifestArchivedEntries: async () => {},
      readStoredArchivedEntries: () => [],
      writeStoredArchivedEntries: async () => false,
      persistArchivedSessionsToServer: async () => false,
      restoreArchivedSession: async () => ({ ok: false }),
      restoreArchivedSessions: async () => ({ ok: false }),
      archiveSession: async () => ({ ok: false }),
      toggleSessionPin: () => false,
      handleSessionWakeupIfArchived: async () => false,
      purgeExpiredArchives: async () => 0,
      getLocalArchivedRevision: () => 0,
      setLocalArchivedRevision: async () => false,
      getLocalPinnedRevision: () => 0,
      setLocalPinnedRevision: noop,
      getRecentlyRestoredArchivedIds: () => new Set(),
      markSessionAsRecentlyRestored: noop,
      unmarkSessionAsRecentlyRestored: noop,
      isSessionRecentlyArchived: () => false,
      markSessionAsRecentlyArchived: noop,
      unmarkSessionAsRecentlyArchived: noop,
      recordSessionModelMetadataFromPayload: noop,
      publishSessionModelMetadata: noop,
      schedulePrioritySessionPreloads: noop,
      isSessionTerminallySettled: () => false,
      renderArchivedPanel: noop,
      rerenderArchivedPanelNow: noop,
      syncEnhancementPanelControls: noop,
      forceHardReloadApp: async () => false,
      triggerManualRestartPiWebModal: noop,
      listAnnotations: () => [],
      removeAnnotationUi: noop,
      closeAnnotationEditor: noop,
      hideAllTooltips: noop,
      hideQuickActionAnalysisCards: noop,
      syncCompactionCards: noop,
      removeCompactionEnhancements: noop,
      scheduleCurrentSessionMetrics: noop,
      getActiveTurnStartTime: () => null,
      recordActiveTurnStart: noop,
      clearActiveTurn: noop,
      getMessageEntryId: () => null,
      findUserMessages: () => [],
      findMessageMetricsHost: () => null,
      syncAllTaskToolAutoCollapse: noop,
      syncToolCardLayoutStability: noop,
      syncSidebarRowsImmediate: noop,
      scheduleSidebarRowsSync: noop,
      initSidebarObserver: noop,
      handleSessionSwitchLiveCleanup: noop,
      cleanupSettingsNativeBridge: noop,
      escapeHtml: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"),
      formatSec: (sec) => {
        if (sec < 60) return `${Number(sec).toFixed(1)}s`;
        if (sec < 3600) return `${Math.floor(sec / 60)}分${Math.round(sec % 60)}秒`;
        const hr = Math.floor(sec / 3600);
        const min = Math.floor((sec % 3600) / 60);
        const rem = Math.round(sec % 60);
        return rem > 0 ? `${hr}小时${min}分${rem}秒` : `${hr}小时${min}分`;
      },
      getQuickActionsCtrl: () => null,
      getMetricsFetcherCtrl: () => null,
      getRegHelpersCtrl: () => null,
      getArchiveIdbRuntime: () => null,
      getSettingsPanelsEngine: () => win.__PI_ENH_SETTINGS_PANELS_ENGINE__ ?? null,
      getSettingsUiEngine: () => win.__PI_ENH_SETTINGS_UI_ENGINE__ ?? null,
    },
  };

  win.__PI_ENH_PENDING_DELETED_SESSION_IDS__ = ctx.pendingDeletedSessionIds;
  win.__PI_ENH_CONFIRMED_DELETED_SESSION_IDS__ = ctx.confirmedDeletedSessionIds;
  return ctx;
}

export function initCoreLifecycle(ctx: EnhancementsKernelContext): void {
  const { win, doc, activeCleanups, addManagedTimeout, addManagedListener } = ctx;
  const eng = win.__PI_ENH_CORE_UI_ENGINE__;

  const nativeNotificationPolicy = () => {
    const p = win.__PI_NATIVE_NOTIFICATION_POLICY__;
    return p?.version === 1 ? p : null;
  };

  let coreUiRuntime: any = null;
  let notifCtrl: any = null;

  const getCoreUiRuntime = () => {
    if (coreUiRuntime) return coreUiRuntime;
    const e = win.__PI_ENH_CORE_UI_ENGINE__ || eng;
    if (!e?.createCoreUiRuntime) return null;
    coreUiRuntime = e.createCoreUiRuntime({
      window: win,
      document: doc,
      navigator: typeof navigator !== "undefined" ? navigator : undefined,
      activeCleanups,
      isDisposed: () => ctx.isDisposed,
      addManagedTimeout,
      nativeNotificationPolicy,
      isNotificationEnabled: (id: string) => ctx.fn.isNotificationEnabled(id),
      recordNotificationEvent: (m: string, t?: string, c?: string, ex?: any) => ctx.fn.recordNotificationEvent(m, t, c, ex),
      classifyNotification: (m: string, t?: string, c?: string) => ctx.fn.classifyNotification(m, t, c),
      isNotificationCenterEnabled: () => notifCtrl?.isNotificationCenterEnabled?.() ?? true,
      getNativeNoticeType: (n: any) => notifCtrl?.getNativeNoticeType?.(n) ?? "info",
      isHardIgnoredNativeReactElement: (el: any) => ctx.fn.isHardIgnoredNativeReactElement(el),
      syncApprovalSound: () => ctx.fn.syncApprovalSound(),
      syncDesktopAttention: () => ctx.fn.syncDesktopAttention(),
    });
    return coreUiRuntime;
  };

  const getNotifCtrl = () => {
    if (notifCtrl) return notifCtrl;
    const e = win.__PI_ENH_CORE_UI_ENGINE__ || eng;
    if (!e?.createNotificationRuntimeController) return null;
    notifCtrl = e.createNotificationRuntimeController({
      window: win,
      document: doc,
      localStorage: win.localStorage,
      isDisposed: () => ctx.isDisposed,
      isPluginEnabled: (id: string) => ctx.fn.isPluginEnabled(id),
      isHardIgnoredNativeReactElement: (el: any) => ctx.fn.isHardIgnoredNativeReactElement(el),
      addManagedListener,
      addManagedTimeout,
      showToast: (m: string, i?: any, d?: number) => ctx.fn.showToast(m, i, d),
      getCoreUiRuntime,
    });
    return notifCtrl;
  };

  ctx.fn.isNotificationEnabled = (id) => getNotifCtrl()?.isNotificationEnabled?.(id) ?? true;
  ctx.fn.classifyNotification = (msg, type = "info", ch = "native") =>
    getNotifCtrl()?.classifyNotification?.(msg, type, ch) ?? "native-info";
  ctx.fn.recordNotificationEvent = (m, t = "info", c = "native", e = null) =>
    getNotifCtrl()?.recordNotificationEvent?.(m, t, c, e);
  ctx.fn.scanNativeNotices = (r) => getNotifCtrl()?.scanNativeNotices?.(r);
  ctx.fn.showToast = (m, i = null, d = 2400) => getCoreUiRuntime()?.showToast?.(m, i, d);
  ctx.fn.showQueueSecurityWarningToast = (m, d = 5500) =>
    getCoreUiRuntime()?.showQueueSecurityWarningToast?.(m, d);
  ctx.fn.copyText = (t, s = "已复制") => getCoreUiRuntime()?.copyText?.(t, s);

  getNotifCtrl();
  getCoreUiRuntime();
  if (doc) ctx.fn.scanNativeNotices(doc);

  win.__PI_ENH_SCAN_NATIVE_NOTICES__ = ctx.fn.scanNativeNotices;
  win.__PI_ENH_NOTIFICATION_SETTINGS__ = {
    getChannels: () => (win.__PI_ENH_CORE_UI_ENGINE__?.NOTIFICATION_CHANNELS || []),
    getSettings: () => getNotifCtrl()?.readNotificationSettings?.() ?? (nativeNotificationPolicy()?.getSettings?.() || {}),
    setEnabled: (id: string, en: boolean) => getNotifCtrl()?.setNotificationEnabled?.(id, en) ?? false,
    isEnabled: (id: string) => ctx.fn.isNotificationEnabled(id),
    getHistory: () => getNotifCtrl()?.readNotificationHistory?.() ?? (nativeNotificationPolicy()?.getHistory?.() || []),
    clearHistory: () => getNotifCtrl()?.clearNotificationHistory?.(),
  };
}
