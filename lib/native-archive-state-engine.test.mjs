import test from "node:test";
import assert from "node:assert/strict";
import {
  archiveSnapshotMapsEqual,
  archiveSession,
  restoreArchivedSessions,
  resetArchiveStateEngineForTest,
} from "./native-archive-state-engine.ts";

function makeBaseDeps(overrides = {}) {
  return {
    isDisposed: () => false,
    isPluginEnabled: () => true,
    getPluginSetting: () => undefined,
    setPluginSetting: () => {},
    knownSessionsMap: new Map(),
    knownSessionTitles: new Map([["s1", "Session One"]]),
    computeSessionTitle: (s) => String(s.name || s.id || ""),
    readArchiveStateFresh: async () => ({
      invalid: false,
      generation: 1,
      legacy: { blocked: false },
      operations: [],
      base: { entries: [] },
      snapshot: { exists: true, entries: [] },
    }),
    writeStoredArchivedEntries: async () => true,
    readStoredArchivedEntries: () => [],
    commitArchiveSnapshotAndBase: async () => ({ ok: true }),
    readArchiveServerSnapshot: async () => ({ entries: [], revision: 1 }),
    reconcileArchiveSnapshots: (_b, l) => ({ status: "clean", entries: l, pending: [] }),
    normalizeArchivedEntry: (x) => (x && x.id ? x : null),
    archiveEntryMap: (arr) => new Map((arr || []).map((e) => [e.id, e])),
    archiveRecordEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    setArchiveSyncStatus: () => {},
    refreshArchiveIntentView: () => {},
    performArchiveIntentMutation: async (specs) => ({ ok: true, count: specs.length }),
    getLocalArchivedRevision: () => 0,
    setLocalArchivedRevision: async () => {},
    readStoredSessionIds: () => new Set(),
    writeStoredSessionIds: () => {},
    getPinnedStorageKey: () => "pins",
    getArchivedStorageKey: () => "archives",
    runWithModelsConfigLock: (fn) => fn(),
    fetchModelsConfigBounded: async () => ({ resp: { ok: true }, json: {} }),
    requestSessionListRefresh: () => {},
    reconcileUnreadSessions: () => {},
    isSessionRecentlyArchived: () => false,
    getLatestKnownSessionGroups: () => null,
    processSessionGroups: (g) => g,
    syncSessionSectionHeaders: () => {},
    renderArchivedPanel: () => {},
    ...overrides,
  };
}

test("archiveSnapshotMapsEqual compares normalized archive maps regardless of order", () => {
  resetArchiveStateEngineForTest();
  const deps = makeBaseDeps();
  assert.equal(
    archiveSnapshotMapsEqual(
      [{ id: "a", name: "A" }, { id: "b", name: "B" }],
      [{ id: "b", name: "B" }, { id: "a", name: "A" }],
      deps,
    ),
    true,
  );
  assert.equal(
    archiveSnapshotMapsEqual([{ id: "a", name: "A" }], [{ id: "a", name: "A2" }], deps),
    false,
  );
});

test("archiveSession and restoreArchivedSessions block when archive state is blocked and validate IDs", async () => {
  const blocked = await archiveSession(
    "s1",
    {},
    makeBaseDeps({
      readArchiveStateFresh: async () => ({
        invalid: false,
        error: "store blocked",
        generation: 1,
        legacy: { blocked: true },
        operations: [],
        base: null,
        snapshot: { entries: [] },
      }),
    }),
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.pending, true);

  let mutationSpecs = null;
  const okRes = await archiveSession(
    "s1",
    { cwd: "/repo" },
    makeBaseDeps({
      performArchiveIntentMutation: async (specs) => {
        mutationSpecs = specs;
        return { ok: true, count: specs.length };
      },
    }),
  );
  assert.equal(okRes.ok, true);
  assert.equal(mutationSpecs[0].entry.name, "Session One");

  const dupRestore = await restoreArchivedSessions(["s1", "s1"], makeBaseDeps());
  assert.equal(dupRestore.ok, false);
});
