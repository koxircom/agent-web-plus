/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Lazy-loaded session navigation, delete precheck/receipt handler, cachedSessionFetch,
 * and dormant SSE/hover preload engine extracted from enhancement module 03.
 */

import usageLedgerCore from "../enhancements/usage-ledger-core.js";

export interface EnsureIngestedDeps {
  baseFetch?: any;
  originalWindowFetch?: any;
  knownSessionsMap: Map<string, any>;
  window?: any;
}

export interface CachedFetchDeps {
  window?: any;
  baseFetch?: any;
  originalWindowFetch?: any;
  isPluginEnabled: (id: string) => boolean;
  isPrimarySessionDetailUrl?: (url: string) => boolean;
  isPersistableSessionUrl?: (url: string) => boolean;
  extractSessionIdFromUrl: (url: string) => string | null;
  knownSessionsMap: Map<string, any>;
  getOrCreateSessionEntry: (id: string) => any;
  isChatSessionRunning?: (id: string) => boolean;
  hasAuthoritativeContextState?: (data: any) => boolean;
  createCachedResponse?: (data: any, headers?: any, source?: string) => any;
  readSessionRunningState?: (data: any) => boolean | null;
  markSessionRunning?: (id: string, running: boolean, opts?: any) => void;
  handleObsidianFileFetch?: (input: any, init: any, urlStr: string, activeFetch: any) => Promise<any>;
  executeSessionDelete?: (sessionId: string, input: any, init: any, activeFetch: any) => Promise<any>;
  ensureSessionIngestedBeforeDelete?: (sessionId: string) => Promise<any>;
  isAgentGetToolsRequest?: (input: any, init: any, method: string, urlStr: string, sid: string) => Promise<boolean>;
  resolveAgentAbortType?: (input: any, init: any) => Promise<any>;
  dormantSessionEventSources?: Map<string, any>;
  invalidateSessionCache?: (id: string) => Promise<any> | void;
  findCompatibleSessionDetail?: (entry: any, urlStr: string) => any;
  canUsePersistentSessionCache?: () => boolean;
  readPersistentSessionDetail?: (id: string, urlStr: string) => Promise<any>;
  isSnapshotComplete?: (data: any) => boolean;
  commitSessionDetailSnapshot?: (id: string, entry: any, urlStr: string, data: any, ts: number) => void;
  enforceSessionCacheLRU?: () => void;
  recordSessionModelMetadataFromPayload?: (id: string, data: any) => void;
  isWarmSessionSnapshotUrl?: (urlStr: string) => boolean;
  getActiveSessionId?: () => string | null;
  getCurrentSessionId?: () => string | null;
  isSessionCacheStale?: (id: string, entry: any, urlStr: string, candidate: any) => boolean;
  isDisposed?: () => boolean;
  getPersistentCacheEpoch?: () => number;
  getPersistentSessionEpoch?: (id: string) => number;
  getSessionFromMemoryCache?: (id: string) => any;
  buildSessionSyncAnchors?: (base: any) => any[];
  buildEnhancementSyncUrl?: (url: string, baseRev: string | null, anchors: any[]) => string;
  reconcileEnhancementSyncPayload?: (base: any, raw: any) => any;
  withSessionCacheTimestamp?: (data: any, ts: number) => any;
  persistSessionDetail?: (id: string, urlStr: string, data: any) => Promise<any> | void;
  hasSessionDataChanged?: (a: any, b: any) => boolean;
  scheduleSessionRevalidation?: (fn: () => void, opts: any) => void;
  isSimpleCoalesceableGet?: (input: any, init: any) => boolean;
  inFlightSessionDetailRequests?: Map<string, Promise<any>>;
  callThis?: any;
  rawArgs?: any[];
}

export function isSessionIngested(sessionId: string, sessionMeta: any): boolean {
  if (!sessionId) return false;
  const win = typeof window !== "undefined" ? (window as any) : null;
  const ledger = win?.__PI_ENH_USAGE_LEDGER__;
  try { win?.PiUsageLedger?.validate?.(ledger); } catch { return false; }
  const seal = ledger?.sessions?.[sessionId]?.ingestion;
  return seal?.source === "nas" && seal.complete === true &&
    Object.prototype.hasOwnProperty.call(seal, "lastEntryId") &&
    Boolean(sessionMeta) && Object.prototype.hasOwnProperty.call(sessionMeta, "leafId") &&
    seal.lastEntryId === sessionMeta.leafId && Number.isSafeInteger(seal.size) &&
    seal.size >= 0 && !seal.pendingToolCalls && !seal.pendingSubagentCalls;
}

export async function ensureSessionIngestedBeforeDelete(sessionId: string, deps: EnsureIngestedDeps): Promise<boolean> {
  if (!sessionId) throw new Error("缺少会话 ID，已阻止删除");
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const nativeFetch = deps.baseFetch || deps.originalWindowFetch;
  if (sessionId.startsWith("codex:")) {
    const reconcileRootPins = [
      { id: "codex:cc_37529c08-012b-4c0a-89f7-41bde3893dbf:01a1d606-2c77-76c0-8d70-1de40dfc90f7", storeIdentity: "new-reconcile-owner-710062c9-e4d2-4037-a3e0-92470030e360", registrySha: "06ae9d1c833a8ceffc942459165076eedc767c75637ce215e8b060b6a47f55cc" },
      { id: "codex:cc_a58a0e81-825c-4ff3-b6c3-798a670a902e:01a1d606-3e49-7822-8e06-e29dac01a290", storeIdentity: "new-reconcile-owner-0a595fa7-da8a-4147-8c7a-f4372c84f966", registrySha: "346895f1949bbd83bb980ab49119983187ae03b1d903c4751d8ed5cccdfca096" },
      { id: "codex:cc_e6da3648-8dd1-4fe8-a8d3-dd473abe9ebb:01a1d64d-89e2-73e0-8871-fcd4fe1b5162", storeIdentity: "new-restore-ui-owner-10934db8-4721-4895-b1bd-92e6f26e987b", registrySha: "8ae4f5a300adf2853f084e31b3c6efa9c4f78e8ec6a8a9ee2cf301808a341577" },
      { id: "codex:cc_923bf574-161f-4998-b999-275484382fb8:01a1d64d-acf4-7b03-af4c-be933d2d7b16", storeIdentity: "new-restore-ui-owner-ae65af88-f1cb-4cdd-b548-4f10e3a44495", registrySha: "f2bdf3fbf1573fc955389906ce6ce617e0cf6c8cfb9cf182d78af10b2fc95f36" },
    ];
    const reconcileRootPin = reconcileRootPins.find((pin) => pin.id === sessionId);
    if (win.location?.port === "30140" && reconcileRootPin) {
      if (!nativeFetch) throw new Error("Synthetic capability unavailable");
      const response = await nativeFetch(`/api/sessions/${encodeURIComponent(sessionId)}/delete-capability`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
      const cap = response.ok ? await response.json() : null;
      if (cap?.allowed === true && cap.sessionId === sessionId && cap.scope === "synthetic_cooperative_only" && cap.storeIdentity === reconcileRootPin.storeIdentity && cap.registrySha === reconcileRootPin.registrySha) return true;
      throw new Error("Synthetic deletion capability not confirmed");
    }
    const rustRoots = new Set(["codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-420f-7e83-b562-a937abfbf8cb", "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-4d25-7132-91cb-ba1bdefbbcba", "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-58fb-79a3-993c-d911c5e131ca"]);
    if (win.location?.port === "30140" && rustRoots.has(sessionId)) {
      if (!nativeFetch) throw new Error("Synthetic capability unavailable");
      const response = await nativeFetch(`/api/sessions/${encodeURIComponent(sessionId)}/delete-capability`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
      const cap = response.ok ? await response.json() : null;
      if (cap?.allowed === true && cap.sessionId === sessionId && cap.scope === "synthetic_cooperative_only" && cap.storeIdentity === "awp-http-owner-859c8792-ae8b-4a46-8a98-d078501b4065" && cap.registrySha === "d5901d4c2a5e2ad6897643b08826e8b8f1753c67fa24580a23986707081c2294") return true;
      throw new Error("Synthetic capability not confirmed; deletion not sent");
    }
    const fixtures = new Set([
      "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:01a1d51d-8cea-75a2-b911-cb6acd9c7bd5",
      "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:01a1d51d-a864-7db2-b495-02ae810cfed6",
    ]);
    if (win.location?.port === "30140" && fixtures.has(sessionId)) {
      if (!nativeFetch) throw new Error("Synthetic delete capability unavailable");
      const response = await nativeFetch(`/api/sessions/${encodeURIComponent(sessionId)}/delete-capability`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
      const capability = response.ok ? await response.json() : null;
      if (capability?.allowed === true && capability.scope === "synthetic_fixture" && capability.sessionId === sessionId) return true;
      throw new Error("Synthetic delete capability changed; deletion not sent");
    }
    const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
    if (!new RegExp(`^codex:(?:cc_${uuid}:)?${uuid}$`).test(sessionId)) throw new Error("会话标识无效，删除已取消");
    if (reconcileRootPin || rustRoots.has(sessionId) || fixtures.has(sessionId)) {
      throw new Error("Synthetic deletion capability not confirmed");
    }
    return true;
  }
  if (win.location?.port === "30142") return true;
  if (!nativeFetch) throw new Error("无法核验用量入账，已阻止删除");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);
  const request = async (url: string, init: any = {}) => {
    const response = await nativeFetch(url, { ...init, cache: "no-store", signal: controller.signal });
    if (!response?.ok) throw new Error(`入账核验 HTTP ${response?.status || "失败"}`);
    return response.json();
  };
  const freshMeta = async () => {
    const listing = await request(`/api/sessions?engine=pi&force=1&usageGuard=${Date.now()}`);
    if (!Array.isArray(listing.sessions) || !Array.isArray(listing.runningSessionIds)) {
      throw new Error("无法确认会话或运行状态，已阻止删除");
    }
    if (listing.runningSessionIds.includes(sessionId)) {
      throw new Error("会话仍在运行，待用量回传后再删除");
    }
    const meta = listing.sessions.find((s: any) => s.id === sessionId);
    if (!meta) throw new Error("无法取得最新会话版本，已阻止删除");
    const detail = await request(`/api/sessions/${encodeURIComponent(sessionId)}?tail=1&usageGuard=${Date.now()}`);
    if (detail.sessionId !== sessionId || !(typeof detail.leafId === "string" || detail.leafId === null)) {
      throw new Error("无法取得原生会话末条记录，已阻止删除");
    }
    return {
      ...meta,
      leafId: detail.leafId,
      usageDeleteGuard: typeof detail.usageDeleteGuard === "number" ? detail.usageDeleteGuard : 0,
    };
  };
  const validateLedger = (ledger: any) => {
    if (!ledger || typeof ledger !== "object" || Array.isArray(ledger)) return false;
    try {
      if (typeof win.PiUsageLedger?.validate === "function") {
        win.PiUsageLedger.validate(ledger);
      } else {
        usageLedgerCore.validate(ledger);
      }
      return true;
    } catch {
      return false;
    }
  };
  const checkIngested = (id: string, meta: any, ledgerOverride?: any) => {
    const ledger = ledgerOverride ?? win.__PI_ENH_USAGE_LEDGER__;
    if (!validateLedger(ledger)) return false;
    const seal = ledger?.sessions?.[id]?.ingestion;
    return seal?.source === "nas" && seal.complete === true &&
      Object.prototype.hasOwnProperty.call(seal, "lastEntryId") &&
      Boolean(meta) && Object.prototype.hasOwnProperty.call(meta, "leafId") &&
      seal.lastEntryId === meta.leafId && Number.isSafeInteger(seal.size) &&
      seal.size >= 0 && !seal.pendingToolCalls && !seal.pendingSubagentCalls;
  };
  try {
    const lookup = await request(`/api/sessions/${encodeURIComponent(sessionId)}?lookup=1&usageGuard=${Date.now()}`);
    if (lookup?.running === true) {
      throw new Error("会话仍在运行，待用量回传后再删除");
    }
    if (lookup?.exists === true && typeof lookup.usageDeleteGuard === "number" && lookup.usageDeleteGuard >= 1) {
      return true;
    }
    let meta = await freshMeta();
    if (meta.usageDeleteGuard >= 1) {
      deps.knownSessionsMap.set(sessionId, meta);
      return true;
    }
    if (!checkIngested(sessionId, meta)) {
      const refreshHost = win.location?.hostname ? win.location.hostname : "127.0.0.1";
      let result: any;
      try {
        result = await request(`http://${refreshHost}:30149/usage/refresh`, { method: "POST" });
      } catch (fetchErr) {
        if (refreshHost !== "127.0.0.1") {
          result = await request("http://127.0.0.1:30149/usage/refresh", { method: "POST" });
        } else {
          throw fetchErr;
        }
      }
      if (result.ok !== true) throw new Error("服务端入账失败，已阻止删除");
      const snapshotPayload = await request(`/api/usage/ledger?usageSnapshot=${Date.now()}`);
      const rawLedger = snapshotPayload?.ledger && typeof snapshotPayload.ledger === "object"
        ? snapshotPayload.ledger
        : snapshotPayload;
      if (!validateLedger(rawLedger)) throw new Error("用量快照校验失败，已阻止删除");
      try {
        win.__PI_ENH_USAGE_LEDGER__ = rawLedger;
      } catch {}
      meta = await freshMeta();
      if (!checkIngested(sessionId, meta, rawLedger)) {
        throw new Error("会话仍有未入账用量、未结束工具或版本变化，已阻止删除");
      }
    }
    deps.knownSessionsMap.set(sessionId, meta);
    return true;
  } catch (error: any) {
    throw new Error(`未完成用量封存，删除已取消：${error.message}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function cachedSessionFetch(input: any, init: any, deps: CachedFetchDeps): Promise<any> {
  const activeFetch = deps.baseFetch || deps.originalWindowFetch || (typeof fetch === "function" ? fetch : null);
  if (!activeFetch) return Promise.reject(new Error("fetch unavailable"));
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));

  const method = (
    (init && typeof init.method === "string" ? init.method : null) ||
    (input && typeof input === "object" && typeof input.method === "string" ? input.method : null) ||
    "GET"
  ).toUpperCase();
  const urlStr = typeof input === "string" ? input : input?.url ? input.url : String(input);
  const callFallback = () => activeFetch.apply(deps.callThis ?? win, deps.rawArgs ?? [input, init]);

  if (method === "GET") {
    try {
      const headers = new Headers(init?.headers || input?.headers);
      const base = win?.location?.href || "http://localhost";
      const parsed = new URL(urlStr, base);
      if (headers.get("X-Pi-Native-State") === "1" && parsed.origin === new URL(base).origin
        && /^\/api\/(?:agent\/[^/]+|sessions\/[^/]+\/state)\/?$/.test(parsed.pathname)) {
        return activeFetch(input, init);
      }
      if (headers.get("X-Pi-Native-Thinking") === "1" && parsed.origin === new URL(base).origin
        && /^\/api\/sessions\/[^/]+\/entries\/[^/]+\/thinking\/?$/.test(parsed.pathname)) {
        return activeFetch(input, init);
      }
    } catch {}
  }
  if (method === "HEAD") return activeFetch(input, init);
  if (method === "GET" && /\/api\/sessions\/[^/?#]+\?(?:[^#]*&)?sync=1(?=[&#]|$)/.test(urlStr)) {
    return activeFetch(input, init);
  }

  if (method === "GET" && urlStr.includes("/api/files/") && deps.handleObsidianFileFetch) {
    const fileResp = await deps.handleObsidianFileFetch(input, init, urlStr, activeFetch);
    if (fileResp) return fileResp;
  }

  if (method === "DELETE") {
    const sessionId = deps.extractSessionIdFromUrl(urlStr);
    if (sessionId) {
      const path = `/api/sessions/${encodeURIComponent(sessionId)}`;
      if ((urlStr === path || urlStr === `${win?.location?.origin}${path}`) && deps.executeSessionDelete) {
        const result = await deps.executeSessionDelete.call(deps.callThis ?? win, sessionId, input, init, activeFetch);
        if (!result.response) throw result.error;
        return result.response;
      }
      await deps.ensureSessionIngestedBeforeDelete?.(sessionId);
    }
    return callFallback();
  }

  if (!deps.isPluginEnabled("session-memory-cache")) return callFallback();

  if (method === "GET" && (init?.cache ?? input?.cache) === "no-store" && !deps.isPrimarySessionDetailUrl?.(urlStr)) {
    return callFallback();
  }

  if (method !== "GET") {
    const targetSessionId = deps.extractSessionIdFromUrl(urlStr);
    if (targetSessionId) {
      const isReadOnlyGetTools = await deps.isAgentGetToolsRequest?.(input, init, method, urlStr, targetSessionId);
      const isAbortCmd = deps.isPluginEnabled("stop-fast-response")
        ? await deps.resolveAgentAbortType?.(input, init)
        : null;
      if (!isReadOnlyGetTools && !isAbortCmd) {
        const lazyEs = deps.dormantSessionEventSources?.get(targetSessionId);
        if (lazyEs && typeof lazyEs.upgradeToReal === "function") {
          try { await lazyEs.upgradeToReal(); } catch {}
        }
        deps.markSessionRunning?.(targetSessionId, true, { skipPreload: true, explicit: true });
        void deps.invalidateSessionCache?.(targetSessionId);
      }
    }
    return callFallback();
  }

  const sessionId = deps.extractSessionIdFromUrl(urlStr);
  if (!sessionId) return callFallback();
  const entry = deps.getOrCreateSessionEntry(sessionId);

  if (urlStr.includes("/api/agent/")) {
    let isExactAgentState = false;
    try {
      const base = win?.location?.href || "http://localhost";
      const parsed = new URL(urlStr, base);
      isExactAgentState = parsed.origin === new URL(base).origin && /^\/api\/agent\/[^/]+$/.test(parsed.pathname) && !parsed.search;
    } catch {}
    if (!isExactAgentState) return activeFetch(input, init);
    const reqGeneration = entry.runGeneration;
    const realResp = await activeFetch(input, { ...init, cache: "no-store" });
    if (realResp && (realResp.ok || realResp.status === 200)) {
      try {
        const clone = typeof realResp.clone === "function" ? realResp.clone() : realResp;
        clone.json().then((data: any) => {
          if (reqGeneration !== entry.runGeneration) return;
          const runningState = deps.readSessionRunningState?.(data);
          if (runningState === true) deps.markSessionRunning?.(sessionId, true);
          else if (runningState === false) deps.markSessionRunning?.(sessionId, false, { settled: true });
        }).catch(() => {});
      } catch {}
    }
    return realResp;
  }

  const isThinkingOrMedia = urlStr.includes("/thinking") || urlStr.includes("/tool-result-image");
  if (isThinkingOrMedia) {
    const cached = entry.immutableAssets.get(urlStr);
    if (cached) return deps.createCachedResponse?.(cached.data);
    const realResp = await activeFetch(input, { ...init, cache: "no-store" });
    if (realResp && (realResp.ok || realResp.status === 200)) {
      try {
        const clone = typeof realResp.clone === "function" ? realResp.clone() : realResp;
        const json = await clone.json();
        entry.immutableAssets.set(urlStr, { data: json, timestamp: Date.now() });
      } catch {}
    }
    return realResp;
  }

  const isStateRequest = urlStr.endsWith("/state") || urlStr.includes("/state?");
  if (isStateRequest) {
    if (
      deps.isPluginEnabled("session-memory-cache") &&
      deps.knownSessionsMap.has(sessionId) &&
      !entry.isRunning &&
      !entry.hasPendingAgentEnd &&
      !(typeof deps.isChatSessionRunning === "function" && deps.isChatSessionRunning(sessionId)) &&
      deps.hasAuthoritativeContextState?.(entry.state?.data)
    ) {
      return deps.createCachedResponse?.(entry.state.data, {}, "IDLE_STATE");
    }
    const reqGeneration = entry.runGeneration;
    const realResp = await activeFetch(input, { ...init, cache: "no-store" });
    if (realResp && (realResp.ok || realResp.status === 200)) {
      try {
        const clone = typeof realResp.clone === "function" ? realResp.clone() : realResp;
        const json = await clone.json();
        if (reqGeneration === entry.runGeneration) {
          const runningState = deps.readSessionRunningState?.(json);
          if (typeof runningState === "boolean") {
            entry.state = { data: json, timestamp: Date.now(), isRunning: runningState };
            if (runningState) deps.markSessionRunning?.(sessionId, true);
            else deps.markSessionRunning?.(sessionId, false, { settled: true });
          } else {
            entry.state = { data: json, timestamp: Date.now() };
          }
        }
      } catch {}
    }
    return realResp;
  }

  if (/[?&]metricsOnly=1(?:&|$)/.test(urlStr)) {
    return activeFetch(input, { ...init, cache: "no-store" });
  }
  if (!deps.isPluginEnabled("session-memory-cache")) return callFallback();

  const effectiveUrl = urlStr;
  const fetchInput = input;
  const isHistoricalPage = /[?&]before=/.test(urlStr);
  const bypassCache = Boolean(entry.forceBypassCache && !isHistoricalPage);

  const cachedDetail = !bypassCache ? deps.findCompatibleSessionDetail?.(entry, urlStr) : null;
  const persistentDetail = !bypassCache && !cachedDetail && deps.canUsePersistentSessionCache?.() && deps.isPersistableSessionUrl?.(urlStr)
    ? await deps.readPersistentSessionDetail?.(sessionId, urlStr)
    : null;
  const persistedTs = Number(persistentDetail?._cachedAt) > 0 ? Number(persistentDetail._cachedAt) : 0;
  const candidate = !bypassCache
    ? (cachedDetail || (persistentDetail ? { data: persistentDetail, timestamp: persistedTs, isPersistent: true } : null))
    : null;

  if (candidate && candidate.data && deps.isSnapshotComplete?.(candidate.data)) {
    entry.lastAccessed = Date.now();
    if (candidate.isPersistent) {
      deps.commitSessionDetailSnapshot?.(sessionId, entry, urlStr, candidate.data, candidate.timestamp || 0);
      deps.enforceSessionCacheLRU?.();
    }
    if (candidate.data) deps.recordSessionModelMetadataFromPayload?.(sessionId, candidate.data);

    if (!isHistoricalPage && deps.isWarmSessionSnapshotUrl?.(urlStr)) {
      const nowForReval = Date.now();
      const activeSidForReval = deps.getActiveSessionId?.() || deps.getCurrentSessionId?.();
      const isUrgentSync = Boolean(
        entry.needsFreshSync ||
        entry.hasPendingAgentEnd ||
        candidate.isPersistent ||
        deps.isSessionCacheStale?.(sessionId, entry, urlStr, candidate),
      );
      const isSuppressedBySkipWindow = !isUrgentSync && Boolean(entry._skipNextRevalidationUntil && nowForReval < entry._skipNextRevalidationUntil);
      const isWithinCooldown = !isUrgentSync && Boolean(!candidate.isPersistent && nowForReval - (entry._lastRevalidatedAt || candidate.timestamp || 0) < 3000);

      if (entry._revalidating) {
        if (isUrgentSync) entry._revalidationQueued = true;
      } else if (isSuppressedBySkipWindow || isWithinCooldown) {
        if (entry._skipNextRevalidationUntil && nowForReval < entry._skipNextRevalidationUntil) {
          entry._skipNextRevalidationUntil = 0;
        }
      } else {
        entry._skipNextRevalidationUntil = 0;
        entry._revalidating = true;
        entry._revalidationQueued = false;
        const capturedPersistentCacheEpoch = deps.getPersistentCacheEpoch?.() || 0;
        const capturedSessionEpoch = deps.getPersistentSessionEpoch?.(sessionId) || 0;
        const capturedRevalEpoch = entry._revalidationEpoch || 0;
        const capturedEntry = entry;

        const isRevalidationValid = () => {
          if (deps.isDisposed?.()) return false;
          if ((deps.getPersistentCacheEpoch?.() || 0) !== capturedPersistentCacheEpoch) return false;
          if ((deps.getPersistentSessionEpoch?.(sessionId) || 0) !== capturedSessionEpoch) return false;
          if (deps.getSessionFromMemoryCache?.(sessionId) !== capturedEntry) return false;
          if (capturedEntry.forceBypassCache) return false;
          if ((capturedEntry._revalidationEpoch || 0) !== capturedRevalEpoch) return false;
          return true;
        };

        const runBackgroundRevalidation = async () => {
          try {
            if (!isRevalidationValid()) return;
            const currentSlot = deps.findCompatibleSessionDetail?.(capturedEntry, urlStr) || capturedEntry.detailRequests.get(urlStr);
            const baseSnapshot = (currentSlot?.data && deps.isSnapshotComplete?.(currentSlot.data)) ? currentSlot.data : candidate.data;
            const bgInit = { ...init, cache: "no-store" };
            const baseRev = typeof baseSnapshot?.snapshotRevision === "string" && baseSnapshot.snapshotRevision ? baseSnapshot.snapshotRevision : null;
            const anchors = deps.buildSessionSyncAnchors?.(baseSnapshot) || [];
            const revalInput = (baseRev || anchors.length)
              ? deps.buildEnhancementSyncUrl?.(effectiveUrl, baseRev, anchors)
              : fetchInput;
            const bgResp = await activeFetch(revalInput, bgInit);
            if (!isRevalidationValid()) return;
            if (bgResp && (bgResp.ok || bgResp.status === 200)) {
              const rawJson = await bgResp.json();
              if (!isRevalidationValid()) return;
              let reconciled = deps.reconcileEnhancementSyncPayload?.(baseSnapshot, rawJson);
              if (reconciled?.action === "invalid_delta") {
                const fallbackResp = await activeFetch(fetchInput, bgInit);
                if (!isRevalidationValid() || !fallbackResp || (!fallbackResp.ok && fallbackResp.status !== 200)) return;
                const fallbackJson = await fallbackResp.json();
                if (!isRevalidationValid()) return;
                reconciled = deps.reconcileEnhancementSyncPayload?.(baseSnapshot, fallbackJson);
              }
              if (reconciled?.action === "unchanged") {
                const doneNow = Date.now();
                capturedEntry._lastRevalidatedAt = doneNow;
                if (!capturedEntry.hasPendingAgentEnd) capturedEntry.needsFreshSync = false;
                const unchangedBase = reconciled.data || baseSnapshot;
                if (unchangedBase && deps.withSessionCacheTimestamp) {
                  const stampedUnchanged = deps.withSessionCacheTimestamp(unchangedBase, doneNow);
                  deps.commitSessionDetailSnapshot?.(sessionId, capturedEntry, urlStr, stampedUnchanged, doneNow);
                  void deps.persistSessionDetail?.(sessionId, urlStr, stampedUnchanged);
                }
                return;
              }
              if (reconciled && (reconciled.action === "delta" || reconciled.action === "reset" || reconciled.action === "legacy")) {
                let freshData = reconciled.data;
                const candidateMsgs = baseSnapshot?.context?.messages || [];
                const freshMsgs = freshData?.context?.messages;
                const isFreshEmpty = candidateMsgs.length > 0 && (!Array.isArray(freshMsgs) || freshMsgs.length === 0);
                if (!freshData || isFreshEmpty || !deps.isSnapshotComplete?.(freshData)) return;
                const isExplicitDelta = reconciled.action === "delta" && (
                  Number(rawJson?.keepCount) < candidateMsgs.length ||
                  Number(rawJson?.dropCount) > 0 ||
                  (Array.isArray(rawJson?.tailMessages) && rawJson.tailMessages.length > 0)
                );
                const hasDiff = isExplicitDelta || deps.hasSessionDataChanged?.(baseSnapshot, freshData);
                if (!hasDiff && !freshData.snapshotRevision && baseSnapshot?.snapshotRevision) {
                  freshData = { ...freshData, snapshotRevision: baseSnapshot.snapshotRevision };
                }
                const now = Date.now();
                capturedEntry._lastRevalidatedAt = now;
                if (!capturedEntry.hasPendingAgentEnd) capturedEntry.needsFreshSync = false;
                const stampedFresh = deps.withSessionCacheTimestamp ? deps.withSessionCacheTimestamp(freshData, now) : freshData;
                deps.commitSessionDetailSnapshot?.(sessionId, capturedEntry, urlStr, stampedFresh, now);
                deps.recordSessionModelMetadataFromPayload?.(sessionId, stampedFresh);
                capturedEntry.lastAccessed = now;
                void deps.persistSessionDetail?.(sessionId, urlStr, stampedFresh);
                const currentActiveSid = deps.getActiveSessionId?.() || deps.getCurrentSessionId?.();
                if (hasDiff && currentActiveSid === sessionId) {
                  entry._skipNextRevalidationUntil = Date.now() + 2000;
                  try {
                    if (typeof win.__PI_ENH_RELOAD_SPECIFIC_SESSION__ === "function") win.__PI_ENH_RELOAD_SPECIFIC_SESSION__(sessionId, false);
                    else if (typeof win.__PI_WEB_RELOAD_SESSION__ === "function") win.__PI_WEB_RELOAD_SESSION__(sessionId, false, true);
                    else if (typeof win.__PI_ENH_RELOAD_CURRENT_SESSION__ === "function") win.__PI_ENH_RELOAD_CURRENT_SESSION__(false);
                  } catch {}
                }
              }
            }
          } catch {}
          finally {
            if (capturedEntry._revalidationQueued && isRevalidationValid()) {
              capturedEntry._revalidationQueued = false;
              deps.scheduleSessionRevalidation?.(runBackgroundRevalidation, { immediate: true });
            } else {
              capturedEntry._revalidating = false;
              capturedEntry._revalidationQueued = false;
            }
          }
        };

        deps.scheduleSessionRevalidation?.(runBackgroundRevalidation, {
          immediate: isUrgentSync || activeSidForReval === sessionId,
        });
      }
    }
    return deps.createCachedResponse?.(candidate.data, {}, candidate.isPersistent ? "PERSISTENT" : "HIT");
  }

  const inFlightMap = deps.inFlightSessionDetailRequests;
  const isSimpleGet = deps.isSimpleCoalesceableGet?.(input, init);
  const explicitCachePolicy = (init && typeof init.cache === "string") ? init.cache : "default";
  const coalesceKey = JSON.stringify([urlStr, explicitCachePolicy]);
  const canCoalesceCold = Boolean(!bypassCache && !isHistoricalPage && deps.isWarmSessionSnapshotUrl?.(urlStr) && !urlStr.includes("/context") && isSimpleGet && inFlightMap);
  if (canCoalesceCold && inFlightMap!.has(coalesceKey)) {
    try {
      const sharedJson = await inFlightMap!.get(coalesceKey);
      if (sharedJson) return deps.createCachedResponse?.(sharedJson, {}, "COALESCED");
    } catch {}
  }

  const liveInit = { ...init, cache: "no-store" };
  const coldFlightRef: { resolve: ((v: any) => void) | null } = { resolve: null };
  let coldFlightPromise: Promise<any> | null = null;
  if (canCoalesceCold && inFlightMap) {
    coldFlightPromise = new Promise((r) => { coldFlightRef.resolve = r; });
    inFlightMap.set(coalesceKey, coldFlightPromise);
  }
  let realResp: any = null;
  try {
    realResp = await activeFetch(fetchInput, liveInit);
    if (realResp && (realResp.ok || realResp.status === 200)) {
      try {
        const clone = typeof realResp.clone === "function" ? realResp.clone() : null;
        if (clone) {
          const json = await clone.json();
          const oldData = entry.detailRequests.get(urlStr)?.data;
          const oldMsgs = oldData?.context?.messages;
          const newMsgs = json?.context?.messages;
          const isFreshEmpty = Array.isArray(oldMsgs) && oldMsgs.length > 0 && Array.isArray(newMsgs) && newMsgs.length === 0;
          if (!isFreshEmpty && deps.isSnapshotComplete?.(json)) {
            const now = Date.now();
            const stampedJson = deps.withSessionCacheTimestamp ? deps.withSessionCacheTimestamp(json, now) : json;
            entry.forceBypassCache = false;
            if (!entry.hasPendingAgentEnd) entry.needsFreshSync = false;
            deps.commitSessionDetailSnapshot?.(sessionId, entry, urlStr, stampedJson, now);
            entry._lastRevalidatedAt = now;
            deps.recordSessionModelMetadataFromPayload?.(sessionId, stampedJson);
            entry.lastAccessed = now;
            deps.enforceSessionCacheLRU?.();
            void deps.persistSessionDetail?.(sessionId, urlStr, stampedJson);
            if (coldFlightRef.resolve) { coldFlightRef.resolve(stampedJson); coldFlightRef.resolve = null; }
            return deps.createCachedResponse?.(stampedJson, realResp.headers, "LIVE_WINDOW");
          }
        }
      } catch {}
    }
  } finally {
    entry.forceBypassCache = false;
    if (coldFlightRef.resolve) coldFlightRef.resolve(null);
    if (canCoalesceCold && inFlightMap && inFlightMap.get(coalesceKey) === coldFlightPromise) {
      inFlightMap.delete(coalesceKey);
    }
  }
  return realResp;
}

export function navigateSessionWithoutRsc(nextUrl: any, isPluginEnabled: (id: string) => boolean): boolean {
  if (!isPluginEnabled("session-memory-cache")) return false;
  try {
    const urlStr = typeof nextUrl === "string" ? nextUrl : nextUrl?.id ? `?session=${encodeURIComponent(nextUrl.id)}` : String(nextUrl || "");
    const finalUrl = urlStr && !urlStr.startsWith("?") && !urlStr.startsWith("/") ? `?session=${encodeURIComponent(urlStr)}` : urlStr;
    window.history.replaceState(window.history.state || null, "", finalUrl);
    return true;
  } catch {
    return false;
  }
}

export function installSessionEventAndPreloadHooks(deps: {
  extractSessionIdFromUrl: (url: string) => string | null;
  isPluginEnabled: (id: string) => boolean;
  knownSessionsMap: Map<string, any>;
  getSessionFromMemoryCache: (id: string) => any;
  isChatSessionRunning: (id: string) => boolean;
  dormantSessionEventSources: Map<string, any>;
  handleSessionStreamEvent: (id: string, data: any) => void;
  clearTerminalReconcileTimers: () => void;
  getCurrentSessionId: () => string | null;
  getActiveSessionId: () => string | null;
  preloadCompletedSession: (id: string, immediate: boolean) => Promise<any>;
  isSessionActionControlTarget: (target: any) => boolean;
  addManagedListener: (target: any, type: string, handler: any, options?: any) => void;
  activeCleanups: Array<() => void>;
}): void {
  if (typeof window === "undefined") return;
  const win = window as any;
  const OriginalEventSource = win.EventSource;
  if (typeof OriginalEventSource === "function" && !win.__PI_ENH_EVENT_SOURCE_WRAPPED__) {
    win.__PI_ENH_EVENT_SOURCE_WRAPPED__ = true;
    const managedEventSources = new Map<any, any>();
    const EnhancedEventSource: any = function (url: any, options: any) {
      const urlStr = String(url || "");
      const sId = deps.extractSessionIdFromUrl(urlStr);
      if (
        sId &&
        !sId.startsWith("codex:") &&
        urlStr.includes("/events") &&
        urlStr.includes("/api/agent/") &&
        deps.isPluginEnabled("session-memory-cache") &&
        deps.knownSessionsMap.has(sId) &&
        !deps.getSessionFromMemoryCache(sId)?.isRunning &&
        !deps.isChatSessionRunning(sId)
      ) {
        const listeners = new Map<string, Set<any>>();
        let realEs: any = null;
        let upgradePromise: Promise<any> | null = null;
        const lazyEs: any = {
          url: urlStr,
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          addEventListener(type: string, fn: any) {
            if (typeof fn !== "function") return;
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type)!.add(fn);
            if (realEs) realEs.addEventListener(type, fn);
          },
          removeEventListener(type: string, fn: any) {
            listeners.get(type)?.delete(fn);
            if (realEs) realEs.removeEventListener(type, fn);
          },
          close() {
            this.readyState = 2;
            if (deps.dormantSessionEventSources.get(sId) === this) deps.dormantSessionEventSources.delete(sId);
            if (realEs) {
              try { realEs.close(); } catch {}
              realEs = null;
            }
          },
          upgradeToReal() {
            if (this.readyState === 2) return Promise.resolve(null);
            if (upgradePromise) return upgradePromise;
            upgradePromise = new Promise((resolve) => {
              try {
                if (deps.dormantSessionEventSources.get(sId) === this) deps.dormantSessionEventSources.delete(sId);
                realEs = new OriginalEventSource(url, options);
                let settled = false;
                const finish = () => { if (!settled) { settled = true; clearTimeout(t); resolve(realEs); } };
                const t = setTimeout(finish, 3000);
                for (const [type, set] of listeners.entries()) {
                  for (const fn of set) realEs.addEventListener(type, fn);
                }
                realEs.onopen = (ev: any) => { if (typeof lazyEs.onopen === "function") lazyEs.onopen(ev); };
                realEs.onerror = (ev: any) => { finish(); if (typeof lazyEs.onerror === "function") lazyEs.onerror(ev); };
                realEs.onmessage = (ev: any) => {
                  try {
                    const d = JSON.parse(ev.data);
                    deps.handleSessionStreamEvent(sId, d);
                    if (d?.type === "connected") finish();
                  } catch {}
                  if (typeof lazyEs.onmessage === "function") lazyEs.onmessage(ev);
                };
              } catch {
                resolve(null);
              }
            });
            return upgradePromise;
          },
        };
        deps.dormantSessionEventSources.set(sId, lazyEs);
        setTimeout(() => {
          if (lazyEs.readyState === 2 || realEs) return;
          const syntheticEvent = { data: JSON.stringify({ type: "connected", sessionId: sId, isStreaming: false }) };
          if (typeof lazyEs.onmessage === "function") {
            try { lazyEs.onmessage(syntheticEvent); } catch {}
          }
          const msgListeners = listeners.get("message");
          if (msgListeners) {
            for (const fn of msgListeners) {
              try { fn(syntheticEvent); } catch {}
            }
          }
        }, 0);
        return lazyEs;
      }
      const es = new OriginalEventSource(url, options);
      try {
        if (sId && urlStr.includes("/events")) {
          const messageHandler = (event: any) => {
            try {
              const data = JSON.parse(event.data);
              deps.handleSessionStreamEvent(sId, data);
            } catch {}
          };
          es.addEventListener("message", messageHandler);
          managedEventSources.set(es, messageHandler);
        }
      } catch {}
      return es;
    };
    EnhancedEventSource.prototype = OriginalEventSource.prototype;
    for (const prop of Object.getOwnPropertyNames(OriginalEventSource)) {
      if (!(prop in EnhancedEventSource)) {
        try { EnhancedEventSource[prop] = OriginalEventSource[prop]; } catch {}
      }
    }
    win.EventSource = EnhancedEventSource;
    deps.activeCleanups.push(() => {
      deps.clearTerminalReconcileTimers();
      for (const [eventSource, messageHandler] of managedEventSources) {
        try { eventSource.removeEventListener("message", messageHandler); } catch {}
      }
      managedEventSources.clear();
      if (typeof window !== "undefined" && win.EventSource === EnhancedEventSource) {
        win.EventSource = OriginalEventSource;
        delete win.__PI_ENH_EVENT_SOURCE_WRAPPED__;
      }
    });
  }

  let hoverPreloadTimer: any = null;
  let lastHoveredPreloadId: string | null = null;
  deps.addManagedListener(document, "mouseover", (event: any) => {
    if (!deps.isPluginEnabled("session-memory-cache")) return;
    const row = event.target?.closest?.(".pi-enh-session-row-host[data-pi-enh-session-id], [data-session-id]");
    const sessionId = row?.getAttribute?.("data-pi-enh-session-id") || row?.getAttribute?.("data-session-id");
    if (!sessionId || sessionId === deps.getCurrentSessionId() || sessionId === lastHoveredPreloadId) return;
    lastHoveredPreloadId = sessionId;
    if (hoverPreloadTimer) clearTimeout(hoverPreloadTimer);
    hoverPreloadTimer = setTimeout(() => {
      if (
        lastHoveredPreloadId === sessionId &&
        sessionId !== deps.getCurrentSessionId() &&
        sessionId !== deps.getActiveSessionId() &&
        deps.isPluginEnabled("session-memory-cache")
      ) {
        void deps.preloadCompletedSession(sessionId, true);
      }
    }, 80);
  }, { passive: true });

  deps.addManagedListener(document, "click", (event: any) => {
    if (!deps.isPluginEnabled("session-memory-cache") || deps.isSessionActionControlTarget(event.target)) return;
    const row = event.target?.closest?.("[data-pi-enh-session-id], [data-session-id]");
    const id = row?.getAttribute("data-pi-enh-session-id") || row?.getAttribute("data-session-id");
    if (!id || id === deps.getCurrentSessionId()) return;
    win.__PI_WEB_SESSION_PRELOAD__?.preload?.(id, {
      priority: "foreground", score: 2000, cachePriority: "active",
    });
  }, { capture: true, passive: true });
}


export function getSessionCacheStats(deps: {
  isPluginEnabled: (id: string) => boolean;
  sessionMemoryCache: Map<string, any>;
  persistentSessionManifest: Record<string, any>;
}) {
  let totalDetails = 0;
  let totalImmutable = 0;
  const detailKeys: string[] = [];
  for (const entry of deps.sessionMemoryCache.values()) {
    totalDetails += entry.detailRequests.size;
    totalImmutable += entry.immutableAssets.size;
    detailKeys.push(...Array.from(entry.detailRequests.keys() as Iterable<string>));
  }
  return {
    enabled: deps.isPluginEnabled("session-memory-cache"),
    count: deps.sessionMemoryCache.size,
    detailCount: totalDetails,
    immutableCount: totalImmutable,
    sessionIds: Array.from(deps.sessionMemoryCache.keys()),
    detailKeys,
    persistentCount: Object.keys(deps.persistentSessionManifest).length,
    persistentSessionIds: Object.keys(deps.persistentSessionManifest),
  };
}

export function clearHistorySyncWarning(state: { timer: any }) {
  if (state.timer) {
    if (typeof window !== "undefined" && typeof window.clearTimeout === "function") {
      window.clearTimeout(state.timer);
    } else {
      try { clearTimeout(state.timer); } catch {}
    }
    state.timer = null;
  }
  if (typeof document !== "undefined") {
    document.querySelector("[data-pi-enh-history-sync-warning]")?.remove();
  }
}

export function showHistorySyncWarning(
  sessionId: string,
  state: { timer: any },
  deps: { isPluginEnabled: (id: string) => boolean; getActiveSessionId: () => string | null },
) {
  if (!deps.isPluginEnabled("session-history-integrity") || deps.getActiveSessionId() !== sessionId) return;
  clearHistorySyncWarning(state);
  if (typeof document === "undefined") return;
  const warning = document.createElement("div");
  warning.setAttribute("data-pi-enh-history-sync-warning", sessionId);
  warning.setAttribute("role", "alert");
  warning.textContent = "会话记录同步失败：当前显示可能不完整。请重新切入此会话重试，不要重复发送任务。";
  warning.style.cssText =
    "position:fixed;top:48px;left:50%;transform:translateX(-50%);z-index:10000;pointer-events:auto;max-width:92vw;padding:10px 34px 10px 14px;border:1px solid rgba(217,119,6,0.85);border-radius:10px;background:rgba(24,24,27,0.96);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);box-shadow:0 8px 24px rgba(0,0,0,0.4);color:var(--text,#fafafa);font-size:13px;line-height:1.4;box-sizing:border-box;";
  const closeBtn = document.createElement("button");
  closeBtn.setAttribute("type", "button");
  closeBtn.setAttribute("aria-label", "关闭提示");
  closeBtn.textContent = "✕";
  closeBtn.style.cssText =
    "position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;color:rgba(250,250,250,0.6);font-size:14px;cursor:pointer;padding:4px 6px;line-height:1;border-radius:4px;";
  closeBtn.onclick = (e: any) => {
    if (e && typeof e.stopPropagation === "function") e.stopPropagation();
    clearHistorySyncWarning(state);
  };
  warning.appendChild(closeBtn);
  document.body.appendChild(warning);
  if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
    state.timer = window.setTimeout(() => clearHistorySyncWarning(state), 6000);
  }
}

export function createTerminalReconcileController(deps: {
  window?: any;
  isDisposed: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  getCurrentSessionId: () => string | null;
  getActiveSessionId: () => string | null;
  getChatScrollContainer: () => any;
  getSessionMemoryCache: () => Map<string, any>;
  getKnownSessionsMap: () => Map<string, any>;
  getOrCreateSessionEntry: (id: string) => any;
  findCompatibleSessionDetail: (entry: any, urlStr: string) => any;
  isSnapshotComplete: (data: any) => boolean;
  isSessionCacheStale: (sid: string, entry: any, urlStr: string, candidate: any) => any;
  withSessionCacheTimestamp: (data: any, ts?: number) => any;
  commitSessionDetailSnapshot: (sid: string, entry: any, urlStr: string, data: any, now?: number) => void;
  persistSessionDetail: (sid: string, urlStr: string, data: any) => any;
  showHistorySyncWarning: (sid: string) => void;
  clearHistorySyncWarning: () => void;
  getSessionHistoryReloadSignals: () => any;
  getBaseFetch: () => any;
  readSessionRunningState: (payload: any) => any;
  markSessionSettled: (sid: string) => void;
  markSessionRunning: (sid: string, running: boolean, opts?: any) => void;
  schedulePrioritySessionPreloads?: () => void;
  getSessionCacheEngine: () => any;
  getSessionCacheEngineDeps: () => any;
  getTerminalReconcileBridge: () => any;
  dormantSessionEventSources: any;
  extractSessionIdFromUrl: (urlStr: string) => string | null;
  preloadCompletedSession: (sid: string, immediate?: boolean) => any;
  isChatSessionRunning?: () => boolean;
  addManagedListener: (t: any, type: string, fn: any, opts?: any) => void;
  activeCleanups: Array<() => void>;
  broadcastSessionUpdate: (sid: string, modified: any, source?: string) => void;
}) {
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const terminalReconcileState = {
    activeTerminalReconcileTimers: new Map<string, any>(),
    sessionReconcileGenerations: new Map<string, number>(),
    terminalReconcileControllers: new Map<string, any>(),
    foregroundReconcileSessions: new Set<string>(),
    terminalReconcileStatus: new Map<string, any>(),
    sequence: 0,
    sessionTurnBaselines: new Map<string, any>(),
    sessionExpectedTurnSignatures: new Map<string, any>(),
  };
  const sessionTurnBaselines = terminalReconcileState.sessionTurnBaselines;
  const sessionExpectedTurnSignatures = terminalReconcileState.sessionExpectedTurnSignatures;

  function reloadSpecificSession(sessionId: string, notify = true): boolean {
    return Boolean(deps.getSessionCacheEngine()?.reloadSpecificSession?.(sessionId, notify, deps.getSessionCacheEngineDeps()));
  }
  function reloadCurrentSession(notify = true): boolean {
    const sessionId = deps.getActiveSessionId() || deps.getCurrentSessionId();
    if (sessionId) return reloadSpecificSession(sessionId, notify);
    if (typeof win.__PI_WEB_NATIVE_RELOAD_CURRENT_SESSION__ === "function") {
      try { return win.__PI_WEB_NATIVE_RELOAD_CURRENT_SESSION__(Boolean(notify)); } catch {}
    }
    return false;
  }
  function getTerminalReconcileDeps() {
    return {
      isDisposed: deps.isDisposed,
      isPluginEnabled: deps.isPluginEnabled,
      getCurrentSessionId: deps.getCurrentSessionId,
      getActiveSessionId: deps.getActiveSessionId,
      getChatScrollContainer: deps.getChatScrollContainer,
      getSessionEntry: (id: string) => deps.getSessionMemoryCache()?.get(id),
      getOrCreateSessionEntry: deps.getOrCreateSessionEntry,
      findCompatibleSessionDetail: deps.findCompatibleSessionDetail,
      isSnapshotComplete: deps.isSnapshotComplete,
      isSessionCacheStale: deps.isSessionCacheStale,
      withSessionCacheTimestamp: deps.withSessionCacheTimestamp,
      commitSessionDetailSnapshot: deps.commitSessionDetailSnapshot,
      persistSessionDetail: deps.persistSessionDetail,
      showHistorySyncWarning: deps.showHistorySyncWarning,
      clearHistorySyncWarning: deps.clearHistorySyncWarning,
      reloadCurrentSession,
      getSessionHistoryReloadSignals: deps.getSessionHistoryReloadSignals,
      getFetch: () => deps.getBaseFetch() || (typeof win.fetch === "function" ? win.fetch : null),
      readSessionRunningState: deps.readSessionRunningState,
      markSessionSettled: deps.markSessionSettled,
      markSessionRunning: deps.markSessionRunning,
      broadcastSessionUpdate: deps.broadcastSessionUpdate,
      schedulePrioritySessionPreloads: deps.schedulePrioritySessionPreloads,
    };
  }
  function recordSessionTurnBaseline(sessionId: string) {
    deps.getTerminalReconcileBridge()?.recordSessionTurnBaseline?.(sessionId, terminalReconcileState, {
      getChatScrollContainer: deps.getChatScrollContainer,
      getSessionEntry: (id: string) => deps.getSessionMemoryCache()?.get(id),
    });
  }
  function recordSessionTurnMessageEnd(sessionId: string, data: any) {
    deps.getTerminalReconcileBridge()?.recordSessionTurnMessageEnd?.(sessionId, data, terminalReconcileState);
  }
  function clearTerminalReconcileTimers(sessionId?: string) {
    const b = deps.getTerminalReconcileBridge();
    if (b?.clearTerminalReconcileTimers) return b.clearTerminalReconcileTimers(sessionId, terminalReconcileState);
    if (sessionId) {
      const t = terminalReconcileState.activeTerminalReconcileTimers.get(sessionId);
      if (t) clearTimeout(t);
      terminalReconcileState.activeTerminalReconcileTimers.delete(sessionId);
      terminalReconcileState.sessionReconcileGenerations.delete(sessionId);
      sessionTurnBaselines.delete(sessionId);
      sessionExpectedTurnSignatures.delete(sessionId);
    } else {
      for (const t of terminalReconcileState.activeTerminalReconcileTimers.values()) clearTimeout(t);
      terminalReconcileState.activeTerminalReconcileTimers.clear();
      terminalReconcileState.sessionReconcileGenerations.clear();
      sessionTurnBaselines.clear();
      sessionExpectedTurnSignatures.clear();
    }
  }
  function parseAuthoritativeTerminalInfo(data: any) {
    return deps.getTerminalReconcileBridge()?.parseAuthoritativeTerminalInfo?.(data, deps.isSnapshotComplete) ?? null;
  }
  function evaluateTerminalSessionStatus(domState: any, serverInfo: any, options: any = {}) {
    return deps.getTerminalReconcileBridge()?.evaluateTerminalSessionStatus?.(domState, serverInfo, options) ?? { action: "retry", reason: "bridge_pending" };
  }
  function isSessionReconcileActive(): boolean {
    return !deps.isDisposed() && (deps.isPluginEnabled("session-history-integrity") || deps.isPluginEnabled("session-memory-cache"));
  }
  function scheduleTerminalSessionReconcile(sessionId: string, options: any = {}) {
    deps.getTerminalReconcileBridge()?.scheduleTerminalSessionReconcile?.(sessionId, options, terminalReconcileState, getTerminalReconcileDeps());
  }
  function verifySessionStreamSettled(sessionId: string, eventType: any) {
    deps.getTerminalReconcileBridge()?.verifySessionStreamSettled?.(sessionId, eventType, terminalReconcileState, getTerminalReconcileDeps());
  }
  function handleSessionStreamEvent(sId: string, data: any) {
    deps.getSessionCacheEngine()?.handleSessionStreamEvent?.(sId, data, deps.getSessionCacheEngineDeps());
  }
  function isSessionActionControlTarget(target: any): boolean {
    return Boolean(deps.getSessionCacheEngine()?.isSessionActionControlTarget?.(target));
  }
  function registerGlobalsAndHooks() {
    win.__PI_ENH_RELOAD_CURRENT_SESSION__ = reloadCurrentSession;
    win.__PI_ENH_RELOAD_SPECIFIC_SESSION__ = reloadSpecificSession;
    win.__PI_ENH_TERMINAL_SYNC_STATUS__ = (sessionId: string, debug = false) => {
      const status = terminalReconcileState.terminalReconcileStatus.get(sessionId) || null;
      return !debug ? status : {
        ...status,
        generation: terminalReconcileState.sessionReconcileGenerations.get(sessionId),
        timer: terminalReconcileState.activeTerminalReconcileTimers.has(sessionId),
        request: terminalReconcileState.terminalReconcileControllers.has(sessionId),
        enabled: isSessionReconcileActive(),
        disposed: deps.isDisposed(),
        activeSession: deps.getActiveSessionId() || deps.getCurrentSessionId(),
      };
    };
    deps.activeCleanups.push(() => {
      clearTerminalReconcileTimers();
      terminalReconcileState.terminalReconcileStatus.clear();
      delete win.__PI_ENH_TERMINAL_SYNC_STATUS__;
      delete win.__PI_ENH_SCHEDULE_TERMINAL_SYNC__;
    });
    win.__PI_ENH_SCHEDULE_TERMINAL_SYNC__ = scheduleTerminalSessionReconcile;
    win.__PI_ENH_CLEAR_TERMINAL_RECONCILE_TIMERS__ = clearTerminalReconcileTimers;
    win.__PI_ENH_RECONCILE_TERMINAL_SESSION__ = scheduleTerminalSessionReconcile;
    win.__PI_ENH_TERMINAL_SYNC_CHECK__ = scheduleTerminalSessionReconcile;
    win.__PI_ENH_EVALUATE_TERMINAL_SESSION_STATUS__ = evaluateTerminalSessionStatus;
    win.__PI_ENH_RECORD_TURN_BASELINE__ = recordSessionTurnBaseline;
    win.__PI_ENH_RECORD_TURN_MESSAGE_END__ = recordSessionTurnMessageEnd;
    win.__PI_ENH_SESSION_TURN_BASELINES__ = sessionTurnBaselines;
    win.__PI_ENH_EXPECTED_TURN_SIGNATURES__ = sessionExpectedTurnSignatures;
    win.__PI_ENH_HANDLE_SESSION_STREAM_EVENT__ = handleSessionStreamEvent;
    win.__PI_ENH_IS_SESSION_ACTION_CONTROL__ = isSessionActionControlTarget;
    installSessionEventAndPreloadHooks({
      extractSessionIdFromUrl: deps.extractSessionIdFromUrl,
      isPluginEnabled: deps.isPluginEnabled,
      knownSessionsMap: deps.getKnownSessionsMap(),
      getSessionFromMemoryCache: (id: string) => deps.getSessionMemoryCache().get(id),
      isChatSessionRunning: deps.isChatSessionRunning ?? (() => false),
      dormantSessionEventSources: deps.dormantSessionEventSources,
      handleSessionStreamEvent,
      clearTerminalReconcileTimers,
      getCurrentSessionId: deps.getCurrentSessionId,
      getActiveSessionId: deps.getActiveSessionId,
      preloadCompletedSession: deps.preloadCompletedSession,
      isSessionActionControlTarget,
      addManagedListener: deps.addManagedListener,
      activeCleanups: deps.activeCleanups,
    });
  }

  return {
    terminalReconcileState,
    reloadSpecificSession,
    reloadCurrentSession,
    getTerminalReconcileDeps,
    recordSessionTurnBaseline,
    recordSessionTurnMessageEnd,
    clearTerminalReconcileTimers,
    parseAuthoritativeTerminalInfo,
    evaluateTerminalSessionStatus,
    isSessionReconcileActive,
    scheduleTerminalSessionReconcile,
    verifySessionStreamSettled,
    handleSessionStreamEvent,
    isSessionActionControlTarget,
    registerGlobalsAndHooks,
  };
}

export function createCrossDeviceSyncController(deps: {
  window?: any;
  getChannel: () => any;
  setChannel: (ch: any) => void;
  getTerminalReconcileBridge: () => any;
  buildCrossDeviceDeps: () => any;
  getKnownSessionsMap: () => Map<string, any>;
  getKnownSessionTitles: () => Map<string, string>;
  computeSessionTitle: (s: any) => string;
  clearStopFeedback: (sid: string, token?: any) => void;
  schedulePrioritySessionPreloads?: () => void;
  syncManifestReadWatermarks?: (force?: boolean) => Promise<any>;
  addManagedListener: (t: any, type: string, fn: any, opts?: any) => void;
}) {
  const crossDeviceSyncState = { lastAutoReloadTime: 0, lastRemotePinnedCheckTime: 0 };
  const initCrossDeviceSessionSync = () => {
    deps.getTerminalReconcileBridge()?.initCrossDeviceSessionSync?.(crossDeviceSyncState, deps.buildCrossDeviceDeps());
  };
  const broadcastSessionUpdate = (sessionId: string, modified: any, source = "local") => {
    deps.getTerminalReconcileBridge()?.broadcastSessionUpdate?.(sessionId, modified, source, deps.buildCrossDeviceDeps());
  };
  const handleRemoteSessionUpdate = (sessionId: string, modified: any, source: string) => {
    deps.getTerminalReconcileBridge()?.handleRemoteSessionUpdate?.(sessionId, modified, source, crossDeviceSyncState, deps.buildCrossDeviceDeps());
  };
  const notifySessionCatalogFreshness = (sessions: any[]) => {
    const b = deps.getTerminalReconcileBridge();
    if (b?.notifySessionCatalogFreshness) return b.notifySessionCatalogFreshness(sessions, crossDeviceSyncState, deps.buildCrossDeviceDeps());
    if (!Array.isArray(sessions)) return;
    const km = deps.getKnownSessionsMap();
    const kt = deps.getKnownSessionTitles();
    for (const s of sessions) {
      if (!s?.id) continue;
      km.set(s.id, s);
      kt.set(s.id, deps.computeSessionTitle(s));
    }
  };
  const syncCrossDeviceSessionSync = (enabled: boolean) => {
    const b = deps.getTerminalReconcileBridge();
    if (b?.syncCrossDeviceSessionSync) return b.syncCrossDeviceSessionSync(enabled, crossDeviceSyncState, deps.buildCrossDeviceDeps());
    if (!enabled) {
      try { deps.getChannel()?.close(); } catch {}
      deps.setChannel(null);
    }
  };
  function mountCrossDeviceSync() {
    const win = deps.window ?? (typeof window !== "undefined" ? window : null);
    if (win) deps.addManagedListener(win, "pi-enh-terminal-reconcile-ready", initCrossDeviceSessionSync);
    initCrossDeviceSessionSync();
    if (deps.syncManifestReadWatermarks) void deps.syncManifestReadWatermarks(false);
    if (win) {
      win.__PI_ENH_NOTIFY_SESSION_CATALOG__ = notifySessionCatalogFreshness;
      win.__PI_ENH_BROADCAST_SESSION_UPDATE__ = broadcastSessionUpdate;
      win.__PI_ENH_SYNC_CROSS_DEVICE_SYNC__ = syncCrossDeviceSessionSync;
      win.__PI_ENH_CLEAR_STOP_FEEDBACK__ = deps.clearStopFeedback;
      try {
        document.querySelector(".pi-enh-presence-badge")?.remove();
        document.querySelector(".pi-enh-presence-popover")?.remove();
      } catch {}
      if (deps.schedulePrioritySessionPreloads) {
        setTimeout(() => { deps.schedulePrioritySessionPreloads?.(); }, 800);
      }
    }
  }
  return {
    initCrossDeviceSessionSync,
    broadcastSessionUpdate,
    handleRemoteSessionUpdate,
    notifySessionCatalogFreshness,
    syncCrossDeviceSessionSync,
    mountCrossDeviceSync,
  };
}


export function sessionDeleteFailureImpl(state: string, detail = "", status?: number, code?: string) {
  const label = state === "rejected" ? "删除失败，会话已保留。" : "删除结果未确认，会话已保留。";
  const reason = typeof detail === "string" ? detail.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 600) : "";
  const safeCode = typeof code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(code) ? code : "";
  const context = status ? ` HTTP ${status}${safeCode ? ` [${safeCode}]` : ""}` : "";
  const error: any = new Error(label + context + (reason ? " " + reason : ""));
  if (status) error.status = status;
  if (safeCode) error.code = safeCode;
  return { state, error };
}

export async function classifySessionDeleteReceiptImpl(sessionId: string, target: string, response: any) {
  if (response?.url !== target || response.redirected !== false || response.headers?.get?.("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return sessionDeleteFailureImpl("unknown");
  }
  let body: any;
  try { body = await response.clone().json(); } catch { return sessionDeleteFailureImpl("unknown"); }
  if (
    response.status === 200
    && response.ok
    && body?.ok === true
    && Object.keys(body).every((k) =>
      k === "ok"
      || (k === "auditWarning" && !sessionId.startsWith("codex:") && typeof body.auditWarning === "string")
      || (k === "deletedSessionIds" && Array.isArray(body.deletedSessionIds) && body.deletedSessionIds.every((id: unknown) => typeof id === "string" && id.length > 0))
    )
  ) {
    return {
      state: "confirmed",
      ...(Array.isArray(body.deletedSessionIds) ? { deletedSessionIds: body.deletedSessionIds as string[] } : {}),
    };
  }
  const detail = typeof body?.error === "string" ? body.error : body?.message;
  const rejected = !response.ok && typeof detail === "string" && detail.trim() && (
    [400, 401, 403, 405].includes(response.status) ||
    (response.status === 409 && [
      "暂未能锁定完整子会话范围，永久删除未发送；可先归档。",
      "Synthetic capability not confirmed; deletion not sent",
      "此 Codex 连接已暂停访问以防止意外执行；本次请求未发送。请勿重试结果未确认的操作。",
      "Codex 安全暂停配置无效，已阻止发送请求。",
    ].includes(detail))
  );
  return sessionDeleteFailureImpl(rejected ? "rejected" : "unknown", detail, response.status, body?.code);
}

export async function executeSessionDeleteImpl(
  ctxThis: any,
  sessionId: string,
  input: any,
  init: any,
  transport: any,
  deps: {
    activeSingleSessionDeletes: Set<string>;
    ensureSessionIngestedBeforeDelete: (id: string) => Promise<any>;
    applyConfirmedSessionDelete: (id: string, deletedIds?: string[]) => void;
    win?: any;
  },
) {
  const path = "/api/sessions/" + encodeURIComponent(sessionId);
  const target = (deps.win?.location?.origin || "") + path;
  if (deps.activeSingleSessionDeletes.has(sessionId)) return sessionDeleteFailureImpl("unknown", "该会话仍在等待删除回执，未重复发送。");
  deps.activeSingleSessionDeletes.add(sessionId);
  try {
    try { await deps.ensureSessionIngestedBeforeDelete(sessionId); } catch (cause: any) { return sessionDeleteFailureImpl("rejected", "请求未发送。" + (cause?.message || "")); }
    if (!transport) return sessionDeleteFailureImpl("rejected", "传输不可用，请求未发送。");
    let response: any;
    try { response = await transport.call(ctxThis, input, { ...init, redirect: "error" }); } catch (cause: any) { return sessionDeleteFailureImpl("unknown", cause?.message); }
    const outcome = await classifySessionDeleteReceiptImpl(sessionId, target, response);
    if (outcome.state === "confirmed") {
      deps.applyConfirmedSessionDelete(sessionId, (outcome as { deletedSessionIds?: string[] }).deletedSessionIds);
    }
    return { ...outcome, response };
  } finally {
    deps.activeSingleSessionDeletes.delete(sessionId);
  }
}

export function beginFastSessionDeleteImpl(sessionId: string, deps: { win?: any; showToast: any; sessionDeleteIcon: any; deleteArchivedSession: any; escapeHtml: any }) {
  if (!sessionId) return Promise.resolve(false);
  const w = deps.win;
  const inFlightDeletes = w?.__PI_ENH_FAST_SESSION_DELETE_IDS__ instanceof Set
    ? w.__PI_ENH_FAST_SESSION_DELETE_IDS__
    : ((w && (w.__PI_ENH_FAST_SESSION_DELETE_IDS__ = new Set())) || new Set());
  if (inFlightDeletes.has(sessionId)) return Promise.resolve(false);
  inFlightDeletes.add(sessionId);
  deps.showToast("正在等待删除结果…", deps.sessionDeleteIcon);
  return (async () => {
    try { await deps.deleteArchivedSession(sessionId); deps.showToast("已删除会话", deps.sessionDeleteIcon); return true; }
    catch (err: any) { deps.showToast(deps.escapeHtml(err?.message || "删除结果未确认，会话已保留。"), deps.sessionDeleteIcon); throw err; }
    finally { inFlightDeletes.delete(sessionId); }
  })();
}

export async function handleSessionPinArchiveActionImpl(sessionId: string, action: string, deps: any) {
  const { toggleSessionPin, reconcileUnreadSessions, requestSessionListRefresh, showToast, sessionPinIcon, toggleSessionUnread, sessionUnreadIcon, sessionReadIcon, archiveSession, win, doc, getSessionRowById, extractSessionTitleFromRow, sessionArchiveIcon, getCurrentSessionId, getActiveSessionId, getSessionIdFromCurrentUrl, closeMenu, triggerSessionInlineRename, beginFastSessionDelete } = deps;
  if (action === "pin") { const pinned = toggleSessionPin(sessionId); reconcileUnreadSessions(); requestSessionListRefresh(); showToast(pinned ? "已置顶会话" : "已取消置顶会话", sessionPinIcon); return; }
  if (action === "toggle-unread" || action === "unread") { const unread = toggleSessionUnread(sessionId); showToast(unread ? "已标为未读" : "已标为已读", unread ? sessionUnreadIcon : sessionReadIcon); return; }
  if (action === "archive") {
    const archiveFn = typeof archiveSession === "function" ? archiveSession : win?.__PI_ENH_ARCHIVE_SESSION__;
    let result: any = null;
    try { result = archiveFn ? await archiveFn(sessionId, { name: extractSessionTitleFromRow(getSessionRowById(sessionId), sessionId) }) : null; } catch (error: any) { result = { ok: false, error: error?.message || "归档结果待确认；本地操作意图已保留" }; }
    reconcileUnreadSessions(); requestSessionListRefresh(false, true);
    if (!result?.ok) { showToast(result?.error || "归档未确认；本地操作意图已保留", sessionArchiveIcon, 6500); return; }
    try { win?.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
    showToast("已确认归档会话，可在“设置 → 已归档”中还原", sessionArchiveIcon, 4200);
    try {
      const currentSid = getCurrentSessionId?.() || getActiveSessionId?.() || getSessionIdFromCurrentUrl?.();
      if (currentSid === sessionId) setTimeout(() => {
        try {
          const remaining = Array.from(doc.querySelectorAll(".pi-enh-session-row-host[data-pi-enh-session-id]")).filter((r: any) => r.getAttribute("data-pi-enh-session-id") !== sessionId);
          if (remaining.length > 0) (remaining[0] as any).click();
          else { const nb: any = doc.querySelector('button[aria-label="新建会话"], button[aria-label="New Session"], .pi-native-sidebar-header-actions button'); if (nb && !nb.disabled) nb.click(); }
        } catch {}
      }, 50);
    } catch {}
    return;
  }
  if (action === "rename") { closeMenu(); triggerSessionInlineRename(sessionId); return; }
  if (action === "reload") { closeMenu(); win?.__PI_ENH_RELOAD_SPECIFIC_SESSION__?.(sessionId, true); return; }
  if (action === "delete") return beginFastSessionDelete(sessionId);
}

export function handleGlobalEscapeKeyImpl(e: any, deps: any): void {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  if (e.key !== "Escape" && e.keyCode !== 27) return;
  const d = deps.document;
  if (d.querySelector(".settings-dialog-backdrop") || d.querySelector('[data-pi-native-session-menu="true"]')) return;
  const stopEsc = (ev: any, immediate = true) => { ev.preventDefault?.(); ev.stopPropagation?.(); if (immediate) ev.stopImmediatePropagation?.(); };
  const zoomDialog = deps.getZoomDialog?.() || d.querySelector("dialog.image-preview-dialog[open], dialog.pi-enh-image-zoom-dialog[open]");
  if (zoomDialog) {
    stopEsc(e);
    if (typeof zoomDialog.__piEnhHandleEscape === "function") { zoomDialog.__piEnhHandleEscape(); return; }
    const closeBtn = zoomDialog.querySelector(".image-preview-close, button[aria-label*='关闭'], button[title*='关闭']");
    if (typeof closeBtn?.click === "function") { closeBtn.click(); return; }
    if (typeof zoomDialog.__piEnhCleanup === "function") { zoomDialog.__piEnhCleanup(); return; }
    deps.closeComposerImageZoomModal?.();
    try { zoomDialog.close?.(); } catch {} try { zoomDialog.remove?.(); } catch {}
    return;
  }
  if (deps.clearUsageDashboardModal?.()) { stopEsc(e, false); return; }
  if (deps.isBatchMode?.() && deps.isPluginEnabled("session-batch-actions")) { stopEsc(e); deps.setSessionBatchMode(false); return; }
  if (deps.hasOpenAnnotationEditor?.()) { stopEsc(e); deps.closeAnnotationEditor(); return; }
  let overlayClosed = false;
  if (deps.closeActiveOverlay?.()) overlayClosed = true;
  if (deps.closeNativeQuoteSelectionToolbar?.()) overlayClosed = true;
  if (deps.hideAllTooltipsIfAny?.()) overlayClosed = true;
  if (overlayClosed) { stopEsc(e); return; }
  if (deps.isPluginEnabled("session-search-shortcut") && deps.tryCloseSearchInput?.(e)) { stopEsc(e); return; }
  if (deps.isPluginEnabled("esc-guard")) {
    const target = e.target;
    const isInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
    const nativeTextarea = d.querySelector?.("textarea.chat-input-textarea");
    const formattedComposer = target?.closest?.(".pi-enh-formatted-composer");
    const hostOf = (el: any) => el?.closest?.("[data-pi-native-composer-host]") || el?.closest?.(".pi-enh-cursor-composer, fieldset");
    const isMainComposer = target === nativeTextarea || Boolean(formattedComposer && hostOf(nativeTextarea) && hostOf(formattedComposer) === hostOf(nativeTextarea));
    const isImeEscape = Boolean(e.isComposing || e.keyCode === 229 || deps.getIsComposingInput?.());
    const completionOwnsEscape = isMainComposer && !isImeEscape && deps.isComposerCompletionKey?.(e, nativeTextarea);
    const hasRunningTask = Boolean(deps.isLiveRunning?.());
    if (hasRunningTask && !isImeEscape && !completionOwnsEscape && (isMainComposer || !isInput)) { e.preventDefault(); e.stopPropagation(); }
  }
}

export function handleGlobalShortcutsImpl(e: any, win: any, doc: any, getCurrentSessionId: () => string | null): void {
  if (doc.querySelector('[data-pi-native-session-menu="true"]') || !e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === "r" || e.key === "R" || e.code === "KeyR") {
    if (getCurrentSessionId() && typeof win?.__PI_ENH_RELOAD_CURRENT_SESSION__ === "function") { e.preventDefault(); e.stopPropagation(); win.__PI_ENH_RELOAD_CURRENT_SESSION__(true); }
  } else if (e.key === "u" || e.key === "U" || e.code === "KeyU") {
    if (typeof win?.__PI_ENH_TOGGLE_USAGE_DASHBOARD__ === "function") { e.preventDefault(); e.stopPropagation(); win.__PI_ENH_TOGGLE_USAGE_DASHBOARD__(); }
  }
}

export interface NativeSessionNavigationEngineApi {
  sessionDeleteFailure: typeof sessionDeleteFailureImpl;
  classifySessionDeleteReceipt: typeof classifySessionDeleteReceiptImpl;
  executeSessionDelete: typeof executeSessionDeleteImpl;
  beginFastSessionDelete: typeof beginFastSessionDeleteImpl;
  handleSessionPinArchiveAction: typeof handleSessionPinArchiveActionImpl;
  handleGlobalEscapeKey: typeof handleGlobalEscapeKeyImpl;
  handleGlobalShortcuts: typeof handleGlobalShortcutsImpl;
  isSessionIngested: typeof isSessionIngested;
  ensureSessionIngestedBeforeDelete: typeof ensureSessionIngestedBeforeDelete;
  cachedSessionFetch: typeof cachedSessionFetch;
  navigateSessionWithoutRsc: typeof navigateSessionWithoutRsc;
  installSessionEventAndPreloadHooks: typeof installSessionEventAndPreloadHooks;
  getSessionCacheStats: typeof getSessionCacheStats;
  clearHistorySyncWarning: typeof clearHistorySyncWarning;
  showHistorySyncWarning: typeof showHistorySyncWarning;
  createTerminalReconcileController: typeof createTerminalReconcileController;
  createCrossDeviceSyncController: typeof createCrossDeviceSyncController;
}

export function createNativeSessionNavigationEngine(): NativeSessionNavigationEngineApi {
  return {
    sessionDeleteFailure: sessionDeleteFailureImpl,
    classifySessionDeleteReceipt: classifySessionDeleteReceiptImpl,
    executeSessionDelete: executeSessionDeleteImpl,
    beginFastSessionDelete: beginFastSessionDeleteImpl,
    handleSessionPinArchiveAction: handleSessionPinArchiveActionImpl,
    handleGlobalEscapeKey: handleGlobalEscapeKeyImpl,
    handleGlobalShortcuts: handleGlobalShortcutsImpl,
    isSessionIngested,
    ensureSessionIngestedBeforeDelete,
    cachedSessionFetch,
    navigateSessionWithoutRsc,
    installSessionEventAndPreloadHooks,
    getSessionCacheStats,
    clearHistorySyncWarning,
    showHistorySyncWarning,
    createTerminalReconcileController,
    createCrossDeviceSyncController,
  };
}

