import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
});

const {
  isChunkLoadError,
  shouldAutoReloadForChunkError,
  CHUNK_RELOAD_COOLDOWN_MS,
} = await jiti.import("./chunk-load-recovery.ts");

test("isChunkLoadError recognizes ChunkLoadError, dynamic import failures, and nested causes", () => {
  const byName = new Error("Failed");
  byName.name = "ChunkLoadError";
  assert.equal(isChunkLoadError(byName), true);

  assert.equal(isChunkLoadError(new Error("Loading chunk 4921 failed.")), true);
  assert.equal(isChunkLoadError(new Error("Failed to fetch dynamically imported module: /_next/static/chunks/abc.js")), true);
  assert.equal(isChunkLoadError(new Error("Importing a module script failed.")), true);
  assert.equal(isChunkLoadError(new Error("Wrapper error", { cause: new Error("error loading dynamically imported module") })), true);

  assert.equal(isChunkLoadError(new TypeError("Cannot read properties of undefined")), false);
  assert.equal(isChunkLoadError(null), false);
});

test("shouldAutoReloadForChunkError enforces cooldown and handles storage errors", () => {
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, v); },
  };

  assert.equal(shouldAutoReloadForChunkError(storage, 100_000), true);
  assert.equal(shouldAutoReloadForChunkError(storage, 105_000), false);
  assert.equal(shouldAutoReloadForChunkError(storage, 100_000 + CHUNK_RELOAD_COOLDOWN_MS), true);

  const brokenStorage = {
    getItem: () => { throw new Error("SecurityError"); },
    setItem: () => { throw new Error("QuotaExceeded"); },
  };
  assert.equal(shouldAutoReloadForChunkError(brokenStorage, 100_000), false);
  assert.equal(shouldAutoReloadForChunkError(null, 100_000), false);
});
