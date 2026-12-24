/* eslint-disable @typescript-eslint/no-explicit-any */
import { upsertModelSpeedBadge } from "../native-chat-view-engine.ts";
import { formatCompactTokens } from "../format-tokens.ts";
import { setStopwatchBadgeContent } from "../stopwatch-icon.ts";

export const MAX_KNOWN_STEP_SPEEDS = 500;
export const MAX_LIVE_STEP_SPEEDS = 50;
export const MESSAGE_METRICS_HOST_SELECTOR = '[data-pi-enh-message-metrics-host="true"]';

export function formatSecDefault(sec: number): string {
  if (sec < 60) return `${Number(sec).toFixed(1)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h ${m}m`;
}

export function insertDurationBadge(
  msg: any,
  totalSec: number,
  queueSec = 0,
  toolCounts: Record<string, number> = {},
  uTime = 0,
  aTime = 0,
  activeSec: number | null = null,
  pausedSec = 0,
  steerCount = 0,
  interruptCount = 0,
  deps: { findMessageMetricsHost?: (m: any) => any; formatSec?: (s: number) => string; doc?: any } = {},
): void {
  if (!msg || totalSec <= 0) return;
  const findHost =
    deps.findMessageMetricsHost ??
    ((m: any) => (m && typeof m.querySelector === "function" ? m.querySelector(MESSAGE_METRICS_HOST_SELECTOR) : null));
  const host = findHost(msg);
  if (!host) return;
  if (host.hasAttribute("data-pi-native-duration-owner")) return;
  const liveTimer = host.querySelector(".pi-enh-live-timer");
  if (liveTimer) liveTimer.remove();
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
  const fmt = deps.formatSec ?? formatSecDefault;
  let badge = host.querySelector(".pi-enh-duration-badge");
  if (!badge) {
    if (!doc) return;
    badge = doc.createElement("div");
    badge.className = "pi-enh-duration-badge";
    badge.setAttribute("title", "任务执行总耗时");
    badge.style.fontSize = "11px";
    badge.style.color = "var(--accent, #38bdf8)";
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
  let badgeText = `${fmt(totalSec)}`;
  if (pausedSec > 3) {
    badgeText = `${fmt(realActiveSec)} (含中断${fmt(pausedSec)})`;
  }
  setStopwatchBadgeContent(doc, badge, badgeText, 14);
}

export function syncAllDurationBadges(deps: {
  isPluginEnabled: (id: string) => boolean;
  isLiveRunning?: () => boolean;
  findActiveStopButton?: () => any;
  findUserMessages: () => any[];
  findMessageMetricsHost?: (m: any) => any;
  getMessageEntryId: (m: any) => string | null;
  knownTurnMetrics: Map<string, any>;
  formatSec?: (s: number) => string;
  doc?: any;
}): void {
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) return;
  if (!deps.isPluginEnabled("turn-duration")) {
    for (const host of doc.querySelectorAll(MESSAGE_METRICS_HOST_SELECTOR)) {
      for (const staleBadge of host.querySelectorAll(".pi-enh-duration-badge")) {
        staleBadge.remove();
      }
    }
    return;
  }
  const isRunning = (deps.isLiveRunning ? deps.isLiveRunning() : Boolean(deps.findActiveStopButton?.())) || Boolean(doc.querySelector(".animate-spin"));
  const assistantMsgs = doc.querySelectorAll('div[data-message-role="assistant"]');
  const userMsgs = deps.findUserMessages();
  const lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;
  const findHost =
    deps.findMessageMetricsHost ??
    ((m: any) => (m && typeof m.querySelector === "function" ? m.querySelector(MESSAGE_METRICS_HOST_SELECTOR) : null));
  for (let i = 0; i < assistantMsgs.length; i++) {
    const msg = assistantMsgs[i];
    const host = findHost(msg);
    if (!host) continue;
    if (host.hasAttribute("data-pi-native-duration-owner")) continue;
    const entryId = deps.getMessageEntryId(msg);
    const metrics = entryId ? deps.knownTurnMetrics.get(entryId) : null;
    if (isRunning && lastUserMsg && typeof lastUserMsg.compareDocumentPosition === "function") {
      const isPreceding = Boolean(lastUserMsg.compareDocumentPosition(msg) & 2);
      if (!isPreceding && msg !== lastUserMsg) continue;
    }
    if (!metrics) {
      let isKnownTool = false;
      for (const m of deps.knownTurnMetrics.values()) {
        if (m.toolEntryIds && m.toolEntryIds.includes(entryId)) {
          isKnownTool = true;
          break;
        }
      }
      const existingBadge = host.querySelector(".pi-enh-duration-badge");
      const hasValidExistingBadge = existingBadge && Number(existingBadge.getAttribute("data-total-sec")) > 0;
      if (hasValidExistingBadge && !isKnownTool) continue;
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
      metrics.interruptCount,
      { findMessageMetricsHost: findHost, formatSec: deps.formatSec, doc },
    );
  }
}

export function formatModelDisplayName(rawModel: any): string {
  if (!rawModel || rawModel === "默认模型" || rawModel === "unknown" || rawModel === "未知") return "未知模型";
  return String(rawModel).trim().replace(/^[a-zA-Z0-9_\-\.]+\//, "").replace(/^models?\//i, "").replace(/-/g, " ");
}

export function formatTurnUsageText(u: any, stepCount: number): string {
  const q: string[] = [];
  if (u.input) q.push(`${formatCompactTokens(u.input)} in`);
  if (u.output) q.push(`${formatCompactTokens(u.output)} out`);
  if (u.cacheRead) q.push(`${formatCompactTokens(u.cacheRead)} cache R`);
  if (u.cacheWrite) q.push(`${formatCompactTokens(u.cacheWrite)} cache W`);
  if (typeof u.cost === "number" && u.cost > 0) q.push(`$${u.cost.toFixed(4)}`);
  const partsText = q.join(" · ");
  return stepCount > 1 ? `总计 ${partsText} (${stepCount}步)` : partsText;
}

export function renderTurnUsageHTML(targetText: string): string {
  if (!targetText) return "";
  return targetText
    .split(" · ")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((part) => {
      const m = part.match(/^(.*?)(\s*\(\d+步\))$/);
      if (m) return `${m[1].trim() ? `<span class="pi-enh-usage-chunk">${m[1].trim()}</span> ` : ""}<span class="pi-enh-usage-chunk">${m[2].trim()}</span>`;
      return `<span class="pi-enh-usage-chunk">${part}</span>`;
    })
    .join(' <span class="pi-enh-usage-dot">·</span> ');
}

export function clearTurnUsageBadge(
  usageBadge: any,
  deps: { getUsageTooltip?: () => any; hideUsageTooltip?: () => void } = {},
): void {
  if (!usageBadge) return;
  if (deps.getUsageTooltip?.()?.__currentBadge === usageBadge) deps.hideUsageTooltip?.();
  usageBadge.remove();
}

export function syncAllUsageBadges(deps: {
  isPluginEnabled: (id: string) => boolean;
  findMessageMetricsHost: (msg: any) => any;
  getMessageEntryId: (msg: any) => string | null;
  knownTurnMetrics: Map<string, any>;
  getUsageTooltip?: () => any;
  hideUsageTooltip?: () => void;
  doc?: any;
}): void {
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) return;
  const enabled = deps.isPluginEnabled("turn-usage-total");
  const assistantMsgs = doc.querySelectorAll('div[data-message-role="assistant"]');
  for (const msg of assistantMsgs) {
    const host = deps.findMessageMetricsHost(msg);
    if (!host) continue;
    let usageBadge = host.querySelector(".pi-enh-usage-badge");
    if (host.hasAttribute("data-pi-native-usage-owner")) {
      clearTurnUsageBadge(usageBadge, deps);
      continue;
    }
    if (!enabled) {
      clearTurnUsageBadge(usageBadge, deps);
      continue;
    }
    const entryId = deps.getMessageEntryId(msg);
    const metrics = entryId ? deps.knownTurnMetrics.get(entryId) : null;
    const turnUsage = metrics?.turnUsage || null;
    const lastStepUsage = metrics?.lastStepUsage || null;
    if (!turnUsage) {
      clearTurnUsageBadge(usageBadge, deps);
      continue;
    }
    const stepCount = turnUsage.stepCount || 1;
    const targetText = formatTurnUsageText(turnUsage, stepCount);
    if (!usageBadge) {
      usageBadge = doc.createElement("span");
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
    if (lastStepUsage) usageBadge.setAttribute("data-last-step-usage", JSON.stringify(lastStepUsage));
    else usageBadge.removeAttribute("data-last-step-usage");
    const modelDisplayName = formatModelDisplayName(turnUsage.model);
    usageBadge.setAttribute("title", `点击查看 ${modelDisplayName} 回合真实消耗与 DeepSeek 折算明细`);
    usageBadge.style.cursor = "pointer";
  }
}

export function createChatMetricsRuntime(deps: {
  window?: any;
  document?: any;
  now?: () => number;
  isDisposed: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  getCurrentSessionId: () => string | null;
  isChatSessionRunning?: () => boolean;
  isLiveRunning?: () => boolean;
  findActiveStopButton?: () => any;
  addManagedTimeout: (fn: () => void, ms: number) => any;
  scheduleCurrentSessionMetrics: (delay: number) => void;
  syncAllTaskToolAutoCollapse?: () => void;
  knownTurnMetrics: Map<string, any>;
  setKnownTurnMetric: (id: string, metrics: any) => void;
  formatSec?: (s: number) => string;
  getUsageTooltip?: () => any;
  hideUsageTooltip?: () => void;
}) {
  const nowFn = deps.now ?? (() => Date.now());
  const activeSessionTurns = new Map<string, { startTime: number; startEntryId: string | null; authoritative: boolean }>();
  const knownStepSpeeds = new Map<string, any>();
  const liveStepSpeeds = new Map<string, any>();
  let activeTurnStartTime: number | null = null;
  let activeTurnEntryId: string | null = null;

  function recordActiveTurnStart(sessionId: string, startTime: number, entryId: string | null = null, authoritative = false) {
    if (!sessionId || !startTime || startTime <= 0) return;
    const existing = activeSessionTurns.get(sessionId);
    if (existing && !authoritative) return;
    const validStartTime = Math.min(startTime, nowFn());
    activeSessionTurns.set(sessionId, {
      startTime: validStartTime,
      startEntryId: entryId || existing?.startEntryId || null,
      authoritative: Boolean(authoritative),
    });
  }

  function getActiveTurnStartTime(sessionId: string): number | null {
    if (!sessionId) return null;
    const tracked = activeSessionTurns.get(sessionId);
    return tracked && tracked.startTime > 0 ? tracked.startTime : null;
  }

  function clearActiveTurn(sessionId: string): void {
    if (!sessionId) return;
    activeSessionTurns.delete(sessionId);
  }

  function setKnownStepSpeed(entryId: string, metrics: any): void {
    if (
      !entryId ||
      !metrics ||
      !Number.isFinite(metrics.output) ||
      !Number.isFinite(metrics.durationSec) ||
      !(metrics.output > 0) ||
      !(metrics.durationSec > 0)
    ) {
      return;
    }
    const existing = knownStepSpeeds.get(entryId);
    if (existing && existing.exact && !metrics.exact) return;
    if (knownStepSpeeds.size >= MAX_KNOWN_STEP_SPEEDS && !knownStepSpeeds.has(entryId)) {
      const k = knownStepSpeeds.keys().next().value;
      if (k) knownStepSpeeds.delete(k);
    }
    knownStepSpeeds.set(entryId, {
      output: metrics.output,
      durationSec: metrics.durationSec,
      tps: metrics.output / metrics.durationSec,
      exact: Boolean(metrics.exact),
    });
  }

  const getMessageEntryId = (el: any) =>
    !el || typeof el.getAttribute !== "function"
      ? null
      : el.getAttribute("data-entry-id") ||
        el.closest?.("[data-entry-id]")?.getAttribute("data-entry-id") ||
        el.querySelector?.("[data-entry-id]")?.getAttribute("data-entry-id") ||
        null;

  const findUserMessages = () => {
    const doc = deps.document ?? (typeof document !== "undefined" ? document : null);
    return doc?.querySelectorAll ? Array.from(doc.querySelectorAll('[data-message-role="user"]')) : [];
  };

  const findMessageMetricsHost = (msg: any) =>
    msg && typeof msg.querySelector === "function" ? msg.querySelector(MESSAGE_METRICS_HOST_SELECTOR) : null;

  function syncAllModelSpeedBadges(): void {
    const doc = deps.document ?? (typeof document !== "undefined" ? document : null);
    if (!doc) return;
    if (!deps.isPluginEnabled("model-generation-speed")) {
      for (const b of doc.querySelectorAll(".pi-enh-model-speed:not([data-pi-native-model-speed])")) b.remove();
      return;
    }
    const assistantMsgs = doc.querySelectorAll('div[data-message-role="assistant"]');
    const currentSessionId = deps.getCurrentSessionId();
    const streamed = currentSessionId ? liveStepSpeeds.get(currentSessionId) || null : null;
    for (let index = 0; index < assistantMsgs.length; index++) {
      const msg = assistantMsgs[index];
      const entryId = getMessageEntryId(msg) || `msg-${index}`;
      const recorded = knownStepSpeeds.get(entryId) || null;
      upsertModelSpeedBadge(msg, index === assistantMsgs.length - 1 && streamed?.tps > 0 && (streamed.live || !recorded) ? streamed : recorded, doc);
    }
  }

  function scheduleModelSpeedSync(): void {
    deps.addManagedTimeout(() => {
      if (!deps.isDisposed()) syncAllModelSpeedBadges();
    }, 0);
  }

  function handleModelSpeedStreamEvent(sessionId: string, eventData: any): void {
    if (!sessionId || !eventData || typeof eventData !== "object") return;
    const type = eventData.type;
    const now = nowFn();

    if (type === "agent_start") {
      liveStepSpeeds.delete(sessionId);
      clearActiveTurn(sessionId);
      if (sessionId === deps.getCurrentSessionId()) {
        activeTurnStartTime = null;
        activeTurnEntryId = null;
        recordActiveTurnStart(sessionId, now, null, false);
        deps.scheduleCurrentSessionMetrics(0);
      }
      scheduleModelSpeedSync();
      return;
    }

    if (type === "message_start" && eventData.message?.role === "assistant") {
      const reportedStart = Number(eventData.message.timestamp) || 0;
      const startedAt = reportedStart > 0 && reportedStart <= now && now - reportedStart < 10 * 60 * 1000 ? reportedStart : now;
      liveStepSpeeds.set(sessionId, { startedAt, output: 0, durationSec: 0, tps: 0, live: true, exact: false });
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
      state = { startedAt: reportedStart > 0 && reportedStart <= now ? reportedStart : now, output: 0, durationSec: 0, tps: 0, live: true, exact: false };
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

  function runSyncAllDurationBadges(): void {
    syncAllDurationBadges({
      isPluginEnabled: deps.isPluginEnabled,
      isLiveRunning: deps.isLiveRunning,
      findActiveStopButton: deps.findActiveStopButton,
      findUserMessages,
      findMessageMetricsHost,
      getMessageEntryId,
      knownTurnMetrics: deps.knownTurnMetrics,
      formatSec: deps.formatSec,
      doc: deps.document,
    });
  }

  function runSyncAllUsageBadges(): void {
    syncAllUsageBadges({
      isPluginEnabled: deps.isPluginEnabled,
      findMessageMetricsHost,
      getMessageEntryId,
      knownTurnMetrics: deps.knownTurnMetrics,
      getUsageTooltip: deps.getUsageTooltip,
      hideUsageTooltip: deps.hideUsageTooltip,
      doc: deps.document,
    });
  }

  function parseSessionData(data: any, explicitSessionId: string | null = null): void {
    if (!data?.context || !Array.isArray(data.context.messages)) return;
    const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
    const messages = data.context.messages;
    const entryIds = Array.isArray(data.context.entryIds) ? data.context.entryIds : [];
    const parseTime = (t: any) =>
      typeof t === "number" ? (Number.isFinite(t) ? t : 0) : !t ? 0 : Number.isNaN(Date.parse(t)) || !Number.isFinite(Date.parse(t)) ? 0 : Date.parse(t);
    const extractCompletedAt = (msg: any) => (!msg || typeof msg.completedAt === "undefined" ? 0 : Math.max(0, parseTime(msg.completedAt)));
    let entryCompletionTimes: Map<string, number> | null = null;
    const getTreeEntryCompletionTime = (targetId: string) => {
      if (!targetId) return 0;
      if (entryCompletionTimes === null) {
        entryCompletionTimes = new Map();
        if (data.tree) {
          const visited = new Set<any>();
          const stack: any[] = [data.tree];
          while (stack.length > 0) {
            const cur = stack.pop();
            if (!cur || typeof cur !== "object" || visited.has(cur)) continue;
            visited.add(cur);
            if (Array.isArray(cur)) {
              for (const item of cur) if (item && typeof item === "object") stack.push(item);
              continue;
            }
            const outerTime = parseTime(cur.timestamp);
            const isCurrentMsg = !cur.type || cur.type === "message";
            if (cur.id && isCurrentMsg && outerTime > 0) entryCompletionTimes.set(cur.id, outerTime);
            if (cur.entry && typeof cur.entry === "object") {
              const e = cur.entry;
              const eid = e.id || cur.id;
              const etime = parseTime(e.timestamp) || outerTime;
              if (eid && (e.type ? e.type === "message" : isCurrentMsg) && etime > 0) entryCompletionTimes.set(eid, etime);
            }
            if (Array.isArray(cur.children)) {
              for (const c of cur.children) if (c && typeof c === "object") stack.push(c);
            } else if (cur.children && typeof cur.children === "object") {
              stack.push(cur.children);
            }
          }
        }
      }
      return entryCompletionTimes.get(targetId) || 0;
    };
    const extractText = (c: any) =>
      typeof c === "string" ? c : Array.isArray(c) ? c.map((x: any) => x.text || "").join(" ").trim() : "";
    const isResumeInstruction = (t: string) =>
      Boolean(
        t &&
          (/^(继续|接着做|接着写|接着干|请继续|继续吧|接着完成|继续上面的任务|继续上面|好|继续推进|continue|go on|resume)$/i.test(t.trim()) ||
            (/^继续|^接着/i.test(t.trim()) && t.trim().length <= 25)),
      );
    const isAssistantTerminalMessage = (msg: any) =>
      Boolean(
        msg &&
          ((msg.stopReason && msg.stopReason !== "toolUse") ||
            (Array.isArray(msg.content) &&
              ((!msg.content.some((b: any) => b && b.type === "toolCall" && !["select_quick_action", "ask_user"].includes(b.toolName || b.name || "")) &&
                msg.content.length > 0) ||
                msg.content.some((b: any) => b && b.type === "toolCall" && ["select_quick_action", "ask_user"].includes(b.toolName || b.name || ""))))),
      );
    const emptyTurnUsage = () => ({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: 0,
      stepCount: 0,
      toolStepCount: 0,
      model: null as string | null,
      subagent: {
        callCount: 0,
        agents: [] as string[],
        items: [] as any[],
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        actualCost: 0,
        hypotheticalMainCost: 0,
        savedCost: 0,
        savedRatio: "0.0",
        savings: null,
      },
    });
    let initialUMsg: any = null;
    let firstAMsg: any = null;
    let lastAMsg: any = null;
    let lastAEntryId: string | null = null;
    let lastAbortedAMsg: any = null;
    let latestAMsgInTurn: any = null;
    let latestAEntryIdInTurn: string | null = null;
    let steerCount = 0;
    let interruptCount = 0;
    let accumulatedPausedMs = 0;
    let toolCounts: Record<string, number> = {};
    let toolEntryIds: string[] = [];
    let turnUsage = emptyTurnUsage();
    let lastStepUsage: any = null;
    let hasTerminalStop = false;

    const finalizeTurn = (hasNextUser = false) => {
      let targetAMsg = lastAMsg;
      let targetAEntryId = lastAEntryId;
      if (!targetAMsg && hasNextUser && latestAMsgInTurn && !lastAbortedAMsg) {
        targetAMsg = latestAMsgInTurn;
        targetAEntryId = latestAEntryIdInTurn;
      }
      if (turnUsage.stepCount === 0 && !targetAMsg) return;
      const targetModel = turnUsage.model || targetAMsg?.model || null;
      if (initialUMsg && targetAMsg && targetAEntryId) {
        const uTime = parseTime(initialUMsg.timestamp);
        const aStartTime = parseTime(targetAMsg.timestamp);
        const aCompletedAt = extractCompletedAt(targetAMsg);
        const hasCompletedAt = aCompletedAt > 0 && Number.isFinite(aCompletedAt) && aCompletedAt >= aStartTime;
        const aTime = hasCompletedAt ? aCompletedAt : aStartTime;
        const fTime = (firstAMsg && parseTime(firstAMsg.timestamp)) || aStartTime;
        if (uTime && aTime && aTime >= uTime) {
          const totalSec = Math.max(1, Math.round((aTime - uTime) / 1000));
          const pausedSec = Math.max(0, Math.round(accumulatedPausedMs / 1000));
          deps.setKnownTurnMetric(targetAEntryId, {
            totalSec,
            activeSec: Math.max(1, totalSec - pausedSec),
            pausedSec,
            queueSec: Math.max(0, Math.round((fTime - uTime) / 1000)),
            steerCount,
            interruptCount,
            toolCounts: { ...toolCounts },
            toolEntryIds: [...toolEntryIds],
            uTime,
            aTime,
            durationSource: hasCompletedAt ? "completedAt" : "timestamp",
            turnUsage: { ...turnUsage, model: targetModel },
            lastStepUsage:
              targetAMsg.usage || lastStepUsage ? { ...(targetAMsg.usage || lastStepUsage), model: targetAMsg?.model || targetModel } : null,
          });
        }
      } else if (!initialUMsg && targetAMsg && targetAEntryId && turnUsage.stepCount > 0) {
        const fTime = (firstAMsg && parseTime(firstAMsg.timestamp)) || 0;
        const aStartTime = parseTime(targetAMsg.timestamp);
        const aCompletedAt = extractCompletedAt(targetAMsg);
        const hasCompletedAt = aCompletedAt > 0 && Number.isFinite(aCompletedAt) && aCompletedAt >= aStartTime;
        const aTime = hasCompletedAt ? aCompletedAt : aStartTime;
        const totalSec = fTime > 0 && aTime >= fTime ? Math.max(1, Math.round((aTime - fTime) / 1000)) : 1;
        deps.setKnownTurnMetric(targetAEntryId, {
          totalSec,
          activeSec: totalSec,
          pausedSec: 0,
          queueSec: 0,
          steerCount,
          interruptCount,
          toolCounts: { ...toolCounts },
          toolEntryIds: [...toolEntryIds],
          uTime: fTime || aTime,
          aTime,
          durationSource: hasCompletedAt ? "completedAt" : "timestamp",
          turnUsage: { ...turnUsage, model: targetModel },
          lastStepUsage:
            targetAMsg.usage || lastStepUsage ? { ...(targetAMsg.usage || lastStepUsage), model: targetAMsg?.model || targetModel } : null,
          isTruncatedTurn: true,
        });
      }
    };

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      const entryId = entryIds[i] || msg.id || null;
      if (msg.role === "user") {
        const userText = extractText(msg.content);
        const msgTime = parseTime(msg.timestamp);
        const lastATime = latestAMsgInTurn ? parseTime(latestAMsgInTurn.timestamp) : 0;
        const hasLongElapsed = lastATime > 0 && msgTime > lastATime && msgTime - lastATime > 45000;
        if (initialUMsg && !hasTerminalStop && !lastAbortedAMsg && !hasLongElapsed) {
          steerCount += 1;
        } else if (initialUMsg && lastAbortedAMsg && (isResumeInstruction(userText) || !hasTerminalStop)) {
          interruptCount += 1;
          const abortStart = parseTime(lastAbortedAMsg.timestamp);
          const abortDone = extractCompletedAt(lastAbortedAMsg);
          const abortTime = abortDone > 0 && Number.isFinite(abortDone) && abortDone >= abortStart ? abortDone : abortStart;
          if (msgTime > abortTime && abortTime > 0) accumulatedPausedMs += msgTime - abortTime;
          lastAbortedAMsg = null;
          hasTerminalStop = false;
        } else {
          finalizeTurn(true);
          initialUMsg = msg;
          firstAMsg = null;
          lastAMsg = null;
          lastAEntryId = null;
          latestAMsgInTurn = null;
          latestAEntryIdInTurn = null;
          lastAbortedAMsg = null;
          hasTerminalStop = false;
          steerCount = 0;
          interruptCount = 0;
          accumulatedPausedMs = 0;
          toolCounts = {};
          toolEntryIds = [];
          turnUsage = emptyTurnUsage();
          lastStepUsage = null;
        }
      } else if (msg.role === "assistant") {
        if (!firstAMsg) firstAMsg = msg;
        latestAMsgInTurn = msg;
        if (entryId) latestAEntryIdInTurn = entryId;
        const msgModel = msg.model || msg.message?.model || null;
        if (msgModel && !turnUsage.model) turnUsage.model = msgModel;
        if (win.__PI_ENH_NATIVE_HISTORY_SPEED__ !== 1) {
          const aStart = parseTime(msg.timestamp);
          const stepDone = extractCompletedAt(msg);
          let aDone = stepDone > 0 && Number.isFinite(stepDone) && stepDone >= aStart ? stepDone : 0;
          if (!aDone && entryId && msg.usage && (msg.usage.output || 0) > 0 && aStart > 0) {
            const fb = getTreeEntryCompletionTime(entryId);
            if (fb > 0 && Number.isFinite(fb) && fb >= aStart) aDone = fb;
          }
          if (entryId && msg.usage && (msg.usage.output || 0) > 0 && aStart > 0 && aDone - aStart >= 100) {
            setKnownStepSpeed(entryId, { output: msg.usage.output, durationSec: (aDone - aStart) / 1000, exact: true });
          }
        }
        turnUsage.stepCount++;
        let hasTool = false;
        let isTerminalAction = false;
        if (Array.isArray(msg.content)) {
          for (const b of msg.content) {
            if (b.type === "toolCall") {
              hasTool = true;
              const name = b.toolName || b.name || "tool";
              toolCounts[name] = (toolCounts[name] || 0) + 1;
              if (name === "select_quick_action" || name === "ask_user") isTerminalAction = true;
            }
          }
        }
        if (hasTool && !isTerminalAction) {
          turnUsage.toolStepCount++;
          if (entryId) toolEntryIds.push(entryId);
        }
        if (msg.usage) {
          turnUsage.input += msg.usage.input || 0;
          turnUsage.output += msg.usage.output || 0;
          turnUsage.cacheRead += msg.usage.cacheRead || 0;
          turnUsage.cacheWrite += msg.usage.cacheWrite || 0;
          turnUsage.totalTokens +=
            msg.usage.totalTokens ||
            (msg.usage.input || 0) + (msg.usage.output || 0) + (msg.usage.cacheRead || 0) + (msg.usage.cacheWrite || 0);
          if (msg.usage.cost && typeof msg.usage.cost.total === "number") turnUsage.cost += msg.usage.cost.total;
        }
        if (msg.stopReason === "aborted" || msg.stopReason === "error") lastAbortedAMsg = msg;
        else if (isAssistantTerminalMessage(msg)) {
          lastAMsg = msg;
          lastStepUsage = msg.usage || null;
          if (entryId) lastAEntryId = entryId;
          hasTerminalStop = true;
          lastAbortedAMsg = null;
        }
      } else if (msg.role === "toolResult" && (msg.toolName === "subagent" || msg.name === "subagent")) {
        const details = msg.details || msg.message?.details;
        if (details && Array.isArray(details.results)) {
          for (const r of details.results) {
            if (!r || !r.usage) continue;
            turnUsage.subagent.callCount++;
            const label = String(r.agent || "subagent");
            if (!turnUsage.subagent.agents.includes(label)) turnUsage.subagent.agents.push(label);
            turnUsage.subagent.input += r.usage.input || 0;
            turnUsage.subagent.output += r.usage.output || 0;
            turnUsage.subagent.cacheRead += r.usage.cacheRead || 0;
            turnUsage.subagent.cacheWrite += r.usage.cacheWrite || 0;
            turnUsage.subagent.totalTokens +=
              (r.usage.input || 0) + (r.usage.output || 0) + (r.usage.cacheRead || 0) + (r.usage.cacheWrite || 0);
          }
        }
      }
    }

    finalizeTurn(false);
    const activeSessionId = explicitSessionId || deps.getCurrentSessionId();
    if (activeSessionId) {
      if (initialUMsg && !hasTerminalStop) {
        const uTime = parseTime(initialUMsg.timestamp);
        if (uTime > 0) recordActiveTurnStart(activeSessionId, uTime, initialUMsg.id || null, true);
      } else if (hasTerminalStop && deps.isChatSessionRunning && !deps.isChatSessionRunning()) {
        clearActiveTurn(activeSessionId);
      }
    }
    runSyncAllDurationBadges();
    runSyncAllUsageBadges();
    syncAllModelSpeedBadges();
    deps.syncAllTaskToolAutoCollapse?.();
  }

  return {
    activeSessionTurns,
    knownStepSpeeds,
    liveStepSpeeds,
    recordActiveTurnStart,
    getActiveTurnStartTime,
    clearActiveTurn,
    handleModelSpeedStreamEvent,
    setKnownStepSpeed,
    getMessageEntryId,
    findUserMessages,
    findMessageMetricsHost,
    syncAllModelSpeedBadges,
    syncAllDurationBadges: runSyncAllDurationBadges,
    syncAllUsageBadges: runSyncAllUsageBadges,
    parseSessionData,
    getActiveTurnState: () => ({ activeTurnStartTime, activeTurnEntryId }),
  };
}

