import assert from "node:assert/strict";
import test from "node:test";
import {
  loadListMode,
  loadRecentCollapsed,
  noteRunStarts,
  recentSectionFor,
  saveListMode,
  saveRecentCollapsed,
  sortAndGroupRecentFamilies,
} from "./session-recent-sort.ts";

function storageMock() {
  const m = new Map();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => m.set(k, v),
    removeItem: (k) => m.delete(k),
  };
}

test("recentSectionFor buckets today, yesterday, previous 7 days, and earlier (#1822)", () => {
  const today = Date.UTC(2026, 11, 3, 0, 0, 0);
  const hour = 3_600_000;
  assert.equal(recentSectionFor(today + 2 * hour, today), "today");
  assert.equal(recentSectionFor(today - 2 * hour, today), "yesterday");
  assert.equal(recentSectionFor(today - 4 * 24 * hour, today), "week");
  assert.equal(recentSectionFor(today - 10 * 24 * hour, today), "earlier");
});

test("noteRunStarts freezes active running families inside Today until finished (#1822)", () => {
  const today = Date.UTC(2026, 11, 3, 0, 0, 0);
  const starts = new Map();
  const famOld = { root: { id: "s1", modified: new Date(today - 5 * 86_400_000).toISOString() }, latestModified: new Date(today - 5 * 86_400_000).toISOString() };
  const famNew = { root: { id: "s2", modified: new Date(today + 1000).toISOString() }, latestModified: new Date(today + 1000).toISOString() };
  noteRunStarts(starts, [famOld, famNew], new Set(["s1"]), today + 5000);
  const grouped = sortAndGroupRecentFamilies([famOld, famNew], starts, today);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].section, "today");
  assert.deepEqual(grouped[0].families.map((f) => f.root.id), ["s1", "s2"]);
});

test("load/save listMode and recentCollapsed round-trip safely (#1822)", () => {
  const st = storageMock();
  assert.equal(loadListMode(st), "projects");
  saveListMode("recent", st);
  assert.equal(loadListMode(st), "recent");
  saveRecentCollapsed(["earlier", "today", "today"], st);
  assert.deepEqual(loadRecentCollapsed(st), ["today", "earlier"]);
});
