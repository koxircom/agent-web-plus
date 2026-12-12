/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Lazy-loaded core UI notification copy button, visibility suppression,
 * toast manager, quota-aware localStorage writer, and clipboard helper
 * extracted from module 01.
 */

export function safeSetLocalStorage(key: string, value: string, storageArg?: any): boolean {
  const storage = storageArg ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch (e: any) {
    if (e && (e.name === "QuotaExceededError" || e.code === 22 || e.number === -2147024882)) {
      try {
        for (let i = storage.length - 1; i >= 0; i--) {
          const k = storage.key(i);
          if (k && (k.startsWith("pi-enh-tmp:") || k.startsWith("draft-temp-") || k.startsWith("pi-enh-log:"))) {
            storage.removeItem(k);
          }
        }
        storage.setItem(key, value);
        return true;
      } catch {}
    }
    return false;
  }
}

export function createCoreUiRuntime(deps: {
  window?: any;
  document?: any;
  addManagedTimeout: (fn: () => void, ms: number) => any;
  clearManagedTimeout: (id: any) => void;
  recordNotificationEvent: (msg: string, level: string, channel: string, settingId: string) => boolean;
  isNotificationCenterEnabled: () => boolean;
  isNotificationEnabled: (id: string) => boolean;
  classifyNotification: (msg: string, type: string, source: string) => string;
  getNativeNoticeType: (node: any) => string;
  nativeNotificationPolicy: () => any;
  isHardIgnoredNativeReactElement?: (el: any) => boolean;
  syncApprovalSound?: () => void;
  syncDesktopAttention?: () => void;
  activeCleanups?: Array<() => void>;
}) {
  const doc = deps.document ?? (typeof document !== "undefined" ? document : null);
  let toastEl: any = null;
  let toastTimer: any = null;
  let toastRemoveTimer: any = null;

  function dismissToast(immediate = false): void {
    if (toastTimer) {
      deps.clearManagedTimeout(toastTimer);
      toastTimer = null;
    }
    if (toastRemoveTimer) {
      clearTimeout(toastRemoveTimer);
      toastRemoveTimer = null;
    }
    if (!toastEl) return;
    const el = toastEl;
    toastEl = null;
    el.classList?.remove?.("show");
    if (immediate) {
      try { el.remove(); } catch {}
    } else {
      toastRemoveTimer = setTimeout(() => {
        try { el.remove(); } catch {}
      }, 220);
    }
  }

  function showToast(message: string, iconSvg?: string, durationMs?: number, settingId = "enhancement-toast"): void {
    if (!doc || !deps.recordNotificationEvent(message, "info", "toast", settingId)) return;
    for (const orphan of doc.querySelectorAll(".pi-enh-toast")) {
      try { orphan.remove(); } catch {}
    }
    if (toastTimer) {
      deps.clearManagedTimeout(toastTimer);
      toastTimer = null;
    }
    if (toastRemoveTimer) {
      clearTimeout(toastRemoveTimer);
      toastRemoveTimer = null;
    }

    toastEl = doc.createElement("div");
    toastEl.className = "pi-enh-toast";
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    toastEl.style.position = "fixed";
    toastEl.style.top = "16px";
    toastEl.style.left = "50%";
    toastEl.style.zIndex = "100000";

    const msgStr = String(message || "");
    const isErrorMsg = /失败|错误|异常|超时|无法|拒绝|拦截|未通过/.test(msgStr);
    const isLoadingMsg = !isErrorMsg && !/完成|成功|已/.test(msgStr) && /正在|下载|更新中|加载中|刷新中|连接中|同步中/.test(msgStr);
    const defaultCheck = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    const errorIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
    const loadingIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--accent, #f4f4f5)" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite"/></path></svg>`;
    const resolvedIcon = iconSvg || (isErrorMsg ? errorIcon : isLoadingMsg ? loadingIcon : defaultCheck);
    if (isErrorMsg) toastEl.setAttribute("data-toast-level", "error");
    else if (isLoadingMsg) toastEl.setAttribute("data-toast-level", "loading");
    toastEl.innerHTML = `${resolvedIcon}<span data-pi-enh-toast-text>${message}</span><button type="button" class="pi-enh-toast-dismiss" data-pi-enh-toast-dismiss aria-label="关闭提示" title="关闭">×</button>`;
    toastEl.querySelector("[data-pi-enh-toast-dismiss]")?.addEventListener("click", () => dismissToast(false));
    doc.body?.appendChild(toastEl);

    void toastEl.offsetWidth;
    toastEl.classList?.add?.("show");

    const defaultDuration = isErrorMsg ? 4200 : isLoadingMsg ? 15000 : 2400;
    const duration = typeof durationMs === "number" && Number.isFinite(durationMs) ? Math.max(0, durationMs) : defaultDuration;
    if (toastTimer) deps.clearManagedTimeout(toastTimer);
    toastTimer = deps.addManagedTimeout(() => dismissToast(false), duration);
  }

  const QUEUE_WARN_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`;

  function showQueueSecurityWarningToast(message = "队列未改动：安全接口待维护安装，暂不能编辑、删除或提升"): void {
    const previousToast = toastEl;
    showToast(message, QUEUE_WARN_ICON, 3200);
    if (toastEl && toastEl !== previousToast) {
      toastEl.style.width = "max-content";
      toastEl.style.maxWidth = "calc(100vw - 32px)";
      toastEl.style.boxSizing = "border-box";
      const icon = toastEl.querySelector("svg");
      if (icon) icon.style.flexShrink = "0";
    }
  }

  async function copyText(text: string, successMsg: string): Promise<void> {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else if (doc) {
        const ta = doc.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        doc.body.appendChild(ta);
        ta.select();
        doc.execCommand("copy");
        doc.body.removeChild(ta);
      }
      showToast(successMsg);
    } catch (e: any) {
      showToast("复制失败: " + (e?.message || e));
    }
  }

  function ensureNoticeCopyButton(node: any): void {
    if (!doc || !node || node.matches?.('[data-pi-native-notice="true"]') || node.querySelector?.("[data-pi-notice-copy]")) return;
    const textSpan = node.querySelector?.("span[tabindex]") || node.querySelector?.(":scope > span:nth-of-type(2)");
    const rawText = (textSpan ? textSpan.textContent : node.textContent || "").trim();
    if (!rawText) return;
    if (textSpan) textSpan.style.flex = "1 1 auto";

    const copyBtn = doc.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "notice-copy-btn";
    copyBtn.setAttribute("data-pi-notice-copy", "true");
    copyBtn.setAttribute("title", "复制内容");
    copyBtn.setAttribute("aria-label", "复制内容");
    copyBtn.style.cssText =
      "display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;align-self:flex-start;margin-top:14px;margin-left:4px;padding:4px 8px;gap:4px;border-radius:6px;border:1px solid color-mix(in srgb, var(--border, #3f3f46) 65%, transparent);background:rgba(255,255,255,0.06);color:var(--text-muted, #a1a1aa);font-size:12px;line-height:1;cursor:pointer;user-select:none;-webkit-tap-highlight-color:transparent;transition:all 0.15s ease;";
    copyBtn.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><span style="font-size:11px;">复制</span>';

    node.addEventListener(
      "touchstart",
      () => {
        node.dataset.piTouchActive = "true";
      },
      { passive: true },
    );

    copyBtn.addEventListener("click", async (e: any) => {
      e.stopPropagation();
      e.preventDefault();
      const textToCopy = (textSpan ? textSpan.textContent : rawText).trim();
      copyBtn.innerHTML =
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg><span style="font-size:11px;color:#22c55e;">已复制</span>';
      copyBtn.style.background = "rgba(34, 197, 94, 0.15)";
      copyBtn.style.borderColor = "rgba(34, 197, 94, 0.4)";
      copyBtn.style.color = "#22c55e";
      await copyText(textToCopy, "已复制报错信息至剪贴板");
      setTimeout(() => {
        if (copyBtn.isConnected) {
          copyBtn.innerHTML =
            '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><span style="font-size:11px;">复制</span>';
          copyBtn.style.background = "rgba(255,255,255,0.06)";
          copyBtn.style.borderColor = "color-mix(in srgb, var(--border, #3f3f46) 65%, transparent)";
          copyBtn.style.color = "var(--text-muted, #a1a1aa)";
        }
      }, 1800);
    });

    node.appendChild(copyBtn);
  }

  function processNativeNotice(node: any): void {
    if (!node?.matches?.(".notice-shelf-item")) return;
    if (deps.isHardIgnoredNativeReactElement?.(node)) return;
    if (node.matches?.('[data-pi-native-notice="true"]') && deps.nativeNotificationPolicy()) return;
    ensureNoticeCopyButton(node);
    if (node.dataset.piEnhNotificationProcessed === "true") return;
    if (!deps.isNotificationCenterEnabled()) {
      if (node.hasAttribute("data-pi-enh-notification-suppressed")) node.removeAttribute("data-pi-enh-notification-suppressed");
      return;
    }
    const textSpan = node.querySelector?.("span[tabindex]") || node.querySelector?.(":scope > span:nth-of-type(2)");
    const message = (textSpan ? textSpan.textContent : node.textContent || "").trim();
    if (!message) return;
    const type = deps.getNativeNoticeType(node);
    const settingId = deps.classifyNotification(message, type, "native");
    node.dataset.piEnhNotificationProcessed = "true";
    node.dataset.piEnhNotificationSetting = settingId;
    deps.recordNotificationEvent(message, type, "native", settingId);
    const shouldSuppress = !deps.isNotificationEnabled(settingId);
    if (shouldSuppress) {
      if (node.getAttribute("data-pi-enh-notification-suppressed") !== "true") {
        node.setAttribute("data-pi-enh-notification-suppressed", "true");
      }
    } else if (node.hasAttribute("data-pi-enh-notification-suppressed")) {
      node.removeAttribute("data-pi-enh-notification-suppressed");
    }
  }

  function applyNotificationVisibility(): void {
    if (!doc) return;
    const centerEnabled = deps.isNotificationCenterEnabled();
    for (const node of doc.querySelectorAll(".notice-shelf-item")) {
      if (node.matches?.('[data-pi-native-notice="true"]') && deps.nativeNotificationPolicy()) continue;
      const settingId = node.dataset.piEnhNotificationSetting || deps.classifyNotification(node.textContent || "", deps.getNativeNoticeType(node), "native");
      node.dataset.piEnhNotificationSetting = settingId;
      const shouldSuppress = centerEnabled && !deps.isNotificationEnabled(settingId);
      if (shouldSuppress) {
        if (node.getAttribute("data-pi-enh-notification-suppressed") !== "true") {
          node.setAttribute("data-pi-enh-notification-suppressed", "true");
        }
      } else if (node.hasAttribute("data-pi-enh-notification-suppressed")) {
        node.removeAttribute("data-pi-enh-notification-suppressed");
      }
    }
    if (!deps.isNotificationEnabled("enhancement-toast")) dismissToast(true);
    deps.syncApprovalSound?.();
    deps.syncDesktopAttention?.();
  }

  deps.activeCleanups?.push(() => dismissToast(true));

  return {
    dismissToast,
    showToast,
    showQueueSecurityWarningToast,
    copyText,
    ensureNoticeCopyButton,
    processNativeNotice,
    applyNotificationVisibility,
  };
}


export const NOTIFICATION_SETTINGS_STORAGE_KEY = "pi-enh-notification-settings-v1";
export const NOTIFICATION_HISTORY_STORAGE_KEY = "pi-enh-notification-history-v1";
export const NOTIFICATION_HISTORY_LIMIT = 100;
export const NOTIFICATION_CHANNELS = [
  { id: "session-title", name: "会话标题自动提炼", desc: "会话标题被 AI 自动提炼并修改时提示。", group: "日常提示", defaultEnabled: false },
  { id: "mcp", name: "MCP 工具与连接提示", desc: "MCP 工具注册、重新加载、连接失败或配置错误提示。", group: "日常提示", defaultEnabled: false },
  { id: "native-info", name: "普通信息提示", desc: "其他普通信息级别的扩展通知。", group: "日常提示", defaultEnabled: false },
  { id: "native-success", name: "成功提示", desc: "操作成功或服务完成时的成功通知。", group: "日常提示", defaultEnabled: true },
  { id: "native-warning", name: "警告提示", desc: "服务或配置告警类的警告通知。", group: "异常与安全", defaultEnabled: true },
  { id: "native-error", name: "错误提示", desc: "故障与异常类的错误提示，建议保持开启。", group: "异常与安全", defaultEnabled: true },
  { id: "security-guard", name: "安全拦截与防护", desc: "WSL、NAS、Pi Web 重启及超时看门狗等高危操作拦截提示。", group: "异常与安全", defaultEnabled: true },
  { id: "enhancement-toast", name: "网页增强操作提示", desc: "复制、归档、缓存、插件切换等网页操作的轻量提示。", group: "网页提醒", defaultEnabled: true },
  { id: "attention-sound", name: "审批提示音", desc: "后台任务等待人工处理时播放提示音。", group: "后台任务", defaultEnabled: true },
  { id: "attention-desktop", name: "桌面待处理通知", desc: "后台任务需要处理时发送浏览器/系统桌面通知。", group: "后台任务", defaultEnabled: false },
];

export function createNotificationRuntimeController(deps: {
  window?: any;
  document?: any;
  localStorage?: Storage | null;
  isDisposed: () => boolean;
  isPluginEnabled?: (id: string) => boolean;
  isHardIgnoredNativeReactElement?: (el: any) => boolean;
  addManagedListener: (t: any, e: string, h: any, o?: any) => void;
  addManagedTimeout: (fn: () => void, ms: number) => any;
  showToast: (msg: string, icon?: any, ms?: number) => void;
  getCoreUiRuntime: () => any;
}) {
  let notificationSettings: Record<string, boolean> | null = null;
  const win = () => deps.window || (typeof window !== "undefined" ? window : null);
  const doc = () => deps.document || (typeof document !== "undefined" ? document : null);
  const storage = () => deps.localStorage ?? (typeof localStorage !== "undefined" ? localStorage : null);

  function nativeNotificationPolicy() {
    const policy = win()?.__PI_NATIVE_NOTIFICATION_POLICY__;
    return policy?.version === 1 ? policy : null;
  }

  function getNotificationDefaults(): Record<string, boolean> {
    return Object.fromEntries(NOTIFICATION_CHANNELS.map((item) => [item.id, item.defaultEnabled]));
  }

  function readNotificationSettings(): Record<string, boolean> {
    const native = nativeNotificationPolicy();
    if (native && typeof native.getSettings === "function") return native.getSettings();
    if (notificationSettings) return notificationSettings;
    const defaults = getNotificationDefaults();
    try {
      const raw = storage()?.getItem?.(NOTIFICATION_SETTINGS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && parsed.schemaVersion === 1 && parsed.channels) {
        for (const item of NOTIFICATION_CHANNELS) {
          if (typeof parsed.channels[item.id] === "boolean") defaults[item.id] = parsed.channels[item.id];
        }
      }
    } catch {}
    notificationSettings = defaults;
    try {
      storage()?.setItem?.(NOTIFICATION_SETTINGS_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, channels: notificationSettings }));
    } catch {}
    return notificationSettings;
  }

  function writeNotificationSettings(): void {
    try {
      storage()?.setItem?.(NOTIFICATION_SETTINGS_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, channels: readNotificationSettings() }));
    } catch {}
  }

  function getNotificationChannel(id: string) {
    return NOTIFICATION_CHANNELS.find((item) => item.id === id) || null;
  }

  function isNotificationEnabled(id: string): boolean {
    const channel = getNotificationChannel(id);
    if (!channel) return true;
    return readNotificationSettings()[id] !== false;
  }

  function classifyNotification(message: string, type = "info", channel = "native"): string {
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

  function readNotificationHistory(): any[] {
    const native = nativeNotificationPolicy();
    if (native && typeof native.getHistory === "function") return native.getHistory();
    try {
      const parsed = JSON.parse(storage()?.getItem?.(NOTIFICATION_HISTORY_STORAGE_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeNotificationHistory(items: any[]): void {
    try {
      storage()?.setItem?.(NOTIFICATION_HISTORY_STORAGE_KEY, JSON.stringify(items.slice(0, NOTIFICATION_HISTORY_LIMIT)));
    } catch {}
  }

  function recordNotificationEvent(message: string, type = "info", channel = "native", explicitId: string | null = null): void {
    const native = nativeNotificationPolicy();
    if (native && typeof native.recordEvent === "function") {
      native.recordEvent(message, type, channel, explicitId);
      return;
    }
    const text = String(message || "").trim();
    if (!text) return;
    const id = explicitId || classifyNotification(text, type, channel);
    const items = readNotificationHistory();
    const now = Date.now();
    const head = items[0];
    if (head && head.message === text && head.type === type && head.settingId === id && now - head.ts < 3000) return;
    items.unshift({ ts: now, type, channel, settingId: id, suppressed: !isNotificationEnabled(id), message: text });
    writeNotificationHistory(items);
  }

  function isNotificationCenterEnabled(): boolean {
    const native = nativeNotificationPolicy();
    if (native && typeof native.isCenterEnabled === "function") return native.isCenterEnabled();
    return typeof deps.isPluginEnabled === "function" ? deps.isPluginEnabled("notification-center") : true;
  }

  function getNativeNoticeType(node: any): string {
    if (!node) return "info";
    if (node.classList?.contains?.("error")) return "error";
    if (node.classList?.contains?.("warning")) return "warning";
    if (node.classList?.contains?.("success")) return "success";
    return "info";
  }

  function setNotificationEnabled(id: string, enabled: boolean): boolean {
    const channel = getNotificationChannel(id);
    if (!channel) return false;
    const settings = readNotificationSettings();
    settings[id] = Boolean(enabled);
    writeNotificationSettings();
    deps.getCoreUiRuntime()?.applyNotificationVisibility?.();
    return settings[id];
  }

  function clearNotificationHistory(): void {
    try { storage()?.removeItem?.(NOTIFICATION_HISTORY_STORAGE_KEY); } catch {}
  }

  function scanNativeNotices(root?: any): void {
    const d = doc();
    const scope = root && root.querySelectorAll ? root : d;
    const runtime = deps.getCoreUiRuntime();
    if (!runtime || !scope?.querySelectorAll) return;
    if (scope.matches?.(".notice-shelf-item")) runtime.processNativeNotice(scope);
    for (const item of scope.querySelectorAll(".notice-shelf-item")) runtime.processNativeNotice(item);
  }

  function initNotificationCapture(): void {
    const d = doc();
    const w = win();
    deps.getCoreUiRuntime()?.applyNotificationVisibility?.();
    scanNativeNotices(d);
    if (w) {
      deps.addManagedListener(w, "storage", (e: any) => {
        if (e.key === NOTIFICATION_SETTINGS_STORAGE_KEY) {
          notificationSettings = null;
          deps.getCoreUiRuntime()?.applyNotificationVisibility?.();
        }
      });
    }
  }

  return {
    NOTIFICATION_CHANNELS,
    nativeNotificationPolicy,
    getNotificationDefaults,
    readNotificationSettings,
    writeNotificationSettings,
    getNotificationChannel,
    isNotificationEnabled,
    classifyNotification,
    readNotificationHistory,
    writeNotificationHistory,
    recordNotificationEvent,
    isNotificationCenterEnabled,
    getNativeNoticeType,
    setNotificationEnabled,
    clearNotificationHistory,
    scanNativeNotices,
    initNotificationCapture,
  };
}

export interface NativeCoreUiEngineApi {
  createNotificationRuntimeController: typeof createNotificationRuntimeController;
  NOTIFICATION_CHANNELS: typeof NOTIFICATION_CHANNELS;
  safeSetLocalStorage: typeof safeSetLocalStorage;
  createCoreUiRuntime: typeof createCoreUiRuntime;
}

export function createNativeCoreUiEngine(): NativeCoreUiEngineApi {
  return {
    createNotificationRuntimeController,
    NOTIFICATION_CHANNELS,
    safeSetLocalStorage,
    createCoreUiRuntime,
  };
}

export function installNativeCoreUiEngine(): NativeCoreUiEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as any;
  const api = win.__PI_ENH_CORE_UI_ENGINE__ || createNativeCoreUiEngine();
  win.__PI_ENH_CORE_UI_ENGINE__ = api;
  try {
    win.dispatchEvent(new CustomEvent("pi-enh-core-ui-ready", { detail: api }));
  } catch {}
  return api;
}
