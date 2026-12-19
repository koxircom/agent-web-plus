import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const {
  VIRTUAL_WINDOW_THRESHOLD,
  applyClampedScrollCompensation,
  computeAsyncResizeScrollDelta,
  computeScrollAnchorDelta,
  computeVirtualWindow,
  estimatePlanHeight,
  recordMeasuredHeight,
  selectVisibleScrollAnchor,
  shouldUpdateVirtualViewport,
} = await createJiti(import.meta.url).import("./chat-virtual-window.ts");

function makeTranscript(count) {
  return Array.from({ length: count }, (_, i) => ({
    key: `plan-${i}`,
    estimatedHeight: i % 3 === 0 ? 100 : i % 3 === 1 ? 40 : 200,
    keepAnchorPlaceholder: i % 3 === 0,
  }));
}

function sumSegmentHeights(result, items, measured) {
  let total = 0;
  let covered = 0;
  for (const segment of result.segments) {
    if (segment.kind === "mounted") {
      assert.equal(segment.startIndex, covered, "segments must be contiguous");
      for (let i = segment.startIndex; i < segment.endIndex; i += 1) {
        total += measured.get(items[i].key) ?? items[i].estimatedHeight;
      }
      covered = segment.endIndex;
    } else if (segment.kind === "placeholder") {
      assert.equal(segment.index, covered, "placeholder index must stay contiguous");
      total += segment.height;
      covered = segment.index + 1;
    } else {
      assert.equal(segment.startIndex, covered, "spacer startIndex must stay contiguous");
      total += segment.height;
      covered = segment.endIndex;
    }
  }
  assert.equal(covered, items.length, "segments must cover every item exactly once");
  return total;
}

test("bypasses virtualization at or below the threshold", () => {
  const items = makeTranscript(VIRTUAL_WINDOW_THRESHOLD);
  const result = computeVirtualWindow(items, new Map(), { scrollTop: 0, clientHeight: 800, initialized: true });
  assert.equal(result.active, false);
  assert.equal(result.mountedCount, VIRTUAL_WINDOW_THRESHOLD);
  assert.deepEqual(result.segments, [{ kind: "mounted", startIndex: 0, endIndex: VIRTUAL_WINDOW_THRESHOLD }]);
});

test("mounts only the viewport band plus tail buffer above the threshold while preserving total height", () => {
  const items = makeTranscript(120);
  const measured = new Map([["plan-0", 180], ["plan-50", 600], ["plan-119", 320]]);
  const result = computeVirtualWindow(items, measured, { scrollTop: 0, clientHeight: 800, initialized: true }, {
    overscanPx: 400,
    tailBufferCount: 8,
  });

  assert.equal(result.active, true);
  assert.ok(result.mountedCount < 40, `expected bounded DOM count, got ${result.mountedCount}`);
  assert.equal(result.mountedIndices.has(0), true);
  assert.equal(result.mountedIndices.has(5), true);
  assert.equal(result.mountedIndices.has(60), false);
  for (let i = 112; i < 120; i += 1) {
    assert.equal(result.mountedIndices.has(i), true, `tail index ${i} should stay mounted`);
  }
  assert.equal(sumSegmentHeights(result, items, measured), result.totalHeight);
  const placeholders = result.segments.filter((s) => s.kind === "placeholder");
  assert.ok(placeholders.length > 0);
  for (const ph of placeholders) {
    assert.equal(items[ph.index].keepAnchorPlaceholder, true);
  }
  const spacers = result.segments.filter((s) => s.kind === "spacer");
  assert.ok(spacers.length > 0);
});

test("aligns to the tail before the scroll container is initialized unless opted out", () => {
  const items = makeTranscript(120);
  const tailAligned = computeVirtualWindow(items, new Map(), { scrollTop: 0, clientHeight: 800, initialized: false }, {
    overscanPx: 400,
    tailBufferCount: 6,
  });
  assert.equal(tailAligned.active, true);
  assert.equal(tailAligned.mountedIndices.has(119), true);
  assert.equal(tailAligned.mountedIndices.has(0), false);

  const topAligned = computeVirtualWindow(items, new Map(), { scrollTop: 0, clientHeight: 800, initialized: false }, {
    overscanPx: 400,
    tailBufferCount: 6,
    alignToTailWhenUninitialized: false,
  });
  assert.equal(topAligned.mountedIndices.has(0), true);
  assert.equal(topAligned.mountedIndices.has(119), true);
});

test("keeps pinned search, restore, and selection indices mounted regardless of scroll position", () => {
  const items = makeTranscript(150);
  const result = computeVirtualWindow(items, new Map(), { scrollTop: 15000, clientHeight: 800, initialized: true }, {
    overscanPx: 400,
    tailBufferCount: 8,
    pinnedIndices: [3, 47, -1, 999],
  });

  assert.equal(result.mountedIndices.has(3), true);
  assert.equal(result.mountedIndices.has(47), true);
  assert.equal(result.mountedIndices.has(20), false);
  assert.equal(sumSegmentHeights(result, items, new Map()), result.totalHeight);
});

test("accounts for contentOffsetTop when computing the viewport window", () => {
  const items = Array.from({ length: 100 }, (_, i) => ({
    key: `p-${i}`,
    estimatedHeight: 100,
    keepAnchorPlaceholder: false,
  }));
  const result = computeVirtualWindow(items, new Map(), {
    scrollTop: 2500,
    clientHeight: 500,
    contentOffsetTop: 500,
    initialized: true,
  }, {
    overscanPx: 200,
    tailBufferCount: 4,
  });

  assert.equal(result.windowStart, 18);
  assert.equal(result.windowEnd, 27);
  assert.equal(sumSegmentHeights(result, items, new Map()), 10000);
});

test("recordMeasuredHeight enforces minimum height, deduplicates writes, and bounds cache size", () => {
  const cache = new Map();
  assert.equal(recordMeasuredHeight(cache, "a", 0, 3), false);
  assert.equal(recordMeasuredHeight(cache, "a", Number.NaN, 3), false);
  assert.equal(recordMeasuredHeight(cache, "a", 4, 3), true);
  assert.equal(cache.get("a"), 16);
  assert.equal(recordMeasuredHeight(cache, "a", 4, 3), false);
  recordMeasuredHeight(cache, "b", 120, 3);
  recordMeasuredHeight(cache, "c", 220, 3);
  recordMeasuredHeight(cache, "d", 320, 3);
  assert.deepEqual([...cache.keys()], ["b", "c", "d"]);
});

test("shouldUpdateVirtualViewport applies hysteresis while reacting to boundaries and resizes", () => {
  const base = { scrollTop: 1000, clientHeight: 800, contentOffsetTop: 40, initialized: true };
  assert.equal(shouldUpdateVirtualViewport({ ...base, initialized: false }, base), true);
  assert.equal(shouldUpdateVirtualViewport(base, { ...base, scrollTop: 1100 }, 240, 10000), false);
  assert.equal(shouldUpdateVirtualViewport(base, { ...base, scrollTop: 1250 }, 240, 10000), true);
  assert.equal(shouldUpdateVirtualViewport(base, { ...base, scrollTop: 10 }, 240, 10000), true);
  assert.equal(shouldUpdateVirtualViewport(base, { ...base, clientHeight: 900 }, 240, 10000), true);
  assert.equal(shouldUpdateVirtualViewport({ ...base, scrollTop: 9100 }, { ...base, scrollTop: 9190 }, 240, 10000), true);
});

test("computeScrollAnchorDelta returns exact shift only above sub-pixel threshold", () => {
  assert.equal(computeScrollAnchorDelta(120, 120.2), 0);
  assert.equal(computeScrollAnchorDelta(120, 480), 360);
  assert.equal(computeScrollAnchorDelta(480, 120), -360);
  assert.equal(computeScrollAnchorDelta(Number.NaN, 120), 0);
});

test("selectVisibleScrollAnchor skips placeholders and tiny top slivers when a stable row follows", () => {
  const anchor = selectVisibleScrollAnchor([
    { key: "above", top: -200, bottom: 80, height: 280 },
    { key: "placeholder", top: 90, bottom: 160, height: 70, isPlaceholder: true },
    { key: "sliver", top: 0, bottom: 102, height: 102 },
    { key: "reading", top: 102, bottom: 320, height: 218 },
  ], 100, 1400);

  assert.deepEqual(anchor, {
    key: "reading",
    offsetFromViewportTop: 2,
    scrollTopAtCapture: 1400,
  });

  // Falls back to the sliver if it is the only visible non-placeholder item.
  const sliverOnly = selectVisibleScrollAnchor([
    { key: "sliver", top: 0, bottom: 102, height: 102 },
  ], 100, 1400);
  assert.equal(sliverOnly?.key, "sliver");
});

test("computeAsyncResizeScrollDelta compensates growth above viewport while ignoring in-view expansion, tail mode, and initial measurements", () => {
  // Image / code block finishes rendering in an off-screen row above viewport (100px -> 420px => +320px).
  const growAbove = computeAsyncResizeScrollDelta([
    { key: "img-above", prevHeight: 100, nextHeight: 420, rectTop: -120, rectBottom: 300 },
  ], { viewportTop: 100, scrollTop: 1600, atTail: false });
  // prevBottom = 300 - 320 = -20 <= 100 + 2 => strictly above viewport before growth!
  assert.equal(growAbove, 320);

  // Expanding a diff card that is already inside the viewport must NOT jump scrollTop.
  const expandInView = computeAsyncResizeScrollDelta([
    { key: "diff-in-view", prevHeight: 120, nextHeight: 620, rectTop: 140, rectBottom: 760 },
  ], { viewportTop: 100, scrollTop: 1600, atTail: false });
  assert.equal(expandInView, 0);

  // Row spanning across viewportTop before resize expands downward -> prevBottom > viewportTop => 0.
  const spanningRow = computeAsyncResizeScrollDelta([
    { key: "spanning", prevHeight: 300, nextHeight: 480, rectTop: 20, rectBottom: 500 },
  ], { viewportTop: 100, scrollTop: 1600, atTail: false });
  assert.equal(spanningRow, 0);

  // Collapsing a row above the viewport produces negative compensation.
  const collapseAbove = computeAsyncResizeScrollDelta([
    { key: "collapsed-above", prevHeight: 400, nextHeight: 120, rectTop: -350, rectBottom: -230 },
  ], { viewportTop: 100, scrollTop: 1600, atTail: false });
  assert.equal(collapseAbove, -280);

  // Initial observation (prevHeight undefined), tail-pinned mode, or suspended mode never shift scrollTop.
  assert.equal(computeAsyncResizeScrollDelta([
    { key: "first-measure", prevHeight: undefined, nextHeight: 300, rectTop: -400, rectBottom: -100 },
  ], { viewportTop: 100, scrollTop: 1600, atTail: false }), 0);

  assert.equal(computeAsyncResizeScrollDelta([
    { key: "img-above", prevHeight: 100, nextHeight: 420, rectTop: -120, rectBottom: 300 },
  ], { viewportTop: 100, scrollTop: 1600, atTail: true }), 0);

  assert.equal(computeAsyncResizeScrollDelta([
    { key: "img-above", prevHeight: 100, nextHeight: 420, rectTop: -120, rectBottom: 300 },
  ], { viewportTop: 100, scrollTop: 1600, atTail: false, suspended: true }), 0);

  // Clamped scroll compensation stays within valid scroll bounds.
  assert.equal(applyClampedScrollCompensation(100, -250, 2000), 0);
  assert.equal(applyClampedScrollCompensation(1900, 300, 2000), 2000);
  assert.equal(applyClampedScrollCompensation(1600, 320, 4000), 1920);
});

test("estimatePlanHeight distinguishes process, user, and assistant plans monotonically", () => {
  assert.ok(estimatePlanHeight("process") < estimatePlanHeight("user", 10));
  assert.ok(estimatePlanHeight("user", 10) < estimatePlanHeight("assistant", 10));
  assert.ok(estimatePlanHeight("assistant", 2000) > estimatePlanHeight("assistant", 20));
});

test("ChatWindow integrates zero-dependency viewport windowing while preserving minimap, search, restore, quote anchors, and async resize compensation", async () => {
  const source = (await readFile(new URL("../components/ChatWindow.tsx", import.meta.url), "utf8") + "\n" + await readFile(new URL("../components/chat-window/chat-render-plans.ts", import.meta.url), "utf8") + "\n" + await readFile(new URL("../components/chat-window/ChatWindowOverlays.tsx", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("../components/chat-window/useChatWindowScrollAndHistory.ts", import.meta.url), "utf8"));
  assert.match(source, /from "@\/lib\/chat-virtual-window"/);
  assert.match(source, /computeVirtualWindow\(/);
  assert.match(source, /data-virtual-placeholder="true"/);
  assert.match(source, /data-virtual-spacer="true"/);
  assert.match(source, /pinnedIndices: pinnedVirtualIndices/);
  assert.match(source, /computeScrollAnchorDelta\(/);
  assert.match(source, /computeAsyncResizeScrollDelta\(/);
  assert.match(source, /selectVisibleScrollAnchor\(/);
  assert.doesNotMatch(source, /@tanstack\/react-virtual|react-window|react-virtualized|react-virtuoso/);
});
