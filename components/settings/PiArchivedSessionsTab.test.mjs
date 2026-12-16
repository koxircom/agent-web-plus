import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  formatArchiveDate,
  formatCwdShort,
  getSessionIdsBeforeDate,
} = await jiti.import("../../lib/settings-archive-helpers.ts");

const tabSource = await readFile(new URL("./PiArchivedSessionsTab.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("./PiArchivedSessionsTab.module.css", import.meta.url), "utf8");

test("PiArchivedSessionsTab uses native archive-operations, batch-delete, inline confirmation, and CSS module", () => {
  assert.match(tabSource, /from "\.\/PiArchivedSessionsTab\.module\.css"/);
  assert.match(tabSource, /\/api\/archive-operations/);
  assert.match(tabSource, /\/api\/sessions\/batch-delete/);
  assert.match(tabSource, /useInlineConfirm/);
  assert.match(tabSource, /pi-enh-archive-state-changed/);
  assert.doesNotMatch(
    tabSource,
    /__PI_WEB_SETTINGS_NATIVE__|IsolatedSettingsHost|innerHTML|__PI_ENH_REQUEST_SESSION_LIST_REFRESH__|__PI_ENH_RERENDER_SESSIONS__/,
  );
  assert.match(cssSource, /:global\(html\.dark\)/);
});

test("archive cutoff and metadata formatting helpers work for Pi archived entries", () => {
  assert.equal(formatArchiveDate(undefined), "");
  assert.equal(formatCwdShort("/Users/alice/workspace/my-very-long-project-directory"), "Users/…/my-very-long-project-directory");
  const entries = [
    { id: "s1", archivedAt: new Date(2025, 0, 5).getTime() },
    { id: "s2", archivedAt: new Date(2025, 3, 15).getTime() },
  ];
  assert.deepEqual(getSessionIdsBeforeDate("2025-02-01", entries), ["s1"]);
});
