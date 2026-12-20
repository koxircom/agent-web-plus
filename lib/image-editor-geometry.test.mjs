import test from "node:test";
import assert from "node:assert/strict";
import {
  hasMinimumRectDrag,
  normalizeRect,
  pointFromClient,
  visibleLineWidthToCanvasUnits,
} from "./image-editor-geometry.ts";

test("pointFromClient maps display coordinates to intrinsic canvas units", () => {
  assert.deepEqual(
    pointFromClient(300, 150, { left: 100, top: 50, width: 400, height: 200 }, { width: 800, height: 400 }),
    { x: 400, y: 200 },
  );
});

test("pointFromClient clamps to the image bounds and handles degenerate geometry", () => {
  const bounds = { left: 10, top: 20, width: 0, height: -1 };
  const canvas = { width: 200, height: 100 };
  assert.deepEqual(pointFromClient(9, 19, bounds, canvas), { x: 0, y: 0 });
  assert.deepEqual(pointFromClient(11, 21, bounds, canvas), { x: 200, y: 100 });
  assert.deepEqual(pointFromClient(Number.NaN, Number.POSITIVE_INFINITY, bounds, canvas), { x: 0, y: 100 });
  assert.deepEqual(pointFromClient(30, 30, bounds, { width: 0, height: -2 }), { x: 0, y: 0 });
});

test("normalizeRect supports reverse drags and clips both corners to intrinsic canvas bounds", () => {
  const canvas = { width: 100, height: 80 };
  assert.deepEqual(normalizeRect({ x: 90, y: 70 }, { x: 10, y: 20 }, canvas), {
    x: 10, y: 20, w: 80, h: 50,
  });
  assert.deepEqual(normalizeRect({ x: -5, y: 90 }, { x: 10, y: 20 }, canvas), {
    x: 0, y: 20, w: 10, h: 60,
  });
  assert.deepEqual(normalizeRect({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, { x: 4, y: 5 }, canvas), {
    x: 0, y: 0, w: 4, h: 5,
  });
});

test("hasMinimumRectDrag keeps the four CSS-pixel threshold on both axes", () => {
  const bounds = { width: 400, height: 200 };
  const canvas = { width: 800, height: 400 };
  assert.equal(hasMinimumRectDrag({ x: 0, y: 0 }, { x: 8, y: 8 }, bounds, canvas), true);
  assert.equal(hasMinimumRectDrag({ x: 0, y: 0 }, { x: 7.99, y: 8 }, bounds, canvas), false);
  assert.equal(hasMinimumRectDrag({ x: 0, y: 0 }, { x: 8, y: 7.99 }, bounds, canvas), false);
  assert.equal(hasMinimumRectDrag({ x: 0, y: 0 }, { x: 800, y: 400 }, bounds, { width: 0, height: 400 }), false);
});

test("visibleLineWidthToCanvasUnits preserves screen-pixel width across canvas scales", () => {
  assert.equal(visibleLineWidthToCanvasUnits(4, 800, 1600), 8);
  assert.equal(visibleLineWidthToCanvasUnits(0.25, 800, 1600), 1);
  assert.equal(visibleLineWidthToCanvasUnits(4, 0, 1600), 4);
  assert.equal(visibleLineWidthToCanvasUnits(4, 800, 0), 4);
  assert.equal(visibleLineWidthToCanvasUnits(Number.NaN, 800, 1600), 2);
});
