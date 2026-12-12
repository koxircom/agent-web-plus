import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  MODELS_FAST_CACHE_STORAGE_PREFIX,
  LEGACY_SESSION_CACHE_NAME,
  LEGACY_SESSION_MANIFEST_KEY,
  clearSessionCache,
  fetchAuthProvidersCached,
  fetchCachedModelsApi,
  fetchModelsEnabledCached,
  invalidateModelsCache,
  isModelsFastCacheUrl,
  normalizeModelsCacheKey,
  readCachedModelsSnapshot,
  resetNativeApiCacheForTests,
} = await jiti.import("./native-api-cache.ts");
const {
  getSessionViewSnapshot,
  resetSessionViewCacheForTests,
  setSessionViewSnapshot,
} = await jiti.import("./session-view-cache.ts");
const {
  fetchCachedSettingsJson,
  invalidateSettingsPrefetch,
  resetSettingsTabPrefetchForTests,
} = await jiti.import("./settings-tab-prefetch.ts");

function installMockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    _map: map,
  };
}

test("normalizeModelsCacheKey and isModelsFastCacheUrl normalize cwd variants cleanly", () => {
  assert.equal(normalizeModelsCacheKey("/api/auth/providers?t=123"), "/api/auth/providers");
  assert.equal(normalizeModelsCacheKey("/api/models/enabled?cwd=/repo&foo=1"), "/api/models/enabled?cwd=%2Frepo");
  assert.equal(isModelsFastCacheUrl("/api/auth/providers"), true);
  assert.equal(isModelsFastCacheUrl("/api/models/enabled"), true);
  assert.equal(isModelsFastCacheUrl("/api/models/enabled?cwd=/repo"), true);
  assert.equal(isModelsFastCacheUrl("/api/models"), false);
  assert.equal(isModelsFastCacheUrl("/api/sessions"), false);
});

test("fetchModelsEnabledCached and fetchAuthProvidersCached coalesce requests, persist, fall back to base, and invalidate", async (t) => {
  const prevStorage = globalThis.localStorage;
  const storage = installMockStorage();
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  resetNativeApiCacheForTests();
  t.after(() => {
    resetNativeApiCacheForTests();
    Object.defineProperty(globalThis, "localStorage", { value: prevStorage, configurable: true });
  });

  let calls = 0;
  let release;
  const fetcher = () => {
    calls += 1;
    return new Promise((resolve) => {
      release = () =>
        resolve(
          new Response(JSON.stringify({ enabled: [`m-${calls}`] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
    });
  };

  const p1 = fetchModelsEnabledCached(null, { fetcher });
  const p2 = fetchModelsEnabledCached(null, { fetcher });
  assert.equal(calls, 1, "concurrent calls coalesce into one fetch");
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(r1, { enabled: ["m-1"] });
  assert.deepEqual(r2, { enabled: ["m-1"] });
  assert.ok(storage.getItem(`${MODELS_FAST_CACHE_STORAGE_PREFIX}/api/models/enabled`));

  // ?cwd=... falls back to base /api/models/enabled snapshot immediately without network
  const rCwd = await fetchModelsEnabledCached("/work/proj", { fetcher });
  assert.equal(calls, 1);
  assert.deepEqual(rCwd, { enabled: ["m-1"] });

  // bypassCache forces live fetch
  const bypassFetcher = async () => {
    calls += 1;
    return new Response(JSON.stringify({ enabled: [`m-${calls}`] }), { status: 200 });
  };
  const fresh = await fetchModelsEnabledCached(null, { bypassCache: true, fetcher: bypassFetcher });
  assert.equal(calls, 2);
  assert.deepEqual(fresh, { enabled: ["m-2"] });

  // Auth providers cache + invalidation via settings-tab-prefetch
  resetSettingsTabPrefetchForTests();
  const prevFetch = globalThis.fetch;
  let authCalls = 0;
  globalThis.fetch = async (url) => {
    authCalls += 1;
    return new Response(JSON.stringify({ oauthProviders: [{ id: "anthropic" }], url: String(url) }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const authRes = await fetchCachedSettingsJson("/api/auth/providers");
    assert.equal(authCalls, 1);
    assert.deepEqual(authRes.oauthProviders, [{ id: "anthropic" }]);
    const cachedAuth = await fetchAuthProvidersCached();
    assert.equal(authCalls, 1);
    assert.deepEqual(cachedAuth.oauthProviders, [{ id: "anthropic" }]);

    invalidateSettingsPrefetch("/api/auth");
    assert.equal(readCachedModelsSnapshot("/api/auth/providers"), null);
  } finally {
    globalThis.fetch = prevFetch;
    resetSettingsTabPrefetchForTests();
  }

  invalidateModelsCache();
  assert.equal(readCachedModelsSnapshot("/api/models/enabled"), null);
  assert.equal(storage.getItem(`${MODELS_FAST_CACHE_STORAGE_PREFIX}/api/models/enabled`), null);
});

test("fetchCachedModelsApi performs stale-while-revalidate after staleAfterMs", async (t) => {
  const prevStorage = globalThis.localStorage;
  const storage = installMockStorage();
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  resetNativeApiCacheForTests();
  t.after(() => {
    resetNativeApiCacheForTests();
    Object.defineProperty(globalThis, "localStorage", { value: prevStorage, configurable: true });
  });

  let n = 0;
  const fetcher = async () => {
    n += 1;
    return new Response(JSON.stringify({ version: n }), { status: 200 });
  };

  const first = await fetchCachedModelsApi("/api/models/enabled", { fetcher, staleAfterMs: 0 });
  assert.deepEqual(first, { version: 1 });

  await new Promise((r) => setTimeout(r, 10));
  // Triggers background SWR refresh while returning stale value synchronously/immediately
  const swr = await fetchCachedModelsApi("/api/models/enabled", { fetcher, staleAfterMs: 0 });
  assert.deepEqual(swr, { version: 1 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(n, 2);
  assert.deepEqual(readCachedModelsSnapshot("/api/models/enabled")?.data, { version: 2 });
});

test("clearSessionCache clears view cache, legacy manifest, IndexedDB, and dispatches change event", async (t) => {
  const prevWindow = globalThis.window;
  const prevStorage = globalThis.localStorage;
  const storage = installMockStorage({ [LEGACY_SESSION_MANIFEST_KEY]: "{\"s1\":1}" });
  const deletedDbs = [];
  const dispatched = [];
  const mockWin = {
    localStorage: storage,
    indexedDB: {
      deleteDatabase(name) {
        deletedDbs.push(name);
        const req = { onsuccess: null, onerror: null, onblocked: null };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    },
    dispatchEvent(ev) {
      dispatched.push(ev.type);
      return true;
    },
  };

  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(globalThis, "window", { value: mockWin, configurable: true });
  resetSessionViewCacheForTests();
  t.after(() => {
    resetSessionViewCacheForTests();
    Object.defineProperty(globalThis, "localStorage", { value: prevStorage, configurable: true });
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
  });

  setSessionViewSnapshot({
    sessionId: "sess-clear-1",
    revision: "rev-1",
    messages: [],
    entryIds: [],
    leafId: null,
    oldestEntryId: null,
    hasMore: false,
    summaryTree: null,
    thinkingLevel: null,
    model: null,
    stats: null,
    navigationTotalTurns: 0,
    totalActiveMs: 0,
    loadedEntryIds: [],
  });
  assert.ok(getSessionViewSnapshot("sess-clear-1", false));

  await clearSessionCache();
  assert.equal(getSessionViewSnapshot("sess-clear-1", false), null);
  assert.equal(storage.getItem(LEGACY_SESSION_MANIFEST_KEY), null);
  assert.deepEqual(deletedDbs, [LEGACY_SESSION_CACHE_NAME]);
  assert.ok(dispatched.includes("pi:session-cache-change"));
});
