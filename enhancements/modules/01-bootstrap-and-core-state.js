/**
 * Pi Web Enhancements v4.3.4:
 * 1. Session Row Context Menu (Right-click in sidebar)
 *    - Copy Session ID / Path / Prompt / CWD
 * 2. Quick Action Quote Toolbar (Select text in chat output)
 *    - Actions: [ “ 引用 | 解释 | 单测 | 排查 | 优化 ]
 *    - Formats text as Markdown quote + auto-appends targeted prompt
 * 3. Total Task Duration Breakdown Tooltip (悬浮耗时拆解气泡)
 *    - Hover on ⏱️ badge in assistant message footer
 *    - Breakdown: Thinking, Tools (with sub-tool counts), Generation/Network
 *    - Colorful segment progress bar + detail breakdown table
 * 4. Toast Notifications
 * 5. Session Scroll Position Memory & Restore (会话阅读位置记忆与恢复)
 *    - 记忆跨会话阅读位置，切换会话后自动平滑恢复至上次阅读进度
 */
(function () {
  "use strict";

  // Build policy, not mounted-handle state: legacy reads stay disabled even before hydration.
  const NATIVE_UNREAD_POLICY = true;

  // 默认语言中文智能对齐：未设置时优先使用简体中文
  function safeSetLocalStorage(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (e) {
      if (e && (e.name === "QuotaExceededError" || e.code === 22 || e.number === -2147024882)) {
        try {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && (k.startsWith("pi-enh-tmp:") || k.startsWith("draft-temp-") || k.startsWith("pi-enh-log:"))) {
              localStorage.removeItem(k);
            }
          }
          localStorage.setItem(key, value);
          return true;
        } catch (_) {}
      }
      return false;
    }
  }
  window.__PI_ENH_SAFE_SET_STORAGE__ = safeSetLocalStorage;

  try {
    if (!localStorage.getItem("pi-locale")) {
      safeSetLocalStorage("pi-locale", "zh-CN");
    }
  } catch (e) {}

  // 0. 路由自愈保护：如果用户通过直连路径 (如 /01a0bf39-...) 访问导致 404，毫秒级自动重定向到合法的 Query 模式 /?session=<id>
  try {
    if (typeof window !== "undefined" && window.location) {
      const rawPath = String(window.location.pathname || "").replace(/^\/+|\/+$/g, "");
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawPath)) {
        const targetSearch = new URLSearchParams(window.location.search || "");
        targetSearch.set("session", rawPath);
        const nextUrl = "/?" + targetSearch.toString();
        window.location.replace(nextUrl);
        return;
      }
    }
  } catch (e) {}

  /* --- BEGIN OPTIONAL ASSET LOADER --- */
  /* Optional resources share one request and publish no UI ownership. */
  (function (root) {
    "use strict";
    const assets = {
      "xlsx-engine": {
        "path": "/pi-web-assets/xlsx-engine-ca804c22e21dd24b.js",
        "integrity": "sha256-yoBMIuId0ksu79m7pYMZbbCTcQew2ejVoD+cI1B/VXU="
      },
      "usage-panel": {
        "path": "/pi-web-assets/usage-panel-5a890e01a049683c.js",
        "integrity": "sha256-WokOAaBJaDyrPD8LZs2Y3Fmo86Nwenkg7K5D2Vc2KXw="
      },
      "image-editor": {
        "path": "/pi-web-assets/image-editor-f36306f7ea9c3df6.js",
        "integrity": "sha256-82MG9+qcPfb12GTafSoash5lvbQ4zLFr9YjfATuo82M="
      }
    };
    root.__PI_OPTIONAL_ASSET_MANIFEST__ = assets;
    const pending = new Map();
    // Hot reloads may change an optional asset while keeping the same window.
    // Reuse only an export stamped with this exact content-addressed path.
    const versions = root.__PI_OPTIONAL_LOADED_ASSETS__ instanceof Map
      ? root.__PI_OPTIONAL_LOADED_ASSETS__ : (root.__PI_OPTIONAL_LOADED_ASSETS__ = new Map());
    function read(name, fromLoad = false) {
      let value = null;
      if (name === "xlsx-engine" && typeof root.XLSX?.read === "function") value = root.XLSX;
      if (name === "usage-panel" && typeof root.PiUsagePanel?.render === "function") value = root.PiUsagePanel;
      if (name === "image-editor" && typeof root.PiImageEditor?.create === "function") value = root.PiImageEditor;
      if (!value) return null;
      const path = assets[name]?.path;
      if (fromLoad) versions.set(name, { path, value });
      const loaded = versions.get(name);
      return loaded?.path === path && loaded.value === value ? value : null;
    }

    root.__PI_ENH_LOAD_OPTIONAL__ = function (name) {
      const asset = assets[name];
      if (!asset) return Promise.reject(new Error("未知的可选组件"));
      const loaded = read(name);
      if (loaded) return Promise.resolve(loaded);
      if (pending.has(name)) return pending.get(name);
      const promise = new Promise((resolve, reject) => {
        const script = root.document.createElement("script");
        script.src = asset.path;
        script.integrity = asset.integrity;
        script.async = true;
        script.dataset.piOptionalAsset = name;
        let timer;
        let settled = false;
        const finish = error => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          script.onload = script.onerror = null;
          const value = error ? null : read(name, true);
          if (error || !value) {
            script.remove();
            reject(error || new Error("可选组件初始化失败"));
          } else {
            resolve(value);
          }
        };
        script.onload = () => finish();
        script.onerror = () => finish(new Error("可选组件加载失败，请重试"));
        timer = setTimeout(() => finish(new Error("可选组件加载超时，请重试")), 15000);
        root.document.head.appendChild(script);
      }).finally(() => pending.delete(name));
      pending.set(name, promise);
      return promise;
    };
    // A paste may arrive before this loader is ready. Honor that demand once,
    // using the same in-flight request as explicit preview/editor opens.
    if (root.__PI_IMAGE_PRELOAD_REQUESTED__) {
      root.__PI_ENH_LOAD_OPTIONAL__("image-editor").catch(() => {});
    }
  })(typeof window !== "undefined" ? window : globalThis);
  /* --- END OPTIONAL ASSET LOADER --- */

  // Safe Hot-Reloading: Clean up any previous instance before re-initializing
  if (typeof window.__PI_WEB_ENHANCEMENTS_CLEANUP__ === "function") {
    try {
      window.__PI_WEB_ENHANCEMENTS_CLEANUP__();
    } catch (err) {
      console.warn("[Pi Web Enhancements] error cleaning up previous instance:", err);
    }
  }
  // 立即清除任何可能残留的孤儿 Toast 节点
  try {
    for (const t of document.querySelectorAll(".pi-enh-toast")) {
      t.remove();
    }
  } catch (e) {}

  // 本实例 lifecycle 与 ownership 标志
  let isDisposed = false;
  let hasDeferredSync = false;

  // Top-level TDZ hoisted forward declarations (< line 200)
  let pendingDecorationOperations,
    latestKnownSessionGroups,
    SESSION_RECENTS_HEADER_HEIGHT = 34,
    SESSION_NORMAL_ITEM_HEIGHT = 54,
    SESSION_TAGGED_ITEM_HEIGHT = 72,
    PERSISTENT_SESSION_CACHE_NAME,
    sessionMemoryCache,
    persistentSessionEpochs,
    baseFetch,
    originalWindowFetch,
    crossDeviceSyncChannel,
    activeMenu,
    sessionArchiveIcon,
    annotationEditor,
    quoteBar,
    quoteBarInteracting,
    projectStatusModel,
    projectStatusState,
    projectStatusCatalog,
    projectStatusDisposed,
    projectStatusLeader,
    projectStatusChannel,
    projectStatusLastPayload,
    quickActionsConfig,
    quickActionsDraftConfig,
    quickActionsDraftGeneration,
    quickActionsSyncStatus,
    isComposing,
    activeComposerPasteTextarea,
    activeZoomDialog,
    composerQueuePanel,
    activeFormattedComposer,
    isComposingInput,
    composerModesStateMap,
    pendingNewComposerMode,
    pendingComposerNavOverride,
    lastTrackedModeUrlSessionId,
    lastTrackedModeNativeDraftKey,
    syntheticUrlSessionForNewDraft,
    isSessionBatchMode,
    selectedSessionBatchIds,
    batchDeleteModal,
    durationTooltip,
    usageTooltip,
    orphanOriginalDisplay,
    minimapHistoryDisplayState,
    autoLoadEarlierTriggered,
    viewerFileContentCache,
    wasRunning,
    SHORTCUT_TIP_STORAGE_KEY,
    pendingShortcutNavigation,
    codeBlockScanObserver = null,
    cachedNativeOnOpenFile = null,
    sidebarObserver = null,
    activeTurnStartTime = null,
    activeTurnEntryId = null,
    notRunningConsecutiveTicks = 0,
    settingsDialogObserver = null,
    isPersistingShortcutsToServer = false,
    pendingPersistShortcutsTimer = null,
    initialShortcutsSyncAttempted = false,
    isForceReloading = false,
    archivedPanelSearchQuery = "",
    selectedArchivedIds = new Set(),
    lastCheckedArchivedIndex = null,
    isDateCleanPanelOpen = false,
    archivedDateCutoffValue = "",
    bridgeBaseSyncUrl = null,
    currentScriptTag = null,
    pollerIntervalId = null;

  // --- Managed Lifecycle & Zero-Leak Teardown Registry ---
  const activeCleanups = [];
  const managedTimeoutCleanups = new Map();
  let usageDashboardModal = null;

  function clearManagedTimeout(id) {
    if (id == null) return;
    try { clearTimeout(id); } catch (e) {}
    const cleanup = managedTimeoutCleanups.get(id);
    if (cleanup) {
      managedTimeoutCleanups.delete(id);
      const idx = activeCleanups.indexOf(cleanup);
      if (idx !== -1) activeCleanups.splice(idx, 1);
    }
  }

  function addManagedListener(target, type, handler, options) {
    if (isDisposed) return;
    if (!target || typeof target.addEventListener !== "function") return;
    target.addEventListener(type, handler, options);
    activeCleanups.push(() => {
      try {
        target.removeEventListener(type, handler, options);
      } catch (e) {}
    });
  }

  function addManagedInterval(fn, ms) {
    if (isDisposed) return null;
    const id = setInterval(fn, ms);
    activeCleanups.push(() => {
      try { clearInterval(id); } catch (e) {}
    });
    return id;
  }

  function addManagedTimeout(fn, ms) {
    if (isDisposed) return null;
    let id;
    const cleanup = () => {
      try { clearTimeout(id); } catch (e) {}
      managedTimeoutCleanups.delete(id);
    };
    id = setTimeout(() => {
      managedTimeoutCleanups.delete(id);
      const idx = activeCleanups.indexOf(cleanup);
      if (idx !== -1) activeCleanups.splice(idx, 1);
      if (isDisposed) return;
      try {
        fn();
      } catch (err) {
        console.error("[Pi Web Enhancements] Error in managed timeout:", err);
      }
    }, ms);
    managedTimeoutCleanups.set(id, cleanup);
    activeCleanups.push(cleanup);
    return id;
  }

  let chatObserver = null;
  let observedTarget = null;
  let isMutatingInternally = false;
  let syncScheduled = false;
  let domSyncFrameId = null;
  let domSyncTimerId = null;

  function withMutationGuard(fn) {
    if (isDisposed) return;
    if (isMutatingInternally) {
      fn();
      return;
    }
    isMutatingInternally = true;
    try {
      fn();
    } finally {
      // Release in next microtask to absorb any synchronous mutation events
      Promise.resolve().then(() => {
        isMutatingInternally = false;
        if (hasDeferredSync && !isDisposed) {
          hasDeferredSync = false;
          scheduleDomSync();
        }
      });
    }
  }

  function isLoginPage() {
    try {
      const path = window.location.pathname || "";
      if (path === "/login" || path.startsWith("/login/")) return true;
      if (document.querySelector('input[type="password"]') && !document.querySelector('textarea, [role="textbox"], .session-row')) {
        return true;
      }
    } catch (e) {}
    return false;
  }

  // Shared styles are imported once by app/layout.tsx.


  // --- Notification Preferences & History (通知偏好与历史) ---
  const NOTIFICATION_SETTINGS_STORAGE_KEY = "pi-enh-notification-settings-v1";
  const NOTIFICATION_HISTORY_STORAGE_KEY = "pi-enh-notification-history-v1";
  const NOTIFICATION_HISTORY_LIMIT = 100;
  const NOTIFICATION_CHANNELS = [
    { id: "session-title", name: "会话标题自动提炼", desc: "会话标题被 AI 自动提炼并修改时提示。", group: "日常提示", defaultEnabled: false },
    { id: "mcp", name: "MCP 工具与连接提示", desc: "MCP 工具注册、重新加载、连接失败或配置错误提示。", group: "日常提示", defaultEnabled: false },
    { id: "native-info", name: "普通信息提示", desc: "其他 info 级别的 Agent 扩展通知。", group: "日常提示", defaultEnabled: false },
    { id: "native-success", name: "成功提示", desc: "操作成功或服务完成时的 success 通知。", group: "日常提示", defaultEnabled: true },
    { id: "native-warning", name: "警告提示", desc: "warning 级别的服务或配置告警。", group: "异常与安全", defaultEnabled: true },
    { id: "native-error", name: "错误提示", desc: "error 级别的故障提示，建议保持开启。", group: "异常与安全", defaultEnabled: true },
    { id: "security-guard", name: "安全拦截与防护", desc: "WSL、NAS、Pi Web 重启及超时看门狗等高危操作拦截提示。", group: "异常与安全", defaultEnabled: true },
    { id: "enhancement-toast", name: "网页增强操作提示", desc: "复制、归档、缓存、插件切换等网页操作的轻量提示。", group: "网页提醒", defaultEnabled: true },
    { id: "attention-sound", name: "审批提示音", desc: "后台任务等待人工处理时播放提示音。", group: "后台任务", defaultEnabled: true },
    { id: "attention-desktop", name: "桌面待处理通知", desc: "后台任务需要处理时发送浏览器/系统桌面通知。", group: "后台任务", defaultEnabled: false },
  ];
  let notificationSettings = null;

  function getNotificationDefaults() {
    return Object.fromEntries(NOTIFICATION_CHANNELS.map((item) => [item.id, item.defaultEnabled]));
  }

  function readNotificationSettings() {
    if (notificationSettings) return notificationSettings;
    const defaults = getNotificationDefaults();
    try {
      const raw = localStorage.getItem(NOTIFICATION_SETTINGS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && parsed.schemaVersion === 1 && parsed.channels) {
        for (const item of NOTIFICATION_CHANNELS) {
          if (typeof parsed.channels[item.id] === "boolean") defaults[item.id] = parsed.channels[item.id];
        }
      }
    } catch (e) {}
    notificationSettings = defaults;
    try {
      localStorage.setItem(NOTIFICATION_SETTINGS_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, channels: notificationSettings }));
    } catch (e) {}
    return notificationSettings;
  }

  function writeNotificationSettings() {
    try {
      localStorage.setItem(NOTIFICATION_SETTINGS_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, channels: readNotificationSettings() }));
    } catch (e) {}
  }

  function getNotificationChannel(id) {
    return NOTIFICATION_CHANNELS.find((item) => item.id === id) || null;
  }

  function isNotificationEnabled(id) {
    const channel = getNotificationChannel(id);
    if (!channel) return true;
    return readNotificationSettings()[id] !== false;
  }

  function getNotificationTypeLabel(type) {
    return ({ info: "信息", success: "成功", warning: "警告", error: "错误" })[type] || "提示";
  }

  function classifyNotification(message, type = "info", channel = "native") {
    const text = String(message || "");
    if (channel === "toast") return "enhancement-toast";
    if (channel === "attention-sound") return "attention-sound";
    if (channel === "attention-desktop") return "attention-desktop";
    if (/会话标题(?:已自动提炼|自动提炼)/i.test(text)) return "session-title";
    if (/\bMCP\b|Registered\s+\d+\s+tool|MCP tools|工具.*(?:注册|重新加载)|(?:注册|重新加载).*工具/i.test(text)) return "mcp";
    if (/已(?:物理)?拦截|WSL|NAS|Pi Web.*(?:杀死|重启|高危)|看门狗|超时兜底/i.test(text)) return "security-guard";
    if (type === "error") return "native-error";
    if (type === "warning") return "native-warning";
    if (type === "success") return "native-success";
    return "native-info";
  }

  function readNotificationHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(NOTIFICATION_HISTORY_STORAGE_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function writeNotificationHistory(history) {
    try { localStorage.setItem(NOTIFICATION_HISTORY_STORAGE_KEY, JSON.stringify(history.slice(0, NOTIFICATION_HISTORY_LIMIT))); } catch (e) {}
  }

  function recordNotificationEvent(message, type = "info", channel = "native", settingId = null) {
    const resolvedId = settingId || classifyNotification(message, type, channel);
    const enabled = isNotificationEnabled(resolvedId);
    const history = readNotificationHistory();
    history.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      message: String(message || "").slice(0, 2000),
      type: String(type || "info"),
      channel: String(channel || "native"),
      settingId: resolvedId,
      suppressed: !enabled,
    });
    writeNotificationHistory(history);
    return enabled;
  }

  function isNotificationCenterEnabled() {
    try { return typeof isPluginEnabled !== "function" || isPluginEnabled("notification-center"); } catch (e) { return true; }
  }

  function getNativeNoticeType(node) {
    const bullet = node?.querySelector?.(":scope > span");
    const background = `${bullet?.style?.background || ""} ${bullet?.style?.backgroundColor || ""}`.toLowerCase();
    if (background.includes("#ef4444") || background.includes("239, 68, 68")) return "error";
    if (background.includes("#d97706") || background.includes("217, 119, 6")) return "warning";
    if (background.includes("#10b981") || background.includes("16, 185, 129")) return "success";
    return "info";
  }

  function ensureNoticeCopyButton(node) {
    if (!node || node.querySelector?.("[data-pi-notice-copy]")) return;
    const textSpan = node.querySelector?.("span[tabindex]") || node.querySelector?.(":scope > span:nth-of-type(2)");
    const rawText = (textSpan ? textSpan.textContent : node.textContent || "").trim();
    if (!rawText) return;

    if (textSpan) {
      textSpan.style.flex = "1 1 auto";
    }

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "notice-copy-btn";
    copyBtn.setAttribute("data-pi-notice-copy", "true");
    copyBtn.setAttribute("title", "复制内容");
    copyBtn.setAttribute("aria-label", "复制内容");
    copyBtn.style.cssText = "display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;align-self:flex-start;margin-top:14px;margin-left:4px;padding:4px 8px;gap:4px;border-radius:6px;border:1px solid color-mix(in srgb, var(--border, #3f3f46) 65%, transparent);background:rgba(255,255,255,0.06);color:var(--text-muted, #a1a1aa);font-size:12px;line-height:1;cursor:pointer;user-select:none;-webkit-tap-highlight-color:transparent;transition:all 0.15s ease;";
    copyBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><span style="font-size:11px;">复制</span>';

    node.addEventListener("touchstart", () => {
      node.dataset.piTouchActive = "true";
    }, { passive: true });

    copyBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      e.preventDefault();
      const textToCopy = (textSpan ? textSpan.textContent : rawText).trim();
      copyBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg><span style="font-size:11px;color:#22c55e;">已复制</span>';
      copyBtn.style.background = "rgba(34, 197, 94, 0.15)";
      copyBtn.style.borderColor = "rgba(34, 197, 94, 0.4)";
      copyBtn.style.color = "#22c55e";
      await copyText(textToCopy, "已复制报错信息至剪贴板");
      setTimeout(() => {
        if (copyBtn.isConnected) {
          copyBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><span style="font-size:11px;">复制</span>';
          copyBtn.style.background = "rgba(255,255,255,0.06)";
          copyBtn.style.borderColor = "color-mix(in srgb, var(--border, #3f3f46) 65%, transparent)";
          copyBtn.style.color = "var(--text-muted, #a1a1aa)";
        }
      }, 1800);
    });

    node.appendChild(copyBtn);
  }

  function processNativeNotice(node) {
    if (!node?.matches?.(".notice-shelf-item")) return;
    ensureNoticeCopyButton(node);
    if (node.dataset.piEnhNotificationProcessed === "true") return;
    if (!isNotificationCenterEnabled()) {
      if (node.hasAttribute("data-pi-enh-notification-suppressed")) {
        node.removeAttribute("data-pi-enh-notification-suppressed");
      }
      return;
    }
    const textSpan = node.querySelector?.("span[tabindex]") || node.querySelector?.(":scope > span:nth-of-type(2)");
    const message = (textSpan ? textSpan.textContent : node.textContent || "").trim();
    if (!message) return;
    const type = getNativeNoticeType(node);
    const settingId = classifyNotification(message, type, "native");
    node.dataset.piEnhNotificationProcessed = "true";
    node.dataset.piEnhNotificationSetting = settingId;
    recordNotificationEvent(message, type, "native", settingId);
    const shouldSuppress = !isNotificationEnabled(settingId);
    if (shouldSuppress) {
      if (node.getAttribute("data-pi-enh-notification-suppressed") !== "true") {
        node.setAttribute("data-pi-enh-notification-suppressed", "true");
      }
    } else {
      if (node.hasAttribute("data-pi-enh-notification-suppressed")) {
        node.removeAttribute("data-pi-enh-notification-suppressed");
      }
    }
  }

  function applyNotificationVisibility() {
    const centerEnabled = isNotificationCenterEnabled();
    for (const node of document.querySelectorAll(".notice-shelf-item")) {
      const settingId = node.dataset.piEnhNotificationSetting || classifyNotification(node.textContent || "", getNativeNoticeType(node), "native");
      node.dataset.piEnhNotificationSetting = settingId;
      const shouldSuppress = centerEnabled && !isNotificationEnabled(settingId);
      if (shouldSuppress) {
        if (node.getAttribute("data-pi-enh-notification-suppressed") !== "true") {
          node.setAttribute("data-pi-enh-notification-suppressed", "true");
        }
      } else {
        if (node.hasAttribute("data-pi-enh-notification-suppressed")) {
          node.removeAttribute("data-pi-enh-notification-suppressed");
        }
      }
    }
    if (!isNotificationEnabled("enhancement-toast")) dismissToast?.(true);
    if (typeof syncApprovalSound === "function") syncApprovalSound();
    if (typeof syncDesktopAttention === "function") syncDesktopAttention();
  }

  function setNotificationEnabled(id, enabled) {
    if (!getNotificationChannel(id)) return;
    readNotificationSettings()[id] = Boolean(enabled);
    writeNotificationSettings();
    applyNotificationVisibility();
  }

  function clearNotificationHistory() {
    writeNotificationHistory([]);
  }

  function scanNativeNotices(root) {
    if (root?.matches?.(".notice-shelf-item")) processNativeNotice(root);
    root?.querySelectorAll?.(".notice-shelf-item").forEach(processNativeNotice);
  }

  function initNotificationCapture() {
    scanNativeNotices(document);
    if (typeof addManagedListener === "function") {
      addManagedListener(document, "animationstart", (e) => {
        if (e.animationName === "notice-shelf-in" && e.target && e.target.classList && e.target.classList.contains("notice-shelf-item")) {
          processNativeNotice(e.target);
        }
      });
    }
  }

  window.__PI_ENH_SCAN_NATIVE_NOTICES__ = scanNativeNotices;

  window.__PI_ENH_NOTIFICATION_SETTINGS__ = {
    channels: NOTIFICATION_CHANNELS,
    get: () => ({ ...readNotificationSettings() }),
    set: (id, enabled) => setNotificationEnabled(id, enabled),
    history: () => readNotificationHistory(),
    clearHistory: clearNotificationHistory,
    classify: classifyNotification,
  };

  // --- Toast Helper ---
  let toastEl = null;
  let toastTimer = null;
  let toastRemoveTimer = null;

  function dismissToast(immediate = false) {
    if (toastTimer) {
      clearManagedTimeout(toastTimer);
      toastTimer = null;
    }
    if (toastRemoveTimer) {
      clearTimeout(toastRemoveTimer);
      toastRemoveTimer = null;
    }
    if (!toastEl) return;
    const el = toastEl;
    toastEl = null;
    el.classList.remove("show");
    if (immediate) {
      try { el.remove(); } catch (e) {}
    } else {
      toastRemoveTimer = setTimeout(() => {
        try { el.remove(); } catch (e) {}
      }, 220);
    }
  }

  function showToast(message, iconSvg, durationMs) {
    const settingId = arguments.length > 3 && arguments[3] ? arguments[3] : "enhancement-toast";
    if (!recordNotificationEvent(message, "info", "toast", settingId)) return;
    // 1. 清理可能遗留的历史孤儿 toast 节点
    for (const orphan of document.querySelectorAll(".pi-enh-toast")) {
      try { orphan.remove(); } catch (e) {}
    }
    if (toastTimer) {
      clearManagedTimeout(toastTimer);
      toastTimer = null;
    }
    if (toastRemoveTimer) {
      clearTimeout(toastRemoveTimer);
      toastRemoveTimer = null;
    }

    // 2. 创建全新的 toast 节点，并附带关键内联样式兜底防掉落
    toastEl = document.createElement("div");
    toastEl.className = "pi-enh-toast";
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    // 防御性内联定位：即使外部样式表被清理或延迟，也绝不掉入文档常规流（左下角）
    toastEl.style.position = "fixed";
    toastEl.style.top = "16px";
    toastEl.style.left = "50%";
    toastEl.style.zIndex = "100000";

    const msgStr = String(message || "");
    const isErrorMsg = /失败|错误|异常|超时|无法|拒绝|拦截|未通过/.test(msgStr);
    const isLoadingMsg = !isErrorMsg && !/完成|成功|已/.test(msgStr) && /正在|下载|更新中|加载中|刷新中|连接中|同步中/.test(msgStr);
    const defaultCheck = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    const errorIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
    const loadingIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite"/></path></svg>`;
    const resolvedIcon = iconSvg || (isErrorMsg ? errorIcon : (isLoadingMsg ? loadingIcon : defaultCheck));
    if (isErrorMsg) toastEl.setAttribute("data-toast-level", "error");
    else if (isLoadingMsg) toastEl.setAttribute("data-toast-level", "loading");
    toastEl.innerHTML = `${resolvedIcon}<span data-pi-enh-toast-text>${message}</span><button type="button" class="pi-enh-toast-dismiss" data-pi-enh-toast-dismiss aria-label="关闭提示" title="关闭">×</button>`;
    toastEl.querySelector("[data-pi-enh-toast-dismiss]")?.addEventListener("click", () => dismissToast(false));
    document.body.appendChild(toastEl);

    // 强制触发 reflow 保证动画平滑
    void toastEl.offsetWidth;
    toastEl.classList.add("show");

    const defaultDuration = isErrorMsg ? 4200 : (isLoadingMsg ? 15000 : 2400);
    const duration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : defaultDuration;
    if (toastTimer) {
      clearManagedTimeout(toastTimer);
    }
    toastTimer = addManagedTimeout(() => dismissToast(false), duration);
  }

  const QUEUE_WARN_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`;

  function showQueueSecurityWarningToast(message = "队列未改动：安全接口待维护安装，暂不能编辑、删除或提升") {
    const previousToast = toastEl;
    showToast(message, QUEUE_WARN_ICON, 3200);
    if (toastEl && toastEl !== previousToast) {
      // Keep this longer warning readable on phones without changing other toasts.
      toastEl.style.width = "max-content";
      toastEl.style.maxWidth = "calc(100vw - 32px)";
      toastEl.style.boxSizing = "border-box";
      const icon = toastEl.querySelector("svg");
      if (icon) icon.style.flexShrink = "0";
    }
  }

  // A hot-reload starts from the previous script instance. Carry its notice
  // across the script handoff so the freshly loaded helper renders it with
  // the current dismissible toast markup.
  const pendingToast = window.__PI_ENH_PENDING_TOAST__;
  if (pendingToast && pendingToast.message) {
    delete window.__PI_ENH_PENDING_TOAST__;
    showToast(pendingToast.message, pendingToast.iconSvg, pendingToast.durationMs, pendingToast.settingId);
  }

  initNotificationCapture();

  // --- Clipboard Helper ---
  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      showToast(successMsg);
    } catch (e) {
      showToast("复制失败: " + e.message);
    }
  }


  // --- Settings Sidebar Layout CSS (统一设置CSS事实源，供预热loader与主引擎稳定态共用) ---
  const SETTINGS_SIDEBAR_LAYOUT_CSS = `
    /* ==========================================================================
       设置对话框左侧侧边栏导航与加宽布局 (Settings Dialog Sidebar Layout)
       ========================================================================== */
    @media (min-width: 641px) {
      html.pi-enh-settings-sidebar-active .settings-dialog-surface {
        display: flex !important;
        flex-direction: row !important;
        position: relative !important;
        width: var(--settings-dialog-width, 1220px) !important;
        max-width: calc(100vw - 32px) !important;
        height: var(--settings-dialog-height, 86vh) !important;
        max-height: calc(100dvh - 32px) !important;
        border-radius: 12px !important;
        box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35) !important;
        box-sizing: border-box !important;
      }

      html.pi-enh-settings-sidebar-active .settings-dialog-surface.is-resizing,
      html.pi-enh-settings-sidebar-active .settings-dialog-surface.is-resizing *,
      html.pi-enh-settings-resizing,
      html.pi-enh-settings-resizing * {
        user-select: none !important;
        -webkit-user-select: none !important;
        transition: none !important;
      }

      html.pi-enh-settings-sidebar-active .settings-dialog-surface.is-resizing > .settings-dialog-header,
      html.pi-enh-settings-resizing .settings-dialog-surface > .settings-dialog-header {
        transition: none !important;
      }

      html.pi-enh-settings-sidebar-active .settings-dialog-surface > .settings-dialog-header {
        position: static !important;
        display: flex !important;
        flex-direction: column !important;
        align-items: stretch !important;
        justify-content: flex-start !important;
        flex-shrink: 0 !important;
        width: var(--settings-sidebar-width, 200px) !important;
        min-width: var(--settings-sidebar-width, 200px) !important;
        max-width: var(--settings-sidebar-width, 200px) !important;
        height: 100% !important;
        min-height: 100% !important;
        padding: 16px 8px 16px 10px !important;
        margin: 0 !important;
        border-bottom: none !important;
        border-right: 1px solid var(--border) !important;
        background: var(--bg-panel, rgba(255, 255, 255, 0.02)) !important;
        box-sizing: border-box !important;
        overflow: hidden !important;
        transition: none !important;
      }

      /* 显式折叠/展开动画 (首次挂载不触发，仅在折叠交互时生效) */
      html.pi-enh-settings-sidebar-active .settings-dialog-surface.pi-enh-sidebar-animating > .settings-dialog-header,
      html.pi-enh-settings-sidebar-animating .settings-dialog-surface > .settings-dialog-header {
        transition: width 0.22s cubic-bezier(0.4, 0, 0.2, 1), min-width 0.22s cubic-bezier(0.4, 0, 0.2, 1), max-width 0.22s cubic-bezier(0.4, 0, 0.2, 1), padding 0.22s ease !important;
      }

      /* 侧边栏折叠状态 (Collapsed Mini Sidebar) */
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-dialog-surface > .settings-dialog-header {
        width: 58px !important;
        min-width: 58px !important;
        max-width: 58px !important;
        padding: 16px 6px 16px 6px !important;
      }

      /* 侧边栏与内容区分割手柄 (Splitter) */
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-resizer {
        position: absolute !important;
        top: 0 !important;
        left: calc(var(--settings-sidebar-width, 200px) - 7px) !important;
        width: 14px !important;
        height: 100% !important;
        cursor: col-resize !important;
        z-index: 35 !important;
        user-select: none !important;
        -webkit-user-select: none !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        touch-action: none !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-resizer-line {
        width: 2px !important;
        height: 100% !important;
        background: transparent !important;
        border-radius: 1px !important;
        pointer-events: none !important;
        transition: background-color 0.15s ease, box-shadow 0.15s ease !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-resizer:hover .pi-enh-sidebar-resizer-line,
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-resizer.is-dragging .pi-enh-sidebar-resizer-line {
        background: var(--accent, #6366f1) !important;
        box-shadow: 0 0 8px rgba(99, 102, 241, 0.6) !important;
      }

      /* 弹窗四周拖拽调整手柄 (Dialog Resizers) */
      html.pi-enh-settings-sidebar-active .pi-enh-dialog-resizer {
        position: absolute !important;
        z-index: 40 !important;
        user-select: none !important;
        touch-action: none !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-dialog-resizer-east {
        top: 0 !important;
        right: -4px !important;
        width: 8px !important;
        height: 100% !important;
        cursor: ew-resize !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-dialog-resizer-south {
        bottom: -4px !important;
        left: 0 !important;
        width: 100% !important;
        height: 8px !important;
        cursor: ns-resize !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-dialog-resizer-se {
        bottom: 0 !important;
        right: 0 !important;
        width: 18px !important;
        height: 18px !important;
        cursor: nwse-resize !important;
        z-index: 45 !important;
        display: flex !important;
        align-items: flex-end !important;
        justify-content: flex-end !important;
        padding: 3px 4px !important;
        box-sizing: border-box !important;
        opacity: 0.35 !important;
        transition: opacity 0.15s ease !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-dialog-resizer-se:hover,
      html.pi-enh-settings-sidebar-active .pi-enh-dialog-resizer-se.is-dragging {
        opacity: 0.9 !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-dialog-resizer-grip {
        color: var(--text-muted, #a1a1aa) !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-dialog-resizer-se:hover .pi-enh-dialog-resizer-grip {
        color: var(--accent, #6366f1) !important;
      }

      html.pi-enh-settings-sidebar-active .settings-dialog-title {
        display: flex !important;
        align-items: center !important;
        justify-content: space-between !important;
        height: 38px !important;
        min-height: 38px !important;
        padding: 0 4px 10px 8px !important;
        margin-bottom: 6px !important;
        font-size: 16px !important;
        font-weight: 700 !important;
        color: var(--text) !important;
        letter-spacing: -0.01em !important;
        border-bottom: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.06)) !important;
        box-sizing: border-box !important;
        position: relative !important;
      }

      /* 侧边栏折叠按钮 (Gemini / 主流侧边栏切换按钮风格) */
      .pi-enh-sidebar-collapse-btn {
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        width: 28px !important;
        height: 28px !important;
        min-width: 28px !important;
        min-height: 28px !important;
        padding: 0 !important;
        border: none !important;
        border-radius: 6px !important;
        background: transparent !important;
        color: var(--text-muted, #94a3b8) !important;
        cursor: pointer !important;
        transition: background-color 0.15s ease, color 0.15s ease, transform 0.1s ease !important;
        user-select: none !important;
        box-sizing: border-box !important;
        flex-shrink: 0 !important;
      }
      .pi-enh-sidebar-collapse-btn:hover {
        background: var(--bg-hover, rgba(255, 255, 255, 0.08)) !important;
        color: var(--text, #f8fafc) !important;
      }
      .pi-enh-sidebar-collapse-btn:active {
        transform: scale(0.92) !important;
      }

      /* 折叠态标题行与折叠按钮居中 */
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-dialog-title {
        justify-content: center !important;
        padding: 0 0 10px 0 !important;
      }
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-dialog-title .pi-enh-sidebar-title-text {
        display: none !important;
      }
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .pi-enh-sidebar-collapse-btn {
        margin: 0 auto !important;
      }

      /* 折叠态选项卡容器 */
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-section-tabs {
        align-items: center !important;
        padding: 2px 0 8px 0 !important;
      }

      /* 折叠态单个选项卡 - 仅显示居中图标 */
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-section-tab {
        width: 44px !important;
        min-width: 44px !important;
        height: 38px !important;
        min-height: 38px !important;
        padding: 0 !important;
        justify-content: center !important;
        border-radius: 8px !important;
        gap: 0 !important;
        margin: 0 auto 3px auto !important;
      }
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-section-tab > span:not(.pi-enh-tab-pin-indicator) {
        display: none !important;
      }
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-section-tab .settings-section-icon,
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-section-tab svg:not(.pi-enh-tab-pin-indicator) {
        margin: 0 auto !important;
        width: 18px !important;
        height: 18px !important;
        display: block !important;
      }
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-section-tab[aria-current=page] {
        background: var(--bg-selected, rgba(255, 255, 255, 0.08)) !important;
      }
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-section-tab:after {
        left: 2px !important;
        top: 8px !important;
        bottom: 8px !important;
        width: 3px !important;
        border-radius: 2px !important;
      }
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .settings-section-tab .pi-enh-tab-pin-indicator {
        position: absolute !important;
        top: 6px !important;
        right: 6px !important;
        margin: 0 !important;
        width: 5px !important;
        height: 5px !important;
        box-shadow: 0 0 4px var(--accent, #38bdf8) !important;
      }

      /* 折叠态隐藏底部快捷入口提示与拖拽手柄 */
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .pi-enh-sidebar-shortcut-tip {
        display: none !important;
      }
      html.pi-enh-settings-sidebar-active.pi-enh-settings-sidebar-collapsed .pi-enh-sidebar-resizer {
        display: none !important;
        pointer-events: none !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tabs {
        display: flex !important;
        flex-direction: column !important;
        align-items: stretch !important;
        gap: 3px !important;
        width: 100% !important;
        height: 100% !important;
        margin: 0 !important;
        padding: 2px 0 8px 0 !important;
        overflow-x: hidden !important;
        overflow-y: auto !important;
        scrollbar-width: thin !important;
      }

      /* 大屏/折叠屏展开 (>= 641px) 下严禁显示移动端下拉选择器 */
      .settings-mobile-section-picker,
      html.pi-enh-settings-sidebar-active .settings-mobile-section-picker {
        display: none !important;
      }

      /* 折叠屏展开态 (641px ~ 900px) 左侧竖向标签栏比例与提示框无孤字优化 */
      @media (max-width: 900px) {
        html.pi-enh-settings-sidebar-active:not(.pi-enh-settings-sidebar-collapsed) .settings-dialog-surface > .settings-dialog-header {
          width: var(--settings-sidebar-width, 190px) !important;
          min-width: var(--settings-sidebar-width, 190px) !important;
          max-width: var(--settings-sidebar-width, 190px) !important;
        }
        html.pi-enh-settings-sidebar-active:not(.pi-enh-settings-sidebar-collapsed) .pi-enh-sidebar-resizer {
          left: calc(var(--settings-sidebar-width, 190px) - 7px) !important;
        }
        html.pi-enh-settings-sidebar-active .pi-enh-sidebar-shortcut-tip {
          padding: 7px 7px !important;
          gap: 4px !important;
        }
        html.pi-enh-settings-sidebar-active .pi-enh-sidebar-tip-main {
          gap: 5px !important;
        }
        html.pi-enh-settings-sidebar-active .pi-enh-sidebar-tip-title {
          font-size: 11px !important;
          white-space: nowrap !important;
        }
        html.pi-enh-settings-sidebar-active .pi-enh-sidebar-tip-sub {
          font-size: 10px !important;
          white-space: nowrap !important;
        }
      }

      html.pi-enh-settings-sidebar-active .settings-section-tabs::-webkit-scrollbar {
        width: 4px !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tabs::-webkit-scrollbar-thumb {
        background: var(--border) !important;
        border-radius: 4px !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tab {
        position: relative !important;
        display: flex !important;
        flex: 0 0 auto !important;
        align-items: center !important;
        justify-content: flex-start !important;
        gap: 9px !important;
        width: 100% !important;
        height: 36px !important;
        min-height: 36px !important;
        padding: 0 10px !important;
        border: none !important;
        border-radius: 6px !important;
        background: transparent !important;
        color: var(--text-muted) !important;
        cursor: pointer !important;
        font-size: 13px !important;
        font-weight: 400 !important;
        text-align: left !important;
        white-space: nowrap !important;
        transition: all 0.15s ease !important;
        user-select: none !important;
        box-sizing: border-box !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tab:not(:disabled):hover {
        background: var(--bg-hover) !important;
        color: var(--text) !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tab[aria-current=page] {
        background: var(--bg-selected, rgba(255, 255, 255, 0.08)) !important;
        color: var(--accent, #6366f1) !important;
        font-weight: 600 !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tab:after {
        position: absolute !important;
        bottom: 7px !important;
        top: 7px !important;
        left: 0 !important;
        width: 3px !important;
        height: auto !important;
        border-radius: 0 2px 2px 0 !important;
        background: var(--accent, #6366f1) !important;
        content: "" !important;
        opacity: 0 !important;
        transform: scaleY(0.4) !important;
        transition: opacity 0.15s ease, transform 0.15s ease !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tab[aria-current=page]:after {
        opacity: 1 !important;
        transform: scaleY(1) !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tab .settings-section-icon {
        flex-shrink: 0 !important;
        width: 16px !important;
        height: 16px !important;
        opacity: 0.85 !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tab[aria-current=page] .settings-section-icon {
        opacity: 1 !important;
        color: var(--accent, #6366f1) !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tab > span:not(.pi-enh-tab-pin-indicator) {
        flex: 1 !important;
        line-height: 1.4 !important;
        padding-bottom: 2px !important;
        margin-bottom: -2px !important;
        overflow: hidden !important;
        text-overflow: ellipsis !important;
        white-space: nowrap !important;
      }

      html.pi-enh-settings-sidebar-active .settings-section-tab .pi-enh-tab-pin-indicator {
        flex: 0 0 auto !important;
        width: 6px !important;
        height: 6px !important;
        margin-left: auto !important;
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
      }

      html.pi-enh-settings-sidebar-active .settings-dialog-close {
        position: absolute !important;
        top: 10px !important;
        right: 14px !important;
        z-index: 50 !important;
        width: 32px !important;
        height: 32px !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        border-radius: 6px !important;
        background: transparent !important;
        color: var(--text-muted) !important;
        border: none !important;
        cursor: pointer !important;
        transition: background-color 0.15s ease, color 0.15s ease !important;
      }

      html.pi-enh-settings-sidebar-active .settings-dialog-close:hover {
        background: var(--bg-hover) !important;
        color: var(--text) !important;
      }

      html.pi-enh-settings-sidebar-active .settings-dialog-surface > main.settings-dialog-main {
        flex: 1 1 auto !important;
        width: auto !important;
        min-width: 0 !important;
        min-height: 0 !important;
        height: 100% !important;
        max-height: 100% !important;
        overflow-y: auto !important;
      }

      html.pi-enh-settings-sidebar-active .agents-feature-actions,
      html.pi-enh-settings-sidebar-active .config-detail-actions,
      html.pi-enh-settings-sidebar-active .enabled-models-banner,
      html.pi-enh-settings-sidebar-active .config-panel-header,
      html.pi-enh-settings-sidebar-active .pi-enh-plugins-toolbar,
      html.pi-enh-settings-sidebar-active .pi-enh-archived-header-actions,
      html.pi-enh-settings-sidebar-active .pi-enh-tags-header-actions,
      html.pi-enh-settings-sidebar-active .pi-enh-notifications-header-actions,
      html.pi-enh-settings-sidebar-active .pi-enh-usage-title-row {
        padding-right: 52px !important;
        box-sizing: border-box !important;
      }

      html.pi-enh-settings-sidebar-active .enabled-models-banner-text {
        min-width: 0 !important;
        flex: 1 1 auto !important;
        overflow: hidden !important;
      }

      /* 侧边栏底部快捷入口双击提示 */
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-shortcut-tip {
        margin-top: auto !important;
        margin-bottom: 2px !important;
        padding: 8px 9px !important;
        border-radius: 8px !important;
        background: rgba(255, 255, 255, 0.04) !important;
        border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08)) !important;
        display: flex !important;
        align-items: flex-start !important;
        justify-content: space-between !important;
        gap: 6px !important;
        flex-shrink: 0 !important;
        box-sizing: border-box !important;
        transition: opacity 0.2s ease, transform 0.2s ease !important;
        animation: pi-enh-tip-fadein 0.25s ease !important;
      }
      @keyframes pi-enh-tip-fadein {
        from { opacity: 0; transform: translateY(6px); }
        to { opacity: 1; transform: translateY(0); }
      }
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-tip-main {
        display: flex !important;
        align-items: flex-start !important;
        gap: 7px !important;
        min-width: 0 !important;
        flex: 1 !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-tip-icon {
        flex-shrink: 0 !important;
        margin-top: 1.5px !important;
        color: #f59e0b !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-tip-text {
        display: flex !important;
        flex-direction: column !important;
        gap: 2px !important;
        min-width: 0 !important;
        flex: 1 !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-tip-title {
        font-size: 11.5px !important;
        font-weight: 600 !important;
        color: var(--text, #f4f4f5) !important;
        line-height: 1.35 !important;
        letter-spacing: -0.01em !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-tip-sub {
        font-size: 10.5px !important;
        color: var(--text-dim, #71717a) !important;
        line-height: 1.35 !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-tip-close {
        border: none !important;
        background: transparent !important;
        color: var(--text-dim, #71717a) !important;
        cursor: pointer !important;
        font-size: 14px !important;
        line-height: 1 !important;
        padding: 0 2px !important;
        border-radius: 4px !important;
        transition: all 0.12s ease !important;
        flex-shrink: 0 !important;
      }
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-tip-close:hover {
        color: var(--text, #f4f4f5) !important;
        background: var(--bg-hover, rgba(255, 255, 255, 0.08)) !important;
      }
    }

    /* 非侧边栏模式或直屏手机下彻底隐藏侧边栏专属辅助节点 (防跨形态切换残留) */
    html:not(.pi-enh-settings-sidebar-active) .pi-enh-sidebar-shortcut-tip,
    html:not(.pi-enh-settings-sidebar-active) .pi-enh-sidebar-resizer,
    html:not(.pi-enh-settings-sidebar-active) .pi-enh-dialog-resizer {
      display: none !important;
      pointer-events: none !important;
    }

    /* ==========================================================================
       直屏手机 (<= 640px) 设置弹窗精致现代 UI 优化 (Mobile Portrait Settings Header Polish)
       严格限定 max-width: 640px，绝不侵入折叠屏展开态 (>= 641px) 的左侧竖向标签栏
       ========================================================================== */
    @media (max-width: 640px) {
      /* 0. 直屏手机弹窗容器保持上下布局，隐藏竖向标签页列表与侧边栏专属控件 */
      html.pi-enh-settings-sidebar-active .settings-dialog-surface,
      .settings-dialog-surface {
        display: flex !important;
        flex-direction: column !important;
      }
      .settings-section-tabs,
      html.pi-enh-settings-sidebar-active .settings-section-tabs,
      .pi-enh-sidebar-shortcut-tip,
      .pi-enh-sidebar-resizer,
      .pi-enh-dialog-resizer {
        display: none !important;
        pointer-events: none !important;
      }

      /* 1. 物理级严厉隐藏折叠按钮 (直屏手机无需且严禁展示侧边栏折叠按钮) */
      .pi-enh-sidebar-collapse-btn,
      .settings-dialog-header .pi-enh-sidebar-collapse-btn,
      html.pi-enh-settings-sidebar-active .pi-enh-sidebar-collapse-btn,
      html.pi-enh-settings-sidebar-collapsed .pi-enh-sidebar-collapse-btn {
        display: none !important;
        pointer-events: none !important;
      }

      /* 2. 移动端设置弹窗头部栏整体美化与对齐 */
      .settings-dialog-header,
      html.pi-enh-settings-sidebar-active .settings-dialog-surface > .settings-dialog-header {
        position: relative !important;
        display: flex !important;
        flex-direction: row !important;
        align-items: center !important;
        justify-content: space-between !important;
        width: 100% !important;
        max-width: 100% !important;
        min-width: 0 !important;
        height: 52px !important;
        min-height: 52px !important;
        max-height: 52px !important;
        padding: 0 14px 0 16px !important;
        margin: 0 !important;
        border-right: none !important;
        border-bottom: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08)) !important;
        background: var(--bg-panel, rgba(24, 24, 27, 0.94)) !important;
        backdrop-filter: blur(16px) !important;
        -webkit-backdrop-filter: blur(16px) !important;
        box-sizing: border-box !important;
        gap: 10px !important;
        overflow: visible !important;
      }

      /* 3. 移动端“设置”主标题 */
      .settings-dialog-title,
      html.pi-enh-settings-sidebar-active .settings-dialog-title {
        display: inline-flex !important;
        align-items: center !important;
        font-size: 15px !important;
        font-weight: 700 !important;
        letter-spacing: -0.01em !important;
        color: var(--text, #f8fafc) !important;
        height: auto !important;
        min-height: auto !important;
        padding: 0 !important;
        margin: 0 !important;
        border: none !important;
        flex-shrink: 0 !important;
      }

      /* 4. 分类选择下拉胶囊 Modern Capsule Picker 美化 (告别原生生硬灰框) */
      .settings-mobile-section-picker {
        display: block !important;
        flex: 1 1 auto !important;
        max-width: 220px !important;
        min-width: 0 !important;
        height: 32px !important;
        line-height: 30px !important;
        margin: 0 4px 0 0 !important;
        padding: 0 28px 0 12px !important;
        border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14)) !important;
        border-radius: 999px !important;
        background-color: var(--bg-selected, rgba(255, 255, 255, 0.06)) !important;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2394a3b8' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") !important;
        background-repeat: no-repeat !important;
        background-position: right 10px center !important;
        background-size: 12px 12px !important;
        color: var(--text, #f8fafc) !important;
        font-family: inherit !important;
        font-size: 13.5px !important;
        font-weight: 550 !important;
        outline: none !important;
        cursor: pointer !important;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2) !important;
        transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease !important;
        -webkit-appearance: none !important;
        appearance: none !important;
        text-overflow: ellipsis !important;
        white-space: nowrap !important;
      }
      .settings-mobile-section-picker:hover {
        background-color: var(--bg-hover, rgba(255, 255, 255, 0.10)) !important;
        border-color: rgba(255, 255, 255, 0.22) !important;
      }
      .settings-mobile-section-picker:focus-visible {
        border-color: var(--accent, #6366f1) !important;
        box-shadow: 0 0 0 2px var(--accent-subtle, rgba(99, 102, 241, 0.28)) !important;
      }

      /* 5. 关闭按钮精致对齐 */
      .settings-dialog-close,
      html.pi-enh-settings-sidebar-active .settings-dialog-close {
        position: relative !important;
        top: auto !important;
        right: auto !important;
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        width: 30px !important;
        height: 30px !important;
        min-width: 30px !important;
        min-height: 30px !important;
        border-radius: 8px !important;
        border: none !important;
        background: transparent !important;
        color: var(--text-muted, #94a3b8) !important;
        margin: 0 0 0 auto !important;
        padding: 0 !important;
        cursor: pointer !important;
        flex-shrink: 0 !important;
        transition: background-color 0.15s ease, color 0.15s ease !important;
      }
      .settings-dialog-close:hover {
        background: var(--bg-hover, rgba(255, 255, 255, 0.10)) !important;
        color: var(--text, #f8fafc) !important;
      }

      /* 6. 直屏手机下隐藏与顶部选择器重复的内容区一级面板大标题 (如“常规”)，消除拥挤与重复感 */
      .settings-general-title {
        display: none !important;
      }
      .settings-general {
        padding: 12px 14px 28px !important;
      }
      .settings-general-section:first-of-type {
        margin-top: 4px !important;
      }
    }
  `;
