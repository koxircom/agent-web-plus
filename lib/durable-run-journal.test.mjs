import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BASE_CONTINUE_PROMPT,
  CONTINUATION_LOOP_WINDOW_MS,
  MAX_RESTART_CONTINUATION_CHAIN,
  buildContinuePrompt,
  classifyToolReplaySafety,
  createDurableRunJournal,
  isToolSafeToReplay,
  partitionInFlightTools,
} from "./durable-run-journal.ts";

function makeJournalPath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-durable-journal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "state", "durable-run-journal.json");
}

test("persists active runs atomically and detects interrupted runs after process restart", (t) => {
  const journalFile = makeJournalPath(t);
  let now = Date.parse("2026-11-29T04:00:00.000Z");

  const proc1 = createDurableRunJournal({
    journalFile,
    instanceId: "proc-1",
    nowFn: () => now,
  });

  const started = proc1.beginRun({
    runId: "run-001",
    sessionId: "sess-a",
    turnId: "turn-1",
    mode: "durable",
    promptSummary: "Refactor storage adapter and verify unit tests",
    checkpointRef: "refs/awp/checkpoints/sess-a/turn-1",
  });
  assert.equal(started.status, "active");
  assert.equal(started.mode, "durable");
  assert.equal(started.restartChainCount, 0);
  assert.equal(fs.existsSync(journalFile), true);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(journalFile).mode & 0o777, 0o600);
  }

  // Same process does not flag its own active run as interrupted by default.
  assert.equal(proc1.detectInterruptedRuns({ sessionId: "sess-a" }).length, 0);

  // Record a read-only tool that finishes, plus a side-effecting tool still in flight at crash.
  proc1.recordToolStart("sess-a", { toolCallId: "tc-read", toolName: "read_file" });
  proc1.recordToolEnd("sess-a", "tc-read");
  proc1.recordToolStart("sess-a", {
    toolCallId: "tc-bash",
    toolName: "bash",
    summary: "npm run build",
  });

  // Simulate process restart with a new instanceId.
  now += 15_000;
  const proc2 = createDurableRunJournal({
    journalFile,
    instanceId: "proc-2",
    nowFn: () => now,
  });

  const interrupted = proc2.detectInterruptedRuns({ sessionId: "sess-a" });
  assert.equal(interrupted.length, 1);
  const candidate = interrupted[0];
  assert.equal(candidate.record.runId, "run-001");
  assert.equal(candidate.action, "auto_continue");
  assert.equal(candidate.canAutoContinue, true);
  assert.equal(candidate.nextRestartChainCount, 1);
  assert.equal(candidate.remainingAutoContinues, MAX_RESTART_CONTINUATION_CHAIN);
  assert.equal(candidate.safety.allowBlindToolReplay, false);
  assert.equal(candidate.safety.hasSideEffectTools, true);
  assert.equal(candidate.safety.unsafeInFlightTools.length, 1);
  assert.equal(candidate.safety.unsafeInFlightTools[0].toolName, "bash");
  assert.match(candidate.continuePrompt, /DO NOT BLINDLY RE-EXECUTE/);
  assert.match(candidate.continuePrompt, /bash \[callId=tc-bash/);
  assert.ok(candidate.continuePrompt.includes(BASE_CONTINUE_PROMPT));
});

test("enforces max 3 auto-continuations within 5 minutes circuit breaker and resets after window", (t) => {
  const journalFile = makeJournalPath(t);
  let now = Date.parse("2026-11-29T05:00:00.000Z");

  const runAndCrash = (instanceId, runId) => {
    const j = createDurableRunJournal({ journalFile, instanceId, nowFn: () => now });
    j.beginRun({ runId, sessionId: "sess-loop", turnId: `t-${runId}`, mode: "durable" });
  };

  // Crash 1 -> auto-continue #1
  runAndCrash("p1", "r1");
  now += 30_000;
  const p2 = createDurableRunJournal({ journalFile, instanceId: "p2", nowFn: () => now });
  const c1 = p2.consumeContinuation("sess-loop");
  assert.equal(c1.ok, true);
  assert.equal(c1.restartChainCount, 1);
  assert.equal(c1.continuationId, "continue:r1:1");

  // Crash 2 -> auto-continue #2
  runAndCrash("p2", "r2");
  now += 30_000;
  const p3 = createDurableRunJournal({ journalFile, instanceId: "p3", nowFn: () => now });
  const c2 = p3.consumeContinuation("sess-loop");
  assert.equal(c2.ok, true);
  assert.equal(c2.restartChainCount, 2);

  // Crash 3 -> auto-continue #3
  runAndCrash("p3", "r3");
  now += 30_000;
  const p4 = createDurableRunJournal({ journalFile, instanceId: "p4", nowFn: () => now });
  const c3 = p4.consumeContinuation("sess-loop");
  assert.equal(c3.ok, true);
  assert.equal(c3.restartChainCount, 3);

  // Crash 4 inside the 5-minute window -> circuit breaker trips!
  runAndCrash("p4", "r4");
  now += 30_000;
  const p5 = createDurableRunJournal({ journalFile, instanceId: "p5", nowFn: () => now });
  const c4 = p5.consumeContinuation("sess-loop");
  assert.equal(c4.ok, false);
  assert.equal(c4.candidate?.action, "circuit_open");
  assert.equal(c4.candidate?.canAutoContinue, false);
  assert.equal(c4.candidate?.canManualResume, true);
  assert.match(c4.reason, /熔断/);

  // Inspect session reflects circuitOpen = true.
  const statusOpen = p5.inspectSession("sess-loop");
  assert.equal(statusOpen.circuitOpen, true);
  assert.equal(statusOpen.recentContinuationCount, 3);

  // Manual resume overrides circuit breaker and resets the chain window.
  const manual = p5.consumeContinuation("sess-loop", {
    manual: true,
    note: "Root cause fixed, safe to resume",
  });
  assert.equal(manual.ok, true);
  assert.equal(manual.restartChainCount, 1);
  assert.match(manual.continuePrompt, /Root cause fixed/);

  // Advance past the 5-minute loop window and verify old timestamps age out.
  runAndCrash("p5", "r5");
  now += CONTINUATION_LOOP_WINDOW_MS + 5_000;
  const p6 = createDurableRunJournal({ journalFile, instanceId: "p6", nowFn: () => now });
  const afterWindow = p6.inspectSession("sess-loop");
  assert.equal(afterWindow.circuitOpen, false);
  assert.equal(afterWindow.recentContinuationCount, 0);
  assert.equal(afterWindow.interrupted?.canAutoContinue, true);
});

test("blocks auto-continuation on manual cancel, dismiss, user stop, or awaiting input", (t) => {
  const journalFile = makeJournalPath(t);
  let now = Date.parse("2026-11-29T06:00:00.000Z");

  const p1 = createDurableRunJournal({ journalFile, instanceId: "p1", nowFn: () => now });
  p1.beginRun({ runId: "r-cancel", sessionId: "s-cancel", mode: "durable" });
  p1.beginRun({ runId: "r-dismiss", sessionId: "s-dismiss", mode: "durable" });
  p1.beginRun({ runId: "r-stop", sessionId: "s-stop", mode: "durable" });
  p1.markUserStopRequested("s-stop", { reason: "user_stop" });
  p1.beginRun({ runId: "r-input", sessionId: "s-input", mode: "durable" });
  p1.markAwaitingUserInput("s-input", true);

  now += 5_000;
  const p2 = createDurableRunJournal({ journalFile, instanceId: "p2", nowFn: () => now });

  // Cancel prevents any further continuation.
  const cancelled = p2.cancelRun("s-cancel", { reason: "operator aborted" });
  assert.equal(cancelled?.status, "cancelled");
  assert.equal(p2.detectInterruptedRuns({ sessionId: "s-cancel" }).length, 0);
  assert.equal(p2.consumeContinuation("s-cancel", { manual: true }).ok, false);

  // Dismiss prevents any further continuation.
  const dismissed = p2.dismissInterruptedRun("s-dismiss", { reason: "ignore old run" });
  assert.equal(dismissed?.status, "dismissed");
  assert.equal(p2.detectInterruptedRuns({ sessionId: "s-dismiss" }).length, 0);

  // User stop fence blocks both auto and manual continuation.
  const stopCandidate = p2.detectInterruptedRuns({ sessionId: "s-stop" })[0];
  assert.equal(stopCandidate.action, "blocked_user_stop");
  assert.equal(stopCandidate.canAutoContinue, false);
  assert.equal(p2.consumeContinuation("s-stop").ok, false);

  // Awaiting user input blocks auto-continue, while allowing explicit manual resume.
  const inputCandidate = p2.detectInterruptedRuns({ sessionId: "s-input" })[0];
  assert.equal(inputCandidate.action, "blocked_awaiting_input");
  assert.equal(inputCandidate.canAutoContinue, false);
  assert.equal(inputCandidate.canManualResume, true);
  assert.equal(p2.consumeContinuation("s-input").ok, false);
  assert.equal(p2.consumeContinuation("s-input", { manual: true }).ok, true);
});

test("standard runs with side-effect tools require manual review and never blindly replay", (t) => {
  const journalFile = makeJournalPath(t);
  let now = Date.parse("2026-11-29T07:00:00.000Z");

  const p1 = createDurableRunJournal({ journalFile, instanceId: "p1", nowFn: () => now });
  p1.beginRun({ runId: "r-std", sessionId: "s-std", mode: "standard" });
  p1.recordToolStart("s-std", { toolCallId: "t1", toolName: "edit" });
  p1.recordToolStart("s-std", { toolCallId: "t2", toolName: "read" });

  now += 10_000;
  const p2 = createDurableRunJournal({ journalFile, instanceId: "p2", nowFn: () => now });
  const candidate = p2.detectInterruptedRuns({
    sessionId: "s-std",
    autoContinueStandardRuns: true,
  })[0];

  assert.equal(candidate.action, "manual_review");
  assert.equal(candidate.canAutoContinue, false);
  assert.equal(candidate.canManualResume, true);
  assert.equal(candidate.safety.allowBlindToolReplay, false);
  assert.equal(candidate.safety.unsafeInFlightTools.length, 1);
  assert.equal(candidate.safety.safeInFlightTools.length, 1);
  assert.equal(p2.consumeContinuation("s-std", { autoContinueStandardRuns: true }).ok, false);
});

test("clean run completion clears active status and resets prior restart chain", (t) => {
  const journalFile = makeJournalPath(t);
  let now = Date.parse("2026-11-29T08:00:00.000Z");

  const p1 = createDurableRunJournal({ journalFile, instanceId: "p1", nowFn: () => now });
  p1.beginRun({ runId: "r-1", sessionId: "s-clean", mode: "durable" });

  now += 10_000;
  const p2 = createDurableRunJournal({ journalFile, instanceId: "p2", nowFn: () => now });
  assert.equal(p2.consumeContinuation("s-clean").ok, true);
  p2.beginRun({ runId: "r-2", sessionId: "s-clean", mode: "durable" });
  const completed = p2.completeRun("s-clean", { runId: "r-2", stopReason: "stop" });
  assert.equal(completed?.status, "completed");

  const status = p2.inspectSession("s-clean");
  assert.equal(status.activeRun, null);
  assert.equal(status.interrupted, null);
  assert.equal(status.recentContinuationCount, 0);
});

test("tool replay safety classification is fail-closed and handles corrupt journal gracefully", (t) => {
  assert.equal(classifyToolReplaySafety("read"), "safe");
  assert.equal(classifyToolReplaySafety("grep"), "safe");
  assert.equal(classifyToolReplaySafety("bash"), "unsafe");
  assert.equal(classifyToolReplaySafety("write_file"), "unsafe");
  assert.equal(classifyToolReplaySafety("custom_unknown_tool"), "unknown");
  assert.equal(classifyToolReplaySafety("custom_readonly", "safe"), "safe");

  assert.equal(isToolSafeToReplay({ toolName: "read", replaySafety: "safe" }), true);
  assert.equal(isToolSafeToReplay({ toolName: "bash", replaySafety: "unsafe" }), false);
  assert.equal(isToolSafeToReplay({ toolName: "custom", replaySafety: "unknown" }), false);

  const safety = partitionInFlightTools([
    { toolCallId: "1", toolName: "read", startedAt: 1, replaySafety: "safe" },
    { toolCallId: "2", toolName: "custom", startedAt: 2, replaySafety: "unknown" },
  ]);
  assert.equal(safety.allowBlindToolReplay, false);
  assert.equal(safety.safeInFlightTools.length, 1);
  assert.equal(safety.unsafeInFlightTools.length, 1);

  const prompt = buildContinuePrompt(
    { runId: "r-x", turnId: "t-x", mode: "durable", restartChainCount: 1 },
    safety,
  );
  assert.match(prompt, /custom \[callId=2, replay=unknown\]/);

  // Corrupt JSON does not crash readers.
  const journalFile = makeJournalPath(t);
  fs.mkdirSync(path.dirname(journalFile), { recursive: true });
  fs.writeFileSync(journalFile, "{corrupt json", "utf8");
  const journal = createDurableRunJournal({ journalFile, instanceId: "p-corrupt" });
  assert.deepEqual(journal.detectInterruptedRuns(), []);
  assert.equal(journal.listRuns().length, 0);
});


test("[synthetic] submissionOwnership persists across journal restart, reuses pending/accepted requestId, and clears on terminal state", (t) => {
  const journalFile = makeJournalPath(t);
  let now = Date.parse("2026-11-30T05:00:00.000Z");

  const j1 = createDurableRunJournal({ journalFile, instanceId: "web-1", nowFn: () => now });
  const attempt = j1.recordSubmissionAttempt({
    requestId: "req-own-1",
    sessionId: "sess-own",
    fingerprint: "fp-task-alpha",
    backend: "pi-durable-worker",
    state: "pending_confirm",
  });
  assert.equal(attempt.requestId, "req-own-1");
  assert.equal(attempt.state, "pending_confirm");

  // Simulate Web process restart with a brand new journal instance reading from disk.
  now += 2_000;
  const j2 = createDurableRunJournal({ journalFile, instanceId: "web-2", nowFn: () => now });
  const loaded = j2.getSubmissionOwnership("req-own-1");
  assert.ok(loaded);
  assert.equal(loaded.fingerprint, "fp-task-alpha");
  assert.equal(loaded.state, "pending_confirm");

  const pendingHit = j2.findPendingOwnershipByFingerprint("sess-own", "fp-task-alpha");
  assert.equal(pendingHit?.requestId, "req-own-1");
  assert.equal(j2.findPendingOwnershipByFingerprint("other-sess", "fp-task-alpha"), null);

  // Promoting to accepted still deduplicates until completed/failed/not_sent.
  const accepted = j2.updateSubmissionOwnership("req-own-1", {
    state: "accepted",
    conversationId: 7,
    submissionId: 19,
  });
  assert.equal(accepted?.state, "accepted");
  assert.equal(accepted?.conversationId, 7);
  assert.equal(accepted?.submissionId, 19);

  const j3 = createDurableRunJournal({ journalFile, instanceId: "web-3", nowFn: () => now + 1000 });
  assert.equal(j3.findPendingOwnershipByFingerprint("sess-own", "fp-task-alpha")?.requestId, "req-own-1");

  // Terminal states release the fingerprint for future independent tasks.
  j3.updateSubmissionOwnership("req-own-1", { state: "completed" });
  assert.equal(j3.findPendingOwnershipByFingerprint("sess-own", "fp-task-alpha"), null);

  j3.recordSubmissionAttempt({
    requestId: "req-own-2",
    sessionId: "sess-own",
    fingerprint: "fp-task-beta",
    state: "not_sent",
    backend: "journal-rpc",
  });
  assert.equal(j3.findPendingOwnershipByFingerprint("sess-own", "fp-task-beta"), null);
});

test("excludes standard runs by default and supersedes durable interrupted runs on new turn or any terminal settlement", (t) => {
  const journalFile = makeJournalPath(t);
  let now = Date.parse("2026-12-17T09:48:00.000Z");

  // 1) Ordinary standard runs interrupted across restart must NOT surface in default detection or continuation.
  const p1 = createDurableRunJournal({ journalFile, instanceId: "awp-old", nowFn: () => now });
  p1.beginRun({ runId: "run-std-old", sessionId: "sess-std-only", turnId: "t1", mode: "standard" });
  p1.beginRun({ runId: "run-dur-old", sessionId: "sess-relay", turnId: "t1", mode: "durable" });

  now += 60_000;
  const p2 = createDurableRunJournal({ journalFile, instanceId: "awp-new", nowFn: () => now });
  assert.equal(p2.detectInterruptedRuns({ sessionId: "sess-std-only" }).length, 0);
  assert.equal(p2.inspectSession("sess-std-only").interrupted, null);
  assert.equal(p2.consumeContinuation("sess-std-only", { manual: true }).ok, false);
  assert.equal(p2.detectInterruptedRuns({ sessionId: "sess-std-only", includeStandardRuns: true }).length, 1);

  // 2) Explicit durable run is detected across restart, then immediately superseded by beginRun (even before completion).
  assert.equal(p2.detectInterruptedRuns({ sessionId: "sess-relay" }).length, 1);
  p2.beginRun({ runId: "run-new-1", sessionId: "sess-relay", turnId: "t2", mode: "standard" });
  assert.equal(p2.inspectSession("sess-relay").interrupted, null);

  now += 5_000;
  const failed = p2.completeRun("sess-relay", { runId: "run-new-1", stopReason: "error" });
  assert.equal(failed?.status, "failed");

  // 3) Historical disk state: stale active durable run older than latest failed/aborted/completed run stays suppressed.
  const persisted = JSON.parse(fs.readFileSync(journalFile, "utf8"));
  persisted.runs["run-dur-old"].status = "active";
  persisted.runs["run-dur-old"].updatedAt = persisted.runs["run-dur-old"].startedAt;
  delete persisted.runs["run-dur-old"].dismissedAt;
  delete persisted.runs["run-dur-old"].cancelReason;
  fs.writeFileSync(journalFile, JSON.stringify(persisted, null, 2) + "\n");

  const p3 = createDurableRunJournal({ journalFile, instanceId: "awp-third", nowFn: () => now + 5_000 });
  assert.equal(p3.inspectSession("sess-relay").interrupted, null);
  assert.equal(p3.detectInterruptedRuns({ sessionId: "sess-relay" }).length, 0);

  // 4) Failed/aborted subsequent run also actively supersedes orphaned interrupted runs via completeRun.
  p3.beginRun({ runId: "run-dur-2", sessionId: "sess-fail-supersede", mode: "durable" });
  now += 10_000;
  const p4 = createDurableRunJournal({ journalFile, instanceId: "awp-4", nowFn: () => now });
  assert.equal(p4.detectInterruptedRuns({ sessionId: "sess-fail-supersede" }).length, 1);
  p4.beginRun({ runId: "run-next-err", sessionId: "sess-fail-supersede", mode: "standard" });
  p4.completeRun("sess-fail-supersede", { runId: "run-next-err", stopReason: "aborted" });
  assert.equal(p4.inspectSession("sess-fail-supersede").interrupted, null);
});
