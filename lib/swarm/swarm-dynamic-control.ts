import { existsSync } from "node:fs";
import { resolveSubagentProfile } from "../subagents.ts";
import {
  getSwarmHttpErrorInfo,
  normalizeWorkerSlug,
  type SwarmBoardStore,
} from "../swarm-board-store.ts";
import type { SpawnDynamicWorkerInput } from "../swarm-worker-tools.ts";
import { getBuiltinRolePreset } from "../swarm-presets.ts";
import {
  SWARM_MAX_WORKERS,
  type SwarmBoard,
  type SwarmIsolationMode,
  type SwarmMessage,
  type SwarmWorker,
} from "../swarm-types.ts";
import {
  SwarmOrchestratorError,
  captureWorkerWorktreeArtifact,
  execGit,
  inspectGitWorkspace,
  integrateAndVerifySwarmBranches,
  type IntegrateSwarmBranchesResult,
} from "../swarm-git-ops.ts";
import { isSwarmWorkerReadOnly } from "../swarm-worker-executors.ts";
import {
  ensureWorkerWorktree,
  validateSwarmDag,
  type ActiveSwarmExecution,
  type StartSwarmRunOptions,
} from "./swarm-dag.ts";

export interface SwarmDynamicControlDeps {
  store: SwarmBoardStore;
  activeRuns: Map<string, ActiveSwarmExecution>;
  nowFn: () => number;
  startSwarmRun: (swarmId: string, options?: StartSwarmRunOptions) => Promise<SwarmBoard>;
}

export function createSwarmDynamicControlOps(deps: SwarmDynamicControlDeps) {
  const { store, activeRuns, nowFn, startSwarmRun } = deps;

  function postMessage(
    swarmId: string,
    input: { from?: string; text: string; kind?: SwarmMessage["kind"]; workerId?: string },
  ): { swarm: SwarmBoard; message: SwarmMessage } {
    try {
      const result = store.appendMessage(swarmId, {
        from: input.from || "user",
        text: input.text,
        kind: input.kind ?? "update",
        workerId: input.workerId,
      });
      return { swarm: result.board, message: result.message };
    } catch (error) {
      const storeErr = getSwarmHttpErrorInfo(error);
      if (storeErr && storeErr.name === "SwarmStoreError") {
        throw new SwarmOrchestratorError(
          storeErr.code === "not-found" ? "not-found" : "invalid-input",
          storeErr.statusCode,
          storeErr.message,
        );
      }
      throw error;
    }
  }

  async function steerWorker(
    swarmId: string,
    workerIdOrName: string,
    instruction: string,
    from = "user",
  ): Promise<{ swarm: SwarmBoard; worker: SwarmWorker; message: SwarmMessage; deliveredToRuntime: boolean }> {
    const cleanInstruction = typeof instruction === "string" ? instruction.trim() : "";
    if (!cleanInstruction) {
      throw new SwarmOrchestratorError("invalid-input", 400, "纠偏指令不能为空");
    }

    const board = store.getBoard(swarmId);
    if (!board) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    const key = workerIdOrName.trim().replace(/^@+/, "").toLowerCase();
    const worker = board.workers.find((w) => w.id.toLowerCase() === key || w.name.toLowerCase() === key);
    if (!worker) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到指定 Worker：${workerIdOrName}`);
    }

    const text = cleanInstruction.includes(`@${worker.name}`)
      ? cleanInstruction
      : `@${worker.name} ${cleanInstruction}`;

    const appended = store.appendMessage(swarmId, {
      from,
      kind: "steer",
      workerId: worker.id,
      mentions: [worker.name],
      text,
    });

    let deliveredToRuntime = false;
    const active = activeRuns.get(swarmId);
    if (active && worker.status === "working" && active.executor.steerWorker) {
      try {
        deliveredToRuntime = await active.executor.steerWorker({
          swarmId,
          worker,
          instruction: cleanInstruction,
          subagentSessionId: worker.subagentSessionId,
        });
      } catch {
        deliveredToRuntime = false;
      }
    }

    return {
      swarm: appended.board,
      worker: appended.board.workers.find((w) => w.id === worker.id) ?? worker,
      message: appended.message,
      deliveredToRuntime,
    };
  }

  async function resolveDecision(
    swarmId: string,
    workerIdOrName: string,
    answer: string,
    resolvedBy = "user",
  ): Promise<{ swarm: SwarmBoard; worker: SwarmWorker; message: SwarmMessage }> {
    const cleanAnswer = typeof answer === "string" ? answer.trim() : "";
    if (!cleanAnswer) {
      throw new SwarmOrchestratorError("invalid-input", 400, "决策拍板内容不能为空");
    }
    const board = store.getBoard(swarmId);
    if (!board) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    const key = workerIdOrName.trim().replace(/^@+/, "").toLowerCase();
    const worker = board.workers.find((w) => w.id.toLowerCase() === key || w.name.toLowerCase() === key);
    if (!worker) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到指定 Worker：${workerIdOrName}`);
    }
    if (worker.status !== "waiting_decision" && !worker.pendingDecision) {
      throw new SwarmOrchestratorError("conflict", 409, `Worker(${worker.name}) 当前未处于待拍板状态`);
    }

    const active = activeRuns.get(swarmId);
    const waiter = active?.pendingDecisions.get(worker.id);
    if (!waiter) {
      throw new Error(`Worker @${worker.name} 当前没有活跃的待拍板执行挂起（请先恢复 Swarm 后重试）`);
    }

    const questionText = worker.pendingDecision?.question;
    store.updateWorker(swarmId, worker.id, {
      status: "working",
      pendingDecision: null,
      summary: `已收到决策拍板：${cleanAnswer}`,
    });
    store.updateTask(swarmId, worker.id, {
      status: "running",
      summary: `继续执行（已拍板）：${cleanAnswer}`,
    });
    const msgText = questionText
      ? `@${worker.name} [已拍板决策] 问题「${questionText}」→ ${cleanAnswer}`
      : `@${worker.name} [已拍板决策] ${cleanAnswer}`;
    const appended = store.appendMessage(swarmId, {
      from: resolvedBy || "user",
      kind: "steer",
      workerId: worker.id,
      mentions: [worker.name],
      text: msgText,
    });

    active?.pendingDecisions.delete(worker.id);
    waiter.resolve(cleanAnswer);

    return {
      swarm: appended.board,
      worker: appended.board.workers.find((w) => w.id === worker.id) ?? worker,
      message: appended.message,
    };
  }

  async function spawnDynamicWorker(
    swarmId: string,
    parentWorkerId: string,
    input: SpawnDynamicWorkerInput,
  ): Promise<SwarmWorker> {
    const board = store.getBoard(swarmId);
    if (!board) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    const active = activeRuns.get(swarmId);
    if (board.status !== "running" || !active || active.stopRequested) {
      throw new SwarmOrchestratorError("conflict", 409, "仅可在运行中的 Swarm 看板动态派生 Worker");
    }

    const parentKey = parentWorkerId.trim().toLowerCase();
    const parentWorker = board.workers.find(
      (w) => w.id.toLowerCase() === parentKey || w.name.toLowerCase() === parentKey,
    );
    if (!parentWorker) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到父级 Worker：${parentWorkerId}`);
    }

    const storedRecord = store.getStoredRecord(swarmId);
    const parentWorkspaceCwd = storedRecord?.runtime.cwd || process.cwd();
    const parentCustomProfile = (parentWorker.profile || parentWorker.rolePreset)
      ? (() => {
          try {
            return resolveSubagentProfile(
              parentWorkspaceCwd,
              parentWorker.profile || parentWorker.rolePreset || "",
            );
          } catch {
            return undefined;
          }
        })()
      : undefined;
    if (isSwarmWorkerReadOnly(parentWorker, parentCustomProfile)) {
      throw new SwarmOrchestratorError(
        "forbidden",
        403,
        `只读角色 Worker（${parentWorker.name}）无权动态派生子协作节点`,
      );
    }

    if (board.workers.length >= SWARM_MAX_WORKERS) {
      throw new SwarmOrchestratorError(
        "invalid-dag",
        400,
        `已达到单个 Swarm 最大 Worker 上限（${SWARM_MAX_WORKERS}），无法继续派生`,
      );
    }

    const cleanName = typeof input.name === "string" ? input.name.trim().replace(/^@+/, "") : "";
    if (!cleanName) {
      throw new SwarmOrchestratorError("invalid-input", 400, "动态派生 Worker 名称不能为空");
    }
    const cleanPrompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!cleanPrompt) {
      throw new SwarmOrchestratorError("invalid-input", 400, "动态派生 Worker 任务指令不能为空");
    }

    const slug = normalizeWorkerSlug(cleanName, board.workers.length);
    const lowerSlug = slug.toLowerCase();
    const lowerName = cleanName.toLowerCase();
    const duplicate = board.workers.find(
      (w) => w.id.toLowerCase() === lowerSlug || w.name.toLowerCase() === lowerName,
    );
    if (duplicate) {
      throw new SwarmOrchestratorError(
        "conflict",
        409,
        `Worker 标识或名称已存在：${cleanName}（slug=${slug}）`,
      );
    }

    const aliasToId = new Map<string, string>();
    for (const existing of board.workers) {
      aliasToId.set(existing.id.toLowerCase(), existing.id);
      aliasToId.set(existing.name.toLowerCase(), existing.id);
    }

    const resolvedNeeds: string[] = [];
    const seenNeeds = new Set<string>();
    for (const rawDep of input.dependsOn ?? []) {
      const depTrim = String(rawDep).trim().replace(/^@+/, "");
      if (!depTrim) continue;
      const depLower = depTrim.toLowerCase();
      if (depLower === lowerSlug || depLower === lowerName) {
        throw new SwarmOrchestratorError(
          "cycle-detected",
          400,
          `检测到循环依赖（Cycle）：${cleanName} -> ${cleanName}`,
        );
      }
      const targetId = aliasToId.get(depLower);
      if (!targetId) {
        throw new SwarmOrchestratorError(
          "invalid-dag",
          400,
          `动态派生 Worker(${cleanName}) 声明了不存在的前置依赖：${depTrim}`,
        );
      }
      if (!seenNeeds.has(targetId)) {
        seenNeeds.add(targetId);
        resolvedNeeds.push(targetId);
      }
    }

    validateSwarmDag([
      ...board.workers,
      { id: slug, name: cleanName, needs: resolvedNeeds },
    ]);

    const profileName = input.profile?.trim() || undefined;
    const preset = profileName ? getBuiltinRolePreset(profileName) : undefined;
    const requestedIsolation: SwarmIsolationMode =
      input.isolation === "shared" || input.isolation === "worktree"
        ? input.isolation
        : (preset?.isolation ?? board.defaultIsolation);

    active.pendingSpawns += 1;
    try {
      const gitInfo = await inspectGitWorkspace(storedRecord?.runtime.cwd);
      let effectiveIsolation: SwarmIsolationMode = "shared";
      let worktreeBranch: string | undefined;

      if (gitInfo.isGitRepo && gitInfo.repoRoot && requestedIsolation === "worktree") {
        const branchCandidate = `swarm/${swarmId}/${slug}`;
        const wt = await ensureWorkerWorktree(gitInfo.repoRoot, swarmId, {
          id: slug,
          name: cleanName,
          role: input.role?.trim() || preset?.role || cleanName,
          task: cleanPrompt,
          status: "waiting",
          outcome: "pending",
          needs: resolvedNeeds,
          onUpstreamFailure: "skip",
          isolation: "worktree",
          worktreeBranch: branchCandidate,
          gateRepairs: 0,
          updatedAt: new Date(nowFn()).toISOString(),
        });
        effectiveIsolation = "worktree";
        worktreeBranch = wt.branch;
        store.setWorkerRuntimePath(swarmId, slug, wt.path);
      }

      const { worker } = store.addWorker(swarmId, {
        id: slug,
        name: cleanName,
        role: input.role?.trim() || preset?.role || cleanName,
        task: cleanPrompt,
        needs: resolvedNeeds,
        isolation: requestedIsolation,
        effectiveIsolation,
        ...(worktreeBranch ? { worktreeBranch } : {}),
        ...(preset ? { rolePreset: preset.id } : {}),
        ...(profileName ? { profile: profileName } : {}),
        ...(board.executionEngine ? { executionEngine: board.executionEngine } : {}),
        ...(board.codexConnectionId ? { codexConnectionId: board.codexConnectionId } : {}),
        ...(board.executionBackend ? { executionBackend: board.executionBackend } : {}),
        spawnedByWorkerId: parentWorker.id,
      });

      store.appendMessage(swarmId, {
        from: "coordinator",
        kind: "system",
        workerId: worker.id,
        text: `@${parentWorker.name} 动态派生了子协作节点 @${worker.name}（${worker.role}，隔离模式：${effectiveIsolation}${worktreeBranch ? `，分支 ${worktreeBranch}` : ""}）`,
      });

      return worker;
    } finally {
      active.pendingSpawns = Math.max(0, active.pendingSpawns - 1);
      active.wake();
    }
  }

  async function stopSwarm(
    swarmId: string,
    reason?: string,
  ): Promise<{ swarm: SwarmBoard; stoppedWorkers: string[] }> {
    const board = store.getBoard(swarmId);
    if (!board) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }

    const stoppedWorkers: string[] = [];
    const active = activeRuns.get(swarmId);
    if (active) {
      active.stopRequested = true;
      active.stopReason = reason?.trim() || undefined;
      active.abortController.abort();
      for (const workerAbort of active.workerAborts.values()) {
        workerAbort.abort();
      }
      for (const [wid, waiter] of active.pendingDecisions.entries()) {
        active.pendingDecisions.delete(wid);
        waiter.reject(new Error("协作已停止"));
      }
      const abortPromises: Promise<void>[] = [];
      for (const w of board.workers) {
        if (w.status === "working" || w.status === "waiting" || w.status === "waiting_decision") {
          stoppedWorkers.push(w.id);
          if ((w.status === "working" || w.status === "waiting_decision") && active.executor.abortWorker) {
            abortPromises.push(
              active.executor
                .abortWorker({
                  swarmId,
                  worker: w,
                  subagentSessionId: w.subagentSessionId,
                })
                .catch(() => {}),
            );
          }
        }
      }
      await Promise.allSettled(abortPromises);
      await active.promise.catch(() => {});
    } else {
      for (const w of board.workers) {
        if (w.status === "working" || w.status === "waiting" || w.status === "waiting_decision") {
          stoppedWorkers.push(w.id);
          store.updateWorker(swarmId, w.id, {
            status: "aborted",
            outcome: w.status === "waiting" ? "skipped" : "failed",
            pendingDecision: null,
            summary: reason?.trim() ? `已中止：${reason.trim()}` : "协作已手动中止",
            completedAt: new Date(nowFn()).toISOString(),
          });
          store.updateTask(swarmId, w.id, { status: "aborted", summary: "协作已中止" });
        }
      }
      if (board.status === "running" || board.status === "idle" || board.status === "planning" || board.status === "interrupted") {
        store.updateBoardStatus(swarmId, "aborted", {
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.appendMessage(swarmId, {
          from: "coordinator",
          kind: "system",
          text: reason?.trim() ? `协作已中止：${reason.trim()}` : "协作已中止。",
        });
      }
    }

    const finalBoard = store.getBoard(swarmId) ?? board;
    return { swarm: finalBoard, stoppedWorkers };
  }

  async function syncVerificationStates(swarmId: string): Promise<SwarmBoard> {
    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    const gitInfo = await inspectGitWorkspace(stored.runtime.cwd);
    if (!gitInfo.isGitRepo || !gitInfo.repoRoot) {
      return stored.board;
    }

    const liveBranchHeads = new Map<string, string>();
    for (const worker of stored.board.workers) {
      if (!worker.worktreeBranch) continue;
      const revRes = await execGit(gitInfo.repoRoot, ["rev-parse", "--verify", worker.worktreeBranch], {
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      });
      if (revRes.exitCode === 0 && revRes.stdout.trim()) {
        liveBranchHeads.set(worker.id, revRes.stdout.trim());
      }
    }

    for (const worker of stored.board.workers) {
      const liveHead = liveBranchHeads.get(worker.id);
      if (liveHead && worker.artifact && worker.artifact.headSha !== liveHead) {
        const refreshedArtifact = await captureWorkerWorktreeArtifact({
          repoRoot: gitInfo.repoRoot,
          worktreePath: stored.runtime.workerWorktreePaths[worker.id] && existsSync(stored.runtime.workerWorktreePaths[worker.id]!)
            ? stored.runtime.workerWorktreePaths[worker.id]!
            : gitInfo.repoRoot,
          worktreeBranch: worker.worktreeBranch,
          swarmId,
          workerName: worker.name,
          baseRef: stored.board.baseBranch ?? gitInfo.headCommit ?? "HEAD",
          nowFn,
        }).catch(() => ({
          ...worker.artifact!,
          headSha: liveHead,
          capturedAt: new Date(nowFn()).toISOString(),
        }));
        store.updateWorker(swarmId, worker.id, { artifact: refreshedArtifact });
      }
    }

    const latestBoard = store.getBoard(swarmId)!;
    const latestById = new Map(latestBoard.workers.map((w) => [w.id, w]));
    for (const worker of latestBoard.workers) {
      if (worker.verificationState !== "verified" || !worker.verifiedArtifactShas) continue;
      let isStale = false;
      for (const [targetId, expectedSha] of Object.entries(worker.verifiedArtifactShas)) {
        const currentSha = liveBranchHeads.get(targetId) ?? latestById.get(targetId)?.artifact?.headSha;
        if (currentSha && currentSha !== expectedSha) {
          isStale = true;
          break;
        }
      }
      if (isStale) {
        store.updateWorker(swarmId, worker.id, {
          verificationState: "stale",
          ...(worker.outcome === "passed" ? { outcome: "unverified" } : {}),
        });
      }
    }

    return store.getBoard(swarmId)!;
  }

  async function integrateAndVerifyBranches(
    swarmId: string,
    integrateOptions: { workerIds?: string[]; gateCommand?: string; gateExpect?: string; gateTimeoutMs?: number } = {},
  ): Promise<IntegrateSwarmBranchesResult> {
    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    const gitInfo = await inspectGitWorkspace(stored.runtime.cwd);
    if (!gitInfo.isGitRepo || !gitInfo.repoRoot) {
      throw new SwarmOrchestratorError("not-a-git-repo", 409, "当前工作区不是可用的 Git 仓库");
    }

    const synced = await syncVerificationStates(swarmId);
    const idFilter = integrateOptions.workerIds ? new Set(integrateOptions.workerIds) : null;
    const targets = synced.workers.filter(
      (w) =>
        (w.effectiveIsolation ?? w.isolation) === "worktree"
        && Boolean(w.worktreeBranch)
        && (!idFilter || idFilter.has(w.id)),
    );

    return await integrateAndVerifySwarmBranches({
      repoRoot: gitInfo.repoRoot,
      swarmId,
      baseRef: gitInfo.headCommit ?? "HEAD",
      branches: targets.map((w) => ({
        workerId: w.id,
        name: w.name,
        branch: w.worktreeBranch,
        headSha: w.artifact?.headSha,
      })),
      gateCommand: integrateOptions.gateCommand,
      gateExpect: integrateOptions.gateExpect,
      gateTimeoutMs: integrateOptions.gateTimeoutMs,
      nowFn,
    });
  }

  async function rerunWorker(
    swarmId: string,
    workerIdOrName: string,
    rerunOptions: StartSwarmRunOptions & {
      instruction?: string;
      model?: string;
      cascadeDownstream?: boolean;
      requestedBy?: string;
    } = {},
  ): Promise<{ swarm: SwarmBoard; worker: SwarmWorker; resetWorkerIds: string[]; staleWorkerIds: string[] }> {
    const prep = store.prepareWorkerRerun(swarmId, workerIdOrName, {
      instruction: rerunOptions.instruction,
      model: rerunOptions.model,
      cascadeDownstream: rerunOptions.cascadeDownstream,
      requestedBy: rerunOptions.requestedBy,
    });

    const active = activeRuns.get(swarmId);
    if (active && !active.stopRequested) {
      active.wake();
      if (rerunOptions.waitForCompletion) {
        await active.promise;
        const freshBoard = store.getBoard(swarmId) ?? prep.board;
        const freshWorker = freshBoard.workers.find((w) => w.id === prep.worker.id) ?? prep.worker;
        return { ...prep, swarm: freshBoard, worker: freshWorker };
      }
      return { ...prep, swarm: prep.board };
    }

    const startedBoard = await startSwarmRun(swarmId, rerunOptions);
    const freshWorker = startedBoard.workers.find((w) => w.id === prep.worker.id) ?? prep.worker;
    return {
      swarm: startedBoard,
      worker: freshWorker,
      resetWorkerIds: prep.resetWorkerIds,
      staleWorkerIds: prep.staleWorkerIds,
    };
  }

  return {
    postMessage,
    steerWorker,
    resolveDecision,
    spawnDynamicWorker,
    stopSwarm,
    syncVerificationStates,
    integrateAndVerifyBranches,
    rerunWorker,
  };
}
