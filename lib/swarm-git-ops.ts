import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { allowFileRoot } from "./allowed-roots";
import {
  captureSessionCheckpoint,
  restoreSessionCheckpoint,
  validateCheckpointRefForSession,
} from "./git-checkpoint.ts";
import { sanitizeSwarmText, type SwarmBoardStore } from "./swarm-board-store.ts";
import {
  SWARM_DEFAULT_GATE_TIMEOUT_MS,
  type SwarmBoard,
  type SwarmConflictResolutionStrategy,
  type SwarmConflictSideSnapshot,
  type SwarmConflictWorkerVersion,
  type SwarmGateResult,
  type SwarmMergeRecord,
  type SwarmResolvedConflictRecord,
  type SwarmWorker,
  type SwarmWorkerArtifact,
  type SwarmWorktreeConflictDetail,
  type SwarmWorktreeDiffFile,
  type SwarmWorktreeDiffSummary,
  type SwarmWorktreePatchResponse,
} from "./swarm-types.ts";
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

export const GIT_SWARM_AUTHOR = {
  GIT_AUTHOR_NAME: "AWP Swarm",
  GIT_AUTHOR_EMAIL: "awp-swarm@local.invalid",
  GIT_COMMITTER_NAME: "AWP Swarm",
  GIT_COMMITTER_EMAIL: "awp-swarm@local.invalid",
} as const;

const MAX_GATE_OUTPUT_BYTES = 128 * 1024;
const MAX_GIT_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_UNTRACKED_LINE_COUNT_BYTES = 512 * 1024;
const DEFAULT_GIT_TIMEOUT_MS = 20_000;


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


export interface GitWorkspaceInfo {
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

export async function execGit(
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

export function matchesGateExpect(output: string, expect: string | undefined): boolean {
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


export function isUpstreamDependencySatisfied(dep: SwarmWorker): boolean {
  return (
    dep.status === "done"
    && (dep.outcome === "passed" || dep.outcome === "unverified")
    && dep.verificationState !== "stale"
  );
}

export function collectOrderedWorktreeUpstreams(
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

export async function captureWorkerWorktreeArtifact(params: {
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

export async function createTempIntegrationWorktree(params: {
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


export function createSwarmWorktreeGitOps(deps: {
  store: SwarmBoardStore;
  nowFn: () => number;
  syncVerificationStates: (swarmId: string) => Promise<SwarmBoard>;
  isSwarmActive: (swarmId: string) => boolean;
}) {
  const { store, nowFn, syncVerificationStates, isSwarmActive } = deps;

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

  function validateSafeRelativeFilePath(filePath: string): string {
    const normalized = typeof filePath === "string" ? filePath.trim().replace(/\\/g, "/") : "";
    if (
      !normalized
      || path.isAbsolute(normalized)
      || normalized.startsWith("/")
      || /^[A-Za-z]:/.test(normalized)
      || normalized.split("/").includes("..")
      || normalized.split("/").includes(".")
      || /[\u0000-\u001f]/.test(normalized)
      || normalized.startsWith(".git/")
      || normalized === ".git"
    ) {
      throw new SwarmOrchestratorError("invalid-input", 400, "非法的冲突文件路径参数");
    }
    return normalized;
  }

  async function ensureContainmentWithinRoot(rootDir: string, relFilePath: string): Promise<string> {
    const rootReal = await realpath(rootDir);
    const segments = relFilePath.split("/").filter(Boolean);
    let cursor = rootReal;
    for (let i = 0; i < segments.length; i += 1) {
      cursor = path.resolve(cursor, segments[i]);
      let st: Awaited<ReturnType<typeof lstat>> | null = null;
      try {
        st = await lstat(cursor);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
      }
      if (st?.isSymbolicLink()) {
        let targetReal: string;
        try {
          targetReal = await realpath(cursor);
        } catch {
          throw new SwarmOrchestratorError("forbidden", 403, "禁止写入悬空符号链接路径");
        }
        if (targetReal !== rootReal && !targetReal.startsWith(rootReal + path.sep)) {
          throw new SwarmOrchestratorError("forbidden", 403, "禁止写入指向工作区外部的符号链接路径");
        }
      }
    }
    const targetAbs = path.resolve(rootReal, relFilePath);
    if (targetAbs !== rootReal && !targetAbs.startsWith(rootReal + path.sep)) {
      throw new SwarmOrchestratorError("forbidden", 403, "目标文件超出工作区范围");
    }
    const parentDir = path.dirname(targetAbs);
    if (existsSync(parentDir)) {
      const parentReal = await realpath(parentDir);
      if (parentReal !== rootReal && !parentReal.startsWith(rootReal + path.sep)) {
        throw new SwarmOrchestratorError("forbidden", 403, "目标父目录指向工作区外部");
      }
    }
    return targetAbs;
  }

  const MAX_CONFLICT_SIDE_BYTES = 256 * 1024;
  const MAX_MANUAL_CONFLICT_BYTES = 512 * 1024;

  function bufferToSideSnapshot(buf: Buffer | null): SwarmConflictSideSnapshot {
    if (!buf) {
      return { exists: false, binary: false, content: "", truncated: false, byteSize: 0 };
    }
    const binary = buf.subarray(0, Math.min(buf.length, 8192)).includes(0);
    if (binary) {
      return {
        exists: true,
        binary: true,
        content: `[Binary file: ${buf.length} bytes]`,
        truncated: false,
        byteSize: buf.length,
      };
    }
    const truncated = buf.length > MAX_CONFLICT_SIDE_BYTES;
    const content = (truncated ? buf.subarray(0, MAX_CONFLICT_SIDE_BYTES) : buf).toString("utf8");
    return {
      exists: true,
      binary: false,
      content,
      truncated,
      byteSize: buf.length,
    };
  }

  async function execGitBuffer(cwd: string, args: string[], timeoutMs = 10_000): Promise<{ exitCode: number | null; stdout: Buffer }> {
    const fullArgs = ["-C", cwd, "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", ...args];
    return await new Promise((resolvePromise) => {
      const child = spawn("git", fullArgs, {
        env: buildCleanEnv(),
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      const chunks: Buffer[] = [];
      let total = 0;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill("SIGTERM"); } catch {}
        resolvePromise({ exitCode: null, stdout: Buffer.concat(chunks) });
      }, timeoutMs);
      timer.unref?.();
      child.stdout?.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total <= MAX_MANUAL_CONFLICT_BYTES) {
          chunks.push(chunk);
        }
      });
      child.on("error", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise({ exitCode: null, stdout: Buffer.alloc(0) });
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise({ exitCode: code, stdout: Buffer.concat(chunks) });
      });
    });
  }

  async function readGitBlobBuffer(repoRoot: string, revSpec: string, filePath: string): Promise<Buffer | null> {
    const verify = await execGit(repoRoot, ["cat-file", "-e", `${revSpec}:${filePath}`], {
      allowNonZeroExit: true,
      timeoutMs: 8_000,
    });
    if (verify.exitCode !== 0) return null;
    const blob = await execGitBuffer(repoRoot, ["show", `${revSpec}:${filePath}`]);
    return blob.exitCode === 0 ? blob.stdout : null;
  }

  async function readWorkerFileBuffer(
    repoRoot: string,
    storedRuntimePath: string | undefined,
    worker: SwarmWorker,
    safeFile: string,
  ): Promise<{ buf: Buffer | null; headSha?: string }> {
    if (storedRuntimePath && existsSync(storedRuntimePath)) {
      try {
        const wtAbs = await ensureContainmentWithinRoot(storedRuntimePath, safeFile);
        if (existsSync(wtAbs)) {
          const st = await lstat(wtAbs);
          if (st.isFile()) {
            const raw = await readFile(wtAbs);
            return { buf: raw, headSha: worker.artifact?.headSha };
          }
        } else {
          return { buf: null, headSha: worker.artifact?.headSha };
        }
      } catch {
        // Fallback to branch read below.
      }
    }
    const rev = worker.artifact?.headSha || worker.worktreeBranch;
    if (rev) {
      const buf = await readGitBlobBuffer(repoRoot, rev, safeFile);
      return { buf, headSha: worker.artifact?.headSha };
    }
    return { buf: null };
  }

  async function getWorktreeConflictDetail(
    swarmId: string,
    filePath: string,
  ): Promise<SwarmWorktreeConflictDetail> {
    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    const safeFile = validateSafeRelativeFilePath(filePath);
    const gitInfo = await inspectGitWorkspace(stored.runtime.cwd);
    if (!gitInfo.isGitRepo || !gitInfo.repoRoot) {
      throw new SwarmOrchestratorError("not-a-git-repo", 400, "当前 Swarm 工作区不是 Git 仓库，无法读取三方冲突");
    }

    const diffSummaries = await getWorktreeDiffSummaries(swarmId);
    const touchingWorkerIds = new Set(
      diffSummaries
        .filter((d) => d.files.some((f) => f.path === safeFile))
        .map((d) => d.workerId),
    );
    const candidateWorkers = stored.board.workers.filter(
      (w) => touchingWorkerIds.has(w.id) || (w.artifact?.changedFiles ?? []).includes(safeFile),
    );

    const firstBranchWorker = candidateWorkers.find((w) => w.artifact?.baseSha || w.worktreeBranch);
    let baseRef: string | undefined = firstBranchWorker?.artifact?.baseSha;
    if (!baseRef && firstBranchWorker?.worktreeBranch) {
      const mb = await execGit(
        gitInfo.repoRoot,
        ["merge-base", "HEAD", firstBranchWorker.worktreeBranch],
        { allowNonZeroExit: true, timeoutMs: 8_000 },
      );
      if (mb.exitCode === 0 && mb.stdout.trim()) {
        baseRef = mb.stdout.trim();
      }
    }
    if (!baseRef) {
      baseRef = gitInfo.headCommit ?? "HEAD";
    }

    const baseBuf = await readGitBlobBuffer(gitInfo.repoRoot, baseRef, safeFile);
    const currentAbs = await ensureContainmentWithinRoot(gitInfo.repoRoot, safeFile);
    let currentBuf: Buffer | null = null;
    if (existsSync(currentAbs)) {
      const st = await lstat(currentAbs);
      if (st.isFile()) {
        currentBuf = await readFile(currentAbs);
      }
    }

    const workerVersions: SwarmConflictWorkerVersion[] = [];
    for (const worker of candidateWorkers) {
      const wtPath = stored.runtime.workerWorktreePaths[worker.id];
      const { buf, headSha } = await readWorkerFileBuffer(gitInfo.repoRoot, wtPath, worker, safeFile);
      const snap = bufferToSideSnapshot(buf);
      let patchText: string | undefined;
      let patchTruncated = false;
      try {
        const patchRes = await getWorktreePatchDiff(swarmId, worker.id, safeFile);
        patchText = patchRes.patch;
        patchTruncated = patchRes.truncated;
      } catch {}
      workerVersions.push({
        workerId: worker.id,
        workerName: worker.name,
        role: worker.role,
        status: worker.status,
        ...(worker.worktreeBranch ? { worktreeBranch: worker.worktreeBranch } : {}),
        ...(headSha ? { headSha } : {}),
        ...snap,
        ...(patchText !== undefined ? { patch: patchText, patchTruncated } : {}),
      });
    }

    let mergedPreview: string | undefined;
    let mergedHasConflictMarkers: boolean | undefined;
    const baseSnap = bufferToSideSnapshot(baseBuf);
    const currentSnap = bufferToSideSnapshot(currentBuf);
    const mergeSides = workerVersions.filter((w) => !w.binary && w.exists);
    if (mergeSides.length >= 2 && !baseSnap.binary) {
      const tmpDir = await mkdtemp(path.join(tmpdir(), "awp-conflict-"));
      try {
        const baseTmp = path.join(tmpDir, "base");
        const leftTmp = path.join(tmpDir, "ours");
        const rightTmp = path.join(tmpDir, "theirs");
        await writeFile(baseTmp, baseBuf ?? Buffer.alloc(0));
        await writeFile(leftTmp, mergeSides[0].content, "utf8");
        await writeFile(rightTmp, mergeSides[1].content, "utf8");
        const merged = await execGit(
          tmpDir,
          [
            "merge-file",
            "-p",
            "-L", `@${mergeSides[0].workerName}`,
            "-L", "base",
            "-L", `@${mergeSides[1].workerName}`,
            leftTmp,
            baseTmp,
            rightTmp,
          ],
          { allowNonZeroExit: true, timeoutMs: 8_000 },
        );
        if (merged.exitCode === 0 || (merged.exitCode !== null && merged.exitCode > 0)) {
          mergedPreview = merged.stdout.slice(0, MAX_CONFLICT_SIDE_BYTES);
          mergedHasConflictMarkers = merged.exitCode !== 0;
        }
      } finally {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    return {
      ok: true,
      swarmId,
      filePath: safeFile,
      baseRef,
      base: baseSnap,
      current: currentSnap,
      workers: workerVersions,
      ...(mergedPreview !== undefined ? { mergedPreview, mergedHasConflictMarkers } : {}),
      ...(stored.board.resolvedConflicts?.[safeFile]
        ? { alreadyResolved: stored.board.resolvedConflicts[safeFile] }
        : {}),
    };
  }

  async function resolveWorktreeConflict(
    swarmId: string,
    input: {
      filePath: string;
      strategy: SwarmConflictResolutionStrategy;
      workerId?: string;
      content?: string;
      resolvedBy?: string;
    },
  ): Promise<{ swarm: SwarmBoard; resolution: SwarmResolvedConflictRecord }> {
    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    const safeFile = validateSafeRelativeFilePath(input.filePath);
    if (input.strategy !== "pick_worker" && input.strategy !== "keep_current" && input.strategy !== "manual") {
      throw new SwarmOrchestratorError("invalid-input", 400, "非法的冲突解决策略");
    }

    const gitInfo = await inspectGitWorkspace(stored.runtime.cwd);
    if (!gitInfo.isGitRepo || !gitInfo.repoRoot) {
      throw new SwarmOrchestratorError("not-a-git-repo", 400, "当前 Swarm 工作区不是 Git 仓库，无法写回冲突解决结果");
    }

    const targetAbs = await ensureContainmentWithinRoot(gitInfo.repoRoot, safeFile);
    let chosenWorker: SwarmWorker | undefined;
    let payloadToWrite: Buffer | null = null;
    let shouldDeleteFile = false;

    if (input.strategy === "pick_worker") {
      const key = typeof input.workerId === "string" ? input.workerId.trim().replace(/^@+/, "").toLowerCase() : "";
      if (!key) {
        throw new SwarmOrchestratorError("invalid-input", 400, "pick_worker 策略必须指定 workerId");
      }
      chosenWorker = stored.board.workers.find(
        (w) => w.id.toLowerCase() === key || w.name.toLowerCase() === key,
      );
      if (!chosenWorker) {
        throw new SwarmOrchestratorError("not-found", 404, `未找到指定 Worker：${input.workerId}`);
      }
      const wtPath = stored.runtime.workerWorktreePaths[chosenWorker.id];
      const { buf } = await readWorkerFileBuffer(gitInfo.repoRoot, wtPath, chosenWorker, safeFile);
      if (buf === null) {
        const touched = (chosenWorker.artifact?.changedFiles ?? []).includes(safeFile);
        if (!touched) {
          throw new SwarmOrchestratorError("not-found", 404, `Worker(@${chosenWorker.name}) 未包含文件 ${safeFile} 的变更`);
        }
        shouldDeleteFile = true;
      } else {
        payloadToWrite = buf;
      }
    } else if (input.strategy === "manual") {
      if (typeof input.content !== "string") {
        throw new SwarmOrchestratorError("invalid-input", 400, "manual 策略必须提供文本 content");
      }
      const rawBuf = Buffer.from(input.content, "utf8");
      if (rawBuf.length > MAX_MANUAL_CONFLICT_BYTES) {
        throw new SwarmOrchestratorError("invalid-input", 400, "手动冲突解决内容超过 512KB 上限");
      }
      payloadToWrite = rawBuf;
    }

    let checkpointRef: string | undefined;
    try {
      const cp = await captureSessionCheckpoint({
        cwd: gitInfo.repoRoot,
        sessionId: stored.board.parentSessionId || `swarm-${swarmId}`,
        turnId: `conflict-${Date.now()}`,
        summary: `Before resolve_conflict ${safeFile}`,
      });
      if (cp.captured) {
        checkpointRef = cp.checkpoint.ref;
      }
    } catch {
      // Best-effort checkpoint.
    }

    if (input.strategy !== "keep_current") {
      if (shouldDeleteFile) {
        if (existsSync(targetAbs)) {
          await unlink(targetAbs);
        }
      } else if (payloadToWrite !== null) {
        await mkdir(path.dirname(targetAbs), { recursive: true });
        const tmpPath = path.join(path.dirname(targetAbs), `.awp-conflict-${process.pid}-${Date.now()}.tmp`);
        try {
          await writeFile(tmpPath, payloadToWrite);
          await rename(tmpPath, targetAbs);
        } catch (err) {
          await unlink(tmpPath).catch(() => {});
          throw err;
        }
      }
    }

    const resolvedBy = input.resolvedBy?.trim() || "user";
    const resolvedAt = new Date(nowFn()).toISOString();
    const resolution: SwarmResolvedConflictRecord = {
      filePath: safeFile,
      strategy: input.strategy,
      ...(chosenWorker ? { workerId: chosenWorker.id, workerName: chosenWorker.name } : {}),
      ...(checkpointRef ? { checkpointRef } : {}),
      resolvedAt,
      resolvedBy,
    };
    store.recordConflictResolution(swarmId, resolution);
    const strategyDesc =
      input.strategy === "pick_worker" && chosenWorker
        ? `采用 @${chosenWorker.name} 版本`
        : input.strategy === "keep_current"
          ? "保留当前工作区版本"
          : "手动合并提交";
    const result = store.appendMessage(swarmId, {
      from: resolvedBy,
      kind: "system",
      text: `已解决文件冲突 ${safeFile}（${strategyDesc}${checkpointRef ? `；安全快照 ${checkpointRef}` : ""}）。`,
    });
    return { swarm: result.board, resolution };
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

  async function rollbackCheckpoint(
    swarmId: string,
    rollbackOptions: { checkpointRef?: string; requestedBy?: string } = {},
  ): Promise<{
    restoredRef: string;
    preRollbackCheckpointRef?: string;
    restoredFilesCount: number;
    swarm: SwarmBoard;
  }> {
    const stored = store.getStoredRecord(swarmId);
    if (!stored) {
      throw new SwarmOrchestratorError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    if (isSwarmActive(swarmId) || stored.board.status === "running" || stored.board.status === "planning") {
      throw new SwarmOrchestratorError("conflict", 409, "Swarm 正在运行中，请先停止后再回滚快照");
    }
    const workspaceCwd = stored.runtime.cwd;
    if (!workspaceCwd) {
      throw new SwarmOrchestratorError("checkpoint-failed", 409, "当前看板未记录工作区路径，无法执行快照回滚");
    }

    const allowedRefs = new Set<string>();
    if (stored.board.lastCheckpointRef) allowedRefs.add(stored.board.lastCheckpointRef);
    for (const m of stored.board.merges ?? []) {
      if (m.checkpointRef) allowedRefs.add(m.checkpointRef);
    }
    for (const c of Object.values(stored.board.resolvedConflicts ?? {})) {
      if (c.checkpointRef) allowedRefs.add(c.checkpointRef);
    }

    const targetRef = rollbackOptions.checkpointRef?.trim() || stored.board.lastCheckpointRef || "";
    if (!targetRef) {
      throw new SwarmOrchestratorError("not-found", 404, "当前看板尚无可用的合入安全快照");
    }
    if (!allowedRefs.has(targetRef)) {
      throw new SwarmOrchestratorError("invalid-input", 400, "指定快照不属于当前 Swarm 看板");
    }

    const candidates = [
      stored.board.parentSessionId,
      `swarm-${swarmId}`,
    ].filter((v): v is string => Boolean(v && v.trim()));
    const checkpointSessionId = candidates.find((sid) => validateCheckpointRefForSession(sid, targetRef).valid);
    if (!checkpointSessionId) {
      throw new SwarmOrchestratorError("invalid-input", 400, "快照引用格式与当前 Swarm 会话不匹配");
    }

    const restored = await restoreSessionCheckpoint(workspaceCwd, checkpointSessionId, targetRef);
    if (restored.preRollbackRef) {
      store.updateBoardCheckpointRef(swarmId, restored.preRollbackRef);
    }
    const actor = rollbackOptions.requestedBy?.trim() || "user";
    store.appendMessage(swarmId, {
      from: actor,
      kind: "system",
      text: `已回滚主工作区至快照 ${targetRef}（恢复 ${restored.restoredFilesCount} 个文件${restored.preRollbackRef ? `；回滚前已自动备份 ${restored.preRollbackRef}` : ""}）。`,
    });
    return {
      restoredRef: targetRef,
      ...(restored.preRollbackRef ? { preRollbackCheckpointRef: restored.preRollbackRef } : {}),
      restoredFilesCount: restored.restoredFilesCount,
      swarm: store.getBoard(swarmId)!,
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
    getWorktreeDiffSummaries,
    getWorktreePatchDiff,
    getWorktreeConflictDetail,
    resolveWorktreeConflict,
    mergeSwarmWorktrees,
    rollbackCheckpoint,
    cleanupSwarmWorktrees,
  };
}
