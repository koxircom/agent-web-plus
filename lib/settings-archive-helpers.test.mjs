import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  formatArchiveDate,
  formatCwdShort,
  getDefaultArchivedDateCutoff,
  getSessionIdsBeforeDate,
} = await jiti.import("./settings-archive-helpers.ts");

test("getDefaultArchivedDateCutoff returns YYYY-MM-DD ~30 days ago", () => {
  const cutoff = getDefaultArchivedDateCutoff();
  assert.match(cutoff, /^\d{4}-\d{2}-\d{2}$/);
});

test("getSessionIdsBeforeDate filters archived entries using archivedAt and knownSessionsMap fallback", () => {
  const entries = [
    { id: "s1", archivedAt: new Date(2025, 0, 5).getTime() },
    { id: "s2", archivedAt: new Date(2025, 3, 15).getTime() },
    { id: "s3" },
  ];
  const known = new Map([["s3", { modified: new Date(2025, 0, 10).toISOString() }]]);
  assert.deepEqual(getSessionIdsBeforeDate("2025-02-01", entries, known), ["s1", "s3"]);
  assert.deepEqual(getSessionIdsBeforeDate("invalid", entries), []);
});

test("formatArchiveDate and formatCwdShort format edge cases cleanly", () => {
  assert.equal(formatArchiveDate(undefined), "");
  assert.match(formatArchiveDate(Date.now()), /^今天 \d{2}:\d{2}$/);
  assert.equal(formatCwdShort(""), "");
  assert.equal(formatCwdShort("/short/path"), "/short/path");
  assert.equal(formatCwdShort("/Users/alice/workspace/my-very-long-project-directory"), "Users/…/my-very-long-project-directory");
  assert.equal(formatCwdShort("C:\\Users\\alice\\workspace\\project-name"), "C:\\…\\project-name");
});
