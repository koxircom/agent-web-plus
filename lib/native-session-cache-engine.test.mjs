import test from "node:test";
import assert from "node:assert/strict";
import {
  isPersistableSessionUrl,
  isSessionCacheStale,
  isSimpleCoalesceableGet,
  isWarmSessionSnapshotUrl,
  normalizeModelsCacheKey,
  isModelsFastCacheUrl,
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
