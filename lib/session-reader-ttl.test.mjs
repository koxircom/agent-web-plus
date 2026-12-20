import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  SM_CACHE_LIMITS,
  invalidateSessionManagerCache,
  openSessionManager,
  pruneIdleSessionManagerCache,
} = await jiti.import("./session-reader.ts");

test("pruneIdleSessionManagerCache evicts idle SessionManager entries after TTL and expired list caches", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sm-ttl-"));
  const fileA = join(dir, "a.jsonl");
  const fileB = join(dir, "b.jsonl");
  const originalMaxIdleMs = SM_CACHE_LIMITS.maxIdleMs;
  t.after(() => {
    SM_CACHE_LIMITS.maxIdleMs = originalMaxIdleMs;
    invalidateSessionManagerCache();
    globalThis.__piSmCacheSweepTimer && clearInterval(globalThis.__piSmCacheSweepTimer);
    globalThis.__piSmCacheSweepTimer = undefined;
    globalThis.__piSessionListCache = undefined;
    globalThis.__piSessionSummaryCache = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  const now = new Date().toISOString();
  writeFileSync(fileA, JSON.stringify({ type: "session", version: 3, id: "s-a", timestamp: now, cwd: dir }) + "\n");
  writeFileSync(fileB, JSON.stringify({ type: "session", version: 3, id: "s-b", timestamp: now, cwd: dir }) + "\n");

  invalidateSessionManagerCache();
  openSessionManager(fileA);
  openSessionManager(fileB);
  assert.equal(globalThis.__piSmCache?.size, 2);

  // Backdate entry A beyond maxIdleMs while touching B right before sweep.
  const cache = globalThis.__piSmCache;
  assert.ok(cache);
  for (const [k, entry] of cache.entries()) {
    if (k.includes("a.jsonl")) entry.lastAccessedAt = 1_000;
    else entry.lastAccessedAt = 1_000_000;
  }
  SM_CACHE_LIMITS.maxIdleMs = 15 * 60 * 1000;
  globalThis.__piSessionListCache = { agentDir: dir, data: [], ts: 1_000, generation: 0 };
  globalThis.__piSessionSummaryCache = { agentDir: dir, data: [], ts: 1_000, generation: 0 };

  const evicted = pruneIdleSessionManagerCache(1_000 + 16 * 60 * 1000);
  assert.equal(evicted, 1);
  assert.equal(cache.size, 1);
  assert.equal(globalThis.__piSessionListCache, undefined);
  assert.equal(globalThis.__piSessionSummaryCache, undefined);
});
