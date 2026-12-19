import test from "node:test";
import assert from "node:assert/strict";
import {
  clearSessionHistoryOrderState,
  extractNormalizedHistoryKey,
  handleSessionHistoryOrderStreamEvent,
  isMessagesUpToDateWithWatermark,
  normalizeFallbackSessionData,
  shouldProtectSessionHistoryOrder,
  wrapSessionHistoryOrderGuard,
  resetHistoryOrderEngineForTest,
} from "./native-history-order-engine.ts";

test("extractNormalizedHistoryKey sorts query params and extracts tail limit", () => {
  const k1 = extractNormalizedHistoryKey("/api/sessions/s1?tail=80&sync=1");
  const k2 = extractNormalizedHistoryKey("/api/sessions/s1?sync=1&tail=80");
  assert.equal(k1.key, k2.key);
  assert.equal(k1.tail, 80);
});

test("isMessagesUpToDateWithWatermark validates entryIds and timestamps", () => {
  assert.equal(isMessagesUpToDateWithWatermark([], null, []), true);
  assert.equal(
    isMessagesUpToDateWithWatermark([{ id: "m1", timestamp: 1000 }], { id: "m1", timestamp: 1000, role: "assistant", toolCallId: null }, []),
    true,
  );
  assert.equal(
    isMessagesUpToDateWithWatermark([{ id: "m0", timestamp: 900 }], { id: "m1", timestamp: 2000, role: "assistant", toolCallId: null }, []),
    false,
  );
});

test("wrapSessionHistoryOrderGuard retries stale GET behind SSE watermark", async () => {
  resetHistoryOrderEngineForTest();
  const deps = {
    isPluginEnabled: () => true,
    getActiveSessionId: () => "s1",
    getCurrentSessionId: () => "s1",
    getSessionMemoryCache: () => new Map(),
    getBaseFetch: () => async () => new Response(JSON.stringify({ context: { messages: [{ id: "m2", timestamp: 2000 }], entryIds: ["m2"] } }), { status: 200 }),
    extractSessionIdFromUrl: () => "s1",
    isPrimaryHistoryRequest: () => true,
    isRequestAborted: () => false,
    showHistorySyncWarning: () => {},
    clearHistorySyncWarning: () => {},
    cachedSessionFetch: async () => new Response("{}"),
    createCachedResponse: (d) => new Response(JSON.stringify(d)),
    findCompatibleSessionDetail: () => null,
    isSnapshotComplete: () => true,
    readPersistentSessionDetail: async () => null,
  };
  assert.equal(shouldProtectSessionHistoryOrder("/api/sessions/s1?tail=100", "s1", deps), true);
  assert.equal(shouldProtectSessionHistoryOrder("/api/sessions/s1?metricsOnly=1", "s1", deps), false);

  handleSessionHistoryOrderStreamEvent("s1", { type: "message_end", message: { id: "m2", timestamp: 2000, role: "assistant" } }, deps);
  const resp = await wrapSessionHistoryOrderGuard(
    "/api/sessions/s1?tail=100",
    {},
    "/api/sessions/s1?tail=100",
    "s1",
    async () => new Response(JSON.stringify({ context: { messages: [{ id: "m1", timestamp: 1000 }], entryIds: ["m1"] } }), { status: 200 }),
    deps,
  );
  const body = await resp.json();
  assert.equal(body.context.messages[0].id, "m2");
  clearSessionHistoryOrderState("s1");
});

test("normalizeFallbackSessionData aligns missing entryIds cleanly", () => {
  const norm = normalizeFallbackSessionData({ messages: [{ id: "a" }, { role: "assistant" }] }, "s1");
  assert.equal(norm.sessionId, "s1");
  assert.deepEqual(norm.context.entryIds, ["a", "fallback-entry-1"]);
});
