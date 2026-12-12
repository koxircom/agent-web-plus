import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const projectRoot = fileURLToPath(new URL("../..", import.meta.url));
const jiti = createJiti(import.meta.url, {
  alias: { "@": projectRoot },
  interopDefault: true,
  moduleCache: false,
});

const {
  bootNativeEnhancementsRuntime,
  cleanupNativeEnhancementsRuntime,
} = await jiti.import("./index.ts");
const { createNativePluginRegistryEngine } = await jiti.import("../native-plugin-registry-engine.ts");
const { createNativeCoreUiEngine } = await jiti.import("../native-core-ui-engine.ts");

function createFakeDomWindow() {
  const listeners = new Map();
  const storageMap = new Map();
  const body = {
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
  };
  const docEl = {
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    style: { setProperty() {}, removeProperty() {} },
    dataset: {},
    setAttribute() {},
    removeAttribute() {},
  };
  const doc = {
    readyState: "complete",
    visibilityState: "visible",
    title: "Agent Web Plus",
    documentElement: docEl,
    body,
    head: { appendChild() {}, querySelectorAll() { return []; } },
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        dataset: {},
        setAttribute() {},
        remove() {},
        appendChild() {},
        addEventListener() {},
        removeEventListener() {},
      };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };
  const win = {
    location: { href: "http://localhost:3000/", pathname: "/", search: "", hash: "" },
    history: { replaceState() {}, pushState() {} },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
      key: (i) => Array.from(storageMap.keys())[i] ?? null,
      get length() { return storageMap.size; },
    },
    fetch: async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    setTimeout: (fn) => { return globalThis.setTimeout(fn, 60_000); },
    clearTimeout: (id) => { globalThis.clearTimeout(id); },
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent() { return true; },
    document: doc,
    Event: globalThis.Event ?? class Event { constructor(t) { this.type = t; } },
    CustomEvent: globalThis.CustomEvent ?? class CustomEvent { constructor(t, init) { this.type = t; this.detail = init?.detail; } },
  };
  return { win, listeners };
}

test("bootNativeEnhancementsRuntime initializes kernel, optional asset loader, and cleans up cleanly", async () => {
  const { win } = createFakeDomWindow();

  const booted = await bootNativeEnhancementsRuntime(win, {
    standaloneVersion: "1.22.0",
    officialPiVersion: "0.87.1",
  });

  assert.equal(booted, true);
  assert.equal(win.__PI_WEB_ENHANCEMENTS_LOADED__, true);
  assert.equal(typeof win.__PI_ENH_LOAD_OPTIONAL__, "function");
  assert.equal(typeof win.__PI_WEB_ENHANCEMENTS_CLEANUP__, "function");
  assert.equal(win.__PI_ENH_KERNEL_HEALTH__?.version, "1.22.0");
  assert.equal(win.__PI_ENH_KERNEL_HEALTH__?.edition, "koxir-standalone-1.22.0");
  assert.equal(win.__PI_ENH_KERNEL_HEALTH__?.initialSyncCompleted, true);
  assert.ok(win.__PI_OPTIONAL_ASSET_MANIFEST__?.["usage-panel"]?.integrity?.startsWith("sha256-"));

  cleanupNativeEnhancementsRuntime(win);
  assert.equal(win.__PI_WEB_ENHANCEMENTS_LOADED__, undefined);
  assert.equal(win.__PI_ENH_LOAD_OPTIONAL__, undefined);
});
test("toggling task-tool-auto-collapse, compaction-auto-collapse, and model-generation-speed dispatches React sync events", async (t) => {
  const { win } = createFakeDomWindow();
  win.setTimeout = () => 0;
  win.clearTimeout = () => {};
  win.__PI_ENH_PLUGIN_REGISTRY_ENGINE__ = createNativePluginRegistryEngine();
  win.__PI_ENH_CORE_UI_ENGINE__ = { ...createNativeCoreUiEngine(), safeSetLocalStorage: (k, v) => { win.localStorage.setItem(k, v); return true; } };
  t.after(() => cleanupNativeEnhancementsRuntime(win));

  const dispatched = [];
  win.dispatchEvent = (ev) => {
    dispatched.push(ev.type);
    return true;
  };
  const classState = new Set();
  win.document.documentElement.classList = {
    add(tok) { classState.add(tok); },
    remove(tok) { classState.delete(tok); },
    toggle(tok, force) {
      if (force === undefined) {
        if (classState.has(tok)) { classState.delete(tok); return false; }
        classState.add(tok); return true;
      }
      if (force) classState.add(tok);
      else classState.delete(tok);
      return Boolean(force);
    },
    contains(tok) { return classState.has(tok); },
  };

  await bootNativeEnhancementsRuntime(win, {
    standaloneVersion: "1.30.14",
    officialPiVersion: "0.87.1",
  });

  dispatched.length = 0;
  win.__PI_ENH_SET_PLUGIN__("task-tool-auto-collapse", false);
  assert.equal(classState.has("pi-enh-tool-collapse-active"), false);
  assert.equal(dispatched.includes("pi-enh-settings-changed"), true);
  assert.equal(dispatched.includes("pi-enh-settings-change"), true);
  assert.equal(dispatched.includes("pi-enh-process-collapse-change"), true);

  dispatched.length = 0;
  win.__PI_ENH_SET_PLUGIN__("task-tool-auto-collapse", true);
  assert.equal(classState.has("pi-enh-tool-collapse-active"), true);
  assert.equal(dispatched.includes("pi-enh-settings-changed"), true);
  assert.equal(dispatched.includes("pi-enh-process-collapse-change"), true);

  dispatched.length = 0;
  win.__PI_ENH_SET_PLUGIN__("compaction-auto-collapse", false);
  assert.equal(dispatched.includes("pi-enh-settings-changed"), true);
  assert.equal(dispatched.includes("pi:compaction-preferences-change"), true);

  dispatched.length = 0;
  win.__PI_ENH_SET_PLUGIN__("model-generation-speed", false);
  assert.equal(dispatched.includes("pi-enh-settings-changed"), true);
  assert.equal(dispatched.includes("pi:native-model-speed-change"), true);
});
