import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { computeTopbarPopoverRect, TOPBAR_POPOVER_SPECS } = await jiti.import("../components/app-shell/topbar-popover-geometry.ts");

test("v1.52.12: session info popover removes More info details and prunes copy/stat code", () => {
  const top = fs.readFileSync(path.resolve("components/app-shell/AppShellTopBar.tsx"), "utf8");
  assert.doesNotMatch(top, /session-info-more/);
  assert.doesNotMatch(top, /更多信息/);
  assert.doesNotMatch(top, /<details/);
  assert.doesNotMatch(top, /sessionRows|projectRows|messageRows|sessionInfoSection|projectInfoSection|copyButton/);
  assert.doesNotMatch(top, /copiedSessionField|handleCopySessionField|SessionCopyField/);
  assert.match(top, /translate\("session\.tokens"\)/);
  assert.match(top, /\.\.\.tokenRows,\s*\.\.\.extraTokenRows/);
  assert.doesNotMatch(top, /formatDuration|messageCountsScope/);

  const hook = fs.readFileSync(path.resolve("components/app-shell/useAppShellLayoutAndPanels.ts"), "utf8");
  assert.doesNotMatch(hook, /copiedSessionField|handleCopySessionField|SessionCopyField|copyText/);
  const app = fs.readFileSync(path.resolve("components/AppShell.tsx"), "utf8");
  assert.doesNotMatch(app, /copiedSessionField|handleCopySessionField/);
  const helpers = fs.readFileSync(path.resolve("components/app-shell/app-shell-helpers.ts"), "utf8");
  assert.doesNotMatch(helpers, /SessionCopyField/);
});

test("v1.52.12: session panel width is 480px desktop and 340px centered mobile, other panels unchanged", () => {
  assert.equal(TOPBAR_POPOVER_SPECS.session.desiredWidth, 480);
  assert.equal(TOPBAR_POPOVER_SPECS.session.mobileDesiredWidth, 340);
  const desktop = computeTopbarPopoverRect({
    kind: "session",
    topBarRect: { top: 0, bottom: 40, left: 260, right: 1280, width: 1020 },
    anchorRect: { top: 6, bottom: 34, left: 1120, right: 1160, width: 40 },
    viewportWidth: 1280,
    viewportHeight: 800,
    isMobile: false,
  });
  assert.equal(desktop.width, 480);
  assert.ok(desktop.left >= 268 && desktop.left + desktop.width <= 1272);

  const mobile = computeTopbarPopoverRect({
    kind: "session",
    topBarRect: { top: 0, bottom: 36, left: 0, right: 390, width: 390 },
    anchorRect: { top: 0, bottom: 36, left: 320, right: 356, width: 36 },
    viewportWidth: 390,
    viewportHeight: 844,
    isMobile: true,
  });
  assert.equal(mobile.width, 340);
  assert.equal(mobile.left, 25);
  assert.ok(mobile.left >= 8 && mobile.left + mobile.width <= 390 - 8);

  const narrow = computeTopbarPopoverRect({
    kind: "session",
    topBarRect: { top: 0, bottom: 36, left: 0, right: 320, width: 320 },
    viewportWidth: 320,
    viewportHeight: 844,
    isMobile: true,
  });
  assert.equal(narrow.width, 304);
  assert.equal(narrow.left, 8);

  const tasks = computeTopbarPopoverRect({
    kind: "tasks",
    topBarRect: { top: 0, bottom: 36, left: 0, right: 390, width: 390 },
    viewportWidth: 390,
    viewportHeight: 844,
    isMobile: true,
  });
  assert.equal(tasks.width, 374);
  assert.equal(tasks.left, 8);
});
