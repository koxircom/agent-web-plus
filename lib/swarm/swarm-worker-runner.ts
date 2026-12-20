import { resolveSubagentProfile } from "../subagents.ts";
import { readOmpFeaturesConfig } from "../omp-features-config.ts";
import {
  buildOutputValidator,
  extractJsonCandidateFromText,
  summarizeValidationFailure,
} from "../output-schema-validator.ts";
import { sanitizeSwarmText, type SwarmBoardStore } from "../swarm-board-store.ts";
import type { SpawnDynamicWorkerInput } from "../swarm-worker-tools.ts";
import { notifySwarmEvent } from "../feishu-webhook-notifier.ts";
import {
  SWARM_DEFAULT_GATE_TIMEOUT_MS,
  SWARM_MAX_GATE_REPAIRS,
  type SwarmGateResult,
  type SwarmIsolationMode,
  type SwarmWorker,
  type SwarmWorkerArtifact,
  type SwarmWorkerOutcome,
} from "../swarm-types.ts";
import { registerWorkspaceWriter, unregisterWorkspaceWriter } from "../workspace-activity.ts";
import {
  GIT_SWARM_AUTHOR,
  SwarmOrchestratorError,
  captureWorkerWorktreeArtifact,
  collectOrderedWorktreeUpstreams,
  createTempIntegrationWorktree,
  execGit,
  runShellGate,
  type GitWorkspaceInfo,
} from "../swarm-git-ops.ts";
import {
  buildWorkerPrompt,
  isSwarmWorkerReadOnly,
  parseNeedDecisionMarker,
  type SwarmWorkerRunResult,
} from "../swarm-worker-executors.ts";
import { ensureWorkerWorktree, type ActiveSwarmExecution } from "./swarm-dag.ts";

export interface SingleWorkerRunnerDeps {
  swarmId: string;
  storedBoard: { board: { parentSessionId?: string | null; baseBranch?: string | null }; runtime: { cwd?: string } };
  gitInfo: GitWorkspaceInfo;
  execution: ActiveSwarmExecution;
  store: SwarmBoardStore;
  nowFn: () => number;
  feishuNotificationsDisabled: boolean;
  withDegradedWriteLock: <T>(fn: () => Promise<T>) => Promise<T>;
  spawnDynamicWorker: (swarmId: string, parentWorkerId: string, input: SpawnDynamicWorkerInput) => Promise<SwarmWorker>;
}

export function createSingleWorkerRunner(deps: SingleWorkerRunnerDeps) {
  const {
    swarmId,
    storedBoard,
    gitInfo,
    execution,
    store,
    nowFn,
    feishuNotificationsDisabled,
    withDegradedWriteLock,
    spawnDynamicWorker,
  } = deps;
  const { abortController, executor, wake: wakeScheduler } = execution;

  return async function runSingleWorker(workerId: string): Promise<void> {
    const workerAbort = new AbortController();
    execution.workerAborts.set(workerId, workerAbort);
    const onSwarmAbort = () => workerAbort.abort();
    if (abortController.signal.aborted) {
      workerAbort.abort();
    } else {
      abortController.signal.addEventListener("abort", onSwarmAbort, { once: true });
    }

    let workspaceCwd = storedBoard.runtime.cwd || process.cwd();
    let tempIntegration: Awaited<ReturnType<typeof createTempIntegrationWorktree>> | null = null;
    let sharedWriterKey: string | null = null;

    try {
      const currentBoard = store.getBoard(swarmId);
      const worker = currentBoard?.workers.find((w) => w.id === workerId);
      if (!currentBoard || !worker) return;
      if (execution.stopRequested || workerAbort.signal.aborted) {
        store.updateWorker(swarmId, workerId, {
          status: "aborted",
          outcome: "skipped",
          summary: "协作已中止，任务未启动",
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "aborted", summary: "协作已中止" });
        return;
      }

      const startedAt = new Date(nowFn()).toISOString();
      store.updateTask(swarmId, workerId, { status: "claimed" });
      store.updateTask(swarmId, workerId, { status: "running" });

      const useWorktree = gitInfo.isGitRepo && Boolean(gitInfo.repoRoot) && worker.isolation === "worktree";
      const isDegradedWrite = !gitInfo.isGitRepo && worker.isolation === "worktree";
      let worktreeBranch: string | undefined;
      let integratedUpstreamShas: Record<string, string> = {};

      const { orderedWorktreeDeps, missingArtifactDeps } = collectOrderedWorktreeUpstreams(
        worker,
        currentBoard.workers,
      );
      if (gitInfo.isGitRepo && gitInfo.repoRoot && missingArtifactDeps.length > 0) {
        const missingNames = missingArtifactDeps.map((d) => `@${d.name}`).join("、");
        const errMsg = `上游工作节点（${missingNames}）缺少真实 Git 产物（artifact），已拒绝在空白工作区执行`;
        store.updateWorker(swarmId, workerId, {
          status: "failed",
          outcome: "failed",
          verificationState: "failed",
          verificationEvidence: "none",
          error: errMsg,
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "failed", summary: errMsg });
        store.appendMessage(swarmId, {
          from: "coordinator",
          kind: "system",
          workerId,
          text: `@${worker.name} ${errMsg}`,
        });
        return;
      }

      if (useWorktree && gitInfo.repoRoot) {
        try {
          const latestRuntimePath = store.getStoredRecord(swarmId)?.runtime.workerWorktreePaths[worker.id];
          const wt = await ensureWorkerWorktree(gitInfo.repoRoot, swarmId, worker, latestRuntimePath);
          workspaceCwd = wt.path;
          worktreeBranch = wt.branch;
          store.setWorkerRuntimePath(swarmId, worker.id, wt.path);

          for (const dep of orderedWorktreeDeps) {
            const depSha = dep.artifact!.headSha;
            const existsRes = await execGit(gitInfo.repoRoot, ["cat-file", "-e", `${depSha}^{commit}`], {
              allowNonZeroExit: true,
              timeoutMs: 8_000,
            });
            if (existsRes.exitCode !== 0) {
              throw new SwarmOrchestratorError(
                "git-error",
                409,
                `上游节点 @${dep.name} 的产物提交 ${depSha.slice(0, 12)} 不存在`,
              );
            }
            const mergeRes = await execGit(
              workspaceCwd,
              [
                "-c",
                "commit.gpgsign=false",
                "merge",
                "--no-ff",
                "--no-edit",
                "-m",
                `swarm(${swarmId}): integrate ${dep.name} into ${worker.name}`,
                depSha,
              ],
              { allowNonZeroExit: true, extraEnv: { ...GIT_SWARM_AUTHOR } },
            );
            if (mergeRes.exitCode !== 0) {
              await execGit(workspaceCwd, ["merge", "--abort"], { allowNonZeroExit: true });
              throw new SwarmOrchestratorError(
                "merge-conflict",
                409,
                `合入上游 @${dep.name} 产物至工作区分支发生冲突`,
              );
            }
            integratedUpstreamShas[dep.id] = depSha;
          }
        } catch (error) {
          const errMsg = sanitizeSwarmText(
            `创建隔离 Worktree 失败：${error instanceof Error ? error.message : String(error)}`,
            { redactPaths: [gitInfo.repoRoot, workspaceCwd], preserveNewlines: false },
          );
          store.updateWorker(swarmId, workerId, {
            status: "failed",
            outcome: "failed",
            verificationState: "failed",
            error: errMsg,
            completedAt: new Date(nowFn()).toISOString(),
          });
          store.updateTask(swarmId, workerId, { status: "failed", summary: errMsg });
          store.appendMessage(swarmId, {
            from: "coordinator",
            kind: "system",
            workerId,
            text: `@${worker.name} ${errMsg}`,
          });
          return;
        }
      } else if (!useWorktree && gitInfo.isGitRepo && gitInfo.repoRoot && orderedWorktreeDeps.length > 0) {
        try {
          tempIntegration = await createTempIntegrationWorktree({
            repoRoot: gitInfo.repoRoot,
            swarmId,
            tag: worker.id,
            baseRef: gitInfo.headCommit ?? "HEAD",
            nowFn,
            commitsToMerge: orderedWorktreeDeps.map((dep) => ({
              workerId: dep.id,
              name: dep.name,
              headSha: dep.artifact!.headSha,
            })),
          });
          workspaceCwd = tempIntegration.path;
          integratedUpstreamShas = { ...tempIntegration.integratedShas };
        } catch (error) {
          const errMsg = sanitizeSwarmText(
            error instanceof Error ? error.message : String(error),
            { redactPaths: [gitInfo.repoRoot, workspaceCwd], preserveNewlines: false },
          );
          store.updateWorker(swarmId, workerId, {
            status: "failed",
            outcome: "failed",
            verificationState: "failed",
            verificationEvidence: "none",
            error: errMsg,
            completedAt: new Date(nowFn()).toISOString(),
          });
          store.updateTask(swarmId, workerId, { status: "failed", summary: errMsg });
          store.appendMessage(swarmId, {
            from: "coordinator",
            kind: "system",
            workerId,
            text: `@${worker.name} ${errMsg}`,
          });
          return;
        }
      }

      const effectiveIsolation: SwarmIsolationMode = useWorktree ? "worktree" : "shared";
      const initialCustomProfile = (worker.profile || worker.rolePreset)
        ? (() => {
            try {
              return resolveSubagentProfile(workspaceCwd, worker.profile || worker.rolePreset || "");
            } catch {
              return undefined;
            }
          })()
        : undefined;
      const readOnlySharedWorker = isSwarmWorkerReadOnly(worker, initialCustomProfile);
      if (effectiveIsolation === "shared" && !tempIntegration && !readOnlySharedWorker) {
        sharedWriterKey = `swarm:${swarmId}:${workerId}`;
        registerWorkspaceWriter({
          writerId: sharedWriterKey,
          kind: "swarm_worker",
          cwd: workspaceCwd,
          label: `Swarm @${worker.name}`,
          swarmId,
          workerId,
        });
      }

      store.updateWorker(swarmId, workerId, {
        status: "working",
        effectiveIsolation,
        verificationState: "pending",
        ...(worktreeBranch ? { worktreeBranch } : {}),
        startedAt,
      });
      store.appendMessage(swarmId, {
        from: "coordinator",
        kind: "brief",
        workerId,
        text: `@${worker.name} 开始执行任务（隔离模式：${effectiveIsolation}${worktreeBranch ? `，分支 ${worktreeBranch}` : ""}）`,
      });

      const suspendForDecision = async (req: { question: string; options?: string[] }): Promise<string> => {
        const requestedAt = new Date(nowFn()).toISOString();
        store.updateWorker(swarmId, workerId, {
          status: "waiting_decision",
          pendingDecision: {
            question: req.question,
            ...(req.options && req.options.length > 0 ? { options: [...req.options] } : {}),
            requestedAt,
          },
          summary: `等待决策拍板：${req.question}`,
        });
        store.updateTask(swarmId, workerId, {
          status: "waiting_decision",
          summary: `待拍板：${req.question}`,
        });
        if (!feishuNotificationsDisabled) {
          notifySwarmEvent({
            swarmId,
            event: "decision_needed",
            status: "waiting_decision",
            sessionId: storedBoard.board.parentSessionId ?? undefined,
            workerName: workerId,
            options: req.options,
          });
        }
        const optsLine = req.options && req.options.length > 0
          ? `（可选方案：${req.options.join(" / ")}）`
          : "";
        store.appendMessage(swarmId, {
          from: worker.name,
          kind: "update",
          workerId,
          text: `请示拍板：${req.question}${optsLine}`,
        });

        return await new Promise<string>((resolveDecisionPromise, rejectDecisionPromise) => {
          const onAbortDecision = () => {
            execution.pendingDecisions.delete(workerId);
            rejectDecisionPromise(new Error("决策等待已中止"));
          };
          if (workerAbort.signal.aborted || execution.stopRequested) {
            onAbortDecision();
            return;
          }
          execution.pendingDecisions.set(workerId, {
            resolve: (answer: string) => {
              workerAbort.signal.removeEventListener("abort", onAbortDecision);
              resolveDecisionPromise(answer);
            },
            reject: (err: Error) => {
              workerAbort.signal.removeEventListener("abort", onAbortDecision);
              rejectDecisionPromise(err);
            },
          });
          workerAbort.signal.addEventListener("abort", onAbortDecision, { once: true });
        });
      };

      const invokeWorker = async (
        attempt: number,
        repairFeedback?: string,
        decisionFeedback?: string,
      ): Promise<SwarmWorkerRunResult> => {
        const latestBoard = store.getBoard(swarmId)!;
        const latestWorker = latestBoard.workers.find((w) => w.id === workerId)!;
        const customProfile = (latestWorker.profile || latestWorker.rolePreset)
          ? (() => {
              try {
                return resolveSubagentProfile(workspaceCwd, latestWorker.profile || latestWorker.rolePreset || "");
              } catch {
                return undefined;
              }
            })()
          : undefined;
        const upstreamSummaries = latestWorker.needs.map((depId) => {
          const dep = latestBoard.workers.find((w) => w.id === depId);
          return {
            workerId: depId,
            name: dep?.name ?? depId,
            status: dep?.status ?? "failed",
            outcome: dep?.outcome ?? "failed",
            ...(dep?.summary ? { summary: dep.summary } : {}),
            ...(dep?.structuredOutput !== undefined ? { structuredOutput: dep.structuredOutput } : {}),
            ...(dep?.artifact ? { artifact: dep.artifact, headSha: dep.artifact.headSha, changedFiles: dep.artifact.changedFiles } : {}),
          };
        });
        const steerMessages = latestBoard.messages.filter(
          (m) =>
            m.kind === "steer"
            && (m.workerId === workerId
              || m.mentions.some((x) => x.toLowerCase() === latestWorker.name.toLowerCase() || x === "all")),
        );
        const readOnlyWorker = isSwarmWorkerReadOnly(latestWorker, customProfile);
        if ((latestWorker.executionBackend ?? latestBoard.executionBackend) === "durable") {
          const deterministicDurableId =
            latestWorker.durableSessionId || `swarm:${swarmId}:${workerId}`;
          if (latestWorker.durableSessionId !== deterministicDurableId) {
            try {
              store.updateWorker(swarmId, workerId, {
                durableSessionId: deterministicDurableId,
              });
            } catch {}
          }
        }
        const prompt = buildWorkerPrompt({
          board: latestBoard,
          worker: latestWorker,
          attempt,
          readOnly: readOnlyWorker,
          supportsSwarmTools: true,
          repairFeedback,
          decisionFeedback,
          roleSystemPrompt: customProfile?.systemPrompt,
          upstreamSummaries,
          steerMessages,
        });

        const runCore = async (): Promise<SwarmWorkerRunResult> => {
          try {
            return await executor.runWorker({
              swarmId,
              board: latestBoard,
              worker: latestWorker,
              workspaceCwd,
              isIsolatedWorktree: useWorktree,
              prompt,
              readOnly: readOnlyWorker,
              attempt,
              repairFeedback,
              decisionFeedback,
              upstreamSummaries,
              signal: workerAbort.signal,
              store,
              spawnDynamicWorker: readOnlyWorker
                ? undefined
                : (targetSwarmId, parentId, spawnInput) =>
                    spawnDynamicWorker(targetSwarmId, parentId, spawnInput),
              onSessionId: (sid) => {
                try {
                  store.updateWorker(swarmId, workerId, { subagentSessionId: sid });
                } catch {}
              },
              onDurableBinding: ({ durableSessionId, durableConversationId, activeDurableRequestId }) => {
                try {
                  store.updateWorker(swarmId, workerId, {
                    durableSessionId,
                    ...(typeof durableConversationId === "number"
                      ? { durableConversationId }
                      : {}),
                    ...(activeDurableRequestId
                      ? { activeDurableRequestId }
                      : {}),
                  });
                } catch {}
              },
              onUpdate: (upd) => {
                if (upd.summary) {
                  try {
                    store.updateWorker(swarmId, workerId, { summary: upd.summary });
                  } catch {}
                }
                if (upd.message) {
                  try {
                    store.appendMessage(swarmId, {
                      from: latestWorker.name,
                      kind: "update",
                      workerId,
                      text: upd.message,
                    });
                  } catch {}
                }
              },
              onBoardMutated: () => {
                try {
                  store.reloadBoardFromDisk(swarmId);
                  wakeScheduler();
                } catch {}
              },
              onDecisionRequest: suspendForDecision,
            });
          } catch (err) {
            if (execution.stopRequested || workerAbort.signal.aborted) {
              return { status: "aborted" };
            }
            return {
              status: "failed",
              error: err instanceof Error ? err.message : String(err),
            };
          }
        };

        return isDegradedWrite ? await withDegradedWriteLock(runCore) : await runCore();
      };

      let run1 = await invokeWorker(1);
      let decisionLoops = 0;
      while (decisionLoops < 3) {
        const marker = run1.status === "waiting_decision"
          ? (run1.decision ?? parseNeedDecisionMarker(run1.summary ?? "") ?? { question: run1.summary || "请求人工拍板" })
          : run1.status === "done"
            ? parseNeedDecisionMarker(run1.summary ?? "")
            : null;
        if (!marker) break;
        decisionLoops += 1;
        try {
          const answer = await suspendForDecision(marker);
          run1 = await invokeWorker(
            1,
            undefined,
            `待决策问题：${marker.question}\n人类拍板答案：${answer}\n请基于该拍板继续完成任务并输出最终结论。`,
          );
        } catch {
          run1 = { status: "aborted", summary: "等待拍板过程中协作已中止" };
          break;
        }
      }
      if (run1.status === "waiting_decision") {
        run1 = {
          ...run1,
          status: "failed",
          error: run1.error || "超过最大人工决策轮次（3 轮），仍未得出最终结论",
        };
      }
      const schemaCfg = readOmpFeaturesConfig().subagentSchema;
      if (run1.status === "done" && worker.outputSchema && schemaCfg.enabled) {
        const builtSchema = buildOutputValidator(worker.outputSchema);
        if (builtSchema.validator) {
          const maxRetries = schemaCfg.maxValidationRetries;
          for (let sAttempt = 0; sAttempt <= maxRetries; sAttempt += 1) {
            const extracted = extractJsonCandidateFromText(run1.summary ?? "");
            let errText: string | undefined;
            if (extracted.found) {
              const normalizedOut = builtSchema.validator.normalize(extracted.parsed);
              const valRes = builtSchema.validator.validate(normalizedOut);
              if (valRes.success) {
                store.updateWorker(swarmId, workerId, { structuredOutput: normalizedOut });
                break;
              }
              errText = summarizeValidationFailure(valRes, normalizedOut, builtSchema.validator.requiredFields).message;
            } else {
              errText = extracted.parseError || "未提取到 JSON 输出";
            }
            if (sAttempt < maxRetries && !execution.stopRequested && !workerAbort.signal.aborted) {
              run1 = await invokeWorker(
                1,
                `输出 JSON Schema 校验未通过：${errText}。请仅返回符合 Schema 的合法 JSON。`,
              );
              if (run1.status !== "done") break;
              continue;
            }
            run1 = { ...run1, status: "failed", error: `Output schema validation failed: ${errText}` };
            break;
          }
        }
      }
      if (run1.status === "waiting_decision") {
        run1 = {
          ...run1,
          status: "failed",
          error: run1.error || "Schema 校验修复阶段仍请求人工决策，已标记失败",
        };
      }
      if (run1.subagentSessionId || run1.durableSessionId || typeof run1.durableConversationId === "number" || run1.usage) {
        store.updateWorker(swarmId, workerId, {
          ...(run1.subagentSessionId ? { subagentSessionId: run1.subagentSessionId } : {}),
          ...(run1.durableSessionId ? { durableSessionId: run1.durableSessionId } : {}),
          ...(typeof run1.durableConversationId === "number"
            ? { durableConversationId: run1.durableConversationId }
            : {}),
          ...(run1.usage ? { usage: run1.usage } : {}),
        });
      }
      if (run1.durableSessionId) {
        try {
          store.reloadBoardFromDisk(swarmId);
          wakeScheduler();
        } catch {}
      }

      if (execution.stopRequested || workerAbort.signal.aborted || run1.status === "aborted") {
        store.updateWorker(swarmId, workerId, {
          status: "aborted",
          outcome: "failed",
          summary: run1.summary || "执行过程中被中止",
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "aborted", summary: "执行已中止" });
        return;
      }

      if (run1.status === "blocked") {
        store.updateWorker(swarmId, workerId, {
          status: "blocked",
          outcome: "blocked",
          summary: run1.summary || "任务被阻断",
          ...(run1.error ? { error: run1.error } : {}),
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "blocked", summary: run1.summary || run1.error });
        store.appendMessage(swarmId, {
          from: worker.name,
          kind: "update",
          workerId,
          text: `任务阻断：${run1.summary || run1.error || "需要人工介入"}`,
        });
        return;
      }

      if (run1.status === "failed") {
        store.updateWorker(swarmId, workerId, {
          status: "failed",
          outcome: "failed",
          summary: run1.summary,
          error: run1.error || "Worker 执行失败",
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "failed", summary: run1.error || run1.summary });
        store.appendMessage(swarmId, {
          from: worker.name,
          kind: "update",
          workerId,
          text: `执行失败：${run1.error || "未知错误"}`,
        });
        return;
      }

      let capturedArtifact: SwarmWorkerArtifact | undefined;
      if (useWorktree && gitInfo.repoRoot) {
        capturedArtifact = await captureWorkerWorktreeArtifact({
          repoRoot: gitInfo.repoRoot,
          worktreePath: workspaceCwd,
          worktreeBranch,
          swarmId,
          workerName: worker.name,
          baseRef: currentBoard.baseBranch ?? gitInfo.headCommit ?? "HEAD",
          nowFn,
        });
        store.updateWorker(swarmId, workerId, { artifact: capturedArtifact });
      }

      const targetVerifiedShas: Record<string, string> = {
        ...integratedUpstreamShas,
        ...(capturedArtifact ? { [workerId]: capturedArtifact.headSha } : {}),
      };

      const latestBeforeGate = store.getBoard(swarmId)?.workers.find((w) => w.id === workerId) ?? worker;
      const gateCmd = latestBeforeGate.gateCommand?.trim();
      if (!gateCmd) {
        store.updateWorker(swarmId, workerId, {
          status: "done",
          outcome: "unverified",
          verificationState: "unverified",
          verificationEvidence: "none",
          ...(capturedArtifact ? { artifact: capturedArtifact } : {}),
          summary: run1.summary || "任务已完成（未配置门禁，待验证）",
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "done", summary: run1.summary || "任务已完成（待验证）" });
        store.appendMessage(swarmId, {
          from: worker.name,
          kind: "done",
          workerId,
          text: run1.summary || "任务已完成（未配置门禁，待验证）",
        });
        return;
      }

      const redactPaths = [workspaceCwd, ...(gitInfo.repoRoot ? [gitInfo.repoRoot] : [])];
      store.updateWorker(swarmId, workerId, {
        summary: run1.summary || "已完成实现，正在运行客观门禁",
        gateResult: {
          status: "running",
          command: gateCmd,
          ...(latestBeforeGate.gateExpect ? { expect: latestBeforeGate.gateExpect } : {}),
          exitCode: null,
          passed: false,
          attempt: 1,
          checkedAt: new Date(nowFn()).toISOString(),
        },
      });

      const gate1 = await runShellGate({
        cwd: workspaceCwd,
        command: gateCmd,
        expect: latestBeforeGate.gateExpect,
        timeoutMs: latestBeforeGate.gateTimeoutMs ?? SWARM_DEFAULT_GATE_TIMEOUT_MS,
        attempt: 1,
        signal: workerAbort.signal,
        redactPaths,
      });

      if (execution.stopRequested || workerAbort.signal.aborted) {
        store.updateWorker(swarmId, workerId, {
          status: "aborted",
          outcome: "failed",
          gateResult: gate1,
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "aborted", summary: "门禁阶段被中止" });
        return;
      }

      if (gate1.passed) {
        store.updateWorker(swarmId, workerId, {
          status: "done",
          outcome: "passed",
          verificationState: "verified",
          verificationEvidence: "objective_gate",
          ...(Object.keys(targetVerifiedShas).length > 0 ? { verifiedArtifactShas: targetVerifiedShas } : {}),
          ...(capturedArtifact ? { artifact: capturedArtifact } : {}),
          gateResult: gate1,
          summary: run1.summary || "任务完成且门禁通过",
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "done", summary: run1.summary || "门禁通过" });
        store.appendMessage(swarmId, {
          from: "coordinator",
          kind: "gate",
          workerId,
          text: `@${worker.name} 客观门禁校验通过（第 1 次，耗时 ${gate1.durationMs ?? 0}ms）。`,
        });
        return;
      }

      const allowedRepairs = Math.min(
        SWARM_MAX_GATE_REPAIRS,
        Math.max(0, latestBeforeGate.maxGateRepairs ?? SWARM_MAX_GATE_REPAIRS),
      );

      if (allowedRepairs < 1) {
        store.updateWorker(swarmId, workerId, {
          status: "done",
          outcome: "failed",
          verificationState: "failed",
          verificationEvidence: "objective_gate",
          gateResult: gate1,
          summary: run1.summary || "Worker 自报完成，但客观门禁未通过",
          error: gate1.errorSummary || "客观门禁校验失败",
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "failed", summary: gate1.errorSummary || "门禁失败" });
        store.appendMessage(swarmId, {
          from: "coordinator",
          kind: "gate",
          workerId,
          text: `@${worker.name} 门禁未通过（${gate1.errorSummary ?? "校验失败"}），已将客观结果覆盖为 failed。`,
        });
        return;
      }

      const repairingGate: SwarmGateResult = { ...gate1, status: "repairing" };
      store.updateWorker(swarmId, workerId, {
        status: "working",
        outcome: "pending",
        gateRepairs: 1,
        gateResult: repairingGate,
      });
      store.appendMessage(swarmId, {
        from: "coordinator",
        kind: "gate",
        workerId,
        text: `@${worker.name} 首次门禁未通过，正在触发定向自动修复（1/1）：${gate1.errorSummary ?? "校验失败"}`,
      });

      const repairFeedback = [gate1.errorSummary, gate1.outputExcerpt].filter(Boolean).join("\n");
      const run2 = await invokeWorker(2, repairFeedback);
      if (run2.subagentSessionId || run2.durableSessionId || typeof run2.durableConversationId === "number") {
        store.updateWorker(swarmId, workerId, {
          ...(run2.subagentSessionId ? { subagentSessionId: run2.subagentSessionId } : {}),
          ...(run2.durableSessionId ? { durableSessionId: run2.durableSessionId } : {}),
          ...(typeof run2.durableConversationId === "number"
            ? { durableConversationId: run2.durableConversationId }
            : {}),
        });
      }

      if (execution.stopRequested || workerAbort.signal.aborted || run2.status === "aborted") {
        store.updateWorker(swarmId, workerId, {
          status: "aborted",
          outcome: "failed",
          gateRepairs: 1,
          gateResult: { ...gate1, status: "failed" },
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "aborted", summary: "自动修复阶段被中止" });
        return;
      }

      if (run2.status !== "done") {
        const finalOutcome: SwarmWorkerOutcome = run2.status === "blocked" ? "blocked" : "failed";
        const terminalStatus = run2.status === "waiting_decision" ? "failed" : run2.status;
        store.updateWorker(swarmId, workerId, {
          status: terminalStatus,
          outcome: finalOutcome,
          gateRepairs: 1,
          gateResult: { ...gate1, status: "failed" },
          summary: run2.summary || run1.summary,
          error: run2.error || gate1.errorSummary || "自动修复失败",
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, {
          status: run2.status === "blocked" ? "blocked" : "failed",
          summary: run2.error || "自动修复未完成",
        });
        store.appendMessage(swarmId, {
          from: "coordinator",
          kind: "gate",
          workerId,
          text: `@${worker.name} 定向修复未能完成（status=${run2.status}），客观结果已标记为 ${finalOutcome}。`,
        });
        return;
      }

      if (useWorktree && gitInfo.repoRoot) {
        capturedArtifact = await captureWorkerWorktreeArtifact({
          repoRoot: gitInfo.repoRoot,
          worktreePath: workspaceCwd,
          worktreeBranch,
          swarmId,
          workerName: worker.name,
          baseRef: currentBoard.baseBranch ?? gitInfo.headCommit ?? "HEAD",
          nowFn,
        });
        targetVerifiedShas[workerId] = capturedArtifact.headSha;
        store.updateWorker(swarmId, workerId, { artifact: capturedArtifact });
      }

      const gate2 = await runShellGate({
        cwd: workspaceCwd,
        command: gateCmd,
        expect: latestBeforeGate.gateExpect,
        timeoutMs: latestBeforeGate.gateTimeoutMs ?? SWARM_DEFAULT_GATE_TIMEOUT_MS,
        attempt: 2,
        signal: workerAbort.signal,
        redactPaths,
      });

      if (gate2.passed) {
        store.updateWorker(swarmId, workerId, {
          status: "done",
          outcome: "passed",
          verificationState: "verified",
          verificationEvidence: "objective_gate",
          ...(Object.keys(targetVerifiedShas).length > 0 ? { verifiedArtifactShas: targetVerifiedShas } : {}),
          ...(capturedArtifact ? { artifact: capturedArtifact } : {}),
          gateRepairs: 1,
          gateResult: gate2,
          summary: run2.summary || run1.summary || "自动修复后门禁校验通过",
          completedAt: new Date(nowFn()).toISOString(),
        });
        store.updateTask(swarmId, workerId, { status: "done", summary: run2.summary || "修复后门禁通过" });
        store.appendMessage(swarmId, {
          from: "coordinator",
          kind: "gate",
          workerId,
          text: `@${worker.name} 自动修复后门禁校验通过（第 2 次，耗时 ${gate2.durationMs ?? 0}ms）。`,
        });
        return;
      }

      store.updateWorker(swarmId, workerId, {
        status: "done",
        outcome: "failed",
        verificationState: "failed",
        verificationEvidence: "objective_gate",
        gateRepairs: 1,
        gateResult: gate2,
        summary: run2.summary || run1.summary || "Worker 自报已完成，但客观门禁仍未通过",
        error: gate2.errorSummary || "自动修复 1 次后客观门禁仍失败",
        completedAt: new Date(nowFn()).toISOString(),
      });
      store.updateTask(swarmId, workerId, {
        status: "failed",
        summary: gate2.errorSummary || "修复后门禁仍失败",
      });
      store.appendMessage(swarmId, {
        from: "coordinator",
        kind: "gate",
        workerId,
        text: `@${worker.name} 自动修复（1/1）后门禁仍失败（${gate2.errorSummary ?? "校验失败"}），已保留自报 status=done 并覆盖客观 outcome=failed。`,
      });
    } finally {
      if (sharedWriterKey) {
        unregisterWorkspaceWriter(sharedWriterKey, workspaceCwd);
      }
      if (tempIntegration) {
        await tempIntegration.cleanup().catch(() => {});
      }
      abortController.signal.removeEventListener("abort", onSwarmAbort);
      execution.workerAborts.delete(workerId);
      execution.pendingDecisions.delete(workerId);
    }
  };
}
