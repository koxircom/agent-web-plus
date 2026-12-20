import { spawn } from "node:child_process";
import { lstatSync, realpathSync, unlinkSync } from "node:fs";
import path from "node:path";
import { getGitFileDiff } from "./git-changes";

export type GitHunkAction = "accept" | "reject";

export const DEFAULT_GIT_HUNK_TIMEOUT_MS = 10_000;
const MAX_GIT_OUTPUT_BYTES = 2 * 1024 * 1024;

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

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export interface ParsedDiffHunk {
  index: number;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
  oldPath?: string;
  newPath?: string;
}

export interface ParsedUnifiedDiff {
  fileHeaderLines: string[];
  oldPath?: string;
  newPath?: string;
  isNewFile: boolean;
  isDeletedFile: boolean;
  hunks: ParsedDiffHunk[];
}

export type GitHunkErrorCode =
  | "invalid-input"
  | "invalid-patch"
  | "not-a-git-repo"
  | "hunk-not-found"
  | "apply-failed"
  | "timeout"
  | "git-error";

export class GitHunkError extends Error {
  readonly code: GitHunkErrorCode;
  readonly statusCode: number;

  constructor(code: GitHunkErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "GitHunkError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ApplyGitHunkOptions {
  cwd: string;
  filePath: string;
  action: GitHunkAction;
  hunkIndex: number;
  patch?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface ApplyGitHunkResult {
  ok: true;
  action: GitHunkAction;
  hunkIndex: number;
  hunksCount: number;
  relativePath: string;
}

function cleanPatchHeaderPath(raw: string): string {
  const withoutTab = raw.split("\t")[0].trim();
  if (withoutTab.startsWith('"') && withoutTab.endsWith('"') && withoutTab.length >= 2) {
    return withoutTab.slice(1, -1);
  }
  return withoutTab;
}

export function parseUnifiedDiffHunks(patch: string): ParsedUnifiedDiff {
  if (typeof patch !== "string" || !patch.trim()) {
    throw new GitHunkError("invalid-patch", 400, "Diff 补丁内容为空");
  }

  const rawLines = patch.split(/\r?\n/);
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  const fileHeaderLines: string[] = [];
  const hunks: ParsedDiffHunk[] = [];
  let oldPath: string | undefined;
  let newPath: string | undefined;
  let isNewFile = false;
  let isDeletedFile = false;
  let sawDiffGit = false;
  let currentHunk: ParsedDiffHunk | null = null;
  let hunkOldRemaining = 0;
  let hunkNewRemaining = 0;
  let lastLineWasHunkBody = false;

  for (const line of rawLines) {
    const insideHunk = hunkOldRemaining > 0 || hunkNewRemaining > 0;

    if (!insideHunk) {
      if (line.startsWith("diff --git ")) {
        if (sawDiffGit || hunks.length > 0) {
          throw new GitHunkError("invalid-patch", 400, "仅支持单文件 Diff 代码块操作");
        }
        sawDiffGit = true;
        fileHeaderLines.push(line);
        lastLineWasHunkBody = false;
        continue;
      }

      if (line.startsWith("--- ")) {
        if (oldPath !== undefined || hunks.length > 0) {
          throw new GitHunkError("invalid-patch", 400, "仅支持单文件 Diff 代码块操作");
        }
        oldPath = cleanPatchHeaderPath(line.slice(4));
        isNewFile = oldPath === "/dev/null";
        fileHeaderLines.push(line);
        lastLineWasHunkBody = false;
        continue;
      }

      if (line.startsWith("+++ ")) {
        if (newPath !== undefined || hunks.length > 0) {
          throw new GitHunkError("invalid-patch", 400, "仅支持单文件 Diff 代码块操作");
        }
        newPath = cleanPatchHeaderPath(line.slice(4));
        isDeletedFile = newPath === "/dev/null";
        fileHeaderLines.push(line);
        lastLineWasHunkBody = false;
        continue;
      }

      if (line.startsWith("@@ ")) {
        const match = HUNK_HEADER_RE.exec(line);
        if (!match) {
          throw new GitHunkError("invalid-patch", 400, "Diff 区块头格式无效");
        }
        const oldStart = Number(match[1]);
        const oldCount = match[2] === undefined ? 1 : Number(match[2]);
        const newStart = Number(match[3]);
        const newCount = match[4] === undefined ? 1 : Number(match[4]);
        currentHunk = {
          index: hunks.length,
          header: line,
          oldStart,
          oldCount,
          newStart,
          newCount,
          lines: [],
          oldPath,
          newPath,
        };
        hunks.push(currentHunk);
        hunkOldRemaining = oldCount;
        hunkNewRemaining = newCount;
        lastLineWasHunkBody = false;
        continue;
      }

      if (currentHunk && line.startsWith("\\ ") && lastLineWasHunkBody) {
        currentHunk.lines.push(line);
        lastLineWasHunkBody = false;
        continue;
      }

      if (hunks.length === 0) {
        if (line.length > 0) {
          fileHeaderLines.push(line);
        }
        continue;
      }

      if (line === "") {
        continue;
      }

      throw new GitHunkError("invalid-patch", 400, "Diff 补丁包含无效内容");
    }

    if (!currentHunk) {
      throw new GitHunkError("invalid-patch", 400, "Diff 代码块缺少区块头");
    }

    if (line.startsWith("\\ ")) {
      currentHunk.lines.push(line);
      lastLineWasHunkBody = false;
    } else if (line.startsWith(" ")) {
      currentHunk.lines.push(line);
      if (hunkOldRemaining > 0) hunkOldRemaining -= 1;
      if (hunkNewRemaining > 0) hunkNewRemaining -= 1;
      lastLineWasHunkBody = true;
    } else if (line.startsWith("-")) {
      currentHunk.lines.push(line);
      if (hunkOldRemaining > 0) hunkOldRemaining -= 1;
      lastLineWasHunkBody = true;
    } else if (line.startsWith("+")) {
      currentHunk.lines.push(line);
      if (hunkNewRemaining > 0) hunkNewRemaining -= 1;
      lastLineWasHunkBody = true;
    } else if (line === "" && hunkOldRemaining > 0 && hunkNewRemaining > 0) {
      currentHunk.lines.push(" ");
      hunkOldRemaining -= 1;
      hunkNewRemaining -= 1;
      lastLineWasHunkBody = true;
    } else {
      throw new GitHunkError("invalid-patch", 400, "Diff 代码块格式无效");
    }
  }

  if (hunks.length === 0) {
    throw new GitHunkError("hunk-not-found", 404, "Diff 中没有可操作的代码块");
  }

  return {
    fileHeaderLines,
    oldPath,
    newPath,
    isNewFile,
    isDeletedFile,
    hunks,
  };
}

export function buildSingleHunkPatch(patch: string, hunkIndex: number): string {
  if (!Number.isInteger(hunkIndex) || hunkIndex < 0) {
    throw new GitHunkError("invalid-input", 400, "代码块索引无效");
  }
  const parsed = parseUnifiedDiffHunks(patch);
  if (hunkIndex >= parsed.hunks.length) {
    throw new GitHunkError("hunk-not-found", 404, "未找到指定的 Diff 代码块");
  }
  if (!parsed.fileHeaderLines.some((line) => line.startsWith("--- "))
    || !parsed.fileHeaderLines.some((line) => line.startsWith("+++ "))) {
    throw new GitHunkError("invalid-patch", 400, "Diff 缺少文件头信息");
  }
  const targetHunk = parsed.hunks[hunkIndex];
  return `${[...parsed.fileHeaderLines, targetHunk.header, ...targetHunk.lines].join("\n")}\n`;
}

function buildCleanGitEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of INHERITED_GIT_ENV_KEYS) {
    delete env[key];
  }
  env.LC_ALL = "C";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  return env;
}

async function runGitCommand(
  cwd: string,
  args: string[],
  options: {
    timeoutMs: number;
    env: NodeJS.ProcessEnv;
    stdin?: string;
  },
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("git", ["-C", cwd, "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", ...args], {
      shell: false,
      env: buildCleanGitEnv(options.env),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };

    const terminate = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore already-exited child
      }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore already-exited child
          }
        }, 500);
        killTimer.unref?.();
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, options.timeoutMs);
    timer.unref?.();

    child.stdin.on("error", () => {});
    if (options.stdin !== undefined) {
      child.stdin.end(options.stdin, "utf8");
    } else {
      child.stdin.end();
    }

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= MAX_GIT_OUTPUT_BYTES) {
        stdoutChunks.push(chunk);
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= 256 * 1024) {
        stderrChunks.push(chunk);
      }
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(error);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (timedOut) {
        rejectPromise(new GitHunkError("timeout", 504, "Git 代码块操作超时，请稍后重试"));
        return;
      }
      resolvePromise({
        exitCode: code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

function isWithinPath(parent: string, target: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(target));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function toGitPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

function assertPatchTargetsRelativePath(parsed: ParsedUnifiedDiff, relativePath: string): void {
  const expectedOld = `a/${relativePath}`;
  const expectedNew = `b/${relativePath}`;
  const validOld = parsed.oldPath === expectedOld || parsed.oldPath === "/dev/null";
  const validNew = parsed.newPath === expectedNew || parsed.newPath === "/dev/null";
  const matchesTarget = parsed.oldPath === expectedOld || parsed.newPath === expectedNew;
  if (!validOld || !validNew || !matchesTarget) {
    throw new GitHunkError("invalid-patch", 400, "Diff 目标路径与请求文件不一致");
  }
  for (const headerLine of parsed.fileHeaderLines) {
    if (
      /^(?:old|new|deleted file|new file)\s+mode\s+120000\b/i.test(headerLine)
      || /^GIT binary patch\b/i.test(headerLine)
      || /^(?:rename|copy)\s+(?:from|to)\s+/i.test(headerLine)
    ) {
      throw new GitHunkError("invalid-patch", 400, "不支持包含符号链接、重命名或二进制头的自定义 Diff 补丁");
    }
  }
}

export async function applyGitHunk(options: ApplyGitHunkOptions): Promise<ApplyGitHunkResult> {
  if (
    !options
    || typeof options.cwd !== "string"
    || !options.cwd.trim()
    || typeof options.filePath !== "string"
    || !options.filePath.trim()
    || (options.action !== "accept" && options.action !== "reject")
    || !Number.isInteger(options.hunkIndex)
    || options.hunkIndex < 0
  ) {
    throw new GitHunkError("invalid-input", 400, "代码块操作参数无效");
  }

  const env = options.env ?? process.env;
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs >= 100
      ? Math.floor(options.timeoutMs)
      : DEFAULT_GIT_HUNK_TIMEOUT_MS;

  const rootProbe = await runGitCommand(options.cwd, ["rev-parse", "--show-toplevel"], {
    timeoutMs,
    env,
  });
  const repoRoot = rootProbe.exitCode === 0 ? rootProbe.stdout.trim() : "";
  if (!repoRoot) {
    throw new GitHunkError("not-a-git-repo", 409, "当前工作区不是 Git 仓库");
  }

  const resolvedFile = path.resolve(options.filePath);
  if (!isWithinPath(repoRoot, resolvedFile)) {
    throw new GitHunkError("invalid-input", 403, "目标文件不在当前 Git 仓库内");
  }
  const relativePath = toGitPath(path.relative(repoRoot, resolvedFile));
  if (!relativePath || relativePath === "." || relativePath.startsWith("..")) {
    throw new GitHunkError("invalid-input", 400, "目标文件路径无效");
  }

  let effectivePatch = options.patch;
  if (effectivePatch !== undefined) {
    if (typeof effectivePatch !== "string" || !effectivePatch.trim()) {
      throw new GitHunkError("invalid-patch", 400, "Diff 补丁内容无效");
    }
    const parsed = parseUnifiedDiffHunks(effectivePatch);
    assertPatchTargetsRelativePath(parsed, relativePath);
  } else {
    const diff = await getGitFileDiff(options.cwd, options.filePath);
    if (!diff.supported || !diff.patch) {
      throw new GitHunkError("hunk-not-found", 404, "当前文件没有可操作的 Diff 变更");
    }
    effectivePatch = diff.patch;
  }

  const parsed = parseUnifiedDiffHunks(effectivePatch);
  const singleHunkPatch = buildSingleHunkPatch(effectivePatch, options.hunkIndex);

  const applyArgs = options.action === "accept"
    ? ["apply", "--cached", "--whitespace=nowarn", "-"]
    : ["apply", "--reverse", "--whitespace=nowarn", "-"];

  const applyResult = await runGitCommand(repoRoot, applyArgs, {
    timeoutMs,
    env,
    stdin: singleHunkPatch,
  });

  if (applyResult.exitCode !== 0) {
    const detail = applyResult.stderr.trim();
    throw new GitHunkError(
      "apply-failed",
      409,
      detail
        ? `应用代码块失败，请刷新 Diff 后重试（${detail.split(/\r?\n/)[0]}）`
        : "应用代码块失败，可能已被修改或已暂存，请刷新 Diff 后重试",
    );
  }

  return {
    ok: true,
    action: options.action,
    hunkIndex: options.hunkIndex,
    hunksCount: parsed.hunks.length,
    relativePath,
  };
}

export type GitFileAction = "stage" | "unstage" | "discard";

export interface ApplyGitFileActionOptions {
  cwd: string;
  filePath: string;
  action: GitFileAction;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface ApplyGitFileActionResult {
  ok: true;
  action: GitFileAction;
  relativePath: string;
}

function assertRealPathWithinRepo(repoRootReal: string, targetPath: string): void {
  const realTarget = realpathSync(targetPath);
  if (!isWithinPath(repoRootReal, realTarget)) {
    throw new GitHunkError("invalid-input", 403, "目标路径真实位置超出 Git 仓库范围");
  }
}

export async function applyGitFileAction(
  options: ApplyGitFileActionOptions,
): Promise<ApplyGitFileActionResult> {
  if (
    !options
    || typeof options.cwd !== "string"
    || !options.cwd.trim()
    || typeof options.filePath !== "string"
    || !options.filePath.trim()
    || (options.action !== "stage" && options.action !== "unstage" && options.action !== "discard")
  ) {
    throw new GitHunkError("invalid-input", 400, "文件操作参数无效");
  }

  const env = options.env ?? process.env;
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs >= 100
      ? Math.floor(options.timeoutMs)
      : DEFAULT_GIT_HUNK_TIMEOUT_MS;

  const rootProbe = await runGitCommand(options.cwd, ["rev-parse", "--show-toplevel"], {
    timeoutMs,
    env,
  });
  const repoRoot = rootProbe.exitCode === 0 ? rootProbe.stdout.trim() : "";
  if (!repoRoot) {
    throw new GitHunkError("not-a-git-repo", 409, "当前工作区不是 Git 仓库");
  }

  const resolvedFile = path.resolve(options.filePath);
  if (!isWithinPath(repoRoot, resolvedFile)) {
    throw new GitHunkError("invalid-input", 403, "目标文件不在当前 Git 仓库内");
  }
  const relativePath = toGitPath(path.relative(repoRoot, resolvedFile));
  if (!relativePath || relativePath === "." || relativePath.startsWith("..")) {
    throw new GitHunkError("invalid-input", 400, "目标文件路径无效");
  }

  const repoRootReal = realpathSync(repoRoot);
  const parentDir = path.dirname(resolvedFile);
  try {
    assertRealPathWithinRepo(repoRootReal, parentDir);
  } catch (error) {
    if (error instanceof GitHunkError) throw error;
    throw new GitHunkError("invalid-input", 403, "目标文件所在目录不在当前 Git 仓库内");
  }

  if (options.action === "stage") {
    const res = await runGitCommand(repoRoot, ["add", "--", relativePath], { timeoutMs, env });
    if (res.exitCode !== 0) {
      const detail = res.stderr.trim();
      throw new GitHunkError(
        "git-error",
        409,
        detail ? `暂存文件失败（${detail.split(/\r?\n/)[0]}）` : "暂存文件失败",
      );
    }
    return { ok: true, action: "stage", relativePath };
  }

  if (options.action === "unstage") {
    const headProbe = await runGitCommand(repoRoot, ["rev-parse", "--verify", "HEAD"], { timeoutMs, env });
    const unstageArgs = headProbe.exitCode === 0
      ? ["reset", "HEAD", "--", relativePath]
      : ["rm", "--cached", "--", relativePath];
    const res = await runGitCommand(repoRoot, unstageArgs, { timeoutMs, env });
    if (res.exitCode !== 0) {
      const detail = res.stderr.trim();
      throw new GitHunkError(
        "git-error",
        409,
        detail ? `取消暂存失败（${detail.split(/\r?\n/)[0]}）` : "取消暂存失败",
      );
    }
    return { ok: true, action: "unstage", relativePath };
  }

  // discard
  const trackedProbe = await runGitCommand(repoRoot, ["ls-files", "--error-unmatch", "--", relativePath], {
    timeoutMs,
    env,
  });
  if (trackedProbe.exitCode === 0) {
    const res = await runGitCommand(repoRoot, ["checkout", "--", relativePath], { timeoutMs, env });
    if (res.exitCode !== 0) {
      const detail = res.stderr.trim();
      throw new GitHunkError(
        "git-error",
        409,
        detail ? `放弃文件更改失败（${detail.split(/\r?\n/)[0]}）` : "放弃文件更改失败",
      );
    }
    return { ok: true, action: "discard", relativePath };
  }

  let stat;
  try {
    stat = lstatSync(resolvedFile);
  } catch {
    throw new GitHunkError("hunk-not-found", 404, "目标未追踪文件不存在或已被清理");
  }
  if (stat.isDirectory()) {
    throw new GitHunkError("invalid-input", 400, "不支持直接放弃目录");
  }
  if (stat.isSymbolicLink()) {
    throw new GitHunkError("invalid-input", 403, "拒绝清理指向外部的符号链接");
  }
  assertRealPathWithinRepo(repoRootReal, resolvedFile);
  unlinkSync(resolvedFile);
  return { ok: true, action: "discard", relativePath };
}
