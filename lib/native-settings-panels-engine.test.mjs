import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  formatArchiveDate,
  formatCwdShort,
  getDefaultArchivedDateCutoff,
  getSessionIdsBeforeDate,
  getStoredQuickShortcuts,
  setStoredQuickShortcuts,
  syncManifestQuickShortcuts,
  renderModuleSettingControl,
  getKernelHealthSummary,
  isBrowserIdleForHotReload,
  getSubagentDispatchOriginSessionId,
  resetSettingsPanelsEngineStateForTest,
} = await jiti.import("./native-settings-panels-engine.ts");

function withMockBrowser(initialStorage = {}, fetchImpl = null) {
  const storage = new Map(Object.entries(initialStorage));
  const prevWindow = globalThis.window;
  const prevStorage = globalThis.localStorage;
  const events = [];
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: (k) => { storage.delete(k); },
    clear: () => { storage.clear(); },
    key: (i) => Array.from(storage.keys())[i] ?? null,
    get length() { return storage.size; },
  };
  globalThis.window = {
    fetch: fetchImpl || prevWindow?.fetch,
    dispatchEvent: (ev) => events.push(ev.type),
    addEventListener: () => {},
  };
  return {
    storage,
    events,
    restore() {
      resetSettingsPanelsEngineStateForTest();
      globalThis.window = prevWindow;
      globalThis.localStorage = prevStorage;
    },
  };
}

test("shortcuts normalize legacy archived label and ignore legacy 3-item defaults", () => {
  const env = withMockBrowser({
    "pi-web-quick-shortcuts": JSON.stringify([
      { id: "enhancements", label: "增强插件" },
      { id: "archived", label: "已归档会话" },
    ]),
  });
  try {
    const loaded = getStoredQuickShortcuts();
    assert.deepEqual(loaded.map((s) => s.label), ["增强插件", "已归档"]);

    env.storage.set("pi-web-quick-shortcuts", JSON.stringify([
      { id: "models", label: "模型" },
      { id: "skills", label: "技能" },
      { id: "settings", label: "设置" },
    ]));
    const fallback = getStoredQuickShortcuts();
    assert.equal(fallback.length, 4);
    assert.equal(fallback[0].id, "enhancements");
  } finally {
    env.restore();
  }
});

test("setStoredQuickShortcuts falls back to settings when list is empty", () => {
  const env = withMockBrowser();
  try {
    setStoredQuickShortcuts([], false);
    assert.deepEqual(JSON.parse(env.storage.get("pi-web-quick-shortcuts")), [
      { id: "settings", label: "设置" },
    ]);
  } finally {
    env.restore();
  }
});

test("syncManifestQuickShortcuts applies newer remote revision without clobbering newer local revision", async () => {
  const remoteShortcuts = [
    { id: "enhancements", label: "增强插件" },
    { id: "archived", label: "已归档会话" },
    { id: "settings", label: "设置" },
  ];
  const env = withMockBrowser(
    { "pi-web-quick-shortcuts-revision": "10" },
    async () => ({
      ok: true,
      json: async () => ({ quickShortcuts: remoteShortcuts, shortcutsRevision: 20 }),
    }),
  );
  try {
    let sidebarUpdates = 0;
    globalThis.window.__PI_WEB_SETTINGS_NATIVE__ = {
      setSidebarShortcuts: () => { sidebarUpdates += 1; },
    };
    await syncManifestQuickShortcuts(false);
    assert.equal(env.storage.get("pi-web-quick-shortcuts-revision"), "20");
    assert.equal(JSON.parse(env.storage.get("pi-web-quick-shortcuts"))[1].label, "已归档");
    assert.ok(sidebarUpdates >= 1);
  } finally {
    env.restore();
  }
});

test("archived date cutoff, cutoff matching, and short CWD formatting work accurately", () => {
  assert.match(getDefaultArchivedDateCutoff(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(formatArchiveDate(undefined), "");
  assert.equal(formatCwdShort("C:\\Users\\Alice\\very-long-workspace-directory\\project"), "C:\\…\\project");

  const entries = [
    { id: "old", archivedAt: new Date(2025, 0, 10, 12, 0, 0).getTime() },
    { id: "new", archivedAt: new Date(2025, 2, 10, 12, 0, 0).getTime() },
    { id: "meta-old" },
  ];
  const metaMap = new Map([
    ["meta-old", { modified: new Date(2025, 0, 15).getTime() }],
  ]);
  const ids = getSessionIdsBeforeDate("2025-02-01", entries, metaMap);
  assert.deepEqual(ids, ["old", "meta-old"]);
});

test("renderModuleSettingControl, kernel health summary, hot-reload idle check, and origin session parsing work cleanly", () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.window = {
    location: { search: "?session=12345678-1234-1234-1234-1234567890ab" },
    __PI_ENH_KERNEL_HEALTH__: { edition: "koxir-standalone-1.16.0", bootedAt: Date.now(), isolatedErrors: [{ step: "s1", error: "boom" }] },
  };
  globalThis.document = {
    activeElement: null,
    getElementById: () => null,
    querySelector: () => null,
  };
  try {
    const syncDeps = {
      enhancementModules: [{ id: "m1" }, { id: "m2" }],
      enhancementPluginsCount: 12,
      suiteVersion: "1.16.0",
      subagentDispatchModuleId: "subagent-dispatch",
      getModuleState: () => ({ state: "on", active: 1, selected: 1, total: 1 }),
      isModuleEnabled: () => true,
      isPluginSelected: () => true,
      isPluginEnabled: () => true,
      getPluginSettingDefinition: (_fid, k) => (k === "deviceMode" ? { type: "select", options: ["auto", "desktop", "mobile"] } : { type: "number", min: 1, max: 10 }),
      getPluginSetting: (_fid, k) => (k === "deviceMode" ? "desktop" : 5),
      getSessionMemoryCacheLimit: () => 20,
      isMobileEnvironment: () => false,
      moduleStateLabel: () => "全部开启 1/1",
      syncSubagentModelControlDisabled: () => {},
      refreshQuickActionsEditorDom: () => {},
      getSyncOperationErrorsSize: () => 1,
    };
    const html = renderModuleSettingControl({ kind: "select", featureId: "send-key", key: "deviceMode", label: "发送快捷键" }, false, syncDeps);
    assert.match(html, /data-plugin-setting="send-key:deviceMode"/);
    assert.match(html, /value="desktop" selected/);

    const kh = getKernelHealthSummary(syncDeps);
    assert.equal(kh.state, "isolated-warn");
    assert.equal(kh.totalIsolated, 2);
    assert.match(kh.text, /已隔离 2 项异常/);

    assert.equal(isBrowserIdleForHotReload({ isLoginPage: () => false, isLiveRunning: () => false }), true);
    assert.equal(isBrowserIdleForHotReload({ isLoginPage: () => false, isLiveRunning: () => true }), false);

    assert.equal(getSubagentDispatchOriginSessionId(() => ""), "12345678-1234-1234-1234-1234567890ab");
    assert.equal(getSubagentDispatchOriginSessionId(() => "not-a-uuid"), "");
    assert.equal(getSubagentDispatchOriginSessionId(() => "12345678-1234-1234-1234-1234567890ab"), "12345678-1234-1234-1234-1234567890ab");
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});
