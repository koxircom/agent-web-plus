import assert from "node:assert/strict";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const sourceRoot = new URL("..", import.meta.url).pathname;
const jiti = createJiti(import.meta.url, {
  alias: {
    "@": sourceRoot.replace(/\/$/, ""),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
  interopDefault: true,
});

const { stripAuthoritativeModelsConfigFields } = await jiti.import(
  path.join(sourceRoot, "components/models-config-helpers.ts"),
);
const { createSidebarWatermarksSync, READ_WATERMARKS_STORAGE_KEY } = await jiti.import(
  path.join(sourceRoot, "lib/native-sidebar-watermarks.ts"),
);
const { persistPinnedSessionsToServer, resetArchiveStateEngineForTest } = await jiti.import(
  path.join(sourceRoot, "lib/native-archive-state-engine.ts"),
);
const { readTextPreviewChunk } = await jiti.import(path.join(sourceRoot, "lib/text-preview.ts"));
const { FileWatchClient } = await jiti.import(path.join(sourceRoot, "lib/file-watch-client.ts"));
const { DEFAULT_MUX_RECONNECT_MAX_MS } = await jiti.import(path.join(sourceRoot, "lib/client-event-mux.ts"));
const {
  beginConnectionAttempt,
  flushConnectionDiagnostics,
  _resetConnectionDiagnosticsClientForTests,
} = await jiti.import(path.join(sourceRoot, "lib/connection-diagnostics-client.ts"));

test("stripAuthoritativeModelsConfigFields removes overlaid archive and decorator keys while preserving providers and custom fields", () => {
  const dirty = {
    providers: { openai: { api: "openai-completions", models: [{ id: "gpt-5" }] } },
    customRootFlag: true,
    archivedSessions: [{ id: "arch-1" }],
    archivedRevision: 12,
    sessionTagsDefinitions: [{ id: "t1", name: "Bug" }],
    sessionTagMappings: { s1: ["t1"] },
    sessionColors: { s1: "red" },
    sessionTagsRevision: 4,
    sessionColorsRevision: 3,
    enhancementStateRevision: 9,
    pinnedSessions: [{ id: "p1" }],
    pinnedRevision: 2,
    sessionReadWatermarks: { s1: { readAt: 1 } },
    sessionReadWatermarksRevision: 8,
    quickShortcuts: [{ id: "settings", label: "设置" }],
    shortcutsRevision: 3,
  };
  const clean = stripAuthoritativeModelsConfigFields(dirty);
  assert.deepEqual(clean, {
    providers: { openai: { api: "openai-completions", models: [{ id: "gpt-5" }] } },
    customRootFlag: true,
  });
  assert.equal(Array.isArray(dirty.sessionTagsDefinitions), true);
});

test("native-sidebar-watermarks strips stale decorator and archive keys from PUT /api/models-config", async () => {
  const mem = new Map([
    [READ_WATERMARKS_STORAGE_KEY, JSON.stringify({ s1: { runId: "r1", readAt: 100 } })],
  ]);
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const putBodies = [];
  const sync = createSidebarWatermarksSync({
    debounceMs: 5,
    defaultAdapter: {
      storage,
      fetchImpl: async (_url, init) => {
        if ((init?.method || "GET") === "GET") {
          return new Response(
            JSON.stringify({
              providers: { p1: {} },
              archivedSessions: [{ id: "a1" }],
              archivedRevision: 2,
              sessionTagsDefinitions: [{ id: "tag-stale", name: "Stale" }],
              sessionTagMappings: { s1: ["tag-stale"] },
              sessionColors: { s1: "blue" },
              sessionTagsRevision: 7,
              sessionColorsRevision: 5,
              enhancementStateRevision: 7,
            }),
            { status: 200 },
          );
        }
        putBodies.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      },
    },
  });

  const ok = await sync.persistReadWatermarksToServer();
  assert.equal(ok, true);
  assert.equal(putBodies.length, 1);
  for (const forbidden of [
    "archivedSessions",
    "archivedRevision",
    "sessionTagsDefinitions",
    "sessionTagMappings",
    "sessionColors",
    "sessionTagsRevision",
    "sessionColorsRevision",
    "enhancementStateRevision",
  ]) {
    assert.equal(forbidden in putBodies[0], false, `${forbidden} must be omitted`);
  }
  assert.deepEqual(putBodies[0].providers, { p1: {} });
});

test("persistPinnedSessionsToServer omits archive and decorator overlays from PUT /api/models-config", async () => {
  resetArchiveStateEngineForTest();
  const putCalls = [];
  const deps = {
    isDisposed: () => false,
    knownSessionTitles: new Map([["sess-1", "Pinned Title"]]),
    readStoredSessionIds: () => new Set(["sess-1"]),
    writeStoredSessionIds: () => {},
    getPinnedStorageKey: () => "pins",
    runWithModelsConfigLock: (fn) => fn(),
    fetchModelsConfigBounded: async (url, opts) => {
      if ((opts?.method || "GET") === "GET") {
        return {
          resp: { ok: true, status: 200 },
          json: {
            providers: { custom: {} },
            archivedSessions: [{ id: "old-arch" }],
            archivedRevision: 5,
            sessionTagsDefinitions: [{ id: "old-tag", name: "Old" }],
            sessionTagMappings: { "sess-1": ["old-tag"] },
            sessionColors: { "sess-1": "green" },
            sessionTagsRevision: 11,
            sessionColorsRevision: 9,
            enhancementStateRevision: 11,
          },
        };
      }
      putCalls.push({ url, body: JSON.parse(opts.body) });
      return { resp: { ok: true, status: 200 }, json: { success: true } };
    },
  };

  const saved = await persistPinnedSessionsToServer(new Set(["sess-1"]), deps);
  assert.equal(saved, true);
  assert.equal(putCalls.length, 1);
  assert.equal(putCalls[0].url, "/api/models-config");
  assert.equal(typeof putCalls[0].body.pinnedRevision, "number");
  assert.equal(putCalls[0].body.pinnedSessions[0].id, "sess-1");
  for (const forbidden of [
    "archivedSessions",
    "archivedRevision",
    "sessionTagsDefinitions",
    "sessionTagMappings",
    "sessionColors",
    "sessionTagsRevision",
    "sessionColorsRevision",
    "enhancementStateRevision",
  ]) {
    assert.equal(forbidden in putCalls[0].body, false, `${forbidden} must be omitted from pin PUT`);
  }
});

test("readTextPreviewChunk handles concurrent file truncation cleanly without false truncated flag", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "v15331-preview-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "shrunk.txt");
  writeFileSync(file, "hello world — initial longer content");
  const staleStatSize = 1024;
  truncateSync(file, 5);

  const chunk = readTextPreviewChunk(file, staleStatSize, 0);
  assert.equal(chunk.content, "hello");
  assert.equal(chunk.nextOffset, 5);
  assert.equal(chunk.truncated, false);
});

test("FileWatchClient backs off exponentially on consecutive 403 failures and resets on recovery", async () => {
  const delays = [];
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  let shouldFail = true;

  globalThis.setTimeout = ((fn, ms) => {
    delays.push(ms);
    return { unref() {}, fn };
  });
  globalThis.clearTimeout = () => {};

  try {
    const client = new FileWatchClient({
      filePath: "/workspace/forbidden.py",
      pollIntervalMs: 1500,
      fetchFn: async () =>
        shouldFail
          ? { ok: false, status: 403, json: async () => ({ error: "Access denied" }) }
          : { ok: true, status: 200, json: async () => ({ exists: true, size: 10, mtimeMs: 1, ctimeMs: 1, ino: 1 }) },
    });

    await client.tick();
    await client.tick();
    await client.tick();
    assert.deepEqual(delays, [3000, 6000, 12000]);

    shouldFail = false;
    await client.tick();
    assert.equal(delays.at(-1), 1500, "Recovery must reset poll interval back to base 1500ms");
    client.close();
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});

test("connection-diagnostics-client backs off exponentially across consecutive flush failures (15s -> 30s -> 60s)", async () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const origFetch = globalThis.fetch;
  const origDateNow = Date.now;
  let clock = 1_000_000;
  let calls = 0;
  let shouldFail = true;
  const store = new Map();
  const memStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  Date.now = () => clock;
  globalThis.window = {
    localStorage: memStorage,
    sessionStorage: memStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.document = {
    visibilityState: "visible",
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { onLine: true },
  });
  globalThis.fetch = async () => {
    calls += 1;
    if (shouldFail) return new Response(JSON.stringify({ error: "Untrusted API request" }), { status: 403 });
    return new Response(JSON.stringify({ accepted: 1 }), { status: 202 });
  };

  try {
    _resetConnectionDiagnosticsClientForTests({ clearStorage: true });
    beginConnectionAttempt({ operation: "status_poll", url: "/api/agent/running" }).fail(new Error("403"), { status: 403 });
    await flushConnectionDiagnostics();
    assert.equal(calls, 1);

    // 1st backoff is 15s
    clock += 15_000;
    await flushConnectionDiagnostics();
    assert.equal(calls, 2);

    // 2nd backoff is 30s (at +15s must not fire yet)
    clock += 15_000;
    await flushConnectionDiagnostics();
    assert.equal(calls, 2);
    clock += 15_000;
    await flushConnectionDiagnostics();
    assert.equal(calls, 3);

    // 3rd backoff is 60s
    clock += 59_000;
    await flushConnectionDiagnostics();
    assert.equal(calls, 3);
    shouldFail = false;
    clock += 1_000;
    await flushConnectionDiagnostics();
    assert.equal(calls, 4);
  } finally {
    _resetConnectionDiagnosticsClientForTests();
    Date.now = origDateNow;
    globalThis.fetch = origFetch;
    if (origWindow === undefined) delete globalThis.window; else globalThis.window = origWindow;
    if (origDocument === undefined) delete globalThis.document; else globalThis.document = origDocument;
    if (origNavigator) Object.defineProperty(globalThis, "navigator", origNavigator);
  }
});

test("ClientEventMux caps sustained SSE reconnect backoff at 30s", () => {
  assert.equal(DEFAULT_MUX_RECONNECT_MAX_MS, 30_000);
});
