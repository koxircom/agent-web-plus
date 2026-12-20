import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  clearSessionSearchCache,
  getSessionSearchMetrics,
  resetSessionSearchMetrics,
  searchSessionContents,
} from "./session-search.ts";
import {
  closeSessionSearchIndexStore,
  getSessionSearchIndexStore,
  pruneSessionSearchIndex,
  resetSessionSearchIndexForTests,
  stripLargeBase64DataUrisFast,
  warmSessionSearchIndex,
} from "./session-search-index.ts";
import {
  resetSessionSearchIndexWarmupStateForTests,
  startSessionSearchIndexWarmup,
  waitForActiveSessionSearchIndexWarmup,
} from "./session-search-index-warmup.ts";

function message(role, content, id) {
  return {
    ...(id ? { id } : {}),
    type: "message",
    message: { role, content },
  };
}

function useIndexEnv(t) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-search-index-"));
  const indexPath = join(dir, "session-search-index.sqlite");
  const previous = process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH;
  process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH = indexPath;
  resetSessionSearchIndexForTests();
  clearSessionSearchCache();
  resetSessionSearchMetrics();
  resetSessionSearchIndexWarmupStateForTests();
  t.after(async () => {
    await waitForActiveSessionSearchIndexWarmup();
    resetSessionSearchIndexForTests();
    if (previous === undefined) delete process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH;
    else process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, indexPath };
}

let fixtureSeq = 0;
function fixture(dir, entries, overrides = {}) {
  fixtureSeq += 1;
  const id = overrides.id ?? `session-${fixtureSeq}`;
  const filePath = join(dir, `${id}.jsonl`);
  writeFileSync(filePath, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return {
    id,
    path: filePath,
    cwd: dir,
    created: "2026-01-01T00:00:00.000Z",
    modified: overrides.modified ?? "2026-01-01T00:00:00.000Z",
    firstMessage: "first",
    messageCount: entries.length,
    ...overrides,
    path: filePath,
    id,
  };
}

async function primeIndex(...sessions) {
  const result = await warmSessionSearchIndex(sessions);
  clearSessionSearchCache();
  resetSessionSearchMetrics();
  return result;
}

test("indexed search preserves literal snippets, block indexes, filtering and order", async (t) => {
  const { dir } = useIndexEnv(t);
  const older = fixture(dir, [
    { ...message("user", "before NEEDLE after", "matched-entry") },
    message("assistant", [
      { type: "thinking", thinking: "needle hidden" },
      { type: "text", text: "earlier text" },
      { type: "toolCall", name: "read", arguments: {} },
      { type: "text", text: "正文 needle spark" },
    ], "block-entry"),
    message("toolResult", "needle hidden"),
  ], { id: "older", modified: "2026-01-01T00:00:00.000Z" });
  const newer = fixture(dir, [message("assistant", [{ type: "text", text: "another NEEDLE" }])], {
    id: "newer",
    modified: "2026-02-01T00:00:00.000Z",
  });
  await primeIndex(older, newer);

  const result = await searchSessionContents([older, newer], " needle ");
  assert.deepEqual(result.results.map(({ session }) => session.id), ["newer", "older"]);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.results[1], {
    session: older,
    entryId: "matched-entry",
    blockIndex: 0,
    before: "before ",
    match: "NEEDLE",
    after: " after",
  });
  assert.equal(getSessionSearchMetrics().jsonParseCalls, 0);

  const block = await searchSessionContents([older], "spark");
  assert.equal(block.results[0].entryId, "block-entry");
  assert.equal(block.results[0].blockIndex, 3);
  assert.equal((await searchSessionContents([older], "hidden")).results.length, 0);

  const literal = fixture(dir, [message("user", "literal (a+)+$ and [test].* and \"hello\\world\"")]);
  await primeIndex(literal);
  assert.equal((await searchSessionContents([literal], "(a+)+$")).results[0].match, "(a+)+$");
  assert.equal((await searchSessionContents([literal], "[test].*")).results[0].match, "[test].*");
  assert.equal((await searchSessionContents([literal], "\"hello\\world\"")).results.length, 1);
});

test("index persists across store reopen and validates by size/mtime/ctime incrementally", async (t) => {
  const { dir } = useIndexEnv(t);
  const session = fixture(dir, [message("user", "alpha entry")], { id: "persist" });

  const warm = await warmSessionSearchIndex([session]);
  assert.equal(warm.files, 1);
  assert.equal(warm.indexed, 1);
  assert.ok(warm.jsonParseCalls >= 1);
  assert.equal(warm.messages, 1);
  clearSessionSearchCache();
  resetSessionSearchMetrics();

  // A fresh query uses the persisted extract without JSON.parse of the JSONL.
  assert.equal((await searchSessionContents([session], "alpha")).results.length, 1);
  assert.equal(getSessionSearchMetrics().jsonParseCalls, 0);
  assert.ok(getSessionSearchMetrics().cacheHits >= 1);

  const fresh = await searchSessionContents([session], "not-present-anywhere");
  assert.equal(fresh.results.length, 0);
  assert.equal(getSessionSearchMetrics().jsonParseCalls, 0);

  // Store reopen must read the persisted index, not re-read JSONL.
  closeSessionSearchIndexStore();
  const reopened = await searchSessionContents([session], "alpha");
  assert.equal(reopened.results.length, 1);
  assert.equal(getSessionSearchMetrics().jsonParseCalls, 0);

  // Append: new content becomes searchable while older content stays searchable.
  appendFileSync(session.path, JSON.stringify(message("user", "beta appended")) + "\n");
  assert.equal((await searchSessionContents([session], "beta")).results.length, 1);
  assert.equal((await searchSessionContents([session], "alpha")).results.length, 1);

  // Rewrite with same byte length and restored mtime: ctime still invalidates.
  const sameLengthOld = JSON.stringify(message("user", "alpha entry")) + "\n";
  const sameLengthNew = JSON.stringify(message("user", "gamma entry")) + "\n";
  assert.equal(sameLengthOld.length, sameLengthNew.length);
  const before = statSync(session.path);
  await new Promise((resolve) => setTimeout(resolve, 25));
  writeFileSync(session.path, sameLengthNew);
  utimesSync(session.path, before.atime, before.mtime);
  assert.equal((await searchSessionContents([session], "alpha")).results.length, 0);
  assert.equal((await searchSessionContents([session], "gamma")).results.length, 1);

  // New session file is indexed on the next query.
  const added = fixture(dir, [message("user", "new session marker")], { id: "added" });
  assert.equal((await searchSessionContents([session, added], "marker")).results[0].session.id, "added");
});

test("indexed search avoids regex base64 cost and preserves block mapping", async (t) => {
  const { dir } = useIndexEnv(t);
  const blob = "data:image/png;base64," + "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=".repeat(40);
  const session = fixture(dir, [
    message("assistant", [
      { type: "image", data: "A".repeat(2_400_000), mimeType: "image/png" },
      { type: "text", text: `prefix ${blob} suffix GLB模型` },
    ], "image-text-entry"),
  ], { id: "base64-session" });
  await primeIndex(session);
  const result = await searchSessionContents([session], "glb模型");
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].entryId, "image-text-entry");
  assert.equal(result.results[0].blockIndex, 1);
  assert.equal(result.results[0].match, "GLB模型");
  assert.equal(result.results[0].before.includes("base64,"), false);
  const regex = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{256,}/g;
  const sample = `x data:image/webp;base64,${"A".repeat(300)} y data:image/png;base64,short z`;
  assert.equal(stripLargeBase64DataUrisFast(sample), sample.replace(regex, ""));
});

test("indexed search preserves truncation, coverage, byte limits and abort semantics", async (t) => {
  const { dir } = useIndexEnv(t);
  const first = fixture(dir, [message("user", "needle one")], { id: "a", modified: "2026-01-01T00:00:00.000Z" });
  const second = fixture(dir, [message("user", "needle two")], { id: "b", modified: "2026-02-01T00:00:00.000Z" });
  await primeIndex(first, second);
  const capped = await searchSessionContents([first, second], "needle", undefined, { maxResults: 1 });
  assert.equal(capped.results.length, 1);
  assert.equal(capped.results[0].session.id, "b");
  assert.equal(capped.truncated, true);
  assert.ok(capped.coverage.reasons.includes("result_count_limit"));

  const fileCapped = await searchSessionContents([first, second], "needle", undefined, { maxFiles: 1 });
  assert.equal(fileCapped.results.length, 1);
  assert.equal(fileCapped.truncated, true);
  assert.ok(fileCapped.coverage.reasons.includes("file_count_limit"));
  assert.equal(fileCapped.coverage.scannedSessions, 1);

  const aborted = await searchSessionContents([first], "needle", AbortSignal.abort());
  assert.equal(aborted.truncated, true);
  assert.deepEqual(aborted.results, []);
  assert.ok(aborted.coverage.reasons.includes("search_interrupted"));

  const byteSession = fixture(dir, []);
  writeFileSync(byteSession.path, " ".repeat(100) + JSON.stringify(message("user", "late-needle")) + "\n");
  const byteCapped = await searchSessionContents([byteSession], "late-needle", undefined, { maxFileBytes: 64, maxTotalBytes: 1024 });
  assert.equal(byteCapped.results.length, 0);
  assert.equal(byteCapped.truncated, true);
  assert.ok(byteCapped.coverage.reasons.includes("file_bytes_limit"));
  assert.equal(byteCapped.coverage.fileByteLimitHits, 1);

  const smallFirst = fixture(dir, []);
  const smallLast = fixture(dir, []);
  writeFileSync(smallFirst.path, " ".repeat(15));
  writeFileSync(smallLast.path, " ".repeat(20) + "needle");
  const totalCapped = await searchSessionContents([smallFirst, smallLast], "needle", undefined, {
    maxFileBytes: 20, maxTotalBytes: 25, timeBudgetMs: 3_000,
  });
  assert.equal(totalCapped.truncated, true);
  assert.deepEqual(totalCapped.results, []);
  assert.ok(totalCapped.coverage.reasons.includes("total_bytes_limit"));
  assert.equal(totalCapped.coverage.scannedSessions, 2);
});

test("indexed search honors the deadline and does not cache aborted work", async (t) => {
  const { dir } = useIndexEnv(t);
  const session = fixture(dir, [message("user", "no match"), message("user", "needle")], { id: "timeout-session" });
  await primeIndex(session);
  let calls = 0;
  const originalNow = Date.now;
  Date.now = () => (++calls <= 3 ? 0 : 4000);
  t.after(() => { Date.now = originalNow; });
  const timed = await searchSessionContents([session], "needle", undefined, { timeBudgetMs: 3000 });
  assert.equal(timed.truncated, true);
  assert.deepEqual(timed.results, []);
  assert.ok(timed.coverage.reasons.includes("time_limit"));
  Date.now = originalNow;
});

test("empty index returns streaming results and starts non-blocking background warmup", async (t) => {
  const { dir } = useIndexEnv(t);
  const session = fixture(dir, [message("user", "cold needle entry")], { id: "cold" });

  const first = await searchSessionContents([session], "cold needle");
  assert.equal(first.results.length, 1);
  assert.equal(first.results[0].session.id, "cold");
  await waitForActiveSessionSearchIndexWarmup();
  assert.equal(getSessionSearchIndexStore()?.hasAnyFiles(), true);

  resetSessionSearchMetrics();
  clearSessionSearchCache();
  const second = await searchSessionContents([session], "cold needle");
  assert.equal(second.results.length, 1);
  assert.equal(getSessionSearchMetrics().jsonParseCalls, 0);

  // Empty-index fallback stays explicit when truncated by limits.
  await waitForActiveSessionSearchIndexWarmup();
  resetSessionSearchIndexForTests();
  resetSessionSearchMetrics();
  clearSessionSearchCache();
  const other = fixture(dir, [message("user", "needle")], { id: "cold2" });
  const capped = await searchSessionContents([other], "needle", undefined, { maxResults: 0 });
  assert.equal(capped.truncated, true);
  assert.ok(capped.coverage.reasons.includes("result_count_limit"));
  await waitForActiveSessionSearchIndexWarmup();
});

test("warmup never blocks callers and failures are isolated from search", async (t) => {
  const { dir } = useIndexEnv(t);
  const session = fixture(dir, [message("user", "needle for failure test")], { id: "warm-fail" });

  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const handle = startSessionSearchIndexWarmup({
    force: true,
    sessions: [session],
    warm: async () => {
      await gate;
      return { files: 1, indexed: 1, fresh: 0, errors: 0, messages: 1, jsonParseCalls: 1, elapsedMs: 1 };
    },
  });
  assert.equal(handle.started, true);
  let settled = false;
  void handle.completion.then(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(settled, false);
  releaseGate();
  assert.equal((await handle.completion)?.files, 1);

  resetSessionSearchIndexWarmupStateForTests();
  const failed = startSessionSearchIndexWarmup({
    force: true,
    sessions: [session],
    warm: async () => { throw new Error("simulated warmup failure"); },
  });
  assert.equal(await failed.completion, null);

  // Index store unavailable (invalid index path) still leaves search working.
  const previous = process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH;
  const blocker = join(dir, "not-a-directory");
  writeFileSync(blocker, "blocker");
  process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH = join(blocker, "index.sqlite");
  resetSessionSearchIndexForTests();
  resetSessionSearchIndexWarmupStateForTests();
  clearSessionSearchCache();
  t.after(() => {
    if (previous === undefined) delete process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH;
    else process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH = previous;
  });
  const result = await searchSessionContents([session], "failure test");
  assert.equal(result.results.length, 1);
  await waitForActiveSessionSearchIndexWarmup();
});

test("oversized (>32MiB) JSONL lines fall back to streaming instead of silently dropping", async (t) => {
  const { dir } = useIndexEnv(t);
  const bigPath = join(dir, "big.jsonl");
  const pad = "x".repeat(33 * 1024 * 1024);
  const line = JSON.stringify(message("user", `prefix ${pad} needle_after_32mb`)) + "\n";
  writeFileSync(bigPath, line);
  const big = {
    id: "big",
    path: bigPath,
    cwd: dir,
    created: "2026-01-01T00:00:00.000Z",
    modified: "2026-01-01T00:00:00.000Z",
    firstMessage: "",
    messageCount: 1,
  };
  const first = await searchSessionContents([big], "needle_after_32mb", undefined, { timeBudgetMs: 15000 });
  assert.equal(first.results.length, 1);
  assert.equal(first.results[0].match, "needle_after_32mb");
  await waitForActiveSessionSearchIndexWarmup();
  const store = getSessionSearchIndexStore();
  assert.equal(store?.getFileStat(bigPath)?.oversized, true);
  const second = await searchSessionContents([big], "needle_after_32mb", undefined, { timeBudgetMs: 15000 });
  assert.equal(second.results.length, 1);
});

test("pruning removes deleted or renamed rows only for authoritative catalogs", async (t) => {
  const { dir } = useIndexEnv(t);
  const keep = fixture(dir, [message("user", "keep token")], { id: "keep" });
  const removed = fixture(dir, [message("user", "removed token")], { id: "removed" });
  const renamed = fixture(dir, [message("user", "renamed token")], { id: "renamed" });
  const warm = await warmSessionSearchIndex([keep, removed, renamed]);
  assert.equal(warm.indexed, 3);
  assert.equal(warm.prunedFiles ?? 0, 0);

  // Non-authoritative/subset warmup must not delete unrelated fixture rows.
  await warmSessionSearchIndex([keep], { prune: false });
  assert.ok(getSessionSearchIndexStore()?.getFileStat(removed.path));
  assert.ok(getSessionSearchIndexStore()?.getFileStat(renamed.path));

  // Simulate delete + rename: authoritative catalog contains keep + renamed new path.
  rmSync(removed.path);
  const renamedNewPath = join(dir, "renamed-new.jsonl");
  renameSync(renamed.path, renamedNewPath);
  const renamedNew = { ...renamed, id: "renamed-new", path: renamedNewPath };
  const reconciled = await warmSessionSearchIndex([keep, renamedNew], { prune: true });
  assert.equal(reconciled.prunedFiles, 2);
  assert.ok(reconciled.prunedMessages >= 2);
  const store = getSessionSearchIndexStore();
  assert.equal(store?.getFileStat(removed.path), null);
  assert.deepEqual(store?.loadMessages(removed.path), []);
  assert.equal(store?.getFileStat(renamed.path), null);
  assert.deepEqual(store?.loadMessages(renamed.path), []);
  assert.ok(store?.getFileStat(keep.path));
  assert.ok(store?.getFileStat(renamedNewPath));

  // Helper export also prunes against explicit keep paths.
  const pruned = pruneSessionSearchIndex([keep.path]);
  assert.equal(pruned.files, 1);
});

test("corrupt index is quarantined and rebuilt automatically", async (t) => {
  const { dir, indexPath } = useIndexEnv(t);
  const session = fixture(dir, [message("user", "recover needle")], { id: "recover" });
  closeSessionSearchIndexStore();
  writeFileSync(indexPath, "this is definitely not a sqlite database");
  const result = await searchSessionContents([session], "recover needle");
  assert.equal(result.results.length, 1);
  await waitForActiveSessionSearchIndexWarmup();
  const files = readdirSync(dir);
  assert.ok(files.some((name) => name.startsWith("session-search-index.sqlite.corrupt-")));
  assert.equal(getSessionSearchIndexStore()?.hasAnyFiles(), true);
  clearSessionSearchCache();
  resetSessionSearchMetrics();
  const again = await searchSessionContents([session], "recover needle");
  assert.equal(again.results.length, 1);
  assert.equal(getSessionSearchMetrics().jsonParseCalls, 0);
});

test("index files use 0600, persist ino/dev, and migrate older schemas", async (t) => {
  const { dir, indexPath } = useIndexEnv(t);
  const session = fixture(dir, [message("user", "permissions token")], { id: "perm" });
  await warmSessionSearchIndex([session]);
  assert.equal(statSync(indexPath).mode & 0o777, 0o600);
  const fileStat = statSync(session.path);
  const indexed = getSessionSearchIndexStore()?.getFileStat(session.path);
  assert.equal(indexed?.ino, fileStat.ino);
  assert.equal(indexed?.dev, fileStat.dev);

  // Rebuild a v1-style index with user_version=0 and old columns.
  closeSessionSearchIndexStore();
  const oldDb = new DatabaseSync(indexPath);
  oldDb.exec(`
    DROP TABLE session_search_messages;
    DROP TABLE session_search_files;
    CREATE TABLE session_search_files (
      path TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      mtime_ms REAL NOT NULL,
      ctime_ms REAL NOT NULL,
      bytes INTEGER NOT NULL
    );
    CREATE TABLE session_search_messages (
      path TEXT NOT NULL,
      seq INTEGER NOT NULL,
      entry_id TEXT,
      block_layout TEXT NOT NULL,
      text TEXT NOT NULL,
      byte_start INTEGER NOT NULL,
      byte_end INTEGER NOT NULL,
      PRIMARY KEY (path, seq)
    ) WITHOUT ROWID;
    INSERT INTO session_search_files VALUES ('/old/path', 1, 1, 1, 1);
    PRAGMA user_version = 0;
  `);
  oldDb.close();

  const migrated = getSessionSearchIndexStore();
  assert.ok(migrated);
  assert.equal(migrated.getFileStat("/old/path"), null);
  closeSessionSearchIndexStore();
  const check = new DatabaseSync(indexPath);
  const versionRow = check.prepare("PRAGMA user_version").get();
  assert.equal(versionRow.user_version, 2);
  const cols = check.prepare("PRAGMA table_info(session_search_files)").all().map((row) => row.name);
  assert.ok(cols.includes("ino"));
  assert.ok(cols.includes("dev"));
  assert.ok(cols.includes("oversized"));
  check.close();
});

test("inode change invalidates index even with matching size/mtime/ctime", async (t) => {
  const { dir, indexPath } = useIndexEnv(t);
  const session = fixture(dir, [message("user", "alpha")], { id: "inode" });
  await warmSessionSearchIndex([session]);
  const beforeStat = statSync(session.path);

  const replacementPath = join(dir, "inode-replacement.tmp");
  // Build a same-byte-length replacement with the same mtime but a new inode.
  const originalBytes = readFileSync(session.path);
  const base = JSON.stringify(message("user", "beta")) + "\n";
  const padding = Buffer.alloc(originalBytes.length - Buffer.byteLength(base), 0x20);
  assert.ok(padding.length >= 1);
  writeFileSync(replacementPath, Buffer.concat([Buffer.from(base.slice(0, -1)), padding, Buffer.from("\n")]));
  utimesSync(replacementPath, beforeStat.atime, beforeStat.mtime);
  renameSync(replacementPath, session.path);
  const newStat = statSync(session.path);
  assert.notEqual(newStat.ino, beforeStat.ino);
  assert.equal(newStat.size, beforeStat.size);

  // Make every DB version field match the replacement except the stale ino/dev.
  closeSessionSearchIndexStore();
  const db = new DatabaseSync(indexPath);
  db.prepare(
    "UPDATE session_search_files SET size = ?, mtime_ms = ?, ctime_ms = ?, ino = ?, dev = ? WHERE path = ?",
  ).run(newStat.size, newStat.mtimeMs, newStat.ctimeMs, beforeStat.ino, newStat.dev, session.path);
  db.close();

  assert.equal((await searchSessionContents([session], "alpha")).results.length, 0);
  assert.equal((await searchSessionContents([session], "beta")).results.length, 1);
});

test("index default budgets stay isolated from streaming fixture budgets", async (t) => {
  const { dir } = useIndexEnv(t);
  const indexedSession = fixture(dir, [message("user", "limit token")], { id: "limits" });
  await warmSessionSearchIndex([indexedSession]);
  const indexedCapped = await searchSessionContents([indexedSession], "limit token", undefined, { maxResults: 0 });
  assert.equal(indexedCapped.truncated, true);
  assert.equal(indexedCapped.coverage.limits.maxFileBytes, 256 * 1024 * 1024);
  assert.equal(indexedCapped.coverage.limits.maxTotalBytes, 4 * 1024 * 1024 * 1024);

  const previous = process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH;
  delete process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH;
    else process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH = previous;
  });
  const streamingSession = fixture(dir, [message("user", "limit token")], { id: "stream-limits" });
  const streamingCapped = await searchSessionContents([streamingSession], "limit token", undefined, { maxResults: 0 });
  assert.equal(streamingCapped.truncated, true);
  assert.equal(streamingCapped.coverage.limits.maxFileBytes, 16 * 1024 * 1024);
  assert.equal(streamingCapped.coverage.limits.maxTotalBytes, 256 * 1024 * 1024);
});
