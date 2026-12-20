import test from "node:test";
import assert from "node:assert/strict";
import { mergeSingleArchivedEntry, archiveRecordEqual, createArchiveIdbRuntime } from "./native-archive-idb-engine.ts";
import { setSharedModelsConfigCacheEnabledForTests, invalidateSharedModelsConfigCache } from "./shared-models-config-fetch.ts";

function createFakeIndexedDb() {
  const records = new Map();
  let tail = Promise.resolve();
  let storeCreated = false;
  const db = {
    objectStoreNames: { contains: () => storeCreated },
    createObjectStore() { storeCreated = true; },
    close() {},
    transaction() {
      const previous = tail;
      let release;
      tail = new Promise((resolve) => { release = resolve; });
      const reads = [];
      const writes = [];
      const transaction = {
        error: null,
        objectStore() {
          return {
            get(key) {
              const req = {};
              reads.push({ key, req });
              return req;
            },
            put(value) {
              writes.push(structuredClone(value));
              return {};
            },
          };
        },
        abort() {},
      };
      previous.then(() => queueMicrotask(() => {
        const finish = () => {
          for (const value of writes) records.set(value.key, structuredClone(value));
          transaction.oncomplete?.();
          release();
        };
        for (const { key, req } of reads) {
          req.result = records.has(key) ? structuredClone(records.get(key)) : undefined;
          req.onsuccess?.({ target: req });
        }
        queueMicrotask(finish);
      }));
      return transaction;
    },
  };
  return {
    open() {
      const req = { result: db };
      queueMicrotask(() => {
        if (!storeCreated) req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      });
      return req;
    },
  };
}

test("mergeSingleArchivedEntry picks richer title, preserves cwd, and uses earliest positive archivedAt", () => {
  const merged = mergeSingleArchivedEntry(
    { id: "s1", name: "s1", cwd: "", archivedAt: 500 },
    { id: "s1", name: "Human Readable Title", cwd: "/repo", archivedAt: 300 },
  );
  assert.deepEqual(merged, { id: "s1", name: "Human Readable Title", cwd: "/repo", archivedAt: 300 });
});

test("archiveRecordEqual ignores property key order", () => {
  assert.equal(archiveRecordEqual({ b: 2, a: { y: 1, x: 2 } }, { a: { x: 2, y: 1 }, b: 2 }), true);
  assert.equal(archiveRecordEqual({ a: 1 }, { a: 2 }), false);
});

test("reconcileArchiveSnapshots detects clean, pending, and conflicting archive states", () => {
  const rt = createArchiveIdbRuntime({});
  const a1 = { id: "s1", name: "S1", cwd: "", archivedAt: 100 };
  const a2 = { id: "s2", name: "S2", cwd: "", archivedAt: 200 };
  assert.equal(rt.reconcileArchiveSnapshots([a1], [a1, a2], [a1]).status, "pending");
  assert.equal(rt.reconcileArchiveSnapshots([a1], [{ ...a1, name: "Edited" }], []).status, "conflict");
  assert.equal(rt.reconcileArchiveSnapshots([a1], [a1], [a1]).status, "clean");
});

test("archiveSessions bypasses and invalidates shared /api/models-config 2s cache after POST /api/archive-operations", async () => {
  setSharedModelsConfigCacheEnabledForTests(true);
  invalidateSharedModelsConfigCache();
  let getCount = 0;
  let archivedOnServer = false;
  const storageMap = new Map();
  const fakeLocalStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
  };
  const entry = { id: "sess-archive-cache-1", name: "Archive Cache Test", cwd: "/workspace/work", archivedAt: 1700000000000 };
  const fakeFetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (url === "/api/models-config" && method === "GET") {
      getCount += 1;
      const body = {
        providers: {},
        archivedSessions: archivedOnServer ? [entry] : [],
        archivedRevision: archivedOnServer ? 2 : 1,
      };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url === "/api/archive-operations" && method === "POST") {
      archivedOnServer = true;
      return new Response(JSON.stringify({ ok: true, revision: 2 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url === "/api/web-users/me") {
      return new Response(JSON.stringify({ restricted: false }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  };
  const fakeWindow = {
    fetch: fakeFetch,
    indexedDB: createFakeIndexedDb(),
  };
  try {
    const rt = createArchiveIdbRuntime({
      window: fakeWindow,
      localStorage: fakeLocalStorage,
      BroadcastChannel: undefined,
    });
    const result = await rt.archiveSessions([entry]);
    assert.equal(result.ok, true, `expected archiveSessions to confirm immediately, got: ${result.error}`);
    assert.equal(getCount, 2, "expected post-archive snapshot read to bypass 2s shared cache");
  } finally {
    invalidateSharedModelsConfigCache();
    setSharedModelsConfigCacheEnabledForTests(null);
  }
});
