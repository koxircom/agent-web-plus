import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  createSidebarShortcutsFallbackHandler,
  getEnhancementSearchResultDataProps,
  getEnhancementSessionHeadersHeight,
  getEnhancementSessionItemHeight,
  getEnhancementSessionItemTop,
  getEnhancementSessionOdooAddons,
  processEnhancementSearchResults,
  getSearchArchiveSnapshot,
  processEnhancementSessionGroups,
  registerEnhancementOpenSettings,
  registerEnhancementSidebarBridge,
} = await jiti.import("./enhancement-sidebar-bridge.ts");

test("native addon rows consume the authoritative getter across refresh, disable and recovery", () => {
  let items = [{ technical: "kx_portal", status: "已更新", isLatest: true }];
  const win = {
    __PI_ENH_GET_SESSION_ODOO_ADDONS__: (sessionId) => sessionId === "portal" ? items : [],
    __PI_ENH_GET_SESSION_ITEM_HEIGHT__: () => 100,
  };
  assert.deepEqual(getEnhancementSessionOdooAddons("portal", win), items);
  assert.deepEqual(getEnhancementSessionOdooAddons("other", win), []);
  assert.equal(getEnhancementSessionItemHeight("portal", 60, win), 100);
  items = [];
  assert.deepEqual(getEnhancementSessionOdooAddons("portal", win), []);
  items = [{ technical: "kx_portal", status: "已更新", isLatest: false }];
  assert.deepEqual(getEnhancementSessionOdooAddons("portal", win), items);
  win.__PI_ENH_GET_SESSION_ODOO_ADDONS__ = () => { throw new Error("unavailable"); };
  win.__PI_ENH_GET_SESSION_ITEM_HEIGHT__ = () => NaN;
  assert.deepEqual(getEnhancementSessionOdooAddons("portal", win), []);
  assert.equal(getEnhancementSessionItemHeight("portal", 60, win), 60);
});

test("registerEnhancementSidebarBridge exposes all 6 sidebar hooks and isolates multi-pane lifecycles", () => {
  const win = {};
  const callsA = [];
  const callsB = [];
  const unreadA = new Set(["s-1"]);
  const unreadB = new Set();

  const cleanupA = registerEnhancementSidebarBridge(
    {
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
    },
    win,
  );

  const cleanupB = registerEnhancementSidebarBridge(
    {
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
    },
    win,
  );

  assert.equal(typeof win.__PI_ENH_REFRESH_SESSIONS__, "function");
  assert.equal(typeof win.__PI_ENH_GET_RAW_SESSIONS__, "function");
  assert.equal(typeof win.__PI_ENH_RERENDER_SESSIONS__, "function");
  assert.equal(typeof win.__PI_ENH_SESSION_DELETED__, "function");
  assert.equal(typeof win.__PI_ENH_SET_UNREAD_SESSION__, "function");
  assert.equal(typeof win.__PI_ENH_IS_SESSION_UNREAD__, "function");

  win.__PI_ENH_REFRESH_SESSIONS__(true, false);
  assert.deepEqual(callsA, [["refresh", true, false]]);
  assert.deepEqual(callsB, [["refresh", true, false]]);

  assert.deepEqual(win.__PI_ENH_GET_RAW_SESSIONS__(), [{ id: "s-2" }]);

  win.__PI_ENH_RERENDER_SESSIONS__();
  win.__PI_ENH_SESSION_DELETED__("s-del");
  assert.deepEqual(callsA.slice(1), [["rerender"], ["deleted", "s-del"]]);
  assert.deepEqual(callsB.slice(1), [["rerender"], ["deleted", "s-del"]]);

  assert.equal(win.__PI_ENH_IS_SESSION_UNREAD__("s-1"), true);
  assert.equal(win.__PI_ENH_IS_SESSION_UNREAD__("s-2"), false);

  win.__PI_ENH_SET_UNREAD_SESSION__("s-2", true, true);
  assert.equal(win.__PI_ENH_IS_SESSION_UNREAD__("s-2"), true);
  assert.equal(unreadA.has("s-2"), true);
  assert.equal(unreadB.has("s-2"), true);

  // Unmounting pane B must keep pane A active without deleting global bridges.
  cleanupB();
  assert.equal(typeof win.__PI_ENH_GET_RAW_SESSIONS__, "function");
  assert.deepEqual(win.__PI_ENH_GET_RAW_SESSIONS__(), [{ id: "s-1" }]);

  win.__PI_ENH_SET_UNREAD_SESSION__("s-1", false, true);
  assert.equal(win.__PI_ENH_IS_SESSION_UNREAD__("s-1"), false);

  // External replacement is preserved on cleanup.
  const externalRefresh = () => "external";
  win.__PI_ENH_REFRESH_SESSIONS__ = externalRefresh;
  cleanupA();

  assert.equal(win.__PI_ENH_REFRESH_SESSIONS__, externalRefresh);
  assert.equal(win.__PI_ENH_GET_RAW_SESSIONS__, undefined);
  assert.equal(win.__PI_ENH_RERENDER_SESSIONS__, undefined);
  assert.equal(win.__PI_ENH_SESSION_DELETED__, undefined);
  assert.equal(win.__PI_ENH_SET_UNREAD_SESSION__, undefined);
  assert.equal(win.__PI_ENH_IS_SESSION_UNREAD__, undefined);
});

test("registerEnhancementOpenSettings prioritizes AppShell setSettingsSection and prevents sidebar from clobbering it", () => {
  const win = {};
  const primarySections = [];
  const fallbackSections = [];

  const cleanupPrimary = registerEnhancementOpenSettings(
    (section) => primarySections.push(section),
    { win },
  );
  const cleanupFallback = registerEnhancementOpenSettings(
    (section) => fallbackSections.push(section),
    { fallback: true, win },
  );

  win.__PI_OPEN_SETTINGS__("usage");
  win.__PI_OPEN_SETTINGS__("settings");
  win.__PI_ENH_OPEN_SETTINGS__("notifications");
  assert.deepEqual(primarySections, ["usage", "general", "notifications"]);
  assert.deepEqual(fallbackSections, []);

  // Unmounting sidebar fallback must not remove primary AppShell handler.
  cleanupFallback();
  assert.equal(typeof win.__PI_OPEN_SETTINGS__, "function");
  assert.equal(typeof win.__PI_ENH_OPEN_SETTINGS__, "function");
  win.__PI_OPEN_SETTINGS__("models");
  win.__PI_ENH_OPEN_SETTINGS__("enhancements");
  assert.deepEqual(primarySections, ["usage", "general", "notifications", "models", "enhancements"]);

  cleanupPrimary();
  assert.equal(win.__PI_OPEN_SETTINGS__, undefined);
  assert.equal(win.__PI_ENH_OPEN_SETTINGS__, undefined);
});

test("createSidebarShortcutsFallbackHandler triggers native buttons when no primary setter is mounted", () => {
  const clicked = [];
  const buttons = [
    { disabled: false, click: () => clicked.push("models") },
    { disabled: false, click: () => clicked.push("skills") },
    { disabled: false, click: () => clicked.push("settings") },
  ];
  const host = {
    querySelectorAll: () => buttons,
  };
  const fallback = createSidebarShortcutsFallbackHandler(host);

  fallback("models");
  fallback("skills");
  fallback("enhancements");
  assert.deepEqual(clicked, ["models", "skills", "settings"]);
});

test("sidebar group and virtual coordinate helpers fall back safely on hook failure", () => {
  const groups = [{ root: { id: "a" } }, { root: { id: "b" } }];

  assert.equal(
    processEnhancementSessionGroups(groups, {
      __PI_ENH_PROCESS_SESSION_GROUPS__: () => {
        throw new Error("group error");
      },
    }),
    groups,
  );

  assert.equal(
    getEnhancementSessionHeadersHeight(groups, {
      __PI_ENH_GET_SESSION_HEADERS_HEIGHT__: () => 28,
    }),
    28,
  );
  assert.equal(
    getEnhancementSessionHeadersHeight(groups, {
      __PI_ENH_GET_SESSION_HEADERS_HEIGHT__: () => {
        throw new Error("height error");
      },
    }),
    0,
  );

  assert.equal(
    getEnhancementSessionItemTop(2, groups, 54, {
      __PI_ENH_GET_SESSION_ITEM_TOP__: () => 136,
    }),
    136,
  );
  assert.equal(
    getEnhancementSessionItemTop(2, groups, 54, {
      __PI_ENH_GET_SESSION_ITEM_TOP__: () => {
        throw new Error("top error");
      },
    }),
    108,
  );
});

test("SessionSearch helpers expose only verified data attributes and fall back on hook failure", () => {
  const raw = [{ session: { id: "s1" }, match: "hello" }];
  assert.deepEqual(
    processEnhancementSearchResults(raw, {
      __PI_ENH_PROCESS_SEARCH_RESULTS__: () => {
        throw new Error("search error");
      },
    }),
    raw,
  );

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
  assert.equal("data-search-other" in props, false);
  assert.equal("data-search-other-first" in props, false);
  assert.equal("data-search-other-count" in props, false);
});

test("__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__ matches real Codex pane and session ID, preventing Pi pane hijacking", async () => {
  const win = {};
  const piCalls = [];
  const codexACalls = [];
  const codexBCalls = [];

  // Pane 1: Pi pane with generic pin handler
  registerEnhancementSidebarBridge(
    {
      getExecutionEngine: () => "pi",
      getRawSessions: () => [{ id: "pi:session-1" }],
      refreshSessions: () => {},
      rerenderSessions: () => {},
      notifySessionDeleted: () => {},
      setUnreadSession: () => {},
      isSessionUnread: () => false,
      toggleNativeSessionPin: async (id) => {
        piCalls.push(id);
        return true;
      },
    },
    win,
  );

  // Pane 2: Codex pane A with session codex:session-a
  registerEnhancementSidebarBridge(
    {
      getExecutionEngine: () => "codex",
      getRawSessions: () => [{ id: "codex:session-a" }],
      refreshSessions: () => {},
      rerenderSessions: () => {},
      notifySessionDeleted: () => {},
      setUnreadSession: () => {},
      isSessionUnread: () => false,
      toggleNativeSessionPin: async (id) => {
        codexACalls.push(id);
        return true;
      },
    },
    win,
  );

  // Pane 3: Codex pane B with session codex:session-b
  registerEnhancementSidebarBridge(
    {
      getExecutionEngine: () => "codex",
      getRawSessions: () => [{ id: "codex:session-b" }],
      refreshSessions: () => {},
      rerenderSessions: () => {},
      notifySessionDeleted: () => {},
      setUnreadSession: () => {},
      isSessionUnread: () => false,
      toggleNativeSessionPin: async (id) => {
        codexBCalls.push(id);
        return false;
      },
    },
    win,
  );

  // When targeting codex:session-a, Pane 2 must be picked; Pane 1 (Pi) and Pane 3 must NOT be called
  const resA = await win.__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__("codex:session-a");
  assert.equal(resA, true);
  assert.deepEqual(codexACalls, ["codex:session-a"]);
  assert.deepEqual(piCalls, []);
  assert.deepEqual(codexBCalls, []);

  // When targeting codex:session-b, Pane 3 must be picked
  const resB = await win.__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__("codex:session-b");
  assert.equal(resB, false);
  assert.deepEqual(codexBCalls, ["codex:session-b"]);
  assert.deepEqual(piCalls, []);

  // When targeting nonexistent codex session, it must throw without calling Pi pane
  await assert.rejects(
    () => win.__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__("codex:nonexistent"),
    /无可用原生置顶处理器/,
  );
  assert.deepEqual(piCalls, []);
});

test("source files wire the restored contracts for SessionSidebar, AppShell, and SessionSearch", async () => {
  const [sidebarMainSource, sidebarHelpersSource, shellMainSource, shellSidebarSource, shellFileTrustSource, searchSource] = await Promise.all([
    readFile(new URL("../components/SessionSidebar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/session-sidebar/SessionSidebarItemHelpers.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/app-shell/AppShellSidebar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/app-shell/useAppShellFileAndTrustOps.ts", import.meta.url), "utf8"),
    readFile(new URL("../components/SessionSearch.tsx", import.meta.url), "utf8"),
  ]);
  const sidebarSource = `${sidebarMainSource}\n${sidebarHelpersSource}`;
  const shellSource = `${shellMainSource}\n${shellSidebarSource}\n${shellFileTrustSource}`;

  assert.match(sidebarSource, /sidebar-decorations-store|useSidebarDecorations/);
  assert.doesNotMatch(sidebarSource, /pi-enh-native-session-actions|handleDeleteClick|performDelete/);
  assert.match(sidebarSource, /row\.addEventListener\(SESSION_ROW_RENAME_EVENT, rename\)/);
  assert.match(sidebarSource, /row\.removeEventListener\(SESSION_ROW_RENAME_EVENT, rename\)/);

  assert.doesNotMatch(shellSource, /__PI_ENH_COMPOSE_WINDOW_TITLE__|composeEnhancementWindowTitle/);
  assert.match(shellSource, /document\.title\s*=\s*requestedBase/);
  assert.match(shellSource, /pi-enh-title-change/);
  assert.match(shellSource, /openSettingsSection|setSettingsOpen\(|onOpenSettings/);
  assert.match(shellSource, /data-pi-enh-shortcuts-host="true"/);

  assert.match(searchSource, /classifyNativeSearchResults\(filteredResults/);
  assert.match(searchSource, /reconcileSessionSearchResults\(response\?\.results \?\? \[\], catalog/);
  assert.match(searchSource, /\.\.\.getEnhancementSearchResultDataProps\(item\)/);
});

test("search archive snapshot validates, copies, and fails closed on malformed stores", () => {
 const snapshot={enabled:true,ready:true,blocked:false,generation:3,ids:["a","a","b"]};
 const view=getSearchArchiveSnapshot({__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__:()=>snapshot});
 assert.deepEqual(view,{enabled:true,ready:true,blocked:false,generation:3,ids:["a","b"]});
 snapshot.ids.push("c"); assert.deepEqual(view.ids,["a","b"]);
 for(const invalid of [null,{...snapshot,enabled:"yes"},{...snapshot,generation:-1},{...snapshot,ids:[42]}]) {
   assert.deepEqual(getSearchArchiveSnapshot({__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__:()=>invalid}),{enabled:true,ready:false,blocked:true,generation:null,ids:[]});
 }
 assert.equal(getSearchArchiveSnapshot({__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__:()=>{throw new Error("unavailable")}}).ready,false);
});
