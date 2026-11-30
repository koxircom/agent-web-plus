import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const watermarksMod = await jiti.import("./native-sidebar-watermarks.ts");

const {
  SESSION_READ_WATERMARKS_STORAGE_KEY,
  READ_WATERMARKS_REVISION_STORAGE_KEY,
  UNREAD_SESSION_STORAGE_KEY,
  pruneWatermarks,
  readSessionReadWatermarks,
  writeSessionReadWatermarks,
  readLegacyUnreadSessionIds,
  writeLegacyUnreadSessionIds,
  recordSessionReadWatermark,
  recordSessionManualUnread,
  mergeRemoteSessionReadWatermarks,
  createSidebarWatermarksSync,
  registerNativeWatermarksBridge,
} = watermarksMod;

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

test("pruneWatermarks keeps the most recent N entries sorted by readAt/markedAt", () => {
  const input = {
    s1: { manualUnread: false, readAt: 100 },
    s2: { manualUnread: true, markedAt: 300 },
    s3: { manualUnread: false, readAt: 200 },
  };
  const pruned = pruneWatermarks(input, 2);
  assert.deepEqual(Object.keys(pruned), ["s2", "s3"]);
});

test("recordSessionReadWatermark and recordSessionManualUnread keep idempotency and storage keys compatible", () => {
  const storage = createMemoryStorage();
  assert.equal(recordSessionReadWatermark("s1", null, { storage }), false);
  assert.equal(
    recordSessionReadWatermark("s1", { id: "s1", runId: "r1", messageCount: 4 }, { storage, now: 1000 }),
    true,
  );
  assert.equal(
    recordSessionReadWatermark("s1", { id: "s1", runId: "r1", messageCount: 4 }, { storage, now: 1200 }),
    false,
  );
  assert.deepEqual(readSessionReadWatermarks(storage), {
    s1: { runId: "r1", messageCount: 4, manualUnread: false, readAt: 1000 },
  });

  assert.equal(recordSessionManualUnread("s1", { storage, now: 2000 }), true);
  assert.equal(recordSessionManualUnread("s1", { storage, now: 2100 }), false);
  assert.equal(readSessionReadWatermarks(storage).s1.manualUnread, true);
  assert.equal(readSessionReadWatermarks(storage).s1.markedAt, 2000);
});

test("legacy pi-web:unread-session-ids reader/writer handles invalid payloads safely", () => {
  const storage = createMemoryStorage({ [UNREAD_SESSION_STORAGE_KEY]: "{bad-json" });
  assert.deepEqual([...readLegacyUnreadSessionIds(storage)], []);
  writeLegacyUnreadSessionIds(new Set(["a", "b"]), storage);
  assert.deepEqual([...readLegacyUnreadSessionIds(storage)], ["a", "b"]);
  writeLegacyUnreadSessionIds(new Set(), storage);
  assert.equal(storage.getItem(UNREAD_SESSION_STORAGE_KEY), null);
});

test("mergeRemoteSessionReadWatermarks prefers newer timestamps and tie-breaks manualUnread changes", () => {
  const local = {
    keepLocal: { runId: "r1", messageCount: 2, manualUnread: false, readAt: 500 },
    tieFlip: { runId: "r2", messageCount: 3, manualUnread: true, markedAt: 400 },
  };
  const remote = {
    keepLocal: { runId: "r1", messageCount: 1, manualUnread: true, markedAt: 300 },
    tieFlip: { runId: "r2", messageCount: 3, manualUnread: false, readAt: 400 },
    newRemote: { runId: "r3", messageCount: 5, manualUnread: false, readAt: 600 },
  };
  const result = mergeRemoteSessionReadWatermarks(local, remote);
  assert.equal(result.changed, true);
  assert.equal(result.watermarks.keepLocal.manualUnread, false);
  assert.equal(result.watermarks.tieFlip.manualUnread, false);
  assert.equal(result.watermarks.newRemote.readAt, 600);
  assert.deepEqual(result.readSessionIds.sort(), ["newRemote", "tieFlip"]);
});

test("persistReadWatermarksToServer debounces, strips archivedSnapshots, and advances revision", async () => {
  const storage = createMemoryStorage({
    [SESSION_READ_WATERMARKS_STORAGE_KEY]: JSON.stringify({
      s1: { runId: "r1", messageCount: 2, manualUnread: false, readAt: 5000 },
    }),
    [READ_WATERMARKS_REVISION_STORAGE_KEY]: "10",
  });
  const calls = [];
  const sync = createSidebarWatermarksSync({
    debounceMs: 5,
    now: () => 25,
    defaultAdapter: {
      isPluginEnabled: () => true,
      storage,
      fetchImpl: async (url, init) => {
        calls.push({ url, method: init?.method || "GET", body: init?.body ? JSON.parse(init.body) : null });
        if (!init?.method || init.method === "GET") {
          return new Response(
            JSON.stringify({
              providers: { openai: {} },
              sessionReadWatermarksRevision: 20,
              archivedSessions: [{ id: "arch-1" }],
              archivedRevision: 99,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
  });

  const [r1, r2] = await Promise.all([
    sync.persistReadWatermarksToServer(),
    sync.persistReadWatermarksToServer(),
  ]);
  assert.equal(r1, true);
  assert.equal(r2, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, "PUT");
  assert.equal("archivedSessions" in calls[1].body, false);
  assert.equal("archivedRevision" in calls[1].body, false);
  assert.equal(calls[1].body.sessionReadWatermarksRevision, 25);
  assert.equal(calls[1].body.sessionReadWatermarks.s1.runId, "r1");
  assert.equal(storage.getItem(READ_WATERMARKS_REVISION_STORAGE_KEY), "25");
});

test("syncManifestReadWatermarks merges newer remote entries and triggers completion callbacks", async () => {
  const storage = createMemoryStorage({
    [READ_WATERMARKS_REVISION_STORAGE_KEY]: "1",
  });
  const completed = [];
  let syncedCount = 0;
  const sync = createSidebarWatermarksSync({
    defaultAdapter: {
      storage,
      onCompletedRead: (id) => completed.push(id),
      onSynced: () => { syncedCount += 1; },
      fetchImpl: async () => new Response(
        JSON.stringify({
          sessionReadWatermarksRevision: 8,
          sessionReadWatermarks: {
            s1: { runId: "r1", messageCount: 2, manualUnread: false, readAt: 900 },
            s2: { runId: "r2", messageCount: 1, manualUnread: true, markedAt: 950 },
          },
        }),
        { status: 200 },
      ),
    },
  });

  await sync.syncManifestReadWatermarks();
  assert.equal(storage.getItem(READ_WATERMARKS_REVISION_STORAGE_KEY), "8");
  assert.equal(readSessionReadWatermarks(storage).s1.runId, "r1");
  assert.equal(readSessionReadWatermarks(storage).s2.manualUnread, true);
  assert.deepEqual(completed, ["s1"]);
  assert.equal(syncedCount, 1);
});

test("registerNativeWatermarksBridge mounts and cleans up window bridge safely", () => {
  const win = {};
  const cleanup = registerNativeWatermarksBridge(win);
  assert.equal(typeof win.__PI_ENH_NATIVE_WATERMARKS__.syncManifestReadWatermarks, "function");
  assert.equal(typeof win.__PI_ENH_NATIVE_WATERMARKS__.persistReadWatermarksToServer, "function");
  cleanup();
  assert.equal(win.__PI_ENH_NATIVE_WATERMARKS__, undefined);
});