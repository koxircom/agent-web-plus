import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { allowFileRoot } from "./allowed-roots";
import { resolveSessionPath } from "./session-reader";
import {
  getDurableWorkerClient,
  type DurableConversationStateResponse,
  type DurableConversationStreamView,
  type DurableLiveState,
  type DurableWorkerClient,
  type DurableWorkerEventSubscription,
} from "./durable-worker-client.ts";
import { captureSessionCheckpoint } from "./git-checkpoint.ts";
import { resolveSubagentProfile, type SubagentProfile } from "./subagents.ts";
import {
  SwarmStoreError,
  getSwarmBoardStore,
  normalizeWorkerSlug,
  sanitizeSwarmText,
  type SwarmBoardStore,
} from "./swarm-board-store.ts";
import {
  createSwarmWorkerTools,
  mergeSwarmToolsIntoAllowlist,
  type SpawnDynamicWorkerInput,
} from "./swarm-worker-tools.ts";
import { planSwarmDag, type PlannerLlmFn } from "./swarm-planner.ts";
import {
  buildChainWorkersForGoal,
  getBuiltinChainTemplate,
  getBuiltinRolePreset,
} from "./swarm-presets.ts";
import { listSwarmChainTemplates } from "./swarm-presets-server.ts";
import {
  SWARM_DEFAULT_CONCURRENCY,
  SWARM_DEFAULT_GATE_TIMEOUT_MS,
  SWARM_MAX_GATE_REPAIRS,
  SWARM_MAX_WORKERS,
  clampSwarmConcurrency,
  isTerminalWorkerStatus,
  type CreateSwarmRequest,
  type CreateSwarmWorkerInput,
  type SwarmAggregatedUsage,
  type SwarmBoard,
  type SwarmBoardStatus,
  type SwarmGateResult,
  type SwarmIsolationMode,
  type SwarmMergeRecord,
  type SwarmMessage,
  type SwarmPlanMode,
  type SwarmVerificationEvidence,
  type SwarmVerificationState,
  type SwarmWorker,
  type SwarmWorkerArtifact,
  type SwarmWorkerUsageSummary,
  type SwarmWorkerOutcome,
  type SwarmWorkerStatus,
  type SwarmWorktreeDiffFile,
  type SwarmWorktreeDiffSummary,
  type SwarmWorktreePatchResponse,
} from "./swarm-types.ts";
import {
  registerWorkspaceWriter,
  unregisterWorkspaceWriter,
} from "./workspace-activity.ts";
import { addWorktree, listWorktrees, removeWorktree, resolveProject } from "./worktree";

const INHERITED_GIT_ENV_KEYS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_SUPER_PREFIX",
  "GIT_PREFIX",
] as const;

const GIT_SWARM_AUTHOR = {
  GIT_AUTHOR_NAME: "AWP Swarm",
  GIT_AUTHOR_EMAIL: "awp-swarm@local.invalid",
  GIT_COMMITTER_NAME: "AWP Swarm",
  GIT_COMMITTER_EMAIL: "awp-swarm@local.invalid",
} as const;

const MAX_GATE_OUTPUT_BYTES = 128 * 1024;
const MAX_GIT_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_UNTRACKED_LINE_COUNT_BYTES = 512 * 1024;
const DEFAULT_GIT_TIMEOUT_MS = 20_000;

const ORCHESTRATOR_SINGLETON_SYMBOL = Symbol.for("pi-web:swarm-orchestrator-v1");

export type SwarmOrchestratorErrorCode =
  | "invalid-input"
  | "invalid-dag"
  | "cycle-detected"
  | "not-found"
  | "forbidden"
  | "conflict"
  | "not-a-git-repo"
  | "checkpoint-failed"
  | "merge-conflict"
  | "git-error";

export class SwarmOrchestratorError extends Error {
  readonly code: SwarmOrchestratorErrorCode;
  readonly statusCode: number;

  constructor(code: SwarmOrchestratorErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "SwarmOrchestratorError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface SwarmWorkerRunContext {
  swarmId: string;
  board: SwarmBoard;
  worker: SwarmWorker;
  workspaceCwd: string;
  isIsolatedWorktree: boolean;
  prompt: string;
  readOnly?: boolean;
  attempt: number;
  repairFeedback?: string;
  decisionFeedback?: string;
  upstreamSummaries: Array<{
    workerId: string;
    name: string;
    status: SwarmWorkerStatus;
    outcome: SwarmWorkerOutcome;
    summary?: string;
    artifact?: SwarmWorkerArtifact;
    headSha?: string;
    changedFiles?: string[];
  }>;
  signal: AbortSignal;
  store?: SwarmBoardStore;
  spawnDynamicWorker?: (
    swarmId: string,
    parentWorkerId: string,
    input: SpawnDynamicWorkerInput,
  ) => Promise<SwarmWorker>;
  onSessionId: (sessionId: string) => void;
  onDurableBinding?: (binding: { durableSessionId: string; durableConversationId?: number; activeDurableRequestId?: string }) => void;
  onUpdate: (update: { summary?: string; message?: string }) => void;
  onDecisionRequest?: (request: { question: string; options?: string[] }) => Promise<string>;
}

export interface SwarmWorkerRunResult {
  status: "done" | "waiting_decision" | "blocked" | "failed" | "aborted";
  summary?: string;
  error?: string;
  subagentSessionId?: string;
  durableSessionId?: string;
  durableConversationId?: number;
  decision?: { question: string; options?: string[] };
}

export interface SwarmWorkerExecutor {
  runWorker(ctx: SwarmWorkerRunContext): Promise<SwarmWorkerRunResult>;
  steerWorker?(params: {
    swarmId: string;
    worker: SwarmWorker;
    instruction: string;
    subagentSessionId?: string;
  }): Promise<boolean>;
  abortWorker?(params: {
    swarmId: string;
    worker: SwarmWorker;
    subagentSessionId?: string;
  }): Promise<void>;
}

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
}

export interface StartSwarmRunOptions {
  executor?: SwarmWorkerExecutor;
  plannerLlm?: PlannerLlmFn;
  plannerTimeoutMs?: number;
  waitForCompletion?: boolean;
}

export interface MergeSwarmOptions {
  workerId?: string;
  cleanup?: boolean;
  gateCommand?: string;
  gateExpect?: string;
  gateTimeoutMs?: number;
  throwOnConflict?: boolean;
}

export interface IntegrateSwarmBranchesInput {
  repoRoot: string;
  swarmId?: string;
  baseRef?: string;
  branches: Array<{
    workerId: string;
    name?: string;
    branch?: string;
    headSha?: string;
  }>;
  gateCommand?: string;
  gateExpect?: string;
  gateTimeoutMs?: number;
  signal?: AbortSignal;
  nowFn?: () => number;
}

export interface IntegrateSwarmBranchesResult {
  ok: boolean;
  integratedShas: Record<string, string>;
  gateResult?: SwarmGateResult;
  error?: string;
}

export interface MergeSwarmResult {
  checkpointRef?: string;
  merges: SwarmMergeRecord[];
  skipped: Array<{ workerId: string; reason: string }>;
  swarm: SwarmBoard;
  diffs: SwarmWorktreeDiffSummary[];
}

export interface CleanupSwarmOptions {
  workerId?: string;
  force?: boolean;
  deleteBoard?: boolean;
}

export interface CleanupSwarmResult {
  cleanedWorkers: string[];
  errors: Array<{ workerId: string; error: string }>;
  deletedBoard: boolean;
  swarm?: SwarmBoard;
}

interface PendingDecisionWaiter {
  resolve: (answer: string) => void;
  reject: (err: Error) => void;
}

interface ActiveSwarmExecution {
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

interface GitWorkspaceInfo {
  isGitRepo: boolean;
  repoRoot: string | null;
  baseBranch: string | null;
  headCommit: string | null;
}

function buildCleanEnv(extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of INHERITED_GIT_ENV_KEYS) {
    delete env[key];
  }
  env.LC_ALL = "C";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      env[k] = v;
    }
  }
  return env;
}

async function execGit(
  cwd: string,
  args: string[],
  options: {
    timeoutMs?: number;
    allowNonZeroExit?: boolean;
    extraEnv?: Record<string, string>;
  } = {},
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const fullArgs = ["-C", cwd, "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", ...args];

  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("git", fullArgs, {
      env: buildCleanEnv(options.extraEnv),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
    };

    const terminate = () => {
      try { child.kill("SIGTERM"); } catch {}
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try { child.kill("SIGKILL"); } catch {}
        }, 500);
        killTimer.unref?.();
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdoutBytes + chunk.length <= MAX_GIT_OUTPUT_BYTES) {
        stdoutChunks.push(chunk);
        stdoutBytes += chunk.length;
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes + chunk.length <= MAX_GIT_OUTPUT_BYTES) {
        stderrChunks.push(chunk);
        stderrBytes += chunk.length;
      }
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (timedOut) {
        rejectPromise(new SwarmOrchestratorError("git-error", 504, `git ${args[0] ?? ""} 执行超时`));
        return;
      }
      if (code !== 0 && !options.allowNonZeroExit) {
        rejectPromise(
          new SwarmOrchestratorError(
            "git-error",
            500,
            stderr.trim() || `git ${args[0] ?? ""} 退出码 ${code ?? "unknown"}`,
          ),
        );
        return;
      }
      resolvePromise({ exitCode: code, stdout, stderr });
    });
  });
}

export async function inspectGitWorkspace(cwd?: string): Promise<GitWorkspaceInfo> {
  if (!cwd || !cwd.trim() || !existsSync(cwd)) {
    return { isGitRepo: false, repoRoot: null, baseBranch: null, headCommit: null };
  }
  try {
    const topRes = await execGit(cwd, ["rev-parse", "--show-toplevel"], {
      allowNonZeroExit: true,
      timeoutMs: 8_000,
    });
    if (topRes.exitCode !== 0 || !topRes.stdout.trim()) {
      return { isGitRepo: false, repoRoot: null, baseBranch: null, headCommit: null };
    }

    // Worktrees require at least one commit (valid HEAD).
    const headRes = await execGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      allowNonZeroExit: true,
      timeoutMs: 8_000,
    });
    if (headRes.exitCode !== 0 || !headRes.stdout.trim()) {
      return { isGitRepo: false, repoRoot: null, baseBranch: null, headCommit: null };
    }

    const project = await resolveProject(cwd);
    const branchRes = await execGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], {
      allowNonZeroExit: true,
      timeoutMs: 8_000,
    });
    const rawBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : "";
    const baseBranch = rawBranch && rawBranch !== "HEAD" ? rawBranch : project.branch;

    return {
      isGitRepo: true,
      repoRoot: project.isTopLevel ? project.projectRoot : topRes.stdout.trim(),
      baseBranch: baseBranch ?? null,
      headCommit: headRes.stdout.trim(),
    };
  } catch {
    return { isGitRepo: false, repoRoot: null, baseBranch: null, headCommit: null };
  }
}

/**
 * Validate worker DAG: unique ids/names, valid dependency targets, no self-dependencies,
 * and strict cycle rejection via 3-color DFS.
 */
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

  // 0 = unvisited, 1 = visiting (on current recursion stack), 2 = visited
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
      task: `${goal}\n（负责模块：${name}）`,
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

function matchesGateExpect(output: string, expect: string | undefined): boolean {
  if (!expect || !expect.trim()) return true;
  const trimmed = expect.trim();
  const regexMatch = /^\/(.+)\/([gimsuy]*)$/.exec(trimmed);
  if (regexMatch) {
    try {
      return new RegExp(regexMatch[1], regexMatch[2]).test(output);
    } catch {
      return output.includes(trimmed);
    }
  }
  return output.includes(trimmed);
}

/**
 * Execute an objective shell verification gate inside the worker workspace
 * with timeout, abort cancellation, output capping, and path/secret redaction.
 */
export async function runShellGate(options: {
  cwd: string;
  command: string;
  expect?: string;
  timeoutMs?: number;
  attempt?: number;
  signal?: AbortSignal;
  redactPaths?: readonly string[];
}): Promise<SwarmGateResult> {
  const startedAt = Date.now();
  const attempt = options.attempt ?? 1;
  const timeoutMs = Math.max(500, Math.floor(options.timeoutMs ?? SWARM_DEFAULT_GATE_TIMEOUT_MS));
  const redactPaths = [...(options.redactPaths ?? []), options.cwd];
  const shell = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
  const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", options.command] : ["-c", options.command];

  return await new Promise<SwarmGateResult>((resolvePromise) => {
    const isPosix = process.platform !== "win32";
    const child = spawn(shell, shellArgs, {
      cwd: options.cwd,
      env: buildCleanEnv(),
      stdio: ["ignore", "pipe", "pipe"],
      detached: isPosix,
      windowsHide: true,
    });

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const killTree = (sig: NodeJS.Signals) => {
      if (isPosix && typeof child.pid === "number" && child.pid > 0) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          // Fall through to direct child kill.
        }
      }
      try { child.kill(sig); } catch {}
    };

    const terminate = () => {
      killTree("SIGTERM");
      if (!killTimer) {
        killTimer = setTimeout(() => {
          killTree("SIGKILL");
        }, 500);
        killTimer.unref?.();
      }
    };

    const onAbort = () => {
      aborted = true;
      terminate();
    };
    if (options.signal?.aborted) {
      onAbort();
    } else {
      options.signal?.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref?.();

    const collect = (chunk: Buffer) => {
      if (totalBytes >= MAX_GATE_OUTPUT_BYTES) return;
      const slice = totalBytes + chunk.length > MAX_GATE_OUTPUT_BYTES
        ? chunk.subarray(0, MAX_GATE_OUTPUT_BYTES - totalBytes)
        : chunk;
      chunks.push(slice);
      totalBytes += slice.length;
    };

    child.stdout.on("data", collect);
    child.stderr.on("data", collect);

    const finalize = (exitCode: number | null, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", onAbort);

      const rawOutput = Buffer.concat(chunks).toString("utf8");
      const combined = spawnError ? `${rawOutput}\n${spawnError.message}`.trim() : rawOutput;
      const expectOk = matchesGateExpect(combined, options.expect);
      const passed = !spawnError && !timedOut && !aborted && exitCode === 0 && expectOk;
      const durationMs = Math.max(0, Date.now() - startedAt);
      const checkedAt = new Date().toISOString();

      const sanitizedExcerpt = sanitizeSwarmText(combined.slice(-3000), {
        maxChars: 1200,
        redactPaths,
      });

      let errorSummary: string | undefined;
      if (!passed) {
        if (aborted) {
          errorSummary = "门禁校验已中止";
        } else if (timedOut) {
          errorSummary = `门禁命令执行超时（>${timeoutMs}ms）`;
        } else if (spawnError) {
          errorSummary = sanitizeSwarmText(`无法启动门禁命令：${spawnError.message}`, {
            maxChars: 300,
            redactPaths,
            preserveNewlines: false,
          });
        } else if (exitCode !== 0) {
          const tailLine = sanitizedExcerpt
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(-1)[0];
          errorSummary = tailLine
            ? `门禁退出码 ${exitCode}：${tailLine}`
            : `门禁命令退出码非零（${exitCode ?? "unknown"}）`;
        } else if (!expectOk) {
          errorSummary = `门禁输出未满足预期断言：${options.expect}`;
        }
      }

      resolvePromise({
        status: passed ? "passed" : "failed",
        command: sanitizeSwarmText(options.command, {
          maxChars: 1024,
          redactPaths,
          preserveNewlines: false,
        }),
        ...(options.expect ? { expect: options.expect } : {}),
        exitCode,
        passed,
        attempt,
        ...(timedOut ? { timedOut: true } : {}),
        ...(sanitizedExcerpt ? { outputExcerpt: sanitizedExcerpt } : {}),
        ...(errorSummary ? { errorSummary } : {}),
        checkedAt,
        durationMs,
      });
    };

    child.on("error", (err) => finalize(null, err));
    child.on("close", (code) => finalize(code));
  });
}

export function parseNeedDecisionMarker(text: string): { question: string; options?: string[] } | null {
  if (typeof text !== "string" || !text.trim()) return null;
  const markerMatch = /(?:^|\r?\n)[ \t]*\[need_decision\](?=[ \t]*(?:\r?\n|$|\{|```|question|问题))/im.exec(text);
  if (!markerMatch) return null;

  const tail = text.slice(markerMatch.index + markerMatch[0].length).trim();
  if (!tail) {
    return { question: "Worker 请求人工决策拍板" };
  }

  const fenceJson = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(tail);
  const jsonCandidate = fenceJson?.[1]?.trim() ?? (tail.startsWith("{") ? tail : "");
  if (jsonCandidate) {
    const endBrace = jsonCandidate.lastIndexOf("}");
    const slice = endBrace >= 0 ? jsonCandidate.slice(0, endBrace + 1) : jsonCandidate;
    try {
      const parsed = JSON.parse(slice) as { question?: unknown; options?: unknown };
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const question = typeof parsed.question === "string" && parsed.question.trim()
          ? parsed.question.trim()
          : "Worker 请求人工决策拍板";
        const options = Array.isArray(parsed.options)
          ? parsed.options.map((o) => String(o).trim()).filter(Boolean)
          : undefined;
        return { question, ...(options && options.length > 0 ? { options } : {}) };
      }
    } catch {
      // Fall back to line-based parsing.
    }
  }

  const lines = tail.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let question = "";
  const options: string[] = [];
  for (const line of lines) {
    const qMatch = /^(?:question|问题)\s*[:：]\s*(.+)$/i.exec(line);
    if (qMatch) {
      question = qMatch[1].trim();
      continue;
    }
    const optInline = /^(?:options|选项)\s*[:：]\s*(.+)$/i.exec(line);
    if (optInline) {
      for (const item of optInline[1].split(/[,|，/]+/).map((s) => s.trim()).filter(Boolean)) {
        options.push(item);
      }
      continue;
    }
    const bullet = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(line);
    if (bullet && question) {
      options.push(bullet[1].trim());
      continue;
    }
    if (!question) question = line;
  }

  return {
    question: question || "Worker 请求人工决策拍板",
    ...(options.length > 0 ? { options } : {}),
  };
}

export function isSwarmWorkerReadOnly(
  worker: Pick<SwarmWorker, "id" | "name" | "role" | "rolePreset" | "profile">,
  customProfile?: Pick<SubagentProfile, "tools">,
): boolean {
  const preset =
    getBuiltinRolePreset(worker.rolePreset)
    ?? getBuiltinRolePreset(worker.profile)
    ?? getBuiltinRolePreset(worker.role)
    ?? getBuiltinRolePreset(worker.name);
  if (preset?.readOnly) return true;
  if (customProfile?.tools && customProfile.tools.length > 0) {
    const hasWriteTool = customProfile.tools.some((toolName) => toolName === "write" || toolName === "edit");
    if (!hasWriteTool) return true;
  }
  return false;
}

function buildWorkerPrompt(params: {
  board: SwarmBoard;
  worker: SwarmWorker;
  attempt: number;
  readOnly?: boolean;
  supportsSwarmTools?: boolean;
  repairFeedback?: string;
  decisionFeedback?: string;
  roleSystemPrompt?: string;
  upstreamSummaries: SwarmWorkerRunContext["upstreamSummaries"];
  steerMessages: SwarmMessage[];
}): string {
  const preset =
    getBuiltinRolePreset(params.worker.rolePreset)
    ?? getBuiltinRolePreset(params.worker.profile)
    ?? getBuiltinRolePreset(params.worker.role)
    ?? getBuiltinRolePreset(params.worker.name);
  const roleGuidance = params.roleSystemPrompt?.trim() || preset?.systemPrompt;
  const sections: string[] = [
    `[AWP Swarm 协作任务]`,
    `Swarm ID: ${params.board.id}`,
    `全局目标: ${params.board.goal}`,
    `你的角色: ${params.worker.name} (${params.worker.role})`,
    `你的任务: ${params.worker.task}`,
  ];

  if (roleGuidance) {
    sections.push(`角色约束与职责说明:\n${roleGuidance}`);
  }
  if (params.supportsSwarmTools !== false) {
    const toolLines = [
      "原生协作工具: 可调用 `swarm_read_board` 读取团队成员进度与共享消息板，可调用 `swarm_post_message` 向消息板发送状态同步、交接或请示消息。",
    ];
    if (!params.readOnly) {
      toolLines.push(
        "动态派生能力: 若任务需拆分给辅助节点并行或接力处理，可调用 `swarm_spawn_worker` 动态派生新的协作 Worker 加入当前 Swarm。",
      );
    }
    sections.push(toolLines.join("\n"));
  }
  sections.push(
    `遇阻请示协议: 若遇到必须由人类拍板的架构分歧或高风险不确定项，可输出 [need_decision] 后接 JSON（{"question":"问题","options":["选项A","选项B"]}）并暂停等待决策。`,
  );

  if (params.upstreamSummaries.length > 0) {
    sections.push(
      "前置依赖结果:\n"
        + params.upstreamSummaries
          .map((u) => `- ${u.name}: status=${u.status}, outcome=${u.outcome}${u.headSha ? `, headSha=${u.headSha}` : ""}${u.changedFiles && u.changedFiles.length > 0 ? `, changedFiles=[${u.changedFiles.join(", ")}]` : ""}${u.summary ? ` | ${u.summary}` : ""}`)
          .join("\n"),
    );
  }

  if (params.steerMessages.length > 0) {
    sections.push(
      "协调者/用户纠偏记录:\n"
        + params.steerMessages.map((m) => `- #${m.seq} (${m.from}): ${m.text}`).join("\n"),
    );
  }

  if (params.worker.gateCommand) {
    sections.push(
      `客观门禁命令: ${params.worker.gateCommand}${params.worker.gateExpect ? ` (预期输出断言: ${params.worker.gateExpect})` : ""}`,
    );
  }

  if (params.decisionFeedback) {
    sections.push(`[人类拍板结论]\n${params.decisionFeedback}`);
  }

  if (params.attempt > 1 && params.repairFeedback) {
    sections.push(
      `[自动定向修复 1/1]\n上一轮执行完成后客观门禁校验未通过，请针对以下失败原因修复工作区后输出简要结论：\n${params.repairFeedback}`,
    );
  }

  return sections.join("\n\n");
}

/**
 * Default executor bridging Swarm workers to AWP's existing Pi Coding Agent
 * subagent session runtime (`lib/rpc-manager.ts`). Loaded lazily so unit tests
 * with injected executors avoid pulling in heavy runtime side effects.
 */
export interface DefaultAwpSubagentExecutorDeps {
  loadRpcModule?: () => Promise<{
    getRpcSession: typeof import("./rpc-manager").getRpcSession;
    startRpcSession: typeof import("./rpc-manager").startRpcSession;
    steerSubagent: typeof import("./rpc-manager").steerSubagent;
    abortSubagent: typeof import("./rpc-manager").abortSubagent;
  }>;
  loadSessionReader?: () => Promise<{
    resolveSessionPath: typeof import("./session-reader").resolveSessionPath;
  }>;
  loadSdk?: () => Promise<typeof import("@earendil-works/pi-coding-agent")>;
  resolveSubagentProfileFn?: (cwd: string, name: string) => SubagentProfile | undefined;
  getDurableClient?: () => DurableWorkerClient;
  store?: SwarmBoardStore;
  spawnDynamicWorker?: (
    swarmId: string,
    parentWorkerId: string,
    input: SpawnDynamicWorkerInput,
  ) => Promise<SwarmWorker>;
}

interface ModelRuntimeLike {
  getModel?: (providerId: string, modelId: string) => unknown;
  getAvailableSnapshot?: () => readonly unknown[];
  getAvailable?: () => Promise<readonly unknown[]>;
  getModels?: () => readonly unknown[];
}

interface SettingsManagerLike {
  getDefaultProvider?: () => string | undefined;
  getDefaultModel?: () => string | undefined;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function extractAssistantMessageText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const b = block as { type?: unknown; text?: unknown };
      return b.type === "text" && typeof b.text === "string" ? b.text : "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
}

async function resolveWorkerDefaultModel(
  parentModel: unknown,
  modelRuntime: ModelRuntimeLike | undefined,
  settingsManager: SettingsManagerLike | undefined,
): Promise<unknown> {
  if (parentModel) return parentModel;
  if (!modelRuntime) return undefined;

  const defaultProvider = settingsManager?.getDefaultProvider?.();
  const defaultModel = settingsManager?.getDefaultModel?.();
  if (defaultProvider && defaultModel && typeof modelRuntime.getModel === "function") {
    const configured = modelRuntime.getModel(defaultProvider, defaultModel);
    if (configured) return configured;
  }

  if (typeof modelRuntime.getAvailableSnapshot === "function") {
    const snap = modelRuntime.getAvailableSnapshot();
    if (Array.isArray(snap) && snap.length > 0 && snap[0]) return snap[0];
  }

  if (typeof modelRuntime.getAvailable === "function") {
    const available = await modelRuntime.getAvailable().catch(() => []);
    if (Array.isArray(available) && available.length > 0 && available[0]) return available[0];
  }

  if (typeof modelRuntime.getModels === "function") {
    const all = modelRuntime.getModels();
    if (Array.isArray(all) && all.length > 0 && all[0]) return all[0];
  }

  return undefined;
}

function resolveProfileModel(
  spec: string | undefined,
  modelRuntime: ModelRuntimeLike | undefined,
): unknown {
  if (!spec?.trim() || !modelRuntime) return undefined;
  const clean = spec.trim();
  const slash = clean.indexOf("/");
  if (slash > 0 && typeof modelRuntime.getModel === "function") {
    const m = modelRuntime.getModel(clean.slice(0, slash), clean.slice(slash + 1));
    if (m) return m;
  }
  if (typeof modelRuntime.getModels === "function") {
    const all = modelRuntime.getModels() as Array<{ id?: string; provider?: string }>;
    const found = all.find((m) => m?.id === clean || `${m?.provider}/${m?.id}` === clean);
    if (found) return found;
  }
  return undefined;
}

function parseDurableModelSpec(
  spec: string | undefined,
): { provider: string; modelId: string } | undefined {
  if (!spec?.trim()) return undefined;
  const clean = spec.trim();
  const slash = clean.indexOf("/");
  if (slash <= 0 || slash === clean.length - 1) return undefined;
  return { provider: clean.slice(0, slash), modelId: clean.slice(slash + 1) };
}

function extractDurableAssistantOutcome(
  entries: ReadonlyArray<{ id: number; kind?: string; model?: Array<Record<string, unknown>> }>,
  afterEntryId: number,
): {
  hasNewAssistantEntry: boolean;
  text: string;
  stopReason?: string;
  errorMessage?: string;
} {
  let hasNewAssistantEntry = false;
  let text = "";
  let stopReason: string | undefined;
  let errorMessage: string | undefined;

  const sorted = [...entries].sort((a, b) => a.id - b.id);
  for (const entry of sorted) {
    if (entry.id <= afterEntryId) continue;
    const msg = entry.model?.[0];
    if (!msg || typeof msg !== "object") continue;
    if (entry.kind === "pi.assistant" || msg.role === "assistant") {
      hasNewAssistantEntry = true;
      const extracted = extractAssistantMessageText(msg);
      if (extracted) text = extracted;
      if (typeof msg.stopReason === "string") stopReason = msg.stopReason;
      if (typeof msg.errorMessage === "string" && msg.errorMessage.trim()) {
        errorMessage = msg.errorMessage.trim();
      }
    }
  }
  return { hasNewAssistantEntry, text, stopReason, errorMessage };
}

export function createDefaultAwpSubagentExecutor(
  deps: DefaultAwpSubagentExecutorDeps = {},
): SwarmWorkerExecutor {
  const liveSessions = new Map<string, { steer(msg: string): Promise<void>; abort(): Promise<void> }>();
  const loadRpcModule = deps.loadRpcModule ?? (() => import("./rpc-manager"));
  const loadSessionReader = deps.loadSessionReader ?? (() => import("./session-reader"));
  const loadSdk = deps.loadSdk ?? (() => import("@earendil-works/pi-coding-agent"));
  const getDurableClient = deps.getDurableClient ?? (() => getDurableWorkerClient());
  const resolveProfile = deps.resolveSubagentProfileFn ?? ((cwd: string, name: string) => {
    try {
      return resolveSubagentProfile(cwd, name);
    } catch {
      return undefined;
    }
  });

  async function runDurableWorker(
    ctx: SwarmWorkerRunContext,
    roleSystemPrompt: string | undefined,
    customProfile: SubagentProfile | undefined,
  ): Promise<SwarmWorkerRunResult> {
    const durableSessionId =
      ctx.worker.durableSessionId?.trim() || `swarm:${ctx.swarmId}:${ctx.worker.id}`;
    ctx.onDurableBinding?.({ durableSessionId });

    const client = getDurableClient();
    if (!client.isEnabled()) {
      return {
        status: "failed",
        durableSessionId,
        error: "Durable Sidecar 后端已被禁用（PI_WEB_DURABLE_BACKEND=journal-rpc），无法执行持久化 Worker，请启用 Sidecar 或切换常规子代理。",
      };
    }

    const sidecarStatus = await client.ensureRunning();
    if (!sidecarStatus.running || !sidecarStatus.healthy) {
      return {
        status: "failed",
        durableSessionId,
        error: `Durable Sidecar 不可用（${sidecarStatus.reason || "服务未就绪"}），请检查 Sidecar 状态或改用常规子代理模式。`,
      };
    }

    if (ctx.signal.aborted) {
      return { status: "aborted", durableSessionId };
    }

    const explicitNonBuiltinProfileName =
      ctx.worker.profile && !getBuiltinRolePreset(ctx.worker.profile)
        ? ctx.worker.profile
        : undefined;
    const explicitModelSpec =
      ctx.worker.model || (explicitNonBuiltinProfileName ? customProfile?.model : undefined);
    let modelSpec = parseDurableModelSpec(explicitModelSpec);
    if (!modelSpec && ctx.board.parentSessionId) {
      try {
        const rpcMod = await loadRpcModule();
        const parent = rpcMod.getRpcSession(ctx.board.parentSessionId);
        const parentModel = parent?.isAlive()
          ? (parent.inner.model as { provider?: unknown; id?: unknown } | undefined)
          : undefined;
        if (
          parentModel
          && typeof parentModel.provider === "string"
          && typeof parentModel.id === "string"
          && parentModel.provider.trim()
          && parentModel.id.trim()
        ) {
          modelSpec = { provider: parentModel.provider.trim(), modelId: parentModel.id.trim() };
        }
      } catch {
        // Best-effort parent model hint only.
      }
    }

    const instructionsParts = [
      `[AWP Swarm Durable Worker] Swarm=${ctx.swarmId} Worker=@${ctx.worker.name} (${ctx.worker.role})`,
      roleSystemPrompt?.trim() || "",
    ].filter(Boolean);
    const instructions = instructionsParts.join("\n\n");

    const attemptTag = ctx.attempt === 1 && !ctx.repairFeedback && !ctx.decisionFeedback && ctx.worker.activeDurableRequestId
      ? ctx.worker.activeDurableRequestId
      : `swarm:${ctx.swarmId}:${ctx.worker.id}:a${ctx.attempt}${ctx.repairFeedback ? ":fix" : ""}${ctx.decisionFeedback ? `:dec${Date.now()}` : ""}`;

    const subStatus = await client.getSubmissionStatus?.(attemptTag, durableSessionId).catch(() => null);
    if (subStatus?.found && subStatus.settled) {
      const settledConvId = typeof subStatus.conversationId === "number"
        ? subStatus.conversationId
        : ctx.worker.durableConversationId;
      ctx.onDurableBinding?.({
        durableSessionId,
        ...(typeof settledConvId === "number" ? { durableConversationId: settledConvId } : {}),
        activeDurableRequestId: attemptTag,
      });
      const failedStatus = subStatus.status === "failed" || subStatus.status === "aborted" || subStatus.status === "cancelled";
      if (failedStatus) {
        return {
          status: subStatus.status === "aborted" || subStatus.status === "cancelled" ? "aborted" : "failed",
          durableSessionId,
          ...(typeof settledConvId === "number" ? { durableConversationId: settledConvId } : {}),
          error: `Sidecar 离线期间任务以 ${subStatus.status} 结束（未重复重跑）`,
        };
      }
      return {
        status: "done",
        durableSessionId,
        ...(typeof settledConvId === "number" ? { durableConversationId: settledConvId } : {}),
        summary: subStatus.assistantText?.trim() || "Durable Worker 已在离线期间完成执行",
      };
    }

    const prevState = await client.getConversationState(durableSessionId).catch(() => null);
    const canAttachExistingActive = Boolean(
      (subStatus?.found && subStatus.active)
      || (
        ctx.worker.durableSessionId
        && prevState?.exists
        && prevState.active
        && typeof prevState.conversationId === "number"
        && ctx.attempt === 1
        && !ctx.repairFeedback
        && !ctx.decisionFeedback
      ),
    );

    let conversationId: number | undefined =
      typeof subStatus?.conversationId === "number"
        ? subStatus.conversationId
        : (typeof prevState?.conversationId === "number" ? prevState.conversationId : ctx.worker.durableConversationId);
    let baselineEntryId = prevState?.exists ? (prevState.latestEntryId ?? 0) : 0;
    let initialSawActive = false;

    if (canAttachExistingActive && typeof conversationId === "number") {
      baselineEntryId = 0;
      initialSawActive = true;
      ctx.onDurableBinding?.({ durableSessionId, durableConversationId: conversationId, activeDurableRequestId: attemptTag });
    } else {
      ctx.onDurableBinding?.({ durableSessionId, activeDurableRequestId: attemptTag });
      const submitted = await client.submit({
        sessionId: durableSessionId,
        prompt: ctx.prompt,
        cwd: ctx.workspaceCwd,
        requestId: attemptTag,
        whenBusy: "followUp",
        ...(ctx.readOnly ? { readOnly: true } : {}),
        ...(modelSpec ? { model: modelSpec } : {}),
        ...(instructions ? { instructions } : {}),
      });
      if (!submitted.ok) {
        return {
          status: "failed",
          durableSessionId,
          error: `Durable Sidecar 提交失败（${submitted.reason || "Sidecar 暂不可用"}），已阻断当前持久化任务。`,
        };
      }
      conversationId = submitted.conversationId;
      baselineEntryId = Math.max(baselineEntryId, submitted.baselineEntryId ?? 0);
      ctx.onDurableBinding?.({ durableSessionId, durableConversationId: conversationId, activeDurableRequestId: attemptTag });
    }

    return await new Promise<SwarmWorkerRunResult>((resolveResult) => {
      let sawActive = initialSawActive;
      let hasNewAssistantEntry = false;
      let latestAssistantText = "";
      let lastEmittedAssistantText = "";
      let latestStopReason: string | undefined;
      let latestErrorMessage: string | undefined;
      let latestRunFailure: { reason: string; detail?: string } | null = null;
      let lastSeenEntryId = baselineEntryId;
      let lastToolNamesKey = "";
      let lastToolUpdateAt = 0;
      let lastToolProgressSummary = "";
      const completedToolCallIds = new Set<string>();
      let settled = false;
      let subscription: DurableWorkerEventSubscription | null = null;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let abortGraceTimer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (abortGraceTimer) {
          clearTimeout(abortGraceTimer);
          abortGraceTimer = null;
        }
        ctx.signal.removeEventListener("abort", onAbort);
        if (subscription) {
          try {
            subscription.close();
          } catch {}
          subscription = null;
        }
      };

      const finish = (result: SwarmWorkerRunResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveResult(result);
      };

      const evaluateCompletion = (isActive: boolean) => {
        if (settled) return;
        if (isActive) {
          sawActive = true;
          return;
        }
        if (!sawActive && !hasNewAssistantEntry && !latestRunFailure) {
          return;
        }
        if (ctx.signal.aborted || latestRunFailure?.reason === "aborted" || latestStopReason === "aborted") {
          if (latestAssistantText) ctx.onUpdate?.({ summary: latestAssistantText });
          finish({
            status: "aborted",
            durableSessionId,
            ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
            ...(latestAssistantText ? { summary: latestAssistantText } : {}),
          });
          return;
        }
        if (latestRunFailure) {
          finish({
            status: "failed",
            durableSessionId,
            ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
            error: latestRunFailure.detail || latestRunFailure.reason || "Durable Sidecar 任务执行失败",
          });
          return;
        }
        if (latestStopReason === "error" || latestErrorMessage) {
          finish({
            status: "failed",
            durableSessionId,
            ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
            error: latestErrorMessage || "Durable Sidecar 模型调用失败",
          });
          return;
        }
        if (!latestAssistantText) {
          finish({
            status: "failed",
            durableSessionId,
            ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
            error: "Durable Sidecar 未返回有效文本输出",
          });
          return;
        }
        ctx.onUpdate?.({ summary: latestAssistantText });
        finish({
          status: "done",
          durableSessionId,
          ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
          summary: latestAssistantText,
        });
      };

      const applyView = (view: DurableConversationStreamView | DurableConversationStateResponse) => {
        if (settled) return;
        if (typeof view.conversationId === "number" && view.conversationId > 0 && view.conversationId !== conversationId) {
          conversationId = view.conversationId;
          ctx.onDurableBinding?.({ durableSessionId, durableConversationId: conversationId });
        }
        const entries = Array.isArray(view.entries) ? view.entries : [];
        const parsed = extractDurableAssistantOutcome(entries, baselineEntryId);
        if (parsed.hasNewAssistantEntry) hasNewAssistantEntry = true;
        if (parsed.text) {
          latestAssistantText = parsed.text;
          if (parsed.text !== lastEmittedAssistantText) {
            lastEmittedAssistantText = parsed.text;
            ctx.onUpdate?.({ summary: parsed.text });
          }
        }
        if (parsed.stopReason) latestStopReason = parsed.stopReason;
        if (parsed.errorMessage) latestErrorMessage = parsed.errorMessage;
        for (const entry of entries) {
          if (typeof entry.id === "number" && entry.id > lastSeenEntryId) {
            lastSeenEntryId = entry.id;
          }
          if (typeof entry.id === "number" && entry.id > baselineEntryId) {
            const msg = entry.model?.[0];
            if (msg && typeof msg === "object" && (entry.kind === "pi.toolResult" || msg.role === "toolResult")) {
              const callId = typeof msg.toolCallId === "string" && msg.toolCallId.trim()
                ? msg.toolCallId.trim()
                : `entry:${entry.id}`;
              completedToolCallIds.add(callId);
            }
          }
        }
        if (typeof view.latestEntryId === "number" && view.latestEntryId > lastSeenEntryId) {
          lastSeenEntryId = view.latestEntryId;
        }

        const partialGen = view.live?.generation?.message;
        let emittedPartialThisView = false;
        if (partialGen && typeof partialGen === "object") {
          const partialText = extractAssistantMessageText(partialGen);
          if (partialText && partialText !== latestAssistantText) {
            latestAssistantText = partialText;
            lastEmittedAssistantText = partialText;
            emittedPartialThisView = true;
            ctx.onUpdate?.({ summary: partialText });
          }
        }

        const failure = view.runFailure ?? view.live?.runFailure ?? null;
        if (failure) {
          latestRunFailure = { reason: failure.reason, detail: failure.detail };
        }

        const isActive = Boolean(view.active || view.live?.run);
        if (isActive && !emittedPartialThisView) {
          type RawToolSlot = { callId?: unknown; name?: unknown; status?: unknown; summary?: unknown };
          const liveObj = view.live && typeof view.live === "object"
            ? (view.live as DurableLiveState & { toolSlots?: RawToolSlot[] })
            : null;
          const topSlots: RawToolSlot[] = Array.isArray(liveObj?.tools)
            ? liveObj.tools
            : Array.isArray(liveObj?.toolSlots)
              ? liveObj.toolSlots
              : [];
          const nestedSlots: RawToolSlot[] = Array.isArray(liveObj?.nestedTools)
            ? liveObj.nestedTools
            : [];
          const allSlots = [...topSlots, ...nestedSlots];
          const seenSlotCallIds = new Set<string>();
          const activeToolNames: string[] = [];
          let anonymousDoneCount = 0;

          for (const slot of allSlots) {
            if (!slot || typeof slot !== "object") continue;
            const callId = typeof slot.callId === "string" && slot.callId.trim() ? slot.callId.trim() : "";
            if (callId) {
              if (seenSlotCallIds.has(callId)) continue;
              seenSlotCallIds.add(callId);
            }
            const name = typeof slot.name === "string" && slot.name.trim() ? slot.name.trim() : "";
            const status = typeof slot.status === "string" ? slot.status : "";
            const isSlotDone = status === "done" || Boolean(slot.summary);
            if (isSlotDone) {
              if (callId) completedToolCallIds.add(callId);
              else anonymousDoneCount += 1;
            } else if (name && !activeToolNames.includes(name)) {
              activeToolNames.push(name);
            }
          }

          const completedCount = completedToolCallIds.size + anonymousDoneCount;
          if (activeToolNames.length > 0) {
            const namesKey = activeToolNames.join(", ");
            const progressSummary = completedCount > 0
              ? `执行工具：${namesKey}（已完成 ${completedCount} 步）`
              : `执行工具：${namesKey}`;
            const now = Date.now();
            const namesChanged = namesKey !== lastToolNamesKey;
            const intervalElapsed = now - lastToolUpdateAt >= 1500;
            if ((namesChanged || intervalElapsed) && progressSummary !== lastToolProgressSummary) {
              lastToolNamesKey = namesKey;
              lastToolUpdateAt = now;
              lastToolProgressSummary = progressSummary;
              ctx.onUpdate?.({ summary: progressSummary });
            }
          } else if (completedCount > 0) {
            const progressSummary = `已完成 ${completedCount} 步工具调用`;
            const now = Date.now();
            const intervalElapsed = now - lastToolUpdateAt >= 1500;
            if ((intervalElapsed || !lastToolProgressSummary) && progressSummary !== lastToolProgressSummary) {
              lastToolNamesKey = "";
              lastToolUpdateAt = now;
              lastToolProgressSummary = progressSummary;
              ctx.onUpdate?.({ summary: progressSummary });
            }
          }
        }

        evaluateCompletion(isActive);
      };

      const startPollingFallback = () => {
        if (settled || pollTimer) return;
        const pollOnce = async () => {
          if (settled) return;
          const state = await client.getConversationState(durableSessionId, lastSeenEntryId).catch(() => null);
          if (!state || settled) return;
          applyView(state);
        };
        void pollOnce();
        pollTimer = setInterval(() => {
          void pollOnce();
        }, 120);
        pollTimer.unref?.();
      };

      const onAbort = () => {
        if (settled) return;
        void client
          .abort({
            sessionId: durableSessionId,
            ...(typeof conversationId === "number" ? { conversationId } : {}),
          })
          .catch(() => {});
        abortGraceTimer = setTimeout(() => {
          finish({
            status: "aborted",
            durableSessionId,
            ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
            ...(latestAssistantText ? { summary: latestAssistantText } : {}),
          });
        }, 400);
        abortGraceTimer.unref?.();
      };

      ctx.signal.addEventListener("abort", onAbort, { once: true });

      void client
        .subscribeConversationStream(
          durableSessionId,
          (view) => applyView(view),
          {
            afterEntryId: baselineEntryId,
            onError: () => {
              startPollingFallback();
            },
            onEnd: () => {
              if (!settled) {
                startPollingFallback();
              }
            },
          },
        )
        .then((sub) => {
          if (settled) {
            sub?.close();
            return;
          }
          if (!sub) {
            startPollingFallback();
            return;
          }
          subscription = sub;
        })
        .catch(() => {
          startPollingFallback();
        });
    });
  }

  return {
    async runWorker(ctx) {
      const profileLookupName = ctx.worker.profile || ctx.worker.rolePreset || "";
      const customProfile = profileLookupName ? resolveProfile(ctx.workspaceCwd, profileLookupName) : undefined;
      const rolePreset =
        getBuiltinRolePreset(ctx.worker.rolePreset)
        ?? getBuiltinRolePreset(ctx.worker.profile)
        ?? getBuiltinRolePreset(ctx.worker.role)
        ?? getBuiltinRolePreset(ctx.worker.name);
      const roleSystemPrompt = customProfile?.systemPrompt?.trim() || rolePreset?.systemPrompt;
      const backend = ctx.worker.executionBackend ?? ctx.board.executionBackend ?? "subagent";

      if (backend === "durable") {
        return await runDurableWorker(ctx, roleSystemPrompt, customProfile);
      }
      const parentSessionId = ctx.board.parentSessionId;
      if (!parentSessionId) {
        return {
          status: "failed",
          error: "未绑定活跃父会话，无法派生默认 Pi 子代理（请从会话中启动或使用自定义执行器）",
        };
      }

      const rpcMod = await loadRpcModule();
      let parent = rpcMod.getRpcSession(parentSessionId);
      if (!parent?.isAlive()) {
        try {
          const sessionReader = await loadSessionReader();
          const sessionFile = await sessionReader.resolveSessionPath(parentSessionId).catch(() => null);
          const startFn = rpcMod.startRpcSession as unknown as (
            ...args: unknown[]
          ) => Promise<{ session?: typeof parent } | typeof parent | undefined>;
          let wakeResult: { session?: typeof parent } | typeof parent | undefined;
          if (sessionFile) {
            wakeResult = await startFn(parentSessionId, sessionFile, undefined);
          } else if (rpcMod.startRpcSession.length <= 1) {
            wakeResult = await startFn(parentSessionId);
          } else if (ctx.workspaceCwd) {
            wakeResult = await startFn(
              parentSessionId,
              "",
              ctx.workspaceCwd,
              UUID_PATTERN.test(parentSessionId) ? { newSessionId: parentSessionId } : undefined,
            );
          } else {
            throw new Error("未找到父会话持久化文件且缺少工作区目录");
          }
          parent = (
            wakeResult && typeof wakeResult === "object" && "session" in wakeResult
              ? wakeResult.session
              : (wakeResult as typeof parent)
          ) ?? rpcMod.getRpcSession(parentSessionId);
        } catch (wakeError) {
          return {
            status: "failed",
            error: `父会话当前未处于活跃状态且自动唤醒失败：${wakeError instanceof Error ? wakeError.message : String(wakeError)}`,
          };
        }
      }
      if (!parent?.isAlive()) {
        return {
          status: "failed",
          error: "父会话当前未处于活跃状态，无法派生子代理",
        };
      }

      const roleTools = customProfile?.tools?.length
        ? [...customProfile.tools]
        : rolePreset?.readOnly && rolePreset.tools?.length
          ? [...rolePreset.tools]
          : undefined;
      const readOnlyWorker = isSwarmWorkerReadOnly(ctx.worker, customProfile);
      const effectiveTools = mergeSwarmToolsIntoAllowlist(roleTools, readOnlyWorker);
      const swarmTools = createSwarmWorkerTools({
        swarmId: ctx.swarmId,
        workerId: ctx.worker.id,
        workerName: ctx.worker.name,
        readOnly: readOnlyWorker,
        store: ctx.store ?? deps.store ?? getSwarmBoardStore(),
        spawnDynamicWorker: readOnlyWorker ? undefined : (ctx.spawnDynamicWorker ?? deps.spawnDynamicWorker),
        redactPaths: [ctx.workspaceCwd],
      });

      const sdk = await loadSdk();
      const agentDir = sdk.getAgentDir();
      const parentModelRuntime = (parent.inner as unknown as { modelRuntime?: unknown }).modelRuntime;
      const settingsManager = sdk.SettingsManager.create(ctx.workspaceCwd, agentDir);
      const services = await sdk.createAgentSessionServices({
        cwd: ctx.workspaceCwd,
        agentDir,
        modelRuntime: parentModelRuntime as never,
        settingsManager,
        resourceLoaderOptions: {
          noExtensions: false,
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
          ...(roleSystemPrompt ? { appendSystemPrompt: [roleSystemPrompt] } : {}),
        },
      });

      const runtimeForModels = (services.modelRuntime ?? parentModelRuntime) as ModelRuntimeLike | undefined;
      const explicitNonBuiltinProfileName =
        ctx.worker.profile && !getBuiltinRolePreset(ctx.worker.profile)
          ? ctx.worker.profile
          : undefined;
      const explicitModelSpec =
        ctx.worker.model || (explicitNonBuiltinProfileName ? customProfile?.model : undefined);
      const profileModel = resolveProfileModel(explicitModelSpec, runtimeForModels);
      const resolvedModel = await resolveWorkerDefaultModel(
        profileModel ?? parent.inner.model,
        runtimeForModels,
        settingsManager as unknown as SettingsManagerLike,
      );
      if (!resolvedModel) {
        return {
          status: "failed",
          error: "未找到可用默认模型（父会话模型为空且 modelRuntime 无可用模型）",
        };
      }

      const sessionManager = sdk.SessionManager.create(ctx.workspaceCwd, undefined, {
        parentSession: parent.sessionFile || undefined,
      });
      const { session: childSession } = await sdk.createAgentSessionFromServices({
        services,
        sessionManager,
        model: resolvedModel as never,
        ...(effectiveTools ? { tools: effectiveTools } : {}),
        customTools: swarmTools,
      });

      const subagentSessionId = childSession.sessionId;
      ctx.onSessionId(subagentSessionId);
      liveSessions.set(subagentSessionId, {
        steer: async (msg) => {
          await childSession.steer(msg);
        },
        abort: async () => {
          await childSession.abort();
        },
      });

      let streamedSummary = "";
      let lastAssistantStopReason: string | undefined;
      let lastAssistantErrorMessage: string | undefined;
      let unsubscribeChild: (() => void) | undefined;
      if (typeof (childSession as { subscribe?: unknown }).subscribe === "function") {
        unsubscribeChild = childSession.subscribe((event: unknown) => {
          if (!event || typeof event !== "object") return;
          const rec = event as { type?: unknown; message?: unknown };
          if (rec.type === "message_end" && (rec.message as { role?: unknown } | undefined)?.role === "assistant") {
            const msg = rec.message as { stopReason?: unknown; errorMessage?: unknown };
            lastAssistantStopReason = typeof msg.stopReason === "string" ? msg.stopReason : undefined;
            lastAssistantErrorMessage =
              typeof msg.errorMessage === "string" && msg.errorMessage.trim()
                ? msg.errorMessage.trim()
                : undefined;
            const text = extractAssistantMessageText(rec.message);
            if (text) {
              streamedSummary = text;
              ctx.onUpdate?.({ summary: text });
            }
          }
        });
      }

      const onAbort = () => {
        void childSession.abort().catch(() => {});
      };
      if (ctx.signal.aborted) {
        onAbort();
      } else {
        ctx.signal.addEventListener("abort", onAbort, { once: true });
      }

      try {
        await childSession.prompt(ctx.prompt, { source: "rpc" });
        const sessionMessages =
          (childSession as { messages?: unknown[] }).messages ??
          (childSession as { agent?: { state?: { messages?: unknown[] } } }).agent?.state?.messages;
        let lastAssistantMessage: { stopReason?: unknown; errorMessage?: unknown } | undefined;
        if (Array.isArray(sessionMessages)) {
          for (let i = sessionMessages.length - 1; i >= 0; i -= 1) {
            const candidate = sessionMessages[i];
            if (candidate && typeof candidate === "object" && (candidate as { role?: unknown }).role === "assistant") {
              lastAssistantMessage = candidate as { stopReason?: unknown; errorMessage?: unknown };
              break;
            }
          }
        }
        const finalStopReason =
          lastAssistantMessage && typeof lastAssistantMessage.stopReason === "string"
            ? lastAssistantMessage.stopReason
            : lastAssistantStopReason;
        const finalErrorMessage = lastAssistantMessage
          ? (typeof lastAssistantMessage.errorMessage === "string" && lastAssistantMessage.errorMessage.trim()
              ? lastAssistantMessage.errorMessage.trim()
              : undefined)
          : lastAssistantErrorMessage;

        const messageText = lastAssistantMessage ? extractAssistantMessageText(lastAssistantMessage) : "";
        const summary = childSession.getLastAssistantText()?.trim() || messageText || streamedSummary.trim();

        if (ctx.signal.aborted || finalStopReason === "aborted") {
          if (summary) ctx.onUpdate?.({ summary });
          return { status: "aborted", subagentSessionId, ...(summary ? { summary } : {}) };
        }
        if (finalStopReason === "error" || finalErrorMessage) {
          return {
            status: "failed",
            subagentSessionId,
            error: finalErrorMessage || "子代理模型调用失败",
          };
        }
        if (!summary) {
          return {
            status: "failed",
            subagentSessionId,
            error: "子代理未返回有效文本输出（上游空响应或异常中断）",
          };
        }
        ctx.onUpdate?.({ summary });
        return { status: "done", subagentSessionId, summary };
      } catch (error) {
        if (ctx.signal.aborted) {
          return { status: "aborted", subagentSessionId };
        }
        return {
          status: "failed",
          subagentSessionId,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        unsubscribeChild?.();
        ctx.signal.removeEventListener("abort", onAbort);
        liveSessions.delete(subagentSessionId);
      }
    },

    async steerWorker({ swarmId, worker, subagentSessionId, instruction }) {
      if (worker.executionBackend === "durable" || worker.durableSessionId) {
        try {
          const client = getDurableClient();
          if (!client.isEnabled()) return false;
          const durableSessionId = worker.durableSessionId || `swarm:${swarmId}:${worker.id}`;
          const res = await client.submit({
            sessionId: durableSessionId,
            prompt: instruction,
            whenBusy: "steer",
          });
          return res.ok;
        } catch {
          return false;
        }
      }
      if (!subagentSessionId) return false;
      const live = liveSessions.get(subagentSessionId);
      if (live) {
        await live.steer(instruction);
        return true;
      }
      try {
        const rpcMod = await loadRpcModule();
        await rpcMod.steerSubagent(subagentSessionId, instruction);
        return true;
      } catch {
        return false;
      }
    },

    async abortWorker({ swarmId, worker, subagentSessionId }) {
      if (worker.executionBackend === "durable" || worker.durableSessionId) {
        try {
          const client = getDurableClient();
          const durableSessionId = worker.durableSessionId || `swarm:${swarmId}:${worker.id}`;
          await client.abort({
            sessionId: durableSessionId,
            ...(typeof worker.durableConversationId === "number"
              ? { conversationId: worker.durableConversationId }
              : {}),
          });
        } catch {
          // Ignore already-stopped durable task.
        }
        return;
      }
      if (!subagentSessionId) return;
      const live = liveSessions.get(subagentSessionId);
      if (live) {
        await live.abort().catch(() => {});
        return;
      }
      try {
        const rpcMod = await loadRpcModule();
        await rpcMod.abortSubagent(subagentSessionId);
      } catch {
        // Ignore already-stopped subagent.
      }
    },
  };
}

function mapGitStatusCode(code: string): SwarmWorktreeDiffFile["status"] {
  const ch = code.trim()[0]?.toUpperCase();
  if (ch === "A") return "added";
  if (ch === "D") return "deleted";
  if (ch === "R") return "renamed";
  if (ch === "C") return "copied";
  if (ch === "M") return "modified";
  return "changed";
}

function parseNameStatusOutput(output: string): Map<string, SwarmWorktreeDiffFile["status"]> {
  const map = new Map<string, SwarmWorktreeDiffFile["status"]>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 2) continue;
    const status = mapGitStatusCode(parts[0]);
    const filePath = parts.length >= 3 ? parts[2] : parts[1];
    if (filePath) map.set(filePath, status);
  }
  return map;
}

function parseNumstatOutput(
  output: string,
  statusMap: Map<string, SwarmWorktreeDiffFile["status"]>,
): SwarmWorktreeDiffFile[] {
  const files: SwarmWorktreeDiffFile[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const rawAdd = parts[0];
    const rawDel = parts[1];
    const filePath = parts.slice(2).join("\t");
    if (!filePath || path.isAbsolute(filePath)) continue;
    const binary = rawAdd === "-" || rawDel === "-";
    const additions = binary ? 0 : Math.max(0, Number.parseInt(rawAdd, 10) || 0);
    const deletions = binary ? 0 : Math.max(0, Number.parseInt(rawDel, 10) || 0);
    files.push({
      path: filePath.replace(/\\/g, "/"),
      status: statusMap.get(filePath) ?? "modified",
      additions,
      deletions,
      ...(binary ? { binary: true } : {}),
    });
  }
  return files;
}

async function countUntrackedFileLines(worktreePath: string, relPath: string): Promise<{ lines: number; binary: boolean }> {
  try {
    const full = path.resolve(worktreePath, relPath);
    if (!full.startsWith(path.resolve(worktreePath))) return { lines: 0, binary: false };
    const st = await stat(full);
    if (!st.isFile() || st.size === 0) return { lines: 0, binary: false };
    if (st.size > MAX_UNTRACKED_LINE_COUNT_BYTES) return { lines: 0, binary: true };
    const buf = await readFile(full);
    if (buf.includes(0)) return { lines: 0, binary: true };
    const text = buf.toString("utf8");
    const lines = text.split(/\r?\n/).length - (text.endsWith("\n") ? 1 : 0);
    return { lines: Math.max(1, lines), binary: false };
  } catch {
    return { lines: 0, binary: false };
  }
}


function isUpstreamDependencySatisfied(dep: SwarmWorker): boolean {
  return (
    dep.status === "done"
    && (dep.outcome === "passed" || dep.outcome === "unverified")
    && dep.verificationState !== "stale"
  );
}

function collectOrderedWorktreeUpstreams(
  worker: SwarmWorker,
  allWorkers: readonly SwarmWorker[],
): { orderedWorktreeDeps: SwarmWorker[]; missingArtifactDeps: SwarmWorker[] } {
  const byId = new Map(allWorkers.map((w) => [w.id, w]));
  const visited = new Set<string>();
  const orderedWorktreeDeps: SwarmWorker[] = [];
  const missingArtifactDeps: SwarmWorker[] = [];

  const visit = (depId: string) => {
    if (visited.has(depId)) return;
    visited.add(depId);
    const dep = byId.get(depId);
    if (!dep) return;
    for (const parentId of dep.needs) {
      visit(parentId);
    }
    const iso = dep.effectiveIsolation ?? dep.isolation;
    if (iso === "worktree" && dep.status === "done" && (dep.outcome === "passed" || dep.outcome === "unverified")) {
      if (!dep.artifact || !dep.artifact.headSha) {
        missingArtifactDeps.push(dep);
      } else {
        orderedWorktreeDeps.push(dep);
      }
    }
  };

  for (const depId of worker.needs) {
    visit(depId);
  }
  return { orderedWorktreeDeps, missingArtifactDeps };
}

async function captureWorkerWorktreeArtifact(params: {
  repoRoot: string;
  worktreePath: string;
  worktreeBranch?: string;
  swarmId: string;
  workerName: string;
  baseRef?: string | null;
  nowFn: () => number;
}): Promise<SwarmWorkerArtifact> {
  const { repoRoot, worktreePath, worktreeBranch, swarmId, workerName, baseRef, nowFn } = params;
  const statusRes = await execGit(worktreePath, ["status", "--porcelain"], { allowNonZeroExit: true });
  if (statusRes.stdout.trim()) {
    await execGit(worktreePath, ["add", "-A"]);
    await execGit(
      worktreePath,
      ["-c", "commit.gpgsign=false", "commit", "-m", `swarm(${swarmId}): ${workerName} artifact`],
      { extraEnv: { ...GIT_SWARM_AUTHOR } },
    );
  }

  const headRes = await execGit(worktreePath, ["rev-parse", "HEAD"]);
  const headSha = headRes.stdout.trim();
  const baseTarget = baseRef?.trim() || "HEAD";
  const mergeBaseRes = await execGit(repoRoot, ["merge-base", baseTarget, headSha], {
    allowNonZeroExit: true,
    timeoutMs: 8_000,
  });
  let baseSha = mergeBaseRes.exitCode === 0 ? mergeBaseRes.stdout.trim() : "";
  if (!baseSha) {
    const revBase = await execGit(repoRoot, ["rev-parse", baseTarget], { allowNonZeroExit: true, timeoutMs: 8_000 });
    baseSha = revBase.exitCode === 0 ? revBase.stdout.trim() : "";
  }

  let commitCount = 0;
  let changedFiles: string[] = [];
  if (baseSha && baseSha !== headSha) {
    const countRes = await execGit(repoRoot, ["rev-list", "--count", `${baseSha}..${headSha}`], {
      allowNonZeroExit: true,
      timeoutMs: 8_000,
    });
    const parsedCount = Number(countRes.stdout.trim());
    commitCount = Number.isFinite(parsedCount) && parsedCount >= 0 ? Math.floor(parsedCount) : 0;

    const diffRes = await execGit(repoRoot, ["diff", "--name-only", `${baseSha}..${headSha}`], {
      allowNonZeroExit: true,
      timeoutMs: 8_000,
    });
    if (diffRes.exitCode === 0) {
      changedFiles = diffRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    }
  }

  return {
    ...(baseSha ? { baseSha } : {}),
    headSha,
    changedFiles,
    commitCount,
    ...(worktreeBranch ? { worktreeBranch } : {}),
    capturedAt: new Date(nowFn()).toISOString(),
  };
}

async function createTempIntegrationWorktree(params: {
  repoRoot: string;
  swarmId: string;
  tag: string;
  baseRef?: string;
  nowFn: () => number;
  commitsToMerge: Array<{ workerId: string; name: string; headSha: string }>;
}): Promise<{
  path: string;
  integratedShas: Record<string, string>;
  cleanup: () => Promise<void>;
}> {
  const { repoRoot, swarmId, tag, baseRef, nowFn, commitsToMerge } = params;
  const safeTag = tag.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 48) || "verify";
  const baseDir = `${path.resolve(repoRoot)}-worktrees`;
  const tempPath = path.join(baseDir, `_integrate-${swarmId}-${safeTag}-${nowFn().toString(36)}-${Math.random().toString(16).slice(2, 6)}`);
  await execGit(repoRoot, ["worktree", "prune"], { allowNonZeroExit: true, timeoutMs: 8_000 });
  await execGit(repoRoot, ["worktree", "add", "--detach", tempPath, baseRef || "HEAD"], { timeoutMs: 15_000 });
  allowFileRoot(tempPath);

  const cleanup = async () => {
    try {
      await removeWorktree(repoRoot, tempPath, true);
    } catch {
      await rm(tempPath, { recursive: true, force: true }).catch(() => {});
      await execGit(repoRoot, ["worktree", "prune"], { allowNonZeroExit: true, timeoutMs: 8_000 }).catch(() => {});
    }
  };

  const integratedShas: Record<string, string> = {};
  try {
    for (const item of commitsToMerge) {
      const existsRes = await execGit(repoRoot, ["cat-file", "-e", `${item.headSha}^{commit}`], {
        allowNonZeroExit: true,
        timeoutMs: 8_000,
      });
      if (existsRes.exitCode !== 0) {
        throw new SwarmOrchestratorError(
          "git-error",
          409,
          `上游节点 @${item.name} 的产物提交 ${item.headSha.slice(0, 12)} 不存在或已被删除`,
        );
      }

      const mergeRes = await execGit(
        tempPath,
        [
          "-c",
          "commit.gpgsign=false",
          "merge",
          "--no-ff",
          "--no-edit",
          "-m",
          `swarm(${swarmId}): integrate ${item.name} (${item.headSha.slice(0, 7)})`,
          item.headSha,
        ],
        {
          allowNonZeroExit: true,
          extraEnv: { ...GIT_SWARM_AUTHOR },
        },
      );
      if (mergeRes.exitCode !== 0) {
        const conflictFilesRes = await execGit(tempPath, ["diff", "--name-only", "--diff-filter=U"], {
          allowNonZeroExit: true,
          timeoutMs: 5_000,
        });
        const conflictFiles = conflictFilesRes.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        await execGit(tempPath, ["merge", "--abort"], { allowNonZeroExit: true });
        const detail = conflictFiles.length > 0 ? `（冲突文件：${conflictFiles.join("、")}）` : "";
        throw new SwarmOrchestratorError(
          "merge-conflict",
          409,
          `合入上游节点 @${item.name} 产物（${item.headSha.slice(0, 7)}）至临时集成工作区发生冲突${detail}`,
        );
      }
      integratedShas[item.workerId] = item.headSha;
    }
    return { path: tempPath, integratedShas, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export async function integrateAndVerifySwarmBranches(
  input: IntegrateSwarmBranchesInput,
): Promise<IntegrateSwarmBranchesResult> {
  const nowFn = input.nowFn ?? (() => Date.now());
  const commitsToMerge: Array<{ workerId: string; name: string; headSha: string }> = [];

  for (const item of input.branches) {
    let headSha = item.headSha?.trim() || "";
    if (!headSha && item.branch?.trim()) {
      const res = await execGit(input.repoRoot, ["rev-parse", item.branch.trim()], {
        allowNonZeroExit: true,
        timeoutMs: 8_000,
      });
      if (res.exitCode !== 0) {
        throw new SwarmOrchestratorError(
          "git-error",
          409,
          `分支 ${item.branch} 不存在，无法执行集成验证`,
        );
      }
      headSha = res.stdout.trim();
    }
    if (!headSha) {
      throw new SwarmOrchestratorError(
        "invalid-input",
        400,
        `分支集成项 ${item.name || item.workerId} 缺少有效 headSha 或 branch`,
      );
    }
    commitsToMerge.push({
      workerId: item.workerId,
      name: item.name || item.workerId,
      headSha,
    });
  }

  const integration = await createTempIntegrationWorktree({
    repoRoot: input.repoRoot,
    swarmId: input.swarmId || "integrate",
    tag: "multi-branch",
    baseRef: input.baseRef,
    nowFn,
    commitsToMerge,
  });

  try {
    if (!input.gateCommand?.trim()) {
      return {
        ok: true,
        integratedShas: integration.integratedShas,
      };
    }
    const gateResult = await runShellGate({
      cwd: integration.path,
      command: input.gateCommand.trim(),
      expect: input.gateExpect,
      timeoutMs: input.gateTimeoutMs ?? SWARM_DEFAULT_GATE_TIMEOUT_MS,
      attempt: 1,
      signal: input.signal,
      redactPaths: [integration.path, input.repoRoot],
    });
    return {
      ok: gateResult.passed,
      integratedShas: integration.integratedShas,
      gateResult,
      ...(!gateResult.passed ? { error: gateResult.errorSummary || "多分支集成门禁校验未通过" } : {}),
    };
  } finally {
    await integration.cleanup();
  }
}

export interface SwarmOrchestrator {
  readonly store: SwarmBoardStore;
  createSwarm(input: CreateSwarmRequest, options?: StartSwarmRunOptions): Promise<{ swarm: SwarmBoard; started: boolean }>;
  startSwarmRun(swarmId: string, options?: StartSwarmRunOptions): Promise<SwarmBoard>;
  recoverInterruptedBoards(reason?: string): Promise<SwarmBoard[]>;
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
  collectSwarmUsageSummary(board: SwarmBoard): Promise<SwarmAggregatedUsage>;
  syncVerificationStates(swarmId: string): Promise<SwarmBoard>;
  integrateAndVerifyBranches(
    swarmId: string,
    options?: { workerIds?: string[]; gateCommand?: string; gateExpect?: string; gateTimeoutMs?: number },
  ): Promise<IntegrateSwarmBranchesResult>;
  mergeSwarmWorktrees(swarmId: string, options?: MergeSwarmOptions): Promise<MergeSwarmResult>;
  cleanupSwarmWorktrees(swarmId: string, options?: CleanupSwarmOptions): Promise<CleanupSwarmResult>;
}

export function createSwarmOrchestrator(options: SwarmOrchestratorOptions = {}): SwarmOrchestrator {
  const store = options.store ?? getSwarmBoardStore();
  const nowFn = options.nowFn ?? (() => Date.now());
  const activeRuns = new Map<string, ActiveSwarmExecution>();
  const defaultExecutor = options.executor ?? createDefaultAwpSubagentExecutor({
    getDurableClient: options.getDurableClient,
    store,
    spawnDynamicWorker: (swarmId, parentWorkerId, input) =>
      spawnDynamicWorker(swarmId, parentWorkerId, input),
  });

  async function ensureWorkerWorktree(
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

    // Prune stale git worktree registrations and clear any orphaned directory blocking addWorktree.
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
        ...(input.executionBackend ? { executionBackend: input.executionBackend } : {}),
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

      // If aborted while planning, respect stop state without launching.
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

    // Pre-validate DAG before writing board file to disk so cyclic/invalid configs never pollute storage.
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
      ...(input.executionBackend ? { executionBackend: input.executionBackend } : {}),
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

    const executor = runOptions.executor ?? defaultExecutor;
    const gitInfo = await inspectGitWorkspace(stored.runtime.cwd);
    const initialBoard = store.updateBoardStatus(swarmId, "running", {
      isGitRepo: gitInfo.isGitRepo,
      baseBranch: gitInfo.baseBranch,
    });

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

      const runSingleWorker = async (workerId: string): Promise<void> => {
        const workerAbort = new AbortController();
        execution.workerAborts.set(workerId, workerAbort);
        const onSwarmAbort = () => workerAbort.abort();
        if (abortController.signal.aborted) {
          workerAbort.abort();
        } else {
          abortController.signal.addEventListener("abort", onSwarmAbort, { once: true });
        }

        let workspaceCwd = stored.runtime.cwd || process.cwd();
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
              supportsSwarmTools: (latestWorker.executionBackend ?? latestBoard.executionBackend ?? "subagent") !== "durable",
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
          if (run1.subagentSessionId || run1.durableSessionId || typeof run1.durableConversationId === "number") {
            store.updateWorker(swarmId, workerId, {
              ...(run1.subagentSessionId ? { subagentSessionId: run1.subagentSessionId } : {}),
              ...(run1.durableSessionId ? { durableSessionId: run1.durableSessionId } : {}),
              ...(typeof run1.durableConversationId === "number"
                ? { durableConversationId: run1.durableConversationId }
                : {}),
            });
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

          // Self-reported status === "done": capture real Git artifact for worktree nodes, then evaluate Gate if configured.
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

          // First gate failed -> allow at most 1 automatic targeted repair cycle.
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

          // Trigger targeted auto-repair (1/1)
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
            store.updateWorker(swarmId, workerId, {
              status: run2.status,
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

          // Re-run gate (attempt 2)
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

          // Gate STILL failed after 1 repair: preserve self-reported `status: "done"`, override `outcome: "failed"`.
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

      // Main DAG scheduling loop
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
            // Propagate upstream failure cascades until quiescent.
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

            // Launch ready waiting workers up to maxConcurrency.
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
      return store.getBoard(swarmId) ?? updated;
    };

    execution.promise = runPipeline();
    activeRuns.set(swarmId, execution);

    if (runOptions.waitForCompletion) {
      return await execution.promise;
    }
    return store.getBoard(swarmId) ?? initialBoard;
  }

  async function recoverInterruptedBoards(reason = "服务重启导致执行中断"): Promise<SwarmBoard[]> {
    const recovered: SwarmBoard[] = [];
    const summaries = store.listBoards();
    for (const summary of summaries) {
      if (summary.status !== "running" && summary.status !== "planning") continue;
      if (activeRuns.has(summary.id)) continue;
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

    // If interrupted while still in "planning" before any workers were populated, plan now before running.
    if (stored.board.workers.length === 0) {
      let plannedWorkers: CreateSwarmWorkerInput[];
      let planSummary = "";
      try {
        const planResult = await planSwarmDag({
          goal: stored.board.goal,
          cwd: stored.runtime.cwd,
          parentSessionId: stored.board.parentSessionId,
          isolation: stored.board.defaultIsolation,
          plannerLlm: runOptions.plannerLlm ?? options.plannerLlm,
          timeoutMs: runOptions.plannerTimeoutMs ?? options.plannerTimeoutMs,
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
      store.prepareBoardForResume(swarmId);
    } catch (error) {
      if (error instanceof SwarmStoreError) {
        throw new SwarmOrchestratorError(
          error.code === "not-found" ? "not-found" : "conflict",
          error.statusCode,
          error.message,
        );
      }
      throw error;
    }

    return await startSwarmRun(swarmId, runOptions);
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
      if (error instanceof SwarmStoreError) {
        throw new SwarmOrchestratorError(
          error.code === "not-found" ? "not-found" : "invalid-input",
          error.statusCode,
          error.message,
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

    const active = activeRuns.get(swarmId);
    const waiter = active?.pendingDecisions.get(worker.id);
    if (waiter) {
      active?.pendingDecisions.delete(worker.id);
      waiter.resolve(cleanAnswer);
    }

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

  async function getWorktreeDiffSummaries(swarmId: string): Promise<SwarmWorktreeDiffSummary[]> {
    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }

    const gitInfo = await inspectGitWorkspace(stored.runtime.cwd);
    const board = gitInfo.isGitRepo && gitInfo.repoRoot
      ? await syncVerificationStates(swarmId)
      : stored.board;
    const summaries: SwarmWorktreeDiffSummary[] = [];

    for (const worker of board.workers) {
      const effectiveIso = worker.effectiveIsolation ?? worker.isolation;
      if (!gitInfo.isGitRepo || !gitInfo.repoRoot || effectiveIso === "shared" || !worker.worktreeBranch) {
        summaries.push({
          workerId: worker.id,
          workerName: worker.name,
          branch: worker.worktreeBranch ?? null,
          baseBranch: board.baseBranch ?? gitInfo.baseBranch ?? null,
          isolation: "shared",
          hasChanges: false,
          filesChanged: 0,
          insertions: 0,
          deletions: 0,
          files: [],
          merged: Boolean(worker.merged),
          cleanedUp: Boolean(worker.cleanedUp),
          canMerge: false,
          reason: !gitInfo.isGitRepo ? "非 Git 仓库（共享模式）" : "共享工作区，无需分支合入",
        });
        continue;
      }

      if (worker.merged) {
        const mergeRec = (board.merges ?? []).find((m) => m.workerId === worker.id);
        summaries.push({
          workerId: worker.id,
          workerName: worker.name,
          branch: worker.worktreeBranch,
          baseBranch: board.baseBranch ?? gitInfo.baseBranch ?? null,
          isolation: "worktree",
          hasChanges: Boolean(mergeRec && mergeRec.filesChanged > 0),
          filesChanged: mergeRec?.filesChanged ?? 0,
          insertions: mergeRec?.insertions ?? 0,
          deletions: mergeRec?.deletions ?? 0,
          files: [],
          merged: true,
          cleanedUp: Boolean(worker.cleanedUp),
          canMerge: false,
          reason: "已合入目标分支",
        });
        continue;
      }

      const worktreePath = stored.runtime.workerWorktreePaths[worker.id];
      const worktreeExists = Boolean(worktreePath && existsSync(worktreePath));
      const branchVerify = await execGit(
        gitInfo.repoRoot,
        ["rev-parse", "--verify", "--quiet", `refs/heads/${worker.worktreeBranch}`],
        { allowNonZeroExit: true, timeoutMs: 8_000 },
      );
      const branchExists = branchVerify.exitCode === 0;

      if (!worktreeExists && !branchExists) {
        summaries.push({
          workerId: worker.id,
          workerName: worker.name,
          branch: worker.worktreeBranch,
          baseBranch: board.baseBranch ?? gitInfo.baseBranch ?? null,
          isolation: "worktree",
          hasChanges: false,
          filesChanged: 0,
          insertions: 0,
          deletions: 0,
          files: [],
          merged: false,
          cleanedUp: Boolean(worker.cleanedUp),
          canMerge: false,
          reason: "Worktree 与分支已清理",
        });
        continue;
      }

      // Compute merge-base between main repo HEAD and worker branch.
      const baseRefRes = await execGit(
        gitInfo.repoRoot,
        ["merge-base", "HEAD", worker.worktreeBranch],
        { allowNonZeroExit: true, timeoutMs: 8_000 },
      );
      const baseRef = baseRefRes.exitCode === 0 && baseRefRes.stdout.trim()
        ? baseRefRes.stdout.trim()
        : (gitInfo.headCommit ?? "HEAD");

      const files: SwarmWorktreeDiffFile[] = [];
      if (worktreeExists && worktreePath) {
        const [nameStatusRes, numstatRes, untrackedRes] = await Promise.all([
          execGit(worktreePath, ["diff", "--name-status", baseRef], { allowNonZeroExit: true }),
          execGit(worktreePath, ["diff", "--numstat", baseRef], { allowNonZeroExit: true }),
          execGit(worktreePath, ["ls-files", "--others", "--exclude-standard", "-z"], { allowNonZeroExit: true }),
        ]);
        const statusMap = parseNameStatusOutput(nameStatusRes.stdout);
        files.push(...parseNumstatOutput(numstatRes.stdout, statusMap));
        const seen = new Set(files.map((f) => f.path));

        const untrackedPaths = untrackedRes.stdout.split("\0").filter(Boolean);
        for (const rel of untrackedPaths) {
          const normalized = rel.replace(/\\/g, "/");
          if (seen.has(normalized) || path.isAbsolute(normalized)) continue;
          seen.add(normalized);
          const counted = await countUntrackedFileLines(worktreePath, normalized);
          files.push({
            path: normalized,
            status: "untracked",
            additions: counted.lines,
            deletions: 0,
            ...(counted.binary ? { binary: true } : {}),
          });
        }
      } else if (branchExists) {
        const [nameStatusRes, numstatRes] = await Promise.all([
          execGit(gitInfo.repoRoot, ["diff", "--name-status", `${baseRef}..${worker.worktreeBranch}`], {
            allowNonZeroExit: true,
          }),
          execGit(gitInfo.repoRoot, ["diff", "--numstat", `${baseRef}..${worker.worktreeBranch}`], {
            allowNonZeroExit: true,
          }),
        ]);
        const statusMap = parseNameStatusOutput(nameStatusRes.stdout);
        files.push(...parseNumstatOutput(numstatRes.stdout, statusMap));
      }

      const insertions = files.reduce((acc, f) => acc + f.additions, 0);
      const deletions = files.reduce((acc, f) => acc + f.deletions, 0);
      const hasChanges = files.length > 0;
      const isStale = worker.verificationState === "stale";
      const isMergeableOutcome =
        worker.outcome === "passed"
        || (worker.outcome === "unverified" && worker.verificationState !== "failed" && !isStale);
      const canMerge =
        hasChanges
        && isMergeableOutcome
        && !worker.merged
        && worker.status !== "working";

      let reason: string | undefined;
      if (!hasChanges) {
        reason = "工作区暂无代码改动";
      } else if (worker.status === "working") {
        reason = "Worker 正在执行中";
      } else if (isStale) {
        reason = "分支提交已推进，旧验收已过期（stale），请重新验证后再合入";
      } else if (!isMergeableOutcome) {
        reason = `客观验收未通过（outcome=${worker.outcome}），禁止直接合入`;
      }

      const diffStatText = hasChanges
        ? `${files.length} 个文件变更，+${insertions} / -${deletions}`
        : undefined;

      summaries.push({
        workerId: worker.id,
        workerName: worker.name,
        branch: worker.worktreeBranch,
        baseBranch: board.baseBranch ?? gitInfo.baseBranch ?? null,
        isolation: "worktree",
        hasChanges,
        filesChanged: files.length,
        insertions,
        deletions,
        files,
        ...(diffStatText ? { diffStatText } : {}),
        merged: false,
        cleanedUp: Boolean(worker.cleanedUp),
        canMerge,
        ...(reason ? { reason } : {}),
      });
    }

    return summaries;
  }


  async function getWorktreePatchDiff(
    swarmId: string,
    workerIdOrName: string,
    filePath?: string,
  ): Promise<SwarmWorktreePatchResponse> {
    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    const targetKey = workerIdOrName.trim().replace(/^@+/, "").toLowerCase();
    const worker = stored.board.workers.find(
      (w) => w.id.toLowerCase() === targetKey || w.name.toLowerCase() === targetKey,
    );
    if (!worker) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到指定 Worker：${workerIdOrName}`);
    }

    let safeFile: string | undefined;
    if (filePath !== undefined && filePath.trim()) {
      const normalized = filePath.trim().replace(/\\/g, "/");
      if (
        path.isAbsolute(normalized)
        || normalized.startsWith("/")
        || normalized.split("/").includes("..")
        || /[\u0000-\u001f]/.test(normalized)
      ) {
        throw new SwarmOrchestratorError("invalid-input", 400, "非法的 diff 文件路径参数");
      }
      safeFile = normalized;
    }

    const gitInfo = await inspectGitWorkspace(stored.runtime.cwd);
    if (!gitInfo.isGitRepo || !gitInfo.repoRoot || !worker.worktreeBranch) {
      return {
        ok: true,
        workerId: worker.id,
        workerName: worker.name,
        ...(safeFile ? { filePath: safeFile } : {}),
        patch: "",
        truncated: false,
      };
    }

    const worktreePath = stored.runtime.workerWorktreePaths[worker.id];
    const worktreeExists = Boolean(worktreePath && existsSync(worktreePath));
    const branchVerify = await execGit(
      gitInfo.repoRoot,
      ["rev-parse", "--verify", "--quiet", `refs/heads/${worker.worktreeBranch}`],
      { allowNonZeroExit: true, timeoutMs: 8_000 },
    );
    const branchExists = branchVerify.exitCode === 0;
    if (!worktreeExists && !branchExists) {
      return {
        ok: true,
        workerId: worker.id,
        workerName: worker.name,
        ...(safeFile ? { filePath: safeFile } : {}),
        patch: "",
        truncated: false,
      };
    }

    const baseRefRes = await execGit(
      gitInfo.repoRoot,
      ["merge-base", "HEAD", worker.worktreeBranch],
      { allowNonZeroExit: true, timeoutMs: 8_000 },
    );
    const baseRef = baseRefRes.exitCode === 0 && baseRefRes.stdout.trim()
      ? baseRefRes.stdout.trim()
      : (gitInfo.headCommit ?? "HEAD");

    let patch = "";
    if (worktreeExists && worktreePath) {
      let handledUntracked = false;
      if (safeFile) {
        const statusRes = await execGit(
          worktreePath,
          ["status", "--porcelain", "--", safeFile],
          { allowNonZeroExit: true, timeoutMs: 8_000 },
        );
        if (statusRes.stdout.trim().startsWith("??")) {
          handledUntracked = true;
          const full = path.resolve(worktreePath, safeFile);
          if (full.startsWith(path.resolve(worktreePath)) && existsSync(full)) {
            const st = await stat(full);
            if (st.size > MAX_UNTRACKED_LINE_COUNT_BYTES) {
              patch = `--- /dev/null\n+++ b/${safeFile}\n@@ -0,0 +0,0 @@\n+(文件过大，已省略预览)`;
            } else {
              const buf = await readFile(full);
              if (buf.includes(0)) {
                patch = `--- /dev/null\n+++ b/${safeFile}\nBinary files /dev/null and b/${safeFile} differ`;
              } else {
                const lines = buf.toString("utf8").split(/\r?\n/).slice(0, 200);
                patch = `--- /dev/null\n+++ b/${safeFile}\n@@ -0,0 +1,${lines.length} @@\n` + lines.map((l) => `+${l}`).join("\n");
              }
            }
          }
        }
      }
      if (!handledUntracked) {
        const args = ["diff", baseRef, ...(safeFile ? ["--", safeFile] : [])];
        const diffRes = await execGit(worktreePath, args, { allowNonZeroExit: true, timeoutMs: 12_000 });
        patch = diffRes.stdout ?? "";
      }
    } else if (branchExists) {
      const args = ["diff", `${baseRef}..${worker.worktreeBranch}`, ...(safeFile ? ["--", safeFile] : [])];
      const diffRes = await execGit(gitInfo.repoRoot, args, { allowNonZeroExit: true, timeoutMs: 12_000 });
      patch = diffRes.stdout ?? "";
    }

    const MAX_PATCH_CHARS = 64 * 1024;
    const truncated = patch.length > MAX_PATCH_CHARS;
    if (truncated) {
      patch = patch.slice(0, MAX_PATCH_CHARS) + "\n... (diff truncated)";
    }

    return {
      ok: true,
      workerId: worker.id,
      workerName: worker.name,
      ...(safeFile ? { filePath: safeFile } : {}),
      patch,
      truncated,
    };
  }

  async function collectWorkerSessionUsage(sessionId: string): Promise<SwarmWorkerUsageSummary | null> {
    try {
      const filePath = await resolveSessionPath(sessionId);
      if (!filePath || !existsSync(filePath)) return null;
      const raw = await readFile(filePath, "utf8");
      let input = 0;
      let output = 0;
      let cacheRead = 0;
      let cacheWrite = 0;
      let totalTokens = 0;
      let costSum = 0;
      let hasCost = false;
      let steps = 0;
      for (const line of raw.split(/\r?\n/)) {
        if (!line || !line.includes('"usage"')) continue;
        try {
          const entry = JSON.parse(line) as {
            type?: string;
            message?: { role?: string; usage?: Record<string, unknown> };
          };
          const msg = entry.message;
          if (!msg || msg.role !== "assistant" || !msg.usage || typeof msg.usage !== "object") continue;
          const u = msg.usage;
          const uIn = typeof u.input === "number" && Number.isFinite(u.input) ? u.input : 0;
          const uOut = typeof u.output === "number" && Number.isFinite(u.output) ? u.output : 0;
          const uCr = typeof u.cacheRead === "number" && Number.isFinite(u.cacheRead) ? u.cacheRead : 0;
          const uCw = typeof u.cacheWrite === "number" && Number.isFinite(u.cacheWrite) ? u.cacheWrite : 0;
          const uTot = typeof u.totalTokens === "number" && Number.isFinite(u.totalTokens)
            ? u.totalTokens
            : uIn + uOut + uCr + uCw;
          input += uIn;
          output += uOut;
          cacheRead += uCr;
          cacheWrite += uCw;
          totalTokens += uTot;
          steps += 1;
          const cObj = u.cost && typeof u.cost === "object" ? (u.cost as { total?: unknown }) : null;
          if (cObj && typeof cObj.total === "number" && Number.isFinite(cObj.total) && cObj.total >= 0) {
            costSum += cObj.total;
            hasCost = true;
          }
        } catch {
          // skip malformed line
        }
      }
      if (steps === 0 && totalTokens === 0) return null;
      return {
        input,
        output,
        cacheRead,
        cacheWrite,
        totalTokens: totalTokens || input + output + cacheRead + cacheWrite,
        cost: hasCost ? costSum : null,
        steps,
      };
    } catch {
      return null;
    }
  }

  async function collectSwarmUsageSummary(board: SwarmBoard): Promise<SwarmAggregatedUsage> {
    const byWorker: Record<string, SwarmWorkerUsageSummary> = {};
    let totalInput = 0;
    let totalOutput = 0;
    let totalCacheRead = 0;
    let totalCacheWrite = 0;
    let totalTokens = 0;
    let totalCost = 0;
    let hasAllOrAnyCost = false;
    let workerCountWithUsage = 0;

    await Promise.all(
      board.workers.map(async (worker) => {
        let usage = worker.usage ?? null;
        const sid = worker.subagentSessionId || worker.durableSessionId;
        if (!usage && sid) {
          usage = await collectWorkerSessionUsage(sid);
        }
        if (!usage || usage.totalTokens <= 0) return;
        byWorker[worker.id] = usage;
        workerCountWithUsage += 1;
        totalInput += usage.input;
        totalOutput += usage.output;
        totalCacheRead += usage.cacheRead;
        totalCacheWrite += usage.cacheWrite;
        totalTokens += usage.totalTokens;
        if (typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0) {
          totalCost += usage.cost;
          hasAllOrAnyCost = true;
        }
      }),
    );

    return {
      totalInput,
      totalOutput,
      totalCacheRead,
      totalCacheWrite,
      totalTokens,
      totalCost: hasAllOrAnyCost ? totalCost : null,
      workerCountWithUsage,
      byWorker,
    };
  }

  async function mergeSwarmWorktrees(
    swarmId: string,
    mergeOptions: MergeSwarmOptions = {},
  ): Promise<MergeSwarmResult> {
    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    const gitInfo = await inspectGitWorkspace(stored.runtime.cwd);
    if (!gitInfo.isGitRepo || !gitInfo.repoRoot) {
      throw new SwarmOrchestratorError("not-a-git-repo", 409, "当前工作区不是可用的 Git 仓库，无法执行分支合入");
    }

    const diffsBefore = await getWorktreeDiffSummaries(swarmId);
    const diffByWorkerId = new Map(diffsBefore.map((d) => [d.workerId, d]));

    let targets: SwarmWorker[];
    if (mergeOptions.workerId?.trim()) {
      const key = mergeOptions.workerId.trim().replace(/^@+/, "").toLowerCase();
      const found = stored.board.workers.find(
        (w) => w.id.toLowerCase() === key || w.name.toLowerCase() === key,
      );
      if (!found) {
        throw new SwarmOrchestratorError("not-found", 404, `未找到指定 Worker：${mergeOptions.workerId}`);
      }
      targets = [found];
    } else {
      targets = stored.board.workers.filter((w) => (w.effectiveIsolation ?? w.isolation) === "worktree");
    }

    const skipped: Array<{ workerId: string; reason: string }> = [];
    const mergeable: Array<{ worker: SwarmWorker; diff: SwarmWorktreeDiffSummary }> = [];

    for (const worker of targets) {
      if (worker.status === "working") {
        skipped.push({ workerId: worker.id, reason: "Worker 仍在运行中，请等待完成或中止后再合入" });
        continue;
      }
      if (worker.merged) {
        skipped.push({ workerId: worker.id, reason: "已合入目标分支" });
        continue;
      }
      if (!worker.worktreeBranch) {
        skipped.push({ workerId: worker.id, reason: "非隔离 Worktree 分支" });
        continue;
      }
      if (worker.verificationState === "stale") {
        skipped.push({
          workerId: worker.id,
          reason: `分支 ${worker.worktreeBranch} 提交已推进，旧验收已过期（stale），拒绝冒用于新 SHA`,
        });
        continue;
      }
      if (worker.outcome !== "passed" && (worker.outcome !== "unverified" || worker.verificationState === "failed")) {
        skipped.push({
          workerId: worker.id,
          reason: `Worker 客观验收未通过（outcome=${worker.outcome}），已拒绝合入`,
        });
        continue;
      }
      const diff = diffByWorkerId.get(worker.id);
      if (!diff || !diff.hasChanges) {
        skipped.push({ workerId: worker.id, reason: "无变更内容可合入" });
        continue;
      }
      mergeable.push({ worker, diff });
    }

    if (mergeable.length === 0) {
      return {
        merges: [],
        skipped,
        swarm: store.getBoard(swarmId)!,
        diffs: diffsBefore,
      };
    }

    if (mergeOptions.gateCommand?.trim()) {
      const integResult = await integrateAndVerifySwarmBranches({
        repoRoot: gitInfo.repoRoot,
        swarmId,
        baseRef: gitInfo.headCommit ?? "HEAD",
        branches: mergeable.map(({ worker }) => ({
          workerId: worker.id,
          name: worker.name,
          branch: worker.worktreeBranch,
          headSha: worker.artifact?.headSha,
        })),
        gateCommand: mergeOptions.gateCommand,
        gateExpect: mergeOptions.gateExpect,
        gateTimeoutMs: mergeOptions.gateTimeoutMs,
        nowFn,
      });
      if (!integResult.ok) {
        throw new SwarmOrchestratorError(
          "conflict",
          409,
          integResult.error || "多分支集成后整体门禁校验未通过，已中止合入",
        );
      }
    }

    // MANDATORY SAFETY CHECKPOINT BEFORE ANY MERGE MUTATION
    const checkpointSessionId = stored.board.parentSessionId || `swarm-${swarmId}`;
    const cpResult = await captureSessionCheckpoint({
      cwd: gitInfo.repoRoot,
      sessionId: checkpointSessionId,
      turnId: `swarm-merge-${nowFn().toString(36)}`,
      summary: `Swarm 合入前自动保护快照：${mergeable.map((m) => m.worker.name).join("、")}`,
      kind: "pre-rollback",
    });

    if (!cpResult.captured) {
      throw new SwarmOrchestratorError(
        "checkpoint-failed",
        409,
        `合入前拍摄 Git 安全快照失败（${cpResult.reason}），已中止合入以保护主工作区`,
      );
    }

    const checkpointRef = cpResult.checkpoint.ref;
    const merges: SwarmMergeRecord[] = [];
    const shouldCleanup = mergeOptions.cleanup !== false;

    for (const { worker, diff } of mergeable) {
      const worktreePath = stored.runtime.workerWorktreePaths[worker.id];
      const branch = worker.worktreeBranch!;

      // Auto-commit any uncommitted/untracked files inside the isolated worker worktree onto its branch.
      if (worktreePath && existsSync(worktreePath)) {
        const wtStatus = await execGit(worktreePath, ["status", "--porcelain"], { allowNonZeroExit: true });
        if (wtStatus.stdout.trim()) {
          await execGit(worktreePath, ["add", "-A"]);
          await execGit(
            worktreePath,
            ["-c", "commit.gpgsign=false", "commit", "-m", `swarm(${swarmId}): ${worker.name} changes`],
            { extraEnv: { ...GIT_SWARM_AUTHOR } },
          );
        }
      }

      const mergeRes = await execGit(
        gitInfo.repoRoot,
        [
          "-c",
          "commit.gpgsign=false",
          "merge",
          "--no-ff",
          "--no-edit",
          "-m",
          `swarm(${swarmId}): merge ${worker.name}`,
          branch,
        ],
        {
          allowNonZeroExit: true,
          extraEnv: { ...GIT_SWARM_AUTHOR },
        },
      );

      if (mergeRes.exitCode !== 0) {
        await execGit(gitInfo.repoRoot, ["merge", "--abort"], { allowNonZeroExit: true });
        const conflictMsg = `分支 ${branch} 合入发生冲突，已自动中止合入（保留回滚快照 ${checkpointRef}）`;
        store.appendMessage(swarmId, {
          from: "coordinator",
          kind: "system",
          workerId: worker.id,
          text: `@${worker.name} ${conflictMsg}`,
        });
        if (mergeOptions.workerId?.trim() || mergeOptions.throwOnConflict) {
          throw new SwarmOrchestratorError("merge-conflict", 409, conflictMsg);
        }
        skipped.push({ workerId: worker.id, reason: conflictMsg });
        continue;
      }

      let cleanedUp = Boolean(worker.cleanedUp);
      if (shouldCleanup) {
        if (worktreePath && existsSync(worktreePath)) {
          try {
            await removeWorktree(gitInfo.repoRoot, worktreePath, true);
            store.clearWorkerRuntimePath(swarmId, worker.id);
            cleanedUp = true;
          } catch {
            // Keep merge record even if worktree removal failed; user can run explicit cleanup.
          }
        } else {
          store.clearWorkerRuntimePath(swarmId, worker.id);
          cleanedUp = true;
        }
        await execGit(gitInfo.repoRoot, ["branch", "-d", branch], { allowNonZeroExit: true });
      }

      const mergedAt = new Date(nowFn()).toISOString();
      const mergeRecord: SwarmMergeRecord = {
        workerId: worker.id,
        workerName: worker.name,
        branch,
        checkpointRef,
        mergedAt,
        filesChanged: diff.filesChanged,
        insertions: diff.insertions,
        deletions: diff.deletions,
        cleanedUp,
      };
      merges.push(mergeRecord);
      store.updateWorker(swarmId, worker.id, {
        merged: true,
        mergedAt,
        cleanedUp,
      });
      store.recordMerge(swarmId, mergeRecord, checkpointRef);
      store.appendMessage(swarmId, {
        from: "coordinator",
        kind: "system",
        workerId: worker.id,
        text: `已合入 @${worker.name} 分支 ${branch}（${diff.filesChanged} 个文件，+${diff.insertions}/-${diff.deletions}；安全快照 ${checkpointRef}${cleanedUp ? "，已清理 Worktree" : ""}）。`,
      });
    }

    const diffsAfter = await getWorktreeDiffSummaries(swarmId);
    return {
      checkpointRef,
      merges,
      skipped,
      swarm: store.getBoard(swarmId)!,
      diffs: diffsAfter,
    };
  }

  async function cleanupSwarmWorktrees(
    swarmId: string,
    cleanupOptions: CleanupSwarmOptions = {},
  ): Promise<CleanupSwarmResult> {
    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    if (isSwarmActive(swarmId)) {
      throw new SwarmOrchestratorError("conflict", 409, "Swarm 正在运行中，请先停止协作后再清理工作区");
    }

    const gitInfo = await inspectGitWorkspace(stored.runtime.cwd);
    let targets: SwarmWorker[];
    if (cleanupOptions.workerId?.trim()) {
      const key = cleanupOptions.workerId.trim().replace(/^@+/, "").toLowerCase();
      const found = stored.board.workers.find(
        (w) => w.id.toLowerCase() === key || w.name.toLowerCase() === key,
      );
      if (!found) {
        throw new SwarmOrchestratorError("not-found", 404, `未找到指定 Worker：${cleanupOptions.workerId}`);
      }
      targets = [found];
    } else {
      targets = stored.board.workers;
    }

    const cleanedWorkers: string[] = [];
    const errors: Array<{ workerId: string; error: string }> = [];
    const force = cleanupOptions.force !== false;

    if (gitInfo.isGitRepo && gitInfo.repoRoot) {
      let existingWorktrees: Awaited<ReturnType<typeof listWorktrees>> = [];
      try {
        existingWorktrees = await listWorktrees(gitInfo.repoRoot);
      } catch {
        existingWorktrees = [];
      }

      for (const worker of targets) {
        const wtPath = stored.runtime.workerWorktreePaths[worker.id];
        const matchedByBranch = worker.worktreeBranch
          ? existingWorktrees.find((wt) => !wt.isMain && wt.branch === worker.worktreeBranch)
          : undefined;
        const targetPath = wtPath && existsSync(wtPath) ? wtPath : matchedByBranch?.path;

        let removedSomething = false;
        if (targetPath && existsSync(targetPath)) {
          try {
            await removeWorktree(gitInfo.repoRoot, targetPath, force);
            removedSomething = true;
          } catch (error) {
            errors.push({
              workerId: worker.id,
              error: sanitizeSwarmText(error instanceof Error ? error.message : String(error), {
                redactPaths: [gitInfo.repoRoot, targetPath],
                preserveNewlines: false,
              }),
            });
            continue;
          }
        }

        if (worker.worktreeBranch) {
          const deleteFlag = force || worker.merged ? "-D" : "-d";
          const brDel = await execGit(gitInfo.repoRoot, ["branch", deleteFlag, worker.worktreeBranch], {
            allowNonZeroExit: true,
          });
          if (brDel.exitCode === 0) removedSomething = true;
        }

        store.clearWorkerRuntimePath(swarmId, worker.id);
        if (removedSomething || (worker.worktreeBranch && !worker.cleanedUp)) {
          store.updateWorker(swarmId, worker.id, { cleanedUp: true });
          cleanedWorkers.push(worker.id);
        }
      }
    }

    let deletedBoard = false;
    if (cleanupOptions.deleteBoard) {
      deletedBoard = store.deleteBoard(swarmId);
    } else if (cleanedWorkers.length > 0) {
      store.appendMessage(swarmId, {
        from: "coordinator",
        kind: "system",
        text: `已清理 ${cleanedWorkers.length} 个 Worker 的隔离工作区。`,
      });
    }

    return {
      cleanedWorkers,
      errors,
      deletedBoard,
      ...(deletedBoard ? {} : { swarm: store.getBoard(swarmId) ?? undefined }),
    };
  }

  return {
    store,
    createSwarm,
    startSwarmRun,
    recoverInterruptedBoards,
    resumeSwarm,
    waitForSwarm,
    isSwarmActive,
    postMessage,
    steerWorker,
    resolveDecision,
    stopSwarm,
    spawnDynamicWorker,
    getWorktreeDiffSummaries,
    getWorktreePatchDiff,
    collectSwarmUsageSummary,
    syncVerificationStates,
    integrateAndVerifyBranches,
    mergeSwarmWorktrees,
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
