import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const { drawEditorMark } = await createJiti(import.meta.url).import("./image-editor-render.ts");

function contextFixture() {
  const calls = [];
  const ctx = { calls, strokeStyle: "before", lineWidth: 2, lineCap: "butt", lineJoin: "miter" };
  let previous;
  ctx.save = () => { previous = [ctx.strokeStyle, ctx.lineWidth, ctx.lineCap, ctx.lineJoin]; };
  ctx.restore = () => { [ctx.strokeStyle, ctx.lineWidth, ctx.lineCap, ctx.lineJoin] = previous; };
  ctx.beginPath = () => calls.push(["begin"]);
  ctx.moveTo = (x, y) => calls.push(["move", x, y]);
  ctx.lineTo = (x, y) => calls.push(["line", x, y]);
  ctx.stroke = () => calls.push(["stroke", ctx.strokeStyle, ctx.lineWidth, ctx.lineCap, ctx.lineJoin]);
  ctx.strokeRect = (x, y, w, h) => calls.push(["rect", x, y, w, h, ctx.strokeStyle, ctx.lineWidth]);
  return ctx;
}

test("pen strokes preserve points and scale visible width to image pixels", () => {
  const ctx = contextFixture();
  drawEditorMark(ctx, { type: "pen", points: [{ x: 10, y: 20 }, { x: 40, y: 60 }], color: "red", lineWidth: 4 }, 1200, 300);
  assert.deepEqual(ctx.calls, [["begin"], ["move", 10, 20], ["line", 40, 60], ["stroke", "red", 16, "round", "round"]]);
  assert.equal(ctx.strokeStyle, "before");
  assert.equal(ctx.lineWidth, 2);
});

test("a single pen point remains visible and empty strokes do nothing", () => {
  const ctx = contextFixture();
  drawEditorMark(ctx, { type: "pen", points: [], color: "red", lineWidth: 4 }, 100, 100);
  assert.deepEqual(ctx.calls, []);
  drawEditorMark(ctx, { type: "pen", points: [{ x: 1, y: 2 }], color: "blue", lineWidth: 4 }, 100, 100);
  assert.deepEqual(ctx.calls, [["begin"], ["move", 1, 2], ["line", 1.01, 2.01], ["stroke", "blue", 4, "round", "round"]]);
});

test("rectangle direction and minimum rendered width are preserved", () => {
  const ctx = contextFixture();
  drawEditorMark(ctx, { type: "rect", start: { x: 80, y: 90 }, end: { x: 30, y: 10 }, color: "white", lineWidth: 0.1 }, 100, 500);
  assert.deepEqual(ctx.calls, [["rect", 80, 90, -50, -80, "white", 1]]);
  assert.equal(ctx.lineWidth, 2);
});
