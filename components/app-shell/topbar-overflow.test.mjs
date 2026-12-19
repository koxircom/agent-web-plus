import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  computeTopbarOverflow,
  computeTopbarOverflowMenuRect,
} = await jiti.import("./topbar-overflow.ts");

test("computeTopbarOverflow returns empty set when all items fit within available bar width", () => {
  const result = computeTopbarOverflow({
    containerWidth: 1020,
    reservedWidth: 66,
    overflowButtonWidth: 28,
    gap: 2,
    items: [
      { id: "title", width: 76 },
      { id: "branches", width: 62 },
      { id: "tasks", width: 86 },
      { id: "checkpoints", width: 64 },
      { id: "terminal", width: 64 },
      { id: "safety", width: 34 },
      { id: "debug", width: 28 },
      { id: "session", width: 210 },
      { id: "git", width: 162 },
    ],
  });
  assert.equal(result.size, 0);
});

test("computeTopbarOverflow collapses lowest-priority widest items into ⋮ first while keeping high-priority icons", () => {
  const result = computeTopbarOverflow({
    containerWidth: 420,
    reservedWidth: 66,
    overflowButtonWidth: 28,
    gap: 2,
    items: [
      { id: "title", width: 76 },
      { id: "branches", width: 62 },
      { id: "tasks", width: 36, priority: 35 },
      { id: "checkpoints", width: 64 },
      { id: "terminal", width: 64 },
      { id: "safety", width: 34 },
      { id: "debug", width: 28 },
      { id: "session", width: 210 },
      { id: "git", width: 162 },
    ],
  });
  assert.equal(result.has("debug"), true);
  assert.equal(result.has("title"), true);
  assert.equal(result.has("git"), true);
  assert.equal(result.has("tasks"), true);
  assert.equal(result.has("session"), true);
  assert.equal(result.has("safety"), false);
  assert.equal(result.has("terminal"), false);

  // Active tasks promote inline when priority is raised
  const activePinned = computeTopbarOverflow({
    containerWidth: 460,
    reservedWidth: 66,
    overflowButtonWidth: 28,
    gap: 2,
    items: [
      { id: "title", width: 76 },
      { id: "branches", width: 62 },
      { id: "tasks", width: 86, priority: 86 },
      { id: "checkpoints", width: 64 },
      { id: "terminal", width: 64 },
      { id: "safety", width: 34 },
      { id: "debug", width: 28 },
      { id: "session", width: 210 },
      { id: "git", width: 162 },
    ],
  });
  assert.equal(activePinned.has("tasks"), false);
  assert.equal(activePinned.has("session"), true);
});

test("computeTopbarOverflowMenuRect aligns right edge with ⋮ trigger and clamps inside viewport", () => {
  const rect = computeTopbarOverflowMenuRect({
    topBarRect: { top: 0, bottom: 40, left: 260, right: 760, width: 500 },
    anchorRect: { top: 6, bottom: 34, left: 694, right: 722, width: 28 },
    viewportWidth: 760,
    viewportHeight: 844,
  });
  assert.equal(rect.top, 46);
  assert.equal(rect.width, 248);
  assert.equal(rect.left + rect.width, 722);

  const narrow = computeTopbarOverflowMenuRect({
    topBarRect: { top: 0, bottom: 36, left: 0, right: 240, width: 240 },
    anchorRect: { top: 0, bottom: 36, left: 168, right: 204, width: 36 },
    viewportWidth: 240,
    viewportHeight: 500,
  });
  assert.equal(narrow.left, 8);
  assert.equal(narrow.width, 224);
});
