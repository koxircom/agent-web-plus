import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("globals.css suppresses browser/custom focus outlines while excluding composer and directory-picker", () => {
  const globals = read("app/globals.css");
  assert.match(globals, /v1\.30\.8: Suppress thick browser\/custom focus outlines/);
  assert.match(globals, /:not\(\.chat-composer-card\):not\(\.chat-composer-card \*\):not\(\.directory-picker-entry\)[\s\S]*?outline:\s*none !important;/);
  assert.match(globals, /\.ow-topbar-btn:focus,\s*\.ow-topbar-btn:focus-visible\s*\{\s*outline:\s*none;\s*\}/);
  assert.doesNotMatch(globals, /\.ow-sidebar-action-btn:focus-visible\s*\{[^}]*outline:\s*2px/);
  assert.doesNotMatch(globals, /\.ow-safety-menu-item:focus-visible\s*\{[^}]*outline:\s*2px/);
});

test("component stylesheets do not paint thick 2px focus outlines on clicked controls", () => {
  const checkpointCss = read("app/checkpoint-ui.css");
  const swarmCss = read("app/swarm.css");
  const usageCss = read("components/NativeTurnUsage.css");
  const settingsCss = read("app/settings.css");
  const queueCss = read("components/ComposerQueue.css");

  assert.doesNotMatch(checkpointCss, /\.cp-btn:focus-visible\s*\{[^}]*outline:\s*2px/);
  assert.doesNotMatch(checkpointCss, /\.durable-banner-btn:focus-visible\s*\{[^}]*outline:\s*2px/);
  assert.doesNotMatch(swarmCss, /\.swarm-btn:focus-visible\s*\{[^}]*outline:\s*2px/);
  assert.doesNotMatch(usageCss, /\.native-turn-usage-trigger:focus-visible\s*\{[^}]*outline:\s*2px/);
  assert.doesNotMatch(settingsCss, /\.settings-theme-option:has\(input:focus-visible\)\s*\{[^}]*outline:\s*2px/);
  assert.doesNotMatch(settingsCss, /\.settings-send-mode-option:has\(input:focus-visible\)\s+\.settings-send-mode-label\s*\{[^}]*outline:\s*2px/);
  assert.doesNotMatch(queueCss, /\.pi-enh-queue-panel button:focus-visible\s*\{[^}]*outline:\s*2px/);
});

test("ToolSafetyModeMenu only restores focus on keyboard click (event.detail === 0)", () => {
  const src = read("components/ToolSafetyModeMenu.tsx");
  assert.match(src, /if \(event\.detail === 0\)\s*\{\s*triggerRef\.current\?\.focus\(\{ preventScroll: true \}\);\s*\}/);
});
