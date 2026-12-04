import test from "node:test";
import assert from "node:assert/strict";
import { validateLegacyBatchDeleteJobs, sameBatchIdList } from "./native-batch-delete-engine.ts";

test("sameBatchIdList and validateLegacyBatchDeleteJobs validate strictly", () => {
  assert.equal(sameBatchIdList(["a", "b"], ["a", "b"]), true);
  assert.equal(sameBatchIdList(["a"], ["b"]), false);
  const validId = "0123456789abcdef0123456789abcdef";
  const jobs = validateLegacyBatchDeleteJobs(JSON.stringify([{ id: validId, ids: ["a", "b"], unresolved: ["b"] }]));
  assert.equal(jobs.length, 1);
  assert.throws(() => validateLegacyBatchDeleteJobs("bad-json"), /无法核验/);
});
