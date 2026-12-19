import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  quickActionsSyncLabel,
  renderQuickActionsEditor,
  updateSyncCardView,
  installNativeEnhancementsPanelHelpers,
} = await jiti.import("./native-enhancements-panel-helpers.ts");

test("renderQuickActionsEditor renders actions safely with escaped HTML and sync label", () => {
  assert.equal(quickActionsSyncLabel("dirty"), "本地有修改，尚未同步");
  assert.equal(quickActionsSyncLabel("synced"), "已同步到 AI");

  const html = renderQuickActionsEditor(false, {
    syncStatus: "dirty",
    maxItems: 12,
    actions: [
      {
        id: "qa-1",
        label: "Deploy <prod>",
        message: "Run \"deploy\"",
        condition: "when ready & safe",
        mode: "send",
        priority: 100,
        enabled: true,
      },
    ],
  });
  assert.match(html, /Deploy &lt;prod&gt;/);
  assert.match(html, /Run &quot;deploy&quot;/);
  assert.match(html, /本地有修改，尚未同步/);
  assert.match(html, /1\/12 项/);
});

test("updateSyncCardView and installNativeEnhancementsPanelHelpers update DOM cleanly", async () => {
  const nodes = new Map([
    ["[data-sync-badge]", { textContent: "", setAttribute(k, v) { this[k] = v; } }],
    ["[data-sync-source-detail]", { textContent: "" }],
    ["[data-sync-target-detail]", { textContent: "" }],
    ["[data-sync-windows-detail]", { textContent: "" }],
    ["[data-sync-mac-detail]", { textContent: "" }],
    ['[data-sync-action="sync"]', { disabled: false, innerHTML: "", title: "" }],
    ['[data-sync-action="rollback"]', { disabled: false, title: "" }],
  ]);
  const card = { querySelector: (sel) => nodes.get(sel) || null };

  await updateSyncCardView(card, { ok: false, message: "离线测试" });
  assert.equal(nodes.get("[data-sync-badge]")["data-state"], "DISCONNECTED");
  assert.equal(nodes.get('[data-sync-action="sync"]').disabled, true);

  await updateSyncCardView(card, {
    ok: true,
    isFullySynced: true,
    sourceVersion: "1.15.0",
    colleague: { version: "1.15.0", isSynced: true, backups: ["b1"] },
    windows: { online: true, version: "1.15.0", isSynced: true, backups: [] },
    mac: { online: false },
  });
  assert.equal(nodes.get("[data-sync-badge]")["data-state"], "SYNCED");
  assert.match(nodes.get("[data-sync-badge]").textContent, /Mac 待机/);
  assert.equal(nodes.get('[data-sync-action="rollback"]').disabled, false);

  const prevWindow = globalThis.window;
  globalThis.window = {};
  try {
    const api = installNativeEnhancementsPanelHelpers();
    assert.equal(globalThis.window.__PI_ENH_PANEL_HELPERS__, api);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
