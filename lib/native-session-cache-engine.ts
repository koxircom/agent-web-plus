import { isRestrictedMemberClient } from "./web-user-client.ts";
import {
  buildFallbackSessionHistoryResponse,
  extractOrderGuardMessagesAndEntryIds,
  fetchAuthoritativeHistory,
  handleSessionHistoryOrderAction,
  handleSessionHistoryOrderStreamEvent,
  isTransientFetchError,
  shouldProtectSessionHistoryOrder,
  wrapSessionHistoryOrderGuard,
  type HistoryOrderEngineDeps,
} from "./native-history-order-engine.ts";

export interface SessionMemoryEntry {
  sessionId: string;
  detailRequests: Map<string, { data: Record<string, unknown>; timestamp: number }>;
  state: { data?: Record<string, unknown>; timestamp?: number; isRunning?: boolean } | null;
  immutableAssets: Map<string, unknown>;
  lastAccessed: number;
  isRunning: boolean;
  needsFreshSync: boolean;
  hasPendingAgentEnd?: boolean;
  hasPendingAttention: boolean;
  completedAt: number | null;
  isSettled: boolean;
  settledAt: number | null;
  runGeneration: number;
  settledGeneration: number;
  _lastRevalidatedAt?: number;
  _skipNextRevalidationUntil?: number;
  _revalidationEpoch?: number;
  _revalidating?: boolean;
  _revalidationQueued?: boolean;
  _nativeRefreshScheduledAt?: number;
  forceBypassCache?: boolean;
}

export interface SessionCacheEngineDeps {
  isDisposed: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  getBaseFetch: () => typeof fetch | null | undefined;
  getOriginalWindowFetch: () => typeof fetch | null | undefined;
  getActiveSessionId: () => string | null;
  getCurrentSessionId: () => string | null;
  getSessionMemoryCache: () => Map<string, SessionMemoryEntry>;
  getSessionMemoryCacheLimit: () => number;
  getKnownSessionsMap: () => Map<string, Record<string, unknown>>;
  getKnownSessionTitles: () => Map<string, string>;
  getPersistentSessionCacheName: () => string;
  getPersistentSessionManifestKey: () => string;
  getPersistentSessionManifest: () => Record<string, { lastAccessed: number; keys: string[] }>;
  setPersistentSessionManifest: (m: Record<string, { lastAccessed: number; keys: string[] }>) => void;
  getPersistentCacheEpoch: () => number;
  incrementPersistentCacheEpoch: () => number;
  getPersistentSessionEpochs: () => Map<string, number>;
  queuePersistentCacheTask: <T>(task: () => Promise<T>) => Promise<T>;
  isChatSessionRunning?: (sessionId: string) => boolean;
  isSessionUnread?: (sessionId: string) => boolean;
  isSessionDeleted: (sessionId: string) => boolean;
  computeSessionTitle: (session: Record<string, unknown>) => string;
  extractSessionIdFromUrl: (urlStr: string) => string | null;
  isPrimaryHistoryRequest: (urlStr: string) => boolean;
  isRequestAborted: (err: unknown, init?: RequestInit, input?: RequestInfo | URL) => boolean;
  showHistorySyncWarning: (sessionId: string) => void;
  clearHistorySyncWarning: () => void;
  scheduleTerminalSyncCheck: (sessionId: string, options?: Record<string, unknown>) => void;
  cachedSessionFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  createCachedResponse: (data: unknown, originalHeaders?: HeadersInit, cacheSource?: string) => Response;
  safeNativeFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  getProjectStatusState?: () => { sessions?: Record<string, { status?: string }> } | undefined;
  getProjectStatusModel?: () => { list?: () => Array<{ id?: string }> } | undefined;
  getProjectStatusCatalog?: () => Map<string, unknown> | undefined;
  clearTerminalReconcileTimers: (sessionId?: string) => void;
  showToast?: (message: string, icon?: unknown, duration?: number) => void;
  sessionArchiveIcon?: unknown;
  getSessionHistoryReloadSignals: () => Map<string, AbortSignal>;
  getLastKnownSessionListPayload: () => {
    sessionListVersion: number;
    runningSessionIds: string[];
    completionNotificationSuppressedSessionIds: string[];
  };
  handleEnhancedSessionSearch: (input: RequestInfo | URL, init: RequestInit | undefined, requestUrl: string) => Promise<Response>;
  getPendingNewComposerMode: () => { sessionId?: string; mode?: string; project?: string } | null;
  setPendingNewComposerMode: (v: { sessionId?: string; mode?: string; project?: string } | null) => void;
  requestSwitchComposerMode: (mode: string, owner: string) => Promise<boolean>;
  showQueueSecurityWarningToast?: (msg: string) => void;
  getCurrentProjectStatusKey?: () => string;
  recordSessionModelMetadataFromPayload?: (sessionId: string, payload: unknown) => void;
  handleSessionWakeupIfArchived?: (sessionId: string) => void;
  requestProjectStatusRefresh?: (force?: boolean) => void;
  recordCapturedSubmissionAttachment?: (sessionId: string, kind: string, rawMsg: unknown, rawImgs: unknown[]) => void;
  deduplicateHistoryPage?: (url: string, response: Response) => Promise<Response>;
  armHistoryScrollRestore?: () => void;
  handleModelSpeedStreamEvent?: (sessionId: string, data: Record<string, unknown>) => void;
  recordSessionTurnBaseline?: (sessionId: string) => void;
  recordSessionTurnMessageEnd?: (sessionId: string, data: Record<string, unknown>) => void;
  broadcastSessionUpdate?: (sessionId: string, modified: string, source: string) => void;
  scheduleTerminalSessionReconcile?: (sessionId: string, options?: Record<string, unknown>) => void;
  verifySessionStreamSettled?: (sessionId: string, eventType: string) => void;
  resolveAskUserToolResult?: (sessionId: string, toolCallId: string) => void;
  prepareStopRuntimeForPrompt: (target: { sessionId: string; urlStr: string }, input: RequestInfo | URL, init?: RequestInit) => Promise<void>;
  getPendingStopRuntimePreparations: () => Map<string, Array<{ cancelled?: boolean }>>;
  getDormantSessionEventSources?: () => Map<string, unknown>;
}

const activeRevalidationHandles = new Set<{ id: unknown; type: "idle" | "timeout" }>();
let priorityPreloadTimer: ReturnType<typeof setTimeout> | null = null;
const modelsFastMemoryCache = new Map<string, { data: unknown; headers: Record<string, string>; timestamp: number }>();
const inFlightModelsFetches = new Map<string, Promise<unknown>>();
const MODELS_STORAGE_PREFIX = "pi-enh-models-cache-v1:";
const AGENT_ABORT_COMMAND_TYPES = new Set(["abort", "abort_bash", "abort_compaction", "abort_retry"]);
const pendingStopRequests = new Map<string, { promise: Promise<Response>; sessionId: string; abortType: string }>();
const buttonOriginalAttrs = new WeakMap<Element, { origBusy: string | null; origTitle: string | null }>();
const buttonFeedbackHolders = new WeakMap<Element, Set<unknown>>();
const tokenFeedbackMap = new Map<unknown, { sessionId: string; buttons: Set<Element> }>();
const sessionActiveTokens = new Map<string, Set<unknown>>();
let persistentStorageIdbPromise: Promise<IDBDatabase> | null = null;

export function resetSessionCacheEngineForTest(): void {
  activeRevalidationHandles.clear();
  if (priorityPreloadTimer) { clearTimeout(priorityPreloadTimer); priorityPreloadTimer = null; }
  modelsFastMemoryCache.clear();
  inFlightModelsFetches.clear();
  pendingStopRequests.clear();
  tokenFeedbackMap.clear();
  sessionActiveTokens.clear();
  persistentStorageIdbPromise = null;
}

function getWinRecord(): Record<string, unknown> {
  return typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : {};
}

// ── Persistent Storage (CacheStorage / IndexedDB) ─────────────────────
function canUsePersistentSessionCache(): boolean {
  if (typeof window === "undefined") return false;
  const hasCacheAPI = Boolean(window.caches && typeof window.caches.open === "function");
  const hasIndexedDB = Boolean(window.indexedDB);
  return hasCacheAPI || hasIndexedDB;
}

function getPersistentIdb(): Promise<IDBDatabase> {
  if (!persistentStorageIdbPromise) {
    persistentStorageIdbPromise = new Promise((resolve, reject) => {
      try {
        const req = window.indexedDB.open("pi-enh-session-cache-v2", 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("cache")) db.createObjectStore("cache");
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (e) {
        reject(e);
      }
    });
  }
  return persistentStorageIdbPromise;
}

async function clearPersistentStorage(cacheName: string): Promise<void> {
  if (typeof window === "undefined") return;
  if (window.caches && typeof window.caches.delete === "function") {
    try { await window.caches.delete(cacheName); } catch {}
  }
  if (window.indexedDB) {
    try {
      const db = await getPersistentIdb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction("cache", "readwrite");
        tx.objectStore("cache").clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {}
  }
}

async function putPersistentStorage(
  key: string,
  data: unknown,
  cacheName: string,
  createCachedResponseFn: SessionCacheEngineDeps["createCachedResponse"],
): Promise<void> {
  if (typeof window === "undefined") return;
  if (window.caches && typeof window.caches.open === "function") {
    try {
      const cache = await window.caches.open(cacheName);
      await cache.put(key, createCachedResponseFn(data, {}, "PERSISTENT"));
      return;
    } catch (e) {
      if (e && ((e as Error).name === "QuotaExceededError" || String(e).includes("QuotaExceeded"))) {
        await clearPersistentStorage(cacheName);
      }
    }
  }
  if (window.indexedDB) {
    try {
      const db = await getPersistentIdb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction("cache", "readwrite");
        tx.objectStore("cache").put(data, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => {
          if (tx.error && (tx.error.name === "QuotaExceededError" || String(tx.error).includes("QuotaExceeded"))) {
            void clearPersistentStorage(cacheName);
          }
          resolve();
        };
      });
    } catch {}
  }
}

async function matchPersistentStorage(key: string, cacheName: string): Promise<Record<string, unknown> | null> {
  if (typeof window === "undefined") return null;
  if (window.caches && typeof window.caches.open === "function") {
    try {
      const cache = await window.caches.open(cacheName);
      const resp = await cache.match(key);
      if (resp) return (await resp.json()) as Record<string, unknown>;
    } catch {}
  }
  if (window.indexedDB) {
    try {
      const db = await getPersistentIdb();
      return await new Promise<Record<string, unknown> | null>((resolve) => {
        const tx = db.transaction("cache", "readonly");
        const req = tx.objectStore("cache").get(key);
        req.onsuccess = () => resolve((req.result as Record<string, unknown>) || null);
        req.onerror = () => resolve(null);
      });
    } catch {}
  }
  return null;
}

async function deletePersistentStorageKey(key: string, cacheName: string): Promise<void> {
  if (typeof window === "undefined") return;
  if (window.caches && typeof window.caches.open === "function") {
    try {
      const cache = await window.caches.open(cacheName);
      await cache.delete(key);
    } catch {}
  }
  if (window.indexedDB) {
    try {
      const db = await getPersistentIdb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction("cache", "readwrite");
        tx.objectStore("cache").delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {}
  }
}

// ── URL / Snapshot classification ─────────────────────────────────────
export function getPersistentCacheKey(urlStr: string): string {
  try {
    return new URL(urlStr, typeof window !== "undefined" ? window.location.href : "http://localhost").href;
  } catch {
    return String(urlStr || "");
  }
}

export function isPersistableSessionUrl(urlStr: string): boolean {
  if (!urlStr || /[?&](?:metricsOnly=1|before=)/.test(urlStr)) return false;
  if (/\/api\/sessions\/[^/?#]+(?:[?#]|$)/.test(urlStr) && !/\/api\/sessions\/[^/?#]+\//.test(urlStr)) return true;
  if (/\/api\/sessions\/[^/?#]+\/context(?:[?#]|$)/.test(urlStr)) return true;
  return false;
}

export function getSessionRequestPath(urlStr: string): string {
  try {
    return new URL(urlStr, typeof window !== "undefined" ? window.location.href : "http://localhost").pathname;
  } catch {
    return String(urlStr || "").split(/[?#]/)[0];
  }
}

export function getUrlTailParam(urlStr: string): number | null {
  try {
    const tail = new URL(urlStr, typeof window !== "undefined" && window.location ? window.location.href : "http://localhost").searchParams.get("tail");
    return tail ? parseInt(tail, 10) : null;
  } catch {
    const match = String(urlStr || "").match(/[?&]tail=(\d+)/);
    return match ? parseInt(match[1], 10) : null;
  }
}

export function isSimpleCoalesceableGet(input: unknown, init?: RequestInit | null): boolean {
  if (typeof input !== "string") return false;
  if (init == null) return true;
  if (typeof init !== "object") return false;
  const proto = Object.getPrototypeOf(init);
  if (proto !== Object.prototype && proto !== null) return false;
  const initRec = init as Record<string, unknown>;
  for (const k of Object.getOwnPropertyNames(init)) {
    if (initRec[k] === undefined) continue;
    if (k === "method") {
      if (String(init.method || "GET").toUpperCase() !== "GET") return false;
    } else if (k !== "cache") {
      return false;
    }
  }
  return true;
}

export function isWarmSessionSnapshotUrl(urlStr: string): boolean {
  const path = getSessionRequestPath(urlStr);
  if (!/\/api\/sessions\/[^/?#]+(?:[?#]|$)/.test(urlStr) || path.endsWith("/context")) return true;
  try {
    const tail = new URL(urlStr, typeof window !== "undefined" ? window.location.href : "http://localhost").searchParams.get("tail");
    return !tail || Number(tail) > 1;
  } catch {
    return !/[?&]tail=1(?:&|$)/.test(urlStr);
  }
}

export function isSnapshotComplete(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const ctx = (data as Record<string, unknown>).context as Record<string, unknown> | undefined;
  return Array.isArray(ctx?.messages);
}

export function isSessionCacheStale(
  sessionId: string,
  entry: SessionMemoryEntry | undefined | null,
  urlStr: string,
  candidate: { timestamp?: number; data?: Record<string, unknown> } | null | undefined,
  deps: Pick<SessionCacheEngineDeps, "isChatSessionRunning" | "getKnownSessionsMap">,
): boolean {
  if (!entry) return true;
  if (entry.needsFreshSync || entry.hasPendingAgentEnd) return true;

  if (entry.completedAt && (Date.now() - entry.completedAt) < 300 * 1000) {
    const cachedTime = Number(candidate?.timestamp) > 0
      ? Number(candidate!.timestamp)
      : (Number(candidate?.data?._cachedAt) > 0 ? Number(candidate!.data!._cachedAt) : 0);
    const hasValidRevision = typeof candidate?.data?.snapshotRevision === "string" && candidate!.data!.snapshotRevision.length > 0;
    if (!hasValidRevision && cachedTime < (entry.completedAt - 500)) return true;
    if (!candidate?.data || !isSnapshotComplete(candidate.data)) return true;
  }

  if (entry.isRunning || deps.isChatSessionRunning?.(sessionId)) {
    if (entry.hasPendingAgentEnd) return true;
    if (!candidate?.data || !isSnapshotComplete(candidate.data)) return true;
    return false;
  }

  if (candidate?.data && !isSnapshotComplete(candidate.data)) return true;

  const meta = deps.getKnownSessionsMap().get(sessionId);
  if (meta) {
    if (meta.modified) {
      const serverModTime = Date.parse(String(meta.modified));
      const cachedTime = Number(candidate?.timestamp) > 0
        ? Number(candidate!.timestamp)
        : (Number(candidate?.data?._cachedAt) > 0 ? Number(candidate!.data!._cachedAt) : 0);
      const hasRevision = typeof candidate?.data?.snapshotRevision === "string" && candidate!.data!.snapshotRevision.length > 0;
      if (serverModTime && !(hasRevision && cachedTime === 0) && serverModTime > (cachedTime + 500)) return true;
    }
    const candidateMsgs = (candidate?.data?.context as Record<string, unknown> | undefined)?.messages;
    if (typeof meta.messageCount === "number" && Array.isArray(candidateMsgs) && candidateMsgs.length > 0) {
      if (meta.messageCount > candidateMsgs.length && !/[?&]tail=\d+/.test(urlStr)) return true;
    }
  }
  return false;
}

export function withSessionCacheTimestamp<T>(data: T, ts = Date.now()): T {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  return { ...(data as Record<string, unknown>), _cachedAt: ts } as T;
}

export function findCompatibleSessionDetail(
  entry: SessionMemoryEntry | undefined | null,
  urlStr: string,
): { data: Record<string, unknown>; timestamp: number } | null {
  const exact = entry?.detailRequests?.get(urlStr);
  if (exact) return exact;
  if (!entry || !isPersistableSessionUrl(urlStr) || /[?&](?:metricsOnly=1|before=)/.test(urlStr)) return null;
  const requestedPath = getSessionRequestPath(urlStr);
  const requestedTail = getUrlTailParam(urlStr);
  for (const [key, value] of entry.detailRequests.entries()) {
    if (getSessionRequestPath(key) !== requestedPath) continue;
    if (/[?&](?:metricsOnly=1|before=)/.test(key)) continue;
    if (!isWarmSessionSnapshotUrl(key)) continue;
    const cachedTail = getUrlTailParam(key);
    if (requestedTail && (!cachedTail || cachedTail < requestedTail)) continue;
    return value;
  }
  return null;
}

export function hasTransientBlobImage(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const raw = data as Record<string, unknown>;
  const target = raw.data && typeof raw.data === "object" ? (raw.data as Record<string, unknown>) : raw;
  const messages = (target?.context as Record<string, unknown> | undefined)?.messages;
  if (!Array.isArray(messages)) return false;
  for (const msg of messages) {
    if (!msg || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (!part || typeof part !== "object" || part.type !== "image") continue;
      const sourceUrl = part.source && typeof part.source === "object" ? (part.source as Record<string, unknown>).url : null;
      if (typeof sourceUrl === "string" && sourceUrl.startsWith("blob:")) return true;
      if (typeof part.data === "string" && part.data.length > 100000) return true;
      if (part.source && typeof (part.source as Record<string, unknown>).data === "string" && ((part.source as Record<string, unknown>).data as string).length > 100000) return true;
    }
  }
  return false;
}

function savePersistentManifest(deps: Pick<SessionCacheEngineDeps, "getPersistentSessionManifestKey" | "getPersistentSessionManifest">): void {
  try {
    localStorage.setItem(deps.getPersistentSessionManifestKey(), JSON.stringify(deps.getPersistentSessionManifest()));
  } catch {}
}

export async function enforcePersistentSessionLRU(deps: SessionCacheEngineDeps): Promise<void> {
  const manifest = deps.getPersistentSessionManifest();
  const limit = deps.getSessionMemoryCacheLimit();
  const cacheName = deps.getPersistentSessionCacheName();
  while (Object.keys(manifest).length > limit) {
    const oldest = Object.entries(manifest).sort((a, b) => (a[1]?.lastAccessed || 0) - (b[1]?.lastAccessed || 0))[0];
    if (!oldest) break;
    const [sessionId, metadata] = oldest;
    for (const key of metadata?.keys || []) {
      await deletePersistentStorageKey(key, cacheName);
    }
    delete manifest[sessionId];
  }
  savePersistentManifest(deps);
}

export function persistSessionDetail(sessionId: string, urlStr: string, data: unknown, deps: SessionCacheEngineDeps): Promise<void> {
  if (!canUsePersistentSessionCache() || !isPersistableSessionUrl(urlStr) || !isWarmSessionSnapshotUrl(urlStr) || hasTransientBlobImage(data)) {
    return Promise.resolve();
  }
  const rec = data as Record<string, unknown> | null;
  const stampedData = withSessionCacheTimestamp(data, Number(rec?._cachedAt) > 0 ? Number(rec!._cachedAt) : Date.now());
  const cacheKey = getPersistentCacheKey(urlStr);
  const sessionEpoch = deps.getPersistentSessionEpochs().get(sessionId) || 0;
  const cacheEpoch = deps.getPersistentCacheEpoch();
  const cacheName = deps.getPersistentSessionCacheName();
  return deps.queuePersistentCacheTask(async () => {
    if (!deps.isPluginEnabled("session-memory-cache") || deps.getPersistentCacheEpoch() !== cacheEpoch || (deps.getPersistentSessionEpochs().get(sessionId) || 0) !== sessionEpoch) {
      return;
    }
    try {
      await putPersistentStorage(cacheKey, stampedData, cacheName, deps.createCachedResponse);
      if (deps.getPersistentCacheEpoch() !== cacheEpoch || (deps.getPersistentSessionEpochs().get(sessionId) || 0) !== sessionEpoch) {
        await deletePersistentStorageKey(cacheKey, cacheName);
        return;
      }
      const manifest = deps.getPersistentSessionManifest();
      const previous = manifest[sessionId];
      manifest[sessionId] = {
        lastAccessed: Date.now(),
        keys: Array.from(new Set([...(previous?.keys || []), cacheKey])),
      };
      await enforcePersistentSessionLRU(deps);
    } catch {}
  });
}

export async function readPersistentSessionDetail(sessionId: string, urlStr: string, deps: SessionCacheEngineDeps): Promise<Record<string, unknown> | null> {
  if (!canUsePersistentSessionCache() || !isPersistableSessionUrl(urlStr) || !isWarmSessionSnapshotUrl(urlStr)) return null;
  const cacheKey = getPersistentCacheKey(urlStr);
  const metadata = deps.getPersistentSessionManifest()[sessionId];
  if (!metadata) return null;
  const cacheName = deps.getPersistentSessionCacheName();
  try {
    let data = await matchPersistentStorage(cacheKey, cacheName);
    if (!data && !/[?&](?:metricsOnly=1|before=)/.test(urlStr)) {
      const requestedPath = getSessionRequestPath(urlStr);
      const requestedTail = getUrlTailParam(urlStr);
      for (const key of metadata.keys || []) {
        if (getSessionRequestPath(key) !== requestedPath) continue;
        if (/[?&](?:metricsOnly=1|before=)/.test(key)) continue;
        if (!isWarmSessionSnapshotUrl(key)) continue;
        const cachedTail = getUrlTailParam(key);
        if (requestedTail && (!cachedTail || cachedTail < requestedTail)) continue;
        data = await matchPersistentStorage(key, cacheName);
        if (data) break;
      }
    }
    if (!data) return null;
    if (hasTransientBlobImage(data)) {
      void invalidatePersistentSession(sessionId, deps);
      return null;
    }
    metadata.lastAccessed = Date.now();
    savePersistentManifest(deps);
    return data;
  } catch {
    return null;
  }
}

export function invalidatePersistentSession(sessionId: string, deps: SessionCacheEngineDeps): Promise<void> {
  if (!sessionId) return Promise.resolve();
  const epochs = deps.getPersistentSessionEpochs();
  epochs.set(sessionId, (epochs.get(sessionId) || 0) + 1);
  const manifest = deps.getPersistentSessionManifest();
  const metadata = manifest[sessionId];
  delete manifest[sessionId];
  savePersistentManifest(deps);
  if (!canUsePersistentSessionCache() || !metadata) return Promise.resolve();
  const cacheName = deps.getPersistentSessionCacheName();
  return deps.queuePersistentCacheTask(async () => {
    try {
      for (const key of metadata.keys || []) await deletePersistentStorageKey(key, cacheName);
    } catch {}
  });
}

export function clearSessionCaches(deps: SessionCacheEngineDeps): Promise<void> {
  const preload = getWinRecord().__PI_WEB_SESSION_PRELOAD__ as { clear?: () => void } | undefined;
  try { preload?.clear?.(); } catch {}
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("pi:session-cache-change"));
  deps.getSessionMemoryCache().clear();
  deps.incrementPersistentCacheEpoch();
  deps.getPersistentSessionEpochs().clear();
  deps.setPersistentSessionManifest({});
  try { localStorage.removeItem(deps.getPersistentSessionManifestKey()); } catch {}
  if (!canUsePersistentSessionCache()) return Promise.resolve();
  const cacheName = deps.getPersistentSessionCacheName();
  return deps.queuePersistentCacheTask(async () => {
    try { await clearPersistentStorage(cacheName); } catch {}
  });
}

export function scheduleSessionRevalidation(task: () => Promise<void> | void, options: { immediate?: boolean } = {}, isDisposedFn?: () => boolean): unknown {
  if (isDisposedFn?.()) return null;
  const immediate = Boolean(options?.immediate);
  const handle: { id: unknown; type: "idle" | "timeout" } = { id: null, type: "timeout" };
  const runTask = async () => {
    activeRevalidationHandles.delete(handle);
    if (isDisposedFn?.()) return;
    try { await task(); } catch {}
  };
  if (!immediate && typeof window !== "undefined" && typeof (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => unknown }).requestIdleCallback === "function") {
    handle.type = "idle";
    handle.id = (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => unknown }).requestIdleCallback(runTask, { timeout: 1500 });
  } else {
    handle.type = "timeout";
    handle.id = setTimeout(runTask, immediate ? 0 : 120);
  }
  activeRevalidationHandles.add(handle);
  return handle;
}

export function cancelActiveRevalidationHandles(): void {
  for (const h of activeRevalidationHandles) {
    if (h.type === "idle" && typeof window !== "undefined" && typeof (window as unknown as { cancelIdleCallback?: (id: unknown) => void }).cancelIdleCallback === "function") {
      try { (window as unknown as { cancelIdleCallback: (id: unknown) => void }).cancelIdleCallback(h.id); } catch {}
    } else {
      clearTimeout(h.id as ReturnType<typeof setTimeout>);
    }
  }
  activeRevalidationHandles.clear();
}

export function isSessionAttentionPending(sessionId: string, deps?: Pick<SessionCacheEngineDeps, "getProjectStatusState">): boolean {
  if (!sessionId) return false;
  try {
    return deps?.getProjectStatusState?.()?.sessions?.[sessionId]?.status === "attention";
  } catch {
    return false;
  }
}

export function isSessionActuallyRunning(sessionId: string, deps: Pick<SessionCacheEngineDeps, "isChatSessionRunning" | "getSessionMemoryCache" | "getProjectStatusState">): boolean {
  if (!sessionId) return false;
  if (deps.isChatSessionRunning?.(sessionId)) return true;
  if (deps.getSessionMemoryCache().get(sessionId)?.isRunning) return true;
  return deps.getProjectStatusState?.()?.sessions?.[sessionId]?.status === "running";
}

export function isSessionRecentlyCompleted(sessionId: string, deps: Pick<SessionCacheEngineDeps, "getSessionMemoryCache" | "getProjectStatusState">): boolean {
  if (!sessionId) return false;
  const entry = deps.getSessionMemoryCache().get(sessionId);
  if (entry?.completedAt && Date.now() - entry.completedAt < 30 * 60 * 1000) return true;
  return deps.getProjectStatusState?.()?.sessions?.[sessionId]?.status === "completed";
}

export function resolveNativeCachePriority(sessionId: string, deps: SessionCacheEngineDeps): string {
  if (!sessionId) return "normal";
  const activeSid = deps.getActiveSessionId() || deps.getCurrentSessionId();
  if (sessionId === activeSid) return "active";
  if (isSessionAttentionPending(sessionId, deps)) return "attention";
  if (isSessionActuallyRunning(sessionId, deps)) return "running";
  if (isSessionRecentlyCompleted(sessionId, deps) || deps.isSessionUnread?.(sessionId)) return "completed-unread";
  return "normal";
}

export function commitSessionDetailSnapshot(
  sessionId: string,
  entry: SessionMemoryEntry | undefined | null,
  urlStr: string,
  stampedData: Record<string, unknown>,
  now = Date.now(),
  deps: SessionCacheEngineDeps,
): void {
  if (!entry || !stampedData) return;
  entry.detailRequests.set(urlStr, { data: stampedData, timestamp: now });
  const reqPath = getSessionRequestPath(urlStr);
  const encodedId = encodeURIComponent(sessionId);
  const primaryPath = `/api/sessions/${encodedId}`;
  const tailVal = getUrlTailParam(urlStr);
  if ((reqPath === primaryPath || reqPath === `/api/sessions/${sessionId}`) && !/[?&](?:metricsOnly=1|before=)/.test(urlStr) && (!tailVal || tailVal >= 80)) {
    entry.detailRequests.set(`${primaryPath}?deferThinking=1&deferMedia=1&tree=summary&tail=80`, { data: stampedData, timestamp: now });
    entry.detailRequests.set(`${primaryPath}?deferThinking=1&deferMedia=1&tail=80`, { data: stampedData, timestamp: now });
    entry.detailRequests.set(primaryPath, { data: stampedData, timestamp: now });
    for (const existingKey of Array.from(entry.detailRequests.keys())) {
      if (getSessionRequestPath(existingKey) === reqPath && !/[?&](?:metricsOnly=1|before=)/.test(existingKey) && isWarmSessionSnapshotUrl(existingKey)) {
        entry.detailRequests.set(existingKey, { data: stampedData, timestamp: now });
      }
    }
  }
  try {
    const preloadBridge = getWinRecord().__PI_WEB_SESSION_PRELOAD__ as { setSessionPriority?: (sid: string, prio: string) => void } | undefined;
    preloadBridge?.setSessionPriority?.(sessionId, resolveNativeCachePriority(sessionId, deps));
  } catch {}
}

export function isSessionProtectedFromEviction(sessionId: string, entry: SessionMemoryEntry | undefined | null, deps: SessionCacheEngineDeps): boolean {
  if (!sessionId || !entry) return false;
  if (sessionId === deps.getActiveSessionId()) return true;
  if (entry.isRunning) return true;
  if (entry.hasPendingAttention || isSessionAttentionPending(sessionId, deps)) return true;
  if (entry.completedAt && (Date.now() - entry.completedAt) < 30 * 60 * 1000) return true;
  const nestedState = (entry.state?.data?.state as Record<string, unknown> | undefined);
  return Boolean(nestedState?.isStreaming || nestedState?.isPromptRunning);
}

export function enforceSessionCacheLRU(deps: SessionCacheEngineDeps): void {
  const mem = deps.getSessionMemoryCache();
  const limit = deps.getSessionMemoryCacheLimit();
  const hardCap = Math.max(limit * 2, 120);
  while (mem.size > limit) {
    let oldestId: string | null = null;
    let oldestTime = Infinity;
    for (const [id, entry] of mem.entries()) {
      if (isSessionProtectedFromEviction(id, entry, deps)) continue;
      if (entry.lastAccessed < oldestTime) {
        oldestTime = entry.lastAccessed;
        oldestId = id;
      }
    }
    if (!oldestId) {
      if (mem.size <= hardCap) break;
      const activeSid = deps.getActiveSessionId() || deps.getCurrentSessionId();
      for (const [id, entry] of mem.entries()) {
        if (id === activeSid) continue;
        if (entry.lastAccessed < oldestTime) {
          oldestTime = entry.lastAccessed;
          oldestId = id;
        }
      }
      if (!oldestId) break;
    }
    mem.delete(oldestId);
  }
}

export function getOrCreateSessionEntry(sessionId: string, deps: SessionCacheEngineDeps): SessionMemoryEntry {
  const mem = deps.getSessionMemoryCache();
  let entry = mem.get(sessionId);
  if (!entry) {
    entry = {
      sessionId,
      detailRequests: new Map(),
      state: null,
      immutableAssets: new Map(),
      lastAccessed: Date.now(),
      isRunning: false,
      needsFreshSync: false,
      hasPendingAttention: false,
      completedAt: null,
      isSettled: false,
      settledAt: null,
      runGeneration: 0,
      settledGeneration: 0,
    };
    mem.set(sessionId, entry);
  } else {
    entry.lastAccessed = Date.now();
  }
  enforceSessionCacheLRU(deps);
  return entry;
}

export async function preloadCompletedSession(sessionId: string, immediate = false, deps: SessionCacheEngineDeps): Promise<void> {
  if (!sessionId || !deps.isPluginEnabled("session-memory-cache")) return;
  const bridge = getWinRecord().__PI_WEB_SESSION_PRELOAD__ as { scheduleCandidates?: (items: unknown[], opts: unknown) => void } | undefined;
  if (!bridge?.scheduleCandidates) return;
  bridge.scheduleCandidates([{
    sessionId,
    hasAttention: isSessionAttentionPending(sessionId, deps),
    isRunning: isSessionActuallyRunning(sessionId, deps),
    isCompleted: isSessionRecentlyCompleted(sessionId, deps),
    isUnread: Boolean(deps.isSessionUnread?.(sessionId)),
    refresh: !immediate,
  }], { activeSessionId: deps.getActiveSessionId() || deps.getCurrentSessionId() });
}

export function getSessionPreloadPriority(sessionId: string, deps: SessionCacheEngineDeps): number {
  if (!sessionId) return 0;
  const activeSid = deps.getActiveSessionId() || deps.getCurrentSessionId();
  if (sessionId === activeSid) return 0;
  if (isSessionAttentionPending(sessionId, deps)) return 1000;
  if (isSessionActuallyRunning(sessionId, deps)) return 800;
  if (isSessionRecentlyCompleted(sessionId, deps)) return 600;
  if (deps.isSessionUnread?.(sessionId)) return 400;
  return 0;
}

export function collectAndPumpPriorityPreloadQueue(deps: SessionCacheEngineDeps): void {
  if (deps.isDisposed() || !deps.isPluginEnabled("session-memory-cache")) return;
  const activeSid = deps.getActiveSessionId() || deps.getCurrentSessionId();
  const modelSessionIds = deps.getProjectStatusModel?.()?.list?.().map((item) => item?.id).filter((x): x is string => Boolean(x)) || [];
  const catalog = deps.getProjectStatusCatalog?.();
  const catalogSessionIds = catalog instanceof Map ? Array.from(catalog.keys()) : [];
  const statusSessions = deps.getProjectStatusState?.()?.sessions;
  const domIds = typeof document !== "undefined"
    ? Array.from(document.querySelectorAll("[data-pi-enh-session-id]")).map((el) => el.getAttribute("data-pi-enh-session-id")).filter((x): x is string => Boolean(x))
    : [];

  const allCandidateIds = new Set([
    ...deps.getKnownSessionsMap().keys(),
    ...catalogSessionIds,
    ...modelSessionIds,
    ...(statusSessions ? Object.keys(statusSessions) : []),
    ...domIds,
  ]);
  const preloadBridge = getWinRecord().__PI_WEB_SESSION_PRELOAD__ as { scheduleCandidates?: (items: unknown[], opts: unknown) => void } | undefined;
  const mem = deps.getSessionMemoryCache();
  const bridgeCandidates: Array<Record<string, unknown>> = [];
  for (const sid of allCandidateIds) {
    if (!sid) continue;
    const entry = mem.get(sid);
    bridgeCandidates.push({
      sessionId: sid,
      isActive: sid === activeSid,
      hasAttention: isSessionAttentionPending(sid, deps),
      isRunning: isSessionActuallyRunning(sid, deps),
      isCompleted: isSessionRecentlyCompleted(sid, deps),
      isUnread: Boolean(deps.isSessionUnread?.(sid)),
      refresh: Boolean(entry?.needsFreshSync && Date.now() - (entry._nativeRefreshScheduledAt || 0) > 1000),
    });
  }
  if (preloadBridge?.scheduleCandidates && bridgeCandidates.length > 0) {
    try {
      preloadBridge.scheduleCandidates(bridgeCandidates, { activeSessionId: activeSid });
      for (const item of bridgeCandidates) {
        if (item.refresh) {
          const entry = mem.get(item.sessionId as string);
          if (entry) entry._nativeRefreshScheduledAt = Date.now();
        }
      }
    } catch {}
  }
}

export function schedulePrioritySessionPreloads(deps: SessionCacheEngineDeps): void {
  if (deps.isDisposed() || !deps.isPluginEnabled("session-memory-cache")) return;
  if (priorityPreloadTimer) clearTimeout(priorityPreloadTimer);
  priorityPreloadTimer = setTimeout(() => {
    priorityPreloadTimer = null;
    collectAndPumpPriorityPreloadQueue(deps);
  }, 250);
}

export function markSessionSettled(sessionId: string, deps: SessionCacheEngineDeps): void {
  if (!sessionId) return;
  const entry = getOrCreateSessionEntry(sessionId, deps);
  entry.isSettled = true;
  entry.settledAt = Date.now();
  entry.runGeneration = (entry.runGeneration || 0) + 1;
  entry.settledGeneration = entry.runGeneration;
  entry.isRunning = false;
  entry.completedAt = Date.now();
  entry.hasPendingAgentEnd = false;
  entry.hasPendingAttention = false;
}

export function markSessionRunning(sessionId: string, running: boolean, options: { explicit?: boolean; start?: boolean; settled?: boolean; skipPreload?: boolean } = {}, deps: SessionCacheEngineDeps): void {
  if (!sessionId) return;
  const entry = getOrCreateSessionEntry(sessionId, deps);
  const wasRunning = entry.isRunning;
  if (running) {
    if (!options.explicit && !options.start && entry.isSettled) return;
    entry.isSettled = false;
    entry.settledAt = null;
    if (options.explicit || options.start) {
      entry.runGeneration = (entry.runGeneration || 0) + 1;
      entry.state = null;
    }
    entry.isRunning = true;
    entry.completedAt = null;
    if (!wasRunning && !entry.hasPendingAgentEnd) deps.clearTerminalReconcileTimers(sessionId);
    const hasWarmSnapshot = Array.from(entry.detailRequests.keys()).some((key) => (
      getSessionRequestPath(key) === getSessionRequestPath(`/api/sessions/${encodeURIComponent(sessionId)}`) && isWarmSessionSnapshotUrl(key)
    ));
    if (!options.skipPreload && !hasWarmSnapshot && deps.getActiveSessionId() === sessionId) {
      entry.needsFreshSync = true;
      void preloadCompletedSession(sessionId, false, deps);
    } else if (!entry.hasPendingAgentEnd) {
      entry.needsFreshSync = false;
    }
  } else {
    entry.isRunning = false;
    if (options.settled) {
      entry.isSettled = true;
      entry.settledAt = Date.now();
      entry.runGeneration = (entry.runGeneration || 0) + 1;
      entry.settledGeneration = entry.runGeneration;
      const cachedData = entry.state?.data;
      if (cachedData && typeof cachedData === "object" && !Array.isArray(cachedData)) {
        const settledData: Record<string, unknown> = { ...cachedData };
        for (const key of ["isStreaming", "isPromptRunning", "isBashRunning", "isCompacting"]) {
          if (typeof settledData[key] === "boolean") settledData[key] = false;
        }
        const nested = cachedData.state && typeof cachedData.state === "object" && !Array.isArray(cachedData.state) ? cachedData.state : {};
        settledData.state = { ...nested, isStreaming: false, isPromptRunning: false, isBashRunning: false, isCompacting: false };
        entry.state = { ...entry.state, data: settledData, timestamp: Date.now(), isRunning: false };
      }
    }
    if (wasRunning) {
      entry.completedAt = Date.now();
      entry.needsFreshSync = true;
    }
  }
}

export function invalidateSessionCache(sessionId: string, deps: SessionCacheEngineDeps): Promise<void> {
  if (!sessionId) return Promise.resolve();
  try { (getWinRecord().__PI_WEB_SESSION_PRELOAD__ as { invalidate?: (s: string) => void } | undefined)?.invalidate?.(sessionId); } catch {}
  const entry = deps.getSessionMemoryCache().get(sessionId);
  if (entry) {
    entry.state = null;
    entry.needsFreshSync = true;
    entry._lastRevalidatedAt = 0;
    entry._skipNextRevalidationUntil = 0;
    entry.lastAccessed = Date.now();
  }
  const epochs = deps.getPersistentSessionEpochs();
  epochs.set(sessionId, (epochs.get(sessionId) || 0) + 1);
  return Promise.resolve();
}

export function createCachedResponse(data: unknown, originalHeaders: HeadersInit = {}, cacheSource = "HIT"): Response {
  const jsonStr = JSON.stringify(data);
  if (typeof Response !== "undefined") {
    const headers = new Headers(originalHeaders || {});
    headers.set("Content-Type", "application/json; charset=utf-8");
    headers.set("X-Pi-Enh-Cache", cacheSource);
    return new Response(jsonStr, { status: 200, statusText: "OK", headers });
  }
  return {
    ok: true,
    status: 200,
    headers: {
      get(key: string) {
        const k = String(key).toLowerCase();
        if (k === "content-type") return "application/json; charset=utf-8";
        if (k === "x-pi-enh-cache") return cacheSource;
        return null;
      },
    } as unknown as Headers,
    clone() {
      return { json: async () => JSON.parse(jsonStr), text: async () => jsonStr } as unknown as Response;
    },
    json: async () => JSON.parse(jsonStr),
    text: async () => jsonStr,
  } as unknown as Response;
}

// ── Models fast cache ─────────────────────────────────────────────────
export function normalizeModelsCacheKey(url: string): string {
  if (!url || typeof url !== "string") return "";
  try {
    const u = new URL(url, typeof window !== "undefined" ? window.location.href : "http://localhost");
    const cwd = u.searchParams.get("cwd");
    return cwd ? `${u.pathname}?cwd=${encodeURIComponent(cwd)}` : u.pathname;
  } catch {
    return url.split("#")[0].split("?")[0];
  }
}

export function isModelsFastCacheUrl(url: string): boolean {
  if (!url || typeof url !== "string") return false;
  const key = normalizeModelsCacheKey(url);
  return key === "/api/auth/providers" || key === "/api/models/enabled" || key.startsWith("/api/models/enabled?");
}

function readModelsPersistentSnapshot(cacheKey: string): { data: unknown; headers: Record<string, string>; timestamp: number } | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(MODELS_STORAGE_PREFIX + cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.data && typeof parsed.data === "object") {
      return { data: parsed.data, headers: parsed.headers || { "Content-Type": "application/json" }, timestamp: parsed.timestamp || 0 };
    }
  } catch {}
  return null;
}

function writeModelsPersistentSnapshot(cacheKey: string, data: unknown): void {
  try {
    if (typeof localStorage === "undefined" || !data || typeof data !== "object") return;
    localStorage.setItem(MODELS_STORAGE_PREFIX + cacheKey, JSON.stringify({
      data, headers: { "Content-Type": "application/json" }, timestamp: Date.now(),
    }));
  } catch {}
}

export function invalidateModelsFastCache(urlPattern?: string): void {
  if (!urlPattern) {
    modelsFastMemoryCache.clear();
    try {
      if (typeof localStorage !== "undefined") {
        for (const k of Object.keys(localStorage)) {
          if (k.startsWith(MODELS_STORAGE_PREFIX)) localStorage.removeItem(k);
        }
      }
    } catch {}
    return;
  }
  for (const k of Array.from(modelsFastMemoryCache.keys())) {
    if (k.includes(urlPattern)) modelsFastMemoryCache.delete(k);
  }
  try {
    if (typeof localStorage !== "undefined") {
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith(MODELS_STORAGE_PREFIX) && k.includes(urlPattern)) localStorage.removeItem(k);
      }
    }
  } catch {}
}

function findCandidateModelsSnapshot(cacheKey: string): { data: unknown; headers: Record<string, string>; timestamp: number } | null {
  const exactMem = modelsFastMemoryCache.get(cacheKey);
  if (exactMem?.data) return exactMem;
  const exactPersisted = readModelsPersistentSnapshot(cacheKey);
  if (exactPersisted?.data) {
    modelsFastMemoryCache.set(cacheKey, exactPersisted);
    return exactPersisted;
  }
  if (cacheKey.startsWith("/api/models/enabled?")) {
    const baseMem = modelsFastMemoryCache.get("/api/models/enabled");
    if (baseMem?.data) return baseMem;
    const basePersisted = readModelsPersistentSnapshot("/api/models/enabled");
    if (basePersisted?.data) {
      modelsFastMemoryCache.set("/api/models/enabled", basePersisted);
      return basePersisted;
    }
  }
  return null;
}

function cancelUnusedResponse(resp: Response | null | undefined): void {
  try {
    if (resp && !resp.bodyUsed && typeof resp.body?.cancel === "function") {
      void resp.body.cancel().catch(() => {});
    }
  } catch {}
}

export async function handleModelsFastCacheGet(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  requestUrl: string,
  deps: Pick<SessionCacheEngineDeps, "safeNativeFetch" | "createCachedResponse">,
): Promise<Response> {
  const cacheKey = normalizeModelsCacheKey(requestUrl);
  const bypassFastCache = init?.cache === "no-store" || init?.cache === "reload";
  const candidate = bypassFastCache ? null : findCandidateModelsSnapshot(cacheKey);
  const now = Date.now();

  if (candidate?.data) {
    if (now - (candidate.timestamp || 0) > 4000 && !inFlightModelsFetches.has(cacheKey)) {
      const bgPromise = (async () => {
        try {
          const resp = await deps.safeNativeFetch(requestUrl, { ...init, cache: "no-store" });
          if (resp?.ok) {
            const freshData = await resp.json();
            if (freshData && typeof freshData === "object") {
              const updatedEntry = { data: freshData, headers: { "Content-Type": "application/json" }, timestamp: Date.now() };
              modelsFastMemoryCache.set(cacheKey, updatedEntry);
              if (cacheKey.startsWith("/api/models/enabled")) {
                modelsFastMemoryCache.set("/api/models/enabled", updatedEntry);
                writeModelsPersistentSnapshot("/api/models/enabled", freshData);
              }
              writeModelsPersistentSnapshot(cacheKey, freshData);
            }
          } else {
            cancelUnusedResponse(resp);
          }
        } catch {} finally {
          inFlightModelsFetches.delete(cacheKey);
        }
      })();
      inFlightModelsFetches.set(cacheKey, bgPromise);
    }
    return deps.createCachedResponse(candidate.data, candidate.headers || { "Content-Type": "application/json" }, "MODELS_FAST_CACHE_HIT");
  }

  if (!bypassFastCache && inFlightModelsFetches.has(cacheKey)) {
    try {
      const sharedData = await inFlightModelsFetches.get(cacheKey);
      if (sharedData) return deps.createCachedResponse(sharedData, { "Content-Type": "application/json" }, "MODELS_COALESCED_HIT");
    } catch {}
  }

  let resolveInFlight: (v: unknown) => void = () => {};
  const inFlightPromise = new Promise((r) => { resolveInFlight = r; });
  inFlightModelsFetches.set(cacheKey, inFlightPromise);

  try {
    const resp = await deps.safeNativeFetch(input, { ...init, cache: "no-store" });
    if (resp?.ok) {
      try {
        const clone = typeof resp.clone === "function" ? resp.clone() : resp;
        const freshData = await clone.json();
        if (freshData && typeof freshData === "object") {
          const entry = { data: freshData, headers: { "Content-Type": "application/json" }, timestamp: Date.now() };
          modelsFastMemoryCache.set(cacheKey, entry);
          if (cacheKey.startsWith("/api/models/enabled")) {
            modelsFastMemoryCache.set("/api/models/enabled", entry);
            writeModelsPersistentSnapshot("/api/models/enabled", freshData);
          }
          writeModelsPersistentSnapshot(cacheKey, freshData);
          resolveInFlight(freshData);
          const cachedResp = deps.createCachedResponse(freshData, resp.headers, "MODELS_LIVE");
          cancelUnusedResponse(resp);
          return cachedResp;
        }
      } catch {}
    }
    resolveInFlight(null);
    return resp;
  } catch (err) {
    resolveInFlight(null);
    throw err;
  } finally {
    if (inFlightModelsFetches.get(cacheKey) === inFlightPromise) {
      inFlightModelsFetches.delete(cacheKey);
    }
  }
}

export async function preloadModelsFastCache(
  customCwd: string | undefined,
  deps: Pick<SessionCacheEngineDeps, "safeNativeFetch" | "createCachedResponse">,
): Promise<void> {
  try {
    if (await isRestrictedMemberClient()) return;
    const cwd = customCwd || (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("cwd") : "");
    const urls = [
      "/api/models-config",
      "/api/auth/providers",
      cwd ? `/api/models/enabled?cwd=${encodeURIComponent(cwd)}` : "/api/models/enabled",
    ];
    await Promise.allSettled(urls.map((u) => handleModelsFastCacheGet(u, { method: "GET" }, u, deps)));
  } catch {}
}

// ── Stop Fast Response ────────────────────────────────────────────────
function restoreButtonFeedbackDom(btn: Element | null): void {
  if (!btn || btn.nodeType !== 1) return;
  try {
    const orig = buttonOriginalAttrs.get(btn);
    if (orig) {
      if (orig.origBusy) btn.setAttribute("aria-busy", orig.origBusy); else btn.removeAttribute("aria-busy");
      if (orig.origTitle) btn.setAttribute("title", orig.origTitle); else btn.removeAttribute("title");
      buttonOriginalAttrs.delete(btn);
    } else {
      const domOrigBusy = btn.getAttribute("data-pi-enh-orig-busy");
      if (domOrigBusy) btn.setAttribute("aria-busy", domOrigBusy); else btn.removeAttribute("aria-busy");
      const domOrigTitle = btn.getAttribute("data-pi-enh-orig-title");
      if (domOrigTitle) btn.setAttribute("title", domOrigTitle); else btn.removeAttribute("title");
    }
    btn.removeAttribute("data-pi-enh-orig-busy");
    btn.removeAttribute("data-pi-enh-orig-title");
    btn.classList.remove("pi-enh-stopping-feedback");
    buttonFeedbackHolders.delete(btn);
  } catch {}
}

export function ensureStopFastResponseStyle(): void {
  if (typeof document === "undefined") return;
  try {
    if (!document.getElementById("pi-enh-stop-fast-response-style")) {
      const style = document.createElement("style");
      style.id = "pi-enh-stop-fast-response-style";
      style.textContent = `.pi-enh-stopping-feedback { opacity: 0.72 !important; filter: brightness(0.92); cursor: wait !important; transition: opacity 0.15s ease; }`;
      (document.head || document.documentElement).appendChild(style);
    }
  } catch {}
}

export function removeStopFastResponseStyle(): void {
  if (typeof document === "undefined") return;
  try { document.getElementById("pi-enh-stop-fast-response-style")?.remove(); } catch {}
}

function findActiveComposerStopButtons(): Element[] {
  if (typeof document === "undefined") return [];
  const composerRoots: Element[] = Array.from(document.querySelectorAll("[data-pi-native-composer-host]"));
  if (composerRoots.length === 0) {
    for (const ta of document.querySelectorAll("textarea.chat-input-textarea")) {
      const root = ta.closest(".pi-enh-cursor-composer, .chat-input-container, [data-chat-input-wrap], fieldset, form") || ta.parentElement;
      if (root && !composerRoots.includes(root)) composerRoots.push(root);
    }
  }
  if (composerRoots.length === 0) return [];
  const stopButtons: Element[] = [];
  const stopRegex = /^(停止\s*Agent|停止代理|停止|中止|取消|Stop\s*Agent|Stop|Cancel\s*Agent|Cancel)$/i;
  for (const root of composerRoots) {
    for (const btn of root.querySelectorAll("button")) {
      if (!btn || btn.nodeType !== 1 || btn.hasAttribute("data-pi-native-stop-owner")) continue;
      if (btn.classList?.contains("pi-enh-cursor-stop")) { stopButtons.push(btn); continue; }
      const title = (btn.getAttribute("title") || "").trim();
      const ariaLabel = (btn.getAttribute("aria-label") || "").trim();
      const text = (btn.textContent || "").trim();
      if (stopRegex.test(title) || stopRegex.test(ariaLabel) || stopRegex.test(text)) { stopButtons.push(btn); continue; }
      if (btn.querySelector?.("svg rect")) {
        const combined = `${title} ${ariaLabel} ${text} ${btn.className || ""}`.toLowerCase();
        if (combined.includes("stop") || combined.includes("abort") || combined.includes("cancel") || combined.includes("停止") || combined.includes("中止") || combined.includes("取消")) {
          stopButtons.push(btn);
        }
      }
    }
  }
  return Array.from(new Set(stopButtons));
}

export function applyStopFeedback(sessionId: string, token: unknown, deps: Pick<SessionCacheEngineDeps, "getCurrentSessionId" | "showToast">): void {
  if (typeof document === "undefined") return;
  const currentSid = deps.getCurrentSessionId();
  if (currentSid && sessionId && sessionId !== currentSid) return;
  try { deps.showToast?.("正在停止...", null, 1500); } catch {}
  ensureStopFastResponseStyle();
  const buttons = findActiveComposerStopButtons();
  if (buttons.length === 0) return;

  const requestToken = token || sessionId || {};
  let tokenEntry = tokenFeedbackMap.get(requestToken);
  if (!tokenEntry) {
    tokenEntry = { sessionId, buttons: new Set() };
    tokenFeedbackMap.set(requestToken, tokenEntry);
  }
  if (sessionId) {
    let sessTokens = sessionActiveTokens.get(sessionId);
    if (!sessTokens) { sessTokens = new Set(); sessionActiveTokens.set(sessionId, sessTokens); }
    sessTokens.add(requestToken);
  }
  for (const btn of buttons) {
    try {
      let holders = buttonFeedbackHolders.get(btn);
      if (!holders) { holders = new Set(); buttonFeedbackHolders.set(btn, holders); }
      if (!buttonOriginalAttrs.has(btn)) {
        buttonOriginalAttrs.set(btn, { origBusy: btn.getAttribute("aria-busy"), origTitle: btn.getAttribute("title") });
        btn.setAttribute("data-pi-enh-orig-busy", btn.getAttribute("aria-busy") || "");
        btn.setAttribute("data-pi-enh-orig-title", btn.getAttribute("title") || "");
      }
      holders.add(requestToken);
      tokenEntry.buttons.add(btn);
      btn.setAttribute("aria-busy", "true");
      btn.setAttribute("title", "正在停止...");
      btn.classList.add("pi-enh-stopping-feedback");
    } catch {}
  }
}

export function clearStopFeedback(sessionId?: string, token?: unknown): void {
  if (typeof document === "undefined") return;
  if (token && tokenFeedbackMap.has(token)) {
    const entry = tokenFeedbackMap.get(token)!;
    tokenFeedbackMap.delete(token);
    if (entry.sessionId) {
      const sessTokens = sessionActiveTokens.get(entry.sessionId);
      if (sessTokens) {
        sessTokens.delete(token);
        if (sessTokens.size === 0) sessionActiveTokens.delete(entry.sessionId);
      }
    }
    for (const btn of entry.buttons) {
      try {
        const holders = buttonFeedbackHolders.get(btn);
        holders?.delete(token);
        if (!holders || holders.size === 0) restoreButtonFeedbackDom(btn);
      } catch {}
    }
    return;
  }
  if (token) return;
  if (sessionId) {
    const sessTokens = sessionActiveTokens.get(sessionId);
    if (sessTokens) for (const tok of Array.from(sessTokens)) clearStopFeedback(sessionId, tok);
    return;
  }
  for (const [tok, entry] of Array.from(tokenFeedbackMap.entries())) {
    tokenFeedbackMap.delete(tok);
    for (const btn of entry.buttons) {
      try {
        const holders = buttonFeedbackHolders.get(btn);
        holders?.delete(tok);
        if (!holders || holders.size === 0) restoreButtonFeedbackDom(btn);
      } catch {}
    }
  }
  sessionActiveTokens.clear();
  for (const btn of document.querySelectorAll(".pi-enh-stopping-feedback, [data-pi-enh-orig-busy]")) {
    restoreButtonFeedbackDom(btn);
  }
}

export function isSameOriginExactAgentPost(input: RequestInfo | URL, init?: RequestInit): { sessionId: string; urlStr: string } | null {
  const method = String(init?.method || (input as Request)?.method || "GET").toUpperCase();
  if (method !== "POST") return null;
  let urlStr = "";
  if (typeof input === "string") urlStr = input;
  else if (typeof URL !== "undefined" && input instanceof URL) urlStr = input.href;
  else if (typeof Request !== "undefined" && input instanceof Request) urlStr = input.url;
  else if (input && typeof (input as { url?: string }).url === "string") urlStr = (input as { url: string }).url;
  if (!urlStr) return null;
  try {
    const loc = typeof window !== "undefined" && window.location ? window.location : null;
    const parsed = new URL(urlStr, loc ? loc.href : "http://localhost");
    if (loc && parsed.origin !== loc.origin) return null;
    const match = parsed.pathname.match(/^\/api\/agent\/([^/?#]+)$/);
    if (!match) return null;
    const sessionId = decodeURIComponent(match[1]);
    if (["search", "export", "running", "new", "bash-output", "lease"].includes(sessionId)) return null;
    return { sessionId, urlStr };
  } catch {
    return null;
  }
}

export function peekAgentAbortTypeSync(input: RequestInfo | URL, init?: RequestInit): string | null {
  let body: unknown = init && init.body !== undefined ? init.body : undefined;
  if (body === undefined && input && typeof input === "object" && !(typeof Request !== "undefined" && input instanceof Request)) {
    body = (input as { body?: unknown }).body;
  }
  if (typeof body === "string" && (body.includes('"abort') || body.includes('"abort_bash"') || body.includes('"abort_compaction"') || body.includes('"abort_retry"'))) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed.type === "string" && AGENT_ABORT_COMMAND_TYPES.has(parsed.type)) return parsed.type;
    } catch {}
  }
  return null;
}

export async function resolveAgentAbortType(input: RequestInfo | URL, init?: RequestInit): Promise<string | null> {
  const syncType = peekAgentAbortTypeSync(input, init);
  if (syncType) return syncType;
  let rawBody: unknown = init && init.body !== undefined ? init.body : undefined;
  if (rawBody === undefined && input && typeof input === "object") {
    const req = input as Request;
    if (typeof req.clone === "function" && !req.bodyUsed) {
      try { rawBody = await req.clone().text(); } catch { return null; }
    } else if (typeof req.body === "string") {
      rawBody = req.body;
    }
  }
  if (rawBody && typeof rawBody !== "string" && typeof (rawBody as Blob).text === "function") {
    try { rawBody = await (rawBody as Blob).text(); } catch { return null; }
  } else if (rawBody && typeof rawBody === "object" && (rawBody instanceof ArrayBuffer || ArrayBuffer.isView(rawBody))) {
    try { rawBody = new TextDecoder().decode(rawBody); } catch { return null; }
  }
  if (typeof rawBody === "string") {
    try {
      const parsed = JSON.parse(rawBody);
      if (parsed && typeof parsed.type === "string" && AGENT_ABORT_COMMAND_TYPES.has(parsed.type)) return parsed.type;
    } catch {}
  }
  return null;
}

export async function dispatchDirectStopFetch(
  thisArg: unknown,
  targetInfo: { sessionId: string; urlStr: string },
  abortType: string,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  deps: SessionCacheEngineDeps,
): Promise<Response> {
  const { sessionId } = targetInfo;
  const dedupeKey = `${sessionId}:${abortType}`;
  const callerSignal = init?.signal || (typeof Request !== "undefined" && input instanceof Request ? input.signal : null);
  if (callerSignal?.aborted) throw callerSignal.reason || new DOMException("The user aborted a request.", "AbortError");
  if (abortType === "abort") {
    for (const entry of deps.getPendingStopRuntimePreparations().get(sessionId) || []) entry.cancelled = true;
  }
  const myEntry: { promise: Promise<Response>; sessionId: string; abortType: string } = {
    promise: Promise.resolve(new Response()), sessionId, abortType,
  };
  applyStopFeedback(sessionId, myEntry, deps);

  const existing = pendingStopRequests.get(dedupeKey);
  if (existing) {
    if (callerSignal) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          clearStopFeedback(sessionId, myEntry);
          callerSignal.removeEventListener("abort", onAbort);
          reject(callerSignal.reason || new DOMException("The user aborted a request.", "AbortError"));
        };
        callerSignal.addEventListener("abort", onAbort, { once: true });
        existing.promise.then(
          (res) => {
            if (settled) return;
            settled = true;
            clearStopFeedback(sessionId, myEntry);
            callerSignal.removeEventListener("abort", onAbort);
            try { resolve(res.clone()); } catch { resolve(res); }
          },
          (err) => {
            if (settled) return;
            settled = true;
            clearStopFeedback(sessionId, myEntry);
            callerSignal.removeEventListener("abort", onAbort);
            reject(err);
          },
        );
      });
    }
    try {
      const res = await existing.promise;
      try { return res.clone(); } catch { return res; }
    } finally {
      clearStopFeedback(sessionId, myEntry);
    }
  }

  const executeFetch = async () => {
    try {
      const activeFetch = deps.getBaseFetch() || deps.getOriginalWindowFetch() || (typeof window !== "undefined" ? window.fetch : fetch);
      if (!activeFetch) throw new Error("No active fetch available");
      return await Promise.resolve().then(() => activeFetch.call(thisArg, input, init));
    } finally {
      if (pendingStopRequests.get(dedupeKey) === myEntry) pendingStopRequests.delete(dedupeKey);
      clearStopFeedback(sessionId, myEntry);
    }
  };
  myEntry.promise = executeFetch();
  pendingStopRequests.set(dedupeKey, myEntry);
  try {
    const response = await myEntry.promise;
    try { return response.clone(); } catch { return response; }
  } catch (err) {
    if (pendingStopRequests.get(dedupeKey) === myEntry) pendingStopRequests.delete(dedupeKey);
    clearStopFeedback(sessionId, myEntry);
    throw err;
  }
}

// ── interceptedFetchCore split Pre & Post ─────────────────────────────
export interface InterceptedFetchPreResult {
  earlyResponse?: Response;
  response?: Response;
  requestUrl: string;
  requestMethod: string;
  sessionId: string | null;
  input: RequestInfo | URL;
  init: RequestInit | undefined;
  queueRequestBody: Promise<string | null> | null;
  parsedQueueRequestBody: Record<string, unknown> | null;
}

export async function interceptedFetchPre(
  thisArg: unknown,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  deps: SessionCacheEngineDeps,
  orderDeps: HistoryOrderEngineDeps,
): Promise<InterceptedFetchPreResult> {
  const sessionId = deps.getCurrentSessionId();
  const requestUrl = typeof input === "string" ? input : (input as Request)?.url || "";
  const requestMethod = String(init?.method || (input as Request)?.method || "GET").toUpperCase();
  let queueRequestBody: Promise<string | null> | null = null;
  let parsedQueueRequestBody: Record<string, unknown> | null = null;

  if (requestMethod === "POST" && /\/api\/agent\/[^/?#]+(?:[?#]|$)/.test(requestUrl)) {
    try {
      queueRequestBody = typeof init?.body === "string" ? Promise.resolve(init.body)
        : (typeof Request !== "undefined" && input instanceof Request ? input.clone().text().catch(() => null) : null);
    } catch {}
  }

  const stagedMode = deps.getPendingNewComposerMode();
  if (queueRequestBody && stagedMode?.sessionId && deps.isPluginEnabled("composer-modes")) {
    const owner = deps.extractSessionIdFromUrl(requestUrl);
    const payload = await queueRequestBody.then((t) => { try { return JSON.parse(t || ""); } catch { return null; } });
    if (owner === stagedMode.sessionId && payload?.type === "prompt" && !String(payload.message || "").startsWith("/composer-mode")) {
      if (!await deps.requestSwitchComposerMode(stagedMode.mode || "normal", owner!)) {
        return {
          earlyResponse: new Response(JSON.stringify({ success: false, accepted: false, code: "prompt_rejected", error: "计划/目标模式尚未确认生效，消息未发送，请重试。" }), { status: 409, headers: { "Content-Type": "application/json" } }),
          requestUrl, requestMethod, sessionId, input, init, queueRequestBody, parsedQueueRequestBody,
        };
      }
      const curPending = deps.getPendingNewComposerMode();
      if (curPending && curPending.mode === stagedMode.mode && curPending.sessionId === stagedMode.sessionId) {
        deps.setPendingNewComposerMode(null);
      }
    }
  }

  if (deps.isPluginEnabled("composer-queue-panel") && requestMethod === "POST" && queueRequestBody) {
    const isSameOrigin = /^\/api\/agent\/[^/?#]+(?:[?#]|$)/.test(requestUrl) || (() => {
      try {
        const parsed = new URL(requestUrl, window.location.href);
        return parsed.origin === window.location.origin && /^\/api\/agent\/[^/?#]+(?:[?#]|$)/.test(parsed.pathname);
      } catch { return false; }
    })();
    if (isSameOrigin) {
      try {
        const bodyStr = await queueRequestBody;
        if (typeof bodyStr === "string") {
          parsedQueueRequestBody = JSON.parse(bodyStr);
          if (parsedQueueRequestBody?.type === "clear_queue") {
            try { deps.showQueueSecurityWarningToast?.("已阻止可能丢失图片的旧版召回，队列未改动；请使用安全队列编辑"); } catch {}
            return {
              earlyResponse: new Response(JSON.stringify({ success: false, error: "已阻止可能丢失图片的旧版召回，队列未改动；请使用安全队列编辑", code: "LEGACY_CLEAR_QUEUE_BLOCKED" }), {
                status: 400, statusText: "Bad Request", headers: { "Content-Type": "application/json" },
              }),
              requestUrl, requestMethod, sessionId, input, init, queueRequestBody, parsedQueueRequestBody,
            };
          }
        }
      } catch {}
    }
  }

  if (/\/api\/models-config(?:[/?#]|$)/.test(requestUrl)) {
    if (requestMethod !== "GET") invalidateModelsFastCache();
    return {
      earlyResponse: await deps.safeNativeFetch(input, requestMethod === "GET" ? { ...init, cache: "no-store" } : init),
      requestUrl, requestMethod, sessionId, input, init, queueRequestBody, parsedQueueRequestBody,
    };
  }

  if (
    requestMethod !== "GET"
    && (/\/api\/auth\/(?:login|logout|api-key)(?:\/|$|\?)/.test(requestUrl)
      || /\/api\/models\/refresh(?:[/?#]|$)/.test(requestUrl))
  ) {
    invalidateModelsFastCache();
  }

  if (isModelsFastCacheUrl(requestUrl)) {
    if (requestMethod === "GET") {
      return { earlyResponse: await handleModelsFastCacheGet(input, init, requestUrl, deps), requestUrl, requestMethod, sessionId, input, init, queueRequestBody, parsedQueueRequestBody };
    }
    invalidateModelsFastCache();
    const resp = await deps.safeNativeFetch(input, init);
    if (resp?.ok) {
      try {
        const clone = typeof resp.clone === "function" ? resp.clone() : resp;
        const freshData = await clone.json();
        if (freshData && typeof freshData === "object") {
          const cacheKey = normalizeModelsCacheKey(requestUrl);
          const entry = { data: freshData, headers: { "Content-Type": "application/json" }, timestamp: Date.now() };
          modelsFastMemoryCache.set(cacheKey, entry);
          if (cacheKey.startsWith("/api/models/enabled")) {
            modelsFastMemoryCache.set("/api/models/enabled", entry);
            writeModelsPersistentSnapshot("/api/models/enabled", freshData);
          }
          writeModelsPersistentSnapshot(cacheKey, freshData);
        }
      } catch {}
    }
    return { earlyResponse: resp, requestUrl, requestMethod, sessionId, input, init, queueRequestBody, parsedQueueRequestBody };
  }

  if (requestMethod === "GET" && /\/api\/sessions\/search(?:[?#]|$)/.test(requestUrl)) {
    return { earlyResponse: await deps.handleEnhancedSessionSearch(input, init, requestUrl), requestUrl, requestMethod, sessionId, input, init, queueRequestBody, parsedQueueRequestBody };
  }

  const callerSignal = init?.signal || (input as Request | undefined)?.signal;
  const reloadSignal = deps.getSessionHistoryReloadSignals().get(deps.extractSessionIdFromUrl(requestUrl) || "");
  let nextInit = init;
  if (requestMethod === "GET" && reloadSignal && callerSignal && /\/api\/sessions\/[^/?#]+(?:\/(?:context|state))?(?:[?#]|$)/.test(requestUrl)) {
    nextInit = { ...init, cache: "no-store", signal: AbortSignal.any([callerSignal, reloadSignal]) };
  } else if (requestMethod === "GET" && reloadSignal && /\/api\/sessions\/[^/?#]+\/state(?:[?#]|$)/.test(requestUrl)) {
    nextInit = { ...init, cache: "no-store", signal: reloadSignal };
  }

  const isSessionsListGet = requestMethod === "GET" && /\/api\/sessions(?:\?.*)?$/.test(requestUrl) && !requestUrl.includes("/search") && !requestUrl.includes("/context") && !deps.extractSessionIdFromUrl(requestUrl);
  const isHistoryGet = requestMethod === "GET" && /\/api\/sessions\/[^/?#]+(?:\/context)?(?:[?#]|$)/.test(requestUrl);
  const targetSessionId = isHistoryGet ? deps.extractSessionIdFromUrl(requestUrl) : null;
  const authoritative = Boolean(deps.isPluginEnabled("session-history-integrity") && isHistoryGet && targetSessionId);
  const fetchInitial = () => authoritative
    ? fetchAuthoritativeHistory(thisArg, input, nextInit, requestUrl, orderDeps)
    : deps.cachedSessionFetch.call(thisArg, input, nextInit);

  let response: Response | undefined;
  try {
    if (deps.isPluginEnabled("session-history-order-guard") && shouldProtectSessionHistoryOrder(requestUrl, targetSessionId, orderDeps)) {
      response = await wrapSessionHistoryOrderGuard(input, nextInit, requestUrl, targetSessionId!, fetchInitial, orderDeps);
    } else {
      response = await fetchInitial();
    }
  } catch (historyErr) {
    if (isSessionsListGet && isTransientFetchError(historyErr, nextInit, input, deps.isRequestAborted)) {
      const activeFetch = deps.getBaseFetch() || deps.getOriginalWindowFetch();
      if (activeFetch) {
        try {
          await new Promise((r) => setTimeout(r, 200));
          response = await activeFetch(input, { ...nextInit, cache: "no-store" });
        } catch {}
      }
      const known = deps.getKnownSessionsMap();
      if (!response && known.size > 0) {
        const lastPayload = deps.getLastKnownSessionListPayload();
        return {
          earlyResponse: deps.createCachedResponse({
            sessions: Array.from(known.values()).filter((s) => typeof s?.id === "string" && !deps.isSessionDeleted(s.id)),
            sessionListVersion: lastPayload.sessionListVersion || 0,
            runningSessionIds: Array.isArray(lastPayload.runningSessionIds) ? lastPayload.runningSessionIds : [],
            completionNotificationSuppressedSessionIds: Array.isArray(lastPayload.completionNotificationSuppressedSessionIds) ? lastPayload.completionNotificationSuppressedSessionIds : [],
          }, {}, "FALLBACK_SESSIONS_LIST"),
          requestUrl, requestMethod, sessionId, input, init: nextInit, queueRequestBody, parsedQueueRequestBody,
        };
      }
    }

    if (isHistoryGet && targetSessionId) {
      const errObj = historyErr as Error & { isOrderGuardError?: boolean; fallbackResponse?: Response };
      const isOrderGuardErr = Boolean(errObj?.isOrderGuardError || String(errObj?.message || "").includes("[session-history-order-guard]"));
      const isReloadAbortOnly = Boolean(reloadSignal?.aborted && !callerSignal?.aborted && deps.isRequestAborted(historyErr, nextInit, input));
      if (isOrderGuardErr || isTransientFetchError(historyErr, nextInit, input, deps.isRequestAborted) || isReloadAbortOnly) {
        let fallbackResp: Response | null = null;
        try { fallbackResp = await buildFallbackSessionHistoryResponse(targetSessionId, requestUrl, orderDeps); } catch {}
        fallbackResp = fallbackResp || errObj?.fallbackResponse || null;
        if (fallbackResp) {
          try { deps.scheduleTerminalSyncCheck(targetSessionId, { reason: isOrderGuardErr ? "order_guard_fallback" : "network_fallback", force: true }); } catch {}
          response = fallbackResp;
        } else if (isOrderGuardErr) {
          const isSyncReq = /[?&]sync=1(?:&|$)/.test(String(requestUrl || ""));
          const emptyPayload = isSyncReq
            ? { protocol: 1, mode: "reset", revision: null, data: { sessionId: targetSessionId, snapshotRevision: null, context: { messages: [], entryIds: [], oldestEntryId: null, hasMore: false } } }
            : { sessionId: targetSessionId, snapshotRevision: null, context: { messages: [], entryIds: [], oldestEntryId: null, hasMore: false } };
          response = deps.createCachedResponse(emptyPayload, {}, "FALLBACK_ORDER_GUARD_CIRCUIT_BREAKER");
        }
      }
    }
    if (!response) throw historyErr;
  }

  if (response?.ok && isHistoryGet && targetSessionId && !requestUrl.includes("/context") && /[?&]sync=1(?:&|$)/.test(requestUrl) && deps.isPluginEnabled("session-memory-cache")) {
    try {
      const cloned = typeof response.clone === "function" ? response.clone() : null;
      cloned?.json().then((rawPayload: Record<string, unknown>) => {
        try {
          let fullData: Record<string, unknown> | null = null;
          if (rawPayload?.protocol === 1) {
            const d = rawPayload.data as Record<string, unknown> | undefined;
            const c = d?.context as Record<string, unknown> | undefined;
            if (rawPayload.mode === "reset" && c?.messages) {
              fullData = { ...d, snapshotRevision: rawPayload.revision || d?.snapshotRevision || null };
            } else {
              const g = globalThis as Record<string, unknown>;
              const w = getWinRecord();
              const wireMap = (g.__piSessionWireBaselines instanceof Map ? g.__piSessionWireBaselines : null) || (w.__piSessionWireBaselines instanceof Map ? w.__piSessionWireBaselines : null);
              const wireBase = wireMap?.get(targetSessionId) as { data?: { context?: { messages?: unknown[] } } } | undefined;
              if (wireBase?.data?.context?.messages) fullData = wireBase.data as Record<string, unknown>;
              else if (rawPayload.mode === "delta" && Array.isArray(c?.entryIds)) {
                const extracted = extractOrderGuardMessagesAndEntryIds(rawPayload, targetSessionId, deps.getSessionMemoryCache as unknown as () => Map<string, Record<string, unknown>>);
                if (extracted.messages.length === (c!.entryIds as unknown[]).length) {
                  fullData = { ...d, snapshotRevision: rawPayload.revision || null, context: { ...c, messages: extracted.messages, entryIds: extracted.entryIds } };
                }
              }
            }
          } else if ((rawPayload?.context as Record<string, unknown> | undefined)?.messages) {
            fullData = rawPayload;
          }
          if (fullData && isSnapshotComplete(fullData)) {
            const memEntry = getOrCreateSessionEntry(targetSessionId, deps);
            const now = Date.now();
            const stamped = withSessionCacheTimestamp(fullData, now);
            commitSessionDetailSnapshot(targetSessionId, memEntry, `/api/sessions/${encodeURIComponent(targetSessionId)}?deferThinking=1&deferMedia=1&tail=1000`, stamped, now, deps);
            deps.recordSessionModelMetadataFromPayload?.(targetSessionId, stamped);
          }
        } catch {}
      }).catch(() => {});
    } catch {}
  }

  if (response?.ok && requestMethod === "POST" && /\/api\/agent\/new(?:[?#]|$)/.test(requestUrl) && deps.getPendingNewComposerMode()) {
    const created = await response.clone().json().catch(() => null);
    const cur = deps.getPendingNewComposerMode();
    if (created?.sessionId && cur && (cur.project === deps.getCurrentProjectStatusKey?.() || cur.project == null)) {
      deps.setPendingNewComposerMode({ ...cur, sessionId: created.sessionId });
    }
  }

  return { response, requestUrl, requestMethod, sessionId, input, init: nextInit, queueRequestBody, parsedQueueRequestBody };
}

export async function applyHistoryCompatibility(
  response: Response,
  _input: RequestInfo | URL,
  init: RequestInit | undefined,
  method: string,
  url: string,
  sessionId: string | null,
  deps: Pick<SessionCacheEngineDeps, "getCurrentSessionId" | "extractSessionIdFromUrl" | "deduplicateHistoryPage" | "armHistoryScrollRestore">,
  input?: RequestInfo | URL,
): Promise<Response> {
  let nativeHistoryOwner = false;
  try { nativeHistoryOwner = new Headers(init?.headers || (input as Request)?.headers).get("X-Pi-Native-History") === "1"; } catch {}
  if (!nativeHistoryOwner && response?.ok && method === "GET" && sessionId && sessionId === deps.getCurrentSessionId() &&
      deps.extractSessionIdFromUrl(url) === sessionId && /\/context\?/.test(url) &&
      /[?&]before=/.test(url) && !/[?&]metricsOnly=/.test(url)) {
    const next = await deps.deduplicateHistoryPage?.(url, response);
    if (next) response = next;
    deps.armHistoryScrollRestore?.();
  }
  return response;
}

export async function interceptedFetchPost(
  response: Response,
  pre: InterceptedFetchPreResult,
  deps: SessionCacheEngineDeps,
): Promise<Response> {
  const { input, init, requestUrl, requestMethod, sessionId, queueRequestBody, parsedQueueRequestBody } = pre;
  if (response?.ok && requestMethod === "GET" && /\/api\/sessions(?:\?.*)?$/.test(requestUrl) && !requestUrl.includes("/search") && !requestUrl.includes("/context")) {
    try {
      const rawJson = await response.clone().json();
      const lastPayload = deps.getLastKnownSessionListPayload();
      if (typeof rawJson?.sessionListVersion === "number") lastPayload.sessionListVersion = rawJson.sessionListVersion;
      if (Array.isArray(rawJson?.runningSessionIds)) lastPayload.runningSessionIds = rawJson.runningSessionIds;
      if (Array.isArray(rawJson?.completionNotificationSuppressedSessionIds)) {
        lastPayload.completionNotificationSuppressedSessionIds = rawJson.completionNotificationSuppressedSessionIds;
      }
      if (Array.isArray(rawJson?.sessions)) {
        const knownMap = deps.getKnownSessionsMap();
        const titles = deps.getKnownSessionTitles();
        let hasDeleted = false;
        const cleanSessions: unknown[] = [];
        for (const s of rawJson.sessions) {
          if (s?.id && deps.isSessionDeleted(s.id)) { hasDeleted = true; continue; }
          if (s?.id) {
            cleanSessions.push(s);
            const prev = knownMap.get(s.id);
            knownMap.set(s.id, s);
            titles.set(s.id, deps.computeSessionTitle(s));
            if (prev && ((s.modified && prev.modified !== s.modified) || (typeof s.messageCount === "number" && prev.messageCount !== s.messageCount))) {
              const entry = deps.getSessionMemoryCache().get(s.id);
              if (entry) { entry.needsFreshSync = true; entry._lastRevalidatedAt = 0; entry._skipNextRevalidationUntil = 0; }
              const activeSid = deps.getActiveSessionId() || deps.getCurrentSessionId();
              if (activeSid === s.id && !deps.isChatSessionRunning?.(s.id)) {
                deps.scheduleTerminalSyncCheck(s.id, { reason: "catalog_modified", force: true });
              }
            }
          }
        }
        if (hasDeleted) {
          const filteredResp = deps.createCachedResponse({ ...rawJson, sessions: cleanSessions }, response.headers, "FILTERED_DELETED");
          cancelUnusedResponse(response);
          response = filteredResp;
        }
      }
    } catch {}
  }

  const url = requestUrl;
  const method = requestMethod;
  if (method === "POST" && /\/api\/agent\/[^/?#]+(?:[?#]|$)/.test(url)) {
    const agentMatch = url.match(/\/api\/agent\/([^/?#]+)(?:[?#]|$)/);
    const targetSessionId = agentMatch ? decodeURIComponent(agentMatch[1]) : null;
    if (targetSessionId && !["search", "export", "running", "new", "bash-output", "lease"].includes(targetSessionId)) {
      try {
        const rawBody = typeof init?.body === "string" ? init.body : (typeof (input as unknown as { body?: string })?.body === "string" ? (input as unknown as { body: string }).body : null);
        if (rawBody) {
          const bodyObj = JSON.parse(rawBody);
          if (bodyObj && typeof bodyObj === "object") {
            const msgType = String(bodyObj.type || "");
            const isRealPrompt = msgType === "prompt" || msgType === "steer" || msgType === "follow_up" ||
              (typeof bodyObj.message === "string" && bodyObj.message.trim().length > 0 &&
               !["abort", "stop", "clear_queue", "set_model", "set_thinking", "acknowledge_recalled_prompts", "extension_ui_response"].includes(msgType));
            if (isRealPrompt) deps.handleSessionWakeupIfArchived?.(targetSessionId);
          }
        }
      } catch {}
    }
  }

  if (response?.ok && method === "POST" && /\/api\/agent\/[^/?#]+(?:[?#]|$)/.test(url) && deps.isPluginEnabled("project-status-indicator")) {
    try {
      const command = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      if (command?.type === "extension_ui_response") {
        const result = await response.clone().json();
        if (result.success === true && !result.error) deps.requestProjectStatusRefresh?.(true);
      }
    } catch {}
  }

  if (response?.ok && method === "POST" && /\/api\/agent\/[^/?#]+(?:[?#]|$)/.test(url)) {
    try {
      const ownerSessionId = deps.extractSessionIdFromUrl(url);
      const reqBodyStr = queueRequestBody ? await queueRequestBody : null;
      let reqBody = parsedQueueRequestBody;
      try { if (!reqBody && reqBodyStr) reqBody = JSON.parse(reqBodyStr); } catch {}
      if (ownerSessionId && reqBody) {
        const type = String(reqBody.type || "");
        if (type === "navigate_tree" || type === "fork") handleSessionHistoryOrderAction(ownerSessionId, type, deps);
        const behavior = String(reqBody.streamingBehavior || "");
        const isSteer = type === "steer" || (type === "prompt" && /steer/i.test(behavior));
        const isFollowUp = type === "follow_up" || type === "followup" || (type === "prompt" && /follow-?up/i.test(behavior));
        if (isSteer || isFollowUp) {
          const cloneResult = await response.clone().json();
          if (cloneResult?.success === true && !cloneResult.error) {
            const kind = isSteer ? "steer" : "follow-up";
            const rawMsg = typeof reqBody.message === "string" ? reqBody.message : ((reqBody.message as Record<string, unknown>)?.content || "");
            const rawImgs = Array.isArray(reqBody.images) ? reqBody.images : [];
            deps.recordCapturedSubmissionAttachment?.(ownerSessionId, kind, rawMsg, rawImgs);
          }
        }
      }
    } catch {}
  }

  return applyHistoryCompatibility(response, input, init, method, url, sessionId, deps, input);
}

export async function isAgentGetToolsRequest(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  method: string,
  urlStr: string,
  targetSessionId: string | null | undefined,
): Promise<boolean> {
  if (method !== "POST" || !targetSessionId) return false;
  const agentMatch = urlStr.match(/\/api\/agent\/([^/?#]+)(?:\/)?(?:[?#]|$)/);
  if (!agentMatch || decodeURIComponent(agentMatch[1]) !== targetSessionId) return false;
  let rawBody: unknown = init && init.body !== undefined ? init.body : undefined;
  if (rawBody === undefined && input && typeof input === "object") {
    const req = input as Request;
    if (typeof req.clone === "function" && !req.bodyUsed) {
      try { rawBody = await req.clone().text(); } catch { return false; }
    } else if (typeof req.body === "string") rawBody = req.body;
  }
  if (rawBody && typeof rawBody !== "string" && typeof (rawBody as Blob).text === "function") {
    try { rawBody = await (rawBody as Blob).text(); } catch { return false; }
  } else if (rawBody && typeof rawBody === "object" && (rawBody instanceof ArrayBuffer || ArrayBuffer.isView(rawBody))) {
    try { rawBody = new TextDecoder().decode(rawBody); } catch { return false; }
  }
  const READ_ONLY = new Set(["get_tools", "get_state", "get_commands", "get_argument_completions", "get_available_models", "get_queued_message", "get_queue_actions"]);
  if (typeof rawBody === "string") {
    try { return READ_ONLY.has(String(JSON.parse(rawBody)?.type || "")); } catch { return false; }
  }
  if (rawBody && typeof rawBody === "object" && !(typeof Blob !== "undefined" && rawBody instanceof Blob) && !(rawBody instanceof ArrayBuffer)) {
    return READ_ONLY.has(String((rawBody as { type?: unknown }).type || ""));
  }
  return false;
}

// ── Reload, Stream Event, EventSource wrapper & Action Control ───────
export function reloadSpecificSession(sessionId: string, notify = true, deps: SessionCacheEngineDeps): boolean {
  if (!sessionId) return false;
  const entry = getOrCreateSessionEntry(sessionId, deps);
  if (notify && entry) {
    entry.forceBypassCache = true;
    entry.needsFreshSync = true;
    entry._revalidationEpoch = (entry._revalidationEpoch || 0) + 1;
    entry._revalidating = false;
    entry._revalidationQueued = false;
    entry._lastRevalidatedAt = 0;
    entry._skipNextRevalidationUntil = 0;
    entry.detailRequests.clear();
    entry.lastAccessed = 0;
    if (entry.completedAt) entry.completedAt = 0;
    void invalidateSessionCache(sessionId, deps);
    void invalidatePersistentSession(sessionId, deps);
  }
  if (notify) deps.showToast?.("正在从磁盘重新加载最新记录...", deps.sessionArchiveIcon);
  const win = getWinRecord();
  if (typeof win.__PI_WEB_RELOAD_SESSION__ === "function") {
    try { return Boolean((win.__PI_WEB_RELOAD_SESSION__ as (s: string, n: boolean, f: boolean) => boolean)(sessionId, Boolean(notify), true)); } catch {}
  }
  if (typeof document !== "undefined") {
    const currentItem = document.querySelector(`[data-pi-enh-session-id="${sessionId}"], [data-session-id="${sessionId}"], a[href*="session=${sessionId}"]`);
    if (currentItem) currentItem.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    else window.dispatchEvent(new CustomEvent("pi-enh:session-reload", { detail: { sessionId } }));
  }
  return true;
}

export function handleSessionStreamEvent(sId: string, data: Record<string, unknown>, deps: SessionCacheEngineDeps): void {
  if (!sId || !data) return;
  handleSessionHistoryOrderStreamEvent(sId, data, deps);
  deps.handleModelSpeedStreamEvent?.(sId, data);
  const type = data.type;
  if (type === "agent_start") {
    deps.clearTerminalReconcileTimers(sId);
    const runningEntry = getOrCreateSessionEntry(sId, deps);
    runningEntry.hasPendingAgentEnd = false;
    runningEntry.isSettled = false;
    runningEntry.settledAt = null;
    runningEntry.state = null;
    runningEntry.runGeneration = (runningEntry.runGeneration || 0) + 1;
    markSessionRunning(sId, true, { explicit: true, start: true }, deps);
    deps.recordSessionTurnBaseline?.(sId);
    deps.handleSessionWakeupIfArchived?.(sId);
    schedulePrioritySessionPreloads(deps);
  } else if (type === "message_end") {
    deps.recordSessionTurnMessageEnd?.(sId, data);
  } else if (type === "connected") {
    if (data.isStreaming === false) {
      const previousEntry = deps.getSessionMemoryCache().get(sId);
      const requiresSync = Boolean(previousEntry?.isRunning || previousEntry?.needsFreshSync || previousEntry?.hasPendingAgentEnd);
      markSessionRunning(sId, false, {}, deps);
      if (!requiresSync) return;
      const entry = getOrCreateSessionEntry(sId, deps);
      entry.isRunning = false;
      entry.hasPendingAgentEnd = true;
      entry.completedAt = Date.now();
      entry.needsFreshSync = true;
      entry._lastRevalidatedAt = 0;
      entry._skipNextRevalidationUntil = 0;
      void invalidateSessionCache(sId, deps);
      deps.broadcastSessionUpdate?.(sId, new Date().toISOString(), "event");
      if (sId === deps.getCurrentSessionId() || sId === deps.getActiveSessionId()) {
        deps.scheduleTerminalSessionReconcile?.(sId, { reason: "connected" });
      }
    } else {
      markSessionRunning(sId, true, { explicit: true }, deps);
    }
  } else if (type === "agent_end") {
    const entry = getOrCreateSessionEntry(sId, deps);
    entry.hasPendingAgentEnd = true;
    entry.needsFreshSync = true;
    (entry as unknown as Record<string, unknown>).lastAgentEndTime = Date.now();
    deps.recordSessionTurnBaseline?.(sId);
    if (sId === deps.getCurrentSessionId() || sId === deps.getActiveSessionId()) {
      deps.scheduleTerminalSessionReconcile?.(sId, { reason: "agent_end" });
    }
  } else if (type === "agent_settled" || type === "prompt_done") {
    deps.verifySessionStreamSettled?.(sId, String(type));
  } else if (type === "tool_execution_end" && data.toolName === "ask_user" && data.toolCallId) {
    getOrCreateSessionEntry(sId, deps).hasPendingAttention = false;
    deps.resolveAskUserToolResult?.(sId, String(data.toolCallId));
  } else if (type === "extension_ui_request") {
    const entry = getOrCreateSessionEntry(sId, deps);
    if (["select", "confirm", "input", "editor", "custom"].includes(String(data.method || ""))) {
      entry.hasPendingAttention = data.closed !== true;
      if (data.closed !== true) schedulePrioritySessionPreloads(deps);
    }
  } else if (type === "extension_ui_response" || type === "extension_ui_closed") {
    getOrCreateSessionEntry(sId, deps).hasPendingAttention = false;
  }
  const isInteractiveExtensionUiRequest =
    type === "extension_ui_request" &&
    (["select", "confirm", "input", "editor", "custom"].includes(String(data.method || "")) || data.closed === true);
  if (["agent_start", "agent_settled", "prompt_done", "extension_ui_response", "extension_ui_closed"].includes(String(type || "")) ||
      isInteractiveExtensionUiRequest ||
      (type === "tool_execution_end" && data.toolName === "ask_user")) {
    deps.requestProjectStatusRefresh?.(type === "extension_ui_request" && data.closed === true);
    schedulePrioritySessionPreloads(deps);
  }
}

export function isSessionActionControlTarget(target: Element | null): boolean {
  if (!target || typeof target.closest !== "function") return false;
  if (target.closest(
    ".pi-enh-session-overflow, .pi-enh-session-pinned-indicator, .pi-enh-native-session-actions, " +
    ".pi-enh-session-menu, .pi-enh-menu, .pi-enh-menu-item, [data-session-action], [data-action], " +
    ".pi-enh-session-batch-checkbox, .pi-enh-session-tag-chip, .pi-enh-session-tags-row, " +
    "[data-tag-action], .pi-enh-search-restore-btn, .pi-enh-settings-modal, input, textarea, select",
  )) {
    return true;
  }
  const row = target.closest(".pi-enh-session-row-host");
  if (row) {
    const btn = target.closest("button, [role='button']");
    if (btn && row.contains(btn)) return true;
  }
  return false;
}

let isSearchWarming = false;
export async function prewarmSessionSearchIndex(
  deps: Pick<SessionCacheEngineDeps, "getOriginalWindowFetch" | "getBaseFetch" | "getKnownSessionsMap"> & {
    getKnownSessionTitles: () => Map<string, string>;
    computeSessionTitle: (s: Record<string, unknown>) => string;
  },
): Promise<void> {
  const knownSessionsMap = deps.getKnownSessionsMap();
  if (knownSessionsMap.size > 0 || isSearchWarming) return;
  isSearchWarming = true;
  try {
    const realFetch = deps.getOriginalWindowFetch() || deps.getBaseFetch() || (typeof fetch === "function" ? fetch : null);
    if (!realFetch) return;
    const warmResp = await realFetch("/api/sessions", { cache: "no-store" });
    if (warmResp?.ok) {
      const warmData = await warmResp.json() as { sessions?: Array<Record<string, unknown> & { id?: string }> };
      const titles = deps.getKnownSessionTitles();
      if (Array.isArray(warmData?.sessions)) {
        for (const s of warmData.sessions) {
          if (s?.id) {
            knownSessionsMap.set(s.id, s);
            titles.set(s.id, deps.computeSessionTitle(s));
          }
        }
      }
    }
  } catch {
  } finally {
    isSearchWarming = false;
  }
}


export function isPrimaryHistoryRequestImpl(url: any): boolean {
  if (!url) return false;
  const urlStr = typeof url === "string" ? url : url?.url || "";
  if (/[?&]metricsOnly=/.test(urlStr)) return false;
  if (/[?&]sync=1(?:&|$)/.test(urlStr) || /[?&]tree=summary(?:&|$)/.test(urlStr)) return true;
  const tailMatch = urlStr.match(/[?&]tail=(\d+)/);
  if (tailMatch && parseInt(tailMatch[1], 10) < 50 && !urlStr.includes("before=")) return false;
  return true;
}

export function isRequestAbortedImpl(error: any, init: any, input: any): boolean {
  if (error?.name === "AbortError" || error?.name === "CanceledError") return true;
  if (init?.signal?.aborted || input?.signal?.aborted) return true;
  const msg = String(error?.message || "").toLowerCase();
  return msg.includes("aborted") || msg.includes("canceled") || msg.includes("cancelled");
}

export function readSessionRunningStateImpl(payload: any): boolean | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.error) return null;
  const unwrapped = payload.data && typeof payload.data === "object" && !Array.isArray(payload.data) ? payload.data : payload;
  if (unwrapped.error) return null;
  const stateObj = unwrapped.state;
  if (stateObj && typeof stateObj === "object" && !Array.isArray(stateObj)) {
    const b1 = typeof stateObj.isStreaming === "boolean", b2 = typeof stateObj.isPromptRunning === "boolean", b3 = typeof stateObj.isBashRunning === "boolean", b4 = typeof stateObj.isCompacting === "boolean";
    if (b1 || b2 || b3 || b4) return Boolean((b1 && stateObj.isStreaming) || (b2 && stateObj.isPromptRunning) || (b3 && stateObj.isBashRunning) || (b4 && stateObj.isCompacting));
  }
  const t1 = typeof unwrapped.isStreaming === "boolean", t2 = typeof unwrapped.isPromptRunning === "boolean", t3 = typeof unwrapped.isBashRunning === "boolean", t4 = typeof unwrapped.isCompacting === "boolean";
  if (t1 || t2 || t3 || t4) return Boolean((t1 && unwrapped.isStreaming) || (t2 && unwrapped.isPromptRunning) || (t3 && unwrapped.isBashRunning) || (t4 && unwrapped.isCompacting));
  if (typeof unwrapped.running === "boolean") return unwrapped.running === false ? false : null;
  return null;
}

export async function prepareStopRuntimeForPromptImpl(target: any, input: any, init: any, deps: {
  baseFetch?: any;
  originalWindowFetch?: any;
  pendingStopRuntimePreparations: Map<string, Set<any>>;
  win?: any;
}): Promise<void> {
  if (target?.sessionId?.startsWith?.("codex:")) return;
  const entry = { cancelled: false };
  let entries = deps.pendingStopRuntimePreparations.get(target.sessionId);
  if (!entries) deps.pendingStopRuntimePreparations.set(target.sessionId, (entries = new Set()));
  entries.add(entry);
  const signal = init?.signal || input?.signal;
  const checkCancelled = () => {
    if (entry.cancelled || signal?.aborted) {
      const err = new DOMException("消息已在启动前停止", "AbortError");
      Object.defineProperty(err, "preDispatchStop", { value: true, configurable: true });
      throw err;
    }
  };
  try {
    checkCancelled();
    const activeFetch = deps.baseFetch || deps.originalWindowFetch;
    if (!activeFetch) return;
    const headers = new Headers(init?.headers || input?.headers);
    headers.set("Content-Type", "application/json");
    const call = (type: string) =>
      activeFetch.call(deps.win, target.urlStr, {
        method: "POST",
        headers,
        credentials: init?.credentials || input?.credentials || "same-origin",
        signal,
        body: JSON.stringify({ type }),
      });
    const response = await call("get_state");
    checkCancelled();
    if (!response.ok) return;
    const result = await response.json();
    const state = result?.data || result;
    checkCancelled();
    if (state?.isStreaming || state?.isPromptRunning || state?.isBashRunning || state?.isCompacting) return;
    if (state?.model?.provider === "codex" || state?.executionEngine === "codex") return;
    if (state?.stopRuntimeVersion === "1.0.0" && ["1.0.0", "not-applicable"].includes(state?.subagentCancellationVersion)) return;
    const reload = await call("reload");
    checkCancelled();
    if (!reload.ok) {
      const err = new Error("停止保护更新失败，消息未启动");
      Object.defineProperty(err, "preDispatchRejected", { value: true, configurable: true });
      throw err;
    }
  } finally {
    entries.delete(entry);
    if (!entries.size) deps.pendingStopRuntimePreparations.delete(target.sessionId);
  }
}

export interface NativeSessionCacheEngineApi {
  isPrimaryHistoryRequest: typeof isPrimaryHistoryRequestImpl;
  isRequestAborted: typeof isRequestAbortedImpl;
  readSessionRunningState: typeof readSessionRunningStateImpl;
  prepareStopRuntimeForPrompt: typeof prepareStopRuntimeForPromptImpl;
  getPersistentCacheKey: typeof getPersistentCacheKey;
  isPersistableSessionUrl: typeof isPersistableSessionUrl;
  getSessionRequestPath: typeof getSessionRequestPath;
  getUrlTailParam: typeof getUrlTailParam;
  isSimpleCoalesceableGet: typeof isSimpleCoalesceableGet;
  isWarmSessionSnapshotUrl: typeof isWarmSessionSnapshotUrl;
  isSnapshotComplete: typeof isSnapshotComplete;
  isSessionCacheStale: typeof isSessionCacheStale;
  withSessionCacheTimestamp: typeof withSessionCacheTimestamp;
  findCompatibleSessionDetail: typeof findCompatibleSessionDetail;
  enforcePersistentSessionLRU: typeof enforcePersistentSessionLRU;
  hasTransientBlobImage: typeof hasTransientBlobImage;
  persistSessionDetail: typeof persistSessionDetail;
  readPersistentSessionDetail: typeof readPersistentSessionDetail;
  invalidatePersistentSession: typeof invalidatePersistentSession;
  clearSessionCaches: typeof clearSessionCaches;
  scheduleSessionRevalidation: typeof scheduleSessionRevalidation;
  cancelActiveRevalidationHandles: typeof cancelActiveRevalidationHandles;
  resolveNativeCachePriority: typeof resolveNativeCachePriority;
  commitSessionDetailSnapshot: typeof commitSessionDetailSnapshot;
  getOrCreateSessionEntry: typeof getOrCreateSessionEntry;
  isSessionProtectedFromEviction: typeof isSessionProtectedFromEviction;
  isSessionAttentionPending: typeof isSessionAttentionPending;
  enforceSessionCacheLRU: typeof enforceSessionCacheLRU;
  preloadCompletedSession: typeof preloadCompletedSession;
  isSessionActuallyRunning: typeof isSessionActuallyRunning;
  isSessionRecentlyCompleted: typeof isSessionRecentlyCompleted;
  getSessionPreloadPriority: typeof getSessionPreloadPriority;
  schedulePrioritySessionPreloads: typeof schedulePrioritySessionPreloads;
  collectAndPumpPriorityPreloadQueue: typeof collectAndPumpPriorityPreloadQueue;
  markSessionSettled: typeof markSessionSettled;
  markSessionRunning: typeof markSessionRunning;
  invalidateSessionCache: typeof invalidateSessionCache;
  createCachedResponse: typeof createCachedResponse;
  normalizeModelsCacheKey: typeof normalizeModelsCacheKey;
  isModelsFastCacheUrl: typeof isModelsFastCacheUrl;
  invalidateModelsFastCache: typeof invalidateModelsFastCache;
  handleModelsFastCacheGet: typeof handleModelsFastCacheGet;
  preloadModelsFastCache: typeof preloadModelsFastCache;
  ensureStopFastResponseStyle: typeof ensureStopFastResponseStyle;
  removeStopFastResponseStyle: typeof removeStopFastResponseStyle;
  applyStopFeedback: typeof applyStopFeedback;
  clearStopFeedback: typeof clearStopFeedback;
  isSameOriginExactAgentPost: typeof isSameOriginExactAgentPost;
  peekAgentAbortTypeSync: typeof peekAgentAbortTypeSync;
  resolveAgentAbortType: typeof resolveAgentAbortType;
  dispatchDirectStopFetch: typeof dispatchDirectStopFetch;
  interceptedFetchPre: typeof interceptedFetchPre;
  interceptedFetchPost: typeof interceptedFetchPost;
  applyHistoryCompatibility: typeof applyHistoryCompatibility;
  isAgentGetToolsRequest: typeof isAgentGetToolsRequest;
  reloadSpecificSession: typeof reloadSpecificSession;
  handleSessionStreamEvent: typeof handleSessionStreamEvent;
  isSessionActionControlTarget: typeof isSessionActionControlTarget;
  prewarmSessionSearchIndex: typeof prewarmSessionSearchIndex;
}

export function createNativeSessionCacheEngine(): NativeSessionCacheEngineApi {
  return {
    isPrimaryHistoryRequest: isPrimaryHistoryRequestImpl,
    isRequestAborted: isRequestAbortedImpl,
    readSessionRunningState: readSessionRunningStateImpl,
    prepareStopRuntimeForPrompt: prepareStopRuntimeForPromptImpl,
    getPersistentCacheKey,
    isPersistableSessionUrl,
    getSessionRequestPath,
    getUrlTailParam,
    isSimpleCoalesceableGet,
    isWarmSessionSnapshotUrl,
    isSnapshotComplete,
    isSessionCacheStale,
    withSessionCacheTimestamp,
    findCompatibleSessionDetail,
    enforcePersistentSessionLRU,
    hasTransientBlobImage,
    persistSessionDetail,
    readPersistentSessionDetail,
    invalidatePersistentSession,
    clearSessionCaches,
    scheduleSessionRevalidation,
    cancelActiveRevalidationHandles,
    resolveNativeCachePriority,
    commitSessionDetailSnapshot,
    getOrCreateSessionEntry,
    isSessionProtectedFromEviction,
    isSessionAttentionPending,
    enforceSessionCacheLRU,
    preloadCompletedSession,
    isSessionActuallyRunning,
    isSessionRecentlyCompleted,
    getSessionPreloadPriority,
    schedulePrioritySessionPreloads,
    collectAndPumpPriorityPreloadQueue,
    markSessionSettled,
    markSessionRunning,
    invalidateSessionCache,
    createCachedResponse,
    normalizeModelsCacheKey,
    isModelsFastCacheUrl,
    invalidateModelsFastCache,
    handleModelsFastCacheGet,
    preloadModelsFastCache,
    ensureStopFastResponseStyle,
    removeStopFastResponseStyle,
    applyStopFeedback,
    clearStopFeedback,
    isSameOriginExactAgentPost,
    peekAgentAbortTypeSync,
    resolveAgentAbortType,
    dispatchDirectStopFetch,
    interceptedFetchPre,
    interceptedFetchPost,
    applyHistoryCompatibility,
    isAgentGetToolsRequest,
    reloadSpecificSession,
    handleSessionStreamEvent,
    isSessionActionControlTarget,
    prewarmSessionSearchIndex,
  };
}

export function installNativeSessionCacheEngine(): NativeSessionCacheEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as { __PI_ENH_SESSION_CACHE_ENGINE__?: NativeSessionCacheEngineApi };
  if (win.__PI_ENH_SESSION_CACHE_ENGINE__) return win.__PI_ENH_SESSION_CACHE_ENGINE__;
  const api = createNativeSessionCacheEngine();
  win.__PI_ENH_SESSION_CACHE_ENGINE__ = api;
  window.dispatchEvent(new Event("pi-enh-session-cache-ready"));
  return api;
}
