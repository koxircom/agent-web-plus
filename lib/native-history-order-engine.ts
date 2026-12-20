export interface OrderWatermark {
  id: string | null;
  timestamp: number | null;
  role: string | null;
  toolCallId: string | null;
}

export interface AcceptedSnapshot {
  seq: number;
  epoch: number;
  key: string;
  pathname: string;
  tail: number;
  bodyText: string;
  messages: unknown[];
  entryIds: string[];
  messagesCount: number;
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
}

export interface HistoryOrderState {
  sessionId: string;
  revision: number;
  requestSeq: number;
  latestWatermark: OrderWatermark | null;
  latestAccepted: AcceptedSnapshot | null;
}

export interface HistoryOrderEngineDeps {
  isPluginEnabled: (id: string) => boolean;
  getActiveSessionId: () => string | null | undefined;
  getCurrentSessionId: () => string | null | undefined;
  getSessionMemoryCache: () => Map<string, Record<string, unknown>>;
  getBaseFetch: () => typeof fetch | null | undefined;
  extractSessionIdFromUrl: (urlStr: string) => string | null;
  isPrimaryHistoryRequest: (urlStr: string) => boolean;
  isRequestAborted: (err: unknown, init?: RequestInit, input?: RequestInfo | URL) => boolean;
  showHistorySyncWarning: (sessionId: string) => void;
  clearHistorySyncWarning: () => void;
  scheduleTerminalSyncCheck?: (sessionId: string, options?: Record<string, unknown>) => void;
  cachedSessionFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  createCachedResponse: (data: unknown, originalHeaders?: HeadersInit, cacheSource?: string) => Response;
  findCompatibleSessionDetail: (entry: Record<string, unknown>, urlStr: string) => { data?: unknown } | null;
  isSnapshotComplete: (data: unknown) => boolean;
  readPersistentSessionDetail: (sessionId: string, urlStr: string) => Promise<unknown>;
}

const SESSION_HISTORY_ORDER_STATES = new Map<string, HistoryOrderState>();
const MAX_HISTORY_ORDER_SESSIONS = 50;
let orderGuardEpoch = 0;

export function resetHistoryOrderEngineForTest(): void {
  orderGuardEpoch = 0;
  SESSION_HISTORY_ORDER_STATES.clear();
}

export function clearSessionHistoryOrderState(sessionId?: string): void {
  orderGuardEpoch++;
  if (sessionId) SESSION_HISTORY_ORDER_STATES.delete(sessionId);
  else SESSION_HISTORY_ORDER_STATES.clear();
}

export function getOrCreateHistoryOrderState(sessionId: string): HistoryOrderState | null {
  if (!sessionId) return null;
  let state = SESSION_HISTORY_ORDER_STATES.get(sessionId);
  if (!state) {
    if (SESSION_HISTORY_ORDER_STATES.size >= MAX_HISTORY_ORDER_SESSIONS) {
      const oldestKey = SESSION_HISTORY_ORDER_STATES.keys().next().value;
      if (oldestKey) SESSION_HISTORY_ORDER_STATES.delete(oldestKey);
    }
    state = { sessionId, revision: 0, requestSeq: 0, latestWatermark: null, latestAccepted: null };
    SESSION_HISTORY_ORDER_STATES.set(sessionId, state);
  }
  return state;
}

export function parseOrderGuardTimestamp(rawTs: unknown): number | null {
  if (rawTs === undefined || rawTs === null || rawTs === "") return null;
  if (typeof rawTs === "number") return Number.isFinite(rawTs) && rawTs > 0 ? rawTs : null;
  if (typeof rawTs === "string") {
    const n = Number(rawTs);
    if (Number.isFinite(n) && n > 0) return n;
    const p = Date.parse(rawTs);
    if (Number.isFinite(p) && p > 0) return p;
    return null;
  }
  return null;
}

export function handleSessionHistoryOrderStreamEvent(
  sessionId: string,
  data: Record<string, unknown> | null | undefined,
  deps: Pick<HistoryOrderEngineDeps, "isPluginEnabled">,
): void {
  if (!sessionId || !data || !deps.isPluginEnabled("session-history-order-guard")) return;
  const type = data.type;
  if (type !== "agent_start" && type !== "message_end" && type !== "compaction_end" && type !== "auto_compaction_end") return;
  const state = getOrCreateHistoryOrderState(sessionId);
  if (!state) return;

  if (type === "agent_start") {
    state.revision++;
  } else if (type === "message_end") {
    state.revision++;
    const msg = data.message as Record<string, unknown> | undefined;
    if (msg && typeof msg === "object") {
      if (msg.role === "system") return;
      const id = (msg.id || msg.entryId || data.entryId || data.id || null) as string | null;
      const ts = parseOrderGuardTimestamp(msg.timestamp ?? msg.createdAt ?? data.timestamp);
      if (id || (ts !== null && ts > 0)) {
        state.latestWatermark = {
          id,
          timestamp: ts && ts > 0 ? ts : null,
          role: (msg.role as string) || null,
          toolCallId: (msg.toolCallId || msg.tool_call_id || null) as string | null,
        };
      }
    }
  } else {
    state.revision++;
    state.latestWatermark = null;
    state.latestAccepted = null;
  }
}

export function handleSessionHistoryOrderAction(
  sessionId: string,
  actionType: string,
  deps: Pick<HistoryOrderEngineDeps, "isPluginEnabled">,
): void {
  if (!sessionId || !actionType || !deps.isPluginEnabled("session-history-order-guard")) return;
  if (actionType === "navigate_tree" || actionType === "fork") {
    const state = SESSION_HISTORY_ORDER_STATES.get(sessionId);
    if (state) {
      state.revision++;
      state.latestWatermark = null;
      state.latestAccepted = null;
    }
  }
}

export function shouldProtectSessionHistoryOrder(
  url: RequestInfo | URL,
  sessionId: string | null | undefined,
  deps: Pick<HistoryOrderEngineDeps, "getActiveSessionId" | "getCurrentSessionId">,
): boolean {
  if (!url || !sessionId) return false;
  const activeSessionId = deps.getActiveSessionId() ?? deps.getCurrentSessionId();
  if (sessionId !== activeSessionId) return false;
  const urlStr = typeof url === "string" ? url : (url as Request).url || (url as URL).href || "";
  if (/[?&]metricsOnly(?:=1|&|$)/.test(urlStr) || /[?&]before=/.test(urlStr) || /[?&]leafId=/.test(urlStr)) return false;
  const tailMatch = urlStr.match(/[?&]tail=(\d+)/);
  if (tailMatch && parseInt(tailMatch[1], 10) <= 50) return false;
  return true;
}

export function isMessagesUpToDateWithWatermark(
  messages: Array<Record<string, unknown>>,
  watermark: OrderWatermark | null | undefined,
  entryIds: string[],
): boolean {
  if (!watermark) return true;
  if (watermark.id && Array.isArray(entryIds) && entryIds.includes(watermark.id)) return true;
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const wTs = parseOrderGuardTimestamp(watermark.timestamp) || 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || typeof m !== "object") continue;
    if (watermark.id && (m.id === watermark.id || m.entryId === watermark.id)) return true;
    const mTs = parseOrderGuardTimestamp(m.timestamp ?? m.createdAt) || 0;
    const isTsMatched = wTs > 0 && (mTs === wTs || (!watermark.id && mTs > 0 && Math.abs(mTs - wTs) <= 120000));
    if (isTsMatched && (!watermark.role || m.role === watermark.role) && (!watermark.toolCallId || m.toolCallId === watermark.toolCallId || m.tool_call_id === watermark.toolCallId)) {
      return true;
    }
  }
  const lastMsg = messages[messages.length - 1];
  const lastTs = parseOrderGuardTimestamp(lastMsg?.timestamp ?? lastMsg?.createdAt) || 0;
  return wTs > 0 && lastTs > wTs;
}

function getWireBaselinesMap(): Map<string, Record<string, unknown>> | null {
  const g = globalThis as Record<string, unknown>;
  if (g.__piSessionWireBaselines instanceof Map) return g.__piSessionWireBaselines;
  if (typeof window !== "undefined") {
    const w = window as unknown as Record<string, unknown>;
    if (w.__piSessionWireBaselines instanceof Map) return w.__piSessionWireBaselines;
  }
  return null;
}

export function extractOrderGuardMessagesAndEntryIds(
  json: Record<string, unknown> | null | undefined,
  sessionId: string,
  getSessionMemoryCache?: () => Map<string, Record<string, unknown>>,
): { messages: Array<Record<string, unknown>>; entryIds: string[]; isUnchangedEnvelope: boolean } {
  if (json && json.protocol === 1) {
    const wireBaselines = getWireBaselinesMap();
    const baseline = sessionId && wireBaselines ? (wireBaselines.get(sessionId) as Record<string, unknown> | undefined) : null;
    const baselineData = baseline?.data as Record<string, unknown> | undefined;
    const baselineCtx = baselineData?.context as Record<string, unknown> | undefined;
    const dataRec = json.data as Record<string, unknown> | undefined;
    const dataCtx = dataRec?.context as Record<string, unknown> | undefined;

    if (json.mode === "reset") {
      const messages = Array.isArray(dataCtx?.messages) ? dataCtx!.messages : (Array.isArray(dataRec?.messages) ? dataRec!.messages : []);
      const entryIds = Array.isArray(dataCtx?.entryIds) ? dataCtx!.entryIds : (Array.isArray(dataRec?.entryIds) ? dataRec!.entryIds : []);
      return { messages, entryIds, isUnchangedEnvelope: false };
    }
    if (json.mode === "delta") {
      const baseMsgs = Array.isArray(baseline?.messages) ? baseline!.messages : (Array.isArray(baselineCtx?.messages) ? baselineCtx!.messages : []);
      const tailMessages = Array.isArray(json.tailMessages) ? json.tailMessages : [];
      const messages = (Number.isInteger(json.dropCount) && Number.isInteger(json.keepCount))
        ? baseMsgs.slice(json.dropCount as number, (json.dropCount as number) + (json.keepCount as number)).concat(tailMessages)
        : tailMessages;
      const entryIds = Array.isArray(dataCtx?.entryIds) ? dataCtx!.entryIds : (Array.isArray(dataRec?.entryIds) ? dataRec!.entryIds : []);
      return { messages, entryIds, isUnchangedEnvelope: false };
    }
    if (json.mode === "unchanged") {
      let messages = Array.isArray(baseline?.messages) ? baseline!.messages : (Array.isArray(baselineCtx?.messages) ? baselineCtx!.messages : []);
      let entryIds = Array.isArray(baseline?.entryIds) ? baseline!.entryIds : (Array.isArray(baselineCtx?.entryIds) ? baselineCtx!.entryIds : []);
      if (messages.length === 0 && entryIds.length === 0 && sessionId && getSessionMemoryCache) {
        const memCache = getSessionMemoryCache().get(sessionId) as { detailRequests?: Map<string, { data?: { context?: { messages?: unknown[]; entryIds?: string[] } } }> } | undefined;
        if (memCache?.detailRequests instanceof Map) {
          for (const slot of memCache.detailRequests.values()) {
            const ctx = slot?.data?.context;
            if (Array.isArray(ctx?.messages) && ctx.messages.length > 0) {
              messages = ctx.messages as Array<Record<string, unknown>>;
              entryIds = Array.isArray(ctx.entryIds) ? ctx.entryIds : [];
              break;
            }
          }
        }
      }
      if (messages.length === 0 && entryIds.length === 0 && sessionId) {
        const accepted = SESSION_HISTORY_ORDER_STATES.get(sessionId)?.latestAccepted;
        if (accepted) {
          if (accepted.messages.length > 0) messages = accepted.messages as Array<Record<string, unknown>>;
          if (accepted.entryIds.length > 0) entryIds = accepted.entryIds;
        }
      }
      return { messages, entryIds, isUnchangedEnvelope: true };
    }
  }
  const ctx = (json?.context as Record<string, unknown> | undefined);
  const messages = Array.isArray(ctx?.messages) ? ctx!.messages : (Array.isArray(json?.messages) ? json!.messages : []);
  const entryIds = Array.isArray(ctx?.entryIds) ? ctx!.entryIds : (Array.isArray(json?.entryIds) ? json!.entryIds : []);
  return { messages, entryIds, isUnchangedEnvelope: false };
}

export function extractNormalizedHistoryKey(url: string | URL): { key: string; pathname: string; tail: number; search: string } {
  try {
    const s = String(url || "");
    if (typeof URL !== "undefined") {
      const base = (typeof window !== "undefined" && window.location?.origin) ? window.location.origin : "http://localhost";
      const parsed = new URL(s, base);
      parsed.searchParams?.sort?.();
      const sortedSearch = parsed.searchParams ? parsed.searchParams.toString() : "";
      const key = sortedSearch ? `${parsed.pathname}?${sortedSearch}` : parsed.pathname;
      const tailVal = parsed.searchParams?.get("tail");
      return { key, pathname: parsed.pathname, tail: tailVal ? parseInt(tailVal, 10) : 1000, search: sortedSearch };
    }
  } catch {}
  const s = String(url || "");
  const qIdx = s.indexOf("?");
  const pathname = qIdx >= 0 ? s.slice(0, qIdx) : s;
  const tailMatch = s.match(/[?&]tail=(\d+)/);
  return { key: s, pathname, tail: tailMatch ? parseInt(tailMatch[1], 10) : 1000, search: "" };
}

function checkOrderGuardAborted(init?: RequestInit, input?: RequestInfo | URL): void {
  if (init?.signal?.aborted || (input as Request | undefined)?.signal?.aborted) {
    throw new DOMException("The user aborted a request.", "AbortError");
  }
}

function isOrderGuardStateValid(sessionId: string, state: HistoryOrderState, reqEpoch: number, isPluginEnabled: (id: string) => boolean): boolean {
  return isPluginEnabled("session-history-order-guard") && reqEpoch === orderGuardEpoch && SESSION_HISTORY_ORDER_STATES.get(sessionId) === state;
}

function cancelUnusedResponse(resp: Response | null | undefined): void {
  try {
    if (resp && !resp.bodyUsed && typeof resp.body?.cancel === "function") {
      void resp.body.cancel().catch(() => {});
    }
  } catch {}
}

function safeCreateOrderGuardResponse(bodyText: string, status?: number, statusText?: string, rawHeaders?: Headers): Response {
  const headers = new Headers();
  if (rawHeaders) {
    try {
      for (const [k, v] of rawHeaders.entries()) {
        const lk = String(k).toLowerCase();
        if (lk !== "content-encoding" && lk !== "content-length" && lk !== "transfer-encoding") headers.set(k, v);
      }
    } catch {}
  }
  if (!headers.get("Content-Type")) headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(bodyText, { status: status || 200, statusText: statusText || "OK", headers });
}

export async function wrapSessionHistoryOrderGuard(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  url: string,
  sessionId: string,
  fetchInitial: () => Promise<Response>,
  deps: HistoryOrderEngineDeps,
): Promise<Response> {
  checkOrderGuardAborted(init, input);
  if (!deps.isPluginEnabled("session-history-order-guard")) return await fetchInitial();
  const state = getOrCreateHistoryOrderState(sessionId);
  if (!state) return await fetchInitial();

  const reqEpoch = orderGuardEpoch;
  const reqSeq = ++state.requestSeq;
  const startRevision = state.revision;
  const { key: reqKey, pathname: reqPathname, tail: reqTail } = extractNormalizedHistoryKey(url);

  const response = await fetchInitial();
  checkOrderGuardAborted(init, input);
  if (!isOrderGuardStateValid(sessionId, state, reqEpoch, deps.isPluginEnabled) || !response?.ok) return response;

  let bodyText = "";
  let json: Record<string, unknown>;
  try {
    bodyText = await response.clone().text();
    checkOrderGuardAborted(init, input);
    if (!isOrderGuardStateValid(sessionId, state, reqEpoch, deps.isPluginEnabled)) return response;
    json = JSON.parse(bodyText);
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    return response;
  }

  const { messages, entryIds, isUnchangedEnvelope } = extractOrderGuardMessagesAndEntryIds(json, sessionId, deps.getSessionMemoryCache);
  const accepted = state.latestAccepted;
  if (accepted && reqEpoch === accepted.epoch && reqSeq < accepted.seq && accepted.key === reqKey) {
    if (isMessagesUpToDateWithWatermark(accepted.messages as Array<Record<string, unknown>>, state.latestWatermark, accepted.entryIds)) {
      cancelUnusedResponse(response);
      return new Response(accepted.bodyText, { status: accepted.status, statusText: accepted.statusText, headers: new Headers(accepted.headers) });
    }
  }

  const hasNewRevision = state.revision > startRevision;
  const isInitialUpToDate = (isUnchangedEnvelope && messages.length === 0 && entryIds.length === 0 && !hasNewRevision)
    ? true
    : isMessagesUpToDateWithWatermark(messages, state.latestWatermark, entryIds);
  const needsFreshRead =
    Boolean(state.latestWatermark && !isInitialUpToDate) ||
    Boolean(hasNewRevision && state.latestWatermark && !isInitialUpToDate) ||
    Boolean(accepted && reqEpoch === accepted.epoch && reqSeq < accepted.seq && accepted.key === reqKey);

  if (!needsFreshRead) {
    const prevSeq = state.latestAccepted?.seq || 0;
    state.latestAccepted = {
      seq: Math.max(prevSeq, reqSeq),
      epoch: reqEpoch, key: reqKey, pathname: reqPathname, tail: reqTail, bodyText, messages, entryIds,
      messagesCount: messages.length, status: response.status, statusText: response.statusText,
      headers: Array.from(response.headers?.entries ? response.headers.entries() : []),
    };
    return response;
  }

  const activeFetch = deps.getBaseFetch() || (typeof window !== "undefined" ? window.fetch.bind(window) : null);
  if (!activeFetch) {
    cancelUnusedResponse(response);
    const err = new Error("[session-history-order-guard] 会话历史记录落后于流式消息版本，且无可用的重读客户端") as Error & { isOrderGuardError?: boolean; fallbackResponse?: Response | null };
    err.isOrderGuardError = true;
    err.fallbackResponse = bodyText ? safeCreateOrderGuardResponse(bodyText, response.status, response.statusText, response.headers) : null;
    throw err;
  }

  let freshResponse: Response | null = null;
  let freshBodyText: string | null = null;
  let freshMessages: Array<Record<string, unknown>> = [];
  let freshEntryIds: string[] = [];
  let freshSuccess = false;

  for (let attempts = 0; attempts < 3; attempts++) {
    checkOrderGuardAborted(init, input);
    if (!isOrderGuardStateValid(sessionId, state, reqEpoch, deps.isPluginEnabled)) return freshResponse || response;
    let reqInput: RequestInfo | URL = input;
    if (attempts >= 1 && typeof input === "string" && input.includes("sync=1") && input.includes("baseRevision=")) {
      reqInput = input.replace(/[?&]baseRevision=[^&#]+/g, "").replace(/\?&/, "?");
      if (!reqInput.includes("force=1")) reqInput += "&force=1";
    }
    try {
      const prevFresh: Response | null = freshResponse;
      freshResponse = await activeFetch(reqInput, { ...init, cache: "no-store" });
      if (prevFresh && prevFresh !== freshResponse) cancelUnusedResponse(prevFresh);
    } catch (err) {
      if (deps.isRequestAborted(err, init, input)) {
        cancelUnusedResponse(freshResponse);
        cancelUnusedResponse(response);
        throw err;
      }
      break;
    }
    checkOrderGuardAborted(init, input);
    if (!isOrderGuardStateValid(sessionId, state, reqEpoch, deps.isPluginEnabled)) return freshResponse || response;
    if (freshResponse?.ok) {
      try {
        freshBodyText = await freshResponse.clone().text();
        checkOrderGuardAborted(init, input);
        if (!isOrderGuardStateValid(sessionId, state, reqEpoch, deps.isPluginEnabled)) return freshResponse;
        const freshJson = JSON.parse(freshBodyText);
        const extractedFresh = extractOrderGuardMessagesAndEntryIds(freshJson, sessionId, deps.getSessionMemoryCache);
        freshMessages = extractedFresh.messages;
        freshEntryIds = extractedFresh.entryIds;
        const isFreshUpToDate = (extractedFresh.isUnchangedEnvelope && freshMessages.length === 0 && freshEntryIds.length === 0 && state.revision === startRevision)
          ? true
          : isMessagesUpToDateWithWatermark(freshMessages, state.latestWatermark, freshEntryIds);
        if (isFreshUpToDate) {
          freshSuccess = true;
          break;
        }
      } catch {}
    }
  }

  checkOrderGuardAborted(init, input);
  if (!isOrderGuardStateValid(sessionId, state, reqEpoch, deps.isPluginEnabled)) return freshResponse || response;

  if (!freshSuccess || !freshResponse || !freshResponse.ok || !freshBodyText) {
    const err = new Error("[session-history-order-guard] 会话历史记录落后于流式消息版本，已阻止过期快照覆盖界面") as Error & { isOrderGuardError?: boolean; fallbackResponse?: Response | null };
    err.isOrderGuardError = true;
    err.fallbackResponse = (freshResponse && freshResponse.ok && freshBodyText)
      ? safeCreateOrderGuardResponse(freshBodyText, freshResponse.status, freshResponse.statusText, freshResponse.headers)
      : (bodyText ? safeCreateOrderGuardResponse(bodyText, response.status, response.statusText, response.headers) : null);
    cancelUnusedResponse(freshResponse);
    cancelUnusedResponse(response);
    throw err;
  }

  cancelUnusedResponse(response);

  const prevSeq = state.latestAccepted?.seq || 0;
  state.latestAccepted = {
    seq: Math.max(prevSeq, reqSeq),
    epoch: reqEpoch, key: reqKey, pathname: reqPathname, tail: reqTail,
    bodyText: freshBodyText, messages: freshMessages, entryIds: freshEntryIds,
    messagesCount: freshMessages.length, status: freshResponse.status, statusText: freshResponse.statusText,
    headers: Array.from(freshResponse.headers?.entries ? freshResponse.headers.entries() : []),
  };
  return freshResponse;
}

export function isTransientFetchError(
  err: unknown,
  init?: RequestInit,
  input?: RequestInfo | URL,
  isRequestAbortedFn?: (e: unknown, i?: RequestInit, u?: RequestInfo | URL) => boolean,
): boolean {
  if (!err || isRequestAbortedFn?.(err, init, input)) return false;
  if (err instanceof TypeError) return true;
  return /failed to fetch|load failed|networkerror|network request failed|fetch failed/i.test(String((err as Error)?.message || err || ""));
}

export function normalizeFallbackSessionData(rawData: unknown, sessionId: string): Record<string, unknown> | null {
  if (!rawData || typeof rawData !== "object") return null;
  const raw = rawData as Record<string, unknown>;
  const base = raw.protocol === 1 && raw.data && typeof raw.data === "object" ? (raw.data as Record<string, unknown>) : raw;
  const ctx = base.context as Record<string, unknown> | undefined;
  const rawMessages = Array.isArray(ctx?.messages) ? ctx!.messages : (Array.isArray(base.messages) ? (base.messages as unknown[]) : null);
  if (!Array.isArray(rawMessages)) return null;
  const rawEntryIds = Array.isArray(ctx?.entryIds) ? (ctx!.entryIds as string[]) : (Array.isArray(base.entryIds) ? (base.entryIds as string[]) : []);
  const alignedEntryIds = rawEntryIds.length === rawMessages.length && rawEntryIds.every((id) => typeof id === "string" && id.length > 0)
    ? rawEntryIds
    : rawMessages.map((m, idx) => {
        const rec = m as Record<string, unknown> | undefined;
        const cand = rawEntryIds[idx] || rec?.id || rec?.entryId;
        return typeof cand === "string" && cand.length > 0 ? cand : `fallback-entry-${idx}`;
      });
  return {
    ...base,
    sessionId: base.sessionId || sessionId,
    leafId: base.leafId ?? (alignedEntryIds.at(-1) || null),
    context: {
      ...(ctx || {}),
      messages: rawMessages,
      entryIds: alignedEntryIds,
      oldestEntryId: ctx?.oldestEntryId ?? (alignedEntryIds[0] || null),
      hasMore: Boolean(ctx?.hasMore),
    },
  };
}

export async function buildFallbackSessionHistoryResponse(
  sessionId: string,
  requestUrl: string,
  deps: Pick<HistoryOrderEngineDeps, "getSessionMemoryCache" | "createCachedResponse" | "findCompatibleSessionDetail" | "isSnapshotComplete" | "readPersistentSessionDetail">,
): Promise<Response | null> {
  if (!sessionId) return null;
  const urlStr = String(requestUrl || "");
  const isSyncReq = /[?&]sync=1(?:&|$)/.test(urlStr);
  let reqBaseRev: string | null = null;
  try {
    reqBaseRev = new URL(urlStr, typeof window !== "undefined" && window.location ? window.location.href : "http://localhost").searchParams.get("baseRevision");
  } catch {
    const m = urlStr.match(/[?&]baseRevision=([^&#]+)/);
    if (m) reqBaseRev = decodeURIComponent(m[1]);
  }

  const wireBaselines = getWireBaselinesMap();
  const baseline = wireBaselines ? (wireBaselines.get(sessionId) as Record<string, unknown> | undefined) : null;
  const accepted = SESSION_HISTORY_ORDER_STATES.get(sessionId)?.latestAccepted;
  if (accepted?.bodyText) {
    let canUseAcceptedRaw = true;
    try {
      const parsedAcc = JSON.parse(accepted.bodyText);
      if (parsedAcc?.protocol === 1 && (parsedAcc.mode === "unchanged" || parsedAcc.mode === "delta")) {
        const targetRev = parsedAcc.mode === "unchanged" ? parsedAcc.revision : parsedAcc.baseRevision;
        if (!baseline?.revision || baseline.revision !== targetRev) canUseAcceptedRaw = false;
      }
    } catch {}
    if (canUseAcceptedRaw) {
      return new Response(accepted.bodyText, { status: accepted.status || 200, statusText: accepted.statusText || "OK", headers: new Headers(accepted.headers || { "Content-Type": "application/json" }) });
    }
  }

  if (baseline) {
    if (isSyncReq) {
      if (reqBaseRev && baseline.revision && reqBaseRev === baseline.revision) {
        return deps.createCachedResponse({ protocol: 1, mode: "unchanged", revision: baseline.revision }, {}, "FALLBACK_WIRE_UNCHANGED");
      }
      if (baseline.data) {
        const normData = normalizeFallbackSessionData(baseline.data, sessionId) || (baseline.data as Record<string, unknown>);
        return deps.createCachedResponse({ protocol: 1, mode: "reset", revision: baseline.revision || normData.snapshotRevision || null, data: normData }, {}, "FALLBACK_WIRE_RESET");
      }
    } else if (baseline.data) {
      return deps.createCachedResponse(normalizeFallbackSessionData(baseline.data, sessionId) || baseline.data, {}, "FALLBACK_WIRE_DATA");
    }
  }

  const g = globalThis as Record<string, unknown>;
  const w = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : {};
  const viewCache = (g.__piSessionViewCache instanceof Map ? g.__piSessionViewCache : null) || (w.__piSessionViewCache instanceof Map ? w.__piSessionViewCache : null);
  const viewEntry = viewCache?.get(sessionId) as Record<string, unknown> | undefined;
  if (viewEntry && Array.isArray(viewEntry.messages)) {
    const sessionData = normalizeFallbackSessionData({
      sessionId, snapshotRevision: viewEntry.revision || null, leafId: viewEntry.leafId ?? null, tree: viewEntry.summaryTree,
      treeFormat: "summary", stats: viewEntry.stats, totalActiveMs: viewEntry.totalActiveMs,
      context: {
        messages: viewEntry.messages,
        entryIds: Array.isArray(viewEntry.entryIds) ? viewEntry.entryIds : (Array.isArray(viewEntry.loadedEntryIds) ? viewEntry.loadedEntryIds : []),
        oldestEntryId: viewEntry.oldestEntryId ?? null, hasMore: Boolean(viewEntry.hasMore),
        thinkingLevel: viewEntry.thinkingLevel || "off", model: viewEntry.model ?? null,
      },
    }, sessionId);
    if (sessionData) {
      if (isSyncReq) return deps.createCachedResponse({ protocol: 1, mode: "reset", revision: viewEntry.revision || null, data: sessionData }, {}, "FALLBACK_VIEW_CACHE");
      return deps.createCachedResponse(sessionData, {}, "FALLBACK_VIEW_CACHE");
    }
  }

  const memEntry = deps.getSessionMemoryCache().get(sessionId) as (Record<string, unknown> & { detailRequests?: Map<string, { data?: unknown }> }) | undefined;
  let cachedData = memEntry ? deps.findCompatibleSessionDetail(memEntry, urlStr)?.data : null;
  if (!cachedData && memEntry?.detailRequests instanceof Map) {
    for (const slot of memEntry.detailRequests.values()) {
      if (slot?.data && deps.isSnapshotComplete(slot.data)) {
        cachedData = slot.data;
        break;
      }
    }
  }
  if (!cachedData) {
    try { cachedData = await deps.readPersistentSessionDetail(sessionId, urlStr); } catch {}
  }
  if (cachedData) {
    const normData = normalizeFallbackSessionData(cachedData, sessionId) || (cachedData as Record<string, unknown>);
    if (isSyncReq) return deps.createCachedResponse({ protocol: 1, mode: "reset", revision: normData.snapshotRevision || null, data: normData }, {}, "FALLBACK_CACHE");
    return deps.createCachedResponse(normData, {}, "FALLBACK_CACHE");
  }
  return null;
}

export async function fetchAuthoritativeHistory(
  thisArg: unknown,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  url: string,
  deps: HistoryOrderEngineDeps,
): Promise<Response> {
  const sessionId = deps.extractSessionIdFromUrl(url);
  const isPrimary = deps.isPrimaryHistoryRequest(url);
  const activeFetch = deps.getBaseFetch() || fetch;
  const warning = typeof document !== "undefined" ? document.querySelector("[data-pi-enh-history-sync-warning]") : null;
  if (warning && warning.getAttribute("data-pi-enh-history-sync-warning") !== deps.getActiveSessionId() && sessionId) {
    deps.clearHistorySyncWarning();
  }
  const runFetch = async () => deps.isPluginEnabled("session-memory-cache")
    ? await deps.cachedSessionFetch.call(thisArg, input, init)
    : await activeFetch(input, { ...init, cache: "no-store" });
  try {
    let response: Response;
    try {
      response = await runFetch();
    } catch (firstErr) {
      if (isTransientFetchError(firstErr, init, input, deps.isRequestAborted)) {
        await new Promise((r) => setTimeout(r, 220));
        response = await activeFetch(input, { ...init, cache: "no-store" });
      } else {
        throw firstErr;
      }
    }
    if (isPrimary && sessionId && sessionId === deps.getActiveSessionId()) {
      if (response.ok) deps.clearHistorySyncWarning();
      else deps.showHistorySyncWarning(sessionId);
    }
    return response;
  } catch (error) {
    if (isPrimary && sessionId && isTransientFetchError(error, init, input, deps.isRequestAborted)) {
      const fallbackResp = await buildFallbackSessionHistoryResponse(sessionId, url, deps);
      if (fallbackResp) {
        deps.scheduleTerminalSyncCheck?.(sessionId, { reason: "network_fallback", force: true });
        return fallbackResp;
      }
    }
    if (isPrimary && sessionId && !deps.isRequestAborted(error, init, input) && sessionId === deps.getActiveSessionId()) {
      deps.showHistorySyncWarning(sessionId);
    }
    throw error;
  }
}

export interface NativeHistoryOrderEngineApi {
  clearSessionHistoryOrderState: typeof clearSessionHistoryOrderState;
  getOrCreateHistoryOrderState: typeof getOrCreateHistoryOrderState;
  parseOrderGuardTimestamp: typeof parseOrderGuardTimestamp;
  handleSessionHistoryOrderStreamEvent: typeof handleSessionHistoryOrderStreamEvent;
  handleSessionHistoryOrderAction: typeof handleSessionHistoryOrderAction;
  shouldProtectSessionHistoryOrder: typeof shouldProtectSessionHistoryOrder;
  isMessagesUpToDateWithWatermark: typeof isMessagesUpToDateWithWatermark;
  extractOrderGuardMessagesAndEntryIds: typeof extractOrderGuardMessagesAndEntryIds;
  extractNormalizedHistoryKey: typeof extractNormalizedHistoryKey;
  wrapSessionHistoryOrderGuard: typeof wrapSessionHistoryOrderGuard;
  isTransientFetchError: typeof isTransientFetchError;
  normalizeFallbackSessionData: typeof normalizeFallbackSessionData;
  buildFallbackSessionHistoryResponse: typeof buildFallbackSessionHistoryResponse;
  fetchAuthoritativeHistory: typeof fetchAuthoritativeHistory;
}

export function createNativeHistoryOrderEngine(): NativeHistoryOrderEngineApi {
  return {
    clearSessionHistoryOrderState,
    getOrCreateHistoryOrderState,
    parseOrderGuardTimestamp,
    handleSessionHistoryOrderStreamEvent,
    handleSessionHistoryOrderAction,
    shouldProtectSessionHistoryOrder,
    isMessagesUpToDateWithWatermark,
    extractOrderGuardMessagesAndEntryIds,
    extractNormalizedHistoryKey,
    wrapSessionHistoryOrderGuard,
    isTransientFetchError,
    normalizeFallbackSessionData,
    buildFallbackSessionHistoryResponse,
    fetchAuthoritativeHistory,
  };
}

export function installNativeHistoryOrderEngine(): NativeHistoryOrderEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as { __PI_ENH_HISTORY_ORDER_ENGINE__?: NativeHistoryOrderEngineApi };
  if (win.__PI_ENH_HISTORY_ORDER_ENGINE__) return win.__PI_ENH_HISTORY_ORDER_ENGINE__;
  const api = createNativeHistoryOrderEngine();
  win.__PI_ENH_HISTORY_ORDER_ENGINE__ = api;
  window.dispatchEvent(new Event("pi-enh-history-order-ready"));
  return api;
}
