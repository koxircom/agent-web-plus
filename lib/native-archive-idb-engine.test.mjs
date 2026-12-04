import test from "node:test";
import assert from "node:assert/strict";
import { mergeSingleArchivedEntry, archiveRecordEqual, createArchiveIdbRuntime } from "./native-archive-idb-engine.ts";

test("mergeSingleArchivedEntry picks richer title, preserves cwd, and uses earliest positive archivedAt", () => {
  const merged = mergeSingleArchivedEntry(
    { id: "s1", name: "s1", cwd: "", archivedAt: 500 },
    { id: "s1", name: "Human Readable Title", cwd: "/repo", archivedAt: 300 },
  );
  assert.deepEqual(merged, { id: "s1", name: "Human Readable Title", cwd: "/repo", archivedAt: 300 });
});

test("archiveRecordEqual ignores property key order", () => {
  assert.equal(archiveRecordEqual({ b: 2, a: { y: 1, x: 2 } }, { a: { x: 2, y: 1 }, b: 2 }), true);
  assert.equal(archiveRecordEqual({ a: 1 }, { a: 2 }), false);
});

test("reconcileArchiveSnapshots detects clean, pending, and conflicting archive states", () => {
  const rt = createArchiveIdbRuntime({});
  const a1 = { id: "s1", name: "S1", cwd: "", archivedAt: 100 };
  const a2 = { id: "s2", name: "S2", cwd: "", archivedAt: 200 };
  assert.equal(rt.reconcileArchiveSnapshots([a1], [a1, a2], [a1]).status, "pending");
  assert.equal(rt.reconcileArchiveSnapshots([a1], [{ ...a1, name: "Edited" }], []).status, "conflict");
  assert.equal(rt.reconcileArchiveSnapshots([a1], [a1], [a1]).status, "clean");
});
