import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  createPluginRegistryController,
  ENHANCEMENT_SETTINGS_STORAGE_KEY,
} = await jiti.import("../../lib/enhancement-preferences-store.ts");
const { settingsExtensionRegistry } = await jiti.import("../../lib/settings-extensions.ts");

const tabSource = await readFile(new URL("./EnhancementsSettingsTab.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("./EnhancementsSettingsTab.module.css", import.meta.url), "utf8");

test("EnhancementsSettingsTab uses native plugin registry, enhancement-state persistence, and HTTP-LAN-safe fallbacks", () => {
  assert.match(tabSource, /from "@\/lib\/enhancement-preferences-store"/);
  assert.match(tabSource, /from "\.\/EnhancementsSettingsTab\.module\.css"/);
  assert.match(tabSource, /\/api\/enhancement-state\/operations/);
  assert.match(tabSource, /preferences_snapshot/);
  assert.match(tabSource, /settingsExtensionRegistry\.notifyPreferencesChanged/);
  assert.doesNotMatch(
    tabSource,
    /__PI_ENH_SET_PLUGIN__|__PI_WEB_SETTINGS_NATIVE__|__PI_ENH_PANEL_HELPERS__|__PI_ENH_SYNC_MANIFEST_PINNED__/,
  );

  // Guarded UUID & clipboard for non-secure HTTP LAN contexts
  assert.match(tabSource, /window\.isSecureContext/);
  assert.match(tabSource, /document\.execCommand\("copy"\)/);
  assert.match(tabSource, /typeof globalThis\.crypto\.randomUUID === "function"/);
  assert.match(cssSource, /:global\(html\.dark\)/);
});

test("plugin toggle writes pi-enh-settings-v1 and notifies pi-enh-settings-changed listeners", () => {
  const store = new Map();
  const prevWin = globalThis.window;
  const events = [];
  globalThis.window = {
    dispatchEvent(ev) {
      events.push(ev.type);
      return true;
    },
  };
  try {
    const controller = createPluginRegistryController({
      storageGet: (k) => store.get(k) ?? null,
      storageSet: (k, v) => store.set(k, v),
      onSettingsChange: (cfg) => settingsExtensionRegistry.notifyPreferencesChanged(cfg),
    });

    assert.equal(controller.isPluginEnabled("usage-cost-dashboard"), true);
    controller.setPluginEnabled("usage-cost-dashboard", false);
    assert.equal(controller.isPluginEnabled("usage-cost-dashboard"), false);
    const saved = JSON.parse(store.get(ENHANCEMENT_SETTINGS_STORAGE_KEY));
    assert.equal(saved.features["usage-cost-dashboard"].enabled, false);
    assert.ok(events.includes("pi-enh-settings-changed"));
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});
