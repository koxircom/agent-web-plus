import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const { archiveCodexBatch, reconcileCodexArchiveIntents } = await createJiti(import.meta.url).import("./codex-archive-batch.ts");
const connectionId = "cc_12345678-1234-4234-8234-123456789abc";
const source = { connectionId, registryRevision: 7 };
const id = `codex:${connectionId}:11111111-2222-4333-8444-555555555555`;
const secondId = `codex:${connectionId}:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`;

function response(value, status = 200) { return Response.json(value, { status }); }
function registry(revision = 7, connection = connectionId) {
  return response({ registry: { revision, connections: [{ id: connection, enabled: true }] } });
}
function archiveList(sessions = []) { return response({ sessions }); }
function receipt(sessionId, actualSource = source) {
  return response({ ok: true, session: { id: sessionId, archived: true }, source: actualSource });
}
function makeStore(initial = []) {
  const entries = new Map(initial.map(row => [row.sessionId, structuredClone(row)]));
  return {
    entries,
    async list() { return [...entries.values()].map(row => structuredClone(row)); },
    async ensurePlanned(intents) {
      const records = [];
      for (const intent of intents) {
        const prior = entries.get(intent.sessionId);
        if (prior && (prior.status !== "not_started" || prior.connectionId !== intent.connectionId || prior.registryRevision !== intent.registryRevision)) {
          return { records: [], conflict: structuredClone(prior) };
        }
        records.push(structuredClone(prior || intent));
      }
      for (const intent of records) if (!entries.has(intent.sessionId)) entries.set(intent.sessionId, structuredClone(intent));
      return { records, conflict: null };
    },
    async markPendingIfNotStarted(intent) {
      const current = entries.get(intent.sessionId);
      if (!current || current.intentId !== intent.intentId) return "changed";
      if (current.status === "pending") return "pending";
      entries.set(intent.sessionId, { ...current, status: "pending" });
      return "marked";
    },
    async restoreNotStarted(intent) {
      const current = entries.get(intent.sessionId);
      if (!current || current.intentId !== intent.intentId) return false;
      entries.set(intent.sessionId, { ...current, status: "not_started" });
      return true;
    },
    async deleteIfMatch(intent) {
      const current = entries.get(intent.sessionId);
      if (!current || current.intentId !== intent.intentId || current.registryRevision !== intent.registryRevision || current.status !== intent.status) return false;
      entries.delete(intent.sessionId);
      return true;
    },
  };
}

function readbackFetcher({ archived = [], revision = 7, patch } = {}) {
  const requests = [];
  const call = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (String(url).startsWith("/api/execution-engines/connections")) return registry(revision);
    if (String(url).startsWith("/api/sessions?") && String(url).includes("archived=true")) return archiveList(archived);
    if (String(url).startsWith("/api/sessions/") && init.method === "PATCH") return patch ? patch(url, init, requests) : receipt(decodeURIComponent(String(url).split("/").pop()));
    throw new Error(`unexpected request: ${url}`);
  };
  return { call, requests };
}

test("persists the source-bound intent before each PATCH and confirms matching receipts", async () => {
  const store = makeStore();
  const { call, requests } = readbackFetcher({ patch: async (url, init) => {
    const sessionId = decodeURIComponent(String(url).split("/").pop());
    assert.equal(store.entries.has(sessionId), true);
    assert.equal(store.entries.has(secondId), true, "the whole batch is persisted before its first PATCH");
    assert.equal(JSON.parse(init.body).expectedSource.connectionId, connectionId);
    assert.equal(JSON.parse(init.body).expectedSource.registryRevision, 7);
    return receipt(sessionId);
  } });
  const result = await archiveCodexBatch([id, secondId], { call, store });
  assert.deepEqual(result, { confirmed: [id, secondId], unconfirmed: [], notStarted: [], error: null });
  assert.equal(requests.filter(row => row.init.method === "PATCH").length, 2);
  assert.equal(store.entries.size, 0);
});

test("an unknown result remains persisted across helper remounts and cannot be resent when readback is absent", async () => {
  const store = makeStore();
  let patches = 0;
  const first = readbackFetcher({ patch: async () => { patches++; throw new Error("connection lost"); } });
  const firstResult = await archiveCodexBatch([id, secondId], { call: first.call, store });
  assert.deepEqual(firstResult.unconfirmed, [id]);
  assert.deepEqual(firstResult.notStarted, [secondId]);
  assert.equal(store.entries.has(id), true);
  assert.equal(store.entries.has(secondId), true);
  assert.equal(store.entries.get(secondId).status, "not_started");

  const second = readbackFetcher({ patch: async () => { patches++; throw new Error("must not be sent"); } });
  const recovered = await archiveCodexBatch([id, secondId], { call: second.call, store });
  assert.deepEqual(recovered.unconfirmed, [id]);
  assert.deepEqual(recovered.notStarted, [secondId]);
  assert.equal(patches, 1);
  assert.equal(second.requests.some(row => row.init.method === "PATCH"), false);
});

test("a positive archived-list readback at the same connection revision clears the intent", async () => {
  const store = makeStore();
  const first = readbackFetcher({ patch: async () => { throw new Error("connection lost"); } });
  await archiveCodexBatch([id], { call: first.call, store });
  const readback = readbackFetcher({ archived: [{ id, archived: true }] });
  const result = await reconcileCodexArchiveIntents([id], { call: readback.call, store });
  assert.deepEqual(result, { confirmed: [id], unresolved: [], notStarted: [] });
  assert.equal(store.entries.size, 0);
  assert.equal(readback.requests.some(row => row.init.method === "PATCH"), false);
});

test("archived-list readback walks 100-row pages through the terminal empty page", async () => {
  const store = makeStore();
  const offsets = [];
  const call = async (url, init = {}) => {
    if (String(url).startsWith("/api/execution-engines/connections")) return registry();
    if (String(url).startsWith("/api/sessions?") && String(url).includes("archived=true")) {
      const query = new URL(String(url), "http://localhost").searchParams;
      assert.equal(query.get("limit"), "100");
      const offset = Number(query.get("offset"));
      offsets.push(offset);
      if (offset === 200) return archiveList([]);
      const rows = Array.from({ length: 100 }, (_, index) => ({ id: `archived-${offset + index}`, archived: true }));
      if (offset === 100) rows[50].id = id;
      return archiveList(rows);
    }
    if (String(url).startsWith("/api/sessions/") && init.method === "PATCH") throw new Error("already-archived session must not be patched");
    throw new Error(`unexpected request: ${url}`);
  };

  const result = await archiveCodexBatch([id], { call, store });
  assert.deepEqual(result, { confirmed: [id], unconfirmed: [], notStarted: [], error: null });
  assert.deepEqual(offsets, [0, 100, 200]);
  assert.equal(store.entries.size, 0);
});

test("a repeated full page fails closed when the backend ignores offset", async () => {
  const store = makeStore();
  const offsets = [];
  const rows = Array.from({ length: 100 }, (_, index) => ({ id: `archived-${index}`, archived: true }));
  let patches = 0;
  const call = async (url, init = {}) => {
    if (String(url).startsWith("/api/execution-engines/connections")) return registry();
    if (String(url).startsWith("/api/sessions?") && String(url).includes("archived=true")) {
      offsets.push(Number(new URL(String(url), "http://localhost").searchParams.get("offset")));
      return archiveList(rows);
    }
    if (String(url).startsWith("/api/sessions/") && init.method === "PATCH") { patches++; return receipt(id); }
    throw new Error(`unexpected request: ${url}`);
  };

  const result = await archiveCodexBatch([id], { call, store });
  assert.deepEqual(result.notStarted, [id]);
  assert.match(result.error, /分页重复/);
  assert.deepEqual(offsets, [0, 100]);
  assert.equal(patches, 0);
});

test("a page read error keeps a pending result locked and never resends the archive", async () => {
  const pending = { sessionId: id, ...source, taskId: "pending-task", intentId: "pending-intent", action: "archive", status: "pending", createdAt: 1 };
  const store = makeStore([pending]);
  const offsets = [];
  let patches = 0;
  const call = async (url, init = {}) => {
    if (String(url).startsWith("/api/execution-engines/connections")) return registry();
    if (String(url).startsWith("/api/sessions?") && String(url).includes("archived=true")) {
      const offset = Number(new URL(String(url), "http://localhost").searchParams.get("offset"));
      offsets.push(offset);
      if (offset === 100) throw new Error("page read failed");
      return archiveList(Array.from({ length: 100 }, (_, index) => ({ id: `archived-${index}`, archived: true })));
    }
    if (String(url).startsWith("/api/sessions/") && init.method === "PATCH") { patches++; return receipt(id); }
    throw new Error(`unexpected request: ${url}`);
  };

  const result = await archiveCodexBatch([id], { call, store });
  assert.deepEqual(result.unconfirmed, [id]);
  assert.deepEqual(offsets, [0, 100]);
  assert.equal(patches, 0);
  assert.equal(store.entries.get(id).status, "pending");
});

test("a changed source revision does not clear an unknown intent or issue another PATCH", async () => {
  const store = makeStore();
  const first = readbackFetcher({ patch: async () => { throw new Error("connection lost"); } });
  await archiveCodexBatch([id], { call: first.call, store });
  const changed = readbackFetcher({ revision: 8, patch: async () => { throw new Error("must not be sent"); } });
  const result = await reconcileCodexArchiveIntents([id], { call: changed.call, store });
  assert.deepEqual(result, { confirmed: [], unresolved: [id], notStarted: [] });
  const retried = await archiveCodexBatch([id], { call: changed.call, store });
  assert.deepEqual(retried.unconfirmed, [id]);
  assert.equal(changed.requests.some(row => row.init.method === "PATCH"), false);
  assert.equal(store.entries.size, 1);
});

test("storage failure prevents PATCH dispatch", async () => {
  const store = makeStore();
  store.ensurePlanned = async () => { throw new Error("IndexedDB unavailable"); };
  const { call, requests } = readbackFetcher();
  const result = await archiveCodexBatch([id], { call, store });
  assert.deepEqual(result.unconfirmed, []);
  assert.deepEqual(result.notStarted, [id]);
  assert.equal(requests.some(row => row.init.method === "PATCH"), false);
});

test("accepted:false restores only the same pending intent to not_started", async () => {
  const store = makeStore();
  const { call } = readbackFetcher({ patch: async () => response({ accepted: false, error: "版本冲突，未派发" }, 409) });
  const result = await archiveCodexBatch([id, secondId], { call, store });
  assert.deepEqual(result.unconfirmed, []);
  assert.deepEqual(result.notStarted, [id, secondId]);
  assert.equal(store.entries.get(id).status, "not_started");
  assert.equal(store.entries.get(secondId).status, "not_started");
});

test("legacy IDs retain source identity and are dispatched only when the registry exposes that source", async () => {
  const legacyId = "codex:99999999-8888-4777-8666-555555555555";
  const legacySource = { connectionId: "legacy", registryRevision: 7 };
  const store = makeStore();
  const requests = [];
  const call = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (String(url).startsWith("/api/execution-engines/connections")) return response({ registry: { revision: 7, connections: [{ id: "legacy", enabled: true }] } });
    if (String(url).startsWith("/api/sessions?") && String(url).includes("archived=true")) return archiveList();
    if (String(url).startsWith("/api/sessions/") && init.method === "PATCH") {
      assert.deepEqual(JSON.parse(init.body).expectedSource, legacySource);
      return receipt(legacyId, legacySource);
    }
    throw new Error(`unexpected request: ${url}`);
  };
  const result = await archiveCodexBatch([legacyId], { call, store });
  assert.deepEqual(result.confirmed, [legacyId]);
  assert.equal(requests.filter(row => row.init.method === "PATCH").length, 1);
});

test("invalid IDs are rejected before any request", async () => {
  let calls = 0;
  await assert.rejects(() => archiveCodexBatch(["codex:not-valid"], { call: async () => { calls++; throw new Error(); }, store: makeStore() }), /有效/);
  assert.equal(calls, 0);
});


test("a never-started intent may be replanned after a source revision change", async () => {
  const prior = { sessionId: id, ...source, taskId: "old-task", intentId: "old-intent", action: "archive", status: "not_started", createdAt: 1 };
  const store = makeStore([prior]);
  const { call, requests } = readbackFetcher({ revision: 8, patch: async () => receipt(id, { connectionId, registryRevision: 8 }) });
  const result = await archiveCodexBatch([id], { call, store });
  assert.deepEqual(result.confirmed, [id]);
  assert.equal(requests.filter(row => row.init.method === "PATCH").length, 1);
  assert.equal(store.entries.size, 0);
});

test("a concurrent pending transition prevents clearing a stale never-started plan", async () => {
  const prior = { sessionId: id, ...source, taskId: "old-task", intentId: "old-intent", action: "archive", status: "not_started", createdAt: 1 };
  const store = makeStore([prior]);
  const originalDelete = store.deleteIfMatch;
  store.deleteIfMatch = async item => { store.entries.set(id, { ...prior, status: "pending" }); return originalDelete(item); };
  const { call, requests } = readbackFetcher({ revision: 8 });
  const result = await archiveCodexBatch([id], { call, store });
  assert.deepEqual(result.unconfirmed, [id]);
  assert.equal(store.entries.get(id).status, "pending");
  assert.equal(requests.some(row => row.init.method === "PATCH"), false);
});
