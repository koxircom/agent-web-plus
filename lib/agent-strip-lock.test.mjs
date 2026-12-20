import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  AGENT_STRIP_LOCK_STORAGE_KEY,
  loadAgentStripLocked,
  saveAgentStripLocked,
} = await jiti.import("./agent-strip-lock.ts");

function memoryStorage() {
  const store = new Map();
  return {
    store,
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  };
}

test("the Agents strip starts unlocked, and its lock survives a reload", () => {
  const storage = memoryStorage();
  assert.equal(loadAgentStripLocked(storage), false);
  saveAgentStripLocked(true, storage);
  assert.equal(loadAgentStripLocked(storage), true);
  assert.equal(storage.getItem(AGENT_STRIP_LOCK_STORAGE_KEY), "true");
  saveAgentStripLocked(false, storage);
  assert.equal(loadAgentStripLocked(storage), false);
});

test("the strip's lock stays isolated from sibling browser flags", () => {
  const storage = memoryStorage();
  const siblingKey = "pi-web:minimap-preview-locked";
  saveAgentStripLocked(true, storage);
  assert.equal(storage.getItem(siblingKey), null);
  storage.setItem(siblingKey, "true");
  saveAgentStripLocked(false, storage);
  assert.equal(storage.getItem(siblingKey), "true");
  assert.equal(loadAgentStripLocked(storage), false);
});

test("unavailable or throwing storage falls back safely without throwing", () => {
  assert.equal(loadAgentStripLocked(null), false);
  assert.doesNotThrow(() => saveAgentStripLocked(true, null));

  const broken = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  assert.equal(loadAgentStripLocked(broken), false);
  assert.doesNotThrow(() => saveAgentStripLocked(true, broken));
});
