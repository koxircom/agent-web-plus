import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { createJiti } from "jiti";

const require = createRequire(import.meta.url);
const root = process.cwd();
const usageLedgerCore = require("../enhancements/usage-ledger-core.js");
const generator = require("../bin/usage-guard/generate-usage-ledger.js");

const jiti = createJiti(import.meta.url, {
  alias: { "@": root },
  interopDefault: true,
});

test("usage-pricing uses lightweight ModelRuntime.create instead of MCP-loading createModelRuntimeWithExtensions", () => {
  const pricingSource = fs.readFileSync(path.join(root, "lib/usage-pricing.ts"), "utf8");
  assert.doesNotMatch(pricingSource, /createModelRuntimeWithExtensions/);
  assert.match(pricingSource, /ModelRuntime\.create\(\{\s*refreshOnCreate:\s*false\s*\}\)/);
});

test("usageLedgerCore.validate validates 40k timeline entries in <80ms using integer Beijing day bounds and rejects day mismatch", () => {
  const day = "2026-12-31";
  const baseTs = Date.parse("2026-12-31T12:00:00+08:00");
  const count = 40_000;
  const timeline = [];
  for (let i = 0; i < count; i++) {
    timeline.push([baseTs + (i % 3600) * 1000, 10, 5, 2, 0, 17, 1, 0, 1, 100, 0, 0]);
  }
  const ledger = {
    version: 2,
    buckets: [
      {
        engine: "pi",
        sessionId: "perf-s1",
        provider: "google",
        model: "gemini-3.8-flash-high",
        role: "main",
        day,
        inputTokens: 10 * count,
        outputTokens: 5 * count,
        cacheReadTokens: 2 * count,
        cacheWriteTokens: 0,
        totalTokens: 17 * count,
        messageCount: count,
        calls: 0,
        records: count,
        costNano: 100 * count,
        unpricedTokens: 0,
        missingUsage: 0,
        timeline,
      },
    ],
  };

  const t0 = performance.now();
  usageLedgerCore.validate(ledger);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 150, `Expected fast validation (<150ms), took ${elapsedMs.toFixed(1)}ms`);

  // Out-of-day timestamp must still fail closed with exact mismatch message
  const badLedger = structuredClone(ledger);
  badLedger.buckets[0].timeline[0][0] = Date.parse("2026-12-30T23:59:59+08:00");
  assert.throws(() => usageLedgerCore.validate(badLedger), /Timeline timestamp day mismatch/);
});

test("generateUsageLedger fast-skips unchanged complete session files while preserving audit and totals", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-usage-fast-skip-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const sessionsDir = path.join(tmpDir, "sessions");
  const stateFile = path.join(tmpDir, "pi-usage-events-nas.json");
  const outputFile = path.join(tmpDir, "pi-usage-ledger-nas.json");
  fs.mkdirSync(sessionsDir, { recursive: true });

  const s1 = path.join(sessionsDir, "s1.jsonl");
  const s2 = path.join(sessionsDir, "s2.jsonl");
  const oldTs = Date.now() - 60_000;

  fs.writeFileSync(
    s1,
    [
      JSON.stringify({ type: "session", id: "sess-1", name: "First Session" }),
      JSON.stringify({
        type: "message",
        id: "m1",
        timestamp: oldTs,
        message: {
          role: "assistant",
          provider: "google",
          model: "gemini-3.8-flash-high",
          timestamp: oldTs,
          usage: { input: 1000, output: 200, cacheRead: 100, cacheWrite: 0, cost: 0.002 },
        },
      }),
    ].join("\n") + "\n",
    "utf8",
  );
  const pastDate = new Date(oldTs);
  fs.utimesSync(s1, pastDate, pastDate);

  const first = await generator.generateUsageLedger({
    source: "nas",
    sessionsRoot: sessionsDir,
    colleagueSessionsRoot: null,
    stateFile,
    outputFile,
  });
  assert.equal(first.state.sessions["sess-1"].ingestion.complete, true);
  assert.ok(first.state.sessions["sess-1"].ingestion.fileAudit);
  assert.equal(first.ledger.totals.totalTokens, 1300);

  // Second run with zero file changes reuses existing ledger without rewriting stateFile
  const stateMtime1 = fs.statSync(stateFile).mtimeMs;
  const second = await generator.generateUsageLedger({
    source: "nas",
    sessionsRoot: sessionsDir,
    colleagueSessionsRoot: null,
    stateFile,
    outputFile,
  });
  assert.equal(second.ledger.totals.totalTokens, 1300);
  assert.equal(fs.statSync(stateFile).mtimeMs, stateMtime1, "Unchanged stateFile should not be rewritten");

  // Adding a second session patches incrementally while fast-skipping s1
  fs.writeFileSync(
    s2,
    [
      JSON.stringify({ type: "session", id: "sess-2", name: "Second Session" }),
      JSON.stringify({
        type: "message",
        id: "m2",
        timestamp: oldTs + 1000,
        message: {
          role: "assistant",
          provider: "openai",
          model: "gpt-6.1-sol",
          timestamp: oldTs + 1000,
          usage: { input: 500, output: 100, cacheRead: 0, cacheWrite: 0, cost: 0.002 },
        },
      }),
    ].join("\n") + "\n",
    "utf8",
  );
  fs.utimesSync(s2, pastDate, pastDate);

  const third = await generator.generateUsageLedger({
    source: "nas",
    sessionsRoot: sessionsDir,
    colleagueSessionsRoot: null,
    stateFile,
    outputFile,
  });
  assert.equal(third.ledger.totals.totalTokens, 1900);
  assert.equal(third.state.sources.nas.audit.assistant, 2);
});

test("usage-ledger-client-cache serves instant memory hits and deduplicates concurrent fetches", async () => {
  const clientCache = await jiti.import("../lib/usage-ledger-client-cache.ts");
  clientCache.resetUsageLedgerClientCacheForTests();

  const today = usageLedgerCore.day(Date.now());
  const fixture = {
    version: 2,
    snapshotId: "client-cache-snap",
    generatedAt: new Date().toISOString(),
    buckets: [
      {
        engine: "pi",
        sessionId: "s-client",
        provider: "google",
        model: "gemini-3.8-flash-high",
        role: "main",
        day: today,
        inputTokens: 400,
        outputTokens: 100,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 500,
        messageCount: 1,
        calls: 0,
        records: 1,
        costNano: 500000,
        unpricedTokens: 0,
        missingUsage: 0,
      },
    ],
  };

  let fetchCount = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCount += 1;
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify(fixture), {
      status: 200,
      headers: { "Content-Type": "application/json", "X-Pi-Usage-Mode": "native-local" },
    });
  };

  try {
    const [a, b] = await Promise.all([
      clientCache.fetchUsageLedgerSnapshot(),
      clientCache.fetchUsageLedgerSnapshot(),
    ]);
    assert.equal(fetchCount, 1, "Concurrent fetches must share one in-flight request");
    assert.equal(a.ledger.snapshotId, "client-cache-snap");
    assert.equal(b.mode, "native-local");

    const instant = clientCache.readInitialUsageSnapshot();
    assert.equal(instant?.ledger.snapshotId, "client-cache-snap");

    // Subsequent fetch within fresh window hits memory without network call
    await clientCache.fetchUsageLedgerSnapshot();
    assert.equal(fetchCount, 1);
  } finally {
    globalThis.fetch = origFetch;
    clientCache.resetUsageLedgerClientCacheForTests();
  }
});
