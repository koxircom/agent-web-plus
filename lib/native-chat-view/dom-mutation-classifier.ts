/* eslint-disable @typescript-eslint/no-explicit-any */
export const STREAMING_MICRO_TAGS = new Set([
  "SPAN", "P", "STRONG", "EM", "B", "I", "U", "S", "DEL", "CODE", "PRE",
  "LI", "UL", "OL", "BR", "HR", "H1", "H2", "H3", "H4", "H5", "H6",
  "BLOCKQUOTE", "A", "DIV", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD",
  "SUP", "SUB", "MARK", "SMALL", "KBD",
]);
export const NATIVE_REACT_HARD_IGNORE_SELECTOR = '[data-swarm-panel], [data-checkpoint-modal], [data-checkpoint-modal-backdrop], [data-durable-banner], [data-durable-status-banner], [data-durable-banner-kind], [data-native-owner], [data-minimap-native-owner], .slash-command-menu, [data-slash-menu], [data-pi-slash-menu], .at-mention-menu, [data-pi-at-mention-plugin-menu="true"]';
export const INTERACTIVE_URGENT_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"], [role="alert"], [aria-modal="true"], .pi-enh-menu, .directory-picker-panel, .settings-dialog, [data-pi-native-session-menu="true"], [data-session-load-state], [data-message-role="user"], fieldset, .pi-enh-queue-panel, .pi-enh-cursor-composer';
export const STREAMING_BODY_SELECTOR = '[data-streaming="true"], [data-is-streaming="true"], [data-pi-streaming="true"], [data-pi-native-live-timer="true"], .pi-enh-live-timer, [data-message-role="assistant"] [data-message-text], [data-message-role="assistant"] [data-message-text="true"], [data-message-role="assistant"] .markdown-body';
export const STREAMING_DOM_SIGNAL_SELECTOR = '[data-streaming="true"], [data-is-streaming="true"], [data-pi-streaming="true"], [data-pi-native-live-timer="true"], .pi-enh-live-timer, .animate-spin';
export const SIDEBAR_IGNORED_TARGET_SELECTOR = '[data-pi-native-project-status-dot], [data-pi-native-project-status], [data-pi-native-title-naming], [role="status"], .pi-enh-project-status-dot, .pi-enh-session-tags-row, .pi-enh-session-odoo-addons';

export const STREAMING_BURST_WINDOW_MS = 350;
export const STREAMING_BURST_THRESHOLD = 4;
export const STREAMING_BURST_HOLD_MS = 150;

export function createDomMutationClassifier(deps: {
  doc?: any;
  getChatContentContainer?: () => any;
  isChatSessionRunning?: () => boolean;
  getComputedStyleFn?: (el: any) => any;
  nowFn?: () => number;
  isEditorLocalTextOrNodeMutationFn?: (m: any) => boolean;
  streamingDomSignalSelector?: string;
} = {}) {
  const nowFn = deps.nowFn ?? (() => Date.now());
  const signalSelector = deps.streamingDomSignalSelector ?? STREAMING_DOM_SIGNAL_SELECTOR;
  let streamingBurstTimestamps: number[] = [];
  let streamingBurstUntil = 0;

  const getComputed = (el: any) => {
    if (typeof deps.getComputedStyleFn === "function") return deps.getComputedStyleFn(el);
    if (typeof getComputedStyle === "function") {
      try {
        return getComputedStyle(el);
      } catch {}
    }
    return { position: el?.style?.position || "static", zIndex: el?.style?.zIndex ?? "auto" };
  };

  function isFloatingComposerOverlayElement(el: any): boolean {
    if (!el || el.nodeType !== 1) return false;
    if (String(el.getAttribute?.("class") || "").includes("pi-enh-")) return false;
    const style = el.style?.position ? el.style : getComputed(el);
    if (!style || style.position !== "absolute") return false;
    const zIndex = Number.parseInt(String(style.zIndex ?? el.style?.zIndex ?? ""), 10);
    return Number.isFinite(zIndex) && zIndex >= 100 && Boolean(el.closest?.('[data-pi-native-composer-layout="true"], fieldset'));
  }

  function isHardIgnoredNativeReactElement(node: any): boolean {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || el.nodeType !== 1) return false;
    if (el.closest?.(NATIVE_REACT_HARD_IGNORE_SELECTOR) || el.matches?.(NATIVE_REACT_HARD_IGNORE_SELECTOR)) return true;
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 12) {
      if (isFloatingComposerOverlayElement(cur)) return true;
      cur = cur.parentElement;
      depth += 1;
    }
    return false;
  }

  function isHardIgnoredNativeReactMutation(m: any): boolean {
    if (!m) return false;
    if (isHardIgnoredNativeReactElement(m.target)) return true;
    if (m.type !== "childList") return false;
    let elementCount = 0;
    for (const node of [...(m.addedNodes || []), ...(m.removedNodes || [])]) {
      if (!node || node.nodeType !== 1) continue;
      elementCount += 1;
      if (!isHardIgnoredNativeReactElement(node)) return false;
    }
    return elementCount > 0;
  }

  function isEditorLocalTextOrNodeMutation(m: any): boolean {
    if (typeof deps.isEditorLocalTextOrNodeMutationFn === "function") {
      return deps.isEditorLocalTextOrNodeMutationFn(m);
    }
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

  function hasActiveDomStreamingSignal(container?: any): boolean {
    try {
      const root = container || deps.getChatContentContainer?.();
      if (root?.querySelector?.(signalSelector)) return true;
      const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
      if (doc?.querySelector?.('[data-pi-native-composer-host].has-running-controls, [data-pi-native-stop-owner="true"]')) return true;
    } catch {}
    return false;
  }

  function isChatStreamingActive(container?: any): boolean {
    return hasActiveDomStreamingSignal(container) || Boolean(deps.isChatSessionRunning?.()) || nowFn() < streamingBurstUntil;
  }

  function isInteractiveOrUrgentNode(node: any): boolean {
    if (!node || node.nodeType !== 1) return false;
    if (isHardIgnoredNativeReactElement(node)) return false;
    if (node.matches?.(INTERACTIVE_URGENT_SELECTOR) || node.closest?.(INTERACTIVE_URGENT_SELECTOR)) return true;
    return Boolean(node.querySelector?.('[role="dialog"], [role="menu"], [aria-modal="true"], [data-pi-native-session-menu="true"], [data-message-role="user"], fieldset, .pi-enh-queue-panel, .pi-enh-cursor-composer'));
  }

  function isInteractiveOrUrgentMutation(m: any): boolean {
    if (!m || isHardIgnoredNativeReactMutation(m)) return false;
    if (isInteractiveOrUrgentNode(m.target)) return true;
    if (m.type === "childList") {
      for (const n of [...(m.addedNodes || []), ...(m.removedNodes || [])]) {
        if (isInteractiveOrUrgentNode(n)) return true;
      }
    }
    return false;
  }

  function isStreamingMicroNode(node: any): boolean {
    if (!node) return false;
    if (node.nodeType === 3) return true;
    if (node.nodeType !== 1) return false;
    if (isInteractiveOrUrgentNode(node)) return false;
    if (node.hasAttribute?.("data-message-role") && node.getAttribute("data-message-role") !== "assistant") return false;
    if (node.classList?.contains("pi-enh-duration-badge") || node.classList?.contains("pi-enh-usage-badge") || node.classList?.contains("pi-enh-model-speed") || node.classList?.contains("pi-enh-live-timer")) return true;
    if (STREAMING_MICRO_TAGS.has(node.tagName)) return !node.querySelector?.('[data-message-role="user"], fieldset, [role="dialog"], [role="menu"], .pi-enh-queue-panel');
    return false;
  }

  function isPureStreamingNoiseMutation(m: any, container?: any): boolean {
    if (!m || isHardIgnoredNativeReactMutation(m)) return true;
    if (m.type === "characterData") return true;
    if (m.type === "attributes") return !isInteractiveOrUrgentNode(m.target);
    if (m.type !== "childList") return false;
    const target = m.target;
    if (!isChatStreamingActive(container) && !target?.closest?.(STREAMING_BODY_SELECTOR)) return false;
    if (isInteractiveOrUrgentMutation(m)) return false;
    const nodes = [...(m.addedNodes || []), ...(m.removedNodes || [])];
    if (nodes.length === 0) return true;
    for (const n of nodes) if (!isStreamingMicroNode(n)) return false;
    return true;
  }

  function isChatTextMutation(m: any, container?: any): boolean {
    if (!m || isHardIgnoredNativeReactMutation(m) || isInteractiveOrUrgentMutation(m)) return false;
    const target = m.target;
    const el = target?.nodeType === 1 ? target : target?.parentElement;
    if (!el) return false;
    const inAssistantMsg = Boolean(el.closest?.('[data-message-role="assistant"], [data-message-text], .markdown-body, [data-pi-enh-message-metrics-host="true"]'));
    if (!inAssistantMsg && !(container && container === el && isChatStreamingActive(container))) return false;
    for (const n of [...(m.addedNodes || []), ...(m.removedNodes || [])]) {
      if (n.nodeType === 1 && n.getAttribute?.("data-message-role") === "user") return false;
      if (!isStreamingMicroNode(n) && !n.closest?.('[data-message-role="assistant"], [data-message-text], .markdown-body')) return false;
    }
    return true;
  }

  function isVirtualScrollSwapMutation(m: any): boolean {
    if (!m || m.type !== "childList") return false;
    const target = m.target;
    const el = target?.nodeType === 1 ? target : target?.parentElement;
    if (!el || (!el.matches?.('[data-pi-native-message-column="true"]') && !el.closest?.('[data-pi-native-message-column="true"]'))) {
      return false;
    }
    if (isInteractiveOrUrgentMutation(m)) return false;
    const nodes = [...(m.addedNodes || []), ...(m.removedNodes || [])];
    if (nodes.length === 0) return false;
    for (const n of nodes) {
      if (n.nodeType !== 1) return false;
      if (!n.hasAttribute?.("data-virtual-key") && !n.hasAttribute?.("data-virtual-spacer") && !n.hasAttribute?.("data-virtual-placeholder")) {
        return false;
      }
    }
    return true;
  }

  function classifyChatMutations(mutations: any[], container?: any) {
    if (!mutations || mutations.length === 0) return { scope: "none", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
    let sawFull = false, sawVirtualScroll = false, sawChatText = false, sawUrgent = false, sawStreamingMicro = false, sawAnyNonIgnored = false;
    const now = nowFn();
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (!m || isHardIgnoredNativeReactMutation(m)) continue;
      if (isEditorLocalTextOrNodeMutation(m)) continue;
      sawAnyNonIgnored = true;
      if (isInteractiveOrUrgentMutation(m)) { sawUrgent = true; sawFull = true; continue; }
      if (m.type === "characterData" || (m.type === "attributes" && !isInteractiveOrUrgentNode(m.target))) { sawStreamingMicro = true; continue; }
      if (isVirtualScrollSwapMutation(m)) { sawVirtualScroll = true; continue; }
      if (isChatTextMutation(m, container)) {
        sawChatText = true;
        if (isPureStreamingNoiseMutation(m, container)) sawStreamingMicro = true;
        continue;
      }
      if (isPureStreamingNoiseMutation(m, container)) { sawStreamingMicro = true; continue; }
      sawFull = true;
    }
    if (!sawAnyNonIgnored) return { scope: "none", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: true };
    if (!sawUrgent && !sawFull && (sawChatText || sawStreamingMicro)) {
      streamingBurstTimestamps = streamingBurstTimestamps.filter((ts) => now - ts <= STREAMING_BURST_WINDOW_MS);
      streamingBurstTimestamps.push(now);
      if (streamingBurstTimestamps.length >= STREAMING_BURST_THRESHOLD) {
        streamingBurstUntil = Math.max(streamingBurstUntil, now + STREAMING_BURST_HOLD_MS);
      }
    }
    const streamingNow = isChatStreamingActive(container);
    if (sawFull) return { scope: "full", urgent: sawUrgent || !streamingNow, streamingMicroOnly: false, filteredNoiseOnly: false };
    if (sawVirtualScroll) return { scope: "full", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
    if (sawChatText) {
      if (streamingNow && sawStreamingMicro) return { scope: "none", urgent: false, streamingMicroOnly: true, filteredNoiseOnly: false };
      return { scope: "chat-text", urgent: false, streamingMicroOnly: sawStreamingMicro, filteredNoiseOnly: false };
    }
    if (sawStreamingMicro) return { scope: "none", urgent: false, streamingMicroOnly: true, filteredNoiseOnly: true };
    return { scope: "none", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
  }

  function getMutationSyncScope(mutations: any[]) {
    return classifyChatMutations(mutations).scope;
  }

  function isSidebarStatusOrTextNode(node: any): boolean {
    if (!node || node.nodeType !== 1) return true;
    if (
      node.hasAttribute?.("data-pi-native-project-status-dot") ||
      node.hasAttribute?.("data-pi-native-title-naming") ||
      node.classList?.contains("pi-enh-project-status-dot") ||
      node.classList?.contains("pi-enh-session-tags-row") ||
      node.classList?.contains("pi-enh-session-odoo-addons")
    ) {
      return true;
    }
    return Boolean(node.closest?.(SIDEBAR_IGNORED_TARGET_SELECTOR));
  }

  function hasRelevantSidebarStructureChange(mutations: any[]): boolean {
    if (!mutations || mutations.length === 0) return false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (!m || isHardIgnoredNativeReactMutation(m) || isSidebarStatusOrTextNode(m.target)) continue;
      for (const node of [...(m.addedNodes || []), ...(m.removedNodes || [])]) {
        if (isSidebarStatusOrTextNode(node)) continue;
        if (
          node.classList?.contains("pi-enh-session-row-host") ||
          node.classList?.contains("pi-enh-session-section-header") ||
          node.querySelector?.(".pi-enh-session-row-host, .pi-enh-session-section-header")
        ) {
          return true;
        }
      }
    }
    return false;
  }

  function resetStreamingBurst() {
    streamingBurstTimestamps = [];
    streamingBurstUntil = 0;
  }

  return {
    isFloatingComposerOverlayElement,
    isHardIgnoredNativeReactElement,
    isHardIgnoredNativeReactMutation,
    isEditorLocalTextOrNodeMutation,
    hasActiveDomStreamingSignal,
    isChatStreamingActive,
    isInteractiveOrUrgentNode,
    isInteractiveOrUrgentMutation,
    isStreamingMicroNode,
    isPureStreamingNoiseMutation,
    isChatTextMutation,
    classifyChatMutations,
    getMutationSyncScope,
    isSidebarStatusOrTextNode,
    hasRelevantSidebarStructureChange,
    resetStreamingBurst,
  };
}


export function syncCompactionCards(deps: {
  doc?: any;
  isPluginEnabled: (id: string) => boolean;
  syncCompactionActiveState: () => void;
  removeCompactionEnhancements: () => void;
}): void {
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) return;
  deps.syncCompactionActiveState();
  if (!deps.isPluginEnabled("compaction-auto-collapse")) {
    deps.removeCompactionEnhancements();
    return;
  }
  if (typeof doc.querySelector === "function" && doc.querySelector('[data-pi-native-message-column="true"]')) {
    return;
  }
  for (const s of Array.from(doc.querySelectorAll("span") as any[])) {
    if ((s.textContent || "").trim() !== "compaction" || s.closest?.('[data-pi-native-compaction="true"]')) continue;
    const header = s.parentElement;
    const body = header ? (header.nextElementSibling || header.nextSibling) : null;
    if (!header || !body) continue;
    header.classList.add("pi-enh-compaction-header");
    body.classList.add("pi-enh-compaction-body");
    let toggleBtn = header.querySelector(".pi-enh-compaction-toggle-btn");
    if (!toggleBtn) {
      toggleBtn = doc.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "pi-enh-compaction-toggle-btn";
      toggleBtn.setAttribute("aria-expanded", "false");
      toggleBtn.setAttribute("title", "展开/收起压缩摘要");
      toggleBtn.setAttribute("aria-label", "展开/收起压缩摘要");
      toggleBtn.innerHTML = `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-compaction-arrow"><polyline points="2 3.5 5 6.5 8 3.5"></polyline></svg>`;
      if (!Array.from(header.children).some((c: any) => c !== toggleBtn && (c.style?.marginLeft === "auto" || c.style?.marginInlineStart === "auto"))) {
        toggleBtn.style.marginLeft = "auto";
      }
      header.appendChild(toggleBtn);
      const hT = (e: any) => {
        e.stopPropagation();
        const n = toggleBtn.getAttribute("aria-expanded") !== "true";
        toggleBtn.setAttribute("aria-expanded", n ? "true" : "false");
        const a = toggleBtn.querySelector(".pi-enh-compaction-arrow");
        if (a) a.style.transform = n ? "rotate(180deg)" : "none";
        if (n) {
          header.setAttribute("data-user-expanded", "true");
          body.setAttribute("data-user-expanded", "true");
          body.style.display = "";
        } else {
          header.removeAttribute("data-user-expanded");
          body.removeAttribute("data-user-expanded");
          body.style.display = "none";
        }
      };
      toggleBtn.addEventListener("click", hT);
      header._piEnhCompactionHeaderClick = (e: any) => {
        if (e.target !== toggleBtn && !toggleBtn.contains(e.target)) hT(e);
      };
      header.addEventListener("click", header._piEnhCompactionHeaderClick);
    }
    const isExp = toggleBtn.getAttribute("aria-expanded") === "true";
    if (!isExp) {
      header.removeAttribute("data-user-expanded");
      body.style.display = "none";
    } else {
      header.setAttribute("data-user-expanded", "true");
      body.style.display = "";
    }
  }
}

export function runLifecycleReconcile(reason: string, deps: any): void {
  if (deps.isDisposed() || deps.isLoginPage()) return;
  const isRunning = Boolean(deps.isChatSessionRunning?.());
  const runningStateChanged = deps.getLastRecordedRunningState() !== isRunning;
  if (deps.getLastRecordedRunningState() && !isRunning) {
    deps.notifyChatStreamingEnded?.();
    deps.scheduleCurrentSessionMetrics(50);
    deps.scheduleCurrentSessionMetrics(300);
    deps.refreshQuickActionSelection?.();
  }
  deps.setLastRecordedRunningState(isRunning);
  let sessionChanged = false;
  const sessionId = deps.getCurrentSessionId();
  if (sessionId !== deps.getObservedSessionId()) {
    sessionChanged = true;
    deps.setObservedSessionId(sessionId);
    deps.setAutoLoadEarlierTriggered(false);
    deps.handleSessionSwitchLiveCleanup();
    if (deps.isPluginEnabled("task-tool-auto-collapse")) deps.syncAllTaskToolAutoCollapse();
    deps.syncComposerMarkdownFormat();
    deps.syncComposerModes();
    deps.syncComposerQueuePanel();
    deps.scheduleCurrentSessionMetrics(300);
    if (sessionId) deps.scheduleTerminalSyncCheck?.(sessionId, { reason: "session_switch" });
  }
  deps.syncComposerDraftSessionContext?.();
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
  const isForeground = !doc || doc.visibilityState !== "hidden";
  if (isForeground && (sessionChanged || runningStateChanged || reason === "visibility" || reason === "state-change")) {
    deps.scheduleDomSync?.("full");
  }
}

