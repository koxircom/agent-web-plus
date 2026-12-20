import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { computeTagsPopoverPosition } = await jiti.import(
  "./NativeSessionTagsPopover.tsx",
);

test("computeTagsPopoverPosition prefers right side, falls back left, and clamps within viewport", () => {
  const vp = { left: 0, top: 0, width: 800, height: 600 };

  const right = computeTagsPopoverPosition(
    220,
    240,
    vp,
    { left: 50, right: 180, top: 100, width: 130 },
  );
  assert.equal(right.left, 182);
  assert.equal(right.top, 96);

  const flipLeft = computeTagsPopoverPosition(
    220,
    240,
    vp,
    { left: 600, right: 780, top: 500, width: 180 },
  );
  assert.equal(flipLeft.left, 378);
  assert.equal(flipLeft.top, 352);
});
