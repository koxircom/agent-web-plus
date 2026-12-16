import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();

test("v1.30.5 fixes batch-select bridges, prevents modal remount, aligns Branches, and keeps monochrome Open WebUI polish", async () => {
  const [composerBridgeSrc, modalsSrc, branchSrc, globalsCss, settingsCss] = await Promise.all([
    readFile(path.join(root, "lib/session-row-menu-actions.ts"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellModals.tsx"), "utf8"),
    readFile(path.join(root, "components/BranchNavigator.tsx"), "utf8"),
    readFile(path.join(root, "app/globals.css"), "utf8"),
    readFile(path.join(root, "app/settings.css"), "utf8"),
  ]);

  // BUG #6: batch selection runtime exposes all three required getter globals
  assert.match(composerBridgeSrc, /case "IS_SESSION_BATCH_MODE":/);
  assert.match(composerBridgeSrc, /case "IS_SESSION_BATCH_BUSY":/);
  assert.match(composerBridgeSrc, /case "GET_SELECTED_BATCH_SESSION_IDS":/);

  // BUG #1: modal hosts never import next/dynamic wrappers that alternate component type mid-open
  assert.match(modalsSrc, /useState\(\(\) => getResolvedSettingsPanel\(\)\)/);
  assert.match(modalsSrc, /useState\(\(\) => getResolvedAccountPermissionsModal\(\)\)/);
  assert.doesNotMatch(modalsSrc, /\bResolvedSettingsPanel\b/);
  assert.doesNotMatch(modalsSrc, /\bResolvedAccountPermissionsModal\b/);

  // BUG #2: inline BranchNavigator container aligns center
  assert.match(branchSrc, /alignItems: "center"/);

  // BUG #3: compact 26px sidebar action buttons & tightened header action gap
  assert.match(globalsCss, /\.ow-sidebar-action-btn \{[\s\S]*?width: 26px;[\s\S]*?height: 26px;/);
  assert.match(globalsCss, /\.pi-native-sidebar-header-actions \{[\s\S]*?gap: 2px;/);

  // BUG #5: monochrome settings slider & collaboration status badge
  assert.match(settingsCss, /\.settings-chat-range-control input\[type="range"\] \{[\s\S]*?accent-color: var\(--ow-cta-bg/);
  assert.doesNotMatch(settingsCss, /\.settings-collaboration-status-badge\.is-held \{[\s\S]*?#2563eb/);
});
