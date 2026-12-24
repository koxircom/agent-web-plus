import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { utimesSync } from "node:fs";
import {
  clearSessionSearchCache,
  getSessionSearchCacheStats,
  getSessionSearchMetrics,
  resetSessionSearchMetrics,
  searchSessionContents,
  searchSingleSessionContents,
  SESSION_SEARCH_CACHE_MAX_BYTES,
  SESSION_SEARCH_CACHE_MAX_ENTRY_BYTES,
} from "./session-search.ts";
import { reconcileSessionSearchResults } from "./session-search-order.ts";

function fixture(t, entries, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-search-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return { id: "session", path, cwd: dir, created: "2026-01-01", modified: "2026-01-01", firstMessage: "first", messageCount: entries.length, ...overrides };
}

function message(role, content) {
  return { type: "message", message: { role, content } };
}

test("reconciles fresh search rows with current catalog data and preserves global recency", () => {
  const current = { id: "old", modified: "2026-02-01", name: "old catalog title", pinned: true };
  const freshResponseSession = { id: "old", modified: "2026-02-02", name: "fresh API title" };
  const results = [
    { session: freshResponseSession, searchTimestamp: Date.parse("2026-02-02"), searchGroup: "current" },
    { session: { id: "new", modified: "2026-03-01", name: "new API session" }, searchTimestamp: Date.parse("2026-03-01"), searchGroup: "archived" },
    { session: { id: "unknown", modified: "2026-04-01", name: "unknown time" }, searchTimestamp: null, searchGroup: "other" },
  ];
  const ordered = reconcileSessionSearchResults(results, new Map([["old", current]]));
  assert.deepEqual(ordered.map((item) => item.session.id), ["new", "old", "unknown"]);
  assert.equal(ordered[0].session.name, "new API session");
  assert.equal(ordered[1].session.name, "fresh API title");
  assert.equal(ordered[1].session.modified, "2026-02-02");
  assert.equal(ordered[1].session.pinned, true);
});

test("finds one literal, case-insensitive snippet per session, newest first", async (t) => {
  const older = fixture(t, [{ ...message("user", "before NEEDLE after"), id: "matched-entry" }, message("user", "needle again")], { id: "older" });
  const newer = fixture(t, [message("assistant", [{ type: "text", text: "another needle" }])], { id: "newer", modified: "2026-02-01" });
  const result = await searchSessionContents([older, newer], " needle ");
  assert.deepEqual(result.results.map(({ session }) => session.id), ["newer", "older"]);
  assert.deepEqual(result.results[1], { session: older, entryId: "matched-entry", blockIndex: 0, before: "before ", match: "NEEDLE", after: " after" });
  assert.equal(result.truncated, false);

  const literal = fixture(t, [message("user", "a".repeat(40) + "!"), message("user", "literal (a+)+$ and [test].*")]);
  assert.equal((await searchSessionContents([literal], "(a+)+$")).results[0].match, "(a+)+$");
  assert.equal((await searchSessionContents([literal], "[test].*")).results[0].match, "[test].*");
});

test("identifies the matching text block across thinking, tools and multiple text blocks", async (t) => {
  const session = fixture(t, [message("assistant", [
    { type: "thinking", thinking: "pi-cwd-spark" },
    { type: "text", text: "earlier text" },
    { type: "toolCall", name: "read", arguments: {} },
    { type: "text", text: "正文 pi-cwd-spark" },
    { type: "text", text: "later text" },
  ])]);
  assert.equal((await searchSessionContents([session], "pi-cwd-spark")).results[0].blockIndex, 3);
  assert.equal((await searchSessionContents([session], "earlier text")).results[0].blockIndex, 1);
  assert.equal((await searchSessionContents([session], "later text")).results[0].blockIndex, 4);
  assert.equal((await searchSessionContents([session], "spark\nlater")).results[0].blockIndex, 3);
});

test("searches historical text, excluding tools, thinking, images, summaries and transient sessions", async (t) => {
  const hidden = fixture(t, [
    message("toolResult", "needle"),
    message("assistant", [{ type: "thinking", thinking: "needle" }, { type: "toolCall", arguments: { text: "needle" } }, { type: "image", data: "needle" }]),
    { type: "compaction", summary: "needle" },
    { type: "custom", data: "needle" },
    message("user", null),
    null,
  ]);
  assert.deepEqual((await searchSessionContents([hidden], "needle")).results, []);
  const history = fixture(t, [message("user", "needle before compaction"), { type: "compaction", summary: "summary" }, message("user", "current")]);
  assert.equal((await searchSessionContents([history], "needle")).results.length, 1);
  assert.deepEqual((await searchSessionContents([{ ...history, transient: true }], "needle")).results, []);
});

test("keeps Unicode offsets correct and bounds snippets around the actual match", async (t) => {
  const session = fixture(t, [message("user", `${"x".repeat(200)}\n\u0130 中文 NEEDLE \n${"y".repeat(200)}`)]);
  const result = await searchSessionContents([session], "needle");
  assert.equal(result.results[0].match, "NEEDLE");
  assert.ok(result.results[0].before.startsWith("..."));
  assert.ok(result.results[0].after.endsWith("..."));
  assert.ok(result.results[0].before.length <= 83);
  assert.doesNotMatch(result.results[0].before, /\n/);
  assert.equal((await searchSessionContents([session], "中文")).results[0].match, "中文");
});

test("handles malformed lines and reports oversized content as incomplete", async (t) => {
  const session = fixture(t, [message("user", "x".repeat(1024 * 1024 + 1)), message("user", "needle")]);
  const missing = { ...session, id: "missing", path: join(session.cwd, "missing.jsonl") };
  const result = await searchSessionContents([missing, session], "needle");
  assert.equal(result.results.length, 1);
  assert.equal(result.truncated, true);
  writeFileSync(session.path, `invalid\n${JSON.stringify(message("user", "needle"))}\n{"type":`);
  assert.equal((await searchSessionContents([session], "needle")).results.length, 1);
});

test("searches text after a large image block and preserves its block index", async (t) => {
  const session = fixture(t, [{
    ...message("user", [
      { type: "image", data: "A".repeat(2_400_000), mimeType: "image/png" },
      { type: "text", text: "画面说明 needle" },
    ]),
    id: "large-image-entry",
  }]);
  const result = await searchSessionContents([session], "needle");
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].entryId, "large-image-entry");
  assert.equal(result.results[0].blockIndex, 1);
  assert.equal(result.truncated, false);
});

test("handles empty, oversized and cancelled queries without reading a session", async (t) => {
  const session = fixture(t, [message("user", "needle")]);
  assert.deepEqual(await searchSessionContents([session], "  "), { results: [], truncated: false });
  await assert.rejects(searchSessionContents([session], "x".repeat(201)), RangeError);
  const cancelled = await searchSessionContents([session], "needle", AbortSignal.abort());
  assert.equal(cancelled.truncated, true);
  assert.deepEqual(cancelled.results, []);
  assert.ok(cancelled.coverage.reasons.includes("search_interrupted"));
});

test("bounds bytes read from a single file and reports the unsearched remainder", async (t) => {
  const session = fixture(t, []);
  writeFileSync(session.path, " ".repeat(16 * 1024 * 1024) + "\n" + JSON.stringify(message("user", "needle")));
  const limited = await searchSessionContents([session], "needle");
  assert.equal(limited.truncated, true);
  assert.deepEqual(limited.results, []);
  assert.ok(limited.coverage.reasons.includes("file_bytes_limit"));
  assert.equal(limited.coverage.fileByteLimitHits, 1);
});

test("reports truncation when the final candidate reaches the remaining total-byte budget", async (t) => {
  const first = fixture(t, []);
  const last = fixture(t, []);
  writeFileSync(first.path, " ".repeat(15));
  writeFileSync(last.path, " ".repeat(20) + "needle");
  const result = await searchSessionContents([first, last], "needle", undefined, {
    maxFiles: 10, maxResults: 10, maxFileBytes: 20, maxTotalBytes: 25, timeBudgetMs: 3_000,
  });
  assert.equal(result.truncated, true);
  assert.deepEqual(result.results, []);
  assert.ok(result.coverage.reasons.includes("total_bytes_limit"));
  assert.equal(result.coverage.scannedSessions, 2);
});

test("checks the deadline inside the final file, before the matching line", async (t) => {
  const session = fixture(t, [message("user", "no match"), message("user", "needle")]);
  let ticks = 0;
  t.mock.method(Date, "now", () => ++ticks <= 3 ? 0 : 4000);
  const timed = await searchSessionContents([session], "needle", undefined, { timeBudgetMs: 3000 });
  assert.equal(timed.truncated, true);
  assert.deepEqual(timed.results, []);
  assert.ok(timed.coverage.reasons.includes("time_limit"));
});

test("searches past the former 500-file cap while preserving newest-first order", async (t) => {
  const empty = fixture(t, [message("user", "no match")]);
  const match = fixture(t, [message("user", "needle")]);
  const olderCandidates = Array.from({ length: 501 }, (_, index) => ({
    ...empty,
    id: `candidate-${index}`,
    path: index === 500 ? match.path : empty.path,
    modified: new Date(Date.UTC(2026, 0, 2) - index * 1000).toISOString(),
  }));
  const beyondFormerCap = await searchSessionContents(olderCandidates, "needle");
  assert.deepEqual(beyondFormerCap.results.map(({ session }) => session.id), ["candidate-500"]);
  assert.equal(beyondFormerCap.truncated, false);

  const lateNewest = Array.from({ length: 101 }, (_, index) => ({
    ...match,
    id: `newest-${index}`,
    modified: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
  }));
  const newestFirst = await searchSessionContents(lateNewest, "needle", undefined, { maxResults: 100 });
  assert.equal(newestFirst.results[0].session.id, "newest-100");
  assert.equal(newestFirst.results[1].session.id, "newest-99");
  assert.equal(newestFirst.truncated, true);
});

test("returns more than one hundred isolated matching sessions newest first with default limits", async (t) => {
  const sessions = Array.from({ length: 150 }, (_, index) => fixture(t, [message("user", `needle ${index}`)], {
    id: `isolated-${index}`,
    modified: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
  }));
  const result = await searchSessionContents(sessions, "needle");
  assert.ok(result.results.length > 100);
  assert.equal(result.results.length, sessions.length);
  assert.deepEqual(result.results.slice(0, 2).map(({ session }) => session.id), ["isolated-149", "isolated-148"]);
  assert.equal(result.results.at(-1).session.id, "isolated-0");
  assert.equal(result.truncated, false);
});

test("reports file, byte, and result caps even when conversations do not match", async (t) => {
  const session = fixture(t, [message("user", "needle")]);
  const sessions = Array.from({ length: 2_001 }, (_, index) => ({ ...session, id: String(index) }));
  const noMatches = await searchSessionContents(sessions, "absent");
  assert.equal(noMatches.truncated, true);
  assert.deepEqual(noMatches.results, []);
  assert.ok(noMatches.coverage.reasons.includes("file_count_limit"));
  assert.equal(noMatches.coverage.scannedSessions, 2000);
  const capped = await searchSessionContents(sessions, "needle", undefined, { maxResults: 100 });
  assert.equal(capped.results.length, 100);
  assert.equal(capped.truncated, true);
  assert.equal((await searchSessionContents(sessions.slice(0, 30), "needle")).truncated, false);
});


test("a matching session is complete even when its remaining text exceeds the per-file allowance", async (t) => {
  const session = fixture(t, [message("user", "needle")]);
  const original = readFileSync(session.path, "utf8");
  writeFileSync(session.path, original + " ".repeat(10000));
  const result = await searchSessionContents([session], "needle", undefined, { maxFileBytes: Buffer.byteLength(original) + 1 });
  assert.equal(result.results.length, 1);
  assert.equal(result.truncated, false);
});

test("read errors report incomplete coverage without exposing session paths", async (t) => {
  const session = fixture(t, []);
  const result = await searchSessionContents([{ ...session, path: session.path + ".missing" }], "needle");
  assert.equal(result.truncated, true);
  assert.equal(result.coverage.readErrors, 1);
  assert.ok(result.coverage.reasons.includes("read_error"));
  assert.equal(JSON.stringify(result.coverage).includes(session.path), false);
});

test("P0 pre-filter keeps exact parity for escaped quotes, backslashes, unicode escapes, quoted toolResult, and base64 blobs", async (t) => {
  clearSessionSearchCache();
  resetSessionSearchMetrics();
  const base64Blob = "data:image/png;base64," + "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=".repeat(40);
  const session = fixture(t, [
    message("toolResult", "escaped-secret"),
    message("assistant", [{ type: "thinking", thinking: "escaped-secret" }]),
    { type: "custom", data: "escaped-secret" },
    message("user", 'say "hello\\world" and mention "role":"toolResult"'),
    message("assistant", `prefix ${base64Blob} suffix GLB模型`),
  ], { id: "parity-session" });
  // Manually append a line containing JSON \uXXXX escaped "中文"
  const raw = readFileSync(session.path, "utf8");
  writeFileSync(session.path, raw + '{"type":"message","id":"u-esc","message":{"role":"user","content":"\\u4e2d\\u6587 escaped-hit"}}\n');

  assert.equal((await searchSessionContents([session], "escaped-secret")).results.length, 0);
  assert.equal((await searchSessionContents([session], '"hello\\world"')).results.length, 1);
  assert.equal((await searchSessionContents([session], '"role":"toolResult"')).results.length, 1);
  assert.equal((await searchSessionContents([session], "中文")).results[0].entryId, "u-esc");
  const glbRes = await searchSessionContents([session], "glb模型");
  assert.equal(glbRes.results.length, 1);
  assert.equal(glbRes.results[0].match, "GLB模型");
  assert.equal(glbRes.results[0].before.includes("base64,"), false);
});

test("P2 LRU cache hits on repeat scan, invalidates on size/mtimeMs change, and skips entries over 4 MiB cap", async (t) => {
  clearSessionSearchCache();
  resetSessionSearchMetrics();
  const session = fixture(t, [
    message("user", "alpha beta"),
    message("assistant", "gamma delta"),
  ], { id: "cache-session" });

  // Cold scan misses cache
  const cold = await searchSessionContents([session], "gamma");
  assert.equal(cold.results.length, 1);
  const m1 = getSessionSearchMetrics();
  assert.equal(m1.cacheMisses, 1);
  assert.equal(m1.cacheHits, 0);

  // Warm repeat scan hits cache with zero extra JSON.parse calls
  const warm = await searchSessionContents([session], "gamma");
  assert.equal(warm.results.length, 1);
  const m2 = getSessionSearchMetrics();
  assert.equal(m2.cacheHits, 1);
  assert.equal(m2.jsonParseCalls, m1.jsonParseCalls);

  // Single-session Ctrl+F caches full text so a different query is also a cache hit
  const single1 = await searchSingleSessionContents(session, "alpha");
  assert.equal(single1.results.length, 1);
  const m3 = getSessionSearchMetrics();
  const single2 = await searchSingleSessionContents(session, "delta");
  assert.equal(single2.results.length, 1);
  const m4 = getSessionSearchMetrics();
  assert.equal(m4.cacheHits, m3.cacheHits + 1);
  assert.equal(m4.jsonParseCalls, m3.jsonParseCalls);

  // Updating content & mtime invalidates cache
  writeFileSync(session.path, JSON.stringify(message("user", "new-content-after-edit")) + "\n");
  const future = new Date(Date.now() + 5000);
  utimesSync(session.path, future, future);
  assert.equal((await searchSessionContents([session], "gamma")).results.length, 0);
  assert.equal((await searchSessionContents([session], "new-content-after-edit")).results.length, 1);

  // Single-session full text > 4 MiB is not cached
  clearSessionSearchCache();
  assert.equal(SESSION_SEARCH_CACHE_MAX_BYTES, 64 * 1024 * 1024);
  assert.equal(SESSION_SEARCH_CACHE_MAX_ENTRY_BYTES, 4 * 1024 * 1024);
  const hugeText = "h".repeat(2_200_000);
  const hugeSession = fixture(t, [message("user", hugeText + " end-marker")], { id: "huge-session" });
  const hugeRes = await searchSingleSessionContents(hugeSession, "end-marker");
  assert.equal(hugeRes.results.length, 1);
  assert.equal(getSessionSearchCacheStats().entries, 0);
});

test("P1 bounded concurrency preserves deterministic newest-first order and aborts promptly", async (t) => {
  clearSessionSearchCache();
  const sessions = Array.from({ length: 24 }, (_, idx) =>
    fixture(t, [message("user", `worker-needle-${idx}`)], {
      id: `concurrent-${idx}`,
      modified: new Date(Date.UTC(2026, 5, 1) + idx * 1000).toISOString(),
    }),
  );
  const res = await searchSessionContents(sessions, "worker-needle-", undefined, { maxResults: 10 });
  assert.equal(res.results.length, 10);
  assert.equal(res.truncated, true);
  assert.deepEqual(
    res.results.map((r) => r.session.id),
    Array.from({ length: 10 }, (_, i) => `concurrent-${23 - i}`),
  );

  // Aborting controller stops scan immediately with search_interrupted
  const ac = new AbortController();
  ac.abort();
  const aborted = await searchSessionContents(sessions, "worker-needle-", ac.signal);
  assert.equal(aborted.truncated, true);
  assert.deepEqual(aborted.results, []);
  assert.ok(aborted.coverage.reasons.includes("search_interrupted"));
});
