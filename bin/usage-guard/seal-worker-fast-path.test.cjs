"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const {
  scanSession,
  readState,
  buildLedger,
  patchLedgerForSessions,
  isLedgerSnapshotValid,
  atomicWrite,
} = require("./generate-usage-ledger.js");

const WORKER_PATH = path.join(__dirname, "pi-usage-seal-worker.cjs");

function writeSessionJsonl(filePath, lines) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
}

function makeAssistantEntry(id, parentId, ts, totalTokens = 150) {
  return {
    type: "message",
    id,
    parentId,
    timestamp: ts,
    message: {
      role: "assistant",
      provider: "test-provider",
      model: "gpt-6.1-sol",
      content: [{ type: "text", text: `reply-${id}` }],
      usage: {
        input: 100,
        output: totalTokens - 100,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens,
        cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 },
      },
    },
  };
}

function runWorker(payload) {
  const res = spawnSync(process.execPath, [WORKER_PATH], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  return res;
}

test("Fast Path A: already-sealed unchanged session skips rewriting stateFile and outputFile", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-seal-fast-a-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const dataDir = path.join(tmpDir, "data");
  const sessionsDir = path.join(tmpDir, "sessions");
  const stateFile = path.join(dataDir, "pi-usage-events-nas.json");
  const outputFile = path.join(dataDir, "pi-usage-ledger-nas.json");
  const sessionFile = path.join(sessionsDir, "proj", "s1.jsonl");
  const sessionId = "fast-seal-s1";

  writeSessionJsonl(sessionFile, [
    { type: "session", id: sessionId, timestamp: "2026-12-07T01:00:00.000Z", cwd: "/workspace/work" },
    { type: "message", id: "u1", parentId: null, timestamp: "2026-12-07T01:00:01.000Z", message: { role: "user", content: "hi" } },
    makeAssistantEntry("a1", "u1", "2026-12-07T01:00:02.000Z", 150),
  ]);

  const firstRes = runWorker({
    source: "nas",
    sessionsRoot: sessionsDir,
    stateFile,
    outputFile,
    targets: [{ sessionId, path: sessionFile }],
  });
  assert.equal(firstRes.status, 0, firstRes.stderr);

  // Set identifiable mtime far in the past to detect whether Fast Path A rewrites files.
  const past = new Date("2025-01-01T00:00:00.000Z");
  fs.utimesSync(stateFile, past, past);
  fs.utimesSync(outputFile, past, past);
  const stateMtimeBefore = fs.statSync(stateFile).mtimeMs;
  const ledgerMtimeBefore = fs.statSync(outputFile).mtimeMs;

  const secondRes = runWorker({
    source: "nas",
    sessionsRoot: sessionsDir,
    stateFile,
    outputFile,
    targets: [{ sessionId, path: sessionFile }],
  });
  assert.equal(secondRes.status, 0, secondRes.stderr);
  const parsed = JSON.parse(secondRes.stdout);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.targets[sessionId].sha256);

  assert.equal(fs.statSync(stateFile).mtimeMs, stateMtimeBefore, "stateFile must not be rewritten on Fast Path A");
  assert.equal(fs.statSync(outputFile).mtimeMs, ledgerMtimeBefore, "outputFile must not be rewritten on Fast Path A");
});

test("Path B: patchLedgerForSessions matches buildLedger totals and falls back cleanly on corrupt ledger", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-seal-patch-b-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const dataDir = path.join(tmpDir, "data");
  const sessionsDir = path.join(tmpDir, "sessions");
  const stateFile = path.join(dataDir, "pi-usage-events-nas.json");
  const outputFile = path.join(dataDir, "pi-usage-ledger-nas.json");

  const p1 = path.join(sessionsDir, "proj", "p1.jsonl");
  const c1 = path.join(sessionsDir, "proj", "c1.jsonl");

  writeSessionJsonl(p1, [
    { type: "session", id: "parent-s1", timestamp: "2026-12-07T02:00:00.000Z", cwd: "/workspace/work" },
    { type: "message", id: "u1", parentId: null, timestamp: "2026-12-07T02:00:01.000Z", message: { role: "user", content: "q1" } },
    makeAssistantEntry("a1", "u1", "2026-12-07T02:00:02.000Z", 160),
  ]);

  const seedState = readState(stateFile);
  await scanSession(p1, seedState, "nas", { assistant: 0, subagentResults: 0, system: 0, partialLines: 0, aggregateOnlyTasks: 0 });
  const initialLedger = buildLedger(seedState);
  atomicWrite(stateFile, seedState);
  atomicWrite(outputFile, initialLedger);

  // Create a forked child session referencing inherited entry from parent-s1 plus a brand-new turn
  writeSessionJsonl(c1, [
    { type: "session", id: "child-s1", parentSession: p1, timestamp: "2026-12-07T02:01:00.000Z", cwd: "/workspace/work" },
    { type: "message", id: "u1", parentId: null, timestamp: "2026-12-07T02:00:01.000Z", message: { role: "user", content: "q1" } },
    makeAssistantEntry("a1", "u1", "2026-12-07T02:00:02.000Z", 160),
    {
      type: "custom",
      id: "prov-1",
      parentId: "a1",
      timestamp: "2026-12-07T02:01:00.000Z",
      customType: "pi-web:fork-provenance",
      data: { version: 1, parentSessionId: "parent-s1", forkPointEntryId: "a1", inheritedEntryIds: ["u1", "a1"] },
    },
    { type: "message", id: "u2", parentId: "prov-1", timestamp: "2026-12-07T02:02:00.000Z", message: { role: "user", content: "q2" } },
    makeAssistantEntry("a2", "u2", "2026-12-07T02:02:05.000Z", 220),
  ]);

  const workerRes = runWorker({
    source: "nas",
    sessionsRoot: sessionsDir,
    stateFile,
    outputFile,
    targets: [{ sessionId: "child-s1", path: c1 }],
  });
  assert.equal(workerRes.status, 0, workerRes.stderr);

  const patchedLedger = JSON.parse(fs.readFileSync(outputFile, "utf8"));
  const finalState = readState(stateFile);
  const fullRebuild = buildLedger(finalState);

  assert.equal(isLedgerSnapshotValid(patchedLedger), true);
  assert.deepEqual(patchedLedger.totals, fullRebuild.totals);
  assert.equal(patchedLedger.totals.totalTokens, 380);
  assert.equal(patchedLedger.sessions["child-s1"].ingestion.complete, true);

  // Direct unit check on patchLedgerForSessions and fallback on corrupt existing ledger
  assert.throws(() => patchLedgerForSessions({ version: 2, buckets: [] }, finalState, new Set(["child-s1"])));
  fs.writeFileSync(outputFile, "{corrupt json", "utf8");
  fs.appendFileSync(c1, JSON.stringify({ type: "message", id: "u3", parentId: "a2", timestamp: "2026-12-07T02:03:00.000Z", message: { role: "user", content: "q3" } }) + "\n", "utf8");
  const fallbackRes = runWorker({
    source: "nas",
    sessionsRoot: sessionsDir,
    stateFile,
    outputFile,
    targets: [{ sessionId: "child-s1", path: c1 }],
  });
  assert.equal(fallbackRes.status, 0, fallbackRes.stderr);
  const rebuiltLedger = JSON.parse(fs.readFileSync(outputFile, "utf8"));
  assert.equal(isLedgerSnapshotValid(rebuiltLedger), true);
  assert.equal(rebuiltLedger.totals.totalTokens, 380);
});
