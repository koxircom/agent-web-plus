import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
});

const { ensureSessionIngestedBeforeDelete } = await jiti.import("./native-session-navigation-engine.ts");

test("ensureSessionIngestedBeforeDelete uses fast ?lookup=1&usageGuard path without full list scan", async () => {
  const calls = [];
  const deps = {
    window: { location: { port: "30141", hostname: "10.0.0.2" } },
    knownSessionsMap: new Map(),
    baseFetch: async (url) => {
      calls.push(url);
      if (url.includes("?lookup=1")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ sessionId: "s-fast", exists: true, usageDeleteGuard: 1, running: false }),
        };
      }
      throw new Error(`Unexpected slow endpoint call: ${url}`);
    },
  };

  const ok = await ensureSessionIngestedBeforeDelete("s-fast", deps);
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/api\/sessions\/s-fast\?lookup=1&usageGuard=\d+/);
});

test("ensureSessionIngestedBeforeDelete rejects when fast lookup reports running=true", async () => {
  const calls = [];
  const deps = {
    window: { location: { port: "30141", hostname: "10.0.0.2" } },
    knownSessionsMap: new Map(),
    baseFetch: async (url) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ sessionId: "s-running", exists: true, usageDeleteGuard: 1, running: true }),
      };
    },
  };

  await assert.rejects(
    () => ensureSessionIngestedBeforeDelete("s-running", deps),
    /会话仍在运行，待用量回传后再删除/,
  );
  assert.equal(calls.length, 1);
});

test("ensureSessionIngestedBeforeDelete falls back to freshMeta when legacy lookup lacks usageDeleteGuard", async () => {
  const calls = [];
  const deps = {
    window: {
      location: { port: "30141", hostname: "10.0.0.2" },
      PiUsageLedger: { validate: () => true },
      __PI_ENH_USAGE_LEDGER__: {
        sessions: {
          "s-legacy": {
            ingestion: {
              source: "nas",
              complete: true,
              lastEntryId: "leaf-1",
              size: 128,
              pendingToolCalls: 0,
              pendingSubagentCalls: 0,
            },
          },
        },
      },
    },
    knownSessionsMap: new Map(),
    baseFetch: async (url) => {
      calls.push(url);
      if (url.includes("?lookup=1")) {
        return { ok: true, status: 200, json: async () => ({ sessionId: "s-legacy", exists: true }) };
      }
      if (url.includes("/api/sessions?engine=pi&force=1")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ sessions: [{ id: "s-legacy" }], runningSessionIds: [] }),
        };
      }
      if (url.includes("?tail=1")) {
        return { ok: true, status: 200, json: async () => ({ sessionId: "s-legacy", leafId: "leaf-1", usageDeleteGuard: 0 }) };
      }
      throw new Error(`Unexpected call: ${url}`);
    },
  };

  const ok = await ensureSessionIngestedBeforeDelete("s-legacy", deps);
  assert.equal(ok, true);
  assert.equal(calls.length, 3);
});
