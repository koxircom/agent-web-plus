import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();

test("v1.30.20+ puts topbar secondary actions into the ⋮ menu beside the file panel toggle", async () => {
  const [globalsCss, topBarSrc, overflowMenuSrc, toolbarSrc, gitPanelSrc] = await Promise.all([
    readFile(path.join(root, "app/globals.css"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellTopBar.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/TopbarOverflowMenu.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellToolbar.tsx"), "utf8"),
    readFile(path.join(root, "components/GitDeliveryPanel.tsx"), "utf8"),
  ]);

  assert.match(globalsCss, /\.ag-topbar-bar \{[\s\S]*?overflow: hidden;/);
  assert.doesNotMatch(globalsCss, /\.ag-topbar-bar \{[\s\S]*?overflow-x: auto;/);
  assert.match(globalsCss, /\.ag-topbar-overflow-menu \{/);
  assert.match(globalsCss, /\.ag-topbar-overflow-item \{/);

  assert.match(overflowMenuSrc, /data-topbar-overflow-trigger="true"/);
  assert.match(overflowMenuSrc, /data-topbar-overflow-menu="true"/);
  assert.match(overflowMenuSrc, /<circle cx="12" cy="5\.5"/);
  assert.match(overflowMenuSrc, /<circle cx="12" cy="18\.5"/);
  assert.match(overflowMenuSrc, /createPortal\(/);

  assert.doesNotMatch(topBarSrc, /computeTopbarOverflow\(/);
  assert.match(topBarSrc, /<TopbarOverflowButton[\s\S]*?renderMainFileToggle\(false\)/);
  assert.match(topBarSrc, /desktopMenuIds/);
  assert.match(toolbarSrc, /buildOverflowItems/);
  assert.match(gitPanelSrc, /if \(variant === "topbar" && hideTrigger\) \{\s*return <>\{drawerNode\}<\/>;/);
});
