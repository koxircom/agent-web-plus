import test from "node:test";
import assert from "node:assert/strict";
import {
  isSessionIngested,
  cachedSessionFetch,
  classifySessionDeleteReceiptImpl,
  executeSessionDeleteImpl,
} from "./native-session-navigation-engine.ts";

test("isSessionIngested validates empty and seal fields conservatively", () => {
  assert.equal(isSessionIngested("", { leafId: "a" }), false);
  assert.equal(isSessionIngested("s1", null), false);
});

test("cachedSessionFetch forwards native state and thinking bypass headers directly", async () => {
  const seen = [];
  const baseFetch = async (input, init) => {
    seen.push({ input, init });
    return { live: true, ok: true };
  };
  const deps = {
    window: { location: { href: "http://localhost/" } },
    baseFetch,
    isPluginEnabled: () => true,
    extractSessionIdFromUrl: () => "s1",
    knownSessionsMap: new Map(),
    getOrCreateSessionEntry: () => ({}),
  };
  const r1 = await cachedSessionFetch("/api/sessions/s1/state", { headers: { "X-Pi-Native-State": "1" } }, deps);
  const r2 = await cachedSessionFetch("/api/sessions/s1/entries/e1/thinking", { headers: { "X-Pi-Native-Thinking": "1" } }, deps);
  assert.equal(r1.live, true);
  assert.equal(r2.live, true);
  assert.equal(seen.length, 2);
});

test("single delete receipt accepts deletedSessionIds and forwards cascaded IDs to applyConfirmedSessionDelete", async () => {
  const origin = "https://offline.invalid";
  const target = `${origin}/api/sessions/parent-1`;
  const response = {
    status: 200,
    ok: true,
    url: target,
    redirected: false,
    headers: { get: () => "application/json" },
    clone: () => ({
      json: async () => ({ ok: true, deletedSessionIds: ["parent-1", "child-1"] }),
    }),
  };
  const outcome = await classifySessionDeleteReceiptImpl("parent-1", target, response);
  assert.equal(outcome.state, "confirmed");
  assert.deepEqual(outcome.deletedSessionIds, ["parent-1", "child-1"]);

  const applied = [];
  const execResult = await executeSessionDeleteImpl(
    null,
    "parent-1",
    "/api/sessions/parent-1",
    { method: "DELETE" },
    async () => response,
    {
      activeSingleSessionDeletes: new Set(),
      ensureSessionIngestedBeforeDelete: async () => {},
      applyConfirmedSessionDelete: (id, deletedIds) => applied.push({ id, deletedIds }),
      win: { location: { origin } },
    },
  );
  assert.equal(execResult.state, "confirmed");
  assert.deepEqual(applied, [{ id: "parent-1", deletedIds: ["parent-1", "child-1"] }]);
});

test("cachedSessionFetch cancels discarded raw Response body when returning LIVE_WINDOW synthetic response", async () => {
  let cancelled = 0;
  const payload = { sessionId: "s-cancel", context: { messages: [{ role: "user", content: "hi" }] } };
  const rawResp = {
    ok: true,
    status: 200,
    bodyUsed: false,
    headers: new Headers({ "Content-Type": "application/json" }),
    body: {
      cancel: async () => { cancelled += 1; },
    },
    clone: () => ({
      json: async () => payload,
    }),
  };
  const entry = {
    detailRequests: new Map(),
    immutableAssets: new Map(),
    runGeneration: 1,
  };
  const cachedRes = await cachedSessionFetch(
    "/api/sessions/s-cancel?deferThinking=1&tail=1000",
    { method: "GET" },
    {
      window: { location: { href: "http://localhost/" } },
      baseFetch: async () => rawResp,
      isPluginEnabled: () => true,
      extractSessionIdFromUrl: () => "s-cancel",
      knownSessionsMap: new Map(),
      getOrCreateSessionEntry: () => entry,
      isSnapshotComplete: () => true,
      createCachedResponse: (data) => new Response(JSON.stringify(data), { status: 200 }),
    },
  );
  assert.equal(cachedRes.status, 200);
  assert.equal(cancelled, 1, "original live Response.body must be cancelled to release HTTP/1.1 connection");
});
