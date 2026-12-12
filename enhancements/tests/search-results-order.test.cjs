"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { processSearchResults } = jiti(
  path.join(__dirname, "../../lib/native-sidebar-groups-engine.ts")
);

test("search annotations preserve global recency order and mark first group rows in-place", () => {
  const results = [
    { session: { id: "current-new", projectKey: "/work/current" } },
    { session: { id: "archived-new", projectKey: "/work/old" } },
    { session: { id: "other-new", projectKey: "/work/other" } },
    { session: { id: "current-old", projectKey: "/work/current" } },
    { session: { id: "other-old", projectKey: "/work/other" } },
    { session: { id: "archived-old", projectKey: "/work/current" } },
  ];
  const processed = processSearchResults(results, {
    isPluginEnabled: () => true,
    readStoredSessionIds: () => new Set(["archived-new", "archived-old"]),
    archivedStorageKey: "archived",
    getCurrentProjectStatusKey: () => "/work/current",
    getSessionProjectStatusKey: (session) => session.projectKey,
  });
  assert.deepEqual(processed.map((item) => item.session.id), results.map((item) => item.session.id));
  assert.deepEqual(processed.map((item) => item.searchGroup), ["current", "archived", "other", "current", "other", "archived"]);
  assert.equal(processed[1].isFirstArchived, undefined);
  assert.equal(processed[1].archivedSearchCount, undefined);
  assert.equal(processed[5].isFirstArchived, undefined);
  assert.equal(processed[2].isFirstOther, true);
  assert.equal(processed[2].otherSearchCount, 2);
  assert.equal(processed[4].isFirstOther, false);
  assert.equal(processed[2].isFirstInProject, true);
  assert.equal(processed[4].isFirstInProject, false);
  assert.equal(processed[4].projectSearchCount, undefined);
});
