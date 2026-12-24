import test from "node:test";
import assert from "node:assert/strict";
import { formatTokenNumber, applyEnhancementPanelFilter, renderFeatureToggle } from "./native-settings-ui-engine.ts";

test("formatTokenNumber formats millions, thousands, and integers concisely", () => {
  assert.equal(formatTokenNumber(0), "0");
  assert.equal(formatTokenNumber(-5), "0");
  assert.equal(formatTokenNumber(Number.NaN), "0");
  assert.equal(formatTokenNumber(420), "420");
  assert.equal(formatTokenNumber(2500), "2.5k");
  assert.equal(formatTokenNumber(1250000), "1.25M");
  assert.equal(formatTokenNumber(1250000000), "1.25B");
  assert.equal(formatTokenNumber(1250000000000), "1.25T");
});

test("renderFeatureToggle reflects plugin enabled state and sound preview button", () => {
  const html = renderFeatureToggle(
    { id: "session-attention-sound", name: "提示音", desc: "播放审批音" },
    false,
    () => true,
  );
  assert.match(html, /aria-checked="true"/);
  assert.match(html, /data-attention-sound-preview/);
});

test("applyEnhancementPanelFilter toggles visibility and result count", () => {
  const rows = [
    { getAttribute: () => "mod-a", hidden: false },
    { getAttribute: () => "mod-b", hidden: false },
  ];
  const buttons = [
    { getAttribute: () => "all", attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } },
    { getAttribute: () => "界面", attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } },
  ];
  const resultCount = { textContent: "" };
  const emptyState = { hidden: true };
  const panel = {
    querySelectorAll: (sel) => (sel === "[data-module-row]" ? rows : sel === "[data-plugin-category]" ? buttons : []),
    querySelector: (sel) => (sel === "[data-plugin-count]" ? resultCount : sel === "[data-plugin-empty]" ? emptyState : null),
  };
  const modules = [
    { id: "mod-a", name: "Alpha", desc: "First", category: "界面", features: [] },
    { id: "mod-b", name: "Beta", desc: "Second", category: "同步", features: [] },
  ];
  applyEnhancementPanelFilter(panel, {
    ENHANCEMENT_MODULES: modules,
    ENHANCEMENT_PLUGINS: [],
    enhancementPanelFilter: { query: "alpha", category: "all" },
    getEnhancementModule: (id) => modules.find((m) => m.id === id),
  });
  assert.equal(rows[0].hidden, false);
  assert.equal(rows[1].hidden, true);
  assert.equal(resultCount.textContent, "显示 1 / 2 个模块");
  assert.equal(emptyState.hidden, true);
});
