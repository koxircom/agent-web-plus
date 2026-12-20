import { existsSync } from "node:fs";
import { allowFileRoot } from "../allowed-roots";
import {
  getSwarmHttpErrorInfo,
  getSwarmProcessInstanceId,
  isSwarmBoardOwnerAlive,
  type SwarmBoardStore,
} from "../swarm-board-store.ts";
import { planSwarmDag, type PlannerLlmFn } from "../swarm-planner.ts";
import {
  SWARM_DEFAULT_MAX_AUTO_RESUMES,
  type CreateSwarmWorkerInput,
  type SwarmBoard,
} from "../swarm-types.ts";
import { SwarmOrchestratorError, execGit, inspectGitWorkspace } from "../swarm-git-ops.ts";
import {
  buildDefaultWorkersForGoal,
  type ActiveSwarmExecution,
  type AutoResumeInterruptedBoardsResult,
  type StartSwarmRunOptions,
} from "./swarm-dag.ts";

export interface SwarmRecoveryDeps {
  store: SwarmBoardStore;
  activeRuns: Map<string, ActiveSwarmExecution>;
  nowFn?: () => number;
  instanceId?: string;
  defaultPlannerLlm?: PlannerLlmFn;
  defaultPlannerTimeoutMs?: number;
  startSwarmRun: (swarmId: string, options?: StartSwarmRunOptions) => Promise<SwarmBoard>;
}

export function createSwarmRecoveryOps(deps: SwarmRecoveryDeps) {
  const {
    store,
    activeRuns,
    nowFn = () => Date.now(),
    instanceId = getSwarmProcessInstanceId(),
    defaultPlannerLlm,
    defaultPlannerTimeoutMs,
    startSwarmRun,
  } = deps;

  async function recoverInterruptedBoards(reason = "服务重启导致执行中断"): Promise<SwarmBoard[]> {
    const recovered: SwarmBoard[] = [];
    const summaries = store.listBoards();
    const nowMs = nowFn();
    for (const summary of summaries) {
      if (summary.status !== "running" && summary.status !== "planning") continue;
      if (activeRuns.has(summary.id)) continue;
      const stored = store.getStoredRecord(summary.id);
      const owner = stored?.runtime?.owner;
      if (owner && owner.instanceId !== instanceId && isSwarmBoardOwnerAlive(owner, nowMs)) {
        // Do not hijack or interrupt a board actively owned by another live process (e.g. PID 1 vs staging server).
        continue;
      }
      try {
        const updated = store.markBoardInterrupted(summary.id, reason);
        recovered.push(updated);
      } catch {
        // Isolate corrupted/missing individual board files during startup recovery.
      }
    }
    return recovered;
  }

  async function resumeSwarm(
    swarmId: string,
    runOptions: StartSwarmRunOptions = {},
  ): Promise<SwarmBoard> {
    if (activeRuns.has(swarmId)) {
      throw new SwarmOrchestratorError("conflict", 409, "Swarm 当前正在运行中，无需恢复");
    }

    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    if (
      stored.runtime.owner
      && stored.runtime.owner.instanceId !== instanceId
      && isSwarmBoardOwnerAlive(stored.runtime.owner, nowFn())
    ) {
      throw new SwarmOrchestratorError(
        "conflict",
        409,
        `Swarm 正在由其他活跃进程执行中（PID ${stored.runtime.owner.pid}），无法抢占恢复`,
      );
    }

    const status = stored.board.status;
    if (status === "running" || status === "planning") {
      throw new SwarmOrchestratorError("conflict", 409, "Swarm 当前正在运行或规划中，无法恢复");
    }
    if (status === "completed") {
      throw new SwarmOrchestratorError("conflict", 409, "Swarm 已全部完成，无需恢复执行");
    }
    if (status === "idle") {
      throw new SwarmOrchestratorError("conflict", 409, "Swarm 尚未启动，请使用启动操作");
    }

    const gitInfo = await inspectGitWorkspace(stored.runtime.cwd);

    if (stored.board.workers.length === 0) {
      let plannedWorkers: CreateSwarmWorkerInput[];
      let planSummary = "";
      try {
        const planResult = await planSwarmDag({
          goal: stored.board.goal,
          cwd: stored.runtime.cwd,
          parentSessionId: stored.board.parentSessionId,
          isolation: stored.board.defaultIsolation,
          plannerLlm: runOptions.plannerLlm ?? defaultPlannerLlm,
          timeoutMs: runOptions.plannerTimeoutMs ?? defaultPlannerTimeoutMs,
        });
        plannedWorkers = planResult.workers;
        planSummary = planResult.planSummary;
      } catch {
        plannedWorkers = buildDefaultWorkersForGoal(stored.board.goal, {
          isolation: stored.board.defaultIsolation,
        });
        planSummary = `默认拆解 ${plannedWorkers.length} 个协作节点`;
      }
      store.replaceBoardPlan(swarmId, {
        workers: plannedWorkers,
        planMode: stored.board.planMode ?? "auto",
        planSummary,
        isGitRepo: gitInfo.isGitRepo,
        baseBranch: gitInfo.baseBranch,
      });
    } else if (gitInfo.isGitRepo && gitInfo.repoRoot) {
      await execGit(gitInfo.repoRoot, ["worktree", "prune"], { allowNonZeroExit: true, timeoutMs: 8_000 });
      for (const worker of stored.board.workers) {
        if (worker.status === "done" && worker.outcome === "passed") continue;
        if (worker.isolation !== "worktree") continue;
        const runtimePath = stored.runtime.workerWorktreePaths[worker.id];
        if (runtimePath && !existsSync(runtimePath)) {
          store.clearWorkerRuntimePath(swarmId, worker.id);
        } else if (runtimePath && existsSync(runtimePath)) {
          allowFileRoot(runtimePath);
        }
      }
    }

    try {
      store.prepareBoardForResume(swarmId, {
        ...(runOptions.isAutoResume ? { isAutoResume: true } : {}),
      });
    } catch (error) {
      const storeErr = getSwarmHttpErrorInfo(error);
      if (storeErr && storeErr.name === "SwarmStoreError") {
        throw new SwarmOrchestratorError(
          storeErr.code === "not-found" ? "not-found" : "conflict",
          storeErr.statusCode,
          storeErr.message,
        );
      }
      throw error;
    }

    return await startSwarmRun(swarmId, runOptions);
  }

  async function autoResumeInterruptedBoards(
    autoOpts: { reason?: string; maxAutoResumes?: number; runOptions?: StartSwarmRunOptions } = {},
  ): Promise<AutoResumeInterruptedBoardsResult> {
    const recovered = await recoverInterruptedBoards(autoOpts.reason);
    const resumed: SwarmBoard[] = [];
    const skipped: Array<{ swarmId: string; reason: string }> = [];
    const envRaw = String(process.env.PI_WEB_SWARM_AUTO_RESUME ?? "").trim().toLowerCase();
    if (envRaw === "0" || envRaw === "false" || envRaw === "off") {
      for (const board of recovered) {
        skipped.push({ swarmId: board.id, reason: "disabled_by_env" });
      }
      return { recovered, resumed, skipped };
    }

    for (const board of recovered) {
      if (board.autoResume === false) {
        skipped.push({ swarmId: board.id, reason: "disabled_on_board" });
        continue;
      }
      const limit = board.maxAutoResumes ?? autoOpts.maxAutoResumes ?? SWARM_DEFAULT_MAX_AUTO_RESUMES;
      const used = board.autoResumeCount ?? 0;
      if (used >= limit) {
        try {
          store.appendMessage(board.id, {
            from: "coordinator",
            kind: "system",
            text: `已达到自动断点续跑上限（${used}/${limit} 次），为防止连续崩溃循环，已暂停自动恢复，请人工核查后点击「恢复执行」。`,
          });
        } catch {}
        skipped.push({ swarmId: board.id, reason: "max_auto_resumes_reached" });
        continue;
      }
      try {
        const started = await resumeSwarm(board.id, {
          ...(autoOpts.runOptions ?? {}),
          isAutoResume: true,
        });
        resumed.push(started);
      } catch (err) {
        skipped.push({
          swarmId: board.id,
          reason: err instanceof Error ? err.message : "resume_failed",
        });
      }
    }

    return { recovered, resumed, skipped };
  }

  async function waitForSwarm(swarmId: string): Promise<SwarmBoard | null> {
    const active = activeRuns.get(swarmId);
    if (active) {
      return await active.promise;
    }
    return store.getBoard(swarmId);
  }

  function isSwarmActive(swarmId: string): boolean {
    return activeRuns.has(swarmId);
  }

  return {
    recoverInterruptedBoards,
    autoResumeInterruptedBoards,
    resumeSwarm,
    waitForSwarm,
    isSwarmActive,
  };
}
