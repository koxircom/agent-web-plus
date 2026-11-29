  // DOM 同步模式与流式感知防抖/节流闸门
  const IDLE_DOM_SYNC_DEBOUNCE_MS = 50;
  const STREAMING_DOM_SYNC_THROTTLE_MS = 150; // >=120ms 流式尾缘节流合并窗口
  const STREAMING_SETTLE_DELAY_MS = 180;      // 流式停止后完整收尾收敛窗口
  const STREAMING_BURST_WINDOW_MS = 350;      // 高频突发突变滑动探测窗口
  const STREAMING_BURST_THRESHOLD = 4;        // 窗口内 >=4 次聊天区回调判定为流式突发
  const STREAMING_BURST_HOLD_MS = 150;        // 必须 < STREAMING_SETTLE_DELAY_MS，确保流式停止后首轮即完成最终收敛

  let pendingDomSyncMode = null;
  let domSyncScheduledUrgent = false;
  let lastDomSyncRunAt = 0;
  let streamingFinalConvergencePending = false;
  let streamingWasActive = false;
  let streamingBurstTimestamps = [];
  let streamingBurstUntil = 0;

  const STREAMING_MICRO_TAGS = new Set([
    "SPAN", "P", "STRONG", "EM", "B", "I", "U", "S", "DEL",
    "CODE", "PRE", "LI", "UL", "OL", "BR", "HR",
    "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "A", "DIV",
    "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "SUP", "SUB", "MARK", "SMALL", "KBD",
  ]);
  const NATIVE_REACT_HARD_IGNORE_SELECTOR =
    '[data-swarm-panel], [data-checkpoint-modal], [data-checkpoint-modal-backdrop], ' +
    '[data-durable-banner], [data-durable-status-banner], [data-durable-banner-kind], ' +
    '[data-native-owner], [data-minimap-native-owner], ' +
    '.slash-command-menu, [data-slash-menu], [data-pi-slash-menu], ' +
    '.at-mention-menu, [data-pi-at-mention-plugin-menu="true"]';
  const INTERACTIVE_URGENT_SELECTOR =
    '[role="dialog"], [role="menu"], [role="listbox"], [role="alert"], [aria-modal="true"], ' +
    '.pi-enh-menu, .directory-picker-panel, .settings-dialog, ' +
    '[data-pi-native-session-menu="true"], [data-session-load-state], ' +
    '[data-message-role="user"], fieldset, .pi-enh-queue-panel, .pi-enh-cursor-composer';

  function isFloatingComposerOverlayElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const cls = typeof el.getAttribute === "function" ? String(el.getAttribute("class") || "") : "";
    if (cls.includes("pi-enh-")) return false;
    const style = el.style;
    if (!style || style.position !== "absolute") return false;
    const zIndex = Number.parseInt(String(style.zIndex || ""), 10);
    if (!Number.isFinite(zIndex) || zIndex < 100) return false;
    return typeof el.closest === "function"
      && Boolean(el.closest('[data-pi-native-composer-layout="true"], fieldset'));
  }

  function isHardIgnoredNativeReactElement(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || el.nodeType !== 1) return false;
    if (typeof el.closest === "function" && el.closest(NATIVE_REACT_HARD_IGNORE_SELECTOR)) {
      return true;
    }
    if (typeof el.matches === "function" && el.matches(NATIVE_REACT_HARD_IGNORE_SELECTOR)) {
      return true;
    }
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 12) {
      if (isFloatingComposerOverlayElement(cur)) return true;
      cur = cur.parentElement;
      depth += 1;
    }
    return false;
  }

  function isHardIgnoredNativeReactMutation(m) {
    if (!m) return false;
    if (isHardIgnoredNativeReactElement(m.target)) return true;
    if (m.type === "childList") {
      const added = m.addedNodes || [];
      const removed = m.removedNodes || [];
      let elementCount = 0;
      for (let i = 0; i < added.length; i++) {
        const node = added[i];
        if (!node || node.nodeType !== 1) continue;
        elementCount += 1;
        if (!isHardIgnoredNativeReactElement(node)) return false;
      }
      for (let i = 0; i < removed.length; i++) {
        const node = removed[i];
        if (!node || node.nodeType !== 1) continue;
        elementCount += 1;
        if (!isHardIgnoredNativeReactElement(node)) return false;
      }
      if (elementCount > 0) return true;
    }
    return false;
  }
  const STREAMING_BODY_SELECTOR =
    '[data-streaming="true"], [data-is-streaming="true"], [data-pi-streaming="true"], ' +
    '[data-pi-native-live-timer="true"], .pi-enh-live-timer, ' +
    '[data-message-role="assistant"] [data-message-text], ' +
    '[data-message-role="assistant"] [data-message-text="true"], ' +
    '[data-message-role="assistant"] .markdown-body';
  const STREAMING_DOM_SIGNAL_SELECTOR =
    '[data-streaming="true"], [data-is-streaming="true"], [data-pi-streaming="true"], ' +
    '[data-pi-native-live-timer="true"], .pi-enh-live-timer, .animate-spin';

  function isEditorLocalTextOrNodeMutation(m) {
    if (!m) return false;
    const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
    if (!targetEl || typeof targetEl.closest !== "function") return false;

    const insideTextarea = Boolean(targetEl.closest("textarea.chat-input-textarea"));
    const insideFormatted = Boolean(targetEl.closest(".pi-enh-formatted-composer"));
    if (!insideTextarea && !insideFormatted) return false;

    // Never mask queue, menu, control, attachment, or dialog work inside the composer.
    if (targetEl.closest('.pi-enh-queue-panel, [data-queue], [role="dialog"], [role="menu"], [role="listbox"], [role="alert"], .at-mention-menu, .slash-command-menu, .pi-enh-quick-actions-bar, .pi-enh-composer-below-host, .pi-enh-cursor-controls, .pi-enh-mode-switch, button, select, [role="button"]')) {
      return false;
    }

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
      if (root && typeof root.querySelector === "function" && root.querySelector(STREAMING_DOM_SIGNAL_SELECTOR)) {
        return true;
      }
      if (typeof document !== "undefined" && typeof document.querySelector === "function") {
        if (document.querySelector('[data-pi-native-composer-host].has-running-controls, [data-pi-native-stop-owner="true"]')) {
          return true;
        }
      }
      if (typeof isChatSessionRunning === "function" && isChatSessionRunning()) return true;
      if (wasRunning === true) return true;
    } catch (e) {}
    return false;
  }

  function isChatStreamingActive(container) {
    if (hasActiveDomStreamingSignal(container)) return true;
    return Date.now() < streamingBurstUntil;
  }

  function isInteractiveOrUrgentNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (isHardIgnoredNativeReactElement(node)) return false;
    if (typeof node.matches === "function" && node.matches(INTERACTIVE_URGENT_SELECTOR)) return true;
    if (node.hasAttribute?.("data-pi-native-scroll-owner")) return true;
    if (typeof node.querySelector === "function") {
      const match = node.querySelector(INTERACTIVE_URGENT_SELECTOR);
      if (match && !isHardIgnoredNativeReactElement(match)) return true;
    }
    return false;
  }

  function isInteractiveOrUrgentMutation(m) {
    if (!m) return false;
    if (isHardIgnoredNativeReactMutation(m)) return false;
    const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
    if (targetEl && typeof targetEl.closest === "function") {
      if (targetEl.closest('[role="dialog"], [role="menu"], [role="listbox"], [role="alert"], [aria-modal="true"], .pi-enh-menu, .directory-picker-panel, .settings-dialog, [data-pi-native-session-menu="true"]')) {
        return true;
      }
      if (m.type === "attributes" && targetEl.hasAttribute?.("data-pi-native-scroll-owner") && m.attributeName === "data-pi-native-scroll-owner") {
        return true;
      }
    }
    if (m.type === "childList") {
      const added = m.addedNodes || [];
      for (let i = 0; i < added.length; i++) {
        if (isInteractiveOrUrgentNode(added[i])) return true;
      }
      const removed = m.removedNodes || [];
      for (let i = 0; i < removed.length; i++) {
        if (isInteractiveOrUrgentNode(removed[i])) return true;
      }
    }
    return false;
  }

  function isStreamingMicroNode(node) {
    if (!node) return false;
    if (node.nodeType === 3 || node.nodeType === 8) return true;
    if (node.nodeType !== 1) return false;
    const tag = node.nodeName;
    if (!STREAMING_MICRO_TAGS.has(tag)) return false;
    if (
      node.getAttribute?.("role") ||
      node.hasAttribute?.("data-message-role") ||
      node.hasAttribute?.("data-entry-id") ||
      node.hasAttribute?.("data-pi-native-tool-summary") ||
      node.hasAttribute?.("data-pi-enh-native-process") ||
      node.hasAttribute?.("data-session-load-state") ||
      node.hasAttribute?.("data-pi-native-scroll-owner") ||
      node.hasAttribute?.("aria-modal")
    ) {
      return false;
    }
    if (typeof node.querySelector === "function" && node.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [role="alert"], textarea, fieldset, [data-message-role], [data-pi-native-tool-summary]')) {
      return false;
    }
    return true;
  }

  function isPureStreamingNoiseMutation(m, container) {
    if (!m) return false;
    const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
    if (!targetEl || typeof targetEl.closest !== "function") return false;
    if (container && typeof container.contains === "function" && !container.contains(targetEl)) return false;
    if (targetEl.closest('[role="dialog"], [role="menu"], [role="listbox"], [role="alert"], .pi-enh-menu, .pi-enh-queue-panel')) {
      return false;
    }
    const inStreamingBody = Boolean(targetEl.closest(STREAMING_BODY_SELECTOR)) ||
      Boolean(targetEl.closest('[data-message-role="assistant"]'));
    if (!inStreamingBody) return false;

    if (m.type === "characterData") {
      return true;
    }
    if (m.type === "attributes") {
      const attr = String(m.attributeName || "");
      // 流式态开关属性切换必须允许触发收尾同步，其余样式/计时/计数属性直接过滤
      if (attr === "data-streaming" || attr === "data-is-streaming" || attr === "data-pi-streaming") {
        return false;
      }
      return true;
    }
    return false;
  }

  function isChatTextMutation(m, container) {
    if (!m) return false;
    const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
    if (!targetEl || typeof targetEl.closest !== "function") return false;
    const root = container || getChatContentContainer();
    if (root && typeof root.contains === "function" && !root.contains(targetEl)) return false;
    const inAssistantBody = Boolean(
      targetEl.closest(STREAMING_BODY_SELECTOR) ||
      targetEl.closest('[data-message-role="assistant"]')
    );
    if (!inAssistantBody) return false;
    if (targetEl.closest('button, [role="dialog"], [role="menu"], [role="listbox"], [role="alert"], .pi-enh-queue-panel')) {
      return false;
    }

    if (m.type === "characterData") {
      return true;
    }
    if (m.type === "childList") {
      const added = m.addedNodes || [];
      const removed = m.removedNodes || [];
      if (added.length === 0 && removed.length === 0) return false;
      for (let i = 0; i < added.length; i++) {
        if (!isStreamingMicroNode(added[i])) return false;
      }
      for (let i = 0; i < removed.length; i++) {
        if (!isStreamingMicroNode(removed[i])) return false;
      }
      return true;
    }
    return false;
  }

  function classifyChatMutations(mutations, container) {
    if (!mutations || !Array.isArray(mutations) || mutations.length === 0) {
      return { scope: "full", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
    }
    const root = container || getChatContentContainer();
    let hasUrgent = false;
    let hasFull = false;
    let hasChatText = false;
    let hasPureNoise = false;

    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (isHardIgnoredNativeReactMutation(m)) continue;
      if (isEditorLocalTextOrNodeMutation(m)) continue;
      if (isInteractiveOrUrgentMutation(m)) {
        hasUrgent = true;
        hasFull = true;
        continue;
      }
      if (isPureStreamingNoiseMutation(m, root)) {
        hasPureNoise = true;
        continue;
      }
      if (isChatTextMutation(m, root)) {
        hasChatText = true;
        continue;
      }
      hasFull = true;
    }

    const now = Date.now();
    const touchedChatNonUrgent = !hasUrgent && (hasPureNoise || hasChatText || hasFull);
    if (touchedChatNonUrgent) {
      streamingBurstTimestamps.push(now);
      const cutoff = now - STREAMING_BURST_WINDOW_MS;
      while (streamingBurstTimestamps.length > 0 && streamingBurstTimestamps[0] < cutoff) {
        streamingBurstTimestamps.shift();
      }
      if (
        streamingBurstTimestamps.length >= STREAMING_BURST_THRESHOLD ||
        ((hasPureNoise || hasChatText) && mutations.length >= 6)
      ) {
        streamingBurstUntil = Math.max(streamingBurstUntil, now + STREAMING_BURST_HOLD_MS);
      }
    }

    if (hasUrgent) {
      return { scope: "full", urgent: true, streamingMicroOnly: false, filteredNoiseOnly: false };
    }
    if (hasFull) {
      return { scope: "full", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
    }
    if (hasChatText) {
      return { scope: "chat-text", urgent: false, streamingMicroOnly: true, filteredNoiseOnly: false };
    }
    if (hasPureNoise) {
      return { scope: "none", urgent: false, streamingMicroOnly: true, filteredNoiseOnly: true };
    }
    return { scope: "none", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
  }

  function getMutationSyncScope(mutations) {
    return classifyChatMutations(mutations).scope;
  }

  function cancelPendingDomSyncSchedule() {
    if (domSyncFrameId !== null && typeof cancelAnimationFrame === "function") {
      try { cancelAnimationFrame(domSyncFrameId); } catch (e) {}
    }
    if (domSyncTimerId !== null) {
      try { clearTimeout(domSyncTimerId); } catch (e) {}
    }
    domSyncFrameId = null;
    domSyncTimerId = null;
    domSyncScheduledUrgent = false;
    syncScheduled = false;
  }

  function armStreamingConvergenceWatcher() {
    if (isDisposed) return;
    if (streamingSettleTimerId !== null) {
      try { clearTimeout(streamingSettleTimerId); } catch (e) {}
      streamingSettleTimerId = null;
    }
    streamingSettleTimerId = setTimeout(() => {
      streamingSettleTimerId = null;
      if (isDisposed) return;
      const container = getChatContentContainer();
      if (isChatStreamingActive(container)) {
        if (streamingFinalConvergencePending) {
          armStreamingConvergenceWatcher();
        }
        return;
      }
      streamingWasActive = false;
      streamingBurstTimestamps = [];
      streamingBurstUntil = 0;
      if (streamingFinalConvergencePending) {
        streamingFinalConvergencePending = false;
        scheduleDomSync("full", { urgent: true });
      }
    }, STREAMING_SETTLE_DELAY_MS);
  }

  function notifyChatStreamingEnded() {
    if (isDisposed) return;
    streamingBurstTimestamps = [];
    streamingBurstUntil = 0;
    if (streamingSettleTimerId !== null) {
      try { clearTimeout(streamingSettleTimerId); } catch (e) {}
      streamingSettleTimerId = null;
    }
    if (streamingWasActive || streamingFinalConvergencePending) {
      streamingWasActive = false;
      streamingFinalConvergencePending = false;
      scheduleDomSync("full", { urgent: true });
    }
  }
  if (typeof window !== "undefined") {
    window.__PI_ENH_NOTIFY_STREAMING_ENDED__ = notifyChatStreamingEnded;
  }

  // Debounced / Streaming-Throttled DOM Synchronization and Mutex Guard
  function scheduleDomSync(rawScope, rawOptions) {
    if (isDisposed) return;

    const opts = (rawScope && typeof rawScope === "object") ? rawScope : (rawOptions || {});
    const requestedScope = typeof rawScope === "string" ? rawScope : rawScope?.scope;
    if (requestedScope === "none") return;
    const scopeToSchedule = requestedScope === "chat-text" ? "chat-text" : "full";
    const urgent = Boolean(opts.urgent);
    const streaming = !urgent && (opts.streaming === true || (opts.streaming !== false && isChatStreamingActive()));

    // One pending scope owns both scheduled and guarded requests; full cannot be downgraded.
    if (pendingDomSyncMode === null || scopeToSchedule === "full") {
      pendingDomSyncMode = scopeToSchedule;
    }
    if (streaming) {
      streamingWasActive = true;
      streamingFinalConvergencePending = true;
      armStreamingConvergenceWatcher();
    }
    if (isMutatingInternally) {
      hasDeferredSync = true;
      return;
    }

    // 非流式交互（按钮点击、会话切换、菜单/弹窗打开）或流式收尾立即抢占慢节流定时器
    if (urgent && !domSyncScheduledUrgent && (domSyncTimerId !== null || domSyncFrameId !== null)) {
      cancelPendingDomSyncSchedule();
    }

    syncScheduled = true;

    // 防止持续重置计时器导致饥饿：若已有排期待触发，保留当前定时器并已合并更高优先级模式
    if (domSyncTimerId !== null || domSyncFrameId !== null) {
      return;
    }

    const runFlush = () => {
      domSyncFrameId = null;
      domSyncTimerId = null;
      domSyncScheduledUrgent = false;
      syncScheduled = false;
      let targetScope = pendingDomSyncMode || "full";
      pendingDomSyncMode = null;
      if (isDisposed) return;
      if (streamingFinalConvergencePending && !isChatStreamingActive()) {
        targetScope = "full";
        streamingFinalConvergencePending = false;
        streamingWasActive = false;
        if (streamingSettleTimerId !== null) {
          try { clearTimeout(streamingSettleTimerId); } catch (e) {}
          streamingSettleTimerId = null;
        }
      }
      lastDomSyncRunAt = Date.now();
      runAllSyncOperations(targetScope);
    };

    const scheduleViaRaf = () => {
      domSyncTimerId = null;
      if (isDisposed) return;
      if (typeof requestAnimationFrame === "function") {
        domSyncFrameId = requestAnimationFrame(runFlush);
      } else {
        runFlush();
      }
    };

    if (urgent) {
      domSyncScheduledUrgent = true;
      scheduleViaRaf();
      return;
    }

    if (streaming) {
      const now = Date.now();
      const elapsed = lastDomSyncRunAt > 0 ? Math.max(0, now - lastDomSyncRunAt) : STREAMING_DOM_SYNC_THROTTLE_MS;
      const delay = elapsed < STREAMING_DOM_SYNC_THROTTLE_MS
        ? Math.max(STREAMING_DOM_SYNC_THROTTLE_MS - elapsed, 120)
        : STREAMING_DOM_SYNC_THROTTLE_MS;
      domSyncTimerId = setTimeout(scheduleViaRaf, delay);
      return;
    }

    domSyncTimerId = setTimeout(scheduleViaRaf, IDLE_DOM_SYNC_DEBOUNCE_MS);
  }

  activeCleanups.push(() => {
    cancelPendingDomSyncSchedule();
    if (streamingSettleTimerId !== null) {
      try { clearTimeout(streamingSettleTimerId); } catch (e) {}
      streamingSettleTimerId = null;
    }
    hasDeferredSync = false;
    pendingDomSyncMode = null;
    streamingFinalConvergencePending = false;
    streamingWasActive = false;
    streamingBurstTimestamps = [];
    streamingBurstUntil = 0;
    if (chatObserver) {
      try { chatObserver.disconnect(); } catch (e) {}
      chatObserver = null;
    }
    observedTarget = null;
  });

  function initChatObserver() {
    if (chatObserver) return;
    try {
      if (typeof MutationObserver !== "function") return;
      chatObserver = new MutationObserver((mutations) => {
        if (isMutatingInternally) return;
        const container = getChatContentContainer();
        if (observedTarget === document.body || observedTarget === document.documentElement) {
          if (container && container !== document.body && container !== document.documentElement) {
            chatObserver.disconnect();
            chatObserver.observe(container, { childList: true, subtree: true });
            observedTarget = container;
          }
        }

        // 针对输入框、队列变动立即触发同步，消除延时导致的界面跳动（带内部变更守卫防死循环）
        if (mutations && mutations.length > 0) {
          let touchesComposer = false;
          for (let i = 0; i < mutations.length; i++) {
            const m = mutations[i];
            if (isHardIgnoredNativeReactMutation(m)) continue;
            if (isEditorLocalTextOrNodeMutation(m)) continue;
            const target = m.target;
            if (target && typeof target.closest === "function" && target.closest("fieldset, .pi-enh-queue-panel, .pi-enh-cursor-composer")) {
              touchesComposer = true;
            }
          }
          if (touchesComposer && !isMutatingInternally) {
            // 输入保护：若当前活动焦点就在输入框内且卡片已打好标记，说明是打字/退格引发的 React 局部重排，
            // 严禁在此高频执行耗时的全量布局扫描与重排！
            const isTypingInComposer = Boolean(
              document.activeElement &&
              document.activeElement.closest?.("fieldset, .pi-enh-cursor-composer")
            );
            const cardReady = Boolean(document.querySelector(".pi-enh-cursor-composer"));
            if (!isTypingInComposer || !cardReady) {
              withMutationGuard(() => {
                syncComposerMarkdownFormat();
                syncComposerModes();
                syncComposerQueuePanel();
                syncComposerCleanPlaceholder();
              });
            }
          }
        }

        const classified = classifyChatMutations(mutations, container);
        const streamingNow = isChatStreamingActive(container);

        if (streamingNow && !classified.urgent) {
          streamingWasActive = true;
          streamingFinalConvergencePending = true;
          armStreamingConvergenceWatcher();
          // 流式期间纯 characterData / 无关属性微变动直接过滤，由尾缘收尾同步统一收敛
          if (classified.scope === "none") return;
          scheduleDomSync(classified.scope, { streaming: true });
          return;
        }

        // 流式刚结束：立即收尾执行一次完整全量同步
        if (!streamingNow && (streamingWasActive || streamingFinalConvergencePending)) {
          notifyChatStreamingEnded();
          if (classified.scope === "none") return;
        }

        if (classified.scope === "none") return;
        scheduleDomSync(classified.scope, { urgent: classified.urgent, streaming: false });
      });

      const container = getChatContentContainer();
      observedTarget = container || document.body || document.documentElement;
      if (observedTarget) {
        chatObserver.observe(observedTarget, { childList: true, subtree: true });
      }
    } catch (e) {
      console.warn("[Pi Web Enhancements] chatObserver init warning:", e);
    }
  }

  initChatObserver();

  function syncSidebarRowsImmediate() {
    withMutationGuard(() => {
      syncSessionItemCompact();
      syncSessionBatchActions();
      syncSessionColorEffects();
      syncSessionSectionHeaders();
    });
  }

  function scheduleSidebarRowsSync() {
    if (isDisposed) return;
    if (sidebarSyncFrameId !== null || sidebarSyncTimerId !== null) return;
    const run = () => {
      sidebarSyncFrameId = null;
      sidebarSyncTimerId = null;
      if (isDisposed || isMutatingInternally) return;
      syncSidebarRowsImmediate();
    };
    if (typeof requestAnimationFrame === "function") {
      sidebarSyncFrameId = requestAnimationFrame(run);
    } else {
      sidebarSyncTimerId = setTimeout(run, 16);
    }
  }

  const SIDEBAR_IGNORED_TARGET_SELECTOR =
    '[data-pi-native-project-status-dot], [data-pi-native-project-status], ' +
    '[data-pi-native-title-naming], [role="status"], ' +
    '.pi-enh-project-status-dot, .pi-enh-session-tags-row, .pi-enh-session-odoo-addons';

  function isSidebarStatusOrTextNode(node) {
    if (!node || node.nodeType !== 1) return true;
    if (
      node.hasAttribute?.("data-pi-native-project-status-dot") ||
      node.hasAttribute?.("data-pi-native-title-naming") ||
      node.getAttribute?.("role") === "status" ||
      node.classList?.contains("pi-enh-project-status-dot") ||
      node.classList?.contains("animate-spin") ||
      node.classList?.contains("animate-pulse")
    ) {
      return true;
    }
    return false;
  }

  function hasRelevantSidebarStructureChange(mutations) {
    if (!mutations || !Array.isArray(mutations) || mutations.length === 0) return false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (isHardIgnoredNativeReactMutation(m)) continue;
      // 过滤纯文本 (characterData) 与属性 (attributes) 高频变动（状态点/计时/高亮刷新）
      if (m.type !== "childList") continue;
      const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
      if (targetEl && typeof targetEl.closest === "function") {
        // 状态点或行内部徽章/文本局部刷新不会改变行结构，直接跳过
        if (targetEl.closest(SIDEBAR_IGNORED_TARGET_SELECTOR)) continue;
        if (targetEl.closest(".pi-enh-session-row-host")) continue;
      }
      if (m.addedNodes && m.addedNodes.length > 0) {
        for (let j = 0; j < m.addedNodes.length; j++) {
          const node = m.addedNodes[j];
          if (isSidebarStatusOrTextNode(node)) continue;
          if (
            node.classList?.contains("pi-enh-session-row-host") ||
            node.classList?.contains("pi-enh-session-section-header") ||
            (typeof node.querySelector === "function" &&
              node.querySelector(".pi-enh-session-row-host, .pi-enh-session-section-header"))
          ) {
            return true;
          }
        }
      }
      if (m.removedNodes && m.removedNodes.length > 0) {
        for (let j = 0; j < m.removedNodes.length; j++) {
          const node = m.removedNodes[j];
          if (isSidebarStatusOrTextNode(node)) continue;
          if (
            node.classList?.contains("pi-enh-session-row-host") ||
            node.classList?.contains("pi-enh-session-section-header") ||
            (typeof node.querySelector === "function" &&
              node.querySelector(".pi-enh-session-row-host, .pi-enh-session-section-header"))
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  sidebarObserver = null;
  function initSidebarObserver() {
    if (sidebarObserver || typeof MutationObserver !== "function" || typeof document === "undefined") return;
    try {
      sidebarObserver = new MutationObserver((mutations) => {
        if (isMutatingInternally) return;
        // 若启动时挂载在 documentElement/body，待 .sidebar-container 就绪后立即收拢监听范围
        if (sidebarObservedTarget === document.documentElement || sidebarObservedTarget === document.body) {
          const sidebarRoot = document.querySelector(".sidebar-container");
          if (sidebarRoot && sidebarRoot !== sidebarObservedTarget) {
            try {
              sidebarObserver.disconnect();
              sidebarObserver.observe(sidebarRoot, { childList: true, subtree: true });
              sidebarObservedTarget = sidebarRoot;
            } catch (e) {}
          }
        }
        if (hasRelevantSidebarStructureChange(mutations) && !isMutatingInternally) {
          scheduleSidebarRowsSync();
        }
      });
      const root = document.querySelector(".sidebar-container") || document.documentElement || document.body;
      if (root) {
        sidebarObservedTarget = root;
        sidebarObserver.observe(root, { childList: true, subtree: true });
        activeCleanups.push(() => {
          if (sidebarSyncFrameId !== null && typeof cancelAnimationFrame === "function") {
            try { cancelAnimationFrame(sidebarSyncFrameId); } catch (e) {}
            sidebarSyncFrameId = null;
          }
          if (sidebarSyncTimerId !== null) {
            try { clearTimeout(sidebarSyncTimerId); } catch (e) {}
            sidebarSyncTimerId = null;
          }
          if (sidebarObserver) {
            try { sidebarObserver.disconnect(); } catch (e) {}
            sidebarObserver = null;
          }
          sidebarObservedTarget = null;
        });
      }
    } catch (e) {}
  }

  initSidebarObserver();
  if (typeof window !== "undefined") {
    window.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__ = isHardIgnoredNativeReactElement;
    activeCleanups.push(() => {
      if (window.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__ === isHardIgnoredNativeReactElement) {
        delete window.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__;
      }
    });
  }

  try {
    const rawSessions = typeof window !== "undefined" && typeof window.__PI_ENH_GET_RAW_SESSIONS__ === "function" ? window.__PI_ENH_GET_RAW_SESSIONS__() : null;
    if (Array.isArray(rawSessions)) {
      for (const s of rawSessions) {
        if (s?.id) {
          knownSessionsMap.set(s.id, s);
          knownSessionTitles.set(s.id, computeSessionTitle(s));
        }
      }
    }
    if ((!Array.isArray(latestKnownSessionGroups) || latestKnownSessionGroups.length === 0) &&
        typeof window !== "undefined" && typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") {
      window.__PI_ENH_RERENDER_SESSIONS__();
    }
  } catch (e) {}

  // 先于定时同步建立会话列表的布局保护；移动端点击会话后不能暴露原生 hover 操作，
  // 否则选中行会在首个 800ms 同步窗口内被压缩成竖排文本。
  reconcileUnreadSessions();
  syncSessionBatchActions();
  void syncManifestPinnedEntries();
  void syncManifestQuickShortcuts();
  void syncManifestArchivedEntries();
  if (typeof syncManifestSessionColors === "function") void syncManifestSessionColors(false);
  if (typeof syncManifestSessionTags === "function") void syncManifestSessionTags(false);
  syncSessionItemCompact();
  syncToolCardLayoutStability();
  syncSidebarRowsImmediate();

  // Legacy duration/usage tooltip renderers retired: owned by NativeTurnDuration & NativeTurnUsage.

  // ==========================================
  // 4. Live Running Stopwatch (实时运行计时)
  // ==========================================
  activeTurnStartTime = null;
  activeTurnEntryId = null;
  wasRunning = false;
  notRunningConsecutiveTicks = 0;

  function clearLiveStopwatchDom() {
    if (!document.querySelectorAll) return;
    for (const timer of document.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer')) {
      timer.remove();
    }
  }

  function isElementVisibleForLiveTimer(el) {
    if (!el) return false;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute?.("hidden") || cur.hasAttribute?.("data-pi-enh-orphan-grouped")) return false;
      const st = cur.style;
      if (st && (st.display === "none" || st.visibility === "hidden")) return false;
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        try {
          const cs = window.getComputedStyle(cur);
          if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
        } catch {}
      }
      cur = cur.parentElement;
    }
    return true;
  }

  function isCompletedAssistantMsg(m) {
    if (!m) return true;
    const metricsHost = m.querySelector?.('[data-pi-enh-message-metrics-host="true"]');
    if (metricsHost?.querySelector?.(".pi-enh-duration-badge")) return true;
    const entryId = getMessageEntryId(m);
    if (entryId && knownTurnMetrics.has(entryId)) return true;
    return false;
  }

  function handleSessionSwitchLiveCleanup() {
    activeTurnStartTime = null;
    activeTurnEntryId = null;
    wasRunning = false;
    notRunningConsecutiveTicks = 0;
    clearLiveStopwatchDom();
  }

  function isCurrentEmptySession() {
    try {
      // 1. 若页面存在首屏 Brand 元素（包含 data-pi-brand-logo 或 apple-touch-icon 图标或标题区域），说明处于新建/空会话初始状态
      const brandLogo = document.querySelector('img[data-pi-brand-logo], img[src*="apple-touch-icon"]');
      if (brandLogo && isElementVisibleForLiveTimer(brandLogo)) {
        return true;
      }
      // 2. 检查是否有任何实际对话消息（user 或 assistant）
      const userMsgs = typeof findUserMessages === "function" ? findUserMessages() : [];
      if (userMsgs.length > 0) return false;
      const assistantMsgs = document.querySelectorAll ? document.querySelectorAll('div[data-message-role="assistant"]') : [];
      if (assistantMsgs.length > 0) return false;
      const allMsgs = document.querySelectorAll ? document.querySelectorAll('div[data-message-role]') : [];
      if (allMsgs.length > 0) return false;
      // 没有任何消息且处于页面中，断定为空会话
      return true;
    } catch {
      return false;
    }
  }

  function isLiveRunning(sessionId) {
    const currentSid = getCurrentSessionId();
    const sid = sessionId || currentSid;
    const isCurrent = !sid || !currentSid || sid === currentSid;

    // 物理铁律：新建空会话（页面处于初始状态、没有任何用户或助手消息）绝对不可能在运行！
    if (isCurrent && isCurrentEmptySession()) {
      window.__PI_ENH_LAST_RUNNING_REASON__ = "empty new session is idle";
      return false;
    }

    // 权威终态保护优先于 DOM：若该会话有可验证的终态证据（agent_settled/prompt_done、或 fresh /state running:false），
    // 则即使 DOM 残留陈旧的 stop 按钮、placeholder 或 spin 动画，也绝不复活秒表与运行态。
    // 只有更新的 agent_start 或实际发送才能解除该终态。
    const checkSettled = typeof isSessionTerminallySettled === "function"
      ? isSessionTerminallySettled
      : (typeof window !== "undefined" ? window.__PI_ENH_IS_SESSION_TERMINALLY_SETTLED__ : null);
    if (typeof checkSettled === "function" && checkSettled(sid)) {
      window.__PI_ENH_LAST_RUNNING_REASON__ = "terminally settled protected";
      return false;
    }

    if (isCurrent) {
      const stopBtn = findActiveStopButton();
      if (stopBtn) {
        window.__PI_ENH_LAST_RUNNING_REASON__ = "active stop button: " + (stopBtn.outerHTML || stopBtn.textContent);
        return true;
      }
    }

    if (isCurrent) {
      const textarea = findComposerTextarea();
      if (textarea) {
        const ph = typeof getComposerEffectivePlaceholder === "function"
          ? getComposerEffectivePlaceholder(textarea)
          : String(textarea.getAttribute("placeholder") || textarea.placeholder || textarea.getAttribute("data-pi-orig-placeholder") || "");
        const hasRunningPh = typeof isRunningPlaceholderText === "function"
          ? isRunningPlaceholderText(ph)
          : (ph.includes("引导") || ph.includes("排队") || ph.includes("运行中") || ph.includes("代理正在运行") || ph.includes("Steer") || ph.includes("running"));
        if (hasRunningPh) {
          window.__PI_ENH_LAST_RUNNING_REASON__ = "textarea placeholder: " + ph;
          return true;
        }
      }

      if (typeof isComposerIndicatingRunning === "function" && isComposerIndicatingRunning()) {
        window.__PI_ENH_LAST_RUNNING_REASON__ = "composer running controls";
        return true;
      }

      const hasActiveChatSpin = Array.from(document.querySelectorAll(".animate-spin")).some((el) => Boolean(el.closest?.(".chat-content")));
      if (hasActiveChatSpin) {
        window.__PI_ENH_LAST_RUNNING_REASON__ = "animate-spin in chat";
        return true;
      }

      if (typeof isComposerExplicitlyIdle === "function" && isComposerExplicitlyIdle()) {
        window.__PI_ENH_LAST_RUNNING_REASON__ = "composer explicitly idle";
        return false;
      }
    }

    if (sid) {
      if (typeof isServerRunningForSession === "function" && isServerRunningForSession(sid)) {
        window.__PI_ENH_LAST_RUNNING_REASON__ = "server runningSessionIds / projectStatusModel running";
        return true;
      }
      if (typeof projectStatusModel !== "undefined" && projectStatusModel?.health?.().state === "live" && projectStatusModel?.entry) {
        const statusEntry = projectStatusModel.entry(sid);
        if (["ended", "completed", "idle", "stopped"].includes(statusEntry?.execution) ||
            ["completed", "idle", "stopped", "interrupted"].includes(statusEntry?.status)) {
          window.__PI_ENH_LAST_RUNNING_REASON__ = "projectStatusModel idle/completed";
          return false;
        }
      }
    }

    window.__PI_ENH_LAST_RUNNING_REASON__ = "default false";
    return false;
  }
  window.__PI_ENH_IS_LIVE_RUNNING__ = isLiveRunning;

  let lastTrackedLiveSessionId = null;

  function tickLiveDuration() {
    if (!isPluginEnabled("live-stopwatch")) {
      clearLiveStopwatchDom();
      return;
    }
    const currentSessionId = getCurrentSessionId();
    // 立即检测会话切换（比 800ms DOM 观察器更灵敏，每 400ms tick 即可探测）
    if (lastTrackedLiveSessionId !== currentSessionId) {
      lastTrackedLiveSessionId = currentSessionId;
      handleSessionSwitchLiveCleanup();
    }

    // 物理级防御：如果是新建空会话，彻底重置秒表与运行态，绝不弹窗
    if (isCurrentEmptySession()) {
      handleSessionSwitchLiveCleanup();
      return;
    }

    const isRunning = isLiveRunning(currentSessionId);
    
    if (isRunning) {
      notRunningConsecutiveTicks = 0;
      let turnStartTime = getActiveTurnStartTime(currentSessionId);
      if (!turnStartTime) {
        turnStartTime = Date.now();
        recordActiveTurnStart(currentSessionId, turnStartTime, null, false);
        scheduleCurrentSessionMetrics(100);
      }
      activeTurnStartTime = turnStartTime;
      if (!wasRunning) {
        wasRunning = true;
        activeTurnEntryId = null;
      }
      const elapsed = Math.max(0, (Date.now() - turnStartTime) / 1000);
      const timeStr = formatSec(elapsed);

      // 找出当前活跃轮次（严格位于最新 user 消息之后、未完成且可见）的所有 assistant 消息
      const userMsgs = findUserMessages();
      const lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;
      const assistantMsgs = document.querySelectorAll ? document.querySelectorAll('div[data-message-role="assistant"]') : [];
      const activeAssistantMsgs = [];
      let hasCompletedAssistantAfterLastUser = false;

      for (let i = 0; i < assistantMsgs.length; i++) {
        const m = assistantMsgs[i];
        if (!isElementVisibleForLiveTimer(m)) continue;

        let isFollowingLastUser = false;
        if (!lastUserMsg) {
          // 若暂无已识别的 user 消息，仅将最后一条助手消息视作当前轮候选
          isFollowingLastUser = (i === assistantMsgs.length - 1);
        } else if (typeof lastUserMsg.compareDocumentPosition === "function") {
          const pos = lastUserMsg.compareDocumentPosition(m);
          const isPreceding = Boolean(pos & 2);
          const isDisconnected = Boolean(pos & 1);
          isFollowingLastUser = (!isPreceding && !isDisconnected && m !== lastUserMsg);
        } else {
          isFollowingLastUser = true;
        }

        if (isFollowingLastUser) {
          if (isCompletedAssistantMsg(m)) {
            const entryId = getMessageEntryId(m);
            const hasTerminalTurnMetric = Boolean(entryId && knownTurnMetrics.has(entryId));
            // An intermediate tool-use card may already have a static step badge; it is not
            // proof that the agent's entire turn has settled. Keep the chat-tail timer available.
            const isUnsettledToolStep = !hasTerminalTurnMetric && Boolean(m.querySelector?.('[data-pi-enh-tool-card="true"], [data-pi-enh-tool-card]'));
            if (!isUnsettledToolStep) hasCompletedAssistantAfterLastUser = true;
          } else {
            activeAssistantMsgs.push(m);
          }
        }
      }

      // 指标只挂载到 React 明确预留的空宿主；assistant 尚未生成卡片时使用最新 user 行的预留宿主。
      let currentMsg = null;
      let metricsHost = null;

      if (activeAssistantMsgs.length > 0) {
        const latestActiveMsg = activeAssistantMsgs[activeAssistantMsgs.length - 1];
        const assistantHost = latestActiveMsg.querySelector?.('[data-pi-enh-message-metrics-host="true"]');
        if (assistantHost) {
          currentMsg = latestActiveMsg;
          metricsHost = assistantHost;
        }
      }
      if (!metricsHost && lastUserMsg && !hasCompletedAssistantAfterLastUser) {
        metricsHost = lastUserMsg.querySelector?.('[data-pi-enh-message-metrics-host="true"]') || null;
      }

      syncAllModelSpeedBadges();

      // Never attach to a completed assistant message or to React-owned footer children.
      if (metricsHost && !metricsHost.hasAttribute("data-pi-native-live-timer-owner")) {
        activeTurnEntryId = currentMsg ? (getMessageEntryId(currentMsg) || null) : null;
        let liveBadge = metricsHost.querySelector(".pi-enh-live-timer") ||
          (document.querySelector ? document.querySelector('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer') : null);

        if (!liveBadge) {
          liveBadge = document.createElement("span");
          liveBadge.className = "pi-enh-live-timer";
          liveBadge.style.fontSize = "11px";
          liveBadge.style.color = "#38bdf8";
          liveBadge.style.display = "inline-flex";
          liveBadge.style.alignItems = "center";
          liveBadge.style.gap = "3px";
          liveBadge.style.whiteSpace = "nowrap";
          liveBadge.style.flexShrink = "0";
          liveBadge.style.fontWeight = "500";
        }
        if (liveBadge.parentElement !== metricsHost) metricsHost.appendChild(liveBadge);
        const liveMarginTop = metricsHost.getAttribute("data-pi-enh-message-role") === "assistant"
          && metricsHost.getAttribute("data-pi-enh-message-compact") === "true"
          ? "4px"
          : "0px";
        if (liveBadge.style.marginTop !== liveMarginTop) liveBadge.style.marginTop = liveMarginTop;
        const liveText = `⏱️ 运行中 ${timeStr}`;
        if (liveBadge.textContent !== liveText) liveBadge.textContent = liveText;

        // 清理多余的残留 liveBadge
        const allLiveTimers = document.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer');
        for (const timer of allLiveTimers) {
          if (timer !== liveBadge) timer.remove();
        }
      } else {
        clearLiveStopwatchDom();
      }
    } else {
      clearLiveStopwatchDom();
      // Transition from running -> completed
      if (wasRunning) {
        if (hasActiveAskUserOnScreen() || isCurrentSessionInAttention(currentSessionId)) {
          return;
        }

        notRunningConsecutiveTicks++;
        if (notRunningConsecutiveTicks < 2) {
          return;
        }

        const turnStartTime = getActiveTurnStartTime(currentSessionId) || activeTurnStartTime;
        if (turnStartTime) {
          const totalElapsed = Math.max(0, (Date.now() - turnStartTime) / 1000);
          const finalSec = Math.max(1, Math.round(totalElapsed));
          const finalTimeStr = formatSec(totalElapsed);

          // Find the assistant message that just finished (latest assistant message in active turn)
          const assistantMsgs = document.querySelectorAll('div[data-message-role="assistant"]');
          const userMsgs = findUserMessages();
          const lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;

          let lastActiveAssistantMsg = null;
          if (assistantMsgs.length > 0) {
            for (let i = assistantMsgs.length - 1; i >= 0; i--) {
              const cand = assistantMsgs[i];
              if (!lastUserMsg) {
                if (!isCompletedAssistantMsg(cand)) {
                  lastActiveAssistantMsg = cand;
                }
                break;
              } else if (typeof lastUserMsg.compareDocumentPosition === "function") {
                const isPreceding = Boolean(lastUserMsg.compareDocumentPosition(cand) & 2);
                if (!isPreceding && cand !== lastUserMsg) {
                  lastActiveAssistantMsg = cand;
                  break;
                }
              } else {
                lastActiveAssistantMsg = cand;
                break;
              }
            }
          }

          let targetMsg = lastActiveAssistantMsg;
          if (!targetMsg && activeTurnEntryId) {
            targetMsg = document.querySelector(`div[data-message-role="assistant"][data-entry-id="${activeTurnEntryId}"]`);
          }
          if (!targetMsg && !lastUserMsg) {
            for (let i = assistantMsgs.length - 1; i >= 0; i--) {
              if (!isCompletedAssistantMsg(assistantMsgs[i])) {
                targetMsg = assistantMsgs[i];
                break;
              }
            }
          }

          if (targetMsg && lastUserMsg) {
            let isPreceding = false;
            if (typeof lastUserMsg.compareDocumentPosition === "function") {
              isPreceding = Boolean(lastUserMsg.compareDocumentPosition(targetMsg) & 2);
            }
            if (isPreceding) {
              targetMsg = null;
            }
          }
          if (targetMsg && isCompletedAssistantMsg(targetMsg)) {
            targetMsg = null;
          }

          if (targetMsg) {
            // Remove the live badge only from the React-provided enhancement host.
            const metricsHost = targetMsg.querySelector?.('[data-pi-enh-message-metrics-host="true"]');
            const liveBadge = metricsHost?.querySelector?.(".pi-enh-live-timer");
            if (liveBadge) liveBadge.remove();

            insertDurationBadge(targetMsg, finalSec, 0, {}, turnStartTime, Date.now());

            if (activeTurnEntryId) {
              setKnownTurnMetric(activeTurnEntryId, {
                totalSec: finalSec,
                queueSec: 0,
                toolCounts: {},
                uTime: turnStartTime,
                aTime: Date.now()
              });
            }
          }

          clearActiveTurn(currentSessionId);
          activeTurnStartTime = null;
          activeTurnEntryId = null;

          // Clean up any remaining live timer children in the explicit hosts.
          clearLiveStopwatchDom();

          // Fetch exact metrics after the mobile navigation quiet period.
          scheduleCurrentSessionMetrics(600);
        }

        wasRunning = false;
        notRunningConsecutiveTicks = 0;
        notifyChatStreamingEnded();
      } else {
        notRunningConsecutiveTicks = 0;
        // 防御性清理：非运行态且页面上存在残留的实时秒表时，立即清除，根除切会话后的幽灵读秒
        const strayTimers = document.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer');
        if (strayTimers.length > 0) {
          strayTimers.forEach((el) => el.remove());
        }
      }
    }
  }
  const liveStopwatchIntervalId = addManagedInterval(tickLiveDuration, 400);

  // 监听侧边栏新建会话按钮及全局新建操作，捕获阶段微秒级立即清空秒表和重置运行态
  try {
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("click", (e) => {
        const target = e.target;
        if (!target) return;
        const btn = typeof target.closest === "function" ? target.closest("button, a") : null;
        if (!btn) return;
        const title = String(btn.getAttribute("title") || "");
        const ariaLabel = String(btn.getAttribute("aria-label") || "");
        const text = String(btn.textContent || "").trim();
        const isNewSession =
          title.includes("新建会话") ||
          title.includes("New session") ||
          ariaLabel.includes("新建会话") ||
          ariaLabel.includes("New session") ||
          text === "新建" ||
          text === "New" ||
          btn.hasAttribute("data-pi-enh-new-session");
        if (isNewSession) {
          handleSessionSwitchLiveCleanup();
        }
      }, true);
    }
  } catch {}

