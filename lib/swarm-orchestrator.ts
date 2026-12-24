import {
  SWARM_OWNER_HEARTBEAT_INTERVAL_MS,
  createSwarmBoardOwnerLease,
  getSwarmBoardStore,
  getSwarmProcessInstanceId,
  normalizeWorkerSlug,
} from "./swarm-board-store.ts";
import { planSwarmDag } from "./swarm-planner.ts";
import { notifySwarmEvent } from "./feishu-webhook-notifier.ts";
import { buildChainWorkersForGoal } from "./swarm-presets.ts";
import { listSwarmChainTemplates } from "./swarm-presets-server.ts";
import {
  SWARM_DEFAULT_CONCURRENCY,
  clampSwarmConcurrency,
  isTerminalWorkerStatus,
  type CreateSwarmRequest,
  type CreateSwarmWorkerInput,
  type SwarmAggregatedUsage,
  type SwarmBoard,
  type SwarmBoardStatus,
  type SwarmIsolationMode,
  type SwarmPlanMode,
  type SwarmWorker,
} from "./swarm-types.ts";
import { collectSwarmUsageSummaryImpl } from "./swarm-usage.ts";
import {
  SwarmOrchestratorError,
  createSwarmWorktreeGitOps,
  isUpstreamDependencySatisfied,
  execGit,
  inspectGitWorkspace,
  integrateAndVerifySwarmBranches,
  matchesGateExpect,
  runShellGate,
  type CleanupSwarmOptions,
  type CleanupSwarmResult,
  type GitWorkspaceInfo,
  type IntegrateSwarmBranchesInput,
  type IntegrateSwarmBranchesResult,
  type MergeSwarmOptions,
  type MergeSwarmResult,
  type SwarmOrchestratorErrorCode,
} from "./swarm-git-ops.ts";
import {
  buildWorkerPrompt,
  createDefaultAwpSubagentExecutor,
  isSwarmWorkerReadOnly,
  parseNeedDecisionMarker,
  type DefaultAwpSubagentExecutorDeps,
  type SwarmWorkerExecutor,
  type SwarmWorkerRunContext,
  type SwarmWorkerRunResult,
} from "./swarm-worker-executors.ts";
import {
  applyBudgetGuardrail,
  buildDefaultWorkersForGoal,
  propagateUpstreamFailureCascade,
  validateSwarmDag,
  type ActiveSwarmExecution,
  type AutoResumeInterruptedBoardsResult,
  type StartSwarmRunOptions,
  type SwarmDagValidationResult,
  type SwarmOrchestrator,
  type SwarmOrchestratorOptions,
} from "./swarm/swarm-dag.ts";
import { createSingleWorkerRunner } from "./swarm/swarm-worker-runner.ts";
import { createSwarmRecoveryOps } from "./swarm/swarm-recovery.ts";
import { createSwarmDynamicControlOps } from "./swarm/swarm-dynamic-control.ts";

export {
  SwarmOrchestratorError,
  execGit,
  inspectGitWorkspace,
  matchesGateExpect,
  runShellGate,
  integrateAndVerifySwarmBranches,
  parseNeedDecisionMarker,
  isSwarmWorkerReadOnly,
  buildWorkerPrompt,
  createDefaultAwpSubagentExecutor,
  validateSwarmDag,
  buildDefaultWorkersForGoal,
  type SwarmDagValidationResult,
  type SwarmOrchestratorOptions,
  type StartSwarmRunOptions,
  type AutoResumeInterruptedBoardsResult,
  type SwarmOrchestrator,
  type SwarmOrchestratorErrorCode,
  type GitWorkspaceInfo,
  type MergeSwarmOptions,
  type IntegrateSwarmBranchesInput,
  type IntegrateSwarmBranchesResult,
  type MergeSwarmResult,
  type CleanupSwarmOptions,
  type CleanupSwarmResult,
  type SwarmWorkerRunContext,
  type SwarmWorkerRunResult,
  type SwarmWorkerExecutor,
  type DefaultAwpSubagentExecutorDeps,
};

const ORCHESTRATOR_SINGLETON_SYMBOL = Symbol.for("pi-web:swarm-orchestrator-v1");

export function createSwarmOrchestrator(options: SwarmOrchestratorOptions = {}): SwarmOrchestrator {
  const store = options.store ?? getSwarmBoardStore();
  const nowFn = options.nowFn ?? (() => Date.now());
  const feishuNotificationsDisabled = options.disableFeishuNotifications ?? Boolean(options.store || options.executor);
  const activeRuns = new Map<string, ActiveSwarmExecution>();

  async function collectSwarmUsageSummary(board: SwarmBoard): Promise<SwarmAggregatedUsage> {
    return collectSwarmUsageSummaryImpl(board, options.getDurableClient);
  }

  async function startSwarmRun(
    swarmId: string,
    runOptions: StartSwarmRunOptions = {},
  ): Promise<SwarmBoard> {
    const existingActive = activeRuns.get(swarmId);
    if (existingActive) {
      if (runOptions.waitForCompletion) {
        return await existingActive.promise;
      }
      return store.getBoard(swarmId)!;
    }

    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }

    validateSwarmDag(stored.board.workers);

    const ownerLease = createSwarmBoardOwnerLease(nowFn());
    const claim = store.claimBoardOwner(swarmId, ownerLease);
    if (!claim.claimed) {
      throw new SwarmOrchestratorError(
        "conflict",
        409,
        `Swarm 正在由其他活跃进程执行中（PID ${claim.existingOwner?.pid ?? "unknown"}），已阻止重复启动`,
      );
    }

    const ownerHeartbeat = setInterval(() => {
      try {
        store.touchBoardOwner(swarmId, ownerLease.instanceId);
      } catch {
        // Best-effort heartbeat; pipeline completion clears owner cleanly.
      }
    }, SWARM_OWNER_HEARTBEAT_INTERVAL_MS);
    ownerHeartbeat.unref?.();

    const releaseOwner = () => {
      clearInterval(ownerHeartbeat);
      try {
        store.clearBoardOwner(swarmId, ownerLease.instanceId);
      } catch {
        // Ignore cleanup failures if board was deleted.
      }
    };

    const executor = runOptions.executor ?? defaultExecutor;
    let gitInfo: Awaited<ReturnType<typeof inspectGitWorkspace>>;
    let initialBoard: SwarmBoard;
    try {
      gitInfo = await inspectGitWorkspace(stored.runtime.cwd);
      initialBoard = store.updateBoardStatus(swarmId, "running", {
        isGitRepo: gitInfo.isGitRepo,
        baseBranch: gitInfo.baseBranch,
      });
    } catch (err) {
      releaseOwner();
      throw err;
    }

    const abortController = new AbortController();
    let wakeResolve: (() => void) | null = null;
    let wakePending = false;
    const wakeScheduler = () => {
      if (wakeResolve) {
        const resolve = wakeResolve;
        wakeResolve = null;
        wakePending = false;
        resolve();
      } else {
        wakePending = true;
      }
    };
    const execution: ActiveSwarmExecution = {
      swarmId,
      abortController,
      workerAborts: new Map(),
      pendingDecisions: new Map(),
      executor,
      stopRequested: false,
      pendingSpawns: 0,
      wake: wakeScheduler,
      promise: Promise.resolve(initialBoard),
    };

    const runPipeline = async (): Promise<SwarmBoard> => {
      let degradedWriteLock: Promise<void> = Promise.resolve();
      const withDegradedWriteLock = async <T>(fn: () => Promise<T>): Promise<T> => {
        const previous = degradedWriteLock;
        let release!: () => void;
        degradedWriteLock = new Promise<void>((r) => {
          release = r;
        });
        await previous.catch(() => {});
        try {
          return await fn();
        } finally {
          release();
        }
      };

      const requestedWorktree = stored.board.workers.some((w) => w.isolation === "worktree");
      if (!gitInfo.isGitRepo && requestedWorktree) {
        store.appendMessage(swarmId, {
          from: "coordinator",
          kind: "system",
          text: "当前工作区非可用 Git 仓库，写任务已自动降级为共享工作区串行模式，未创建 Git Worktree。",
        });
      }

      const inFlight = new Map<string, Promise<void>>();
      const runSingleWorker = createSingleWorkerRunner({
        swarmId,
        storedBoard: stored,
        gitInfo,
        execution,
        store,
        nowFn,
        feishuNotificationsDisabled,
        withDegradedWriteLock,
        spawnDynamicWorker: dynamicOps.spawnDynamicWorker,
      });

      try {
        while (true) {
          const board = store.getBoard(swarmId);
          if (!board) break;

          if (execution.stopRequested) {
            for (const w of board.workers) {
              if (w.status === "waiting") {
                store.updateWorker(swarmId, w.id, {
                  status: "aborted",
                  outcome: "skipped",
                  summary: execution.stopReason ? `已中止：${execution.stopReason}` : "协作已中止，未启动",
                  completedAt: new Date(nowFn()).toISOString(),
                });
                store.updateTask(swarmId, w.id, { status: "aborted", summary: "协作已中止" });
              }
            }
          } else {
            propagateUpstreamFailureCascade(store, swarmId, nowFn);
            await applyBudgetGuardrail(store, swarmId, collectSwarmUsageSummary, nowFn);
            if (execution.stopRequested) continue;

            const latest = store.getBoard(swarmId);
            if (latest) {
              const byId = new Map(latest.workers.map((w) => [w.id, w]));
              for (const w of latest.workers) {
                if (inFlight.size >= latest.maxConcurrency) break;
                if (w.status !== "waiting" || inFlight.has(w.id)) continue;
                const deps = w.needs.map((depId) => byId.get(depId)).filter((d): d is SwarmWorker => Boolean(d));
                const allTerminal = deps.every((d) => isTerminalWorkerStatus(d.status));
                if (!allTerminal) continue;
                const failedDeps = deps.filter((d) => !isUpstreamDependencySatisfied(d));
                if (failedDeps.length > 0 && w.onUpstreamFailure === "skip") continue;

                const p = runSingleWorker(w.id).finally(() => {
                  inFlight.delete(w.id);
                });
                inFlight.set(w.id, p);
              }
            }
          }

          if (wakePending) {
            wakePending = false;
            continue;
          }
          if (inFlight.size === 0 && execution.pendingSpawns === 0) break;
          const wakePromise = new Promise<void>((resolve) => {
            wakeResolve = resolve;
          });
          await Promise.race([...inFlight.values(), wakePromise]);
        }
      } finally {
        activeRuns.delete(swarmId);
        releaseOwner();
      }

      const finalSnapshot = store.getBoard(swarmId);
      if (!finalSnapshot) {
        throw new SwarmOrchestratorError("not-found", 404, `Swarm 看板已不存在：${swarmId}`);
      }

      const succeededCount = finalSnapshot.workers.filter((w) => isUpstreamDependencySatisfied(w)).length;
      const verifiedCount = finalSnapshot.workers.filter((w) => w.outcome === "passed" && w.verificationState !== "stale").length;
      const unverifiedCount = finalSnapshot.workers.filter((w) => w.status === "done" && w.outcome === "unverified").length;
      const totalCount = finalSnapshot.workers.length;
      let finalStatus: SwarmBoardStatus;
      if (execution.stopRequested) {
        finalStatus = "aborted";
      } else if (succeededCount === totalCount) {
        finalStatus = "completed";
      } else if (succeededCount > 0) {
        finalStatus = "partial";
      } else {
        finalStatus = "failed";
      }

      const completedAt = new Date(nowFn()).toISOString();
      const updated = store.updateBoardStatus(swarmId, finalStatus, { completedAt });
      const statusDetail = unverifiedCount > 0
        ? `客观验证通过 ${verifiedCount}/${totalCount}，未配置门禁 ${unverifiedCount}/${totalCount}`
        : `通过 ${verifiedCount}/${totalCount} 个 Worker`;
      store.appendMessage(swarmId, {
        from: "coordinator",
        kind: "system",
        text: `协作执行结束（状态：${finalStatus}，${statusDetail}）。`,
      });
      if (!feishuNotificationsDisabled && (finalStatus === "completed" || finalStatus === "partial" || finalStatus === "failed")) {
        notifySwarmEvent({
          swarmId,
          event: finalStatus === "completed" ? "completed" : "failed",
          status: finalStatus,
          sessionId: updated.parentSessionId,
          succeededCount,
          totalCount,
        });
      }
      return store.getBoard(swarmId) ?? updated;
    };

    execution.promise = runPipeline();
    activeRuns.set(swarmId, execution);

    if (runOptions.waitForCompletion) {
      return await execution.promise;
    }
    return store.getBoard(swarmId) ?? initialBoard;
  }

  const recoveryOps = createSwarmRecoveryOps({
    store,
    activeRuns,
    nowFn,
    instanceId: getSwarmProcessInstanceId(),
    defaultPlannerLlm: options.plannerLlm,
    defaultPlannerTimeoutMs: options.plannerTimeoutMs,
    startSwarmRun,
  });

  const dynamicOps = createSwarmDynamicControlOps({
    store,
    activeRuns,
    nowFn,
    startSwarmRun,
  });

  const defaultExecutor = options.executor ?? createDefaultAwpSubagentExecutor({
    getDurableClient: options.getDurableClient,
    store,
    spawnDynamicWorker: (swarmId, parentWorkerId, input) =>
      dynamicOps.spawnDynamicWorker(swarmId, parentWorkerId, input),
  });

  async function createSwarm(
    input: CreateSwarmRequest,
    runOptions: StartSwarmRunOptions = {},
  ): Promise<{ swarm: SwarmBoard; started: boolean }> {
    const goal = typeof input.goal === "string" ? input.goal.trim() : "";
    if (!goal) {
      throw new SwarmOrchestratorError("invalid-input", 400, "协作目标描述不能为空");
    }

    const defaultIsolation: SwarmIsolationMode = input.isolation === "shared" ? "shared" : "worktree";
    const maxConcurrency = clampSwarmConcurrency(input.maxConcurrency, SWARM_DEFAULT_CONCURRENCY);
    const hasExplicitWorkers = Array.isArray(input.workers) && input.workers.length > 0;
    const hasExplicitChain = Boolean(input.chain?.trim());
    const shouldAutoPlan =
      input.autoPlan === true || (!hasExplicitWorkers && !hasExplicitChain && input.autoPlan !== false);

    if (shouldAutoPlan) {
      const gitInfo = await inspectGitWorkspace(input.cwd);
      const planningBoard = store.createBoard({
        title: input.title,
        goal,
        parentSessionId: input.parentSessionId,
        cwd: input.cwd,
        isGitRepo: gitInfo.isGitRepo,
        baseBranch: gitInfo.baseBranch,
        maxConcurrency,
        defaultIsolation,
        ...(input.executionEngine ? { executionEngine: input.executionEngine } : {}),
        ...(input.codexConnectionId ? { codexConnectionId: input.codexConnectionId } : {}),
        ...(typeof input.autoResume === "boolean" ? { autoResume: input.autoResume } : {}),
        ...(typeof input.maxAutoResumes === "number" ? { maxAutoResumes: input.maxAutoResumes } : {}),
        ...(input.executionBackend ? { executionBackend: input.executionBackend } : {}),
        ...(input.roleModels ? { roleModels: input.roleModels } : {}),
        ...(typeof input.maxTotalCostUsd === "number" ? { maxTotalCostUsd: input.maxTotalCostUsd } : {}),
        ...(typeof input.maxTotalTokens === "number" ? { maxTotalTokens: input.maxTotalTokens } : {}),
        workers: [],
        initialStatus: "planning",
        planMode: "auto",
      });

      let plannedWorkers: CreateSwarmWorkerInput[];
      let planSummary = "";
      let usedLlm = false;
      let fallbackReason: string | undefined;

      try {
        const planResult = await planSwarmDag({
          goal,
          cwd: input.cwd,
          parentSessionId: input.parentSessionId,
          isolation: defaultIsolation,
          ...(input.roleModels ? { roleModels: input.roleModels } : {}),
          plannerLlm: runOptions.plannerLlm ?? options.plannerLlm,
          timeoutMs: runOptions.plannerTimeoutMs ?? options.plannerTimeoutMs,
        });
        plannedWorkers = planResult.workers;
        planSummary = planResult.planSummary;
        usedLlm = planResult.usedLlm;
        fallbackReason = planResult.fallbackReason;
      } catch {
        plannedWorkers = buildDefaultWorkersForGoal(goal, { isolation: defaultIsolation });
        planSummary = `默认拆解 ${plannedWorkers.length} 个协作节点`;
        fallbackReason = "自动规划异常，已回退默认协作模板";
      }

      const currentBeforeReplace = store.getBoard(planningBoard.id);
      if (!currentBeforeReplace || currentBeforeReplace.status === "aborted") {
        return { swarm: currentBeforeReplace ?? planningBoard, started: false };
      }

      const planNote = usedLlm
        ? `已完成只读侦察与智能 DAG 拆解：${planSummary}`
        : `${planSummary}${fallbackReason ? `（${fallbackReason}）` : ""}`;

      const plannedBoard = store.replaceBoardPlan(planningBoard.id, {
        workers: plannedWorkers,
        planMode: "auto",
        planSummary,
        ...(input.roleModels ? { roleModels: input.roleModels } : {}),
        status: input.autoStart === false ? "idle" : "running",
        isGitRepo: gitInfo.isGitRepo,
        baseBranch: gitInfo.baseBranch,
        messageText: planNote,
        messageKind: "brief",
      });

      if (input.autoStart === false) {
        return { swarm: plannedBoard, started: false };
      }

      const startedBoard = await startSwarmRun(plannedBoard.id, runOptions);
      return { swarm: startedBoard, started: true };
    }

    let workerSpecs: CreateSwarmWorkerInput[];
    let planMode: SwarmPlanMode = "manual";
    if (hasExplicitWorkers) {
      workerSpecs = input.workers!;
      planMode = "manual";
    } else if (hasExplicitChain) {
      const chains = await listSwarmChainTemplates(input.cwd);
      const matchedChain = chains.find(
        (c) => c.id.toLowerCase() === input.chain!.trim().toLowerCase()
          || c.name.toLowerCase() === input.chain!.trim().toLowerCase(),
      );
      if (!matchedChain) {
        throw new SwarmOrchestratorError("invalid-input", 400, `未找到指定的流水线模板：${input.chain}`);
      }
      workerSpecs = buildChainWorkersForGoal(matchedChain, goal, { isolation: defaultIsolation });
      planMode = "chain";
    } else {
      workerSpecs = buildDefaultWorkersForGoal(goal, { isolation: defaultIsolation });
      planMode = "manual";
    }

    const previewWorkers = workerSpecs.map((spec, idx) => {
      const name = typeof spec.name === "string" && spec.name.trim() ? spec.name.trim() : `worker-${idx + 1}`;
      const id = normalizeWorkerSlug(spec.id?.trim() || name, idx);
      return {
        id,
        name,
        needs: Array.isArray(spec.needs) ? spec.needs.map((n) => String(n).trim()).filter(Boolean) : [],
      };
    });
    validateSwarmDag(previewWorkers);

    const gitInfo = await inspectGitWorkspace(input.cwd);
    const board = store.createBoard({
      title: input.title,
      goal,
      parentSessionId: input.parentSessionId,
      cwd: input.cwd,
      isGitRepo: gitInfo.isGitRepo,
      baseBranch: gitInfo.baseBranch,
      maxConcurrency,
      defaultIsolation,
      ...(input.executionEngine ? { executionEngine: input.executionEngine } : {}),
      ...(input.codexConnectionId ? { codexConnectionId: input.codexConnectionId } : {}),
      ...(typeof input.autoResume === "boolean" ? { autoResume: input.autoResume } : {}),
      ...(typeof input.maxAutoResumes === "number" ? { maxAutoResumes: input.maxAutoResumes } : {}),
      ...(input.executionBackend ? { executionBackend: input.executionBackend } : {}),
      ...(typeof input.maxTotalCostUsd === "number" && Number.isFinite(input.maxTotalCostUsd) && input.maxTotalCostUsd > 0 ? { maxTotalCostUsd: input.maxTotalCostUsd } : {}),
      ...(typeof input.maxTotalTokens === "number" && Number.isFinite(input.maxTotalTokens) && input.maxTotalTokens > 0 ? { maxTotalTokens: Math.floor(input.maxTotalTokens) } : {}),
      ...(input.roleModels ? { roleModels: input.roleModels } : {}),
      workers: workerSpecs,
      initialStatus: input.autoStart === false ? "idle" : "running",
      planMode,
    });

    if (input.autoStart === false) {
      return { swarm: board, started: false };
    }

    const startedBoard = await startSwarmRun(board.id, runOptions);
    return { swarm: startedBoard, started: true };
  }

  const {
    getWorktreeDiffSummaries,
    getWorktreePatchDiff,
    getWorktreeConflictDetail,
    resolveWorktreeConflict,
    mergeSwarmWorktrees,
    rollbackCheckpoint,
    cleanupSwarmWorktrees,
  } = createSwarmWorktreeGitOps({
    store,
    nowFn,
    syncVerificationStates: dynamicOps.syncVerificationStates,
    isSwarmActive: recoveryOps.isSwarmActive,
  });

  return {
    store,
    createSwarm,
    startSwarmRun,
    ...recoveryOps,
    ...dynamicOps,
    getWorktreeDiffSummaries,
    getWorktreePatchDiff,
    getWorktreeConflictDetail,
    resolveWorktreeConflict,
    collectSwarmUsageSummary,
    mergeSwarmWorktrees,
    rollbackCheckpoint,
    cleanupSwarmWorktrees,
  };
}

export function getSwarmOrchestrator(): SwarmOrchestrator {
  const store = globalThis as Record<symbol, SwarmOrchestrator | undefined>;
  let instance = store[ORCHESTRATOR_SINGLETON_SYMBOL];
  if (!instance) {
    instance = createSwarmOrchestrator();
    store[ORCHESTRATOR_SINGLETON_SYMBOL] = instance;
  }
  return instance;
}
