import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const {
  AUTO_RESUME_PROMPT_TEXT,
  createUsageLimitRecoveryManager,
  isUsageLimitAutoResumeEnabled,
  MAX_CONSECUTIVE_AUTO_RESUMES,
  MAX_RECOVERY_WINDOW_MS,
  parseUsageLimitError,
  recordUsageLimitFailureWithFallback,
  resolveWorkbuddyUsageLimitFallback,
  stopUsageLimitRecoveryWorker,
} = await jiti.import("./usage-limit-recovery.ts");

test("isUsageLimitAutoResumeEnabled defaults to true and honors PI_WEB_AUTO_RESUME_LIMIT=0", () => {
  assert.equal(isUsageLimitAutoResumeEnabled(undefined), true);
  assert.equal(isUsageLimitAutoResumeEnabled(""), true);
  assert.equal(isUsageLimitAutoResumeEnabled("1"), true);
  assert.equal(isUsageLimitAutoResumeEnabled("0"), false);
  assert.equal(isUsageLimitAutoResumeEnabled("false"), false);
  assert.equal(isUsageLimitAutoResumeEnabled("off"), false);
});

test("parseUsageLimitError requires BOTH a 429/usage-limit signal AND an explicit reset window", () => {
  const now = Date.parse("2026-11-29T10:00:00.000Z");

  // 429 with Retry-After header (seconds)
  const fromHeader = parseUsageLimitError(
    {
      status: 429,
      message: "Too Many Requests",
      headers: { "retry-after": "120" },
    },
    now,
  );
  assert.ok(fromHeader);
  assert.equal(fromHeader.resetAtMs, now + 120_000);
  assert.equal(fromHeader.source, "header");

  // Message with ISO resetAt
  const fromIso = parseUsageLimitError(
    "You've hit your usage limit. Resets at 2026-11-29T10:30:00.000Z.",
    now,
  );
  assert.ok(fromIso);
  assert.equal(fromIso.resetAtMs, Date.parse("2026-11-29T10:30:00.000Z"));
  assert.equal(fromIso.source, "message_iso");

  // Message with relative compound duration
  const fromDuration = parseUsageLimitError(
    "Rate limit reached for requests. Please try again in 2m 30s.",
    now,
  );
  assert.ok(fromDuration);
  assert.equal(fromDuration.resetAtMs, now + 150_000);
  assert.equal(fromDuration.source, "message_duration");

  // 429 WITHOUT explicit reset window -> MUST return null!
  assert.equal(parseUsageLimitError({ status: 429, message: "Too Many Requests" }, now), null);
  assert.equal(parseUsageLimitError("Rate limit exceeded, slow down.", now), null);

  // Already-expired resetAt -> MUST return null!
  assert.equal(
    parseUsageLimitError("Usage limit reached. Resets at 2026-11-29T09:59:00.000Z.", now),
    null,
  );

  // Reset > 24h in future -> MUST return null!
  assert.equal(
    parseUsageLimitError("Usage limit reached. Resets at 2026-12-02T10:00:00.000Z.", now),
    null,
  );

  // Non-limit error even with timestamp -> MUST return null!
  assert.equal(
    parseUsageLimitError("401 Unauthorized. Resets at 2026-11-29T10:30:00.000Z.", now),
    null,
  );
});

test("persists recovery plan across restarts, wakes at resetAt, and enforces commandId idempotency", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "pi-web-limit-recovery-"));
  try {
    const stateFile = join(sandbox, "state", "usage-limit-recovery.json");
    const sessionFile = join(sandbox, "session-a.jsonl");
    await writeFile(sessionFile, "{\"type\":\"session\",\"id\":\"s-a\"}\n");

    let now = Date.parse("2026-11-29T10:00:00.000Z");
    const manager1 = createUsageLimitRecoveryManager({
      stateFile,
      enabled: true,
      resumeBufferMs: 0,
      nowFn: () => now,
      logger: { warn: () => {} },
    });

    const outcome = manager1.recordFailure({
      sessionId: "s-a",
      sessionFile,
      runId: "run-1",
      error: { status: 429, message: "Rate limit", headers: { "retry-after": "300" } },
      runCompletedAt: now,
    });
    assert.equal(outcome.action, "scheduled");
    assert.equal(outcome.plan.resetAt, now + 300_000);
    assert.equal(manager1.hasPendingRecovery("s-a"), true);

    // Duplicate failure for the exact same run/reset window is idempotent.
    const dup = manager1.recordFailure({
      sessionId: "s-a",
      sessionFile,
      runId: "run-1",
      error: { status: 429, message: "Rate limit", headers: { "retry-after": "300" } },
      runCompletedAt: now,
    });
    assert.equal(dup.action, "already_scheduled");
    manager1.stop();

    // Simulate process restart and clock advancing past resetAt!
    now += 300_000;
    const sent = [];
    const started = [];
    const manager2 = createUsageLimitRecoveryManager({
      stateFile,
      enabled: true,
      resumeBufferMs: 0,
      nowFn: () => now,
      startSession: async (sessionId, file) => {
        started.push({ sessionId, file });
        return {
          session: {
            isAlive: () => true,
            isRunning: () => false,
            waitUntilReady: async () => {},
            send: async (cmd) => {
              sent.push(cmd);
              return null;
            },
          },
        };
      },
      logger: { warn: () => {} },
    });

    const sweep1 = await manager2.sweepNow();
    assert.equal(sweep1.resumed, 1);
    assert.equal(started.length, 1);
    assert.equal(started[0].sessionId, "s-a");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, "prompt");
    assert.equal(sent[0].message, AUTO_RESUME_PROMPT_TEXT);
    assert.equal(sent[0].internalAutoResume, true);
    assert.equal(manager2.getPlan("s-a")?.status, "resumed");

    // Replaying the same commandId is strictly blocked by persisted dispatchedCommandIds.
    const replay = manager2.recordFailure({
      sessionId: "s-a",
      sessionFile,
      runId: "run-1",
      error: { status: 429, message: "Rate limit", resetAt: outcome.plan.resetAt },
      runCompletedAt: outcome.plan.runCompletedAt,
    });
    // resetAt === now so parse returns null or duplicate if earlier clock:
    now = outcome.plan.armedAt;
    const replayEarlierClock = manager2.recordFailure({
      sessionId: "s-a",
      sessionFile,
      runId: "run-1",
      error: { status: 429, message: "Rate limit", resetAt: outcome.plan.resetAt },
      runCompletedAt: outcome.plan.runCompletedAt,
    });
    assert.equal(replay.action, "ignored");
    assert.equal(replayEarlierClock.action, "duplicate");
    manager2.stop();
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("circuit breaker trips after 3 consecutive auto-resumes and resets on success or manual cancel", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "pi-web-limit-breaker-"));
  try {
    const stateFile = join(sandbox, "state", "usage-limit-recovery.json");
    let now = Date.parse("2026-11-29T10:00:00.000Z");
    let dispatched = 0;

    const manager = createUsageLimitRecoveryManager({
      stateFile,
      enabled: true,
      resumeBufferMs: 0,
      nowFn: () => now,
      getRpcSession: () => ({
        isAlive: () => true,
        isRunning: () => false,
        waitUntilReady: async () => {},
        send: async () => {
          dispatched += 1;
          return null;
        },
      }),
      logger: { warn: () => {} },
    });

    for (let i = 1; i <= MAX_CONSECUTIVE_AUTO_RESUMES; i++) {
      const armed = manager.recordFailure({
        sessionId: "s-loop",
        runId: `run-${i}`,
        error: { status: 429, message: "Rate limit", headers: { "retry-after": "60" } },
        runCompletedAt: now,
      });
      assert.equal(armed.action, "scheduled", `attempt ${i} should schedule`);
      now += 60_000;
      const sweep = await manager.sweepNow();
      assert.equal(sweep.resumed, 1, `attempt ${i} should resume`);
    }
    assert.equal(dispatched, 3);

    // 4th consecutive usage-limit failure MUST trip the circuit breaker!
    const fourth = manager.recordFailure({
      sessionId: "s-loop",
      runId: "run-4",
      error: { status: 429, message: "Rate limit", headers: { "retry-after": "60" } },
      runCompletedAt: now,
    });
    assert.equal(fourth.action, "tripped");
    assert.equal(fourth.consecutiveAutoResumes, 3);
    assert.equal(manager.hasPendingRecovery("s-loop"), false);

    // After a normal successful run, the streak resets and a fresh failure can arm again.
    manager.recordRunSucceeded("s-loop");
    const fresh = manager.recordFailure({
      sessionId: "s-loop",
      runId: "run-5",
      error: { status: 429, message: "Rate limit", headers: { "retry-after": "60" } },
      runCompletedAt: now,
    });
    assert.equal(fresh.action, "scheduled");
    manager.stop();
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("expires overdue recovery plans past 24h and cancels cleanly on manual Stop or new user message", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "pi-web-limit-cancel-"));
  try {
    const stateFile = join(sandbox, "state", "usage-limit-recovery.json");
    let now = Date.parse("2026-11-29T10:00:00.000Z");
    let dispatched = 0;

    const manager = createUsageLimitRecoveryManager({
      stateFile,
      enabled: true,
      resumeBufferMs: 0,
      nowFn: () => now,
      getRpcSession: () => ({
        isAlive: () => true,
        isRunning: () => false,
        waitUntilReady: async () => {},
        send: async () => {
          dispatched += 1;
          return null;
        },
      }),
      logger: { warn: () => {} },
    });

    // Session 1: expires after 24h
    manager.recordFailure({
      sessionId: "s-expire",
      runId: "run-exp",
      error: { status: 429, message: "Rate limit", headers: { "retry-after": "60" } },
      runCompletedAt: now,
    });
    // Session 2: cancelled by manual Stop before wake
    manager.recordFailure({
      sessionId: "s-stop",
      runId: "run-stop",
      error: { status: 429, message: "Rate limit", headers: { "retry-after": "60" } },
      runCompletedAt: now,
    });
    // Session 3: cancelled by new user message before wake
    manager.recordFailure({
      sessionId: "s-msg",
      runId: "run-msg",
      error: { status: 429, message: "Rate limit", headers: { "retry-after": "60" } },
      runCompletedAt: now,
    });

    assert.equal(manager.cancelSession("s-stop", "user_stop"), true);
    assert.equal(manager.cancelSession("s-msg", "user_message"), true);
    assert.equal(manager.getPlan("s-stop")?.status, "cancelled");
    assert.equal(manager.getPlan("s-msg")?.status, "cancelled");

    // Advance past 24h expiry -> s-expire must expire without dispatching!
    now += MAX_RECOVERY_WINDOW_MS + 10_000;
    const sweep = await manager.sweepNow();
    assert.equal(sweep.expired, 1);
    assert.equal(sweep.resumed, 0);
    assert.equal(dispatched, 0);
    assert.equal(manager.getPlan("s-expire")?.status, "expired");
    manager.stop();
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("integrates with AgentSessionWrapper agent_end error, manual Stop, and fresh user prompt hooks", async () => {
  const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
  const {
    startUsageLimitRecoveryWorker,
    stopUsageLimitRecoveryWorker,
  } = await jiti.import("./usage-limit-recovery.ts");

  const sandbox = await mkdtemp(join(tmpdir(), "pi-web-limit-rpc-"));
  const stateFile = join(sandbox, "state", "usage-limit-recovery.json");
  const sessionFile = join(sandbox, "s-rpc.jsonl");
  await writeFile(sessionFile, "{\"type\":\"session\",\"id\":\"s-rpc\"}\n");

  let listener;
  const wrapper = new AgentSessionWrapper({
    sessionId: "s-rpc",
    sessionFile,
    isBashRunning: false,
    isStreaming: false,
    isCompacting: false,
    extensionRunner: { getRegisteredCommands: () => [] },
    agent: { state: {} },
    sessionManager: {
      getSessionFile: () => sessionFile,
      getEntries: () => [],
      getBranch: () => [],
      getCwd: () => sandbox,
    },
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    abort: async () => {},
    prompt: async (_text, opts) => {
      opts?.preflightResult?.("handled");
    },
    subscribe: (cb) => {
      listener = cb;
      return () => {};
    },
    dispose() {},
  });

  stopUsageLimitRecoveryWorker();
  try {
    const manager = startUsageLimitRecoveryWorker({
      stateFile,
      enabled: true,
      resumeBufferMs: 0,
      pollCapMs: 60_000,
      logger: { warn: () => {} },
    });
    wrapper.start();

    // 1. agent_end with 429 + Retry-After arms a scheduled plan
    listener({ type: "agent_start" });
    listener({
      type: "agent_end",
      messages: [
        {
          role: "assistant",
          stopReason: "error",
          errorMessage: "429 Too Many Requests. Retry-After: 180s",
        },
      ],
    });
    assert.equal(manager.hasPendingRecovery("s-rpc"), true);
    assert.equal(manager.getPlan("s-rpc")?.status, "scheduled");

    // 2. Manual Stop (abort) cancels the scheduled plan immediately
    await wrapper.send({ type: "abort" });
    assert.equal(manager.hasPendingRecovery("s-rpc"), false);
    assert.equal(manager.getPlan("s-rpc")?.status, "cancelled");
    assert.equal(manager.getPlan("s-rpc")?.cancelledReason, "user_stop");

    // 3. Re-arm with a fresh run, then cancel via a new user prompt
    listener({ type: "agent_start" });
    listener({
      type: "agent_end",
      messages: [
        {
          role: "assistant",
          stopReason: "error",
          errorMessage: "Rate limit exceeded. Try again in 5 minutes.",
        },
      ],
    });
    assert.equal(manager.hasPendingRecovery("s-rpc"), true);

    await wrapper.send({ type: "prompt", message: "manual follow up" });
    assert.equal(manager.hasPendingRecovery("s-rpc"), false);
    assert.equal(manager.getPlan("s-rpc")?.cancelledReason, "user_message");
  } finally {
    stopUsageLimitRecoveryWorker();
    wrapper.destroy();
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("Gemini Tier 1 TPM limit triggers adaptive backoff and pre-resume compact for high-context sessions", async () => {
  const { parseUsageLimitError, shouldCompactBeforeUsageLimitResume } = await jiti.import("./usage-limit-recovery.ts");
  const now = 1_796_000_000_000;
  const gemini429 = JSON.stringify({
    error: {
      code: 429,
      status: "RESOURCE_EXHAUSTED",
      message: "Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_paid_tier_input_token_count, limit: 2000000, model: gemini-4-hydrogen. Please retry in 52s.",
      details: [
        { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateContentPaidTierInputTokensPerModelPerMinute", quotaValue: "2000000" }] },
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "52s" },
      ],
    },
  });

  const parsed = parseUsageLimitError(gemini429, now);
  assert.ok(parsed);
  assert.equal(parsed.limitKind, "tpm");
  assert.equal(parsed.tpmLimitTokens, 2_000_000);
  assert.equal(parsed.resetAtMs, now + 52_000);

  assert.equal(
    shouldCompactBeforeUsageLimitResume({
      limitKind: "tpm",
      tpmLimitTokens: 2_000_000,
      contextUsage: { tokens: 571_900, contextWindow: 1_000_000, percent: 57.19 },
      autoCompactionEnabled: true,
    }),
    true,
  );
  assert.equal(
    shouldCompactBeforeUsageLimitResume({
      limitKind: "tpm",
      tpmLimitTokens: 2_000_000,
      contextUsage: { tokens: 80_000, contextWindow: 1_000_000, percent: 8 },
      autoCompactionEnabled: true,
    }),
    false,
  );
  assert.equal(
    shouldCompactBeforeUsageLimitResume({
      limitKind: "tpm",
      tpmLimitTokens: 2_000_000,
      contextUsage: { tokens: 571_900, contextWindow: 1_000_000, percent: 57.19 },
      autoCompactionEnabled: false,
    }),
    false,
  );

  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "awp-ulr-tpm-"));
  try {
    let clock = now;
    const sentCommands = [];
    const manager = createUsageLimitRecoveryManager({
      stateFile: join(dir, "usage-limit-recovery.json"),
      enabled: true,
      resumeBufferMs: 2_000,
      nowFn: () => clock,
      getRpcSession: () => ({
        isAlive: () => true,
        isRunning: () => false,
        waitUntilReady: async () => {},
        getContextUsage: () => ({ tokens: 571_900, contextWindow: 1_000_000, percent: 57.19 }),
        isAutoCompactionEnabled: () => true,
        send: async (cmd) => { sentCommands.push(cmd); },
      }),
      logger: { warn: () => {} },
    });

    const outcome = manager.recordFailure({
      sessionId: "sess-tpm-1",
      runId: "run-tpm-1",
      error: gemini429,
      runCompletedAt: now,
    });
    assert.equal(outcome.action, "scheduled");
    assert.equal(outcome.plan.limitKind, "tpm");
    assert.equal(outcome.plan.wakeAt, now + 52_000 + 5_000);

    clock = now + 57_000;
    const sweep = await manager.sweepNow();
    assert.equal(sweep.resumed, 1);
    assert.equal(sweep.compacted, 1);
    assert.equal(sentCommands.length, 2);
    assert.equal(sentCommands[0].type, "compact");
    assert.equal(sentCommands[1].type, "prompt");
    assert.equal(sentCommands[1].internalAutoResume, true);
    assert.equal(manager.getPlan("sess-tpm-1")?.compactedBeforeResume, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveWorkbuddyUsageLimitFallback reads WorkBuddy model locks when Sub2API strips the reset time", async () => {
  const now = Date.parse("2026-12-20T03:00:00.000Z");
  const lock = {
    provider: "workbuddy2api",
    modelId: "cn:deepseek-v4.1-flash",
    rawModel: "deepseek-v4.1-flash",
    realm: "cn",
    state: "locked",
    total: 3,
    servable: 0,
    locked: 3,
    unlockAt: now + 600_000,
    fullyUnlockAt: now + 3_600_000,
    reasonCode: 6004,
    reasonText: "使用量已超出频率限制",
  };
  let lockCalls = 0;
  const generic429 = '429: {"message":"Upstream rate limit exceeded, please retry later","type":"rate_limit_error"}';
  const parsed = await resolveWorkbuddyUsageLimitFallback({
    provider: "workbuddy2api",
    modelId: "cn:deepseek-v4.1-flash",
    errorMessage: generic429,
    nowMs: now,
    getLocks: async (options) => {
      lockCalls += 1;
      assert.equal(options.forceRefresh, true);
      return { locks: [lock] };
    },
  });
  assert.ok(parsed);
  assert.equal(parsed.resetAtMs, now + 600_000);
  assert.equal(parsed.source, "workbuddy2api_model_lock");
  assert.equal(parsed.reason, "workbuddy2api_model_lock");
  assert.equal(parsed.reasonCode, 6004);
  assert.equal(parsed.limitKind, "quota");
  assert.equal(lockCalls, 1);

  // Realm isolation: a cn lock does not satisfy the bare global model id.
  const otherRealm = await resolveWorkbuddyUsageLimitFallback({
    provider: "workbuddy2api",
    modelId: "deepseek-v4.1-flash",
    errorMessage: generic429,
    nowMs: now,
    getLocks: async () => ({ locks: [lock] }),
  });
  assert.equal(otherRealm, null);

  // Explicit reset windows keep the synchronous parser and skip the panel lookup.
  let explicitCalls = 0;
  const explicit = await resolveWorkbuddyUsageLimitFallback({
    provider: "workbuddy2api",
    modelId: "cn:deepseek-v4.1-flash",
    errorMessage: `429: {"message":"rate limit","resetAt":${now + 60_000}}`,
    nowMs: now,
    getLocks: async () => {
      explicitCalls += 1;
      return { locks: [lock] };
    },
  });
  assert.equal(explicit, null);
  assert.equal(explicitCalls, 0);

  // Non-WorkBuddy providers and panel failures never throw or schedule.
  assert.equal(await resolveWorkbuddyUsageLimitFallback({
    provider: "openai",
    modelId: "gpt",
    errorMessage: generic429,
    nowMs: now,
    getLocks: async () => ({ locks: [lock] }),
  }), null);
  assert.equal(await resolveWorkbuddyUsageLimitFallback({
    provider: "workbuddy2api",
    modelId: "cn:deepseek-v4.1-flash",
    errorMessage: generic429,
    nowMs: now,
    getLocks: async () => { throw new Error("panel down"); },
  }), null);
});

test("recordUsageLimitFailureWithFallback schedules recovery using the WorkBuddy lock reset time", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "awp-ulr-wb-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  const previousEnabled = process.env.PI_WEB_AUTO_RESUME_LIMIT;
  stopUsageLimitRecoveryWorker();
  process.env.PI_CODING_AGENT_DIR = dir;
  delete process.env.PI_WEB_AUTO_RESUME_LIMIT;
  try {
    const now = Date.now();
    const outcome = await recordUsageLimitFailureWithFallback({
      sessionId: "sess-wb-1",
      runId: "run-wb-1",
      error: '429: {"message":"Upstream rate limit exceeded, please retry later","type":"rate_limit_error"}',
      runCompletedAt: now,
      provider: "workbuddy2api",
      modelId: "cn:deepseek-v4.1-flash",
      getLocks: async () => ({
        locks: [{
          provider: "workbuddy2api",
          modelId: "cn:deepseek-v4.1-flash",
          rawModel: "deepseek-v4.1-flash",
          realm: "cn",
          state: "locked",
          total: 3,
          servable: 0,
          locked: 3,
          unlockAt: now + 600_000,
          fullyUnlockAt: now + 3_600_000,
          reasonCode: 6004,
        }],
      }),
    });
    assert.equal(outcome.action, "scheduled");
    assert.equal(outcome.plan.resetAt, now + 600_000);
    assert.equal(outcome.plan.reason, "workbuddy2api_model_lock");
  } finally {
    stopUsageLimitRecoveryWorker();
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    if (previousEnabled === undefined) delete process.env.PI_WEB_AUTO_RESUME_LIMIT;
    else process.env.PI_WEB_AUTO_RESUME_LIMIT = previousEnabled;
    await rm(dir, { recursive: true, force: true });
  }
});
