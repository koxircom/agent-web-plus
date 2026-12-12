import test from "node:test";
import assert from "node:assert/strict";
import { processSearchResults, processSessionGroups, getSessionProjectKey } from "./session-groups.ts";

test("getSessionProjectKey normalizes Windows separators and trailing slashes", () => {
  assert.equal(getSessionProjectKey({ cwd: "D:\\Repo\\App\\" }), "d:/repo/app");
});

test("processSessionGroups excludes deleted/archived sessions and sorts pinned groups first", () => {
  let storedGroups = null;
  const groups = [
    { root: { id: "s-normal", modified: 200, name: "Normal" } },
    { root: { id: "s-archived", modified: 300, name: "Archived" } },
    { root: { id: "s-pinned", modified: 100, name: "Pinned" } },
  ];
  const result = processSessionGroups(groups, {
    isPluginEnabled: () => true,
    readStoredSessionIds: (k) => new Set(k === "pinned" ? ["s-pinned"] : ["s-archived"]),
    pinnedStorageKey: "pinned",
    archivedStorageKey: "archived",
    activeSessionFilterTagId: "all",
    readSessionTagMappings: () => ({}),
    knownSessionsMap: new Map(),
    knownSessionTitles: new Map(),
    computeSessionTitle: (s) => s.name || s.id,
    isSessionDeleted: () => false,
    setLatestKnownSessionGroups: (g) => { storedGroups = g; },
    getCurrentProjectStatusKey: () => "",
    getSessionProjectStatusKey: () => "",
  });
  assert.deepEqual(result.map((g) => g.root.id), ["s-pinned", "s-normal"]);
  assert.equal(storedGroups.length, 2);
});

test("processSearchResults marks current, other, and archived groups without reordering", () => {
  const out = processSearchResults(
    [
      { session: { id: "c1", projectKey: "/work/a" } },
      { session: { id: "arch", projectKey: "/work/a" } },
      { session: { id: "o1", projectKey: "/work/b" } },
    ],
    {
      isPluginEnabled: () => true,
      readStoredSessionIds: () => new Set(["arch"]),
      archivedStorageKey: "archived",
      getCurrentProjectStatusKey: () => "/work/a",
      getSessionProjectStatusKey: (s) => s.projectKey,
    },
  );
  assert.deepEqual(out.map((r) => r.searchGroup), ["current", "archived", "other"]);
});
