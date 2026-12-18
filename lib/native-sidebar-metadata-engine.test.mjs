import test from "node:test";
import assert from "node:assert/strict";
import {
  collectModelScopeWarningPatterns,
  computeOdooAddonsSessionsSignature,
  isConfirmedOdooAddonStatus,
  normalizeSessionOdooAddonItems,
  saveSessionTagsBackupSnapshotIfNeeded,
  runPluginStateChanged,
  resetSidebarMetadataEngineForTest,
} from "./native-sidebar-metadata-engine.ts";

test("collectModelScopeWarningPatterns extracts provider and strips reasoning suffix", () => {
  const cards = [
    { textContent: 'Model scope warning: No models match pattern "anthropic/claude-opus-4-5:high".' },
    { textContent: "No models match pattern gpt-5.1:medium" },
  ];
  const patterns = collectModelScopeWarningPatterns(cards);
  assert.equal(patterns.length, 2);
  assert.equal(patterns[0].provider, "anthropic");
  assert.equal(patterns[0].modelName, "claude-opus-4-5");
  assert.equal(patterns[1].provider, "");
  assert.equal(patterns[1].modelName, "gpt-5.1");
});

test("Odoo addon confirmation filter accepts updates/compat upgrades and excludes unchanged/failed", () => {
  assert.equal(isConfirmedOdooAddonStatus("已更新到 18.0.2"), true);
  assert.equal(isConfirmedOdooAddonStatus("18.0.1 -> 18.0.2（保持兼容）"), true);
  assert.equal(isConfirmedOdooAddonStatus("兼容但未改"), false);
  assert.equal(isConfirmedOdooAddonStatus("未安装"), false);
  assert.equal(isConfirmedOdooAddonStatus("部署失败"), false);

  const items = normalizeSessionOdooAddonItems(
    [
      { technical: "sale_management", status: "已更新" },
      { technical: "crm", status: "未改动" },
    ],
    "s1",
    { latestByAddon: { sale_management: { sessionId: "s1" } } },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].technical, "sale_management");
  assert.equal(items[0].isLatest, true);
  assert.equal(items[0].tone, "latest");

  const sig = computeOdooAddonsSessionsSignature({
    latestByAddon: { sale_management: { sessionId: "s1", updatedAt: "t1" } },
    sessions: { s1: [{ technical: "sale_management", status: "已更新" }] },
  });
  assert.match(sig, /s1=\[sale_management:已更新:[^\]]*@latest\]/);
});

test("saveSessionTagsBackupSnapshotIfNeeded preserves initial snapshot while updating latest", () => {
  resetSidebarMetadataEngineForTest();
  const storage = new Map();
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: (k) => { storage.delete(k); },
    clear: () => { storage.clear(); },
    key: (i) => Array.from(storage.keys())[i] ?? null,
    get length() { return storage.size; },
  };
  try {
    const first = saveSessionTagsBackupSnapshotIfNeeded(
      [{ id: "t1", name: "VIP", color: "#fff" }],
      { s1: ["t1"] },
      3,
      [],
      {},
    );
    assert.deepEqual(first, { needed: true, ok: true });
    const firstSaved = storage.get("pi-enh-session-tags-backup-snapshot-v1");
    assert.ok(firstSaved);

    const second = saveSessionTagsBackupSnapshotIfNeeded(
      [{ id: "t1", name: "VIP2", color: "#000" }],
      { s1: ["t1"] },
      4,
      [],
      {},
    );
    assert.deepEqual(second, { needed: true, ok: true });
    assert.equal(storage.get("pi-enh-session-tags-backup-snapshot-v1"), firstSaved);
    assert.notEqual(storage.get("pi-enh-session-tags-backup-latest-snapshot-v1"), firstSaved);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test("runPluginStateChanged dispatches custom events and triggers lifecycle hooks cleanly", () => {
  const prevWin = globalThis.window;
  const dispatched = [];
  const called = [];
  globalThis.window = {
    dispatchEvent: (ev) => dispatched.push(ev.type),
  };
  try {
    runPluginStateChanged("settings-tab-shortcuts", true, {
      isPluginEnabled: () => true,
      syncBottomShortcutsBar: (force) => called.push(["shortcuts", force]),
    });
    runPluginStateChanged("session-pin-archive", false, {
      isPluginEnabled: () => false,
      removeSessionSectionHeaders: () => called.push(["removeHeaders"]),
      syncSessionSectionHeaders: () => called.push(["syncHeaders"]),
      requestSessionListRefresh: () => called.push(["refreshList"]),
    });
    assert.deepEqual(called, [["shortcuts", true], ["removeHeaders"], ["syncHeaders"], ["refreshList"]]);
    assert.deepEqual(dispatched, ["pi:session-search-preferences-change"]);
  } finally {
    globalThis.window = prevWin;
  }
});

test("Odoo addon release state distinguishes released, test-pending and stale versions", () => {
  const manifest = {
    latestVersions: { kx_a: "18.0.1.1.462" },
    testVersions: { kx_a: "18.0.1.1.463" },
    sessions: {
      green: [{ technical: "kx_a", status: "已更新", version: "18.0.1.1.462" }],
      orange: [{ technical: "kx_a", status: "已更新", version: "18.0.1.1.463" }],
      white: [{ technical: "kx_a", status: "已更新", version: "18.0.1.1.461" }],
    },
  };
  const green = normalizeSessionOdooAddonItems(manifest.sessions.green, "green", manifest)[0];
  assert.equal(green.releaseState, "latest");
  assert.equal(green.tone, "latest");
  assert.equal(green.isLatest, true);
  const orange = normalizeSessionOdooAddonItems(manifest.sessions.orange, "orange", manifest)[0];
  assert.equal(orange.releaseState, "test-pending");
  assert.equal(orange.tone, "test-pending");
  assert.equal(orange.isLatest, false);
  const white = normalizeSessionOdooAddonItems(manifest.sessions.white, "white", manifest)[0];
  assert.equal(white.releaseState, "stale");
  assert.equal(white.tone, "default");
  assert.equal(white.isLatest, false);
  assert.equal(white.testVersion, "18.0.1.1.463");
});
