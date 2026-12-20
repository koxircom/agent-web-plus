const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { renderEnhancementModulesPanel, renderEnhancementsPanel } = jiti(
  path.join(__dirname, "../../lib/native-settings-ui-engine.ts")
);

const modulePath = path.join(__dirname, "../../lib/enhancements-runtime/settings-bridge.ts");
const enginePath = path.join(__dirname, "../../lib/native-settings-ui-engine.ts");
const moduleSource = fs.readFileSync(modulePath, "utf8");
const engineSource = fs.readFileSync(enginePath, "utf8");

test("静态审计：renderEnhancementModulesPanel 由引擎持有，08 保持薄委托且无硬编码 IP", () => {
  assert.match(engineSource, /export function renderEnhancementModulesPanel\(panel:\s*any,\s*_nav:\s*any,\s*deps:\s*ModulesPanelDeps\)/);
  assert.match(moduleSource, /const renderEnhancementsPanel\s*=\s*\(panel:\s*any,\s*nav:\s*any\)/);
  assert.match(moduleSource, /eng\.renderEnhancementModulesPanel\(panel,\s*nav,\s*getSettingsHelpersCtrl\(eng\)\?\.getModulesPanelDeps\?\.\(\)/);
  assert.doesNotMatch(moduleSource, /Windows\s*本地端\s*\(10\.0\.0\.89\)/);
  assert.doesNotMatch(moduleSource, /MacBook\s*本地端\s*\(10\.7\.7\.2\)/);
  assert.doesNotMatch(engineSource, /Windows\s*本地端\s*\(10\.0\.0\.89\)/);
  assert.doesNotMatch(engineSource, /MacBook\s*本地端\s*\(10\.7\.7\.2\)/);
});

test("运行审计：在模拟 DOM 中执行 renderEnhancementsPanel 正确渲染模块列表", () => {
  class MockElement {
    constructor(tagName = "div") {
      this.tagName = tagName;
      this.classList = {
        _classes: new Set(),
        add(c) { this._classes.add(c); },
        remove(c) { this._classes.delete(c); },
        contains(c) { return this._classes.has(c); },
      };
      this.dataset = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this._innerHTML = "";
      this.value = "";
      this.disabled = false;
      this.hidden = false;
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(html) {
      this._innerHTML = html;
      this._childSelectors = new Map();
      const attrMatches = html.matchAll(/data-[a-z0-9-]+(?:="[^"]*")?/gi);
      for (const m of attrMatches) {
        const full = m[0];
        const [k, rawV] = full.split("=");
        const v = rawV ? rawV.replace(/^"|"$/g, "") : "";
        const el = new MockElement("div");
        el.setAttribute(k, v);
        this._childSelectors.set(`[${k}]`, el);
        this._childSelectors.set(`[${k}="${v}"]`, el);
      }
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    removeAttribute(k) { this.attributes.delete(k); }
    addEventListener(event, fn) {
      if (!this.listeners.has(event)) this.listeners.set(event, []);
      this.listeners.get(event).push(fn);
    }
    querySelector(selector) {
      if (this._childSelectors?.has(selector)) return this._childSelectors.get(selector);
      return new MockElement("div");
    }
    querySelectorAll(selector) {
      if (this._childSelectors?.has(selector)) return [this._childSelectors.get(selector)];
      return [];
    }
  }

  const dummyModules = [
    { id: "composer-workflow", name: "输入与工作流", category: "输入交互", version: "1.0.0", desc: "测试模块", features: ["quick-action-buttons"], settings: [] },
    { id: "subagent-dispatch", name: "子 Agent 调度", category: "自动化", version: "1.0.0", desc: "测试子代理", features: [], settings: [] },
  ];
  const dummyPlugins = [
    { id: "quick-action-buttons", name: "快捷操作按钮", desc: "测试", category: "输入交互", defaultEnabled: true },
  ];

  const prevWindow = globalThis.window;
  globalThis.window = { __PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__: true };
  try {
    const deps = {
      ENHANCEMENT_MODULES: dummyModules,
      ENHANCEMENT_PLUGINS: dummyPlugins,
      ENHANCEMENT_SUITE_VERSION: "1.17.0",
      SUBAGENT_DISPATCH_MODULE_ID: "subagent-dispatch",
      enhancementPanelFilter: { query: "", category: "all" },
      getModuleState: () => ({ active: 1, state: "on", selected: 1 }),
      isModuleEnabled: () => true,
      moduleStateLabel: () => "已开启",
      renderKernelHealthBadgeHtml: () => '<span class="test-health">OK</span>',
      renderModuleSettingControl: () => "",
      renderQuickActionsEditor: () => '<div class="quick-actions"></div>',
      bindQuickActionsEditor: () => {},
      loadQuickActionsConfig: async () => {},
      refreshQuickActionsEditorDom: () => {},
      forceHardReloadApp: () => {},
      enqueueSubagentDispatchCommit: async () => {},
      getEnhancementModule: (id) => dummyModules.find((m) => m.id === id),
      setModuleEnabled: () => {},
      setPluginEnabled: () => {},
      resetEnhancementSettings: () => {},
      copyText: () => {},
      showToast: () => {},
      toggleModuleFromPanel: () => {},
      isPluginSelected: () => true,
      isPluginEnabled: () => true,
      getPluginSetting: () => null,
      setPluginSetting: () => {},
      purgeExpiredArchives: async () => {},
      clearSessionCaches: async () => {},
      requestDesktopAttentionPermission: async () => {},
      syncManifestPinnedEntries: async () => {},
      sessionPinIcon: null,
      bindSubagentModelControls: () => {},
      syncEnhancementPanelControls: () => {},
      syncSubagentDispatchRemoteState: async () => {},
      initCrossDeviceSyncController: () => {},
      isPwaStandaloneMode: () => false,
    };

    const panel = new MockElement("div");
    assert.equal(typeof renderEnhancementModulesPanel, "function");
    assert.doesNotThrow(() => {
      renderEnhancementsPanel(panel, null, deps);
    });
    assert.ok(panel.classList.contains("pi-enh-plugins-panel"));
    assert.ok(panel.innerHTML.includes("pi-enh-plugins-shell"));
    assert.ok(panel.innerHTML.includes("网页增强模块"));
    assert.ok(panel.innerHTML.includes('data-module-row="composer-workflow"'));
  } finally {
    globalThis.window = prevWindow;
  }
});
