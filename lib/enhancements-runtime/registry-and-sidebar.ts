/* eslint-disable @typescript-eslint/no-explicit-any */
import { installNativePluginRegistryEngine } from "../native-plugin-registry-engine.ts";
import { installNativeSidebarMetadataEngine } from "../native-sidebar-metadata-engine.ts";
import { installNativeModelMetadataEngine } from "../native-model-metadata-engine.ts";
import { installNativeRegistryHelpersEngine } from "../native-registry-helpers-engine.ts";
import { installNativeArchiveIdbEngine } from "../native-archive-idb-engine.ts";
import { installNativeArchiveStateEngine } from "../native-archive-state-engine.ts";
import { installNativeSidebarGroupsEngine } from "../native-sidebar-groups-engine.ts";
import { installNativeProjectStatusEngine } from "../native-project-status-engine.ts";
import { registerNativeWatermarksBridge } from "../native-sidebar-watermarks.ts";
import { installNativeUserReconcileBridge } from "../native-user-message-reconcile.ts";
import {
  ARCHIVED_REVISION_STORAGE_KEY,
  ARCHIVED_SESSION_STORAGE_KEY,
  DECORATION_OP_PREFIX,
  DURABLE_STATE_REVISION_KEY,
  ENHANCEMENT_SETTINGS_STORAGE_KEY,
  PINNED_SESSION_STORAGE_KEY,
  SESSION_COLORS_REVISION_KEY,
  SESSION_COLOR_STORAGE_KEY,
  SESSION_READ_WATERMARKS_STORAGE_KEY,
  SESSION_TAGS_REVISION_KEY,
  SESSION_TAGS_STORAGE_KEY,
  SESSION_TAG_MAPPING_STORAGE_KEY,
  UNREAD_SESSION_STORAGE_KEY,
} from "./core-lifecycle.ts";
import type { EnhancementsKernelContext } from "./types.ts";


export function createSessionModelStore(deps: {
  win: any;
  isDisposed: () => boolean;
  isSessionDeleted: (id: string) => boolean;
  isPluginEnabled: (id: string) => boolean;
  isDraftSessionModelId: (id: string) => boolean;
  getModelMetadataCtrl: () => any;
  getModelMetadataEngine: () => any;
  earlyModelRequests: Set<string>;
}) {
  return {
    get: (id: string) => {
      if (!id || deps.isDraftSessionModelId(id)) return null;
      const ctrl = deps.getModelMetadataCtrl();
      if (ctrl) return ctrl.getStore().get(id);
      return deps.getModelMetadataEngine()?.readPersistedSessionModelEntry?.(deps.win?.localStorage ?? null, id) ?? null;
    },
    request: (id: string) => {
      if (!id || deps.isDraftSessionModelId(id) || deps.isDisposed() || deps.isSessionDeleted(id) || !deps.isPluginEnabled("session-model-label") || id.startsWith("codex:")) return;
      const ctrl = deps.getModelMetadataCtrl();
      if (ctrl) ctrl.getStore().request(id);
      else deps.earlyModelRequests.add(id);
    },
  };
}

export function syncSessionTagsWith(deps: {
  win: any;
  invalidateSearchCache: () => void;
  requestSessionListRefresh: (loading: boolean, force: boolean) => void;
}) {
  try { deps.invalidateSearchCache(); } catch {}
  try { deps.win.dispatchEvent(new Event("pi:session-tag-filter-change")); } catch {}
  try {
    if (typeof deps.win.__PI_ENH_RERENDER_SESSIONS__ === "function") {
      deps.win.__PI_ENH_RERENDER_SESSIONS__();
      return;
    }
  } catch {}
  deps.requestSessionListRefresh(false, true);
}

export async function restoreSearchResultWith(
  sessionId: string,
  deps: {
    restoreArchivedSession: (id: string) => Promise<any>;
    requestSessionListRefresh: () => void;
    showToast: (msg: string, icon?: string, ms?: number) => void;
    sessionArchiveIcon: string;
  },
) {
  const result = await deps.restoreArchivedSession(sessionId);
  if (!result?.ok && result?.uncertain) {
    deps.requestSessionListRefresh();
    deps.showToast("还原结果待核对，已刷新列表状态，请确认是否已从归档恢复", deps.sessionArchiveIcon, 6500);
    return result;
  }
  deps.requestSessionListRefresh();
  if (!result?.ok) deps.showToast(result?.error || "还原未确认；本地操作意图已保留", deps.sessionArchiveIcon, 6500);
  else deps.showToast("已确认还原会话", deps.sessionArchiveIcon);
  return result;
}

export function initRegistryAndSidebar(ctx: EnhancementsKernelContext): void {
  const { win, doc, activeCleanups, addManagedListener, addManagedTimeout } = ctx;

  const pluginRegistryEng = installNativePluginRegistryEngine() || win.__PI_ENH_PLUGIN_REGISTRY_ENGINE__;
  const sidebarMetadataEng = installNativeSidebarMetadataEngine() || win.__PI_ENH_SIDEBAR_METADATA_ENGINE__;
  const modelMetadataEng = installNativeModelMetadataEngine() || win.__PI_ENH_MODEL_METADATA_ENGINE__;
  const registryHelpersEng = installNativeRegistryHelpersEngine() || win.__PI_ENH_REGISTRY_HELPERS_ENGINE__;
  installNativeArchiveIdbEngine();
  installNativeArchiveStateEngine();
  installNativeSidebarGroupsEngine();
  const projectStatusEng = installNativeProjectStatusEngine() || win.__PI_ENH_PROJECT_STATUS_ENGINE__;

  const unregisterWatermarks = registerNativeWatermarksBridge(win as any);
  activeCleanups.push(unregisterWatermarks);

  const ENHANCEMENT_PLUGINS = pluginRegistryEng?.ENHANCEMENT_PLUGINS || [];
  const ENHANCEMENT_MODULES = pluginRegistryEng?.ENHANCEMENT_MODULES || [];
  const ENHANCEMENT_SUITE_VERSION = ctx.standaloneVersion;

  win.__PI_ENH_CATALOG__ = { plugins: ENHANCEMENT_PLUGINS, modules: ENHANCEMENT_MODULES };

  const onPluginStateChanged = (id: string, enabled: boolean) => {
    const syncTriggers = [
      "session-item-compact", "turn-duration", "turn-number-indicator", "model-generation-speed",
      "turn-usage-total", "session-pin-archive", "session-color-tag", "session-multi-tags",
      "session-batch-delete", "task-tool-auto-collapse", "tool-card-layout-stability",
      "compaction-auto-collapse", "pi-mail-auto-collapse", "markdown-list-alignment",
      "quick-action-buttons", "composer-markdown-paste", "composer-goal-bar",
      "composer-draft-cache", "code-block-scan-guard", "local-path-launcher",
      "local-markdown-image", "mermaid-diagram-render", "session-search-shortcut",
      "session-search-project-folding", "session-memory-cache", "subagent-dispatch-cards",
      "subagent-model-override",
    ];
    if (syncTriggers.includes(id)) ctx.fn.scheduleDomSync("full");
    if (id === "client-crash-diagnostics") win.__PI_ENH_CRASH_DIAGNOSTICS__?.setEnabled?.(Boolean(enabled));
    if (id === "local-path-launcher") {
      if (enabled) ctx.fn.syncLocalPathLauncher();
      else ctx.fn.removeLocalPathLauncher();
    }
    if (id === "session-memory-cache" && !enabled) ctx.fn.clearSessionMemoryCache();
    if (id === "model-generation-speed") {
      ctx.fn.syncAllModelSpeedBadges();
      try { win.dispatchEvent(new Event("pi:native-model-speed-change")); } catch {}
    }
    if (id === "task-tool-auto-collapse") {
      ctx.fn.syncAllTaskToolAutoCollapse?.();
      try { win.dispatchEvent(new Event("pi-enh-process-collapse-change")); } catch {}
    }
    if (id === "compaction-auto-collapse") {
      try { win.dispatchEvent(new Event("pi:compaction-preferences-change")); } catch {}
    }
    if (id === "subagent-model-override") {
      ctx.fn.stopSessionModelRequests();
      if (enabled) ctx.fn.scheduleDomSync("full");
    }
    if (id === "session-item-compact") {
      if (enabled) ctx.fn.syncSessionItemCompact();
      else ctx.fn.removeSessionItemCompact();
    }
    if (id === "composer-markdown-paste" && !enabled) ctx.fn.removeComposerMarkdownFormat();
    if (id === "composer-modes") {
      if (enabled) {
        ctx.fn.syncComposerModes();
        void ctx.fn.querySessionModeState(ctx.fn.getEffectiveComposerSessionId());
      } else {
        ctx.fn.handleComposerModesDisabled();
      }
    }
    if (id === "at-mention-plugins") ctx.fn.syncAtMentionPluginsPluginState(enabled);
    if (id === "excel-sheet-preview") {
      try { win.dispatchEvent(new CustomEvent("pi:excel-sheet-preview-preferences-change", { detail: { enabled: Boolean(enabled) } })); } catch {}
    }
    if (id === "code-block-scan-guard") {
      if (enabled) ctx.fn.startCodeBlockScanGuard();
      else ctx.fn.stopCodeBlockScanGuard();
    }
    if (id === "composer-queue-panel") {
      if (enabled) ctx.fn.syncComposerQueuePanel();
      else ctx.fn.removeComposerQueuePanel();
    }
    if (id === "project-status-indicator") ctx.fn.setProjectStatusMonitoring(enabled);
    if (id === "image-dblclick-preview") {
      if (enabled) ctx.fn.syncImageDblClickPreview();
      else ctx.fn.removeImageDblClickPreview();
    }
    if (id === "quick-action-buttons") {
      if (enabled) ctx.fn.syncQuickActionButtons();
      else ctx.fn.removeQuickActionButtons();
    }
    if (id === "bottom-shortcuts-bar") {
      ctx.fn.syncBottomShortcutsBar();
      ctx.fn.syncTabShortcutsInSettings();
    }
    if (id === "session-batch-delete") {
      if (!enabled) ctx.fn.setSessionBatchMode(false);
      ctx.fn.syncSessionBatchActions();
    }
    if ([
      "composer-modes", "model-thinking-memory", "composer-clean-placeholder",
      "turn-number-indicator", "turn-duration", "model-generation-speed",
      "turn-usage-total", "tool-card-layout-stability",
    ].includes(id)) {
      try { win.dispatchEvent(new Event("pi-native-composer-preferences-change")); } catch {}
    }
    if (id === "model-thinking-memory") {
      try { win.dispatchEvent(new CustomEvent("pi:thinking-persistence-change", { detail: { enabled: Boolean(enabled) } })); } catch {}
    }
    if (id === "session-search-shortcut" || id === "session-search-project-folding") {
      try { win.dispatchEvent(new Event("pi:session-search-preferences-change")); } catch {}
    }
  };

  const readStorage = (key: string): string | null => {
    try { return win.localStorage ? win.localStorage.getItem(key) : null; } catch { return null; }
  };

  let pluginRegistryCtrl: any = null;
  const getPluginRegistryCtrl = () => {
    if (pluginRegistryCtrl) return pluginRegistryCtrl;
    const eng = win.__PI_ENH_PLUGIN_REGISTRY_ENGINE__ || pluginRegistryEng;
    if (!eng?.createPluginRegistryController) return null;
    pluginRegistryCtrl = eng.createPluginRegistryController({
      storageGet: readStorage,
      storageSet: (k: string, v: string) => ctx.fn.safeSetLocalStorage(k, v),
      onPluginStateChanged,
      syncPanelControls: () => { win.__PI_ENH_SYNC_PANEL_CONTROLS__?.(); },
      enforceCacheLru: () => { win.__PI_ENH_ENFORCE_CACHE_LRU__?.(); },
      onSettingsChange: (cfg: any) => {
        ctx.hasStoredEnhancementConfigInitially = true;
        for (const eventName of ["pi-enh-settings-change", "pi-enh-settings-changed"]) {
          try { win.dispatchEvent(new CustomEvent(eventName, { detail: cfg })); } catch {}
        }
      },
      modules: ENHANCEMENT_MODULES.length ? ENHANCEMENT_MODULES : undefined,
      plugins: ENHANCEMENT_PLUGINS.length ? ENHANCEMENT_PLUGINS : undefined,
    });
    return pluginRegistryCtrl;
  };

  ctx.fn.isPluginEnabled = (id) => {
    const c = getPluginRegistryCtrl();
    if (c) return c.isPluginEnabled(id);
    return true;
  };
  ctx.fn.setPluginEnabled = (id, en) => getPluginRegistryCtrl()?.setPluginEnabled?.(id, en);
  ctx.fn.isModuleEnabled = (id) => getPluginRegistryCtrl()?.isModuleEnabled?.(id) ?? true;
  ctx.fn.setModuleEnabled = (id, en) => getPluginRegistryCtrl()?.setModuleEnabled?.(id, en);
  ctx.fn.isPluginSelected = (id) => getPluginRegistryCtrl()?.isPluginSelected?.(id) ?? ctx.fn.isPluginEnabled(id);
  ctx.fn.getEnhancementModule = (id) => getPluginRegistryCtrl()?.getEnhancementModule?.(id) ?? ENHANCEMENT_MODULES.find((m: any) => m.id === id) ?? null;
  ctx.fn.getModuleState = (id) => getPluginRegistryCtrl()?.getModuleState?.(id) ?? { enabled: true, selectedCount: 0, enabledCount: 0, active: 0, selected: 0, total: 0, state: "on" };
  ctx.fn.toggleModuleFromPanel = (id) => getPluginRegistryCtrl()?.toggleModuleFromPanel?.(id);
  ctx.fn.resetEnhancementSettings = () => getPluginRegistryCtrl()?.resetEnhancementSettings?.();
  ctx.fn.getPluginSettingDefinition = (f, k) => getPluginRegistryCtrl()?.getPluginSettingDefinition?.(f, k) ?? null;
  ctx.fn.getPluginSetting = (f, k) => {
    const c = getPluginRegistryCtrl();
    if (c) return c.getPluginSetting(f, k);
    const s = ENHANCEMENT_PLUGINS.find((p: any) => p?.id === f)?.settings?.find((x: any) => x?.key === k);
    return s?.default;
  };
  ctx.fn.setPluginSetting = (f, k, v) => getPluginRegistryCtrl()?.setPluginSetting?.(f, k, v) ?? v;

  const getEnhancementConfig = () => getPluginRegistryCtrl()?.getEnhancementConfig?.() ?? { schemaVersion: 1, modules: {}, features: {}, settings: {} };

  const clearModelScopeWarningVisibility = () => {
    (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.clearModelScopeWarningVisibility?.();
  };
  const syncModelScopeWarnings = () => {
    (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.syncModelScopeWarnings?.({ isPluginEnabled: ctx.fn.isPluginEnabled });
  };
  (ctx.fn as any).syncModelScopeWarnings = syncModelScopeWarnings;

  Object.assign(win, {
    __PI_ENH_SYNC_MODEL_SCOPE_WARNINGS__: syncModelScopeWarnings,
    __PI_ENH_PLUGINS__: ENHANCEMENT_PLUGINS,
    __PI_ENH_MODULES__: ENHANCEMENT_MODULES,
    __PI_ENH_SUITE_VERSION__: ENHANCEMENT_SUITE_VERSION,
    __PI_ENH_IS_MODULE_ENABLED__: ctx.fn.isModuleEnabled,
    __PI_ENH_SET_MODULE__: ctx.fn.setModuleEnabled,
    __PI_ENH_GET_MODULE_STATE__: ctx.fn.getModuleState,
    __PI_ENH_RESET_SETTINGS__: ctx.fn.resetEnhancementSettings,
    __PI_ENH_IS_PLUGIN_ENABLED__: ctx.fn.isPluginEnabled,
    __PI_ENH_SET_PLUGIN__: ctx.fn.setPluginEnabled,
    __PI_ENH_GET_PLUGIN_SETTING__: ctx.fn.getPluginSetting,
    __PI_ENH_SET_PLUGIN_SETTING__: ctx.fn.setPluginSetting,
    __PI_ENH_CONFIG__: getEnhancementConfig(),
  });

  win.__PI_ENH_CRASH_DIAGNOSTICS__?.setEnabled?.(ctx.fn.isPluginEnabled("client-crash-diagnostics"));
  for (const ev of ["pi:compaction-preferences-change", "pi:composer-image-zoom-preferences-change"]) {
    try { win.dispatchEvent(new Event(ev)); } catch {}
  }
  try { win.dispatchEvent(new CustomEvent("pi:thinking-persistence-change", { detail: { enabled: ctx.fn.isPluginEnabled("thinking-persistence") } })); } catch {}
  try { win.dispatchEvent(new CustomEvent("pi:composer-file-paste-preferences-change", { detail: { enabled: ctx.fn.isPluginEnabled("composer-file-paste") } })); } catch {}

  installNativeUserReconcileBridge(ctx.fn.isPluginEnabled);

  ctx.fn.getRecentlyRestoredArchivedIds = () => (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.getRecentlyRestoredArchivedIds?.() || new Set();
  ctx.fn.markSessionAsRecentlyRestored = (id) => (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.markSessionAsRecentlyRestored?.(id);
  ctx.fn.unmarkSessionAsRecentlyRestored = (id) => (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.unmarkSessionAsRecentlyRestored?.(id);
  ctx.fn.isSessionRecentlyArchived = (id) => Boolean((win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.isSessionRecentlyArchived?.(id));
  ctx.fn.markSessionAsRecentlyArchived = (id) => (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.markSessionAsRecentlyArchived?.(id);
  ctx.fn.unmarkSessionAsRecentlyArchived = (id) => (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.unmarkSessionAsRecentlyArchived?.(id);

  const emptyModelMap = new Map<string, AbortController>();
  const earlyModelRequests = new Set<string>();
  let modelMetadataCtrl: any = null;
  const getModelMetadataCtrl = () => {
    if (modelMetadataCtrl) return modelMetadataCtrl;
    const eng = win.__PI_ENH_MODEL_METADATA_ENGINE__ || modelMetadataEng;
    if (!eng?.createModelMetadataController) return null;
    modelMetadataCtrl = eng.createModelMetadataController({
      window: win,
      localStorage: win.localStorage,
      isDisposed: () => ctx.isDisposed,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      isSessionDeleted: ctx.fn.isSessionDeleted,
      addManagedTimeout,
      getInFlightSessionDetailRequests: () => ctx.inFlightSessionDetailRequests,
    });
    return modelMetadataCtrl;
  };

  const isDraftSessionModelId = (id: unknown) => typeof id === "string" && id.startsWith("new:");
  ctx.fn.recordSessionModelMetadataFromPayload = (id, p) => getModelMetadataCtrl()?.recordSessionModelMetadataFromPayload?.(id, p);
  ctx.fn.publishSessionModelMetadata = (id) => getModelMetadataCtrl()?.publishSessionModelMetadata?.(id);
  ctx.fn.removeSessionItemCompact = () => (win.__PI_ENH_PLUGIN_REGISTRY_ENGINE__ || pluginRegistryEng)?.removeSessionItemCompact?.(doc ?? null);
  ctx.fn.syncSessionItemCompact = () => {
    (win.__PI_ENH_PLUGIN_REGISTRY_ENGINE__ || pluginRegistryEng)?.syncSessionItemCompact?.({
      doc: doc ?? null,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      isSearchOpen: () => ctx.fn.isSessionSearchOpen(),
    });
  };
  ctx.fn.stopSessionModelRequests = () => {
    earlyModelRequests.clear();
    getModelMetadataCtrl()?.stopSessionModelRequests?.();
  };

  const sessionModelStore = createSessionModelStore({
    win,
    isDisposed: () => ctx.isDisposed,
    isSessionDeleted: ctx.fn.isSessionDeleted,
    isPluginEnabled: ctx.fn.isPluginEnabled,
    isDraftSessionModelId,
    getModelMetadataCtrl,
    getModelMetadataEngine: () => win.__PI_ENH_MODEL_METADATA_ENGINE__ || modelMetadataEng,
    earlyModelRequests,
  });

  win.__PI_ENH_SESSION_MODEL_STORE__ = sessionModelStore;
  try { win.dispatchEvent(new Event("pi:session-model-store-ready")); } catch {}
  for (const sid of Array.from(earlyModelRequests)) {
    earlyModelRequests.delete(sid);
    getModelMetadataCtrl()?.getStore()?.request?.(sid);
  }
  addManagedListener(win, "storage", (e: StorageEvent) => getModelMetadataCtrl()?.handleStorageEvent?.(e));
  activeCleanups.push(() => {
    ctx.fn.stopSessionModelRequests();
    if (win.__PI_ENH_SESSION_MODEL_STORE__ === sessionModelStore) delete win.__PI_ENH_SESSION_MODEL_STORE__;
    try { win.dispatchEvent(new Event("pi:session-model-store-ready")); } catch {}
  });

  // Registry helpers controller
  let regHelpersCtrl: any = null;
  const getRegHelpersCtrl = () => {
    if (regHelpersCtrl) return regHelpersCtrl;
    const eng = win.__PI_ENH_REGISTRY_HELPERS_ENGINE__ || registryHelpersEng;
    if (!eng?.createRegistryHelpersController) return null;
    regHelpersCtrl = eng.createRegistryHelpersController({
      window: win,
      localStorage: win.localStorage,
      document: doc,
      isDisposed: () => ctx.isDisposed,
      isLoginPage: ctx.fn.isLoginPage,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      getPluginSetting: ctx.fn.getPluginSetting,
      setPluginSetting: ctx.fn.setPluginSetting,
      getBaseFetch: () => ctx.baseFetch || ctx.originalWindowFetch,
      getSidebarMetadataEngine: () => win.__PI_ENH_SIDEBAR_METADATA_ENGINE__,
      getArchiveIdbEngine: () => win.__PI_ENH_ARCHIVE_IDB_ENGINE__,
      getArchiveStateEngine: () => win.__PI_ENH_ARCHIVE_STATE_ENGINE__,
      getSidebarGroupsEngine: () => win.__PI_ENH_SIDEBAR_GROUPS_ENGINE__,
      getPendingDecorationOperations: () => ctx.pendingDecorationOperations,
      getPendingPersistDecorationsTimer: () => ctx.pendingPersistDecorationsTimer,
      setPendingPersistDecorationsTimer: (t: any) => { ctx.pendingPersistDecorationsTimer = t; },
      getPendingPersistDecorationsResolvers: () => ctx.pendingPersistDecorationsResolvers,
      getPendingDeletedSessionIds: () => ctx.pendingDeletedSessionIds,
      getConfirmedDeletedSessionIds: () => ctx.confirmedDeletedSessionIds,
      getPendingModelMetadataQueue: () => getModelMetadataCtrl()?.getPendingQueue?.() || [],
      getSessionModelControllers: () => getModelMetadataCtrl()?.getControllers?.() || emptyModelMap,
      publishSessionModelMetadata: ctx.fn.publishSessionModelMetadata,
      sessionColorIds: new Set(["blue", "green", "yellow", "orange", "red", "purple"]),
      enhancementSettingsStorageKey: ENHANCEMENT_SETTINGS_STORAGE_KEY,
      hasStoredEnhancementConfigInitially: () => ctx.hasStoredEnhancementConfigInitially,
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
      sessionPinnedHeaderHeight: 28,
      sessionRecentsHeaderHeight: 34,
      sessionNormalItemHeight: 54,
      knownSessionsMap: ctx.knownSessionsMap,
      knownSessionTitles: ctx.knownSessionTitles,
      sessionMemoryCache: ctx.sessionMemoryCache,
      persistentSessionEpochs: ctx.persistentSessionEpochs,
      activeCleanups,
      invalidatePersistentSession: (s: string) => (win.__PI_ENH_SESSION_CACHE_ENGINE__?.invalidatePersistentSession?.(s) || Promise.resolve()),
      markSessionRunning: (s: string, r: boolean, o?: any) => win.__PI_ENH_MARK_SESSION_RUNNING__?.(s, r, o),
      readUnreadSessionIds: ctx.fn.readUnreadSessionIds,
      writeUnreadSessionIds: ctx.fn.writeUnreadSessionIds,
      showToast: ctx.fn.showToast,
      sessionArchiveIcon: ctx.sessionArchiveIcon,
      withMutationGuard: ctx.withMutationGuard,
      syncSessionTags: ctx.fn.syncSessionTags,
      closeSessionTagsPopover: ctx.fn.closeSessionTagsPopover,
      getActiveSessionTagsTriggerItem: () => ctx.activeSessionTagsTriggerItem,
      setActiveSessionTagsTriggerItem: (v: any) => { ctx.activeSessionTagsTriggerItem = v; },
      triggerShortcutNavigation: ctx.fn.triggerShortcutNavigation,
      closeMenu: ctx.fn.closeMenu,
      requestSessionListRefresh: ctx.fn.requestSessionListRefresh,
      reconcileUnreadSessions: ctx.fn.reconcileUnreadSessions,
      getRecentlyRestoredArchivedIds: ctx.fn.getRecentlyRestoredArchivedIds,
      markSessionAsRecentlyArchived: ctx.fn.markSessionAsRecentlyArchived,
      unmarkSessionAsRecentlyArchived: ctx.fn.unmarkSessionAsRecentlyArchived,
      markSessionAsRecentlyRestored: ctx.fn.markSessionAsRecentlyRestored,
      unmarkSessionAsRecentlyRestored: ctx.fn.unmarkSessionAsRecentlyRestored,
      isSessionRecentlyArchived: ctx.fn.isSessionRecentlyArchived,
      computeSessionTitle: ctx.fn.computeSessionTitle,
      getLocalArchivedRevision: ctx.fn.getLocalArchivedRevision,
      setLocalArchivedRevision: ctx.fn.setLocalArchivedRevision,
      getHasPendingArchivedPush: () => ctx.hasPendingArchivedPush,
      setHasPendingArchivedPush: (v: boolean) => { ctx.hasPendingArchivedPush = Boolean(v); },
      renderArchivedPanel: (p: any, n: any) => ctx.fn.renderArchivedPanel(p, n),
      getLatestKnownSessionGroups: () => ctx.latestKnownSessionGroups,
      setLatestKnownSessionGroups: (g: any[]) => { ctx.latestKnownSessionGroups = g; },
      getActiveSessionFilterTagId: () => ctx.activeSessionFilterTagId,
      scheduleImmediateSidebarRowsSync: () => ctx.fn.scheduleSidebarRowsSync(),
      getCurrentProjectStatusKey: () => ctx.fn.getCurrentProjectStatusKey(),
      getSessionProjectStatusKey: (sid: string) => ctx.fn.getProjectStatusCtrl()?.getSessionProjectStatusKey?.(sid) ?? null,
      getCrossDeviceSyncChannel: () => ctx.crossDeviceSyncChannel,
    });
    return regHelpersCtrl;
  };
  ctx.fn.getRegHelpersCtrl = getRegHelpersCtrl;

  const DEFAULT_TAG_PALETTE = (registryHelpersEng?.DEFAULT_TAG_PALETTE) || [{ name: "天蓝", color: "#38bdf8", bg: "rgba(56, 189, 248, 0.16)", border: "rgba(56, 189, 248, 0.35)" }];
  const runWithModelsConfigLock = <T,>(task: () => Promise<T>): Promise<T> => getRegHelpersCtrl()?.runWithModelsConfigLock?.(task) ?? task();

  ctx.fn.syncManifestSessionColors = (force = false) => getRegHelpersCtrl()?.syncManifestSessionColors?.(force) ?? Promise.resolve();
  ctx.fn.syncSessionColorEffects = () => getRegHelpersCtrl()?.syncSessionColorEffects?.();
  ctx.fn.getArchiveIdbRuntime = () => getRegHelpersCtrl()?.getArchiveIdbRuntime?.() ?? null;
  const readSessionColors = () => getRegHelpersCtrl()?.readSessionColors?.() ?? {};
  const persistDecorationsToServer = () => getRegHelpersCtrl()?.persistDecorationsToServer?.() ?? Promise.resolve(false);

  win.__PI_ENH_SET_SESSION_COLOR__ = () => false;
  win.__PI_ENH_CLEAR_SESSION_COLOR__ = () => false;
  win.__PI_ENH_SYNC_MANIFEST_SESSION_COLORS__ = ctx.fn.syncManifestSessionColors;
  win.__PI_ENH_PERSIST_SESSION_COLORS_TO_SERVER__ = () => persistDecorationsToServer();

  const readSessionTagsDefinitions = () => getRegHelpersCtrl()?.readSessionTagsDefinitions?.() ?? [];
  const writeSessionTagsDefinitions = (t: any) => getRegHelpersCtrl()?.writeSessionTagsDefinitions?.(t);
  const readSessionTagMappings = () => getRegHelpersCtrl()?.readSessionTagMappings?.() ?? {};
  const writeSessionTagMappings = (m: any) => getRegHelpersCtrl()?.writeSessionTagMappings?.(m);
  const createSessionTag = (n: string, c = null) => getRegHelpersCtrl()?.createSessionTag?.(n, c);
  const updateSessionTag = (id: string, u: any) => Boolean(getRegHelpersCtrl()?.updateSessionTag?.(id, u));
  const deleteSessionTag = (id: string) => Boolean(getRegHelpersCtrl()?.deleteSessionTag?.(id));
  const getSessionTagIds = (sid: string) => getRegHelpersCtrl()?.getSessionTagIds?.(sid) ?? [];
  const getSessionTags = (sessionId: string) => {
    if (!ctx.fn.isPluginEnabled("session-tags")) return [];
    const validMap = new Map(readSessionTagsDefinitions().map((t: any) => [t.id, t]));
    return getSessionTagIds(sessionId).map((id: string) => validMap.get(id)).filter(Boolean);
  };
  const toggleSessionTag = (sid: string, tid: string) => Boolean(getRegHelpersCtrl()?.toggleSessionTag?.(sid, tid));
  const addSessionTag = (sid: string, tid: string) => Boolean(getRegHelpersCtrl()?.addSessionTag?.(sid, tid));
  const clearSessionTags = (sid: string) => Boolean(getRegHelpersCtrl()?.clearSessionTags?.(sid));
  ctx.fn.syncManifestSessionTags = (force = false) => getRegHelpersCtrl()?.syncManifestSessionTags?.(force) ?? Promise.resolve();
  const persistSessionTagsToServer = () => getRegHelpersCtrl()?.persistSessionTagsToServer?.() ?? Promise.resolve(false);

  ctx.fn.syncSessionTags = () => syncSessionTagsWith({
    win,
    invalidateSearchCache: ctx.fn.invalidateSearchCache,
    requestSessionListRefresh: ctx.fn.requestSessionListRefresh,
  });
  addManagedListener(win, "storage", (event: StorageEvent) => {
    if (event.key === null || event.key === SESSION_TAGS_STORAGE_KEY || event.key === SESSION_TAG_MAPPING_STORAGE_KEY) {
      ctx.fn.syncSessionTags();
    }
  });

  ctx.fn.closeSessionTagsPopover = (alsoCloseMenu = false) => {
    if (ctx.activeSessionTagsCleanup) { ctx.activeSessionTagsCleanup(); ctx.activeSessionTagsCleanup = null; }
    if (ctx.activeSessionTagsPopover) { ctx.activeSessionTagsPopover.remove(); ctx.activeSessionTagsPopover = null; }
    if (ctx.activeSessionTagsTriggerItem) {
      ctx.activeSessionTagsTriggerItem.classList?.remove("is-submenu-open");
      if (ctx.activeSessionTagsTriggerItem._openSubmenuTimer) { clearTimeout(ctx.activeSessionTagsTriggerItem._openSubmenuTimer); ctx.activeSessionTagsTriggerItem._openSubmenuTimer = null; }
      if (ctx.activeSessionTagsTriggerItem._closeSubmenuTimer) { clearTimeout(ctx.activeSessionTagsTriggerItem._closeSubmenuTimer); ctx.activeSessionTagsTriggerItem._closeSubmenuTimer = null; }
      ctx.activeSessionTagsTriggerItem = null;
    }
    if (ctx.activeMenu) ctx.activeMenu.querySelector?.('.pi-enh-menu-item[data-action="open-session-tags"]')?.classList?.remove("is-submenu-open");
    try { win.__PI_ENH_CLOSE_NATIVE_SESSION_TAGS_POPOVER__?.(alsoCloseMenu); } catch {}
    if (alsoCloseMenu) ctx.fn.closeMenu();
  };
  const openSessionTagsPopover = (sessionId: string, triggerItem: any, event: any, triggerRect: any) =>
    getRegHelpersCtrl()?.openSessionTagsPopover?.(sessionId, triggerItem, event, triggerRect);

  win.__PI_ENH_GET_SESSION_TAGS__ = getSessionTags;
  Object.assign(win, {
    __PI_ENH_READ_SESSION_TAGS__: readSessionTagsDefinitions,
    __PI_ENH_WRITE_SESSION_TAGS__: writeSessionTagsDefinitions,
    __PI_ENH_READ_SESSION_TAG_MAPPINGS__: readSessionTagMappings,
    __PI_ENH_WRITE_SESSION_TAG_MAPPINGS__: writeSessionTagMappings,
    __PI_ENH_CREATE_SESSION_TAG__: createSessionTag,
    __PI_ENH_UPDATE_SESSION_TAG__: updateSessionTag,
    __PI_ENH_DELETE_SESSION_TAG__: deleteSessionTag,
    __PI_ENH_TOGGLE_SESSION_TAG__: toggleSessionTag,
    __PI_ENH_ADD_SESSION_TAG__: addSessionTag,
    __PI_ENH_CLEAR_SESSION_TAGS__: clearSessionTags,
    __PI_ENH_SYNC_SESSION_TAGS__: ctx.fn.syncSessionTags,
    __PI_ENH_SYNC_MANIFEST_SESSION_TAGS__: ctx.fn.syncManifestSessionTags,
    __PI_ENH_PERSIST_SESSION_TAGS_TO_SERVER__: persistSessionTagsToServer,
    __PI_ENH_PERSIST_DECORATIONS_TO_SERVER__: persistDecorationsToServer,
    __PI_ENH_OPEN_SESSION_TAGS_POPOVER__: openSessionTagsPopover,
    __PI_ENH_CLOSE_SESSION_TAGS_POPOVER__: ctx.fn.closeSessionTagsPopover,
  });
  Object.defineProperty(win, "__PI_ENH_DEFAULT_TAG_PALETTE__", {
    configurable: true,
    get: () => win.__PI_ENH_REGISTRY_HELPERS_ENGINE__?.DEFAULT_TAG_PALETTE || DEFAULT_TAG_PALETTE,
  });

  getRegHelpersCtrl()?.registerDurableLifecycle?.(ctx.initialRawEnhancementStorage);
  try {
    win.localStorage?.removeItem("pi-enh-session-odoo-addons-v1");
    win.localStorage?.removeItem("pi-enh-session-odoo-addons-v2");
  } catch {}

  const getSessionOdooAddons = (sessionId: string) =>
    (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.getSessionOdooAddons?.(sessionId, ctx.fn.isPluginEnabled) || [];
  const cancelSessionOdooAddonsRefresh = () =>
    (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.cancelSessionOdooAddonsRefresh?.();
  const refreshSessionOdooAddonsManifest = async (options = {}) => {
    const result = await ((win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.refreshSessionOdooAddonsManifest?.(
      options,
      getRegHelpersCtrl()?.getSidebarMetadataEngineDeps?.(),
    ) || Promise.resolve({ updated: false, changed: false, skipped: true }));
    if (result?.changed || result?.contentChanged || result?.versionChanged) {
      try { win.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
    }
    return result;
  };
  const smDeps = getRegHelpersCtrl()?.getSidebarMetadataEngineDeps?.();
  if (smDeps && (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng)?.setupSessionOdooAddonsAutoRefresh) {
    (win.__PI_ENH_SIDEBAR_METADATA_ENGINE__ || sidebarMetadataEng).setupSessionOdooAddonsAutoRefresh(smDeps);
  }
  win.__PI_ENH_GET_SESSION_ODOO_ADDONS__ = getSessionOdooAddons;
  delete win.__PI_ENH_SET_SESSION_ODOO_ADDONS__;
  delete win.__PI_ENH_SYNC_SESSION_ODOO_ADDONS__;
  win.__PI_ENH_REFRESH_SESSION_ODOO_ADDONS_MANIFEST__ = refreshSessionOdooAddonsManifest;
  win.__PI_ENH_CANCEL_SESSION_ODOO_ADDONS_REFRESH__ = cancelSessionOdooAddonsRefresh;

  ctx.fn.computeSessionTitle = (s) => (win.__PI_ENH_REGISTRY_HELPERS_ENGINE__ || registryHelpersEng)?.computeSessionTitle?.(s) ?? (s?.name || s?.id?.slice?.(0, 12) || "");
  ctx.fn.extractSessionTitleFromRow = (r, f) => (win.__PI_ENH_REGISTRY_HELPERS_ENGINE__ || registryHelpersEng)?.extractSessionTitleFromRow?.(r, f) ?? (f ? f.slice(0, 12) : "");

  ctx.fn.getLocalArchivedRevision = () => Number(ctx.fn.getArchiveIdbRuntime()?.getArchiveStateCache?.()?.revision) || 0;
  ctx.fn.setLocalArchivedRevision = async (rev, expectedGeneration) => {
    const result = await getRegHelpersCtrl()?.mutateArchiveState?.((state: any) => {
      if (state.legacy.blocked || state.operations.length || state.generation !== expectedGeneration) {
        return { ok: false, changed: false };
      }
      state.revision = Number.isSafeInteger(rev) && rev >= 0 ? rev : state.revision;
      return { ok: true, changed: true, value: true };
    });
    return Boolean(result?.ok);
  };
  void getRegHelpersCtrl()?.refreshArchiveStateCache?.();

  ctx.fn.readStoredArchivedEntries = () => getRegHelpersCtrl()?.readStoredArchivedEntries?.() ?? [];
  ctx.fn.writeStoredArchivedEntries = (e, g) => getRegHelpersCtrl()?.writeStoredArchivedEntries?.(e, g) ?? Promise.resolve(false);
  ctx.fn.persistArchivedSessionsToServer = (e, c, i = false, a = false) => getRegHelpersCtrl()?.persistArchivedSessionsToServer?.(e, c, i, a) ?? Promise.resolve(false);
  const syncArchivedTitles = () => getRegHelpersCtrl()?.syncArchivedTitles?.() ?? Promise.resolve();
  ctx.fn.syncManifestArchivedEntries = (f = false) => getRegHelpersCtrl()?.syncManifestArchivedEntries?.(f) ?? Promise.resolve();
  Object.assign(win, {
    __PI_ENH_SYNC_ARCHIVED_TITLES__: syncArchivedTitles,
    __PI_ENH_SYNC_MANIFEST_ARCHIVED__: ctx.fn.syncManifestArchivedEntries,
    __PI_ENH_PERSIST_ARCHIVED_TO_SERVER__: ctx.fn.persistArchivedSessionsToServer,
    __PI_ENH_GET_LOCAL_ARCHIVED_REVISION__: ctx.fn.getLocalArchivedRevision,
    __PI_ENH_SET_LOCAL_ARCHIVED_REVISION__: ctx.fn.setLocalArchivedRevision,
  });

  ctx.fn.getLocalPinnedRevision = () => win.__PI_ENH_ARCHIVE_STATE_ENGINE__?.getLocalPinnedRevision?.() || 0;
  ctx.fn.setLocalPinnedRevision = (rev) => win.__PI_ENH_ARCHIVE_STATE_ENGINE__?.setLocalPinnedRevision?.(rev);
  const persistPinnedSessionsToServer = (s: any) => getRegHelpersCtrl()?.persistPinnedSessionsToServer?.(s) ?? Promise.resolve(false);
  ctx.fn.syncManifestPinnedEntries = (f = false) => getRegHelpersCtrl()?.syncManifestPinnedEntries?.(f) ?? Promise.resolve();
  Object.assign(win, {
    __PI_ENH_SYNC_MANIFEST_PINNED__: ctx.fn.syncManifestPinnedEntries,
    __PI_ENH_PERSIST_PINNED_TO_SERVER__: persistPinnedSessionsToServer,
  });

  ctx.fn.readStoredSessionIds = (k) => getRegHelpersCtrl()?.readStoredSessionIds?.(k) ?? new Set();
  ctx.fn.isSessionDeleted = (id) =>
    win.__PI_ENH_REGISTRY_HELPERS_ENGINE__?.isSessionDeleted
      ? win.__PI_ENH_REGISTRY_HELPERS_ENGINE__.isSessionDeleted(id, ctx.pendingDeletedSessionIds, ctx.confirmedDeletedSessionIds)
      : Boolean(id && (ctx.pendingDeletedSessionIds.has(id) || (ctx.confirmedDeletedSessionIds.get(id) || 0) > Date.now()));
  ctx.fn.markSessionAsDeleted = (sessionId, retentionMs = 60000) => {
    if (win.__PI_ENH_REGISTRY_HELPERS_ENGINE__?.markSessionAsDeleted) {
      win.__PI_ENH_REGISTRY_HELPERS_ENGINE__.markSessionAsDeleted(sessionId, retentionMs, ctx.pendingDeletedSessionIds, ctx.confirmedDeletedSessionIds, (id: string) => getModelMetadataCtrl()?.cancelDeletedSession?.(id), win);
    } else if (sessionId) {
      ctx.pendingDeletedSessionIds.add(sessionId);
      ctx.confirmedDeletedSessionIds.set(sessionId, Date.now() + retentionMs);
      getModelMetadataCtrl()?.cancelDeletedSession?.(sessionId);
    }
  };
  ctx.fn.markSessionDeleteConfirmed = (sessionId, retentionMs = 60000) => {
    if (sessionId) {
      ctx.pendingDeletedSessionIds.delete(sessionId);
      ctx.confirmedDeletedSessionIds.set(sessionId, Date.now() + retentionMs);
    }
  };
  ctx.fn.restoreSessionDeleteState = (sessionId) => {
    if (win.__PI_ENH_REGISTRY_HELPERS_ENGINE__?.restoreSessionDeleteState) {
      win.__PI_ENH_REGISTRY_HELPERS_ENGINE__.restoreSessionDeleteState(sessionId, ctx.pendingDeletedSessionIds, ctx.confirmedDeletedSessionIds, ctx.fn.publishSessionModelMetadata, win);
    } else if (sessionId) {
      ctx.pendingDeletedSessionIds.delete(sessionId);
      ctx.confirmedDeletedSessionIds.delete(sessionId);
      try { win.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
      ctx.fn.publishSessionModelMetadata(sessionId);
    }
  };
  ctx.fn.cleanupDeletedSessionEverywhere = (sessionId) => getRegHelpersCtrl()?.cleanupDeletedSessionEverywhere?.(sessionId);

  const getSearchTagFilterState = () =>
    (win.__PI_ENH_PLUGIN_REGISTRY_ENGINE__ || pluginRegistryEng)?.getSearchTagFilterState?.({ activeTagId: ctx.activeSessionFilterTagId, readTags: readSessionTagsDefinitions })
    ?? { activeTagId: ctx.activeSessionFilterTagId, activeTag: null, tags: [] };
  const setSearchTagFilter = (id: string) =>
    (win.__PI_ENH_PLUGIN_REGISTRY_ENGINE__ || pluginRegistryEng)?.setSearchTagFilter?.(id, {
      getActiveTagId: () => ctx.activeSessionFilterTagId,
      setActiveTagId: (v: string) => { ctx.activeSessionFilterTagId = v; },
      win,
      syncFilterBar: ctx.fn.syncSessionSearchTagFilterBar,
      filterSearchResults: ctx.fn.filterSearchResultsByTag,
    }) ?? null;

  const processSessionGroups = (g: any) => getRegHelpersCtrl()?.processSessionGroups?.(g) ?? g;
  const processSearchResults = (r: any) => getRegHelpersCtrl()?.processSearchResults?.(r) ?? r;
  const getSessionItemHeight = (id: string) => getRegHelpersCtrl()?.getSessionItemHeight?.(id) ?? 54;
  const getSessionSectionLayout = (g: any) => getRegHelpersCtrl()?.getSessionSectionLayout?.(g) ?? { pinnedCount: 0, pinnedHeaderHeight: 28, recentsTop: null, recentsHeaderHeight: 34 };
  const getPinnedSessionCount = (g: any) => getSessionSectionLayout(g).pinnedCount;
  const getSessionHeadersHeight = (g: any) => getRegHelpersCtrl()?.getSessionHeadersHeight?.(g) ?? 0;
  const getSessionItemTop = (i: number, g: any) => getRegHelpersCtrl()?.getSessionItemTop?.(i, g) ?? (54 * i);
  const getSessionHeaders = (r: any, g: any) => getRegHelpersCtrl()?.getSessionHeaders?.(r, g) ?? [];
  const removeSessionSectionHeaders = (c: any = null) => getRegHelpersCtrl()?.removeSessionSectionHeaders?.(c);
  ctx.fn.syncSessionSectionHeaders = () => getRegHelpersCtrl()?.syncSessionSectionHeaders?.();
  activeCleanups.push(() => removeSessionSectionHeaders());
  Object.assign(win, {
    __PI_ENH_GET_SESSION_HEADERS_HEIGHT__: getSessionHeadersHeight,
    __PI_ENH_GET_SESSION_HEADERS__: getSessionHeaders,
    __PI_ENH_GET_SESSION_SECTION_LAYOUT__: getSessionSectionLayout,
    __PI_ENH_GET_SESSION_ITEM_TOP__: getSessionItemTop,
    __PI_ENH_GET_SESSION_ITEM_HEIGHT__: getSessionItemHeight,
    __PI_ENH_GET_PINNED_SESSION_COUNT__: getPinnedSessionCount,
    __PI_ENH_SYNC_SESSION_SECTION_HEADERS__: ctx.fn.syncSessionSectionHeaders,
    __PI_ENH_REMOVE_SESSION_SECTION_HEADERS__: removeSessionSectionHeaders,
  });

  ctx.fn.toggleSessionPin = (id) => Boolean(getRegHelpersCtrl()?.toggleSessionPin?.(id));
  ctx.fn.archiveSession = (id, m = {}) => getRegHelpersCtrl()?.archiveSession?.(id, m) ?? Promise.resolve({ ok: false, count: 0, error: "归档引擎未就绪" });
  ctx.fn.restoreArchivedSessions = (ids) => getRegHelpersCtrl()?.restoreArchivedSessions?.(ids) ?? Promise.resolve({ ok: false, count: 0, error: "归档引擎未就绪" });
  ctx.fn.restoreArchivedSession = (id, o = {}) => getRegHelpersCtrl()?.restoreArchivedSession?.(id, o) ?? Promise.resolve({ ok: false, count: 0, error: "归档引擎未就绪" });
  ctx.fn.handleSessionWakeupIfArchived = (id) => getRegHelpersCtrl()?.handleSessionWakeupIfArchived?.(id) ?? Promise.resolve(false);
  const getArchiveRetentionDays = () => getRegHelpersCtrl()?.getArchiveRetentionDays?.() ?? 30;
  const setArchiveRetentionDays = (d: number) => getRegHelpersCtrl()?.setArchiveRetentionDays?.(d) ?? 30;
  ctx.fn.purgeExpiredArchives = () => getRegHelpersCtrl()?.purgeExpiredArchives?.() ?? Promise.resolve(0);
  ctx.fn.deleteArchivedSession = async (sessionId) =>
    win.__PI_ENH_REGISTRY_HELPERS_ENGINE__.deleteArchivedSession(sessionId, {
      window: win,
      executeSessionDelete: ctx.fn.executeSessionDelete,
      baseFetch: ctx.baseFetch || ctx.originalWindowFetch,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      requestSessionListRefresh: ctx.fn.requestSessionListRefresh,
    });
  const getComposerMaxRows = () => win.__PI_ENH_REGISTRY_HELPERS_ENGINE__?.getComposerMaxRows?.(ctx.fn.getPluginSetting, win.localStorage ?? null) ?? 4;
  const setComposerMaxRows = (rows: number) => win.__PI_ENH_REGISTRY_HELPERS_ENGINE__?.setComposerMaxRows?.(rows, ctx.fn.setPluginSetting, win.localStorage ?? null, win) ?? 4;
  const isArchiveAutoRestoreOnPromptEnabled = () => getRegHelpersCtrl()?.isArchiveAutoRestoreOnPromptEnabled?.() ?? (ctx.fn.getPluginSetting("session-pin-archive", "autoRestoreOnPrompt") === 1);

  Object.assign(win, {
    __PI_ENH_GET_COMPOSER_MAX_ROWS__: getComposerMaxRows,
    __PI_ENH_SET_COMPOSER_MAX_ROWS__: setComposerMaxRows,
    __PI_ENH_PROCESS_SESSION_GROUPS__: processSessionGroups,
    __PI_ENH_TOGGLE_SESSION_PIN__: ctx.fn.toggleSessionPin,
    __PI_ENH_ARCHIVE_SESSION__: ctx.fn.archiveSession,
    __PI_ENH_RESTORE_ARCHIVED_SESSION__: ctx.fn.restoreArchivedSession,
    __PI_ENH_RESTORE_ARCHIVED_SESSIONS__: ctx.fn.restoreArchivedSessions,
    __PI_ENH_UNMARK_RECENTLY_RESTORED__: ctx.fn.unmarkSessionAsRecentlyRestored,
    __PI_ENH_IS_SESSION_RECENTLY_ARCHIVED__: ctx.fn.isSessionRecentlyArchived,
    __PI_ENH_MARK_SESSION_RECENTLY_ARCHIVED__: ctx.fn.markSessionAsRecentlyArchived,
    __PI_ENH_UNMARK_SESSION_RECENTLY_ARCHIVED__: ctx.fn.unmarkSessionAsRecentlyArchived,
    __PI_ENH_GET_RECENTLY_RESTORED__: ctx.fn.getRecentlyRestoredArchivedIds,
    __PI_ENH_DELETE_ARCHIVED_SESSION__: ctx.fn.deleteArchivedSession,
    __PI_ENH_HANDLE_SESSION_WAKEUP_IF_ARCHIVED__: ctx.fn.handleSessionWakeupIfArchived,
    __PI_ENH_IS_ARCHIVE_AUTO_RESTORE_ENABLED__: isArchiveAutoRestoreOnPromptEnabled,
    __PI_ENH_PROCESS_SEARCH_RESULTS__: processSearchResults,
    __PI_ENH_GET_SEARCH_TAG_FILTER__: getSearchTagFilterState,
    __PI_ENH_SET_SEARCH_TAG_FILTER__: setSearchTagFilter,
    __PI_ENH_GET_ARCHIVE_RETENTION_DAYS__: getArchiveRetentionDays,
    __PI_ENH_SET_ARCHIVE_RETENTION_DAYS__: setArchiveRetentionDays,
    __PI_ENH_PURGE_EXPIRED_ARCHIVES__: ctx.fn.purgeExpiredArchives,
  });
  win.__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__ = () => {
    const cache = ctx.fn.getArchiveIdbRuntime()?.getArchiveStateCache?.() ?? null;
    return {
      enabled: ctx.fn.isPluginEnabled("session-pin-archive"),
      ready: Boolean(cache),
      blocked: !cache || Boolean(cache.legacy?.blocked),
      generation: cache?.generation ?? null,
      ids: ctx.fn.isPluginEnabled("session-pin-archive") ? [...ctx.fn.readStoredSessionIds(ARCHIVED_SESSION_STORAGE_KEY)] : [],
    };
  };
  activeCleanups.push(() => {
    delete win.__PI_ENH_GET_SEARCH_TAG_FILTER__;
    delete win.__PI_ENH_SET_SEARCH_TAG_FILTER__;
  });
  try { win.dispatchEvent(new Event("pi:session-tag-filter-change")); } catch {}

  // Module 04: Session Row Menu, Unread Watermarks & Cross-Project Status
  ctx.fn.closeMenu = () => {
    if (ctx.activeSessionTagsPopover) ctx.fn.closeSessionTagsPopover(false);
    if (ctx.activeMenu) {
      const confirmItem = ctx.activeMenu._deleteConfirmItem;
      if (confirmItem?._confirmTimer) { clearTimeout(confirmItem._confirmTimer); confirmItem._confirmTimer = null; }
      ctx.activeMenu.remove();
      ctx.activeMenu = null;
    }
  };
  win.__PI_ENH_SET_ACTIVE_MENU__ = (m: any) => { ctx.activeMenu = m; };
  win.__PI_ENH_CLOSE_MENU__ = ctx.fn.closeMenu;

  const getWatermarksBridge = () => win.__PI_ENH_NATIVE_WATERMARKS__ ?? null;
  const isNativeUnreadOwner = () => Boolean(ctx.nativeUnreadPolicy || win.__PI_ENH_NATIVE_UNREAD_OWNER__);

  ctx.fn.readSessionReadWatermarks = () => {
    try {
      const b = getWatermarksBridge();
      if (typeof b?.readSessionReadWatermarks === "function") return b.readSessionReadWatermarks();
      const p = JSON.parse(win.localStorage?.getItem(SESSION_READ_WATERMARKS_STORAGE_KEY) || "{}");
      return p && typeof p === "object" && !Array.isArray(p) ? p : {};
    } catch { return {}; }
  };

  const getSessionMetaForWatermark = (sessionId: string, statusEntry: any = null) => {
    if (!sessionId) return null;
    const cat = ctx.projectStatusCatalog?.get(sessionId);
    const known = ctx.knownSessionsMap?.get(sessionId);
    const s = Number(known?.messageCount) > Number(cat?.messageCount ?? -1) ? known : (cat || known);
    const entry = statusEntry || ctx.projectStatusModel?.entry?.(sessionId) || null;
    return {
      id: sessionId,
      runId: String(entry?.runId || s?.runId || ""),
      messageCount: Number(s?.messageCount ?? 0),
      isSubagent: s?.relation?.kind === "subagent" || entry?.isSubagent,
      running: entry?.execution === "running" || Boolean(s?.isRunning) || Boolean(ctx.projectStatusLastPayload?.runningSessionIds?.includes(sessionId)),
    };
  };

  const buildWatermarksEnvAdapter = () => ({
    isPluginEnabled: (id: string) => ctx.fn.isPluginEnabled(id),
    isDisposed: () => Boolean(ctx.isDisposed),
    runWithLock: runWithModelsConfigLock,
    onCompletedRead: (id: string) => ctx.fn.markProjectCompletionRead(id),
    onSynced: () => ctx.fn.syncProjectStatusIndicators(),
    getPinnedPatch: (cur: any) => {
      const lRev = ctx.fn.getLocalPinnedRevision();
      const sRev = Number(cur?.pinnedRevision) || 0;
      if (lRev < sRev) return null;
      return {
        pinnedSessions: Array.from(ctx.fn.readStoredSessionIds(PINNED_SESSION_STORAGE_KEY)).map((id) => ({
          id,
          name: ctx.knownSessionTitles.get(id) || "",
          pinnedAt: Date.now(),
        })),
        pinnedRevision: Math.max(lRev, sRev),
      };
    },
  });

  const recordSessionReadWatermark = (sessionId: string, meta: any = null) => {
    if (!sessionId) return false;
    const hasLoaded = ctx.knownSessionsMap.has(sessionId) || ctx.projectStatusCatalog.has(sessionId);
    const changed = Boolean(getWatermarksBridge()?.recordSessionReadWatermark?.(sessionId, meta || getSessionMetaForWatermark(sessionId), hasLoaded));
    if (changed) void persistReadWatermarksToServer();
    return changed;
  };
  const recordSessionManualUnread = (sessionId: string) => {
    if (sessionId) getWatermarksBridge()?.recordSessionManualUnread?.(sessionId);
  };
  ctx.fn.readUnreadSessionIds = () => {
    try {
      const p = JSON.parse(win.localStorage?.getItem(UNREAD_SESSION_STORAGE_KEY) || "[]");
      return new Set(Array.isArray(p) ? p.filter((i: any) => typeof i === "string") : []);
    } catch { return new Set(); }
  };
  ctx.fn.writeUnreadSessionIds = (ids) => {
    try {
      const a = Array.from(ids);
      if (!a.length) win.localStorage?.removeItem(UNREAD_SESSION_STORAGE_KEY);
      else win.localStorage?.setItem(UNREAD_SESSION_STORAGE_KEY, JSON.stringify(a));
    } catch {}
    ctx.fn.schedulePrioritySessionPreloads();
  };
  ctx.fn.isSessionUnread = (sessionId) => {
    if (!sessionId) return false;
    if (typeof win.__PI_ENH_IS_SESSION_UNREAD__ === "function") {
      try {
        const nu = Boolean(win.__PI_ENH_IS_SESSION_UNREAD__(sessionId));
        if (isNativeUnreadOwner()) return nu;
        if (nu) return true;
      } catch {}
    }
    if (ctx.fn.readUnreadSessionIds().has(sessionId)) return true;
    try { if (ctx.projectStatusModel?.entry?.(sessionId)?.unread) return true; } catch {}
    return false;
  };
  ctx.fn.markSessionAsRead = () => { if (isNativeUnreadOwner()) return; };
  ctx.fn.toggleSessionUnread = (sessionId, forceState) => {
    if (!sessionId) return false;
    const cur = ctx.fn.isSessionUnread(sessionId);
    if (isNativeUnreadOwner() && win.__PI_ENH_UNREAD_READY__?.() !== true) return cur;
    const next = typeof forceState === "boolean" ? forceState : !cur;
    if (isNativeUnreadOwner()) {
      if (next) { recordSessionManualUnread(sessionId); ctx.fn.markProjectCompletionUnread(sessionId); }
      else { recordSessionReadWatermark(sessionId); ctx.fn.markProjectCompletionRead(sessionId); }
      try { win.__PI_ENH_SET_UNREAD_SESSION__?.(sessionId, next, true); } catch {}
      if (!next) void persistReadWatermarksToServer();
    }
    return next;
  };
  ctx.fn.reconcileUnreadSessions = () => { if (isNativeUnreadOwner()) return; };
  const installStorageUnreadWatchdog = () => {};
  const persistReadWatermarksToServer = () => {
    const fn = getWatermarksBridge()?.persistReadWatermarksToServer;
    return typeof fn === "function" ? fn(buildWatermarksEnvAdapter()) : Promise.resolve(false);
  };
  ctx.fn.syncManifestReadWatermarks = (force = false) => {
    const fn = getWatermarksBridge()?.syncManifestReadWatermarks;
    return typeof fn === "function" ? fn(force, buildWatermarksEnvAdapter()) : Promise.resolve();
  };

  Object.assign(win, {
    __PI_ENH_MARK_SESSION_AS_READ__: ctx.fn.markSessionAsRead,
    __PI_ENH_TOGGLE_SESSION_UNREAD__: ctx.fn.toggleSessionUnread,
    __PI_ENH_RECONCILE_UNREAD_SESSIONS__: ctx.fn.reconcileUnreadSessions,
    __PI_ENH_SYNC_MANIFEST_READ_WATERMARKS__: ctx.fn.syncManifestReadWatermarks,
    __PI_ENH_PERSIST_READ_WATERMARKS__: persistReadWatermarksToServer,
    __PI_ENH_INSTALL_STORAGE_UNREAD_WATCHDOG__: installStorageUnreadWatchdog,
  });

  const getSessionRowById = (sid: string) => {
    for (const r of doc?.querySelectorAll?.(".pi-enh-session-row-host[data-pi-enh-session-id]") ?? []) {
      if (r.getAttribute("data-pi-enh-session-id") === sid) return r;
    }
    return null;
  };
  ctx.fn.requestSessionListRefresh = (l = false, f = true) => {
    try { ctx.fn.invalidateSearchCache(); win.__PI_ENH_REFRESH_SESSIONS__?.(l, f); } catch {}
  };
  const restoreSearchResult = async (sessionId: string) => {
    let result: any;
    try { result = await ctx.fn.restoreArchivedSession(sessionId); }
    catch (error: any) { result = { ok: false, error: error?.message || "还原结果待确认；本地操作意图已保留" }; }
    ctx.fn.requestSessionListRefresh();
    if (!result?.ok) ctx.fn.showToast(result?.error || "还原未确认；本地操作意图已保留", ctx.sessionArchiveIcon, 6500);
    else ctx.fn.showToast("已确认还原会话", ctx.sessionArchiveIcon);
    return result;
  };
  win.__PI_ENH_RESTORE_SEARCH_RESULT__ = restoreSearchResult;

  const beginFastSessionDelete = (sid: string) =>
    win.__PI_ENH_SESSION_NAVIGATION_ENGINE__?.beginFastSessionDelete?.(sid, {
      win,
      showToast: ctx.fn.showToast,
      sessionDeleteIcon: ctx.sessionDeleteIcon,
      deleteArchivedSession: ctx.fn.deleteArchivedSession,
      escapeHtml: ctx.fn.escapeHtml,
    }) ?? Promise.resolve(false);
  win.__PI_ENH_BEGIN_FAST_SESSION_DELETE__ = beginFastSessionDelete;

  const triggerSessionInlineRename = (sid: string) => {
    const r = getSessionRowById(sid);
    return r ? !r.dispatchEvent(new CustomEvent("pi-web:session-row-rename", { cancelable: true })) : false;
  };
  win.__PI_ENH_TRIGGER_SESSION_INLINE_RENAME__ = triggerSessionInlineRename;

  const handleSessionPinArchiveAction = async (sessionId: string, action: string) =>
    win.__PI_ENH_SESSION_NAVIGATION_ENGINE__?.handleSessionPinArchiveAction?.(sessionId, action, {
      toggleSessionPin: ctx.fn.toggleSessionPin,
      reconcileUnreadSessions: ctx.fn.reconcileUnreadSessions,
      requestSessionListRefresh: ctx.fn.requestSessionListRefresh,
      showToast: ctx.fn.showToast,
      sessionPinIcon: ctx.sessionPinIcon,
      toggleSessionUnread: ctx.fn.toggleSessionUnread,
      sessionUnreadIcon: ctx.sessionUnreadIcon,
      sessionReadIcon: ctx.sessionReadIcon,
      archiveSession: ctx.fn.archiveSession,
      win,
      doc,
      getSessionRowById,
      extractSessionTitleFromRow: ctx.fn.extractSessionTitleFromRow,
      sessionArchiveIcon: ctx.sessionArchiveIcon,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      getActiveSessionId: ctx.fn.getActiveSessionId,
      getSessionIdFromCurrentUrl: ctx.fn.getSessionIdFromCurrentUrl,
      closeMenu: ctx.fn.closeMenu,
      triggerSessionInlineRename,
      beginFastSessionDelete,
    });

  win.__PI_ENH_GET_SESSION_ROW_STATE__ = (sid: string) => ({
    pinned: ctx.fn.readStoredSessionIds(PINNED_SESSION_STORAGE_KEY).has(sid),
    unread: ctx.fn.isSessionUnread(sid),
    color: readSessionColors()[sid] || "",
  });
  win.__PI_ENH_SESSION_ROW_COMMAND__ = (sid: string, act: string) => {
    if (typeof sid !== "string" || !sid) throw new Error("无效的会话");
    if (!["pin", "toggle-unread", "rename", "reload", "archive", "delete"].includes(act)) throw new Error("不支持的会话操作");
    if (act === "pin" && sid.startsWith("codex:")) {
      if (typeof win.__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__ !== "function") throw new Error("原生置顶操作暂不可用");
      return win.__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__(sid);
    }
    return handleSessionPinArchiveAction(sid, act);
  };
  activeCleanups.push(() => {
    for (const k of [
      "__PI_ENH_MARK_SESSION_AS_READ__", "__PI_ENH_TOGGLE_SESSION_UNREAD__", "__PI_ENH_RECONCILE_UNREAD_SESSIONS__",
      "__PI_ENH_SYNC_MANIFEST_READ_WATERMARKS__", "__PI_ENH_PERSIST_READ_WATERMARKS__", "__PI_ENH_INSTALL_STORAGE_UNREAD_WATCHDOG__",
      "__PI_ENH_RESTORE_SEARCH_RESULT__", "__PI_ENH_GET_SESSION_ROW_STATE__", "__PI_ENH_SESSION_ROW_COMMAND__",
    ]) delete win[k];
  });

  const closeMenuIfOutside = (e: any) => {
    if (ctx.activeMenu && !ctx.activeMenu.contains(e.target) && !(ctx.activeSessionTagsPopover && ctx.activeSessionTagsPopover.contains(e.target))) {
      ctx.fn.closeMenu();
    }
  };
  if (doc) {
    addManagedListener(doc, "click", closeMenuIfOutside);
    addManagedListener(doc, "pointerdown", closeMenuIfOutside, { capture: true, passive: true });
  }
  addManagedListener(win, "scroll", () => { if (ctx.activeMenu) ctx.fn.closeMenu(); }, { capture: true, passive: true });
  addManagedListener(win, "blur", ctx.fn.closeMenu);

  const handleGlobalEscapeKey = (e: KeyboardEvent) => {
    win.__PI_ENH_SESSION_NAVIGATION_ENGINE__?.handleGlobalEscapeKey?.(e, {
      document: doc,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      setSessionBatchMode: ctx.fn.setSessionBatchMode,
      isBatchMode: () => Boolean(ctx.isSessionBatchMode),
      getZoomDialog: () => (ctx.activeZoomDialog?.open ? ctx.activeZoomDialog : null),
      closeComposerImageZoomModal: ctx.fn.closeComposerImageZoomModal,
      clearUsageDashboardModal: () => {
        if (!ctx.usageDashboardModal) return false;
        try { ctx.usageDashboardModal.remove?.(); } catch {}
        ctx.usageDashboardModal = null;
        return true;
      },
      hasOpenAnnotationEditor: () => Boolean(ctx.annotationEditor || win.__PI_ENH_ANNOTATIONS__?.hasOpenEditor?.()),
      closeAnnotationEditor: ctx.fn.closeAnnotationEditor,
      closeActiveOverlay: () => {
        if (ctx.activeSessionTagsPopover) { ctx.fn.closeSessionTagsPopover(false); return true; }
        if (ctx.activeMenu) { ctx.fn.closeMenu(); return true; }
        return false;
      },
      closeNativeQuoteSelectionToolbar: () => Boolean(win.__PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__?.()),
      hideAllTooltipsIfAny: () => {
        const had = Boolean(ctx.durationTooltip?.parentNode || ctx.usageTooltip?.parentNode || doc?.querySelector?.(".pi-enh-tooltip, .pi-enh-duration-tooltip, .pi-enh-usage-tooltip"));
        ctx.fn.hideAllTooltips();
        return had;
      },
      tryCloseSearchInput: (ev: any) => {
        const inS = (el: any) => Boolean(el && (el.id === "session-search-input" || el.closest?.("#session-search-input")));
        if (!(ctx.fn.isSessionSearchOpen() || inS(doc?.activeElement) || inS(ev.target))) return false;
        const btn = ctx.fn.getSessionSearchButton();
        if (!btn) return false;
        btn.click();
        try { ctx.fn.getSessionSearchInput()?.blur?.(); } catch {}
        const c = Array.from(doc?.querySelectorAll?.(".pi-enh-formatted-composer, .chat-input-textarea, textarea.chat-input, textarea") ?? []).find(
          (el: any) => el.offsetWidth > 0 && el.offsetHeight > 0 && getComputedStyle(el).visibility !== "hidden",
        ) as HTMLElement | undefined;
        if (c) try { c.focus(); } catch {}
        return true;
      },
      getIsComposingInput: () => ctx.isComposingInput,
      isComposerCompletionKey: ctx.fn.isComposingCompletionKey,
      isLiveRunning: () => ctx.fn.isLiveRunning(),
    });
  };
  if (doc) {
    addManagedListener(doc, "keydown", handleGlobalEscapeKey, true);
    addManagedListener(doc, "keydown", (e: any) => win.__PI_ENH_SESSION_NAVIGATION_ENGINE__?.handleGlobalShortcuts?.(e, win, doc, ctx.fn.getCurrentSessionId), true);
  }
  win.__PI_ENH_HANDLE_GLOBAL_ESCAPE_KEY__ = handleGlobalEscapeKey;

  ctx.fn.listAnnotations = () => { try { return win.__PI_ENH_ANNOTATIONS__?.list?.() || []; } catch { return []; } };
  ctx.fn.removeAnnotationUi = () => { try { win.__PI_ENH_ANNOTATIONS__?.removeUi?.(); } catch {} };
  ctx.fn.closeAnnotationEditor = () => { try { win.__PI_ENH_ANNOTATIONS__?.closeEditor?.(); } catch {} };

  let projectStatusCtrlInstance: any = null;
  ctx.fn.getProjectStatusCtrl = () => {
    if (projectStatusCtrlInstance && !projectStatusCtrlInstance.getDisposed?.()) return projectStatusCtrlInstance;
    const eng = win.__PI_ENH_PROJECT_STATUS_ENGINE__ || projectStatusEng;
    if (!eng?.createProjectStatusController) return null;
    projectStatusCtrlInstance = eng.createProjectStatusController({
      window: win,
      document: doc,
      localStorage: win.localStorage,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      isNotificationEnabled: ctx.fn.isNotificationEnabled,
      isLoginPage: ctx.fn.isLoginPage,
      isLiveRunning: () => ctx.fn.isLiveRunning(),
      getActiveSessionCleanId: () => ctx.fn.getActiveSessionCleanId(),
      readSessionReadWatermarks: ctx.fn.readSessionReadWatermarks,
      readUnreadSessionIds: ctx.fn.readUnreadSessionIds,
      markSessionAsRead: ctx.fn.markSessionAsRead,
      reconcileUnreadSessions: ctx.fn.reconcileUnreadSessions,
      markSessionRunning: (s: string, r: boolean, o?: any) => win.__PI_ENH_MARK_SESSION_RUNNING__?.(s, r, o),
      notifySessionCatalogFreshness: (s: any) => win.__PI_ENH_NOTIFY_SESSION_CATALOG_FRESHNESS__?.(s),
      schedulePrioritySessionPreloads: ctx.fn.schedulePrioritySessionPreloads,
      recordNotificationEvent: ctx.fn.recordNotificationEvent,
      showToast: ctx.fn.showToast,
      sessionMemoryCache: ctx.sessionMemoryCache,
      activeCleanups,
      SESSION_READ_WATERMARKS_STORAGE_KEY,
    });
    ctx.projectStatusModel = projectStatusCtrlInstance.projectStatusModel;
    win.__PI_ENH_PROJECT_STATUS_MODEL__ = ctx.projectStatusModel;
    ctx.projectStatusDisposed = false;
    return projectStatusCtrlInstance;
  };

  let isProjectStatusMonitoringActive = false;

  ctx.fn.getSessionIdFromCurrentUrl = () => { try { return new URLSearchParams(win.location.search).get("session"); } catch { return null; } };
  ctx.fn.getCurrentProjectStatusKey = () => ctx.fn.getProjectStatusCtrl()?.getCurrentProjectStatusKey?.() ?? null;
  const getEffectiveProjectStatusEntry = (id: string) => ctx.fn.getProjectStatusCtrl()?.getEffectiveProjectStatusEntry?.(id) ?? ctx.projectStatusModel.entry(id);
  const getProjectActivity = (pk: any, others = false) => ctx.fn.getProjectStatusCtrl()?.getProjectActivity?.(pk, others) ?? null;
  const getProjectStatusForSummary = (pk: any, o = false) => getProjectActivity(pk, o)?.status || null;
  const getCurrentEffectiveStatus = (k: any = null) => ctx.fn.getProjectStatusCtrl()?.getCurrentEffectiveStatus?.(k) ?? null;
  ctx.fn.syncProjectStatusIndicators = () => ctx.fn.getProjectStatusCtrl()?.syncProjectStatusIndicators?.();
  const removeProjectStatusIndicators = () => ctx.fn.getProjectStatusCtrl()?.removeProjectStatusIndicators?.();
  const clearSessionAttention = (s: string, st: any = null, rids: any[] = []) => ctx.fn.getProjectStatusCtrl()?.clearSessionAttention?.(s, st, rids);
  const markLocalActiveSessionAttention = (sid: string, o = {}) => ctx.fn.getProjectStatusCtrl()?.markLocalActiveSessionAttention?.(sid, o);
  ctx.fn.resolveAskUserToolResult = (sid, tcid, b = true) => ctx.fn.getProjectStatusCtrl()?.resolveAskUserToolResult?.(sid, tcid, b) ?? false;
  const acknowledgeSessionError = (id: string) => ctx.fn.getProjectStatusCtrl()?.acknowledgeSessionError?.(id);
  ctx.fn.markProjectCompletionRead = (id) => ctx.fn.getProjectStatusCtrl()?.markProjectCompletionRead?.(id);
  ctx.fn.markProjectCompletionUnread = (id) => ctx.fn.getProjectStatusCtrl()?.markProjectCompletionUnread?.(id);
  const receiveProjectStatus = (p: any, c: any = null, e = "pi") => ctx.fn.getProjectStatusCtrl()?.receiveProjectStatus?.(p, c, e) ?? false;

  ctx.fn.setProjectStatusMonitoring = (enabled) => {
    isProjectStatusMonitoringActive = Boolean(enabled && !ctx.projectStatusDisposed && !ctx.fn.isLoginPage());
    ctx.fn.getProjectStatusCtrl()?.setProjectStatusMonitoring?.(enabled);
  };
  ctx.fn.requestProjectStatusRefresh = (force = false) => ctx.fn.getProjectStatusCtrl()?.requestProjectStatusRefresh?.(force);
  const refreshProjectInteractions = async () => { ctx.fn.requestProjectStatusRefresh(); };
  const getPendingAskUserRequests = (m: any) => (win.__PI_ENH_PROJECT_STATUS_ENGINE__ || projectStatusEng)?.getPendingAskUserRequests?.(m) ?? [];
  const hasPendingAskUser = (m: any) => getPendingAskUserRequests(m).length > 0;
  const getProjectStatusRunningSnapshot = () => ctx.fn.getProjectStatusCtrl()?.getProjectStatusRunningSnapshot?.() ?? null;
  const getDesktopPendingRequests = () => ctx.fn.getProjectStatusCtrl()?.getDesktopPendingRequests?.() ?? [];
  ctx.fn.syncDesktopAttention = () => ctx.fn.getProjectStatusCtrl()?.syncDesktopAttention?.();
  ctx.fn.requestDesktopAttentionPermission = () => ctx.fn.getProjectStatusCtrl()?.requestDesktopAttentionPermission?.();
  ctx.fn.syncApprovalSound = () => ctx.fn.getProjectStatusCtrl()?.syncApprovalSound?.();
  const unlockApprovalSound = (p = false) => ctx.fn.getProjectStatusCtrl()?.unlockApprovalSound?.(p);

  if (doc) {
    addManagedListener(doc, "pointerdown", (e: any) => { if (e.isTrusted) void unlockApprovalSound(); }, { passive: true });
    addManagedListener(doc, "keydown", (e: any) => { if (e.isTrusted && !["TEXTAREA", "INPUT"].includes(e.target?.tagName) && !e.target?.isContentEditable) void unlockApprovalSound(); }, { passive: true });
    addManagedListener(doc, "click", (e: any) => { if (e.target?.closest?.("[data-attention-sound-preview]")) void unlockApprovalSound(true); });
  }

  Object.assign(win, {
    __PI_ENH_CLEAR_SESSION_ATTENTION__: clearSessionAttention,
    __PI_ENH_MARK_LOCAL_ACTIVE_SESSION_ATTENTION__: markLocalActiveSessionAttention,
    __PI_ENH_GET_EFFECTIVE_PROJECT_STATUS_ENTRY__: getEffectiveProjectStatusEntry,
    __PI_ENH_GET_CURRENT_PROJECT_STATUS_KEY__: ctx.fn.getCurrentProjectStatusKey,
    __PI_ENH_GET_CURRENT_EFFECTIVE_STATUS__: getCurrentEffectiveStatus,
    __PI_ENH_GET_PROJECT_STATUS_FOR_SUMMARY__: getProjectStatusForSummary,
    __PI_ENH_GET_PROJECT_ACTIVITY__: getProjectActivity,
    __PI_ENH_ACKNOWLEDGE_SESSION_ERROR__: acknowledgeSessionError,
    __PI_ENH_RUNNING_SNAPSHOT__: getProjectStatusRunningSnapshot,
    __PI_ENH_OWNS_ATTENTION_NOTIFICATIONS__: () =>
      !ctx.projectStatusDisposed &&
      ctx.fn.isPluginEnabled("project-status-indicator") &&
      ctx.fn.isPluginEnabled("session-attention-desktop") &&
      ctx.fn.isNotificationEnabled("attention-desktop") &&
      Boolean(win.isSecureContext && typeof Notification !== "undefined" && Notification.permission === "granted"),
    __PI_ENH_GET_PENDING_ASK_USER_REQUESTS__: getPendingAskUserRequests,
    __PI_ENH_HAS_PENDING_ASK_USER__: hasPendingAskUser,
    __PI_ENH_GET_DESKTOP_PENDING_REQUESTS__: getDesktopPendingRequests,
    __PI_ENH_REFRESH_PROJECT_INTERACTIONS__: refreshProjectInteractions,
    __PI_ENH_SET_PROJECT_STATUS_MONITORING__: ctx.fn.setProjectStatusMonitoring,
    __PI_ENH_PROJECT_STATUS_MODEL__: ctx.projectStatusModel,
    __PI_ENH_IS_PROJECT_STATUS_HEALTHY__: () => ctx.fn.getProjectStatusCtrl()?.isProjectStatusHealthy?.() ?? false,
    __PI_ENH_RECEIVE_PROJECT_STATUS__: receiveProjectStatus,
    __PI_ENH_IS_PROJECT_STATUS_MONITORING__: () => isProjectStatusMonitoringActive,
    __PI_ENH_DEBUG_NOTIF_CONDITIONS__: () => ({
      disposed: ctx.projectStatusDisposed,
      statusPlugin: ctx.fn.isPluginEnabled("project-status-indicator"),
      desktopPlugin: ctx.fn.isPluginEnabled("session-attention-desktop"),
      notifChannel: ctx.fn.isNotificationEnabled("attention-desktop"),
      secureContext: Boolean(win.isSecureContext),
      hasNotif: typeof Notification !== "undefined",
      granted: typeof Notification !== "undefined" && Notification.permission === "granted",
    }),
  });

  if (ctx.fn.getProjectStatusCtrl() && ctx.fn.isPluginEnabled("project-status-indicator")) {
    ctx.fn.setProjectStatusMonitoring(true);
  }
  addManagedListener(win, "focus", () => {
    if (ctx.fn.isPluginEnabled("project-status-indicator")) ctx.fn.syncProjectStatusIndicators();
    const id = ctx.fn.getActiveSessionId() || ctx.fn.getCurrentSessionId() || ctx.fn.getSessionIdFromCurrentUrl();
    if (id) ctx.fn.scheduleTerminalSyncCheck(id, { reason: "focus" });
  });
  addManagedListener(win, "storage", (e: StorageEvent) => ctx.fn.getProjectStatusCtrl()?.handleStorageEvent?.(e.key));

  activeCleanups.push(() => {
    ctx.projectStatusDisposed = true;
    ctx.fn.setProjectStatusMonitoring(false);
    for (const k of [
      "__PI_ENH_CLEAR_SESSION_ATTENTION__", "__PI_ENH_MARK_LOCAL_ACTIVE_SESSION_ATTENTION__",
      "__PI_ENH_GET_EFFECTIVE_PROJECT_STATUS_ENTRY__", "__PI_ENH_ACKNOWLEDGE_SESSION_ERROR__",
      "__PI_ENH_GET_CURRENT_PROJECT_STATUS_KEY__", "__PI_ENH_GET_CURRENT_EFFECTIVE_STATUS__",
      "__PI_ENH_GET_PROJECT_STATUS_FOR_SUMMARY__", "__PI_ENH_GET_PROJECT_ACTIVITY__",
      "__PI_ENH_RUNNING_SNAPSHOT__",
    ]) {
      if (win[k]) delete win[k];
    }
    removeProjectStatusIndicators();
  });
}
