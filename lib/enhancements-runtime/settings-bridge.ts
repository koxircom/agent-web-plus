/* eslint-disable @typescript-eslint/no-explicit-any */
import { ensureUsageLedgerCore } from "./optional-assets.ts";
import type { EnhancementsKernelContext } from "./types.ts";

const DEFAULT_SHORTCUTS = [
  { id: "enhancements", label: "增强插件" },
  { id: "archived", label: "已归档" },
  { id: "usage", label: "Pi 统计" },
  { id: "settings", label: "设置" },
];
const SETTINGS_SECTIONS = [
  "general", "browser-tab", "help", "notifications", "models", "skills", "agents",
  "plugins", "mcp", "execution-engine", "collaboration", "enhancements", "archived", "usage", "tags",
];

export function initSettingsBridge(ctx: EnhancementsKernelContext): void {
  const { win, doc, activeCleanups, addManagedTimeout } = ctx;
  const archiveFenceCapabilities = new WeakMap<object, any>();
  const enhancementPanelFilter = { query: "", category: "all" };
  const SUBAGENT_DISPATCH_CLIENT_ID = "subagent-dispatch-control";
  const SUBAGENT_DISPATCH_PREF_KEY = "pi-enh-plugin-subagent-dispatch-enabled";
  const SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY = "pi-enh-plugin-subagent-dispatch-origin-session";
  const SUBAGENT_DISPATCH_RESUME_TOKEN_KEY = "pi-enh-plugin-subagent-dispatch-resume-token";
  const SUBAGENT_DISPATCH_MODULE_ID = "subagent-dispatch";

  let settingsPanelsLoadPromise: Promise<any> | null = null;
  let settingsUiLoadPromise: Promise<any> | null = null;
  let settingsHelpersCtrl: any = null;
  let lastRenderedArchivedPanel: any = null;
  let lastRenderedArchivedNav: any = null;

  const loadSettingsPanelsEngine = async () => {
    if (win.__PI_ENH_SETTINGS_PANELS_ENGINE__) return win.__PI_ENH_SETTINGS_PANELS_ENGINE__;
    if (!settingsPanelsLoadPromise) {
      settingsPanelsLoadPromise = import("../native-settings-panels-engine.ts").then((m) => m.installNativeSettingsPanelsEngine());
    }
    return settingsPanelsLoadPromise;
  };

  const loadSettingsUiEngine = async () => {
    if (win.__PI_ENH_SETTINGS_UI_ENGINE__) return win.__PI_ENH_SETTINGS_UI_ENGINE__;
    if (!settingsUiLoadPromise) {
      settingsUiLoadPromise = import("../native-settings-ui-engine.ts").then((m) => m.installNativeSettingsUiEngine());
    }
    return settingsUiLoadPromise;
  };

  addManagedTimeout(() => {
    if (!ctx.isDisposed && !ctx.fn.isLoginPage()) {
      void loadSettingsPanelsEngine().catch(() => {});
      void loadSettingsUiEngine().catch(() => {});
    }
  }, 250);

  const loadSettingsUiBundle = async () => {
    const [, panelsEng, uiEng] = await Promise.all([
      ensureUsageLedgerCore(win).catch(() => null),
      loadSettingsPanelsEngine(),
      loadSettingsUiEngine(),
      import("../native-app-maintenance.ts").then((m) => m.installNativeMaintenanceBridge()),
      import("../native-enhancements-panel-helpers.ts").then((m) => m.installNativeEnhancementsPanelHelpers()),
    ]);
    return { panelsEng, uiEng };
  };

  const getShortcutsEngineDeps = () => ({
    getCrossDeviceSyncChannel: () => ctx.crossDeviceSyncChannel,
    isPluginEnabled: ctx.fn.isPluginEnabled,
  });

  ctx.fn.getLocalShortcutsRevision = () => ctx.fn.getSettingsPanelsEngine()?.getLocalShortcutsRevision?.() || 0;
  ctx.fn.setLocalShortcutsRevision = (rev) => ctx.fn.getSettingsPanelsEngine()?.setLocalShortcutsRevision?.(rev);
  ctx.fn.syncManifestQuickShortcuts = async (force = false) => {
    const eng = await loadSettingsPanelsEngine();
    return eng?.syncManifestQuickShortcuts?.(force, getShortcutsEngineDeps());
  };
  win.__PI_ENH_SYNC_MANIFEST_SHORTCUTS__ = ctx.fn.syncManifestQuickShortcuts;
  ctx.fn.getStoredQuickShortcuts = () =>
    ctx.fn.getSettingsPanelsEngine()?.getStoredQuickShortcuts?.() || DEFAULT_SHORTCUTS.map((s) => ({ ...s }));
  ctx.fn.setStoredQuickShortcuts = (list, shouldPersist = true) => {
    void loadSettingsPanelsEngine().then((eng) => eng?.setStoredQuickShortcuts?.(list, shouldPersist, getShortcutsEngineDeps()));
  };
  ctx.fn.syncBottomShortcutsBar = () => {
    const abi = win.__PI_WEB_SETTINGS_NATIVE__;
    if (!abi?.setSidebarShortcuts) return;
    if (!ctx.fn.isPluginEnabled("settings-tab-shortcuts")) { abi.setSidebarShortcuts(null); return; }
    abi.setSidebarShortcuts(ctx.fn.getStoredQuickShortcuts());
    const eng = ctx.fn.getSettingsPanelsEngine();
    if (eng?.syncBottomShortcutsBar) {
      eng.syncBottomShortcutsBar(getShortcutsEngineDeps());
    } else {
      void loadSettingsPanelsEngine().then((loaded) => loaded?.syncBottomShortcutsBar?.(getShortcutsEngineDeps()));
    }
  };
  ctx.fn.triggerShortcutNavigation = (id) => {
    void loadSettingsPanelsEngine().then((eng) => eng?.triggerShortcutNavigation?.(id));
  };
  win.__PI_ENH_TRIGGER_SHORTCUT__ = ctx.fn.triggerShortcutNavigation;
  ctx.fn.removeBottomShortcutsBar = () => ctx.fn.getSettingsPanelsEngine()?.removeBottomShortcutsBar?.();

  const getMaintenanceDeps = () => ({
    showToast: ctx.fn.showToast,
    saveCurrentSessionScrollForReload: ctx.fn.saveCurrentSessionScrollForReload,
    scrollStorageKey: "pi-enh-session-scroll-memory-v2",
  });
  ctx.fn.forceHardReloadApp = async () => {
    await import("../native-app-maintenance.ts").then((m) => m.installNativeMaintenanceBridge());
    const b = win.__PI_ENH_NATIVE_MAINTENANCE__;
    if (b?.forceHardReloadApp) return b.forceHardReloadApp(getMaintenanceDeps());
    win.location?.reload?.();
    return false;
  };
  ctx.fn.triggerManualRestartPiWebModal = () => {
    void import("../native-app-maintenance.ts").then((m) => {
      m.installNativeMaintenanceBridge();
      win.__PI_ENH_NATIVE_MAINTENANCE__?.triggerManualRestartPiWebModal?.(getMaintenanceDeps());
    });
  };
  win.__PI_ENH_FORCE_HARD_RELOAD__ = ctx.fn.forceHardReloadApp;
  win.__PI_ENH_MANUAL_RESTART_PI_WEB__ = ctx.fn.triggerManualRestartPiWebModal;

  const getSettingsHelpersCtrl = (uiEng: any) => {
    if (settingsHelpersCtrl) return settingsHelpersCtrl;
    const eng = uiEng || ctx.fn.getSettingsUiEngine();
    if (!eng?.createSettingsHelpersController) return null;
    settingsHelpersCtrl = eng.createSettingsHelpersController({
      window: win,
      document: doc,
      ENHANCEMENT_MODULES: win.__PI_ENH_MODULES__ || [],
      ENHANCEMENT_PLUGINS: win.__PI_ENH_PLUGINS__ || [],
      ENHANCEMENT_SUITE_VERSION: ctx.standaloneVersion,
      SUBAGENT_DISPATCH_MODULE_ID,
      SUBAGENT_DISPATCH_CLIENT_ID,
      SUBAGENT_DISPATCH_PREF_KEY,
      SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY,
      SUBAGENT_DISPATCH_RESUME_TOKEN_KEY,
      enhancementPanelFilter,
      getQuickActionsSyncStatus: () => ctx.quickActionsSyncStatus,
      setQuickActionsSyncStatus: (s: string) => { ctx.quickActionsSyncStatus = s; },
      getQuickActionsDraftConfig: () => ctx.quickActionsDraftConfig ?? { schemaVersion: 1, revision: 1, enabled: true, actions: [] },
      setQuickActionsDraftConfig: (c: any) => { ctx.quickActionsDraftConfig = c; ctx.quickActionsDraftGeneration += 1; },
      getQuickActionsMaxItems: () => win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__?.QUICK_ACTIONS_MAX_ITEMS ?? 12,
      getDefaultQuickActions: () => win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__?.DEFAULT_QUICK_ACTIONS_CONFIG?.actions ?? [],
      cloneQuickAction: ctx.fn.cloneQuickAction,
      normalizeQuickActionsConfig: (c: any) => win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__?.normalizeQuickActionsConfig?.(c) ?? c,
      persistQuickActionsDraft: () => ctx.fn.getQuickActionsCtrl()?.persistQuickActionsDraft?.(),
      saveQuickActionsConfig: ctx.fn.saveQuickActionsConfig,
      loadQuickActionsConfig: ctx.fn.loadQuickActionsConfig,
      getQuickActionSelection: () => ctx.quickActionSelection,
      getKnownSessionsMap: () => ctx.knownSessionsMap,
      getKnownSessionTitles: () => ctx.knownSessionTitles,
      showToast: ctx.fn.showToast,
      sessionDeleteIcon: ctx.sessionDeleteIcon,
      sessionArchiveIcon: ctx.sessionArchiveIcon,
      escapeHtml: ctx.fn.escapeHtml,
      readStoredArchivedEntries: ctx.fn.readStoredArchivedEntries,
      writeStoredArchivedEntries: ctx.fn.writeStoredArchivedEntries,
      persistArchivedSessionsToServer: ctx.fn.persistArchivedSessionsToServer,
      deleteArchivedSession: ctx.fn.deleteArchivedSession,
      restoreArchivedSession: ctx.fn.restoreArchivedSession,
      restoreArchivedSessions: ctx.fn.restoreArchivedSessions,
      requestSessionListRefresh: ctx.fn.requestSessionListRefresh,
      getArchiveSearchQuery: () => ctx.archivedPanelSearchQuery,
      setArchiveSearchQuery: (q: string) => { ctx.archivedPanelSearchQuery = q; },
      getSelectedArchivedIds: () => ctx.selectedArchivedIds,
      getLastCheckedArchivedIndex: () => ctx.lastCheckedArchivedIndex,
      setLastCheckedArchivedIndex: (n: number | null) => { ctx.lastCheckedArchivedIndex = n; },
      getIsDateCleanPanelOpen: () => ctx.isDateCleanPanelOpen,
      setIsDateCleanPanelOpen: (v: boolean) => { ctx.isDateCleanPanelOpen = Boolean(v); },
      getArchivedDateCutoffValue: () => ctx.archivedDateCutoffValue,
      setArchivedDateCutoffValue: (v: string) => { ctx.archivedDateCutoffValue = v; },
      isDisposed: () => ctx.isDisposed,
      isModuleEnabled: ctx.fn.isModuleEnabled,
      setModuleEnabled: ctx.fn.setModuleEnabled,
      isPluginSelected: ctx.fn.isPluginSelected,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      setPluginEnabled: ctx.fn.setPluginEnabled,
      getPluginSettingDefinition: ctx.fn.getPluginSettingDefinition,
      getPluginSetting: ctx.fn.getPluginSetting,
      setPluginSetting: ctx.fn.setPluginSetting,
      getEnhancementModule: ctx.fn.getEnhancementModule,
      getModuleState: ctx.fn.getModuleState,
      toggleModuleFromPanel: ctx.fn.toggleModuleFromPanel,
      resetEnhancementSettings: ctx.fn.resetEnhancementSettings,
      copyText: ctx.fn.copyText,
      purgeExpiredArchives: ctx.fn.purgeExpiredArchives,
      clearSessionCaches: () => win.__PI_ENH_CLEAR_SESSION_CACHE__?.() ?? Promise.resolve(),
      requestDesktopAttentionPermission: ctx.fn.requestDesktopAttentionPermission,
      syncManifestPinnedEntries: ctx.fn.syncManifestPinnedEntries,
      sessionPinIcon: ctx.sessionPinIcon,
      forceHardReloadApp: ctx.fn.forceHardReloadApp,
      getSessionMemoryCacheLimit: ctx.fn.getSessionMemoryCacheLimit,
      getSyncOperationErrorsSize: () => ctx.syncOperationErrors.size,
      isMobileEnvironment: ctx.fn.isMobileEnvironment,
      isPwaStandaloneMode: ctx.fn.isPwaStandaloneMode,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      generateDecorationOpUuid: () => ctx.fn.getRegHelpersCtrl()?.generateDecorationOpUuid?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      getDurableStateBaseUrl: () => "/api",
      getDurableStateInstanceParam: () => (win.location?.port === "30142" ? "30142" : "30141"),
      getSettingsPanelsEngine: ctx.fn.getSettingsPanelsEngine,
      getArchiveFenceCapabilities: () => archiveFenceCapabilities,
      renderArchivedPanelFn: (p: any, n: any) => ctx.fn.renderArchivedPanel(p, n),
      rerenderArchivedPanelNow: () => ctx.fn.rerenderArchivedPanelNow(),
    });
    return settingsHelpersCtrl;
  };

  const buildArchivedUiDeps = (uiEng: any) => {
    const ctrl = getSettingsHelpersCtrl(uiEng);
    const panelDeps = ctrl?.getArchivedPanelDeps?.() ?? {};
    return {
      ...panelDeps,
      addManagedTimeout,
      syncArchivedTitles: () => win.__PI_ENH_SYNC_ARCHIVED_TITLES__?.() ?? Promise.resolve(),
      getSettingsPanelsEngine: ctx.fn.getSettingsPanelsEngine,
      getArchivedPanelDeps: () => ({
        ...(ctrl?.getArchivedPanelDeps?.() ?? panelDeps),
        getArchiveFenceCapabilities: () => archiveFenceCapabilities,
      }),
      getArchiveFenceCapabilities: () => archiveFenceCapabilities,
    };
  };

  ctx.fn.renderArchivedPanel = (panel, nav) => {
    lastRenderedArchivedPanel = panel;
    lastRenderedArchivedNav = nav;
    const eng = ctx.fn.getSettingsUiEngine();
    if (eng?.renderArchivedPanel) {
      return eng.renderArchivedPanel(panel, nav, buildArchivedUiDeps(eng));
    }
    let cancelled = false;
    if (panel) panel.innerHTML = `<div class="pi-enh-archived-list" style="padding:24px;color:var(--text-muted);font-size:13px;">正在加载归档会话面板…</div>`;
    void loadSettingsUiBundle().then(({ uiEng }) => {
      if (!cancelled && !ctx.isDisposed && panel?.isConnected) {
        uiEng?.renderArchivedPanel?.(panel, nav, buildArchivedUiDeps(uiEng));
      }
    });
    return () => { cancelled = true; };
  };
  ctx.fn.rerenderArchivedPanelNow = () => {
    if (lastRenderedArchivedPanel?.isConnected) ctx.fn.renderArchivedPanel(lastRenderedArchivedPanel, lastRenderedArchivedNav);
  };

  const renderEnhancementsPanel = (panel: any, nav: any) => {
    const eng = ctx.fn.getSettingsUiEngine();
    if (eng?.renderEnhancementModulesPanel) {
      return eng.renderEnhancementModulesPanel(panel, nav, getSettingsHelpersCtrl(eng)?.getModulesPanelDeps?.() ?? {});
    }
    let cancelled = false;
    if (panel) panel.innerHTML = `<div style="padding:24px;color:var(--text-muted);font-size:13px;">正在加载增强功能面板…</div>`;
    void loadSettingsUiBundle().then(({ uiEng }) => {
      if (!cancelled && !ctx.isDisposed && panel?.isConnected) {
        uiEng?.renderEnhancementModulesPanel?.(panel, nav, getSettingsHelpersCtrl(uiEng)?.getModulesPanelDeps?.() ?? {});
      }
    });
    return () => { cancelled = true; };
  };

  const renderUsagePanel = (panel: any, nav: any) => {
    const eng = ctx.fn.getSettingsUiEngine();
    if (eng?.renderUsagePanel) {
      return eng.renderUsagePanel(panel, nav, { knownSessionsMap: ctx.knownSessionsMap, isPluginEnabled: ctx.fn.isPluginEnabled, showToast: ctx.fn.showToast });
    }
    let cancelled = false;
    let disposeInner: any = null;
    if (panel) panel.innerHTML = `<div class="pi-enh-usage-panel-content" style="padding:48px 0;text-align:center;color:var(--text-dim);">正在载入用量统计组件...</div>`;
    void loadSettingsUiBundle().then(({ uiEng }) => {
      if (!cancelled && !ctx.isDisposed && panel?.isConnected) {
        disposeInner = uiEng?.renderUsagePanel?.(panel, nav, { knownSessionsMap: ctx.knownSessionsMap, isPluginEnabled: ctx.fn.isPluginEnabled, showToast: ctx.fn.showToast });
      }
    });
    return () => {
      cancelled = true;
      if (typeof disposeInner === "function") disposeInner();
    };
  };

  const toggleSettingsTabShortcut = (sectionId: string) => {
    void loadSettingsUiBundle().then(({ panelsEng, uiEng }) => {
      const predefined = panelsEng?.SECTION_SHORTCUT_METADATA?.[sectionId];
      const id = predefined ? predefined.id : sectionId;
      const label = predefined ? predefined.label : sectionId;
      const icons = panelsEng?.SHORTCUT_ICONS || {};
      uiEng?.toggleSettingsTabShortcutAction?.(sectionId, {
        isPluginEnabled: ctx.fn.isPluginEnabled,
        getSectionShortcutMetadata: () => ({ id, label, iconHtml: icons[sectionId] || icons[id] || icons.settings || "" }),
        getStoredQuickShortcuts: ctx.fn.getStoredQuickShortcuts,
        setStoredQuickShortcuts: ctx.fn.setStoredQuickShortcuts,
        showToast: ctx.fn.showToast,
        syncBottomShortcutsBar: ctx.fn.syncBottomShortcutsBar,
      });
    });
  };

  let nativeBridgeRegistered = false;
  let unregisterNativeRenderers: Array<() => void> = [];
  const initSettingsNativeBridge = () => {
    if (nativeBridgeRegistered) return;
    const abi = win.__PI_WEB_SETTINGS_NATIVE__;
    if (!abi || typeof abi.registerRenderer !== "function") return;
    nativeBridgeRegistered = true;
    const reg = (name: string, cls: string, render: (h: any, c: any) => any, dispose?: (c: any) => void) =>
      abi.registerRenderer(name, (host: any, navCtx: any) => {
        if (name === "archived") archiveFenceCapabilities.delete(host);
        if (!host.classList.contains(cls)) host.classList.add(cls);
        const cleanup = render(host, navCtx);
        return () => {
          if (dispose) dispose(cleanup);
          if (name === "archived") archiveFenceCapabilities.delete(host);
          host.classList.remove(cls);
          host.innerHTML = "";
        };
      });
    unregisterNativeRenderers = [
      reg("enhancements", "pi-enh-plugins-panel", renderEnhancementsPanel, (d) => typeof d === "function" && d()),
      reg("archived", "pi-enh-archived-panel", ctx.fn.renderArchivedPanel, (d) => typeof d === "function" && d()),
      reg("usage", "pi-enh-usage-panel", renderUsagePanel, (d) => typeof d === "function" && d()),
    ];
    for (const sec of SETTINGS_SECTIONS) {
      const unreg = abi.registerTabAction(sec, () => toggleSettingsTabShortcut(sec));
      if (typeof unreg === "function") unregisterNativeRenderers.push(unreg);
    }
  };
  const onSettingsNativeReady = () => initSettingsNativeBridge();
  if (win.__PI_WEB_SETTINGS_NATIVE__) initSettingsNativeBridge();
  else win.addEventListener("pi-web:settings-native-ready", onSettingsNativeReady, { once: true });

  ctx.fn.cleanupSettingsNativeBridge = () => {
    win.removeEventListener("pi-web:settings-native-ready", onSettingsNativeReady);
    for (const unreg of unregisterNativeRenderers) {
      try { if (typeof unreg === "function") unreg(); } catch {}
    }
    unregisterNativeRenderers = [];
    nativeBridgeRegistered = false;
  };

  Object.assign(win, {
    __PI_ENH_OPEN_USAGE_DASHBOARD__: () => ctx.fn.triggerShortcutNavigation("usage"),
    __PI_ENH_TOGGLE_USAGE_DASHBOARD__: () => ctx.fn.triggerShortcutNavigation("usage"),
    __PI_ENH_RENDER_USAGE_PANEL__: renderUsagePanel,
    __PI_ENH_RENDER_ARCHIVED_PANEL__: ctx.fn.renderArchivedPanel,
    __PI_ENH_GET_SELECTED_ARCHIVED_IDS__: () => [...ctx.selectedArchivedIds],
    __PI_ENH_CLEAR_ARCHIVED_SELECTION__: () => { ctx.selectedArchivedIds.clear(); ctx.lastCheckedArchivedIndex = null; ctx.fn.rerenderArchivedPanelNow(); },
    __PI_ENH_SELECT_ARCHIVED_BEFORE_DATE__: (ds: string) => {
      const ids = ctx.fn.getSettingsPanelsEngine()?.getSessionIdsBeforeDate?.(ds, ctx.fn.readStoredArchivedEntries()) ?? [];
      for (const id of ids) ctx.selectedArchivedIds.add(id);
      ctx.fn.rerenderArchivedPanelNow();
      return ids;
    },
    __PI_ENH_SET_ARCHIVED_DATE_CUTOFF__: (ds: string) => { ctx.archivedDateCutoffValue = String(ds || ""); ctx.fn.rerenderArchivedPanelNow(); },
    __PI_ENH_TOGGLE_DATE_CLEAN_PANEL__: (f?: boolean) => { ctx.isDateCleanPanelOpen = f !== undefined ? Boolean(f) : !ctx.isDateCleanPanelOpen; ctx.fn.rerenderArchivedPanelNow(); },
    __PI_ENH_EXECUTE_BATCH_DELETE_ARCHIVED__: async () => {
      const ids = [...ctx.selectedArchivedIds];
      if (!ids.length || !lastRenderedArchivedPanel) return;
      const { panelsEng, uiEng } = await loadSettingsUiBundle();
      const deps = getSettingsHelpersCtrl(uiEng)?.getArchivedPanelDeps?.() ?? {};
      return panelsEng?.executeBatchDeleteArchived?.(ids, lastRenderedArchivedPanel, lastRenderedArchivedNav, null, deps);
    },
    __PI_ENH_SYNC_PANEL_CONTROLS__: () => getSettingsHelpersCtrl(null)?.syncEnhancementPanelControls?.(),
  });

  // Load lightweight panels engine asynchronously after boot to refresh bottom shortcuts bar
  void loadSettingsPanelsEngine().then(() => {
    if (!ctx.isDisposed) ctx.fn.syncBottomShortcutsBar();
  });

  addManagedTimeout(() => {
    void loadSettingsPanelsEngine().then((eng) => {
      if (ctx.isDisposed || !eng) return;
      eng.checkImmutableBundleAndHotSyncOnBoot?.({
        isLoginPage: ctx.fn.isLoginPage,
        isLiveRunning: () => ctx.fn.isLiveRunning(),
        ENHANCEMENT_SUITE_VERSION: ctx.standaloneVersion,
        showToast: ctx.fn.showToast,
        sessionArchiveIcon: ctx.sessionArchiveIcon,
        isBrowserIdle: () => eng.isBrowserIdleForHotReload?.({ isLiveRunning: () => ctx.fn.isLiveRunning(), getPendingDecorationOperations: () => ctx.pendingDecorationOperations }) ?? true,
      });
    });
  }, 200);

  win.__PI_ENH_CHECK_UPDATE__ = (manual = false) =>
    loadSettingsPanelsEngine().then((eng) =>
      eng?.checkScriptUpdate?.(manual, {
        isLoginPage: ctx.fn.isLoginPage,
        isLiveRunning: () => ctx.fn.isLiveRunning(),
        ENHANCEMENT_SUITE_VERSION: ctx.standaloneVersion,
        showToast: ctx.fn.showToast,
        sessionArchiveIcon: ctx.sessionArchiveIcon,
        isBrowserIdle: () => eng.isBrowserIdleForHotReload?.({ isLiveRunning: () => ctx.fn.isLiveRunning(), getPendingDecorationOperations: () => ctx.pendingDecorationOperations }) ?? true,
      }),
    );

  // Zero-leak teardown hook
  win.__PI_WEB_ENHANCEMENTS_CLEANUP__ = () => {
    if (ctx.isDisposed) return;
    ctx.isDisposed = true;
    const clearTimers = () => {
      ctx.fn.cancelPendingDomSyncSchedule();
      if (ctx.liveStopwatchIntervalId) { try { clearInterval(ctx.liveStopwatchIntervalId); } catch {} }
      while (activeCleanups.length) {
        const fn = activeCleanups.pop();
        try { if (typeof fn === "function") fn(); } catch {}
      }
      ctx.managedTimeoutCleanups.clear();
    };
    const clearResolvers = () => {
      if (ctx.pendingPersistArchivedTimer) { clearTimeout(ctx.pendingPersistArchivedTimer); ctx.pendingPersistArchivedTimer = null; }
      if (ctx.pendingPersistDecorationsTimer) { clearTimeout(ctx.pendingPersistDecorationsTimer); ctx.pendingPersistDecorationsTimer = null; }
      while (ctx.pendingPersistDecorationsResolvers.length) {
        const r = ctx.pendingPersistDecorationsResolvers.shift();
        try { r?.(false); } catch {}
      }
    };
    const removeHooks = [
      ctx.fn.removeSessionItemCompact,
      ctx.fn.removeLocalPathLauncher,
      ctx.fn.removeCompactionEnhancements,
      ctx.fn.removeComposerImageZoom,
      ctx.fn.removeImageDblClickPreview,
      ctx.fn.restoreRunningModelSwitch,
      ctx.fn.removeComposerMarkdownFormat,
      ctx.fn.removeComposerCleanPlaceholder,
      ctx.fn.removeComposerQueuePanel,
      ctx.fn.removeBottomShortcutsBar,
      ctx.fn.removeAnnotationUi,
      ctx.fn.cleanupSettingsNativeBridge,
    ];
    const uiEng = ctx.fn.getSettingsUiEngine();
    if (uiEng?.performEnhancementRuntimeTeardown) {
      uiEng.performEnhancementRuntimeTeardown({
        window: win,
        clearObserversAndTimers: clearTimers,
        clearResolvers,
        removeHooks,
        getSettingsPanelsEngine: ctx.fn.getSettingsPanelsEngine,
        clearTooltips: ctx.fn.hideAllTooltips,
      });
    } else {
      clearTimers();
      clearResolvers();
      for (const fn of removeHooks) { try { fn?.(); } catch {} }
      ctx.fn.hideAllTooltips();
      for (const k of ["__PI_WEB_ENHANCEMENTS_LOADED__", "__PI_ENH_CORE_BRIDGE__", "__PI_ENH_CHUNKS__"]) {
        try { delete win[k]; } catch {}
      }
    }
  };
}
