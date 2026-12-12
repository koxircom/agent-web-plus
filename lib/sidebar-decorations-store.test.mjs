import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  getEnhancementSearchResultDataProps,
  getSessionItemHeightNative,
  getSessionItemTopNative,
  getSessionOdooAddonsNative,
  getSearchArchiveSnapshot,
  processSessionGroupsNative,
  getSidebarDecorationsRevision,
  registerSidebarBridgeHandle,
  refreshSessions,
  getRawSessions,
  rerenderSessions,
  notifySessionDeleted,
  isSessionUnreadNative,
  toggleSessionUnreadNative,
  executeSessionRowCommand,
} = await jiti.import("./sidebar-decorations-store.ts");
const {
  createSidebarShortcutsFallbackHandler,
  openSettingsSection,
  registerOpenSettingsHandler,
} = await jiti.import("./settings-navigation.ts");
const {
  isEnhancementPluginEnabled,
  setEnhancementPluginEnabled,
  subscribeEnhancementPreferences,
  invalidateEnhancementPreferencesCache,
} = await jiti.import("./enhancement-preferences-store.ts");

test("registerSidebarBridgeHandle isolates multi-pane lifecycles without window globals", () => {
  const callsA = [];
  const callsB = [];
  const unreadA = new Set(["s-1"]);
  const unreadB = new Set();

  const cleanupA = registerSidebarBridgeHandle({
    refreshSessions: (showLoading, force) => {
      callsA.push(["refresh", showLoading, force]);
      return "from-A";
    },
    getRawSessions: () => [{ id: "s-1" }],
    rerenderSessions: () => callsA.push(["rerender"]),
    notifySessionDeleted: (id) => callsA.push(["deleted", id]),
    setUnreadSession: (id, isUnread) => {
      if (isUnread) unreadA.add(id);
      else unreadA.delete(id);
    },
    isSessionUnread: (id) => unreadA.has(id),
    isUnreadReady: () => true,
  });

  const cleanupB = registerSidebarBridgeHandle({
    refreshSessions: (showLoading, force) => {
      callsB.push(["refresh", showLoading, force]);
      return "from-B";
    },
    getRawSessions: () => [{ id: "s-2" }],
    rerenderSessions: () => callsB.push(["rerender"]),
    notifySessionDeleted: (id) => callsB.push(["deleted", id]),
    setUnreadSession: (id, isUnread) => {
      if (isUnread) unreadB.add(id);
      else unreadB.delete(id);
    },
    isSessionUnread: (id) => unreadB.has(id),
    isUnreadReady: () => true,
  });

  refreshSessions(true, false);
  assert.deepEqual(callsA, [["refresh", true, false]]);
  assert.deepEqual(callsB, [["refresh", true, false]]);

  assert.deepEqual(getRawSessions(), [{ id: "s-1" }]);

  rerenderSessions();
  notifySessionDeleted("s-del");
  assert.deepEqual(callsA.slice(1), [["rerender"], ["deleted", "s-del"]]);
  assert.deepEqual(callsB.slice(1), [["rerender"], ["deleted", "s-del"]]);

  assert.equal(isSessionUnreadNative("s-1"), true);
  assert.equal(isSessionUnreadNative("s-2"), false);

  toggleSessionUnreadNative("s-2", true);
  assert.equal(isSessionUnreadNative("s-2"), true);
  assert.equal(unreadA.has("s-2"), true);
  assert.equal(unreadB.has("s-2"), true);

  cleanupB();
  assert.deepEqual(getRawSessions(), [{ id: "s-1" }]);

  toggleSessionUnreadNative("s-1", false);
  assert.equal(isSessionUnreadNative("s-1"), false);
  cleanupA();
});

test("registerOpenSettingsHandler prioritizes AppShell handler over sidebar fallback", () => {
  const primarySections = [];
  const fallbackSections = [];

  const cleanupPrimary = registerOpenSettingsHandler((section) => primarySections.push(section));
  const cleanupFallback = registerOpenSettingsHandler((section) => fallbackSections.push(section), { fallback: true });

  assert.equal(openSettingsSection("usage"), true);
  assert.equal(openSettingsSection("settings"), true);
  assert.equal(openSettingsSection("notifications"), true);
  assert.deepEqual(primarySections, ["usage", "general", "notifications"]);
  assert.deepEqual(fallbackSections, []);

  cleanupFallback();
  assert.equal(openSettingsSection("models"), true);
  assert.equal(openSettingsSection("enhancements"), true);
  assert.deepEqual(primarySections, ["usage", "general", "notifications", "models", "enhancements"]);

  cleanupPrimary();
  assert.equal(openSettingsSection("general"), false);
});

test("createSidebarShortcutsFallbackHandler triggers native buttons when no primary setter is mounted", () => {
  const clicked = [];
  const buttons = [
    { disabled: false, click: () => clicked.push("models") },
    { disabled: false, click: () => clicked.push("skills") },
    { disabled: false, click: () => clicked.push("settings") },
  ];
  const fallback = createSidebarShortcutsFallbackHandler({
    querySelectorAll: () => buttons,
  });

  fallback("models");
  fallback("skills");
  fallback("enhancements");
  assert.deepEqual(clicked, ["models", "skills", "settings"]);
});

test("sidebar group, odoo addon, and virtual coordinate helpers fall back safely", () => {
  const groups = [{ root: { id: "a" } }, { root: { id: "b" } }];
  assert.equal(processSessionGroupsNative(groups), groups);
  assert.equal(getSessionItemTopNative(2, groups, 54), 108);
  assert.deepEqual(getSessionOdooAddonsNative("portal"), []);
  assert.equal(getSessionItemHeightNative("portal", 60), 60);
  const archiveSnap = getSearchArchiveSnapshot();
  assert.equal(typeof archiveSnap.enabled, "boolean");
});

test("processSessionGroupsNative does not bump decorations revision or trigger rerenderSessions during render", () => {
  const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, "window");
  const prevStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(String(k)) ?? null,
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(String(k)),
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: storage,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true; },
    },
  });

  let rerenders = 0;
  const unregister = registerSidebarBridgeHandle({
    refreshSessions: () => {},
    rerenderSessions: () => { rerenders += 1; },
    notifySessionDeleted: () => {},
    setUnreadSession: () => {},
    isSessionUnread: () => false,
  });

  try {
    const revBefore = getSidebarDecorationsRevision();
    const groups = [{ root: { id: "s-1" }, subagents: [] }, { root: { id: "s-2" }, subagents: [] }];
    const processed = processSessionGroupsNative(groups);
    assert.equal(processed.length, 2);
    assert.equal(getSidebarDecorationsRevision(), revBefore);
    assert.equal(rerenders, 0);
  } finally {
    unregister();
    if (prevWindowDesc) Object.defineProperty(globalThis, "window", prevWindowDesc);
    else delete globalThis.window;
    if (prevStorageDesc) Object.defineProperty(globalThis, "localStorage", prevStorageDesc);
    else delete globalThis.localStorage;
  }
});

test("SessionSearch data props expose only verified attributes", () => {
  const props = getEnhancementSearchResultDataProps({
    session: { id: "s-archived" },
    searchGroup: "archived",
    searchProjectKey: "/workspace/pi-web",
    searchProjectTitle: "pi-web",
    isArchived: true,
    isFirstArchived: true,
    archivedSearchCount: 3,
  });

  assert.deepEqual(props, {
    "data-search-session-id": "s-archived",
    "data-search-group": "archived",
    "data-search-project-key": "/workspace/pi-web",
    "data-search-project-title": "pi-web",
    "data-search-archived": "true",
    "data-search-archived-first": "true",
    "data-search-archive-divider": "已归档会话 · 3 个匹配",
  });
});

test("executeSessionRowCommand pin matches real Codex pane and session ID, preventing Pi pane hijacking", async () => {
  const piCalls = [];
  const codexACalls = [];
  const codexBCalls = [];

  const c1 = registerSidebarBridgeHandle({
    getExecutionEngine: () => "pi",
    getRawSessions: () => [{ id: "pi:session-1" }],
    refreshSessions: () => {},
    rerenderSessions: () => {},
    notifySessionDeleted: () => {},
    setUnreadSession: () => {},
    isSessionUnread: () => false,
    toggleNativeSessionPin: async (id) => { piCalls.push(id); return true; },
  });
  const c2 = registerSidebarBridgeHandle({
    getExecutionEngine: () => "codex",
    getRawSessions: () => [{ id: "codex:session-a" }],
    refreshSessions: () => {},
    rerenderSessions: () => {},
    notifySessionDeleted: () => {},
    setUnreadSession: () => {},
    isSessionUnread: () => false,
    toggleNativeSessionPin: async (id) => { codexACalls.push(id); return true; },
  });
  const c3 = registerSidebarBridgeHandle({
    getExecutionEngine: () => "codex",
    getRawSessions: () => [{ id: "codex:session-b" }],
    refreshSessions: () => {},
    rerenderSessions: () => {},
    notifySessionDeleted: () => {},
    setUnreadSession: () => {},
    isSessionUnread: () => false,
    toggleNativeSessionPin: async (id) => { codexBCalls.push(id); return false; },
  });

  try {
    assert.equal(await executeSessionRowCommand("codex:session-a", "pin"), true);
    assert.deepEqual(codexACalls, ["codex:session-a"]);
    assert.deepEqual(piCalls, []);
    assert.deepEqual(codexBCalls, []);

    assert.equal(await executeSessionRowCommand("codex:session-b", "pin"), false);
    assert.deepEqual(codexBCalls, ["codex:session-b"]);
    assert.deepEqual(piCalls, []);

    await assert.rejects(() => executeSessionRowCommand("codex:nonexistent", "pin"), /无可用原生置顶处理器/);
    assert.deepEqual(piCalls, []);
  } finally {
    c1();
    c2();
    c3();
  }
});

test("enhancement-preferences-store toggles, persists, and notifies subscribers without window globals", () => {
  const prevWin = globalThis.window;
  const store = new Map();
  const events = [];
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    dispatchEvent: (ev) => events.push(ev.type),
    addEventListener() {},
    removeEventListener() {},
  };
  invalidateEnhancementPreferencesCache();
  let notifications = 0;
  const unsub = subscribeEnhancementPreferences(() => { notifications += 1; });
  try {
    assert.equal(isEnhancementPluginEnabled("session-item-compact"), true);
    setEnhancementPluginEnabled("session-item-compact", false);
    assert.equal(isEnhancementPluginEnabled("session-item-compact"), false);
    assert.ok(notifications >= 1);
    assert.ok(events.includes("pi-enh-settings-changed"));
    setEnhancementPluginEnabled("session-item-compact", true);
    assert.equal(isEnhancementPluginEnabled("session-item-compact"), true);
  } finally {
    unsub();
    invalidateEnhancementPreferencesCache();
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test("source files wire native stores without enhancement-sidebar-bridge", async () => {
  const [sidebarMainSource, sidebarHelpersSource, shellSidebarSource, shellFileTrustSource, searchSource] = await Promise.all([
    readFile(new URL("../components/SessionSidebar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/session-sidebar/SessionSidebarItemHelpers.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/app-shell/AppShellSidebar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/app-shell/useAppShellFileAndTrustOps.ts", import.meta.url), "utf8"),
    readFile(new URL("../components/SessionSearch.tsx", import.meta.url), "utf8"),
  ]);
  const sidebarSource = `${sidebarMainSource}\n${sidebarHelpersSource}`;
  const shellSource = `${shellSidebarSource}\n${shellFileTrustSource}`;

  assert.match(sidebarSource, /registerSidebarBridgeHandle\(/);
  assert.doesNotMatch(sidebarSource, /enhancement-sidebar-bridge/);
  assert.doesNotMatch(sidebarSource, /pi-enh-native-session-actions|handleDeleteClick|performDelete/);
  assert.match(sidebarSource, /row\.addEventListener\(SESSION_ROW_RENAME_EVENT, rename\)/);
  assert.match(sidebarSource, /row\.removeEventListener\(SESSION_ROW_RENAME_EVENT, rename\)/);

  assert.match(shellSource, /registerOpenSettingsHandler\(/);
  assert.doesNotMatch(shellSource, /enhancement-sidebar-bridge/);
  assert.match(shellSource, /data-pi-enh-shortcuts-host="true"/);

  assert.match(searchSource, /classifyNativeSearchResults\(filteredResults/);
  assert.match(searchSource, /reconcileSessionSearchResults\(response\?\.results \?\? \[\], catalog/);
  assert.match(searchSource, /\.\.\.getEnhancementSearchResultDataProps\(item\)/);
});
