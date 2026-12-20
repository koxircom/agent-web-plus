import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  ENHANCEMENT_PLUGINS,
  ENHANCEMENT_MODULES,
  createPluginRegistryController,
  syncSessionItemCompact,
  getSearchTagFilterState,
  setSearchTagFilter,
} = await jiti.import("./enhancement-preferences-store.ts");

test("plugin registry controller normalizes defaults, preserves unknown keys, and tracks module/feature toggles", () => {
  const store = new Map();
  let syncCalls = 0;
  let lruCalls = 0;
  const stateEvents = [];
  const ctrl = createPluginRegistryController({
    storageGet: (k) => store.get(k) ?? null,
    storageSet: (k, v) => store.set(k, String(v)),
    syncPanelControls: () => {
      syncCalls += 1;
    },
    enforceCacheLru: () => {
      lruCalls += 1;
    },
    onPluginStateChanged: (id, enabled) => stateEvents.push({ id, enabled }),
  });

  assert.ok(ENHANCEMENT_PLUGINS.length >= 75);
  assert.ok(ENHANCEMENT_MODULES.length >= 10);

  const initialRaw = JSON.stringify({
    modules: { "background-attention": { enabled: false } },
    features: { "session-attention-desktop": { enabled: false }, "turn-number-indicator": { enabled: true } },
    settings: { "minimap-full-nav": { initialTurns: 12, stepTurns: 7 } },
    unknown: { preserved: true },
  });
  store.set("pi-enh-settings-v1", initialRaw);

  const cfg = ctrl.getEnhancementConfig();
  assert.deepEqual(cfg.unknown, { preserved: true });
  assert.equal(ctrl.isPluginEnabled("session-attention-desktop"), false);
  assert.equal(ctrl.getPluginSetting("minimap-full-nav", "initialTurns"), 12);
  assert.equal(store.get("pi-enh-settings-v1"), initialRaw, "reading preserves raw storage bytes");

  ctrl.setPluginSetting("session-memory-cache", "maxSessions", 250);
  assert.equal(ctrl.getPluginSetting("session-memory-cache", "maxSessions"), 100);
  assert.equal(lruCalls, 1);

  ctrl.toggleModuleFromPanel("background-attention");
  assert.equal(ctrl.isModuleEnabled("background-attention"), true);
  assert.ok(syncCalls >= 2);
  assert.ok(stateEvents.length >= 1);
});

test("compact session mode and search tag filter helpers behave deterministically", () => {
  const cls = new Set();
  const fakeDoc = { documentElement: { classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c) } } };
  syncSessionItemCompact({ doc: fakeDoc, isPluginEnabled: () => true, isSearchOpen: () => false });
  assert.equal(cls.has("pi-enh-session-compact-active"), true);
  syncSessionItemCompact({ doc: fakeDoc, isPluginEnabled: () => true, isSearchOpen: () => true });
  assert.equal(cls.has("pi-enh-session-compact-active"), false);

  let active = null;
  let dispatched = 0;
  setSearchTagFilter("tag-1", {
    getActiveTagId: () => active,
    setActiveTagId: (v) => {
      active = v;
    },
    win: {
      dispatchEvent: () => {
        dispatched += 1;
      },
    },
  });
  assert.equal(active, "tag-1");
  assert.equal(
    getSearchTagFilterState({ activeTagId: active, readTags: () => [{ id: "tag-1", name: "Urgent" }] }).activeTag.name,
    "Urgent",
  );
  setSearchTagFilter("tag-1", {
    getActiveTagId: () => active,
    setActiveTagId: (v) => {
      active = v;
    },
    win: {
      dispatchEvent: () => {
        dispatched += 1;
      },
    },
  });
  assert.equal(active, null);
  assert.equal(dispatched, 2);
});
