  // DOM 同步模式与流式感知防抖/节流闸门
  const IDLE_DOM_SYNC_DEBOUNCE_MS = 50;
  const STREAMING_DOM_SYNC_THROTTLE_MS = 150;
  const STREAMING_SETTLE_DELAY_MS = 180;
  const STREAMING_BURST_WINDOW_MS = 350;
  const STREAMING_BURST_THRESHOLD = 4;
  const STREAMING_BURST_HOLD_MS = 150;

  let pendingDomSyncMode = null, domSyncScheduledUrgent = false, lastDomSyncRunAt = 0;
  let streamingFinalConvergencePending = false, streamingWasActive = false, streamingBurstTimestamps = [], streamingBurstUntil = 0;

  const STREAMING_MICRO_TAGS = new Set(["SPAN", "P", "STRONG", "EM", "B", "I", "U", "S", "DEL", "CODE", "PRE", "LI", "UL", "OL", "BR", "HR", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "A", "DIV", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "SUP", "SUB", "MARK", "SMALL", "KBD"]);
  const NATIVE_REACT_HARD_IGNORE_SELECTOR = '[data-swarm-panel], [data-checkpoint-modal], [data-checkpoint-modal-backdrop], [data-durable-banner], [data-durable-status-banner], [data-durable-banner-kind], [data-native-owner], [data-minimap-native-owner], .slash-command-menu, [data-slash-menu], [data-pi-slash-menu], .at-mention-menu, [data-pi-at-mention-plugin-menu="true"]';
  const INTERACTIVE_URGENT_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"], [role="alert"], [aria-modal="true"], .pi-enh-menu, .directory-picker-panel, .settings-dialog, [data-pi-native-session-menu="true"], [data-session-load-state], [data-message-role="user"], fieldset, .pi-enh-queue-panel, .pi-enh-cursor-composer';
  const STREAMING_BODY_SELECTOR = '[data-streaming="true"], [data-is-streaming="true"], [data-pi-streaming="true"], [data-pi-native-live-timer="true"], .pi-enh-live-timer, [data-message-role="assistant"] [data-message-text], [data-message-role="assistant"] [data-message-text="true"], [data-message-role="assistant"] .markdown-body';
  const STREAMING_DOM_SIGNAL_SELECTOR = '[data-streaming="true"], [data-is-streaming="true"], [data-pi-streaming="true"], [data-pi-native-live-timer="true"], .pi-enh-live-timer, .animate-spin';

  function isFloatingComposerOverlayElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (String(el.getAttribute?.("class") || "").includes("pi-enh-")) return false;
    if (!el.style || el.style.position !== "absolute") return false;
    const zIndex = Number.parseInt(String(el.style.zIndex || ""), 10);
    return Number.isFinite(zIndex) && zIndex >= 100 && Boolean(el.closest?.('[data-pi-native-composer-layout="true"], fieldset'));
  }
  function isHardIgnoredNativeReactElement(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || el.nodeType !== 1) return false;
    if (el.closest?.(NATIVE_REACT_HARD_IGNORE_SELECTOR) || el.matches?.(NATIVE_REACT_HARD_IGNORE_SELECTOR)) return true;
    let cur = el, depth = 0;
    while (cur && cur.nodeType === 1 && depth < 12) {
      if (isFloatingComposerOverlayElement(cur)) return true;
      cur = cur.parentElement; depth += 1;
    }
    return false;
  }
  function isHardIgnoredNativeReactMutation(m) {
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
  function isEditorLocalTextOrNodeMutation(m) {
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
  function hasActiveDomStreamingSignal(container) {
    try {
      const root = container || getChatContentContainer();
      if (root?.querySelector?.(STREAMING_DOM_SIGNAL_SELECTOR)) return true;
      if (typeof document !== "undefined" && document.querySelector?.('[data-pi-native-composer-host].has-running-controls, [data-pi-native-stop-owner="true"]')) return true;
    } catch (e) {}
    return false;
  }
  function isChatStreamingActive(container) {
    return hasActiveDomStreamingSignal(container) || (typeof isChatSessionRunning === "function" && Boolean(isChatSessionRunning())) || Date.now() < streamingBurstUntil;
  }
  function isInteractiveOrUrgentNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (isHardIgnoredNativeReactElement(node)) return false;
    if (node.matches?.(INTERACTIVE_URGENT_SELECTOR) || node.closest?.(INTERACTIVE_URGENT_SELECTOR)) return true;
    return Boolean(node.querySelector?.('[role="dialog"], [role="menu"], [aria-modal="true"], [data-pi-native-session-menu="true"], [data-message-role="user"], fieldset, .pi-enh-queue-panel, .pi-enh-cursor-composer'));
  }
  function isInteractiveOrUrgentMutation(m) {
    if (!m || isHardIgnoredNativeReactMutation(m)) return false;
    if (isInteractiveOrUrgentNode(m.target)) return true;
    if (m.type === "childList") {
      for (const n of [...(m.addedNodes || []), ...(m.removedNodes || [])]) if (isInteractiveOrUrgentNode(n)) return true;
    }
    return false;
  }
  function isStreamingMicroNode(node) {
    if (!node) return false;
    if (node.nodeType === 3) return true;
    if (node.nodeType !== 1) return false;
    if (isInteractiveOrUrgentNode(node)) return false;
    if (node.hasAttribute?.("data-message-role") && node.getAttribute("data-message-role") !== "assistant") return false;
    if (node.classList?.contains("pi-enh-duration-badge") || node.classList?.contains("pi-enh-usage-badge") || node.classList?.contains("pi-enh-model-speed") || node.classList?.contains("pi-enh-live-timer")) return true;
    if (STREAMING_MICRO_TAGS.has(node.tagName)) return !node.querySelector?.('[data-message-role="user"], fieldset, [role="dialog"], [role="menu"], .pi-enh-queue-panel');
    return false;
  }
  function isPureStreamingNoiseMutation(m, container) {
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
  function isChatTextMutation(m, container) {
    if (!m || isHardIgnoredNativeReactMutation(m) || isInteractiveOrUrgentMutation(m)) return false;
    const target = m.target, el = target?.nodeType === 1 ? target : target?.parentElement;
    if (!el) return false;
    const inAssistantMsg = Boolean(el.closest?.('[data-message-role="assistant"], [data-message-text], .markdown-body, [data-pi-enh-message-metrics-host="true"]'));
    if (!inAssistantMsg && !(container && container === el && isChatStreamingActive(container))) return false;
    for (const n of [...(m.addedNodes || []), ...(m.removedNodes || [])]) {
      if (n.nodeType === 1 && n.getAttribute?.("data-message-role") === "user") return false;
      if (!isStreamingMicroNode(n) && !n.closest?.('[data-message-role="assistant"], [data-message-text], .markdown-body')) return false;
    }
    return true;
  }
  function classifyChatMutations(mutations, container) {
    if (!mutations || mutations.length === 0) return { scope: "none", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
    let sawFull = false, sawChatText = false, sawUrgent = false, sawStreamingMicro = false, sawAnyNonIgnored = false;
    const now = Date.now();
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (!m || isHardIgnoredNativeReactMutation(m)) continue;
      if (isEditorLocalTextOrNodeMutation(m)) continue;
      sawAnyNonIgnored = true;
      if (isInteractiveOrUrgentMutation(m)) { sawUrgent = true; sawFull = true; continue; }
      if (m.type === "characterData" || (m.type === "attributes" && !isInteractiveOrUrgentNode(m.target))) { sawStreamingMicro = true; continue; }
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
      if (streamingBurstTimestamps.length >= STREAMING_BURST_THRESHOLD) streamingBurstUntil = Math.max(streamingBurstUntil, now + STREAMING_BURST_HOLD_MS);
    }
    const streamingNow = isChatStreamingActive(container);
    if (sawFull) return { scope: "full", urgent: sawUrgent || !streamingNow, streamingMicroOnly: false, filteredNoiseOnly: false };
    if (sawChatText) {
      if (streamingNow && sawStreamingMicro) return { scope: "none", urgent: false, streamingMicroOnly: true, filteredNoiseOnly: false };
      return { scope: "chat-text", urgent: false, streamingMicroOnly: sawStreamingMicro, filteredNoiseOnly: false };
    }
    if (sawStreamingMicro) return { scope: "none", urgent: false, streamingMicroOnly: true, filteredNoiseOnly: true };
    return { scope: "none", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
  }
  function getMutationSyncScope(mutations) {
    return classifyChatMutations(mutations).scope;
  }

  function cancelPendingDomSyncSchedule() {
    if (domSyncFrameId !== null && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(domSyncFrameId); } catch (e) {} }
    if (domSyncTimerId !== null) { try { clearTimeout(domSyncTimerId); } catch (e) {} }
    domSyncFrameId = null; domSyncTimerId = null; domSyncScheduledUrgent = false; syncScheduled = false;
  }
  function armStreamingConvergenceWatcher() {
    if (isDisposed) return;
    if (streamingSettleTimerId !== null) { try { clearTimeout(streamingSettleTimerId); } catch (e) {} streamingSettleTimerId = null; }
    streamingSettleTimerId = setTimeout(() => {
      streamingSettleTimerId = null;
      if (isDisposed) return;
      if (isChatStreamingActive(getChatContentContainer())) { if (streamingFinalConvergencePending) armStreamingConvergenceWatcher(); return; }
      streamingWasActive = false; streamingBurstTimestamps = []; streamingBurstUntil = 0;
      if (streamingFinalConvergencePending) { streamingFinalConvergencePending = false; scheduleDomSync("full", { urgent: true }); }
    }, STREAMING_SETTLE_DELAY_MS);
  }
  function notifyChatStreamingEnded() {
    if (isDisposed) return;
    streamingBurstTimestamps = []; streamingBurstUntil = 0;
    if (streamingSettleTimerId !== null) { try { clearTimeout(streamingSettleTimerId); } catch (e) {} streamingSettleTimerId = null; }
    if (streamingWasActive || streamingFinalConvergencePending) { streamingWasActive = false; streamingFinalConvergencePending = false; scheduleDomSync("full", { urgent: true }); if (typeof refreshQuickActionSelection === "function" && !window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void refreshQuickActionSelection(true); }
  }
  if (typeof window !== "undefined") window.__PI_ENH_NOTIFY_STREAMING_ENDED__ = notifyChatStreamingEnded;

  function scheduleDomSync(rawScope, rawOptions) {
    if (isDisposed) return;
    const opts = (rawScope && typeof rawScope === "object") ? rawScope : (rawOptions || {});
    const requestedScope = typeof rawScope === "string" ? rawScope : rawScope?.scope;
    if (requestedScope === "none") return;
    const scopeToSchedule = requestedScope === "chat-text" ? "chat-text" : "full";
    const urgent = Boolean(opts.urgent);
    const streaming = !urgent && (opts.streaming === true || (opts.streaming !== false && isChatStreamingActive()));
    if (pendingDomSyncMode === null || scopeToSchedule === "full") pendingDomSyncMode = scopeToSchedule;
    if (streaming) { streamingWasActive = true; streamingFinalConvergencePending = true; armStreamingConvergenceWatcher(); }
    if (isMutatingInternally) { hasDeferredSync = true; return; }
    if (urgent && !domSyncScheduledUrgent && (domSyncTimerId !== null || domSyncFrameId !== null)) cancelPendingDomSyncSchedule();
    syncScheduled = true;
    if (domSyncTimerId !== null || domSyncFrameId !== null) return;
    const runFlush = () => {
      domSyncFrameId = null; domSyncTimerId = null; domSyncScheduledUrgent = false; syncScheduled = false;
      let targetScope = pendingDomSyncMode || "full"; pendingDomSyncMode = null;
      if (isDisposed) return;
      if (streamingFinalConvergencePending && !isChatStreamingActive()) {
        targetScope = "full"; streamingFinalConvergencePending = false; streamingWasActive = false;
        if (streamingSettleTimerId !== null) { try { clearTimeout(streamingSettleTimerId); } catch (e) {} streamingSettleTimerId = null; }
      }
      lastDomSyncRunAt = Date.now(); runAllSyncOperations(targetScope);
    };
    const scheduleViaRaf = () => {
      domSyncTimerId = null; if (isDisposed) return;
      if (typeof requestAnimationFrame === "function") domSyncFrameId = requestAnimationFrame(runFlush); else runFlush();
    };
    if (urgent) { domSyncScheduledUrgent = true; scheduleViaRaf(); return; }
    if (streaming) {
      const elapsed = lastDomSyncRunAt > 0 ? Math.max(0, Date.now() - lastDomSyncRunAt) : STREAMING_DOM_SYNC_THROTTLE_MS;
      domSyncTimerId = setTimeout(scheduleViaRaf, elapsed < STREAMING_DOM_SYNC_THROTTLE_MS ? Math.max(STREAMING_DOM_SYNC_THROTTLE_MS - elapsed, 120) : STREAMING_DOM_SYNC_THROTTLE_MS);
      return;
    }
    domSyncTimerId = setTimeout(scheduleViaRaf, IDLE_DOM_SYNC_DEBOUNCE_MS);
  }
  activeCleanups.push(() => {
    cancelPendingDomSyncSchedule();
    if (streamingSettleTimerId !== null) { try { clearTimeout(streamingSettleTimerId); } catch (e) {} streamingSettleTimerId = null; }
    hasDeferredSync = false; pendingDomSyncMode = null; streamingFinalConvergencePending = false;
    streamingWasActive = false; streamingBurstTimestamps = []; streamingBurstUntil = 0;
    if (chatObserver) { try { chatObserver.disconnect(); } catch (e) {} chatObserver = null; }
    observedTarget = null;
  });

  function initChatObserver() {
    if (chatObserver || typeof MutationObserver !== "function") return;
    try {
      chatObserver = new MutationObserver((mutations) => {
        if (isMutatingInternally) return;
        const container = getChatContentContainer();
        if ((observedTarget === document.body || observedTarget === document.documentElement) && container && container !== observedTarget) {
          chatObserver.disconnect(); chatObserver.observe(container, { childList: true, subtree: true }); observedTarget = container;
        }
        const classified = classifyChatMutations(mutations, container), streamingNow = isChatStreamingActive(container);
        if (streamingNow && !classified.urgent) {
          streamingWasActive = true; streamingFinalConvergencePending = true; armStreamingConvergenceWatcher();
          if (classified.scope === "none" || classified.scope === "chat-text") return;
          scheduleDomSync(classified.scope, { streaming: true }); return;
        }
        if (!streamingNow && (streamingWasActive || streamingFinalConvergencePending)) {
          notifyChatStreamingEnded();
          if (classified.scope === "none") return;
        }
        if (classified.scope === "none" || classified.scope === "chat-text") return;
        scheduleDomSync(classified.scope, { urgent: classified.urgent, streaming: false });
      });
      const container = getChatContentContainer();
      observedTarget = container || document.body || document.documentElement;
      if (observedTarget) chatObserver.observe(observedTarget, { childList: true, subtree: true });
    } catch (e) { console.warn("[Pi Web Enhancements] chatObserver init warning:", e); }
  }
  initChatObserver();

  function syncSidebarRowsImmediate() { withMutationGuard(() => { syncSessionItemCompact(); syncSessionBatchActions(); syncSessionColorEffects(); syncSessionSectionHeaders(); }); }
  function scheduleSidebarRowsSync() {
    if (isDisposed || sidebarSyncFrameId !== null || sidebarSyncTimerId !== null) return;
    const run = () => { sidebarSyncFrameId = null; sidebarSyncTimerId = null; if (!isDisposed && !isMutatingInternally) syncSidebarRowsImmediate(); };
    if (typeof requestAnimationFrame === "function") sidebarSyncFrameId = requestAnimationFrame(run); else sidebarSyncTimerId = setTimeout(run, 16);
  }
  const SIDEBAR_IGNORED_TARGET_SELECTOR = '[data-pi-native-project-status-dot], [data-pi-native-project-status], [data-pi-native-title-naming], [role="status"], .pi-enh-project-status-dot, .pi-enh-session-tags-row, .pi-enh-session-odoo-addons';
  function isSidebarStatusOrTextNode(node) {
    if (!node || node.nodeType !== 1) return true;
    if (node.hasAttribute?.("data-pi-native-project-status-dot") || node.hasAttribute?.("data-pi-native-title-naming") || node.classList?.contains("pi-enh-project-status-dot") || node.classList?.contains("pi-enh-session-tags-row") || node.classList?.contains("pi-enh-session-odoo-addons")) return true;
    return Boolean(node.closest?.(SIDEBAR_IGNORED_TARGET_SELECTOR));
  }
  function hasRelevantSidebarStructureChange(mutations) {
    if (!mutations || mutations.length === 0) return false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (!m || isHardIgnoredNativeReactMutation(m) || isSidebarStatusOrTextNode(m.target)) continue;
      for (const node of [...(m.addedNodes || []), ...(m.removedNodes || [])]) {
        if (isSidebarStatusOrTextNode(node)) continue;
        if (node.classList?.contains("pi-enh-session-row-host") || node.classList?.contains("pi-enh-session-section-header") || node.querySelector?.(".pi-enh-session-row-host, .pi-enh-session-section-header")) return true;
      }
    }
    return false;
  }
  function initSidebarObserver() {
    if (sidebarObserver || typeof MutationObserver !== "function" || typeof document === "undefined") return;
    try {
      sidebarObserver = new MutationObserver((mutations) => {
        if (isMutatingInternally) return;
        if (sidebarObservedTarget === document.documentElement || sidebarObservedTarget === document.body) {
          const sidebarRoot = document.querySelector(".sidebar-container");
          if (sidebarRoot && sidebarRoot !== sidebarObservedTarget) {
            try { sidebarObserver.disconnect(); sidebarObserver.observe(sidebarRoot, { childList: true, subtree: true }); sidebarObservedTarget = sidebarRoot; } catch (e) {}
          }
        }
        if (hasRelevantSidebarStructureChange(mutations) && !isMutatingInternally) scheduleSidebarRowsSync();
      });
      const root = document.querySelector(".sidebar-container") || document.documentElement || document.body;
      if (root) {
        sidebarObservedTarget = root; sidebarObserver.observe(root, { childList: true, subtree: true });
        activeCleanups.push(() => {
          if (sidebarSyncFrameId !== null && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(sidebarSyncFrameId); } catch (e) {} sidebarSyncFrameId = null; }
          if (sidebarSyncTimerId !== null) { try { clearTimeout(sidebarSyncTimerId); } catch (e) {} sidebarSyncTimerId = null; }
          if (sidebarObserver) { try { sidebarObserver.disconnect(); } catch (e) {} sidebarObserver = null; }
          sidebarObservedTarget = null;
        });
      }
    } catch (e) {}
  }
  initSidebarObserver();
  if (typeof window !== "undefined") {
    window.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__ = isHardIgnoredNativeReactElement;
    activeCleanups.push(() => { if (window.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__ === isHardIgnoredNativeReactElement) delete window.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__; });
  }

  try {
    const rawSessions = typeof window !== "undefined" && typeof window.__PI_ENH_GET_RAW_SESSIONS__ === "function" ? window.__PI_ENH_GET_RAW_SESSIONS__() : null;
    if (Array.isArray(rawSessions)) for (const s of rawSessions) if (s?.id) { knownSessionsMap.set(s.id, s); knownSessionTitles.set(s.id, computeSessionTitle(s)); }
    if ((!Array.isArray(latestKnownSessionGroups) || latestKnownSessionGroups.length === 0) && typeof window !== "undefined" && typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") window.__PI_ENH_RERENDER_SESSIONS__();
  } catch (e) {}

  reconcileUnreadSessions(); syncSessionBatchActions();
  void syncManifestPinnedEntries(); void syncManifestQuickShortcuts(); void syncManifestArchivedEntries();
  if (typeof syncManifestSessionColors === "function") void syncManifestSessionColors(false);
  if (typeof syncManifestSessionTags === "function") void syncManifestSessionTags(false);
  syncSessionItemCompact(); syncToolCardLayoutStability(); syncSidebarRowsImmediate();

  // ==========================================
  // 4. Live Running Stopwatch (实时运行计时)
  // ==========================================
  activeTurnStartTime = null; activeTurnEntryId = null; wasRunning = false; notRunningConsecutiveTicks = 0;

  function clearLiveStopwatchDom() {
    if (!document.querySelectorAll) return;
    for (const timer of document.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer')) timer.remove();
  }
  function isElementVisibleForLiveTimer(el) {
    if (!el) return false;
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      if (cur.hasAttribute?.("hidden") || cur.hasAttribute?.("data-pi-enh-orphan-grouped")) return false;
      if (cur.style && (cur.style.display === "none" || cur.style.visibility === "hidden")) return false;
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        try { const cs = window.getComputedStyle(cur); if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false; } catch {}
      }
    }
    return true;
  }
  function isCompletedAssistantMsg(m) {
    if (!m) return true;
    if (m.querySelector?.('[data-pi-enh-message-metrics-host="true"] .pi-enh-duration-badge')) return true;
    const entryId = getMessageEntryId(m); return Boolean(entryId && knownTurnMetrics.has(entryId));
  }
  function handleSessionSwitchLiveCleanup() {
    activeTurnStartTime = null; activeTurnEntryId = null; wasRunning = false; notRunningConsecutiveTicks = 0;
    clearLiveStopwatchDom();
  }
  function isCurrentEmptySession() {
    try {
      const brandLogo = document.querySelector('img[data-pi-brand-logo], img[src*="apple-touch-icon"]');
      if (brandLogo && isElementVisibleForLiveTimer(brandLogo)) return true;
      if ((typeof findUserMessages === "function" ? findUserMessages() : []).length > 0) return false;
      if (document.querySelectorAll && (document.querySelectorAll('div[data-message-role="assistant"]').length > 0 || document.querySelectorAll('div[data-message-role]').length > 0)) return false;
      return true;
    } catch { return false; }
  }
  function isLiveRunning(sessionId) {
    const currentSid = getCurrentSessionId(), sid = sessionId || currentSid, isCurrent = !sid || !currentSid || sid === currentSid;
    if (isCurrent && isCurrentEmptySession()) { window.__PI_ENH_LAST_RUNNING_REASON__ = "empty new session is idle"; return false; }
    const checkSettled = typeof isSessionTerminallySettled === "function" ? isSessionTerminallySettled : (typeof window !== "undefined" ? window.__PI_ENH_IS_SESSION_TERMINALLY_SETTLED__ : null);
    if (typeof checkSettled === "function" && checkSettled(sid)) { window.__PI_ENH_LAST_RUNNING_REASON__ = "terminally settled protected"; return false; }
    if (isCurrent) {
      const stopBtn = findActiveStopButton();
      if (stopBtn) { window.__PI_ENH_LAST_RUNNING_REASON__ = "active stop button: " + (stopBtn.outerHTML || stopBtn.textContent); return true; }
      const textarea = findComposerTextarea();
      if (textarea) {
        const ph = typeof getComposerEffectivePlaceholder === "function" ? getComposerEffectivePlaceholder(textarea) : String(textarea.getAttribute("placeholder") || textarea.placeholder || textarea.getAttribute("data-pi-orig-placeholder") || "");
        if (typeof isRunningPlaceholderText === "function" ? isRunningPlaceholderText(ph) : /引导|排队|运行中|代理正在运行|Steer|running/.test(ph)) { window.__PI_ENH_LAST_RUNNING_REASON__ = "textarea placeholder: " + ph; return true; }
      }
      if (typeof isComposerIndicatingRunning === "function" && isComposerIndicatingRunning()) { window.__PI_ENH_LAST_RUNNING_REASON__ = "composer running controls"; return true; }
      if (Array.from(document.querySelectorAll(".animate-spin")).some((el) => Boolean(el.closest?.(".chat-content")))) { window.__PI_ENH_LAST_RUNNING_REASON__ = "animate-spin in chat"; return true; }
      if (typeof isComposerExplicitlyIdle === "function" && isComposerExplicitlyIdle()) { window.__PI_ENH_LAST_RUNNING_REASON__ = "composer explicitly idle"; return false; }
    }
    if (sid) {
      if (typeof isServerRunningForSession === "function" && isServerRunningForSession(sid)) { window.__PI_ENH_LAST_RUNNING_REASON__ = "server runningSessionIds / projectStatusModel running"; return true; }
      if (typeof projectStatusModel !== "undefined" && projectStatusModel?.health?.().state === "live" && projectStatusModel?.entry) {
        const st = projectStatusModel.entry(sid);
        if (["ended", "completed", "idle", "stopped"].includes(st?.execution) || ["completed", "idle", "stopped", "interrupted"].includes(st?.status)) { window.__PI_ENH_LAST_RUNNING_REASON__ = "projectStatusModel idle/completed"; return false; }
      }
    }
    window.__PI_ENH_LAST_RUNNING_REASON__ = "default false"; return false;
  }
  window.__PI_ENH_IS_LIVE_RUNNING__ = isLiveRunning;

  let lastTrackedLiveSessionId = null;
  function tickLiveDuration() {
    if (!isPluginEnabled("live-stopwatch")) { clearLiveStopwatchDom(); return; }
    const currentSessionId = getCurrentSessionId();
    if (lastTrackedLiveSessionId !== currentSessionId) { lastTrackedLiveSessionId = currentSessionId; handleSessionSwitchLiveCleanup(); }
    if (isCurrentEmptySession()) { handleSessionSwitchLiveCleanup(); return; }
    if (isLiveRunning(currentSessionId)) {
      notRunningConsecutiveTicks = 0;
      let turnStartTime = getActiveTurnStartTime(currentSessionId);
      if (!turnStartTime) { turnStartTime = Date.now(); recordActiveTurnStart(currentSessionId, turnStartTime, null, false); scheduleCurrentSessionMetrics(100); }
      activeTurnStartTime = turnStartTime;
      if (!wasRunning) { wasRunning = true; activeTurnEntryId = null; }
      const timeStr = formatSec(Math.max(0, (Date.now() - turnStartTime) / 1000)), userMsgs = findUserMessages(), lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;
      const assistantMsgs = document.querySelectorAll ? document.querySelectorAll('div[data-message-role="assistant"]') : [], activeAssistantMsgs = [];
      let hasCompletedAssistantAfterLastUser = false;
      for (let i = 0; i < assistantMsgs.length; i++) {
        const m = assistantMsgs[i]; if (!isElementVisibleForLiveTimer(m)) continue;
        let isFollowing = !lastUserMsg ? (i === assistantMsgs.length - 1) : (typeof lastUserMsg.compareDocumentPosition === "function" ? (() => { const p = lastUserMsg.compareDocumentPosition(m); return !(p & 2) && !(p & 1) && m !== lastUserMsg; })() : true);
        if (isFollowing) {
          if (isCompletedAssistantMsg(m)) {
            const eid = getMessageEntryId(m), hasTerm = Boolean(eid && knownTurnMetrics.has(eid));
            if (hasTerm || !m.querySelector?.('[data-pi-enh-tool-card="true"], [data-pi-enh-tool-card]')) hasCompletedAssistantAfterLastUser = true;
          } else activeAssistantMsgs.push(m);
        }
      }
      let currentMsg = null, metricsHost = null;
      if (activeAssistantMsgs.length > 0) {
        const latestActiveMsg = activeAssistantMsgs[activeAssistantMsgs.length - 1], assistantHost = latestActiveMsg.querySelector?.('[data-pi-enh-message-metrics-host="true"]');
        if (assistantHost) { currentMsg = latestActiveMsg; metricsHost = assistantHost; }
      }
      if (!metricsHost && lastUserMsg && !hasCompletedAssistantAfterLastUser) metricsHost = lastUserMsg.querySelector?.('[data-pi-enh-message-metrics-host="true"]') || null;
      syncAllModelSpeedBadges();
      if (metricsHost && !metricsHost.hasAttribute("data-pi-native-live-timer-owner")) {
        activeTurnEntryId = currentMsg ? (getMessageEntryId(currentMsg) || null) : null;
        let liveBadge = metricsHost.querySelector(".pi-enh-live-timer") || document.querySelector?.('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer');
        if (!liveBadge) {
          liveBadge = document.createElement("span"); liveBadge.className = "pi-enh-live-timer";
          Object.assign(liveBadge.style, { fontSize: "11px", color: "#38bdf8", display: "inline-flex", alignItems: "center", gap: "3px", whiteSpace: "nowrap", flexShrink: "0", fontWeight: "500" });
        }
        if (liveBadge.parentElement !== metricsHost) metricsHost.appendChild(liveBadge);
        const liveMarginTop = metricsHost.getAttribute("data-pi-enh-message-role") === "assistant" && metricsHost.getAttribute("data-pi-enh-message-compact") === "true" ? "4px" : "0px";
        if (liveBadge.style.marginTop !== liveMarginTop) liveBadge.style.marginTop = liveMarginTop;
        const liveText = `⏱️ 运行中 ${timeStr}`;
        if (liveBadge.textContent !== liveText) liveBadge.textContent = liveText;
        for (const timer of document.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer')) if (timer !== liveBadge) timer.remove();
      } else clearLiveStopwatchDom();
    } else {
      clearLiveStopwatchDom();
      if (wasRunning) {
        if (hasActiveAskUserOnScreen() || isCurrentSessionInAttention(currentSessionId)) return;
        notRunningConsecutiveTicks++; if (notRunningConsecutiveTicks < 2) return;
        const turnStartTime = getActiveTurnStartTime(currentSessionId) || activeTurnStartTime;
        if (turnStartTime) {
          const finalSec = Math.max(1, Math.round(Math.max(0, (Date.now() - turnStartTime) / 1000)));
          const assistantMsgs = document.querySelectorAll('div[data-message-role="assistant"]'), userMsgs = findUserMessages(), lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;
          let targetMsg = null;
          for (let i = assistantMsgs.length - 1; i >= 0; i--) {
            const cand = assistantMsgs[i];
            if (!lastUserMsg) { if (!isCompletedAssistantMsg(cand)) targetMsg = cand; break; }
            if (typeof lastUserMsg.compareDocumentPosition !== "function" || (!(lastUserMsg.compareDocumentPosition(cand) & 2) && cand !== lastUserMsg)) { targetMsg = cand; break; }
          }
          if (!targetMsg && activeTurnEntryId) targetMsg = document.querySelector(`div[data-message-role="assistant"][data-entry-id="${activeTurnEntryId}"]`);
          if (!targetMsg && !lastUserMsg) for (let i = assistantMsgs.length - 1; i >= 0; i--) if (!isCompletedAssistantMsg(assistantMsgs[i])) { targetMsg = assistantMsgs[i]; break; }
          if (targetMsg && lastUserMsg && typeof lastUserMsg.compareDocumentPosition === "function" && (lastUserMsg.compareDocumentPosition(targetMsg) & 2)) targetMsg = null;
          if (targetMsg && isCompletedAssistantMsg(targetMsg)) targetMsg = null;
          if (targetMsg) {
            targetMsg.querySelector?.('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer')?.remove();
            insertDurationBadge(targetMsg, finalSec, 0, {}, turnStartTime, Date.now());
            if (activeTurnEntryId) setKnownTurnMetric(activeTurnEntryId, { totalSec: finalSec, queueSec: 0, toolCounts: {}, uTime: turnStartTime, aTime: Date.now() });
          }
          clearActiveTurn(currentSessionId); activeTurnStartTime = null; activeTurnEntryId = null; clearLiveStopwatchDom(); scheduleCurrentSessionMetrics(600);
        }
        wasRunning = false; notRunningConsecutiveTicks = 0; notifyChatStreamingEnded();
      } else {
        notRunningConsecutiveTicks = 0;
        const strayTimers = document.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer');
        if (strayTimers.length > 0) strayTimers.forEach((el) => el.remove());
      }
    }
  }
  const liveStopwatchIntervalId = addManagedInterval(tickLiveDuration, 400);

  try {
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("click", (e) => {
        const btn = e.target?.closest?.("button, a"); if (!btn) return;
        const t = `${btn.getAttribute("title") || ""} ${btn.getAttribute("aria-label") || ""}`, txt = String(btn.textContent || "").trim();
        if (t.includes("新建会话") || t.includes("New session") || txt === "新建" || txt === "New" || btn.hasAttribute("data-pi-enh-new-session")) handleSessionSwitchLiveCleanup();
      }, true);
    }
  } catch {}
