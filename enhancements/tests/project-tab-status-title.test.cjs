"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");
const moduleDir = path.join(root, "modules");
const modules = fs.readdirSync(moduleDir)
  .filter(name => /^0[1-8]-.*\.js$/.test(name))
  .map(name => [name, fs.readFileSync(path.join(moduleDir, name), "utf8")]);
const shell = fs.readFileSync(path.join(root, "../components/AppShell.tsx"), "utf8");

test("native AppShell alone writes the title and preserves the explicit extension request", () => {
  for (const [name, source] of modules) {
    assert.doesNotMatch(source, /document\s*\.\s*title\s*=|document\s*\[\s*["']title["']\s*\]\s*=/, name);
    assert.doesNotMatch(source, /Object\.defineProperty\(document,\s*["']title["']|new MutationObserver\(cleanDomTitle\)/, name);
    assert.doesNotMatch(source, /__PI_ENH_COMPOSE_WINDOW_TITLE__|applyProjectStatusTitle|startAttentionTitleAlert|stopAttentionTitleAlert/, name);
  }
  assert.match(shell, /formatBrowserTabTitle\(browserTabAppearance/);
  assert.match(shell, /document\.title\s*=\s*customBrowserTabTitle/);
  assert.match(shell, /document\.title\s*=\s*requestedBase/);
  assert.match(shell, /window\.addEventListener\("pi-enh-title-change",\s*syncWindowTitle\)/);
  assert.match(shell, /window\.removeEventListener\("pi-enh-title-change",\s*syncWindowTitle\)/);
  assert.doesNotMatch(shell, /composeEnhancementWindowTitle|__PI_ENH_COMPOSE_WINDOW_TITLE__/);
});

test("old enhanced favicon writer, timer and DOM ownership are retired", () => {
  for (const [name, source] of modules) {
    assert.doesNotMatch(source, /buildStatusSpinnerSvg|syncProjectStatusFavicon|restoreOriginalFavicon|refreshProjectStatusFavicon|restoreStatusIconTimer|projectStatusOriginalIcons|data-pi-enh-status-favicon/, name);
  }
  const hook = fs.readFileSync(path.join(root, "../hooks/useTabFavicon.ts"), "utf8");
  assert.match(hook, /mountTabFavicon\(engine, document, window, logoColor\)/);
  assert.match(hook, /deriveNativeTabStatus\(envelope, engine, activeCwd, selectedSessionId\)/);
  assert.match(hook, /icon\.dispose\(\)/);
});
