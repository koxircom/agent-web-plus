import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: {
    "@": process.cwd(),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
});

const { createSwarmBoardStore } = await jiti.import("./swarm-board-store.ts");
const {
  SwarmOrchestratorError,
  createDefaultAwpSubagentExecutor,
  createSwarmOrchestrator,
  integrateAndVerifySwarmBranches,
  parseNeedDecisionMarker,
  runShellGate,
  validateSwarmDag,
} = await jiti.import("./swarm-orchestrator.ts");
const { CHECKPOINT_REF_ROOT, listSessionCheckpoints, restoreSessionCheckpoint } = await jiti.import("./git-checkpoint.ts");
const { listWorktrees } = await jiti.import("./worktree.ts");
const {
  WorkspaceActivityConflictError,
  acquireWorkspaceRollbackLock,
  clearWorkspaceActivityForTest,
  listActiveWorkspaceWriters,
} = await jiti.import("./workspace-activity.ts");

function runGitSync(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      LC_ALL: "C",
      GIT_AUTHOR_NAME: "Swarm Test",
      GIT_AUTHOR_EMAIL: "swarm-test@example.invalid",
      GIT_COMMITTER_NAME: "Swarm Test",
      GIT_COMMITTER_EMAIL: "swarm-test@example.invalid",
    },
  }).trim();
}

async function createTempGitRepo(t) {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-swarm-orch-")));
  const agentDir = path.join(root, "agent");
  const repoDir = path.join(root, "repo");
  await mkdir(agentDir, { recursive: true });
  await mkdir(repoDir, { recursive: true });
  runGitSync(repoDir, ["init", "-b", "main"]);
  runGitSync(repoDir, ["config", "user.name", "Swarm Test"]);
  runGitSync(repoDir, ["config", "user.email", "swarm-test@example.invalid"]);
  runGitSync(repoDir, ["config", "commit.gpgsign", "false"]);
  await writeFile(path.join(repoDir, "README.md"), "# demo repo\n", "utf8");
  runGitSync(repoDir, ["add", "README.md"]);
  runGitSync(repoDir, ["commit", "-m", "initial commit"]);

  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return { root, agentDir, repoDir };
}

test("validateSwarmDag rejects cycles, self-dependencies, and unknown targets", () => {
  assert.throws(
    () => validateSwarmDag([{ id: "a", name: "a", needs: ["a"] }]),
    (err) => err instanceof SwarmOrchestratorError && err.code === "cycle-detected",
  );

  assert.throws(
    () =>
      validateSwarmDag([
        { id: "a", name: "a", needs: ["c"] },
        { id: "b", name: "b", needs: ["a"] },
        { id: "c", name: "c", needs: ["b"] },
      ]),
    (err) => err instanceof SwarmOrchestratorError && err.code === "cycle-detected" && /Cycle/.test(err.message),
  );

  assert.throws(
    () => validateSwarmDag([{ id: "a", name: "a", needs: ["missing"] }]),
    (err) => err instanceof SwarmOrchestratorError && err.code === "invalid-dag",
  );

  const valid = validateSwarmDag([
    { id: "c", name: "c", needs: ["a", "b"] },
    { id: "a", name: "a", needs: [] },
    { id: "b", name: "b", needs: ["a"] },
  ]);
  assert.deepEqual(valid.order, ["a", "b", "c"]);
});

test("schedules DAG with concurrency limit, real Git worktrees, diff summaries, checkpoint-protected merge, and rollback", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });

  let inFlight = 0;
  let peakConcurrency = 0;
  const finishOrder = [];
  const workerCwds = new Map();
  let verifierUpstreams = [];
  let wave1Arrivals = 0;
  let releaseWave1;
  const wave1Barrier = new Promise((resolve) => {
    releaseWave1 = resolve;
  });
  const barrierGuard = setTimeout(releaseWave1, 5_000);
  barrierGuard.unref?.();

  const executor = {
    async runWorker(ctx) {
      inFlight += 1;
      peakConcurrency = Math.max(peakConcurrency, inFlight);
      workerCwds.set(ctx.worker.id, ctx.workspaceCwd);
      try {
        // Deterministic two-worker barrier for the first concurrent wave avoids wall-clock sleep races.
        if (wave1Arrivals < 2) {
          wave1Arrivals += 1;
          if (wave1Arrivals >= 2) {
            clearTimeout(barrierGuard);
            releaseWave1();
          } else {
            await wave1Barrier;
          }
        }
        if (ctx.worker.id === "api") {
          await writeFile(path.join(ctx.workspaceCwd, "api.txt"), "api-v1\nline2\n", "utf8");
        } else if (ctx.worker.id === "ui") {
          await writeFile(path.join(ctx.workspaceCwd, "ui.txt"), "ui-v1\n", "utf8");
        } else if (ctx.worker.id === "docs") {
          await writeFile(path.join(ctx.workspaceCwd, "docs.txt"), "docs-v1\n", "utf8");
        } else if (ctx.worker.id === "verify") {
          verifierUpstreams = ctx.upstreamSummaries;
          assert.equal(await readFile(path.join(ctx.workspaceCwd, "api.txt"), "utf8"), "api-v1\nline2\n");
          assert.equal(await readFile(path.join(ctx.workspaceCwd, "ui.txt"), "utf8"), "ui-v1\n");
        }
        finishOrder.push(ctx.worker.id);
        return { status: "done", summary: `${ctx.worker.name} 已完成` };
      } finally {
        inFlight -= 1;
      }
    },
  };

  const orchestrator = createSwarmOrchestrator({ store, executor });
  const { swarm } = await orchestrator.createSwarm(
    {
      title: "并行交付三模块",
      goal: "在隔离 worktree 中并行交付 api/ui/docs 并由 verify 验收",
      parentSessionId: "sess-merge-test",
      cwd: repoDir,
      maxConcurrency: 2,
      isolation: "worktree",
      workers: [
        { id: "api", name: "api", role: "API", task: "写入 api.txt" },
        { id: "ui", name: "ui", role: "UI", task: "写入 ui.txt" },
        { id: "docs", name: "docs", role: "Docs", task: "写入 docs.txt" },
        {
          id: "verify",
          name: "verify",
          role: "Verifier",
          task: "验收 api 与 ui",
          needs: ["api", "ui"],
          isolation: "shared",
        },
      ],
    },
    { waitForCompletion: true },
  );

  assert.equal(swarm.status, "completed");
  assert.equal(swarm.isGitRepo, true);
  assert.ok(peakConcurrency <= 2, `peak concurrency ${peakConcurrency} exceeded cap 2`);
  assert.equal(peakConcurrency, 2, "expected true parallel execution up to concurrency=2");
  assert.ok(finishOrder.indexOf("verify") > finishOrder.indexOf("api"));
  assert.ok(finishOrder.indexOf("verify") > finishOrder.indexOf("ui"));
  assert.equal(verifierUpstreams.length, 2);

  // Write workers AND downstream verifier with worktree dependencies ran in isolated worktrees distinct from main repoDir.
  assert.notEqual(workerCwds.get("api"), repoDir);
  assert.notEqual(workerCwds.get("ui"), repoDir);
  assert.notEqual(workerCwds.get("verify"), repoDir);
  assert.ok(verifierUpstreams.every((u) => typeof u.headSha === "string" && u.headSha.length >= 7));
  assert.equal(existsSync(path.join(repoDir, "api.txt")), false, "main repo untouched before merge");

  // Inspect diff summaries (must never expose host paths).
  const diffs = await orchestrator.getWorktreeDiffSummaries(swarm.id);
  const serializedDiffs = JSON.stringify(diffs);
  assert.equal(serializedDiffs.includes(repoDir), false, "diff summary must never leak host repo path");
  assert.equal(serializedDiffs.includes(workerCwds.get("api")), false, "diff summary must never leak worktree path");

  const apiDiff = diffs.find((d) => d.workerId === "api");
  assert.equal(apiDiff?.hasChanges, true);
  assert.equal(apiDiff?.filesChanged, 1);
  assert.equal(apiDiff?.insertions, 2);
  assert.equal(apiDiff?.files[0]?.path, "api.txt");
  assert.equal(apiDiff?.canMerge, true);

  // Merge all mergeable worktrees -> creates safety checkpoint first, merges, cleans up worktrees.
  const merged = await orchestrator.mergeSwarmWorktrees(swarm.id, { cleanup: true });
  assert.ok(merged.checkpointRef?.startsWith(`${CHECKPOINT_REF_ROOT}/sess-merge-test/`));
  assert.equal(merged.merges.length, 3);
  assert.equal(await readFile(path.join(repoDir, "api.txt"), "utf8"), "api-v1\nline2\n");
  assert.equal(await readFile(path.join(repoDir, "ui.txt"), "utf8"), "ui-v1\n");
  assert.equal(await readFile(path.join(repoDir, "docs.txt"), "utf8"), "docs-v1\n");

  // Worktrees cleaned up cleanly (only main checkout remains).
  const remainingWorktrees = await listWorktrees(repoDir);
  assert.equal(remainingWorktrees.length, 1);

  // Verify checkpoint is real and reversible via lib/git-checkpoint.ts!
  const checkpoints = await listSessionCheckpoints(repoDir, "sess-merge-test");
  assert.ok(checkpoints.checkpoints.some((c) => c.ref === merged.checkpointRef));
  await restoreSessionCheckpoint(repoDir, "sess-merge-test", merged.checkpointRef);
  assert.equal(existsSync(path.join(repoDir, "api.txt")), false, "checkpoint rollback restored pre-merge state");
});

test("enforces Shell Gate with max 1 auto-repair, status/outcome separation, and upstream failure cascade", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });

  const attempts = new Map();
  let continuedUpstreams = [];

  const executor = {
    async runWorker(ctx) {
      const count = (attempts.get(ctx.worker.id) ?? 0) + 1;
      attempts.set(ctx.worker.id, count);

      if (ctx.worker.id === "auto-fix") {
        // Attempt 1 writes broken value; attempt 2 fixes it after seeing repairFeedback.
        const val = ctx.attempt === 1 ? "BROKEN" : "PASS_TOKEN";
        if (ctx.attempt === 2) {
          assert.ok(ctx.repairFeedback && ctx.repairFeedback.length > 0, "repair attempt must receive gate feedback");
        }
        await writeFile(path.join(ctx.workspaceCwd, "result.txt"), `${val}\n`, "utf8");
        return { status: "done", summary: `attempt ${ctx.attempt} 完成` };
      }

      if (ctx.worker.id === "always-bad") {
        // Worker always self-reports done, even though gate keeps failing.
        await writeFile(path.join(ctx.workspaceCwd, "bad.txt"), "WRONG\n", "utf8");
        return { status: "done", summary: "自报已完成" };
      }

      if (ctx.worker.id === "tolerant") {
        continuedUpstreams = ctx.upstreamSummaries;
        return { status: "done", summary: "收到上游失败并继续收尾" };
      }

      return { status: "done", summary: "ok" };
    },
  };

  const orchestrator = createSwarmOrchestrator({ store, executor });
  const { swarm } = await orchestrator.createSwarm(
    {
      goal: "验证门禁自动修复与级联跳过",
      cwd: repoDir,
      maxConcurrency: 3,
      workers: [
        {
          id: "auto-fix",
          name: "auto-fix",
          role: "自愈实现",
          task: "写入 PASS_TOKEN",
          gateCommand: "cat result.txt",
          gateExpect: "PASS_TOKEN",
        },
        {
          id: "always-bad",
          name: "always-bad",
          role: "持续不达标",
          task: "写入 EXPECTED_OK",
          gateCommand: "cat bad.txt",
          gateExpect: "EXPECTED_OK",
        },
        {
          id: "dependent-skip",
          name: "dependent-skip",
          role: "强依赖下游",
          task: "依赖 always-bad",
          needs: ["always-bad"],
          onUpstreamFailure: "skip",
          isolation: "shared",
        },
        {
          id: "grandchild-skip",
          name: "grandchild-skip",
          role: "二级强依赖",
          task: "依赖 dependent-skip",
          needs: ["dependent-skip"],
          onUpstreamFailure: "skip",
          isolation: "shared",
        },
        {
          id: "tolerant",
          name: "tolerant",
          role: "容错下游",
          task: "上游失败仍继续",
          needs: ["always-bad"],
          onUpstreamFailure: "continue",
          isolation: "shared",
        },
      ],
    },
    { waitForCompletion: true },
  );

  assert.equal(swarm.status, "partial");

  // auto-fix succeeded on repair attempt 2 (gateRepairs === 1)
  const autoFix = swarm.workers.find((w) => w.id === "auto-fix");
  assert.equal(attempts.get("auto-fix"), 2);
  assert.equal(autoFix.gateRepairs, 1);
  assert.equal(autoFix.status, "done");
  assert.equal(autoFix.outcome, "passed");
  assert.equal(autoFix.gateResult?.status, "passed");
  assert.equal(autoFix.gateResult?.attempt, 2);

  // always-bad stopped strictly after 1 auto-repair (total 2 attempts),
  // preserving self-reported status="done" while overriding objective outcome="failed"!
  const alwaysBad = swarm.workers.find((w) => w.id === "always-bad");
  assert.equal(attempts.get("always-bad"), 2);
  assert.equal(alwaysBad.gateRepairs, 1);
  assert.equal(alwaysBad.status, "done");
  assert.equal(alwaysBad.outcome, "failed");
  assert.equal(alwaysBad.gateResult?.status, "failed");

  // Cascade skipped dependent-skip AND grandchild-skip
  const depSkip = swarm.workers.find((w) => w.id === "dependent-skip");
  const grandSkip = swarm.workers.find((w) => w.id === "grandchild-skip");
  assert.equal(depSkip.status, "skipped");
  assert.equal(depSkip.outcome, "skipped");
  assert.equal(attempts.get("dependent-skip"), undefined);
  assert.equal(grandSkip.status, "skipped");
  assert.equal(grandSkip.outcome, "skipped");

  // tolerant ran despite upstream outcome=failed (no gateCommand -> unverified)
  const tolerant = swarm.workers.find((w) => w.id === "tolerant");
  assert.equal(tolerant.status, "done");
  assert.equal(tolerant.outcome, "unverified");
  assert.equal(tolerant.verificationState, "unverified");
  assert.equal(continuedUpstreams[0]?.outcome, "failed");

  // Merge refuses failed worker always-bad while allowing passed worker auto-fix.
  const mergeRes = await orchestrator.mergeSwarmWorktrees(swarm.id, { cleanup: true });
  assert.equal(mergeRes.merges.length, 1);
  assert.equal(mergeRes.merges[0].workerId, "auto-fix");
  assert.ok(mergeRes.skipped.some((s) => s.workerId === "always-bad"));

  // Cleanup remaining failed worktree cleanly.
  const cleanupRes = await orchestrator.cleanupSwarmWorktrees(swarm.id, { force: true });
  assert.ok(cleanupRes.cleanedWorkers.includes("always-bad"));
  assert.equal((await listWorktrees(repoDir)).length, 1);
});

test("gracefully degrades non-git workspace to serialized shared mode without crashing", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-swarm-nongit-")));
  const agentDir = path.join(root, "agent");
  const nonGitDir = path.join(root, "plain-dir");
  await mkdir(agentDir, { recursive: true });
  await mkdir(nonGitDir, { recursive: true });
  t.after(async () => rm(root, { recursive: true, force: true }));

  let activeWrites = 0;
  let peakWrites = 0;
  const store = createSwarmBoardStore({ agentDir });
  const executor = {
    async runWorker(ctx) {
      activeWrites += 1;
      peakWrites = Math.max(peakWrites, activeWrites);
      try {
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(ctx.isIsolatedWorktree, false);
        assert.equal(ctx.workspaceCwd, nonGitDir);
        return { status: "done", summary: "非 Git 目录执行成功" };
      } finally {
        activeWrites -= 1;
      }
    },
  };

  const orchestrator = createSwarmOrchestrator({ store, executor });
  const { swarm } = await orchestrator.createSwarm(
    {
      goal: "非 Git 目录优雅降级",
      cwd: nonGitDir,
      maxConcurrency: 4,
      isolation: "worktree",
      workers: [
        { id: "w1", name: "w1", task: "任务 1" },
        { id: "w2", name: "w2", task: "任务 2" },
      ],
    },
    { waitForCompletion: true },
  );

  assert.equal(swarm.status, "completed");
  assert.equal(swarm.isGitRepo, false);
  assert.equal(peakWrites, 1, "degraded write workers in non-git dir must serialize safely");
  assert.equal(swarm.workers.every((w) => w.effectiveIsolation === "shared"), true);
  assert.ok(swarm.messages.some((m) => /降级为共享工作区/.test(m.text)));
});

test("supports mid-flight steerWorker, stopSwarm, and shell gate timeout protection", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-swarm-ctrl-")));
  const agentDir = path.join(root, "agent");
  const workDir = path.join(root, "work");
  await mkdir(agentDir, { recursive: true });
  await mkdir(workDir, { recursive: true });
  t.after(async () => rm(root, { recursive: true, force: true }));

  // Verify runShellGate timeout kills hung command cleanly.
  const timedOutGate = await runShellGate({
    cwd: workDir,
    command: "sleep 10",
    timeoutMs: 600,
  });
  assert.equal(timedOutGate.passed, false);
  assert.equal(timedOutGate.timedOut, true);
  assert.match(timedOutGate.errorSummary ?? "", /超时/);

  // Verify live steer + stop
  const steeredInstructions = [];
  const abortedSessions = [];
  let workerStartedResolve;
  const workerStarted = new Promise((r) => {
    workerStartedResolve = r;
  });

  const store = createSwarmBoardStore({ agentDir });
  const executor = {
    async runWorker(ctx) {
      ctx.onSessionId("sub-session-01");
      workerStartedResolve();
      return await new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ status: "done", summary: "finished" }), 10_000);
        ctx.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve({ status: "aborted", subagentSessionId: "sub-session-01" });
          },
          { once: true },
        );
      });
    },
    async steerWorker({ instruction, subagentSessionId }) {
      steeredInstructions.push({ instruction, subagentSessionId });
      return true;
    },
    async abortWorker({ subagentSessionId }) {
      abortedSessions.push(subagentSessionId);
    },
  };

  const orchestrator = createSwarmOrchestrator({ store, executor });
  const { swarm } = await orchestrator.createSwarm({
    goal: "测试 steer 与 stop",
    cwd: workDir,
    isolation: "shared",
    workers: [
      { id: "runner", name: "runner", task: "长任务" },
      { id: "next", name: "next", task: "下游任务", needs: ["runner"] },
    ],
  });

  await workerStarted;
  const steerRes = await orchestrator.steerWorker(swarm.id, "runner", "请优先输出摘要");
  assert.equal(steerRes.deliveredToRuntime, true);
  assert.equal(steerRes.message.kind, "steer");
  assert.deepEqual(steeredInstructions, [{ instruction: "请优先输出摘要", subagentSessionId: "sub-session-01" }]);

  const stopped = await orchestrator.stopSwarm(swarm.id, "用户手动停止");
  assert.equal(stopped.swarm.status, "aborted");
  assert.ok(stopped.stoppedWorkers.includes("runner"));
  assert.deepEqual(abortedSessions, ["sub-session-01"]);
  assert.equal(stopped.swarm.workers.find((w) => w.id === "next")?.status, "aborted");
});

test("createDefaultAwpSubagentExecutor wakes dormant parent session, falls back to modelRuntime default model, and reports summary via ctx.onUpdate", async () => {
  const fallbackModel = { provider: "deepseek", id: "deepseek-flash" };
  let awake = false;
  const startCalls = [];
  const createdSessionArgs = [];
  const updateEvents = [];
  const assignedSessionIds = [];

  const parentSession = {
    sessionFile: "/tmp/parent-session.jsonl",
    isAlive: () => awake,
    inner: {
      model: null,
      modelRuntime: {
        getModel: () => undefined,
        getAvailableSnapshot: () => [],
        getAvailable: async () => [fallbackModel],
        getModels: () => [],
      },
    },
  };

  const executor = createDefaultAwpSubagentExecutor({
    loadRpcModule: async () => ({
      getRpcSession: () => (awake ? parentSession : undefined),
      startRpcSession: async (sessionId, sessionFile, cwd) => {
        startCalls.push({ sessionId, sessionFile, cwd });
        awake = true;
        return { session: parentSession, realSessionId: sessionId };
      },
      steerSubagent: async () => {},
      abortSubagent: async () => {},
    }),
    loadSessionReader: async () => ({
      resolveSessionPath: async (sid) => (sid === "parent-dormant-1" ? "/tmp/parent-session.jsonl" : null),
    }),
    loadSdk: async () => ({
      getAgentDir: () => "/tmp/agent-dir",
      SettingsManager: {
        create: () => ({
          getDefaultProvider: () => undefined,
          getDefaultModel: () => undefined,
        }),
      },
      SessionManager: {
        create: (cwd, _dir, opts) => ({ cwd, opts }),
      },
      createAgentSessionServices: async ({ modelRuntime }) => ({ modelRuntime }),
      createAgentSessionFromServices: async (opts) => {
        createdSessionArgs.push(opts);
        return {
          session: {
            sessionId: "sub-woken-1",
            subscribe: () => () => {},
            prompt: async () => {},
            getLastAssistantText: () => "子代理已完成真实任务汇总",
            steer: async () => {},
            abort: async () => {},
          },
        };
      },
    }),
  });

  const result = await executor.runWorker({
    swarmId: "sw-wake-1",
    board: {
      version: 1,
      id: "sw-wake-1",
      title: "唤醒测试",
      goal: "验证父会话唤醒与默认模型选择",
      parentSessionId: "parent-dormant-1",
      cwd: "/tmp/ws",
      isGitRepo: false,
      status: "running",
      maxConcurrency: 2,
      defaultIsolation: "shared",
      workers: [],
      messages: [],
      lastSeq: 0,
      createdAt: "2026-11-29T00:00:00.000Z",
      updatedAt: "2026-11-29T00:00:00.000Z",
    },
    worker: {
      id: "impl",
      name: "impl",
      role: "实现者",
      task: "执行任务",
      status: "working",
      outcome: "pending",
      needs: [],
      onUpstreamFailure: "skip",
      isolation: "shared",
      gateRepairs: 0,
    },
    workspaceCwd: "/tmp/ws",
    isIsolatedWorktree: false,
    prompt: "执行任务",
    attempt: 1,
    upstreamSummaries: [],
    steerMessages: [],
    signal: new AbortController().signal,
    onSessionId: (sid) => assignedSessionIds.push(sid),
    onUpdate: (upd) => updateEvents.push(upd),
  });

  assert.deepEqual(startCalls, [
    { sessionId: "parent-dormant-1", sessionFile: "/tmp/parent-session.jsonl", cwd: undefined },
  ]);
  assert.equal(createdSessionArgs[0]?.model, fallbackModel);
  assert.deepEqual(assignedSessionIds, ["sub-woken-1"]);
  assert.deepEqual(updateEvents, [{ summary: "子代理已完成真实任务汇总" }]);
  assert.equal(result.status, "done");
  assert.equal(result.subagentSessionId, "sub-woken-1");
  assert.equal(result.summary, "子代理已完成真实任务汇总");

  // When wake genuinely fails, executor reports a clear failure instead of crashing
  const failingExecutor = createDefaultAwpSubagentExecutor({
    loadRpcModule: async () => ({
      getRpcSession: () => undefined,
      startRpcSession: async () => {
        throw new Error("cannot open parent session");
      },
      steerSubagent: async () => {},
      abortSubagent: async () => {},
    }),
    loadSessionReader: async () => ({
      resolveSessionPath: async () => "/tmp/missing.jsonl",
    }),
  });
  const failRes = await failingExecutor.runWorker({
    swarmId: "sw-wake-2",
    board: {
      version: 1,
      id: "sw-wake-2",
      title: "失败测试",
      goal: "验证唤醒失败报错",
      parentSessionId: "parent-dead",
      cwd: "/tmp/ws",
      isGitRepo: false,
      status: "running",
      maxConcurrency: 2,
      defaultIsolation: "shared",
      workers: [],
      messages: [],
      lastSeq: 0,
      createdAt: "2026-11-29T00:00:00.000Z",
      updatedAt: "2026-11-29T00:00:00.000Z",
    },
    worker: {
      id: "impl",
      name: "impl",
      role: "实现者",
      task: "执行任务",
      status: "working",
      outcome: "pending",
      needs: [],
      onUpstreamFailure: "skip",
      isolation: "shared",
      gateRepairs: 0,
    },
    workspaceCwd: "/tmp/ws",
    isIsolatedWorktree: false,
    prompt: "执行任务",
    attempt: 1,
    upstreamSummaries: [],
    steerMessages: [],
    signal: new AbortController().signal,
    onSessionId: () => {},
    onUpdate: () => {},
  });
  assert.equal(failRes.status, "failed");
  assert.match(failRes.error ?? "", /cannot open parent session/);
});

test("createSwarm expands --chain templates and handles need_decision suspend -> resolveDecision resume end-to-end", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-swarm-decision-test-")));
  const agentDir = path.join(root, "agent");
  const workDir = path.join(root, "work");
  await mkdir(agentDir, { recursive: true });
  await mkdir(workDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  assert.equal(
    parseNeedDecisionMarker("验收结论：未出现 `[need_decision]` 项，所有测试通过。"),
    null,
    "inline backticked mention of [need_decision] must not trigger waiting_decision",
  );
  assert.equal(
    parseNeedDecisionMarker("如果遇到分歧请输出 [need_decision] 请求拍板"),
    null,
    "mid-sentence prose mentioning [need_decision] must not trigger waiting_decision",
  );
  const markerJson = parseNeedDecisionMarker(
    '分析完成，遇到分支分歧：\n[need_decision]\n```json\n{"question":"选择哪套缓存策略？","options":["LRU","Redis"]}\n```',
  );
  assert.deepEqual(markerJson, {
    question: "选择哪套缓存策略？",
    options: ["LRU", "Redis"],
  });

  const store = createSwarmBoardStore({ agentDir });
  let workerPrompts = [];
  let inFlightResolvedAnswer = "";

  let decisionReachedResolve;
  const decisionReached = new Promise((r) => {
    decisionReachedResolve = r;
  });

  const executor = {
    async runWorker(ctx) {
      workerPrompts.push({ id: ctx.worker.id, prompt: ctx.prompt, decisionFeedback: ctx.decisionFeedback });
      if (ctx.worker.id === "scout") {
        // Test [need_decision] output marker suspension & resume
        if (!ctx.decisionFeedback) {
          decisionReachedResolve();
          return {
            status: "done",
            summary: '[need_decision] {"question":"认证方式采用 Session 还是 JWT？","options":["Session","JWT"]}',
          };
        }
        assert.match(ctx.decisionFeedback, /JWT/);
        return { status: "done", summary: "scout 已按 JWT 完成侦察" };
      }

      if (ctx.worker.id === "worker") {
        // Test in-flight onDecisionRequest suspension & resume
        setTimeout(() => {}, 0);
        const answerPromise = ctx.onDecisionRequest({
          question: "Token 有效期设为多久？",
          options: ["2h", "24h"],
        });
        // Resolve after board reflects waiting_decision
        setTimeout(async () => {
          await orchestrator.resolveDecision(ctx.swarmId, "worker", "24h", "user");
        }, 15);
        inFlightResolvedAnswer = await answerPromise;
        return { status: "done", summary: `worker 已按 ${inFlightResolvedAnswer} 完成实现` };
      }

      return { status: "done", summary: "verifier 验收通过" };
    },
  };

  const orchestrator = createSwarmOrchestrator({ store, executor });
  const { swarm } = await orchestrator.createSwarm({
    goal: "实现认证服务",
    cwd: workDir,
    chain: "feature",
    isolation: "shared",
  });

  assert.deepEqual(swarm.workers.map((w) => w.id), ["scout", "worker", "verifier"]);
  assert.equal(swarm.workers[0].rolePreset, "scout");
  assert.deepEqual(swarm.workers[1].needs, ["scout"]);

  await decisionReached;
  // Wait briefly for store transition to waiting_decision
  for (let i = 0; i < 40; i += 1) {
    const cur = store.getBoard(swarm.id)?.workers.find((w) => w.id === "scout");
    if (cur?.status === "waiting_decision") break;
    await new Promise((r) => setTimeout(r, 10));
  }

  const pausedBoard = store.getBoard(swarm.id);
  const pausedScout = pausedBoard?.workers.find((w) => w.id === "scout");
  assert.equal(pausedScout?.status, "waiting_decision");
  assert.equal(pausedScout?.pendingDecision?.question, "认证方式采用 Session 还是 JWT？");
  assert.deepEqual(pausedScout?.pendingDecision?.options, ["Session", "JWT"]);

  const resolved = await orchestrator.resolveDecision(swarm.id, "scout", "JWT", "user");
  assert.match(resolved.message.text, /\[已拍板决策\].*JWT/);

  const finished = await orchestrator.waitForSwarm(swarm.id);
  assert.equal(finished?.status, "completed");
  assert.equal(inFlightResolvedAnswer, "24h");
  assert.equal(finished?.workers.find((w) => w.id === "scout")?.outcome, "unverified");
  assert.equal(finished?.workers.find((w) => w.id === "worker")?.outcome, "unverified");
  assert.equal(finished?.workers.find((w) => w.id === "verifier")?.outcome, "unverified");
  assert.equal(finished?.workers.find((w) => w.id === "scout")?.pendingDecision, undefined);
});

function createMinimalRunWorkerCtx(overrides = {}) {
  const worker = {
    id: "scout",
    name: "scout",
    role: "只读侦察",
    task: "检查目录",
    status: "working",
    outcome: "pending",
    needs: [],
    onUpstreamFailure: "skip",
    isolation: "shared",
    gateRepairs: 0,
    ...(overrides.worker || {}),
  };
  return {
    swarmId: "sw-bug2-1",
    board: {
      version: 1,
      id: "sw-bug2-1",
      title: "BUG-2 回归测试",
      goal: "验证错误识别与模型继承",
      parentSessionId: "parent-live-1",
      cwd: "/tmp/ws",
      isGitRepo: false,
      status: "running",
      maxConcurrency: 2,
      defaultIsolation: "shared",
      workers: [worker],
      messages: [],
      lastSeq: 0,
      createdAt: "2026-11-29T00:00:00.000Z",
      updatedAt: "2026-11-29T00:00:00.000Z",
    },
    worker,
    workspaceCwd: "/tmp/ws",
    isIsolatedWorktree: false,
    prompt: "检查目录",
    attempt: 1,
    upstreamSummaries: [],
    steerMessages: [],
    signal: new AbortController().signal,
    onSessionId: () => {},
    onUpdate: () => {},
    ...overrides,
  };
}

test("BUG-2 regression: assistant stopReason=error or errorMessage marks worker failed even when prompt() resolves", async () => {
  const parentModel = { provider: "openai", id: "gpt-5.4" };
  const parentSession = {
    sessionFile: "/tmp/parent-live.jsonl",
    isAlive: () => true,
    inner: {
      model: parentModel,
      modelRuntime: { getModel: () => undefined, getAvailableSnapshot: () => [], getAvailable: async () => [], getModels: () => [parentModel] },
    },
  };

  // Case A: error signaled through subscribe(message_end)
  let subscriber;
  const updatesA = [];
  const executorA = createDefaultAwpSubagentExecutor({
    loadRpcModule: async () => ({
      getRpcSession: () => parentSession,
      startRpcSession: async () => ({ session: parentSession, realSessionId: "parent-live-1" }),
      steerSubagent: async () => {},
      abortSubagent: async () => {},
    }),
    loadSdk: async () => ({
      getAgentDir: () => "/tmp/agent-dir",
      SettingsManager: { create: () => ({ getDefaultProvider: () => undefined, getDefaultModel: () => undefined }) },
      SessionManager: { create: () => ({}) },
      createAgentSessionServices: async ({ modelRuntime }) => ({ modelRuntime }),
      createAgentSessionFromServices: async () => ({
        session: {
          sessionId: "sub-err-1",
          subscribe: (fn) => { subscriber = fn; return () => {}; },
          prompt: async () => {
            subscriber?.({
              type: "message_end",
              message: {
                role: "assistant",
                stopReason: "error",
                errorMessage: "WebSocket error",
                content: [],
              },
            });
          },
          getLastAssistantText: () => "",
          steer: async () => {},
          abort: async () => {},
        },
      }),
    }),
    resolveSubagentProfileFn: () => undefined,
  });

  const resA = await executorA.runWorker(createMinimalRunWorkerCtx({ onUpdate: (u) => updatesA.push(u) }));
  assert.equal(resA.status, "failed");
  assert.equal(resA.error, "WebSocket error");
  assert.equal(updatesA.length, 0);

  // Case B: error present only on trailing childSession.messages (no subscribe emission)
  const executorB = createDefaultAwpSubagentExecutor({
    loadRpcModule: async () => ({
      getRpcSession: () => parentSession,
      startRpcSession: async () => ({ session: parentSession, realSessionId: "parent-live-1" }),
      steerSubagent: async () => {},
      abortSubagent: async () => {},
    }),
    loadSdk: async () => ({
      getAgentDir: () => "/tmp/agent-dir",
      SettingsManager: { create: () => ({ getDefaultProvider: () => undefined, getDefaultModel: () => undefined }) },
      SessionManager: { create: () => ({}) },
      createAgentSessionServices: async ({ modelRuntime }) => ({ modelRuntime }),
      createAgentSessionFromServices: async () => ({
        session: {
          sessionId: "sub-err-2",
          messages: [
            { role: "user", content: [{ type: "text", text: "go" }] },
            { role: "assistant", stopReason: "error", errorMessage: "WebSocket error", content: [] },
          ],
          prompt: async () => {},
          getLastAssistantText: () => "",
          steer: async () => {},
          abort: async () => {},
        },
      }),
    }),
    resolveSubagentProfileFn: () => undefined,
  });

  const resB = await executorB.runWorker(createMinimalRunWorkerCtx());
  assert.equal(resB.status, "failed");
  assert.equal(resB.error, "WebSocket error");
});

test("BUG-2 regression: empty assistant output fails instead of faking done with 任务执行完成", async () => {
  const parentModel = { provider: "openai", id: "gpt-5.4" };
  const parentSession = {
    sessionFile: "/tmp/parent-live.jsonl",
    isAlive: () => true,
    inner: {
      model: parentModel,
      modelRuntime: { getModel: () => undefined, getAvailableSnapshot: () => [], getAvailable: async () => [], getModels: () => [parentModel] },
    },
  };

  const executor = createDefaultAwpSubagentExecutor({
    loadRpcModule: async () => ({
      getRpcSession: () => parentSession,
      startRpcSession: async () => ({ session: parentSession, realSessionId: "parent-live-1" }),
      steerSubagent: async () => {},
      abortSubagent: async () => {},
    }),
    loadSdk: async () => ({
      getAgentDir: () => "/tmp/agent-dir",
      SettingsManager: { create: () => ({ getDefaultProvider: () => undefined, getDefaultModel: () => undefined }) },
      SessionManager: { create: () => ({}) },
      createAgentSessionServices: async ({ modelRuntime }) => ({ modelRuntime }),
      createAgentSessionFromServices: async () => ({
        session: {
          sessionId: "sub-empty-1",
          subscribe: () => () => {},
          prompt: async () => {},
          getLastAssistantText: () => "   ",
          steer: async () => {},
          abort: async () => {},
        },
      }),
    }),
    resolveSubagentProfileFn: () => undefined,
  });

  const res = await executor.runWorker(createMinimalRunWorkerCtx());
  assert.equal(res.status, "failed");
  assert.notEqual(res.summary, "任务执行完成");
  assert.match(res.error ?? "", /未返回有效文本输出/);
});

test("BUG-2 regression: built-in rolePreset scout inherits parent model even when a global scout profile specifies another model", async () => {
  const parentModel = { provider: "openai", id: "gpt-5.4" };
  const haikuModel = { provider: "anthropic", id: "claude-haiku-3-5" };
  const customModel = { provider: "openai", id: "o3-mini" };
  const createdModels = [];

  const parentSession = {
    sessionFile: "/tmp/parent-live.jsonl",
    isAlive: () => true,
    inner: {
      model: parentModel,
      modelRuntime: {
        getModel: (p, id) => [parentModel, haikuModel, customModel].find((m) => m.provider === p && m.id === id),
        getAvailableSnapshot: () => [parentModel],
        getAvailable: async () => [parentModel],
        getModels: () => [parentModel, haikuModel, customModel],
      },
    },
  };

  const executor = createDefaultAwpSubagentExecutor({
    loadRpcModule: async () => ({
      getRpcSession: () => parentSession,
      startRpcSession: async () => ({ session: parentSession, realSessionId: "parent-live-1" }),
      steerSubagent: async () => {},
      abortSubagent: async () => {},
    }),
    loadSdk: async () => ({
      getAgentDir: () => "/tmp/agent-dir",
      SettingsManager: { create: () => ({ getDefaultProvider: () => undefined, getDefaultModel: () => undefined }) },
      SessionManager: { create: () => ({}) },
      createAgentSessionServices: async ({ modelRuntime }) => ({ modelRuntime }),
      createAgentSessionFromServices: async (opts) => {
        createdModels.push(opts.model);
        return {
          session: {
            sessionId: `sub-model-${createdModels.length}`,
            subscribe: () => () => {},
            prompt: async () => {},
            getLastAssistantText: () => "侦察完成",
            steer: async () => {},
            abort: async () => {},
          },
        };
      },
    }),
    resolveSubagentProfileFn: (_cwd, name) => {
      if (name === "scout") {
        return {
          name: "scout",
          description: "global scout",
          systemPrompt: "scout prompt",
          model: "anthropic/claude-haiku-3-5",
          source: "user",
          filePath: "/tmp/scout.md",
        };
      }
      if (name === "custom-auditor") {
        return {
          name: "custom-auditor",
          description: "custom",
          systemPrompt: "custom prompt",
          model: "openai/o3-mini",
          source: "project",
          filePath: "/tmp/custom-auditor.md",
        };
      }
      return undefined;
    },
  });

  // 1) Built-in rolePreset "scout" must NOT let global scout profile hijack parentModel
  const resScout = await executor.runWorker(
    createMinimalRunWorkerCtx({ worker: { rolePreset: "scout" } }),
  );
  assert.equal(resScout.status, "done");
  assert.equal(createdModels[0], parentModel);

  // 2) Built-in profile name "scout" also must NOT hijack parentModel when worker.model is unset
  const resBuiltinProfile = await executor.runWorker(
    createMinimalRunWorkerCtx({ worker: { profile: "scout", rolePreset: "scout" } }),
  );
  assert.equal(resBuiltinProfile.status, "done");
  assert.equal(createdModels[1], parentModel);

  // 3) Explicit non-builtin custom profile still applies its configured model
  const resCustom = await executor.runWorker(
    createMinimalRunWorkerCtx({ worker: { profile: "custom-auditor" } }),
  );
  assert.equal(resCustom.status, "done");
  assert.equal(createdModels[2], customModel);
});

test("createSwarm autoPlan plans read-only DAG and runs workers to completion", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  await writeFile(
    path.join(repoDir, "package.json"),
    JSON.stringify({ name: "auto-plan-demo", scripts: { typecheck: "echo ok", test: "echo test" } }),
    "utf8",
  );
  runGitSync(repoDir, ["add", "package.json"]);
  runGitSync(repoDir, ["commit", "-m", "add package.json"]);

  const store = createSwarmBoardStore({ agentDir });
  const observedStatuses = [];
  const ranWorkers = [];

  const orchestrator = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker(ctx) {
        ranWorkers.push(ctx.worker.id);
        return { status: "done", summary: `${ctx.worker.name} 完成` };
      },
    },
    plannerLlm: async () =>
      JSON.stringify({
        planSummary: "自动拆解 scout -> worker -> verifier",
        workers: [
          { id: "scout", name: "scout", rolePreset: "scout", task: "只读侦察仓库", needs: [] },
          { id: "impl", name: "impl", rolePreset: "worker", task: "实现目标功能", needs: ["scout"] },
          { id: "verifier", name: "verifier", rolePreset: "verifier", task: "执行门禁验收", needs: ["impl"] },
        ],
      }),
  });

  const { subscribeSwarmBoardEvents } = await jiti.import("./swarm-board-store.ts");
  const unsub = subscribeSwarmBoardEvents("*", (ev) => {
    if (ev.board?.status) observedStatuses.push(ev.board.status);
  });
  t.after(unsub);

  const { swarm, started } = await orchestrator.createSwarm(
    {
      goal: "自动只读侦察拆解并执行",
      cwd: repoDir,
      autoPlan: true,
    },
    { waitForCompletion: true },
  );

  assert.equal(started, true);
  assert.equal(swarm.status, "completed");
  assert.equal(swarm.planMode, "auto");
  assert.match(swarm.planSummary ?? "", /scout -> worker -> verifier/);
  assert.ok(observedStatuses.includes("planning"), "should persist planning status before running");
  assert.deepEqual(ranWorkers, ["scout", "impl", "verifier"]);
});

test("recoverInterruptedBoards marks stale running/planning boards interrupted and resumeSwarm skips done nodes while restoring worktrees", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });

  // Simulate process 1: board with scout done, api-worker done, ui-worker interrupted mid-flight (with worktree), verifier waiting.
  const firstOrch = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker() {
        return { status: "done", summary: "ok" };
      },
    },
  });

  const { swarm: initial } = await firstOrch.createSwarm({
    goal: "模拟服务重启恢复并续跑剩余 DAG 节点",
    cwd: repoDir,
    maxConcurrency: 2,
    isolation: "worktree",
    workers: [
      { id: "scout", name: "scout", role: "侦察", task: "只读侦察", isolation: "shared" },
      { id: "ui-worker", name: "ui-worker", role: "界面", task: "写入 ui-resumed.txt", needs: ["scout"], isolation: "worktree" },
      { id: "verifier", name: "verifier", role: "验收", task: "汇总验收", needs: ["ui-worker"], isolation: "shared" },
    ],
    autoStart: false,
  });

  // Mark scout already done before crash, ui-worker working with an existing worktree on disk, verifier waiting.
  const { addWorktree } = await jiti.import("./worktree.ts");
  const preCrashWt = await addWorktree(repoDir, `swarm/${initial.id}/ui-worker`);
  await writeFile(path.join(preCrashWt.path, "partial-draft.txt"), "before crash\n", "utf8");
  store.setWorkerRuntimePath(initial.id, "ui-worker", preCrashWt.path);

  store.updateBoardStatus(initial.id, "running");
  store.updateWorker(initial.id, "scout", {
    status: "done",
    outcome: "passed",
    summary: "重启前已完成侦察",
    completedAt: new Date().toISOString(),
  });
  store.updateTask(initial.id, "scout", { status: "done", summary: "重启前已完成侦察" });
  store.updateWorker(initial.id, "ui-worker", {
    status: "working",
    effectiveIsolation: "worktree",
    worktreeBranch: preCrashWt.branch,
  });

  // Also create a planning board that was interrupted mid-planning
  const planningInterrupted = store.createBoard({
    id: "swarm-stuck-planning",
    goal: "规划阶段中断恢复测试",
    cwd: repoDir,
    initialStatus: "planning",
    planMode: "auto",
    workers: [],
  });

  // Simulate process 2 after restart: new orchestrator instance calls recoverInterruptedBoards()
  const executedInProcess2 = [];
  let verifierUpstreams = [];
  const secondOrch = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker(ctx) {
        executedInProcess2.push(ctx.worker.id);
        if (ctx.worker.id === "ui-worker") {
          // Verify existing worktree on disk was reused cleanly without throwing Directory already exists
          assert.equal(ctx.workspaceCwd, preCrashWt.path);
          assert.equal(await readFile(path.join(ctx.workspaceCwd, "partial-draft.txt"), "utf8"), "before crash\n");
          await writeFile(path.join(ctx.workspaceCwd, "ui-resumed.txt"), "finished after resume\n", "utf8");
          return { status: "done", summary: "ui-worker 续跑完成" };
        }
        if (ctx.worker.id === "verifier") {
          verifierUpstreams = ctx.upstreamSummaries;
          return { status: "done", summary: "verifier 验收通过" };
        }
        return { status: "done", summary: "unexpected" };
      },
    },
  });

  const recovered = await secondOrch.recoverInterruptedBoards();
  assert.equal(recovered.length, 2);

  const afterRecover = store.getBoard(initial.id);
  assert.equal(afterRecover?.status, "interrupted");
  assert.equal(afterRecover?.workers.find((w) => w.id === "scout")?.status, "done");
  assert.equal(afterRecover?.workers.find((w) => w.id === "scout")?.summary, "重启前已完成侦察");
  assert.equal(afterRecover?.workers.find((w) => w.id === "ui-worker")?.status, "blocked");
  assert.match(afterRecover?.workers.find((w) => w.id === "ui-worker")?.error ?? "", /恢复执行/);
  assert.equal(afterRecover?.workers.find((w) => w.id === "verifier")?.status, "waiting");

  const recoveredPlanning = store.getBoard(planningInterrupted.id);
  assert.equal(recoveredPlanning?.status, "interrupted");

  // Resume interrupted board: scout MUST NOT re-run; only ui-worker & verifier run!
  const resumed = await secondOrch.resumeSwarm(initial.id, { waitForCompletion: true });
  assert.equal(resumed.status, "completed");
  assert.equal(resumed.resumeCount, 1);
  assert.deepEqual(executedInProcess2, ["ui-worker", "verifier"]);
  assert.equal(resumed.workers.find((w) => w.id === "scout")?.summary, "重启前已完成侦察");
  assert.equal(verifierUpstreams[0]?.workerId, "ui-worker");
  assert.equal(verifierUpstreams[0]?.outcome, "unverified");

  // Resuming an already completed board must return 409 conflict
  await assert.rejects(
    () => secondOrch.resumeSwarm(initial.id),
    (err) => err instanceof SwarmOrchestratorError && err.statusCode === 409,
  );
});

test("createDefaultAwpSubagentExecutor injects native Swarm tools with read-only filtering and roleTools allowlist merging", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });
  const board = store.createBoard({
    title: "工具注入测试",
    goal: "验证可写与只读角色注入工具差异",
    parentSessionId: "parent-tools-1",
    cwd: repoDir,
    workers: [
      { id: "impl", name: "impl", rolePreset: "worker", task: "写代码", isolation: "shared" },
      { id: "verifier", name: "verifier", rolePreset: "verifier", task: "只读验收", isolation: "shared" },
    ],
  });

  const parentModel = { provider: "openai", id: "gpt-5.4" };
  const parentSession = {
    sessionFile: "/tmp/parent-tools.jsonl",
    isAlive: () => true,
    inner: {
      model: parentModel,
      modelRuntime: {
        getModel: () => undefined,
        getAvailableSnapshot: () => [parentModel],
        getAvailable: async () => [parentModel],
        getModels: () => [parentModel],
      },
    },
  };

  const sessionCalls = [];
  const executor = createDefaultAwpSubagentExecutor({
    store,
    spawnDynamicWorker: async () => board.workers[0],
    loadRpcModule: async () => ({
      getRpcSession: () => parentSession,
      startRpcSession: async () => ({ session: parentSession, realSessionId: "parent-tools-1" }),
      steerSubagent: async () => {},
      abortSubagent: async () => {},
    }),
    loadSdk: async () => ({
      getAgentDir: () => agentDir,
      SettingsManager: { create: () => ({ getDefaultProvider: () => undefined, getDefaultModel: () => undefined }) },
      SessionManager: { create: () => ({}) },
      createAgentSessionServices: async ({ modelRuntime }) => ({ modelRuntime }),
      createAgentSessionFromServices: async (opts) => {
        sessionCalls.push(opts);
        return {
          session: {
            sessionId: `sub-tools-${sessionCalls.length}`,
            subscribe: () => () => {},
            prompt: async () => {},
            getLastAssistantText: () => "ok",
            steer: async () => {},
            abort: async () => {},
          },
        };
      },
    }),
    resolveSubagentProfileFn: () => undefined,
  });

  // Writable worker gets all 3 native Swarm tools
  await executor.runWorker(
    createMinimalRunWorkerCtx({
      swarmId: board.id,
      board,
      worker: board.workers[0],
      workspaceCwd: repoDir,
    }),
  );
  assert.deepEqual(
    sessionCalls[0].customTools.map((tool) => tool.name),
    ["swarm_read_board", "swarm_post_message", "swarm_spawn_worker"],
  );
  assert.equal(sessionCalls[0].tools, undefined);

  // Read-only verifier has roleTools: gets ONLY swarm_read_board + swarm_post_message merged in, never swarm_spawn_worker
  await executor.runWorker(
    createMinimalRunWorkerCtx({
      swarmId: board.id,
      board,
      worker: board.workers[1],
      workspaceCwd: repoDir,
    }),
  );
  assert.deepEqual(
    sessionCalls[1].customTools.map((tool) => tool.name),
    ["swarm_read_board", "swarm_post_message"],
  );
  assert.equal(sessionCalls[1].tools.includes("swarm_read_board"), true);
  assert.equal(sessionCalls[1].tools.includes("swarm_post_message"), true);
  assert.equal(sessionCalls[1].tools.includes("swarm_spawn_worker"), false);
});

test("spawnDynamicWorker enforces running state, read-only guard, SWARM_MAX_WORKERS, unique slug, cycle/DAG checks, auto worktree, and full convergence", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });

  let releaseParent;
  const parentGate = new Promise((r) => {
    releaseParent = r;
  });
  let parentStartedResolve;
  const parentStarted = new Promise((r) => {
    parentStartedResolve = r;
  });
  const ranOrder = [];

  const orchestrator = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker(ctx) {
        ranOrder.push(ctx.worker.id);
        if (ctx.worker.id === "impl") {
          // Dynamically spawn a worktree child worker while running
          const spawned = await ctx.spawnDynamicWorker(ctx.swarmId, ctx.worker.id, {
            name: "dynamic-helper",
            role: "动态测试助手",
            prompt: "写入 dynamic.txt 并汇报",
            dependsOn: ["impl"],
            isolation: "worktree",
          });
          parentStartedResolve();
          assert.equal(spawned.spawnedByWorkerId, "impl");
          assert.equal(spawned.effectiveIsolation, "worktree");
          assert.equal(spawned.worktreeBranch, `swarm/${ctx.swarmId}/dynamic-helper`);
          await parentGate;
          return { status: "done", summary: "impl 完成" };
        }
        if (ctx.worker.id === "dynamic-helper") {
          assert.notEqual(ctx.workspaceCwd, repoDir);
          await writeFile(path.join(ctx.workspaceCwd, "dynamic.txt"), "spawned-ok\n", "utf8");
          return { status: "done", summary: "dynamic-helper 完成" };
        }
        return { status: "done", summary: `${ctx.worker.id} 完成` };
      },
    },
  });

  const { swarm } = await orchestrator.createSwarm({
    goal: "测试动态派生与收敛",
    cwd: repoDir,
    maxConcurrency: 2,
    workers: [
      { id: "impl", name: "impl", rolePreset: "worker", task: "主实现", isolation: "worktree" },
      { id: "verifier", name: "verifier", rolePreset: "verifier", task: "只读验收", needs: ["impl"], isolation: "shared" },
    ],
  });

  await parentStarted;

  // Read-only verifier cannot spawn dynamic workers
  await assert.rejects(
    () => orchestrator.spawnDynamicWorker(swarm.id, "verifier", { name: "illegal", prompt: "nope" }),
    (err) => err instanceof SwarmOrchestratorError && err.code === "forbidden" && err.statusCode === 403,
  );

  // Duplicate name / slug rejected
  await assert.rejects(
    () => orchestrator.spawnDynamicWorker(swarm.id, "impl", { name: "IMPL", prompt: "dup" }),
    (err) => err instanceof SwarmOrchestratorError && err.code === "conflict",
  );

  // Unknown dependency rejected
  await assert.rejects(
    () => orchestrator.spawnDynamicWorker(swarm.id, "impl", { name: "bad-dep", prompt: "x", dependsOn: ["missing-node"] }),
    (err) => err instanceof SwarmOrchestratorError && err.code === "invalid-dag",
  );

  // Self-dependency cycle rejected
  await assert.rejects(
    () => orchestrator.spawnDynamicWorker(swarm.id, "impl", { name: "self-cycle", prompt: "x", dependsOn: ["self-cycle"] }),
    (err) => err instanceof SwarmOrchestratorError && err.code === "cycle-detected",
  );

  // Enforce SWARM_MAX_WORKERS (fill up to 12, then 13th must reject)
  let count = store.getBoard(swarm.id).workers.length;
  while (count < 12) {
    await orchestrator.spawnDynamicWorker(swarm.id, "impl", {
      name: `extra-${count + 1}`,
      prompt: "额外节点",
      dependsOn: ["impl"],
      isolation: "shared",
    });
    count += 1;
  }
  await assert.rejects(
    () => orchestrator.spawnDynamicWorker(swarm.id, "impl", { name: "overflow-13", prompt: "超限" }),
    (err) => err instanceof SwarmOrchestratorError && err.code === "invalid-dag" && /12/.test(err.message),
  );

  releaseParent();
  const completed = await orchestrator.waitForSwarm(swarm.id);
  assert.equal(completed?.status, "completed");
  assert.equal(completed?.workers.length, 12);
  assert.ok(ranOrder.includes("dynamic-helper"), "dynamically spawned worker must execute before convergence");
  assert.ok(completed?.messages.some((m) => /动态派生了子协作节点 @dynamic-helper/.test(m.text)));

  // Spawning when swarm is no longer running must reject with 409
  await assert.rejects(
    () => orchestrator.spawnDynamicWorker(swarm.id, "impl", { name: "after-finish", prompt: "late" }),
    (err) => err instanceof SwarmOrchestratorError && err.code === "conflict" && err.statusCode === 409,
  );
});

test("Durable Sidecar backend executes worker with deterministic durableSessionId, binds conversationId, supports steer, abort, resume reuse, and reports unavailability", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });

  // 1. Unavailable / disabled Sidecar reports clear Chinese failure
  const disabledOrch = createSwarmOrchestrator({
    store,
    getDurableClient: () => ({
      isEnabled: () => false,
      ensureRunning: async () => ({ enabled: false, running: false, healthy: false }),
    }),
  });
  const { swarm: disabledBoard } = await disabledOrch.createSwarm(
    {
      goal: "Sidecar 禁用降级提示",
      cwd: repoDir,
      executionBackend: "durable",
      workers: [{ id: "impl", name: "impl", task: "执行" }],
    },
    { waitForCompletion: true },
  );
  assert.equal(disabledBoard.status, "failed");
  assert.match(disabledBoard.workers[0].error ?? "", /Durable Sidecar/);
  assert.equal(disabledBoard.workers[0].durableSessionId, `swarm:${disabledBoard.id}:impl`);

  // 2. Full Durable execution + steer + abort
  const submittedCalls = [];
  const abortCalls = [];
  const streamCallbacks = new Map();
  let nextConvId = 100;
  const orch = createSwarmOrchestrator({
    store,
    getDurableClient: () => ({
      isEnabled: () => true,
      ensureRunning: async () => ({ enabled: true, backend: "pi-durable-worker", running: true, healthy: true }),
      getConversationState: async () => null,
      submit: async (input) => {
        submittedCalls.push(input);
        const convId = input.whenBusy === "steer" ? 101 : ++nextConvId;
        return {
          ok: true,
          fallback: false,
          backend: "pi-durable-worker",
          deduplicated: false,
          requestId: input.requestId || "req-1",
          sessionId: input.sessionId,
          conversationId: convId,
          submissionId: 1,
          taskId: 1,
          status: "queued",
          baselineEntryId: 0,
        };
      },
      subscribeConversationStream: async (sessionId, onView) => {
        streamCallbacks.set(sessionId, onView);
        queueMicrotask(() => {
          onView({
            sessionId,
            conversationId: nextConvId,
            active: true,
            live: { run: { taskId: 1, inputs: [], turns: 1 } },
            entries: [],
            latestEntryId: 0,
            runFailure: null,
          });
        });
        return { close: () => {} };
      },
      abort: async (input) => {
        abortCalls.push(input);
        const cb = streamCallbacks.get(input.sessionId);
        cb?.({
          sessionId: input.sessionId,
          conversationId: input.conversationId ?? nextConvId,
          active: false,
          live: {},
          entries: [],
          latestEntryId: 0,
          runFailure: { taskId: 1, inputs: [], reason: "aborted" },
        });
        return { ok: true, aborted: true, workerRunning: true };
      },
    }),
  });

  const { swarm: liveSwarm } = await orch.createSwarm({
    goal: "Durable 实时流、纠偏与中止测试",
    cwd: repoDir,
    executionBackend: "durable",
    workers: [
      { id: "impl", name: "impl", rolePreset: "worker", task: "执行持久任务", isolation: "shared" },
    ],
  });

  const targetSessionId = `swarm:${liveSwarm.id}:impl`;
  // Wait until conversationId is bound & stream is active
  for (let i = 0; i < 40; i += 1) {
    const w = store.getBoard(liveSwarm.id)?.workers[0];
    if (w?.durableConversationId === 101 && streamCallbacks.has(targetSessionId)) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(store.getBoard(liveSwarm.id)?.workers[0]?.durableSessionId, targetSessionId);
  assert.equal(store.getBoard(liveSwarm.id)?.workers[0]?.durableConversationId, 101);

  // Mid-flight steer via client.submit(..., whenBusy: "steer")
  const steerRes = await orch.steerWorker(liveSwarm.id, "impl", "请先补单测");
  assert.equal(steerRes.deliveredToRuntime, true);
  assert.ok(submittedCalls.some((c) => c.sessionId === targetSessionId && c.whenBusy === "steer" && c.prompt === "请先补单测"));

  // Complete the run via SSE view
  streamCallbacks.get(targetSessionId)({
    sessionId: targetSessionId,
    conversationId: 101,
    active: false,
    live: {},
    entries: [
      {
        id: 5,
        conversationId: 101,
        kind: "pi.assistant",
        model: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Durable 节点执行完成" }] }],
      },
    ],
    latestEntryId: 5,
    runFailure: null,
  });

  const finished = await orch.waitForSwarm(liveSwarm.id);
  assert.equal(finished?.status, "completed");
  assert.equal(finished?.workers[0]?.summary, "Durable 节点执行完成");

  // 3. Test abort + resume reusing exact same durableSessionId
  const abortStreamCbs = new Map();
  const resumeSubmits = [];
  const abortableOrch = createSwarmOrchestrator({
    store,
    getDurableClient: () => ({
      isEnabled: () => true,
      ensureRunning: async () => ({ enabled: true, backend: "pi-durable-worker", running: true, healthy: true }),
      getConversationState: async () => null,
      submit: async (input) => {
        resumeSubmits.push(input);
        return {
          ok: true,
          fallback: false,
          backend: "pi-durable-worker",
          deduplicated: false,
          requestId: input.requestId || "req",
          sessionId: input.sessionId,
          conversationId: 202,
          submissionId: 1,
          taskId: 1,
          status: "queued",
          baselineEntryId: 0,
        };
      },
      subscribeConversationStream: async (sessionId, onView) => {
        abortStreamCbs.set(sessionId, onView);
        queueMicrotask(() => {
          onView({
            sessionId,
            conversationId: 202,
            active: true,
            live: { run: { taskId: 1, inputs: [], turns: 1 } },
            entries: [],
            latestEntryId: 0,
            runFailure: null,
          });
          if (resumeSubmits.length >= 2) {
            onView({
              sessionId,
              conversationId: 202,
              active: false,
              live: {},
              entries: [
                {
                  id: 9,
                  conversationId: 202,
                  kind: "pi.assistant",
                  model: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "续跑完成" }] }],
                },
              ],
              latestEntryId: 9,
              runFailure: null,
            });
          }
        });
        return { close: () => {} };
      },
      abort: async (input) => {
        abortCalls.push(input);
        const cb = abortStreamCbs.get(input.sessionId);
        cb?.({
          sessionId: input.sessionId,
          conversationId: 202,
          active: false,
          live: {},
          entries: [],
          latestEntryId: 0,
          runFailure: { taskId: 1, inputs: [], reason: "aborted" },
        });
        return { ok: true, aborted: true, workerRunning: true };
      },
    }),
  });

  const { swarm: abortSwarm } = await abortableOrch.createSwarm({
    goal: "Durable 中止与断点复用测试",
    cwd: repoDir,
    executionBackend: "durable",
    workers: [{ id: "step1", name: "step1", task: "长任务", isolation: "shared" }],
  });
  const stepSessionId = `swarm:${abortSwarm.id}:step1`;
  for (let i = 0; i < 40; i += 1) {
    if (store.getBoard(abortSwarm.id)?.workers[0]?.durableConversationId === 202) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const stopped = await abortableOrch.stopSwarm(abortSwarm.id, "主动中断");
  assert.equal(stopped.swarm.status, "aborted");
  assert.ok(abortCalls.some((a) => a.sessionId === stepSessionId && a.conversationId === 202));

  const resumed = await abortableOrch.resumeSwarm(abortSwarm.id, { waitForCompletion: true });
  assert.equal(resumed.status, "completed");
  assert.equal(resumed.workers[0].durableSessionId, stepSessionId);
  assert.equal(resumeSubmits.length, 2);
  assert.equal(resumeSubmits[1].sessionId, stepSessionId, "resume must reuse the exact same durableSessionId");
});

test("Durable Sidecar backend streams throttled toolSlots/nestedTools progress to ctx.onUpdate and overwrites with final summary", async (t) => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "awp-swarm-durable-tools-"));
  const repoDir = path.join(rootDir, "repo");
  await mkdir(repoDir, { recursive: true });
  t.after(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  const store = createSwarmBoardStore({ baseDir: path.join(rootDir, "store") });
  const observedSummaries = [];
  let streamCb = null;
  const origDateNow = Date.now;
  const baseNow = origDateNow();
  let fakeNow = baseNow;
  Date.now = () => fakeNow;
  t.after(() => {
    Date.now = origDateNow;
  });

  const orch = createSwarmOrchestrator({
    store,
    getDurableClient: () => ({
      isEnabled: () => true,
      ensureRunning: async () => ({ enabled: true, backend: "pi-durable-worker", running: true, healthy: true }),
      getConversationState: async () => null,
      submit: async (input) => ({
        ok: true,
        fallback: false,
        backend: "pi-durable-worker",
        deduplicated: false,
        requestId: input.requestId || "req",
        sessionId: input.sessionId,
        conversationId: 303,
        submissionId: 1,
        taskId: 1,
        status: "queued",
        baselineEntryId: 0,
      }),
      subscribeConversationStream: async (_sessionId, onView) => {
        streamCb = onView;
        return { close: () => {} };
      },
      abort: async () => ({ ok: true, aborted: true, workerRunning: true }),
    }),
  });

  const { swarm } = await orch.createSwarm({
    goal: "验证 Durable 工具步骤进度流",
    cwd: repoDir,
    executionBackend: "durable",
    workers: [{ id: "tooler", name: "tooler", task: "执行多步工具", isolation: "shared" }],
  });

  // Intercept store updates on worker summary
  const origUpdateWorker = store.updateWorker.bind(store);
  store.updateWorker = (swarmId, workerId, patch) => {
    if (patch && typeof patch.summary === "string") {
      observedSummaries.push(patch.summary);
    }
    return origUpdateWorker(swarmId, workerId, patch);
  };

  for (let i = 0; i < 40; i += 1) {
    if (streamCb) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(streamCb, "subscribeConversationStream callback should register");

  // 1. First active tool -> emits immediately
  fakeNow = baseNow + 10_000;
  streamCb({
    sessionId: `swarm:${swarm.id}:tooler`,
    conversationId: 303,
    active: true,
    live: {
      run: { taskId: 1, inputs: [], turns: 1 },
      tools: [{ callId: "c1", name: "read", status: "running" }],
    },
    entries: [],
    latestEntryId: 0,
    runFailure: null,
  });
  assert.equal(observedSummaries.at(-1), "执行工具：read");

  // 2. Same tool name within <1500ms even with 1 completed -> throttled (no emit)
  fakeNow = baseNow + 10_500;
  const countBeforeThrottle = observedSummaries.length;
  streamCb({
    sessionId: `swarm:${swarm.id}:tooler`,
    conversationId: 303,
    active: true,
    live: {
      run: { taskId: 1, inputs: [], turns: 2 },
      tools: [
        { callId: "c1", name: "read", status: "done" },
        { callId: "c2", name: "read", status: "running" },
      ],
    },
    entries: [],
    latestEntryId: 0,
    runFailure: null,
  });
  assert.equal(observedSummaries.length, countBeforeThrottle, "same tool name < 1500ms should be throttled");

  // 3. >=1500ms elapsed with same tool name -> emits updated completed count
  fakeNow = baseNow + 12_100;
  streamCb({
    sessionId: `swarm:${swarm.id}:tooler`,
    conversationId: 303,
    active: true,
    live: {
      run: { taskId: 1, inputs: [], turns: 2 },
      tools: [{ callId: "c2", name: "read", status: "running" }],
    },
    entries: [],
    latestEntryId: 0,
    runFailure: null,
  });
  assert.equal(observedSummaries.at(-1), "执行工具：read（已完成 1 步）");

  // 4. Tool names change (bash + nested sub-tool grep) -> emits immediately even <1500ms
  fakeNow = baseNow + 12_300;
  streamCb({
    sessionId: `swarm:${swarm.id}:tooler`,
    conversationId: 303,
    active: true,
    live: {
      run: { taskId: 1, inputs: [], turns: 3 },
      tools: [
        { callId: "c2", name: "read", status: "done" },
        { callId: "c3", name: "bash", status: "running" },
      ],
      nestedTools: [
        { callId: "n1", name: "grep", status: "running", parentCallId: "c3", parentTaskId: 1, taskId: 2, arguments: {} },
      ],
    },
    entries: [],
    latestEntryId: 0,
    runFailure: null,
  });
  assert.equal(observedSummaries.at(-1), "执行工具：bash, grep（已完成 2 步）");

  // 5. Final assistant output overwrites progress summary cleanly
  fakeNow = baseNow + 12_500;
  streamCb({
    sessionId: `swarm:${swarm.id}:tooler`,
    conversationId: 303,
    active: false,
    live: {},
    entries: [
      {
        id: 10,
        conversationId: 303,
        kind: "pi.assistant",
        model: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Durable 节点最终总结" }] }],
      },
    ],
    latestEntryId: 10,
    runFailure: null,
  });

  const finished = await orch.waitForSwarm(swarm.id);
  assert.equal(finished?.status, "completed");
  assert.equal(finished?.workers[0]?.summary, "Durable 节点最终总结");
  assert.equal(observedSummaries.at(-1), "Durable 节点最终总结");
});

test("T5(1): verifier integrates real upstream worktree artifact in isolated temp worktree, reads delivered content, passes gate, and keeps main repo clean", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });
  let verifierSeenCwd = "";
  let verifierSummaries = [];

  const orchestrator = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker(ctx) {
        if (ctx.worker.id === "impl") {
          await writeFile(path.join(ctx.workspaceCwd, "deliverable.txt"), "REAL_DELIVERABLE_V1\n", "utf8");
          return { status: "done", summary: "已写入 deliverable.txt" };
        }
        if (ctx.worker.id === "verifier") {
          verifierSeenCwd = ctx.workspaceCwd;
          verifierSummaries = ctx.upstreamSummaries;
          const content = await readFile(path.join(ctx.workspaceCwd, "deliverable.txt"), "utf8");
          assert.equal(content.trim(), "REAL_DELIVERABLE_V1");
          return { status: "done", summary: "已在集成工作区实测通过" };
        }
        return { status: "done", summary: "ok" };
      },
    },
  });

  const { swarm } = await orchestrator.createSwarm(
    {
      goal: "实现并基于真实产物隔离验收",
      cwd: repoDir,
      workers: [
        { id: "impl", name: "impl", role: "实现者", task: "交付 deliverable.txt", isolation: "worktree" },
        {
          id: "verifier",
          name: "verifier",
          role: "验收者",
          task: "验证 deliverable.txt",
          needs: ["impl"],
          isolation: "shared",
          gateCommand: "cat deliverable.txt",
          gateExpect: "REAL_DELIVERABLE_V1",
        },
      ],
    },
    { waitForCompletion: true },
  );

  assert.equal(swarm.status, "completed");
  assert.notEqual(verifierSeenCwd, repoDir);
  assert.equal(existsSync(path.join(repoDir, "deliverable.txt")), false, "main repo must not be polluted before merge");

  const impl = swarm.workers.find((w) => w.id === "impl");
  const verifier = swarm.workers.find((w) => w.id === "verifier");
  // No-gate impl is marked unverified, not passed!
  assert.equal(impl.status, "done");
  assert.equal(impl.outcome, "unverified");
  assert.equal(impl.verificationState, "unverified");
  assert.equal(impl.verificationEvidence, "none");
  assert.ok(impl.artifact?.headSha);
  assert.deepEqual(impl.artifact?.changedFiles, ["deliverable.txt"]);

  // upstreamSummaries forwarded headSha & changedFiles
  assert.equal(verifierSummaries[0]?.headSha, impl.artifact.headSha);
  assert.deepEqual(verifierSummaries[0]?.changedFiles, ["deliverable.txt"]);

  // Gate-verified verifier binds exact verifiedArtifactShas
  assert.equal(verifier.outcome, "passed");
  assert.equal(verifier.verificationState, "verified");
  assert.equal(verifier.verificationEvidence, "objective_gate");
  assert.equal(verifier.verifiedArtifactShas?.impl, impl.artifact.headSha);
  assert.equal((await listWorktrees(repoDir)).length, 2); // main + impl (temp integration worktree cleaned up)
});

test("T5(2): missing or deleted deliverable causes verification failure and prevents board from completing", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });

  const orchestrator = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker(ctx) {
        if (ctx.worker.id === "impl-empty") {
          // Intentionally do not write expected target file
          return { status: "done", summary: "自报完成但未交付目标文件" };
        }
        return { status: "done", summary: "检查完毕" };
      },
    },
  });

  const { swarm } = await orchestrator.createSwarm(
    {
      goal: "验证未交付产物时门禁失败",
      cwd: repoDir,
      workers: [
        { id: "impl-empty", name: "impl-empty", role: "实现", task: "交付 required.txt", isolation: "worktree" },
        {
          id: "verifier",
          name: "verifier",
          role: "验收",
          task: "校验 required.txt 存在",
          needs: ["impl-empty"],
          isolation: "shared",
          gateCommand: "test -f required.txt && cat required.txt",
          gateExpect: "OK_CONTENT",
        },
      ],
    },
    { waitForCompletion: true },
  );

  assert.notEqual(swarm.status, "completed");
  assert.equal(swarm.status, "partial");
  const verifier = swarm.workers.find((w) => w.id === "verifier");
  assert.equal(verifier.outcome, "failed");
  assert.equal(verifier.verificationState, "failed");
});

test("T5(3): advancing branch commit invalidates verifiedArtifactShas to stale and blocks stale merge", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });

  const orchestrator = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker(ctx) {
        await writeFile(path.join(ctx.workspaceCwd, "feature.txt"), "v1-verified\n", "utf8");
        return { status: "done", summary: "feature v1" };
      },
    },
  });

  const { swarm } = await orchestrator.createSwarm(
    {
      goal: "验证分支推进后旧验证失效",
      cwd: repoDir,
      workers: [
        {
          id: "impl",
          name: "impl",
          role: "实现",
          task: "实现 feature.txt",
          isolation: "worktree",
          gateCommand: "cat feature.txt",
          gateExpect: "v1-verified",
        },
      ],
    },
    { waitForCompletion: true },
  );

  const impl = swarm.workers[0];
  assert.equal(impl.outcome, "passed");
  assert.equal(impl.verificationState, "verified");
  const oldSha = impl.artifact.headSha;
  assert.equal(impl.verifiedArtifactShas?.impl, oldSha);

  // Advance branch with a new unverified commit
  const rec = store.getStoredRecord(swarm.id);
  const wtPath = rec.runtime.workerWorktreePaths.impl;
  await writeFile(path.join(wtPath, "feature.txt"), "v2-unverified-sneak\n", "utf8");
  runGitSync(wtPath, ["add", "feature.txt"]);
  runGitSync(wtPath, ["commit", "-m", "sneak commit after gate"]);
  const newSha = runGitSync(wtPath, ["rev-parse", "HEAD"]);
  assert.notEqual(newSha, oldSha);

  const synced = await orchestrator.syncVerificationStates(swarm.id);
  const staleWorker = synced.workers[0];
  assert.equal(staleWorker.verificationState, "stale");
  assert.equal(staleWorker.outcome, "unverified");
  assert.equal(staleWorker.artifact.headSha, newSha);

  // Merge must refuse stale verification!
  const mergeRes = await orchestrator.mergeSwarmWorktrees(swarm.id);
  assert.equal(mergeRes.merges.length, 0);
  assert.ok(mergeRes.skipped.some((s) => s.workerId === "impl" && /stale|过期/.test(s.reason)));
  assert.equal(existsSync(path.join(repoDir, "feature.txt")), false);
});

test("T5(4): integrateAndVerifySwarmBranches runs whole-integration gate and propagates merge-conflict errors", async (t) => {
  const { root, repoDir } = await createTempGitRepo(t);
  const wtA = path.join(root, "wt-a");
  const wtB = path.join(root, "wt-b");
  const wtConflict = path.join(root, "wt-conflict");

  runGitSync(repoDir, ["worktree", "add", "-b", "branch-a", wtA, "HEAD"]);
  runGitSync(repoDir, ["worktree", "add", "-b", "branch-b", wtB, "HEAD"]);
  runGitSync(repoDir, ["worktree", "add", "-b", "branch-c", wtConflict, "HEAD"]);

  await writeFile(path.join(wtA, "a.txt"), "FROM_A\n", "utf8");
  runGitSync(wtA, ["add", "a.txt"]);
  runGitSync(wtA, ["commit", "-m", "commit A"]);

  await writeFile(path.join(wtB, "b.txt"), "FROM_B\n", "utf8");
  runGitSync(wtB, ["add", "b.txt"]);
  runGitSync(wtB, ["commit", "-m", "commit B"]);

  await writeFile(path.join(wtConflict, "a.txt"), "CONFLICT_C\n", "utf8");
  runGitSync(wtConflict, ["add", "a.txt"]);
  runGitSync(wtConflict, ["commit", "-m", "commit conflict"]);

  // Clean multi-branch integration + whole gate passes
  const okRes = await integrateAndVerifySwarmBranches({
    repoRoot: repoDir,
    branches: [
      { workerId: "a", name: "a", branch: "branch-a" },
      { workerId: "b", name: "b", branch: "branch-b" },
    ],
    gateCommand: "cat a.txt b.txt",
    gateExpect: "FROM_B",
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.gateResult?.passed, true);
  assert.ok(okRes.integratedShas.a && okRes.integratedShas.b);
  assert.equal(existsSync(path.join(repoDir, "a.txt")), false, "main repo untouched");

  // Conflicting branches propagate merge-conflict error cleanly
  await assert.rejects(
    () =>
      integrateAndVerifySwarmBranches({
        repoRoot: repoDir,
        branches: [
          { workerId: "a", name: "a", branch: "branch-a" },
          { workerId: "c", name: "c", branch: "branch-c" },
        ],
        gateCommand: "cat a.txt",
      }),
    (err) => err instanceof SwarmOrchestratorError && err.code === "merge-conflict" && err.statusCode === 409,
  );
  assert.equal((await listWorktrees(repoDir)).length, 4); // main + 3 created in test (temp cleaned up)
});

test("V2 Swarm integration: shared-isolation in-flight worker registers active writer on main cwd and unregisters on finish, while worktree worker does not", async (t) => {
  clearWorkspaceActivityForTest();
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });

  let writersDuringShared = [];
  let writersDuringWorktree = [];

  const orchestrator = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker(ctx) {
        if (ctx.worker.id === "shared-w") {
          writersDuringShared = listActiveWorkspaceWriters(repoDir);
        } else if (ctx.worker.id === "wt-w") {
          writersDuringWorktree = listActiveWorkspaceWriters(repoDir);
        }
        return { status: "done", summary: "ok" };
      },
    },
  });

  await orchestrator.createSwarm(
    {
      goal: "测试 V2 Swarm 写入者登记",
      cwd: repoDir,
      maxConcurrency: 1,
      workers: [
        { id: "shared-w", name: "shared-w", role: "共享写入", task: "shared", isolation: "shared" },
        { id: "wt-w", name: "wt-w", role: "隔离写入", task: "wt", needs: ["shared-w"], isolation: "worktree" },
      ],
    },
    { waitForCompletion: true },
  );

  assert.equal(writersDuringShared.length, 1);
  assert.equal(writersDuringShared[0].kind, "swarm_worker");
  assert.equal(writersDuringShared[0].workerId, "shared-w");
  assert.equal(writersDuringWorktree.length, 0);
  assert.equal(listActiveWorkspaceWriters(repoDir).length, 0);
});

test("V1 Swarm Durable recovery: offline Sidecar completion recovers settled result on resume without duplicate submission (effectCount === 1)", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });

  let effectCount = 0;
  let submitCalls = 0;
  let simulatedActive = false;
  let simulatedSettled = false;
  let seenRequestId = null;

  const fakeClient = {
    async submit(input) {
      submitCalls += 1;
      seenRequestId = input.requestId;
      // Simulate creating an external side-effect + deliverable once inside Sidecar, while Web crashes mid-flight
      effectCount += 1;
      simulatedActive = true;
      return {
        ok: true,
        fallback: false,
        backend: "pi-durable-worker",
        deduplicated: false,
        requestId: input.requestId,
        sessionId: input.sessionId,
        conversationId: 7,
        submissionId: 11,
        taskId: 21,
        status: "running",
        baselineEntryId: 0,
        worker: {},
      };
    },
    async getSubmissionStatus(requestId) {
      if (requestId === seenRequestId && simulatedSettled) {
        return {
          ok: true,
          found: true,
          requestId,
          sessionId: "swarm:s1:impl",
          conversationId: 7,
          submissionId: 11,
          taskId: 21,
          status: "completed",
          active: false,
          latestEntryId: 2,
          settled: true,
          assistantText: "Sidecar offline completed cleanly",
        };
      }
      return { ok: true, found: false, requestId, settled: false, active: false };
    },
    async getConversationState() {
      return {
        ok: true,
        exists: simulatedActive || simulatedSettled,
        active: simulatedActive,
        conversationId: 7,
        latestEntryId: simulatedSettled ? 2 : 0,
        entries: simulatedSettled ? [{ id: 2, entry: { kind: "assistant", message: { content: "Sidecar offline completed cleanly" } } }] : [],
      };
    },
    async subscribeConversationStream() {
      return null;
    },
    isEnabled() {
      return true;
    },
    async ensureRunning() {
      return { running: true, healthy: true };
    },
    async abort() {
      return { ok: true, aborted: true, workerRunning: false };
    },
  };

  let onFirstRunStartedResolve;
  const firstRunStarted = new Promise((r) => { onFirstRunStartedResolve = r; });

  const innerExec = createDefaultAwpSubagentExecutor({ getDurableClient: () => fakeClient });
  const wrappingExecutor = {
    async runWorker(ctx) {
      if (ctx.worker.id === "impl" && submitCalls === 0) {
        setTimeout(() => onFirstRunStartedResolve(), 20);
      }
      return await innerExec.runWorker(ctx);
    },
  };

  const orchestrator = createSwarmOrchestrator({
    store,
    executor: wrappingExecutor,
  });

  const created = await orchestrator.createSwarm(
    {
      goal: "测试 V1 Web 离线期间 Sidecar 完成后恢复不重复提交",
      cwd: repoDir,
      executionBackend: "durable",
      workers: [
        { id: "impl", name: "impl", role: "实现", task: "do side-effect once", gateCommand: "node -e 'process.exit(0)'" },
      ],
    },
    { autoStart: true },
  );

  const keepAlive = setInterval(() => {}, 50);
  t.after(() => clearInterval(keepAlive));
  await firstRunStarted;
  await new Promise((r) => setTimeout(r, 40));

  // Simulate Web process dying/interrupting before Sidecar finishes
  await orchestrator.stopSwarm(created.swarm.id, "模拟 Web 进程离线");
  clearInterval(keepAlive);
  store.markBoardInterrupted(created.swarm.id, "模拟 Web 重启恢复前中断");

  // Simulate Sidecar completing the task while Web is offline
  simulatedActive = false;
  simulatedSettled = true;

  const resumed = await orchestrator.resumeSwarm(created.swarm.id, { waitForCompletion: true });
  assert.equal(submitCalls, 1, "Sidecar already settled requestId must NOT be re-submitted on resume");
  assert.equal(effectCount, 1, "Simulated external effect count must remain strictly 1");
  const implWorker = resumed.workers.find((w) => w.id === "impl");
  assert.equal(implWorker?.status, "done");
  assert.equal(implWorker?.outcome, "passed");
});

test("V2: shared read-only Swarm worker does NOT block rollback while shared writer DOES block with 409", async (t) => {
  clearWorkspaceActivityForTest();
  const { agentDir, repoDir } = await createTempGitRepo(t);
  const store = createSwarmBoardStore({ agentDir });

  let releaseReviewer;
  const reviewerStarted = new Promise((r) => {
    releaseReviewer = r;
  });
  let unblockReviewer;
  const reviewerWait = new Promise((r) => {
    unblockReviewer = r;
  });

  let releaseWriter;
  const writerStarted = new Promise((r) => {
    releaseWriter = r;
  });
  let unblockWriter;
  const writerWait = new Promise((r) => {
    unblockWriter = r;
  });

  const orchestrator = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker(ctx) {
        if (ctx.worker.id === "ver") {
          releaseReviewer();
          await reviewerWait;
          return { status: "done", summary: "REVIEW_OK" };
        }
        if (ctx.worker.id === "impl") {
          releaseWriter();
          await writerWait;
          return { status: "done", summary: "IMPL_OK" };
        }
        return { status: "done", summary: "OK" };
      },
    },
  });

  // 1) shared read-only reviewer
  const roBoard = await orchestrator.createSwarm(
    {
      goal: "只读共享工作区协作不阻塞回滚",
      cwd: repoDir,
      workers: [{ id: "ver", name: "ver", rolePreset: "verifier", role: "独立对抗验收", isolation: "shared", task: "inspect code" }],
    },
    { autoStart: true },
  );
  await reviewerStarted;
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(
    listActiveWorkspaceWriters(repoDir).length,
    0,
    "shared read-only reviewer must NOT register as active workspace writer",
  );
  const roLock = await acquireWorkspaceRollbackLock({ cwd: repoDir });
  roLock.release();
  unblockReviewer();
  await new Promise((r) => setTimeout(r, 50));

  // 2) shared implementer writer
  const rwBoard = await orchestrator.createSwarm(
    {
      goal: "写入型共享工作区协作必须阻塞回滚",
      cwd: repoDir,
      workers: [{ id: "impl", name: "impl", role: "implementer", isolation: "shared", task: "edit code" }],
    },
    { autoStart: true },
  );
  await writerStarted;
  await new Promise((r) => setTimeout(r, 30));

  const activeWriters = listActiveWorkspaceWriters(repoDir);
  assert.equal(activeWriters.length, 1, "shared implementer MUST register as active workspace writer");
  assert.equal(activeWriters[0].workerId, "impl");
  await assert.rejects(
    () => acquireWorkspaceRollbackLock({ cwd: repoDir }),
    (err) => err instanceof WorkspaceActivityConflictError && err.statusCode === 409,
    "shared active writer must block rollback lock with 409 conflict",
  );

  unblockWriter();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(
    listActiveWorkspaceWriters(repoDir).length,
    0,
    "writer registration must release once shared implementer finishes",
  );
  await orchestrator.stopSwarm(roBoard.swarm.id, "done").catch(() => {});
  await orchestrator.stopSwarm(rwBoard.swarm.id, "done").catch(() => {});
});

test("roleModels assignment, 3-way conflict detail/resolution, symlink defense, and single-worker rerun", async (t) => {
  const { agentDir, repoDir } = await createTempGitRepo(t);
  await writeFile(path.join(repoDir, "shared.txt"), "line1\nshared-base\nline3\n", "utf8");
  runGitSync(repoDir, ["add", "shared.txt"]);
  runGitSync(repoDir, ["commit", "-m", "add shared.txt"]);

  const store = createSwarmBoardStore({ agentDir });
  const observedModels = new Map();
  let runCount = new Map();

  const orchestrator = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker(ctx) {
        observedModels.set(ctx.worker.id, ctx.worker.model);
        const count = (runCount.get(ctx.worker.id) ?? 0) + 1;
        runCount.set(ctx.worker.id, count);

        if (ctx.worker.id === "alpha") {
          await writeFile(path.join(ctx.workspaceCwd, "shared.txt"), "line1\nalpha-change\nline3\n", "utf8");
        } else if (ctx.worker.id === "beta") {
          await writeFile(path.join(ctx.workspaceCwd, "shared.txt"), "line1\nbeta-change\nline3\n", "utf8");
        } else if (ctx.worker.id === "verify") {
          return { status: "done", summary: `verify pass #${count}` };
        }
        return { status: "done", summary: `${ctx.worker.id} run #${count}` };
      },
    },
  });

  const created = await orchestrator.createSwarm(
    {
      goal: "测试角色模型 + 三方冲突 + 局部重跑",
      cwd: repoDir,
      autoPlan: false,
      roleModels: {
        worker: "anthropic/claude-sonnet-4-5",
        verifier: "openai/gpt-4o",
      },
      workers: [
        { id: "alpha", name: "alpha", role: "Worker A", rolePreset: "worker", isolation: "worktree", task: "edit shared A" },
        { id: "beta", name: "beta", role: "Worker B", rolePreset: "worker", isolation: "worktree", task: "edit shared B" },
        { id: "verify", name: "verify", role: "Verifier", rolePreset: "verifier", isolation: "shared", needs: ["alpha"], task: "check alpha" },
      ],
    },
    { waitForCompletion: true },
  );

  assert.equal(created.swarm.status, "completed");
  assert.equal(observedModels.get("alpha"), "anthropic/claude-sonnet-4-5");
  assert.equal(observedModels.get("beta"), "anthropic/claude-sonnet-4-5");
  assert.equal(observedModels.get("verify"), "openai/gpt-4o");

  // 3-way conflict detail
  const detail = await orchestrator.getWorktreeConflictDetail(created.swarm.id, "shared.txt");
  assert.equal(detail.ok, true);
  assert.equal(detail.filePath, "shared.txt");
  assert.match(detail.base.content, /shared-base/);
  assert.match(detail.current.content, /shared-base/);
  assert.equal(detail.workers.length, 2);
  assert.ok(detail.mergedPreview?.includes("alpha-change") && detail.mergedPreview?.includes("beta-change"));
  assert.equal(detail.mergedHasConflictMarkers, true);

  await assert.rejects(
    () => orchestrator.getWorktreeConflictDetail(created.swarm.id, "../escape.txt"),
    (err) => err instanceof SwarmOrchestratorError && err.statusCode === 400,
  );

  // Symlink escape guard on resolveWorktreeConflict
  const outsideFile = path.join(path.dirname(repoDir), "outside-secret.txt");
  await writeFile(outsideFile, "untouched", "utf8");
  const { symlink } = await import("node:fs/promises");
  await symlink(outsideFile, path.join(repoDir, "escape-link.txt"));
  await assert.rejects(
    () =>
      orchestrator.resolveWorktreeConflict(created.swarm.id, {
        filePath: "escape-link.txt",
        strategy: "manual",
        content: "pwnd",
      }),
    (err) => err instanceof SwarmOrchestratorError && err.statusCode === 403,
  );

  // Pick worker & manual resolution
  const picked = await orchestrator.resolveWorktreeConflict(created.swarm.id, {
    filePath: "shared.txt",
    strategy: "pick_worker",
    workerId: "alpha",
  });
  assert.equal(picked.resolution.strategy, "pick_worker");
  assert.equal(picked.resolution.workerName, "alpha");
  assert.match(await readFile(path.join(repoDir, "shared.txt"), "utf8"), /alpha-change/);

  const manualRes = await orchestrator.resolveWorktreeConflict(created.swarm.id, {
    filePath: "shared.txt",
    strategy: "manual",
    content: "line1\nmanual-merged\nline3\n",
  });
  assert.equal(manualRes.resolution.strategy, "manual");
  assert.equal(manualRes.swarm.resolvedConflicts?.["shared.txt"]?.strategy, "manual");
  assert.match(await readFile(path.join(repoDir, "shared.txt"), "utf8"), /manual-merged/);

  // Single-worker rerun without cascade marks downstream verifier stale
  const rerunNoCascade = await orchestrator.rerunWorker(created.swarm.id, "alpha", {
    cascadeDownstream: false,
    model: "google/gemini-2.5-pro",
    instruction: "refine alpha",
    waitForCompletion: true,
  });
  assert.equal(rerunNoCascade.swarm.status, "partial");
  assert.equal(rerunNoCascade.swarm.workers.find((w) => w.id === "verify")?.verificationState, "stale");
  assert.equal(observedModels.get("alpha"), "google/gemini-2.5-pro");
  assert.equal(runCount.get("alpha"), 2);
  assert.equal(runCount.get("verify"), 1);

  // Cascade rerun resets downstream verify too
  const rerunCascade = await orchestrator.rerunWorker(created.swarm.id, "alpha", {
    cascadeDownstream: true,
    instruction: "cascade verify",
    waitForCompletion: true,
  });
  assert.equal(rerunCascade.swarm.status, "completed");
  assert.ok(rerunCascade.resetWorkerIds.includes("verify"));
  assert.equal(runCount.get("alpha"), 3);
  assert.equal(runCount.get("verify"), 2);

  // Reject rerun while a worker is actively working
  store.updateWorker(created.swarm.id, "alpha", { status: "working" }, { forceTransition: true });
  await assert.rejects(
    () => orchestrator.rerunWorker(created.swarm.id, "alpha"),
    (err) => err instanceof SwarmStoreError && err.statusCode === 409,
  ).catch(async () => {
    await assert.rejects(
      () => orchestrator.rerunWorker(created.swarm.id, "alpha"),
      (err) => err?.statusCode === 409,
    );
  });
});

test("v1.19 Step1: budget guardrail skips remaining waiting workers and rollbackCheckpoint restores workspace cleanly", async (t) => {
  const { root: tmpBase, repoDir, boardsDir } = await createTempGitRepo(t);
  await writeFile(path.join(repoDir, "app.txt"), "baseline\n", "utf8");
  runGitSync(repoDir, ["add", "app.txt"]);
  runGitSync(repoDir, ["commit", "-m", "add baseline app.txt"]);

  const store = createSwarmBoardStore({ boardsDir });
  const orchestrator = createSwarmOrchestrator({
    store,
    executor: {
      async runWorker(ctx) {
        if (ctx.worker.id === "w1") {
          await writeFile(path.join(ctx.workspaceCwd, "app.txt"), "from-w1\n", "utf8");
          runGitSync(ctx.workspaceCwd, ["add", "app.txt"]);
          runGitSync(ctx.workspaceCwd, ["commit", "-m", "w1 change"]);
          store.updateWorker(ctx.swarmId, "w1", {
            usage: { input: 600, output: 500, cacheRead: 0, cacheWrite: 0, totalTokens: 1100, cost: 0.05 },
          });
          return { status: "done", summary: "w1 done" };
        }
        return { status: "done", summary: "w2 should be skipped by budget" };
      },
    },
  });

  const created = await orchestrator.createSwarm(
    {
      title: "Budget & Rollback",
      goal: "Verify budget skip and rollback",
      cwd: repoDir,
      isolation: "worktree",
      maxTotalTokens: 1000,
      workers: [
        { id: "w1", name: "w1", role: "Worker", task: "do w1", isolation: "worktree" },
        { id: "w2", name: "w2", role: "Verifier", task: "do w2", needs: ["w1"], isolation: "shared" },
      ],
    },
    { waitForCompletion: true },
  );

  const w2 = created.swarm.workers.find((w) => w.id === "w2");
  assert.equal(w2?.status, "skipped");
  assert.match(w2?.summary ?? "", /预算已达上限/);

  const merged = await orchestrator.mergeSwarmWorktrees(created.swarm.id, { workerId: "w1", cleanup: false });
  assert.ok(merged.checkpointRef);
  assert.equal(await readFile(path.join(repoDir, "app.txt"), "utf8"), "from-w1\n");

  const rolled = await orchestrator.rollbackCheckpoint(created.swarm.id, {
    checkpointRef: merged.checkpointRef,
    requestedBy: "user",
  });
  assert.equal(rolled.restoredRef, merged.checkpointRef);
  assert.ok(rolled.preRollbackCheckpointRef);
  assert.equal(await readFile(path.join(repoDir, "app.txt"), "utf8"), "baseline\n");
  assert.equal(rolled.swarm.lastCheckpointRef, rolled.preRollbackCheckpointRef);
  assert.ok(tmpBase);
});

test("v1.19 Step2: Durable worker collects durable entries usage and syncs swarm_* board mutations from disk", async (t) => {
  const { postDurableSwarmMessage } = await import("./swarm-durable-tools-core.mjs");
  const repo = await createTempGitRepo(t);
  const repoDir = repo.repoDir;
  const tmpBase = path.dirname(repoDir);
  const boardsDir = path.join(tmpBase, "boards");
  const store = createSwarmBoardStore({ boardsDir });

  let streamViewCb = null;
  let capturedSubmitPayload = null;
  const fakeDurableClient = {
    isEnabled: () => true,
    async ensureRunning() {
      return { enabled: true, backend: "pi-durable-worker", running: true, healthy: true, pid: 1234, uptimeSeconds: 1, storage: "sqlite-wal", transport: "unix", activeRuns: 0, resumedCount: 0, fallbackActive: false };
    },
    async getSubmissionStatus() { return { ok: true, found: false, requestId: "", sessionId: null, conversationId: null, submissionId: null, taskId: null, status: null, active: false, latestEntryId: 0, settled: false }; },
    async getConversationState(sid, afterId) {
      if (afterId === 0) {
        return {
          ok: true,
          exists: true,
          sessionId: sid,
          conversationId: 77,
          active: false,
          latestEntryId: 2,
          runFailure: null,
          entries: [
            {
              id: 2,
              conversationId: 77,
              kind: "pi.assistant",
              model: [{
                role: "assistant",
                content: [{ type: "text", text: "Durable finished and spawned helper" }],
                stopReason: "stop",
                usage: { input: 300, output: 120, cacheRead: 40, cacheWrite: 0, totalTokens: 460, cost: { total: 0.025 } },
              }],
            },
          ],
        };
      }
      return { ok: true, exists: false, sessionId: sid, conversationId: null, active: false, live: null, entries: [], latestEntryId: 0, runFailure: null };
    },
    async submit(input) {
      capturedSubmitPayload = input;
      setTimeout(() => {
        postDurableSwarmMessage({
          boardsDir,
          swarmId: input.swarmContext.swarmId,
          workerId: input.swarmContext.workerId,
          workerName: input.swarmContext.workerName,
          body: "Durable tool posted update",
        });
        streamViewCb?.({
          sessionId: input.sessionId,
          conversationId: 77,
          active: true,
          latestEntryId: 1,
          live: { tools: [{ callId: "tc-1", name: "swarm_post_message", status: "done", summary: "ok" }] },
          entries: [],
        });
        setTimeout(() => {
          streamViewCb?.({
            sessionId: input.sessionId,
            conversationId: 77,
            active: false,
            latestEntryId: 2,
            live: {},
            entries: [
              {
                id: 2,
                conversationId: 77,
                kind: "pi.assistant",
                model: [{ role: "assistant", content: [{ type: "text", text: "Durable done!" }], stopReason: "stop" }],
              },
            ],
          });
        }, 25);
      }, 25);
      return { ok: true, fallback: false, backend: "pi-durable-worker", deliveryState: "accepted", fallbackAllowed: false, deduplicated: false, requestId: input.requestId, sessionId: input.sessionId, conversationId: 77, submissionId: 1, taskId: 1, status: "running", baselineEntryId: 0, worker: await this.ensureRunning() };
    },
    async subscribeConversationStream(_sid, onView) {
      streamViewCb = onView;
      return { close() {} };
    },
    async abort() { return { ok: true }; },
  };

  const orchestrator = createSwarmOrchestrator({
    store,
    getDurableClient: () => fakeDurableClient,
  });

  const created = await orchestrator.createSwarm(
    {
      title: "Durable Swarm Tools & Usage",
      goal: "Verify durable swarmContext, board sync, and usage rollup",
      cwd: repoDir,
      executionBackend: "durable",
      isolation: "shared",
      workers: [{ id: "dw1", name: "dw1", role: "Worker", task: "run durable task", executionBackend: "durable", isolation: "shared" }],
    },
    { waitForCompletion: true },
  );

  assert.equal(capturedSubmitPayload?.swarmContext?.swarmId, created.swarm.id);
  assert.equal(capturedSubmitPayload?.swarmContext?.boardsDir, boardsDir);
  const worker = created.swarm.workers.find((w) => w.id === "dw1");
  assert.equal(worker?.status, "done");
  assert.equal(worker?.usage?.totalTokens, 460);
  assert.equal(worker?.usage?.cost, 0.025);
  assert.ok(created.swarm.messages.some((m) => m.text.includes("Durable tool posted update")));
  const usageSummary = await orchestrator.collectSwarmUsageSummary(created.swarm);
  assert.equal(usageSummary.totalTokens, 460);
  assert.equal(usageSummary.totalCost, 0.025);
  assert.ok(tmpBase);
});

test("createDefaultAwpSubagentExecutor dispatches Codex workers, supports steer/abort/need_decision, and orchestrator auto-resumes interrupted boards", async (t) => {
  const dir = realpathSync(await mkdtemp(path.join(tmpdir(), "pi-swarm-codex-autoresume-")));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  const oldAutoResumeEnv = process.env.PI_WEB_SWARM_AUTO_RESUME;
  process.env.PI_CODING_AGENT_DIR = dir;
  delete process.env.PI_WEB_SWARM_AUTO_RESUME;
  t.after(async () => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    if (oldAutoResumeEnv === undefined) delete process.env.PI_WEB_SWARM_AUTO_RESUME;
    else process.env.PI_WEB_SWARM_AUTO_RESUME = oldAutoResumeEnv;
    await rm(dir, { recursive: true, force: true });
  });

  const { createDefaultAwpSubagentExecutor } = await jiti.import("./swarm-worker-executors.ts");
  const listenersBySession = new Map();
  const sentCommands = [];
  let createdCount = 0;

  const executor = createDefaultAwpSubagentExecutor({
    loadPromptDelivery: async () => ({
      runPromptDelivery: async (_sid, _rid, cmd, execFn) => execFn("native-attempt-1"),
    }),
    loadCodexEngine: async () => ({
      createCodexSession: async () => {
        createdCount += 1;
        return { success: true, sessionId: `codex:thread-${createdCount}`, data: null };
      },
      getCodexRuntime: async (sid) => ({
        id: sid,
        isStreaming: false,
        streamingMessage: null,
        onEvent: (cb) => {
          listenersBySession.set(sid, cb);
          return () => listenersBySession.delete(sid);
        },
        send: async (cmd) => {
          sentCommands.push({ sid, cmd });
          if (cmd.type === "prompt" && cmd.streamingBehavior !== "steer") {
            const cb = listenersBySession.get(sid);
            setTimeout(() => {
              cb?.({ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "Codex 分析中..." }] } });
              cb?.({
                type: "message_end",
                message: {
                  role: "assistant",
                  stopReason: "endTurn",
                  content: [{
                    type: "text",
                    text: sid === "codex:thread-1"
                      ? "[need_decision]\n{\"question\": \"选择部署环境?\", \"options\": [\"30140\", \"30141\"]}"
                      : "Codex 执行完成：已核验目标变更",
                  }],
                },
              });
              cb?.({ type: "agent_end" });
            }, 10);
          }
          return { ok: true };
        },
      }),
    }),
  });

  const boardsDir = path.join(dir, "state", "swarm-boards");
  const store = createSwarmBoardStore({ boardsDir });
  const updates = [];
  const fakeBoard = {
    version: 1,
    id: "sw-codex-1",
    title: "Codex Worker Test",
    goal: "Run Codex worker",
    isGitRepo: false,
    baseBranch: null,
    status: "running",
    maxConcurrency: 2,
    defaultIsolation: "shared",
    executionEngine: "codex",
    workers: [],
    tasks: [],
    messages: [],
    lastSeq: 0,
    merges: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  // 1. Codex [need_decision] result & steer
  const ac1 = new AbortController();
  const res1 = await executor.runWorker({
    swarmId: "sw-codex-1",
    board: fakeBoard,
    worker: {
      id: "cx-1",
      name: "cx-1",
      role: "Codex Impl",
      task: "implement",
      status: "working",
      outcome: "pending",
      needs: [],
      onUpstreamFailure: "skip",
      isolation: "shared",
      executionEngine: "codex",
      gateRepairs: 0,
      updatedAt: new Date().toISOString(),
    },
    workspaceCwd: dir,
    isIsolatedWorktree: false,
    prompt: "Check decision path",
    attempt: 1,
    upstreamSummaries: [],
    signal: ac1.signal,
    store,
    onSessionId: () => {},
    onUpdate: (u) => updates.push(u),
  });
  assert.equal(res1.status, "waiting_decision");
  assert.equal(res1.subagentSessionId, "codex:thread-1");
  assert.equal(res1.decision?.question, "选择部署环境?");

  const steered = await executor.steerWorker({
    swarmId: "sw-codex-1",
    worker: { executionEngine: "codex", subagentSessionId: "codex:thread-1" },
    subagentSessionId: "codex:thread-1",
    instruction: "继续使用 30140",
  });
  assert.equal(steered, true);
  assert.ok(sentCommands.some((x) => x.sid === "codex:thread-1" && x.cmd.streamingBehavior === "steer"));

  await executor.abortWorker({
    swarmId: "sw-codex-1",
    worker: { executionEngine: "codex", subagentSessionId: "codex:thread-1" },
    subagentSessionId: "codex:thread-1",
  });
  assert.ok(sentCommands.some((x) => x.sid === "codex:thread-1" && x.cmd.type === "abort"));

  // 2. Normal done flow on Codex worker
  const res2 = await executor.runWorker({
    swarmId: "sw-codex-1",
    board: fakeBoard,
    worker: {
      id: "cx-2",
      name: "cx-2",
      role: "Codex Verifier",
      task: "verify",
      status: "working",
      outcome: "pending",
      needs: [],
      onUpstreamFailure: "skip",
      isolation: "shared",
      executionEngine: "codex",
      gateRepairs: 0,
      updatedAt: new Date().toISOString(),
    },
    workspaceCwd: dir,
    isIsolatedWorktree: false,
    prompt: "Verify",
    attempt: 1,
    upstreamSummaries: [],
    signal: new AbortController().signal,
    store,
    onSessionId: () => {},
    onUpdate: () => {},
  });
  assert.equal(res2.status, "done");
  assert.match(res2.summary || "", /Codex 执行完成/);

  // 3. Orchestrator autoResumeInterruptedBoards: resumes autoResume=true, skips autoResume=false & maxAutoResumes cap
  const bAuto = store.createBoard({
    id: "sw-auto-yes",
    goal: "auto resume board",
    cwd: dir,
    defaultIsolation: "shared",
    autoResume: true,
    maxAutoResumes: 2,
    initialStatus: "running",
    workers: [{ id: "w1", name: "w1", task: "finish work", isolation: "shared", executionEngine: "codex" }],
  });
  assert.equal(bAuto.autoResume, true);

  store.createBoard({
    id: "sw-auto-no",
    goal: "manual resume board",
    cwd: dir,
    defaultIsolation: "shared",
    autoResume: false,
    initialStatus: "running",
    workers: [{ id: "w1", name: "w1", task: "wait manual", isolation: "shared" }],
  });

  const bCapped = store.createBoard({
    id: "sw-auto-cap",
    goal: "capped board",
    cwd: dir,
    defaultIsolation: "shared",
    autoResume: true,
    maxAutoResumes: 1,
    initialStatus: "running",
    workers: [{ id: "w1", name: "w1", task: "cap test", isolation: "shared" }],
  });
  store.markBoardInterrupted(bCapped.id, "模拟崩溃1");
  store.prepareBoardForResume(bCapped.id, { isAutoResume: true });
  assert.equal(store.getBoard(bCapped.id)?.autoResumeCount, 1);

  const orch2 = createSwarmOrchestrator({ store, executor });
  const autoRes = await orch2.autoResumeInterruptedBoards({
    runOptions: { waitForCompletion: true },
  });
  assert.equal(autoRes.recovered.length, 3);
  assert.equal(autoRes.resumed.length, 1);
  assert.equal(autoRes.resumed[0]?.id, "sw-auto-yes");
  assert.equal(autoRes.resumed[0]?.autoResumeCount, 1);
  assert.equal(autoRes.resumed[0]?.status, "completed");
  assert.ok(autoRes.skipped.some((s) => s.swarmId === "sw-auto-no" && s.reason === "disabled_on_board"));
  assert.ok(autoRes.skipped.some((s) => s.swarmId === "sw-auto-cap" && s.reason === "max_auto_resumes_reached"));
  assert.equal(store.getBoard("sw-auto-no")?.status, "interrupted");

  // 4. PI_WEB_SWARM_AUTO_RESUME=0 opt-out
  store.createBoard({
    id: "sw-auto-env",
    goal: "env opt out",
    cwd: dir,
    defaultIsolation: "shared",
    autoResume: true,
    initialStatus: "running",
    workers: [{ id: "w1", name: "w1", task: "env test", isolation: "shared" }],
  });
  process.env.PI_WEB_SWARM_AUTO_RESUME = "0";
  const envRes = await orch2.autoResumeInterruptedBoards();
  assert.equal(envRes.resumed.length, 0);
  assert.ok(envRes.skipped.some((s) => s.swarmId === "sw-auto-env" && s.reason === "disabled_by_env"));
});

test("recoverInterruptedBoards skips board owned by another live process and resumeSwarm rejects 409", async () => {
  const { hostname } = await import("node:os");
  const dir = await mkdtemp(path.join(tmpdir(), "awp-swarm-owner-orch-"));
  let nowMs = 1_700_000_000_000;
  try {
    const store = createSwarmBoardStore({ boardsDir: dir, nowFn: () => nowMs });
    store.createBoard({
      id: "sw-live-other",
      goal: "owned elsewhere",
      cwd: dir,
      defaultIsolation: "shared",
      initialStatus: "running",
      workers: [{ id: "w1", name: "w1", task: "stay alive", isolation: "shared" }],
    });
    store.createBoard({
      id: "sw-legacy-ownerless",
      goal: "no owner metadata",
      cwd: dir,
      defaultIsolation: "shared",
      initialStatus: "running",
      workers: [{ id: "w1", name: "w1", task: "recover me", isolation: "shared" }],
    });
    store.claimBoardOwner("sw-live-other", {
      pid: process.pid,
      instanceId: "other-live-instance",
      hostname: hostname(),
      startedAt: new Date(nowMs).toISOString(),
      heartbeatAt: new Date(nowMs).toISOString(),
    });

    const orch = createSwarmOrchestrator({ store, nowFn: () => nowMs });
    const recovered = await orch.recoverInterruptedBoards();
    assert.deepEqual(recovered.map((b) => b.id), ["sw-legacy-ownerless"]);
    assert.equal(store.getBoard("sw-live-other")?.status, "running");

    await assert.rejects(
      () => orch.resumeSwarm("sw-live-other"),
      (err) => err?.statusCode === 409,
    );
    await assert.rejects(
      () => orch.startSwarmRun("sw-live-other"),
      (err) => err?.statusCode === 409,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
