import test from "node:test";
import assert from "node:assert/strict";
import {
  isPersistableSessionUrl,
  isSessionCacheStale,
  isSimpleCoalesceableGet,
  isWarmSessionSnapshotUrl,
  normalizeModelsCacheKey,
  isModelsFastCacheUrl,
  handleModelsFastCacheGet,
  invalidateModelsFastCache,
  isSameOriginExactAgentPost,
  peekAgentAbortTypeSync,
  resetSessionCacheEngineForTest,
} from "./native-session-cache-engine.ts";

test("URL classification distinguishes persistable snapshots, coalesceable GETs, and models fast cache", () => {
  resetSessionCacheEngineForTest();
  assert.equal(isPersistableSessionUrl("/api/sessions/abc?tail=80"), true);
  assert.equal(isPersistableSessionUrl("/api/sessions/abc?metricsOnly=1"), false);
  assert.equal(isWarmSessionSnapshotUrl("/api/sessions/abc?tail=1"), false);
  assert.equal(isWarmSessionSnapshotUrl("/api/sessions/abc?tail=80"), true);
  assert.equal(isSimpleCoalesceableGet("/api/sessions/abc", { method: "GET", cache: "no-store" }), true);
  assert.equal(isSimpleCoalesceableGet("/api/sessions/abc", { method: "POST" }), false);
  assert.equal(normalizeModelsCacheKey("/api/models/enabled?cwd=%2Frepo&x=1"), "/api/models/enabled?cwd=%2Frepo");
  assert.equal(isModelsFastCacheUrl("/api/auth/providers"), true);
});

test("isSessionCacheStale invalidates completed tasks without matching revision", () => {
  const now = Date.now();
  const entry = {
    sessionId: "s1",
    detailRequests: new Map(),
    state: null,
    immutableAssets: new Map(),
    lastAccessed: now,
    isRunning: false,
    needsFreshSync: false,
    hasPendingAttention: false,
    completedAt: now - 1000,
    isSettled: true,
    settledAt: now - 1000,
    runGeneration: 1,
    settledGeneration: 1,
  };
  const deps = { isChatSessionRunning: () => false, getKnownSessionsMap: () => new Map() };
  assert.equal(
    isSessionCacheStale("s1", entry, "/api/sessions/s1", { timestamp: now - 5000, data: { context: { messages: [] } } }, deps),
    true,
  );
  assert.equal(
    isSessionCacheStale("s1", entry, "/api/sessions/s1", { timestamp: now, data: { snapshotRevision: "rev-1", context: { messages: [] } } }, deps),
    false,
  );
});

test("stop-fast-response detects exact agent POST and abort command types", () => {
  assert.deepEqual(
    isSameOriginExactAgentPost("/api/agent/sess-1", { method: "POST" }),
    { sessionId: "sess-1", urlStr: "/api/agent/sess-1" },
  );
  assert.equal(isSameOriginExactAgentPost("/api/agent/search", { method: "POST" }), null);
  assert.equal(peekAgentAbortTypeSync("/api/agent/sess-1", { method: "POST", body: JSON.stringify({ type: "abort_bash" }) }), "abort_bash");
  assert.equal(peekAgentAbortTypeSync("/api/agent/sess-1", { method: "POST", body: JSON.stringify({ type: "prompt" }) }), null);
});

test("handleModelsFastCacheGet bypasses stale snapshots when cache=no-store is requested and updates cache", async () => {
  resetSessionCacheEngineForTest();
  invalidateModelsFastCache();
  let calls = 0;
  const deps = {
    safeNativeFetch: async () => {
      calls += 1;
      const loggedIn = calls >= 2;
      return new Response(
        JSON.stringify({ oauthProviders: [{ id: "google-ai-ultra", loggedIn }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
    createCachedResponse: (data, headers, tag) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { ...headers, "X-Pi-Cache": tag },
      }),
  };

  const first = await (await handleModelsFastCacheGet("/api/auth/providers", { method: "GET" }, "/api/auth/providers", deps)).json();
  assert.equal(first.oauthProviders[0].loggedIn, false);
  assert.equal(calls, 1);

  // Normal GET hits warm fast cache without calling safeNativeFetch
  const hit = await handleModelsFastCacheGet("/api/auth/providers", { method: "GET" }, "/api/auth/providers", deps);
  assert.equal(hit.headers.get("X-Pi-Cache"), "MODELS_FAST_CACHE_HIT");
  assert.equal(calls, 1);

  // Explicit cache: "no-store" bypasses stale cache, fetches live state, and refreshes cached snapshot
  const refreshed = await (await handleModelsFastCacheGet("/api/auth/providers", { method: "GET", cache: "no-store" }, "/api/auth/providers", deps)).json();
  assert.equal(refreshed.oauthProviders[0].loggedIn, true);
  assert.equal(calls, 2);

  const afterRefresh = await (await handleModelsFastCacheGet("/api/auth/providers", { method: "GET" }, "/api/auth/providers", deps)).json();
  assert.equal(afterRefresh.oauthProviders[0].loggedIn, true);
  assert.equal(calls, 2);
});
