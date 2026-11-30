  // ==========================================
  // 3. Task Total Duration & Turn Usage Tooltips (点击展开耗时拆解与消耗明细气泡)
  // ==========================================
  durationTooltip = null; usageTooltip = null;
  let activeTooltipType = null;
  function hideUsageTooltip() { activeTooltipType = activeTooltipType === "usage" ? null : activeTooltipType; }
  function hideAllTooltips() { activeTooltipType = null; }
  function escapeHtml(s) { return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
  function formatSec(sec) { if (sec < 60) return `${Number(sec).toFixed(1)}s`; if (sec < 3600) return `${Math.floor(sec / 60)}分${Math.round(sec % 60)}秒`; const hr = Math.floor(sec / 3600), min = Math.floor((sec % 3600) / 60), rem = Math.round(sec % 60); return rem > 0 ? `${hr}小时${min}分${rem}秒` : `${hr}小时${min}分`; }
  const knownTurnMetrics = new Map();
  const MAX_KNOWN_TURN_METRICS = 200;
  function setKnownTurnMetric(entryId, metrics) { if (!entryId) return; if (knownTurnMetrics.size >= MAX_KNOWN_TURN_METRICS) { const k = knownTurnMetrics.keys().next().value; if (k) knownTurnMetrics.delete(k); } knownTurnMetrics.set(entryId, metrics); }
  window.__PI_ENH_KNOWN_TURN_METRICS__ = knownTurnMetrics; window.__PI_ENH_FORMAT_SEC__ = formatSec;
  // Active session turn start tracking: sessionId -> { startTime: number, startEntryId: string | null, authoritative: boolean }
  const activeSessionTurns = new Map();
  function recordActiveTurnStart(sessionId, startTime, entryId = null, authoritative = false) {
    if (!sessionId || !startTime || startTime <= 0) return;
    const existing = activeSessionTurns.get(sessionId);
    // Ordinary composer/steering submissions only provide a provisional hint.
    // Once a turn has a start, never move it forward until a new agent_start
    // explicitly establishes an independent turn (or metrics calibrate it).
    if (existing && !authoritative) {
      return;
    }
    const validStartTime = Math.min(startTime, Date.now());
    activeSessionTurns.set(sessionId, {
      startTime: validStartTime,
      startEntryId: entryId || existing?.startEntryId || null,
      authoritative: Boolean(authoritative),
    });
  }
  function getActiveTurnStartTime(sessionId) {
    if (!sessionId) return null;
    const tracked = activeSessionTurns.get(sessionId);
    if (tracked && tracked.startTime > 0) {
      return tracked.startTime;
    }
    return null;
  }
  function clearActiveTurn(sessionId) {
    if (!sessionId) return;
    activeSessionTurns.delete(sessionId);
  }
  window.__PI_ENH_ACTIVE_TURNS__ = activeSessionTurns;
  window.__PI_ENH_RECORD_ACTIVE_TURN_START__ = recordActiveTurnStart;
  window.__PI_ENH_GET_ACTIVE_TURN_START__ = getActiveTurnStartTime;
  window.__PI_ENH_CLEAR_ACTIVE_TURN__ = clearActiveTurn;

  // Per-assistant-step throughput. This intentionally uses provider-reported
  // `usage.output`, not rendered thinking text: Gemini may stream encrypted or
  // empty thinking blocks, which made Pi Web's native CJK estimate stay at 0.
  const knownStepSpeeds = new Map();
  const liveStepSpeeds = new Map();
  const MAX_KNOWN_STEP_SPEEDS = 500;
  const MAX_LIVE_STEP_SPEEDS = 50;

  function scheduleModelSpeedSync() {
    addManagedTimeout(() => {
      if (!isDisposed) syncAllModelSpeedBadges();
    }, 0);
  }

  function handleModelSpeedStreamEvent(sessionId, eventData) {
    if (!sessionId || !eventData || typeof eventData !== "object") return;
    const type = eventData.type;
    const now = Date.now();

    if (type === "agent_start") {
      liveStepSpeeds.delete(sessionId);
      // SSE agent_start is the only explicit boundary for a new independent
      // turn. Invalidate both the per-session authoritative cache and the
      // current-page fallback so the stopwatch cannot inherit an old turn.
      clearActiveTurn(sessionId);
      if (sessionId === getCurrentSessionId()) {
        activeTurnStartTime = null;
        activeTurnEntryId = null;
        recordActiveTurnStart(sessionId, now, null, false);
        // The provisional `now` start is replaced by the new user timestamp
        // when session metrics arrive; start calibration immediately.
        scheduleCurrentSessionMetrics(0);
      }
      scheduleModelSpeedSync();
      return;
    }

    if (type === "message_start" && eventData.message?.role === "assistant") {
      const reportedStart = Number(eventData.message.timestamp) || 0;
      const startedAt = reportedStart > 0 && reportedStart <= now && now - reportedStart < 10 * 60 * 1000
        ? reportedStart
        : now;
      liveStepSpeeds.set(sessionId, {
        startedAt,
        output: 0,
        durationSec: 0,
        tps: 0,
        live: true,
        exact: false,
      });
      scheduleModelSpeedSync();
      return;
    }

    if (type !== "message_update" && type !== "message_end") return;
    const message = eventData.message;
    if (type === "message_end" && message?.role !== "assistant") return;
    const output = Number(type === "message_update" ? eventData.usage?.output : message?.usage?.output) || 0;
    if (output <= 0) return;

    let state = liveStepSpeeds.get(sessionId);
    if (!state || output < state.output) {
      const reportedStart = Number(message?.timestamp) || 0;
      state = {
        startedAt: reportedStart > 0 && reportedStart <= now ? reportedStart : now,
        output: 0,
        durationSec: 0,
        tps: 0,
        live: true,
        exact: false,
      };
    }
    const durationSec = Math.max(0.1, (now - state.startedAt) / 1000);
    state.output = output;
    state.durationSec = durationSec;
    state.tps = output / durationSec;
    state.live = type === "message_update";
    state.exact = false;
    liveStepSpeeds.set(sessionId, state);

    if (liveStepSpeeds.size > MAX_LIVE_STEP_SPEEDS) {
      for (const cachedSessionId of liveStepSpeeds.keys()) {
        if (cachedSessionId === sessionId) continue;
        liveStepSpeeds.delete(cachedSessionId);
        break;
      }
    }
    scheduleModelSpeedSync();
  }

  window.__PI_ENH_LIVE_STEP_SPEEDS__ = liveStepSpeeds;
  window.__PI_ENH_HANDLE_MODEL_SPEED_STREAM_EVENT__ = handleModelSpeedStreamEvent;
  function setKnownStepSpeed(entryId, metrics) {
    if (!entryId || !metrics || !Number.isFinite(metrics.output) || !Number.isFinite(metrics.durationSec) || !(metrics.output > 0) || !(metrics.durationSec > 0)) return;
    const existing = knownStepSpeeds.get(entryId);
    if (existing && existing.exact && !metrics.exact) return;
    if (knownStepSpeeds.size >= MAX_KNOWN_STEP_SPEEDS && !knownStepSpeeds.has(entryId)) { const k = knownStepSpeeds.keys().next().value; if (k) knownStepSpeeds.delete(k); }
    knownStepSpeeds.set(entryId, { output: metrics.output, durationSec: metrics.durationSec, tps: metrics.output / metrics.durationSec, exact: Boolean(metrics.exact) });
  }
  window.__PI_ENH_KNOWN_STEP_SPEEDS__ = knownStepSpeeds;
  function modelSpeedColor(tps) { return tps >= 50 ? "#0369a1" : tps >= 30 ? "#3f6212" : tps >= 15 ? "#92400e" : "#be123c"; }
  function upsertModelSpeedBadge(msg, metrics) {
    if (!msg || typeof msg.querySelectorAll !== "function") return;
    const hosts = msg.querySelectorAll('[data-pi-model-speed-host]');
    if (!hosts || hosts.length === 0) return;
    for (let h = 0; h < hosts.length; h++) {
      const host = hosts[h];
      if (host.getAttribute("data-pi-native-model-speed-host") === "true") continue;
      const badges = host.querySelectorAll(".pi-enh-model-speed");
      let badge = badges[0] || null;
      for (let i = 1; i < badges.length; i++) {
        badges[i].remove();
      }
      if (!metrics || !(metrics.tps > 0)) {
        if (badge) badge.remove();
        continue;
      }
      const tps = Math.max(0, metrics.tps);
      const text = `${tps.toFixed(1)} t/s`;
      const isLive = Boolean(metrics.live);
      const title = isLive
        ? `运行中实时平均速度：${tps.toFixed(1)} t/s（当前供应商输出 Tokens ÷ 本次模型请求已用时间）`
        : `已完成单步端到端平均速度：${tps.toFixed(1)} t/s（供应商输出 Tokens ÷ 请求总耗时）`;
      const bg = modelSpeedColor(tps);
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "pi-enh-model-speed";
        badge.style.padding = "1px 6px";
        badge.style.borderRadius = "4px";
        badge.style.color = "#fff";
        badge.style.fontSize = "11px";
        badge.style.fontWeight = "400";
        badge.style.display = "inline-flex";
        badge.style.alignItems = "center";
        badge.style.cursor = "default";
        host.appendChild(badge);
      }
      if (badge.textContent !== text) badge.textContent = text;
      if (badge.style.background !== bg) badge.style.background = bg;
      if (badge.getAttribute("title") !== title) badge.setAttribute("title", title);
      badge.setAttribute("data-live", isLive ? "true" : "false");
      badge.setAttribute("data-output-tokens", String(Math.round(metrics.output || 0)));
    }
  }

  function getMessageEntryId(el) { if (!el || typeof el.getAttribute !== "function") return null; return el.getAttribute("data-entry-id") || el.closest?.("[data-entry-id]")?.getAttribute("data-entry-id") || el.querySelector?.("[data-entry-id]")?.getAttribute("data-entry-id") || null; }
  function syncAllModelSpeedBadges() {
    if (!isPluginEnabled("model-generation-speed")) { for (const b of document.querySelectorAll(".pi-enh-model-speed:not([data-pi-native-model-speed])")) b.remove(); return; }
    const assistantMsgs = document.querySelectorAll('div[data-message-role="assistant"]');
    const currentSessionId = typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null;
    const streamed = currentSessionId ? (liveStepSpeeds.get(currentSessionId) || null) : null;
    for (let index = 0; index < assistantMsgs.length; index++) { const msg = assistantMsgs[index], entryId = getMessageEntryId(msg) || `msg-${index}`, recorded = knownStepSpeeds.get(entryId) || null; upsertModelSpeedBadge(msg, index === assistantMsgs.length - 1 && streamed?.tps > 0 && (streamed.live || !recorded) ? streamed : recorded); }
  }
  function findUserMessages() { return document.querySelectorAll ? Array.from(document.querySelectorAll('[data-message-role="user"]')) : []; }
  const MESSAGE_METRICS_HOST_SELECTOR = '[data-pi-enh-message-metrics-host="true"]';
  function findMessageMetricsHost(msg) { return msg && typeof msg.querySelector === "function" ? msg.querySelector(MESSAGE_METRICS_HOST_SELECTOR) : null; }
  function insertDurationBadge(msg, totalSec, queueSec = 0, toolCounts = {}, uTime = 0, aTime = 0, activeSec = null, pausedSec = 0, steerCount = 0, interruptCount = 0) {
    if (!msg || totalSec <= 0) return;
    const host = findMessageMetricsHost(msg);
    if (!host) return;
    if (host.hasAttribute("data-pi-native-duration-owner")) return;
    const liveTimer = host.querySelector(".pi-enh-live-timer");
    if (liveTimer) liveTimer.remove();
    let badge = host.querySelector(".pi-enh-duration-badge");
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "pi-enh-duration-badge";
      badge.setAttribute("title", "任务执行总耗时");
      badge.style.fontSize = "11px";
      badge.style.color = "#38bdf8";
      badge.style.fontWeight = "500";
      badge.style.display = "inline-flex";
      badge.style.alignItems = "center";
      badge.style.gap = "3px";
      badge.style.whiteSpace = "nowrap";
      badge.style.flexShrink = "0";
      badge.style.cursor = "pointer";
      host.appendChild(badge);
    }
    const badgeMarginTop = host.getAttribute("data-pi-enh-message-compact") === "true" ? "4px" : "0px";
    if (badge.style.marginTop !== badgeMarginTop) badge.style.marginTop = badgeMarginTop;
    const realActiveSec = activeSec !== null ? activeSec : Math.max(1, totalSec - pausedSec);
    badge.setAttribute("data-total-sec", String(totalSec));
    badge.setAttribute("data-active-sec", String(realActiveSec));
    badge.setAttribute("data-paused-sec", String(pausedSec));
    badge.setAttribute("data-steer-count", String(steerCount));
    badge.setAttribute("data-interrupt-count", String(interruptCount));
    badge.setAttribute("data-queue-sec", String(queueSec));
    badge.setAttribute("data-tools", JSON.stringify(toolCounts || {}));
    if (uTime) badge.setAttribute("data-u-time", String(uTime));
    if (aTime) badge.setAttribute("data-a-time", String(aTime));
    let badgeText = `⏱️ ${formatSec(totalSec)}`;
    if (pausedSec > 3) {
      badgeText = `⏱️ ${formatSec(realActiveSec)} (含中断${formatSec(pausedSec)})`;
    }
    if (badge.textContent !== badgeText) badge.textContent = badgeText;
  }

  function parseSessionData(data, explicitSessionId = null) {
    if (!data?.context || !Array.isArray(data.context.messages)) return;
    const messages = data.context.messages, entryIds = Array.isArray(data.context.entryIds) ? data.context.entryIds : [];
    const parseTime = (t) => (typeof t === "number" ? (isFinite(t) ? t : 0) : (!t ? 0 : (isNaN(Date.parse(t)) || !isFinite(Date.parse(t)) ? 0 : Date.parse(t))));
    const extractCompletedAt = (msg) => (!msg || typeof msg.completedAt === "undefined" ? 0 : Math.max(0, parseTime(msg.completedAt)));
    let entryCompletionTimes = null;
    const getTreeEntryCompletionTime = (targetId) => {
      if (!targetId) return 0;
      if (entryCompletionTimes === null) {
        entryCompletionTimes = new Map();
        if (data.tree) {
          const visited = new Set(), stack = [data.tree];
          while (stack.length > 0) {
            const cur = stack.pop();
            if (!cur || typeof cur !== "object" || visited.has(cur)) continue; visited.add(cur);
            if (Array.isArray(cur)) { for (const item of cur) if (item && typeof item === "object") stack.push(item); continue; }
            const outerTime = parseTime(cur.timestamp), isCurrentMsg = !cur.type || cur.type === "message";
            if (cur.id && isCurrentMsg && outerTime > 0) entryCompletionTimes.set(cur.id, outerTime);
            if (cur.entry && typeof cur.entry === "object") { const entry = cur.entry, eid = entry.id || cur.id, etime = parseTime(entry.timestamp) || outerTime; if (eid && (entry.type ? entry.type === "message" : isCurrentMsg) && etime > 0) entryCompletionTimes.set(eid, etime); }
            if (Array.isArray(cur.children)) for (const c of cur.children) if (c && typeof c === "object") stack.push(c); else if (cur.children && typeof cur.children === "object") stack.push(cur.children);
          }
        }
      }
      return entryCompletionTimes.get(targetId) || 0;
    };
    const extractText = (c) => (typeof c === "string" ? c : (Array.isArray(c) ? c.map((x) => x.text || "").join(" ").trim() : ""));
    const isResumeInstruction = (t) => Boolean(t && (/^(继续|接着做|接着写|接着干|请继续|继续吧|接着完成|继续上面的任务|继续上面|好|继续推进|continue|go on|resume)$/i.test(t.trim()) || (/^继续|^接着/i.test(t.trim()) && t.trim().length <= 25)));
    const isAssistantTerminalMessage = (msg) => Boolean(msg && ((msg.stopReason && msg.stopReason !== "toolUse") || (Array.isArray(msg.content) && ((!msg.content.some((b) => b && b.type === "toolCall" && !["select_quick_action", "ask_user"].includes(b.toolName || b.name || "")) && msg.content.length > 0) || msg.content.some((b) => b && b.type === "toolCall" && ["select_quick_action", "ask_user"].includes(b.toolName || b.name || ""))))));
    const emptyTurnUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0, stepCount: 0, toolStepCount: 0, model: null, subagent: { callCount: 0, agents: [], items: [], input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, actualCost: 0, hypotheticalMainCost: 0, savedCost: 0, savedRatio: "0.0", savings: null } });
    let initialUMsg = null, firstAMsg = null, lastAMsg = null, lastAEntryId = null, lastAbortedAMsg = null, latestAMsgInTurn = null, latestAEntryIdInTurn = null;
    let steerCount = 0, interruptCount = 0, accumulatedPausedMs = 0, toolCounts = {}, toolEntryIds = [], turnUsage = emptyTurnUsage(), lastStepUsage = null, hasTerminalStop = false;
    const finalizeTurn = (hasNextUser = false) => {
      let targetAMsg = lastAMsg, targetAEntryId = lastAEntryId;
      if (!targetAMsg && hasNextUser && latestAMsgInTurn && !lastAbortedAMsg) { targetAMsg = latestAMsgInTurn; targetAEntryId = latestAEntryIdInTurn; }
      if (turnUsage.stepCount === 0 && !targetAMsg) return;
      const targetModel = turnUsage.model || targetAMsg?.model || null;
      if (initialUMsg && targetAMsg && targetAEntryId) {
        const uTime = parseTime(initialUMsg.timestamp), aStartTime = parseTime(targetAMsg.timestamp), aCompletedAt = extractCompletedAt(targetAMsg);
        const hasCompletedAt = aCompletedAt > 0 && isFinite(aCompletedAt) && aCompletedAt >= aStartTime;
        const aTime = hasCompletedAt ? aCompletedAt : aStartTime, fTime = (firstAMsg && parseTime(firstAMsg.timestamp)) || aStartTime;
        if (uTime && aTime && aTime >= uTime) {
          const totalSec = Math.max(1, Math.round((aTime - uTime) / 1000)), pausedSec = Math.max(0, Math.round(accumulatedPausedMs / 1000));
          setKnownTurnMetric(targetAEntryId, { totalSec, activeSec: Math.max(1, totalSec - pausedSec), pausedSec, queueSec: Math.max(0, Math.round((fTime - uTime) / 1000)), steerCount, interruptCount, toolCounts: { ...toolCounts }, toolEntryIds: [...toolEntryIds], uTime, aTime, durationSource: hasCompletedAt ? "completedAt" : "timestamp", turnUsage: { ...turnUsage, model: targetModel }, lastStepUsage: (targetAMsg.usage || lastStepUsage) ? { ...(targetAMsg.usage || lastStepUsage), model: targetAMsg?.model || targetModel } : null });
        }
      } else if (!initialUMsg && targetAMsg && targetAEntryId && turnUsage.stepCount > 0) {
        const fTime = (firstAMsg && parseTime(firstAMsg.timestamp)) || 0, aStartTime = parseTime(targetAMsg.timestamp), aCompletedAt = extractCompletedAt(targetAMsg);
        const hasCompletedAt = aCompletedAt > 0 && isFinite(aCompletedAt) && aCompletedAt >= aStartTime, aTime = hasCompletedAt ? aCompletedAt : aStartTime;
        const totalSec = (fTime > 0 && aTime >= fTime) ? Math.max(1, Math.round((aTime - fTime) / 1000)) : 1;
        setKnownTurnMetric(targetAEntryId, { totalSec, activeSec: totalSec, pausedSec: 0, queueSec: 0, steerCount, interruptCount, toolCounts: { ...toolCounts }, toolEntryIds: [...toolEntryIds], uTime: fTime || aTime, aTime, durationSource: hasCompletedAt ? "completedAt" : "timestamp", turnUsage: { ...turnUsage, model: targetModel }, lastStepUsage: (targetAMsg.usage || lastStepUsage) ? { ...(targetAMsg.usage || lastStepUsage), model: targetAMsg?.model || targetModel } : null, isTruncatedTurn: true });
      }
    };
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i], entryId = entryIds[i] || msg.id || null;
      if (msg.role === "user") {
        const userText = extractText(msg.content), msgTime = parseTime(msg.timestamp), lastATime = latestAMsgInTurn ? parseTime(latestAMsgInTurn.timestamp) : 0;
        const hasLongElapsed = lastATime > 0 && msgTime > lastATime && (msgTime - lastATime > 45000);
        if (initialUMsg && !hasTerminalStop && !lastAbortedAMsg && !hasLongElapsed) steerCount += 1;
        else if (initialUMsg && lastAbortedAMsg && (isResumeInstruction(userText) || !hasTerminalStop)) {
          interruptCount += 1;
          const abortStart = parseTime(lastAbortedAMsg.timestamp), abortDone = extractCompletedAt(lastAbortedAMsg), abortTime = (abortDone > 0 && isFinite(abortDone) && abortDone >= abortStart) ? abortDone : abortStart;
          if (msgTime > abortTime && abortTime > 0) accumulatedPausedMs += (msgTime - abortTime); lastAbortedAMsg = null; hasTerminalStop = false;
        } else { finalizeTurn(true); initialUMsg = msg; firstAMsg = null; lastAMsg = null; lastAEntryId = null; latestAMsgInTurn = null; latestAEntryIdInTurn = null; lastAbortedAMsg = null; hasTerminalStop = false; steerCount = 0; interruptCount = 0; accumulatedPausedMs = 0; toolCounts = {}; toolEntryIds = []; turnUsage = emptyTurnUsage(); lastStepUsage = null; }
      } else if (msg.role === "assistant") {
        if (!firstAMsg) firstAMsg = msg; latestAMsgInTurn = msg; if (entryId) latestAEntryIdInTurn = entryId;
        const msgModel = msg.model || (msg.message && msg.message.model) || null;
        if (msgModel && !turnUsage.model) turnUsage.model = msgModel;
        if (window.__PI_ENH_NATIVE_HISTORY_SPEED__ !== 1) {
          const aStart = parseTime(msg.timestamp), stepDone = extractCompletedAt(msg);
          let aDone = (stepDone > 0 && isFinite(stepDone) && stepDone >= aStart) ? stepDone : 0;
          if (!aDone && entryId && msg.usage && (msg.usage.output || 0) > 0 && aStart > 0) { const fb = getTreeEntryCompletionTime(entryId); if (fb > 0 && isFinite(fb) && fb >= aStart) aDone = fb; }
          if (entryId && msg.usage && (msg.usage.output || 0) > 0 && aStart > 0 && aDone - aStart >= 100) setKnownStepSpeed(entryId, { output: msg.usage.output, durationSec: (aDone - aStart) / 1000, exact: true });
        }
        turnUsage.stepCount++; let hasTool = false, isTerminalAction = false;
        if (Array.isArray(msg.content)) { for (const b of msg.content) { if (b.type === "toolCall") { hasTool = true; const name = b.toolName || b.name || "tool"; toolCounts[name] = (toolCounts[name] || 0) + 1; if (name === "select_quick_action" || name === "ask_user") isTerminalAction = true; } } }
        if (hasTool && !isTerminalAction) { turnUsage.toolStepCount++; if (entryId) toolEntryIds.push(entryId); }
        if (msg.usage) {
          turnUsage.input += msg.usage.input || 0; turnUsage.output += msg.usage.output || 0; turnUsage.cacheRead += msg.usage.cacheRead || 0; turnUsage.cacheWrite += msg.usage.cacheWrite || 0;
          turnUsage.totalTokens += msg.usage.totalTokens || ((msg.usage.input || 0) + (msg.usage.output || 0) + (msg.usage.cacheRead || 0) + (msg.usage.cacheWrite || 0));
          if (msg.usage.cost && typeof msg.usage.cost.total === "number") turnUsage.cost += msg.usage.cost.total;
        }
        if (msg.stopReason === "aborted" || msg.stopReason === "error") lastAbortedAMsg = msg;
        else if (isAssistantTerminalMessage(msg)) { lastAMsg = msg; lastStepUsage = msg.usage || null; if (entryId) lastAEntryId = entryId; hasTerminalStop = true; lastAbortedAMsg = null; }
      } else if (msg.role === "toolResult" && (msg.toolName === "subagent" || msg.name === "subagent")) {
        const details = msg.details || (msg.message && msg.message.details);
        if (details && Array.isArray(details.results)) {
          for (const r of details.results) {
            if (!r || !r.usage) continue; turnUsage.subagent.callCount++;
            const label = String(r.agent || "subagent");
            if (!turnUsage.subagent.agents.includes(label)) turnUsage.subagent.agents.push(label); turnUsage.subagent.input += r.usage.input || 0; turnUsage.subagent.output += r.usage.output || 0;
            turnUsage.subagent.cacheRead += r.usage.cacheRead || 0; turnUsage.subagent.cacheWrite += r.usage.cacheWrite || 0; turnUsage.subagent.totalTokens += (r.usage.input || 0) + (r.usage.output || 0) + (r.usage.cacheRead || 0) + (r.usage.cacheWrite || 0);
          }
        }
      }
    }
    finalizeTurn(false);
    const activeSessionId = explicitSessionId || getCurrentSessionId();
    if (activeSessionId) { if (initialUMsg && !hasTerminalStop) { const uTime = parseTime(initialUMsg.timestamp); if (uTime > 0) recordActiveTurnStart(activeSessionId, uTime, initialUMsg.id || null, true); } else if (hasTerminalStop && typeof isChatSessionRunning === "function" && !isChatSessionRunning()) clearActiveTurn(activeSessionId); }
    syncAllDurationBadges(); syncAllUsageBadges(); syncAllModelSpeedBadges(); syncAllTaskToolAutoCollapse();
  }
  function syncToolCardLayoutStability() { document.documentElement?.classList.toggle("pi-enh-tool-card-layout-stability-active", isPluginEnabled("tool-card-layout-stability")); }
  function syncTaskToolCollapseActiveState() { const root = document.documentElement; if (!root) return; root.classList.toggle("pi-enh-tool-collapse-active", isPluginEnabled("task-tool-auto-collapse")); root.classList.toggle("pi-enh-chat-running", Boolean(typeof isChatSessionRunning === "function" && isChatSessionRunning())); }
  function syncAllTaskToolAutoCollapse() { syncTaskToolCollapseActiveState(); }
  function hasPendingToolCollapse() { return false; }
  window.__PI_ENH_HAS_PENDING_TOOL_COLLAPSE__ = hasPendingToolCollapse; window.__PI_ENH_FORCE_TOOL_COLLAPSE__ = syncAllTaskToolAutoCollapse;
  function removeOrphanProcessBars() { for (const bar of document.querySelectorAll(".pi-enh-orphan-process-bar")) bar.remove(); }
  function syncSubagentDispatchCards() {}
  function syncNativeMessageFont() {}
  function syncScrollbarPlugin() {}
  function syncSessionVirtualScroll() {}
  function syncWorkspacePickerHover() {}
  let historyAcceptedPage = null;
  async function deduplicateHistoryPage(url, response) {
    if (!isPluginEnabled("history-scroll-stability")) return response;
    try {
      const data = await response.clone().json(), context = data?.context;
      if (!Array.isArray(context?.messages) || !Array.isArray(context.entryIds) || context.messages.length !== context.entryIds.length) return response;
      const params = new URLSearchParams(url.split("?")[1] || ""), scope = `${getCurrentSessionId()}:${params.get("leafId") || ""}`;
      if (historyAcceptedPage?.scope !== scope) {
        const loaded = window.__PI_ENH_GET_HISTORY_STATE__?.();
        const ids = loaded?.sessionId === getCurrentSessionId() && Array.isArray(loaded.entryIds) ? loaded.entryIds : Array.from(getChatScrollContainer()?.querySelectorAll("[data-entry-id]") || []).map((n) => n.getAttribute("data-entry-id"));
        historyAcceptedPage = { scope, ids: new Set(ids), cursor: null, hasMore: true };
      }
      const state = historyAcceptedPage, keep = []; context.entryIds.forEach((id, index) => { if (!state.ids.has(id)) { state.ids.add(id); keep.push(index); } });
      if (keep.length || !state.cursor) { state.cursor = context.oldestEntryId; state.hasMore = context.hasMore; } else if (context.hasMore === false) state.hasMore = false;
      if (keep.length === context.entryIds.length) return response;
      if (keep.length === 0 && context.hasMore) { state.cursor = context.oldestEntryId; return response; }
      return createCachedResponse({ ...data, context: { ...context, messages: keep.map((i) => context.messages[i]), entryIds: keep.map((i) => context.entryIds[i]), oldestEntryId: state.cursor, hasMore: state.hasMore } }, response.headers, "HISTORY-DEDUP");
    } catch (e) { return response; }
  }
  function clampMinimapTurnSetting(v, fb) { const n = Number(v); return Number.isFinite(n) && n >= 1 ? Math.min(1000, Math.round(n)) : fb; }
  function getMinimapHistorySettings() { return { initialTurns: clampMinimapTurnSetting(getPluginSetting("chat-minimap-navigator", "initialTurns"), 20), stepTurns: clampMinimapTurnSetting(getPluginSetting("chat-minimap-navigator", "stepTurns"), 20) }; }
  function setMinimapInitialTurns(v) { setPluginSetting("chat-minimap-navigator", "initialTurns", clampMinimapTurnSetting(v, 20)); }
  function setMinimapStepTurns(v) { setPluginSetting("chat-minimap-navigator", "stepTurns", clampMinimapTurnSetting(v, 20)); }
  function readMinimapHistoryState(loadedTurns) { return window.__PI_ENH_GET_HISTORY_STATE__?.(loadedTurns) || { hasMore: false, loading: false, totalTurns: Number(loadedTurns) || 0, loadedTurns: Number(loadedTurns) || 0 }; }
  function getNativeMinimapOpenRatio(clientY) { if (typeof clientY !== "number" || !Number.isFinite(clientY)) return undefined; const h = window.innerHeight || document.documentElement?.clientHeight || 0; return h > 0 ? Math.max(0, Math.min(1, clientY / h)) : undefined; }
  function openMinimapPreview(clientY) { if (!isPluginEnabled("chat-minimap-navigator")) return; if (typeof window.__PI_ENH_OPEN_MINIMAP__ === "function") window.__PI_ENH_OPEN_MINIMAP__(getNativeMinimapOpenRatio(clientY)); else window.dispatchEvent(new CustomEvent("pi:minimap-open", { detail: { ratio: getNativeMinimapOpenRatio(clientY) } })); }
  function closeMinimapPreview() { if (typeof window.__PI_ENH_CLOSE_MINIMAP__ === "function") window.__PI_ENH_CLOSE_MINIMAP__(); else window.dispatchEvent(new CustomEvent("pi:minimap-close")); }
  function animateCloseMinimapPreview(onComplete) { closeMinimapPreview(); if (typeof onComplete === "function") onComplete(); }
  function syncMinimapEnhancements() { const enabled = isPluginEnabled("chat-minimap-navigator"); window.dispatchEvent(new CustomEvent("pi:minimap-preferences-change", { detail: { enabled, ...getMinimapHistorySettings() } })); if (!enabled) closeMinimapPreview(); }
  window.__PI_ENH_OPEN_MINIMAP_PREVIEW__ = openMinimapPreview; window.__PI_ENH_CLOSE_MINIMAP_PREVIEW__ = closeMinimapPreview;
  window.__PI_ENH_ANIMATE_CLOSE_MINIMAP_PREVIEW__ = animateCloseMinimapPreview; window.__PI_ENH_GET_MINIMAP_HISTORY_SETTINGS__ = getMinimapHistorySettings;
  window.__PI_ENH_SET_MINIMAP_INITIAL_TURNS__ = setMinimapInitialTurns; window.__PI_ENH_SET_MINIMAP_STEP_TURNS__ = setMinimapStepTurns; window.__PI_ENH_SYNC_MINIMAP__ = syncMinimapEnhancements;
  function getChatScrollContainer() { return document.querySelector("[data-pi-native-scroll-owner]"); }
  function getChatContentContainer() { return document.querySelector(".chat-content"); }
  function syncScrollBottomPreferences() { window.dispatchEvent(new CustomEvent("pi:scroll-bottom-preferences", { detail: { enabled: isPluginEnabled("scroll-to-bottom") } })); }
  syncScrollBottomPreferences();
  const SESSION_SCROLL_STORAGE_KEY = "pi-enh-session-scroll-memory-v2";
  let sessionClickCaptureAttached = false;
  function saveCurrentSessionScrollForReload() { window.dispatchEvent(new Event("pi-chat-save-scroll-position")); try { return sessionStorage.getItem(SESSION_SCROLL_STORAGE_KEY); } catch (_) { return null; } }
  function isSessionScrollRestoring(sid = getCurrentSessionId()) { const s = getChatScrollContainer(); return s?.dataset?.piNativeScrollOwner === sid && s.dataset.piNativeScrollRestoring === "true"; }
  function cancelActiveScrollRestore() { window.dispatchEvent(new Event("pi-chat-cancel-scroll-restore")); }
  function releaseHistoryTailForMinimapNavigation() {
    const active = document.activeElement;
    if (active?.matches?.('.pi-enh-formatted-composer[contenteditable="true"], textarea.chat-input-textarea')) active.blur();
    const scroll = getChatScrollContainer();
    if (scroll) { const maxTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight); if (maxTop > 120 && maxTop - scroll.scrollTop <= 8) { scroll.scrollTop = maxTop - 24; scroll.dispatchEvent(new Event("scroll")); } }
    const sid = typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null;
    if (isSessionScrollRestoring(sid)) cancelActiveScrollRestore("minimap-navigation");
  }
  document.addEventListener("pi:minimap-navigation", releaseHistoryTailForMinimapNavigation); activeCleanups.push(() => document.removeEventListener("pi:minimap-navigation", releaseHistoryTailForMinimapNavigation));
  function armHistoryScrollRestore() { if (isPluginEnabled("history-scroll-stability") && typeof window.__PI_ENH_PREPARE_HISTORY_COMMIT__ === "function") window.__PI_ENH_PREPARE_HISTORY_COMMIT__(); }
  function beginHistoryPageRequest() { return null; }
  function cleanupHistoryScrollStability() { historyAcceptedPage = null; }
  function syncHistoryScrollStability() {}
  activeCleanups.push(cleanupHistoryScrollStability);
  function handleSessionSwitchPreflight(targetSid) { if (!targetSid) return; try { const e = sessionMemoryCache?.get?.(targetSid); if (e && e.needsFreshSync && !e.isRunning) { e._lastRevalidatedAt = 0; e._skipNextRevalidationUntil = 0; } } catch (e) {} }
  function syncSessionScrollTracking() {
    if (sessionClickCaptureAttached) return; sessionClickCaptureAttached = true;
    const onCapture = (event) => {
      const target = event.target;
      if (!target || typeof target.closest !== "function") return;
      if (typeof window.__PI_ENH_IS_SESSION_ACTION_CONTROL__ === "function" && window.__PI_ENH_IS_SESSION_ACTION_CONTROL__(target)) return;
      const sessionEl = target.closest("[data-pi-enh-session-id], [data-session-id], [data-search-session-id], .pi-enh-session-row-host, .session-row");
      const targetSid = sessionEl?.getAttribute("data-pi-enh-session-id") || sessionEl?.getAttribute("data-session-id") || sessionEl?.getAttribute("data-search-session-id");
      const currentSid = getCurrentSessionId();
      if (targetSid && targetSid !== currentSid) { if (currentSid && typeof clearTerminalReconcileTimers === "function") clearTerminalReconcileTimers(currentSid); handleSessionSwitchPreflight(targetSid); }
    }; addManagedListener(document, "pointerdown", onCapture, { capture: true, passive: true }); addManagedListener(document, "click", onCapture, { capture: true, passive: true });
  }
  function syncCompactionActiveState() { document.documentElement?.classList.toggle("pi-enh-compaction-collapse-active", isPluginEnabled("compaction-auto-collapse")); }
  function removeCompactionEnhancements() {
    for (const btn of document.querySelectorAll(".pi-enh-compaction-toggle-btn")) btn.remove();
    for (const el of document.querySelectorAll(".pi-enh-compaction-header")) { if (el._piEnhCompactionHeaderClick) { try { el.removeEventListener("click", el._piEnhCompactionHeaderClick); } catch (e) {} el._piEnhCompactionHeaderClick = null; } el.classList.remove("pi-enh-compaction-header"); el.removeAttribute("data-user-expanded"); }
    for (const el of document.querySelectorAll(".pi-enh-compaction-body")) { el.classList.remove("pi-enh-compaction-body"); el.removeAttribute("data-user-expanded"); el.style.display = ""; }
  }
  function getCurrentSessionId() { return new URLSearchParams(window.location.search).get("session"); }
  let observedSessionId = getCurrentSessionId();
  function hasCompleteTurnStart(messages) { if (!messages || messages.length === 0) return false; const firstUserIndex = messages.findIndex((m) => m.role === "user"); if (firstUserIndex <= 0) return firstUserIndex === 0; const priorMsg = messages[firstUserIndex - 1]; return priorMsg.role !== "toolResult" && !(priorMsg.role === "assistant" && priorMsg.stopReason === "toolUse"); }
  let metricsScheduleToken = 0, metricsScheduleTimer = null, metricsAbortController = null;
  function scheduleCurrentSessionMetrics(delay = 0) {
    const token = ++metricsScheduleToken;
    try { metricsAbortController?.abort(); } catch (e) {}
    metricsAbortController = null;
    if (metricsScheduleTimer !== null) { try { clearManagedTimeout(metricsScheduleTimer); } catch (e) {} metricsScheduleTimer = null; }
    const effectiveDelay = isMobileEnvironment() ? Math.max(500, delay) : delay;
    const timer = addManagedTimeout(() => {
      if (metricsScheduleTimer === timer) metricsScheduleTimer = null;
      if (token !== metricsScheduleToken || isDisposed) return;
      const controller = typeof AbortController === "function" ? new AbortController() : null; metricsAbortController = controller;
      Promise.resolve(fetchCurrentSessionMetrics(controller?.signal)).finally(() => { if (metricsAbortController === controller) metricsAbortController = null; });
    }, effectiveDelay); metricsScheduleTimer = timer;
  }
  let lastNativeMetricsInput = null;
  async function fetchSessionDataWithTurnStart(sessionId, signal) {
    if (signal?.aborted || isDisposed) return null;
    const options = "deferThinking=1&deferMedia=1&metricsOnly=1", encodedId = encodeURIComponent(sessionId);
    const memEntry = typeof sessionMemoryCache !== "undefined" ? sessionMemoryCache.get(sessionId) : null;
    const memHit = (memEntry && !memEntry.isRunning && !memEntry.needsFreshSync && !memEntry.hasPendingAgentEnd) ? findCompatibleSessionDetail(memEntry, `/api/sessions/${encodedId}?deferThinking=1&deferMedia=1&tail=1000`) : null;
    const nativeReader = window.__PI_WEB_GET_RESIDENT_SESSION_DATA__;
    if (sessionId.startsWith("codex:") && typeof nativeReader !== "function") return null;
    let data = typeof nativeReader === "function" ? nativeReader(sessionId) : null;
    if (typeof nativeReader === "function" && !data) return null;
    const nativeInput = data ? { sessionId, messages: data.context?.messages, entryIds: data.context?.entryIds, tree: data.tree } : null;
    if (nativeInput && lastNativeMetricsInput?.sessionId === sessionId && lastNativeMetricsInput.messages === nativeInput.messages && lastNativeMetricsInput.entryIds === nativeInput.entryIds && lastNativeMetricsInput.tree === nativeInput.tree) return null;
    if (!data) {
      if (memHit?.data?.context?.messages?.length) data = memHit.data; else if (inFlightSessionDetailRequests.has(sessionId)) data = await inFlightSessionDetailRequests.get(sessionId);
      if (!data) { const response = await fetch(`/api/sessions/${encodedId}?${options}&tail=1000`, signal ? { signal } : undefined); if (signal?.aborted || isDisposed || !response || !response.ok) return null; data = await response.json(); }
    }
    if (signal?.aborted || isDisposed) return null;
    let context = data?.context, pagesLoaded = 0;
    if (sessionId.startsWith("codex:") && context?.hasMore && (!hasCompleteTurnStart(context.messages) || context.messages?.[0]?.role === "user")) return null;
    while (context?.hasMore && (!hasCompleteTurnStart(context.messages) || context.messages?.[0]?.role === "user") && context.oldestEntryId && pagesLoaded < 10) {
      if (signal?.aborted || isDisposed) return null;
      const olderResponse = await fetch(`/api/sessions/${encodedId}/context?${options}&before=${encodeURIComponent(context.oldestEntryId)}&tail=1000`, signal ? { signal } : undefined);
      if (signal?.aborted || isDisposed || !olderResponse || !olderResponse.ok) break;
      const olderData = await olderResponse.json();
      if (signal?.aborted || isDisposed || !olderData?.context?.messages?.length) break;
      context = { ...context, messages: [...olderData.context.messages, ...context.messages], entryIds: [...(olderData.context.entryIds || []), ...(context.entryIds || [])], oldestEntryId: olderData.context.oldestEntryId, hasMore: olderData.context.hasMore };
      data = { ...data, context }; pagesLoaded += 1;
    }
    if (signal?.aborted || isDisposed) return null;
    if (nativeInput && getCurrentSessionId() === sessionId) lastNativeMetricsInput = nativeInput;
    return data;
  }
  function fetchCurrentSessionMetrics(signal) { if (isDisposed || isLoginPage()) return; try { const sessionId = getCurrentSessionId(); observedSessionId = sessionId || null; if (sessionId) return fetchSessionDataWithTurnStart(sessionId, signal).then((data) => { if (!signal?.aborted && !isDisposed && data && getCurrentSessionId() === sessionId) parseSessionData(data, sessionId); }).catch(() => {}); } catch (e) {} }
  function syncAllDurationBadges() { 
    if (!isPluginEnabled("turn-duration")) {
      for (const host of document.querySelectorAll(MESSAGE_METRICS_HOST_SELECTOR)) {
        for (const staleBadge of host.querySelectorAll(".pi-enh-duration-badge")) {
          staleBadge.remove();
        }
      }
      return;
    }
    const isRunning = (typeof isLiveRunning === "function" ? isLiveRunning() : Boolean(findActiveStopButton())) || Boolean(document.querySelector(".animate-spin"));
    const assistantMsgs = document.querySelectorAll('div[data-message-role="assistant"]');
    const userMsgs = findUserMessages();
    const lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;
    for (let i = 0; i < assistantMsgs.length; i++) {
      const msg = assistantMsgs[i];
      const host = findMessageMetricsHost(msg);
      if (!host) continue;
      if (host.hasAttribute("data-pi-native-duration-owner")) continue;
      const entryId = getMessageEntryId(msg);
      const metrics = entryId ? knownTurnMetrics.get(entryId) : null;
      if (isRunning && lastUserMsg && typeof lastUserMsg.compareDocumentPosition === "function") {
        const isPreceding = Boolean(lastUserMsg.compareDocumentPosition(msg) & 2);
        if (!isPreceding && msg !== lastUserMsg) {
          continue;
        }
      }
      if (!metrics) {
        let isKnownTool = false;
        for (const m of knownTurnMetrics.values()) {
          if (m.toolEntryIds && m.toolEntryIds.includes(entryId)) {
            isKnownTool = true;
            break;
          }
        }
        const existingBadge = host.querySelector(".pi-enh-duration-badge");
        const hasValidExistingBadge = existingBadge && Number(existingBadge.getAttribute("data-total-sec")) > 0;
        if (hasValidExistingBadge && !isKnownTool) {
          continue;
        }
        for (const staleBadge of host.querySelectorAll(".pi-enh-duration-badge")) {
          staleBadge.remove();
        }
        continue;
      }
      insertDurationBadge(
        msg,
        metrics.totalSec,
        metrics.queueSec,
        metrics.toolCounts,
        metrics.uTime,
        metrics.aTime,
        metrics.activeSec,
        metrics.pausedSec,
        metrics.steerCount,
        metrics.interruptCount
      );
    }
  }

  const MARKDOWN_LIST_FIX_STYLE_ID = "pi-enh-markdown-list-fix-style";
  function ensureMarkdownListNumberFixStyle() {
    if (typeof document === "undefined" || document.getElementById(MARKDOWN_LIST_FIX_STYLE_ID)) return;
    const style = document.createElement("style"); style.id = MARKDOWN_LIST_FIX_STYLE_ID;
    style.textContent = `.markdown-body ol{padding-left:32px!important}@media(max-width:640px){.markdown-body ol{padding-left:34px!important}}header,[data-mobile-toolbar="true"],#mobile-toolbar-actions,.sidebar-container,.chat-composer-footer,.chat-composer-card:not(textarea):not(input),.chat-composer-goal-host,.chat-composer-goal-summary,.extension-status-shelf,.extension-status-line,.assistant-message-copy,.pi-enh-turn-number-badge,[data-message-role="assistant"]>div:first-child,button,summary{-webkit-user-select:none!important;user-select:none!important}.markdown-body,.markdown-user-message,textarea,input{-webkit-user-select:text!important;user-select:text!important}`;
    (document.head || document.documentElement).appendChild(style);
  }
  ensureMarkdownListNumberFixStyle();
  const syncOperationErrors = new Map();
  function recordSyncStepError(fnName, err) {
    const errorObj = err instanceof Error ? err : new Error(String(err || "Unknown sync operation error"));
    const errSig = `${fnName}:${errorObj.name || "Error"}:${errorObj.message || ""}`, now = Date.now(), existing = syncOperationErrors.get(fnName);
    if (existing && existing.signature === errSig && (now - existing.lastLoggedAt) < 10000) return;
    if (syncOperationErrors.size >= 50 && !syncOperationErrors.has(fnName)) { const k = syncOperationErrors.keys().next().value; if (k) syncOperationErrors.delete(k); }
    syncOperationErrors.set(fnName, { signature: errSig, error: errorObj, lastLoggedAt: now }); console.error(`[Pi Web Enhancements] Sync operation "${fnName}" failed:`, errorObj);
  }
  function executeSyncStep(fn) {
    if (isDisposed || typeof fn !== "function") return;
    const fnName = fn.name || "anonymousSyncStep";
    try {
      const result = fn();
      if (result && typeof result.then === "function") result.then(() => { if (!isDisposed) syncOperationErrors.delete(fnName); }, (err) => { if (!isDisposed) recordSyncStepError(fnName, err); }); else syncOperationErrors.delete(fnName);
    } catch (err) { recordSyncStepError(fnName, err); }
  }
  let lastFullDomSyncTime = performance.now();
  const ALL_SYNC_STEPS = [
    { fn: syncModelScopeWarnings, scope: "full" }, { fn: hideQuickActionAnalysisCards, scope: "full" }, { fn: syncQuickActionButtons, scope: "full" }, { fn: syncBottomShortcutsBar, scope: "full" }, { fn: syncProjectStatusIndicators, scope: "full" }, { fn: syncSessionBatchActions, scope: "full" }, { fn: syncSessionItemCompact, scope: "full" }, { fn: syncSessionColorEffects, scope: "full" }, { fn: syncSessionSectionHeaders, scope: "full" }, { fn: syncSessionSearchTagFilterBar, scope: "full" }, { fn: highlightSearchResultsKeywords, scope: "full" }, { fn: syncSearchResultsArchivedDecoration, scope: "full" }, { fn: syncComposerImageZoom, scope: "full" }, { fn: syncRunningModelSwitch, scope: "full" }, { fn: syncComposerToolButtons, scope: "full" }, { fn: syncComposerMarkdownFormat, scope: "full" }, { fn: syncComposerModes, scope: "full" }, { fn: syncAtMentionPluginsFeature, scope: "full" }, { fn: syncImageDblClickPreview, scope: "full" }, { fn: () => typeof window.__PI_ENH_SCAN_NATIVE_NOTICES__ === "function" && window.__PI_ENH_SCAN_NATIVE_NOTICES__(document), scope: "full" },
  ];
  function isSyncTargetHardIgnored(el) {
    if (!el) return false;
    if (typeof isHardIgnoredNativeReactElement === "function" && isHardIgnoredNativeReactElement(el)) {
      return true;
    }
    return typeof el.closest === "function" && Boolean(el.closest(
      '[data-swarm-panel], [data-checkpoint-modal], [data-checkpoint-modal-backdrop], ' +
      '[data-durable-banner], [data-durable-status-banner], [data-durable-banner-kind], ' +
      '[data-native-owner], [data-minimap-native-owner], ' +
      '.slash-command-menu, [data-slash-menu], [data-pi-slash-menu], ' +
      '.at-mention-menu, [data-pi-at-mention-plugin-menu="true"]'
    ));
  }

  function runAllSyncOperations(scopeOrOptions) {
    if (isDisposed) return;
    if (scopeOrOptions && typeof scopeOrOptions === "object" && isSyncTargetHardIgnored(scopeOrOptions.target || scopeOrOptions.container)) {
      return;
    }
    const targetScope = (typeof scopeOrOptions === "string" ? scopeOrOptions : scopeOrOptions?.scope) === "chat-text"
      ? "chat-text"
      : "full";

    if (targetScope === "full") {
      lastFullDomSyncTime = performance.now();
    }

    withMutationGuard(() => {
      if (isDisposed) return;
      for (let i = 0; i < ALL_SYNC_STEPS.length; i++) {
        if (isDisposed) return;
        const step = ALL_SYNC_STEPS[i];
        if (targetScope === "chat-text" && step.scope !== "chat-text") {
          continue;
        }
        executeSyncStep(step.fn);
      }
    });
  }
  window.__PI_ENH_RUN_ALL_SYNC_OPERATIONS__ = runAllSyncOperations; window.__PI_ENH_EXECUTE_SYNC_STEP__ = executeSyncStep; window.__PI_ENH_SYNC_OPERATION_ERRORS__ = syncOperationErrors; setProjectStatusMonitoring(isPluginEnabled("project-status-indicator"));
  let mainSyncIntervalId = null;
  let lastRecordedRunningState = false;
  function reconcileSessionViewLifecycle(reason = "event") {
    if (isDisposed || isLoginPage()) return;
    const isRunning = typeof isChatSessionRunning === "function" && isChatSessionRunning(), runningStateChanged = lastRecordedRunningState !== isRunning;
    if (lastRecordedRunningState && !isRunning) { if (typeof notifyChatStreamingEnded === "function") notifyChatStreamingEnded(); scheduleCurrentSessionMetrics(50); scheduleCurrentSessionMetrics(300); if (typeof refreshQuickActionSelection === "function" && !window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void refreshQuickActionSelection(true); }
    lastRecordedRunningState = isRunning;
    let sessionChanged = false;
    const sessionId = getCurrentSessionId();
    if (sessionId !== observedSessionId) {
      sessionChanged = true; observedSessionId = sessionId; autoLoadEarlierTriggered = false; handleSessionSwitchLiveCleanup();
      if (isPluginEnabled("task-tool-auto-collapse")) syncAllTaskToolAutoCollapse(); syncComposerMarkdownFormat(); syncComposerModes(); syncComposerQueuePanel(); scheduleCurrentSessionMetrics(300);
      if (sessionId && typeof scheduleTerminalSyncCheck === "function") scheduleTerminalSyncCheck(sessionId, { reason: "session_switch" });
    }
    if (typeof syncComposerDraftSessionContext === "function") syncComposerDraftSessionContext();
    const isForeground = typeof document === "undefined" || document.visibilityState !== "hidden";
    if (isForeground && (sessionChanged || runningStateChanged || reason === "visibility" || reason === "state-change")) { if (typeof scheduleDomSync === "function") scheduleDomSync("full"); }
  }
  addManagedListener(window, "online", () => { refreshProjectInteractions(); const id = getActiveSessionId() || getCurrentSessionId(); if (id) scheduleTerminalSyncCheck(id, { reason: "online", force: true }); });
  addManagedListener(window, "resize", () => { syncSessionItemCompact(); syncMinimapEnhancements(); });
  addManagedListener(window, "pi-native-session-data-change", (e) => { if (e.detail?.sessionId === getCurrentSessionId()) scheduleCurrentSessionMetrics(0); reconcileSessionViewLifecycle("session-data"); });
  addManagedListener(window, "pi-enh-state-change", () => reconcileSessionViewLifecycle("state-change"));
  addManagedListener(document, "visibilitychange", () => {
    setProjectStatusMonitoring(isPluginEnabled("project-status-indicator"));
    if (document.visibilityState === "visible") { syncProjectStatusIndicators(); const id = getActiveSessionId() || getCurrentSessionId(); if (id && typeof scheduleTerminalSyncCheck === "function") scheduleTerminalSyncCheck(id, { reason: "visibility" }); reconcileSessionViewLifecycle("visibility"); }
  });
  addManagedListener(window, "pageshow", (e) => {
    if (e.persisted) { if (document.visibilityState !== "hidden") setProjectStatusMonitoring(isPluginEnabled("project-status-indicator")); const id = getActiveSessionId() || getCurrentSessionId(); if (id && typeof scheduleTerminalSyncCheck === "function") scheduleTerminalSyncCheck(id, { reason: "pageshow" }); if (document.visibilityState !== "hidden") reconcileSessionViewLifecycle("pageshow"); }
  }); addManagedListener(window, "pagehide", () => setProjectStatusMonitoring(false));
  activeCleanups.push(() => {
    projectStatusDisposed = true; setProjectStatusMonitoring(false);
    for (const k of ["__PI_ENH_CLEAR_SESSION_ATTENTION__", "__PI_ENH_MARK_LOCAL_ACTIVE_SESSION_ATTENTION__", "__PI_ENH_GET_EFFECTIVE_PROJECT_STATUS_ENTRY__", "__PI_ENH_ACKNOWLEDGE_SESSION_ERROR__", "__PI_ENH_GET_CURRENT_PROJECT_STATUS_KEY__", "__PI_ENH_GET_CURRENT_EFFECTIVE_STATUS__", "__PI_ENH_GET_PROJECT_STATUS_FOR_SUMMARY__", "__PI_ENH_GET_PROJECT_ACTIVITY__", "__PI_ENH_RUNNING_SNAPSHOT__"]) { if (window[k]) delete window[k]; }
    removeProjectStatusIndicators();
  }); scheduleCurrentSessionMetrics(200);
  let lastNativeHistoryUrl = window.location.href;
  addManagedListener(window, "popstate", () => {
    const currentUrl = window.location.href;
    if (window.__PI_ENH_NATIVE_STATE_API__ && currentUrl === lastNativeHistoryUrl) return; lastNativeHistoryUrl = currentUrl;
    clearHistorySyncWarning(); handleSessionSwitchLiveCleanup(); syncComposerMarkdownFormat(); syncComposerModes(); syncComposerQueuePanel();
    if (typeof syncComposerDraftSessionContext === "function") syncComposerDraftSessionContext(); scheduleCurrentSessionMetrics(0); if (typeof reconcileSessionViewLifecycle === "function") reconcileSessionViewLifecycle("popstate");
    try {
      const sid = getSessionIdFromCurrentUrl();
      if (sid && typeof markProjectCompletionRead === "function") { markProjectCompletionRead(sid); if (typeof syncProjectStatusIndicators === "function") syncProjectStatusIndicators(); }
      if (sid && typeof scheduleTerminalSyncCheck === "function") scheduleTerminalSyncCheck(sid, { reason: "session_switch" });
    } catch (e) {}
  });
  addManagedListener(window, "beforeunload", () => { saveCurrentSessionScrollForReload(); if (typeof saveCurrentComposerDraft === "function") saveCurrentComposerDraft(); });
  addManagedListener(window, "pagehide", () => { saveCurrentSessionScrollForReload(); if (typeof saveCurrentComposerDraft === "function") saveCurrentComposerDraft(); });
  for (const method of ["pushState", "replaceState"]) {
    const original = window.history && window.history[method];
    if (typeof original !== "function" || original.__piEnhDurationWrapped) continue;
    const wrapped = function (...args) {
      if (window.__PI_ENH_NATIVE_STATE_API__) {
        let sameNativeUrl = false;
        try {
          const current = new URL(window.location.href), next = new URL(args[2] == null ? current.href : args[2], current.href);
          sameNativeUrl = !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(current.pathname.replace(/^\/+|\/+$/g, "")) && next.href === current.href;
        } catch (_) {}
        if (sameNativeUrl) return original.apply(this, args);
      }
      if (args.length >= 3 && typeof args[2] === "string") {
        try {
          const rawArg = args[2], parsed = new URL(rawArg, window.location.href), rawPath = parsed.pathname.replace(/^\/+|\/+$/g, "");
          if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawPath)) {
            if (!parsed.searchParams.has("session")) parsed.searchParams.set("session", rawPath);
            parsed.pathname = "/"; args[2] = parsed.pathname + (parsed.search || "");
          } else if (rawArg.startsWith("?") && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(window.location.pathname.replace(/^\/+|\/+$/g, ""))) {
            args[2] = "/" + rawArg;
          }
        } catch (e) {}
      }
      clearHistorySyncWarning(); handleSessionSwitchLiveCleanup();
      const currentSidBefore = getCurrentSessionId();
      saveCurrentComposerDraft();
      const result = original.apply(this, args);
      lastNativeHistoryUrl = window.location.href;
      if (typeof syncComposerDraftSessionContext === "function") syncComposerDraftSessionContext();
      const newSessionId = getCurrentSessionId();
      if (newSessionId && newSessionId !== currentSidBefore && typeof scheduleTerminalSyncCheck === "function") {
        scheduleTerminalSyncCheck(newSessionId, { reason: "session_switch" });
      }
      if (typeof reconcileSessionViewLifecycle === "function") reconcileSessionViewLifecycle(method);
      scheduleCurrentSessionMetrics(0);
      return result;
    };
    wrapped.__piEnhDurationWrapped = true;
    window.history[method] = wrapped;
    activeCleanups.push(() => { if (window.history[method] === wrapped) window.history[method] = original; });
  }

  // ==========================================
  /* @pi-chunk:secondary-ui:start */
  function formatModelDisplayName(rawModel) {
    if (!rawModel || rawModel === "默认模型" || rawModel === "unknown" || rawModel === "未知") return "未知模型";
    return String(rawModel).trim().replace(/^[a-zA-Z0-9_\-\.]+\//, "").replace(/^models?\//i, "").replace(/-/g, " ");
  }
  function formatTurnUsageText(u, stepCount) {
    const q = [];
    if (u.input) q.push(`${u.input.toLocaleString()} in`);
    if (u.output) q.push(`${u.output.toLocaleString()} out`);
    if (u.cacheRead) q.push(`${u.cacheRead.toLocaleString()} cache R`);
    if (u.cacheWrite) q.push(`${u.cacheWrite.toLocaleString()} cache W`);
    if (typeof u.cost === "number" && u.cost > 0) q.push(`$${u.cost.toFixed(4)}`);
    const partsText = q.join(" · ");
    return stepCount > 1 ? `总计 ${partsText} (${stepCount}步)` : partsText;
  }
  function renderTurnUsageHTML(targetText) {
    if (!targetText) return "";
    return targetText.split(" · ").map((p) => p.trim()).filter(Boolean).map((part) => {
      const m = part.match(/^(.*?)(\s*\(\d+步\))$/);
      if (m) return `${m[1].trim() ? `<span class="pi-enh-usage-chunk">${m[1].trim()}</span> ` : ""}<span class="pi-enh-usage-chunk">${m[2].trim()}</span>`;
      return `<span class="pi-enh-usage-chunk">${part}</span>`;
    }).join(' <span class="pi-enh-usage-dot">·</span> ');
  }
  function clearTurnUsageBadge(usageBadge) {
    if (!usageBadge) return;
    if (usageTooltip?.__currentBadge === usageBadge) hideUsageTooltip();
    usageBadge.remove();
  }
  function syncAllUsageBadges() {
    const enabled = isPluginEnabled("turn-usage-total");
    const assistantMsgs = document.querySelectorAll('div[data-message-role="assistant"]');
    for (const msg of assistantMsgs) {
      const host = findMessageMetricsHost(msg);
      if (!host) continue;
      let usageBadge = host.querySelector(".pi-enh-usage-badge");
      if (host.hasAttribute("data-pi-native-usage-owner")) {
        clearTurnUsageBadge(usageBadge);
        continue;
      }
      if (!enabled) {
        clearTurnUsageBadge(usageBadge);
        continue;
      }
      const entryId = getMessageEntryId(msg);
      const metrics = entryId ? knownTurnMetrics.get(entryId) : null;
      let turnUsage = metrics?.turnUsage || null;
      let lastStepUsage = metrics?.lastStepUsage || null;
      if (!turnUsage) {
        clearTurnUsageBadge(usageBadge);
        continue;
      }
      const stepCount = turnUsage.stepCount || 1;
      const targetText = formatTurnUsageText(turnUsage, stepCount, lastStepUsage);
      if (!usageBadge) {
        usageBadge = document.createElement("span");
        usageBadge.className = "pi-enh-usage-badge";
        host.appendChild(usageBadge);
      }
      const badgeMarginTop = host.getAttribute("data-pi-enh-message-compact") === "true" ? "4px" : "0px";
      if (usageBadge.style.marginTop !== badgeMarginTop) usageBadge.style.marginTop = badgeMarginTop;
      const badgeText = stepCount > 1 ? targetText : "用量明细";
      const renderedText = usageBadge.getAttribute("data-pi-enh-rendered-text");
      if (renderedText !== targetText) {
        usageBadge.setAttribute("data-pi-enh-rendered-text", targetText);
        usageBadge.innerHTML = stepCount > 1 ? renderTurnUsageHTML(targetText) : badgeText;
      }
      usageBadge.setAttribute("data-turn-usage", JSON.stringify(turnUsage));
      if (lastStepUsage) {
        usageBadge.setAttribute("data-last-step-usage", JSON.stringify(lastStepUsage));
      } else {
        usageBadge.removeAttribute("data-last-step-usage");
      }
      const modelDisplayName = formatModelDisplayName(turnUsage.model);
      usageBadge.setAttribute("title", `点击查看 ${modelDisplayName} 回合真实消耗与 DeepSeek 折算明细`);
      usageBadge.style.cursor = "pointer";
    }
  }

  function syncCompactionCards() {
    syncCompactionActiveState();
    if (!isPluginEnabled("compaction-auto-collapse")) { removeCompactionEnhancements(); return; }
    for (const s of Array.from(document.querySelectorAll("span"))) {
      if ((s.textContent || "").trim() !== "compaction" || s.closest?.('[data-pi-native-compaction="true"]')) continue;
      const header = s.parentElement, body = header ? (header.nextElementSibling || header.nextSibling) : null;
      if (!header || !body) continue; header.classList.add("pi-enh-compaction-header"); body.classList.add("pi-enh-compaction-body");
      let toggleBtn = header.querySelector(".pi-enh-compaction-toggle-btn");
      if (!toggleBtn) {
        toggleBtn = document.createElement("button"); toggleBtn.type = "button"; toggleBtn.className = "pi-enh-compaction-toggle-btn";
        toggleBtn.setAttribute("aria-expanded", "false"); toggleBtn.setAttribute("title", "展开/收起压缩摘要"); toggleBtn.setAttribute("aria-label", "展开/收起压缩摘要");
        toggleBtn.innerHTML = `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-compaction-arrow"><polyline points="2 3.5 5 6.5 8 3.5"></polyline></svg>`;
        if (!Array.from(header.children).some((c) => c !== toggleBtn && (c.style?.marginLeft === "auto" || c.style?.marginInlineStart === "auto"))) toggleBtn.style.marginLeft = "auto"; header.appendChild(toggleBtn);
        const handleToggle = (e) => {
          e.stopPropagation();
          const next = toggleBtn.getAttribute("aria-expanded") !== "true"; toggleBtn.setAttribute("aria-expanded", next ? "true" : "false");
          const arrow = toggleBtn.querySelector(".pi-enh-compaction-arrow"); if (arrow) arrow.style.transform = next ? "rotate(180deg)" : "none";
          if (next) { header.setAttribute("data-user-expanded", "true"); body.setAttribute("data-user-expanded", "true"); body.style.display = ""; }
          else { header.removeAttribute("data-user-expanded"); body.removeAttribute("data-user-expanded"); body.style.display = "none"; }
        }; toggleBtn.addEventListener("click", handleToggle); header._piEnhCompactionHeaderClick = (e) => { if (e.target !== toggleBtn && !toggleBtn.contains(e.target)) handleToggle(e); }; header.addEventListener("click", header._piEnhCompactionHeaderClick);
      }
      const isExpanded = toggleBtn.getAttribute("aria-expanded") === "true";
      if (!isExpanded) { header.removeAttribute("data-user-expanded"); body.style.display = "none"; }
      else { header.setAttribute("data-user-expanded", "true"); body.style.display = ""; }
    }
  }
  const CODE_SCAN_GUARD_MARKER = "data-pi-code-scan-guard";
  const CODE_SCAN_GUARD_ATTRIBUTES = { translate: "no", spellcheck: "false", autocorrect: "off", autocapitalize: "off" };
  function protectCodeBlockElement(element) {
    if (!element || element.getAttribute?.("data-pi-native-code-guard") === "true" || element.closest?.('[data-pi-native-code-guard="true"]')) return;
    if (!element.hasAttribute(CODE_SCAN_GUARD_MARKER)) { const prev = {}; for (const name of Object.keys(CODE_SCAN_GUARD_ATTRIBUTES)) prev[name] = element.getAttribute(name); element.setAttribute(CODE_SCAN_GUARD_MARKER, JSON.stringify(prev)); }
    for (const [k, v] of Object.entries(CODE_SCAN_GUARD_ATTRIBUTES)) if (element.getAttribute(k) !== v) element.setAttribute(k, v); element.classList?.add("notranslate");
  }
  function restoreCodeBlockScanAttributes() { for (const el of document.querySelectorAll(`[${CODE_SCAN_GUARD_MARKER}]`)) { let prev = {}; try { prev = JSON.parse(el.getAttribute(CODE_SCAN_GUARD_MARKER) || "{}"); } catch (e) {} for (const k of Object.keys(CODE_SCAN_GUARD_ATTRIBUTES)) { if (prev[k] == null) el.removeAttribute(k); else el.setAttribute(k, prev[k]); } el.removeAttribute(CODE_SCAN_GUARD_MARKER); } }
  function startCodeBlockScanGuard() { if (!isPluginEnabled("code-block-scan-guard")) return; const root = document.body || document.documentElement; if (!root) return; if (root.matches?.("pre, code, pre code, .markdown-body pre, .markdown-body code")) protectCodeBlockElement(root); for (const el of root.querySelectorAll("pre, code, .markdown-body pre, .markdown-body code")) protectCodeBlockElement(el); }
  function stopCodeBlockScanGuard() { restoreCodeBlockScanAttributes(); }
  activeCleanups.push(() => { try { stopCodeBlockScanGuard(); } catch (e) {} });
  function extractLocalPath(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim().replace(/^[`"']+|[`"']+$/g, "").trim();
    if (!text || text.includes("\n") || text.length > 260) return null;
    if (/^file:\/\/\/[a-zA-Z]:/i.test(text)) { let p = text.replace(/^file:\/\/\//i, ""); try { p = decodeURIComponent(p); } catch (e) {} return p.replace(/\//g, "\\"); }
    if (/^file:\/\/\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(text)) { let p = text.replace(/^file:\/\//i, ""); try { p = decodeURIComponent(p); } catch (e) {} return p; }
    if (/^\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(text)) return text;
    if (/^[a-zA-Z]:[\\/]/i.test(text) || /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+/i.test(text)) return text.replace(/\//g, "\\");
    return null;
  }
  function triggerSilentProtocol(url) { try { let frame = document.getElementById("pi-enh-protocol-frame"); if (!frame) { frame = document.createElement("iframe"); frame.id = "pi-enh-protocol-frame"; frame.style.display = "none"; document.body.appendChild(frame); } frame.src = url; } catch (err) { window.location.href = url; } }
  function flashPathBtn(btn, tempText, duration = 1200) {
    if (!btn.hasAttribute("data-orig-icon")) btn.setAttribute("data-orig-icon", btn.innerHTML);
    const orig = btn.getAttribute("data-orig-icon"); btn.innerHTML = tempText || "✓"; btn.classList.add("flashed");
    if (btn._flashTimer) clearTimeout(btn._flashTimer); btn._flashTimer = setTimeout(() => { btn.innerHTML = orig; btn.classList.remove("flashed"); btn.removeAttribute("data-orig-icon"); btn._flashTimer = null; }, duration);
  }
  function normalizeToLocalFsPath(raw) {
    if (!raw || typeof raw !== "string") return null;
    const s = raw.trim().replace(/^[`"']+|[`"']+$/g, "").trim(); if (!s) return null;
    if (/^file:\/\//i.test(s)) {
      try { const u = new URL(s); if (u.protocol === "file:") { const p = decodeURIComponent(u.pathname || ""); return u.hostname ? `//${u.hostname}${p.startsWith("/") ? p : "/" + p}` : (/^\/[a-zA-Z]:\//.test(p) ? p.slice(1) : p); } }
      catch (e) { let p = s.replace(/^file:\/\/\//i, "/").replace(/^file:\/\//i, "/"); try { p = decodeURIComponent(p); } catch (_) {} return /^\/[a-zA-Z]:\//.test(p) ? p.slice(1) : p; }
    }
    let decoded = s.split("#")[0].split("?")[0].trim();
    try { decoded = decodeURIComponent(decoded); } catch (e) {}
    if (/^\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(decoded)) return decoded;
    return /^[a-zA-Z]:[\\/]/i.test(decoded) ? decoded.replace(/\\/g, "/") : null;
  }
  function getActiveSessionIdForFileApi() { try { if (typeof getCurrentSessionId === "function") { const sid = getCurrentSessionId(); if (sid) return sid; } if (typeof window !== "undefined" && window.location?.search) return new URLSearchParams(window.location.search).get("session") || ""; } catch (e) {} return ""; }
  function buildLocalFileApiUrl(rawPath, explicitSessionId) { const fsPath = normalizeToLocalFsPath(rawPath); if (!fsPath) return null; const enc = fsPath.split("/").filter(Boolean).map((seg) => encodeURIComponent(seg)).join("/"), sid = explicitSessionId || getActiveSessionIdForFileApi(); return `/api/files/${enc}?type=download${sid ? `&sessionId=${encodeURIComponent(sid)}` : ""}`; }
  window.__PI_ENH_BUILD_LOCAL_FILE_API_URL__ = buildLocalFileApiUrl;
  const _sessionMdImgCache = new Map();
  async function fetchSessionMarkdownImages(sessionId) {
    if (!sessionId) return [];
    const cached = _sessionMdImgCache.get(sessionId);
    if (cached?.ts && Date.now() - cached.ts < 8000) return cached.items;
    if (cached?.promise) return cached.promise;
    const promise = (async () => {
      try {
        const resp = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}?tail=120`); if (!resp || !resp.ok) return [];
        const data = await resp.json(), imgs = [], re = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
        for (const msg of data?.context?.messages || []) { const texts = typeof msg?.content === "string" ? [msg.content] : (Array.isArray(msg?.content) ? msg.content.map((b) => b?.text || "") : []); for (const t of texts) { let m; while (t && (m = re.exec(t)) !== null) { const apiUrl = buildLocalFileApiUrl(m[2], sessionId); if (apiUrl) imgs.push({ alt: (m[1] || "").trim(), rawSrc: m[2], apiUrl }); } } }
        _sessionMdImgCache.set(sessionId, { ts: Date.now(), items: imgs }); return imgs;
      } catch (e) { return []; }
    })(); _sessionMdImgCache.set(sessionId, { promise }); return promise;
  }
  function syncLocalMarkdownImages() {
    if (!document.querySelectorAll) return;
    const sid = getActiveSessionIdForFileApi();
    const imgs = document.querySelectorAll(
      ".markdown-body img:not([data-pi-img-resolved]), [data-chat-scroll-container] img:not([data-pi-img-resolved]), main img:not([data-pi-img-resolved])"
    );
    for (const img of imgs) {
      if (img.getAttribute("data-pi-native-markdown-image") === "true" ||
          img.closest?.('[data-user-message-images="true"]')) continue;
      const rawSrc = (img.getAttribute("src") || "").trim();
      if (rawSrc) {
        if (rawSrc.startsWith("/api/files/")) {
          if (sid && !rawSrc.includes("sessionId=")) {
            const sep = rawSrc.includes("?") ? "&" : "?";
            img.setAttribute("src", `${rawSrc}${sep}sessionId=${encodeURIComponent(sid)}`);
          }
          img.setAttribute("data-pi-img-resolved", "true");
          continue;
        }
        const mappedUrl = buildLocalFileApiUrl(rawSrc, sid);
        if (mappedUrl) {
          img.setAttribute("data-orig-src", rawSrc);
          img.setAttribute("src", mappedUrl);
          img.setAttribute("data-pi-img-resolved", "true");
          continue;
        }
        if (/^(https?:|data:|blob:)/i.test(rawSrc)) {
          img.setAttribute("data-pi-img-resolved", "true");
          continue;
        }
      }
      if (!rawSrc) {
        const container = img.closest?.(".markdown-body") || img.parentElement;
        let recoveredUrl = null;
        if (container && typeof container.querySelectorAll === "function") {
          const links = container.querySelectorAll("a[href]");
          for (const a of links) {
            const href = (a.getAttribute("href") || "").trim();
            const cleanHref = href.split("?")[0].split("#")[0];
            if (/\.(png|jpg|jpeg|gif|webp|svg|bmp|avif)$/i.test(cleanHref)) {
              const apiUrl = buildLocalFileApiUrl(href, sid);
              if (apiUrl) {
                recoveredUrl = apiUrl;
                break;
              }
            }
          }
        }
        if (recoveredUrl) {
          img.setAttribute("src", recoveredUrl);
          img.setAttribute("data-pi-img-resolved", "true");
          continue;
        }
        if (sid && !img.hasAttribute("data-pi-img-fetching")) {
          img.setAttribute("data-pi-img-fetching", "true");
          const altText = (img.getAttribute("alt") || "").trim();
          fetchSessionMarkdownImages(sid).then((list) => {
            if (!Array.isArray(list) || list.length === 0) return;
            const match = (altText && list.find((item) => item.alt === altText)) || list[list.length - 1];
            if (match && match.apiUrl && !img.getAttribute("src") &&
                !img.closest?.('[data-user-message-images="true"]')) {
              img.setAttribute("src", match.apiUrl);
              img.setAttribute("data-pi-img-resolved", "true");
            }
          });
        }
      }
    }
  }

  function syncLocalPathLauncher() {
    if (!isPluginEnabled("local-path-launcher")) { removeLocalPathLauncher(); return; }
    syncLocalMarkdownImages();
    for (const leaked of document.querySelectorAll("#file-panel .pi-enh-path-actions, .file-viewer-shell .pi-enh-path-actions, .markdown-file-preview .pi-enh-path-actions, [data-panel='file'] .pi-enh-path-actions, #session-sidebar .pi-enh-path-actions, [role='dialog'] .pi-enh-path-actions")) leaked.remove();
    const chatContainer = document.querySelector(".chat-content"); if (!chatContainer) return;
    for (const code of chatContainer.querySelectorAll("code:not([data-pi-path-enhanced])")) {
      if (code.closest?.('[data-pi-native-local-path-owner="true"]')) continue; code.setAttribute("data-pi-path-enhanced", "true");
      if (code.closest("#file-panel, .file-viewer-shell, .markdown-file-preview, [data-panel='file'], pre, [data-pi-native-composer-host], [role='dialog']")) continue;
      const cleanPath = extractLocalPath(code.textContent || ""); if (!cleanPath) continue;
      const nextEl = code.nextElementSibling;
      if (nextEl?.classList.contains("pi-enh-path-actions")) { nextEl.setAttribute("data-path", cleanPath); continue; }
      let sibling = code.nextSibling; while (sibling && sibling.nodeType === 3 && !sibling.textContent.trim()) sibling = sibling.nextSibling;
      if (sibling?.nodeType === 1 && sibling.classList?.contains("pi-enh-path-actions")) { sibling.setAttribute("data-path", cleanPath); continue; }
      const actionsSpan = document.createElement("span"); actionsSpan.className = "pi-enh-path-actions"; actionsSpan.setAttribute("data-path", cleanPath); actionsSpan.setAttribute("title", `本地路径: ${cleanPath}`);
      actionsSpan.innerHTML = `<button type="button" class="pi-enh-path-btn pi-enh-path-view" title="在右侧文件窗口中打开浏览 (View in Right Panel)" data-act="view">👁️</button><button type="button" class="pi-enh-path-btn pi-enh-path-open" title="在 Windows 资源管理器中打开并定位 (Open in Explorer)" data-act="open">📂</button><button type="button" class="pi-enh-path-btn pi-enh-path-copy" title="复制 Windows 本地绝对路径 (Copy Path)" data-act="copy">📋</button>`;
      if (typeof code.after === "function") code.after(actionsSpan); else if (code.parentElement) code.parentElement.insertBefore(actionsSpan, code.nextSibling || null);
    }
  }
  function removeLocalPathLauncher() { for (const el of document.querySelectorAll(".pi-enh-path-actions")) if (!el.closest?.('[data-pi-native-local-path-owner="true"]')) el.remove(); for (const code of document.querySelectorAll("[data-pi-path-enhanced]")) code.removeAttribute("data-pi-path-enhanced"); }
  function onLocalPathClick(e) {
    const btn = e.target && typeof e.target.closest === "function" ? e.target.closest(".pi-enh-path-btn") : null;
    if (!btn || btn.closest?.('[data-pi-native-local-path-owner="true"]')) return;
    e.preventDefault();
    e.stopPropagation();
    const container = btn.closest(".pi-enh-path-actions");
    const rawPath = container ? container.getAttribute("data-path") : null;
    if (!rawPath) return;
    const act = btn.getAttribute("data-act") || (
      btn.classList.contains("pi-enh-path-open") ? "open" : "copy"
    );
    if (act !== "view" && !window.__PI_WEB_NATIVE_PANELS__?.authorizeFileAction()) return;
    if (act === "copy") {
      copyText(rawPath, "已复制本地路径: " + rawPath);
      flashPathBtn(btn, "✓");
    } else if (act === "view") {
      if (openFileInRightViewer(rawPath)) flashPathBtn(btn, "✓", 800);
    } else if (act === "open") {
      flashPathBtn(btn, "⏳", 4000);
      fetch("http://127.0.0.1:30149/open?path=" + encodeURIComponent(rawPath), {
        method: "GET",
        mode: "cors",
      })
        .then((res) => {
          if (res.ok) {
            flashPathBtn(btn, "✓", 1200);
            showToast("已打开 Windows 资源管理器并定位");
          } else {
            throw new Error("Bridge status " + res.status);
          }
        })
        .catch(() => {
          const piOpenUrl = "pi-open://" + encodeURIComponent(rawPath);
          triggerSilentProtocol(piOpenUrl);
          flashPathBtn(btn, "✓", 1200);
          showToast("已调起 Windows 资源管理器");
        });
    }
  }
  addManagedListener(document, "click", onLocalPathClick);

  viewerFileContentCache = new Map();
  async function handleUniversalCrossPlatformFileFetch(input, init, urlStr, activeFetch) {
    const baseOrigin = (typeof window !== "undefined" && (window.location?.origin || window.location?.href)) || "http://127.0.0.1:30141";
    let parsedUrl; try { parsedUrl = new URL(urlStr, baseOrigin); } catch (e) { return null; }
    if (!parsedUrl.pathname.startsWith("/api/files/")) return null;
    const rawPath = parsedUrl.pathname.slice("/api/files/".length), reqType = parsedUrl.searchParams.get("type") || "list";
    if (!rawPath || !["read", "meta", "download", "preview"].includes(reqType)) return null;
    let candidatePath = rawPath; try { candidatePath = decodeURIComponent(rawPath); } catch (e) {}
    const clean = candidatePath.replace(/\\+/g, "/").replace(/\/+/g, "/").replace(/^\/+/, ""), candidatePaths = [];
    if (/^([a-zA-Z]:?)\//i.test(clean)) {
      const sub = clean.replace(/^[a-zA-Z]:?\//i, "").replace(/^\/+/, ""), fileName = sub.split("/").pop();
      if (/^Pi\//i.test(sub)) candidatePaths.push("workspace/" + sub.replace(/^Pi\//i, "")); else if (/^workspace\//i.test(sub)) candidatePaths.push("workspace/" + sub.replace(/^workspace\//i, ""));
      else candidatePaths.push("workspace/work/" + fileName, "workspace/" + sub, sub);
    } else if (clean.startsWith("Obsidian/") || clean.includes("/Obsidian/")) candidatePaths.push("workspace/work/" + clean.split("/").pop(), clean);
    const nativeResp = await activeFetch(input, init);
    if (nativeResp && nativeResp.ok) { if (reqType === "read") try { nativeResp.clone().json().then((d) => { if (typeof d?.content === "string") { viewerFileContentCache.set(candidatePath, d.content); viewerFileContentCache.set(rawPath, d.content); } }).catch(() => {}); } catch (_) {} return nativeResp; }
    for (const cand of candidatePaths) {
      try {
        const mappedUrl = new URL(parsedUrl.toString()); mappedUrl.pathname = "/api/files/" + cand.split("/").filter(Boolean).map(encodeURIComponent).join("/"); mappedUrl.searchParams.delete("engine"); mappedUrl.searchParams.delete("executionEngine");
        if (mappedUrl.searchParams.get("sessionId")?.startsWith("codex:")) mappedUrl.searchParams.delete("sessionId");
        const mappedResp = await activeFetch(mappedUrl.toString(), init);
        if (mappedResp && mappedResp.ok) { if (reqType === "read") try { mappedResp.clone().json().then((d) => { if (typeof d?.content === "string") { viewerFileContentCache.set(candidatePath, d.content); viewerFileContentCache.set(rawPath, d.content); } }).catch(() => {}); } catch (_) {} return mappedResp; }
      } catch (_) {}
    }
    if (/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|[a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+)[\\/]/.test(candidatePath) || /^(\\\\|\/\/)/.test(candidatePath) || candidatePath.includes("Obsidian")) {
      try {
        const rawFetch = originalWindowFetch || (typeof fetch === "function" ? fetch : activeFetch);
        const bridgeResp = await rawFetch(`http://127.0.0.1:30149/read-file?path=${encodeURIComponent(candidatePath)}`, { method: "GET", mode: "cors" });
        if (bridgeResp?.ok) {
          const bd = await bridgeResp.json();
          if (bd?.ok) {
            const ext = candidatePath.split(".").pop()?.toLowerCase() || "", lang = bd.language || (ext === "yaml" || ext === "yml" ? "yaml" : ext === "json" ? "json" : "text");
            if (reqType === "read") { viewerFileContentCache.set(candidatePath, bd.content); viewerFileContentCache.set(rawPath, bd.content); return new Response(JSON.stringify({ content: bd.content, nextOffset: bd.size, truncated: false, language: lang, size: bd.size }), { status: 200, headers: { "Content-Type": "application/json" } }); }
            if (reqType === "meta") return new Response(JSON.stringify({ size: bd.size, language: lang, mime: "text/plain", previewKind: null }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
        }
      } catch (_) {}
    }
    return nativeResp;
  }
  const handleObsidianFileFetch = handleUniversalCrossPlatformFileFetch; window.__PI_ENH_HANDLE_OBSIDIAN_FETCH__ = handleUniversalCrossPlatformFileFetch;
  function openFileInRightViewer(rawPath) {
    if (!rawPath || typeof rawPath !== "string") return false;
    let cleanPath = rawPath.trim();
    if (cleanPath.startsWith("file:///")) {
      cleanPath = cleanPath.slice("file://".length);
      try { cleanPath = decodeURIComponent(cleanPath); } catch (e) {}
    } else if (cleanPath.startsWith("file://")) {
      cleanPath = cleanPath.slice("file:/".length);
      try { cleanPath = decodeURIComponent(cleanPath); } catch (e) {}
    }
    let targetFilePath = cleanPath;
    let targetCwd = undefined;
    const winNorm = cleanPath.replace(/\\+/g, "/").replace(/\/+/g, "/");
    const cleanWin = winNorm.replace(/^\/+/, "");
    if (/^([a-zA-Z]:?)\//i.test(cleanWin)) {
      const sub = cleanWin.replace(/^[a-zA-Z]:?\//i, "").replace(/^\/+/, "");
      const fileName = sub.split("/").pop();
      if (/^Pi\//i.test(sub)) {
        targetFilePath = "/workspace/" + sub.replace(/^Pi\//i, "");
      } else if (/^workspace\//i.test(sub)) {
        targetFilePath = "/" + sub;
      } else {
        targetFilePath = "/workspace/work/" + fileName;
      }
      targetCwd = "/workspace/work";
    }
    const fileName = cleanPath.replace(/\\/g, "/").split("/").pop() || cleanPath;
    return window.__PI_WEB_NATIVE_PANELS__?.openFile(targetFilePath, fileName, { cwd: targetCwd }) === true;
  }
  window.__PI_ENH_OPEN_FILE_IN_RIGHT_VIEWER__ = openFileInRightViewer;

  const PI_AGENT_UPDATE_STORAGE_KEY = "pi_enh_agent_update_cache_v2", PI_AGENT_UPDATE_CACHE_TTL = 6 * 3600 * 1000, PI_AGENT_OFFICIAL_REPO = "https://github.com/earendil-works/pi";
  function parseSemVer(v) { const m = v ? /^(\d+)\.(\d+)\.(\d+)/.exec(String(v).replace(/^v/i, "").trim()) : null; return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; }
  function isNewerSemVer(latest, current) { const l = parseSemVer(latest), c = parseSemVer(current); if (!l || !c) return false; for (let i = 0; i < 3; i++) if (l[i] !== c[i]) return l[i] > c[i]; return false; }
  function getPiAgentUpdateState() {
    if (!window.__PI_AGENT_UPDATE_STATE__) {
      const currentVer = (typeof window !== "undefined" && window.__PI_OFFICIAL_AGENT_VERSION__) || "0.99.1";
      window.__PI_AGENT_UPDATE_STATE__ = {
        currentVersion: currentVer,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: `${PI_AGENT_OFFICIAL_REPO}/releases`,
        checkedAt: 0,
        isChecking: false,
        error: null,
      };
      try {
        const raw = localStorage.getItem(PI_AGENT_UPDATE_STORAGE_KEY);
        if (raw) {
          const cached = JSON.parse(raw);
          if (cached && cached.latestVersion && cached.checkedAt) {
            if (Date.now() - cached.checkedAt <= PI_AGENT_UPDATE_CACHE_TTL && cached.currentVersion === currentVer) {
              window.__PI_AGENT_UPDATE_STATE__.latestVersion = cached.latestVersion;
              window.__PI_AGENT_UPDATE_STATE__.updateAvailable = Boolean(cached.updateAvailable);
              window.__PI_AGENT_UPDATE_STATE__.releaseUrl = cached.releaseUrl || `${PI_AGENT_OFFICIAL_REPO}/releases/tag/v${cached.latestVersion}`;
              window.__PI_AGENT_UPDATE_STATE__.checkedAt = cached.checkedAt;
            }
          }
        }
      } catch (e) {}
    }
    return window.__PI_AGENT_UPDATE_STATE__;
  }

  let piAgentCheckInFlight = null, piAgentCheckInFlightIncludesUpstream = false;
  async function checkPiAgentUpdate(force = false) {
    const state = getPiAgentUpdateState();
    if (piAgentCheckInFlight) return (!force || piAgentCheckInFlightIncludesUpstream) ? piAgentCheckInFlight : piAgentCheckInFlight.then(() => checkPiAgentUpdate(true));
    if (!force && state.checkedAt && Date.now() - state.checkedAt <= PI_AGENT_UPDATE_CACHE_TTL) return state; state.isChecking = true; state.error = null; piAgentCheckInFlightIncludesUpstream = Boolean(force);
    piAgentCheckInFlight = (async () => {
      try {
        let latestVer = null;
        const readVer = async (url, ms, pick, headers) => {
          try {
            const ctrl = new AbortController(), tid = setTimeout(() => ctrl.abort(), ms);
            const resp = await fetch(url, { signal: ctrl.signal, cache: "no-store", ...(headers ? { headers } : {}) }); clearTimeout(tid);
            if (resp?.ok) { const v = pick(await resp.json()); if (v && (!latestVer || isNewerSemVer(v, latestVer))) latestVer = v; }
          } catch (e) {}
        }; await readVer("/api/pi-update?cachedOnly=1", 2000, (j) => typeof j?.latestVersion === "string" ? j.latestVersion.trim() : "");
        if (force) {
          await readVer("https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest", 4000, (j) => typeof j?.version === "string" ? j.version.trim() : "");
          await readVer("https://api.github.com/repos/earendil-works/pi/releases/latest", 4000, (j) => typeof j?.tag_name === "string" ? j.tag_name.replace(/^v/i, "").trim() : "", { Accept: "application/vnd.github.v3+json" });
        }
        state.checkedAt = Date.now();
        if (latestVer) {
          state.latestVersion = latestVer; state.updateAvailable = isNewerSemVer(latestVer, state.currentVersion); state.releaseUrl = `${PI_AGENT_OFFICIAL_REPO}/releases/tag/v${latestVer}`;
          try { localStorage.setItem(PI_AGENT_UPDATE_STORAGE_KEY, JSON.stringify({ currentVersion: state.currentVersion, latestVersion: state.latestVersion, updateAvailable: state.updateAvailable, releaseUrl: state.releaseUrl, checkedAt: state.checkedAt })); } catch (e) {}
        }
      } catch (err) { state.error = err instanceof Error ? err.message : String(err); state.checkedAt = Date.now(); }
      finally { state.isChecking = false; piAgentCheckInFlight = null; piAgentCheckInFlightIncludesUpstream = false; if (state.latestVersion && typeof scheduleDomSync === "function") scheduleDomSync(); try { window.dispatchEvent(new CustomEvent("pi-agent-update-state-change")); } catch (_) {} }
      return state;
    })();
    return piAgentCheckInFlight;
  }
  window.__PI_ENH_CHECK_AGENT_UPDATE__ = checkPiAgentUpdate;
  function setupExclusiveMediaPlayback() {
    if (typeof window === "undefined" || isDisposed || window.__PI_ENH_EXCLUSIVE_MEDIA_SETUP__) return; window.__PI_ENH_EXCLUSIVE_MEDIA_SETUP__ = true;
    addManagedListener(window, "play", (event) => {
      if (window.__PI_NATIVE_EXCLUSIVE_MEDIA_OWNER__ === true) return;
      const activeMedia = event.target;
      if (!activeMedia || (activeMedia.tagName !== "AUDIO" && activeMedia.tagName !== "VIDEO")) return;
      const allMedia = document.querySelectorAll("audio, video");
      for (let i = 0; i < allMedia.length; i++) { const media = allMedia[i]; if (media !== activeMedia && !media.paused) { try { media.pause(); } catch (_) {} } }
    }, true); activeCleanups.push(() => { delete window.__PI_ENH_EXCLUSIVE_MEDIA_SETUP__; });
  }
  if (typeof window !== "undefined") { setupExclusiveMediaPlayback(); }
  /* @pi-chunk:secondary-ui:end */
