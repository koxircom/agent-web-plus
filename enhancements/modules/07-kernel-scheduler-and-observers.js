  // DOM 同步模式与限域判定
  let pendingDomSyncMode = null;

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

  function isChatTextMutation(m) {
    if (!m) return false;
    const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
    if (!targetEl || typeof targetEl.closest !== "function") return false;
    const container = getChatContentContainer();
    if (!container || !container.contains(targetEl)) return false;
    if (!targetEl.closest('[data-message-role="assistant"] [data-message-text="true"]')) return false;
    if (targetEl.closest('button, [role="dialog"], [role="alert"], pre, code, .pi-enh-queue-panel')) return false;

    if (m.type === "characterData") {
      return true;
    }
    if (m.type === "childList") {
      const added = m.addedNodes || [];
      const removed = m.removedNodes || [];
      if (added.length === 0 && removed.length === 0) return false;
      for (let i = 0; i < added.length; i++) {
        if (added[i].nodeType !== 3) return false;
      }
      for (let i = 0; i < removed.length; i++) {
        if (removed[i].nodeType !== 3) return false;
      }
      return true;
    }
    return false;
  }

  function getMutationSyncScope(mutations) {
    if (!mutations || !Array.isArray(mutations) || mutations.length === 0) {
      return "full";
    }
    let hasChatText = false;
    for (let i = 0; i < mutations.length; i++) {
      const mutation = mutations[i];
      if (isEditorLocalTextOrNodeMutation(mutation)) continue;
      if (isChatTextMutation(mutation)) {
        hasChatText = true;
        continue;
      }
      return "full";
    }
    return hasChatText ? "chat-text" : "none";
  }

  // Debounced DOM Synchronization and Mutex Guard
  function scheduleDomSync(rawScope) {
    if (isDisposed) return;

    const requestedScope = typeof rawScope === "string" ? rawScope : rawScope?.scope;
    if (requestedScope === "none") return;
    const scopeToSchedule = requestedScope === "chat-text" ? "chat-text" : "full";

    // One pending scope owns both scheduled and guarded requests; full cannot be downgraded.
    if (pendingDomSyncMode === null || scopeToSchedule === "full") {
      pendingDomSyncMode = scopeToSchedule;
    }
    if (isMutatingInternally) {
      hasDeferredSync = true;
      return;
    }

    syncScheduled = true;

    // 防止持续重置计时器导致饥饿：若已有排期待触发，保留当前定时器并已合并更高优先级模式
    if (domSyncTimerId !== null) {
      return;
    }

    const flush = () => {
      domSyncFrameId = null;
      domSyncTimerId = null;
      syncScheduled = false;
      const targetScope = pendingDomSyncMode || "full";
      pendingDomSyncMode = null;
      if (isDisposed) return;
      runAllSyncOperations(targetScope);
    };
    domSyncTimerId = setTimeout(flush, 50);
  }

  activeCleanups.push(() => {
    if (domSyncFrameId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(domSyncFrameId);
    }
    if (domSyncTimerId !== null) clearTimeout(domSyncTimerId);
    domSyncFrameId = null;
    domSyncTimerId = null;
    syncScheduled = false;
    hasDeferredSync = false;
    pendingDomSyncMode = null;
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
        if (observedTarget === document.body || observedTarget === document.documentElement) {
          const container = getChatContentContainer();
          if (container && container !== document.body && container !== document.documentElement) {
            chatObserver.disconnect();
            chatObserver.observe(container, { childList: true, subtree: true });
            observedTarget = container;
          }
        }

        // 针对输入框、队列变动立即触发同步，消除 50ms 延时导致的界面跳动（带内部变更守卫防死循环）
        if (mutations && mutations.length > 0) {
          let touchesComposer = false;
          for (let i = 0; i < mutations.length; i++) {
            const m = mutations[i];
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

        const syncScope = getMutationSyncScope(mutations);
        scheduleDomSync(syncScope);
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
      reconcileUnreadSessions();
      syncSessionBatchActions();
      syncSessionColorEffects();
      syncSessionSectionHeaders();
    });
  }

  sidebarObserver = null;
  function initSidebarObserver() {
    if (sidebarObserver || typeof MutationObserver !== "function" || typeof document === "undefined") return;
    try {
      sidebarObserver = new MutationObserver((mutations) => {
        if (isMutatingInternally) return;
        let hasSidebarRowOrHeaderChange = false;
        for (let i = 0; i < mutations.length; i++) {
          const m = mutations[i];
          if (m.type === "childList") {
            if (m.addedNodes && m.addedNodes.length > 0) {
              for (let j = 0; j < m.addedNodes.length; j++) {
                const node = m.addedNodes[j];
                if (node.nodeType === 1) {
                  if (node.classList?.contains("pi-enh-session-row-host") ||
                      (typeof node.querySelector === "function" && node.querySelector(".pi-enh-session-row-host"))) {
                    hasSidebarRowOrHeaderChange = true;
                    break;
                  }
                }
              }
            }
            if (!hasSidebarRowOrHeaderChange && m.removedNodes && m.removedNodes.length > 0) {
              for (let j = 0; j < m.removedNodes.length; j++) {
                const node = m.removedNodes[j];
                if (node.nodeType === 1) {
                  if (node.classList?.contains("pi-enh-session-row-host") ||
                      node.classList?.contains("pi-enh-session-section-header") ||
                      (typeof node.querySelector === "function" &&
                        node.querySelector(".pi-enh-session-row-host, .pi-enh-session-section-header"))) {
                    hasSidebarRowOrHeaderChange = true;
                    break;
                  }
                }
              }
            }
          }
          if (hasSidebarRowOrHeaderChange) break;
        }
        if (hasSidebarRowOrHeaderChange && !isMutatingInternally) {
          syncSidebarRowsImmediate();
        }
      });
      const root = document.querySelector(".sidebar-container") || document.documentElement || document.body;
      if (root) {
        sidebarObserver.observe(root, { childList: true, subtree: true });
        activeCleanups.push(() => {
          if (sidebarObserver) {
            try { sidebarObserver.disconnect(); } catch (e) {}
            sidebarObserver = null;
          }
        });
      }
    } catch (e) {}
  }

  initSidebarObserver();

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

  function showDurationTooltip(badge) {
    if (!badge || !isPluginEnabled("turn-duration")) return;
    if (usageTooltip && usageTooltip.style.display !== "none") {
      hideUsageTooltip();
    }
    const assistantMsg = badge.closest('[data-message-role="assistant"], div[data-message-role="assistant"]');
    if (!assistantMsg) return;

    // 1. Total duration accurately parsed
    let totalSec = parseInt(badge.getAttribute("data-total-sec"), 10);
    if (isNaN(totalSec) || totalSec <= 0) {
      const badgeText = badge.textContent || "";
      const mMatch = badgeText.match(/(\d+)\s*m/);
      const sMatch = badgeText.match(/(\d+(\.\d+)?)\s*s/);
      const mins = mMatch ? parseInt(mMatch[1], 10) : 0;
      const secs = sMatch ? parseFloat(sMatch[1], 10) : 0;
      totalSec = mins * 60 + secs;
    }
    if (totalSec <= 0) return;

    const queueSec = parseInt(badge.getAttribute("data-queue-sec"), 10) || 0;
    let badgeTools = {};
    try {
      badgeTools = JSON.parse(badge.getAttribute("data-tools") || "{}");
    } catch(err){}

    // 2. Scan all assistant messages belonging to this turn (from this assistant message backwards)
    const turnElements = [assistantMsg];
    let curr = assistantMsg.previousElementSibling;
    while (curr) {
      if (curr !== assistantMsg && curr.querySelector('div[title="任务执行总耗时"]')) break;
      if (curr.style && (curr.style.alignItems === "flex-end" || curr.querySelector('[class*="markdown-user-message"]'))) {
        break;
      }
      if (curr.getAttribute && curr.getAttribute("data-message-role") === "assistant") {
        turnElements.push(curr);
      }
      curr = curr.previousElementSibling;
    }

    let thinkingSec = 0;
    let toolSec = 0;
    const scannedTools = {};

    turnElements.forEach((el) => {
      // Thinking spans
      const thinkingSpans = el.querySelectorAll('button[aria-expanded] span[style*="tabular-nums"], button[aria-label*="Thinking"] span[style*="tabular-nums"]');
      thinkingSpans.forEach((sp) => {
        const s = parseFloat(sp.textContent?.replace("s", ""));
        if (!isNaN(s) && s > 0) thinkingSec += s;
      });

      // Tool call spans
      const tabularSpans = el.querySelectorAll('span[style*="tabular-nums"]');
      tabularSpans.forEach((sp) => {
        if (sp.closest("button[aria-expanded], button[aria-label*='Thinking']")) return;
        const s = parseFloat(sp.textContent?.replace("s", ""));
        if (!isNaN(s) && s > 0) {
          toolSec += s;
          const parentRow = sp.closest("div[style*='display: flex'], div[style*='display:flex']");
          const nameEl = parentRow?.querySelector("span[style*='font-mono'], span[style*='fontFamily']");
          const tName = nameEl?.textContent?.trim() || "tool";
          scannedTools[tName] = (scannedTools[tName] || 0) + 1;
        }
      });
    });

    const finalTools = Object.keys(scannedTools).length > 0 ? scannedTools : badgeTools;
    const hasTools = Object.keys(finalTools).length > 0;
    const realActiveSec = parseInt(badge.getAttribute("data-active-sec"), 10) || Math.max(1, totalSec - queueSec);
    const pausedSec = parseInt(badge.getAttribute("data-paused-sec"), 10) || 0;
    const steerCount = parseInt(badge.getAttribute("data-steer-count"), 10) || 0;
    const interruptCount = parseInt(badge.getAttribute("data-interrupt-count"), 10) || 0;

    const activeSec = Math.max(1, realActiveSec - queueSec);

    // If tools were called but tabular durations were not in DOM (e.g. collapsed/compacted)
    if (hasTools && toolSec === 0) {
      toolSec = Math.round(activeSec * 0.85);
    }
    toolSec = Math.min(activeSec, toolSec);

    let genSec = Math.max(0, activeSec - thinkingSec - toolSec);
    if (genSec === 0 && !hasTools) {
      genSec = activeSec;
    }

    const queuePct = Math.round((queueSec / totalSec) * 100);
    const pausedPct = Math.round((pausedSec / totalSec) * 100);
    const thinkingPct = Math.round((thinkingSec / totalSec) * 100);
    const toolPct = Math.round((toolSec / totalSec) * 100);
    const genPct = Math.max(0, 100 - queuePct - pausedPct - thinkingPct - toolPct);

    // 3. Construct tooltip content
    const tt = getDurationTooltip();
    tt.__currentBadge = badge;

    const uTime = parseInt(badge.getAttribute("data-u-time"), 10) || 0;
    const aTime = parseInt(badge.getAttribute("data-a-time"), 10) || 0;
    let timeRowHtml = "";
    if (uTime > 0 && aTime > 0) {
      const uStr = new Date(uTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      const aStr = new Date(aTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      let notes = [];
      if (steerCount > 0) notes.push(`含 ${steerCount} 次引导`);
      if (interruptCount > 0) notes.push(`中断 ${interruptCount} 次`);
      const notesStr = notes.length > 0 ? ` (${notes.join(" · ")})` : "";
      timeRowHtml = `
        <div class="pi-enh-tt-timestamps">
          <span>🕒 下达: ${uStr}${notesStr}</span>
          <span style="opacity: 0.35;">|</span>
          <span>🏁 完成: ${aStr}</span>
        </div>
      `;
    }

    let toolTagsHtml = "";
    const toolEntries = Object.entries(finalTools);
    if (toolEntries.length > 0) {
      toolTagsHtml = `
        <div class="pi-enh-tt-tools-detail">
          ${toolEntries.map(([tName, cnt]) => `<span class="pi-enh-tt-tool-tag">${tName} × ${cnt}</span>`).join("")}
        </div>
      `;
    }

    let queueRowHtml = "";
    let queueBarHtml = "";
    if (queueSec > 3) {
      queueBarHtml = `<div class="pi-enh-tt-bar-seg" style="width: ${queuePct}%; background: #f59e0b;" title="任务排队等待: ${queuePct}%"></div>`;
      queueRowHtml = `
        <div class="pi-enh-tt-row">
          <span style="display: flex; align-items: center; gap: 6px;">
            <span style="display: inline-flex; align-items: center; justify-content: center; width: 16px; flex-shrink: 0;">⏳</span>
            排队与首Token延迟
          </span>
          <span>${formatSec(queueSec)} (${queuePct}%)</span>
        </div>
      `;
    }

    let pausedRowHtml = "";
    let pausedBarHtml = "";
    if (pausedSec > 0) {
      pausedBarHtml = `<div class="pi-enh-tt-bar-seg" style="width: ${pausedPct}%; background: #ef4444;" title="任务中断暂停: ${pausedPct}%"></div>`;
      pausedRowHtml = `
        <div class="pi-enh-tt-row" style="color: #f87171;">
          <span style="display: flex; align-items: center; gap: 6px;">
            <span style="display: inline-flex; align-items: center; justify-content: center; width: 16px; flex-shrink: 0;">⏸️</span>
            任务中断暂停
          </span>
          <span>${formatSec(pausedSec)} (${pausedPct}%)</span>
        </div>
      `;
    }

    const titleSpanText = pausedSec > 0
      ? `<span>⏱️ 任务总耗时 (净执行)</span><span style="color: #60a5fa; font-variant-numeric: tabular-nums;">${formatSec(realActiveSec)} <span style="font-size: 11px; color: var(--text-dim, #a1a1aa); font-weight: normal;">(总历时 ${formatSec(totalSec)})</span></span>`
      : `<span>⏱️ 任务总耗时 (下达到完成)</span><span style="color: #60a5fa; font-variant-numeric: tabular-nums;">${formatSec(totalSec)}</span>`;

    tt.innerHTML = `
      <div class="pi-enh-tt-title">
        ${titleSpanText}
      </div>
      <div class="pi-enh-tt-bar">
        ${queueBarHtml}
        ${pausedBarHtml}
        ${thinkingSec > 0 ? `<div class="pi-enh-tt-bar-seg" style="width: ${thinkingPct}%; background: #a855f7;" title="深度思考: ${thinkingPct}%"></div>` : ""}
        ${toolSec > 0 ? `<div class="pi-enh-tt-bar-seg" style="width: ${toolPct}%; background: #3b82f6;" title="工具调用: ${toolPct}%"></div>` : ""}
        <div class="pi-enh-tt-bar-seg" style="width: ${genPct}%; background: #10b981;" title="生成与响应: ${genPct}%"></div>
      </div>
      ${queueRowHtml}
      ${pausedRowHtml}
      ${thinkingSec > 0 ? `
      <div class="pi-enh-tt-row">
        <span style="display: flex; align-items: center; gap: 6px;">
          <span style="display: inline-flex; align-items: center; justify-content: center; width: 16px; flex-shrink: 0;">💭</span>
          深度思考
        </span>
        <span>${formatSec(thinkingSec)} (${thinkingPct}%)</span>
      </div>` : ""}
      ${hasTools ? `
      <div class="pi-enh-tt-row">
        <span style="display: flex; align-items: center; gap: 6px;">
          <span style="display: inline-flex; align-items: center; justify-content: center; width: 16px; flex-shrink: 0;">🛠️</span>
          工具调用执行
        </span>
        <span>${formatSec(toolSec)} (${toolPct}%)</span>
      </div>` : ""}
      <div class="pi-enh-tt-row">
        <span style="display: flex; align-items: center; gap: 6px;">
          <span style="display: inline-flex; align-items: center; justify-content: center; width: 16px; flex-shrink: 0;">⚡</span>
          生成与网络响应
        </span>
        <span>${formatSec(genSec)} (${genPct}%)</span>
      </div>
      ${toolTagsHtml}
      ${timeRowHtml}
    `;

    tt.style.display = "block";
    tt.style.visibility = "visible";
    const maxAllowedWidth = Math.min(window.innerWidth - 24, 420);
    tt.style.width = "";
    tt.style.maxWidth = `${maxAllowedWidth}px`;
    tt.style.boxSizing = "border-box";
    activeTooltipType = "duration";
    updateActiveTooltipPosition();
  }

  function showUsageTooltip(usageBadge) {
    if (!usageBadge || !isPluginEnabled("turn-usage-total")) return;
    if (durationTooltip && durationTooltip.style.display !== "none") {
      hideDurationTooltip();
    }
    let turnUsage = null;
    let lastStepUsage = null;
    try {
      turnUsage = JSON.parse(usageBadge.getAttribute("data-turn-usage") || "null");
      lastStepUsage = JSON.parse(usageBadge.getAttribute("data-last-step-usage") || "null");
    } catch (err) {}
    if (!turnUsage) return;

    // 严禁用当前 session.model 给历史回合补模型；未知标未知，真实记录 cost/缓存必须完整保留

    const tt = getUsageTooltip();
    tt.__currentBadge = usageBadge;
    const costInfo = resolveTurnCostInfo(turnUsage, lastStepUsage);
    const totalCost = costInfo.totalCost;
    const lastCost = costInfo.lastCost;
    const sym = costInfo.currency;
    const costRatio = totalCost > 0 ? ((lastCost / totalCost) * 100).toFixed(1) : "0.0";
    const cacheHitRate = (turnUsage.input + turnUsage.cacheRead) > 0
      ? ((turnUsage.cacheRead / (turnUsage.input + turnUsage.cacheRead)) * 100).toFixed(1)
      : "0.0";

    const costBadgeHeader = totalCost > 0
      ? `<span style="color: #7dd3fc; font-variant-numeric: tabular-nums; font-weight: 600; white-space: nowrap; flex-shrink: 0; font-size: 13px;">${sym}${totalCost.toFixed(4)}</span>`
      : `<span style="color: var(--text-dim, #a1a1aa); font-size: 11px; font-weight: 500; white-space: nowrap; flex-shrink: 0;">免费 / 未计费</span>`;

    const costRowHtml = totalCost > 0
      ? `
        <div class="pi-enh-grid-col-left">
          总计费用 <span style="font-size: 10px; color: var(--accent, #60a5fa);">${costInfo.isEstimate ? `(${costInfo.modelCategory ? `${costInfo.modelCategory}参考价` : "参考价"})` : "(记录值)"}</span>
        </div>
        <div class="pi-enh-grid-col-right" style="color: #7dd3fc; font-weight: 600;">
          ${sym}${totalCost.toFixed(4)}
        </div>
        <div class="pi-enh-grid-col-right" style="color: var(--text-dim, #71717a);">
          ${sym}${lastCost.toFixed(4)} (${costRatio}%)
        </div>
        <div class="pi-enh-grid-divider"></div>`
      : "";

    const subagent = turnUsage.subagent;
    const hasSubagent = subagent && subagent.callCount > 0 && subagent.totalTokens > 0;
    const allTurnTokens = (turnUsage.totalTokens || 0) + (hasSubagent ? subagent.totalTokens : 0);
    const subagentTokenPct = hasSubagent && allTurnTokens > 0
      ? ((subagent.totalTokens / allTurnTokens) * 100).toFixed(1)
      : "0.0";

    const savings = hasSubagent
      ? (subagent.savings || computeSubagentSavings(subagent.items || [subagent], turnUsage.model || costInfo.modelName, (typeof totalCost === "number" && totalCost > 0) ? totalCost : (turnUsage.cost || 0)))
      : null;
    const subagentSavingsBoxHtml = (hasSubagent && savings)
      ? renderSubagentSavingsHtml(savings)
      : "";

    const subagentRowHtml = hasSubagent
      ? `
        <div class="pi-enh-grid-divider" style="background: rgba(56, 189, 248, 0.22); margin: 6px 0;"></div>
        <div class="pi-enh-grid-col-left" style="color: #38bdf8; font-weight: 600; display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 4px; white-space: normal; line-height: 1.35;" title="${(subagent.agents || []).join(', ')}">
          <span style="white-space: nowrap;">子 Agent 消耗</span>
          <span style="font-size: 9.5px; color: var(--text-dim, #a1a1aa); font-weight: 400; white-space: nowrap;">(${subagent.callCount}次)</span>
        </div>
        <div class="pi-enh-grid-col-right" style="color: #38bdf8; font-weight: 600;">
          ${savings?.canEstimate === false ? "—" : `${sym}${(savings?.actualCost ?? subagent.actualCost).toFixed(4)}`}
        </div>
        <div class="pi-enh-grid-col-right" style="color: #38bdf8; font-weight: 500;">
          ${subagent.totalTokens.toLocaleString()} <span style="font-size: 10px; color: #7dd3fc;">(${subagentTokenPct}%)</span>
        </div>`
      : "";

    const deepseekRowHtml = costInfo.deepseekTotalCost > 0
      ? `
        <div class="pi-enh-grid-divider"></div>
        <div class="pi-enh-grid-col-left" style="color: #fbbf24; font-weight: 500; display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 4px; white-space: normal; line-height: 1.35;">
          <span style="white-space: nowrap;">折算 DeepSeek-V4.1 Flash</span>
          <span style="font-size: 10px; color: var(--text-dim, #71717a); font-weight: 400; white-space: nowrap;">(低峰${costInfo.hasSubagent ? "·合并" : ""})</span>
        </div>
        <div class="pi-enh-grid-col-right" style="color: #fbbf24; font-weight: 600;">
          ${sym}${costInfo.deepseekTotalCost.toFixed(4)} <span style="font-size: 11px; color: #fde68a; font-weight: 600; margin-left: 2px;" title="${costInfo.hasSubagent ? `主模型与子 Agent 合并总支出 (${sym}${costInfo.effectiveTotalCost.toFixed(4)}) 是 DeepSeek 最便宜低峰档的 ` : "当前模型原价是 DeepSeek 最便宜低峰档的 "}${costInfo.multiplier} 倍">(${costInfo.multiplier}x)</span>
        </div>
        <div class="pi-enh-grid-col-right" style="color: var(--text-dim, #71717a);">
          ${sym}${costInfo.deepseekLastCost.toFixed(4)}
        </div>`
      : "";

    const noteHtml = `
      <div style="font-size: 10px; color: var(--text-dim, #71717a); border-top: 1px solid rgba(255,255,255,0.08); margin-top: 8px; padding-top: 5px; line-height: 1.45;">
        <div>💡 费用按 ${costInfo.modelDisplayName} ${costInfo.isEstimate ? "参考价" : "记录值"}折算${costInfo.hasSubagent ? " · DeepSeek 折算已合并主模型与子 Agent 全部 Token" : ""}</div>
        <div style="margin-top: 2px; color: var(--text-dim, #888892); white-space: normal;">DeepSeek-V4.1 Flash 官网最新低谷单价：输入 $0.15/M · 输出 $0.60/M · 缓存命中 $0.003/M</div>
      </div>
    `;

    tt.innerHTML = `
      <div class="pi-enh-tt-title" style="margin-bottom: 9px; display: flex; align-items: center; justify-content: space-between; gap: 8px;">
        <div style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 600; font-size: 13px; display: flex; align-items: center; gap: 6px; min-width: 0;">
          <span style="flex-shrink: 0; display: inline-flex; align-items: center; gap: 5px;">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink: 0; opacity: 0.85;">
              <line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line>
            </svg>
            <span>回合消耗明细</span>
          </span>
          <span style="font-size: 11px; font-weight: 500; color: #93c5fd; background: rgba(59, 130, 246, 0.15); padding: 1px 6px; border-radius: 4px; border: 1px solid rgba(59, 130, 246, 0.3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${costInfo.modelDisplayName}">${costInfo.modelDisplayName}</span>
          <span style="font-size: 11px; color: var(--text-dim, #71717a); font-weight: 400; flex-shrink: 0;">(${turnUsage.stepCount}轮)</span>
        </div>
        ${costBadgeHeader}
      </div>

      ${subagentSavingsBoxHtml}

      <div class="pi-enh-usage-detail-scroll">
        <div class="pi-enh-usage-grid">
          <div class="pi-enh-grid-header pi-enh-grid-col-left">统计维度</div>
          <div class="pi-enh-grid-header pi-enh-grid-col-right">回合总计 (真实)</div>
          <div class="pi-enh-grid-header pi-enh-grid-col-right">最终单步 (原生)</div>

          ${costRowHtml}

          <div class="pi-enh-grid-col-left">输入 Tokens</div>
          <div class="pi-enh-grid-col-right" style="font-weight: 500; color: #f4f4f5;">
            ${(turnUsage.input || 0).toLocaleString()}
          </div>
          <div class="pi-enh-grid-col-right" style="color: var(--text-dim, #71717a);">
            ${(lastStepUsage?.input || 0).toLocaleString()}
          </div>

          <div class="pi-enh-grid-col-left">输出 Tokens</div>
          <div class="pi-enh-grid-col-right" style="font-weight: 500; color: #f4f4f5;">
            ${(turnUsage.output || 0).toLocaleString()}
          </div>
          <div class="pi-enh-grid-col-right" style="color: var(--text-dim, #71717a);">
            ${(lastStepUsage?.output || 0).toLocaleString()}
          </div>

          <div class="pi-enh-grid-col-left">缓存读取 (Cache R)</div>
          <div class="pi-enh-grid-col-right" style="font-weight: 500; color: #f4f4f5;">
            ${(turnUsage.cacheRead || 0).toLocaleString()}
          </div>
          <div class="pi-enh-grid-col-right" style="color: var(--text-dim, #71717a);">
            ${(lastStepUsage?.cacheRead || 0).toLocaleString()}
          </div>

          ${turnUsage.cacheWrite > 0 ? `
          <div class="pi-enh-grid-col-left">缓存写入 (Cache W)</div>
          <div class="pi-enh-grid-col-right" style="font-weight: 500; color: #f4f4f5;">
            ${(turnUsage.cacheWrite || 0).toLocaleString()}
          </div>
          <div class="pi-enh-grid-col-right" style="color: var(--text-dim, #71717a);">
            ${(lastStepUsage?.cacheWrite || 0).toLocaleString()}
          </div>` : ""}

          <div class="pi-enh-grid-divider"></div>

          <div class="pi-enh-grid-col-left" style="color: #60a5fa;">缓存命中率</div>
          <div class="pi-enh-grid-col-right" style="color: #60a5fa; font-weight: 600;">
            ${cacheHitRate}%
          </div>
          <div class="pi-enh-grid-col-right" style="color: var(--text-dim, #71717a);">-</div>

          ${subagentRowHtml}

          ${deepseekRowHtml}
        </div>

        ${noteHtml}
      </div>
    `;

    tt.style.display = "flex";
    tt.style.visibility = "visible";
    tt.style.boxSizing = "border-box";
    const ttWidth = Math.min(window.innerWidth - 24, 480);
    tt.style.width = `${ttWidth}px`;
    tt.style.maxWidth = `${ttWidth}px`;
    activeTooltipType = "usage";
    updateActiveTooltipPosition();
  }

  // 电脑端与手机端统一采用主动点击展开/收起机制（彻底禁用 hover 悬停，彻底消除误触）：
  // 1. 点击耗时或消耗徽章：若已打开则收起；若未打开则展开并保持，同时互斥关闭另一浮层。
  // 2. 点击浮层内部：保持显示，方便用户细看、滚动或选中文本。
  // 3. 点击外部区域：平滑收起所有浮层。
  addManagedListener(document, "click", (e) => {
    const el = e.target && typeof e.target.closest === "function"
      ? e.target
      : (e.target && e.target.parentElement && typeof e.target.parentElement.closest === "function" ? e.target.parentElement : null);
    const badge = el ? el.closest('div[title*="任务执行总耗时"], div[title*="任务执行耗时"], .pi-enh-duration-badge') : null;
    const usageBadge = el ? el.closest(".pi-enh-usage-badge") : null;
    const insideTooltip = el ? el.closest(".pi-enh-tooltip") : null;

    if (badge) {
      const isCurrent = activeTooltipType === "duration" && durationTooltip && durationTooltip.style.display !== "none" && durationTooltip.__currentBadge === badge;
      if (isCurrent) {
        hideDurationTooltip();
      } else {
        hideUsageTooltip();
        showDurationTooltip(badge);
      }
      return;
    }

    if (usageBadge) {
      const isCurrent = activeTooltipType === "usage" && usageTooltip && usageTooltip.style.display !== "none" && usageTooltip.__currentBadge === usageBadge;
      if (isCurrent) {
        hideUsageTooltip();
      } else {
        hideDurationTooltip();
        showUsageTooltip(usageBadge);
      }
      return;
    }

    // 点击弹窗内部：保持打开，不执行关闭
    if (insideTooltip) {
      return;
    }

    // 点击外部其他区域：关闭所有打开的浮层
    if (activeTooltipType || (durationTooltip && durationTooltip.style.display !== "none") || (usageTooltip && usageTooltip.style.display !== "none")) {
      hideAllTooltips();
    }
  });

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
      if (metricsHost) {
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

