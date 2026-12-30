/* eslint-disable @typescript-eslint/no-explicit-any */
export function installSessionViewLifecycleHandlers(deps: {
  onlyRouterPatch?: boolean;
  window?: any;
  document?: any;
  isDisposed: () => boolean;
  isLoginPage: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  isChatSessionRunning?: () => boolean;
  getCurrentSessionId: () => string | null;
  getActiveSessionId?: () => string | null;
  getObservedSessionId: () => string | null;
  setObservedSessionId: (sid: string | null) => void;
  setAutoLoadEarlierTriggered: (v: boolean) => void;
  getLastRecordedRunningState: () => boolean | null;
  setLastRecordedRunningState: (v: boolean | null) => void;
  notifyChatStreamingEnded?: () => void;
  scheduleCurrentSessionMetrics: (delayMs?: number) => void;
  refreshQuickActionSelection?: (force?: boolean) => Promise<any>;
  handleSessionSwitchLiveCleanup: () => void;
  syncAllTaskToolAutoCollapse: () => void;
  syncComposerMarkdownFormat?: () => void;
  syncComposerModes?: () => void;
  syncComposerQueuePanel?: () => void;
  scheduleTerminalSyncCheck?: (sid: string, opts?: any) => void;
  syncComposerDraftSessionContext?: () => void;
  saveCurrentComposerDraft?: () => void;
  scheduleDomSync?: (mode?: string) => void;
  refreshProjectInteractions?: () => void;
  syncSessionItemCompact?: () => void;
  syncMinimapEnhancements?: () => void;
  setProjectStatusMonitoring: (en: boolean) => void;
  setProjectStatusDisposed: (v: boolean) => void;
  syncProjectStatusIndicators?: () => void;
  removeProjectStatusIndicators?: () => void;
  clearHistorySyncWarning?: () => void;
  getSessionIdFromCurrentUrl?: () => string | null;
  markProjectCompletionRead?: (sid: string) => void;
  saveCurrentSessionScrollForReload?: () => void;
  addManagedListener: (t: any, ev: string, fn: any, opts?: any) => void;
  activeCleanups: Array<() => void>;
}) {
  const onlyRouterPatch = Boolean(deps.onlyRouterPatch);
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const doc = deps.document ?? (typeof document !== "undefined" ? document : null);

  function reconcileSessionViewLifecycle(reason = "event"): void {
    if (deps.isDisposed() || deps.isLoginPage()) return;
    const isRunning = Boolean(deps.isChatSessionRunning?.());
    const runningStateChanged = deps.getLastRecordedRunningState() !== isRunning;
    if (deps.getLastRecordedRunningState() && !isRunning) {
      deps.notifyChatStreamingEnded?.();
      deps.scheduleCurrentSessionMetrics(50);
      deps.scheduleCurrentSessionMetrics(300);
      if (deps.refreshQuickActionSelection && !win.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) {
        void deps.refreshQuickActionSelection(true);
      }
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
      deps.syncComposerMarkdownFormat?.();
      deps.syncComposerModes?.();
      deps.syncComposerQueuePanel?.();
      deps.scheduleCurrentSessionMetrics(300);
      if (sessionId && deps.scheduleTerminalSyncCheck) deps.scheduleTerminalSyncCheck(sessionId, { reason: "session_switch" });
    }
    deps.syncComposerDraftSessionContext?.();
    const isForeground = !doc || doc.visibilityState !== "hidden";
    if (isForeground && (sessionChanged || runningStateChanged || reason === "visibility" || reason === "state-change")) {
      deps.scheduleDomSync?.("full");
    }
  }

  if (!onlyRouterPatch) {
  deps.addManagedListener(win, "online", () => {
    deps.refreshProjectInteractions?.();
    const id = deps.getActiveSessionId?.() || deps.getCurrentSessionId();
    if (id && deps.scheduleTerminalSyncCheck) deps.scheduleTerminalSyncCheck(id, { reason: "online", force: true });
  });
  deps.addManagedListener(win, "resize", () => {
    deps.syncSessionItemCompact?.();
    deps.syncMinimapEnhancements?.();
  });
  deps.addManagedListener(win, "pi-native-session-data-change", (e: any) => {
    if (e?.detail?.sessionId === deps.getCurrentSessionId()) deps.scheduleCurrentSessionMetrics(0);
    reconcileSessionViewLifecycle("session-data");
  });
  deps.addManagedListener(win, "pi-enh-state-change", () => reconcileSessionViewLifecycle("state-change"));
  if (doc) {
    deps.addManagedListener(doc, "visibilitychange", () => {
      deps.setProjectStatusMonitoring(deps.isPluginEnabled("project-status-indicator"));
      if (doc.visibilityState === "visible") {
        deps.syncProjectStatusIndicators?.();
        const id = deps.getActiveSessionId?.() || deps.getCurrentSessionId();
        if (id && deps.scheduleTerminalSyncCheck) deps.scheduleTerminalSyncCheck(id, { reason: "visibility" });
        reconcileSessionViewLifecycle("visibility");
      }
    });
  }
  deps.addManagedListener(win, "pageshow", (e: any) => {
    if (e?.persisted) {
      if (!doc || doc.visibilityState !== "hidden") deps.setProjectStatusMonitoring(deps.isPluginEnabled("project-status-indicator"));
      const id = deps.getActiveSessionId?.() || deps.getCurrentSessionId();
      if (id && deps.scheduleTerminalSyncCheck) deps.scheduleTerminalSyncCheck(id, { reason: "pageshow" });
      if (!doc || doc.visibilityState !== "hidden") reconcileSessionViewLifecycle("pageshow");
    }
  });
  deps.addManagedListener(win, "pagehide", () => deps.setProjectStatusMonitoring(false));
  deps.activeCleanups.push(() => {
    deps.setProjectStatusDisposed(true);
    deps.setProjectStatusMonitoring(false);
    for (const k of [
      "__PI_ENH_CLEAR_SESSION_ATTENTION__",
      "__PI_ENH_MARK_LOCAL_ACTIVE_SESSION_ATTENTION__",
      "__PI_ENH_GET_EFFECTIVE_PROJECT_STATUS_ENTRY__",
      "__PI_ENH_ACKNOWLEDGE_SESSION_ERROR__",
      "__PI_ENH_GET_CURRENT_PROJECT_STATUS_KEY__",
      "__PI_ENH_GET_CURRENT_EFFECTIVE_STATUS__",
      "__PI_ENH_GET_PROJECT_STATUS_FOR_SUMMARY__",
      "__PI_ENH_GET_PROJECT_ACTIVITY__",
      "__PI_ENH_RUNNING_SNAPSHOT__",
    ]) {
      if (win[k]) delete win[k];
    }
    deps.removeProjectStatusIndicators?.();
  });
  deps.scheduleCurrentSessionMetrics(200);

  }
  let lastNativeHistoryUrl = win.location?.href || "";
  deps.addManagedListener(win, "popstate", () => {
    const currentUrl = win.location?.href || "";
    if (currentUrl === lastNativeHistoryUrl) return;
    lastNativeHistoryUrl = currentUrl;
    deps.clearHistorySyncWarning?.();
    deps.handleSessionSwitchLiveCleanup();
    deps.syncComposerMarkdownFormat?.();
    deps.syncComposerModes?.();
    deps.syncComposerQueuePanel?.();
    deps.syncComposerDraftSessionContext?.();
    deps.scheduleCurrentSessionMetrics(0);
    reconcileSessionViewLifecycle("popstate");
    try {
      const sid = deps.getSessionIdFromCurrentUrl?.();
      if (sid && deps.markProjectCompletionRead) {
        deps.markProjectCompletionRead(sid);
        deps.syncProjectStatusIndicators?.();
      }
      if (sid && deps.scheduleTerminalSyncCheck) deps.scheduleTerminalSyncCheck(sid, { reason: "session_switch" });
    } catch {}
  });
  deps.addManagedListener(win, "beforeunload", () => {
    deps.saveCurrentSessionScrollForReload?.();
    deps.saveCurrentComposerDraft?.();
  });
  deps.addManagedListener(win, "pagehide", () => {
    deps.saveCurrentSessionScrollForReload?.();
    deps.saveCurrentComposerDraft?.();
  });
  for (const method of ["pushState", "replaceState"]) {
    const original = win.history && win.history[method];
    if (typeof original !== "function" || original.__piEnhDurationWrapped) continue;
    const wrapped: any = function (this: any, ...args: any[]) {
      {
        let sameNativeUrl = false;
        try {
          const current = new URL(win.location.href);
          const next = new URL(args[2] == null ? current.href : args[2], current.href);
          sameNativeUrl = !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(current.pathname.replace(/^\/+|\/+$/g, "")) && next.href === current.href;
        } catch {}
        if (sameNativeUrl) return original.apply(this, args);
      }
      if (args.length >= 3 && typeof args[2] === "string") {
        try {
          const rawArg = args[2];
          const parsed = new URL(rawArg, win.location.href);
          const rawPath = parsed.pathname.replace(/^\/+|\/+$/g, "");
          if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawPath)) {
            if (!parsed.searchParams.has("session")) parsed.searchParams.set("session", rawPath);
            parsed.pathname = "/";
            args[2] = parsed.pathname + (parsed.search || "");
          } else if (rawArg.startsWith("?") && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(win.location.pathname.replace(/^\/+|\/+$/g, ""))) {
            args[2] = "/" + rawArg;
          }
        } catch {}
      }
      deps.clearHistorySyncWarning?.();
      deps.handleSessionSwitchLiveCleanup();
      const currentSidBefore = deps.getCurrentSessionId();
      deps.saveCurrentComposerDraft?.();
      const result = original.apply(this, args);
      lastNativeHistoryUrl = win.location?.href || "";
      deps.syncComposerDraftSessionContext?.();
      const newSessionId = deps.getCurrentSessionId();
      if (newSessionId && newSessionId !== currentSidBefore && deps.scheduleTerminalSyncCheck) {
        deps.scheduleTerminalSyncCheck(newSessionId, { reason: "session_switch" });
      }
      reconcileSessionViewLifecycle(method);
      deps.scheduleCurrentSessionMetrics(0);
      return result;
    };
    wrapped.__piEnhDurationWrapped = true;
    win.history[method] = wrapped;
    deps.activeCleanups.push(() => {
      if (win.history[method] === wrapped) win.history[method] = original;
    });
  }
  return { reconcileSessionViewLifecycle };
}


function cancelUnusedResponse(resp: any): void {
  try {
    if (resp && !resp.bodyUsed && typeof resp.body?.cancel === "function") {
      void resp.body.cancel().catch(() => {});
    }
  } catch {}
}

export async function handleUniversalCrossPlatformFileFetchImpl(
  input: any,
  init: any,
  urlStr: string,
  activeFetch: any,
  deps: { win?: any; originalWindowFetch?: any; viewerFileContentCache: Map<string, string> },
): Promise<any> {
  const baseOrigin = deps.win?.location?.origin || deps.win?.location?.href || "http://127.0.0.1:30141";
  let parsedUrl: URL;
  try { parsedUrl = new URL(urlStr, baseOrigin); } catch { return null; }
  if (!parsedUrl.pathname.startsWith("/api/files/")) return null;
  const rawPath = parsedUrl.pathname.slice("/api/files/".length), reqType = parsedUrl.searchParams.get("type") || "list";
  if (!rawPath || !["read", "meta", "download", "preview"].includes(reqType)) return null;
  let candidatePath = rawPath;
  try { candidatePath = decodeURIComponent(rawPath); } catch {}
  const clean = candidatePath.replace(/\\+/g, "/").replace(/\/+/g, "/").replace(/^\/+/, ""), candidatePaths: string[] = [];
  if (/^([a-zA-Z]:?)\//i.test(clean)) {
    const sub = clean.replace(/^[a-zA-Z]:?\//i, "").replace(/^\/+/, ""), fileName = sub.split("/").pop();
    if (/^Pi\//i.test(sub)) candidatePaths.push("workspace/" + sub.replace(/^Pi\//i, ""));
    else if (/^workspace\//i.test(sub)) candidatePaths.push("workspace/" + sub.replace(/^workspace\//i, ""));
    else candidatePaths.push("workspace/work/" + fileName, "workspace/" + sub, sub);
  } else if (clean.startsWith("Obsidian/") || clean.includes("/Obsidian/")) {
    candidatePaths.push("workspace/work/" + clean.split("/").pop(), clean);
  }
  const cacheRead = (resp: any) => {
    if (reqType === "read") {
      try {
        resp.clone().json().then((d: any) => {
          if (typeof d?.content === "string") {
            deps.viewerFileContentCache.set(candidatePath, d.content);
            deps.viewerFileContentCache.set(rawPath, d.content);
          }
        }).catch(() => {});
      } catch {}
    }
  };
  const nativeResp = await activeFetch(input, init);
  if (nativeResp && nativeResp.ok) { cacheRead(nativeResp); return nativeResp; }
  for (const cand of candidatePaths) {
    try {
      const mappedUrl = new URL(parsedUrl.toString());
      mappedUrl.pathname = "/api/files/" + cand.split("/").filter(Boolean).map(encodeURIComponent).join("/");
      mappedUrl.searchParams.delete("engine"); mappedUrl.searchParams.delete("executionEngine");
      if (mappedUrl.searchParams.get("sessionId")?.startsWith("codex:")) mappedUrl.searchParams.delete("sessionId");
      const mappedResp = await activeFetch(mappedUrl.toString(), init);
      if (mappedResp && mappedResp.ok) {
        cancelUnusedResponse(nativeResp);
        cacheRead(mappedResp);
        return mappedResp;
      }
      cancelUnusedResponse(mappedResp);
    } catch {}
  }
  if (/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|[a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+)[\\/]/.test(candidatePath) || /^(\\\\|\/\/)/.test(candidatePath) || candidatePath.includes("Obsidian")) {
    try {
      const rawFetch = deps.originalWindowFetch || (typeof fetch === "function" ? fetch : activeFetch);
      const bridgeResp = await rawFetch(`http://127.0.0.1:30149/read-file?path=${encodeURIComponent(candidatePath)}`, { method: "GET", mode: "cors" });
      if (bridgeResp?.ok) {
        const bd = await bridgeResp.json();
        if (bd?.ok) {
          const ext = candidatePath.split(".").pop()?.toLowerCase() || "", lang = bd.language || (ext === "yaml" || ext === "yml" ? "yaml" : ext === "json" ? "json" : "text");
          if (reqType === "read") {
            cancelUnusedResponse(nativeResp);
            deps.viewerFileContentCache.set(candidatePath, bd.content); deps.viewerFileContentCache.set(rawPath, bd.content);
            return new Response(JSON.stringify({ content: bd.content, nextOffset: bd.size, truncated: false, language: lang, size: bd.size }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          if (reqType === "meta") {
            cancelUnusedResponse(nativeResp);
            return new Response(JSON.stringify({ size: bd.size, language: lang, mime: "text/plain", previewKind: null }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
        }
      }
    } catch {}
  }
  return nativeResp;
}

export async function deduplicateHistoryPageImpl(url: string, response: any, deps: any) {
  if (!deps.isPluginEnabled("history-scroll-stability")) return response;
  try {
    const data = await response.clone().json(), context = data?.context;
    if (!Array.isArray(context?.messages) || !Array.isArray(context.entryIds) || context.messages.length !== context.entryIds.length) return response;
    const sid = deps.getCurrentSessionId();
    const params = new URLSearchParams(url.split("?")[1] || ""), scope = `${sid}:${params.get("leafId") || ""}`;
    if (deps.state.accepted?.scope !== scope) {
      const loaded = deps.win?.__PI_ENH_GET_HISTORY_STATE__?.();
      const ids = loaded?.sessionId === sid && Array.isArray(loaded.entryIds) ? loaded.entryIds : Array.from(deps.getChatScrollContainer()?.querySelectorAll("[data-entry-id]") || []).map((n: any) => n.getAttribute("data-entry-id"));
      deps.state.accepted = { scope, ids: new Set(ids), cursor: null, hasMore: true };
    }
    const st = deps.state.accepted, keep: number[] = [];
    context.entryIds.forEach((id: string, index: number) => { if (!st.ids.has(id)) { st.ids.add(id); keep.push(index); } });
    if (keep.length || !st.cursor) { st.cursor = context.oldestEntryId; st.hasMore = context.hasMore; } else if (context.hasMore === false) st.hasMore = false;
    if (keep.length === context.entryIds.length) return response;
    if (keep.length === 0 && context.hasMore) { st.cursor = context.oldestEntryId; return response; }
    const deduped = deps.createCachedResponse({ ...data, context: { ...context, messages: keep.map((i) => context.messages[i]), entryIds: keep.map((i) => context.entryIds[i]), oldestEntryId: st.cursor, hasMore: st.hasMore } }, response.headers, "HISTORY-DEDUP");
    cancelUnusedResponse(response);
    return deduped;
  } catch { return response; }
}

export function createDomSchedulerController(deps: any) {
  let domSyncFrameId: any = null, domSyncTimerId: any = null, domSyncScheduledUrgent = false, syncScheduled = false;
  let pendingDomSyncMode: string | null = null, streamingSettleTimerId: any = null, streamingWasActive = false, streamingFinalConvergencePending = false, lastDomSyncRunAt = 0;
  let chatObserver: MutationObserver | null = null, observedTarget: any = null;
  const STREAMING_SETTLE_DELAY_MS = deps.streamingSettleDelayMs ?? 180;
  const STREAMING_DOM_SYNC_THROTTLE_MS = deps.streamingThrottleMs ?? 320;
  const IDLE_DOM_SYNC_DEBOUNCE_MS = deps.idleDebounceMs ?? 90;
  const setTimer = (fn: any, ms: number) => (deps.setTimeoutFn ?? setTimeout)(fn, ms);
  const clrTimer = (id: any) => (deps.clearTimeoutFn ?? clearTimeout)(id);
  const reqRaf = () => deps.requestAnimationFrameFn ?? (typeof requestAnimationFrame === "function" ? requestAnimationFrame : null);
  const clrRaf = () => deps.cancelAnimationFrameFn ?? (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : null);
  const nowFn = () => (deps.nowFn ? deps.nowFn() : Date.now());

  function cancelPendingDomSyncSchedule(): void {
    const cRaf = clrRaf();
    if (domSyncFrameId !== null && typeof cRaf === "function") { try { cRaf(domSyncFrameId); } catch {} }
    if (domSyncTimerId !== null) { try { clrTimer(domSyncTimerId); } catch {} }
    domSyncFrameId = null; domSyncTimerId = null; domSyncScheduledUrgent = false; syncScheduled = false;
  }
  function armStreamingConvergenceWatcher(): void {
    if (deps.isDisposed()) return;
    if (streamingSettleTimerId !== null) { try { clrTimer(streamingSettleTimerId); } catch {} streamingSettleTimerId = null; }
    streamingSettleTimerId = setTimer(() => {
      streamingSettleTimerId = null;
      if (deps.isDisposed()) return;
      if (deps.isChatStreamingActive(deps.getChatContentContainer())) { if (streamingFinalConvergencePending) armStreamingConvergenceWatcher(); return; }
      streamingWasActive = false; deps.resetStreamingBurst();
      if (streamingFinalConvergencePending) { streamingFinalConvergencePending = false; scheduleDomSync("full", { urgent: true }); }
    }, STREAMING_SETTLE_DELAY_MS);
  }
  function notifyChatStreamingEnded(): void {
    if (deps.isDisposed()) return;
    deps.resetStreamingBurst();
    if (streamingSettleTimerId !== null) { try { clrTimer(streamingSettleTimerId); } catch {} streamingSettleTimerId = null; }
    if (streamingWasActive || streamingFinalConvergencePending) {
      streamingWasActive = false; streamingFinalConvergencePending = false; scheduleDomSync("full", { urgent: true });
      if (typeof deps.refreshQuickActionSelection === "function" && !deps.win?.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void deps.refreshQuickActionSelection(true);
    }
  }
  function scheduleDomSync(rawScope?: any, rawOptions?: any): void {
    if (deps.isDisposed()) return;
    const opts = rawScope && typeof rawScope === "object" ? rawScope : rawOptions || {};
    const requestedScope = typeof rawScope === "string" ? rawScope : rawScope?.scope;
    if (requestedScope === "none") return;
    const scopeToSchedule = requestedScope === "chat-text" ? "chat-text" : "full";
    const urgent = Boolean(opts.urgent);
    const streaming = !urgent && (opts.streaming === true || (opts.streaming !== false && deps.isChatStreamingActive()));
    if (pendingDomSyncMode === null || scopeToSchedule === "full") pendingDomSyncMode = scopeToSchedule;
    if (streaming) { streamingWasActive = true; streamingFinalConvergencePending = true; armStreamingConvergenceWatcher(); }
    if (deps.getIsMutatingInternally()) { deps.setHasDeferredSync(true); return; }
    if (urgent && !domSyncScheduledUrgent && (domSyncTimerId !== null || domSyncFrameId !== null)) cancelPendingDomSyncSchedule();
    syncScheduled = true;
    if (domSyncTimerId !== null || domSyncFrameId !== null) return;
    const runFlush = () => {
      domSyncFrameId = null; domSyncTimerId = null; domSyncScheduledUrgent = false; syncScheduled = false;
      let targetScope = pendingDomSyncMode || "full"; pendingDomSyncMode = null;
      if (deps.isDisposed()) return;
      if (streamingFinalConvergencePending && !deps.isChatStreamingActive()) {
        targetScope = "full"; streamingFinalConvergencePending = false; streamingWasActive = false;
        if (streamingSettleTimerId !== null) { try { clrTimer(streamingSettleTimerId); } catch {} streamingSettleTimerId = null; }
      }
      lastDomSyncRunAt = nowFn(); deps.runAllSyncOperations(targetScope);
    };
    const scheduleViaRaf = () => { domSyncTimerId = null; if (!deps.isDisposed()) { const r = reqRaf(); if (typeof r === "function") domSyncFrameId = r(runFlush); else runFlush(); } };
    if (urgent) { domSyncScheduledUrgent = true; scheduleViaRaf(); return; }
    if (streaming) {
      const elapsed = lastDomSyncRunAt > 0 ? Math.max(0, nowFn() - lastDomSyncRunAt) : STREAMING_DOM_SYNC_THROTTLE_MS;
      domSyncTimerId = setTimer(scheduleViaRaf, elapsed < STREAMING_DOM_SYNC_THROTTLE_MS ? Math.max(STREAMING_DOM_SYNC_THROTTLE_MS - elapsed, 120) : STREAMING_DOM_SYNC_THROTTLE_MS);
      return;
    }
    domSyncTimerId = setTimer(scheduleViaRaf, IDLE_DOM_SYNC_DEBOUNCE_MS);
  }
  function initChatObserver(): void {
    const d = deps.document;
    const Obs = deps.MutationObserverCtor ?? (typeof MutationObserver === "function" ? MutationObserver : null);
    if (chatObserver || typeof Obs !== "function" || !d) return;
    try {
      chatObserver = new Obs((mutations: any[]) => {
        if (deps.getIsMutatingInternally()) return;
        const container = deps.getChatContentContainer();
        if ((observedTarget === d.body || observedTarget === d.documentElement) && container && container !== observedTarget) {
          chatObserver?.disconnect(); chatObserver?.observe(container, { childList: true, subtree: true }); observedTarget = container;
        }
        const classified = deps.classifyChatMutations(mutations, container), streamingNow = deps.isChatStreamingActive(container);
        if (streamingNow && !classified.urgent) {
          streamingWasActive = true; streamingFinalConvergencePending = true; armStreamingConvergenceWatcher();
          if (classified.scope === "none" || classified.scope === "chat-text") return;
          scheduleDomSync(classified.scope, { streaming: true }); return;
        }
        if (!streamingNow && (streamingWasActive || streamingFinalConvergencePending)) { notifyChatStreamingEnded(); if (classified.scope === "none") return; }
        if (classified.scope === "none" || classified.scope === "chat-text") return;
        scheduleDomSync(classified.scope, { urgent: classified.urgent, streaming: false });
      });
      const container = deps.getChatContentContainer();
      observedTarget = container || d.body || d.documentElement;
      if (observedTarget) chatObserver?.observe(observedTarget, { childList: true, subtree: true });
    } catch {}
  }
  function cleanup(): void {
    cancelPendingDomSyncSchedule();
    if (streamingSettleTimerId !== null) { try { clrTimer(streamingSettleTimerId); } catch {} streamingSettleTimerId = null; }
    deps.setHasDeferredSync(false); pendingDomSyncMode = null; streamingFinalConvergencePending = false;
    streamingWasActive = false; deps.resetStreamingBurst();
    if (chatObserver) { try { chatObserver.disconnect(); } catch {} chatObserver = null; }
    observedTarget = null;
  }
  deps.activeCleanups.push(cleanup);
  return { cancelPendingDomSyncSchedule, armStreamingConvergenceWatcher, notifyChatStreamingEnded, scheduleDomSync, initChatObserver, isSyncScheduled: () => syncScheduled, getChatObserver: () => chatObserver };
}


export function recordSyncStepErrorImpl(syncOperationErrors: Map<string, any>, fnName: string, err: any): void {
  const eObj = err instanceof Error ? err : new Error(String(err || "Unknown sync error"));
  const sig = `${fnName}:${eObj.name}:${eObj.message}`, now = Date.now(), ex = syncOperationErrors.get(fnName);
  if (ex && ex.signature === sig && now - ex.lastLoggedAt < 10000) return;
  if (syncOperationErrors.size >= 50 && !syncOperationErrors.has(fnName)) {
    const k = syncOperationErrors.keys().next().value;
    if (k) syncOperationErrors.delete(k);
  }
  syncOperationErrors.set(fnName, { signature: sig, error: eObj, lastLoggedAt: now });
  console.error(`[Agent Web Plus Enhancements] Sync operation "${fnName}" failed:`, eObj);
}

export function syncSessionScrollTrackingImpl(deps: {
  state: { attached: boolean };
  win?: any;
  doc?: any;
  getCurrentSessionId: () => string | null;
  clearTerminalReconcileTimers?: (sid: string) => void;
  sessionMemoryCache?: Map<string, any>;
  addManagedListener: (t: any, e: string, h: any, o?: any) => void;
}): void {
  if (deps.state.attached || !deps.doc) return;
  deps.state.attached = true;
  const onCap = (ev: any) => {
    const t = ev?.target;
    if (!t?.closest || deps.win?.__PI_ENH_IS_SESSION_ACTION_CONTROL__?.(t)) return;
    const el = t.closest("[data-pi-enh-session-id], [data-session-id], [data-search-session-id], .pi-enh-session-row-host, .session-row");
    const tSid = el?.getAttribute("data-pi-enh-session-id") || el?.getAttribute("data-session-id") || el?.getAttribute("data-search-session-id");
    const cSid = deps.getCurrentSessionId();
    if (tSid && tSid !== cSid) {
      if (cSid) deps.clearTerminalReconcileTimers?.(cSid);
      try {
        const e = deps.sessionMemoryCache?.get?.(tSid);
        if (e && e.needsFreshSync && !e.isRunning) { e._lastRevalidatedAt = 0; e._skipNextRevalidationUntil = 0; }
      } catch {}
    }
  };
  deps.addManagedListener(deps.doc, "pointerdown", onCap, { capture: true, passive: true });
  deps.addManagedListener(deps.doc, "click", onCap, { capture: true, passive: true });
}

export function createSessionMetricsFetcher(deps: {
  win?: any;
  isDisposed: () => boolean;
  isLoginPage: () => boolean;
  isMobileEnvironment: () => boolean;
  getCurrentSessionId: () => string | null;
  setObservedSessionId: (sid: string | null) => void;
  getSessionMemoryCache: () => Map<string, any> | undefined;
  getInFlightSessionDetailRequests: () => Map<string, Promise<any>> | undefined;
  findCompatibleSessionDetail: (entry: any, url: string) => any;
  parseSessionData: (data: any, sid: string) => void;
  addManagedTimeout: (fn: () => void, ms: number) => any;
  clearManagedTimeout: (t: any) => void;
  fetch?: typeof fetch;
}) {
  let token = 0, timer: any = null, abortCtrl: AbortController | null = null, lastNativeInput: any = null;
  const hasCompleteTurnStart = (m: any[]) => {
    if (!m || !m.length) return false;
    const idx = m.findIndex((x) => x.role === "user");
    if (idx <= 0) return idx === 0;
    const p = m[idx - 1];
    return p.role !== "toolResult" && !(p.role === "assistant" && p.stopReason === "toolUse");
  };
  async function fetchSessionDataWithTurnStart(sessionId: string, signal?: AbortSignal): Promise<any> {
    if (signal?.aborted || deps.isDisposed()) return null;
    const opts = "deferThinking=1&deferMedia=1&metricsOnly=1", enc = encodeURIComponent(sessionId);
    const memEntry = deps.getSessionMemoryCache()?.get(sessionId);
    const memHit = memEntry && !memEntry.isRunning && !memEntry.needsFreshSync && !memEntry.hasPendingAgentEnd
      ? deps.findCompatibleSessionDetail(memEntry, `/api/sessions/${enc}?deferThinking=1&deferMedia=1&tail=1000`)
      : null;
    const nativeReader = deps.win?.__PI_WEB_GET_RESIDENT_SESSION_DATA__;
    if (sessionId.startsWith("codex:") && typeof nativeReader !== "function") return null;
    let data = typeof nativeReader === "function" ? nativeReader(sessionId) : null;
    if (typeof nativeReader === "function" && !data) return null;
    const nativeInput = data ? { sessionId, messages: data.context?.messages, entryIds: data.context?.entryIds, tree: data.tree } : null;
    if (nativeInput && lastNativeInput?.sessionId === sessionId && lastNativeInput.messages === nativeInput.messages && lastNativeInput.entryIds === nativeInput.entryIds && lastNativeInput.tree === nativeInput.tree) return null;
    if (!data) {
      const inFlight = deps.getInFlightSessionDetailRequests();
      if (memHit?.data?.context?.messages?.length) data = memHit.data;
      else if (inFlight?.has(sessionId)) data = await inFlight.get(sessionId);
      if (!data) {
        const fetchFn = deps.fetch ?? fetch;
        const r = await fetchFn(`/api/sessions/${enc}?${opts}&tail=1000`, signal ? { signal } : undefined);
        if (signal?.aborted || deps.isDisposed() || !r?.ok) return null;
        data = await r.json();
      }
    }
    if (signal?.aborted || deps.isDisposed()) return null;
    let ctx = data?.context, pages = 0;
    if (sessionId.startsWith("codex:") && ctx?.hasMore && (!hasCompleteTurnStart(ctx.messages) || ctx.messages?.[0]?.role === "user")) return null;
    while (ctx?.hasMore && (!hasCompleteTurnStart(ctx.messages) || ctx.messages?.[0]?.role === "user") && ctx.oldestEntryId && pages < 10) {
      if (signal?.aborted || deps.isDisposed()) return null;
      const fetchFn = deps.fetch ?? fetch;
      const or = await fetchFn(`/api/sessions/${enc}/context?${opts}&before=${encodeURIComponent(ctx.oldestEntryId)}&tail=1000`, signal ? { signal } : undefined);
      if (signal?.aborted || deps.isDisposed() || !or?.ok) break;
      const od = await or.json();
      if (signal?.aborted || deps.isDisposed() || !od?.context?.messages?.length) break;
      ctx = { ...ctx, messages: [...od.context.messages, ...ctx.messages], entryIds: [...(od.context.entryIds || []), ...(ctx.entryIds || [])], oldestEntryId: od.context.oldestEntryId, hasMore: od.context.hasMore };
      data = { ...data, context: ctx };
      pages += 1;
    }
    if (signal?.aborted || deps.isDisposed()) return null;
    if (nativeInput && deps.getCurrentSessionId() === sessionId) lastNativeInput = nativeInput;
    return data;
  }
  function fetchCurrentSessionMetrics(signal?: AbortSignal) {
    if (deps.isDisposed() || deps.isLoginPage()) return;
    try {
      const sid = deps.getCurrentSessionId();
      deps.setObservedSessionId(sid || null);
      if (sid) return fetchSessionDataWithTurnStart(sid, signal).then((d) => { if (!signal?.aborted && !deps.isDisposed() && d && deps.getCurrentSessionId() === sid) deps.parseSessionData(d, sid); }).catch(() => {});
    } catch {}
  }
  function scheduleCurrentSessionMetrics(delay = 0): void {
    const myTok = ++token;
    try { abortCtrl?.abort(); } catch {}
    abortCtrl = null;
    if (timer !== null) { try { deps.clearManagedTimeout(timer); } catch {} timer = null; }
    const t = deps.addManagedTimeout(() => {
      if (timer === t) timer = null;
      if (myTok !== token || deps.isDisposed()) return;
      const c = typeof AbortController === "function" ? new AbortController() : null;
      abortCtrl = c;
      Promise.resolve(fetchCurrentSessionMetrics(c?.signal)).finally(() => { if (abortCtrl === c) abortCtrl = null; });
    }, deps.isMobileEnvironment() ? Math.max(500, delay) : delay);
    timer = t;
  }
  return { scheduleCurrentSessionMetrics, fetchCurrentSessionMetrics, fetchSessionDataWithTurnStart, getAbortController: () => abortCtrl };
}

export function manageCodeScanGuard(action: "start" | "stop", doc?: any): void {
  const d = doc || (typeof document !== "undefined" ? document : null);
  if (!d) return;
  const MARKER = "data-pi-code-scan-guard";
  const ATTRS: Record<string, string> = { translate: "no", spellcheck: "false", autocorrect: "off", autocapitalize: "off" };
  if (action === "stop") {
    for (const el of d.querySelectorAll(`[${MARKER}]`)) {
      let prev: Record<string, any> = {};
      try { prev = JSON.parse(el.getAttribute(MARKER) || "{}"); } catch {}
      for (const k of Object.keys(ATTRS)) { if (prev[k] == null) el.removeAttribute(k); else el.setAttribute(k, prev[k]); }
      el.removeAttribute(MARKER);
    }
    return;
  }
  const r = d.body || d.documentElement;
  if (!r) return;
  const protect = (el: any) => {
    if (!el || el.getAttribute?.("data-pi-native-code-guard") === "true" || el.closest?.('[data-pi-native-code-guard="true"]')) return;
    if (!el.hasAttribute(MARKER)) {
      const prev: Record<string, any> = {};
      for (const k of Object.keys(ATTRS)) prev[k] = el.getAttribute(k);
      el.setAttribute(MARKER, JSON.stringify(prev));
    }
    for (const [k, v] of Object.entries(ATTRS)) if (el.getAttribute(k) !== v) el.setAttribute(k, v);
    el.classList?.add("notranslate");
  };
  if (r.matches?.("pre, code, pre code, .markdown-body pre, .markdown-body code")) protect(r);
  for (const el of r.querySelectorAll("pre, code, .markdown-body pre, .markdown-body code")) protect(el);
}


