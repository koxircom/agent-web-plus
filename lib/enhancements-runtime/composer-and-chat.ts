/* eslint-disable @typescript-eslint/no-explicit-any */
import { installNativeComposerWorkflowEngine } from "../native-composer-workflow-engine.ts";
import { installNativeQuickActionsEngine } from "../native-quick-actions-engine.ts";
import { installNativeBatchDeleteEngine } from "../native-batch-delete-engine.ts";
import { installNativeChatViewEngine } from "../native-chat-view-engine.ts";
import { SESSION_SCROLL_STORAGE_KEY } from "./core-lifecycle.ts";
import type { EnhancementsKernelContext } from "./types.ts";

const MARKDOWN_LIST_FIX_STYLE_ID = "pi-enh-markdown-list-fix-style";
const SESSION_UPLOADS_KEY = "pi-enh-session-uploads";
const HISTORY_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const IDLE_DOM_SYNC_DEBOUNCE_MS = 50;
const STREAMING_DOM_SYNC_THROTTLE_MS = 150;
const STREAMING_SETTLE_DELAY_MS = 180;
const STREAMING_DOM_SIGNAL_SELECTOR =
  '[data-streaming="true"], [data-is-streaming="true"], [data-pi-streaming="true"], [data-pi-native-live-timer="true"], .pi-enh-live-timer, .animate-spin';

export function hideQuickActionAnalysisCardsInDoc(doc: Document | undefined): void {
  if (!doc?.querySelectorAll) return;
  if (typeof doc.querySelector === "function" && doc.querySelector('[data-pi-native-message-column="true"]')) {
    return;
  }
  for (const span of doc.querySelectorAll("span")) {
    if (span.closest?.("[data-pi-native-message-column]")) continue;
    if (String(span.textContent || "").trim() === "pi-quick-action-analysis") {
      const card = (span.closest?.('div[style*="margin-bottom"]') || span.parentElement?.parentElement?.parentElement) as HTMLElement | null;
      if (card && card.style.display !== "none") card.style.display = "none";
    }
  }
}

export function isEditorLocalTextOrNodeMutation(m: any): boolean {
  if (!m) return false;
  const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
  if (!targetEl || typeof targetEl.closest !== "function") return false;
  if (!targetEl.closest("textarea.chat-input-textarea") && !targetEl.closest(".pi-enh-formatted-composer")) return false;
  if (targetEl.closest('.pi-enh-queue-panel, [data-queue], [role="dialog"], [role="menu"], [role="listbox"], [role="alert"], .at-mention-menu, .slash-command-menu, .pi-enh-quick-actions-bar, .pi-enh-composer-below-host, .pi-enh-cursor-controls, .pi-enh-mode-switch, button, select, [role="button"]')) return false;
  if (m.type === "characterData") return true;
  if (m.type !== "childList") return false;
  const nodes = [...(m.addedNodes || []), ...(m.removedNodes || [])];
  if (!nodes.length) return false;
  for (const node of nodes) {
    if (node.nodeType === 3) continue;
    if (node.nodeType !== 1) return false;
    const tag = node.nodeName;
    if (["TEXTAREA", "BUTTON", "IMG", "SVG", "SELECT", "INPUT"].includes(tag)) return false;
    if (node.classList?.contains("pi-enh-formatted-composer") || node.classList?.contains("pi-enh-cursor-composer")) return false;
    if (node.getAttribute?.("role") || node.querySelector?.('textarea, button, img, svg, [role="dialog"], [role="menu"], [role="listbox"], .pi-enh-formatted-composer')) return false;
    if (!["BR", "SPAN", "DIV", "P"].includes(tag)) return false;
  }
  return true;
}

export function isSyncTargetHardIgnored(el: any, isHardIgnored?: (n: any) => boolean): boolean {
  if (!el) return false;
  if (typeof isHardIgnored === "function" && isHardIgnored(el)) return true;
  return typeof el.closest === "function" && Boolean(
    el.closest('[data-swarm-panel], [data-checkpoint-modal], [data-checkpoint-modal-backdrop], [data-durable-banner], [data-durable-status-banner], [data-durable-banner-kind], [data-native-owner], [data-minimap-native-owner], .slash-command-menu, [data-slash-menu], [data-pi-slash-menu], .at-mention-menu, [data-pi-at-mention-plugin-menu="true"]'),
  );
}


export function getComposerGoalStateFromMap(
  sessionId: string | null | undefined,
  win: any,
  composerModesStateMap: Map<string, any>,
) {
  const nativeComposerModeStore = win?.__PI_NATIVE_COMPOSER_MODE_STORE__ || null;
  if (nativeComposerModeStore) return nativeComposerModeStore.getGoal(sessionId);
  const state = sessionId ? composerModesStateMap.get(sessionId) : null;
  const nativeGoal = state?.goalKnown === true && state?.goalIdentity;
  const goal = state?.mode === "goal" || nativeGoal ? String(state.goal || "").trim() : "";
  if (!sessionId || !goal) return null;
  const paused = Boolean(state.paused), pausePending = Boolean(state.pausePending);
  const nativeStatus = nativeGoal && ["active", "paused", "idle", "blocked", "usageLimited", "budgetLimited", "complete"].includes(state.goalStatus) ? state.goalStatus : null;
  const statusKey = nativeStatus || (pausePending ? "pending" : paused ? "paused" : "active");
  const action = nativeStatus ? (nativeStatus === "paused" ? "resume" : ["active", "blocked", "usageLimited", "budgetLimited"].includes(nativeStatus) ? "pause" : null) : (paused || pausePending ? "resume" : "pause");
  return { sessionId, mode: "goal", goal: String(state.goal), paused, pausePending, goalElapsedMs: typeof state.goalElapsedMs === "number" ? state.goalElapsedMs : null, goalActiveSinceMs: typeof state.goalActiveSinceMs === "number" ? state.goalActiveSinceMs : null, statusKey, action };
}

export function getQuickReplySnapshotWith(deps: {
  isPluginEnabled: (id: string) => boolean;
  isChatSessionRunning: () => boolean;
  getActiveQuickReply: () => any;
  currentQuickActionSelection: () => any;
  getCurrentSessionId: () => string | null;
}) {
  if (!deps.isPluginEnabled("quick-action-buttons") || deps.isChatSessionRunning()) return null;
  const reply = deps.getActiveQuickReply();
  const selection = reply ? deps.currentQuickActionSelection() : null;
  const sessionId = reply ? deps.getCurrentSessionId() : null;
  return reply && selection && sessionId && selection.assistantEntryId && Number.isSafeInteger(selection.revision) && selection.action?.id === reply.id
    ? { id: reply.id, label: reply.text, message: reply.message, mode: reply.mode, sessionId, assistantEntryId: selection.assistantEntryId, revision: selection.revision }
    : null;
}

export function getComposerSubmissionStateWith(deps: {
  isPluginEnabled: (id: string) => boolean;
  listAnnotations: () => any[];
  findComposerTextarea: () => any;
  isComposerInputEmpty: (ta?: any) => boolean;
  composerHasAnySendPayload: () => boolean;
  getQuickReplySnapshot: () => any;
}) {
  let hasAnnotations = false;
  try { hasAnnotations = deps.isPluginEnabled("quick-quote") && deps.listAnnotations().length > 0; } catch {}
  const textarea = deps.findComposerTextarea();
  const quickReply = textarea && deps.isComposerInputEmpty(textarea) && !deps.composerHasAnySendPayload() ? deps.getQuickReplySnapshot() : null;
  return { hasAnnotations, hasAttachments: false, hasQuickReply: Boolean(quickReply), quickReply, emptyContinueEnabled: deps.isPluginEnabled("empty-send-continue") };
}

export function openComposerAddMenuWith(
  target: any,
  deps: {
    isPluginEnabled: (id: string) => boolean;
    getAddMenuEl: () => any;
    setAddMenuEl: (el: any) => void;
    closeComposerAddMenu: () => void;
  },
): boolean {
  if (!deps.isPluginEnabled("composer-modes") || target?.closest?.('[data-pi-native-composer-host="true"]')) return false;
  const card = target?.closest?.(".pi-enh-cursor-composer");
  if (!card) return false;
  if (deps.getAddMenuEl()) { deps.closeComposerAddMenu(); return true; }
  deps.setAddMenuEl(card);
  return true;
}

export function syncComposerImageZoomWith(deps: {
  isPluginEnabled: (id: string) => boolean;
  findComposerTextarea: () => any;
  findComposerImageContainer: (ta: any) => any;
  isComposerAttachmentImage: (img: any) => boolean;
}): void {
  if (!deps.isPluginEnabled("composer-image-zoom")) return;
  const ta = deps.findComposerTextarea();
  if (!ta) return;
  const container = deps.findComposerImageContainer(ta);
  if (!container) return;
  for (const img of container.querySelectorAll ? container.querySelectorAll("img") : []) {
    if (img.closest?.('button[data-pi-native-image-owner="true"]')) continue;
    if (deps.isComposerAttachmentImage(img)) {
      img.classList?.add("pi-enh-composer-zoomable-img");
      if (!img.hasAttribute?.("title") || !img.getAttribute("title")) img.setAttribute?.("title", "点击放大预览");
    }
  }
}

export function handleComposerImageMouseOverWith(
  event: any,
  deps: {
    isPluginEnabled: (id: string) => boolean;
    isNativeImagePreviewTrigger: (btn: any) => boolean;
    unwrapNativeImagePreviewTarget: (el: any) => any;
    isComposerAttachmentImage: (el: any) => boolean;
  },
): void {
  if (!deps.isPluginEnabled("composer-image-zoom")) return;
  const rawTarget = event.target;
  const btn = rawTarget?.closest?.("button");
  if (!rawTarget || (btn && !deps.isNativeImagePreviewTrigger(btn)) || btn?.getAttribute?.("data-pi-native-image-owner") === "true") return;
  const target = deps.unwrapNativeImagePreviewTarget(rawTarget);
  if (deps.isComposerAttachmentImage(target)) {
    target.classList?.add("pi-enh-composer-zoomable-img");
    if (!target.hasAttribute?.("title") || !target.getAttribute("title")) target.setAttribute?.("title", "点击放大预览");
  }
}

export function runAllSyncOperationsWith(
  scopeOrOptions: any,
  deps: {
    isDisposed: () => boolean;
    isHardIgnoredNativeReactElement: (el: any) => boolean;
    withMutationGuard: (fn: () => void) => void;
    steps: Array<{ fn: () => any; scope: string }>;
    executeSyncStep: (fn: () => any) => void;
  },
): void {
  if (deps.isDisposed() || (scopeOrOptions && typeof scopeOrOptions === "object" && isSyncTargetHardIgnored(scopeOrOptions.target || scopeOrOptions.container, deps.isHardIgnoredNativeReactElement))) {
    return;
  }
  const targetScope = (typeof scopeOrOptions === "string" ? scopeOrOptions : scopeOrOptions?.scope) === "chat-text" ? "chat-text" : "full";
  deps.withMutationGuard(() => {
    if (deps.isDisposed()) return;
    for (const step of deps.steps) {
      if (deps.isDisposed()) return;
      if (targetScope === "chat-text" && step.scope !== "chat-text") continue;
      deps.executeSyncStep(step.fn);
    }
  });
}

export function initComposerAndChat(ctx: EnhancementsKernelContext): void {
  const { win, doc, activeCleanups, addManagedListener, addManagedInterval, addManagedTimeout, clearManagedTimeout, withMutationGuard } = ctx;

  const composerWfEng = installNativeComposerWorkflowEngine() || win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__;
  const quickActionsEng = installNativeQuickActionsEngine() || win.__PI_ENH_QUICK_ACTIONS_ENGINE__;
  const batchDeleteEng = installNativeBatchDeleteEngine() || win.__PI_ENH_BATCH_DELETE_ENGINE__;
  const chatViewEng = installNativeChatViewEngine() || win.__PI_ENH_CHAT_VIEW_ENGINE__;

  ctx.fn.getCurrentSessionId = () => {
    try { return new URLSearchParams(win.location.search).get("session"); } catch { return null; }
  };
  ctx.fn.getActiveSessionCleanId = () => ctx.fn.getCurrentSessionId();
  ctx.fn.getChatScrollContainer = () => doc?.querySelector?.("[data-pi-native-scroll-owner]") ?? null;
  ctx.fn.getChatContentContainer = () => doc?.querySelector?.(".chat-content") ?? null;

  ctx.fn.findComposerTextarea = () =>
    doc?.querySelector?.("textarea.chat-input-textarea")
    || doc?.querySelector?.("[data-pi-native-composer-host] textarea")
    || doc?.querySelector?.("textarea")
    || null;
  const isComposerInputEmpty = (ta = ctx.fn.findComposerTextarea()) => !ta || String(ta.value || "").trim().length === 0;
  const validDraftImages = (images: any) =>
    Array.isArray(images) && images.length <= 10 && images.every((img: any) => img && typeof img.data === "string" && img.data.length > 0 && typeof img.mimeType === "string" && img.mimeType.startsWith("image/"));
  const getNativeDraftStore = () => {
    try { const s = win.__PI_NATIVE_DRAFT_STORE__; return s?.version === 1 ? s : null; } catch { return null; }
  };

  ctx.fn.readNativeComposerDraft = () => {
    try {
      const n = win.__PI_NATIVE_COMPOSER_CONTEXT__?.version === 1 ? win.__PI_NATIVE_COMPOSER_CONTEXT__.getSnapshot?.() : null;
      if (!n || !n.key || n.keyRef?.current !== n.key || typeof n.valueRef?.current !== "string" || !validDraftImages(n.imagesRef?.current) || !Array.isArray(n.filesRef?.current) || !n.textarea?.isConnected || n.textarea.closest?.("[data-pi-native-composer-host]") !== n.fieldset || typeof n.handle?.restoreSubmission !== "function") {
        return null;
      }
      return n;
    } catch { return null; }
  };

  const composerHasAnySendPayload = () => {
    const n = ctx.fn.readNativeComposerDraft();
    return Boolean(n && ((n.imagesRef?.current?.length || 0) > 0 || (n.filesRef?.current?.length || 0) > 0));
  };

  let quickActionsCtrl: any = null;
  ctx.fn.getQuickActionsCtrl = () => {
    if (quickActionsCtrl) return quickActionsCtrl;
    const eng = win.__PI_ENH_QUICK_ACTIONS_ENGINE__ || quickActionsEng;
    if (!eng?.createQuickActionsController) return null;
    quickActionsCtrl = eng.createQuickActionsController({
      window: win,
      document: doc,
      localStorage: win.localStorage,
      fetch: typeof win.fetch === "function" ? win.fetch.bind(win) : undefined,
      onSelectionChanged: () => notifyComposerSubmissionStateChange(),
      isPluginEnabled: ctx.fn.isPluginEnabled,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      readNativeComposerDraft: ctx.fn.readNativeComposerDraft,
      getListAnnotations: ctx.fn.listAnnotations,
    });
    return quickActionsCtrl;
  };

  ctx.fn.isChatSessionRunning = (sid) => Boolean(ctx.fn.getQuickActionsCtrl()?.isChatSessionRunning?.(sid));
  ctx.fn.cloneQuickAction = (a) => ctx.fn.getQuickActionsCtrl()?.cloneQuickAction?.(a) ?? (a ? { ...a } : a);
  ctx.fn.loadQuickActionsConfig = async () => ctx.fn.getQuickActionsCtrl()?.loadQuickActionsConfig?.() ?? { schemaVersion: 1, revision: 1, enabled: true, actions: [] };
  ctx.fn.saveQuickActionsConfig = async (cfg) => ctx.fn.getQuickActionsCtrl()?.saveQuickActionsConfig?.(cfg) ?? true;
  ctx.fn.refreshQuickActionSelection = async (force?: boolean) => ctx.fn.getQuickActionsCtrl()?.refreshQuickActionSelection?.(force) ?? ctx.quickActionSelection;

  ctx.fn.findActiveStopButton = () => ctx.fn.getQuickActionsCtrl()?.findActiveStopButton?.() ?? null;
  ctx.fn.getComposerEffectivePlaceholder = (ta) =>
    (win.__PI_ENH_QUICK_ACTIONS_ENGINE__ || quickActionsEng)?.getComposerEffectivePlaceholder?.(ta)
    ?? String(ta?.getAttribute?.("placeholder") || ta?.placeholder || "");
  ctx.fn.isRunningPlaceholderText = (ph) =>
    (win.__PI_ENH_QUICK_ACTIONS_ENGINE__ || quickActionsEng)?.isRunningPlaceholderText?.(ph)
    ?? /引导|排队|运行中|代理正在运行|Steer|running/.test(ph);
  ctx.fn.isComposerIndicatingRunning = () => Boolean(ctx.fn.getQuickActionsCtrl()?.isComposerIndicatingRunning?.());
  ctx.fn.isComposerExplicitlyIdle = () => Boolean(ctx.fn.getQuickActionsCtrl()?.isComposerExplicitlyIdle?.());
  ctx.fn.isServerRunningForSession = (sid) => Boolean(ctx.fn.getQuickActionsCtrl()?.isServerRunningForSession?.(sid));

  const isNativeImagePreviewTrigger = (el: any) => Boolean(el?.tagName?.toLowerCase() === "button" && el.getAttribute?.("data-pi-native-image-owner") === "true");
  const unwrapNativeImagePreviewTarget = (el: any) => (el?.tagName?.toLowerCase() === "button" && isNativeImagePreviewTrigger(el) ? (el.querySelector?.("img") || el) : el);
  const isComposerAttachmentImage = (el: any) => Boolean((win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng)?.isComposerAttachmentImage?.(el));
  const replaceComposerImageState = (c: any, index: number, expectedImage: any, replacement: any) => {
    if (!c?.setImages || !Array.isArray(c.images)) return false;
    const cur = c.images[index];
    if (!cur || (expectedImage && cur !== expectedImage)) return false;
    const next = c.images.slice();
    if (replacement) next.splice(index, 1, replacement); else next.splice(index, 1);
    c.setImages(next);
    return true;
  };
  const appendComposerImageState = (c: any, image: any) => {
    if (!c?.setImages) return false;
    c.setImages([...(Array.isArray(c.images) ? c.images : []), image]);
    return true;
  };
  const parseHistoryImageDataUrl = (s: any) => (win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng)?.parseHistoryImageDataUrl?.(s, HISTORY_IMAGE_MAX_BYTES) ?? null;
  const readBlobAsDataUrl = (blob: Blob) => (win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng)?.readBlobAsDataUrl?.(blob) ?? Promise.reject(new Error("unavailable"));

  let composerWfCtrl: any = null;
  const getComposerWfCtrl = () => {
    if (composerWfCtrl) return composerWfCtrl;
    const eng = win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng;
    if (!eng?.createComposerWorkflowController) return null;
    composerWfCtrl = eng.createComposerWorkflowController({
      window: win,
      document: doc,
      isDisposed: () => ctx.isDisposed,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      showToast: (...a: any[]) => ctx.fn.showToast(a[0], a[1], a[2]),
      readNativeComposerDraft: ctx.fn.readNativeComposerDraft,
      findComposerTextarea: ctx.fn.findComposerTextarea,
      isMobileEnvironment: ctx.fn.isMobileEnvironment,
      closeEnhancementsModal: () => {},
      getEffectiveComposerSessionId: ctx.fn.getEffectiveComposerSessionId,
      getCurrentProjectStatusKey: ctx.fn.getCurrentProjectStatusKey,
      getComposerModesStateMap: () => ctx.composerModesStateMap,
      getNativeComposerModeStore: () => win.__PI_NATIVE_COMPOSER_MODE_STORE__ || null,
      setPendingNewComposerMode: (v: any) => { ctx.pendingNewComposerMode = v; },
      syncComposerModes: ctx.fn.syncComposerModes,
      syncComposerGoalBar: ctx.fn.syncComposerGoalBar,
      parseExtensionStatus: ctx.fn.parseExtensionStatus,
      closeComposerAddMenu: ctx.fn.closeComposerAddMenu,
      restoreComposerModesBottomStatus: ctx.fn.restoreComposerModesBottomStatus,
      removeComposerGoalBar: ctx.fn.removeComposerGoalBar,
      dispatchComposerModeChange: (sid?: string | null) => dispatchComposerModeChange(sid),
      isComposerAttachmentImage,
      replaceComposerImageState,
      appendComposerImageState,
      parseHistoryImageDataUrl,
      readBlobAsDataUrl,
      isNativeImagePreviewTrigger,
      unwrapNativeImagePreviewTarget,
      historyImageFastPathMaxBytes: 1024 * 1024,
      historyImageMaxBytes: HISTORY_IMAGE_MAX_BYTES,
    });
    return composerWfCtrl;
  };

  ctx.fn.cleanupSessionUploadedFiles = (sid) => (win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng)?.cleanupSessionUploadedFiles?.(sid, SESSION_UPLOADS_KEY);
  ctx.fn.isMobileEnvironment = () => Boolean((win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng)?.isMobileEnvironment?.((id: string, k: string) => ctx.fn.getPluginSetting(id, k)));
  ctx.fn.isPwaStandaloneMode = () => Boolean(win.matchMedia?.("(display-mode: standalone)")?.matches || (win.navigator as any)?.standalone === true || new URLSearchParams(win.location.search).get("pwa") === "1");
  win.__PI_ENH_IS_MOBILE_ENV__ = ctx.fn.isMobileEnvironment;

  ctx.fn.isComposingCompletionKey = (e) => Boolean(e && (e.key === "Enter" || e.key === "Tab" || e.keyCode === 229));

  // Draft helpers
  const getPersistedDraft = (key: string) => getNativeDraftStore()?.get(key) || null;
  const removePersistedDraft = (key: string) => getNativeDraftStore()?.clear(key) ?? false;
  const savePersistedDraft = (key: string, draft: any) =>
    Boolean(ctx.fn.isPluginEnabled("composer-draft-cache") && key && typeof draft?.value === "string" && validDraftImages(draft.images) && getNativeDraftStore()?.set(key, draft));
  const getCurrentDraftKey = () => ctx.fn.readNativeComposerDraft()?.key || null;
  ctx.fn.saveCurrentComposerDraft = () => {
    const c = ctx.fn.readNativeComposerDraft();
    return Boolean(ctx.fn.isPluginEnabled("composer-draft-cache") && c && c.handle?.persistDraftNow?.());
  };
  ctx.fn.syncComposerDraftSessionContext = () => { ctx.fn.saveCurrentComposerDraft(); };
  win.__PI_ENH_GET_PERSISTED_DRAFT__ = getPersistedDraft;
  win.__PI_ENH_SAVE_PERSISTED_DRAFT__ = savePersistedDraft;
  win.__PI_ENH_REMOVE_PERSISTED_DRAFT__ = removePersistedDraft;
  win.__PI_ENH_RESTORE_COMPOSER_DRAFT__ = () => false;
  win.__PI_ENH_GET_CURRENT_DRAFT_KEY__ = getCurrentDraftKey;
  win.__PI_ENH_NOTIFY_SESSION_CHANGED_FOR_DRAFT__ = () => { ctx.fn.saveCurrentComposerDraft(); };
  win.__PI_ENH_DRAFT_CACHE_VERSION__ = 3;

  // Quick reply + submission state
  const getActiveQuickReply = () => ctx.fn.getQuickActionsCtrl()?.getActiveQuickReply?.() ?? null;
  const currentQuickActionSelection = () => ctx.fn.getQuickActionsCtrl()?.currentQuickActionSelection?.() ?? null;
  const getQuickReplySnapshot = () => getQuickReplySnapshotWith({
    isPluginEnabled: ctx.fn.isPluginEnabled,
    isChatSessionRunning: ctx.fn.isChatSessionRunning,
    getActiveQuickReply,
    currentQuickActionSelection,
    getCurrentSessionId: ctx.fn.getCurrentSessionId,
  });
  let lastComposerSubmissionState: string | null = null;
  const getComposerSubmissionState = () => getComposerSubmissionStateWith({
    isPluginEnabled: ctx.fn.isPluginEnabled,
    listAnnotations: ctx.fn.listAnnotations,
    findComposerTextarea: ctx.fn.findComposerTextarea,
    isComposerInputEmpty,
    composerHasAnySendPayload,
    getQuickReplySnapshot,
  });
  const notifyComposerSubmissionStateChange = () => {
    const state = getComposerSubmissionState();
    const sig = JSON.stringify([state.hasAnnotations, state.hasAttachments, state.hasQuickReply, state.emptyContinueEnabled, state.quickReply]);
    if (lastComposerSubmissionState === sig) return;
    lastComposerSubmissionState = sig;
    try { win.dispatchEvent(new Event("pi-enh-composer-submission-state-change")); } catch {}
  };
  win.__PI_ENH_GET_COMPOSER_SUBMISSION_STATE__ = getComposerSubmissionState;
  win.__PI_ENH_GET_QUICK_REPLY_IDENTITY__ = getQuickReplySnapshot;

  // Composer image zoom + preview
  const openComposerImageZoomModal = (src: string, alt = "图片预览", editContext: any = null, galleryContext: any = null, options: any = null) =>
    getComposerWfCtrl()?.openComposerImageZoomModal?.(src, alt, editContext, galleryContext, options);
  ctx.fn.closeComposerImageZoomModal = () => getComposerWfCtrl()?.closeComposerImageZoomModal?.();
  const findComposerImageContainer = (ta: any) => ta?.closest?.("[data-pi-native-composer-host]")?.querySelector?.('div[style*="flex-wrap"], div[style*="flexWrap"]') || null;
  ctx.fn.syncComposerImageZoom = () => syncComposerImageZoomWith({
    isPluginEnabled: ctx.fn.isPluginEnabled,
    findComposerTextarea: ctx.fn.findComposerTextarea,
    findComposerImageContainer,
    isComposerAttachmentImage,
  });
  ctx.fn.removeComposerImageZoom = () => getComposerWfCtrl()?.removeComposerImageZoom?.();
  const handleComposerImageMouseOver = (event: any) => handleComposerImageMouseOverWith(event, {
    isPluginEnabled: ctx.fn.isPluginEnabled,
    isNativeImagePreviewTrigger,
    unwrapNativeImagePreviewTarget,
    isComposerAttachmentImage,
  });
  if (doc) addManagedListener(doc, "mouseover", handleComposerImageMouseOver, true);
  win.__PI_ENH_IS_COMPOSER_IMAGE__ = isComposerAttachmentImage;
  win.__PI_ENH_IS_NATIVE_IMAGE_PREVIEW_TRIGGER__ = isNativeImagePreviewTrigger;
  win.__PI_ENH_REPLACE_COMPOSER_IMAGE_STATE__ = replaceComposerImageState;
  win.__PI_ENH_IS_IMAGE_ZOOM_ACTIVE__ = () => Boolean(getComposerWfCtrl()?.getActiveZoomDialog?.()?.open);
  win.__PI_ENH_OPEN_IMAGE_ZOOM__ = openComposerImageZoomModal;
  win.__PI_ENH_CLOSE_IMAGE_ZOOM__ = ctx.fn.closeComposerImageZoomModal;
  win.__PI_ENH_SYNC_COMPOSER_IMAGE_ZOOM__ = ctx.fn.syncComposerImageZoom;
  win.__PI_ENH_REMOVE_COMPOSER_IMAGE_ZOOM__ = ctx.fn.removeComposerImageZoom;

  ctx.fn.restoreRunningModelSwitch = () => getComposerWfCtrl()?.restoreRunningModelSwitch?.();
  ctx.fn.syncRunningModelSwitch = () => getComposerWfCtrl()?.syncRunningModelSwitch?.();
  if (doc) {
    addManagedListener(doc, "mousedown", (e: any) => getComposerWfCtrl()?.guardModelSelectorDuringStreaming?.(e), true);
    addManagedListener(doc, "pointerdown", (e: any) => getComposerWfCtrl()?.guardModelSelectorDuringStreaming?.(e), true);
  }
  win.__PI_ENH_SYNC_RUNNING_MODEL_SWITCH__ = ctx.fn.syncRunningModelSwitch;
  win.__PI_ENH_RESTORE_RUNNING_MODEL_SWITCH__ = ctx.fn.restoreRunningModelSwitch;

  // Queue detail cache
  const clearQueueDetailCache = () => {
    ctx.queueDetailCacheGeneration++;
    ctx.queuedMessageDetailCache.clear();
    ctx.queuedMessageDetailInFlight.clear();
    ctx.currentQueueDetailCacheBytes = 0;
  };
  ctx.fn.removeComposerQueuePanel = () => { clearQueueDetailCache(); ctx.composerQueuePanel = null; };
  const fetchQueuedMessageDetail = async (sessionId: string, token: string) => {
    const sid = sessionId || ctx.fn.getCurrentSessionId();
    if (ctx.isDisposed || !sid || !token) return null;
    try {
      const res = await win.fetch(`/api/agent/${encodeURIComponent(sid)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "get_queued_message", token }),
      });
      const j = await res.json();
      return res.ok && j.success && j.data ? j.data : null;
    } catch { return null; }
  };
  win.__PI_ENH_FETCH_QUEUED_MESSAGE_DETAIL__ = fetchQueuedMessageDetail;
  win.__PI_ENH_GET_QUEUE_ATTACHMENT_REVISION__ = () => ctx.queueAttachmentRevision;
  win.__PI_ENH_GET_QUEUE_DETAIL_CACHE_STATS__ = () => ({
    count: ctx.queuedMessageDetailCache.size,
    bytes: ctx.currentQueueDetailCacheBytes,
    generation: ctx.queueDetailCacheGeneration,
    inFlightCount: ctx.queuedMessageDetailInFlight.size,
  });
  activeCleanups.push(() => ctx.fn.removeComposerQueuePanel());

  // Markdown formatting listener owner guard
  let activeComposerFormatTextarea: any = null;
  let composerFormatTextareaCleanup: (() => void) | null = null;
  ctx.fn.removeComposerMarkdownFormat = () => {
    composerFormatTextareaCleanup?.();
    composerFormatTextareaCleanup = null;
    activeComposerFormatTextarea = null;
  };
  ctx.fn.syncComposerMarkdownFormat = () => {
    if (!ctx.fn.isPluginEnabled("composer-markdown-format")) { ctx.fn.removeComposerMarkdownFormat(); return; }
    const ta = ctx.fn.findComposerTextarea();
    if (!ta || ta.tagName !== "TEXTAREA" || ta.closest?.('[data-pi-native-composer-host="true"]')) {
      ctx.fn.removeComposerMarkdownFormat();
      return;
    }
    if (activeComposerFormatTextarea !== ta) {
      composerFormatTextareaCleanup?.();
      composerFormatTextareaCleanup = null;
      activeComposerFormatTextarea = ta;
    }
    if (composerFormatTextareaCleanup) return;
    const noop = () => {};
    for (const ev of ["paste", "keydown", "input", "compositionstart", "compositionend"]) ta.addEventListener(ev, noop, ev === "paste");
    composerFormatTextareaCleanup = () => {
      for (const ev of ["paste", "keydown", "input", "compositionstart", "compositionend"]) ta.removeEventListener(ev, noop, ev === "paste");
    };
  };
  win.__PI_ENH_SYNC_COMPOSER_MARKDOWN_FORMAT__ = ctx.fn.syncComposerMarkdownFormat;
  win.__PI_ENH_REMOVE_COMPOSER_MARKDOWN_FORMAT__ = ctx.fn.removeComposerMarkdownFormat;
  activeCleanups.push(ctx.fn.removeComposerMarkdownFormat);
  win.__PI_ENH_SYNC_COMPOSER_CLEAN_PLACEHOLDER__ = () => {};
  win.__PI_ENH_REMOVE_COMPOSER_CLEAN_PLACEHOLDER__ = () => {};

  // Composer modes & Goal bar
  ctx.fn.parseExtensionStatus = (data, key) => {
    const statuses = data?.extensionStatuses || data?.data?.extensionStatuses;
    if (!statuses) return null;
    const item = Array.isArray(statuses) ? statuses.find((s: any) => s && (s.key === key || s.id === key)) : null;
    const text = Array.isArray(statuses) ? (item?.text ?? item?.value ?? null) : (typeof statuses === "object" ? statuses[key] ?? null : null);
    if (!text) return null;
    if (typeof text === "object") return text;
    try { return JSON.parse(text); } catch { return null; }
  };
  const composerSessionState = { lastUrlSid: undefined, lastDraftKey: undefined, synthetic: null, navOverride: null };
  ctx.fn.getEffectiveComposerSessionId = () =>
    (win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng)?.getEffectiveComposerSessionId?.({
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      readNativeComposerDraft: ctx.fn.readNativeComposerDraft,
      doc,
      state: composerSessionState,
    }) ?? ctx.fn.getCurrentSessionId();
  const getSessionComposerMode = (sessionId: string | null) =>
    !sessionId ? (ctx.pendingNewComposerMode?.mode || "normal") : (ctx.composerModesStateMap.get(sessionId)?.mode || "normal");
  const getComposerGoalState = (sessionId = ctx.fn.getEffectiveComposerSessionId()) => getComposerGoalStateFromMap(sessionId, win, ctx.composerModesStateMap);
  function dispatchComposerModeChange(sessionId = ctx.fn.getEffectiveComposerSessionId()) {
    try { win.dispatchEvent(new CustomEvent("pi-enh-composer-mode-change", { detail: { sessionId: sessionId || null, mode: getSessionComposerMode(sessionId), goal: getComposerGoalState(sessionId) } })); } catch {}
  }

  let composerAddMenuEl: any = null;
  ctx.fn.closeComposerAddMenu = () => { composerAddMenuEl = null; };
  ctx.fn.requestSwitchComposerMode = async (targetMode, targetSessionId) => (await getComposerWfCtrl()?.requestSwitchComposerMode?.(targetMode, targetSessionId)) ?? false;
  ctx.fn.querySessionModeState = async (sessionId) => { await getComposerWfCtrl()?.querySessionModeState?.(sessionId); };
  const formatComposerModesStatusText = (raw: any, opts = {}) => (win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng)?.formatComposerModesStatusText?.(raw, opts) ?? String(raw || "");
  ctx.fn.syncComposerGoalBar = () => dispatchComposerModeChange();
  ctx.fn.removeComposerGoalBar = () => dispatchComposerModeChange();
  let isGoalActionRunning = false;
  ctx.fn.handleComposerGoalAction = async (action, targetSessionId) => {
    const eng = win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng;
    if (!eng?.executeComposerGoalAction) return false;
    return eng.executeComposerGoalAction(action, targetSessionId, {
      getEffectiveComposerSessionId: ctx.fn.getEffectiveComposerSessionId,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      getGoalActionRunning: () => isGoalActionRunning,
      setGoalActionRunning: (v: boolean) => { isGoalActionRunning = Boolean(v); },
      incrementModeFetchToken: () => {},
      getComposerModeStore: () => win.__PI_NATIVE_COMPOSER_MODE_STORE__ || null,
      parseExtensionStatus: ctx.fn.parseExtensionStatus,
      composerModesStateMap: ctx.composerModesStateMap,
      requestSwitchComposerMode: ctx.fn.requestSwitchComposerMode,
      syncComposerModes: ctx.fn.syncComposerModes,
      syncComposerGoalBar: ctx.fn.syncComposerGoalBar,
      syncComposerModesBottomStatus: ctx.fn.syncComposerModesBottomStatus,
      querySessionModeState: ctx.fn.querySessionModeState,
      showToast: ctx.fn.showToast,
      fetchFn: win.fetch?.bind(win),
    });
  };
  ctx.fn.syncComposerModes = () => {
    if (!ctx.fn.isPluginEnabled("composer-modes")) { ctx.fn.handleComposerModesDisabled(); return; }
    doc?.querySelectorAll?.(".pi-enh-composer-modes-disabled-notice")?.forEach((el) => { try { el.remove(); } catch {} });
    dispatchComposerModeChange();
  };
  addManagedListener(win, "pi-native-composer-preferences-change", ctx.fn.syncComposerModes);
  const requestExitModeWithVerification = async (sessionId: string | null) => (await getComposerWfCtrl()?.requestExitModeWithVerification?.(sessionId)) ?? false;
  const removeComposerModes = (options = {}) => getComposerWfCtrl()?.removeComposerModes?.(options);
  ctx.fn.handleComposerModesDisabled = () => { ctx.pendingNewComposerMode = null; removeComposerModes({ preserveBackgroundNotice: true }); };
  activeCleanups.push(() => removeComposerModes({ forceCleanNotice: true }));

  Object.assign(win, {
    __PI_ENH_GET_COMPOSER_MODE__: getSessionComposerMode,
    __PI_ENH_GET_COMPOSER_GOAL_STATE__: getComposerGoalState,
    __PI_ENH_GET_EFFECTIVE_COMPOSER_SESSION_ID__: ctx.fn.getEffectiveComposerSessionId,
    __PI_ENH_HANDLE_COMPOSER_GOAL_ACTION__: ctx.fn.handleComposerGoalAction,
    __PI_ENH_SYNC_COMPOSER_MODES__: ctx.fn.syncComposerModes,
    __PI_ENH_REMOVE_COMPOSER_MODES__: removeComposerModes,
    __PI_ENH_SWITCH_COMPOSER_MODE__: ctx.fn.requestSwitchComposerMode,
    __PI_ENH_QUERY_COMPOSER_MODE_STATE__: ctx.fn.querySessionModeState,
    __PI_ENH_EXIT_DISABLED_COMPOSER_MODE__: requestExitModeWithVerification,
    __PI_ENH_REQUEST_EXIT_COMPOSER_MODE__: requestExitModeWithVerification,
    __PI_ENH_OPEN_COMPOSER_ADD_MENU__: (target: any) => openComposerAddMenuWith(target, {
      isPluginEnabled: ctx.fn.isPluginEnabled,
      getAddMenuEl: () => composerAddMenuEl,
      setAddMenuEl: (el) => { composerAddMenuEl = el; },
      closeComposerAddMenu: ctx.fn.closeComposerAddMenu,
    }),
    __PI_ENH_IS_COMPOSER_ADD_MENU_OPEN__: () => Boolean(composerAddMenuEl),
    __PI_ENH_PARSE_COMPOSER_MODES_STATUS_TEXT__: formatComposerModesStatusText,
    __PI_ENH_FORMAT_COMPOSER_MODES_STATUS_TEXT__: formatComposerModesStatusText,
    __PI_ENH_SYNC_COMPOSER_MODES_BOTTOM_STATUS__: ctx.fn.syncComposerModesBottomStatus,
    __PI_ENH_RESTORE_COMPOSER_MODES_BOTTOM_STATUS__: ctx.fn.restoreComposerModesBottomStatus,
    __PI_ENH_COMPOSER_MODES_STATE_MAP__: ctx.composerModesStateMap,
  });

  ctx.fn.syncAtMentionPluginsPluginState = (enabled) => {
    try { win.dispatchEvent(new CustomEvent("pi:at-mention-plugins-preferences-change", { detail: { enabled: Boolean(enabled) } })); } catch {}
  };

  // Image double-click preview
  let imagePreviewCtrl: any = null;
  const getImagePreviewCtrl = () => {
    if (imagePreviewCtrl) return imagePreviewCtrl;
    const eng = win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng;
    if (!eng?.createImagePreviewController) return null;
    imagePreviewCtrl = eng.createImagePreviewController({
      doc,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      announceImageDblClickPreviewPreference: (en: boolean) => getComposerWfCtrl()?.announceImageDblClickPreviewPreference?.(en),
      isNativeImagePreviewTrigger,
      unwrapNativeImagePreviewTarget,
      isEligibleDblClickImage: (el: any) => Boolean(getComposerWfCtrl()?.isEligibleDblClickImage?.(el)),
      collectGalleryImages: (t: any) => getComposerWfCtrl()?.collectGalleryImages?.(t) ?? { items: [], initialIndex: 0 },
      openComposerImageZoomModal,
      closeComposerImageZoomModal: ctx.fn.closeComposerImageZoomModal,
      getActiveZoomDialog: () => ctx.activeZoomDialog,
    });
    return imagePreviewCtrl;
  };
  ctx.fn.syncImageDblClickPreview = () => getImagePreviewCtrl()?.syncImageDblClickPreview?.();
  ctx.fn.removeImageDblClickPreview = () => getImagePreviewCtrl()?.removeImageDblClickPreview?.();
  if (doc) {
    addManagedListener(doc, "click", (e: any) => getImagePreviewCtrl()?.handleImageClick?.(e), true);
    addManagedListener(doc, "dblclick", (e: any) => getImagePreviewCtrl()?.handleImageDblClick?.(e), true);
    addManagedListener(doc, "mouseover", (e: any) => getImagePreviewCtrl()?.handleImageMouseOver?.(e), true);
    addManagedListener(doc, "keydown", (e: any) => getComposerWfCtrl()?.handleSearchShortcutKeydown?.(e), true);
    addManagedListener(doc, "keydown", (e: any) => { if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === "n" || e.key === "N")) getComposerWfCtrl()?.triggerNewSessionComposerFocus?.(); }, true);
  }
  win.__PI_ENH_IS_DBLCLICK_IMAGE__ = (el: any) => Boolean(getComposerWfCtrl()?.isEligibleDblClickImage?.(el));
  win.__PI_ENH_HANDLE_IMAGE_DBLCLICK__ = (e: any) => getImagePreviewCtrl()?.handleImageDblClick?.(e);
  win.__PI_ENH_OPEN_HISTORY_IMAGE__ = (t: any) => Boolean(getComposerWfCtrl()?.openNativeHistoryImage?.(t));
  win.__PI_ENH_SYNC_IMAGE_DBLCLICK_PREVIEW__ = ctx.fn.syncImageDblClickPreview;
  win.__PI_ENH_REMOVE_IMAGE_DBLCLICK_PREVIEW__ = ctx.fn.removeImageDblClickPreview;

  // PWA & Search shortcuts
  (win.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__ || composerWfEng)?.syncPwaStandaloneState?.();
  addManagedListener(win, "popstate", () => getComposerWfCtrl()?.handleBackNavigationGuard?.());
  addManagedListener(win, "pi:mobile-drawer-opened", () => { try { win.history.pushState({ piEnhGuard: "drawer", ts: Date.now() }, ""); } catch {} });

  ctx.fn.getSessionSearchButton = () => doc?.querySelector?.('.sidebar-container button[title*="搜索会话"], .sidebar-container button[aria-label*="搜索会话"], .sidebar-container button[title*="Search sessions"], .sidebar-container button[aria-label*="Search sessions"]') ?? null;
  ctx.fn.getSessionSearchInput = () => doc?.getElementById?.("session-search-input") || doc?.querySelector?.('.sidebar-container input[placeholder*="搜索"], .sidebar-container input[placeholder*="Search"]') || null;
  ctx.fn.isSessionSearchOpen = () => {
    const input = ctx.fn.getSessionSearchInput();
    return Boolean(input && input.offsetParent !== null);
  };
  win.__PI_ENH_TOGGLE_SESSION_SEARCH__ = () => Boolean(ctx.fn.isPluginEnabled("session-search-shortcut") && typeof win.__PI_ENH_NATIVE_TOGGLE_SESSION_SEARCH__ === "function" && win.__PI_ENH_NATIVE_TOGGLE_SESSION_SEARCH__());
  win.__PI_ENH_FOCUS_COMPOSER__ = () => Boolean(getComposerWfCtrl()?.focusComposerEditable?.());

  // Batch delete state & actions
  let batchDeleteInFlight = false;
  let batchStateCtrl: any = null;
  let batchDeleteCtrl: any = null;
  const getBatchStateCtrl = () => {
    if (batchStateCtrl) return batchStateCtrl;
    const eng = win.__PI_ENH_BATCH_DELETE_ENGINE__ || batchDeleteEng;
    if (!eng?.createSessionBatchStateController) return null;
    batchStateCtrl = eng.createSessionBatchStateController({
      win,
      doc,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      getLatestKnownSessionGroups: () => ctx.latestKnownSessionGroups,
      getSelectedSessionBatchIds: () => ctx.selectedSessionBatchIds,
      getBatchMode: () => ctx.isSessionBatchMode,
      setBatchMode: (v: boolean) => { ctx.isSessionBatchMode = Boolean(v); },
      getBatchDeleteInFlight: () => batchDeleteInFlight,
    });
    return batchStateCtrl;
  };
  const getBatchDeleteCtrl = () => {
    if (batchDeleteCtrl) return batchDeleteCtrl;
    const eng = win.__PI_ENH_BATCH_DELETE_ENGINE__ || batchDeleteEng;
    if (!eng?.createBatchDeleteController) return null;
    batchDeleteCtrl = eng.createBatchDeleteController({
      window: win,
      localStorage: win.localStorage,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      getBatchDeleteInFlight: () => batchDeleteInFlight,
      setBatchDeleteInFlight: (v: boolean) => { batchDeleteInFlight = Boolean(v); },
      getSelectedSessionBatchIds: () => ctx.selectedSessionBatchIds,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      markSessionAsDeleted: ctx.fn.markSessionAsDeleted,
      markSessionDeleteConfirmed: ctx.fn.markSessionDeleteConfirmed,
      cleanupDeletedSessionEverywhere: ctx.fn.cleanupDeletedSessionEverywhere,
      cleanupSessionUploadedFiles: ctx.fn.cleanupSessionUploadedFiles,
      restoreSessionDeleteState: ctx.fn.restoreSessionDeleteState,
      resetBatchRangeState: () => getBatchStateCtrl()?.resetBatchRangeState?.(),
      setSessionBatchMode: ctx.fn.setSessionBatchMode,
      notifyNativeSessionBatchState: () => getBatchStateCtrl()?.notifyNativeSessionBatchState?.(),
      requestSessionListRefresh: ctx.fn.requestSessionListRefresh,
      showToast: ctx.fn.showToast,
      sessionDeleteIcon: ctx.sessionDeleteIcon,
    });
    return batchDeleteCtrl;
  };
  ctx.fn.setSessionBatchMode = (a) => {
    const ct = getBatchStateCtrl();
    if (ct) return ct.setSessionBatchMode(a);
    ctx.isSessionBatchMode = Boolean(a);
    if (!ctx.isSessionBatchMode) ctx.selectedSessionBatchIds.clear();
    try {
      const selectedIds = Array.from(ctx.selectedSessionBatchIds);
      win?.dispatchEvent?.(
        new CustomEvent("pi-web:session-batch-change", {
          detail: {
            active: ctx.isSessionBatchMode,
            inFlight: batchDeleteInFlight,
            selectedIds,
            count: selectedIds.length,
          },
        }),
      );
    } catch {}
  };
  ctx.fn.syncSessionBatchActions = () => getBatchStateCtrl()?.syncSessionBatchActions?.();
  const toggleSessionBatchSelect = (s: string, c: boolean, sh: boolean, o: any) => {
    const ct = getBatchStateCtrl();
    if (ct) return ct.toggleSessionBatchSelect(s, c, sh, o);
    if (s) { if (c) ctx.selectedSessionBatchIds.add(s); else ctx.selectedSessionBatchIds.delete(s); }
  };
  const toggleSelectAllBatch = (c: boolean) => getBatchStateCtrl()?.toggleSelectAllBatch?.(c);
  const executeBatchDeleteSessions = (ids: string[], btn: any = null) => getBatchDeleteCtrl()?.executeBatchDeleteSessions?.(ids, btn) ?? Promise.resolve(false);
  Object.assign(win, {
    __PI_ENH_SET_SESSION_BATCH_MODE__: ctx.fn.setSessionBatchMode,
    __PI_ENH_IS_SESSION_BATCH_MODE__: () => Boolean(ctx.isSessionBatchMode),
    __PI_ENH_IS_SESSION_BATCH_BUSY__: () => Boolean(batchDeleteInFlight),
    __PI_ENH_GET_SELECTED_BATCH_SESSION_IDS__: () => Array.from(ctx.selectedSessionBatchIds),
    __PI_ENH_TOGGLE_SESSION_BATCH_SELECT__: toggleSessionBatchSelect,
    __PI_ENH_TOGGLE_SELECT_ALL_BATCH__: toggleSelectAllBatch,
    __PI_ENH_EXECUTE_BATCH_DELETE_SESSIONS__: executeBatchDeleteSessions,
  });
  void getBatchDeleteCtrl()?.resumeBatchDeleteJobs?.();

  // Quick action buttons
  ctx.fn.syncQuickActionButtons = () => {
    notifyComposerSubmissionStateChange();
    const cfg = ctx.fn.getQuickActionsCtrl()?.getQuickActionsConfig?.() ?? null;
    if (!ctx.fn.isPluginEnabled("quick-action-buttons") || (cfg && !cfg.enabled)) {
      ctx.fn.getQuickActionsCtrl()?.restoreQuickActionToolCards?.();
      return;
    }
    ctx.fn.getQuickActionsCtrl()?.hideQuickActionToolCards?.();
    if (!win.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void ctx.fn.refreshQuickActionSelection(false);
  };
  ctx.fn.removeQuickActionButtons = () => {
    ctx.fn.getQuickActionsCtrl()?.restoreQuickActionToolCards?.();
    notifyComposerSubmissionStateChange();
  };
  Object.assign(win, {
    __PI_ENH_REFRESH_QUICK_ACTION_SELECTION__: () => ctx.fn.refreshQuickActionSelection(true),
    __PI_ENH_LOAD_QUICK_ACTION_CONFIG__: () => ctx.fn.loadQuickActionsConfig(),
    __PI_ENH_SYNC_QUICK_ACTIONS__: ctx.fn.syncQuickActionButtons,
    __PI_ENH_SAVE_QUICK_ACTION_CONFIG__: ctx.fn.saveQuickActionsConfig,
    __PI_ENH_GET_QUICK_ACTION_STATE__: () => ctx.fn.getQuickActionsCtrl()?.getStateSummary?.() ?? { syncStatus: "synced", configSource: "default", selection: null, architecture: "post-turn-v2", sessionId: null, guards: {} },
  });
  addManagedListener(win, "pi-native-chat-messages-changed", () => {
    if (!win.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__ && !ctx.fn.isChatSessionRunning()) void ctx.fn.refreshQuickActionSelection(false);
  });
  addManagedListener(win, "pi-native-session-data-change", (e: any) => {
    if (!win.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__ && !ctx.fn.isChatSessionRunning()) {
      void ctx.fn.refreshQuickActionSelection(Boolean(e?.detail?.streamingEnded));
    }
  });
  if (!win.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) {
    void ctx.fn.loadQuickActionsConfig().then(() => ctx.fn.refreshQuickActionSelection(true));
  }

  // Module 06: Chat view metrics, tooltips, minimap, compaction & file preview bridge
  ctx.fn.hideAllTooltips = () => { ctx.activeTooltipType = null; };
  const knownTurnMetrics = new Map<string, any>();
  const setKnownTurnMetric = (entryId: string, metrics: any) => {
    if (!entryId) return;
    if (knownTurnMetrics.size >= 200) {
      const k = knownTurnMetrics.keys().next().value;
      if (k) knownTurnMetrics.delete(k);
    }
    knownTurnMetrics.set(entryId, metrics);
  };
  win.__PI_ENH_KNOWN_TURN_METRICS__ = knownTurnMetrics;
  win.__PI_ENH_FORMAT_SEC__ = ctx.fn.formatSec;

  const getChatViewEng = () => win.__PI_ENH_CHAT_VIEW_ENGINE__ || chatViewEng;
  let chatMetricsRuntime: any = null;
  let metricsFetcherCtrl: any = null;

  const getMetricsRuntime = () => {
    if (chatMetricsRuntime) return chatMetricsRuntime;
    const eng = getChatViewEng();
    if (!eng?.createChatMetricsRuntime) return null;
    chatMetricsRuntime = eng.createChatMetricsRuntime({
      window: win,
      document: doc,
      isDisposed: () => ctx.isDisposed,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      isChatSessionRunning: () => ctx.fn.isChatSessionRunning(),
      isLiveRunning: () => ctx.fn.isLiveRunning(),
      findActiveStopButton: ctx.fn.findActiveStopButton,
      addManagedTimeout,
      scheduleCurrentSessionMetrics: (d: number) => ctx.fn.scheduleCurrentSessionMetrics(d),
      syncAllTaskToolAutoCollapse: ctx.fn.syncAllTaskToolAutoCollapse,
      knownTurnMetrics,
      setKnownTurnMetric,
      formatSec: ctx.fn.formatSec,
      getUsageTooltip: () => ctx.usageTooltip,
      hideUsageTooltip: () => { if (ctx.activeTooltipType === "usage") ctx.activeTooltipType = null; },
    });
    win.__PI_ENH_ACTIVE_TURNS__ = chatMetricsRuntime.activeSessionTurns;
    win.__PI_ENH_KNOWN_STEP_SPEEDS__ = chatMetricsRuntime.knownStepSpeeds;
    win.__PI_ENH_LIVE_STEP_SPEEDS__ = chatMetricsRuntime.liveStepSpeeds;
    return chatMetricsRuntime;
  };

  ctx.fn.getMetricsFetcherCtrl = () => {
    if (metricsFetcherCtrl) return metricsFetcherCtrl;
    const eng = getChatViewEng();
    if (!eng?.createSessionMetricsFetcher) return null;
    metricsFetcherCtrl = eng.createSessionMetricsFetcher({
      win,
      isDisposed: () => ctx.isDisposed,
      isLoginPage: ctx.fn.isLoginPage,
      isMobileEnvironment: ctx.fn.isMobileEnvironment,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      setObservedSessionId: (s: string | null) => { ctx.observedSessionId = s; },
      getSessionMemoryCache: () => ctx.sessionMemoryCache,
      getInFlightSessionDetailRequests: () => ctx.inFlightSessionDetailRequests,
      findCompatibleSessionDetail: (e: any, u: any) => win.__PI_ENH_SESSION_CACHE_ENGINE__?.findCompatibleSessionDetail?.(e, u) ?? e?.detailRequests?.get(u) ?? null,
      parseSessionData: (d: any, s: any) => getMetricsRuntime()?.parseSessionData?.(d, s),
      addManagedTimeout,
      clearManagedTimeout,
    });
    return metricsFetcherCtrl;
  };
  Object.defineProperty(win, "__PI_ENH_METRICS_ABORT_CONTROLLER__", {
    configurable: true,
    get() { return ctx.fn.getMetricsFetcherCtrl()?.getAbortController?.() ?? null; },
  });

  ctx.fn.recordActiveTurnStart = (s, t, e = null, a = false) => getMetricsRuntime()?.recordActiveTurnStart?.(s, t, e, a);
  ctx.fn.getActiveTurnStartTime = (s) => getMetricsRuntime()?.getActiveTurnStartTime?.(s) ?? null;
  ctx.fn.clearActiveTurn = (s) => getMetricsRuntime()?.clearActiveTurn?.(s);
  ctx.fn.handleModelSpeedStreamEvent = (s, d) => getMetricsRuntime()?.handleModelSpeedStreamEvent?.(s, d);
  ctx.fn.syncAllModelSpeedBadges = () => getMetricsRuntime()?.syncAllModelSpeedBadges?.();
  ctx.fn.getMessageEntryId = (el) => !el || typeof el.getAttribute !== "function" ? null : (el.getAttribute("data-entry-id") || el.closest?.("[data-entry-id]")?.getAttribute?.("data-entry-id") || el.querySelector?.("[data-entry-id]")?.getAttribute?.("data-entry-id") || null);
  ctx.fn.findUserMessages = () => (doc?.querySelectorAll ? Array.from(doc.querySelectorAll('[data-message-role="user"]')) : []);
  ctx.fn.findMessageMetricsHost = (msg) => (msg?.querySelector ? msg.querySelector('[data-pi-enh-message-metrics-host="true"]') : null);

  Object.assign(win, {
    __PI_ENH_ACTIVE_TURNS__: new Map(),
    __PI_ENH_RECORD_ACTIVE_TURN_START__: ctx.fn.recordActiveTurnStart,
    __PI_ENH_GET_ACTIVE_TURN_START__: ctx.fn.getActiveTurnStartTime,
    __PI_ENH_CLEAR_ACTIVE_TURN__: ctx.fn.clearActiveTurn,
    __PI_ENH_LIVE_STEP_SPEEDS__: new Map(),
    __PI_ENH_HANDLE_MODEL_SPEED_STREAM_EVENT__: ctx.fn.handleModelSpeedStreamEvent,
    __PI_ENH_KNOWN_STEP_SPEEDS__: new Map(),
  });
  getMetricsRuntime();

  ctx.fn.syncToolCardLayoutStability = () => {
    doc?.documentElement?.classList?.toggle("pi-enh-tool-card-layout-stability-active", ctx.fn.isPluginEnabled("tool-card-layout-stability"));
  };
  ctx.fn.syncAllTaskToolAutoCollapse = () => {
    const r = doc?.documentElement;
    if (!r) return;
    r.classList.toggle("pi-enh-tool-collapse-active", ctx.fn.isPluginEnabled("task-tool-auto-collapse"));
    r.classList.toggle("pi-enh-chat-running", Boolean(ctx.fn.isChatSessionRunning()));
  };
  win.__PI_ENH_HAS_PENDING_TOOL_COLLAPSE__ = () => false;
  win.__PI_ENH_FORCE_TOOL_COLLAPSE__ = ctx.fn.syncAllTaskToolAutoCollapse;

  const historyDedupState = { accepted: null as any };
  ctx.fn.deduplicateHistoryPage = async (url, response) => {
    const eng = getChatViewEng();
    const fallbackResp = (d: any, h = {}, s = "HIT") => win.__PI_ENH_SESSION_CACHE_ENGINE__?.createCachedResponse?.(d, h, s) ?? new Response(JSON.stringify(d));
    return eng?.deduplicateHistoryPage
      ? eng.deduplicateHistoryPage(url, response, {
          isPluginEnabled: ctx.fn.isPluginEnabled,
          getCurrentSessionId: ctx.fn.getCurrentSessionId,
          getChatScrollContainer: ctx.fn.getChatScrollContainer,
          createCachedResponse: fallbackResp,
          win,
          state: historyDedupState,
        })
      : response;
  };
  activeCleanups.push(() => { historyDedupState.accepted = null; });

  const clampMinimapTurnSetting = (v: any, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 1 ? Math.min(1000, Math.round(n)) : fb;
  };
  const getMinimapHistorySettings = () => ({
    initialTurns: clampMinimapTurnSetting(ctx.fn.getPluginSetting("chat-minimap-navigator", "initialTurns"), 20),
    stepTurns: clampMinimapTurnSetting(ctx.fn.getPluginSetting("chat-minimap-navigator", "stepTurns"), 20),
  });
  const setMinimapInitialTurns = (v: any) => ctx.fn.setPluginSetting("chat-minimap-navigator", "initialTurns", clampMinimapTurnSetting(v, 20));
  const setMinimapStepTurns = (v: any) => ctx.fn.setPluginSetting("chat-minimap-navigator", "stepTurns", clampMinimapTurnSetting(v, 20));
  const getNativeMinimapOpenRatio = (y: number) => {
    if (typeof y !== "number" || !Number.isFinite(y)) return undefined;
    const h = win.innerHeight || doc?.documentElement?.clientHeight || 0;
    return h > 0 ? Math.max(0, Math.min(1, y / h)) : undefined;
  };
  const openMinimapPreview = (y: number) => {
    if (!ctx.fn.isPluginEnabled("chat-minimap-navigator")) return;
    if (typeof win.__PI_ENH_OPEN_MINIMAP__ === "function") win.__PI_ENH_OPEN_MINIMAP__(getNativeMinimapOpenRatio(y));
    else win.dispatchEvent(new CustomEvent("pi:minimap-open", { detail: { ratio: getNativeMinimapOpenRatio(y) } }));
  };
  const closeMinimapPreview = () => {
    if (typeof win.__PI_ENH_CLOSE_MINIMAP__ === "function") win.__PI_ENH_CLOSE_MINIMAP__();
    else win.dispatchEvent(new CustomEvent("pi:minimap-close"));
  };
  const syncMinimapEnhancements = () => {
    const enabled = ctx.fn.isPluginEnabled("chat-minimap-navigator");
    win.dispatchEvent(new CustomEvent("pi:minimap-preferences-change", { detail: { enabled, ...getMinimapHistorySettings() } }));
    if (!enabled) closeMinimapPreview();
  };
  Object.assign(win, {
    __PI_ENH_OPEN_MINIMAP_PREVIEW__: openMinimapPreview,
    __PI_ENH_CLOSE_MINIMAP_PREVIEW__: closeMinimapPreview,
    __PI_ENH_ANIMATE_CLOSE_MINIMAP_PREVIEW__: (cb?: () => void) => { closeMinimapPreview(); cb?.(); },
    __PI_ENH_GET_MINIMAP_HISTORY_SETTINGS__: getMinimapHistorySettings,
    __PI_ENH_SET_MINIMAP_INITIAL_TURNS__: setMinimapInitialTurns,
    __PI_ENH_SET_MINIMAP_STEP_TURNS__: setMinimapStepTurns,
    __PI_ENH_SYNC_MINIMAP__: syncMinimapEnhancements,
  });

  try { win.dispatchEvent(new CustomEvent("pi:scroll-bottom-preferences", { detail: { enabled: ctx.fn.isPluginEnabled("scroll-to-bottom") } })); } catch {}

  ctx.fn.saveCurrentSessionScrollForReload = () => {
    win.dispatchEvent(new Event("pi-chat-save-scroll-position"));
    try { return win.sessionStorage?.getItem(SESSION_SCROLL_STORAGE_KEY) ?? null; } catch { return null; }
  };
  const releaseHistoryTailForMinimapNavigation = () => {
    if ((doc?.activeElement as any)?.matches?.('.pi-enh-formatted-composer[contenteditable="true"], textarea.chat-input-textarea')) {
      (doc?.activeElement as HTMLElement)?.blur?.();
    }
    const s = ctx.fn.getChatScrollContainer();
    if (s) {
      const m = Math.max(0, s.scrollHeight - s.clientHeight);
      if (m > 120 && m - s.scrollTop <= 8) { s.scrollTop = m - 24; s.dispatchEvent(new Event("scroll")); }
    }
    const sid = ctx.fn.getCurrentSessionId();
    if (s?.dataset?.piNativeScrollOwner === sid && s.dataset.piNativeScrollRestoring === "true") {
      win.dispatchEvent(new Event("pi-chat-cancel-scroll-restore"));
    }
  };
  if (doc) addManagedListener(doc, "pi:minimap-navigation", releaseHistoryTailForMinimapNavigation);
  ctx.fn.armHistoryScrollRestore = () => {
    if (ctx.fn.isPluginEnabled("history-scroll-stability") && typeof win.__PI_ENH_PREPARE_HISTORY_COMMIT__ === "function") {
      win.__PI_ENH_PREPARE_HISTORY_COMMIT__();
    }
  };

  ctx.fn.removeCompactionEnhancements = () => {
    for (const btn of doc?.querySelectorAll?.(".pi-enh-compaction-toggle-btn") ?? []) btn.remove();
    for (const el of doc?.querySelectorAll?.(".pi-enh-compaction-header") ?? []) {
      const anyEl = el as any;
      if (anyEl._piEnhCompactionHeaderClick) {
        try { el.removeEventListener("click", anyEl._piEnhCompactionHeaderClick); } catch {}
        anyEl._piEnhCompactionHeaderClick = null;
      }
      el.classList.remove("pi-enh-compaction-header");
      el.removeAttribute("data-user-expanded");
    }
    for (const el of doc?.querySelectorAll?.(".pi-enh-compaction-body") ?? []) {
      el.classList.remove("pi-enh-compaction-body");
      el.removeAttribute("data-user-expanded");
      (el as HTMLElement).style.display = "";
    }
  };
  ctx.fn.syncCompactionCards = () =>
    getChatViewEng()?.syncCompactionCards?.({
      doc,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      syncCompactionActiveState: () => doc?.documentElement?.classList?.toggle("pi-enh-compaction-collapse-active", ctx.fn.isPluginEnabled("compaction-auto-collapse")),
      removeCompactionEnhancements: ctx.fn.removeCompactionEnhancements,
    });
  win.__PI_ENH_SYNC_COMPACTION__ = ctx.fn.syncCompactionCards;
  win.__PI_ENH_REMOVE_COMPACTION__ = ctx.fn.removeCompactionEnhancements;

  ctx.observedSessionId = ctx.fn.getCurrentSessionId();
  ctx.fn.scheduleCurrentSessionMetrics = (delay = 0) => ctx.fn.getMetricsFetcherCtrl()?.scheduleCurrentSessionMetrics?.(delay);
  win.__PI_ENH_SCHEDULE_CURRENT_SESSION_METRICS__ = ctx.fn.scheduleCurrentSessionMetrics;

  if (doc && !doc.getElementById?.(MARKDOWN_LIST_FIX_STYLE_ID)) {
    const st = doc.createElement("style");
    st.id = MARKDOWN_LIST_FIX_STYLE_ID;
    st.textContent = `.markdown-body ol{padding-left:32px!important}@media(max-width:640px){.markdown-body ol{padding-left:34px!important}}header,[data-mobile-toolbar="true"],#mobile-toolbar-actions,.sidebar-container,.chat-composer-footer,.chat-composer-card:not(textarea):not(input),.chat-composer-goal-host,.chat-composer-goal-summary,.extension-status-shelf,.extension-status-line,.assistant-message-copy,.pi-enh-turn-number-badge,[data-message-role="assistant"]>div:first-child,button,summary{-webkit-user-select:none!important;user-select:none!important}.markdown-body,.markdown-user-message,textarea,input{-webkit-user-select:text!important;user-select:text!important}`;
    (doc.head || doc.documentElement)?.appendChild?.(st);
  }

  ctx.fn.executeSyncStep = (fn) => {
    if (ctx.isDisposed || typeof fn !== "function") return;
    const fnName = fn.name || "anonymousSyncStep";
    const recordErr = (e: any) => getChatViewEng()?.recordSyncStepError?.(ctx.syncOperationErrors, fnName, e);
    try {
      const res = fn();
      if (res && typeof res.then === "function") {
        res.then(() => { if (!ctx.isDisposed) ctx.syncOperationErrors.delete(fnName); }, (e: any) => { if (!ctx.isDisposed) recordErr(e); });
      } else {
        ctx.syncOperationErrors.delete(fnName);
      }
    } catch (e) { recordErr(e); }
  };

  const ALL_SYNC_STEPS: Array<{ fn: () => any; scope: string }> = [
    { fn: () => (ctx.fn as any).syncModelScopeWarnings?.(), scope: "full" },
    { fn: () => hideQuickActionAnalysisCardsInDoc(doc), scope: "full" },
    { fn: () => ctx.fn.syncQuickActionButtons(), scope: "full" },
    { fn: () => ctx.fn.syncBottomShortcutsBar(), scope: "full" },
    { fn: () => ctx.fn.syncProjectStatusIndicators(), scope: "full" },
    { fn: () => ctx.fn.syncSessionBatchActions(), scope: "full" },
    { fn: () => ctx.fn.syncSessionItemCompact(), scope: "full" },
    { fn: () => ctx.fn.syncSessionColorEffects(), scope: "full" },
    { fn: () => ctx.fn.syncSessionSectionHeaders(), scope: "full" },
    { fn: () => ctx.fn.syncSessionSearchTagFilterBar(), scope: "full" },
    { fn: () => ctx.fn.highlightSearchResultsKeywords(), scope: "full" },
    { fn: () => ctx.fn.syncComposerImageZoom(), scope: "full" },
    { fn: () => ctx.fn.syncRunningModelSwitch(), scope: "full" },
    { fn: () => ctx.fn.syncComposerMarkdownFormat(), scope: "full" },
    { fn: () => ctx.fn.syncComposerModes(), scope: "full" },
    { fn: () => ctx.fn.syncImageDblClickPreview(), scope: "full" },
    { fn: () => ctx.fn.scanNativeNotices(doc), scope: "full" },
  ];

  let mutationClassifier: any = null;
  const getMutationClassifier = () => {
    if (mutationClassifier) return mutationClassifier;
    const eng = getChatViewEng();
    if (!eng?.createDomMutationClassifier) return null;
    mutationClassifier = eng.createDomMutationClassifier({
      doc,
      getChatContentContainer: ctx.fn.getChatContentContainer,
      isChatSessionRunning: () => Boolean(ctx.fn.isChatSessionRunning()),
      isEditorLocalTextOrNodeMutationFn: isEditorLocalTextOrNodeMutation,
      streamingDomSignalSelector: STREAMING_DOM_SIGNAL_SELECTOR,
      nowFn: () => Date.now(),
    });
    return mutationClassifier;
  };
  ctx.fn.isHardIgnoredNativeReactElement = (n) => Boolean(getMutationClassifier()?.isHardIgnoredNativeReactElement?.(n));
  win.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__ = ctx.fn.isHardIgnoredNativeReactElement;
  activeCleanups.push(() => {
    if (win.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__ === ctx.fn.isHardIgnoredNativeReactElement) {
      delete win.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__;
    }
  });

  ctx.fn.runAllSyncOperations = (scopeOrOptions) => runAllSyncOperationsWith(scopeOrOptions, {
    isDisposed: () => ctx.isDisposed,
    isHardIgnoredNativeReactElement: ctx.fn.isHardIgnoredNativeReactElement,
    withMutationGuard,
    steps: ALL_SYNC_STEPS,
    executeSyncStep: ctx.fn.executeSyncStep,
  });
  win.__PI_ENH_RUN_ALL_SYNC_OPERATIONS__ = ctx.fn.runAllSyncOperations;
  win.__PI_ENH_EXECUTE_SYNC_STEP__ = ctx.fn.executeSyncStep;
  win.__PI_ENH_SYNC_OPERATION_ERRORS__ = ctx.syncOperationErrors;

  const classifyChatMutations = (mutations: any, container: any) => {
    const clf = getMutationClassifier();
    if (clf?.classifyChatMutations) return clf.classifyChatMutations(mutations, container);
    if (!mutations || mutations.length === 0) return { scope: "none", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
    let sawFull = false;
    for (const m of mutations) {
      if (!m || isEditorLocalTextOrNodeMutation(m)) continue;
      sawFull = true;
    }
    return { scope: sawFull ? "full" : "none", urgent: sawFull, streamingMicroOnly: false, filteredNoiseOnly: !sawFull };
  };

  let domSchedulerCtrl: any = null;
  const getDomSchedulerCtrl = () => {
    if (domSchedulerCtrl) return domSchedulerCtrl;
    const eng = getChatViewEng();
    if (!eng?.createDomSchedulerController) return null;
    domSchedulerCtrl = eng.createDomSchedulerController({
      win,
      document: doc,
      activeCleanups,
      isDisposed: () => ctx.isDisposed,
      getIsMutatingInternally: () => ctx.isMutatingInternally,
      setHasDeferredSync: (v: boolean) => { ctx.hasDeferredSync = v; },
      isChatStreamingActive: (c: any) => Boolean(getMutationClassifier()?.isChatStreamingActive?.(c) ?? ctx.fn.isChatSessionRunning()),
      getChatContentContainer: ctx.fn.getChatContentContainer,
      classifyChatMutations,
      runAllSyncOperations: ctx.fn.runAllSyncOperations,
      resetStreamingBurst: () => { getMutationClassifier()?.resetStreamingBurst?.(); },
      refreshQuickActionSelection: ctx.fn.refreshQuickActionSelection,
      streamingThrottleMs: STREAMING_DOM_SYNC_THROTTLE_MS,
      idleDebounceMs: IDLE_DOM_SYNC_DEBOUNCE_MS,
      streamingSettleDelayMs: STREAMING_SETTLE_DELAY_MS,
      MutationObserverCtor: typeof MutationObserver !== "undefined" ? MutationObserver : undefined,
      requestAnimationFrameFn: typeof requestAnimationFrame !== "undefined" ? requestAnimationFrame : undefined,
      cancelAnimationFrameFn: typeof cancelAnimationFrame !== "undefined" ? cancelAnimationFrame : undefined,
      setTimeoutFn: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeoutFn: (id: any) => clearTimeout(id),
      nowFn: () => Date.now(),
    });
    return domSchedulerCtrl;
  };
  ctx.fn.cancelPendingDomSyncSchedule = () => getDomSchedulerCtrl()?.cancelPendingDomSyncSchedule?.();
  ctx.fn.notifyChatStreamingEnded = () => getDomSchedulerCtrl()?.notifyChatStreamingEnded?.();
  win.__PI_ENH_NOTIFY_STREAMING_ENDED__ = ctx.fn.notifyChatStreamingEnded;
  ctx.fn.scheduleDomSync = (rawScope, rawOpts) => getDomSchedulerCtrl()?.scheduleDomSync?.(rawScope, rawOpts);
  win.__PI_ENH_WITH_MUTATION_GUARD__ = withMutationGuard;
  win.__PI_ENH_SCHEDULE_DOM_SYNC__ = ctx.fn.scheduleDomSync;
  win.__PI_ENH_HAS_DEFERRED_SYNC__ = () => ctx.hasDeferredSync;
  getDomSchedulerCtrl()?.initChatObserver?.();

  ctx.fn.syncSidebarRowsImmediate = () =>
    withMutationGuard(() => {
      ctx.fn.syncSessionItemCompact();
      ctx.fn.syncSessionBatchActions();
      ctx.fn.syncSessionColorEffects();
      ctx.fn.syncSessionSectionHeaders();
    });
  ctx.fn.scheduleSidebarRowsSync = () => {
    if (ctx.isDisposed || ctx.sidebarSyncFrameId !== null || ctx.sidebarSyncTimerId !== null) return;
    const run = () => {
      ctx.sidebarSyncFrameId = null;
      ctx.sidebarSyncTimerId = null;
      if (!ctx.isDisposed && !ctx.isMutatingInternally) ctx.fn.syncSidebarRowsImmediate();
    };
    if (typeof requestAnimationFrame === "function") ctx.sidebarSyncFrameId = requestAnimationFrame(run);
    else ctx.sidebarSyncTimerId = setTimeout(run, 16);
  };
  let sidebarObserverCtrl: any = null;
  ctx.fn.initSidebarObserver = () => {
    const eng = getChatViewEng();
    if (!eng?.initSidebarObserverController || sidebarObserverCtrl) return;
    sidebarObserverCtrl = eng.initSidebarObserverController({
      document: doc,
      activeCleanups,
      MutationObserverCtor: typeof MutationObserver !== "undefined" ? MutationObserver : undefined,
      isMutatingInternally: () => ctx.isMutatingInternally,
      hasRelevantSidebarStructureChange: (muts: any) => Boolean(getMutationClassifier()?.hasRelevantSidebarStructureChange?.(muts)),
      scheduleSidebarRowsSync: ctx.fn.scheduleSidebarRowsSync,
    });
    ctx.sidebarObserver = sidebarObserverCtrl?.observer || null;
    if (ctx.sidebarObserver) activeCleanups.push(() => { ctx.sidebarObserver = null; sidebarObserverCtrl = null; });
  };
  ctx.fn.initSidebarObserver();

  ctx.fn.startCodeBlockScanGuard = () => { if (ctx.fn.isPluginEnabled("code-block-scan-guard")) getChatViewEng()?.manageCodeScanGuard?.("start", doc); };
  ctx.fn.stopCodeBlockScanGuard = () => { getChatViewEng()?.manageCodeScanGuard?.("stop", doc); };
  activeCleanups.push(() => { try { ctx.fn.stopCodeBlockScanGuard(); } catch {} });

  win.__PI_ENH_BUILD_LOCAL_FILE_API_URL__ = (p: string, sid?: string) => getChatViewEng()?.buildLocalFileApiUrl?.(p, sid, ctx.fn.getCurrentSessionId) ?? null;
  ctx.fn.syncLocalPathLauncher = () => getChatViewEng()?.syncLocalPathLauncher?.(ctx.fn.isPluginEnabled, ctx.fn.getCurrentSessionId);
  ctx.fn.removeLocalPathLauncher = () => getChatViewEng()?.removeLocalPathLauncher?.();
  if (doc) addManagedListener(doc, "click", (e: any) => getChatViewEng()?.onLocalPathClick?.(e, { window: win, copyText: ctx.fn.copyText, showToast: ctx.fn.showToast }));

  ctx.fn.handleObsidianFileFetch = async (i, init, u, af) => {
    const e = getChatViewEng();
    return e?.handleUniversalCrossPlatformFileFetch ? e.handleUniversalCrossPlatformFileFetch(i, init, u, af, { win, originalWindowFetch: ctx.originalWindowFetch, viewerFileContentCache: ctx.viewerFileContentCache }) : af(i, init);
  };
  win.__PI_ENH_HANDLE_OBSIDIAN_FETCH__ = ctx.fn.handleObsidianFileFetch;
  win.__PI_ENH_OPEN_FILE_IN_RIGHT_VIEWER__ = (p: string) => getChatViewEng()?.openFileInRightViewer?.(p, win) ?? false;
  win.__PI_ENH_CHECK_AGENT_UPDATE__ = (f = false) => getChatViewEng()?.checkPiAgentUpdate?.(f, () => ctx.fn.scheduleDomSync());
  getChatViewEng()?.setupExclusiveMediaPlayback?.({ addManagedListener, activeCleanups, isDisposed: () => ctx.isDisposed });

  // Stopwatch + lifecycle handlers
  let stopwatchCtrl: any = null;
  const getStopwatchCtrl = () => {
    if (stopwatchCtrl) return stopwatchCtrl;
    const eng = getChatViewEng();
    if (!eng?.createLiveStopwatchController) return null;
    stopwatchCtrl = eng.createLiveStopwatchController({
      window: win,
      document: doc,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      findUserMessages: ctx.fn.findUserMessages,
      findActiveStopButton: ctx.fn.findActiveStopButton,
      findComposerTextarea: ctx.fn.findComposerTextarea,
      getComposerEffectivePlaceholder: ctx.fn.getComposerEffectivePlaceholder,
      isRunningPlaceholderText: ctx.fn.isRunningPlaceholderText,
      isComposerIndicatingRunning: ctx.fn.isComposerIndicatingRunning,
      isComposerExplicitlyIdle: ctx.fn.isComposerExplicitlyIdle,
      isServerRunningForSession: ctx.fn.isServerRunningForSession,
      isSessionTerminallySettled: (sid: string) => ctx.fn.isSessionTerminallySettled(sid),
      getProjectStatusModel: () => ctx.projectStatusModel,
      getActiveTurnStartTime: ctx.fn.getActiveTurnStartTime,
      recordActiveTurnStart: ctx.fn.recordActiveTurnStart,
      clearActiveTurn: ctx.fn.clearActiveTurn,
      scheduleCurrentSessionMetrics: ctx.fn.scheduleCurrentSessionMetrics,
      formatSec: ctx.fn.formatSec,
      getMessageEntryId: ctx.fn.getMessageEntryId,
      knownTurnMetrics,
      setKnownTurnMetric,
      insertDurationBadge: (m: any, s: any, q: any, t: any, u: any, a: any) => getChatViewEng()?.insertDurationBadge?.(m, s, q, t, u, a, null, 0, 0, 0, { findMessageMetricsHost: ctx.fn.findMessageMetricsHost, formatSec: ctx.fn.formatSec }),
      syncAllModelSpeedBadges: ctx.fn.syncAllModelSpeedBadges,
      hasActiveAskUserOnScreen: () => Boolean(ctx.fn.getProjectStatusCtrl()?.hasActiveAskUserOnScreen?.()),
      isCurrentSessionInAttention: (sid: string) => Boolean(ctx.fn.getProjectStatusCtrl()?.isCurrentSessionInAttention?.(sid)),
      notifyChatStreamingEnded: ctx.fn.notifyChatStreamingEnded,
      getState: () => ({
        activeTurnStartTime: ctx.activeTurnStartTime,
        activeTurnEntryId: ctx.activeTurnEntryId,
        wasRunning: ctx.wasRunning,
        notRunningConsecutiveTicks: ctx.notRunningConsecutiveTicks,
      }),
      setState: (p: any) => {
        if ("activeTurnStartTime" in p) ctx.activeTurnStartTime = p.activeTurnStartTime;
        if ("activeTurnEntryId" in p) ctx.activeTurnEntryId = p.activeTurnEntryId;
        if ("wasRunning" in p) ctx.wasRunning = p.wasRunning;
        if ("notRunningConsecutiveTicks" in p) ctx.notRunningConsecutiveTicks = p.notRunningConsecutiveTicks;
      },
    });
    return stopwatchCtrl;
  };
  ctx.fn.handleSessionSwitchLiveCleanup = () => getStopwatchCtrl()?.handleSessionSwitchLiveCleanup?.();
  ctx.fn.isLiveRunning = (sid) => getStopwatchCtrl()?.isLiveRunning?.(sid) ?? false;
  win.__PI_ENH_IS_LIVE_RUNNING__ = ctx.fn.isLiveRunning;
  ctx.liveStopwatchIntervalId = addManagedInterval(() => getStopwatchCtrl()?.tickLiveDuration?.(), 400);

  if (doc) {
    addManagedListener(doc, "click", (e: any) => {
      const btn = e.target?.closest?.("button, a");
      if (!btn) return;
      const t = `${btn.getAttribute("title") || ""} ${btn.getAttribute("aria-label") || ""}`;
      const txt = String(btn.textContent || "").trim();
      if (t.includes("新建会话") || t.includes("New session") || txt === "新建" || txt === "New" || btn.hasAttribute("data-pi-enh-new-session")) {
        ctx.fn.handleSessionSwitchLiveCleanup();
      }
    }, true);
  }

  const reconcileSessionViewLifecycle = (reason = "event") => {
    getChatViewEng()?.runLifecycleReconcile?.(reason, {
      doc,
      isDisposed: () => ctx.isDisposed,
      isLoginPage: ctx.fn.isLoginPage,
      isChatSessionRunning: () => ctx.fn.isChatSessionRunning(),
      getLastRecordedRunningState: () => ctx.lastRecordedRunningState,
      setLastRecordedRunningState: (v: boolean) => { ctx.lastRecordedRunningState = v; },
      getObservedSessionId: () => ctx.observedSessionId,
      setObservedSessionId: (s: string | null) => { ctx.observedSessionId = s; },
      setAutoLoadEarlierTriggered: (v: boolean) => { ctx.autoLoadEarlierTriggered = v; },
      getCurrentSessionId: ctx.fn.getCurrentSessionId,
      isPluginEnabled: ctx.fn.isPluginEnabled,
      notifyChatStreamingEnded: ctx.fn.notifyChatStreamingEnded,
      scheduleCurrentSessionMetrics: ctx.fn.scheduleCurrentSessionMetrics,
      refreshQuickActionSelection: () => !win.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__ && ctx.fn.refreshQuickActionSelection(true),
      handleSessionSwitchLiveCleanup: ctx.fn.handleSessionSwitchLiveCleanup,
      syncAllTaskToolAutoCollapse: ctx.fn.syncAllTaskToolAutoCollapse,
      syncComposerMarkdownFormat: ctx.fn.syncComposerMarkdownFormat,
      syncComposerModes: ctx.fn.syncComposerModes,
      syncComposerQueuePanel: ctx.fn.syncComposerQueuePanel,
      scheduleTerminalSyncCheck: ctx.fn.scheduleTerminalSyncCheck,
      syncComposerDraftSessionContext: ctx.fn.syncComposerDraftSessionContext,
      scheduleDomSync: ctx.fn.scheduleDomSync,
    });
  };
  addManagedListener(win, "online", () => {
    ctx.fn.requestProjectStatusRefresh();
    const id = ctx.fn.getActiveSessionId() || ctx.fn.getCurrentSessionId();
    if (id) ctx.fn.scheduleTerminalSyncCheck(id, { reason: "online", force: true });
  });
  addManagedListener(win, "resize", () => { ctx.fn.syncSessionItemCompact(); syncMinimapEnhancements(); });
  addManagedListener(win, "pi-native-session-data-change", (e: any) => {
    if (e.detail?.sessionId === ctx.fn.getCurrentSessionId()) ctx.fn.scheduleCurrentSessionMetrics(0);
    reconcileSessionViewLifecycle("session-data");
  });
  addManagedListener(win, "pi-enh-state-change", () => reconcileSessionViewLifecycle("state-change"));
  if (doc) {
    addManagedListener(doc, "visibilitychange", () => {
      ctx.fn.setProjectStatusMonitoring(ctx.fn.isPluginEnabled("project-status-indicator"));
      if (doc.visibilityState === "visible") {
        ctx.fn.syncProjectStatusIndicators();
        const id = ctx.fn.getActiveSessionId() || ctx.fn.getCurrentSessionId();
        if (id) ctx.fn.scheduleTerminalSyncCheck(id, { reason: "visibility" });
        reconcileSessionViewLifecycle("visibility");
      }
    });
  }
  addManagedListener(win, "pageshow", (e: any) => {
    if (e.persisted) {
      if (doc?.visibilityState !== "hidden") ctx.fn.setProjectStatusMonitoring(ctx.fn.isPluginEnabled("project-status-indicator"));
      const id = ctx.fn.getActiveSessionId() || ctx.fn.getCurrentSessionId();
      if (id) ctx.fn.scheduleTerminalSyncCheck(id, { reason: "pageshow" });
      if (doc?.visibilityState !== "hidden") reconcileSessionViewLifecycle("pageshow");
    }
  });
  addManagedListener(win, "pagehide", () => ctx.fn.setProjectStatusMonitoring(false));

  getChatViewEng()?.installSessionViewLifecycleHandlers?.({
    window: win,
    onlyRouterPatch: true,
    isDisposed: () => ctx.isDisposed,
    isLoginPage: ctx.fn.isLoginPage,
    isPluginEnabled: ctx.fn.isPluginEnabled,
    isChatSessionRunning: () => ctx.fn.isChatSessionRunning(),
    getObservedSessionId: () => ctx.observedSessionId,
    setObservedSessionId: (s: string | null) => { ctx.observedSessionId = s; },
    setAutoLoadEarlierTriggered: (v: boolean) => { ctx.autoLoadEarlierTriggered = v; },
    getLastRecordedRunningState: () => ctx.lastRecordedRunningState,
    setLastRecordedRunningState: (v: boolean) => { ctx.lastRecordedRunningState = v; },
    syncAllTaskToolAutoCollapse: ctx.fn.syncAllTaskToolAutoCollapse,
    setProjectStatusMonitoring: ctx.fn.setProjectStatusMonitoring,
    setProjectStatusDisposed: (v: boolean) => { ctx.projectStatusDisposed = v; },
    notifyChatStreamingEnded: ctx.fn.notifyChatStreamingEnded,
    refreshQuickActionSelection: (f?: boolean) => ctx.fn.refreshQuickActionSelection(f),
    scheduleDomSync: ctx.fn.scheduleDomSync,
    activeCleanups,
    addManagedListener,
    clearHistorySyncWarning: () => {},
    handleSessionSwitchLiveCleanup: ctx.fn.handleSessionSwitchLiveCleanup,
    syncComposerMarkdownFormat: ctx.fn.syncComposerMarkdownFormat,
    syncComposerModes: ctx.fn.syncComposerModes,
    syncComposerQueuePanel: ctx.fn.syncComposerQueuePanel,
    syncComposerDraftSessionContext: ctx.fn.syncComposerDraftSessionContext,
    scheduleCurrentSessionMetrics: ctx.fn.scheduleCurrentSessionMetrics,
    getCurrentSessionId: ctx.fn.getCurrentSessionId,
    getSessionIdFromCurrentUrl: ctx.fn.getSessionIdFromCurrentUrl,
    markProjectCompletionRead: ctx.fn.markProjectCompletionRead,
    syncProjectStatusIndicators: ctx.fn.syncProjectStatusIndicators,
    scheduleTerminalSyncCheck: ctx.fn.scheduleTerminalSyncCheck,
    saveCurrentSessionScrollForReload: ctx.fn.saveCurrentSessionScrollForReload,
    saveCurrentComposerDraft: ctx.fn.saveCurrentComposerDraft,
  });

  try {
    const rawSessions = typeof win.__PI_ENH_GET_RAW_SESSIONS__ === "function" ? win.__PI_ENH_GET_RAW_SESSIONS__() : null;
    if (Array.isArray(rawSessions)) {
      for (const s of rawSessions) {
        if (s?.id) {
          ctx.knownSessionsMap.set(s.id, s);
          ctx.knownSessionTitles.set(s.id, ctx.fn.computeSessionTitle(s));
        }
      }
    }
    if ((!Array.isArray(ctx.latestKnownSessionGroups) || !ctx.latestKnownSessionGroups.length) && win.__PI_ENH_RERENDER_SESSIONS__) {
      win.__PI_ENH_RERENDER_SESSIONS__();
    }
  } catch {}
  ctx.fn.reconcileUnreadSessions();
  ctx.fn.syncSessionBatchActions();
  void ctx.fn.syncManifestPinnedEntries();
  void ctx.fn.syncManifestQuickShortcuts();
  void ctx.fn.syncManifestArchivedEntries();
  void ctx.fn.syncManifestSessionColors(false);
  void ctx.fn.syncManifestSessionTags(false);
  ctx.fn.syncSessionItemCompact();
  ctx.fn.syncToolCardLayoutStability();
  ctx.fn.syncSidebarRowsImmediate();
  ctx.fn.scheduleCurrentSessionMetrics(200);
}
