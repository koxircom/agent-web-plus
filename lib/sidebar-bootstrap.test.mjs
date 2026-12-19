import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  applyBootstrapSessionPinArchive,
  BOOTSTRAP_PINNED_HEADER_HEIGHT,
  BOOTSTRAP_RECENTS_HEADER_HEIGHT,
  computeBootstrapSessionLayout,
  extractBootstrapPinArchiveIds,
} = await jiti.import("./sidebar-bootstrap.ts");

test("extractBootstrapPinArchiveIds normalizes object/string entries and deduplicates preserving order", () => {
  const result = extractBootstrapPinArchiveIds({
    pinnedSessions: [{ id: " s1 " }, "s2", { id: "s1" }, { id: "" }, null],
    archivedSessions: ["a1", { id: " a2 " }, "a1"],
  });
  assert.deepEqual(result.pinnedSessionIds, ["s1", "s2"]);
  assert.deepEqual(result.archivedSessionIds, ["a1", "a2"]);
  assert.deepEqual(extractBootstrapPinArchiveIds(null), { pinnedSessionIds: [], archivedSessionIds: [] });
});

test("applyBootstrapSessionPinArchive filters archived sessions and stable-sorts pinned roots first", () => {
  const groups = [
    { root: { id: "s1" } },
    { root: { id: "s-arch" } },
    { root: { id: "s2" } },
    { root: { id: "codex:1", pinned: true } },
    { root: { id: "s3" } },
  ];
  const out = applyBootstrapSessionPinArchive(groups, {
    pinnedSessionIds: ["s2"],
    archivedSessionIds: ["s-arch"],
  });
  assert.deepEqual(out.map((g) => g.root.id), ["s2", "codex:1", "s1", "s3"]);
});

test("computeBootstrapSessionLayout matches runtime Pinned/Recents header offsets, tag heights, and edge cases", () => {
  const rowHeight = (id) => (id === "p1" ? 72 : 54);

  const mixed = [
    { root: { id: "p1" }, visibleWorkgroupChildren: [{ root: { id: "c1" } }] },
    { root: { id: "r1" }, visibleWorkgroupChildren: [] },
    { root: { id: "r2" }, visibleWorkgroupChildren: [] },
  ];
  const mixedLayout = computeBootstrapSessionLayout(mixed, { pinnedSessionIds: ["p1"] }, rowHeight);
  assert.deepEqual(mixedLayout.sectionLayout, {
    pinnedCount: 1,
    pinnedHeaderHeight: BOOTSTRAP_PINNED_HEADER_HEIGHT,
    recentsTop: 28 + 72 + 54,
    recentsHeaderHeight: BOOTSTRAP_RECENTS_HEADER_HEIGHT,
  });
  assert.deepEqual(mixedLayout.itemTops, [28, 188, 242, 296]);

  const allPinned = [{ root: { id: "p1" } }];
  const allPinnedLayout = computeBootstrapSessionLayout(allPinned, { pinnedSessionIds: ["p1"] }, () => 54);
  assert.deepEqual(allPinnedLayout.sectionLayout, {
    pinnedCount: 1,
    pinnedHeaderHeight: 28,
    recentsTop: null,
    recentsHeaderHeight: 34,
  });
  assert.deepEqual(allPinnedLayout.itemTops, [28, 82]);

  const nonePinned = [{ root: { id: "r1" } }, { root: { id: "r2" } }];
  const noneLayout = computeBootstrapSessionLayout(nonePinned, { pinnedSessionIds: [] }, () => 54);
  assert.deepEqual(noneLayout.sectionLayout, {
    pinnedCount: 0,
    pinnedHeaderHeight: 28,
    recentsTop: null,
    recentsHeaderHeight: 34,
  });
  assert.deepEqual(noneLayout.itemTops, [0, 54, 108]);
});
