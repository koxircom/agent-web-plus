import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();

test("v1.30.18 defines unified .ag-topbar-popover surface and removes diagonal light-wash overlay", async () => {
  const [globalsCss, appStylesSrc] = await Promise.all([
    readFile(path.join(root, "app/globals.css"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellStyles.tsx"), "utf8"),
  ]);

  assert.match(globalsCss, /\.ag-topbar-popover \{[\s\S]*?border-radius: 14px;[\s\S]*?background: var\(--ow-menu-bg/);
  assert.match(globalsCss, /\.ag-topbar-popover-header \{[\s\S]*?display: flex;/);
  assert.match(globalsCss, /\.ag-topbar-popover-close \{[\s\S]*?border-radius: 8px;/);
  assert.doesNotMatch(appStylesSrc, /session-info-light-wash/);
  assert.doesNotMatch(appStylesSrc, /session-info-pop\b/);
});

test("v1.30.18 coordinates all topbar popovers exclusively via single portal shell and activeTopPanel", async () => {
  const [layoutSrc, topBarSrc, appShellSrc, modalsSrc, toolbarSrc] = await Promise.all([
    readFile(path.join(root, "components/app-shell/useAppShellLayoutAndPanels.ts"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellTopBar.tsx"), "utf8"),
    readFile(path.join(root, "components/AppShell.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellModals.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellToolbar.tsx"), "utf8"),
  ]);

  assert.match(layoutSrc, /computeTopbarPopoverRect/);
  assert.match(layoutSrc, /data-ag-topbar-popover="true"/);
  assert.match(layoutSrc, /data-topbar-panel-trigger/);
  assert.match(topBarSrc, /data-ag-topbar-popover="true"/);
  assert.match(topBarSrc, /createPortal\(unifiedPopover, document\.body\)/);
  assert.match(appShellSrc, /<SwarmPanel[\s\S]*?mode="inline"/);
  assert.match(topBarSrc, /<CheckpointRollbackModal[\s\S]*?presentation="topbar"/);
  assert.doesNotMatch(modalsSrc, /<SwarmPanel/);
  assert.doesNotMatch(modalsSrc, /<CheckpointRollbackModal/);
  assert.match(toolbarSrc, /data-topbar-panel-trigger="tasks"/);
  assert.match(toolbarSrc, /data-topbar-panel-trigger="checkpoints"/);
  assert.match(topBarSrc, /activeTopPanel === "tasks"/);
});

test("v1.30.18 upgrades SwarmPanel, CheckpointRollbackModal, Safety, and Git panels for topbar popover presentation", async () => {
  const [swarmSrc, swarmCss, cpSrc, cpCss, safetySrc, gitSrc] = await Promise.all([
    readFile(path.join(root, "components/SwarmPanel.tsx"), "utf8"),
    readFile(path.join(root, "app/swarm.css"), "utf8"),
    readFile(path.join(root, "components/CheckpointRollbackModal.tsx"), "utf8"),
    readFile(path.join(root, "app/checkpoint-ui.css"), "utf8"),
    readFile(path.join(root, "components/ToolSafetyModeMenu.tsx"), "utf8"),
    readFile(path.join(root, "components/GitDeliveryPanel.tsx"), "utf8"),
  ]);

  assert.match(swarmSrc, /mode\?: "drawer" \| "inline" \| "topbar"/);
  assert.match(swarmCss, /\.swarm-panel\.is-topbar \{/);
  assert.match(cpSrc, /presentation\?: "modal" \| "topbar"/);
  assert.match(cpSrc, /aria-modal=\{isTopbar \? undefined : true\}/);
  assert.match(cpCss, /\.cp-dialog\.is-topbar-popover \{/);
  assert.match(safetySrc, /renderMode\?: "standalone" \| "trigger" \| "panel"/);
  assert.match(safetySrc, /data-ag-topbar-popover="true"/);
  assert.match(gitSrc, /createPortal\(rawDrawerNode, document\.body\)/);
  assert.match(gitSrc, /ag-topbar-popover/);
});
