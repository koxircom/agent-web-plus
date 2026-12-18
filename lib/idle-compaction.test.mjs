import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const {
  createIdleCompactionService,
  DEFAULT_IDLE_COMPACTION_COOLDOWN_MS,
  DEFAULT_IDLE_COMPACTION_THRESHOLD_MS,
  isIdleCompactionEnabled,
} = await jiti.import("./idle-compaction.ts");

function makeHandle(sessionId, overrides = {}) {
  let aborted = 0;
  let compactCalls = 0;
  const state = {
    alive: true,
    running: false,
    awaitingInput: false,
    hasPendingWork: false,
    chatOnly: false,
    subagent: false,
    persisted: true,
    autoCompactionEnabled: true,
    lastActivityAt: 0,
    contextUsage: { percent: 82, contextWindow: 200_000, tokens: 164_000 },
    compactImpl: async () => {},
    ...overrides,
  };
  return {
    state,
    get aborted() { return aborted; },
    get compactCalls() { return compactCalls; },
    handle: {
      sessionId,
      get alive() { return state.alive; },
      get running() { return state.running; },
      get awaitingInput() { return state.awaitingInput; },
      get hasPendingWork() { return state.hasPendingWork; },
      get chatOnly() { return state.chatOnly; },
      get subagent() { return state.subagent; },
      get persisted() { return state.persisted; },
      get autoCompactionEnabled() { return state.autoCompactionEnabled; },
      get lastActivityAt() { return state.lastActivityAt; },
      getContextUsage: () => state.contextUsage,
      isStillIdle: () => state.alive && !state.running && !state.awaitingInput && !state.hasPendingWork,
      compact: async () => {
        compactCalls += 1;
        await state.compactImpl();
      },
      abortCompaction: () => {
        aborted += 1;
      },
    },
  };
}

test("isIdleCompactionEnabled defaults to true and honors PI_WEB_IDLE_COMPACTION=0", () => {
  assert.equal(isIdleCompactionEnabled(undefined), true);
  assert.equal(isIdleCompactionEnabled(""), true);
  assert.equal(isIdleCompactionEnabled("1"), true);
  assert.equal(isIdleCompactionEnabled("0"), false);
  assert.equal(isIdleCompactionEnabled("false"), false);
  assert.equal(isIdleCompactionEnabled("off"), false);
});

test("compacts eligible idle high-context sessions and respects per-session cooldown", async () => {
  let now = 1_000_000;
  const lowCtx = makeHandle("s-low", {
    lastActivityAt: now - DEFAULT_IDLE_COMPACTION_THRESHOLD_MS - 1_000,
    contextUsage: { percent: 60, contextWindow: 200_000, tokens: 120_000 },
  });
  const highCtx = makeHandle("s-high", {
    lastActivityAt: now - DEFAULT_IDLE_COMPACTION_THRESHOLD_MS - 10_000,
    contextUsage: { percent: 84, contextWindow: 200_000, tokens: 168_000 },
  });
  const freshHigh = makeHandle("s-fresh", {
    lastActivityAt: now - 30_000,
    contextUsage: { percent: 92, contextWindow: 200_000, tokens: 184_000 },
  });

  const service = createIdleCompactionService({
    enabled: true,
    nowFn: () => now,
    listSessions: () => [lowCtx.handle, highCtx.handle, freshHigh.handle],
    hasPendingLimitRecovery: () => false,
  });

  const first = await service.sweepNow();
  assert.equal(first.compacted, 1);
  assert.equal(highCtx.compactCalls, 1);
  assert.equal(lowCtx.compactCalls, 0);
  assert.equal(freshHigh.compactCalls, 0);

  // Immediately sweeping again must skip s-high because of cooldown!
  now += 60_000;
  const second = await service.sweepNow();
  assert.equal(second.compacted, 0);
  assert.equal(second.skippedReasons.cooldown_active, 1);
  assert.equal(highCtx.compactCalls, 1);

  // After cooldown passes, the highest-context eligible session (s-fresh at 92%) runs first,
  // followed by s-high (84%) once its cooldown has expired.
  now += DEFAULT_IDLE_COMPACTION_COOLDOWN_MS;
  const third = await service.sweepNow();
  assert.equal(third.compacted, 1);
  assert.equal(freshHigh.compactCalls, 1);
  assert.equal(highCtx.compactCalls, 1);

  const fourth = await service.sweepNow();
  assert.equal(fourth.compacted, 1);
  assert.equal(highCtx.compactCalls, 2);
});

test("integrates with AgentSessionWrapper handle and aborts compaction on user command", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
  const { startIdleCompactionService, stopIdleCompactionService } = await jiti.import("./idle-compaction.ts");

  const sandbox = await mkdtemp(join(tmpdir(), "pi-web-idle-compact-rpc-"));
  const sessionFile = join(sandbox, "s-wrap.jsonl");
  await writeFile(sessionFile, "{\"type\":\"session\",\"id\":\"s-wrap\"}\n");

  let releaseCompact;
  let compactCalls = 0;
  let abortCalls = 0;
  let now = Date.now();
  const wrapper = new AgentSessionWrapper({
    sessionId: "s-wrap",
    sessionFile,
    isBashRunning: false,
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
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
    getContextUsage: () => ({ percent: 86, contextWindow: 200_000, tokens: 172_000 }),
    compact: () => {
      compactCalls += 1;
      return new Promise((resolve) => { releaseCompact = resolve; });
    },
    abortCompaction: () => {
      abortCalls += 1;
      releaseCompact?.();
    },
    prompt: async (_text, opts) => {
      opts?.preflightResult?.("handled");
    },
    subscribe: () => () => {},
    dispose() {},
  });

  stopIdleCompactionService();
  try {
    wrapper.start();
    const service = startIdleCompactionService({
      enabled: true,
      idleThresholdMs: 60_000,
      intervalMs: 60_000,
      nowFn: () => now,
      listSessions: () => {
        const handle = wrapper.getIdleCompactionHandle();
        return handle ? [handle] : [];
      },
      hasPendingLimitRecovery: () => false,
    });

    // Advance past idle threshold and trigger sweep
    now += 120_000;
    const sweepPromise = service.sweepNow();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(compactCalls, 1);
    assert.equal(service.isCompactingSession("s-wrap"), true);

    // Sending a user prompt via AgentSessionWrapper immediately aborts background compaction
    await wrapper.send({ type: "prompt", message: "hello again" });
    assert.equal(abortCalls, 1);
    const result = await sweepPromise;
    assert.equal(result.abortedByActivity, 1);
  } finally {
    stopIdleCompactionService();
    wrapper.destroy();
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("skips during busy server periods, when disabled, or when pending usage-limit recovery", async () => {
  let now = 2_000_000;
  const idleHeavy = makeHandle("s-idle", {
    lastActivityAt: now - DEFAULT_IDLE_COMPACTION_THRESHOLD_MS - 5_000,
    contextUsage: { percent: 88, contextWindow: 200_000, tokens: 176_000 },
  });
  const busyOther = makeHandle("s-busy", {
    running: true,
    lastActivityAt: now,
    contextUsage: { percent: 20, contextWindow: 200_000, tokens: 40_000 },
  });

  let enabled = true;
  let limitPending = false;
  const service = createIdleCompactionService({
    enabled: () => enabled,
    nowFn: () => now,
    listSessions: () => [idleHeavy.handle, busyOther.handle],
    hasPendingLimitRecovery: (id) => id === "s-idle" && limitPending,
  });

  // Busy sibling session -> low-peak guard skips.
  const busySweep = await service.sweepNow();
  assert.equal(busySweep.skippedBusyServer, true);
  assert.equal(busySweep.compacted, 0);

  // Sibling finishes, but s-idle is waiting for usage-limit reset -> skip.
  busyOther.state.running = false;
  limitPending = true;
  const limitSweep = await service.sweepNow();
  assert.equal(limitSweep.compacted, 0);
  assert.equal(limitSweep.skippedReasons.pending_limit_recovery, 1);

  // Disabled via toggle -> skip.
  limitPending = false;
  enabled = false;
  const disabledSweep = await service.sweepNow();
  assert.equal(disabledSweep.compacted, 0);
  assert.equal(idleHeavy.compactCalls, 0);
});

test("aborts an in-flight background compaction immediately when the session becomes active again", async () => {
  const now = 3_000_000;
  let releaseCompact;
  const target = makeHandle("s-active", {
    lastActivityAt: now - DEFAULT_IDLE_COMPACTION_THRESHOLD_MS - 5_000,
    contextUsage: { percent: 90, contextWindow: 200_000, tokens: 180_000 },
    compactImpl: () => new Promise((resolve) => { releaseCompact = resolve; }),
  });

  const service = createIdleCompactionService({
    enabled: true,
    nowFn: () => now,
    listSessions: () => [target.handle],
    hasPendingLimitRecovery: () => false,
  });

  const sweepPromise = service.sweepNow();
  // Let sweep enter compact()
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.isCompactingSession("s-active"), true);

  // User sends a new message -> immediately aborts background compaction!
  service.noteActivity("s-active");
  assert.equal(target.aborted, 1);
  assert.equal(service.isCompactingSession("s-active"), false);

  releaseCompact();
  const result = await sweepPromise;
  assert.equal(result.compacted, 0);
  assert.equal(result.abortedByActivity, 1);
});

test("572K / 1M (57.2%) qualifies for idle compaction via minContextTokens while 100K / 200K (50%) skips", async () => {
  const { shouldRecommendHighContextCompaction } = await jiti.import("./context-compaction-threshold.ts");
  assert.equal(shouldRecommendHighContextCompaction({ tokens: 571_900, contextWindow: 1_000_000, percent: 57.19 }), true);
  assert.equal(shouldRecommendHighContextCompaction({ tokens: 100_000, contextWindow: 200_000, percent: 50 }), false);
  assert.equal(shouldRecommendHighContextCompaction({ tokens: 155_000, contextWindow: 200_000, percent: 77.5 }), true);

  const now = 2_000_000;
  const big1M = makeHandle("s-1m-572k", {
    lastActivityAt: now - DEFAULT_IDLE_COMPACTION_THRESHOLD_MS - 5_000,
    contextUsage: { percent: 57.19, contextWindow: 1_000_000, tokens: 571_900 },
  });
  const small200K = makeHandle("s-200k-100k", {
    lastActivityAt: now - DEFAULT_IDLE_COMPACTION_THRESHOLD_MS - 5_000,
    contextUsage: { percent: 50, contextWindow: 200_000, tokens: 100_000 },
  });

  const service = createIdleCompactionService({
    enabled: true,
    nowFn: () => now,
    listSessions: () => [small200K.handle, big1M.handle],
    hasPendingLimitRecovery: () => false,
  });

  const result = await service.sweepNow();
  assert.equal(result.compacted, 1);
  assert.equal(big1M.compactCalls, 1);
  assert.equal(small200K.compactCalls, 0);
});

test("pauses further sweeps across sessions on permanent billing/credits error until backoff expires", async () => {
  let now = 5_000_000;
  const warnings = [];
  const s1 = makeHandle("s-bill-1", {
    lastActivityAt: now - DEFAULT_IDLE_COMPACTION_THRESHOLD_MS - 5_000,
    contextUsage: { percent: 90, contextWindow: 200_000, tokens: 180_000 },
    compactImpl: async () => {
      throw new Error("Summarization failed: You have no credits remaining. Add credits to continue using the API.");
    },
  });
  const s2 = makeHandle("s-bill-2", {
    lastActivityAt: now - DEFAULT_IDLE_COMPACTION_THRESHOLD_MS - 5_000,
    contextUsage: { percent: 85, contextWindow: 200_000, tokens: 170_000 },
    compactImpl: async () => {
      throw new Error("Summarization failed: You have no credits remaining. Add credits to continue using the API.");
    },
  });

  const service = createIdleCompactionService({
    enabled: true,
    nowFn: () => now,
    authBackoffMs: 60_000,
    listSessions: () => [s1.handle, s2.handle],
    hasPendingLimitRecovery: () => false,
    logger: { warn: (msg) => warnings.push(msg) },
  });

  const r1 = await service.sweepNow();
  assert.equal(r1.failed, 1);
  assert.equal(s1.compactCalls, 1);
  assert.equal(s2.compactCalls, 0);
  assert.equal(warnings.length, 1);

  now += 10_000;
  const r2 = await service.sweepNow();
  assert.equal(r2.failed, 0);
  assert.equal(r2.skippedReasons.billing_or_auth_backoff, 2);
  assert.equal(s1.compactCalls, 1);
  assert.equal(s2.compactCalls, 0);
  assert.equal(warnings.length, 1);

  now += 55_000;
  const r3 = await service.sweepNow();
  assert.equal(r3.failed, 1);
  assert.equal(s2.compactCalls, 1);
});

test("read-only RPC queries do not reset lastActivityAt or abort in-flight background compaction", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
  const { startIdleCompactionService, stopIdleCompactionService } = await jiti.import("./idle-compaction.ts");

  const sandbox = await mkdtemp(join(tmpdir(), "pi-web-idle-readonly-rpc-"));
  const sessionFile = join(sandbox, "s-readonly.jsonl");
  await writeFile(sessionFile, "{\"type\":\"session\",\"id\":\"s-readonly\"}\n");

  let releaseCompact;
  let compactCalls = 0;
  let abortCalls = 0;
  let now = Date.now();
  const mockInner = {
    sessionId: "s-readonly",
    sessionFile,
    isBashRunning: false,
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    promptTemplates: [],
    resourceLoader: { getSkills: () => ({ skills: [] }) },
    extensionRunner: { getRegisteredCommands: () => [] },
    agent: { state: {}, steeringQueue: { messages: [] }, followUpQueue: { messages: [] } },
    sessionManager: {
      getSessionFile: () => sessionFile,
      getEntries: () => [],
      getBranch: () => [],
      getCwd: () => sandbox,
      getSessionName: () => "Readonly Query Check",
    },
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    _emitQueueUpdate: () => {},
    _followUpMessages: [],
    _steeringMessages: [],
    getAllTools: () => [],
    getActiveToolNames: () => [],
    getSessionStats: () => ({ tokens: { input: 100, output: 50, total: 150 } }),
    getContextUsage: () => ({ percent: 71, contextWindow: 1_000_000, tokens: 712_000 }),
    compact: () => {
      compactCalls += 1;
      mockInner.isCompacting = true;
      return new Promise((resolve) => {
        releaseCompact = () => {
          mockInner.isCompacting = false;
          resolve({ tokensBefore: 712_000 });
        };
      });
    },
    abortCompaction: () => {
      abortCalls += 1;
      releaseCompact?.();
    },
    subscribe: () => () => {},
    dispose() {},
  };
  const wrapper = new AgentSessionWrapper(mockInner);

  stopIdleCompactionService();
  try {
    wrapper.start();
    const initialActivityAt = wrapper.getIdleCompactionHandle().lastActivityAt;

    // Issue read-only RPC queries after some elapsed wall clock time: lastActivityAt must remain unchanged.
    await new Promise((resolve) => setTimeout(resolve, 25));
    await wrapper.send({ type: "get_state" });
    await wrapper.send({ type: "get_commands" });
    await wrapper.send({ type: "get_tools" });
    await wrapper.send({ type: "get_session_stats" });
    await wrapper.send({ type: "get_queue_actions" });
    assert.equal(wrapper.getIdleCompactionHandle().lastActivityAt, initialActivityAt);

    const service = startIdleCompactionService({
      enabled: true,
      idleThresholdMs: 60_000,
      intervalMs: 60_000,
      nowFn: () => now,
      listSessions: () => {
        const handle = wrapper.getIdleCompactionHandle();
        return handle ? [handle] : [];
      },
      hasPendingLimitRecovery: () => false,
    });

    now = initialActivityAt + 125_000;
    const sweepPromise = service.sweepNow();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(compactCalls, 1);
    assert.equal(service.isCompactingSession("s-readonly"), true);

    // Read-only RPC queries while background compaction is active must neither abort it nor alter lastActivityAt.
    await wrapper.send({ type: "get_state" });
    await wrapper.send({ type: "get_commands" });
    await wrapper.send({ type: "get_tools" });
    await wrapper.send({ type: "get_session_stats" });
    await wrapper.send({ type: "get_queue_actions" });
    assert.equal(abortCalls, 0);
    assert.equal(service.isCompactingSession("s-readonly"), true);
    assert.equal(wrapper.getIdleCompactionHandle().lastActivityAt, initialActivityAt);

    releaseCompact();
    const result = await sweepPromise;
    assert.equal(result.compacted, 1);
    assert.equal(result.abortedByActivity, 0);
  } finally {
    stopIdleCompactionService();
    wrapper.destroy();
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("background compaction keeps server isRunning safety while staying silent for foreground UI and listeners", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");

  const sandbox = await mkdtemp(join(tmpdir(), "pi-web-idle-silent-"));
  const sessionFile = join(sandbox, "s-silent.jsonl");
  await writeFile(sessionFile, "{\"type\":\"session\",\"id\":\"s-silent\"}\n");

  let sdkListener = null;
  let resolveCompact;
  const mockInner = {
    sessionId: "s-silent",
    sessionFile,
    isBashRunning: false,
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    extensionRunner: { getRegisteredCommands: () => [] },
    agent: { state: {}, steeringQueue: { messages: [] }, followUpQueue: { messages: [] } },
    sessionManager: {
      getSessionFile: () => sessionFile,
      getEntries: () => [],
      getBranch: () => [],
      getCwd: () => sandbox,
    },
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    getContextUsage: () => ({ percent: 71, contextWindow: 1_000_000, tokens: 712_000 }),
    compact: () => new Promise((resolve) => {
      mockInner.isCompacting = true;
      sdkListener?.({ type: "compaction_start" });
      resolveCompact = () => {
        mockInner.isCompacting = false;
        const result = { tokensBefore: 712_000, estimatedTokensAfter: 180_000 };
        sdkListener?.({ type: "compaction_end", result });
        resolve(result);
      };
    }),
    subscribe: (fn) => {
      sdkListener = fn;
      return () => {
        if (sdkListener === fn) sdkListener = null;
      };
    },
    dispose() {},
  };

  const wrapper = new AgentSessionWrapper(mockInner);
  const emittedEvents = [];
  const unsubscribe = wrapper.onEvent((event) => emittedEvents.push(event));

  try {
    wrapper.start();
    const handle = wrapper.getIdleCompactionHandle();
    const compactPromise = handle.compact();

    assert.equal(wrapper.isRunning(), true);
    assert.equal(wrapper.isForegroundRunning(), false);
    assert.equal(wrapper.isBackgroundCompacting(), true);

    const midState = await wrapper.send({ type: "get_state" });
    assert.equal(midState.isCompacting, false);
    assert.equal(emittedEvents.some((e) => e.type === "compaction_start" || e.type === "auto_compaction_start"), false);

    resolveCompact();
    await compactPromise;

    assert.equal(wrapper.isRunning(), false);
    assert.equal(wrapper.isForegroundRunning(), false);
    assert.equal(wrapper.isBackgroundCompacting(), false);
    const endEvents = emittedEvents.filter((e) => e.type === "compaction_end" || e.type === "auto_compaction_end");
    assert.equal(endEvents.length, 1);
    assert.equal(endEvents[0].background, true);
  } finally {
    unsubscribe();
    wrapper.destroy();
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("awaits async background compaction unwind before prompt, bash, compact, and clone commands", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");

  const sandbox = await mkdtemp(join(tmpdir(), "pi-web-idle-async-abort-"));
  const sessionFile = join(sandbox, "s-async-abort.jsonl");
  await writeFile(
    sessionFile,
    "{\"type\":\"session\",\"id\":\"s-async-abort\"}\n{\"type\":\"message\",\"id\":\"m1\",\"parentId\":null,\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"hi\"}]}}\n",
  );

  let compactMode = "idle";
  let compactCalls = 0;
  let bashCalls = 0;
  let promptCalls = 0;
  let abortCalls = 0;
  let setModelCalls = 0;
  const mockInner = {
    sessionId: "s-async-abort",
    sessionFile,
    isBashRunning: false,
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    model: { provider: "openai", id: "gpt-base" },
    modelRuntime: {
      getModel: (provider, id) => ({ provider, id }),
      refresh: async () => {},
    },
    setModel: async (model) => {
      setModelCalls += 1;
      mockInner.model = model;
    },
    setThinkingLevel: () => {},
    settingsManager: { getShellPath: () => undefined },
    extensionRunner: { getRegisteredCommands: () => [] },
    agent: { state: { messages: [] }, steeringQueue: { messages: [] }, followUpQueue: { messages: [] } },
    sessionManager: {
      getSessionFile: () => sessionFile,
      getSessionDir: () => sandbox,
      getEntries: () => [{ id: "m1", type: "message", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } }],
      getBranch: () => [{ id: "m1", type: "message", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } }],
      getEntry: (id) => (id === "m1" ? { id: "m1", parentId: null, type: "message", message: { role: "assistant", content: [] } } : undefined),
      getLeafId: () => "m1",
      isPersisted: () => false,
      appendCustomEntry: () => "custom-1",
      getCwd: () => sandbox,
    },
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    getContextUsage: () => ({ percent: 85, contextWindow: 200_000, tokens: 170_000 }),
    compact: () => {
      compactCalls += 1;
      if (compactMode === "idle") {
        mockInner.isCompacting = true;
        return new Promise((resolve, reject) => {
          mockInner._finishIdleAbort = () => {
            setTimeout(() => {
              mockInner.isCompacting = false;
              reject(new Error("Compaction cancelled"));
            }, 25);
          };
        });
      }
      assert.equal(mockInner.isCompacting, false, "foreground compact must not start while background compact is still unwinding");
      return Promise.resolve({ tokensBefore: 170_000, estimatedTokensAfter: 50_000 });
    },
    abortCompaction: () => {
      abortCalls += 1;
      mockInner._finishIdleAbort?.();
    },
    prompt: async (_text, opts) => {
      promptCalls += 1;
      assert.equal(mockInner.isCompacting, false, "prompt must not enter SDK while compaction is still active");
      opts?.preflightResult?.("handled");
    },
    executeBash: async () => {
      bashCalls += 1;
      assert.equal(mockInner.isCompacting, false, "bash must not start while compaction is still active");
      return { output: "ok", exitCode: 0, cancelled: false, truncated: false };
    },
    subscribe: () => () => {},
    dispose() {},
  };

  const wrapper = new AgentSessionWrapper(mockInner);
  try {
    wrapper.start();
    await wrapper.send({ type: "set_model", provider: "openai", modelId: "gpt-next" });
    wrapper.nextTurnSettings = { model: { provider: "openai", id: "gpt-next-turn" } };
    setModelCalls = 0;

    // 1. Background compaction -> prompt awaits unwind & runs applyNextTurnSettings
    const bg1 = wrapper.getIdleCompactionHandle().compact().catch(() => {});
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(mockInner.isCompacting, true);
    await wrapper.send({ type: "prompt", message: "hello after bg compact" });
    await bg1;
    assert.equal(promptCalls, 1);
    assert.equal(abortCalls, 1);
    assert.equal(setModelCalls, 1);

    // 2. Background compaction -> bash awaits unwind and succeeds
    const bg2 = wrapper.getIdleCompactionHandle().compact().catch(() => {});
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(mockInner.isCompacting, true);
    const bashResult = await wrapper.send({ type: "bash", command: "echo ok" });
    await bg2;
    assert.equal(bashCalls, 1);
    assert.equal(bashResult.output, "ok");

    // 3. Background compaction -> manual compact awaits unwind before calling inner.compact
    const bg3 = wrapper.getIdleCompactionHandle().compact().catch(() => {});
    await new Promise((resolve) => setImmediate(resolve));
    compactMode = "manual";
    const manualResult = await wrapper.send({ type: "compact" });
    await bg3;
    assert.equal(compactCalls, 4);
    assert.equal(manualResult.estimatedTokensAfter, 50_000);

    // 4. Background compaction -> clone awaits unwind and does not reject as running
    compactMode = "idle";
    const bg4 = wrapper.getIdleCompactionHandle().compact().catch(() => {});
    await new Promise((resolve) => setImmediate(resolve));
    const cloneResult = await wrapper.send({ type: "clone" });
    await bg4;
    assert.deepEqual(cloneResult, { cancelled: true });
  } finally {
    wrapper.destroy();
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("abortBackgroundCompaction respects timeout fallback when compaction hangs", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");

  const sandbox = await mkdtemp(join(tmpdir(), "pi-web-idle-abort-timeout-"));
  const sessionFile = join(sandbox, "s-timeout.jsonl");
  await writeFile(sessionFile, "{\"type\":\"session\",\"id\":\"s-timeout\"}\n");

  let releaseHang;
  let abortCalls = 0;
  const mockInner = {
    sessionId: "s-timeout",
    sessionFile,
    isBashRunning: false,
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    extensionRunner: { getRegisteredCommands: () => [] },
    agent: { state: {}, steeringQueue: { messages: [] }, followUpQueue: { messages: [] } },
    sessionManager: {
      getSessionFile: () => sessionFile,
      getEntries: () => [],
      getBranch: () => [],
      getCwd: () => sandbox,
    },
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    getContextUsage: () => ({ percent: 85, contextWindow: 200_000, tokens: 170_000 }),
    compact: () => {
      mockInner.isCompacting = true;
      return new Promise((resolve) => {
        releaseHang = () => {
          mockInner.isCompacting = false;
          resolve(undefined);
        };
      });
    },
    abortCompaction: () => {
      abortCalls += 1;
    },
    subscribe: () => () => {},
    dispose() {},
  };

  const wrapper = new AgentSessionWrapper(mockInner);
  try {
    wrapper.start();
    const bgPromise = wrapper.getIdleCompactionHandle().compact();
    await new Promise((resolve) => setImmediate(resolve));

    const startedAt = Date.now();
    await wrapper.abortBackgroundCompaction(35);
    const elapsedMs = Date.now() - startedAt;
    assert.equal(abortCalls, 1);
    assert.ok(elapsedMs < 1000, `expected bounded timeout fallback, took ${elapsedMs}ms`);

    releaseHang();
    await bgPromise;
  } finally {
    wrapper.destroy();
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("warm pre-expiry compaction triggers before promptCacheExpiresAt and prioritizes soonest expiry", async () => {
  const now = 2_000_000;
  // Session A: only idle 15s (below 2m fallback), 60% context (below 75% fallback),
  // but prompt cache expires in 30s (within 60s warm lead window) -> MUST compact first!
  const warmExpiring = makeHandle("s-warm", {
    lastActivityAt: now - 15_000,
    contextUsage: { percent: 60, contextWindow: 200_000, tokens: 120_000 },
  });
  warmExpiring.handle.getPromptCacheExpiresAt = () => now + 30_000;

  // Session B: high idle pressure (85%), no cache TTL -> fallback idle_threshold eligible,
  // should come AFTER warm pre-expiry session.
  const idleHigh = makeHandle("s-idle-high", {
    lastActivityAt: now - DEFAULT_IDLE_COMPACTION_THRESHOLD_MS - 10_000,
    contextUsage: { percent: 85, contextWindow: 200_000, tokens: 170_000 },
  });
  idleHigh.handle.getPromptCacheExpiresAt = () => null;

  // Session C: cache expires in 5m (outside 60s warm lead window), idle 15s -> NOT eligible yet.
  const warmFar = makeHandle("s-warm-far", {
    lastActivityAt: now - 15_000,
    contextUsage: { percent: 60, contextWindow: 200_000, tokens: 120_000 },
  });
  warmFar.handle.getPromptCacheExpiresAt = () => now + 5 * 60_000;

  const service = createIdleCompactionService({
    enabled: true,
    nowFn: () => now,
    listSessions: () => [idleHigh.handle, warmFar.handle, warmExpiring.handle],
    hasPendingLimitRecovery: () => false,
  });

  const first = await service.sweepNow();
  assert.equal(first.compacted, 1);
  assert.equal(warmExpiring.compactCalls, 1);
  assert.equal(idleHigh.compactCalls, 0);
  assert.equal(warmFar.compactCalls, 0);
  assert.equal(first.skippedReasons.not_idle_long_enough, 1);

  // Second sweep: warmExpiring is on cooldown, so idleHigh compacts via fallback path.
  const second = await service.sweepNow();
  assert.equal(second.compacted, 1);
  assert.equal(idleHigh.compactCalls, 1);
});
