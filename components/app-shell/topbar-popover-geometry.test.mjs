import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { computeTopbarPopoverRect, TOPBAR_POPOVER_SPECS } = await jiti.import("./topbar-popover-geometry.ts");

test("compact menus anchor near trigger and stay inside column and viewport bounds", () => {
  const topBarRect = { top: 0, bottom: 40, left: 260, right: 1280, width: 1020 };
  const leftAnchor = { top: 6, bottom: 34, left: 310, right: 390, width: 80 };
  const agentsRect = computeTopbarPopoverRect({
    kind: "agents",
    topBarRect,
    anchorRect: leftAnchor,
    viewportWidth: 1280,
    viewportHeight: 800,
    isMobile: false,
  });
  assert.equal(agentsRect.tier, "compact");
  assert.equal(agentsRect.width, 400);
  assert.equal(agentsRect.top, 46);
  assert.equal(agentsRect.left, 310);

  const rightAnchor = { top: 6, bottom: 34, left: 1180, right: 1210, width: 30 };
  const safetyRect = computeTopbarPopoverRect({
    kind: "safety",
    topBarRect,
    anchorRect: rightAnchor,
    viewportWidth: 1280,
    viewportHeight: 800,
    isMobile: false,
  });
  assert.equal(safetyRect.tier, "compact");
  assert.equal(safetyRect.width, TOPBAR_POPOVER_SPECS.safety.desiredWidth);
  assert.ok(safetyRect.left + safetyRect.width <= 1280 - 8);
  assert.ok(safetyRect.left >= 260 + 8);
});

test("wide panels cap at <= 860px on desktop and avoid squeezing on narrow 760px foldable panes", () => {
  const desktop = computeTopbarPopoverRect({
    kind: "swarm",
    topBarRect: { top: 0, bottom: 40, left: 260, right: 1280, width: 1020 },
    anchorRect: { top: 6, bottom: 34, left: 520, right: 590, width: 70 },
    viewportWidth: 1280,
    viewportHeight: 800,
    isMobile: false,
  });
  assert.equal(desktop.tier, "wide");
  assert.equal(desktop.width, 840);
  assert.ok(desktop.left >= 268 && desktop.left + desktop.width <= 1272);

  // On 760px foldable with 260px sidebar open (topBarRect.width = 500), wide panels expand cleanly up to viewport - 16
  const foldable = computeTopbarPopoverRect({
    kind: "debug",
    topBarRect: { top: 0, bottom: 40, left: 260, right: 760, width: 500 },
    anchorRect: { top: 6, bottom: 34, left: 600, right: 628, width: 28 },
    viewportWidth: 760,
    viewportHeight: 844,
    isMobile: false,
  });
  assert.equal(foldable.width, 744);
  assert.equal(foldable.left, 8);
});

test("session info panel is narrower on desktop and centered on mobile; other mobile panels stay full-width", () => {
  const topBarRect = { top: 0, bottom: 40, left: 260, right: 1280, width: 1020 };
  const desktopSession = computeTopbarPopoverRect({
    kind: "session",
    topBarRect,
    anchorRect: { top: 6, bottom: 34, left: 1120, right: 1160, width: 40 },
    viewportWidth: 1280,
    viewportHeight: 800,
    isMobile: false,
  });
  assert.equal(desktopSession.width, 480);
  assert.ok(desktopSession.left >= 268 && desktopSession.left + desktopSession.width <= 1272);

  const mobileSession = computeTopbarPopoverRect({
    kind: "session",
    topBarRect: { top: 0, bottom: 36, left: 0, right: 390, width: 390 },
    anchorRect: { top: 0, bottom: 36, left: 320, right: 356, width: 36 },
    viewportWidth: 390,
    viewportHeight: 844,
    isMobile: true,
  });
  assert.equal(mobileSession.width, 340);
  assert.equal(mobileSession.left, 25);
  assert.equal(mobileSession.top, 42);
  assert.ok(mobileSession.maxHeight <= 844 - 42 - 12);

  const narrowSession = computeTopbarPopoverRect({
    kind: "session",
    topBarRect: { top: 0, bottom: 36, left: 0, right: 320, width: 320 },
    viewportWidth: 320,
    viewportHeight: 844,
    isMobile: true,
  });
  assert.equal(narrowSession.width, 304);
  assert.equal(narrowSession.left, 8);

  for (const kind of Object.keys(TOPBAR_POPOVER_SPECS)) {
    const rect = computeTopbarPopoverRect({
      kind,
      topBarRect: { top: 0, bottom: 36, left: 0, right: 390, width: 390 },
      anchorRect: { top: 0, bottom: 36, left: 320, right: 356, width: 36 },
      viewportWidth: 390,
      viewportHeight: 844,
      isMobile: true,
    });
    if (kind === "session") {
      assert.equal(rect.left, 25);
      assert.equal(rect.width, 340);
    } else {
      assert.equal(rect.left, 8);
      assert.equal(rect.width, 374);
    }
    assert.equal(rect.top, 42);
    assert.ok(rect.maxHeight <= 844 - 42 - 12);
  }
});
