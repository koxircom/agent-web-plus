import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  settingsExtensionRegistry,
  isExtensionEnabled,
  LEGACY_SETTINGS_EXTENSIONS,
} = await jiti.import("./settings-extensions.ts");

test("native double-click dispatch preserves one action owner and unregisters safely", () => {
  let calls = 0;
  assert.equal(settingsExtensionRegistry.invokeTabAction("models"), false);
  const releaseOld = settingsExtensionRegistry.registerTabAction("models", () => { calls += 100; });
  const releaseCurrent = settingsExtensionRegistry.registerTabAction("models", () => { calls++; });
  releaseOld();
  assert.equal(settingsExtensionRegistry.invokeTabAction("models"), true);
  assert.equal(calls, 1);
  releaseCurrent();
  assert.equal(settingsExtensionRegistry.invokeTabAction("models"), false);
});

test("isExtensionEnabled checks canonical metadata for settings tabs", () => {
  assert.equal(LEGACY_SETTINGS_EXTENSIONS.some((e) => e.id === "notifications"), false);
  assert.equal(LEGACY_SETTINGS_EXTENSIONS.some((e) => e.id === "tags"), false);

  const enhancementsDef = LEGACY_SETTINGS_EXTENSIONS.find((e) => e.id === "enhancements");
  assert.equal(isExtensionEnabled(enhancementsDef), true);

  const archivedDef = LEGACY_SETTINGS_EXTENSIONS.find((e) => e.id === "archived");
  const archivedDisabled = (key) => key === "pi-enh-settings-v1"
    ? JSON.stringify({ features: { "session-pin-archive": { enabled: false } } }) : null;
  assert.equal(isExtensionEnabled(archivedDef, archivedDisabled), false);

  const usageDef = LEGACY_SETTINGS_EXTENSIONS.find((e) => e.id === "usage");
  const usageDisabled = (key) => key === "pi-enh-settings-v1"
    ? JSON.stringify({ features: { "usage-cost-dashboard": { enabled: false } } }) : null;
  assert.equal(isExtensionEnabled(usageDef, usageDisabled), false);
});

test("notifyPreferencesChanged notifies subscribers and dispatches pi-enh-settings-changed", () => {
  const prevWin = globalThis.window;
  const events = [];
  globalThis.window = {
    dispatchEvent(event) {
      events.push(event.type);
      return true;
    },
  };
  let listenerCalls = 0;
  const release = settingsExtensionRegistry.subscribePreferences(() => {
    listenerCalls += 1;
  });
  try {
    settingsExtensionRegistry.notifyPreferencesChanged({ schemaVersion: 1 });
    assert.equal(listenerCalls, 1);
    assert.deepEqual(events, ["pi-enh-settings-changed"]);
  } finally {
    release();
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test("shortcut snapshots normalize ids and preserve identity across equal syncs", () => {
  const r = settingsExtensionRegistry;
  r.setSidebarShortcuts(null);
  let notifications = 0;
  const release = r.subscribeSidebarShortcuts(() => notifications++);
  r.setSidebarShortcuts([{ id: "settings", label: "常规" }, { id: "general", label: "duplicate" }, { id: "bad", label: "ignored" }]);
  const first = r.getSidebarShortcuts();
  assert.deepEqual(first, [{ id: "general", label: "常规" }]);
  r.setSidebarShortcuts([{ id: "general", label: "常规" }]);
  assert.equal(r.getSidebarShortcuts(), first);
  assert.equal(notifications, 1);
  r.setSidebarShortcuts([{ id: "models", label: "模型" }]);
  assert.equal(notifications, 2);
  r.setSidebarShortcuts(null);
  assert.equal(r.getSidebarShortcuts(), null);
  assert.equal(notifications, 3);
  release();
});
