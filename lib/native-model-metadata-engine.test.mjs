import test from "node:test";
import assert from "node:assert/strict";
import {
  SESSION_MODEL_STORAGE_KEY,
  isDraftSessionModelId,
  createModelMetadataController,
  installNativeModelMetadataEngine,
} from "./native-model-metadata-engine.ts";

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem(k) { return data.has(k) ? data.get(k) : null; },
    setItem(k, v) { data.set(k, String(v)); },
    removeItem(k) { data.delete(k); },
    dump() { return Object.fromEntries(data.entries()); },
  };
}

test("isDraftSessionModelId rejects new: draft session IDs", () => {
  assert.equal(isDraftSessionModelId("new:123"), true);
  assert.equal(isDraftSessionModelId("sess-1"), false);
  assert.equal(isDraftSessionModelId(null), false);
});

test("model metadata controller persists payload metadata, skips codex/deleted requests, and handles storage sync", async () => {
  const storage = createMemoryStorage();
  const events = [];
  const win = { dispatchEvent: (e) => events.push({ type: e.type, detail: e.detail }) };
  let fetchCount = 0;
  const ctrl = createModelMetadataController({
    window: win,
    localStorage: storage,
    fetchFn: async () => {
      fetchCount += 1;
      return { ok: true, json: async () => ({ context: { model: { provider: "openai", modelId: "gpt-5" }, thinkingLevel: "high" } }) };
    },
    isDisposed: () => false,
    isPluginEnabled: () => true,
    isSessionDeleted: (id) => id === "deleted-1",
    addManagedTimeout: (fn) => setTimeout(fn, 1),
  });

  ctrl.recordSessionModelMetadataFromPayload("sess-1", {
    context: { model: { provider: "anthropic", modelId: "claude-sonnet" }, thinkingLevel: "medium" },
  });
  assert.equal(ctrl.getStore().get("sess-1")?.modelId, "claude-sonnet");
  assert.equal(ctrl.getStore().get("new:draft"), null);

  // Skip codex & deleted sessions on background request
  ctrl.getStore().request("codex:thread-1");
  ctrl.getStore().request("deleted-1");
  assert.equal(ctrl.getPendingQueue().length, 0);
  assert.equal(fetchCount, 0);

  // Storage update with newer timestamp wins
  ctrl.handleStorageEvent({
    key: SESSION_MODEL_STORAGE_KEY,
    newValue: JSON.stringify({
      "sess-2": { provider: "google", modelId: "gemini-pro", thinkingLevel: "low", updatedAt: Date.now() },
    }),
  });
  assert.equal(ctrl.getStore().get("sess-2")?.modelId, "gemini-pro");
  assert.ok(events.some((e) => e.detail?.sessionId === "sess-2"));
});

test("installNativeModelMetadataEngine attaches global singleton safely", () => {
  const prevWin = globalThis.window;
  const fakeWin = { dispatchEvent() {} };
  globalThis.window = fakeWin;
  try {
    const api = installNativeModelMetadataEngine();
    assert.ok(api);
    assert.equal(fakeWin.__PI_ENH_MODEL_METADATA_ENGINE__, api);
    assert.equal(installNativeModelMetadataEngine(), api);
  } finally {
    globalThis.window = prevWin;
  }
});
