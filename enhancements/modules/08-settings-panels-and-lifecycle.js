  // ==========================================
  // 设置对话框原生托管与独立 Host 架构 (Native Owner & Isolated Extension Hosts)
  // ==========================================

  // Maintenance, Notifications, and Tags UIs are natively owned in React.

  /* @pi-chunk:settings-panel:start */
  const SECTION_SHORTCUT_METADATA = {
    general: { id: "settings", label: "常规", aliasId: "general" },
    settings: { id: "settings", label: "常规", aliasId: "general" },
    "browser-tab": { id: "browser-tab", label: "浏览器标签页" },
    help: { id: "help", label: "帮助" },
    notifications: { id: "notifications", label: "通知管理" },
    models: { id: "models", label: "模型" },
    skills: { id: "skills", label: "技能" },
    agents: { id: "agents", label: "子代理" },
    plugins: { id: "plugins", label: "插件" },
    mcp: { id: "mcp", label: "MCP" },
    "execution-engine": { id: "execution-engine", label: "执行引擎" },
    collaboration: { id: "collaboration", label: "协作接力" },
    enhancements: { id: "enhancements", label: "增强插件" },
    archived: { id: "archived", label: "已归档" },
    usage: { id: "usage", label: "用量统计" },
    tags: { id: "tags", label: "会话标签" },
  };

  function getSectionShortcutMetadata(sectionId) {
    const predefined = SECTION_SHORTCUT_METADATA[sectionId];
    const label = predefined ? predefined.label : sectionId;
    const id = predefined ? predefined.id : sectionId;
    const iconHtml = SHORTCUT_ICONS[sectionId] || SHORTCUT_ICONS[id] || SHORTCUT_ICONS.settings || "";
    return { id, label, iconHtml };
  }

  // React owns tab events; the extension owns only shortcut state/persistence.
  function toggleSettingsTabShortcut(sectionId) {
    if (!isPluginEnabled("settings-tab-shortcuts")) return;
    const meta = getSectionShortcutMetadata(sectionId);
    const currentShortcuts = getStoredQuickShortcuts();
    const idx = currentShortcuts.findIndex((s) => s.id === sectionId || (sectionId === "general" && s.id === "settings") || (sectionId === "settings" && s.id === "general"));
    if (idx >= 0) {
      currentShortcuts.splice(idx, 1);
      setStoredQuickShortcuts(currentShortcuts);
      showToast(`已从快捷入口移除「${meta.label}」`, meta.iconHtml);
    } else {
      const newItem = { id: meta.id, label: meta.label, iconHtml: meta.iconHtml || "" };
      const settingsIdx = currentShortcuts.findIndex((s) => s.id === "settings" || s.id === "general");
      if (settingsIdx >= 0) currentShortcuts.splice(settingsIdx, 0, newItem);
      else currentShortcuts.push(newItem);
      setStoredQuickShortcuts(currentShortcuts);
      showToast(`已添加「${meta.label}」到左下角快捷入口`, meta.iconHtml);
    }
    syncBottomShortcutsBar(true);
  }

  // 3. Register isolated panels and native-owned tab actions.
  let nativeBridgeRegistered = false;
  let unregisterNativeRenderers = [];
  const archiveFenceCapabilities = new WeakMap();

  function onSettingsNativeReady() {
    initSettingsNativeBridge();
  }

  function initSettingsNativeBridge() {
    if (nativeBridgeRegistered) return;
    const abi = typeof window !== "undefined" ? window.__PI_WEB_SETTINGS_NATIVE__ : undefined;
    if (!abi || typeof abi.registerRenderer !== "function") return;
    nativeBridgeRegistered = true;

    unregisterNativeRenderers = [
      abi.registerRenderer("enhancements", (host, context) => {
        if (!host.classList.contains("pi-enh-plugins-panel")) host.classList.add("pi-enh-plugins-panel");
        renderEnhancementsPanel(host, context);
        return () => {
          host.classList.remove("pi-enh-plugins-panel");
          host.innerHTML = "";
        };
      }),
      abi.registerRenderer("archived", (host, context) => {
        archiveFenceCapabilities.delete(host);
        if (!host.classList.contains("pi-enh-archived-panel")) host.classList.add("pi-enh-archived-panel");
        renderArchivedPanel(host, context);
        return () => {
          archiveFenceCapabilities.delete(host);
          host.classList.remove("pi-enh-archived-panel");
          host.innerHTML = "";
        };
      }),
      abi.registerRenderer("usage", (host, context) => {
        if (!host.classList.contains("pi-enh-usage-panel")) host.classList.add("pi-enh-usage-panel");
        const disposeUsagePanel = renderUsagePanel(host, context);
        return () => {
          disposeUsagePanel?.();
          host.classList.remove("pi-enh-usage-panel");
          host.innerHTML = "";
        };
      }),
    ];

    const allSections = ["general", "browser-tab", "help", "notifications", "models", "skills", "agents", "plugins", "mcp", "execution-engine", "collaboration", "enhancements", "archived", "usage", "tags"];
    for (const sec of allSections) {
      const unreg = abi.registerTabAction(sec, () => toggleSettingsTabShortcut(sec));
      if (typeof unreg === "function") {
        unregisterNativeRenderers.push(unreg);
      }
    }
  }

  function cleanupSettingsNativeBridge() {
    if (typeof window !== "undefined") {
      window.removeEventListener("pi-web:settings-native-ready", onSettingsNativeReady);
    }
    for (const unreg of unregisterNativeRenderers) {
      try { if (typeof unreg === "function") unreg(); } catch (_) {}
    }
    unregisterNativeRenderers = [];
    nativeBridgeRegistered = false;
  }

  // 4. 模块初始化：单次注册 Native 桥
  if (typeof window !== "undefined") {
    if (window.__PI_WEB_SETTINGS_NATIVE__) {
      initSettingsNativeBridge();
    } else {
      window.addEventListener("pi-web:settings-native-ready", onSettingsNativeReady, { once: true });
    }
  }

  /* @pi-chunk:settings-panel:end */
  // ==========================================
  // 6.1 Settings Tab Shortcuts & Bottom Bar (设置选项卡双击快捷入口与跨设备同步)
  // ==========================================
  const SHORTCUTS_STORAGE_KEY = "pi-web-quick-shortcuts";
  const SHORTCUTS_REVISION_STORAGE_KEY = "pi-web-quick-shortcuts-revision";
  const DEFAULT_SHORTCUTS = [
    { id: "enhancements", label: "增强插件" },
    { id: "archived", label: "已归档" },
    { id: "usage", label: "Pi 统计" },
    { id: "settings", label: "设置" },
  ];

  function getLocalShortcutsRevision() {
    try {
      return Number(localStorage.getItem(SHORTCUTS_REVISION_STORAGE_KEY)) || 0;
    } catch (e) {
      return 0;
    }
  }

  function setLocalShortcutsRevision(rev) {
    try {
      localStorage.setItem(SHORTCUTS_REVISION_STORAGE_KEY, String(rev));
    } catch (e) {}
  }

  isPersistingShortcutsToServer = false;
  pendingPersistShortcutsTimer = null;
  let pendingQuickShortcutsPersistRequest = null;

  async function persistQuickShortcutsToServer(list) {
    if (pendingPersistShortcutsTimer) {
      clearTimeout(pendingPersistShortcutsTimer);
      pendingPersistShortcutsTimer = null;
    }
    const revision = Math.max(Date.now(), getLocalShortcutsRevision() + 1);
    const snapshot = Array.isArray(list) ? list.map((item) => ({ ...item })) : list;
    setLocalShortcutsRevision(revision);

    // 1. 同设备跨标签页广播
    try {
      crossDeviceSyncChannel?.postMessage({
        type: "quick_shortcuts_updated",
        shortcuts: snapshot,
        revision: revision,
        at: Date.now()
      });
    } catch (e) {}

    // 同一短时间内的连续修改只保留最新快照；已开始的 PUT 完成后继续冲刷，不能因并发而丢弃。
    return new Promise((resolve) => {
      if (pendingQuickShortcutsPersistRequest) {
        pendingQuickShortcutsPersistRequest.resolve(false);
      }
      pendingQuickShortcutsPersistRequest = { list: snapshot, revision, resolve };

      const schedulePendingPersist = () => {
        if (pendingPersistShortcutsTimer) clearTimeout(pendingPersistShortcutsTimer);
        pendingPersistShortcutsTimer = setTimeout(async () => {
          pendingPersistShortcutsTimer = null;
          if (!pendingQuickShortcutsPersistRequest || isPersistingShortcutsToServer) return;

          const request = pendingQuickShortcutsPersistRequest;
          pendingQuickShortcutsPersistRequest = null;
          isPersistingShortcutsToServer = true;
          let saved = false;
          try {
            const activeFetch = typeof window !== "undefined" && window.fetch ? window.fetch : (typeof fetch === "function" ? fetch : null);
            if (!activeFetch) return;

            const getResp = await activeFetch("/api/models-config", { cache: "no-store" });
            if (!getResp?.ok) return;
            const currentConfig = await getResp.json();
            if (!currentConfig || typeof currentConfig !== "object" || Array.isArray(currentConfig)) return;

            // 不允许迟到的旧快照覆盖服务端更新的快捷入口配置。
            if ((Number(currentConfig.shortcutsRevision) || 0) > request.revision) return;

            const putPayload = {
              ...currentConfig,
              quickShortcuts: request.list,
              shortcutsRevision: request.revision
            };

            const putResp = await activeFetch("/api/models-config", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(putPayload)
            });

            if (putResp?.ok) {
              window.__PI_ENH_SHORTCUTS_MANIFEST__ = request.list;
              saved = true;
            }
          } catch (err) {
            saved = false;
          } finally {
            isPersistingShortcutsToServer = false;
            request.resolve(saved);
            if (pendingQuickShortcutsPersistRequest) schedulePendingPersist();
          }
        }, 150);
      };

      schedulePendingPersist();
    });
  }

  var activeShortcutsSyncPromise = null;
  async function syncManifestQuickShortcuts(force = false) {
    if (activeShortcutsSyncPromise) return activeShortcutsSyncPromise;
    activeShortcutsSyncPromise = (async () => {
      try {
        const activeFetch = typeof window !== "undefined" && window.fetch ? window.fetch : (typeof fetch === "function" ? fetch : null);
        if (!activeFetch) return;

        let remoteList = null;
        let remoteRevision = 0;

        // 1. 优先从权威服务端配置 /api/models-config 拉取
        try {
          const resp = await activeFetch("/api/models-config", { cache: "no-store" });
          if (resp?.ok) {
            const data = await resp.json();
            if (Array.isArray(data?.quickShortcuts) && data.quickShortcuts.length > 0) {
              remoteList = data.quickShortcuts;
              remoteRevision = Number(data?.shortcutsRevision) || 0;
            }
          }
        } catch (e) {}

        // 3. 兜底内置清单
        if (!remoteList || remoteList.length === 0) {
          if (Array.isArray(window.__PI_ENH_SHORTCUTS_MANIFEST__) && window.__PI_ENH_SHORTCUTS_MANIFEST__.length > 0) {
            remoteList = window.__PI_ENH_SHORTCUTS_MANIFEST__;
          }
        }

        if (!remoteList || remoteList.length === 0) return;

        // 规范化 label（确保“已归档会话”自动纠正为“已归档”）
        remoteList = remoteList.map(item =>
          item.id === "archived" && item.label === "已归档会话" ? { ...item, label: "已归档" } : item
        );

        const localRev = getLocalShortcutsRevision();
        const currentStored = getStoredQuickShortcuts();
        const isLocalEmpty = !localStorage.getItem(SHORTCUTS_STORAGE_KEY);

        // 检查本地与远端项是否完全相同
        const isListEqual = Array.isArray(currentStored) &&
          currentStored.length === remoteList.length &&
          currentStored.every((item, idx) => item.id === remoteList[idx].id && item.label === remoteList[idx].label);

        // 判定是否应当覆盖本地状态：
        // 1) 显式强制刷新
        // 2) 手机端或新浏览器首次访问（本地尚无快捷入口）
        // 3) 远端 revision 存在且严格大于本地 revision
        // 4) 本地无 revision 且内容与远端不一致
        const shouldApply = force || isLocalEmpty || (remoteRevision > 0 && remoteRevision > localRev) || (!localRev && !isListEqual);

        if (shouldApply) {
          if (!isListEqual) {
            setStoredQuickShortcuts(remoteList, false);
            if (remoteRevision > 0) setLocalShortcutsRevision(remoteRevision);
            window.__PI_ENH_SHORTCUTS_MANIFEST__ = remoteList;
            syncBottomShortcutsBar(true);
          } else if (remoteRevision > 0 && remoteRevision > localRev) {
            setLocalShortcutsRevision(remoteRevision);
          }
        }
      } catch (e) {
      } finally {
        activeShortcutsSyncPromise = null;
      }
    })();
    return activeShortcutsSyncPromise;
  }
  window.__PI_ENH_SYNC_MANIFEST_SHORTCUTS__ = syncManifestQuickShortcuts;

  /* @pi-chunk:settings-panel:start */
  const SHORTCUT_ICONS = {
    general: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7h-9M14 17H5"></path><circle cx="7" cy="7" r="3"></circle><circle cx="17" cy="17" r="3"></circle></svg>`,
    settings: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7h-9M14 17H5"></path><circle cx="7" cy="7" r="3"></circle><circle cx="17" cy="17" r="3"></circle></svg>`,
    models: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"></rect><rect x="9" y="9" width="6" height="6"></rect><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 15h3M1 9h3M1 15h3"></path></svg>`,
    skills: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 2-10 5 10 5 10-5-10-5Z"></path><path d="m2 12 10 5 10-5M2 17l10 5 10-5"></path></svg>`,
    agents: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="7" width="14" height="11" rx="2"></rect><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4"></path></svg>`,
    plugins: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 7V2M15 7V2M6 13V8a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v5a6 6 0 0 1-12 0ZM12 19v3"></path></svg>`,
    enhancements: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"></path></svg>`,
    archived: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8v13H3V8"></path><path d="M1 3h22v5H1z"></path><path d="M10 12h4"></path></svg>`,
    notifications: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"></path><path d="M10 21h4"></path></svg>`,
    tags: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line></svg>`
  };

  /* @pi-chunk:settings-panel:end */
  function getStoredQuickShortcuts() {
    try {
      const raw = localStorage.getItem(SHORTCUTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // 检查是否为老旧默认格局 [models, skills, settings]
          const isLegacyDefault = parsed.length === 3 &&
            parsed.some((s) => s.id === "models") &&
            parsed.some((s) => s.id === "skills") &&
            parsed.some((s) => s.id === "settings") &&
            !parsed.some((s) => s.id === "enhancements" || s.id === "archived");
          if (!isLegacyDefault) {
            let modified = false;
            for (const item of parsed) {
              if (item.id === "archived" && item.label === "已归档会话") {
                item.label = "已归档";
                modified = true;
              }
            }
            if (modified) {
              try { localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(parsed)); } catch (e) {}
            }
            return parsed;
          }
        }
      }
    } catch (e) {}

    // 跨设备清单同步：优先使用服务端固化的清单
    if (Array.isArray(window.__PI_ENH_SHORTCUTS_MANIFEST__) && window.__PI_ENH_SHORTCUTS_MANIFEST__.length > 0) {
      const normalizedManifest = window.__PI_ENH_SHORTCUTS_MANIFEST__.map(item =>
        item.id === "archived" && item.label === "已归档会话" ? { ...item, label: "已归档" } : item
      );
      try {
        localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(normalizedManifest));
      } catch (e) {}
      return [...normalizedManifest];
    }

    return [...DEFAULT_SHORTCUTS];
  }

  function setStoredQuickShortcuts(list, shouldPersist = true) {
    try {
      if (!Array.isArray(list) || list.length === 0) {
        list = [{ id: "settings", label: "设置" }];
      }
      localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(list));
      if (shouldPersist) {
        void persistQuickShortcutsToServer(list);
      }
    } catch (e) {}
  }

  initialShortcutsSyncAttempted = false;
  function syncBottomShortcutsBar() {
    const abi = window.__PI_WEB_SETTINGS_NATIVE__;
    if (!abi?.setSidebarShortcuts) return;
    if (!isPluginEnabled("settings-tab-shortcuts")) {
      abi.setSidebarShortcuts(null);
      return;
    }
    if (!initialShortcutsSyncAttempted) {
      initialShortcutsSyncAttempted = true;
      void syncManifestQuickShortcuts();
    }
    // The extension owns preferences; React alone owns buttons and focus.
    // The registry ignores equal snapshots, including forced remote syncs.
    abi.setSidebarShortcuts(getStoredQuickShortcuts());
  }

  function triggerShortcutNavigation(shortcutId) {
    if (shortcutId === "models" && typeof window !== "undefined" && typeof window.__PI_ENH_PRELOAD_MODELS_CACHE__ === "function") {
      void window.__PI_ENH_PRELOAD_MODELS_CACHE__();
    }
    const targetSection = shortcutId === "settings" ? "general" : shortcutId;

    if (typeof window !== "undefined") {
      // 若弹窗已打开，直接通过 Native ABI 激活目标 section
      const abi = window.__PI_WEB_SETTINGS_NATIVE__;
      if (abi && typeof abi.isModalOpen === "function" && abi.isModalOpen()) {
        if (typeof abi.activateSection === "function") {
          try {
            if (abi.activateSection(targetSection)) return;
          } catch (e) {}
        }
      }

      // 原有快捷打开由现 AppShell __PI_ENH_OPEN_SETTINGS__ 统一路由，不再轮询等待/扫描激活 tab
      if (typeof window.__PI_ENH_OPEN_SETTINGS__ === "function") {
        try {
          window.__PI_ENH_OPEN_SETTINGS__(targetSection);
          return;
        } catch (e) {}
      }
      if (typeof window.__PI_OPEN_SETTINGS__ === "function") {
        try {
          window.__PI_OPEN_SETTINGS__(targetSection);
          return;
        } catch (e) {}
      }
      if (abi && typeof abi.activateSection === "function") {
        try {
          abi.activateSection(targetSection);
          return;
        } catch (e) {}
      }
    }
  }
  window.__PI_ENH_TRIGGER_SHORTCUT__ = triggerShortcutNavigation;

  function removeBottomShortcutsBar() {
    window.__PI_WEB_SETTINGS_NATIVE__?.setSidebarShortcuts?.(null);
  }

  /* @pi-chunk:settings-panel:start */
  isForceReloading = false;
  function getMaintenanceDeps() {
    return {
      showToast: typeof showToast === "function" ? showToast : undefined,
      saveCurrentSessionScrollForReload: typeof saveCurrentSessionScrollForReload === "function" ? saveCurrentSessionScrollForReload : undefined,
      scrollStorageKey: typeof SESSION_SCROLL_STORAGE_KEY !== "undefined" ? SESSION_SCROLL_STORAGE_KEY : undefined,
    };
  }
  async function forceHardReloadApp() {
    const bridge = typeof window !== "undefined" ? window.__PI_ENH_NATIVE_MAINTENANCE__ : null;
    if (bridge && typeof bridge.forceHardReloadApp === "function") {
      return bridge.forceHardReloadApp(getMaintenanceDeps());
    }
    if (typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
      window.location.reload();
    }
    return false;
  }
  window.__PI_ENH_FORCE_HARD_RELOAD__ = forceHardReloadApp;
  function resolveCurrentPiInstanceInfo() {
    const bridge = typeof window !== "undefined" ? window.__PI_ENH_NATIVE_MAINTENANCE__ : null;
    if (bridge && typeof bridge.resolveCurrentPiInstanceInfo === "function") {
      return bridge.resolveCurrentPiInstanceInfo();
    }
    return { id: "current-origin", type: "process", displayName: "Agent Web Plus 当前实例", bridgeCandidateUrls: [], manualCommand: "agent-web" };
  }
  function triggerManualRestartPiWebModal() {
    const bridge = typeof window !== "undefined" ? window.__PI_ENH_NATIVE_MAINTENANCE__ : null;
    if (bridge && typeof bridge.triggerManualRestartPiWebModal === "function") {
      return bridge.triggerManualRestartPiWebModal(getMaintenanceDeps());
    }
  }
  window.__PI_ENH_MANUAL_RESTART_PI_WEB__ = triggerManualRestartPiWebModal;

// ==========================================
// 全局用量与成本大盘 (Usage & Cost Dashboard)
// ==========================================

function formatTokenNumber(num) {
  if (typeof num !== "number" || isNaN(num) || num <= 0) return "0";
  if (num >= 1000000) return (num / 1000000).toFixed(2) + "M";
  if (num >= 1000) return (num / 1000).toFixed(1) + "k";
  return num.toLocaleString();
}

function renderUsagePanel(panel, nav) {
  if (!panel) return () => {};

  let active = true;
  let disposed = false;
  let currentAttempt = 0;
  let running = false;
  let mountedModule = null;

  function cleanup() {
    if (disposed) return;
    disposed = true;
    active = false;
    currentAttempt++;
    try {
      if (mountedModule && typeof mountedModule.dispose === "function") {
        mountedModule.dispose(panel);
      }
    } catch (err) {
      console.error("[UsagePanel] 释放异常:", err);
    }
  }

  function showLoading() {
    panel.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "pi-enh-usage-panel-content";
    wrap.style.cssText = "padding:60px 0;text-align:center;color:var(--text-dim, #a1a1aa);";

    const spinner = document.createElement("div");
    spinner.className = "pi-enh-history-spinner";
    spinner.style.cssText = "width:24px;height:24px;border-width:2px;margin:0 auto 12px;";

    const text = document.createElement("div");
    text.textContent = "正在载入用量统计组件...";

    wrap.appendChild(spinner);
    wrap.appendChild(text);
    panel.appendChild(wrap);
  }

  function showError(errorMessage) {
    panel.replaceChildren();
    const alertBox = document.createElement("div");
    alertBox.setAttribute("role", "alert");
    alertBox.className = "pi-enh-usage-panel-content pi-enh-usage-error-container";
    alertBox.style.cssText = "padding:24px 0;max-width:900px;margin:0 auto;color:var(--text);";

    const card = document.createElement("div");
    card.style.cssText = "background:var(--bg-panel);border:1px solid rgba(239,68,68,0.45);border-radius:8px;padding:20px;";

    const title = document.createElement("div");
    title.style.cssText = "color:#f87171;font-weight:600;margin-bottom:8px;";
    title.textContent = "⚠️ 用量统计组件加载或渲染失败";

    const msg = document.createElement("div");
    msg.style.cssText = "color:var(--text-muted);font-size:12px;font-family:monospace;margin-bottom:12px;white-space:pre-wrap;word-break:break-all;";
    msg.textContent = errorMessage || "发生未知错误";

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "pi-enh-btn-sm";
    retryBtn.style.cssText = "background:var(--bg-hover);color:var(--text);border:1px solid var(--border);border-radius:4px;padding:6px 16px;cursor:pointer;";
    retryBtn.textContent = "重试";
    retryBtn.addEventListener("click", () => {
      if (!active || disposed) return;
      runAttempt();
    }, { once: true });

    card.appendChild(title);
    card.appendChild(msg);
    card.appendChild(retryBtn);
    alertBox.appendChild(card);
    panel.appendChild(alertBox);
  }

  function runAttempt() {
    if (!active || disposed) return;
    if (running) return;
    running = true;

    const attemptId = ++currentAttempt;
    showLoading();

    Promise.resolve()
      .then(() => {
        if (typeof window !== "undefined" && window.PiUsagePanel && typeof window.PiUsagePanel.render === "function") {
          return window.PiUsagePanel;
        }
        if (typeof window !== "undefined" && typeof window.__PI_ENH_LOAD_OPTIONAL__ === "function") {
          return window.__PI_ENH_LOAD_OPTIONAL__("usage-panel");
        }
        throw new Error("用量统计加载器不可用 (__PI_ENH_LOAD_OPTIONAL__ 未定义)");
      })
      .then((loadedModule) => {
        if (!active || disposed || attemptId !== currentAttempt) return;

        const usagePanel = (typeof window !== "undefined" && window.PiUsagePanel) ||
                           (loadedModule && loadedModule.PiUsagePanel) ||
                           loadedModule;

        if (!usagePanel || typeof usagePanel.render !== "function") {
          throw new Error("用量统计组件未导出有效的 render 方法");
        }

        panel.replaceChildren();

        const options = {
          enabled: () => {
            if (typeof isPluginEnabled === "function") return isPluginEnabled("usage-cost-dashboard");
            if (typeof window !== "undefined" && typeof window.isPluginEnabled === "function") return window.isPluginEnabled("usage-cost-dashboard");
            return true;
          },
          openSession: (sid, meta) => {
          if (!knownSessionsMap.has(sid)) {
            showToast("该会话属于其他实例或已删除；用量仍保留", null, 3500);
            return;
          }
          if (sid) {
            const closeBtn = panel.closest(".settings-dialog-backdrop, [role='dialog']")?.querySelector(".settings-dialog-close, button.config-close-button");
            if (closeBtn) closeBtn.click();
            const targetItem = document.querySelector(`[data-pi-enh-session-id="${sid}"], [data-session-id="${sid}"], a[href*="session=${sid}"]`);
            if (targetItem) {
              targetItem.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
            } else {
              try { window.location.href = `/?session=${encodeURIComponent(sid)}`; } catch (e) {}
            }
          }
        },
        };

        mountedModule = usagePanel;
        usagePanel.render(panel, nav, options);
      })
      .catch((err) => {
        if (!active || disposed || attemptId !== currentAttempt) return;
        if (mountedModule) {
          try { mountedModule.dispose?.(panel); } catch (_) {}
          mountedModule = null;
        }
        const errMsg = err && err.message ? String(err.message) : String(err || "用量组件加载或渲染失败");
        showError(errMsg);
      })
      .finally(() => {
        running = false;
      });
  }

  runAttempt();

  return cleanup;
}

function openUsageDashboard() {
  triggerShortcutNavigation("usage");
}

function toggleUsageDashboard() {
  const existingNav = document.querySelector(".settings-section-tabs");
  const usageTab = existingNav?.querySelector?.("[data-pi-enh-tab='usage']");
  if (usageTab && usageTab.getAttribute("aria-current") === "page") {
    const closeBtn = document.querySelector(".settings-dialog-close, button.config-close-button");
    if (closeBtn) closeBtn.click();
  } else {
    triggerShortcutNavigation("usage");
  }
}

window.__PI_ENH_OPEN_USAGE_DASHBOARD__ = openUsageDashboard;
window.__PI_ENH_TOGGLE_USAGE_DASHBOARD__ = toggleUsageDashboard;
window.__PI_ENH_RENDER_USAGE_PANEL__ = renderUsagePanel;


  // Notification settings UI is natively owned by components/settings/NotificationsSettingsPanel.tsx.

  archivedPanelSearchQuery = "";
  selectedArchivedIds = new Set();
  lastCheckedArchivedIndex = null;
  isDateCleanPanelOpen = false;
  archivedDateCutoffValue = "";

  function getDefaultArchivedDateCutoff() {
    const d = new Date(Date.now() - 30 * 86400000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  function getArchivedEntryTimestamp(entry) {
    if (!entry) return 0;
    if (entry.archivedAt && Number(entry.archivedAt) > 0) return Number(entry.archivedAt);
    const session = knownSessionsMap.get(entry.id);
    const rawTime = session?.modified || session?.createdAt || session?.updatedAt || session?.lastModified || session?.time || session?.timestamp;
    if (rawTime) {
      const parsed = typeof rawTime === "number" ? rawTime : Date.parse(rawTime);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return 0;
  }

  function getSessionIdsBeforeDate(dateStr, entries) {
    if (!dateStr || !Array.isArray(entries)) return [];
    const parts = String(dateStr).split("-").map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return [];
    const cutoffTime = new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0).getTime();
    if (isNaN(cutoffTime)) return [];
    const matched = [];
    for (const entry of entries) {
      const t = getArchivedEntryTimestamp(entry);
      if (t > 0 && t < cutoffTime) {
        matched.push(entry.id);
      }
    }
    return matched;
  }

  async function executeBatchDeleteArchived(targetIds, panel, nav, triggerBtn) {
    if (!targetIds || targetIds.length === 0) return;
    const readArchiveState = window.__PI_ENH_READ_ARCHIVE_STATE__;
    if (typeof readArchiveState !== "function") {
      showToast("归档状态存储不可用，已停止删除", sessionDeleteIcon, 6500);
      return;
    }
    const initialArchiveState = await readArchiveState();
    if (initialArchiveState.invalid || initialArchiveState.legacy?.blocked || initialArchiveState.operations?.length) {
      showToast("归档状态待核对，已停止删除；本地意图仍保留", sessionDeleteIcon, 6500);
      return;
    }
    const initialBtnHtml = triggerBtn ? triggerBtn.innerHTML : "";
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.innerHTML = `<span style="font-size: 11.5px;">正在删除 (0/${targetIds.length})...</span>`;
    }

    showToast(`正在后台删除 ${targetIds.length} 个会话…`, sessionDeleteIcon);

    let successCount = 0;
    let failCount = 0;
    const succeededIds = new Set();

    try {
      for (let i = 0; i < targetIds.length; i++) {
        const sid = targetIds[i];
        if (triggerBtn) {
          triggerBtn.innerHTML = `<span style="font-size: 11.5px;">正在删除 (${i + 1}/${targetIds.length})...</span>`;
        }
        try {
          await deleteArchivedSession(sid);
          successCount++;
          succeededIds.add(sid);
          selectedArchivedIds.delete(sid);
        } catch (err) {
          failCount++;
          console.warn("[pi-enh] 批量删除底层实体清理提示:", sid, err);
        }
      }

      if (succeededIds.size > 0) {
        const currentArchiveState = await readArchiveState();
        if (currentArchiveState.invalid || currentArchiveState.legacy?.blocked || currentArchiveState.operations?.length) {
          showToast("底层会话已删除，但归档状态有并发变化；原本地归档意图已保留", sessionDeleteIcon, 7000);
        } else {
          const nextEntries = currentArchiveState.snapshot.entries.filter((entry) => !succeededIds.has(entry.id));
          const saved = await writeStoredArchivedEntries(nextEntries, currentArchiveState.generation);
          if (!saved) {
            showToast("底层会话已删除，但归档快照未能安全更新；原状态已保留", sessionDeleteIcon, 7000);
          } else {
            if (Array.isArray(window.__PI_ENH_ARCHIVED_MANIFEST__)) {
              window.__PI_ENH_ARCHIVED_MANIFEST__ = window.__PI_ENH_ARCHIVED_MANIFEST__.filter((entry) => (typeof entry === "string" ? !succeededIds.has(entry) : !succeededIds.has(entry?.id)));
            }
            const persisted = await persistArchivedSessionsToServer(nextEntries, undefined, true);
            if (!persisted) showToast("归档列表尚未核对服务器状态；本地状态仍已保存", sessionDeleteIcon, 6500);
          }
        }
      }
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = initialBtnHtml;
      }
      requestSessionListRefresh(false, true);
      if (panel && nav) {
        renderArchivedPanel(panel, nav);
      }
    }

    if (failCount === 0) {
      showToast(`已成功删除 ${successCount} 个已归档会话`, sessionDeleteIcon);
    } else if (successCount === 0) {
      showToast(`删除失败：${failCount} 个会话未能删除，已保留选中`, sessionDeleteIcon);
    } else {
      showToast(`批量删除完成：成功 ${successCount} 个，失败 ${failCount} 个（已保留选中）`, sessionDeleteIcon);
    }
  }

  function formatArchiveDate(archivedAt) {
    if (!archivedAt) return "";
    const d = new Date(archivedAt);
    if (isNaN(d.getTime())) return "";
    const now = new Date();
    const isSameYear = d.getFullYear() === now.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const isToday = isSameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (isToday) return `今天 ${hh}:${mm}`;
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const isYesterday = isSameYear && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate();
    if (isYesterday) return `昨天 ${hh}:${mm}`;
    if (isSameYear) return `${m}/${day} ${hh}:${mm}`;
    return `${d.getFullYear()}/${m}/${day} ${hh}:${mm}`;
  }

  function formatCwdShort(cwd) {
    if (!cwd) return "";
    const s = String(cwd).trim();
    if (s.length <= 22) return s;
    const parts = s.split(/[\\/]/).filter(Boolean);
    if (parts.length >= 2) {
      const sep = s.includes("\\") ? "\\" : "/";
      return `${parts[0]}${sep}…${sep}${parts[parts.length - 1]}`;
    }
    return s.slice(0, 20) + "…";
  }

  function renderArchivedPanel(panel, nav) {
    if (!panel) return;
    if (!panel.classList.contains("pi-enh-archived-panel")) panel.classList.add("pi-enh-archived-panel");
    const allEntries = readStoredArchivedEntries();
    const archiveStore = typeof window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__ === "function"
      ? window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__()
      : { ready: false, available: false, blocked: true, reason: "归档状态存储不可用", operations: [] };
    const archiveSync = window.__PI_ENH_ARCHIVE_SYNC_STATUS__ || {};
    const pendingArchiveOps = Array.isArray(archiveStore.operations) ? archiveStore.operations : [];
    const archiveNeedsReview = !archiveStore.available || archiveStore.blocked || pendingArchiveOps.length > 0
      || ["conflict", "unverified", "pending", "pending-verified"].includes(archiveSync.status);
    const pendingSummary = pendingArchiveOps.slice(0, 5).map((operation) => {
      const action = operation.action === "archive" ? "归档" : "还原";
      const outcome = operation.outcome === "not-submitted" ? "尚未发送"
        : operation.outcome === "observed-match" ? "远端状态相同，归因未知"
        : operation.outcome === "verified" ? "已读回确认"
        : "结果未知";
      const title = operation.entry?.name || operation.sessionId || operation.id;
      return `${action}「${escapeHtml(String(title || "").slice(0, 72))}」：${outcome}`;
    }).join("；");
    const remoteConflictEntries = Array.isArray(window.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__)
      ? window.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__
      : [];
    const archiveReviewMarkup = archiveNeedsReview ? `
      <section role="status" aria-live="polite" data-archive-review-state
        style="display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:10px 12px; border:1px solid var(--border); border-radius:8px; background:color-mix(in srgb, var(--accent) 8%, transparent);">
        <div style="flex:1 1 280px; font-size:12px; color:var(--text); line-height:1.5;">
          <strong>${!archiveStore.available ? "归档状态存储不可用" : archiveStore.blocked ? "旧归档数据或旧标签状态待核对" : archiveSync.status === "conflict" ? "归档状态存在冲突" : "归档/还原尚未确认"}</strong>
          ${pendingArchiveOps.length
            ? `<div>${pendingArchiveOps.length} 条本地操作意图仍保留；${pendingSummary}${pendingArchiveOps.length > 5 ? "；…" : ""}</div>`
            : `<div>${escapeHtml(String(archiveStore.reason || ({ conflict: "归档状态存在冲突", unverified: "服务端状态尚未核实", pending: "等待同步确认", "pending-verified": "已发往服务端，等待确认" })[archiveSync.status] || "服务端状态尚未核实"))}</div>`}
          ${remoteConflictEntries.length ? `<div>保留的服务端快照包含 ${remoteConflictEntries.length} 条；本地快照仍单独保留。</div>` : ""}
          <div>只读核对不会重新发送或清除待确认操作。</div>
        </div>
        ${pendingArchiveOps.length ? `<button type="button" class="pi-enh-btn-sm" data-action="check-pending-archive">只读核对服务端</button>` : ""}
        <span data-archive-fence-controls></span>
        ${!pendingArchiveOps.length && archiveStore.available && !archiveStore.blocked ? `<button type="button" class="pi-enh-btn-sm" data-action="check-archive-snapshots">只读比较快照</button>` : ""}
        ${!archiveStore.available ? `<button type="button" class="pi-enh-btn-sm" data-action="refresh-archive-store">重新读取本地状态</button>` : ""}
      </section>
    ` : "";
    const needsTitleSync = allEntries.some((e) => !e.name || e.name === e.id || !knownSessionTitles.has(e.id));
    if (needsTitleSync) {
      addManagedTimeout(syncArchivedTitles, 0);
    }

    // 清除已不在列表中的失效勾选项
    const allEntryIds = new Set(allEntries.map((e) => e.id));
    for (const sid of selectedArchivedIds) {
      if (!allEntryIds.has(sid)) selectedArchivedIds.delete(sid);
    }

    const query = archivedPanelSearchQuery.trim().toLowerCase();
    const filteredEntries = allEntries.filter((entry) => {
      if (!query) return true;
      const title = (knownSessionTitles.get(entry.id) || entry.name || "").toLowerCase();
      const id = (entry.id || "").toLowerCase();
      const cwd = (entry.cwd || "").toLowerCase();
      return title.includes(query) || id.includes(query) || cwd.includes(query);
    });

    const isSearching = Boolean(query);
    const countBadgeText = isSearching ? `显示 ${filteredEntries.length} / ${allEntries.length} 个` : `共 ${allEntries.length} 个`;

    const effectiveDateValue = archivedDateCutoffValue || getDefaultArchivedDateCutoff();
    const idsBeforeDate = getSessionIdsBeforeDate(effectiveDateValue, allEntries);
    const beforeDateCount = idsBeforeDate.length;

    const selectedCount = selectedArchivedIds.size;
    const filteredSelectedCount = filteredEntries.filter((e) => selectedArchivedIds.has(e.id)).length;
    const isAllSelected = filteredEntries.length > 0 && filteredSelectedCount === filteredEntries.length;

    panel.innerHTML = `
      <div class="settings-general-container" style="display: flex; flex-direction: column; gap: 10px; min-height: 100%;">
        ${archiveReviewMarkup}
        <div class="pi-enh-archived-toolbar">
          <div class="pi-enh-archived-header-row">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <h2 class="settings-general-title" style="margin: 0; font-size: 16px; font-weight: 650; color: var(--text); display: flex; align-items: center; gap: 8px;">
                <span>已归档</span>
                <span style="font-size: 11.5px; padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); font-weight: 500;" data-archived-count>${countBadgeText}</span>
              </h2>
            </div>
            ${allEntries.length > 0 ? `
              <button type="button" class="pi-enh-btn-sm" data-action="restore-all-archived" style="white-space: nowrap; padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer; flex-shrink: 0;">
                全部还原
              </button>
            ` : ""}
          </div>
          <p style="margin: 4px 0 10px; font-size: 11.5px; color: var(--text-muted); line-height: 1.45;">
            这些会话已从侧边栏主列表中隐藏。支持批量选择、按住 Shift 连续多选、一键还原或彻底删除，亦可按日期批量清理。
          </p>

          ${allEntries.length > 0 ? `
            <div style="display: flex; align-items: center; gap: 10px;">
              <label class="pi-enh-plugin-search-wrap" style="flex: 1 1 auto; width: 100%;">
                <svg class="pi-enh-plugin-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path></svg>
                <input class="pi-enh-plugin-search" type="search" data-archived-search aria-label="搜索已归档会话" placeholder="搜索已归档会话标题、ID 或工作目录…" value="${escapeHtml(archivedPanelSearchQuery)}">
              </label>
            </div>

            <div class="pi-enh-archived-batch-bar">
              <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; width: 100%;">
                <label class="pi-enh-archived-select-all-wrap" style="display: inline-flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; font-size: 12.5px; font-weight: 500; color: var(--text);">
                  <input type="checkbox" data-action="toggle-select-all-archived" class="pi-enh-archived-checkbox" ${isAllSelected ? "checked" : ""}>
                  <span>全选</span>
                </label>
                <span style="font-size: 12px; color: var(--text-muted); line-height: 1.2;" data-archived-selection-info>
                  ${selectedCount > 0 ? `已勾选 <strong style="color: var(--text);">${selectedCount}</strong> 项` : `共 ${filteredEntries.length} 项`}
                </span>

                <div style="margin-left: auto; display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                  ${selectedCount > 0 ? `
                    <button type="button" class="pi-enh-btn-sm" data-action="batch-restore-selected" style="display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer;">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg>
                      <span>批量还原 (${selectedCount})</span>
                    </button>
                    <button type="button" class="pi-enh-btn-sm pi-enh-archived-delete-btn" data-action="batch-delete-selected" data-stage="init" style="display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer;">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path></svg>
                      <span>批量删除 (${selectedCount})</span>
                    </button>
                    <button type="button" class="pi-enh-btn-sm" data-action="clear-archived-selection" style="padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer;">
                      取消选择
                    </button>
                  ` : ""}
                  <button type="button" class="pi-enh-btn-sm" data-action="toggle-date-clean-panel" style="display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer; background: ${isDateCleanPanelOpen ? 'var(--bg-hover)' : 'transparent'};">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                    <span>按日期清理${isDateCleanPanelOpen ? " ▲" : " ▼"}</span>
                  </button>
                </div>
              </div>
            </div>

            ${isDateCleanPanelOpen ? `
              <div class="pi-enh-archived-date-panel">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                  <div style="font-size: 13px; font-weight: 500; color: var(--text); display: flex; align-items: center; gap: 6px;">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 14 14"></polyline></svg>
                    <span>按日期批量清理对话</span>
                  </div>
                  <span style="font-size: 11.5px; color: var(--text-muted);">清理在此日期（00:00:00）之前归档的所有会话</span>
                </div>

                <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                  <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text);">
                    <span>选择截止日期：</span>
                    <input type="date" class="pi-enh-archived-date-input" data-archived-date-input value="${effectiveDateValue}">
                  </label>

                  <div style="display: inline-flex; align-items: center; gap: 4px;">
                    <button type="button" class="pi-enh-btn-sm" data-action="quick-date-preset" data-days="7" style="padding: 2px 8px; font-size: 11.5px;">7天前</button>
                    <button type="button" class="pi-enh-btn-sm" data-action="quick-date-preset" data-days="30" style="padding: 2px 8px; font-size: 11.5px;">30天前</button>
                    <button type="button" class="pi-enh-btn-sm" data-action="quick-date-preset" data-days="60" style="padding: 2px 8px; font-size: 11.5px;">60天前</button>
                    <button type="button" class="pi-enh-btn-sm" data-action="quick-date-preset" data-days="90" style="padding: 2px 8px; font-size: 11.5px;">90天前</button>
                  </div>
                </div>

                <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-top: 6px; border-top: 1px solid var(--border, #27272a); flex-wrap: wrap;">
                  <div style="font-size: 12px; color: var(--text);">
                    符合条件的早于此日期的会话：<strong style="color: ${beforeDateCount > 0 ? 'var(--accent, #3b82f6)' : 'var(--text-muted)'}; font-size: 13px;" data-date-clean-count>${beforeDateCount}</strong> 个
                  </div>
                  <div style="display: inline-flex; align-items: center; gap: 8px;">
                    <button type="button" class="pi-enh-btn-sm" data-action="select-before-date" ${beforeDateCount === 0 ? "disabled" : ""} style="padding: 4px 10px; font-size: 12px;">
                      勾选这 ${beforeDateCount} 个会话
                    </button>
                    <button type="button" class="pi-enh-btn-sm pi-enh-archived-delete-btn" data-action="delete-before-date" data-stage="init" ${beforeDateCount === 0 ? "disabled" : ""} style="padding: 4px 10px; font-size: 12px;">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path></svg>
                      <span>一键删除 (${beforeDateCount})</span>
                    </button>
                  </div>
                </div>
              </div>
            ` : ""}
          ` : ""}
        </div>

        <div data-archived-list-wrap>
        ${allEntries.length === 0 ? `
          <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 56px 20px; color: var(--text-muted); text-align: center;">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.35; margin-bottom: 12px;">
              <path d="M21 8v13H3V8"></path><path d="M1 3h22v5H1z"></path><path d="M10 12h4"></path>
            </svg>
            <div style="font-size: 14px; font-weight: 500; color: var(--text);">暂无已归档的会话</div>
            <div style="font-size: 12px; margin-top: 5px; max-width: 340px; line-height: 1.5;">
              鼠标悬浮在左侧侧边栏会话行上，点击右侧的“⋯”按钮并选择“归档会话”，即可将不需要频繁查阅的会话收纳至此处。
            </div>
          </div>
        ` : isSearching && filteredEntries.length === 0 ? `
          <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 48px 20px; color: var(--text-muted); text-align: center;">
            <div style="font-size: 13.5px; color: var(--text);">未找到匹配“${escapeHtml(archivedPanelSearchQuery)}”的已归档会话</div>
            <div style="font-size: 12px; margin-top: 5px;">请尝试缩短关键词或搜索其他词汇。</div>
          </div>
        ` : `
          <div style="display: flex; flex-direction: column; gap: 8px; max-width: 100%;">
            ${filteredEntries.map((entry, index) => {
              const displayName = knownSessionTitles.get(entry.id) || (entry.name && entry.name !== entry.id ? entry.name : entry.id.slice(0, 12));
              const fullDateStr = entry.archivedAt ? new Date(entry.archivedAt).toLocaleString() : "";
              const shortDateStr = formatArchiveDate(entry.archivedAt);
              const isSelected = selectedArchivedIds.has(entry.id);
              const shortCwd = formatCwdShort(entry.cwd);
              return `
                <div class="pi-enh-archived-item${isSelected ? " is-selected" : ""}">
                  <div class="pi-enh-archived-item-main">
                    <label class="pi-enh-archived-checkbox-wrap" title="选择会话（按住 Shift 可连续多选）">
                      <input type="checkbox" class="pi-enh-archived-checkbox" data-action="toggle-select-archived" data-session-id="${encodeURIComponent(entry.id)}" data-index="${index}" ${isSelected ? "checked" : ""}>
                    </label>
                    <div class="pi-enh-archived-title-row">
                      <svg class="pi-enh-archived-title-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
                      <span class="pi-enh-archived-title" title="${escapeHtml(displayName)}（点击可展开/收起完整标题）">${escapeHtml(displayName)}</span>
                    </div>
                  </div>
                  <div class="pi-enh-archived-item-footer">
                    <div class="pi-enh-archived-meta-row">
                      ${entry.cwd ? `
                        <span class="pi-enh-archived-meta-tag pi-enh-archived-meta-cwd" title="工作目录: ${escapeHtml(entry.cwd)}">
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                          <span class="pi-enh-archived-tag-text">${escapeHtml(shortCwd)}</span>
                        </span>
                      ` : ""}
                      ${shortDateStr ? `
                        <span class="pi-enh-archived-meta-tag pi-enh-archived-meta-date" title="归档时间: ${escapeHtml(fullDateStr)}">
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 14 14"></polyline></svg>
                          <span class="pi-enh-archived-tag-text">${escapeHtml(shortDateStr)}</span>
                        </span>
                      ` : ""}
                      <span class="pi-enh-archived-meta-tag pi-enh-archived-meta-id" title="完整会话 ID: ${entry.id}">
                        <span class="pi-enh-archived-tag-text">ID: ${entry.id.slice(0, 8)}…</span>
                      </span>
                    </div>
                    <div class="pi-enh-archived-actions">
                      <button type="button" class="pi-enh-btn-sm pi-enh-archived-restore-btn" data-action="restore-archived-session" data-session-id="${encodeURIComponent(entry.id)}" title="还原到侧边栏主列表">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg>
                        <span>还原</span>
                      </button>
                      <button type="button" class="pi-enh-btn-sm pi-enh-archived-delete-btn" data-action="delete-archived-session" data-session-id="${encodeURIComponent(entry.id)}" data-stage="init" title="彻底删除此会话">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>
                        <span>删除</span>
                      </button>
                    </div>
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        `}
        </div>
      </div>
    `;

    let currentFilteredEntries = filteredEntries;
    const archivedListWrap = panel.querySelector("[data-archived-list-wrap]");

    function renderArchivedListItemsHtml(entriesToShow, searchingFlag) {
      if (allEntries.length === 0) {
        return `
          <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 56px 20px; color: var(--text-muted); text-align: center;">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.35; margin-bottom: 12px;">
              <path d="M21 8v13H3V8"></path><path d="M1 3h22v5H1z"></path><path d="M10 12h4"></path>
            </svg>
            <div style="font-size: 14px; font-weight: 500; color: var(--text);">暂无已归档的会话</div>
            <div style="font-size: 12px; margin-top: 5px; max-width: 340px; line-height: 1.5;">
              鼠标悬浮在左侧侧边栏会话行上，点击右侧的“⋯”按钮并选择“归档会话”，即可将不需要频繁查阅的会话收纳至此处。
            </div>
          </div>`;
      }
      if (searchingFlag && entriesToShow.length === 0) {
        return `
          <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 48px 20px; color: var(--text-muted); text-align: center;">
            <div style="font-size: 13.5px; color: var(--text);">未找到匹配“${escapeHtml(archivedPanelSearchQuery)}”的已归档会话</div>
            <div style="font-size: 12px; margin-top: 5px;">请尝试缩短关键词或搜索其他词汇。</div>
          </div>`;
      }
      return `
        <div style="display: flex; flex-direction: column; gap: 8px; max-width: 100%;">
          ${entriesToShow.map((entry, index) => {
            const displayName = knownSessionTitles.get(entry.id) || (entry.name && entry.name !== entry.id ? entry.name : entry.id.slice(0, 12));
            const fullDateStr = entry.archivedAt ? new Date(entry.archivedAt).toLocaleString() : "";
            const shortDateStr = formatArchiveDate(entry.archivedAt);
            const isSelected = selectedArchivedIds.has(entry.id);
            const shortCwd = formatCwdShort(entry.cwd);
            return `
              <div class="pi-enh-archived-item${isSelected ? " is-selected" : ""}">
                <div class="pi-enh-archived-item-main">
                  <label class="pi-enh-archived-checkbox-wrap" title="选择会话（按住 Shift 可连续多选）">
                    <input type="checkbox" class="pi-enh-archived-checkbox" data-action="toggle-select-archived" data-session-id="${encodeURIComponent(entry.id)}" data-index="${index}" ${isSelected ? "checked" : ""}>
                  </label>
                  <div class="pi-enh-archived-title-row">
                    <svg class="pi-enh-archived-title-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
                    <span class="pi-enh-archived-title" title="${escapeHtml(displayName)}（点击可展开/收起完整标题）">${escapeHtml(displayName)}</span>
                  </div>
                </div>
                <div class="pi-enh-archived-item-footer">
                  <div class="pi-enh-archived-meta-row">
                    ${entry.cwd ? `<span class="pi-enh-archived-meta-tag pi-enh-archived-meta-cwd" title="工作目录: ${escapeHtml(entry.cwd)}"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg><span class="pi-enh-archived-tag-text">${escapeHtml(shortCwd)}</span></span>` : ""}
                    ${shortDateStr ? `<span class="pi-enh-archived-meta-tag pi-enh-archived-meta-date" title="归档时间: ${escapeHtml(fullDateStr)}"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 14 14"></polyline></svg><span class="pi-enh-archived-tag-text">${escapeHtml(shortDateStr)}</span></span>` : ""}
                    <span class="pi-enh-archived-meta-tag pi-enh-archived-meta-id" title="完整会话 ID: ${escapeHtml(entry.id)}"><span class="pi-enh-archived-tag-text">ID: ${escapeHtml(entry.id.slice(0, 8))}…</span></span>
                  </div>
                  <div class="pi-enh-archived-actions">
                    <button type="button" class="pi-enh-btn-sm pi-enh-archived-restore-btn" data-action="restore-archived-session" data-session-id="${encodeURIComponent(entry.id)}" title="还原到侧边栏主列表">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg>
                      <span>还原</span>
                    </button>
                    <button type="button" class="pi-enh-btn-sm pi-enh-archived-delete-btn" data-action="delete-archived-session" data-session-id="${encodeURIComponent(entry.id)}" data-stage="init" title="彻底删除此会话">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>
                      <span>删除</span>
                    </button>
                  </div>
                </div>
              </div>`;
          }).join("")}
        </div>`;
    }

    const searchInput = panel.querySelector("[data-archived-search]");
    if (searchInput) {
      let isImeComposing = false;
      const applyFilterInPlace = () => {
        archivedPanelSearchQuery = searchInput.value || "";
        const q = archivedPanelSearchQuery.trim().toLowerCase();
        const nextFiltered = allEntries.filter((entry) => {
          if (!q) return true;
          const title = (knownSessionTitles.get(entry.id) || entry.name || "").toLowerCase();
          const id = (entry.id || "").toLowerCase();
          const cwd = (entry.cwd || "").toLowerCase();
          return title.includes(q) || id.includes(q) || cwd.includes(q);
        });
        currentFilteredEntries = nextFiltered;
        if (archivedListWrap) {
          archivedListWrap.innerHTML = renderArchivedListItemsHtml(nextFiltered, Boolean(q));
          if (typeof bindArchivedListHandlers === "function") bindArchivedListHandlers(archivedListWrap, nextFiltered);
          if (typeof bindArchivedRowActions === "function") bindArchivedRowActions(archivedListWrap);
        }
        const badge = panel.querySelector("[data-archived-count]");
        if (badge) badge.textContent = q ? `显示 ${nextFiltered.length} / ${allEntries.length} 个` : `共 ${allEntries.length} 个`;
        const selInfo = panel.querySelector("[data-archived-selection-info]");
        if (selInfo) selInfo.innerHTML = selectedArchivedIds.size > 0 ? `已勾选 <strong style="color: var(--text);">${selectedArchivedIds.size}</strong> 项` : `共 ${nextFiltered.length} 项`;
        const allCb = panel.querySelector('[data-action="toggle-select-all-archived"]');
        if (allCb) {
          const fsCount = nextFiltered.filter((e) => selectedArchivedIds.has(e.id)).length;
          allCb.checked = nextFiltered.length > 0 && fsCount === nextFiltered.length;
        }
      };
      searchInput.addEventListener("compositionstart", () => { isImeComposing = true; });
      searchInput.addEventListener("compositionend", () => {
        isImeComposing = false;
        applyFilterInPlace();
      });
      searchInput.addEventListener("input", () => {
        if (!isImeComposing) applyFilterInPlace();
      });
    }

    const checkPendingArchiveButton = panel.querySelector('[data-action="check-pending-archive"]');
    if (checkPendingArchiveButton) {
      checkPendingArchiveButton.addEventListener("click", async () => {
        checkPendingArchiveButton.disabled = true;
        archiveFenceCapabilities.delete(panel);
        try {
          const check = window.__PI_ENH_RETRY_PENDING_ARCHIVE_INTENTS__;
          if (typeof check !== "function") throw new Error("当前版本无法只读核对归档状态");
          const result = await check();
          showToast(result?.error || "只读核对完成；原本地意图仍保留", sessionArchiveIcon, 6500);
        } catch (error) {
          showToast(error?.message || "只读核对失败；原本地意图仍保留", sessionArchiveIcon, 6500);
        } finally {
          renderArchivedPanel(panel, nav);
        }
      });
    }
    const fenceControls = panel.querySelector("[data-archive-fence-controls]");
    if (fenceControls && archiveStore.available && !archiveStore.blocked && typeof window.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__ === "function") {
      let cache = archiveFenceCapabilities.get(panel);
      if (!cache || cache.generation !== archiveStore.generation) {
        cache = { generation: archiveStore.generation, entries: new Map() };
        archiveFenceCapabilities.set(panel, cache);
      }
      for (const operation of pendingArchiveOps) {
        if (operation.legacy || operation.action !== "archive" || operation.outcome !== "unknown" || !(operation.entry?.archivedAt > 0)) continue;
        const key = JSON.stringify([operation.sessionId, operation.operationId, operation.entry.archivedAt]);
        if (!cache.entries.has(key)) {
          cache.entries.set(key, "pending");
          const currentCache = cache;
          void window.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__(operation.sessionId, operation.entry.archivedAt).then((available) => {
            if (archiveFenceCapabilities.get(panel) !== currentCache) return;
            currentCache.entries.set(key, available === true ? "available" : "unavailable");
            const current = window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__?.();
            const item = current?.operations?.find((candidate) => candidate.sessionId === operation.sessionId && candidate.operationId === operation.operationId);
            if (available === true && panel.isConnected && panel.classList.contains("pi-enh-archived-panel") && panel.style.display !== "none"
              && current?.available && !current.blocked && current.generation === currentCache.generation
              && item && !item.legacy && item.action === "archive" && item.outcome === "unknown" && item.entry?.archivedAt === operation.entry.archivedAt) {
              renderArchivedPanel(panel, nav);
            }
          }).catch(() => {
            if (archiveFenceCapabilities.get(panel) === currentCache) currentCache.entries.set(key, "unavailable");
          });
        }
        if (cache.entries.get(key) === "available") {
          const button = document.createElement("button");
          button.type = "button"; button.className = "pi-enh-btn-sm";
          button.dataset.action = "fence-pending-archive";
          button.textContent = `解除「${String(operation.entry?.name || operation.sessionId).slice(0, 48)}」的待确认归档`;
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              const result = await window.__PI_ENH_FENCE_PENDING_ARCHIVE_INTENT__?.(operation.sessionId, operation.operationId);
              if (!result?.ok) throw new Error(result?.error || "无法解除归档意图");
              showToast("已解除本条意图；服务端当前未归档", sessionArchiveIcon, 6500);
            } catch (error) {
              showToast(error?.message || "归档意图仍保留", sessionArchiveIcon, 6500);
            } finally {
              renderArchivedPanel(panel, nav);
            }
          });
          fenceControls.appendChild(button);
        }
      }
    } else {
      archiveFenceCapabilities.delete(panel);
    }
    panel.querySelector('[data-action="check-archive-snapshots"]')?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await window.__PI_ENH_SYNC_MANIFEST_ARCHIVED__?.(true);
      } catch (error) {
        showToast(error?.message || "快照比较失败；本地状态仍保留", sessionArchiveIcon, 6500);
      } finally {
        renderArchivedPanel(panel, nav);
      }
    });
    panel.querySelector('[data-action="refresh-archive-store"]')?.addEventListener("click", async () => {
      try {
        const refreshed = await window.__PI_ENH_REFRESH_ARCHIVE_STATE__?.();
        if (!refreshed) throw new Error("仍无法读取归档状态；操作继续禁用");
      } catch (error) {
        showToast(error?.message || "归档状态读取失败", sessionArchiveIcon, 6500);
      } finally {
        renderArchivedPanel(panel, nav);
      }
    });

    function bindArchivedListHandlers(scopeEl, activeFiltered) {
    // 勾选与 Shift 连续多选事件监听
    const checkboxes = scopeEl.querySelectorAll('[data-action="toggle-select-archived"]');
    for (const cb of checkboxes) {
      cb.addEventListener("click", (e) => {
        e.stopPropagation();
        const currIndex = Number(cb.getAttribute("data-index"));
        const isShift = Boolean(e.shiftKey);
        const isChecked = cb.checked;
        const sid = decodeURIComponent(cb.getAttribute("data-session-id") || "");

        if (isShift && lastCheckedArchivedIndex !== null && lastCheckedArchivedIndex !== currIndex) {
          const start = Math.min(lastCheckedArchivedIndex, currIndex);
          const end = Math.max(lastCheckedArchivedIndex, currIndex);
          for (let i = start; i <= end; i++) {
            const item = activeFiltered[i];
            if (item && item.id) {
              if (isChecked) {
                selectedArchivedIds.add(item.id);
              } else {
                selectedArchivedIds.delete(item.id);
              }
            }
          }
        } else {
          if (isChecked) {
            if (sid) selectedArchivedIds.add(sid);
          } else {
            if (sid) selectedArchivedIds.delete(sid);
          }
        }
        lastCheckedArchivedIndex = currIndex;
        renderArchivedPanel(panel, nav);
      });
    }
    }
    bindArchivedListHandlers(archivedListWrap || panel, currentFilteredEntries);

    // 全选/全不选切换
    const selectAllCb = panel.querySelector('[data-action="toggle-select-all-archived"]');
    if (selectAllCb) {
      selectAllCb.addEventListener("change", () => {
        const checked = selectAllCb.checked;
        for (const entry of currentFilteredEntries) {
          if (checked) {
            selectedArchivedIds.add(entry.id);
          } else {
            selectedArchivedIds.delete(entry.id);
          }
        }
        lastCheckedArchivedIndex = null;
        renderArchivedPanel(panel, nav);
      });
    }

    // 批量还原：仅在服务端条件操作并回读确认后提示成功。
    const batchRestoreBtn = panel.querySelector('[data-action="batch-restore-selected"]');
    if (batchRestoreBtn) {
      batchRestoreBtn.addEventListener("click", async () => {
        const idsToRestore = [...selectedArchivedIds].filter((id) => allEntryIds.has(id));
        if (!idsToRestore.length) return;
        batchRestoreBtn.disabled = true;
        try {
          const result = await restoreArchivedSessions(idsToRestore);
          if (result?.ok) {
            idsToRestore.forEach((id) => selectedArchivedIds.delete(id));
            lastCheckedArchivedIndex = null;
            showToast("已确认批量还原 " + result.count + " 个会话", sessionArchiveIcon);
          } else {
            showToast(result?.error || "批量还原未确认；本地意图已保留", sessionArchiveIcon, 6500);
          }
        } catch (error) {
          showToast(error?.message || "批量还原结果待确认；本地意图已保留", sessionArchiveIcon, 6500);
        } finally {
          requestSessionListRefresh(false, true);
          if (typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") {
            try { window.__PI_ENH_RERENDER_SESSIONS__(); } catch (e) {}
          }
          renderArchivedPanel(panel, nav);
        }
      });
    }

    // 批量删除（两阶段确认）
    const batchDeleteBtn = panel.querySelector('[data-action="batch-delete-selected"]');
    if (batchDeleteBtn) {
      batchDeleteBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const stage = batchDeleteBtn.getAttribute("data-stage") || "init";
        if (stage !== "confirm") {
          batchDeleteBtn.setAttribute("data-stage", "confirm");
          batchDeleteBtn.classList.add("pi-enh-archived-delete-confirming");
          batchDeleteBtn.innerHTML = `
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="20 6 9 17 4 12"></polyline></svg>
            <span>确认彻底删除 (${selectedArchivedIds.size}) 项？</span>
          `;
          if (batchDeleteBtn._confirmTimer) clearTimeout(batchDeleteBtn._confirmTimer);
          batchDeleteBtn._confirmTimer = setTimeout(() => {
            batchDeleteBtn.setAttribute("data-stage", "init");
            batchDeleteBtn.classList.remove("pi-enh-archived-delete-confirming");
            renderArchivedPanel(panel, nav);
          }, 5000);
          return;
        }

        if (batchDeleteBtn._confirmTimer) clearTimeout(batchDeleteBtn._confirmTimer);
        const targetIds = [...selectedArchivedIds];
        executeBatchDeleteArchived(targetIds, panel, nav, batchDeleteBtn);
      });
    }

    // 取消选择
    const clearSelectionBtn = panel.querySelector('[data-action="clear-archived-selection"]');
    if (clearSelectionBtn) {
      clearSelectionBtn.addEventListener("click", () => {
        selectedArchivedIds.clear();
        lastCheckedArchivedIndex = null;
        renderArchivedPanel(panel, nav);
      });
    }

    // 展开/收起按日期清理面板
    const toggleDateCleanBtn = panel.querySelector('[data-action="toggle-date-clean-panel"]');
    if (toggleDateCleanBtn) {
      toggleDateCleanBtn.addEventListener("click", () => {
        isDateCleanPanelOpen = !isDateCleanPanelOpen;
        renderArchivedPanel(panel, nav);
      });
    }

    // 日期选择框输入
    const dateInput = panel.querySelector("[data-archived-date-input]");
    if (dateInput) {
      dateInput.addEventListener("change", () => {
        archivedDateCutoffValue = dateInput.value || getDefaultArchivedDateCutoff();
        renderArchivedPanel(panel, nav);
      });
    }

    // 快捷天数预设
    const presetBtns = panel.querySelectorAll('[data-action="quick-date-preset"]');
    for (const pb of presetBtns) {
      pb.addEventListener("click", () => {
        const days = Number(pb.getAttribute("data-days")) || 30;
        const d = new Date(Date.now() - days * 86400000);
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, "0");
        const dd = String(d.getDate()).padStart(2, "0");
        archivedDateCutoffValue = `${yyyy}-${mm}-${dd}`;
        renderArchivedPanel(panel, nav);
      });
    }

    // 勾选指定日期前的会话
    const selectBeforeDateBtn = panel.querySelector('[data-action="select-before-date"]');
    if (selectBeforeDateBtn) {
      selectBeforeDateBtn.addEventListener("click", () => {
        const ids = getSessionIdsBeforeDate(effectiveDateValue, allEntries);
        for (const id of ids) {
          selectedArchivedIds.add(id);
        }
        renderArchivedPanel(panel, nav);
        showToast(`已勾选 ${ids.length} 个早于 ${effectiveDateValue} 的会话`, sessionArchiveIcon);
      });
    }

    // 一键删除指定日期前的所有会话（两阶段确认）
    const deleteBeforeDateBtn = panel.querySelector('[data-action="delete-before-date"]');
    if (deleteBeforeDateBtn) {
      deleteBeforeDateBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const stage = deleteBeforeDateBtn.getAttribute("data-stage") || "init";
        const ids = getSessionIdsBeforeDate(effectiveDateValue, allEntries);
        if (ids.length === 0) return;

        if (stage !== "confirm") {
          deleteBeforeDateBtn.setAttribute("data-stage", "confirm");
          deleteBeforeDateBtn.classList.add("pi-enh-archived-delete-confirming");
          deleteBeforeDateBtn.innerHTML = `
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="20 6 9 17 4 12"></polyline></svg>
            <span>确认彻底删除这 ${ids.length} 个会话？</span>
          `;
          if (deleteBeforeDateBtn._confirmTimer) clearTimeout(deleteBeforeDateBtn._confirmTimer);
          deleteBeforeDateBtn._confirmTimer = setTimeout(() => {
            deleteBeforeDateBtn.setAttribute("data-stage", "init");
            deleteBeforeDateBtn.classList.remove("pi-enh-archived-delete-confirming");
            renderArchivedPanel(panel, nav);
          }, 5000);
          return;
        }

        if (deleteBeforeDateBtn._confirmTimer) clearTimeout(deleteBeforeDateBtn._confirmTimer);
        executeBatchDeleteArchived(ids, panel, nav, deleteBeforeDateBtn);
      });
    }

    function bindArchivedRowActions(scopeEl) {
    for (const btn of scopeEl.querySelectorAll('[data-action="restore-archived-session"]')) {
      btn.addEventListener("click", async () => {
        let sessionId = "";
        try { sessionId = decodeURIComponent(btn.getAttribute("data-session-id") || ""); } catch (e) {}
        if (!sessionId) return;
        btn.disabled = true;
        try {
          const result = await restoreArchivedSession(sessionId);
          if (result?.ok) showToast("已确认还原会话", sessionArchiveIcon);
          else showToast(result?.error || "还原未确认；本地操作意图已保留", sessionArchiveIcon, 6500);
        } catch (error) {
          showToast(error?.message || "还原结果待确认；本地操作意图已保留", sessionArchiveIcon, 6500);
        } finally {
          requestSessionListRefresh(false, true);
          if (typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") {
            try { window.__PI_ENH_RERENDER_SESSIONS__(); } catch (e) {}
          }
          renderArchivedPanel(panel, nav);
        }
      });
    }

    function resetDeleteBtn(targetBtn) {
      if (!targetBtn) return;
      if (targetBtn._confirmTimer) {
        clearTimeout(targetBtn._confirmTimer);
        targetBtn._confirmTimer = null;
      }
      targetBtn.setAttribute("data-stage", "init");
      targetBtn.classList.remove("pi-enh-archived-delete-confirming");
      targetBtn.title = "彻底删除此会话";
      targetBtn.innerHTML = `
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>
        <span>删除</span>
      `;
    }

    const deleteButtons = scopeEl.querySelectorAll('[data-action="delete-archived-session"]');
    for (const btn of deleteButtons) {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const stage = btn.getAttribute("data-stage") || "init";
        if (stage !== "confirm") {
          for (const otherBtn of deleteButtons) {
            if (otherBtn !== btn && otherBtn.getAttribute("data-stage") === "confirm") {
              resetDeleteBtn(otherBtn);
            }
          }
          btn.setAttribute("data-stage", "confirm");
          btn.classList.add("pi-enh-archived-delete-confirming");
          btn.title = "再次点击彻底删除此会话";
          btn.innerHTML = `
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
            <span>确认</span>
          `;
          if (btn._confirmTimer) clearTimeout(btn._confirmTimer);
          btn._confirmTimer = setTimeout(() => {
            resetDeleteBtn(btn);
          }, 4000);
          return;
        }

        if (btn._confirmTimer) {
          clearTimeout(btn._confirmTimer);
          btn._confirmTimer = null;
        }
        btn.disabled = true;
        btn.innerHTML = `<span style="font-size: 11.5px;">正在删除...</span>`;

        let sessionId = "";
        try { sessionId = decodeURIComponent(btn.getAttribute("data-session-id") || ""); } catch (err) {}
        if (!sessionId) return;

        const readArchiveState = window.__PI_ENH_READ_ARCHIVE_STATE__;
        if (typeof readArchiveState !== "function") {
          btn.disabled = false;
          showToast("归档状态存储不可用，已停止删除", sessionDeleteIcon, 6500);
          return;
        }
        const archiveState = await readArchiveState();
        if (archiveState.invalid || archiveState.legacy?.blocked || archiveState.operations?.length) {
          btn.disabled = false;
          showToast("归档状态待核对，已停止删除；本地意图仍保留", sessionDeleteIcon, 6500);
          return;
        }
        const nextEntries = archiveState.snapshot.entries.filter((entry) => entry.id !== sessionId);
        const saved = await writeStoredArchivedEntries(nextEntries, archiveState.generation);
        if (!saved) {
          btn.disabled = false;
          showToast("归档状态已并发更新，已停止删除；原意图仍保留", sessionDeleteIcon, 6500);
          return;
        }
        if (Array.isArray(window.__PI_ENH_ARCHIVED_MANIFEST__)) {
          window.__PI_ENH_ARCHIVED_MANIFEST__ = window.__PI_ENH_ARCHIVED_MANIFEST__.filter((entry) => (typeof entry === "string" ? entry !== sessionId : entry?.id !== sessionId));
        }
        selectedArchivedIds.delete(sessionId);
        renderArchivedPanel(panel, nav);
        const persisted = await persistArchivedSessionsToServer(nextEntries, undefined, true);
        if (!persisted) showToast("归档列表尚未核对服务器状态；本地状态已保存", sessionDeleteIcon, 6500);

        try {
          await deleteArchivedSession(sessionId);
          showToast("已删除归档会话", sessionDeleteIcon);
        } catch (err) {
          showToast("归档元数据已更新，但底层会话删除失败：" + escapeHtml(err?.message || String(err)), sessionDeleteIcon, 7000);
        } finally {
          requestSessionListRefresh(false, true);
          btn.disabled = false;
        }
      });
    }

    panel.addEventListener("click", (e) => {
      if (!e.target.closest || !e.target.closest('[data-action="delete-archived-session"]')) {
        for (const b of panel.querySelectorAll('[data-action="delete-archived-session"]')) {
          if (b.getAttribute("data-stage") === "confirm") {
            resetDeleteBtn(b);
          }
        }
      }
    });

    panel.querySelector('[data-action="restore-all-archived"]')?.addEventListener("click", async (event) => {
      const all = readStoredArchivedEntries();
      if (all.length === 0) return;
      const allIds = all.map((item) => item.id).filter(Boolean);
      const button = event.currentTarget;
      if (button) button.disabled = true;
      try {
        const result = await restoreArchivedSessions(allIds);
        if (result?.ok) {
          selectedArchivedIds.clear();
          lastCheckedArchivedIndex = null;
          showToast("已确认还原 " + result.count + " 个会话", sessionArchiveIcon);
        } else {
          showToast(result?.error || "批量还原未确认；本地意图已保留", sessionArchiveIcon, 6500);
        }
      } catch (error) {
        showToast(error?.message || "批量还原结果待确认；本地操作意图已保留", sessionArchiveIcon, 6500);
      } finally {
        requestSessionListRefresh(false, true);
        if (typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") {
          try { window.__PI_ENH_RERENDER_SESSIONS__(); } catch (e) {}
        }
        renderArchivedPanel(panel, nav);
      }
    });

    for (const titleEl of scopeEl.querySelectorAll(".pi-enh-archived-title")) {
      titleEl.addEventListener("click", (e) => {
        e.stopPropagation();
        titleEl.classList.toggle("is-expanded");
      });
    }
    }
    bindArchivedRowActions(archivedListWrap || panel);
  }

  if (!window.__PI_ENH_ARCHIVE_STATE_PANEL_LISTENER__) {
    window.__PI_ENH_ARCHIVE_STATE_PANEL_LISTENER__ = true;
    window.addEventListener("pi-enh:archive-state-changed", () => {
      const panel = document.querySelector(".pi-enh-archived-panel");
      const nav = document.querySelector(".settings-section-tabs");
      if (panel && panel.style.display !== "none") renderArchivedPanel(panel, nav);
    });
  }

  window.__PI_ENH_SET_ARCHIVED_SEARCH__ = function (q) {
    archivedPanelSearchQuery = String(q || "");
    const panel = document.querySelector(".pi-enh-archived-panel");
    const nav = document.querySelector(".settings-section-tabs");
    if (panel) renderArchivedPanel(panel, nav);
  };
  window.__PI_ENH_GET_SELECTED_ARCHIVED_IDS__ = () => [...selectedArchivedIds];
  window.__PI_ENH_CLEAR_ARCHIVED_SELECTION__ = () => {
    selectedArchivedIds.clear();
    lastCheckedArchivedIndex = null;
    const panel = document.querySelector(".pi-enh-archived-panel");
    const nav = document.querySelector(".settings-section-tabs");
    if (panel) renderArchivedPanel(panel, nav);
  };
  window.__PI_ENH_SELECT_ARCHIVED_BEFORE_DATE__ = (dateStr) => {
    const allEntries = readStoredArchivedEntries();
    const ids = getSessionIdsBeforeDate(dateStr, allEntries);
    for (const id of ids) selectedArchivedIds.add(id);
    const panel = document.querySelector(".pi-enh-archived-panel");
    const nav = document.querySelector(".settings-section-tabs");
    if (panel) renderArchivedPanel(panel, nav);
    return ids;
  };
  window.__PI_ENH_SET_ARCHIVED_DATE_CUTOFF__ = (dateStr) => {
    archivedDateCutoffValue = String(dateStr || "");
    const panel = document.querySelector(".pi-enh-archived-panel");
    const nav = document.querySelector(".settings-section-tabs");
    if (panel) renderArchivedPanel(panel, nav);
  };
  window.__PI_ENH_TOGGLE_DATE_CLEAN_PANEL__ = (force) => {
    isDateCleanPanelOpen = force !== undefined ? Boolean(force) : !isDateCleanPanelOpen;
    const panel = document.querySelector(".pi-enh-archived-panel");
    const nav = document.querySelector(".settings-section-tabs");
    if (panel) renderArchivedPanel(panel, nav);
  };
  window.__PI_ENH_EXECUTE_BATCH_DELETE_ARCHIVED__ = executeBatchDeleteArchived;

  const enhancementPanelFilter = { query: "", category: "all" };

  function quickActionsSyncLabel() {
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.quickActionsSyncLabel === "function") {
      return bridge.quickActionsSyncLabel(quickActionsSyncStatus);
    }
    return quickActionsSyncStatus === "dirty" ? "本地有修改，尚未同步" : quickActionsSyncStatus === "error" ? "同步失败，AI 继续使用上一版" : (quickActionsSyncStatus === "syncing" || quickActionsSyncStatus === "loading") ? "正在同步" : "已同步到 AI";
  }
  async function fetchSubagentJson(url, options = {}) {
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.fetchSubagentJson === "function") {
      return bridge.fetchSubagentJson(url, options);
    }
    const { timeoutMs = 20000, ...rest } = options || {};
    const signal = rest.signal || (Number(timeoutMs) > 0 && typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(Number(timeoutMs)) : undefined);
    const res = await fetch(url, { ...rest, cache: "no-store", ...(signal ? { signal } : {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.error) throw new Error(typeof data?.error === "string" ? data.error : `HTTP ${res.status}`);
    return data && typeof data === "object" ? data : {};
  }
  function escapeQuickActionHtml(value) {
    return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function getQuickActionsEditorDeps() {
    return {
      actions: quickActionsDraftConfig.actions,
      syncStatus: quickActionsSyncStatus,
      maxItems: QUICK_ACTIONS_MAX_ITEMS,
      isModuleEnabled,
      isPluginEnabled,
    };
  }
  function getPanelHelpersBridge() {
    return typeof window !== "undefined" ? window.__PI_ENH_PANEL_HELPERS__ : null;
  }
  function renderQuickActionsEditor(disabled) {
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.renderQuickActionsEditor === "function") {
      return bridge.renderQuickActionsEditor(disabled, getQuickActionsEditorDeps());
    }
    return `<details class="pi-enh-quick-config-editor" data-quick-actions-editor ${disabled ? "data-disabled=true" : ""}><summary>管理快捷回复 · 正在加载…</summary></details>`;
  }
  function refreshQuickActionsEditorDom(root = document) {
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.refreshQuickActionsEditorDom === "function") {
      bridge.refreshQuickActionsEditorDom(root, getQuickActionsEditorDeps());
      return;
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pi-enh-panel-helpers-ready", () => {
        getPanelHelpersBridge()?.refreshQuickActionsEditorDom?.(root, getQuickActionsEditorDeps());
      }, { once: true });
    }
  }

  function updateQuickActionDraft(index, field, value) {
    const actions = quickActionsDraftConfig.actions.map(cloneQuickAction);
    if (!Number.isInteger(index) || index < 0 || index >= actions.length) return false;
    if (field === "enabled") actions[index].enabled = Boolean(value);
    else if (field === "priority") actions[index].priority = Number.parseInt(value, 10);
    else if (["label", "message", "condition", "mode"].includes(field)) actions[index][field] = String(value);
    else return false;
    const normalized = normalizeQuickActionsConfig({ ...quickActionsDraftConfig, actions });
    if (!normalized) return false;
    quickActionsDraftConfig = normalized;
    quickActionsDraftGeneration += 1;
    quickActionsSyncStatus = "dirty";
    persistQuickActionsDraft();
    return true;
  }

  function createCustomQuickAction(source = null) {
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    return {
      id: `custom-${suffix}`,
      label: source ? `${source.label}副本`.slice(0, 24) : "新快捷回复",
      message: source?.message || "新快捷回复",
      condition: source?.condition || "请描述此快捷回复应在什么语义场景下显示。",
      mode: source?.mode || "fill",
      priority: source?.priority || 10,
      enabled: true,
    };
  }

  function mutateQuickActions(command, index = -1) {
    let actions = quickActionsDraftConfig.actions.map(cloneQuickAction);
    if (command === "add" && actions.length < QUICK_ACTIONS_MAX_ITEMS) actions.push(createCustomQuickAction());
    else if (command === "duplicate" && actions[index] && actions.length < QUICK_ACTIONS_MAX_ITEMS) actions.splice(index + 1, 0, createCustomQuickAction(actions[index]));
    else if (command === "delete" && actions[index]) actions.splice(index, 1);
    else if (command === "up" && index > 0) [actions[index - 1], actions[index]] = [actions[index], actions[index - 1]];
    else if (command === "down" && index >= 0 && index < actions.length - 1) [actions[index], actions[index + 1]] = [actions[index + 1], actions[index]];
    else if (command === "reset") actions = DEFAULT_QUICK_ACTIONS_CONFIG.actions.map(cloneQuickAction);
    else return false;
    if (["up", "down"].includes(command)) {
      actions.forEach((action, position) => { action.priority = (actions.length - position) * 10; });
    }
    const normalized = normalizeQuickActionsConfig({ ...quickActionsDraftConfig, actions });
    if (!normalized) return false;
    quickActionsDraftConfig = normalized;
    quickActionsDraftGeneration += 1;
    quickActionsSyncStatus = "dirty";
    persistQuickActionsDraft();
    return true;
  }

  function bindQuickActionsEditor(panel) {
    panel.addEventListener("input", (event) => {
      const field = event.target?.getAttribute?.("data-quick-action-field");
      if (!field || field === "enabled" || field === "mode") return;
      const index = Number.parseInt(event.target.getAttribute("data-quick-action-index"), 10);
      updateQuickActionDraft(index, field, event.target.value);
      const state = panel.querySelector("[data-quick-actions-sync-state]");
      if (state) state.textContent = quickActionsSyncLabel();
    });
    panel.addEventListener("change", (event) => {
      const field = event.target?.getAttribute?.("data-quick-action-field");
      if (!field) return;
      const index = Number.parseInt(event.target.getAttribute("data-quick-action-index"), 10);
      const value = field === "enabled" ? Boolean(event.target.checked) : event.target.value;
      if (updateQuickActionDraft(index, field, value)) refreshQuickActionsEditorDom(panel);
    });
    panel.addEventListener("click", (event) => {
      const button = event.target?.closest?.("[data-quick-action-command]");
      const command = button?.getAttribute?.("data-quick-action-command");
      if (!command || button.disabled) return;
      const index = Number.parseInt(button.getAttribute("data-quick-action-index"), 10);
      if (command === "save") {
        void saveQuickActionsConfig(quickActionsDraftConfig);
      } else if (mutateQuickActions(command, index)) {
        refreshQuickActionsEditorDom(panel);
        if (command === "reset") void saveQuickActionsConfig(quickActionsDraftConfig);
      }
    });
  }

  function renderFeatureToggle(plugin, disabled) {
    const enabled = isPluginSelected(plugin.id);
    return `
      <div class="pi-enh-module-feature" data-plugin-row="${plugin.id}">
        <div class="pi-enh-module-feature-copy">
          <span class="pi-enh-module-feature-name">${plugin.name}</span>
          <span class="pi-enh-module-feature-desc">${plugin.desc}</span>
          ${plugin.id === "session-attention-sound" ? `<button type="button" class="pi-enh-btn-sm" data-attention-sound-preview ${disabled ? "disabled" : ""}>试听审批提示音</button>` : ""}
        </div>
        <button type="button" role="switch" aria-checked="${enabled ? "true" : "false"}" aria-label="${plugin.name}" title="${enabled ? "点击禁用" : "点击启用"}" class="config-switch" data-plugin-toggle="${plugin.id}" ${disabled ? "disabled" : ""}>
          <span class="config-switch-knob" aria-hidden="true"></span>
        </button>
      </div>`;
  }

  const SUBAGENT_DISPATCH_CLIENT_ID = "subagent-dispatch-control";
  const SUBAGENT_DISPATCH_PREF_KEY = "pi-enh-plugin-subagent-dispatch-enabled";
  const SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY = "pi-enh-plugin-subagent-dispatch-origin-session";
  const SUBAGENT_DISPATCH_RESUME_TOKEN_KEY = "pi-enh-plugin-subagent-dispatch-resume-token";
  const SUBAGENT_DISPATCH_MODULE_ID = "subagent-dispatch";

  let subagentDispatchCommitPromise = Promise.resolve();
  let subagentDispatchGeneration = 0;

  function getSubagentDispatchOriginSessionId() {
    try {
      let raw = "";
      if (typeof getCurrentSessionId === "function") {
        raw = getCurrentSessionId() || "";
      }
      if (!raw && typeof window !== "undefined" && window.location) {
        raw = new URLSearchParams(window.location.search).get("session") || "";
      }
      const match = String(raw).trim().match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      return match ? match[0] : "";
    } catch (e) {
      return "";
    }
  }

  async function syncSubagentDispatchRemoteState() {
    const currentGen = ++subagentDispatchGeneration;
    try {
      const isNative = window.__PI_ENH_NATIVE_STATE_API__ === true;
        const url = isNative
          ? `${getDurableStateBaseUrl()}/enhancement-state`
          : `${getDurableStateBaseUrl()}/enhancement-state?instance=${getDurableStateInstanceParam()}`;
      const data = await fetchSubagentJson(url, { timeoutMs: 20000 });
      if (currentGen !== subagentDispatchGeneration) return false;
      const clients = data?.state?.enhancementSettingsByClient;
      if (!data || data.ok !== true || !Number.isInteger(data.revision) || data.revision < 0 || !clients || typeof clients !== "object" || Array.isArray(clients)) {
        return false;
      }
      const remoteSettings = clients[SUBAGENT_DISPATCH_CLIENT_ID];
      let remoteEnabled = true;
      if (remoteSettings !== undefined) {
        if (!remoteSettings || typeof remoteSettings !== "object" || Array.isArray(remoteSettings)) return false;
        if (SUBAGENT_DISPATCH_PREF_KEY in remoteSettings) {
          const rawVal = remoteSettings[SUBAGENT_DISPATCH_PREF_KEY];
          if (rawVal !== "true" && rawVal !== "false") return false;
          remoteEnabled = rawVal === "true";
        }
      } else {
        // 合法 schema 且缺 flag：mirror 默认 true，解决 localfalse/servertrue 矛盾
        remoteEnabled = true;
      }
      if (currentGen !== subagentDispatchGeneration) return false;
      if (isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID) !== remoteEnabled) {
        setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, remoteEnabled);
      }
      return true;
    } catch (e) {
      // 离线或异常保留本地，明确返回 false
      return false;
    }
  }

  async function commitSubagentDispatchRemoteState(enabled) {
    const isCurrentlyEnabled = isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
    const opId = generateDecorationOpUuid();
    const timestamp = Date.now();
    const isNative = window.__PI_ENH_NATIVE_STATE_API__ === true;
        const url = isNative
          ? `${getDurableStateBaseUrl()}/enhancement-state/operations`
          : `${getDurableStateBaseUrl()}/enhancement-state/operations?instance=${getDurableStateInstanceParam()}`;
    const originSession = getSubagentDispatchOriginSessionId();

    const values = {
      [SUBAGENT_DISPATCH_PREF_KEY]: String(enabled),
      [SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY]: originSession,
    };

    // 协议规范：enabled && 当前权威/已确认本地module为false才设本次opId，关闭时空串，已 true 普通提交不得制造 token 重放
    const shouldSendResumeToken = !enabled || (enabled && !isCurrentlyEnabled);
    if (shouldSendResumeToken) {
      values[SUBAGENT_DISPATCH_RESUME_TOKEN_KEY] = !enabled ? "" : opId;
    }

    const payload = {
      operations: [
        {
          opId,
          type: "preferences_snapshot",
          timestamp,
          clientId: SUBAGENT_DISPATCH_CLIENT_ID,
          values,
        },
      ],
    };

    const result = await fetchSubagentJson(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      timeoutMs: 20000,
    });

    if (!result || result.ok !== true) {
      throw new Error(result?.error || "服务端写入状态失败");
    }

    const revision = Number(result?.revision);
    const ackOps = Array.isArray(result?.acknowledgedOpIds) ? result.acknowledgedOpIds : [];
    const clientPrefs = result?.state?.enhancementSettingsByClient?.[SUBAGENT_DISPATCH_CLIENT_ID];

    if (
      !Number.isInteger(revision) ||
      revision <= 0 ||
      !ackOps.includes(opId) ||
      !clientPrefs ||
      typeof clientPrefs !== "object" ||
      Array.isArray(clientPrefs)
    ) {
      throw new Error("服务端未确认写入或落盘状态不完整");
    }

    // 严谨 ACK：验证同一次 preferences_snapshot 中发送的各字段精确值及 opId/revision 后才本地镜像；
    // 缺 token 的普通提交保留服务端旧 token
    for (const [key, expectedVal] of Object.entries(values)) {
      if (clientPrefs[key] !== expectedVal) {
        throw new Error("服务端未确认写入或落盘状态不完整");
      }
    }

    subagentDispatchGeneration++;
    setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, enabled);
    return true;
  }

  function enqueueSubagentDispatchCommit(enabled) {
    const task = () => commitSubagentDispatchRemoteState(enabled);
    subagentDispatchCommitPromise = subagentDispatchCommitPromise.then(task, task);
    return subagentDispatchCommitPromise;
  }

  if (typeof window !== "undefined") {
    window.__PI_ENH_SYNC_SUBAGENT_DISPATCH_REMOTE_STATE__ = syncSubagentDispatchRemoteState;
    window.__PI_ENH_COMMIT_SUBAGENT_DISPATCH_REMOTE_STATE__ = commitSubagentDispatchRemoteState;
    window.__PI_ENH_GET_DURABLE_STATE_BASE_URL__ = getDurableStateBaseUrl;
    window.__PI_ENH_GET_DURABLE_STATE_INSTANCE_PARAM__ = getDurableStateInstanceParam;
    window.__PI_ENH_SUBAGENT_DISPATCH_CLIENT_ID__ = SUBAGENT_DISPATCH_CLIENT_ID;
    window.__PI_ENH_SUBAGENT_DISPATCH_PREF_KEY__ = SUBAGENT_DISPATCH_PREF_KEY;
    window.__PI_ENH_SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY__ = SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY;
    window.__PI_ENH_SUBAGENT_DISPATCH_RESUME_TOKEN_KEY__ = SUBAGENT_DISPATCH_RESUME_TOKEN_KEY;
  }

  function getSubagentControlDeps() {
    return {
      getActiveSubagentCwd: () => {
        try {
          if (typeof getEffectiveComposerCwdSyncOrEmpty === "function") {
            const c = String(getEffectiveComposerCwdSyncOrEmpty() || "").trim();
            if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(c) && !c.includes("...")) return c;
          }
          const cwd = String(window.__PI_CURRENT_SESSION_DATA__?.info?.cwd || "").trim();
          if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(cwd) && !cwd.includes("...")) return cwd;
        } catch {}
        return "";
      },
      getCurrentSessionId: () => (typeof getCurrentSessionId === "function" ? getCurrentSessionId() : ""),
      isModuleEnabled,
      isPluginEnabled,
      showToast: typeof showToast === "function" ? showToast : undefined,
    };
  }
  function syncSubagentModelControlDisabled(control) {
    getPanelHelpersBridge()?.syncSubagentModelControlDisabled?.(control, getSubagentControlDeps());
  }
  function bindSubagentModelControls(panel) {
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.bindSubagentModelControls === "function") {
      bridge.bindSubagentModelControls(panel, getSubagentControlDeps());
      return;
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pi-enh-panel-helpers-ready", () => {
        getPanelHelpersBridge()?.bindSubagentModelControls?.(panel, getSubagentControlDeps());
      }, { once: true });
    }
  }

  function renderModuleSettingControl(setting, disabled) {
    if (setting.kind === "subagent-model") {
      const featureId = escapeQuickActionHtml(setting.featureId || "");
      const label = escapeQuickActionHtml(setting.label || "子 Agent 独立模型与思考深度");
      const description = escapeQuickActionHtml(setting.description || "为每个子 Agent 独立配置专属模型与思考深度；单次调用显式参数优先。");
      return `<div class="pi-enh-subagent-model-setting" data-subagent-model-control data-subagent-model-feature="${featureId}">
        <div class="pi-enh-subagent-model-header">
          <div class="pi-enh-subagent-model-copy">
            <span class="pi-enh-subagent-model-label">${label}</span>
            <span class="pi-enh-subagent-model-description">${description}</span>
            <span class="pi-enh-subagent-model-policy-hint" data-subagent-model-policy-hint>关闭仅禁止新派发；已运行任务继续。重新开启后，运行会话按需恢复委派，不重复任务。</span>
            <span class="pi-enh-subagent-model-cwd" data-subagent-model-cwd>当前 cwd：读取中…</span>
          </div>
          <button type="button" class="pi-enh-btn-sm" data-subagent-model-reload ${disabled ? "disabled" : ""}>重新读取</button>
        </div>
        <div class="pi-enh-subagent-matrix-body" data-subagent-matrix-body>
          <div class="pi-enh-subagent-message">正在读取状态…</div>
        </div>
        <span class="pi-enh-subagent-model-status" data-subagent-model-status role="status" aria-live="polite">正在读取模型设置…</span>
      </div>`;
    }
    if (setting.kind === "action") {
      return `<button type="button" class="pi-enh-btn-sm" data-plugin-action="${setting.action}" ${disabled ? "disabled" : ""}>${setting.label}</button>`;
    }
    const definition = getPluginSettingDefinition(setting.featureId, setting.key);
    if (!definition) return "";
    const value = getPluginSetting(setting.featureId, setting.key);
    const identity = `${setting.featureId}:${setting.key}`;
    const legacyDataAttribute = setting.featureId === "minimap-full-nav" && setting.key === "initialTurns" ? "data-minimap-initial-turns" : setting.featureId === "minimap-full-nav" && setting.key === "stepTurns" ? "data-minimap-step-turns" : setting.featureId === "session-pin-archive" && setting.key === "retentionDays" ? "data-archive-retention-select" : "";
    if (definition.type === "select") {
      const getOptionLabel = (option) => {
        if (setting.key === "autoRestoreOnPrompt") {
          return option === 1 ? "自动唤醒（恢复至列表并置顶）" : "保持归档（不自动恢复）";
        }
        if (setting.key === "deviceMode") {
          if (option === "desktop") return "强制电脑桌面（Enter 发送，Shift+Enter 换行）";
          if (option === "mobile") return "强制移动端（Enter 换行，点击发送）";
          return "智能自动识别（精准区分触屏电脑与手机）";
        }
        return option === 0 ? "永不自动删除" : `${option} 天后自动删除`;
      };
      return `<label class="pi-enh-plugin-number-setting"><span>${setting.label}</span><select ${legacyDataAttribute} data-plugin-setting="${identity}" aria-label="${setting.label}" ${disabled ? "disabled" : ""}>${definition.options.map((option) => `<option value="${option}" ${String(value) === String(option) ? "selected" : ""}>${getOptionLabel(option)}</option>`).join("")}</select></label>`;
    }
    if (definition.type === "range") {
      const isMobile = typeof isMobileEnvironment === "function" && isMobileEnvironment();
      const minVal = isMobile && setting.key === "maxSessions" ? 5 : definition.min;
      const maxVal = isMobile && setting.key === "maxSessions" ? 30 : definition.max;
      const currentVal = isMobile && setting.key === "maxSessions" ? getSessionMemoryCacheLimit() : value;
      const hintText = setting.key === "maxRows" ? "(默认4行，之前为8行，推荐2~8行)" : (isMobile && setting.key === "maxSessions" ? "(手机端默认15，推荐10~25)" : setting.key === "swipeDistance" ? "(默认30，推荐20~50)" : "(推荐 30~80)");
      return `<div class="pi-enh-plugin-range-setting" style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;"><span>${setting.label}</span><input type="range" data-plugin-setting-range="${identity}" min="${minVal}" max="${maxVal}" step="${definition.step || 1}" value="${currentVal}" ${disabled ? "disabled" : ""} style="width:110px;accent-color:var(--accent,#38bdf8);cursor:pointer;" aria-label="${setting.label}滑块"><input ${legacyDataAttribute} type="number" inputmode="numeric" data-plugin-setting="${identity}" aria-label="${setting.label}" min="${minVal}" max="${maxVal}" step="${definition.step || 1}" value="${currentVal}" ${disabled ? "disabled" : ""} style="width:48px;padding:2px 4px;border-radius:5px;background:var(--bg-hover,rgba(255,255,255,0.08));border:1px solid var(--border,#27272a);color:var(--text,#f4f4f5);font-size:11.5px;text-align:center;"><span>${setting.unit || ""}</span><span style="font-size:11px;opacity:0.65;color:var(--text-muted,#a1a1aa);">${hintText}</span></div>`;
    }
    return `<label class="pi-enh-plugin-number-setting"><span>${setting.label}</span><input ${legacyDataAttribute} type="number" inputmode="numeric" data-plugin-setting="${identity}" aria-label="${setting.label}" min="${definition.min}" max="${definition.max}" step="1" value="${value}" ${disabled ? "disabled" : ""}><span>${setting.unit || ""}</span></label>`;
  }

  function moduleStateLabel(state, enabled) {
    if (typeof enabled === "boolean") {
      if (!enabled) return `已关闭 0/${state.total}`;
      return `${state.selected === state.total ? "全部开启" : (state.selected === 0 ? "已启用" : "部分开启")} ${state.selected}/${state.total}`;
    }
    return state.state === "off" ? `已关闭 0/${state.total}` : `${state.state === "partial" ? "部分开启" : "全部开启"} ${state.active}/${state.total}`;
  }

  if (typeof window !== "undefined") {
    window.moduleStateLabel = moduleStateLabel;
  }

  function getKernelHealthSummary() {
    const kh = (typeof window !== "undefined" && window.__PI_ENH_KERNEL_HEALTH__) || null;
    const isolatedList = Array.isArray(kh?.isolatedErrors) ? kh.isolatedErrors : [];
    const syncErrCount = (typeof syncOperationErrors !== "undefined" && syncOperationErrors instanceof Map) ? syncOperationErrors.size : 0;
    const totalIsolated = isolatedList.length + syncErrCount;
    const isInline = typeof document !== "undefined" && !document.getElementById("pi-web-enhancements-script");
    const modeLabel = isInline ? "首帧 0ms 内联直出" : "热载沙箱运行中";
    const state = totalIsolated === 0 ? "healthy" : "isolated-warn";
    const text = totalIsolated === 0
      ? `微内核沙箱：0 异常 · ${modeLabel}`
      : `微内核沙箱：已隔离 ${totalIsolated} 项异常 · ${modeLabel}`;
    const bootTimeStr = kh?.bootedAt ? new Date(kh.bootedAt).toLocaleTimeString() : "即时";
    const editionStr = kh?.edition || "koxir-standalone-1.0.0";
    const detailLines = [
      `发行版内核：${editionStr} (v${ENHANCEMENT_SUITE_VERSION})`,
      `加载模式：${isInline ? "layout chunk 编译期静态内联 (0 网络请求 / 0ms 延迟)" : "动态热重载模式"}`,
      `首屏同步挂载：${kh?.initialSyncCompleted !== false ? "已完成 (initialDomSyncImmediate)" : "等待中"}`,
      `启动时间：${bootTimeStr}`,
      `已注册插件：${ENHANCEMENT_PLUGINS.length} 项 (${ENHANCEMENT_MODULES.length} 个模块)`,
      `异常隔离计数：${totalIsolated} 项`,
    ];
    if (isolatedList.length > 0) {
      detailLines.push(`隔离详情：${isolatedList.map((e) => `${e.step}: ${e.error}`).join("; ")}`);
    }
    return {
      state,
      text,
      title: detailLines.join(" | "),
      totalIsolated,
      isInline,
    };
  }

  const KERNEL_SHIELD_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><polyline points="9 12 11 14 15 10"></polyline></svg>';

  function renderKernelHealthBadgeHtml() {
    const summary = getKernelHealthSummary();
    return `<span class="pi-enh-kernel-health-badge" data-kernel-health-badge data-state="${summary.state}" title="${escapeQuickActionHtml(summary.title)}">${KERNEL_SHIELD_SVG}<span data-kernel-health-text>${escapeQuickActionHtml(summary.text)}</span></span>`;
  }

  function syncEnhancementPanelControls() {
    const panel = document.querySelector(".pi-enh-plugins-panel");
    if (!panel) return;
    for (const row of panel.querySelectorAll("[data-module-row]")) {
      const id = row.getAttribute("data-module-row");
      const state = getModuleState(id);
      if (!state) continue;
      const enabled = isModuleEnabled(id);
      const disabled = !enabled;
      row.setAttribute("data-enabled", String(enabled));
      const master = row.querySelector("[data-module-toggle]");
      const label = row.querySelector("[data-module-status]");

      if (id === SUBAGENT_DISPATCH_MODULE_ID) {
        if (master) {
          master.setAttribute("aria-checked", String(enabled));
          master.setAttribute("data-state", enabled ? "on" : "off");
          master.setAttribute("title", enabled ? "关闭整组，保留子功能选择" : (state.selected ? "恢复之前的子功能选择" : "开启默认子功能（不启用实验与授权功能）"));
        }
        if (label) {
          label.textContent = moduleStateLabel(state, enabled);
          label.setAttribute("data-state", enabled ? "on" : "off");
        }
      } else {
        // 其他七模块严格保留原有 mixed aria 与 partial 状态机
        if (master) {
          master.setAttribute("aria-checked", state.state === "partial" ? "mixed" : String(state.state === "on"));
          master.setAttribute("data-state", state.state);
          master.setAttribute("title", state.active ? "关闭整组，保留子功能选择" : (state.selected ? "恢复之前的子功能选择" : "开启默认子功能（不启用实验与授权功能）"));
        }
        if (label) {
          label.textContent = moduleStateLabel(state);
          label.setAttribute("data-state", state.state);
        }
      }
      const details = row.querySelector("[data-module-settings]");
      details?.setAttribute("data-module-disabled", String(disabled));
      for (const toggle of row.querySelectorAll("[data-plugin-toggle]")) {
        const selected = isPluginSelected(toggle.getAttribute("data-plugin-toggle"));
        toggle.setAttribute("aria-checked", String(selected));
        toggle.setAttribute("title", selected ? "点击禁用" : "点击启用");
        toggle.disabled = disabled;
      }
      for (const input of row.querySelectorAll("[data-plugin-setting]")) {
        const [featureId, key] = input.getAttribute("data-plugin-setting").split(":");
        input.disabled = disabled || !isPluginEnabled(featureId);
        if (document.activeElement !== input) input.value = String(getPluginSetting(featureId, key));
      }
      for (const range of row.querySelectorAll("[data-plugin-setting-range]")) {
        const [featureId, key] = range.getAttribute("data-plugin-setting-range").split(":");
        range.disabled = disabled || !isPluginEnabled(featureId);
        if (document.activeElement !== range) range.value = String(getPluginSetting(featureId, key));
      }
      for (const control of row.querySelectorAll("[data-subagent-model-control]")) {
        syncSubagentModelControlDisabled(control);
      }
      for (const action of row.querySelectorAll("[data-plugin-action], [data-attention-sound-preview]")) action.disabled = disabled;
    }
    refreshQuickActionsEditorDom(panel);
    const count = panel.querySelector("[data-enabled-count]");
    if (count) count.textContent = `${ENHANCEMENT_MODULES.filter(m => getModuleState(m.id).active > 0).length} / ${ENHANCEMENT_MODULES.length} 个模块已启用`;
    const khBadge = panel.querySelector("[data-kernel-health-badge]");
    if (khBadge) {
      const summary = getKernelHealthSummary();
      khBadge.setAttribute("data-state", summary.state);
      khBadge.setAttribute("title", summary.title);
      const khText = khBadge.querySelector("[data-kernel-health-text]");
      if (khText) khText.textContent = summary.text;
      else khBadge.innerHTML = `${KERNEL_SHIELD_SVG}<span data-kernel-health-text>${escapeQuickActionHtml(summary.text)}</span>`;
    }
  }

  async function resolveWindowsPiBridgeUrl() {
    const m = typeof window !== "undefined" ? window.__PI_ENH_NATIVE_MAINTENANCE__ : null;
    if (m && typeof m.resolveWindowsPiBridgeUrl === "function") {
      return m.resolveWindowsPiBridgeUrl();
    }
    throw new Error("Windows 本地桥接未运行（127.0.0.1:30149）");
  }
  function initCrossDeviceSyncController(card) {
    const deps = {
      suiteVersion: typeof ENHANCEMENT_SUITE_VERSION !== "undefined" ? ENHANCEMENT_SUITE_VERSION : "1.15.0",
      showToast: typeof showToast === "function" ? showToast : undefined,
      getReloadFn: () => (typeof window !== "undefined" && typeof window.__PI_ENH_RELOAD__ === "function" ? window.__PI_ENH_RELOAD__ : undefined),
    };
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.initCrossDeviceSyncController === "function") {
      bridge.initCrossDeviceSyncController(card, deps);
      return;
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pi-enh-panel-helpers-ready", () => {
        getPanelHelpersBridge()?.initCrossDeviceSyncController?.(card, deps);
      }, { once: true });
    }
  }

  function renderEnhancementModulesPanel(panel, nav) {
    const enabledCount = ENHANCEMENT_MODULES.filter((module) => getModuleState(module.id).active > 0).length;
    const categories = [...new Set(ENHANCEMENT_MODULES.map((module) => module.category))];
    panel.innerHTML = `
      <div class="settings-general-container pi-enh-plugins-shell">
        <section class="pi-enh-plugins-toolbar" aria-label="增强模块管理工具栏">
          <div class="pi-enh-plugins-heading-row">
            <div class="pi-enh-plugins-title-wrap">
              <h2 class="settings-general-title pi-enh-plugins-title">
                <span>网页增强模块</span>
                <span class="pi-enh-module-version">独立版 v${ENHANCEMENT_SUITE_VERSION}</span>
                <span class="pi-enh-plugins-enabled-count" data-enabled-count>${enabledCount} / ${ENHANCEMENT_MODULES.length} 个模块已启用</span>
              </h2>
            </div>
            <div class="pi-enh-plugins-actions" aria-label="批量操作">
              <button type="button" class="pi-enh-btn-sm pi-enh-btn-primary" data-action="hot-reload" title="无感重新加载最新前端补丁，无需刷新或重启后台">↻ 重新热载</button>
              <button type="button" class="pi-enh-btn-sm" data-action="force-hard-reload" title="穿透 HTTP 强缓存更新前端静态资源并强制刷新">⚡ 强制刷新</button>
              <button type="button" class="pi-enh-btn-sm" data-action="enable-all" title="恢复各模块，保留原有子功能选择">全部恢复</button>
              <button type="button" class="pi-enh-btn-sm" data-action="disable-all">全部关闭</button>
              <button type="button" class="pi-enh-btn-sm" data-action="reset-defaults">恢复默认</button>
            </div>
          </div>
          <p class="pi-enh-plugins-description">
            <span>总开关：开启 / 部分开启 / 关闭。关闭保留子项选择，再次开启恢复；参数即时生效。</span>
            ${renderKernelHealthBadgeHtml()}
          </p>
          <div class="pi-enh-plugins-filter-row" role="search">
            <label class="pi-enh-plugin-search-wrap">
              <svg class="pi-enh-plugin-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path></svg>
              <input class="pi-enh-plugin-search" type="search" data-plugin-search aria-label="搜索增强模块" placeholder="搜索模块或子功能…" autocomplete="off">
            </label>
            <div class="pi-enh-category-filters" role="group" aria-label="按类别筛选">
              <button type="button" class="pi-enh-category-btn" data-plugin-category="all" aria-pressed="${enhancementPanelFilter.category === "all" ? "true" : "false"}">全部</button>
              ${categories.map((category) => `<button type="button" class="pi-enh-category-btn" data-plugin-category="${category}" aria-pressed="${enhancementPanelFilter.category === category ? "true" : "false"}">${category}</button>`).join("")}
            </div>
            <span class="pi-enh-plugin-result-count" data-plugin-count aria-live="polite">共 ${ENHANCEMENT_MODULES.length} 个模块</span>
          </div>
        </section>

        <div class="pi-enh-quick-preferences-card">
          <div class="pi-enh-quick-prefs-header">
            <div class="pi-enh-quick-prefs-title-wrap">
              <span class="pi-enh-quick-prefs-title">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon pi-enh-quick-prefs-badge-icon" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>常用核心偏好设置
              </span>
            </div>
            <span class="pi-enh-quick-prefs-badge">即时调整 · 秒级生效</span>
          </div>

          <div class="pi-enh-quick-prefs-grid">
            <div class="pi-enh-quick-prefs-item">
              <span class="pi-enh-quick-prefs-item-title"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>输入框默认自适应行数</span>
              <div class="pi-enh-quick-prefs-control-row">
                <input type="range" class="pi-enh-quick-prefs-range" data-plugin-setting-range="codex-composer-layout:maxRows" min="2" max="16" step="1" value="${getPluginSetting("codex-composer-layout", "maxRows") || 4}" aria-label="输入框自适应最大行数滑块">
                <input type="number" inputmode="numeric" class="pi-enh-quick-prefs-number" data-plugin-setting="codex-composer-layout:maxRows" aria-label="输入框自适应最大行数" min="2" max="16" step="1" value="${getPluginSetting("codex-composer-layout", "maxRows") || 4}">
                <span class="pi-enh-quick-prefs-unit">行</span>
              </div>
              <span class="pi-enh-quick-prefs-desc">默认 4 行（之前为 8 行），超出此行数后自动出现内部滚动条。</span>
            </div>

            <div class="pi-enh-quick-prefs-item">
              <span class="pi-enh-quick-prefs-item-title"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>手机端滑动手势触发距离</span>
              <div class="pi-enh-quick-prefs-control-row">
                <input type="range" class="pi-enh-quick-prefs-range" data-plugin-setting-range="mobile-swipe-drawer:swipeDistance" min="10" max="120" step="5" value="${getPluginSetting("mobile-swipe-drawer", "swipeDistance") || 30}" aria-label="手机滑动手势灵敏度滑块">
                <input type="number" inputmode="numeric" class="pi-enh-quick-prefs-number" data-plugin-setting="mobile-swipe-drawer:swipeDistance" aria-label="手机滑动手势灵敏度" min="10" max="120" step="5" value="${getPluginSetting("mobile-swipe-drawer", "swipeDistance") || 30}">
                <span class="pi-enh-quick-prefs-unit">px</span>
              </div>
              <span class="pi-enh-quick-prefs-desc">独立排他手势，横滑达设定距离平滑关闭。</span>
            </div>
          </div>
        </div>

        <div class="pi-enh-sync-card" data-pi-enh-sync-card>
          <div class="pi-enh-sync-header">
            <div class="pi-enh-sync-title-wrap">
              <span class="pi-enh-sync-title"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>跨端自动同步 (群晖 30141 开发源 ➔ 30142 同事端 &amp; Windows &amp; Mac 本地)</span>
              <span class="pi-enh-sync-status-badge" data-sync-badge data-state="LOADING">正在检测各端对齐状态…</span>
            </div>
            <div class="pi-enh-sync-actions">
              <button type="button" class="pi-enh-btn-sm pi-enh-btn-primary" data-sync-action="sync" title="立即将 30141 最新增强插件同步并热生效至各目标端">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>立即同步至各端
              </button>
              <button type="button" class="pi-enh-btn-sm" data-sync-action="rollback" title="一键回滚目标端至最近一次历史快照">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path></svg>回滚快照
              </button>
              <button type="button" class="pi-enh-btn-sm" data-sync-action="refresh" title="重新获取 30141、30142、Windows 与 Mac 的版本及对齐状态">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M23 4v6h-6M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>刷新
              </button>
            </div>
          </div>
          <div class="pi-enh-sync-body" data-sync-body>
            <div class="pi-enh-sync-node pi-enh-sync-node-source" data-sync-node="source">
              <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="2" y="2" width="20" height="8" rx="2" ry="2"></rect><rect x="2" y="14" width="20" height="8" rx="2" ry="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line></svg>群晖 30141 (日常开发源)</span>
              <span class="pi-enh-sync-node-detail" data-sync-source-detail>检测中…</span>
            </div>
            <div class="pi-enh-sync-arrow" data-sync-arrow>➔</div>
            <div class="pi-enh-sync-targets-col">
              <div class="pi-enh-sync-node" data-sync-node="target-colleague">
                <label class="pi-enh-sync-target-check-wrap" title="开启/暂停 30142 同事端自动同步">
                  <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>群晖 30142 (同事使用端)</span>
                  <input type="checkbox" class="pi-enh-sync-checkbox" data-sync-target-toggle="colleague" aria-label="开启/暂停 30142 同事端自动同步" checked>
                </label>
                <span class="pi-enh-sync-node-detail" data-sync-target-detail>检测中…</span>
              </div>
              <div class="pi-enh-sync-node" data-sync-node="target-windows">
                <label class="pi-enh-sync-target-check-wrap" title="开启/暂停 Windows 本地端自动同步">
                  <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>Windows 本地端</span>
                  <input type="checkbox" class="pi-enh-sync-checkbox" data-sync-target-toggle="windows" aria-label="开启/暂停 Windows 本地端自动同步" checked>
                </label>
                <span class="pi-enh-sync-node-detail" data-sync-windows-detail>检测中…</span>
              </div>
              <div class="pi-enh-sync-node" data-sync-node="target-mac">
                <label class="pi-enh-sync-target-check-wrap" title="开启/暂停 MacBook 本地端自动同步">
                  <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>MacBook 本地端</span>
                  <input type="checkbox" class="pi-enh-sync-checkbox" data-sync-target-toggle="mac" aria-label="开启/暂停 MacBook 本地端自动同步" checked>
                </label>
                <span class="pi-enh-sync-node-detail" data-sync-mac-detail>检测中…</span>
              </div>
            </div>
          </div>
        </div>

        <div class="pi-enh-pwa-card" data-pi-enh-pwa-card>
          <div class="pi-enh-pwa-header">
            <div class="pi-enh-pwa-title-wrap">
              <span class="pi-enh-pwa-title"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>移动端与 PWA 独立应用模式</span>
              <span class="pi-enh-pwa-badge" data-pwa-status-badge data-standalone="${isPwaStandaloneMode() ? 'true' : 'false'}">${isPwaStandaloneMode() ? "● 原生 PWA 独立运行中" : "○ 浏览器标签页模式"}</span>
            </div>
            <div class="pi-enh-pwa-actions">
              <button type="button" class="pi-enh-btn-sm pi-enh-btn-primary" data-pwa-action="copy-flag-origin" title="一键复制局域网安全源地址用于 Chrome Flags 信任">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>复制局域网安全源地址
              </button>
            </div>
          </div>
          <div class="pi-enh-pwa-body">
            <p class="pi-enh-pwa-desc">
              ${isPwaStandaloneMode()
                ? "当前已处于原生 PWA 独立窗口运行状态，已自动激活全面屏防误触安全区域与系统返回键防误退保护。"
                : "在手机端 Chrome 打开时，如需像原生 App 一样全屏无地址栏运行：在手机 Chrome 访问 <code>chrome://flags/#unsafely-treat-insecure-origin-as-secure</code>，将当前地址填入并启用，即可在右上角菜单一键【安装应用】。"}
            </p>
          </div>
        </div>

        <div class="pi-enh-plugins-list pi-enh-modules-list">
          ${ENHANCEMENT_MODULES.map((module) => {
            const enabled = isModuleEnabled(module.id);
            const disabled = !enabled;
            const state = getModuleState(module.id);
            const features = module.features.map((featureId) => ENHANCEMENT_PLUGINS.find((plugin) => plugin.id === featureId)).filter((p) => p && !p.builtin);
            const isSubagent = module.id === SUBAGENT_DISPATCH_MODULE_ID;
            const ariaChecked = isSubagent ? String(enabled) : (state.state === "partial" ? "mixed" : String(state.state === "on"));
            const dataState = isSubagent ? (enabled ? "on" : "off") : state.state;
            const statusText = isSubagent ? moduleStateLabel(state, enabled) : moduleStateLabel(state);
            return `<article class="pi-enh-plugin-item pi-enh-module-item" data-module-row="${module.id}" data-plugin-category-name="${module.category}" data-enabled="${enabled ? "true" : "false"}">
              <div class="pi-enh-module-header">
                <div class="pi-enh-plugin-copy">
                  <div class="pi-enh-plugin-name-row">
                    <span class="pi-enh-plugin-name">${module.name}</span>
                    <span class="pi-enh-plugin-category">${module.category}</span>
                    <span class="pi-enh-module-version">v${module.version}</span>
                  </div>
                  <div class="pi-enh-plugin-desc">${module.desc}</div>
                </div>
                <div class="pi-enh-module-master">
                  <span class="pi-enh-module-status" id="pi-enh-status-${module.id}" data-module-status data-state="${dataState}" aria-live="polite">${statusText}</span>
                  <button type="button" role="checkbox" aria-checked="${ariaChecked}" aria-label="${module.name}总开关" aria-describedby="pi-enh-status-${module.id}" class="config-switch pi-enh-module-toggle" data-state="${dataState}" data-module-toggle="${module.id}">
                    <span class="config-switch-knob" aria-hidden="true"></span>
                  </button>
                </div>
              </div>
                <details class="pi-enh-module-settings" data-module-settings="${module.id}" ${disabled ? "data-module-disabled=true" : ""}>
                  <summary data-module-expand="${module.id}">配置 ${features.length} 项子功能${module.settings.length ? ` · ${module.settings.length} 项参数` : ""}</summary>
                  <div class="pi-enh-module-settings-body" ${disabled ? "aria-disabled=true" : ""}>
                    ${module.settings.length ? `<div class="pi-enh-plugin-number-settings pi-enh-module-parameters">${module.settings.map((setting) => renderModuleSettingControl(setting, disabled || (setting.featureId && !isPluginEnabled(setting.featureId)))).join("")}</div>` : ""}
                    <div class="pi-enh-module-features">${features.map((plugin) => renderFeatureToggle(plugin, disabled)).join("")}</div>
                    ${module.id === "composer-workflow" ? renderQuickActionsEditor(disabled || !isPluginEnabled("quick-action-buttons")) : ""}
                  </div>
                </details>
            </article>`;
          }).join("")}
        </div>
        <div class="pi-enh-plugin-empty" data-plugin-empty role="status" hidden>没有匹配的模块，请调整搜索词或分类。</div>
      </div>`;

    bindQuickActionsEditor(panel);
    if (!window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void loadQuickActionsConfig().then(() => refreshQuickActionsEditorDom(panel));

    const searchInput = panel.querySelector("[data-plugin-search]");
    if (searchInput) {
      searchInput.value = enhancementPanelFilter.query;
      searchInput.addEventListener("input", () => {
        enhancementPanelFilter.query = searchInput.value || "";
        applyEnhancementPanelFilter(panel);
      });
    }
    for (const categoryButton of panel.querySelectorAll("[data-plugin-category]")) {
      categoryButton.addEventListener("click", () => {
        enhancementPanelFilter.category = categoryButton.getAttribute("data-plugin-category") || "all";
        applyEnhancementPanelFilter(panel);
      });
    }
    panel.querySelector('[data-action="hot-reload"]')?.addEventListener("click", () => {
      if (typeof window.__PI_ENH_RELOAD__ === "function") {
        if (typeof window.__PI_WEB_ENHANCEMENTS_CLEANUP__ === "function") {
          try { window.__PI_WEB_ENHANCEMENTS_CLEANUP__(); } catch (e) {}
        }
        window.__PI_ENH_PENDING_TOAST__ = { message: "已成功热载最新补丁，会话零中断" };
        window.__PI_ENH_RELOAD__();
      } else showToast("已处于最新热载状态");
    });
    panel.querySelector('[data-action="force-hard-reload"]')?.addEventListener("click", forceHardReloadApp);
    let isSubagentDispatchBusy = false;
    function setSubagentDispatchBusyState(busy) {
      isSubagentDispatchBusy = busy;
      const masterToggle = panel.querySelector(`[data-module-toggle="${SUBAGENT_DISPATCH_MODULE_ID}"]`);
      if (masterToggle) {
        masterToggle.disabled = busy;
        if (busy) masterToggle.setAttribute("aria-busy", "true");
        else masterToggle.removeAttribute("aria-busy");
      }
      const batchBtns = panel.querySelectorAll('[data-action="enable-all"], [data-action="disable-all"], [data-action="reset-defaults"]');
      for (const btn of batchBtns) {
        btn.disabled = busy;
      }
    }

    panel.querySelector('[data-action="enable-all"]')?.addEventListener("click", async () => {
      if (isSubagentDispatchBusy) return;
      setSubagentDispatchBusyState(true);
      const prevSubagentEnabled = isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
      try {
        await enqueueSubagentDispatchCommit(true);
        for (const module of ENHANCEMENT_MODULES) {
          if (module.id !== SUBAGENT_DISPATCH_MODULE_ID) setModuleEnabled(module.id, true);
        }
        const mod = getEnhancementModule(SUBAGENT_DISPATCH_MODULE_ID);
        const st = getModuleState(SUBAGENT_DISPATCH_MODULE_ID);
        if (st && st.selected === 0 && mod) {
          for (const fId of mod.features) {
            const plugin = ENHANCEMENT_PLUGINS.find((p) => p.id === fId);
            if (plugin?.defaultEnabled) setPluginEnabled(fId, true);
          }
        }
        showToast("已恢复全部模块；保留原有子功能选择");
      } catch (err) {
        setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagentEnabled);
        showToast(`恢复全部模块时同步子 Agent 调度失败: ${err.message || "请求异常"}`, null, 5000);
      } finally {
        setSubagentDispatchBusyState(false);
        syncEnhancementPanelControls();
      }
    });

    panel.querySelector('[data-action="disable-all"]')?.addEventListener("click", async () => {
      if (isSubagentDispatchBusy) return;
      setSubagentDispatchBusyState(true);
      const prevSubagentEnabled = isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
      try {
        await enqueueSubagentDispatchCommit(false);
        for (const module of ENHANCEMENT_MODULES) {
          if (module.id !== SUBAGENT_DISPATCH_MODULE_ID) setModuleEnabled(module.id, false);
        }
        showToast("已关闭所有增强模块；子功能偏好已保留");
      } catch (err) {
        setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagentEnabled);
        showToast(`关闭全部模块时同步子 Agent 调度失败: ${err.message || "请求异常"}`, null, 5000);
      } finally {
        setSubagentDispatchBusyState(false);
        syncEnhancementPanelControls();
      }
    });

    panel.querySelector('[data-action="reset-defaults"]')?.addEventListener("click", async () => {
      if (isSubagentDispatchBusy) return;
      setSubagentDispatchBusyState(true);
      const prevSubagentEnabled = isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
      try {
        await enqueueSubagentDispatchCommit(true);
        resetEnhancementSettings();
        showToast("已恢复默认增强设置");
      } catch (err) {
        setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagentEnabled);
        showToast(`恢复默认设置时同步子 Agent 调度失败: ${err.message || "请求异常"}`, null, 5000);
      } finally {
        setSubagentDispatchBusyState(false);
        syncEnhancementPanelControls();
      }
    });

    panel.querySelector('[data-pwa-action="copy-flag-origin"]')?.addEventListener("click", () => {
      const origin = (typeof window !== "undefined" && window.location ? window.location.origin : "http://127.0.0.1:30141");
      copyText(origin, "已复制局域网安全源地址: " + origin);
      showToast("已复制地址！在手机 Chrome 访问 chrome://flags/#unsafely-treat-insecure-origin-as-secure 粘贴并启用即可一键安装 PWA", null, 6000);
    });

    for (const toggle of panel.querySelectorAll("[data-module-toggle]")) {
      toggle.addEventListener("click", async () => {
        const id = toggle.getAttribute("data-module-toggle");
        if (id === SUBAGENT_DISPATCH_MODULE_ID) {
          if (isSubagentDispatchBusy) return;
          const nextEnabled = !isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
          setSubagentDispatchBusyState(true);
          try {
            await enqueueSubagentDispatchCommit(nextEnabled);
            const mod = getEnhancementModule(SUBAGENT_DISPATCH_MODULE_ID);
            const st = getModuleState(SUBAGENT_DISPATCH_MODULE_ID);
            if (nextEnabled && st && st.selected === 0 && mod) {
              for (const fId of mod.features) {
                const plugin = ENHANCEMENT_PLUGINS.find((p) => p.id === fId);
                if (plugin?.defaultEnabled) setPluginEnabled(fId, true);
              }
            }
            showToast(`子 Agent 调度已${nextEnabled ? "开启" : "关闭"}`);
          } catch (err) {
            showToast(`保存子 Agent 调度服务端总开关失败: ${err.message || "请求异常"}`, null, 5000);
          } finally {
            setSubagentDispatchBusyState(false);
            syncEnhancementPanelControls();
          }
          return;
        }
        toggleModuleFromPanel(id);
      });
    }
    for (const toggle of panel.querySelectorAll("[data-plugin-toggle]")) {
      toggle.addEventListener("click", () => {
        const id = toggle.getAttribute("data-plugin-toggle");
        if (!toggle.disabled) setPluginEnabled(id, !isPluginSelected(id));
      });
    }
    for (const range of panel.querySelectorAll("[data-plugin-setting-range]")) {
      const identity = range.getAttribute("data-plugin-setting-range");
      const [featureId, key] = identity.split(":");
      const counterpartInput = panel.querySelector(`input[data-plugin-setting="${identity}"]`);
      range.addEventListener("input", () => {
        if (counterpartInput) counterpartInput.value = range.value;
      });
      range.addEventListener("change", () => {
        const val = setPluginSetting(featureId, key, range.value);
        range.value = String(val);
        if (counterpartInput) counterpartInput.value = String(val);
        if (key === "maxRows") {
          try {
            localStorage.setItem("pi-enh-composer-max-rows", String(val));
            window.dispatchEvent(new CustomEvent("pi:composer-preferences-change", { detail: { maxRows: val } }));
          } catch (_) {}
        }
        showToast(`已设置 ${range.getAttribute("aria-label")?.replace("滑块", "") || "参数"}: ${val}`);
      });
    }
    for (const input of panel.querySelectorAll("[data-plugin-setting]")) {
      input.addEventListener("change", () => {
        const identity = String(input.getAttribute("data-plugin-setting") || "");
        const [featureId, key] = identity.split(":");
        const value = setPluginSetting(featureId, key, input.value);
        input.value = String(value);
        const counterpartRange = panel.querySelector(`[data-plugin-setting-range="${identity}"]`);
        if (counterpartRange) counterpartRange.value = String(value);
        if (key === "maxRows") {
          try {
            localStorage.setItem("pi-enh-composer-max-rows", String(value));
            window.dispatchEvent(new CustomEvent("pi:composer-preferences-change", { detail: { maxRows: value } }));
          } catch (_) {}
        }
        if (featureId === "session-pin-archive" && isPluginEnabled(featureId)) void purgeExpiredArchives();
        showToast(`已更新 ${input.getAttribute("aria-label") || "参数"}: ${value}`);
      });
    }
    for (const action of panel.querySelectorAll("[data-plugin-action]")) {
      action.addEventListener("click", async () => {
        const type = action.getAttribute("data-plugin-action");
        if (type === "clear-session-cache") {
          await clearSessionCaches();
          showToast("已清空会话缓存");
        } else if (type === "download-crash-diagnostics") {
          window.__PI_ENH_CRASH_DIAGNOSTICS__?.download();
        } else if (type === "request-desktop-notification") {
          await requestDesktopAttentionPermission();
        } else if (type === "sync-pinned-manifest") {
          showToast("正在读取统一置顶配置...", sessionPinIcon, 2000);
          await syncManifestPinnedEntries(true);
          showToast("已同步统一置顶配置，正在刷新页面...", sessionPinIcon, 1500);
          setTimeout(() => {
            if (typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
              window.location.reload();
            }
          }, 350);
        }
      });
    }
    bindSubagentModelControls(panel);
    syncEnhancementPanelControls();
    void syncSubagentDispatchRemoteState().then(() => {
      syncEnhancementPanelControls();
    });
    const syncCard = panel.querySelector("[data-pi-enh-sync-card]");
    if (syncCard) {
      initCrossDeviceSyncController(syncCard);
    }
    applyEnhancementPanelFilter(panel);
  }

  function applyEnhancementPanelFilter(panel) {
    const query = enhancementPanelFilter.query.trim().toLocaleLowerCase();
    let visibleCount = 0;

    for (const row of panel.querySelectorAll("[data-module-row]")) {
      const module = getEnhancementModule(row.getAttribute("data-module-row"));
      const featureText = module?.features.map((featureId) => {
        const plugin = ENHANCEMENT_PLUGINS.find((item) => item.id === featureId);
        return plugin ? `${plugin.name} ${plugin.desc}` : "";
      }).join(" ") || "";
      const matchesCategory = enhancementPanelFilter.category === "all" || module?.category === enhancementPanelFilter.category;
      const searchable = module ? `${module.name} ${module.desc} ${module.category} ${featureText}`.toLocaleLowerCase() : "";
      const visible = Boolean(matchesCategory && (!query || searchable.includes(query)));
      row.hidden = !visible;
      if (visible) visibleCount += 1;
    }

    for (const button of panel.querySelectorAll("[data-plugin-category]")) {
      const active = button.getAttribute("data-plugin-category") === enhancementPanelFilter.category;
      button.setAttribute("aria-pressed", active ? "true" : "false");
    }

    const resultCount = panel.querySelector("[data-plugin-count]");
    if (resultCount) {
      const filtering = Boolean(query || enhancementPanelFilter.category !== "all");
      resultCount.textContent = filtering ? `显示 ${visibleCount} / ${ENHANCEMENT_MODULES.length} 个模块` : `共 ${ENHANCEMENT_MODULES.length} 个模块`;
    }
    const emptyState = panel.querySelector("[data-plugin-empty]");
    if (emptyState) emptyState.hidden = visibleCount !== 0;
  }

  function renderEnhancementsPanel(panel, nav) {
    if (!panel) return;
    if (!panel.classList.contains("pi-enh-plugins-panel")) panel.classList.add("pi-enh-plugins-panel");
    if (!window.__PI_ENH_LEGACY_SETTINGS_RENDERER__) return renderEnhancementModulesPanel(panel, nav);
    return renderEnhancementModulesPanel(panel, nav);
  }

  /* @pi-chunk:settings-panel:end */
  // ==========================================
  // Silent ETag / Mtime Poller (静默热载探针)
  // ==========================================
  currentScriptTag = null;
  pollerIntervalId = null;

  function isBrowserIdleForHotReload() {
    const isBusy = typeof isLiveRunning === "function" ? isLiveRunning() : Boolean(findActiveStopButton());
    if (isBusy) return false;
    const active = document.activeElement;
    if (active && (active.tagName === "TEXTAREA" || active.tagName === "INPUT" || active.isContentEditable)) {
      return false;
    }
    if (document.querySelector(".pi-enh-menu, .pi-enh-quote-bar, .pi-enh-annotation-editor, .pi-enh-annotation-list")) {
      return false;
    }
    return true;
  }

  async function checkScriptUpdate() {
    if (isLoginPage()) return;
    try {
      const res = await fetch("/pi-web-enhancements.js", { method: "HEAD", cache: "no-cache" });
      if (!res.ok) return;
      const tag = res.headers.get("etag") || res.headers.get("last-modified");
      if (!tag) return;
      if (currentScriptTag === null) {
        currentScriptTag = tag;
        return;
      }
      if (tag !== currentScriptTag) {
        if (!isBrowserIdleForHotReload()) return;
        currentScriptTag = tag;
        if (typeof window.__PI_ENH_RELOAD__ === "function") {
          if (typeof window.__PI_WEB_ENHANCEMENTS_CLEANUP__ === "function") {
            try { window.__PI_WEB_ENHANCEMENTS_CLEANUP__(); } catch (e) {}
          }
          // 静默无感热载，控制台记录即可，绝不弹窗打扰用户
          console.log("[Pi Web Enhancements] Silently reloading latest patch...");
          window.__PI_ENH_RELOAD__();
        }
      }
    } catch (e) {}
  }

  // 遵照 AGENTS.md 铁律：网页增强脚本改动一律只同步纯静态文件，由用户自主决定何时刷新页面或重启。
  // 严禁在浏览器后台运行每3秒的高频热载轮询，防止在用户正常交互与流式输出期间突然销毁 DOM 与掐断 EventSource 连接导致页面崩溃。
  // 若需手动检查更新，可通过控制台调用 window.__PI_ENH_CHECK_UPDATE__()
  window.__PI_ENH_CHECK_UPDATE__ = checkScriptUpdate;

  async function checkImmutableBundleAndHotSyncOnBoot() {
    if (typeof window === "undefined" || isLoginPage()) return;
    try {
      const res = await fetch(`/pi-web-enhancement-loader.js?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) return;
      const text = await res.text();
      const m = text.match(/window\.__PI_ENH_ASSET_BUILD__\s*=\s*"([a-f0-9]{16})"/);
      const serverBuild = m ? m[1] : null;
      const currentBuild = window.__PI_ENH_ASSET_BUILD__;
      if (serverBuild && currentBuild && serverBuild !== currentBuild) {
        console.warn(`[Pi Enh] Stale immutable bundle detected (local: ${currentBuild}, server: ${serverBuild}). Auto-healing browser disk cache...`);
        try {
          const scripts = Array.from(document.querySelectorAll("script[src]"))
            .map((s) => s.getAttribute("src"))
            .filter((src) => src && (src.includes("/chunks/app/layout-") || src.includes("/chunks/app/page-")));
          for (const s of scripts) {
            void fetch(s, { cache: "reload" }).catch(() => {});
          }
        } catch (_) {}
        if (typeof window.__PI_ENH_RELOAD__ === "function") {
          if (typeof window.__PI_WEB_ENHANCEMENTS_CLEANUP__ === "function") {
            try { window.__PI_WEB_ENHANCEMENTS_CLEANUP__(); } catch (_) {}
          }
          window.__PI_ENH_RELOAD__(true);
        }
      }
    } catch (_) {}
  }

  if (typeof window !== "undefined") {
    setTimeout(checkImmutableBundleAndHotSyncOnBoot, 1200);
  }

  // Register clean teardown hook for safe zero-downtime hot-reloads
  window.__PI_WEB_ENHANCEMENTS_CLEANUP__ = function () {
    if (isDisposed) return;
    isDisposed = true;

    try {
      // 1. Disconnect and nullify MutationObserver to prevent infinite loops and memory leaks
      if (chatObserver) {
        try { chatObserver.disconnect(); } catch (e) {}
        chatObserver = null;
      }
      if (sidebarObserver) {
        try { sidebarObserver.disconnect(); } catch (e) {}
        sidebarObserver = null;
      }
      sidebarObservedTarget = null;
      if (sidebarSyncTimerId !== null) {
        try { clearTimeout(sidebarSyncTimerId); } catch (e) {}
        sidebarSyncTimerId = null;
      }
      if (sidebarSyncFrameId !== null && typeof cancelAnimationFrame === "function") {
        try { cancelAnimationFrame(sidebarSyncFrameId); } catch (e) {}
        sidebarSyncFrameId = null;
      }
      if (streamingSettleTimerId !== null) {
        try { clearTimeout(streamingSettleTimerId); } catch (e) {}
        streamingSettleTimerId = null;
      }
      observedTarget = null;
      isMutatingInternally = false;
      syncScheduled = false;
      hasDeferredSync = false;
      if (domSyncTimerId !== null) {
        try { clearTimeout(domSyncTimerId); } catch (e) {}
        domSyncTimerId = null;
      }
      if (domSyncFrameId !== null && typeof cancelAnimationFrame === "function") {
        try { cancelAnimationFrame(domSyncFrameId); } catch (e) {}
        domSyncFrameId = null;
      }

      // 2. Abort pending metrics requests and invalidate token
      ++metricsScheduleToken;
      if (metricsScheduleTimer !== null) {
        try { clearManagedTimeout(metricsScheduleTimer); } catch (e) {}
        metricsScheduleTimer = null;
      }
      if (metricsAbortController) {
        try { metricsAbortController.abort(); } catch (e) {}
        metricsAbortController = null;
      }

      // 2.1 Clear pending models-config debounces and resolve pending resolvers to false
      if (pendingPersistDecorationsTimer) {
        clearTimeout(pendingPersistDecorationsTimer);
        pendingPersistDecorationsTimer = null;
      }
      try { window.__PI_ENH_NATIVE_DECORATIONS__?.resetDurableRetry?.(); } catch (e) {}
      while (pendingPersistDecorationsResolvers.length > 0) {
        try { pendingPersistDecorationsResolvers.shift()(false); } catch (e) {}
      }

      if (pendingPersistArchivedTimer) {
        clearTimeout(pendingPersistArchivedTimer);
        pendingPersistArchivedTimer = null;
      }
      while (pendingPersistArchivedResolvers.length > 0) {
        try { pendingPersistArchivedResolvers.shift()(false); } catch (e) {}
      }

      if (pendingPersistPinnedTimer) {
        clearTimeout(pendingPersistPinnedTimer);
        pendingPersistPinnedTimer = null;
      }
      while (pendingPersistPinnedResolvers.length > 0) {
        try { pendingPersistPinnedResolvers.shift()(false); } catch (e) {}
      }

      // 2.2 Abort any inflight models-config bounded fetches
      for (const controller of activeModelsConfigAbortControllers) {
        try { controller.abort(); } catch (e) {}
      }
      activeModelsConfigAbortControllers.clear();

      // 2.3 Cancel pending session revalidations
      for (const handle of activeRevalidationHandles) {
        try {
          if (handle.type === "idle" && typeof window !== "undefined" && typeof window.cancelIdleCallback === "function") {
            window.cancelIdleCallback(handle.id);
          } else if (handle.type === "timeout") {
            clearTimeout(handle.id);
          }
        } catch (e) {}
      }
      activeRevalidationHandles.clear();

      // 2.4 Clear queue message detail cache and bump generation
      clearQueueDetailCache();

      // 3. Clear all managed active event listeners and timers
      while (activeCleanups.length > 0) {
        try {
          const cleanup = activeCleanups.pop();
          cleanup();
        } catch (e) {}
      }
      managedTimeoutCleanups.clear();

      // Explicitly clear legacy interval handles if any
      try { clearInterval(mainSyncIntervalId); } catch (e) {}
      try { clearInterval(liveStopwatchIntervalId); } catch (e) {}
      try { clearInterval(pollerIntervalId); } catch (e) {}
      try { setProjectStatusMonitoring(false); } catch (e) {}
      isProjectStatusMonitoringActive = false;

      // 4. Thorough DOM cleanup
      removeQuickActionButtons();
      removeScrollBottomButton();
      removeLocalPathLauncher();
      removeProjectStatusIndicators();
      removeCompactionEnhancements();
      removeOrphanProcessBars();
      document.documentElement?.classList.remove("pi-enh-tool-collapse-active");
      document.documentElement?.classList.remove("pi-enh-native-message-font-active");
      removeDraftRestoredBadge();
      if (typeof setSessionBatchMode === "function") setSessionBatchMode(false);
      removeComposerFilePaste();
      removeComposerImageZoom();
      removeImageDblClickPreview();
      syncStreamingThinkingGuard(false);
      removeAnnotationUi();
      removeBottomShortcutsBar();
      clearModelScopeWarningVisibility();
      if (typeof cleanupSessionScrollTracking === "function") {
        try { cleanupSessionScrollTracking(); } catch (e) {}
      }
      // 清除可能存在的 Toast 节点与定时器，绝不在样式卸载时残留 DOM 导致掉落到左下角
      if (typeof dismissToast === "function") {
        try { dismissToast(true); } catch (e) {}
      }
      cleanupSettingsNativeBridge();
      for (const el of document.querySelectorAll(".pi-enh-menu, .pi-enh-quote-bar, #pi-enh-protocol-frame, .pi-enh-draft-badge, .pi-enh-search-group-divider, .pi-enh-search-archived-badge, .pi-enh-search-restore-btn, .pi-enh-attachments-bar, .pi-enh-attachment-card, .pi-enh-video-preview-backdrop, dialog.pi-enh-image-zoom-dialog, .pi-enh-toast, .pi-enh-annotation-rail")) {
        try { el.remove(); } catch (e) {}
      }
      if (durationTooltip && durationTooltip.parentNode) {
        try { durationTooltip.parentNode.removeChild(durationTooltip); } catch (e) {}
        durationTooltip = null;
      }
      if (usageTooltip && usageTooltip.parentNode) {
        try { usageTooltip.parentNode.removeChild(usageTooltip); } catch (e) {}
        usageTooltip = null;
      }
      activeTooltipType = null;
      delete window.__PI_WEB_ENHANCEMENTS_LOADED__;
      for (const b of document.querySelectorAll(".pi-enh-duration-badge")) {
        try { b.remove(); } catch (e) {}
      }
      for (const h of document.querySelectorAll(".pi-enh-minimap-header")) {
        try { h.remove(); } catch (e) {}
      }

      delete window.__PI_ENH_ACTIVE_CLEANUPS_COUNT__;
      delete window.__PI_ENH_CLEAR_MANAGED_TIMEOUT__;
      delete window.__PI_ENH_ADD_MANAGED_TIMEOUT__;
      delete window.__PI_ENH_WITH_MUTATION_GUARD__;
      delete window.__PI_ENH_SCHEDULE_DOM_SYNC__;
      delete window.__PI_ENH_NOTIFY_STREAMING_ENDED__;
      delete window.__PI_ENH_HAS_DEFERRED_SYNC__;
      delete window.__PI_ENH_SCHEDULE_CURRENT_SESSION_METRICS__;
      delete window.__PI_ENH_METRICS_ABORT_CONTROLLER__;
      delete window.__PI_ENH_IS_PROJECT_STATUS_MONITORING__;
      delete window.__PI_ENH_SYNC_COMPACTION__;
      delete window.__PI_ENH_REMOVE_COMPACTION__;
      delete window.__PI_ENH_FETCH_QUEUED_MESSAGE_DETAIL__;
      delete window.__PI_ENH_GET_QUEUE_DETAIL_CACHE_STATS__;
      delete window.__PI_ENH_RECONCILE_USER_MESSAGE__;
      delete window.__PI_ENH_SESSION_HISTORY_ORDER_GUARD__;
      delete window.__PI_ENH_SYNC_SUBAGENT_DISPATCH_REMOTE_STATE__;
      delete window.__PI_ENH_COMMIT_SUBAGENT_DISPATCH_REMOTE_STATE__;
      delete window.__PI_ENH_GET_DURABLE_STATE_BASE_URL__;
      delete window.__PI_ENH_GET_DURABLE_STATE_INSTANCE_PARAM__;
    } catch (e) {
      console.warn("[Pi Web Enhancements] cleanup warning:", e);
    }
  };

  window.__PI_ENH_ACTIVE_CLEANUPS_COUNT__ = () => activeCleanups.length;
  window.__PI_ENH_CLEAR_MANAGED_TIMEOUT__ = clearManagedTimeout;
  window.__PI_ENH_ADD_MANAGED_TIMEOUT__ = addManagedTimeout;
  window.__PI_ENH_WITH_MUTATION_GUARD__ = withMutationGuard;
  window.__PI_ENH_SCHEDULE_DOM_SYNC__ = scheduleDomSync;
  window.__PI_ENH_HAS_DEFERRED_SYNC__ = () => hasDeferredSync;
  window.__PI_ENH_SCHEDULE_CURRENT_SESSION_METRICS__ = scheduleCurrentSessionMetrics;
  Object.defineProperty(window, "__PI_ENH_METRICS_ABORT_CONTROLLER__", {
    configurable: true,
    get() { return metricsAbortController; }
  });
  window.__PI_ENH_IS_PROJECT_STATUS_MONITORING__ = () => isProjectStatusMonitoringActive;
  window.__PI_ENH_SYNC_COMPACTION__ = syncCompactionCards;
  window.__PI_ENH_REMOVE_COMPACTION__ = removeCompactionEnhancements;
  window.__PI_ENH_FETCH_QUEUED_MESSAGE_DETAIL__ = fetchQueuedMessageDetail;
  window.__PI_ENH_GET_QUEUE_ATTACHMENT_REVISION__ = () => queueAttachmentRevision;
  window.__PI_ENH_GET_QUEUE_DETAIL_CACHE_STATS__ = () => ({
    count: queuedMessageDetailCache.size,
    bytes: currentQueueDetailCacheBytes,
    generation: queueDetailCacheGeneration,
    inFlightCount: queuedMessageDetailInFlight.size,
  });
  window.__PI_ENH_SESSION_HISTORY_ORDER_GUARD__ = {
    handleStreamEvent: handleSessionHistoryOrderStreamEvent,
    handleAction: handleSessionHistoryOrderAction,
    wrapFetch: wrapSessionHistoryOrderGuard,
    shouldProtect: shouldProtectSessionHistoryOrder,
    isMessagesUpToDate: isMessagesUpToDateWithWatermark,
    clearState: clearSessionHistoryOrderState,
    getState: getOrCreateHistoryOrderState,
    extractNormalizedHistoryKey,
  };
  window.__PI_ENH_IS_PLUGIN_ENABLED__ = isPluginEnabled;


  const kernelHealth = window.__PI_ENH_KERNEL_HEALTH__ || {
    edition: `koxir-standalone-${ENHANCEMENT_SUITE_VERSION}`,
    version: ENHANCEMENT_SUITE_VERSION,
    bootedAt: Date.now(),
    initialSyncCompleted: false,
    isolatedErrors: [],
  };
  kernelHealth.edition = `koxir-standalone-${ENHANCEMENT_SUITE_VERSION}`;
  kernelHealth.version = ENHANCEMENT_SUITE_VERSION;
  window.__PI_ENH_KERNEL_HEALTH__ = kernelHealth;
  function runIsolatedKernelStep(stepName, fn) {
    try {
      if (typeof fn === "function") fn();
    } catch (err) {
      kernelHealth.isolatedErrors.push({
        step: stepName,
        error: String(err && err.message ? err.message : err),
        at: Date.now(),
      });
      console.warn(`[Pi Web Kernel Sandbox] Isolated error in ${stepName}:`, err);
    }
  }
  window.__PI_ENH_RUN_ISOLATED_STEP__ = runIsolatedKernelStep;
  window.__PI_ENH_SYNC_SUBAGENT_DISPATCH_REMOTE_STATE__ = syncSubagentDispatchRemoteState;
  window.__PI_ENH_COMMIT_SUBAGENT_DISPATCH_REMOTE_STATE__ = commitSubagentDispatchRemoteState;
  window.__PI_ENH_GET_DURABLE_STATE_BASE_URL__ = getDurableStateBaseUrl;
  window.__PI_ENH_GET_DURABLE_STATE_INSTANCE_PARAM__ = getDurableStateInstanceParam;

  window.__PI_WEB_ENHANCEMENTS_LOADED__ = true;
  runIsolatedKernelStep("initialDomSyncImmediate", () => {
    if (!isLoginPage()) {
      runAllSyncOperations();
      kernelHealth.initialSyncCompleted = true;
    }
  });
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      if (!isDisposed && !isLoginPage()) {
        runIsolatedKernelStep("initialDomSyncAnimationFrame", () => runAllSyncOperations());
      }
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      if (!isDisposed && !isLoginPage()) {
        runIsolatedKernelStep("initialDomSyncDOMContentLoaded", () => runAllSyncOperations());
      }
    }, { once: true });
  }

  // 页面加载完成后后台静默预热模型设置数据（延迟 1.2s，避免首屏主资源竞争，确保后续点击 0ms 秒开）
  if (typeof setTimeout === "function") {
    setTimeout(() => {
      try {
        if (!isDisposed && !isLoginPage() && typeof window.__PI_ENH_PRELOAD_MODELS_CACHE__ === "function") {
          window.__PI_ENH_PRELOAD_MODELS_CACHE__();
        }
      } catch (e) {}
    }, 1200);
  }

  // 页面加载完成后后台静默探测上游更新（延迟 1.5s，避免首屏主资源竞争）
  if (typeof setTimeout === "function") {
    setTimeout(() => {
      try {
        if (!isDisposed && !isLoginPage() && typeof window.__PI_ENH_CHECK_AGENT_UPDATE__ === "function") {
          window.__PI_ENH_CHECK_AGENT_UPDATE__(false);
        }
      } catch (e) {}
    }, 1500);
  }

  console.log(`[Pi Web Enhancements] v${ENHANCEMENT_SUITE_VERSION} Loaded: Module Settings Manager active.`);
})();
