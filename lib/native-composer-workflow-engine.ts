/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Lazy-loaded quick-actions config/turn parser, attachment file helpers,
 * composer mode status text sanitizer, and mobile/focus/search shortcuts
 * extracted from enhancement module 05.
 */

import { matchConservativeQuickReplyFromText as fallbackMatchConservativeQuickReplyFromText } from "./native-composer-enhancements.ts";

export const QUICK_ACTIONS_BRIDGE_URL = "http://127.0.0.1:30149/quick-actions";
export const QUICK_ACTIONS_STORAGE_KEY = "pi-enh-ai-quick-actions-v1";
export const QUICK_ACTIONS_DRAFT_STORAGE_KEY = "pi-enh-ai-quick-actions-draft-v1";
export const QUICK_ACTIONS_TOOL_NAME = "select_quick_action";
export const QUICK_ACTIONS_MAX_ITEMS = 12;
export const QUICK_ACTION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const ALLOWED_COMPOSER_MODE_KEYS = new Set([
  "version", "mode", "goal", "toolsBeforePlan", "pausePending", "paused", "goalElapsedMs", "goalActiveSinceMs",
]);

export const DEFAULT_QUICK_ACTIONS_CONFIG = {
  schemaVersion: 1,
  revision: 1,
  enabled: true,
  actions: [
    {
      id: "install-production",
      label: "安装到正式版",
      message: "安装到正式版",
      condition: "测试版、候选版或临时环境已经验证完成，但正式版或生产环境尚未更新，可以进入正式发布阶段。",
      mode: "send",
      priority: 100,
      enabled: true,
    },
    {
      id: "start-implementation",
      label: "开始实施",
      message: "开始实施",
      condition: "方案已经明确并等待用户批准，可以开始实施。",
      mode: "send",
      priority: 50,
      enabled: true,
    },
  ],
};

export const TEXT_FILE_EXTS = new Set([
  "js","jsx","mjs","cjs","ts","tsx","py","pyw","rs","go","java","c","cpp","cxx","cc","h","hpp","hxx","cs","php","rb","swift","kt","kts","scala","clj","cljs","ex","exs","erl","hrl","lua","pl","pm","sh","bash","zsh","fish","bat","cmd","ps1","psm1","vbs","awk","sed","html","htm","xhtml","vue","svelte","astro","css","scss","sass","less","styl","json","jsonl","jsonc","yaml","yml","toml","ini","conf","config","cfg","env","xml","svg","sql","graphql","gql","prisma","md","markdown","mdx","txt","log","rtf","tex","diff","patch","csv","tsv","dockerfile","makefile","gemfile","pipfile","procfile",
]);
export const VIDEO_FILE_EXTS = new Set(["mp4","m4v","mov","webm","mkv","avi","flv","wmv","3gp","ogv","mpeg","mpg","m2ts","mts"]);

export function cloneQuickAction(a: any) {
  return { id: a.id, label: a.label, message: a.message, condition: a.condition, mode: a.mode, priority: a.priority, enabled: a.enabled };
}
export function cloneQuickActionsConfig(c: any) {
  return { schemaVersion: 1, revision: c.revision, enabled: c.enabled, actions: c.actions.map(cloneQuickAction) };
}
export function normalizeQuickAction(value: any) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const allowed = ["id", "label", "message", "condition", "mode", "priority", "enabled"];
  const keys = Object.keys(value);
  const valid = (t: any, max: number) => typeof t === "string" && Boolean(t.trim()) && [...t].length <= max;
  if (keys.length !== allowed.length || keys.some((k) => !allowed.includes(k))) return null;
  if (!valid(value.id, 64) || !QUICK_ACTION_ID_RE.test(value.id) || !valid(value.label, 24) || !valid(value.message, 200) || !valid(value.condition, 500)) {
    return null;
  }
  if ((value.mode !== "send" && value.mode !== "fill") || !Number.isSafeInteger(value.priority) || typeof value.enabled !== "boolean") return null;
  return cloneQuickAction(value);
}
export function normalizeQuickActionsConfig(value: any) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.schemaVersion !== 1 || typeof value.enabled !== "boolean" || !Number.isSafeInteger(value.revision) || value.revision < 0) return null;
  if (!Array.isArray(value.actions) || value.actions.length > QUICK_ACTIONS_MAX_ITEMS) return null;
  const seen = new Set<string>();
  const actions: any[] = [];
  for (const candidate of value.actions) {
    const a = normalizeQuickAction(candidate);
    if (!a || seen.has(a.id)) return null;
    seen.add(a.id);
    actions.push(a);
  }
  return { schemaVersion: 1, revision: value.revision, enabled: value.enabled, actions };
}

export function extractNormalText(content: any): string {
  if (typeof content === "string") return content.trim();
  return Array.isArray(content)
    ? content.filter((b: any) => b && b.type === "text" && typeof b.text === "string").map((b: any) => b.text.trim()).filter(Boolean).join("\n")
    : "";
}

export function matchConservativeQuickReplyFromText(rawText: string, config: any, options: any = {}) {
  const win = typeof window !== "undefined" ? (window as any) : null;
  const fn = win?.__PI_NATIVE_COMPOSER_ENHANCEMENTS__?.matchConservativeQuickReplyFromText
    ?? win?.__PI_ENH_NATIVE_QUICK_REPLY__?.matchConservativeQuickReplyFromText;
  return typeof fn === "function"
    ? fn(rawText, config, options)
    : fallbackMatchConservativeQuickReplyFromText(rawText, config, options);
}

export function parseQuickActionTurnMessages(messages: any[], entryIds: any[] = [], config: any = null, _currentSid: string | null = null) {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const lastUserIdx = messages.findLastIndex((m) => m?.role === "user");
  const lastAssistantIdx = messages.findLastIndex((m) => m?.role === "assistant");
  if (lastAssistantIdx === -1 || lastAssistantIdx < lastUserIdx) return null;
  let turnStart = 0;
  for (let i = lastUserIdx; i >= 0; i--) {
    if (messages[i]?.role === "user") turnStart = i;
    else if (messages[i]?.role === "assistant") break;
  }
  const turnAssistantEntryId = entryIds[lastAssistantIdx] || messages[lastAssistantIdx]?.id || null;
  const toolCalls = new Map<string, any>();
  for (let i = turnStart; i < messages.length; i++) {
    const msg = messages[i];
    if (msg?.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const b of msg.content) {
      if (b?.type === "toolCall" && (b.name || b.toolName) === QUICK_ACTIONS_TOOL_NAME && b.id) toolCalls.set(b.id, b);
    }
  }
  for (let i = messages.length - 1; i >= turnStart; i--) {
    const msg = messages[i];
    if (msg?.role !== "toolResult" || (msg.toolName || msg.name) !== QUICK_ACTIONS_TOOL_NAME) continue;
    const d = msg.details && typeof msg.details === "object" ? msg.details : msg.message?.details;
    if (msg.isError || !d || d.ok !== true) continue;
    const action = normalizeQuickAction(d.action);
    if (!action || (msg.toolCallId && !toolCalls.has(msg.toolCallId))) continue;
    return { schemaVersion: 1, revision: d.revision, action, reason: String(d.reason || ""), assistantEntryId: turnAssistantEntryId };
  }
  const lastMsg = messages[lastAssistantIdx];
  if (config?.enabled && lastMsg && !["error", "aborted", "toolUse"].includes(lastMsg.stopReason)) {
    const fallback = matchConservativeQuickReplyFromText(extractNormalText(lastMsg.content), config, { awaitingUserReply: true });
    if (fallback) {
      return {
        schemaVersion: 1,
        revision: config.revision || 1,
        action: fallback,
        reason: "Conservative fallback match",
        assistantEntryId: turnAssistantEntryId,
        source: fallback.source || "fallback-text",
      };
    }
  }
  return null;
}

export function isVideoFile(fileOrName: any, mimeType?: string): boolean {
  const mime = typeof mimeType === "string" ? mimeType.trim().toLowerCase() : String(fileOrName?.type || "").trim().toLowerCase();
  if (mime.startsWith("video/")) return true;
  const ext = String(typeof fileOrName === "string" ? fileOrName : fileOrName?.name || "").trim().toLowerCase().split(/[?#]/)[0].split(/[\\/]/).pop()?.split(".").pop() || "";
  return Boolean(ext && VIDEO_FILE_EXTS.has(ext));
}

export function isTextFile(file: any): boolean {
  if (!file || String(file.type || "").toLowerCase().startsWith("video/")) return false;
  const base = String(file.name || "").trim().toLowerCase().split(/[\\/]/).pop() || "";
  if (base === "dockerfile" || base.startsWith("dockerfile.") || base === "makefile" || base === "gnumakefile" || base.startsWith(".env") || base.startsWith(".git") || base === "license" || base === "cname") {
    return true;
  }
  const ext = base.includes(".") ? base.split(".").pop() : "";
  if (ext && VIDEO_FILE_EXTS.has(ext)) return false;
  return Boolean(
    (ext && TEXT_FILE_EXTS.has(ext)) ||
      (file.type && (file.type.startsWith("text/") || ["application/json", "application/javascript", "application/xml", "image/svg+xml"].includes(file.type))),
  );
}

export function getLanguageForFilename(filename: string): string {
  const ext = String(filename || "").toLowerCase().split(".").pop() || "";
  return ({
    js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx", py: "python",
    rs: "rust", go: "go", java: "java", c: "c", cpp: "cpp", h: "c", cs: "csharp", php: "php", rb: "ruby", swift: "swift",
    kt: "kotlin", sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", html: "html", htm: "html", css: "css",
    scss: "scss", json: "json", yaml: "yaml", yml: "yaml", toml: "toml", xml: "xml", svg: "xml", sql: "sql",
    md: "markdown", markdown: "markdown", csv: "csv",
  } as Record<string, string>)[ext] || "text";
}

export function formatTextFileSnippet(filename: string, content: string): string {
  return `### \`${filename}\`\n\`\`\`${getLanguageForFilename(filename)}\n${content}\n\`\`\``;
}

export function cleanupSessionUploadedFiles(sessionId: string, storageKey: string, storageArg?: any): void {
  if (!sessionId) return;
  const storage = storageArg ?? (typeof localStorage !== "undefined" ? localStorage : null);
  try {
    const store = JSON.parse(storage?.getItem?.(storageKey) || "{}");
    if (store[sessionId]) {
      delete store[sessionId];
      storage?.setItem?.(storageKey, JSON.stringify(store));
    }
  } catch {}
}

export function isNativeImagePreviewTrigger(el: any): boolean {
  return Boolean(el?.tagName?.toLowerCase() === "button" && el.getAttribute?.("data-pi-native-image-owner") === "true");
}

export function unwrapNativeImagePreviewTarget(el: any): any {
  return el?.tagName?.toLowerCase() === "button" && isNativeImagePreviewTrigger(el) ? el.querySelector?.("img") || el : el;
}

export function isComposerAttachmentImage(el: any): boolean {
  if (!el || el.tagName?.toLowerCase() !== "img") return false;
  let p = el.parentElement;
  while (p) {
    const tag = p.tagName?.toLowerCase() || "";
    const cls = typeof p.className === "string" ? p.className : "";
    if (tag === "dialog" || tag === "pre" || tag === "code" || (tag === "button" && (p !== el.parentElement || !isNativeImagePreviewTrigger(p)))) {
      return false;
    }
    if (cls.includes("chat-message") || cls.includes("markdown-body") || p.hasAttribute?.("data-message-role") || p.hasAttribute?.("data-message-id") || cls.includes("right-panel-container") || p.id === "file-panel") {
      return false;
    }
    if (p.hasAttribute?.("data-pi-native-composer-host") || p.tagName?.toLowerCase() === "attachment-tile" || cls.includes("attachment") || cls.includes("chat-input") || cls.includes("composer")) {
      return true;
    }
    p = p.parentElement;
  }
  return false;
}

export function historyImageBase64ByteLength(data: any): number {
  const s = String(data || "");
  if (!s) return 0;
  return Math.floor(((s.length - (s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0)) * 3) / 4);
}

export function parseHistoryImageDataUrl(source: any, maxBytes: number): { mimeType: string; data: string } | null {
  const m = String(source || "").match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  const mimeType = m[1].toLowerCase();
  return mimeType.includes("svg") || historyImageBase64ByteLength(m[2]) > maxBytes ? null : { mimeType, data: m[2] };
}

export function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("无法读取图片文件内容"));
    reader.readAsDataURL(blob);
  });
}

export function extractTopLevelJsonBlocks(text: string): Array<{ start: number; end: number; raw: string }> {
  if (!text || typeof text !== "string") return [];
  const blocks: Array<{ start: number; end: number; raw: string }> = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === "{") { if (depth === 0) start = i; depth++; }
    else if (ch === "}" && depth > 0 && --depth === 0 && start !== -1) {
      blocks.push({ start, end: i + 1, raw: text.slice(start, i + 1) });
      start = -1;
    }
  }
  return blocks;
}

export function sanitizeGoalInlineText(text: string): string {
  if (!text || typeof text !== "string") return "";
  return text.trim().replace(/\\n/g, "\n").replace(/^[ \t]*>[ \t]*/gm, "").replace(/^[ \t]*&gt;[ \t]*/gm, "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/__([^_]+)__/g, "$1").replace(/_([^_]+)_/g, "$1").replace(/~~([^~]+)~~/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/^[ \t]*#{1,6}[ \t]+/gm, "").replace(/\r?\n+/g, " ").replace(/[ \t]+(?:>|&gt;)[ \t]*/g, " ").replace(/\s{2,}/g, " ").trim();
}

export function cleanupStatusText(text: string): string {
  return !text || typeof text !== "string" ? "" : text.trim().replace(/([|·•,])\s*(?:[|·•,]\s*)+/g, "$1 ").replace(/^[\s|·•,]+/, "").replace(/[\s|·•,]+$/, "").replace(/\s{2,}/g, " ").trim();
}

export function formatComposerModesStatusText(rawText: string, options: any = {}): string {
  if (!rawText || typeof rawText !== "string") return "";
  const blocks = extractTopLevelJsonBlocks(rawText);
  if (!blocks.length) return rawText;
  let matched = false;
  let result = rawText;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    let p: any = null;
    try { p = JSON.parse(b.raw); } catch { continue; }
    if (!p || typeof p !== "object" || Array.isArray(p) || p.version !== 1 || !["normal", "plan", "goal"].includes(p.mode) || Object.keys(p).some((k) => !ALLOWED_COMPOSER_MODE_KEYS.has(k))) {
      continue;
    }
    matched = true;
    const rep = options.hideAll || options.stripForBadge
      ? ""
      : p.mode === "normal"
        ? (options.normalLabel ?? "")
        : p.mode === "plan"
          ? (options.planLabel ?? "计划模式")
          : p.goal && typeof p.goal === "string" && p.goal.trim()
            ? (options.goalPrefix ? `${options.goalPrefix}${sanitizeGoalInlineText(p.goal)}` : `目标: ${sanitizeGoalInlineText(p.goal)}`)
            : (options.goalLabel ?? "目标模式");
    result = result.slice(0, b.start) + rep + result.slice(b.end);
  }
  return matched ? cleanupStatusText(result) : rawText;
}

export function isMobileEnvironmentImpl(getPluginSetting?: (id: string, key: string) => any): boolean {
  try {
    if (typeof window !== "undefined") {
      if (typeof (window as any).__PI_ENH_FORCE_MOBILE__ === "boolean") return (window as any).__PI_ENH_FORCE_MOBILE__;
      if (typeof (window as any).__PI_FORCE_MOBILE__ === "boolean") return (window as any).__PI_FORCE_MOBILE__;
    }
    if (typeof window !== "undefined") {
      let mode = getPluginSetting?.("mobile-enter-newline", "deviceMode") ?? null;
      if (!mode) {
        try {
          const settings = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}")?.settings?.["mobile-enter-newline"];
          mode = settings?.deviceMode ?? settings?.environmentMode ?? null;
        } catch {}
      }
      if (!mode) {
        try {
          mode = localStorage.getItem("pi-enh-mobile-enter-device-mode")
            ?? localStorage.getItem("pi-enh-device-mode-override");
        } catch {}
      }
      if (mode === "desktop") return false;
      if (mode === "mobile") return true;
    }
    const win = typeof window !== "undefined" ? window : null;
    const hasCoarsePrimary = Boolean(win?.matchMedia?.("(pointer: coarse)")?.matches);
    const hasFinePrimary = Boolean(win?.matchMedia?.("(pointer: fine)")?.matches);
    const hasHover = Boolean(win?.matchMedia?.("(hover: hover)")?.matches);
    const hasTouch = Boolean(win && ("ontouchstart" in win || (navigator?.maxTouchPoints || 0) > 0));
    if (hasCoarsePrimary && !hasFinePrimary && !hasHover && hasTouch) return true;
    const uaData = (navigator as any)?.userAgentData;
    if (uaData && typeof uaData.mobile === "boolean") {
      if (uaData.mobile) return true;
      if (typeof uaData.platform === "string" && ["Windows", "macOS", "Linux", "Chrome OS", "Chromium OS"].includes(uaData.platform)) return false;
    }
    const ua = typeof navigator !== "undefined" ? navigator?.userAgent || "" : "";
    if (/Android.*Mobile|iPhone|iPod|Windows Phone|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return true;
    if (/Windows NT|Macintosh|X11|CrOS/i.test(ua) && !/Mobile|Android|iPhone|iPad/i.test(ua)) return false;
    if (/iPad|Android/i.test(ua)) return true;
    return false;
  } catch {
    return false;
  }
}

export function syncPwaStandaloneStateImpl(): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  const standalone =
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(display-mode: standalone)")?.matches || (window.navigator as any)?.standalone === true || new URLSearchParams(window.location.search).get("pwa") === "1");
  document.documentElement.classList.toggle("pi-pwa-standalone", standalone);
  if (document.body) {
    if (standalone) document.body.setAttribute("data-pwa", "standalone");
    else document.body.removeAttribute("data-pwa");
  }
}


export function createComposerWorkflowController(deps: {
  window?: any;
  document?: any;
  isDisposed: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  showToast: (msg: string, icon?: any, ms?: number) => void;
  readNativeComposerDraft: () => any;
  findComposerTextarea: () => any;
  isMobileEnvironment: () => boolean;
  closeEnhancementsModal?: () => void;
  getEffectiveComposerSessionId: () => string | null;
  getCurrentProjectStatusKey: () => string | null;
  getComposerModesStateMap: () => Map<string, any>;
  getNativeComposerModeStore: () => any;
  setPendingNewComposerMode: (v: any) => void;
  syncComposerModes: () => void;
  syncComposerGoalBar: () => void;
  parseExtensionStatus: (data: any, key: string) => any;
  closeComposerAddMenu: () => void;
  restoreComposerModesBottomStatus: () => void;
  removeComposerGoalBar: () => void;
  dispatchComposerModeChange: (sid?: any) => void;
  isComposerAttachmentImage: (el: any) => boolean;
  replaceComposerImageState: (ctx: any, idx: number, exp: any, rep: any) => boolean;
  appendComposerImageState: (ctx: any, img: any) => boolean;
  parseHistoryImageDataUrl: (s: any) => any;
  readBlobAsDataUrl: (b: any) => Promise<any>;
  isNativeImagePreviewTrigger: (el: any) => boolean;
  unwrapNativeImagePreviewTarget: (el: any) => any;
  historyImageFastPathMaxBytes: number;
  historyImageMaxBytes: number;
}) {
  let activeZoomDialog: any = null;
  let imageEditorOpenGeneration = 0;
  let imageEditorFactory: any = null;
  let imageEditorOpen: any = null;
  let composerModeSwitching = false;
  let composerModeFetchToken = 0;
  let lastImageDblClickPreviewPreference: boolean | null = null;

  const doc = () => deps.document || (typeof document !== "undefined" ? document : null);
  const win = () => deps.window || (typeof window !== "undefined" ? window : null);

  function closeComposerImageZoomModal(): void {
    imageEditorOpenGeneration += 1;
    if (activeZoomDialog) {
      if (typeof activeZoomDialog.__piEnhCleanup === "function") activeZoomDialog.__piEnhCleanup();
      else { try { if (activeZoomDialog.open) activeZoomDialog.close?.(); activeZoomDialog.remove?.(); } catch {} activeZoomDialog = null; }
    }
    const d = doc();
    if (d?.body?.style?.overflow === "hidden") d.body.style.overflow = "";
  }

  function openComposerImageZoomModal(src: string, alt = "图片预览", editContext: any = null, galleryContext: any = null, options: any = null): void {
    if (!src || deps.isDisposed()) return;
    const w = win(), d = doc();
    const generation = ++imageEditorOpenGeneration;
    const apply = (factory: any) => {
      if (deps.isDisposed() || generation !== imageEditorOpenGeneration) return;
      if (imageEditorFactory !== factory) {
        imageEditorFactory = factory;
        imageEditorOpen = factory.create({
          HISTORY_IMAGE_FAST_PATH_MAX_BYTES: deps.historyImageFastPathMaxBytes,
          HISTORY_IMAGE_MAX_BYTES: deps.historyImageMaxBytes,
          appendComposerImageState: deps.appendComposerImageState,
          closeComposerImageZoomModal,
          isMobileEnvironment: deps.isMobileEnvironment,
          parseHistoryImageDataUrl: deps.parseHistoryImageDataUrl,
          readBlobAsDataUrl: deps.readBlobAsDataUrl,
          readNativeComposerDraft: deps.readNativeComposerDraft,
          replaceComposerImageState: deps.replaceComposerImageState,
          showToast: deps.showToast,
          get activeZoomDialog() { return activeZoomDialog; },
          set activeZoomDialog(v: any) { activeZoomDialog = v; },
        });
      }
      imageEditorOpen(src, alt, editContext, galleryContext, options);
    };
    void d;
    if (imageEditorFactory && imageEditorOpen) {
      apply(imageEditorFactory);
      return;
    }
    deps.showToast("图片编辑组件暂时不可用，请刷新后重试", "error");
  }

  function removeComposerImageZoom(): void {
    closeComposerImageZoomModal();
    for (const img of doc()?.querySelectorAll?.(".pi-enh-composer-zoomable-img") || []) {
      img.classList?.remove("pi-enh-composer-zoomable-img");
      if (img.getAttribute?.("title") === "点击放大预览") img.removeAttribute("title");
    }
  }

  function isComposerTaskRunning(): boolean {
    const fs = doc()?.querySelector?.("[data-pi-native-composer-host]");
    return Boolean(fs && Array.from(fs.querySelectorAll?.("button") || []).some((b: any) => {
      const t = String(b.textContent || "").trim().toLowerCase();
      const a = String(b.getAttribute?.("title") || b.getAttribute?.("aria-label") || "").trim().toLowerCase();
      return t === "停止" || t === "stop" || a.includes("停止") || a.includes("stop");
    }));
  }

  function findComposerModelSelectorButton(): any {
    return doc()?.querySelector?.('.model-selector button[aria-haspopup="listbox"], .model-selector > button') || null;
  }

  function restoreRunningModelSwitch(): void {
    const b = findComposerModelSelectorButton();
    if (b && !b.closest?.('[data-pi-native-model-selector="true"]')) b.removeAttribute("data-pi-enh-running-model-switch");
  }

  function syncRunningModelSwitch(): void {
    const b = findComposerModelSelectorButton();
    if (!b || b.closest?.('[data-pi-native-model-selector="true"]')) return;
    if (!deps.isPluginEnabled("running-model-switch") || !isComposerTaskRunning()) b.removeAttribute("data-pi-enh-running-model-switch");
    else b.setAttribute("data-pi-enh-running-model-switch", "true");
  }

  function guardModelSelectorDuringStreaming(event: any): void {
    const d = doc();
    if (d?.querySelector?.('[data-pi-native-model-menu="true"]') || !d?.querySelector?.('div[role="listbox"]')) return;
    if (event?.target && !event.target.isConnected) event.stopPropagation?.();
  }

  async function requestSwitchComposerMode(targetMode: string, targetSessionId?: string): Promise<boolean> {
    if (!["normal", "plan", "goal"].includes(targetMode)) return false;
    deps.findComposerTextarea()?.focus?.();
    const sessionId = targetSessionId || deps.getEffectiveComposerSessionId();
    if (!sessionId) {
      deps.setPendingNewComposerMode(targetMode === "normal" ? null : { mode: targetMode, project: deps.getCurrentProjectStatusKey() });
      deps.syncComposerModes();
      deps.findComposerTextarea()?.focus?.();
      return true;
    }
    if (composerModeSwitching) return false;
    composerModeSwitching = true;
    const modeStore = deps.getNativeComposerModeStore();
    const modeWrite = modeStore?.beginWrite(sessionId);
    let refreshMode = Boolean(modeWrite);
    const w = win();
    try {
      composerModeFetchToken++;
      const res = await w.fetch(`/api/agent/${encodeURIComponent(sessionId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "set_composer_mode", mode: targetMode }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.success !== true) { deps.showToast(data?.error || "模式切换失败，请检查网络后重试", null, 3000); return false; }
      const parsed = deps.parseExtensionStatus(data, "composer-modes"), realMode = parsed?.mode;
      if (parsed?.version !== 1 || data?.success === false || realMode !== targetMode) {
        deps.showToast(`模式切换未生效（当前仍为 ${realMode}），可能状态忙碌或参数受限`, null, 3000);
        return false;
      }
      composerModeFetchToken++;
      const updated: any = { ...parsed, mode: realMode, goal: parsed?.goal, goalKnown: parsed?.goalKnown, goalIdentity: parsed?.goalIdentity, goalStatus: parsed?.goalStatus, pausePending: Boolean(parsed?.pausePending), paused: Boolean(parsed?.paused) };
      if (typeof parsed?.goalElapsedMs === "number") updated.goalElapsedMs = parsed.goalElapsedMs;
      if (typeof parsed?.goalActiveSinceMs === "number") updated.goalActiveSinceMs = parsed.goalActiveSinceMs;
      if (modeStore && modeWrite) refreshMode = !modeStore.finishWrite(modeWrite, updated);
      else deps.getComposerModesStateMap().set(sessionId, updated);
      deps.syncComposerModes();
      deps.syncComposerGoalBar();
      return true;
    } catch {
      deps.showToast("切换模式发生异常，请检查网络", null, 3000);
      return false;
    } finally {
      if (modeStore && modeWrite) modeStore.cancelWrite(modeWrite);
      composerModeSwitching = false;
      if (refreshMode) modeStore.whenWritesSettled(sessionId, () => { if (deps.getEffectiveComposerSessionId() === sessionId) void querySessionModeState(sessionId); });
    }
  }

  async function querySessionModeState(sessionId: string): Promise<void> {
    if (!sessionId) return;
    const token = ++composerModeFetchToken;
    const store = deps.getNativeComposerModeStore();
    const modeRead = store?.beginRead(sessionId);
    const w = win();
    try {
      const res = await w.fetch(`/api/agent/${encodeURIComponent(sessionId)}`, { method: "GET", cache: "no-store", ...(store ? { headers: { "X-Pi-Native-State": "1" } } : {}) });
      if ((!store && token !== composerModeFetchToken) || deps.getEffectiveComposerSessionId() !== sessionId || !res.ok) return;
      const data = await res.json().catch(() => null);
      if ((!store && token !== composerModeFetchToken) || deps.getEffectiveComposerSessionId() !== sessionId) return;
      if (data && data.running === false && !data.state) return;
      const stateObj = data?.state || (data && typeof data === "object" && "extensionStatuses" in data ? data : null);
      const parsed = deps.parseExtensionStatus(stateObj || data, "composer-modes");
      if (parsed?.mode) {
        const updated: any = { ...parsed, mode: parsed.mode, goal: parsed.goal, goalKnown: parsed.goalKnown, goalIdentity: parsed.goalIdentity, goalStatus: parsed.goalStatus, pausePending: Boolean(parsed.pausePending), paused: Boolean(parsed.paused) };
        if (typeof parsed.goalElapsedMs === "number") updated.goalElapsedMs = parsed.goalElapsedMs;
        if (typeof parsed.goalActiveSinceMs === "number") updated.goalActiveSinceMs = parsed.goalActiveSinceMs;
        if (store && modeRead) { if (!store.commitRead(modeRead, updated)) return; }
        else deps.getComposerModesStateMap().set(sessionId, updated);
        deps.syncComposerModes();
        deps.syncComposerGoalBar();
      } else if (!store && stateObj && Array.isArray(stateObj.extensionStatuses)) {
        deps.getComposerModesStateMap().set(sessionId, { mode: "normal" });
        deps.syncComposerModes();
        deps.syncComposerGoalBar();
      }
    } catch {}
  }

  async function requestExitModeWithVerification(sessionId: string): Promise<boolean> {
    if (!sessionId || sessionId !== deps.getEffectiveComposerSessionId()) return false;
    const confirmed = await requestSwitchComposerMode("normal", sessionId);
    if (confirmed) {
      doc()?.querySelectorAll?.(".pi-enh-composer-modes-disabled-notice")?.forEach?.((el: any) => { try { el.remove(); } catch {} });
      deps.showToast("已成功退出模式并恢复常规权限", null, 2500);
    }
    return confirmed;
  }

  function removeComposerModes(options: any = {}): void {
    doc()?.documentElement?.removeAttribute?.("data-pi-composer-modes-active");
    deps.closeComposerAddMenu();
    deps.restoreComposerModesBottomStatus();
    deps.removeComposerGoalBar();
    doc()?.querySelectorAll?.(".pi-enh-composer-modes-disabled-notice")?.forEach?.((el: any) => { try { el.remove(); } catch {} });
    if (!options.preserveBackgroundNotice && !options.preserveState) {
      deps.getComposerModesStateMap().clear();
      deps.setPendingNewComposerMode(null);
    }
    deps.dispatchComposerModeChange(deps.getEffectiveComposerSessionId());
  }

  function announceImageDblClickPreviewPreference(enabled: boolean): void {
    const next = Boolean(enabled);
    if (lastImageDblClickPreviewPreference === next) return;
    lastImageDblClickPreviewPreference = next;
    try { win()?.dispatchEvent?.(new CustomEvent("pi:image-dblclick-preview-preferences-change", { detail: { enabled: next } })); } catch {}
  }

  function isEligibleDblClickImage(el: any): boolean {
    if (!el || el.tagName?.toLowerCase() !== "img" || deps.isComposerAttachmentImage(el) || el.closest?.("dialog, pre, code")) return false;
    const nw = el.naturalWidth || el.width || 0, nh = el.naturalHeight || el.height || 0, cw = el.clientWidth || 0, ch = el.clientHeight || 0;
    if ((nw > 0 && nw <= 24 && nh > 0 && nh <= 24) || (cw > 0 && cw <= 24 && ch > 0 && ch <= 24)) return false;
    const src = el.currentSrc || el.src || el.getAttribute?.("src") || "";
    return Boolean(src && !(src.startsWith("data:image/svg+xml") && src.length < 100) && !el.hasAttribute?.("data-no-zoom") && !el.hasAttribute?.("data-pi-enh-no-zoom"));
  }

  function collectGalleryImages(target: any) {
    const toItems = (imgs: any[]) => ({
      items: imgs.map((img, i) => ({ src: img.currentSrc || img.src || img.getAttribute("src") || "", alt: img.alt || img.getAttribute("alt") || `第 ${i + 1} 张图片`, domElement: img })),
      initialIndex: imgs.indexOf(target),
    });
    for (const sel of ["#file-panel, .right-panel-container, [data-panel='file']", "[data-message-role], .chat-message, [data-message-id]"]) {
      const box = target.closest?.(sel), imgs = box ? Array.from(box.querySelectorAll("img")).filter(isEligibleDblClickImage) : [];
      if (imgs.length > 0 && imgs.includes(target)) return toItems(imgs);
    }
    const chat = target.closest?.(".chat-container, [data-chat-scroll-container], main, .chat-column");
    const chatImgs = chat ? Array.from(chat.querySelectorAll("img")).filter(isEligibleDblClickImage) : [];
    if (chatImgs.length > 1 && chatImgs.includes(target)) return toItems(chatImgs);
    return {
      items: [{ src: target.currentSrc || target.src || target.getAttribute?.("src") || "", alt: target.alt || target.getAttribute?.("alt") || "图片预览", domElement: target }],
      initialIndex: 0,
    };
  }

  function openNativeHistoryImage(target: any): boolean {
    if (!deps.isPluginEnabled("image-dblclick-preview") || !isEligibleDblClickImage(target) || !Boolean(target?.closest?.("[data-message-role], .chat-message, [data-message-id]"))) return false;
    const gallery = collectGalleryImages(target), cur = gallery.items[gallery.initialIndex];
    if (!cur?.src) return false;
    openComposerImageZoomModal(cur.src, cur.alt, null, gallery, { autoEdit: false, allowAddToConversation: true, dblClickPreview: true });
    return true;
  }

  function handleBackNavigationGuard(): void {
    const w = win(), d = doc();
    if (activeZoomDialog?.open) { closeComposerImageZoomModal(); return; }
    if (typeof deps.closeEnhancementsModal === "function" && d?.getElementById?.("pi-enh-modal-backdrop")) { deps.closeEnhancementsModal(); return; }
    if (w?.innerWidth <= 640 && w?.__PI_WEB_NATIVE_PANELS__?.isSidebarOpen() === true) w.__PI_WEB_NATIVE_PANELS__?.closeSidebar?.();
  }

  function handleSearchShortcutKeydown(e: any): void {
    const d = doc();
    if (!deps.isPluginEnabled("session-search-shortcut") || !(e.ctrlKey || e.metaKey) || e.altKey || String(e.key || "").toLowerCase() !== "f" || deps.isMobileEnvironment()) return;
    if (d?.querySelector?.('dialog[open], .settings-modal, .pi-enh-modal-backdrop, [role="dialog"]') || d?.activeElement?.closest?.(".xterm, .terminal-panel, [data-terminal], .file-viewer, [data-file-viewer]")) return;
    const hasActiveChatViewport = Boolean(d?.querySelector?.("[data-pi-native-scroll-owner]"));
    const insideSidebar = Boolean((e.target as HTMLElement | null)?.closest?.("#session-sidebar") || d?.activeElement?.closest?.("#session-sidebar"));
    if (!e.shiftKey && hasActiveChatViewport && !insideSidebar) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation?.();
    const w = win();
    if (typeof w?.__PI_ENH_NATIVE_TOGGLE_SESSION_SEARCH__ === "function") w.__PI_ENH_NATIVE_TOGGLE_SESSION_SEARCH__();
  }

  function focusComposerEditable(): boolean {
    const native = deps.readNativeComposerDraft();
    if (typeof native?.handle?.focusEditable === "function") return native.handle.focusEditable();
    if (deps.isMobileEnvironment()) return false;
    const ta = deps.findComposerTextarea();
    const el = ta?.isConnected ? ta : null;
    const w = win(), d = doc();
    if (!el || w?.getComputedStyle?.(el)?.display === "none") return false;
    try { el.focus({ preventScroll: true }); const len = el.value ? el.value.length : 0; el.setSelectionRange(len, len); return d?.activeElement === el; } catch { return false; }
  }

  function triggerNewSessionComposerFocus(): void {
    if (!deps.isMobileEnvironment()) {
      let f = 0;
      const p = () => { if (focusComposerEditable() || ++f >= 15 || deps.isDisposed()) return; requestAnimationFrame(p); };
      requestAnimationFrame(p);
    }
  }

  return {
    getActiveZoomDialog: () => activeZoomDialog,
    closeComposerImageZoomModal,
    openComposerImageZoomModal,
    removeComposerImageZoom,
    isComposerTaskRunning,
    findComposerModelSelectorButton,
    restoreRunningModelSwitch,
    syncRunningModelSwitch,
    guardModelSelectorDuringStreaming,
    requestSwitchComposerMode,
    querySessionModeState,
    requestExitModeWithVerification,
    removeComposerModes,
    announceImageDblClickPreviewPreference,
    isEligibleDblClickImage,
    collectGalleryImages,
    openNativeHistoryImage,
    handleBackNavigationGuard,
    handleSearchShortcutKeydown,
    focusComposerEditable,
    triggerNewSessionComposerFocus,
  };
}


export function getEffectiveComposerSessionIdImpl(deps: {
  getCurrentSessionId: () => string | null;
  readNativeComposerDraft: () => any;
  doc?: any;
  state: { lastUrlSid: any; lastDraftKey: any; synthetic: any; navOverride: any };
}): string | null {
  const urlSid = deps.getCurrentSessionId(), draftKey = deps.readNativeComposerDraft()?.key || null;
  const urlChanged = deps.state.lastUrlSid !== undefined && urlSid !== deps.state.lastUrlSid;
  const draftChanged = deps.state.lastDraftKey !== undefined && draftKey !== deps.state.lastDraftKey;
  if (draftChanged && draftKey && deps.state.synthetic?.whileDraftKey !== draftKey) deps.state.synthetic = null;
  if (urlChanged) deps.state.synthetic = urlSid && draftKey?.startsWith("new:") && !draftChanged ? { sessionId: urlSid, whileDraftKey: draftKey } : (!urlSid ? null : deps.state.synthetic);
  deps.state.lastUrlSid = urlSid; deps.state.lastDraftKey = draftKey;
  const ov = deps.state.navOverride;
  if (ov) {
    if (Date.now() < ov.until) {
      if (ov.mode === "new") { if (!urlSid || urlSid !== ov.fromUrlSessionId) { deps.state.navOverride = null; if (!urlSid) return null; } else return null; }
      else if (ov.mode === "session") { const t = ov.sessionId || null; if (t && urlSid === t) deps.state.navOverride = null; else if (t) return t; }
    } else deps.state.navOverride = null;
  }
  if (deps.state.synthetic && draftKey === deps.state.synthetic.whileDraftKey) return deps.state.synthetic.sessionId;
  if (draftKey) return draftKey.startsWith("new:") ? null : draftKey;
  try {
    const r = deps.doc?.querySelector?.('img[data-pi-brand-logo], img[src*="apple-touch-icon"]')?.getBoundingClientRect?.();
    if (r && r.width > 0 && r.height > 0 && !deps.doc?.querySelectorAll?.('div[data-message-role], [data-entry-id]')?.length) return null;
  } catch {}
  return urlSid;
}


export async function executeComposerGoalAction(
  action: string,
  targetSessionId: string | null | undefined,
  deps: {
    getEffectiveComposerSessionId: () => string | null;
    getCurrentSessionId: () => string | null;
    getGoalActionRunning: () => boolean;
    setGoalActionRunning: (v: boolean) => void;
    incrementModeFetchToken: () => void;
    getComposerModeStore: () => any;
    parseExtensionStatus: (sData: any, id: string) => any;
    composerModesStateMap: Map<string, any>;
    requestSwitchComposerMode: (mode: string, sid: string) => Promise<boolean>;
    syncComposerModes: () => void;
    syncComposerGoalBar: () => void;
    syncComposerModesBottomStatus: () => void;
    querySessionModeState: (sid: string) => Promise<any>;
    showToast: (msg: string, icon?: any, duration?: number) => void;
    fetchFn?: typeof fetch;
  },
): Promise<boolean> {
  if (deps.getGoalActionRunning()) return false;
  const sid = targetSessionId || deps.getEffectiveComposerSessionId?.() || deps.getCurrentSessionId?.();
  if (!sid) return false;
  const nativeState = deps.composerModesStateMap.get(sid);
  const store = deps.getComposerModeStore();
  const fetchImpl = deps.fetchFn ?? fetch;

  if (typeof nativeState?.goalKnown === "boolean") {
    const id = nativeState.goalIdentity;
    const norm = action === "remove" || action === "clear" ? "delete" : action;
    if (
      nativeState.goalKnown !== true ||
      !id ||
      !["pause", "resume", "delete"].includes(norm) ||
      !id.objective ||
      id.objective !== String(nativeState.goal || "").trim() ||
      id.createdAt == null ||
      !nativeState.goalStatus
    ) {
      deps.showToast("目标状态尚未确认，请刷新后重试", null, 3000);
      return false;
    }
    deps.setGoalActionRunning(true);
    deps.incrementModeFetchToken();
    const write = store?.beginWrite(sid);
    let refresh = Boolean(write);
    try {
      const res = await fetchImpl(`/api/agent/${encodeURIComponent(sid)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "composer_goal_action", action: norm, expected: { ...id, goalStatus: nativeState.goalStatus } }),
      });
      const data = await res.json().catch(() => null);
      const parsed = deps.parseExtensionStatus(data, "composer-modes");
      const actionSettled = norm === "pause"
        ? (parsed?.paused === true || parsed?.pausePending === true || parsed?.goalStatus === "paused" || parsed?.goalStatus === "pending")
        : (parsed?.goalStatus === "active" || (parsed?.paused !== true && parsed?.pausePending !== true));
      const ok =
        parsed?.version === 1 &&
        parsed.goalKnown === true &&
        (norm === "delete"
          ? !parsed.goal && !parsed.goalIdentity
          : parsed.goalIdentity?.objective === id.objective &&
            parsed.goalIdentity?.createdAt === id.createdAt &&
            actionSettled);
      if (!res.ok || data?.success !== true || !ok) {
        deps.showToast(data?.error || "目标操作尚未确认，请刷新状态", null, 3000);
        return false;
      }
      deps.incrementModeFetchToken();
      if (store && write) refresh = !store.finishWrite(write, parsed);
      else deps.composerModesStateMap.set(sid, { ...parsed });
      deps.syncComposerModes();
      deps.syncComposerGoalBar();
      deps.syncComposerModesBottomStatus();
      if (norm === "delete") deps.showToast("已删除当前目标", null, 2000);
      return true;
    } catch {
      deps.showToast("目标操作结果未知，请刷新状态后确认", null, 3000);
      return false;
    } finally {
      if (store && write) store.cancelWrite(write);
      deps.setGoalActionRunning(false);
      if (refresh && store) {
        store.whenWritesSettled(sid, () => {
          if (deps.getEffectiveComposerSessionId() === sid) void deps.querySessionModeState(sid);
        });
      }
    }
  }

  if (action === "delete" || action === "clear" || action === "remove") {
    deps.setGoalActionRunning(true);
    try {
      const ok = await deps.requestSwitchComposerMode("normal", sid);
      if (ok) deps.showToast("已删除当前目标", null, 2000);
      return ok;
    } catch {
      return false;
    } finally {
      deps.setGoalActionRunning(false);
    }
  }

  let write: any = null;
  let refresh = false;
  deps.setGoalActionRunning(true);
  try {
    const post = (body: any) =>
      fetchImpl(`/api/agent/${encodeURIComponent(sid)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const cmdRes = await post({ type: "get_commands" });
    const cmdData = cmdRes.ok ? await cmdRes.json().catch(() => null) : null;
    const cmds = cmdData?.data?.commands || cmdData?.commands || [];
    if (
      !cmdRes.ok ||
      cmdData?.success === false ||
      !Array.isArray(cmds) ||
      !cmds.some((c: any) => c?.name === "composer-goal" || c?.name === "/composer-goal")
    ) {
      deps.showToast("目标控制命令不可用或获取失败，已拒绝发送", null, 3000);
      return false;
    }
    write = store?.beginWrite(sid);
    refresh = Boolean(write);
    const pRes = await post({ type: "prompt", message: `/composer-goal ${action}` });
    const pData = pRes.ok ? await pRes.json().catch(() => null) : null;
    if (!pRes.ok || pData?.success === false) {
      deps.showToast("目标控制请求失败，请稍后重试", null, 2500);
      return false;
    }
    const sRes = await post({ type: "get_state" });
    const sData = sRes.ok ? await sRes.json().catch(() => null) : null;
    const parsed = deps.parseExtensionStatus(sData, "composer-modes");
    if (!sRes.ok || !parsed || parsed.version !== 1 || parsed.mode !== "goal" || sData?.success === false) {
      deps.showToast("回读状态异常或目标模式已改变，操作未确认", null, 3000);
      return false;
    }
    const newPending = Boolean(parsed.pausePending);
    const newPaused = Boolean(parsed.paused);
    if ((action === "pause" && !newPending && !newPaused) || (action === "resume" && (newPending || newPaused))) {
      deps.showToast("目标状态变更未生效，请重试", null, 3000);
      return false;
    }
    const prev = deps.composerModesStateMap.get(sid) || {};
    const updated: any = {
      ...prev,
      ...parsed,
      mode: parsed.mode || "goal",
      goal: parsed.goal || prev.goal,
      pausePending: newPending,
      paused: newPaused,
    };
    if (typeof parsed.goalElapsedMs === "number") updated.goalElapsedMs = parsed.goalElapsedMs;
    if (typeof parsed.goalActiveSinceMs === "number") updated.goalActiveSinceMs = parsed.goalActiveSinceMs;
    else delete updated.goalActiveSinceMs;
    if (store && write) refresh = !store.finishWrite(write, updated);
    else deps.composerModesStateMap.set(sid, updated);
    deps.syncComposerGoalBar();
    deps.syncComposerModesBottomStatus();
    return true;
  } catch {
    deps.showToast("操作发生异常，请检查网络", null, 3000);
    return false;
  } finally {
    if (store && write) store.cancelWrite(write);
    deps.setGoalActionRunning(false);
    if (refresh && store) {
      store.whenWritesSettled(sid, () => {
        if (deps.getEffectiveComposerSessionId() === sid) void deps.querySessionModeState(sid);
      });
    }
  }
}

export function createImagePreviewController(deps: {
  doc?: any;
  isPluginEnabled: (id: string) => boolean;
  announceImageDblClickPreviewPreference: (enabled: boolean) => void;
  isNativeImagePreviewTrigger: (btn: any) => boolean;
  unwrapNativeImagePreviewTarget: (el: any) => any;
  isEligibleDblClickImage: (el: any) => boolean;
  collectGalleryImages: (target: any) => any;
  openComposerImageZoomModal: (...args: any[]) => any;
  closeComposerImageZoomModal: () => any;
  getActiveZoomDialog: () => any;
}) {
  const getDoc = () => deps.doc ?? (typeof document !== "undefined" ? document : null);
  const isNativeFilePanelImagePreviewTarget = (target: any) =>
    Boolean(target?.closest?.('button[data-pi-native-file-image-preview="true"]'));
  const isHistoryMessageImageTarget = (target: any) =>
    Boolean(target?.closest?.("[data-message-role], .chat-message, [data-message-id]"));
  const isNativeHistoryImagePreviewTarget = (target: any) =>
    Boolean(target?.closest?.('button[data-pi-native-history-image="true"]') && isHistoryMessageImageTarget(target));

  function handleImageDblClick(event: any): void {
    if (!deps.isPluginEnabled("image-dblclick-preview")) return;
    const rawTarget = event?.target;
    if (!rawTarget || isNativeFilePanelImagePreviewTarget(rawTarget)) return;
    const btn = rawTarget.closest?.("button");
    if (btn && !deps.isNativeImagePreviewTrigger(btn)) return;
    const target = deps.unwrapNativeImagePreviewTarget(rawTarget);
    if (!deps.isEligibleDblClickImage(target) || isHistoryMessageImageTarget(target)) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    const gallery = deps.collectGalleryImages(target);
    const cur = gallery.items[gallery.initialIndex] || {
      src: target.currentSrc || target.src || target.getAttribute?.("src") || "",
      alt: target.alt || target.getAttribute?.("alt") || "图片预览",
    };
    deps.openComposerImageZoomModal(cur.src, cur.alt, null, gallery, { autoEdit: false, dblClickPreview: true });
  }

  function handleImageClick(event: any): void {
    if (!deps.isPluginEnabled("image-dblclick-preview")) return;
    const rawTarget = event?.target;
    if (!rawTarget || isNativeFilePanelImagePreviewTarget(rawTarget)) return;
    const btn = rawTarget.closest?.("button");
    if (btn && !deps.isNativeImagePreviewTrigger(btn)) return;
    const target = deps.unwrapNativeImagePreviewTarget(rawTarget);
    if (!deps.isEligibleDblClickImage(target)) return;
    if (btn?.getAttribute("data-pi-native-history-image") === "true" && isHistoryMessageImageTarget(target)) return;
    const inFile = Boolean(target.closest?.("#file-panel, .right-panel-container, [data-panel='file']"));
    const inHistory = !inFile && isHistoryMessageImageTarget(target);
    if (inFile || inHistory) {
      event.preventDefault?.();
      event.stopPropagation?.();
      const gallery = deps.collectGalleryImages(target);
      const cur = gallery.items[gallery.initialIndex] || {
        src: target.currentSrc || target.src || target.getAttribute?.("src") || "",
        alt: target.alt || target.getAttribute?.("alt") || "图片预览",
      };
      deps.openComposerImageZoomModal(
        cur.src,
        cur.alt,
        null,
        gallery,
        inHistory ? { autoEdit: false, allowAddToConversation: true, dblClickPreview: true } : { autoEdit: false, dblClickPreview: true },
      );
      return;
    }
    if (deps.isNativeImagePreviewTrigger(target.parentElement)) {
      event.preventDefault?.();
      event.stopPropagation?.();
    }
  }

  function handleImageMouseOver(event: any): void {
    if (!deps.isPluginEnabled("image-dblclick-preview")) return;
    const rawTarget = event?.target;
    if (!rawTarget || isNativeFilePanelImagePreviewTarget(rawTarget) || isNativeHistoryImagePreviewTarget(rawTarget)) return;
    const btn = rawTarget.closest?.("button");
    if (btn && !deps.isNativeImagePreviewTrigger(btn)) return;
    const target = deps.unwrapNativeImagePreviewTarget(rawTarget);
    if (deps.isEligibleDblClickImage(target)) {
      target.classList?.add("pi-enh-dblclick-zoomable");
      const inPanel = Boolean(target.closest?.("#file-panel, .right-panel-container, [data-panel='file']"));
      const hint = isHistoryMessageImageTarget(target) ? "单击全屏预览" : inPanel ? "点击全屏预览" : "双击全屏预览";
      if (!target.hasAttribute || !target.hasAttribute("title") || target.getAttribute("title") === "" || target.getAttribute("title").includes("全屏预览")) {
        target.setAttribute?.("title", hint);
      }
    }
  }

  function syncImageDblClickPreview(): void {
    const enabled = deps.isPluginEnabled("image-dblclick-preview");
    deps.announceImageDblClickPreviewPreference(enabled);
    if (!enabled) return;
    const doc = getDoc();
    for (const img of doc?.querySelectorAll?.("img") || []) {
      if (isNativeFilePanelImagePreviewTarget(img) || isNativeHistoryImagePreviewTarget(img)) continue;
      if (deps.isEligibleDblClickImage(img)) {
        img.classList?.add("pi-enh-dblclick-zoomable");
        const inPanel = Boolean(img.closest?.("#file-panel, .right-panel-container, [data-panel='file']"));
        const hint = isHistoryMessageImageTarget(img) ? "单击全屏预览" : inPanel ? "点击全屏预览" : "双击全屏预览";
        if (!img.hasAttribute || !img.hasAttribute("title") || img.getAttribute("title") === "" || img.getAttribute("title").includes("全屏预览")) {
          img.setAttribute?.("title", hint);
        }
      }
    }
  }

  function removeImageDblClickPreview(): void {
    deps.announceImageDblClickPreviewPreference(deps.isPluginEnabled("image-dblclick-preview"));
    const active = deps.getActiveZoomDialog();
    if (active && active.__isDblClickPreview) deps.closeComposerImageZoomModal();
    const doc = getDoc();
    for (const img of doc?.querySelectorAll?.(".pi-enh-dblclick-zoomable") || []) {
      if (isNativeFilePanelImagePreviewTarget(img) || isNativeHistoryImagePreviewTarget(img)) continue;
      img.classList?.remove("pi-enh-dblclick-zoomable");
      if (img.getAttribute && img.getAttribute("title")?.includes("全屏预览")) {
        img.removeAttribute("title");
      }
    }
  }

  function openNativeHistoryImage(target: any): boolean {
    if (!deps.isPluginEnabled("image-dblclick-preview") || !deps.isEligibleDblClickImage(target) || !isHistoryMessageImageTarget(target)) {
      return false;
    }
    const gallery = deps.collectGalleryImages(target);
    const cur = gallery?.items?.[gallery.initialIndex];
    if (!cur?.src) return false;
    deps.openComposerImageZoomModal(cur.src, cur.alt, null, gallery, {
      autoEdit: false,
      allowAddToConversation: true,
      dblClickPreview: true,
    });
    return true;
  }

  return {
    openNativeHistoryImage,
    isNativeFilePanelImagePreviewTarget,
    isHistoryMessageImageTarget,
    isNativeHistoryImagePreviewTarget,
    handleImageDblClick,
    handleImageClick,
    handleImageMouseOver,
    syncImageDblClickPreview,
    removeImageDblClickPreview,
  };
}

export interface NativeComposerWorkflowEngineApi {
  QUICK_ACTIONS_MAX_ITEMS: number;
  DEFAULT_QUICK_ACTIONS_CONFIG: typeof DEFAULT_QUICK_ACTIONS_CONFIG;
  getEffectiveComposerSessionId: typeof getEffectiveComposerSessionIdImpl;
  createComposerWorkflowController: typeof createComposerWorkflowController;
  cloneQuickActionsConfig: typeof cloneQuickActionsConfig;
  normalizeQuickActionsConfig: typeof normalizeQuickActionsConfig;
  parseQuickActionTurnMessages: typeof parseQuickActionTurnMessages;
  isVideoFile: typeof isVideoFile;
  isTextFile: typeof isTextFile;
  getLanguageForFilename: typeof getLanguageForFilename;
  formatTextFileSnippet: typeof formatTextFileSnippet;
  cleanupSessionUploadedFiles: typeof cleanupSessionUploadedFiles;
  isNativeImagePreviewTrigger: typeof isNativeImagePreviewTrigger;
  unwrapNativeImagePreviewTarget: typeof unwrapNativeImagePreviewTarget;
  isComposerAttachmentImage: typeof isComposerAttachmentImage;
  historyImageBase64ByteLength: typeof historyImageBase64ByteLength;
  parseHistoryImageDataUrl: typeof parseHistoryImageDataUrl;
  readBlobAsDataUrl: typeof readBlobAsDataUrl;
  formatComposerModesStatusText: typeof formatComposerModesStatusText;
  isMobileEnvironment: typeof isMobileEnvironmentImpl;
  syncPwaStandaloneState: typeof syncPwaStandaloneStateImpl;
  executeComposerGoalAction: typeof executeComposerGoalAction;
  createImagePreviewController: typeof createImagePreviewController;
}

export function createNativeComposerWorkflowEngine(): NativeComposerWorkflowEngineApi {
  return {
    QUICK_ACTIONS_MAX_ITEMS,
    DEFAULT_QUICK_ACTIONS_CONFIG,
    getEffectiveComposerSessionId: getEffectiveComposerSessionIdImpl,
    createComposerWorkflowController,
    cloneQuickActionsConfig,
    normalizeQuickActionsConfig,
    parseQuickActionTurnMessages,
    isVideoFile,
    isTextFile,
    getLanguageForFilename,
    formatTextFileSnippet,
    cleanupSessionUploadedFiles,
    isNativeImagePreviewTrigger,
    unwrapNativeImagePreviewTarget,
    isComposerAttachmentImage,
    historyImageBase64ByteLength,
    parseHistoryImageDataUrl,
    readBlobAsDataUrl,
    formatComposerModesStatusText,
    isMobileEnvironment: isMobileEnvironmentImpl,
    syncPwaStandaloneState: syncPwaStandaloneStateImpl,
    executeComposerGoalAction,
    createImagePreviewController,
  };
}

export function installNativeComposerWorkflowEngine(): NativeComposerWorkflowEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as any;
  const api = win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || createNativeComposerWorkflowEngine();
  win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ = api;
  try {
    win.dispatchEvent(new CustomEvent("pi-enh-composer-workflow-ready", { detail: api }));
  } catch {}
  return api;
}
