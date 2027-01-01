// Lightweight in-memory JSON prefetch + short TTL cache for heavy Settings tabs.
// Eliminates redundant loading round-trips when switching between General, Models, Plugins, and Skills.

import {
  fetchCachedModelsApi,
  invalidateModelsCache,
  isModelsFastCacheUrl,
  resetNativeApiCacheForTests,
} from "./native-api-cache.ts";

export const SETTINGS_TAB_PREFETCH_TTL_MS = 30_000;

interface CacheEntry {
  data: unknown;
  ts: number;
}

interface PrefetchStore {
  valueCache: Map<string, CacheEntry>;
  inFlight: Map<string, Promise<unknown>>;
}

declare global {
  var __piSettingsTabPrefetchStore: PrefetchStore | undefined;
}

function getStore(): PrefetchStore {
  if (!globalThis.__piSettingsTabPrefetchStore) {
    globalThis.__piSettingsTabPrefetchStore = {
      valueCache: new Map(),
      inFlight: new Map(),
    };
  }
  return globalThis.__piSettingsTabPrefetchStore;
}

const valueCache = getStore().valueCache;
const inFlight = getStore().inFlight;

export function readCachedSettingsJson<T>(url: string, ttlMs = SETTINGS_TAB_PREFETCH_TTL_MS): T | null {
  const hit = valueCache.get(url);
  if (!hit) return null;
  if (Date.now() - hit.ts >= ttlMs) {
    valueCache.delete(url);
    return null;
  }
  return hit.data as T;
}

export function writeCachedSettingsJson(url: string, data: unknown): void {
  valueCache.set(url, { data, ts: Date.now() });
}

function invalidateFastModelsCacheIfRelevant(prefix?: string): void {
  if (!prefix) {
    invalidateModelsCache();
    return;
  }
  if (prefix.startsWith("/api/auth") || prefix.startsWith("/api/models")) {
    invalidateModelsCache(prefix);
  }
}

export function invalidateSettingsPrefetch(prefix?: string): void {
  invalidateFastModelsCacheIfRelevant(prefix);
  if (!prefix) {
    valueCache.clear();
    inFlight.clear();
    return;
  }
  for (const key of valueCache.keys()) {
    if (key.startsWith(prefix)) valueCache.delete(key);
  }
  for (const key of inFlight.keys()) {
    if (key.startsWith(prefix)) inFlight.delete(key);
  }
}

export async function fetchCachedSettingsJson<T>(
  url: string,
  options: { ttlMs?: number; bypassCache?: boolean } = {},
): Promise<T> {
  const ttlMs = options.ttlMs ?? SETTINGS_TAB_PREFETCH_TTL_MS;
  if (!options.bypassCache) {
    const cached = readCachedSettingsJson<T>(url, ttlMs);
    if (cached !== null) return cached;
    const existing = inFlight.get(url);
    if (existing) return existing as Promise<T>;
  } else {
    invalidateSettingsPrefetch(url);
  }

  const fetchJson = isModelsFastCacheUrl(url)
    ? fetchCachedModelsApi<T>(url, { bypassCache: options.bypassCache })
    : fetch(url, options.bypassCache ? { cache: "no-store" } : undefined).then(async (res) => {
        const json = (await res.json()) as T & { error?: string };
        if (!res.ok || (json && typeof json === "object" && "error" in json && json.error)) {
          throw new Error((json && typeof json === "object" && "error" in json && typeof json.error === "string" && json.error) || `HTTP ${res.status}`);
        }
        return json;
      });
  const req = fetchJson
    .then((json) => {
      valueCache.set(url, { data: json, ts: Date.now() });
      return json;
    })
    .finally(() => {
      if (inFlight.get(url) === req) inFlight.delete(url);
    });

  inFlight.set(url, req);
  return req;
}

export function prefetchModelsTabData(cwd?: string | null): void {
  if (typeof window === "undefined") return;
  void fetchCachedSettingsJson("/api/models-config").catch(() => {});
  void fetchCachedSettingsJson("/api/auth/providers").catch(() => {});
  const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
  void fetchCachedSettingsJson(`/api/models/enabled${query}`).catch(() => {});
}

export function prefetchPluginsTabData(cwd: string | null | undefined): void {
  if (typeof window === "undefined" || !cwd) return;
  void fetchCachedSettingsJson(`/api/plugins?cwd=${encodeURIComponent(cwd)}`).catch(() => {});
}

export function prefetchSkillsTabData(cwd: string | null | undefined): void {
  if (typeof window === "undefined" || !cwd) return;
  void fetchCachedSettingsJson(`/api/skills?cwd=${encodeURIComponent(cwd)}`).catch(() => {});
}

export function prefetchGeneralTabData(cwd?: string | null, includeAdmin = false): void {
  if (typeof window === "undefined") return;
  void fetchCachedSettingsJson("/api/web-auth").catch(() => {});
  if (!includeAdmin) return;
  void fetchCachedSettingsJson("/api/tools/settings").catch(() => {});
  void fetchCachedSettingsJson("/api/queue-modes").catch(() => {});
  void fetchCachedSettingsJson("/api/notices").catch(() => {});
  const lspQs = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
  void fetchCachedSettingsJson(`/api/lsp-policy${lspQs}`).catch(() => {});
}

export function prefetchAgentsTabData(cwd: string | null | undefined): void {
  if (typeof window === "undefined" || !cwd) return;
  void fetchCachedSettingsJson(`/api/subagents/profiles?cwd=${encodeURIComponent(cwd)}`).catch(() => {});
  void fetchCachedSettingsJson("/api/subagents/settings").catch(() => {});
  void fetchCachedSettingsJson(`/api/models?cwd=${encodeURIComponent(cwd)}`).catch(() => {});
}

export function prefetchMcpTabData(cwd?: string | null): void {
  if (typeof window === "undefined") return;
  const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
  void fetchCachedSettingsJson(`/api/mcp${query}`).catch(() => {});
}

export function prefetchExecutionEngineTabData(): void {
  if (typeof window === "undefined") return;
  void fetchCachedSettingsJson("/api/execution-engines").catch(() => {});
  void fetchCachedSettingsJson("/api/execution-engines/codex-native").catch(() => {});
  void fetchCachedSettingsJson("/api/execution-engines/acp").catch(() => {});
}

export function prefetchCollaborationTabData(): void {
  if (typeof window === "undefined") return;
  void fetchCachedSettingsJson("/api/collaboration").catch(() => {});
}

export function prefetchArchivedTabData(isMember = false): void {
  if (typeof window === "undefined") return;
  const endpoint = isMember ? "/api/user-ui-state" : "/api/models-config";
  void fetchCachedSettingsJson(endpoint).catch(() => {});
  void fetchCachedSettingsJson("/api/sessions?engine=pi").catch(() => {});
}

export function resetSettingsTabPrefetchForTests(): void {
  valueCache.clear();
  inFlight.clear();
  resetNativeApiCacheForTests();
}
