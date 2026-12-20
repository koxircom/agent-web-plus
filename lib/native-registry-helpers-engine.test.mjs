import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const createJiti = require("jiti");
const jiti = createJiti(import.meta.url, { interopDefault: true });
const {
  DEFAULT_TAG_PALETTE,
  getTagPaletteItem,
  createRegistryHelpersController,
} = jiti("./native-registry-helpers-engine.ts");

function makeBaseController(overrides = {}) {
  const storageMap = new Map();
  const win = {
    __PI_ENH_NATIVE_STATE_API__: true,
    __PI_ENH_PINNED_MANIFEST__: [{ id: "s1" }, "s2"],
    dispatchEvent() {},
    ...(overrides.window || {}),
  };
  const storage = {
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) { storageMap.set(k, String(v)); },
    removeItem(k) { storageMap.delete(k); },
  };
  const ctrl = createRegistryHelpersController({
    window: win,
    localStorage: storage,
    consoleWarn() {},
    consoleError() {},
    isDisposed: () => false,
    isPluginEnabled: () => true,
    getPluginSetting: () => 1,
    setPluginSetting() {},
    getBaseFetch: () => async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    getSidebarMetadataEngine: () => null,
    getArchiveIdbEngine: () => null,
    getArchiveStateEngine: () => null,
    getSidebarGroupsEngine: () => null,
    getPendingDecorationOperations: () => [],
    getPendingPersistDecorationsTimer: () => null,
    setPendingPersistDecorationsTimer() {},
    getPendingPersistDecorationsResolvers: () => [],
    getPendingDeletedSessionIds: () => new Set(),
    getConfirmedDeletedSessionIds: () => new Map(),
    getPendingModelMetadataQueue: () => [],
    getSessionModelControllers: () => new Map(),
    publishSessionModelMetadata() {},
    sessionColorIds: new Set(["blue", "green"]),
    enhancementSettingsStorageKey: "pi-enh-settings-v1",
    hasStoredEnhancementConfigInitially: () => false,
    sessionColorStorageKey: "pi-enh-colors",
    sessionColorsRevisionKey: "pi-enh-colors-rev",
    decorationOpPrefix: "pi-enh-dec-op:",
    durableStateRevisionKey: "pi-enh-durable-rev",
    sessionTagsStorageKey: "pi-enh-tags",
    sessionTagMappingStorageKey: "pi-enh-tag-map",
    sessionTagsRevisionKey: "pi-enh-tags-rev",
    pinnedSessionStorageKey: "pi-enh-pinned",
    archivedSessionStorageKey: "pi-enh-archived",
    archivedRevisionStorageKey: "pi-enh-archived-rev",
    sessionPinnedHeaderHeight: 28,
    sessionRecentsHeaderHeight: 34,
    sessionNormalItemHeight: 54,
    knownSessionsMap: new Map(),
    knownSessionTitles: new Map(),
    sessionMemoryCache: new Map(),
    persistentSessionEpochs: new Map(),
    activeCleanups: [],
    invalidatePersistentSession() {},
    markSessionRunning() {},
    readUnreadSessionIds: () => new Set(),
    writeUnreadSessionIds() {},
    syncSessionTags() {},
    closeSessionTagsPopover() {},
    getActiveSessionTagsTriggerItem: () => null,
    setActiveSessionTagsTriggerItem() {},
    requestSessionListRefresh() {},
    reconcileUnreadSessions() {},
    getRecentlyRestoredArchivedIds: () => new Set(),
    markSessionAsRecentlyArchived() {},
    unmarkSessionAsRecentlyArchived() {},
    markSessionAsRecentlyRestored() {},
    unmarkSessionAsRecentlyRestored() {},
    isSessionRecentlyArchived: () => false,
    computeSessionTitle: (s) => s?.name || s?.id || "",
    getLocalArchivedRevision: () => 0,
    setLocalArchivedRevision() {},
    getHasPendingArchivedPush: () => false,
    setHasPendingArchivedPush() {},
    getLatestKnownSessionGroups: () => [],
    setLatestKnownSessionGroups() {},
    getActiveSessionFilterTagId: () => "all",
    scheduleImmediateSidebarRowsSync() {},
    ...overrides,
  });
  return { ctrl, storageMap, win };
}

test("DEFAULT_TAG_PALETTE and getTagPaletteItem resolve colors with default fallback", () => {
  assert.ok(DEFAULT_TAG_PALETTE.length >= 12);
  assert.equal(getTagPaletteItem("#34D399").name, "翠绿");
  assert.equal(getTagPaletteItem("#000000").color, DEFAULT_TAG_PALETTE[0].color);
});

test("readSessionColors and writeSessionColors filter to allowed sessionColorIds", () => {
  const { ctrl, storageMap } = makeBaseController();
  storageMap.set("pi-enh-colors", JSON.stringify({ s1: "blue", s2: "invalid", s3: "green" }));
  assert.deepEqual(ctrl.readSessionColors(), { s1: "blue", s3: "green" });
});

test("cleanupDeletedSessionEverywhere removes session across caches, pins, unread, and skips codex archive restore", async () => {
  let restoredCalled = [];
  let unreadSet = new Set(["s1", "s2"]);
  const sessionMemoryCache = new Map([["s1", {}]]);
  const knownSessionsMap = new Map([["s1", {}]]);
  const { ctrl, storageMap, win } = makeBaseController({
    sessionMemoryCache,
    knownSessionsMap,
    readUnreadSessionIds: () => unreadSet,
    writeUnreadSessionIds: (s) => { unreadSet = s; },
  });
  storageMap.set("pi-enh-pinned", JSON.stringify(["s1", "s2"]));
  ctrl.cleanupDeletedSessionEverywhere("s1", async (sid) => {
    restoredCalled.push(sid);
    return { ok: true };
  });
  assert.equal(sessionMemoryCache.has("s1"), false);
  assert.equal(knownSessionsMap.has("s1"), false);
  assert.deepEqual([...ctrl.readStoredSessionIds("pi-enh-pinned")], ["s2"]);
  assert.deepEqual([...unreadSet], ["s2"]);
  assert.deepEqual(restoredCalled, ["s1"]);
  assert.equal(win.__PI_ENH_PINNED_MANIFEST__.length, 1);

  restoredCalled = [];
  ctrl.cleanupDeletedSessionEverywhere("codex:abc", async (sid) => {
    restoredCalled.push(sid);
    return { ok: true };
  });
  assert.deepEqual(restoredCalled, []);
});

test("readStoredSessionIds falls back to SSR bootstrap archived IDs only before IDB snapshot exists", () => {
  let rawState = { exists: false, entries: [] };
  let storedEntries = [];
  const { ctrl } = makeBaseController({
    window: {
      __PI_ENH_NATIVE_STATE_API__: true,
      __PI_ENH_BOOTSTRAP_ARCHIVED_IDS__: ["arch-1", "arch-2", ""],
      dispatchEvent() {},
    },
    getArchiveIdbEngine: () => ({
      createArchiveIdbRuntime: () => ({
        readStoredArchivedEntries: () => storedEntries,
        readRawStoredArchivedState: () => rawState,
        normalizeArchivedEntry: (item) => item,
        archiveRecordEqual: (a, b) => a === b,
        archiveEntryMap: () => new Map(),
      }),
    }),
  });

  // Before IDB has an authoritative snapshot, bootstrap archived IDs prevent unarchived flash
  assert.deepEqual([...ctrl.readStoredSessionIds("pi-enh-archived")], ["arch-1", "arch-2"]);

  // Once IDB opens with an empty committed snapshot (e.g. user unarchived all), IDB becomes authoritative
  rawState = { exists: true, entries: [] };
  assert.deepEqual([...ctrl.readStoredSessionIds("pi-enh-archived")], []);

  // Without IDB runtime ready at all, bootstrap fallback still applies
  const { ctrl: noIdbCtrl } = makeBaseController({
    window: {
      __PI_ENH_NATIVE_STATE_API__: true,
      __PI_ENH_BOOTSTRAP_ARCHIVED_IDS__: ["arch-solo"],
      dispatchEvent() {},
    },
    getArchiveIdbEngine: () => null,
  });
  assert.deepEqual([...noIdbCtrl.readStoredSessionIds("pi-enh-archived")], ["arch-solo"]);
});
