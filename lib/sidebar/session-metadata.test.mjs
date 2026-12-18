import test from "node:test";
import assert from "node:assert/strict";
import {
  computeOdooAddonsSessionsSignature,
  isConfirmedOdooAddonStatus,
  normalizeSessionOdooAddonItems,
  saveSessionTagsBackupSnapshotIfNeeded,
  resetSidebarMetadataEngineForTest,
} from "./session-metadata.ts";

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

test("Odoo addon version comparison marks stale sessions as not latest", () => {
  const manifest = {
    latestVersions: { kx_product_image_search: "18.0.1.2.69" },
    latestSources: {
      kx_product_image_search: {
        sessionId: "new-session",
        engine: "antigravity",
        sessionTitle: "图片搜索升级",
        updatedAt: "2026-12-17T08:00:00Z",
        version: "18.0.1.2.69",
      },
    },
    latestByAddon: {
      kx_product_image_search: { sessionId: "old-session", updatedAt: "2026-12-16T12:20:35.689Z", version: "18.0.1.2.60" },
    },
    sessions: {
      "old-session": [{ technical: "kx_product_image_search", status: "已更新", version: "18.0.1.2.60" }],
      "fresh-session": [{ technical: "kx_product_image_search", status: "已更新", version: "18.0.1.2.69" }],
    },
  };
  const stale = normalizeSessionOdooAddonItems(manifest.sessions["old-session"], "old-session", manifest);
  assert.equal(stale.length, 1);
  assert.equal(stale[0].isLatest, false);
  assert.equal(stale[0].tone, "default");
  assert.equal(stale[0].latestVersion, "18.0.1.2.69");
  assert.equal(stale[0].latestSource?.engine, "antigravity");
  assert.equal(stale[0].latestSource?.sessionTitle, "图片搜索升级");

  const fresh = normalizeSessionOdooAddonItems(manifest.sessions["fresh-session"], "fresh-session", manifest);
  assert.equal(fresh[0].isLatest, true);
  assert.equal(fresh[0].tone, "latest");

  // Latest version changes alone must invalidate the manifest signature so the sidebar re-renders.
  const sigA = computeOdooAddonsSessionsSignature(manifest);
  const sigB = computeOdooAddonsSessionsSignature({ ...manifest, latestVersions: { kx_product_image_search: "18.0.1.2.70" } });
  assert.notEqual(sigA, sigB);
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
