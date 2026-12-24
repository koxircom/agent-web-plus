/* eslint-disable @typescript-eslint/no-explicit-any */
import { insertDurationBadge } from "./chat-metrics-runtime.ts";
import { isRestrictedMemberClient } from "../web-user-client.ts";
import { setStopwatchBadgeContent } from "../stopwatch-icon.ts";

export const PI_AGENT_UPDATE_STORAGE_KEY = "pi_enh_agent_update_cache_v2";
export const PI_AGENT_UPDATE_CACHE_TTL = 6 * 3600 * 1000;
export const PI_AGENT_OFFICIAL_REPO = "https://github.com/earendil-works/pi";

export function parseSemVer(v: any): [number, number, number] | null {
  const m = v ? /^(\d+)\.(\d+)\.(\d+)/.exec(String(v).replace(/^v/i, "").trim()) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewerSemVer(latest: any, current: any): boolean {
  const l = parseSemVer(latest);
  const c = parseSemVer(current);
  if (!l || !c) return false;
  for (let i = 0; i < 3; i++) {
    if (l[i] > c[i]) return true;
    if (l[i] < c[i]) return false;
  }
  return false;
}

export function getPiAgentUpdateState(winArg?: any, storageArg?: any, storageKey = PI_AGENT_UPDATE_STORAGE_KEY, cacheTtl = PI_AGENT_UPDATE_CACHE_TTL) {
  const win = winArg ?? (typeof window !== "undefined" ? window : ({} as any));
  const storage = storageArg ?? (typeof localStorage !== "undefined" ? localStorage : null);
  const currentVer = typeof win.__PI_OFFICIAL_AGENT_VERSION__ === "string" ? win.__PI_OFFICIAL_AGENT_VERSION__.trim() || null : null;
  if (!win.__PI_AGENT_UPDATE_STATE__) {
    win.__PI_AGENT_UPDATE_STATE__ = {
      currentVersion: currentVer,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: `${PI_AGENT_OFFICIAL_REPO}/releases`,
      checkedAt: 0,
      isChecking: false,
      error: null,
    };
    try {
      const raw = storage?.getItem?.(storageKey);
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached && cached.latestVersion && cached.checkedAt) {
          if (Date.now() - cached.checkedAt <= cacheTtl && cached.currentVersion === currentVer) {
            win.__PI_AGENT_UPDATE_STATE__.latestVersion = cached.latestVersion;
            win.__PI_AGENT_UPDATE_STATE__.updateAvailable = Boolean(cached.updateAvailable);
            win.__PI_AGENT_UPDATE_STATE__.releaseUrl = cached.releaseUrl || `${PI_AGENT_OFFICIAL_REPO}/releases/tag/v${cached.latestVersion}`;
            win.__PI_AGENT_UPDATE_STATE__.checkedAt = cached.checkedAt;
          }
        }
      }
    } catch {}
  }
  return win.__PI_AGENT_UPDATE_STATE__;
}

let piAgentCheckInFlight: Promise<any> | null = null;
let piAgentCheckInFlightIncludesUpstream = false;

export async function checkPiAgentUpdate(force = false, scheduleDomSync?: () => void): Promise<any> {
  const state = getPiAgentUpdateState();
  if (piAgentCheckInFlight) {
    return !force || piAgentCheckInFlightIncludesUpstream ? piAgentCheckInFlight : piAgentCheckInFlight.then(() => checkPiAgentUpdate(true, scheduleDomSync));
  }
  if (!force && state.checkedAt && Date.now() - state.checkedAt <= PI_AGENT_UPDATE_CACHE_TTL) return state;
  state.isChecking = true;
  state.error = null;
  piAgentCheckInFlightIncludesUpstream = Boolean(force);
  piAgentCheckInFlight = (async () => {
    try {
      if (await isRestrictedMemberClient()) {
        state.checkedAt = Date.now();
        return;
      }
      let latestVer: string | null = null;
      const readVer = async (url: string, ms: number, pick: (j: any) => string, headers?: Record<string, string>) => {
        try {
          const ctrl = new AbortController();
          const tid = setTimeout(() => ctrl.abort(), ms);
          const resp = await fetch(url, { signal: ctrl.signal, cache: "no-store", ...(headers ? { headers } : {}) });
          clearTimeout(tid);
          if (resp?.ok) {
            const v = pick(await resp.json());
            if (v && (!latestVer || isNewerSemVer(v, latestVer))) latestVer = v;
          }
        } catch {}
      };
      await readVer("/api/pi-update?cachedOnly=1", 2000, (j) => (typeof j?.latestVersion === "string" ? j.latestVersion.trim() : ""));
      if (force) {
        await readVer("https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest", 4000, (j) => (typeof j?.version === "string" ? j.version.trim() : ""));
        await readVer(
          "https://api.github.com/repos/earendil-works/pi/releases/latest",
          4000,
          (j) => (typeof j?.tag_name === "string" ? j.tag_name.replace(/^v/i, "").trim() : ""),
          { Accept: "application/vnd.github.v3+json" },
        );
      }
      state.checkedAt = Date.now();
      if (latestVer) {
        state.latestVersion = latestVer;
        state.updateAvailable = isNewerSemVer(latestVer, state.currentVersion);
        state.releaseUrl = `${PI_AGENT_OFFICIAL_REPO}/releases/tag/v${latestVer}`;
        try {
          localStorage.setItem(
            PI_AGENT_UPDATE_STORAGE_KEY,
            JSON.stringify({
              currentVersion: state.currentVersion,
              latestVersion: state.latestVersion,
              updateAvailable: state.updateAvailable,
              releaseUrl: state.releaseUrl,
              checkedAt: state.checkedAt,
            }),
          );
        } catch {}
      }
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err);
      state.checkedAt = Date.now();
    } finally {
      state.isChecking = false;
      piAgentCheckInFlight = null;
      piAgentCheckInFlightIncludesUpstream = false;
      if (state.latestVersion) scheduleDomSync?.();
      try {
        window.dispatchEvent(new CustomEvent("pi-agent-update-state-change"));
      } catch {}
    }
    return state;
  })();
  return piAgentCheckInFlight;
}

export function setupExclusiveMediaPlayback(deps: {
  addManagedListener: (t: any, e: string, fn: any, opts?: any) => void;
  activeCleanups: Array<() => void>;
  isDisposed: () => boolean;
}): void {
  if (typeof window === "undefined" || deps.isDisposed() || (window as any).__PI_ENH_EXCLUSIVE_MEDIA_SETUP__) return;
  (window as any).__PI_ENH_EXCLUSIVE_MEDIA_SETUP__ = true;
  deps.addManagedListener(
    window,
    "play",
    (event: any) => {
      if ((window as any).__PI_NATIVE_EXCLUSIVE_MEDIA_OWNER__ === true) return;
      const activeMedia = event.target;
      if (!activeMedia || (activeMedia.tagName !== "AUDIO" && activeMedia.tagName !== "VIDEO")) return;
      const allMedia = document.querySelectorAll("audio, video");
      for (let i = 0; i < allMedia.length; i++) {
        const media = allMedia[i] as HTMLMediaElement;
        if (media !== activeMedia && !media.paused) {
          try { media.pause(); } catch {}
        }
      }
    },
    true,
  );
  deps.activeCleanups.push(() => {
    delete (window as any).__PI_ENH_EXCLUSIVE_MEDIA_SETUP__;
  });
}


export function initSidebarObserverController(deps: {
  document?: any;
  MutationObserverCtor?: any;
  isMutatingInternally: () => boolean;
  hasRelevantSidebarStructureChange: (mutations: any[]) => boolean;
  scheduleSidebarRowsSync: () => void;
  activeCleanups: Array<() => void>;
  onFrameTimers?: () => { cancel: () => void };
}) {
  const doc = deps.document ?? (typeof document !== "undefined" ? document : null);
  const Obs = deps.MutationObserverCtor ?? (typeof MutationObserver === "function" ? MutationObserver : null);
  if (!Obs || !doc) return { observer: null, target: null };
  let sidebarObserver: any = null;
  let sidebarObservedTarget: any = null;
  try {
    sidebarObserver = new Obs((mutations: any[]) => {
      if (((deps as any).isMutatingInternally ?? (deps as any).getIsMutatingInternally)?.()) return;
      if (sidebarObservedTarget === doc.documentElement || sidebarObservedTarget === doc.body) {
        const sidebarRoot = doc.querySelector(".sidebar-container");
        if (sidebarRoot && sidebarRoot !== sidebarObservedTarget) {
          try {
            sidebarObserver.disconnect();
            sidebarObserver.observe(sidebarRoot, { childList: true, subtree: true });
            sidebarObservedTarget = sidebarRoot;
          } catch {}
        }
      }
      if (deps.hasRelevantSidebarStructureChange(mutations) && !((deps as any).isMutatingInternally ?? (deps as any).getIsMutatingInternally)?.()) {
        deps.scheduleSidebarRowsSync();
      }
    });
    const root = doc.querySelector(".sidebar-container") || doc.documentElement || doc.body;
    if (root) {
      sidebarObservedTarget = root;
      sidebarObserver.observe(root, { childList: true, subtree: true });
      deps.activeCleanups.push(() => {
        deps.onFrameTimers?.().cancel();
        if (sidebarObserver) {
          try { sidebarObserver.disconnect(); } catch {}
          sidebarObserver = null;
        }
        sidebarObservedTarget = null;
      });
    }
  } catch {}
  return { observer: sidebarObserver, getObserver: () => sidebarObserver, target: sidebarObservedTarget, getObservedTarget: () => sidebarObservedTarget };
}

export function createLiveStopwatchController(deps: {
  window?: any;
  document?: any;
  isPluginEnabled: (id: string) => boolean;
  getCurrentSessionId: () => string | null;
  findUserMessages: () => any[];
  findActiveStopButton: () => any;
  findComposerTextarea: () => any;
  getComposerEffectivePlaceholder: (ta: any) => string;
  isRunningPlaceholderText: (ph: string) => boolean;
  isComposerIndicatingRunning: () => boolean;
  isComposerExplicitlyIdle: () => boolean;
  isServerRunningForSession: (sid: string) => boolean;
  isSessionTerminallySettled: (sid: string | null) => boolean;
  getProjectStatusModel: () => any;
  getActiveTurnStartTime: (sid: string | null) => number | null;
  recordActiveTurnStart: (sid: string | null, t: number, entryId: string | null, auth: boolean) => void;
  clearActiveTurn: (sid: string | null) => void;
  scheduleCurrentSessionMetrics: (delay: number) => void;
  formatSec: (sec: number) => string;
  getMessageEntryId: (el: any) => string | null;
  knownTurnMetrics: Map<string, any>;
  setKnownTurnMetric: (id: string, m: any) => void;
  insertDurationBadge: (msg: any, finalSec: number, q: number, tools: any, start: number, end: number) => void;
  syncAllModelSpeedBadges: () => void;
  hasActiveAskUserOnScreen: () => boolean;
  isCurrentSessionInAttention: (sid: string | null) => boolean;
  notifyChatStreamingEnded: () => void;
  getState: () => { activeTurnStartTime: number | null; activeTurnEntryId: string | null; wasRunning: boolean; notRunningConsecutiveTicks: number };
  setState: (patch: Partial<{ activeTurnStartTime: number | null; activeTurnEntryId: string | null; wasRunning: boolean; notRunningConsecutiveTicks: number }>) => void;
}) {
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const doc = deps.document ?? (typeof document !== "undefined" ? document : ({} as any));
  let lastTrackedLiveSessionId: string | null = null;
  let hasLiveStopwatchDom = false;

  function clearLiveStopwatchDom(): void {
    if (!hasLiveStopwatchDom || !doc.querySelectorAll) {
      hasLiveStopwatchDom = false;
      return;
    }
    hasLiveStopwatchDom = false;
    for (const timer of doc.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer')) timer.remove();
  }

  function isElementVisibleForLiveTimer(el: any): boolean {
    if (!el) return false;
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      if (cur.hasAttribute?.("hidden") || cur.hasAttribute?.("data-pi-enh-orphan-grouped")) return false;
      if (cur.style && (cur.style.display === "none" || cur.style.visibility === "hidden")) return false;
      if (typeof win.getComputedStyle === "function") {
        try {
          const cs = win.getComputedStyle(cur);
          if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
        } catch {}
      }
    }
    return true;
  }

  function isCompletedAssistantMsg(m: any): boolean {
    if (!m) return true;
    if (m.querySelector?.('[data-pi-enh-message-metrics-host="true"] .pi-enh-duration-badge')) return true;
    const entryId = deps.getMessageEntryId(m);
    return Boolean(entryId && deps.knownTurnMetrics.has(entryId));
  }

  function handleSessionSwitchLiveCleanup(): void {
    deps.setState({ activeTurnStartTime: null, activeTurnEntryId: null, wasRunning: false, notRunningConsecutiveTicks: 0 });
    clearLiveStopwatchDom();
  }

  function isCurrentEmptySession(): boolean {
    try {
      const brandLogo = doc.querySelector?.('img[data-pi-brand-logo], img[src*="apple-touch-icon"]');
      if (brandLogo && isElementVisibleForLiveTimer(brandLogo)) return true;
      if (deps.findUserMessages().length > 0) return false;
      if (typeof doc.querySelector === "function"
        ? doc.querySelector("div[data-message-role]")
        : (doc.querySelectorAll && (doc.querySelectorAll('div[data-message-role="assistant"]').length > 0 || doc.querySelectorAll("div[data-message-role]").length > 0))) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  function isLiveRunning(sessionId?: string | null): boolean {
    const currentSid = deps.getCurrentSessionId();
    const sid = sessionId || currentSid;
    const isCurrent = !sid || !currentSid || sid === currentSid;
    if (isCurrent && isCurrentEmptySession()) {
      win.__PI_ENH_LAST_RUNNING_REASON__ = "empty new session is idle";
      return false;
    }
    if (deps.isSessionTerminallySettled(sid)) {
      win.__PI_ENH_LAST_RUNNING_REASON__ = "terminally settled protected";
      return false;
    }
    if (isCurrent) {
      const stopBtn = deps.findActiveStopButton();
      if (stopBtn) {
        win.__PI_ENH_LAST_RUNNING_REASON__ = "active stop button: " + (stopBtn.outerHTML || stopBtn.textContent);
        return true;
      }
      const textarea = deps.findComposerTextarea();
      if (textarea) {
        const ph = deps.getComposerEffectivePlaceholder(textarea);
        if (deps.isRunningPlaceholderText(ph)) {
          win.__PI_ENH_LAST_RUNNING_REASON__ = "textarea placeholder: " + ph;
          return true;
        }
      }
      if (deps.isComposerIndicatingRunning()) {
        win.__PI_ENH_LAST_RUNNING_REASON__ = "composer running controls";
        return true;
      }
      if (typeof doc.querySelector === "function"
        ? doc.querySelector(".chat-content .animate-spin")
        : Array.from(doc.querySelectorAll?.(".animate-spin") || []).some((el: any) => Boolean(el.closest?.(".chat-content")))) {
        win.__PI_ENH_LAST_RUNNING_REASON__ = "animate-spin in chat";
        return true;
      }
      if (deps.isComposerExplicitlyIdle()) {
        win.__PI_ENH_LAST_RUNNING_REASON__ = "composer explicitly idle";
        return false;
      }
    }
    if (sid) {
      if (deps.isServerRunningForSession(sid)) {
        win.__PI_ENH_LAST_RUNNING_REASON__ = "server runningSessionIds / projectStatusModel running";
        return true;
      }
      const psm = deps.getProjectStatusModel();
      if (psm?.health?.().state === "live" && psm?.entry) {
        const st = psm.entry(sid);
        if (["ended", "completed", "idle", "stopped"].includes(st?.execution) || ["completed", "idle", "stopped", "interrupted"].includes(st?.status)) {
          win.__PI_ENH_LAST_RUNNING_REASON__ = "projectStatusModel idle/completed";
          return false;
        }
      }
    }
    win.__PI_ENH_LAST_RUNNING_REASON__ = "default false";
    return false;
  }

  function tickLiveDuration(): void {
    if (doc.hidden) return;
    if (!deps.isPluginEnabled("live-stopwatch")) {
      clearLiveStopwatchDom();
      return;
    }
    const currentSessionId = deps.getCurrentSessionId();
    if (lastTrackedLiveSessionId !== currentSessionId) {
      lastTrackedLiveSessionId = currentSessionId;
      handleSessionSwitchLiveCleanup();
    }
    const st = deps.getState();
    if (
      !st.wasRunning &&
      !hasLiveStopwatchDom &&
      !deps.getActiveTurnStartTime(currentSessionId) &&
      !(currentSessionId && deps.isServerRunningForSession(currentSessionId)) &&
      !deps.findActiveStopButton() &&
      !deps.isComposerIndicatingRunning() &&
      !(typeof doc.querySelector === "function" && doc.querySelector(".chat-content .animate-spin"))
    ) {
      return;
    }
    if (isCurrentEmptySession()) {
      handleSessionSwitchLiveCleanup();
      return;
    }
    if (isLiveRunning(currentSessionId)) {
      deps.setState({ notRunningConsecutiveTicks: 0 });
      let turnStartTime = deps.getActiveTurnStartTime(currentSessionId);
      if (!turnStartTime) {
        turnStartTime = Date.now();
        deps.recordActiveTurnStart(currentSessionId, turnStartTime, null, false);
        deps.scheduleCurrentSessionMetrics(100);
      }
      deps.setState({ activeTurnStartTime: turnStartTime });
      if (!st.wasRunning) deps.setState({ wasRunning: true, activeTurnEntryId: null });
      const timeStr = deps.formatSec(Math.max(0, (Date.now() - turnStartTime) / 1000));
      const userMsgs = deps.findUserMessages();
      const lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;
      const assistantMsgs = doc.querySelectorAll ? doc.querySelectorAll('div[data-message-role="assistant"]') : [];
      const activeAssistantMsgs: any[] = [];
      let hasCompletedAssistantAfterLastUser = false;
      for (let i = 0; i < assistantMsgs.length; i++) {
        const m = assistantMsgs[i];
        if (!isElementVisibleForLiveTimer(m)) continue;
        const isFollowing = !lastUserMsg
          ? i === assistantMsgs.length - 1
          : typeof lastUserMsg.compareDocumentPosition === "function"
            ? (() => {
                const p = lastUserMsg.compareDocumentPosition(m);
                return !(p & 2) && !(p & 1) && m !== lastUserMsg;
              })()
            : true;
        if (isFollowing) {
          if (isCompletedAssistantMsg(m)) {
            const eid = deps.getMessageEntryId(m);
            const hasTerm = Boolean(eid && deps.knownTurnMetrics.has(eid));
            if (hasTerm || !m.querySelector?.('[data-pi-enh-tool-card="true"], [data-pi-enh-tool-card]')) {
              hasCompletedAssistantAfterLastUser = true;
            }
          } else {
            activeAssistantMsgs.push(m);
          }
        }
      }
      let currentMsg: any = null;
      let metricsHost: any = null;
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
      deps.syncAllModelSpeedBadges();
      if (metricsHost && !metricsHost.hasAttribute("data-pi-native-live-timer-owner")) {
        const entryIdVal = currentMsg ? deps.getMessageEntryId(currentMsg) || null : null;
        deps.setState({ activeTurnEntryId: entryIdVal });
        let liveBadge = metricsHost.querySelector(".pi-enh-live-timer") || doc.querySelector?.('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer');
        if (!liveBadge) {
          liveBadge = doc.createElement("span");
          liveBadge.className = "pi-enh-live-timer";
          Object.assign(liveBadge.style, {
            fontSize: "11px", color: "var(--accent, #38bdf8)", display: "inline-flex", alignItems: "center", gap: "3px", whiteSpace: "nowrap", flexShrink: "0", fontWeight: "500",
          });
        }
        if (liveBadge.parentElement !== metricsHost) metricsHost.appendChild(liveBadge);
        const liveMarginTop =
          metricsHost.getAttribute("data-pi-enh-message-role") === "assistant" && metricsHost.getAttribute("data-pi-enh-message-compact") === "true"
            ? "4px"
            : "0px";
        if (liveBadge.style.marginTop !== liveMarginTop) liveBadge.style.marginTop = liveMarginTop;
        const liveText = `运行中 ${timeStr}`;
        hasLiveStopwatchDom = true;
        setStopwatchBadgeContent(doc, liveBadge, liveText, 14);
        for (const timer of doc.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer')) {
          if (timer !== liveBadge) timer.remove();
        }
      } else {
        clearLiveStopwatchDom();
      }
    } else {
      clearLiveStopwatchDom();
      if (st.wasRunning) {
        if (deps.hasActiveAskUserOnScreen() || deps.isCurrentSessionInAttention(currentSessionId)) return;
        const nextTicks = st.notRunningConsecutiveTicks + 1;
        deps.setState({ notRunningConsecutiveTicks: nextTicks });
        if (nextTicks < 2) return;
        const turnStartTime = deps.getActiveTurnStartTime(currentSessionId) || st.activeTurnStartTime;
        if (turnStartTime) {
          const finalSec = Math.max(1, Math.round(Math.max(0, (Date.now() - turnStartTime) / 1000)));
          const assistantMsgs = doc.querySelectorAll('div[data-message-role="assistant"]');
          const userMsgs = deps.findUserMessages();
          const lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;
          let targetMsg: any = null;
          for (let i = assistantMsgs.length - 1; i >= 0; i--) {
            const cand = assistantMsgs[i];
            if (!lastUserMsg) {
              if (!isCompletedAssistantMsg(cand)) targetMsg = cand;
              break;
            }
            if (typeof lastUserMsg.compareDocumentPosition !== "function" || (!(lastUserMsg.compareDocumentPosition(cand) & 2) && cand !== lastUserMsg)) {
              targetMsg = cand;
              break;
            }
          }
          if (!targetMsg && st.activeTurnEntryId) {
            targetMsg = doc.querySelector(`div[data-message-role="assistant"][data-entry-id="${st.activeTurnEntryId}"]`);
          }
          if (!targetMsg && !lastUserMsg) {
            for (let i = assistantMsgs.length - 1; i >= 0; i--) {
              if (!isCompletedAssistantMsg(assistantMsgs[i])) {
                targetMsg = assistantMsgs[i];
                break;
              }
            }
          }
          if (targetMsg && lastUserMsg && typeof lastUserMsg.compareDocumentPosition === "function" && (lastUserMsg.compareDocumentPosition(targetMsg) & 2)) {
            targetMsg = null;
          }
          if (targetMsg && isCompletedAssistantMsg(targetMsg)) targetMsg = null;
          if (targetMsg) {
            targetMsg.querySelector?.('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer')?.remove();
            deps.insertDurationBadge(targetMsg, finalSec, 0, {}, turnStartTime, Date.now());
            if (st.activeTurnEntryId) {
              deps.setKnownTurnMetric(st.activeTurnEntryId, { totalSec: finalSec, queueSec: 0, toolCounts: {}, uTime: turnStartTime, aTime: Date.now() });
            }
          }
          deps.clearActiveTurn(currentSessionId);
          deps.setState({ activeTurnStartTime: null, activeTurnEntryId: null });
          clearLiveStopwatchDom();
          deps.scheduleCurrentSessionMetrics(600);
        }
        deps.setState({ wasRunning: false, notRunningConsecutiveTicks: 0 });
        deps.notifyChatStreamingEnded();
      } else {
        deps.setState({ notRunningConsecutiveTicks: 0 });
        const strayTimers = doc.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer');
        if (strayTimers.length > 0) strayTimers.forEach((el: any) => el.remove());
      }
    }
  }

  return {
    clearLiveStopwatchDom,
    handleSessionSwitchLiveCleanup,
    isLiveRunning,
    tickLiveDuration,
  };
}


