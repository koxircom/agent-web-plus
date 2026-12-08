import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("globals.css uses monochrome white/charcoal primary accent tokens while preserving composer pins", () => {
  const globals = read("app/globals.css");
  assert.match(globals, /:root,\s*\[data-theme="light"\]\s*\{[\s\S]*?--accent:\s*#18181b;[\s\S]*?--accent-contrast:\s*#ffffff;/);
  assert.match(globals, /html\.dark,\s*\[data-theme="dark"\]\s*\{[\s\S]*?--accent:\s*#f4f4f5;[\s\S]*?--accent-contrast:\s*#111111;[\s\S]*?--ow-safety-readonly-fg:\s*var\(--accent\);/);
  assert.match(globals, /html\[data-theme="black"\],\s*\[data-theme="black"\]\s*\{[\s\S]*?--accent:\s*#ffffff;[\s\S]*?--accent-contrast:\s*#0a0a0a;/);
  assert.match(globals, /html\.dark:not\(\[data-theme="black"\]\):not\(\[data-theme="pine"\]\) \.chat-composer-card,[\s\S]*?--accent:\s*#a4c2f4;/);
});

test("status dots, timers, and primary buttons drop legacy hardcoded blues and preserve contrast", () => {
  const fileExplorer = read("components/FileExplorer.tsx");
  const sidebarPrim = read("components/session-sidebar/SessionSidebarPrimitives.tsx");
  const diffView = read("components/file-viewer/DiffViewSection.tsx");
  const multiDiff = read("components/GitMultiDiffModal.tsx");
  const gitDelivery = read("components/GitDeliveryPanel.tsx");
  const enhCss = read("app/enhancements.css");

  assert.doesNotMatch(fileExplorer, /background:\s*"#3b82f6"/);
  assert.match(fileExplorer, /background:\s*"var\(--accent\)"/);
  assert.doesNotMatch(sidebarPrim, /running:\s*"#60a5fa"/);
  assert.match(sidebarPrim, /running:\s*"var\(--accent\)"/);
  assert.doesNotMatch(diffView, /background:\s*"var\(--accent\)",\s*color:\s*"#fff"/);
  assert.match(diffView, /background:\s*"var\(--accent\)",\s*color:\s*"var\(--accent-contrast\)"/);
  assert.doesNotMatch(multiDiff, /background:\s*"var\(--accent\)",\s*color:\s*"#fff"/);
  assert.match(multiDiff, /background:\s*"var\(--accent\)",\s*color:\s*"var\(--accent-contrast\)"/);
  assert.doesNotMatch(gitDelivery, /background:[\s\S]{0,80}var\(--accent\)[\s\S]{0,80}color:[\s\S]{0,60}"#fff"/);
  assert.match(gitDelivery, /color: quickAction\.disabled \? "var\(--text-dim\)" : "var\(--accent-contrast\)"/);
  assert.match(enhCss, /\.pi-enh-model-dot\s*\{[\s\S]*?background:\s*var\(--accent\);/);
  assert.match(enhCss, /\.pi-enh-usage-sync-btn\s*\{[\s\S]*?background:\s*var\(--ow-cta-bg,\s*var\(--accent\)\);/);
  assert.match(enhCss, /v1\.30\.9: Monochrome white overrides for inline usage-panel accents/);
});
