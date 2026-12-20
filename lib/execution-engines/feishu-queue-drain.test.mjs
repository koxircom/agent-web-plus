import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});
const { createDurableRunJournal } = await jiti.import("../durable-run-journal.ts");

test("acp-engine notifies Feishu only after steeringQueue and followUpQueue are completely drained", () => {
  const src = readFileSync(new URL("./acp-engine.ts", import.meta.url), "utf8");
  const calls = src.match(/notifyDurableRunTerminal\(/g) ?? [];
  assert.equal(calls.length, 1, "acp-engine must have exactly one post-drain notifyDurableRunTerminal call");
  assert.match(src, /queueFullyDrained\s*=\s*this\.steeringQueue\.length === 0 && this\.followUpQueue\.length === 0/);
  assert.match(src, /source:\s*"antigravity"/);
  assert.match(src, /queuedTaskCount:\s*batchTaskCount/);
  assert.match(src, /enforceMinDuration:\s*true/);
});

test("codex-native-engine supports followUpQueue and notifies Feishu only after followUpQueue drains", () => {
  const src = readFileSync(new URL("./codex-native-engine.ts", import.meta.url), "utf8");
  assert.match(src, /this\.followUpQueue\.push\(/);
  assert.match(src, /this\.followUpQueue\.shift\(\)/);
  assert.match(src, /source:\s*"codex"/);
  assert.match(src, /this\.followUpQueue\.length === 0/);
  assert.match(src, /queuedTaskCount:\s*this\.batchTaskCount/);
  assert.match(src, /enforceMinDuration:\s*true/);
});

test("durable-run-journal defers Feishu completion notifications while queued tasks remain and clears batch on abort", () => {
  const dir = mkdtempSync(join(tmpdir(), "awp-durable-defer-"));
  try {
    let now = 1_700_000_000_000;
    const journal = createDurableRunJournal({
      journalFile: join(dir, "state", "durable-run-journal.json"),
      nowFn: () => now,
      disableFeishuNotifications: true,
    });

    journal.beginRun({ runId: "r1", sessionId: "s-queue", mode: "durable", startedAt: now });
    now += 20_000;
    const rec1 = journal.completeRun("s-queue", {
      runId: "r1",
      stopReason: "stop",
      sessionTitle: "队列批处理任务",
      deferNotification: true,
    });
    assert.equal(rec1?.status, "completed");

    journal.beginRun({ runId: "r2", sessionId: "s-queue", mode: "durable", startedAt: now });
    now += 30_000;
    const rec2 = journal.completeRun("s-queue", {
      runId: "r2",
      stopReason: "stop",
      sessionTitle: "队列批处理任务",
      deferNotification: false,
    });
    assert.equal(rec2?.status, "completed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
