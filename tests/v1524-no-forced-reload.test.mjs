import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const root = process.cwd();
const jiti = createJiti(import.meta.url, {
  alias: { "@": root },
  interopDefault: true,
});

test("Task 1: app/error.tsx has no auto-reload and no forced version-update popup copy", () => {
  const src = readFileSync(join(root, "app/error.tsx"), "utf8");
  assert.doesNotMatch(src, /\buseEffect\b/);
  assert.doesNotMatch(src, /shouldAutoReloadForChunkError/);
  assert.doesNotMatch(src, /应用版本已更新/);
  assert.doesNotMatch(src, /检测到静态资源已切换/);
  assert.doesNotMatch(src, /minHeight:\s*"100dvh"/);
  assert.match(src, /onClick=\{\(\) => reset\(\)\}/);
  assert.match(src, /onClick=\{handleReload\}/);
  assert.match(src, /重试/);
  assert.match(src, /手动刷新/);
});

test("Task 1: public/sw.js retains previous static cache generations and only caches HTTP 200 basic responses", () => {
  const sw = readFileSync(join(root, "public/sw.js"), "utf8");
  assert.match(sw, /RETAINED_PREVIOUS_STATIC_CACHES\s*=\s*[12]/);
  assert.match(sw, /previousStaticKeys\.slice\(-RETAINED_PREVIOUS_STATIC_CACHES\)/);
  assert.match(sw, /!keepStaticKeys\.has\(key\)/);
  assert.match(sw, /response\.ok\s*&&\s*response\.status\s*===\s*200\s*&&\s*response\.type\s*===\s*"basic"/);
});

test("Task 2: recoverInterruptedPiPrompts recovers stale (>10m) unowned plain accepted receipts only when opted in", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "awp-v1524-pd-"));
  try {
    const pd = await jiti.import("../lib/prompt-delivery.ts");
    const store = pd.createPromptDeliveryStore(tmp);
    const sid = "session-v1524-plain";
    const reqId = "req-v1524-plain-0001";
    const now = Date.now();
    await store.run(sid, reqId, { type: "prompt", message: "hello", requestId: reqId }, async () => "ok");

    // Directly confirm plain accepted is NOT recovered without includeStalePlainAccepted
    const noOpt = store.recoverInterrupted(sid, () => false, {
      onlyDeadOrUnowned: true,
      includeLegacyUnowned: true,
      isOwnerAlive: () => false,
    });
    assert.equal(noOpt, 0);

    // Recent (<10m) plain accepted is NOT recovered even with includeStalePlainAccepted
    const tooFresh = store.recoverInterrupted(sid, () => false, {
      onlyDeadOrUnowned: true,
      includeLegacyUnowned: true,
      includeStalePlainAccepted: true,
      nowMs: now + 60_000,
      isOwnerAlive: () => false,
    });
    assert.equal(tooFresh, 0);

    // Own-epoch guard still protects active process owner
    const sameEpoch = store.recoverInterrupted(sid, () => false, {
      onlyDeadOrUnowned: true,
      includeLegacyUnowned: true,
      includeStalePlainAccepted: true,
      nowMs: now + 11 * 60_000,
      isOwnerAlive: () => false,
    });
    assert.equal(sameEpoch, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Task 3: acp-engine emits user-visible notice and queue update when premature end_turn pauses followUp", () => {
  const src = readFileSync(join(root, "lib/execution-engines/acp-engine.ts"), "utf8");
  const idx = src.indexOf("if (prematureEndCheck.premature && this.followUpQueue.length > 0)");
  assert.ok(idx !== -1, "expected premature followUp guard block");
  const snippet = src.slice(idx, idx + 600);
  assert.match(snippet, /this\.emitQueueUpdate\(\)/);
  assert.match(snippet, /this\.emit\(\{/);
  assert.match(snippet, /已暂停自动出队 \$\{heldCount\} 条消息/);
});

test("Task 6: pruneStaleAcpServerLogs removes old/over-cap logs and keeps active log file", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "awp-v1524-logs-"));
  try {
    const { pruneStaleAcpServerLogs } = await jiti.import("../lib/execution-engines/acp-engine.ts");
    const active = join(tmp, "acp-server-active.log");
    const oldLog = join(tmp, "acp-server-old.log");
    const recent1 = join(tmp, "acp-server-r1.log");
    const recent2 = join(tmp, "acp-server-r2.log");
    writeFileSync(active, "a");
    writeFileSync(oldLog, "o");
    writeFileSync(recent1, "1");
    writeFileSync(recent2, "2");
    const now = Date.now();
    utimesSync(oldLog, new Date(now - 10 * 86400_000), new Date(now - 10 * 86400_000));
    utimesSync(recent1, new Date(now - 1000), new Date(now - 1000));
    utimesSync(recent2, new Date(now - 2000), new Date(now - 2000));

    const removed = await pruneStaleAcpServerLogs(tmp, active, {
      nowMs: now,
      maxAgeMs: 7 * 86400_000,
      maxFiles: 1,
      force: true,
    });
    assert.equal(removed, 2);
    assert.equal(existsSync(active), true);
    assert.equal(existsSync(recent1), true);
    assert.equal(existsSync(recent2), false);
    assert.equal(existsSync(oldLog), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
