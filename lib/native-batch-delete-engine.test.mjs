import test from "node:test";
import assert from "node:assert/strict";
import { validateLegacyBatchDeleteJobs, sameBatchIdList, createBatchDeleteController } from "./native-batch-delete-engine.ts";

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

  const result = await ctrl.resolveBatchDeleteJob({ id: "job-1", ids: ["parent-1"], unresolved: ["parent-1"] }, null);
  assert.equal(result.done, true);
  assert.deepEqual(cleaned, ["parent-1", "child-sub-1", "child-sub-2"]);
  assert.deepEqual(confirmed, ["parent-1", "child-sub-1", "child-sub-2"]);
  assert.deepEqual(notified, ["parent-1", "child-sub-1", "child-sub-2"]);
});

test("batch mode can exit while delete is in flight but cannot re-enter", async () => {
  const { createSessionBatchStateController } = await import("./native-batch-delete-engine.ts");
  let batchMode = false;
  let inFlight = true;
  const selected = new Set(["a", "b"]);
  const win = { dispatchEvent() {} };
  const doc = { documentElement: { classList: { toggle() {} } }, querySelectorAll: () => [] };
  const ctrl = createSessionBatchStateController({
    win,
    doc,
    isPluginEnabled: () => true,
    getLatestKnownSessionGroups: () => [],
    getSelectedSessionBatchIds: () => selected,
    getBatchMode: () => batchMode,
    setBatchMode: (v) => { batchMode = Boolean(v); },
    getBatchDeleteInFlight: () => inFlight,
  });
  ctrl.setSessionBatchMode(true);
  assert.equal(batchMode, false, "cannot enter batch mode while deleting");
  batchMode = true;
  ctrl.setSessionBatchMode(false);
  assert.equal(batchMode, false, "can leave batch mode while deleting");
  assert.deepEqual([...selected], ["a", "b"], "selection retained for in-flight job tracking");
  inFlight = false;
  ctrl.setSessionBatchMode(false);
  assert.deepEqual([...selected], [], "selection cleared once idle");
});
