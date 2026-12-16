import test from "node:test";
import assert from "node:assert/strict";
import {
  validateLegacyBatchDeleteJobs,
  sameBatchIdList,
  createBatchDeleteController,
  createSessionBatchStateController,
} from "./session-batch-store.ts";

test("sameBatchIdList and validateLegacyBatchDeleteJobs validate strictly", () => {
  assert.equal(sameBatchIdList(["a", "b"], ["a", "b"]), true);
  assert.equal(sameBatchIdList(["a"], ["b"]), false);
  const validId = "0123456789abcdef0123456789abcdef";
  const jobs = validateLegacyBatchDeleteJobs(JSON.stringify([{ id: validId, ids: ["a", "b"], unresolved: ["b"] }]));
  assert.equal(jobs.length, 1);
  assert.throws(() => validateLegacyBatchDeleteJobs("bad-json"), /无法核验/);
});

test("resolveBatchDeleteJob cleans cascaded child sessions returned in done.deletedSessionIds", async () => {
  const cleaned = [];
  const confirmed = [];
  const notified = [];
  const selected = new Set(["parent-1"]);
  let inFlight = false;
  const win = {
    __PI_ENH_SESSION_DELETED__: (sid) => notified.push(sid),
    history: { replaceState() {} },
  };
  const ctrl = createBatchDeleteController({
    window: win,
    localStorage: null,
    fetchFn: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        id: "job-1",
        ids: ["parent-1"],
        processed: 1,
        frames: [{
          seq: 1,
          frame: {
            type: "done",
            results: [{ id: "parent-1", ok: true, state: "deleted" }],
            deletedSessionIds: ["parent-1", "child-sub-1", "child-sub-2"],
          },
        }],
      }),
    }),
    getBatchDeleteInFlight: () => inFlight,
    setBatchDeleteInFlight: (v) => { inFlight = Boolean(v); },
    getSelectedSessionBatchIds: () => selected,
    getCurrentSessionId: () => "child-sub-1",
    markSessionAsDeleted() {},
    markSessionDeleteConfirmed: (id) => confirmed.push(id),
    cleanupDeletedSessionEverywhere: (id) => cleaned.push(id),
    cleanupSessionUploadedFiles: async () => {},
    restoreSessionDeleteState() {},
    resetBatchRangeState() {},
    setSessionBatchMode() {},
    notifyNativeSessionBatchState() {},
    requestSessionListRefresh() {},
    showToast() {},
    updateBatchDeleteJob: async () => true,
  });

  const result = await ctrl.resolveBatchDeleteJob({ id: "job-1", ids: ["parent-1"], unresolved: ["parent-1"] });
  assert.equal(result.done, true);
  assert.deepEqual(cleaned, ["parent-1", "child-sub-1", "child-sub-2"]);
  assert.deepEqual(confirmed, ["parent-1", "child-sub-1", "child-sub-2"]);
  assert.deepEqual(notified, ["parent-1", "child-sub-1", "child-sub-2"]);
});

test("createSessionBatchStateController handles shift range, select-all, and mode exit cleanly", () => {
  const selected = new Set();
  let mode = false;
  const events = [];
  const origCustomEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  try {
    const ctrl = createSessionBatchStateController({
      win: { dispatchEvent: (ev) => events.push(ev.detail) },
      isPluginEnabled: () => true,
      getLatestKnownSessionGroups: () => [{ root: { id: "s1" } }, { root: { id: "s2" } }, { root: { id: "s3" } }],
      getSelectedSessionBatchIds: () => selected,
      getBatchMode: () => mode,
      setBatchMode: (v) => { mode = Boolean(v); },
      getBatchDeleteInFlight: () => false,
    });
    ctrl.setSessionBatchMode(true);
    ctrl.toggleSessionBatchSelect("s1", true, false, ["s1", "s2", "s3"]);
    ctrl.toggleSessionBatchSelect("s3", true, true, ["s1", "s2", "s3"]);
    assert.deepEqual(Array.from(selected).sort(), ["s1", "s2", "s3"]);
    ctrl.toggleSelectAllBatch(false);
    assert.equal(selected.size, 0);
    ctrl.toggleSelectAllBatch(true);
    assert.deepEqual(Array.from(selected).sort(), ["s1", "s2", "s3"]);
    ctrl.setSessionBatchMode(false);
    assert.equal(mode, false);
    assert.equal(selected.size, 0);
    assert.ok(events.length >= 4);
  } finally {
    globalThis.CustomEvent = origCustomEvent;
  }
});
