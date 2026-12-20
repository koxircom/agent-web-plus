"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { BATCH_DELETE_DB_NAME, validateLegacyBatchDeleteJobs } = jiti(
  path.join(__dirname, "../../lib/session-batch-store.ts")
);
const sourcePath = path.join(__dirname, "../modules/05-composer-and-input-workflow.js");
const source = fs.existsSync(sourcePath) ? fs.readFileSync(sourcePath, "utf8") : "";

test("legacy single localStorage pointer is retired in favor of validated IDB batch recovery and title lookup", () => {
  assert.doesNotMatch(source, /function\s+saveBatchDeleteJobPointer\s*\(/);
  assert.doesNotMatch(source, /function\s+readBatchDeleteJobPointer\s*\(/);
  assert.equal(BATCH_DELETE_DB_NAME, "pi-web-session-batch-delete-v2");

  const validId = "0123456789abcdef0123456789abcdef";
  const parsed = validateLegacyBatchDeleteJobs(JSON.stringify([{ id: validId, ids: ["a", "b"], unresolved: ["b"] }]));
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0].unresolved, ["b"]);
  assert.throws(() => validateLegacyBatchDeleteJobs("not-json"), /无法核验/);
  assert.throws(() => validateLegacyBatchDeleteJobs(JSON.stringify([{ id: "bad", ids: ["a"], unresolved: ["a"] }])), /无法核验/);
  assert.throws(() => validateLegacyBatchDeleteJobs(JSON.stringify([{ id: validId, ids: ["a"], unresolved: ["ghost"] }])), /无法核验/);
});
