const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const code = fs.readFileSync(path.join(__dirname, "../modules/05-composer-and-input-workflow.js"), "utf8");
const start = code.indexOf('  const BATCH_DELETE_JOBS_KEY = ');
const end = code.indexOf('\n  function syncSessionBatchActions()', start);
assert(start >= 0 && end > start, "actual batch job owner must be present");
const source = code.slice(start, end) + '\nthis.runDelete = executeBatchDeleteSessions; this.listPending = listPendingBatchDeleteJobs;';

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
class FakeRequest {
  constructor() { this.result = undefined; this.error = null; this.onsuccess = null; this.onerror = null; }
}
class FakeStore {
  constructor(tx, name) { this.tx = tx; this.name = name; }
  get(key) { return this.tx.enqueue(this.name, "get", key); }
  getAll() { return this.tx.enqueue(this.name, "getAll"); }
  add(value) { return this.tx.enqueue(this.name, "add", value?.id, value); }
  put(value) { return this.tx.enqueue(this.name, "put", value?.id, value); }
  delete(key) { return this.tx.enqueue(this.name, "delete", key); }
}
class FakeTransaction {
  constructor(db, names) {
    this.db = db; this.names = names; this.queue = []; this.active = false; this.pumping = false; this.finished = false;
    this.oncomplete = null; this.onerror = null; this.onabort = null; this.error = null; this.release = null;
  }
  objectStore(name) {
    assert(this.names.includes(name));
    return new FakeStore(this, name);
  }
  enqueue(name, method, key, value) {
    const request = new FakeRequest();
    this.queue.push({ name, method, key, value: clone(value), request });
    if (this.active) this.pump();
    return request;
  }
  start(release) { this.active = true; this.release = release; this.pump(); }
  abort(error) {
    if (this.finished) return;
    this.finished = true; this.active = false; this.error = error || new Error("transaction aborted");
    this.onabort?.({ target: this });
    this.release?.();
  }
  pump() {
    if (!this.active || this.finished || this.pumping) return;
    if (!this.queue.length) {
      this.pumping = true;
      setTimeout(() => {
        this.pumping = false;
        if (!this.queue.length && this.active && !this.finished) {
          this.finished = true; this.active = false; this.oncomplete?.({ target: this }); this.release?.();
        } else this.pump();
      }, 0);
      return;
    }
    const task = this.queue.shift();
    this.pumping = true;
    setTimeout(() => {
      if (!this.active || this.finished) return;
      try {
        const store = this.db.stores.get(task.name);
        const req = task.request;
        if (task.method === "get") req.result = clone(store.rows.get(task.key));
        else if (task.method === "getAll") req.result = Array.from(store.rows.values(), clone);
        else if (task.method === "add") {
          if (store.rows.has(task.key)) throw new Error("ConstraintError");
          store.rows.set(task.key, clone(task.value)); req.result = task.key;
        } else if (task.method === "put") {
          store.rows.set(task.key, clone(task.value)); req.result = task.key;
        } else if (task.method === "delete") {
          store.rows.delete(task.key); req.result = undefined;
        }
        req.onsuccess?.({ target: req });
      } catch (error) {
        task.request.error = error; this.error = error;
        task.request.onerror?.({ target: task.request });
        if (!this.finished) this.abort(error);
      }
      this.pumping = false;
      this.pump();
    }, 0);
  }
}
class FakeDatabase {
  constructor() {
    this.version = 0; this.stores = new Map(); this.tail = Promise.resolve();
    this.objectStoreNames = { contains: name => this.stores.has(name) };
  }
  createObjectStore(name, options) {
    this.stores.set(name, { keyPath: options.keyPath, rows: new Map() });
    return this.stores.get(name);
  }
  transaction(names, mode) {
    const tx = new FakeTransaction(this, Array.isArray(names) ? names : [names]);
    this.tail = this.tail.then(() => new Promise(resolve => tx.start(resolve))).catch(() => {});
    return tx;
  }
  close() {}
}
class FakeIndexedDB {
  constructor() { this.databases = new Map(); }
  open(name, version) {
    const request = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
    setTimeout(() => {
      let db = this.databases.get(name);
      if (!db) { db = new FakeDatabase(); this.databases.set(name, db); }
      request.result = db;
      if (version > db.version) {
        db.version = version;
        request.onupgradeneeded?.({ target: request });
      }
      request.onsuccess?.({ target: request });
    }, 0);
    return request;
  }
}
function harness({ idb = new FakeIndexedDB(), memory = new Map(), ids = ["a", "b"], fetch, storageError = false } = {}) {
  const notices = [], cleaned = [], calls = [];
  const selected = new Set(ids);
  const localStorage = {
    getItem(k) { if (storageError) throw Error("storage unavailable"); return memory.has(k) ? memory.get(k) : null; },
    setItem(k, v) { if (storageError) throw Error("storage unavailable"); memory.set(k, v); },
    removeItem(k) { if (storageError) throw Error("storage unavailable"); memory.delete(k); },
  };
  const window = { indexedDB: idb, localStorage, history: { replaceState() {} } };
  const context = {
    window, localStorage, selectedSessionBatchIds: selected, batchDeleteInFlight: false, isSessionBatchMode: true,
    crypto: { getRandomValues(bytes) { bytes.fill(Math.floor(Math.random() * 250) + 1); return bytes; } }, Uint8Array,
    Array, Set, Map, JSON, String, Number, Date, Error, AbortController, Promise, Math, Object,
    setTimeout, clearTimeout, console: { warn() {} },
    fetch: async (url, options) => { calls.push({ url, options }); return fetch(url, options); },
    showToast: text => notices.push(text), sessionDeleteIcon: {},
    notifyNativeSessionBatchState() {}, markSessionAsDeleted() {}, restoreSessionDeleteState() {},
    markSessionDeleteConfirmed() {}, cleanupDeletedSessionEverywhere(id) { cleaned.push(id); },
    cleanupSessionUploadedFiles: async () => {}, requestSessionListRefresh() {}, setSessionBatchMode() {},
    getCurrentSessionId() { return null; },
  };
  vm.createContext(context); vm.runInContext(source, context);
  return { ...context, memory, idb, notices, cleaned, calls, selected };
}
function response(payload, status = 200) { return { ok: status >= 200 && status < 300, status, json: async () => payload }; }
function doneFor(id, ids, results) {
  return { id, ids, processed: results.length, frames: [{ seq: 1, frame: { type: "done", results, deletedSessionIds: [], stopped: false } }] };
}
const postCalls = h => h.calls.filter(call => call.options.method === "POST");

test("IndexedDB/localStorage read failure fails closed before destructive POST", async () => {
  const h = harness({ storageError: true, fetch() { throw Error("must not call"); } });
  assert.equal(await h.runDelete(["a"]), false);
  assert.equal(h.calls.length, 0);
  assert.match(h.notices[0], /未发送/);
});

test("lost admission acknowledgement recovers the same IDB job and keeps unknown locked across reload", async () => {
  const idb = new FakeIndexedDB();
  let job;
  const first = harness({ idb, ids: ["a", "b"], fetch: async (url, options) => {
    if (options.method === "POST") { job = JSON.parse(options.body); throw Error("connection lost"); }
    return response(doneFor(job.id, job.ids, [
      { id: "a", ok: true, state: "deleted" }, { id: "b", ok: false, state: "unknown" },
    ]));
  }});
  await first.runDelete(["a", "b"]);
  assert.equal(postCalls(first).length, 1);
  assert.deepEqual(first.cleaned, ["a"]);
  assert.match(first.notices.at(-1), /结果待核对/);
  assert.doesNotMatch(first.notices.at(-1), /可重试/);
  const reloaded = harness({ idb, ids: ["b"], fetch: async (url, options) => {
    assert.notEqual(options.method, "POST");
    assert.match(url, new RegExp(job.id));
    return response(doneFor(job.id, job.ids, [
      { id: "a", ok: true, state: "deleted" }, { id: "b", ok: false, state: "unknown" },
    ]));
  }});
  await reloaded.runDelete(["b"]);
  assert.equal(postCalls(reloaded).length, 0);
  assert.deepEqual([...reloaded.selected], ["b"]);
  assert.match(reloaded.notices.at(-1), /没有再次提交删除/);
});

test("same-target concurrent tabs share one job; distinct targets retain separate jobs", async () => {
  const idb = new FakeIndexedDB();
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options });
    if (options.method === "POST") {
      const job = JSON.parse(options.body);
      return response({ id: job.id, ids: job.ids, status: "running" }, 202);
    }
    const jobId = decodeURIComponent(url.split("/jobs/")[1].split("/events")[0]);
    const match = calls.find(call => call.options.method === "POST" && JSON.parse(call.options.body).id === jobId);
    const job = JSON.parse(match.options.body);
    return response(doneFor(job.id, job.ids, job.ids.map(id => ({ id, ok: true, state: "deleted" }))));
  };
  const one = harness({ idb, ids: ["same"], fetch: fetcher });
  const two = harness({ idb, ids: ["same"], fetch: fetcher });
  await Promise.all([one.runDelete(["same"]), two.runDelete(["same"])]);
  assert.equal(calls.filter(call => call.options.method === "POST").length, 1);

  const three = harness({ idb, ids: ["other-a"], fetch: fetcher });
  const four = harness({ idb, ids: ["other-b"], fetch: fetcher });
  await Promise.all([three.runDelete(["other-a"]), four.runDelete(["other-b"])]);
  assert.equal(calls.filter(call => call.options.method === "POST").length, 3);
});

test("legacy snapshot imports atomically with a durable per-job tombstone and is not resurrected", async () => {
  const idb = new FakeIndexedDB(), memory = new Map();
  const legacy = { id: "11111111111111111111111111111111", ids: ["legacy-target"], unresolved: ["legacy-target"] };
  memory.set("pi-web:batch-delete-recovery:v1", JSON.stringify([legacy]));
  const first = harness({ idb, memory, ids: ["legacy-target"], fetch: async (url, options) => {
    assert.notEqual(options.method, "POST");
    return response(doneFor(legacy.id, legacy.ids, [{ id: "legacy-target", ok: true, state: "deleted" }]));
  }});
  await first.runDelete(["legacy-target"]);
  assert.equal(first.calls.filter(call => call.options.method === "POST").length, 0);
  assert.ok(memory.has("pi-web:batch-delete-recovery:v1"), "migration does not race-delete a newer localStorage value");
  const db = idb.databases.get("pi-web-session-batch-delete-v2");
  assert.ok(db.stores.get("legacyImports").rows.has(legacy.id));
  assert.equal(db.stores.get("jobs").rows.has(legacy.id), false);
  const later = harness({ idb, memory });
  assert.deepEqual(await later.listPending(), []);
});

test("definite rejected admission releases its target lock but retains the selection", async () => {
  const idb = new FakeIndexedDB();
  const h = harness({ idb, ids: ["a"], fetch: async () => response({ accepted: false }, 400) });
  await h.runDelete(["a"]);
  assert.deepEqual([...h.selected], ["a"]);
  assert.equal(h.calls.filter(call => call.options.method === "POST").length, 1);
  const db = idb.databases.get("pi-web-session-batch-delete-v2");
  assert.equal(db.stores.get("targets").rows.has("a"), false);
  assert.match(h.notices.at(-1), /未删除或未执行/);
});
