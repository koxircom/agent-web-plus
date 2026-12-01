import {
  buildEnhancementSyncUrl,
  buildSessionSyncAnchors,
  hasSessionDataChanged,
  reconcileEnhancementSyncPayload,
  type SessionSyncData,
  type SessionSyncPayload,
} from "./native-session-sync-helpers";

export const RECONCILE_INTERVALS = [
  120, 220, 350, 500, 750, 1000, 1300, 1600,
] as const;

export interface DomTerminalSnapshot {
  entryCount: number;
  entryIds: Set<string>;
  lastEntryId: string | null;
  lastAssistantEntryId: string | null;
  lastAssistantTextSnippet: string;
  fullAssistantText: string;
}

export interface AuthoritativeTerminalInfo {
  messageCount: number;
  messages: Array<Record<string, unknown>>;
  entryIds: string[];
  lastServerEntryId: string | null;
  lastAssistantId: string | null;
  lastAssistantText: string;
  leafId: string | null;
  isComplete: boolean;
}

export interface TurnBaseline {
  baselineEntryId: string | null;
  baselineAssistantId: string | null;
  baselineTextSnippet: string;
  baselineEntryCount: number;
  timestamp: number;
}

export interface ExpectedTurnSignature {
  expectedMessageId: string | null;
  expectedSnippet: string;
  stopReason: string | null;
  timestamp: number;
}

export interface TerminalReconcileStatusEntry {
  state: string;
  reason?: string;
  entryId?: string | null;
}

export interface TerminalSessionEvaluation {
  action: "reconcile" | "settled" | "retry";
  upToDate?: boolean;
  serverData?: AuthoritativeTerminalInfo;
  reason: string;
}

export interface TerminalReconcileState {
  activeTerminalReconcileTimers: Map<string, ReturnType<typeof setTimeout>>;
  sessionReconcileGenerations: Map<string, number>;
  terminalReconcileControllers: Map<string, AbortController>;
  foregroundReconcileSessions: Set<string>;
  terminalReconcileStatus: Map<string, TerminalReconcileStatusEntry>;
  sequence: number;
  sessionTurnBaselines: Map<string, TurnBaseline>;
  sessionExpectedTurnSignatures: Map<string, ExpectedTurnSignature>;
}

export interface SessionMemoryCacheEntry {
  isRunning?: boolean;
  needsFreshSync?: boolean;
  hasPendingAgentEnd?: boolean;
  hasPendingAttention?: boolean;
  isSettled?: boolean;
  settledAt?: number | null;
  completedAt?: number;
  lastAccessed?: number;
  lastAuthoritativeEntryId?: string | null;
  runGeneration?: number;
  _lastRevalidatedAt?: number;
  _skipNextRevalidationUntil?: number;
  [key: string]: unknown;
}

export interface TerminalReconcileDeps {
  isDisposed: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  getCurrentSessionId: () => string | null;
  getActiveSessionId: () => string | null;
  getChatScrollContainer: () => Element | null;
  getSessionEntry: (sessionId: string) => SessionMemoryCacheEntry | undefined;
  getOrCreateSessionEntry: (sessionId: string) => SessionMemoryCacheEntry;
  findCompatibleSessionDetail: (
    entry: SessionMemoryCacheEntry | undefined,
    urlStr: string,
  ) => { data?: SessionSyncData; timestamp?: number } | null | undefined;
  isSnapshotComplete: (data: unknown) => boolean;
  isSessionCacheStale: (
    sessionId: string,
    entry: SessionMemoryCacheEntry,
    urlStr: string,
    hit: unknown,
  ) => boolean;
  withSessionCacheTimestamp: (
    data: SessionSyncData,
    ts?: number,
  ) => SessionSyncData;
  commitSessionDetailSnapshot: (
    sessionId: string,
    entry: SessionMemoryCacheEntry,
    urlStr: string,
    data: SessionSyncData,
    now?: number,
  ) => void;
  persistSessionDetail: (
    sessionId: string,
    urlStr: string,
    data: SessionSyncData,
  ) => Promise<unknown> | void;
  showHistorySyncWarning: (sessionId: string) => void;
  clearHistorySyncWarning: () => void;
  reloadCurrentSession: (notify?: boolean) => Promise<unknown> | unknown;
  getSessionHistoryReloadSignals: () => Map<string, AbortSignal>;
  getFetch: () => typeof fetch | null;
  readSessionRunningState: (payload: unknown) => boolean | null;
  markSessionSettled: (sessionId: string) => void;
  markSessionRunning: (
    sessionId: string,
    running: boolean,
    opts?: { settled?: boolean },
  ) => void;
  broadcastSessionUpdate: (
    sessionId: string,
    modified?: string,
    source?: string,
  ) => void;
  schedulePrioritySessionPreloads?: () => void;
}

export interface CrossDeviceSyncState {
  lastAutoReloadTime: number;
  lastRemotePinnedCheckTime: number;
}

export interface CrossDeviceSyncDeps {
  getChannel: () => BroadcastChannel | null;
  setChannel: (ch: BroadcastChannel | null) => void;
  isPluginEnabled: (id: string) => boolean;
  writeStoredSessionIds: (storageKey: string, ids: Set<string>) => void;
  pinnedStorageKey: string;
  setLocalPinnedRevision: (rev: number | string) => void;
  requestSessionListRefresh: () => void;
  reconcileUnreadSessions: () => void;
  getLocalArchivedRevision: () => number;
  setLocalArchivedRevision: (rev: number) => void;
  getRecentlyRestoredArchivedIds: () => Set<string> | undefined;
  writeStoredArchivedEntries: (entries: unknown[]) => void;
  renderArchivedPanel: (panel: Element, nav: Element | null) => void;
  setStoredQuickShortcuts?: (shortcuts: unknown[], persist: boolean) => void;
  setLocalShortcutsRevision?: (rev: number | string) => void;
  syncBottomShortcutsBar?: (force: boolean) => void;
  syncTabShortcutsInSettings?: (nav: Element) => void;
  nativeUnreadPolicy: boolean;
  markSessionNeedsIncrementalSync: (sessionId: string) => void;
  getActiveSessionId: () => string | null;
  getCurrentSessionId: () => string | null;
  isChatSessionRunning?: (sessionId: string) => boolean;
  scheduleTerminalSyncCheck?: (
    sessionId: string,
    opts: { reason?: string; force?: boolean },
  ) => void;
  syncManifestPinnedEntries?: (force: boolean) => Promise<unknown> | void;
  syncManifestQuickShortcuts?: (force: boolean) => Promise<unknown> | void;
  syncManifestArchivedEntries?: (force: boolean) => Promise<unknown> | void;
  syncManifestSessionColors?: (force: boolean) => Promise<unknown> | void;
  syncManifestSessionTags?: (force: boolean) => Promise<unknown> | void;
  syncManifestReadWatermarks?: (force: boolean) => Promise<unknown> | void;
  getKnownSessionsMap: () => Map<string, Record<string, unknown>>;
  getKnownSessionTitles: () => Map<string, string>;
  computeSessionTitle: (s: Record<string, unknown>) => string;
}

export function createTerminalReconcileState(): TerminalReconcileState {
  return {
    activeTerminalReconcileTimers: new Map(),
    sessionReconcileGenerations: new Map(),
    terminalReconcileControllers: new Map(),
    foregroundReconcileSessions: new Set(),
    terminalReconcileStatus: new Map(),
    sequence: 0,
    sessionTurnBaselines: new Map(),
    sessionExpectedTurnSignatures: new Map(),
  };
}

export function getDomSessionTerminalSnapshot(
  getChatScrollContainer: () => Element | null,
): DomTerminalSnapshot | null {
  if (typeof document === "undefined") return null;
  const scroll =
    getChatScrollContainer() || document.querySelector(".chat-content");
  if (!scroll) return null;
  const entryNodes = Array.from(scroll.querySelectorAll("[data-entry-id]"));
  const entryIds = entryNodes
    .map((n) => n.getAttribute("data-entry-id"))
    .filter((id): id is string => Boolean(id));
  const lastEntryNode = entryNodes.at(-1);
  const lastEntryId = lastEntryNode?.getAttribute("data-entry-id") || null;

  const assistantNodes = Array.from(
    scroll.querySelectorAll('div[data-message-role="assistant"]'),
  );
  const lastAssistantNode = assistantNodes.at(-1);
  const lastAssistantEntryId =
    lastAssistantNode?.getAttribute("data-entry-id") ||
    lastAssistantNode?.closest?.("[data-entry-id]")?.getAttribute(
      "data-entry-id",
    ) ||
    null;
  const fullAssistantText = (lastAssistantNode?.textContent || "").trim();
  const textNode = lastAssistantNode?.querySelector?.(
    '[data-message-text="true"], .markdown-body',
  );
  const textSnippet = (textNode?.textContent || fullAssistantText)
    .trim()
    .slice(0, 200);

  return {
    entryCount: entryIds.length,
    entryIds: new Set(entryIds),
    lastEntryId,
    lastAssistantEntryId,
    lastAssistantTextSnippet: textSnippet,
    fullAssistantText,
  };
}

export function parseAuthoritativeTerminalInfo(
  data: Record<string, unknown> | null | undefined,
  isSnapshotComplete: (d: unknown) => boolean,
): AuthoritativeTerminalInfo | null {
  if (!data) return null;
  const ctx = data.context as
    | { messages?: Array<Record<string, unknown>>; entryIds?: string[] }
    | undefined;
  const messages = Array.isArray(ctx?.messages) ? ctx.messages : [];
  const entryIds =
    Array.isArray(ctx?.entryIds) && ctx.entryIds.length > 0
      ? ctx.entryIds.filter((x): x is string => Boolean(x))
      : messages
          .map((m) => m.id)
          .filter((x): x is string => typeof x === "string" && Boolean(x));
  const leafId = typeof data.leafId === "string" ? data.leafId : null;

  const lastServerAssistant = [...messages]
    .reverse()
    .find((m) => m.role === "assistant");
  let assistantText = "";
  if (Array.isArray(lastServerAssistant?.content)) {
    assistantText = (
      lastServerAssistant.content as Array<{ type?: string; text?: string }>
    )
      .filter((b) => b.type === "text")
      .map((b) => b.text || "")
      .join("")
      .trim()
      .slice(0, 120);
  }
  const assistantIndex = lastServerAssistant
    ? messages.lastIndexOf(lastServerAssistant)
    : -1;
  const lastAssistantId =
    (assistantIndex >= 0 ? entryIds[assistantIndex] : null) ||
    (typeof lastServerAssistant?.id === "string"
      ? lastServerAssistant.id
      : null);
  let lastRenderable = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user" || messages[i]?.role === "assistant") {
      lastRenderable = i;
      break;
    }
  }
  const lastServerEntryId =
    (lastRenderable >= 0 ? entryIds[lastRenderable] : null) ||
    lastAssistantId ||
    null;

  return {
    messageCount: messages.length,
    messages,
    entryIds,
    lastServerEntryId,
    lastAssistantId,
    lastAssistantText: assistantText,
    leafId,
    isComplete: isSnapshotComplete(data),
  };
}

function cleanTerminalText(str: unknown): string {
  return String(str || "").replace(/[#*_`\s]/g, "");
}

export function evaluateTerminalSessionStatus(
  domState: DomTerminalSnapshot | null | undefined,
  serverInfo: AuthoritativeTerminalInfo | null | undefined,
  options: {
    hasPendingAgentEnd?: boolean;
    turnBaseline?: TurnBaseline | null;
    expectedSignature?: ExpectedTurnSignature | null;
    attemptIndex?: number;
    maxAttempts?: number;
  } = {},
): TerminalSessionEvaluation {
  if (!domState || !serverInfo) {
    return { action: "retry", reason: "missing_state" };
  }

  const {
    hasPendingAgentEnd = false,
    turnBaseline = null,
    expectedSignature = null,
    attemptIndex = 0,
    maxAttempts = 8,
  } = options;

  const serverLastInDom = serverInfo.lastServerEntryId
    ? domState.entryIds.has(serverInfo.lastServerEntryId)
    : Boolean(
        serverInfo.lastAssistantId &&
          domState.entryIds.has(serverInfo.lastAssistantId),
      );
  const cleanServer = cleanTerminalText(serverInfo.lastAssistantText);
  const cleanDom = cleanTerminalText(
    domState.fullAssistantText || domState.lastAssistantTextSnippet,
  );
  const textMatches =
    !cleanServer ||
    !cleanDom ||
    cleanDom.includes(cleanServer.slice(0, 15)) ||
    cleanServer.includes(cleanDom.slice(0, 15));

  const domLastInServerIndex = domState.lastEntryId
    ? serverInfo.entryIds.indexOf(domState.lastEntryId)
    : -1;
  const domAssistantInServerIndex = domState.lastAssistantEntryId
    ? serverInfo.entryIds.indexOf(domState.lastAssistantEntryId)
    : -1;
  const serverTerminalIndex = serverInfo.lastServerEntryId
    ? serverInfo.entryIds.indexOf(serverInfo.lastServerEntryId)
    : -1;

  const isServerStrictlyNewer =
    (!serverLastInDom &&
      domLastInServerIndex !== -1 &&
      domLastInServerIndex < serverTerminalIndex) ||
    (!serverLastInDom &&
      domAssistantInServerIndex !== -1 &&
      domAssistantInServerIndex < serverTerminalIndex) ||
    (!serverInfo.entryIds.length &&
      !domState.entryIds.size &&
      serverInfo.messageCount > domState.entryCount) ||
    (serverInfo.lastServerEntryId === domState.lastEntryId &&
      !textMatches &&
      Boolean(serverInfo.lastAssistantText && domState.lastAssistantTextSnippet));

  if (isServerStrictlyNewer) {
    if (serverInfo.isComplete) {
      return {
        action: "reconcile",
        serverData: serverInfo,
        reason: "server_strictly_newer",
      };
    }
    return { action: "retry", reason: "server_newer_but_incomplete" };
  }

  const serverLastInDomIndex = serverInfo.lastServerEntryId
    ? Array.from(domState.entryIds).indexOf(serverInfo.lastServerEntryId)
    : -1;
  const isDomStrictlyNewer =
    (serverLastInDomIndex !== -1 &&
      serverLastInDomIndex < domState.entryIds.size - 1) ||
    (Boolean(domState.lastEntryId) &&
      !serverInfo.entryIds.includes(domState.lastEntryId as string) &&
      domState.entryCount > serverInfo.entryIds.length);

  if (isDomStrictlyNewer) {
    return { action: "retry", reason: "dom_strictly_newer_waiting_server_flush" };
  }

  if (serverLastInDom && textMatches) {
    if (!hasPendingAgentEnd) {
      return { action: "settled", upToDate: true, reason: "matched_no_pending" };
    }

    if (
      expectedSignature &&
      (expectedSignature.expectedMessageId || expectedSignature.expectedSnippet)
    ) {
      const serverHasExpectedId =
        Boolean(expectedSignature.expectedMessageId) &&
        (serverInfo.messages.some(
          (m) => m.id === expectedSignature.expectedMessageId,
        ) ||
          serverInfo.entryIds.includes(
            expectedSignature.expectedMessageId as string,
          ));
      const serverHasExpectedText =
        Boolean(expectedSignature.expectedSnippet) &&
        Boolean(serverInfo.lastAssistantText) &&
        serverInfo.lastAssistantText.includes(
          expectedSignature.expectedSnippet.slice(0, 30),
        );
      if (serverHasExpectedId || serverHasExpectedText) {
        return {
          action: "settled",
          upToDate: true,
          reason: "matched_expected_signature",
        };
      }
      return { action: "retry", reason: "waiting_expected_signature_flush" };
    }

    if (turnBaseline) {
      const hasAdvancedBeyondBaseline =
        (Boolean(serverInfo.lastServerEntryId) &&
          serverInfo.lastServerEntryId !== turnBaseline.baselineEntryId) ||
        serverInfo.entryIds.length > turnBaseline.baselineEntryCount ||
        (Boolean(serverInfo.lastAssistantId) &&
          serverInfo.lastAssistantId !== turnBaseline.baselineAssistantId);
      if (hasAdvancedBeyondBaseline) {
        return {
          action: "settled",
          upToDate: true,
          reason: "advanced_beyond_baseline",
        };
      }
      return { action: "retry", reason: "server_still_at_baseline" };
    }

    if (attemptIndex < maxAttempts - 1) {
      return {
        action: "retry",
        reason: "conservative_bounded_poll_waiting_flush",
      };
    }

    return { action: "retry", reason: "exhausted_without_turn_evidence" };
  }

  return { action: "retry", reason: "fallback_retry" };
}

export function recordSessionTurnBaseline(
  sessionId: string,
  state: TerminalReconcileState,
  deps: Pick<TerminalReconcileDeps, "getChatScrollContainer" | "getSessionEntry">,
): void {
  if (!sessionId) return;
  const domState = getDomSessionTerminalSnapshot(deps.getChatScrollContainer);
  const entry = deps.getSessionEntry(sessionId);
  const baselineEntryId =
    domState?.lastEntryId || entry?.lastAuthoritativeEntryId || null;
  const baselineAssistantId = domState?.lastAssistantEntryId || null;
  const baselineTextSnippet = domState?.lastAssistantTextSnippet || "";
  const baselineEntryCount = domState?.entryCount || 0;
  state.sessionTurnBaselines.set(sessionId, {
    baselineEntryId,
    baselineAssistantId,
    baselineTextSnippet,
    baselineEntryCount,
    timestamp: Date.now(),
  });
  state.sessionExpectedTurnSignatures.delete(sessionId);
}

export function recordSessionTurnMessageEnd(
  sessionId: string,
  data: Record<string, unknown> | null | undefined,
  state: TerminalReconcileState,
): void {
  const msg = data?.message as
    | {
        id?: string;
        role?: string;
        stopReason?: string;
        text?: string;
        content?: Array<{ type?: string; text?: string }>;
      }
    | undefined;
  if (!sessionId || !msg) return;
  if (msg.role !== "assistant") return;
  let text = "";
  if (Array.isArray(msg.content)) {
    text = msg.content
      .filter((b) => b.type === "text")
      .map((b) => b.text || "")
      .join("")
      .trim();
  } else if (typeof msg.text === "string") {
    text = msg.text.trim();
  }
  state.sessionExpectedTurnSignatures.set(sessionId, {
    expectedMessageId: msg.id || null,
    expectedSnippet: text.slice(0, 60),
    stopReason: msg.stopReason || null,
    timestamp: Date.now(),
  });
}

export function clearTerminalReconcileTimers(
  sessionId: string | undefined,
  state: TerminalReconcileState,
): void {
  if (sessionId) state.foregroundReconcileSessions.delete(sessionId);
  else state.foregroundReconcileSessions.clear();
  for (const [id, controller] of state.terminalReconcileControllers) {
    if (!sessionId || id === sessionId) {
      controller.abort();
      state.terminalReconcileControllers.delete(id);
    }
  }
  if (sessionId) {
    const timer = state.activeTerminalReconcileTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    state.activeTerminalReconcileTimers.delete(sessionId);
    state.sessionReconcileGenerations.delete(sessionId);
    state.sessionTurnBaselines.delete(sessionId);
    state.sessionExpectedTurnSignatures.delete(sessionId);
  } else {
    for (const timer of state.activeTerminalReconcileTimers.values()) {
      clearTimeout(timer);
    }
    state.activeTerminalReconcileTimers.clear();
    state.sessionReconcileGenerations.clear();
    state.sessionTurnBaselines.clear();
    state.sessionExpectedTurnSignatures.clear();
  }
}

export function isSessionReconcileActive(
  deps: Pick<TerminalReconcileDeps, "isDisposed" | "isPluginEnabled">,
): boolean {
  return (
    !deps.isDisposed() &&
    (deps.isPluginEnabled("session-history-integrity") ||
      deps.isPluginEnabled("session-memory-cache"))
  );
}

export function scheduleTerminalSessionReconcile(
  sessionId: string,
  options: { reason?: string; force?: boolean },
  state: TerminalReconcileState,
  deps: TerminalReconcileDeps,
): void {
  if (!sessionId || !isSessionReconcileActive(deps)) return;
  if (state.terminalReconcileStatus.get(sessionId)?.state === "native") return;
  const activeId = deps.getActiveSessionId() || deps.getCurrentSessionId();
  if (activeId !== sessionId) return;
  if (options.reason === "session_switch") {
    const swEntry = deps.getSessionEntry(sessionId);
    const swUrl = `/api/sessions/${encodeURIComponent(sessionId)}?deferThinking=1&deferMedia=1&tail=1000`;
    if (
      swEntry &&
      !swEntry.isRunning &&
      !swEntry.needsFreshSync &&
      !swEntry.hasPendingAgentEnd
    ) {
      const swHit = deps.findCompatibleSessionDetail(swEntry, swUrl);
      if (
        swHit?.data &&
        deps.isSnapshotComplete(swHit.data) &&
        !deps.isSessionCacheStale(sessionId, swEntry, swUrl, swHit) &&
        Date.now() - (swEntry._lastRevalidatedAt || swHit.timestamp || 0) < 3000
      ) {
        return;
      }
    }
  }

  for (const id of state.sessionReconcileGenerations.keys()) {
    if (id !== sessionId) clearTerminalReconcileTimers(id, state);
  }
  const isForegroundCheck = Boolean(
    options.force ||
      ["visibility", "focus", "pageshow", "session_switch"].includes(
        options.reason || "",
      ),
  );
  if (isForegroundCheck) state.foregroundReconcileSessions.add(sessionId);
  if (state.sessionReconcileGenerations.has(sessionId)) return;
  const currentGen = ++state.sequence;
  state.sessionReconcileGenerations.set(sessionId, currentGen);
  state.terminalReconcileStatus.set(sessionId, {
    state: "checking",
    reason: options.reason || "terminal",
  });
  if (state.terminalReconcileStatus.size > 50) {
    const oldestKey = state.terminalReconcileStatus.keys().next().value;
    if (oldestKey !== undefined) state.terminalReconcileStatus.delete(oldestKey);
  }

  if (state.activeTerminalReconcileTimers.has(sessionId)) {
    const prevTimer = state.activeTerminalReconcileTimers.get(sessionId);
    if (prevTimer) clearTimeout(prevTimer);
    state.activeTerminalReconcileTimers.delete(sessionId);
  }

  let pendingReactCommit = false;

  function scheduleNext(nextIndex: number) {
    if (
      state.sessionReconcileGenerations.get(sessionId) !== currentGen ||
      !isSessionReconcileActive(deps)
    ) {
      return;
    }
    if ((deps.getActiveSessionId() || deps.getCurrentSessionId()) !== sessionId) {
      clearTerminalReconcileTimers(sessionId, state);
      return;
    }
    if (nextIndex >= RECONCILE_INTERVALS.length) {
      const entry = deps.getOrCreateSessionEntry(sessionId);
      entry.needsFreshSync = true;
      state.terminalReconcileStatus.set(sessionId, {
        state: "unverified",
        reason: "retry_exhausted",
      });
      deps.showHistorySyncWarning(sessionId);
      clearTerminalReconcileTimers(sessionId, state);
      return;
    }
    const delay = RECONCILE_INTERVALS[nextIndex];
    const timer = setTimeout(() => {
      attemptReconcile(nextIndex);
    }, delay);
    state.activeTerminalReconcileTimers.set(sessionId, timer);
  }

  async function runReconcileCheck(attemptIndex: number) {
    const win =
      typeof window !== "undefined"
        ? (window as unknown as {
            __PI_WEB_SESSION_PRELOAD__?: unknown;
            __PI_WEB_RELOAD_SESSION__?: (
              id: string,
              a: boolean,
              b: boolean,
              opts?: { force?: boolean },
            ) => Promise<unknown>;
          })
        : undefined;
    if (
      win?.__PI_WEB_SESSION_PRELOAD__ &&
      typeof win.__PI_WEB_RELOAD_SESSION__ === "function"
    ) {
      clearTerminalReconcileTimers(sessionId, state);
      if (options.reason === "session_switch") {
        state.terminalReconcileStatus.delete(sessionId);
        return;
      }
      const status: TerminalReconcileStatusEntry = {
        state: "native",
        reason: options.reason || "terminal",
      };
      state.terminalReconcileStatus.set(sessionId, status);
      try {
        await win.__PI_WEB_RELOAD_SESSION__(sessionId, false, true, {
          force: true,
        });
      } catch {
        // Native owns bounded retries.
      } finally {
        if (state.terminalReconcileStatus.get(sessionId) === status) {
          state.terminalReconcileStatus.delete(sessionId);
        }
      }
      return;
    }

    const activeFetch = deps.getFetch();
    if (!activeFetch) return;

    const encodedId = encodeURIComponent(sessionId);
    const detailUrl1000 = `/api/sessions/${encodedId}?deferThinking=1&deferMedia=1&tail=1000`;
    const cachedEntry = deps.getSessionEntry(sessionId);
    const cachedCandidate = cachedEntry
      ? deps.findCompatibleSessionDetail(cachedEntry, detailUrl1000)
      : null;
    const baseData = cachedCandidate?.data;
    const baseRev =
      !cachedEntry?.hasPendingAgentEnd &&
      !state.sessionTurnBaselines.has(sessionId) &&
      typeof baseData?.snapshotRevision === "string" &&
      baseData.snapshotRevision
        ? baseData.snapshotRevision
        : null;
    const anchors = buildSessionSyncAnchors(baseData);
    const requestUrl =
      baseRev || anchors.length
        ? buildEnhancementSyncUrl(detailUrl1000, baseRev, anchors)
        : detailUrl1000;
    const controller = new AbortController();
    state.terminalReconcileControllers.set(sessionId, controller);
    const requestDeadline = setTimeout(() => controller.abort(), 8000);
    let resp: Response | null = null;
    let serverData: SessionSyncData | null = null;
    try {
      resp = await activeFetch(requestUrl, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (resp?.ok) {
        const rawJson = (await resp.json()) as SessionSyncPayload &
          SessionSyncData;
        if (baseRev || anchors.length) {
          const reconciled = reconcileEnhancementSyncPayload(
            baseData,
            rawJson,
          );
          if (reconciled.action === "unchanged") {
            serverData = reconciled.data || baseData || null;
          } else if (
            reconciled.action === "delta" ||
            reconciled.action === "reset" ||
            reconciled.action === "legacy"
          ) {
            serverData = reconciled.data || null;
          } else if (reconciled.action === "invalid_delta") {
            const fallbackResp = await activeFetch(detailUrl1000, {
              cache: "no-store",
              signal: controller.signal,
            });
            if (fallbackResp?.ok) {
              serverData = (await fallbackResp.json()) as SessionSyncData;
            }
          }
        } else {
          serverData = rawJson;
        }
      }
    } catch {
      // Keep old UI; retry below.
    } finally {
      clearTimeout(requestDeadline);
      if (state.terminalReconcileControllers.get(sessionId) === controller) {
        state.terminalReconcileControllers.delete(sessionId);
      }
    }

    if (state.sessionReconcileGenerations.get(sessionId) !== currentGen) return;
    if ((deps.getActiveSessionId() || deps.getCurrentSessionId()) !== sessionId)
      return;
    if (!isSessionReconcileActive(deps)) return;
    if (!resp || !resp.ok || !serverData) {
      scheduleNext(attemptIndex + 1);
      return;
    }

    const serverInfo = parseAuthoritativeTerminalInfo(
      serverData,
      deps.isSnapshotComplete,
    );
    const domState = getDomSessionTerminalSnapshot(deps.getChatScrollContainer);
    const entry = deps.getOrCreateSessionEntry(sessionId);

    const evaluation: TerminalSessionEvaluation =
      pendingReactCommit &&
      !domState?.entryIds?.size &&
      serverInfo?.isComplete
        ? { action: "reconcile", reason: "retry_failed_react_commit" }
        : evaluateTerminalSessionStatus(domState, serverInfo, {
            hasPendingAgentEnd: Boolean(entry.hasPendingAgentEnd),
            turnBaseline: state.sessionTurnBaselines.get(sessionId) || null,
            expectedSignature:
              state.sessionExpectedTurnSignatures.get(sessionId) || null,
            attemptIndex,
            maxAttempts: RECONCILE_INTERVALS.length,
          });

    if (evaluation.action === "reconcile" && serverInfo) {
      pendingReactCommit = true;
      const now = Date.now();
      const stampedServerData = deps.withSessionCacheTimestamp(serverData, now);
      deps.commitSessionDetailSnapshot(
        sessionId,
        entry,
        detailUrl1000,
        stampedServerData,
        now,
      );
      entry._lastRevalidatedAt = now;
      entry._skipNextRevalidationUntil = now + 2000;
      void deps.persistSessionDetail(
        sessionId,
        detailUrl1000,
        stampedServerData,
      );
      entry.needsFreshSync = true;
      entry.lastAccessed = now;

      const reloadController = new AbortController();
      const reloadSignals = deps.getSessionHistoryReloadSignals();
      state.terminalReconcileControllers.set(sessionId, reloadController);
      reloadSignals.set(sessionId, reloadController.signal);
      let onReloadAbort: (() => void) | undefined;
      const reloadAborted = new Promise<void>((resolve) => {
        onReloadAbort = () => resolve();
        reloadController.signal.addEventListener("abort", onReloadAbort, {
          once: true,
        });
      });
      const reloadDeadline = setTimeout(() => reloadController.abort(), 8000);
      try {
        let reloadPromise: unknown;
        if (typeof win?.__PI_WEB_RELOAD_SESSION__ === "function") {
          reloadPromise = win.__PI_WEB_RELOAD_SESSION__(sessionId, false, true);
        } else {
          reloadPromise = deps.reloadCurrentSession(false);
        }
        await Promise.race([
          Promise.resolve(reloadPromise).catch(() => {}),
          reloadAborted,
        ]);
      } catch {
        // Retry below if DOM did not commit yet.
      } finally {
        clearTimeout(reloadDeadline);
        if (onReloadAbort) {
          reloadController.signal.removeEventListener("abort", onReloadAbort);
        }
        if (reloadSignals.get(sessionId) === reloadController.signal) {
          reloadSignals.delete(sessionId);
        }
        if (
          state.terminalReconcileControllers.get(sessionId) === reloadController
        ) {
          state.terminalReconcileControllers.delete(sessionId);
        }
      }

      if (state.sessionReconcileGenerations.get(sessionId) !== currentGen)
        return;
      if (
        (deps.getActiveSessionId() || deps.getCurrentSessionId()) !== sessionId
      )
        return;

      let domVerified = false;
      for (let frame = 0; frame < 5; frame++) {
        await new Promise<void>((resolve) => {
          let frameId: number | undefined;
          const done = () => {
            clearTimeout(deadline);
            if (frameId && typeof cancelAnimationFrame === "function") {
              cancelAnimationFrame(frameId);
            }
            resolve();
          };
          const deadline = setTimeout(done, 100);
          if (typeof requestAnimationFrame === "function") {
            frameId = requestAnimationFrame(done);
          }
        });
        if (state.sessionReconcileGenerations.get(sessionId) !== currentGen)
          return;
        const freshDom = getDomSessionTerminalSnapshot(
          deps.getChatScrollContainer,
        );
        const domHasLastServer = Boolean(
          (serverInfo.lastServerEntryId &&
            freshDom?.entryIds?.has(serverInfo.lastServerEntryId)) ||
            (serverInfo.lastAssistantId &&
              freshDom?.entryIds?.has(serverInfo.lastAssistantId)),
        );
        const cleanServer = cleanTerminalText(serverInfo.lastAssistantText);
        const cleanDom = cleanTerminalText(
          freshDom?.fullAssistantText || freshDom?.lastAssistantTextSnippet,
        );
        const domTextMatches =
          !cleanServer ||
          !cleanDom ||
          cleanDom.includes(cleanServer.slice(0, 15)) ||
          cleanServer.includes(cleanDom.slice(0, 15));

        if (domHasLastServer && domTextMatches) {
          domVerified = true;
          break;
        }
      }

      if (domVerified) {
        entry.needsFreshSync = false;
        entry.hasPendingAgentEnd = false;
        state.terminalReconcileStatus.set(sessionId, {
          state: "verified",
          entryId: serverInfo.lastAssistantId || serverInfo.lastServerEntryId,
        });
        deps.clearHistorySyncWarning();
        void deps.persistSessionDetail(sessionId, detailUrl1000, serverData);
        clearTerminalReconcileTimers(sessionId, state);
        return;
      }

      scheduleNext(attemptIndex + 1);
      return;
    }

    if (evaluation.action === "settled" && serverInfo) {
      const now = Date.now();
      if (
        !serverData.snapshotRevision &&
        baseData?.snapshotRevision &&
        !hasSessionDataChanged(baseData, serverData)
      ) {
        serverData = {
          ...serverData,
          snapshotRevision: baseData.snapshotRevision,
        };
      }
      const stampedServerData = deps.withSessionCacheTimestamp(serverData, now);
      deps.commitSessionDetailSnapshot(
        sessionId,
        entry,
        detailUrl1000,
        stampedServerData,
        now,
      );
      entry._lastRevalidatedAt = now;
      entry.needsFreshSync = false;
      entry.hasPendingAgentEnd = false;
      entry.lastAccessed = now;
      state.sessionTurnBaselines.delete(sessionId);
      state.sessionExpectedTurnSignatures.delete(sessionId);
      if (serverInfo.isComplete) {
        void deps.persistSessionDetail(
          sessionId,
          detailUrl1000,
          stampedServerData,
        );
      }
      state.terminalReconcileStatus.set(sessionId, {
        state: "verified",
        entryId: serverInfo.lastAssistantId || serverInfo.lastServerEntryId,
      });
      deps.clearHistorySyncWarning();
      clearTerminalReconcileTimers(sessionId, state);
      return;
    }

    scheduleNext(attemptIndex + 1);
  }

  function attemptReconcile(attemptIndex: number) {
    if (state.sessionReconcileGenerations.get(sessionId) !== currentGen) return;
    if (!isSessionReconcileActive(deps)) return;
    const currentActive =
      deps.getActiveSessionId() || deps.getCurrentSessionId();
    if (currentActive !== sessionId) return;
    const entry = deps.getSessionEntry(sessionId);
    if (
      options.reason === "session_switch" &&
      entry &&
      !entry.isRunning &&
      !entry.needsFreshSync &&
      !entry.hasPendingAgentEnd
    ) {
      const swUrl = `/api/sessions/${encodeURIComponent(sessionId)}?deferThinking=1&deferMedia=1&tail=1000`;
      const swHit = deps.findCompatibleSessionDetail(entry, swUrl);
      if (
        swHit?.data &&
        deps.isSnapshotComplete(swHit.data) &&
        !deps.isSessionCacheStale(sessionId, entry, swUrl, swHit) &&
        Date.now() - (entry._lastRevalidatedAt || swHit.timestamp || 0) < 3000
      ) {
        clearTerminalReconcileTimers(sessionId, state);
        return;
      }
    }
    if (
      !state.foregroundReconcileSessions.has(sessionId) &&
      entry?.isRunning &&
      !entry.hasPendingAgentEnd
    ) {
      clearTerminalReconcileTimers(sessionId, state);
      return;
    }

    void runReconcileCheck(attemptIndex).catch(() =>
      scheduleNext(attemptIndex + 1),
    );
  }

  const initialDelay =
    options.reason === "session_switch"
      ? 300
      : isForegroundCheck
        ? 0
        : RECONCILE_INTERVALS[0];
  const timer = setTimeout(() => attemptReconcile(0), initialDelay);
  state.activeTerminalReconcileTimers.set(sessionId, timer);
}

export function verifySessionStreamSettled(
  sessionId: string,
  eventType: string,
  state: TerminalReconcileState,
  deps: TerminalReconcileDeps,
): void {
  if (!sessionId) return;
  const entry = deps.getOrCreateSessionEntry(sessionId);
  const reqGeneration = entry.runGeneration;
  const activeFetch = deps.getFetch();
  if (!activeFetch) return;

  activeFetch(`/api/agent/${encodeURIComponent(sessionId)}`, {
    cache: "no-store",
  })
    .then(async (resp) => {
      if (!resp || !resp.ok) return;
      const clone = typeof resp.clone === "function" ? resp.clone() : resp;
      const json = await clone.json();
      if (reqGeneration !== entry.runGeneration) return;

      const runningState = deps.readSessionRunningState(json);
      if (runningState === false) {
        deps.markSessionSettled(sessionId);
        deps.markSessionRunning(sessionId, false, { settled: true });
        entry.isRunning = false;
        entry.completedAt = Date.now();
        entry.hasPendingAgentEnd = false;
        entry.hasPendingAttention = false;
        deps.broadcastSessionUpdate(
          sessionId,
          new Date().toISOString(),
          "event",
        );
        if (
          sessionId === deps.getCurrentSessionId() ||
          sessionId === deps.getActiveSessionId()
        ) {
          scheduleTerminalSessionReconcile(
            sessionId,
            { reason: eventType },
            state,
            deps,
          );
        } else {
          deps.schedulePrioritySessionPreloads?.();
        }
      } else if (runningState === true) {
        deps.markSessionRunning(sessionId, true);
      }
    })
    .catch(() => {});
}

export function createCrossDeviceSyncState(): CrossDeviceSyncState {
  return {
    lastAutoReloadTime: 0,
    lastRemotePinnedCheckTime: 0,
  };
}

export function handleCrossDeviceChannelMessage(
  data: Record<string, unknown> | null | undefined,
  syncState: CrossDeviceSyncState,
  deps: CrossDeviceSyncDeps,
): void {
  if (!deps.isPluginEnabled("cross-device-session-sync")) return;
  if (!data) return;

  if (
    data.type === "pinned_sessions_updated" &&
    Array.isArray(data.pinnedIds)
  ) {
    const nextSet = new Set(data.pinnedIds as string[]);
    deps.writeStoredSessionIds(deps.pinnedStorageKey, nextSet);
    if (data.revision !== undefined) {
      deps.setLocalPinnedRevision(data.revision as number | string);
    }
    deps.requestSessionListRefresh();
    deps.reconcileUnreadSessions();
    return;
  }

  if (
    data.type === "archived_sessions_updated" &&
    Array.isArray(data.archivedEntries)
  ) {
    const remoteRev = Number(data.revision) || 0;
    const localRev = deps.getLocalArchivedRevision();
    if (remoteRev >= localRev) {
      let entriesToApply = data.archivedEntries as unknown[];
      const restored = deps.getRecentlyRestoredArchivedIds();
      if (restored && restored.size > 0) {
        entriesToApply = entriesToApply.filter((e) => {
          const id =
            e && typeof e === "object" && "id" in e
              ? String((e as { id?: unknown }).id ?? "")
              : String(e ?? "");
          return !restored.has(id);
        });
      }
      deps.writeStoredArchivedEntries(entriesToApply);
      if (remoteRev > 0) deps.setLocalArchivedRevision(remoteRev);
      if (typeof window !== "undefined") {
        (
          window as unknown as { __PI_ENH_ARCHIVED_MANIFEST__?: unknown[] }
        ).__PI_ENH_ARCHIVED_MANIFEST__ = entriesToApply;
      }
      deps.requestSessionListRefresh();
      if (typeof document !== "undefined") {
        const panel = document.querySelector(".pi-enh-archived-panel") as
          | HTMLElement
          | null;
        const nav = document.querySelector(".settings-section-tabs");
        if (panel && panel.style.display !== "none") {
          deps.renderArchivedPanel(panel, nav);
        }
      }
    }
    return;
  }

  if (
    data.type === "quick_shortcuts_updated" &&
    Array.isArray(data.shortcuts)
  ) {
    deps.setStoredQuickShortcuts?.(data.shortcuts, false);
    if (data.revision !== undefined) {
      deps.setLocalShortcutsRevision?.(data.revision as number | string);
    }
    deps.syncBottomShortcutsBar?.(true);
    if (typeof document !== "undefined") {
      const nav = document.querySelector(".settings-section-tabs");
      if (nav) deps.syncTabShortcutsInSettings?.(nav);
    }
    return;
  }

  if (data.type === "session_read_status_updated" && data.sessionId) {
    if (
      deps.nativeUnreadPolicy ||
      (typeof window !== "undefined" &&
        (window as unknown as { __PI_ENH_NATIVE_UNREAD_OWNER__?: unknown })
          .__PI_ENH_NATIVE_UNREAD_OWNER__)
    ) {
      return;
    }
    return;
  }

  if (typeof data.sessionId === "string" && data.sessionId) {
    handleRemoteSessionUpdate(
      data.sessionId,
      typeof data.modified === "string" ? data.modified : undefined,
      typeof data.source === "string" ? data.source : undefined,
      syncState,
      deps,
    );
  }
}

export function initCrossDeviceSessionSync(
  syncState: CrossDeviceSyncState,
  deps: CrossDeviceSyncDeps,
): void {
  if (typeof BroadcastChannel === "function" && !deps.getChannel()) {
    try {
      const channel = new BroadcastChannel("pi-web-session-sync-v1");
      channel.onmessage = (event) => {
        handleCrossDeviceChannelMessage(
          event.data as Record<string, unknown>,
          syncState,
          deps,
        );
      };
      deps.setChannel(channel);
    } catch {
      // BroadcastChannel unavailable
    }
  }
}

export function broadcastSessionUpdate(
  sessionId: string,
  modified: string | undefined,
  source: string | undefined,
  deps: CrossDeviceSyncDeps,
): void {
  if (!deps.isPluginEnabled("cross-device-session-sync") || !sessionId) return;
  try {
    deps.getChannel()?.postMessage({
      type: "session_updated",
      sessionId,
      modified: modified || new Date().toISOString(),
      source: source || "local",
      at: Date.now(),
    });
  } catch {
    // ignore channel post errors
  }
}

export function handleRemoteSessionUpdate(
  sessionId: string,
  _modified: string | undefined,
  _source: string | undefined,
  syncState: CrossDeviceSyncState,
  deps: CrossDeviceSyncDeps,
): void {
  if (!sessionId) return;
  deps.markSessionNeedsIncrementalSync(sessionId);
  const activeId = deps.getActiveSessionId() || deps.getCurrentSessionId();
  if (activeId === sessionId) {
    if (deps.isChatSessionRunning?.(sessionId)) return;
    const now = Date.now();
    if (now - syncState.lastAutoReloadTime < 500) return;
    syncState.lastAutoReloadTime = now;
    deps.scheduleTerminalSyncCheck?.(sessionId, {
      reason: "remote_update",
      force: true,
    });
    if (typeof window !== "undefined") {
      const reloadFn = (
        window as unknown as {
          __PI_ENH_RELOAD_CURRENT_SESSION__?: (notify: boolean) => void;
        }
      ).__PI_ENH_RELOAD_CURRENT_SESSION__;
      if (typeof reloadFn === "function") {
        try {
          reloadFn(false);
        } catch {
          // ignore
        }
      }
    }
  }
}

export function checkRemotePinnedFreshnessThrottle(
  syncState: CrossDeviceSyncState,
  deps: CrossDeviceSyncDeps,
): void {
  const now = Date.now();
  if (now - syncState.lastRemotePinnedCheckTime < 4000) return;
  syncState.lastRemotePinnedCheckTime = now;
  void deps.syncManifestPinnedEntries?.(false);
  void deps.syncManifestQuickShortcuts?.(false);
  void deps.syncManifestArchivedEntries?.(false);
  void deps.syncManifestSessionColors?.(false);
  void deps.syncManifestSessionTags?.(false);
  void deps.syncManifestReadWatermarks?.(false);
}

export function notifySessionCatalogFreshness(
  sessions: Array<Record<string, unknown>>,
  syncState: CrossDeviceSyncState,
  deps: CrossDeviceSyncDeps,
): void {
  if (!Array.isArray(sessions)) return;
  const activeId = deps.getActiveSessionId() || deps.getCurrentSessionId();
  const knownMap = deps.getKnownSessionsMap();
  const knownTitles = deps.getKnownSessionTitles();
  for (const s of sessions) {
    const id = typeof s?.id === "string" ? s.id : "";
    if (!id) continue;
    const prev = knownMap.get(id);
    knownMap.set(id, s);
    knownTitles.set(id, deps.computeSessionTitle(s));
    if (
      prev &&
      ((s.modified && prev.modified !== s.modified) ||
        (typeof s.messageCount === "number" &&
          prev.messageCount !== s.messageCount))
    ) {
      deps.markSessionNeedsIncrementalSync(id);
      broadcastSessionUpdate(
        id,
        typeof s.modified === "string" ? s.modified : undefined,
        "poll",
        deps,
      );
      if (activeId === id && !deps.isChatSessionRunning?.(id)) {
        handleRemoteSessionUpdate(
          id,
          typeof s.modified === "string" ? s.modified : undefined,
          "poll",
          syncState,
          deps,
        );
      }
    }
  }
  checkRemotePinnedFreshnessThrottle(syncState, deps);
}

export function syncCrossDeviceSessionSync(
  enabled: boolean,
  syncState: CrossDeviceSyncState,
  deps: CrossDeviceSyncDeps,
): void {
  if (!enabled) {
    try {
      deps.getChannel()?.close();
    } catch {
      // ignore
    }
    deps.setChannel(null);
  } else {
    initCrossDeviceSessionSync(syncState, deps);
  }
}

export interface NativeTerminalReconcileApi {
  RECONCILE_INTERVALS: typeof RECONCILE_INTERVALS;
  createTerminalReconcileState: typeof createTerminalReconcileState;
  getDomSessionTerminalSnapshot: typeof getDomSessionTerminalSnapshot;
  parseAuthoritativeTerminalInfo: typeof parseAuthoritativeTerminalInfo;
  evaluateTerminalSessionStatus: typeof evaluateTerminalSessionStatus;
  recordSessionTurnBaseline: typeof recordSessionTurnBaseline;
  recordSessionTurnMessageEnd: typeof recordSessionTurnMessageEnd;
  clearTerminalReconcileTimers: typeof clearTerminalReconcileTimers;
  isSessionReconcileActive: typeof isSessionReconcileActive;
  scheduleTerminalSessionReconcile: typeof scheduleTerminalSessionReconcile;
  verifySessionStreamSettled: typeof verifySessionStreamSettled;
  createCrossDeviceSyncState: typeof createCrossDeviceSyncState;
  initCrossDeviceSessionSync: typeof initCrossDeviceSessionSync;
  broadcastSessionUpdate: typeof broadcastSessionUpdate;
  handleRemoteSessionUpdate: typeof handleRemoteSessionUpdate;
  checkRemotePinnedFreshnessThrottle: typeof checkRemotePinnedFreshnessThrottle;
  notifySessionCatalogFreshness: typeof notifySessionCatalogFreshness;
  syncCrossDeviceSessionSync: typeof syncCrossDeviceSessionSync;
}

export function installNativeTerminalReconcileBridge(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as Record<string, unknown>;
  w.__PI_ENH_NATIVE_TERMINAL_RECONCILE__ = {
    RECONCILE_INTERVALS,
    createTerminalReconcileState,
    getDomSessionTerminalSnapshot,
    parseAuthoritativeTerminalInfo,
    evaluateTerminalSessionStatus,
    recordSessionTurnBaseline,
    recordSessionTurnMessageEnd,
    clearTerminalReconcileTimers,
    isSessionReconcileActive,
    scheduleTerminalSessionReconcile,
    verifySessionStreamSettled,
    createCrossDeviceSyncState,
    initCrossDeviceSessionSync,
    broadcastSessionUpdate,
    handleRemoteSessionUpdate,
    checkRemotePinnedFreshnessThrottle,
    notifySessionCatalogFreshness,
    syncCrossDeviceSessionSync,
  } satisfies NativeTerminalReconcileApi;
}
