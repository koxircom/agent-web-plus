import { clearSessionViewCache, deleteSessionViewSnapshot } from "./session-view-cache.ts";

export const MODELS_FAST_CACHE_STORAGE_PREFIX = "pi-enh-models-fast-cache-v1:";
export const LEGACY_SESSION_CACHE_NAME = "pi-enh-session-cache-v2";
export const LEGACY_SESSION_MANIFEST_KEY = "pi-enh-session-cache-manifest-v2";
export const MODELS_FAST_CACHE_STALE_MS = 4000;

interface ModelsCacheEntry<T = unknown> {
  data: T;
  timestamp: number;
}

interface NativeApiCacheStore {
  modelsMemoryCache: Map<string, ModelsCacheEntry>;
  inFlightModelsFetches: Map<string, Promise<unknown>>;
}

declare global {
  var __piNativeApiCacheStore: NativeApiCacheStore | undefined;
}

function getStore(): NativeApiCacheStore {
  if (!globalThis.__piNativeApiCacheStore) {
    globalThis.__piNativeApiCacheStore = {
      modelsMemoryCache: new Map(),
      inFlightModelsFetches: new Map(),
    };
  }
  return globalThis.__piNativeApiCacheStore;
}

const { modelsMemoryCache, inFlightModelsFetches } = getStore();

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== "undefined") {
      return localStorage;
    }
  } catch {
    // Ignore storage access errors.
  }
  return null;
}

export function normalizeModelsCacheKey(url: string): string {
  if (!url || typeof url !== "string") return "";
  try {
    const base =
      typeof window !== "undefined" && window.location?.href
        ? window.location.href
        : "http://localhost";
    const parsed = new URL(url, base);
    const cwd = parsed.searchParams.get("cwd");
    return cwd ? `${parsed.pathname}?cwd=${encodeURIComponent(cwd)}` : parsed.pathname;
  } catch {
    return url.split("#")[0].split("?")[0];
  }
}

export function isModelsFastCacheUrl(url: string): boolean {
  if (!url || typeof url !== "string") return false;
  const key = normalizeModelsCacheKey(url);
  return (
    key === "/api/auth/providers" ||
    key === "/api/models/enabled" ||
    key.startsWith("/api/models/enabled?")
  );
}

function readPersistentSnapshot<T = unknown>(cacheKey: string): ModelsCacheEntry<T> | null {
  try {
    const storage = getStorage();
    if (!storage) return null;
    const raw = storage.getItem(MODELS_FAST_CACHE_STORAGE_PREFIX + cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data?: unknown; timestamp?: unknown } | null;
    if (parsed?.data && typeof parsed.data === "object") {
      return {
        data: parsed.data as T,
        timestamp: typeof parsed.timestamp === "number" ? parsed.timestamp : 0,
      };
    }
  } catch {
    // Ignore parse/storage errors.
  }
  return null;
}

export function writeCachedModelsSnapshot(urlOrKey: string, data: unknown): void {
  if (!data || typeof data !== "object") return;
  const cacheKey = normalizeModelsCacheKey(urlOrKey);
  if (!cacheKey) return;
  const entry: ModelsCacheEntry = { data, timestamp: Date.now() };
  modelsMemoryCache.set(cacheKey, entry);
  const storage = getStorage();
  const persist = (key: string) => {
    try {
      storage?.setItem(
        MODELS_FAST_CACHE_STORAGE_PREFIX + key,
        JSON.stringify({ data, timestamp: entry.timestamp }),
      );
    } catch {
      // Best-effort persistent cache only.
    }
  };
  persist(cacheKey);
  if (cacheKey.startsWith("/api/models/enabled?")) {
    modelsMemoryCache.set("/api/models/enabled", entry);
    persist("/api/models/enabled");
  }
}

export function readCachedModelsSnapshot<T = unknown>(
  urlOrKey: string,
): ModelsCacheEntry<T> | null {
  const cacheKey = normalizeModelsCacheKey(urlOrKey);
  if (!cacheKey) return null;

  const exactMem = modelsMemoryCache.get(cacheKey);
  if (exactMem?.data) return exactMem as ModelsCacheEntry<T>;

  const exactPersisted = readPersistentSnapshot<T>(cacheKey);
  if (exactPersisted?.data) {
    modelsMemoryCache.set(cacheKey, exactPersisted);
    return exactPersisted;
  }

  if (cacheKey.startsWith("/api/models/enabled?")) {
    const baseMem = modelsMemoryCache.get("/api/models/enabled");
    if (baseMem?.data) return baseMem as ModelsCacheEntry<T>;
    const basePersisted = readPersistentSnapshot<T>("/api/models/enabled");
    if (basePersisted?.data) {
      modelsMemoryCache.set("/api/models/enabled", basePersisted);
      return basePersisted;
    }
  }
  return null;
}

export function invalidateModelsCache(pattern?: string): void {
  const storage = getStorage();
  if (!pattern) {
    modelsMemoryCache.clear();
    inFlightModelsFetches.clear();
    try {
      if (storage) {
        const keys: string[] = [];
        for (let i = 0; i < storage.length; i += 1) {
          const k = storage.key(i);
          if (k?.startsWith(MODELS_FAST_CACHE_STORAGE_PREFIX)) keys.push(k);
        }
        for (const k of keys) storage.removeItem(k);
      }
    } catch {
      // Ignore storage errors.
    }
    return;
  }

  for (const k of Array.from(modelsMemoryCache.keys())) {
    if (k.includes(pattern)) modelsMemoryCache.delete(k);
  }
  for (const k of Array.from(inFlightModelsFetches.keys())) {
    if (k.includes(pattern)) inFlightModelsFetches.delete(k);
  }
  try {
    if (storage) {
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (k?.startsWith(MODELS_FAST_CACHE_STORAGE_PREFIX) && k.includes(pattern)) {
          keys.push(k);
        }
      }
      for (const k of keys) storage.removeItem(k);
    }
  } catch {
    // Ignore storage errors.
  }
}

export interface FetchCachedModelsOptions {
  bypassCache?: boolean;
  signal?: AbortSignal;
  staleAfterMs?: number;
  fetcher?: typeof fetch;
}

async function fetchJsonStrict<T>(
  url: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetcher(url, { cache: "no-store", ...(signal ? { signal } : {}) });
  const json = (await res.json()) as T & { error?: unknown };
  if (!res.ok || (json && typeof json === "object" && "error" in json && typeof json.error === "string" && json.error)) {
    throw new Error(
      (json && typeof json === "object" && "error" in json && typeof json.error === "string" && json.error) ||
        `HTTP ${res.status}`,
    );
  }
  return json;
}

export async function fetchCachedModelsApi<T = unknown>(
  url: string,
  options: FetchCachedModelsOptions = {},
): Promise<T> {
  const cacheKey = normalizeModelsCacheKey(url);
  const fetcher = options.fetcher ?? fetch;
  const staleAfterMs = options.staleAfterMs ?? MODELS_FAST_CACHE_STALE_MS;

  if (!options.bypassCache) {
    const candidate = readCachedModelsSnapshot<T>(cacheKey);
    if (candidate?.data) {
      if (Date.now() - candidate.timestamp > staleAfterMs && !inFlightModelsFetches.has(cacheKey)) {
        const bgPromise = fetchJsonStrict<T>(url, fetcher)
          .then((freshData) => {
            if (freshData && typeof freshData === "object") {
              writeCachedModelsSnapshot(cacheKey, freshData);
            }
            return freshData;
          })
          .catch(() => null)
          .finally(() => {
            if (inFlightModelsFetches.get(cacheKey) === bgPromise) {
              inFlightModelsFetches.delete(cacheKey);
            }
          });
        inFlightModelsFetches.set(cacheKey, bgPromise);
      }
      return candidate.data;
    }

    const existing = inFlightModelsFetches.get(cacheKey);
    if (existing) {
      return existing as Promise<T>;
    }
  } else {
    invalidateModelsCache(cacheKey);
  }

  const req = fetchJsonStrict<T>(url, fetcher, options.signal)
    .then((freshData) => {
      if (freshData && typeof freshData === "object") {
        writeCachedModelsSnapshot(cacheKey, freshData);
      }
      return freshData;
    })
    .finally(() => {
      if (inFlightModelsFetches.get(cacheKey) === req) {
        inFlightModelsFetches.delete(cacheKey);
      }
    });

  inFlightModelsFetches.set(cacheKey, req);
  return req;
}

export function fetchModelsEnabledCached<T = unknown>(
  cwd?: string | null,
  options: FetchCachedModelsOptions = {},
): Promise<T> {
  const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
  return fetchCachedModelsApi<T>(`/api/models/enabled${query}`, options);
}

export function fetchAuthProvidersCached<T = unknown>(
  options: FetchCachedModelsOptions = {},
): Promise<T> {
  return fetchCachedModelsApi<T>("/api/auth/providers", options);
}

export async function preloadModelsCache(
  cwd?: string | null,
  fetcher?: typeof fetch,
): Promise<void> {
  const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
  await Promise.allSettled([
    fetchCachedModelsApi("/api/auth/providers", { fetcher }),
    fetchCachedModelsApi(`/api/models/enabled${query}`, { fetcher }),
  ]);
}

export function invalidateSessionSnapshotCache(sessionId?: string): void {
  if (sessionId) {
    deleteSessionViewSnapshot(sessionId);
  } else {
    clearSessionViewCache();
  }
}

export async function clearSessionCache(): Promise<void> {
  clearSessionViewCache();
  try {
    getStorage()?.removeItem(LEGACY_SESSION_MANIFEST_KEY);
  } catch {
    // Ignore storage errors.
  }
  try {
    const idb =
      typeof window !== "undefined" && window.indexedDB
        ? window.indexedDB
        : typeof indexedDB !== "undefined"
          ? indexedDB
          : null;
    if (idb && typeof idb.deleteDatabase === "function") {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const timer = setTimeout(finish, 1500);
        try {
          const req = idb.deleteDatabase(LEGACY_SESSION_CACHE_NAME);
          req.onsuccess = () => {
            clearTimeout(timer);
            finish();
          };
          req.onerror = () => {
            clearTimeout(timer);
            finish();
          };
          req.onblocked = () => {
            clearTimeout(timer);
            finish();
          };
        } catch {
          clearTimeout(timer);
          finish();
        }
      });
    }
  } catch {
    // Best-effort IndexedDB cleanup only.
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(new Event("pi:session-cache-change"));
    } catch {
      // Ignore event dispatch errors.
    }
  }
}

export function resetNativeApiCacheForTests(): void {
  modelsMemoryCache.clear();
  inFlightModelsFetches.clear();
}
