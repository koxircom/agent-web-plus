import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  SESSION_TAGS_STORAGE_KEY,
  SESSION_TAG_MAPPING_STORAGE_KEY,
  SESSION_TAG_PALETTE,
  readSessionTags,
  writeSessionTagMappings,
  readSessionTagMappings,
  countSessionTagUsage,
  getRecommendedTagColor,
  createSessionTag,
  updateSessionTag,
  deleteSessionTag,
} = await jiti.import("./session-tags.ts");

function makeStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, val) {
      map.set(key, String(val));
    },
  };
}

test("creates, renames, recolors, and deduplicates session tags", () => {
  const store = makeStorage();
  const created = createSessionTag("  重点跟踪  ", "#38bdf8", store);
  assert.ok(created);
  assert.equal(created.name, "重点跟踪");
  assert.equal(created.color, "#38bdf8");

  const dup = createSessionTag("重点跟踪", "#fb7185", store);
  assert.equal(dup?.id, created.id);
  assert.equal(readSessionTags(store).length, 1);

  assert.equal(updateSessionTag(created.id, { name: "已验收", color: "#34d399" }, store), true);
  const [updated] = readSessionTags(store);
  assert.equal(updated.name, "已验收");
  assert.equal(updated.color, "#34d399");
});

test("deletes tags and cleans up session tag mappings", () => {
  const store = makeStorage();
  const t1 = createSessionTag("A", "#38bdf8", store);
  const t2 = createSessionTag("B", "#34d399", store);
  writeSessionTagMappings({ s1: [t1.id, t2.id], s2: [t1.id] }, store);

  assert.equal(countSessionTagUsage(t1.id, undefined, store), 2);
  assert.equal(deleteSessionTag(t1.id, store), true);
  assert.deepEqual(readSessionTags(store).map((t) => t.id), [t2.id]);
  assert.deepEqual(readSessionTagMappings(store), { s1: [t2.id] });
  assert.equal(countSessionTagUsage(t1.id, undefined, store), 0);
  assert.equal(Boolean(store.getItem(SESSION_TAGS_STORAGE_KEY)), true);
  assert.equal(Boolean(store.getItem(SESSION_TAG_MAPPING_STORAGE_KEY)), true);
});

test("recommends the least-used color from palette", () => {
  const first = getRecommendedTagColor([]);
  assert.equal(first.color, SESSION_TAG_PALETTE[0].color);
  const next = getRecommendedTagColor([{ id: "1", name: "t", color: SESSION_TAG_PALETTE[0].color }]);
  assert.equal(next.color, SESSION_TAG_PALETTE[1].color);
});
