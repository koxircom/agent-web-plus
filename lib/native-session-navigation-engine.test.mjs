import test from "node:test";
import assert from "node:assert/strict";
import {
  isSessionIngested,
  cachedSessionFetch,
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
