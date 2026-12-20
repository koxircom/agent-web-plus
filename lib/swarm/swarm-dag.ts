import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { DurableWorkerClient } from "../durable-worker-client.ts";
import { allowFileRoot } from "../allowed-roots";
import { normalizeWorkerSlug, type SwarmBoardStore } from "../swarm-board-store.ts";
import type { SpawnDynamicWorkerInput } from "../swarm-worker-tools.ts";
import type { PlannerLlmFn } from "../swarm-planner.ts";
import { buildChainWorkersForGoal, getBuiltinChainTemplate } from "../swarm-presets.ts";
import {
  SWARM_MAX_WORKERS,
  isTerminalWorkerStatus,
  type CreateSwarmRequest,
  type CreateSwarmWorkerInput,
  type SwarmAggregatedUsage,
  type SwarmBoard,
  type SwarmConflictResolutionStrategy,
  type SwarmIsolationMode,
  type SwarmMessage,
  type SwarmResolvedConflictRecord,
  type SwarmWorker,
  type SwarmWorktreeConflictDetail,
  type SwarmWorktreeDiffSummary,
  type SwarmWorktreePatchResponse,
} from "../swarm-types.ts";
import { addWorktree, listWorktrees } from "../worktree";
import {
  SwarmOrchestratorError,
  isUpstreamDependencySatisfied,
  execGit,
  type CleanupSwarmOptions,
  type CleanupSwarmResult,
  type IntegrateSwarmBranchesResult,
  type MergeSwarmOptions,
  type MergeSwarmResult,
} from "../swarm-git-ops.ts";
import type { SwarmWorkerExecutor } from "../swarm-worker-executors.ts";

export interface SwarmDagValidationResult {
  order: string[];
  normalizedNeeds: Map<string, string[]>;
}

export interface SwarmOrchestratorOptions {
  store?: SwarmBoardStore;
  executor?: SwarmWorkerExecutor;
  getDurableClient?: () => DurableWorkerClient;
  plannerLlm?: PlannerLlmFn;
  plannerTimeoutMs?: number;
  nowFn?: () => number;
  disableFeishuNotifications?: boolean;
}

export interface StartSwarmRunOptions {
  executor?: SwarmWorkerExecutor;
  plannerLlm?: PlannerLlmFn;
  plannerTimeoutMs?: number;
  waitForCompletion?: boolean;
  isAutoResume?: boolean;
}

export interface AutoResumeInterruptedBoardsResult {
  recovered: SwarmBoard[];
  resumed: SwarmBoard[];
  skipped: Array<{ swarmId: string; reason: string }>;
}

export interface PendingDecisionWaiter {
  resolve: (answer: string) => void;
  reject: (err: Error) => void;
}

export interface ActiveSwarmExecution {
  swarmId: string;
  abortController: AbortController;
  workerAborts: Map<string, AbortController>;
  pendingDecisions: Map<string, PendingDecisionWaiter>;
  executor: SwarmWorkerExecutor;
  stopRequested: boolean;
  stopReason?: string;
  pendingSpawns: number;
  wake: () => void;
  promise: Promise<SwarmBoard>;
}

export interface SwarmOrchestrator {
  readonly store: SwarmBoardStore;
  createSwarm(input: CreateSwarmRequest, options?: StartSwarmRunOptions): Promise<{ swarm: SwarmBoard; started: boolean }>;
  startSwarmRun(swarmId: string, options?: StartSwarmRunOptions): Promise<SwarmBoard>;
  recoverInterruptedBoards(reason?: string): Promise<SwarmBoard[]>;
  autoResumeInterruptedBoards(options?: { reason?: string; maxAutoResumes?: number; runOptions?: StartSwarmRunOptions }): Promise<AutoResumeInterruptedBoardsResult>;
  resumeSwarm(swarmId: string, options?: StartSwarmRunOptions): Promise<SwarmBoard>;
  waitForSwarm(swarmId: string): Promise<SwarmBoard | null>;
  isSwarmActive(swarmId: string): boolean;
  postMessage(
    swarmId: string,
    input: { from?: string; text: string; kind?: SwarmMessage["kind"]; workerId?: string },
  ): { swarm: SwarmBoard; message: SwarmMessage };
  steerWorker(
    swarmId: string,
    workerIdOrName: string,
    instruction: string,
    from?: string,
  ): Promise<{ swarm: SwarmBoard; worker: SwarmWorker; message: SwarmMessage; deliveredToRuntime: boolean }>;
  resolveDecision(
    swarmId: string,
    workerIdOrName: string,
    answer: string,
    resolvedBy?: string,
  ): Promise<{ swarm: SwarmBoard; worker: SwarmWorker; message: SwarmMessage }>;
  stopSwarm(swarmId: string, reason?: string): Promise<{ swarm: SwarmBoard; stoppedWorkers: string[] }>;
  spawnDynamicWorker(
    swarmId: string,
    parentWorkerId: string,
    input: SpawnDynamicWorkerInput,
  ): Promise<SwarmWorker>;
  getWorktreeDiffSummaries(swarmId: string): Promise<SwarmWorktreeDiffSummary[]>;
  getWorktreePatchDiff(swarmId: string, workerIdOrName: string, filePath?: string): Promise<SwarmWorktreePatchResponse>;
  getWorktreeConflictDetail(swarmId: string, filePath: string): Promise<SwarmWorktreeConflictDetail>;
  resolveWorktreeConflict(
    swarmId: string,
    input: {
      filePath: string;
      strategy: SwarmConflictResolutionStrategy;
      workerId?: string;
      content?: string;
      resolvedBy?: string;
    },
  ): Promise<{ swarm: SwarmBoard; resolution: SwarmResolvedConflictRecord }>;
  rerunWorker(
    swarmId: string,
    workerIdOrName: string,
    options?: StartSwarmRunOptions & {
      instruction?: string;
      model?: string;
      cascadeDownstream?: boolean;
      requestedBy?: string;
    },
  ): Promise<{ swarm: SwarmBoard; worker: SwarmWorker; resetWorkerIds: string[]; staleWorkerIds: string[] }>;
  collectSwarmUsageSummary(board: SwarmBoard): Promise<SwarmAggregatedUsage>;
  syncVerificationStates(swarmId: string): Promise<SwarmBoard>;
  integrateAndVerifyBranches(
    swarmId: string,
    options?: { workerIds?: string[]; gateCommand?: string; gateExpect?: string; gateTimeoutMs?: number },
  ): Promise<IntegrateSwarmBranchesResult>;
  mergeSwarmWorktrees(swarmId: string, options?: MergeSwarmOptions): Promise<MergeSwarmResult>;
  rollbackCheckpoint(
    swarmId: string,
    options?: { checkpointRef?: string; requestedBy?: string },
  ): Promise<{
    restoredRef: string;
    preRollbackCheckpointRef?: string;
    restoredFilesCount: number;
    swarm: SwarmBoard;
  }>;
  cleanupSwarmWorktrees(swarmId: string, options?: CleanupSwarmOptions): Promise<CleanupSwarmResult>;
}

export function validateSwarmDag(
  workers: ReadonlyArray<Pick<SwarmWorker, "id" | "name" | "needs">>,
): SwarmDagValidationResult {
  if (!Array.isArray(workers) || workers.length === 0) {
    throw new SwarmOrchestratorError("invalid-dag", 400, "Swarm 至少需要 1 个 Worker");
  }
  if (workers.length > SWARM_MAX_WORKERS) {
    throw new SwarmOrchestratorError("invalid-dag", 400, `单个 Swarm 最多允许 ${SWARM_MAX_WORKERS} 个 Worker`);
  }

  const byId = new Map<string, Pick<SwarmWorker, "id" | "name" | "needs">>();
  const aliasToId = new Map<string, string>();
  for (const worker of workers) {
    if (byId.has(worker.id)) {
      throw new SwarmOrchestratorError("invalid-dag", 400, `存在重复的 Worker ID：${worker.id}`);
    }
    byId.set(worker.id, worker);
    aliasToId.set(worker.id.toLowerCase(), worker.id);
    aliasToId.set(worker.name.toLowerCase(), worker.id);
  }

  const normalizedNeeds = new Map<string, string[]>();
  for (const worker of workers) {
    const resolvedList: string[] = [];
    const seen = new Set<string>();
    for (const rawNeed of worker.needs ?? []) {
      const targetId = aliasToId.get(rawNeed.trim().toLowerCase());
      if (!targetId) {
        throw new SwarmOrchestratorError(
          "invalid-dag",
          400,
          `Worker(${worker.name}) 声明了不存在的前置依赖：${rawNeed}`,
        );
      }
      if (targetId === worker.id) {
        throw new SwarmOrchestratorError(
          "cycle-detected",
          400,
          `检测到循环依赖（Cycle）：${worker.name} -> ${worker.name}`,
        );
      }
      if (!seen.has(targetId)) {
        seen.add(targetId);
        resolvedList.push(targetId);
      }
    }
    normalizedNeeds.set(worker.id, resolvedList);
  }

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const order: string[] = [];

  const visit = (id: string) => {
    const current = state.get(id) ?? 0;
    if (current === 2) return;
    if (current === 1) {
      const startIdx = stack.indexOf(id);
      const cycleIds = [...stack.slice(Math.max(0, startIdx)), id];
      const cycleNames = cycleIds.map((cid) => byId.get(cid)?.name ?? cid);
      throw new SwarmOrchestratorError(
        "cycle-detected",
        400,
        `检测到循环依赖（Cycle）：${cycleNames.join(" -> ")}`,
      );
    }
    state.set(id, 1);
    stack.push(id);
    for (const depId of normalizedNeeds.get(id) ?? []) {
      visit(depId);
    }
    stack.pop();
    state.set(id, 2);
    order.push(id);
  };

  for (const worker of workers) {
    visit(worker.id);
  }

  return { order, normalizedNeeds };
}

export function buildDefaultWorkersForGoal(
  goal: string,
  options: {
    isolation?: SwarmIsolationMode;
    chain?: string;
    gateCommand?: string;
    gateExpect?: string;
    workerNames?: string[];
  } = {},
): CreateSwarmWorkerInput[] {
  const isolation: SwarmIsolationMode = options.isolation === "shared" ? "shared" : "worktree";
  const cleanNames = (options.workerNames ?? []).map((n) => n.trim()).filter(Boolean);

  if (options.chain?.trim() && cleanNames.length === 0) {
    const builtinChain = getBuiltinChainTemplate(options.chain);
    if (builtinChain) {
      return buildChainWorkersForGoal(builtinChain, goal, {
        isolation,
        gateCommand: options.gateCommand,
        gateExpect: options.gateExpect,
      });
    }
  }

  if (cleanNames.length > 0) {
    return cleanNames.slice(0, SWARM_MAX_WORKERS).map((name, idx) => ({
      id: normalizeWorkerSlug(name, idx),
      name,
      role: name,
      task: `${goal}
（负责模块：${name}）`,
      isolation,
      ...(options.gateCommand ? { gateCommand: options.gateCommand } : {}),
      ...(options.gateExpect ? { gateExpect: options.gateExpect } : {}),
    }));
  }

  return [
    {
      id: "implementer",
      name: "implementer",
      role: "主实现者",
      task: goal,
      isolation,
      ...(options.gateCommand ? { gateCommand: options.gateCommand } : {}),
      ...(options.gateExpect ? { gateExpect: options.gateExpect } : {}),
    },
    {
      id: "verifier",
      name: "verifier",
      role: "验收核查者",
      task: `核查 implementer 对目标「${goal}」的改动与门禁结果，输出验收摘要。`,
      needs: ["implementer"],
      onUpstreamFailure: "skip",
      isolation: "shared",
    },
  ];
}

export async function ensureWorkerWorktree(
  repoRoot: string,
  swarmId: string,
  worker: SwarmWorker,
  storedRuntimePath?: string,
): Promise<{ path: string; branch: string }> {
  const branchName = worker.worktreeBranch || `swarm/${swarmId}/${worker.id}`;
  const existingWorktrees = await listWorktrees(repoRoot).catch(() => []);

  const isValidWorktreeDir = async (candidatePath: string): Promise<boolean> => {
    if (!existsSync(candidatePath)) return false;
    const check = await execGit(candidatePath, ["rev-parse", "--is-inside-work-tree"], {
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    });
    return check.exitCode === 0 && check.stdout.trim() === "true";
  };

  const matchedByBranch = existingWorktrees.find((wt) => !wt.isMain && wt.branch === branchName);
  if (matchedByBranch && await isValidWorktreeDir(matchedByBranch.path)) {
    allowFileRoot(matchedByBranch.path);
    return { path: matchedByBranch.path, branch: branchName };
  }

  if (storedRuntimePath && await isValidWorktreeDir(storedRuntimePath)) {
    allowFileRoot(storedRuntimePath);
    return { path: storedRuntimePath, branch: branchName };
  }

  await execGit(repoRoot, ["worktree", "prune"], { allowNonZeroExit: true, timeoutMs: 8_000 });
  const dirName = branchName.replace(/[\/\\:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "");
  const deterministicBaseDir = `${path.resolve(repoRoot)}-worktrees`;
  const deterministicPath = path.join(deterministicBaseDir, dirName);
  if (existsSync(deterministicPath)) {
    const stillValid = await isValidWorktreeDir(deterministicPath);
    if (stillValid) {
      allowFileRoot(deterministicPath);
      return { path: deterministicPath, branch: branchName };
    }
    await rm(deterministicPath, { recursive: true, force: true });
  }

  return await addWorktree(repoRoot, branchName);
}

export function propagateUpstreamFailureCascade(
  store: SwarmBoardStore,
  swarmId: string,
  nowFn: () => number,
): void {
  let cascaded = true;
  while (cascaded) {
    cascaded = false;
    const fresh = store.getBoard(swarmId);
    if (!fresh) break;
    const byId = new Map(fresh.workers.map((w) => [w.id, w]));

    for (const w of fresh.workers) {
      if (w.status !== "waiting") continue;
      const deps = w.needs.map((depId) => byId.get(depId)).filter((d): d is SwarmWorker => Boolean(d));
      const allTerminal = deps.every((d) => isTerminalWorkerStatus(d.status));
      if (!allTerminal) continue;

      const failedDeps = deps.filter((d) => !isUpstreamDependencySatisfied(d));
      if (failedDeps.length > 0 && w.onUpstreamFailure === "skip") {
        const failedNames = failedDeps.map((d) => d.name).join("、");
        const reason = `上游依赖（${failedNames}）未通过，已按策略级联跳过`;
        store.updateWorker(swarmId, w.id, {
          status: "skipped",
          outcome: "skipped",
          summary: reason,
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, w.id, { status: "skipped", summary: reason });
        store.appendMessage(swarmId, {
          from: "coordinator",
          kind: "system",
          workerId: w.id,
          text: `@${w.name} ${reason}`,
        });
        cascaded = true;
      }
    }
  }
}

export async function applyBudgetGuardrail(
  store: SwarmBoardStore,
  swarmId: string,
  collectSwarmUsageSummary: (board: SwarmBoard) => Promise<SwarmAggregatedUsage>,
  nowFn: () => number,
): Promise<void> {
  const budgetBoard = store.getBoard(swarmId);
  if (
    !budgetBoard
    || (typeof budgetBoard.maxTotalCostUsd !== "number" && typeof budgetBoard.maxTotalTokens !== "number")
    || !budgetBoard.workers.some((w) => w.status === "waiting")
  ) {
    return;
  }
  const usageNow = await collectSwarmUsageSummary(budgetBoard);
  const tokenHit =
    typeof budgetBoard.maxTotalTokens === "number"
    && budgetBoard.maxTotalTokens > 0
    && usageNow.totalTokens >= budgetBoard.maxTotalTokens;
  const costHit =
    typeof budgetBoard.maxTotalCostUsd === "number"
    && budgetBoard.maxTotalCostUsd > 0
    && usageNow.totalCost !== null
    && usageNow.totalCost >= budgetBoard.maxTotalCostUsd;
  if (!tokenHit && !costHit) return;

  const limitParts: string[] = [];
  if (tokenHit) limitParts.push(`tokens ${usageNow.totalTokens} >= ${budgetBoard.maxTotalTokens}`);
  if (costHit) limitParts.push(`cost ${(usageNow.totalCost ?? 0).toFixed(4)} >= ${budgetBoard.maxTotalCostUsd!.toFixed(4)}`);
  const budgetReason = `预算已达上限（${limitParts.join("，")}），已熔断跳过剩余待执行节点`;
  let skippedAny = false;
  for (const w of budgetBoard.workers) {
    if (w.status !== "waiting") continue;
    skippedAny = true;
    store.updateWorker(swarmId, w.id, {
      status: "skipped",
      outcome: "skipped",
      summary: budgetReason,
      completedAt: new Date(nowFn()).toISOString(),
    });
    store.updateTask(swarmId, w.id, { status: "skipped", summary: budgetReason });
  }
  if (skippedAny) {
    store.appendMessage(swarmId, {
      from: "coordinator",
      kind: "system",
      text: budgetReason,
    });
  }
}
