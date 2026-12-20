import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const glass = fs.readFileSync(new URL("../hooks/useLiquidGlassMenu.ts", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../app/liquid-glass.css", import.meta.url), "utf8");
const srm = fs.readFileSync(new URL("../components/SessionRowMenu.tsx", import.meta.url), "utf8");

test("mobile touch scrubbing preserves full damped float amplitude and spring feel", () => {
  assert.match(glass, /const amp = floatAmplitude;/);
  assert.match(glass, /const HOLD_TO_SCRUB_MS = 90;/);
  assert.ok(glass.includes("updatePanelNudge(event.clientY, true);"), "Touch drag must nudge panel immediately");
  assert.match(css, /transform 115ms cubic-bezier\(0\.22, 1\.18, 0\.36, 1\)/);
  assert.match(css, /translate 210ms cubic-bezier\(0\.22, 1\.24, 0\.36, 1\) !important;/);
});

test("SessionRowMenu reserves 8px float headroom so bottom rows retain full damped float", () => {
  assert.ok(srm.includes("const FLOAT_HEADROOM = 8;"));
  assert.ok(srm.includes("height - clampedHeight >= (MENU_VIEWPORT_MARGIN + FLOAT_HEADROOM) * 2"));
  assert.ok(srm.includes("const childHeadroom = height - childHeight >= (MENU_VIEWPORT_MARGIN + 8) * 2 ? 8 : 0;"));
});
