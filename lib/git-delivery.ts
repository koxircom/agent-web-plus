import { execFile } from "child_process";
import { lstat, readFile } from "fs/promises";
import path from "path";
import { promisify } from "util";
import { getGitStatus } from "./git-changes";
import {
  buildCommitAndPrSuggestion,
  buildSyntheticUntrackedDiff,
  nonRepositoryDeliveryStatus,
  normalizePrState,
  parseAheadBehindCounts,
  parseCustomCommitMessage,
  parseGitNumstatOutput,
  resolveAutoFeatureBranchName,
  splitUnifiedDiffByFile,
  type GitDeliveryAction,
  type GitDeliveryActionResult,
  type GitDeliveryPullRequestInfo,
  type GitDeliveryStatus,
  type GitDiffBundleFile,
  type GitDiffBundleResult,
  type GitDiffBundleScope,
} from "./git-delivery-logic";
import { projectGitEnvironment, readOnlyGitEnvironment } from "./git-environment";
import {
  buildHeuristicSplitCommitPlan,
  validateSplitCommitPlan,
  type SplitCommitPlan,
} from "./git-commit-split";
import { readOmpFeaturesConfig } from "./omp-features-config";
import { classifyGitStatus, parseGitPorcelainV1 } from "./git-status";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;
const GIT_REMOTE_TIMEOUT_MS = 45_000;
const GH_TIMEOUT_MS = 8_000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const DEFAULT_BRANCH_CANDIDATES = ["main", "master", "develop", "trunk"] as const;

export class GitDeliveryError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "GIT_DELIVERY_FAILED") {
    super(message);
    this.name = "GitDeliveryError";
    this.status = status;
    this.code = code;
  }
}

export interface RunGitDeliveryInput {
  action: GitDeliveryAction;
  commitMessage?: string;
  prTitle?: string;
  prBody?: string;
  baseBranch?: string;
  draft?: boolean;
  stageAll?: boolean;
  filePaths?: string[];
  expectedBranch?: string;
  createFeatureBranch?: boolean;
  featureBranchHint?: string;
  splitPlan?: SplitCommitPlan;
}

async function execGit(
  cwd: string,
  args: string[],
  options: { readOnly?: boolean; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<string> {
  const baseEnv = options.readOnly ? readOnlyGitEnvironment() : projectGitEnvironment();
  const gitArgs = options.readOnly
    ? ["-C", cwd, "-c", "diff.autoRefreshIndex=false", ...args]
    : ["-C", cwd, ...args];
  const { stdout } = await execFileAsync("git", gitArgs, {
    timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    env: { ...baseEnv, GIT_TERMINAL_PROMPT: "0" },
    signal: options.signal,
  });
  return stdout;
}

async function execGitQuiet(
  cwd: string,
  args: string[],
  options: { readOnly?: boolean; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<string | null> {
  try {
    return await execGit(cwd, args, options);
  } catch {
    return null;
  }
}

async function execGh(
  cwd: string,
  args: string[],
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<string> {
  const { stdout } = await execFileAsync("gh", args, {
    cwd,
    timeout: options.timeoutMs ?? GH_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    env: { ...projectGitEnvironment(), GH_PROMPT_DISABLED: "1" },
    signal: options.signal,
  });
  return stdout;
}

async function findGitRepoRoot(cwd: string, signal?: AbortSignal): Promise<string | null> {
  const raw = await execGitQuiet(cwd, ["rev-parse", "--show-toplevel"], { readOnly: true, signal });
  return raw ? raw.replace(/\r?\n$/, "") || null : null;
}

async function listLocalBranches(cwd: string, signal?: AbortSignal): Promise<string[]> {
  const out = await execGitQuiet(
    cwd,
    ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
    { readOnly: true, signal },
  );
  return out
    ? out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    : [];
}

async function resolveRemoteInfo(
  cwd: string,
  branch: string | null,
  signal?: AbortSignal,
): Promise<{ remoteName: string | null; remoteUrl: string | null; hasRemote: boolean }> {
  if (branch) {
    const branchRemote = (await execGitQuiet(cwd, ["config", "--get", `branch.${branch}.remote`], { readOnly: true, signal }))?.trim();
    if (branchRemote) {
      const url = (await execGitQuiet(cwd, ["remote", "get-url", branchRemote], { readOnly: true, signal }))?.trim() || null;
      return { remoteName: branchRemote, remoteUrl: url, hasRemote: true };
    }
  }
  const remotesRaw = await execGitQuiet(cwd, ["remote"], { readOnly: true, signal });
  const remotes = remotesRaw ? remotesRaw.split(/\r?\n/).map((r) => r.trim()).filter(Boolean) : [];
  if (remotes.length === 0) {
    return { remoteName: null, remoteUrl: null, hasRemote: false };
  }
  const preferred = remotes.includes("origin") ? "origin" : remotes[0]!;
  const remoteUrl = (await execGitQuiet(cwd, ["remote", "get-url", preferred], { readOnly: true, signal }))?.trim() || null;
  return { remoteName: preferred, remoteUrl, hasRemote: true };
}

async function resolveDefaultBranch(
  cwd: string,
  remoteName: string | null,
  localBranches: readonly string[],
  signal?: AbortSignal,
): Promise<string | null> {
  if (remoteName) {
    const sym = await execGitQuiet(
      cwd,
      ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remoteName}/HEAD`],
      { readOnly: true, signal },
    );
    const trimmed = sym?.trim() ?? "";
    if (trimmed && trimmed.startsWith(`${remoteName}/`)) {
      return trimmed.slice(remoteName.length + 1);
    }
  }
  for (const candidate of DEFAULT_BRANCH_CANDIDATES) {
    if (localBranches.includes(candidate)) return candidate;
    if (remoteName) {
      const remoteRef = await execGitQuiet(
        cwd,
        ["show-ref", "--verify", "--quiet", `refs/remotes/${remoteName}/${candidate}`],
        { readOnly: true, signal },
      );
      if (remoteRef !== null) return candidate;
    }
  }
  return localBranches[0] ?? null;
}

async function detectGhAvailability(cwd: string, remoteUrl: string | null, signal?: AbortSignal): Promise<{ available: boolean; hint: string | null }> {
  if (!remoteUrl || (!remoteUrl.includes("github.com") && !remoteUrl.includes("ssh.github.com"))) {
    return { available: false, hint: remoteUrl ? "当前远端非 GitHub 仓库，未启用一键 PR" : "尚未配置 GitHub 远端" };
  }
  try {
    await execGh(cwd, ["--version"], { timeoutMs: 3000, signal });
    return { available: true, hint: null };
  } catch {
    return { available: false, hint: "未检测到 gh CLI，仅可使用提交与推送" };
  }
}

async function lookupPullRequestForBranch(
  cwd: string,
  branch: string,
  signal?: AbortSignal,
): Promise<GitDeliveryPullRequestInfo | null> {
  try {
    const out = await execGh(
      cwd,
      ["pr", "view", branch, "--json", "number,title,url,state,baseRefName,headRefName,isDraft"],
      { timeoutMs: 4500, signal },
    );
    const parsed = JSON.parse(out) as Record<string, unknown>;
    const number = typeof parsed.number === "number" ? parsed.number : Number(parsed.number);
    const url = typeof parsed.url === "string" ? parsed.url.trim() : "";
    if (!Number.isFinite(number) || number <= 0 || !url) return null;
    return {
      number,
      title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : `PR #${number}`,
      url,
      state: normalizePrState(typeof parsed.state === "string" ? parsed.state : undefined),
      baseBranch: typeof parsed.baseRefName === "string" ? parsed.baseRefName : "main",
      headBranch: typeof parsed.headRefName === "string" ? parsed.headRefName : branch,
      isDraft: Boolean(parsed.isDraft),
    };
  } catch {
    return null;
  }
}

export async function getGitDeliveryStatus(
  cwd: string,
  options: { includePr?: boolean; signal?: AbortSignal } = {},
): Promise<GitDeliveryStatus> {
  const repositoryRoot = await findGitRepoRoot(cwd, options.signal);
  if (!repositoryRoot) return nonRepositoryDeliveryStatus();

  const [branchRaw, localBranches, porcelainRaw] = await Promise.all([
    execGitQuiet(repositoryRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"], { readOnly: true, signal: options.signal }),
    listLocalBranches(repositoryRoot, options.signal),
    execGitQuiet(repositoryRoot, ["status", "--porcelain=v1", "-z"], { readOnly: true, signal: options.signal }),
  ]);

  const branch = branchRaw ? branchRaw.trim() || null : null;
  const { remoteName, remoteUrl, hasRemote } = await resolveRemoteInfo(repositoryRoot, branch, options.signal);
  const defaultBranch = await resolveDefaultBranch(repositoryRoot, remoteName, localBranches, options.signal);
  const isDefaultBranch = Boolean(branch && defaultBranch && branch === defaultBranch);

  const upstreamRaw = branch
    ? await execGitQuiet(repositoryRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], { readOnly: true, signal: options.signal })
    : null;
  const upstreamRef = upstreamRaw ? upstreamRaw.trim() || null : null;
  const hasUpstream = Boolean(upstreamRef);

  let aheadCount = 0;
  let behindCount = 0;
  if (branch && upstreamRef) {
    const revRaw = await execGitQuiet(
      repositoryRoot,
      ["rev-list", "--left-right", "--count", `${upstreamRef}...HEAD`],
      { readOnly: true, signal: options.signal },
    );
    if (revRaw) {
      ({ aheadCount, behindCount } = parseAheadBehindCounts(revRaw));
    }
  } else if (branch) {
    const baseRef = defaultBranch && defaultBranch !== branch
      ? (remoteName ? `${remoteName}/${defaultBranch}` : defaultBranch)
      : null;
    const aheadRaw = baseRef
      ? await execGitQuiet(repositoryRoot, ["rev-list", "--count", `${baseRef}..HEAD`], { readOnly: true, signal: options.signal })
      : await execGitQuiet(repositoryRoot, ["rev-list", "--count", "HEAD"], { readOnly: true, signal: options.signal });
    const parsedAhead = Number.parseInt((aheadRaw ?? "0").trim(), 10);
    aheadCount = Number.isFinite(parsedAhead) && parsedAhead > 0 ? parsedAhead : 0;
  }

  let aheadOfDefaultCount = aheadCount;
  if (branch && defaultBranch && branch !== defaultBranch) {
    const targetRef = remoteName ? `${remoteName}/${defaultBranch}` : defaultBranch;
    const countRaw = await execGitQuiet(
      repositoryRoot,
      ["rev-list", "--count", `${targetRef}..HEAD`],
      { readOnly: true, signal: options.signal },
    );
    if (countRaw) {
      const parsed = Number.parseInt(countRaw.trim(), 10);
      if (Number.isFinite(parsed) && parsed >= 0) aheadOfDefaultCount = parsed;
    }
  }

  let stagedCount = 0;
  let unstagedCount = 0;
  let untrackedCount = 0;
  if (porcelainRaw) {
    for (const entry of parseGitPorcelainV1(porcelainRaw)) {
      if (entry.indexStatus === "?" && entry.worktreeStatus === "?") {
        untrackedCount += 1;
      } else {
        if (entry.indexStatus !== " " && entry.indexStatus !== "?") stagedCount += 1;
        if (entry.worktreeStatus !== " " && entry.worktreeStatus !== "?") unstagedCount += 1;
      }
    }
  }
  const hasWorkingTreeChanges = stagedCount > 0 || unstagedCount > 0 || untrackedCount > 0;

  const gh = await detectGhAvailability(repositoryRoot, remoteUrl, options.signal);
  const pr = options.includePr !== false && gh.available && branch
    ? await lookupPullRequestForBranch(repositoryRoot, branch, options.signal)
    : null;

  return {
    isGitRepository: true,
    repositoryRoot,
    branch,
    defaultBranch,
    isDefaultBranch,
    hasUpstream,
    upstreamRef,
    hasRemote,
    remoteName,
    remoteUrl,
    aheadCount,
    behindCount,
    aheadOfDefaultCount,
    hasWorkingTreeChanges,
    stagedCount,
    unstagedCount,
    untrackedCount,
    pr,
    ghAvailable: gh.available,
    ghHint: gh.hint,
  };
}

async function listUnpushedSubjects(
  cwd: string,
  defaultBranch: string | null,
  remoteName: string | null,
  branch: string | null,
  signal?: AbortSignal,
): Promise<string[]> {
  let range = "-n 8";
  if (branch && defaultBranch && branch !== defaultBranch) {
    const base = remoteName ? `${remoteName}/${defaultBranch}` : defaultBranch;
    const hasBase = await execGitQuiet(cwd, ["rev-parse", "--verify", "--quiet", base], { readOnly: true, signal });
    if (hasBase) range = `${base}..HEAD`;
  }
  const logRaw = await execGitQuiet(
    cwd,
    ["log", range, "--format=%s", "-n", "10"],
    { readOnly: true, signal },
  );
  return logRaw ? logRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
}

function normalizeGitErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof GitDeliveryError) return error.message;
  if (error && typeof error === "object") {
    const err = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
    const detail = [err.stderr, err.stdout, err.message]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((s) => s.trim())
      .find(Boolean);
    if (detail) return detail.split(/\r?\n/).slice(0, 3).join(" ");
  }
  return fallback;
}

function validateFilePathsForGit(repoRoot: string, rawPaths: readonly string[]): string[] {
  const result: string[] = [];
  for (const candidate of rawPaths) {
    const trimmed = candidate.trim();
    if (!trimmed || trimmed.startsWith("-")) {
      throw new GitDeliveryError(`非法文件路径参数: ${candidate}`, 400, "INVALID_FILE_PATH");
    }
    const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(repoRoot, trimmed);
    const rel = path.relative(repoRoot, resolved);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new GitDeliveryError(`文件路径越出仓库范围: ${candidate}`, 400, "OUTSIDE_REPO");
    }
    result.push(rel.replace(/\\/g, "/"));
  }
  return result;
}

export async function runGitDeliveryAction(
  cwd: string,
  input: RunGitDeliveryInput,
  signal?: AbortSignal,
): Promise<GitDeliveryActionResult> {
  const initialStatus = await getGitDeliveryStatus(cwd, { includePr: false, signal });
  if (!initialStatus.isGitRepository || !initialStatus.repositoryRoot) {
    throw new GitDeliveryError("当前目录不是 Git 仓库", 400, "NOT_A_GIT_REPO");
  }
  const repoRoot = initialStatus.repositoryRoot;

  if (input.expectedBranch && initialStatus.branch !== input.expectedBranch) {
    throw new GitDeliveryError(
      `当前分支已变更为 ${initialStatus.branch ?? "Detached HEAD"}（期望为 ${input.expectedBranch}），已取消操作以防止误提交。`,
      409,
      "BRANCH_MISMATCH",
    );
  }

  if (input.action === "suggest") {
    const [gitStatus, subjects] = await Promise.all([
      getGitStatus(repoRoot, signal),
      listUnpushedSubjects(repoRoot, initialStatus.defaultBranch, initialStatus.remoteName, initialStatus.branch, signal),
    ]);
    const suggestion = buildCommitAndPrSuggestion({
      branch: initialStatus.branch,
      repositoryRoot: repoRoot,
      files: gitStatus.files,
      totalAdditions: gitStatus.additions,
      totalDeletions: gitStatus.deletions,
      recentCommitSubjects: subjects,
    });
    const finalStatus = await getGitDeliveryStatus(repoRoot, { includePr: true, signal });
    return {
      action: "suggest",
      status: finalStatus,
      suggestion,
      summaryText: suggestion.commitSubject,
    };
  }

  if (input.action === "suggest_split") {
    if (!readOmpFeaturesConfig().gitSplitCommit.enabled) {
      throw new GitDeliveryError("智能原子拆单已在设置中禁用。", 400, "SPLIT_COMMIT_DISABLED");
    }
    const gitStatus = await getGitStatus(repoRoot, signal);
    const splitPlan = buildHeuristicSplitCommitPlan(gitStatus.files);
    const finalStatus = await getGitDeliveryStatus(repoRoot, { includePr: true, signal });
    return {
      action: "suggest_split",
      status: finalStatus,
      splitPlan,
      summaryText: splitPlan.commits.length > 0
        ? `已生成 ${splitPlan.commits.length} 组依赖拓扑拆单计划`
        : (splitPlan.skippedReason || "无可拆分的改动"),
    };
  }

  if (input.action === "split_commit") {
    if (!readOmpFeaturesConfig().gitSplitCommit.enabled) {
      throw new GitDeliveryError("智能原子拆单已在设置中禁用。", 400, "SPLIT_COMMIT_DISABLED");
    }
    const plan = input.splitPlan;
    if (!plan) {
      throw new GitDeliveryError("缺少拆单计划 splitPlan。", 400, "MISSING_SPLIT_PLAN");
    }
    const validated = validateSplitCommitPlan(plan);
    if (!validated.valid) {
      throw new GitDeliveryError(validated.error, 400, "INVALID_SPLIT_PLAN");
    }

    let splitBranchCreated: string | null = null;
    if (input.createFeatureBranch && (!initialStatus.branch || initialStatus.isDefaultBranch)) {
      const existing = await listLocalBranches(repoRoot, signal);
      const hint = input.featureBranchHint?.trim() || plan.commits[0]?.message || "atomic-split";
      const nextBranch = resolveAutoFeatureBranchName(existing, hint);
      try {
        await execGit(repoRoot, ["checkout", "-b", nextBranch], { signal });
        splitBranchCreated = nextBranch;
      } catch (err) {
        throw new GitDeliveryError(normalizeGitErrorMessage(err, `创建分支 ${nextBranch} 失败`), 400, "BRANCH_CREATE_FAILED");
      }
    }

    const createdCommits: Array<{ index: number; sha: string | null; subject: string; files: string[] }> = [];
    for (const groupIndex of validated.order) {
      const group = plan.commits[groupIndex]!;
      const groupPaths = validateFilePathsForGit(
        repoRoot,
        group.changes.map((c) => c.path),
      );
      if (groupPaths.length === 0) continue;

      const hasHead = Boolean(await execGitQuiet(repoRoot, ["rev-parse", "--verify", "HEAD"], { readOnly: true, signal }));
      if (hasHead) {
        await execGit(repoRoot, ["reset", "-q"], { signal });
      }
      await execGit(repoRoot, ["add", "-A", "--", ...groupPaths], { signal });
      const stagedRaw = await execGitQuiet(repoRoot, ["diff", "--cached", "--name-only"], { readOnly: true, signal });
      if (!stagedRaw?.trim()) continue;

      const msg = parseCustomCommitMessage(group.message) ?? { subject: group.message.trim(), body: "" };
      const commitArgs = msg.body
        ? ["commit", "-m", msg.subject, "-m", msg.body]
        : ["commit", "-m", msg.subject];
      try {
        await execGit(repoRoot, commitArgs, { signal });
        const sha = (await execGitQuiet(repoRoot, ["rev-parse", "--short", "HEAD"], { readOnly: true, signal }))?.trim() || null;
        createdCommits.push({ index: group.index, sha, subject: msg.subject, files: groupPaths });
      } catch (err) {
        const prefix = createdCommits.length > 0 ? `已完成 ${createdCommits.length} 组提交，` : "";
        throw new GitDeliveryError(normalizeGitErrorMessage(err, `${prefix}第 ${group.index + 1} 组提交失败`), 400, "SPLIT_COMMIT_FAILED");
      }
    }

    if (createdCommits.length === 0) {
      throw new GitDeliveryError("拆单组内没有可提交的已变更文件。", 400, "NOTHING_TO_COMMIT");
    }

    const finalStatus = await getGitDeliveryStatus(repoRoot, { includePr: true, signal });
    return {
      action: "split_commit",
      status: finalStatus,
      branchCreated: splitBranchCreated,
      splitCommits: createdCommits,
      commit: {
        status: "created",
        sha: createdCommits.at(-1)?.sha ?? null,
        summary: `已按拓扑序完成 ${createdCommits.length} 组原子提交`,
      },
      summaryText: `已完成 ${createdCommits.length} 组原子提交 (${createdCommits.map((c) => c.sha).filter(Boolean).join(", ")})`,
    };
  }

  const wantsCommit =
    input.action === "commit" ||
    input.action === "commit_push" ||
    input.action === "commit_push_pr";
  const wantsPush =
    input.action === "push" ||
    input.action === "commit_push" ||
    input.action === "commit_push_pr" ||
    input.action === "create_pr";
  const wantsPr = input.action === "create_pr" || input.action === "commit_push_pr";

  if ((wantsPush || wantsPr) && !initialStatus.branch) {
    throw new GitDeliveryError("当前处于分离头指针（Detached HEAD），请先切换分支。", 400, "DETACHED_HEAD");
  }

  let activeBranch = initialStatus.branch;
  let branchCreated: string | null = null;

  if (input.createFeatureBranch && (!initialStatus.branch || initialStatus.isDefaultBranch)) {
    const existing = await listLocalBranches(repoRoot, signal);
    const hint = input.featureBranchHint?.trim() || input.commitMessage?.split(/\r?\n/)[0]?.trim() || "feature-update";
    const nextBranch = resolveAutoFeatureBranchName(existing, hint);
    try {
      await execGit(repoRoot, ["checkout", "-b", nextBranch], { signal });
      activeBranch = nextBranch;
      branchCreated = nextBranch;
    } catch (err) {
      throw new GitDeliveryError(normalizeGitErrorMessage(err, `创建分支 ${nextBranch} 失败`), 400, "BRANCH_CREATE_FAILED");
    }
  }

  if (wantsPr && initialStatus.defaultBranch && activeBranch === initialStatus.defaultBranch) {
    throw new GitDeliveryError(
      `当前位于默认分支 ${initialStatus.defaultBranch}，请先勾选「切出特性分支」或切换到特性分支后再创建 PR。`,
      400,
      "PR_FROM_DEFAULT_BRANCH",
    );
  }

  let pullResult: GitDeliveryActionResult["pull"] = { status: "skipped_not_requested" };
  if (input.action === "pull") {
    if (!initialStatus.hasRemote) {
      throw new GitDeliveryError("尚未配置远端仓库，无法拉取更新。", 400, "NO_REMOTE");
    }
    try {
      const out = await execGit(repoRoot, ["pull", "--ff-only"], { timeoutMs: GIT_REMOTE_TIMEOUT_MS, signal });
      pullResult = {
        status: /already up to date/i.test(out) ? "up_to_date" : "pulled",
        summary: out.trim().split(/\r?\n/).slice(-1)[0] || "已完成拉取",
      };
    } catch (err) {
      throw new GitDeliveryError(normalizeGitErrorMessage(err, "拉取远端更新失败（可能存在分叉冲突）"), 409, "PULL_FAILED");
    }
    const status = await getGitDeliveryStatus(repoRoot, { includePr: true, signal });
    return {
      action: "pull",
      status,
      pull: pullResult,
      summaryText: pullResult.status === "up_to_date" ? "已是最新" : "已拉取远端更新",
    };
  }

  let commitResult: GitDeliveryActionResult["commit"] = { status: "skipped_not_requested" };
  if (wantsCommit) {
    const filePaths = input.filePaths?.length ? validateFilePathsForGit(repoRoot, input.filePaths) : null;
    if (filePaths) {
      await execGit(repoRoot, ["add", "--", ...filePaths], { signal });
    } else if (input.stageAll !== false || initialStatus.stagedCount === 0) {
      await execGit(repoRoot, ["add", "-A"], { signal });
    }

    const stagedFilesRaw = await execGitQuiet(repoRoot, ["diff", "--cached", "--name-only"], { readOnly: true, signal });
    const stagedList = stagedFilesRaw ? stagedFilesRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
    if (stagedList.length === 0) {
      if (input.action === "commit") {
        throw new GitDeliveryError("没有可提交的已暂存改动。", 400, "NOTHING_TO_COMMIT");
      }
      commitResult = { status: "skipped_no_changes" };
    } else {
      let msg = parseCustomCommitMessage(input.commitMessage ?? "");
      if (!msg) {
        const gitStatus = await getGitStatus(repoRoot, signal);
        const generated = buildCommitAndPrSuggestion({ branch: activeBranch, repositoryRoot: repoRoot, files: gitStatus.files, totalAdditions: gitStatus.additions, totalDeletions: gitStatus.deletions });
        msg = { subject: generated.commitSubject, body: generated.commitBody };
      }
      const commitArgs = msg.body
        ? ["commit", "-m", msg.subject, "-m", msg.body]
        : ["commit", "-m", msg.subject];
      try {
        await execGit(repoRoot, commitArgs, { signal });
        const sha = (await execGitQuiet(repoRoot, ["rev-parse", "--short", "HEAD"], { readOnly: true, signal }))?.trim() || null;
        commitResult = { status: "created", sha, summary: msg.subject };
      } catch (err) {
        throw new GitDeliveryError(normalizeGitErrorMessage(err, "git commit 失败"), 400, "COMMIT_FAILED");
      }
    }
  }

  let pushResult: GitDeliveryActionResult["push"] = { status: "skipped_not_requested" };
  if (wantsPush) {
    const postCommitStatus = await getGitDeliveryStatus(repoRoot, { includePr: false, signal });
    if (!postCommitStatus.hasRemote || !postCommitStatus.remoteName) {
      throw new GitDeliveryError("未配置 Git 远端仓库（remote），无法推送。", 400, "NO_REMOTE");
    }
    if (postCommitStatus.behindCount > 0) {
      throw new GitDeliveryError(`当前分支落后远端 ${postCommitStatus.behindCount} 个提交，请先拉取更新再推送。`, 409, "BRANCH_BEHIND");
    }
    if (!postCommitStatus.hasUpstream || postCommitStatus.aheadCount > 0 || Boolean(branchCreated)) {
      const pushArgs = postCommitStatus.hasUpstream
        ? ["push"]
        : ["push", "-u", postCommitStatus.remoteName, `HEAD:${activeBranch}`];
      try {
        await execGit(repoRoot, pushArgs, { timeoutMs: GIT_REMOTE_TIMEOUT_MS, signal });
        pushResult = {
          status: "pushed",
          remote: postCommitStatus.remoteName,
          upstream: `${postCommitStatus.remoteName}/${activeBranch}`,
        };
      } catch (err) {
        throw new GitDeliveryError(normalizeGitErrorMessage(err, "推送远端失败"), 502, "PUSH_FAILED");
      }
    } else {
      pushResult = {
        status: "skipped_up_to_date",
        remote: postCommitStatus.remoteName,
        upstream: postCommitStatus.upstreamRef,
      };
    }
  }

  let prResult: GitDeliveryActionResult["pr"] = { status: "skipped_not_requested" };
  if (wantsPr && activeBranch) {
    const ghCheck = await detectGhAvailability(repoRoot, initialStatus.remoteUrl, signal);
    if (!ghCheck.available) {
      throw new GitDeliveryError(ghCheck.hint ?? "当前环境不可使用 gh 创建 PR", 400, "GH_UNAVAILABLE");
    }

    const existingPr = await lookupPullRequestForBranch(repoRoot, activeBranch, signal);
    if (existingPr && existingPr.state === "open") {
      prResult = {
        status: "opened_existing",
        number: existingPr.number,
        url: existingPr.url,
        title: existingPr.title,
        state: existingPr.state,
        isDraft: existingPr.isDraft,
      };
    } else {
      const subjects = await listUnpushedSubjects(
        repoRoot,
        initialStatus.defaultBranch,
        initialStatus.remoteName,
        activeBranch,
        signal,
      );
      const suggested = buildCommitAndPrSuggestion({
        branch: activeBranch,
        files: [],
        recentCommitSubjects: subjects,
      });
      const prTitle = input.prTitle?.trim() || commitResult.summary || suggested.prTitle;
      const prBody = input.prBody?.trim() || suggested.prBody;
      const baseBranch = input.baseBranch?.trim() || initialStatus.defaultBranch || "main";
      const ghArgs = ["pr", "create", "--title", prTitle, "--body", prBody, "--base", baseBranch, "--head", activeBranch];
      if (input.draft) ghArgs.push("--draft");
      try {
        const out = await execGh(repoRoot, ghArgs, { timeoutMs: GIT_REMOTE_TIMEOUT_MS, signal });
        const prUrl = out.trim().split(/\r?\n/).find((l) => l.startsWith("http")) ?? out.trim();
        const viewed = await lookupPullRequestForBranch(repoRoot, activeBranch, signal);
        prResult = {
          status: "created",
          number: viewed?.number ?? null,
          url: viewed?.url ?? prUrl,
          title: viewed?.title ?? prTitle,
          state: viewed?.state ?? "open",
          isDraft: Boolean(input.draft),
        };
      } catch (err) {
        throw new GitDeliveryError(normalizeGitErrorMessage(err, "创建 GitHub PR 失败"), 502, "PR_CREATE_FAILED");
      }
    }
  }

  const finalStatus = await getGitDeliveryStatus(repoRoot, { includePr: true, signal });
  const parts: string[] = [];
  if (branchCreated) parts.push(`已切换至分支 ${branchCreated}`);
  if (commitResult.status === "created") parts.push(`已提交 ${commitResult.sha ?? ""}`.trim());
  if (pushResult.status === "pushed") parts.push("已推送至远端");
  if (prResult.status === "created") parts.push(`已创建 PR${prResult.number ? ` #${prResult.number}` : ""}`);
  if (prResult.status === "opened_existing") parts.push(`已有未关闭 PR #${prResult.number}`);

  return {
    action: input.action,
    status: finalStatus,
    branchCreated,
    commit: commitResult,
    push: pushResult,
    pull: pullResult,
    pr: prResult,
    summaryText: parts.join(" · ") || "操作完成",
  };
}

const MAX_BUNDLE_FILES = 45;
const MAX_SINGLE_FILE_DIFF_CHARS = 96_000;
const MAX_TOTAL_BUNDLE_DIFF_CHARS = 420_000;
const MAX_UNTRACKED_PREVIEW_BYTES = 48 * 1024;

function clampDiffText(raw: string, remainingBudget: number): { text: string; truncated: boolean } {
  const limit = Math.min(MAX_SINGLE_FILE_DIFF_CHARS, Math.max(0, remainingBudget));
  if (raw.length <= limit) return { text: raw, truncated: false };
  return {
    text: raw.slice(0, limit) + "\n... [diff truncated for preview]",
    truncated: true,
  };
}

/**
 * Collects a multi-file diff bundle for either uncommitted working-tree changes
 * or all changes on the current branch relative to its default branch.
 */
export async function getGitDiffBundle(
  cwd: string,
  scope: GitDiffBundleScope = "working",
  signal?: AbortSignal,
): Promise<GitDiffBundleResult> {
  const repositoryRoot = await findGitRepoRoot(cwd, signal);
  if (!repositoryRoot) {
    return {
      isGitRepository: false,
      rootPath: cwd,
      scope,
      branch: null,
      defaultBranch: null,
      baseRef: null,
      aheadOfDefaultCount: 0,
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      truncated: false,
      files: [],
    };
  }

  const [branchRaw, localBranches, headOid] = await Promise.all([
    execGitQuiet(repositoryRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"], { readOnly: true, signal }),
    listLocalBranches(repositoryRoot, signal),
    execGitQuiet(repositoryRoot, ["rev-parse", "--verify", "--quiet", "HEAD"], { readOnly: true, signal }),
  ]);
  const branch = branchRaw ? branchRaw.trim() || null : null;
  const hasHead = Boolean(headOid?.trim());
  const { remoteName } = await resolveRemoteInfo(repositoryRoot, branch, signal);
  const defaultBranch = await resolveDefaultBranch(repositoryRoot, remoteName, localBranches, signal);

  let baseRef: string | null = null;
  let aheadOfDefaultCount = 0;
  if (defaultBranch) {
    const candidates = remoteName ? [`${remoteName}/${defaultBranch}`, defaultBranch] : [defaultBranch];
    for (const candidate of candidates) {
      const ok = await execGitQuiet(repositoryRoot, ["rev-parse", "--verify", "--quiet", candidate], { readOnly: true, signal });
      if (ok?.trim()) {
        baseRef = candidate;
        break;
      }
    }
    if (baseRef && branch && branch !== defaultBranch) {
      const countRaw = await execGitQuiet(repositoryRoot, ["rev-list", "--count", `${baseRef}..HEAD`], { readOnly: true, signal });
      const parsed = Number.parseInt((countRaw ?? "0").trim(), 10);
      if (Number.isFinite(parsed) && parsed >= 0) aheadOfDefaultCount = parsed;
    }
  }

  const statusMap = new Map<string, string>();
  const numstatMap = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  const diffMap = new Map<string, string>();

  if (scope === "branch" && baseRef && hasHead) {
    const mergeBaseRaw = await execGitQuiet(repositoryRoot, ["merge-base", baseRef, "HEAD"], { readOnly: true, signal });
    const mergeBase = mergeBaseRaw?.trim() || baseRef;
    const [nsRaw, diffRaw, nameStatusRaw] = await Promise.all([
      execGitQuiet(repositoryRoot, ["diff", "--numstat", "-z", mergeBase, "HEAD", "--"], { readOnly: true, signal }),
      execGitQuiet(repositoryRoot, ["diff", "--no-color", "--unified=3", mergeBase, "HEAD", "--"], { readOnly: true, signal }),
      execGitQuiet(repositoryRoot, ["diff", "--name-status", "-z", mergeBase, "HEAD", "--"], { readOnly: true, signal }),
    ]);
    if (nsRaw) {
      for (const [k, v] of parseGitNumstatOutput(nsRaw)) numstatMap.set(k, v);
    }
    if (diffRaw) {
      for (const [k, v] of splitUnifiedDiffByFile(diffRaw)) diffMap.set(k, v);
    }
    if (nameStatusRaw) {
      const tokens = nameStatusRaw.split("\0");
      let i = 0;
      while (i < tokens.length) {
        const code = tokens[i++];
        if (!code) continue;
        let filePath = tokens[i++];
        if (code.startsWith("R") || code.startsWith("C")) {
          filePath = tokens[i++] ?? filePath;
        }
        if (!filePath) continue;
        const st = code.startsWith("A") ? "added" : code.startsWith("D") ? "deleted" : code.startsWith("R") ? "renamed" : "modified";
        statusMap.set(filePath, st);
      }
    }
  }

  const porcelainRaw = await execGitQuiet(repositoryRoot, ["status", "--porcelain=v1", "-z", "-uall"], { readOnly: true, signal });
  const workingEntries = porcelainRaw ? parseGitPorcelainV1(porcelainRaw) : [];
  if (scope === "working" || workingEntries.length > 0) {
    for (const entry of workingEntries) {
      const { status: st } = classifyGitStatus(entry);
      if (!statusMap.has(entry.path)) statusMap.set(entry.path, st);
    }
    if (hasHead && scope === "working") {
      const [nsHead, diffHead] = await Promise.all([
        execGitQuiet(repositoryRoot, ["diff", "--numstat", "-z", "HEAD", "--"], { readOnly: true, signal }),
        execGitQuiet(repositoryRoot, ["diff", "--no-color", "--unified=3", "HEAD", "--"], { readOnly: true, signal }),
      ]);
      if (nsHead) {
        for (const [k, v] of parseGitNumstatOutput(nsHead)) numstatMap.set(k, v);
      }
      if (diffHead) {
        for (const [k, v] of splitUnifiedDiffByFile(diffHead)) diffMap.set(k, v);
      }
    } else if (!hasHead || scope === "branch") {
      const [nsStaged, nsUnstaged, diffStaged, diffUnstaged] = await Promise.all([
        execGitQuiet(repositoryRoot, ["diff", "--cached", "--numstat", "-z", "--"], { readOnly: true, signal }),
        execGitQuiet(repositoryRoot, ["diff", "--numstat", "-z", "--"], { readOnly: true, signal }),
        execGitQuiet(repositoryRoot, ["diff", "--cached", "--no-color", "--unified=3", "--"], { readOnly: true, signal }),
        execGitQuiet(repositoryRoot, ["diff", "--no-color", "--unified=3", "--"], { readOnly: true, signal }),
      ]);
      for (const nsRaw of [nsStaged, nsUnstaged]) {
        if (!nsRaw) continue;
        for (const [k, v] of parseGitNumstatOutput(nsRaw)) {
          const prev = numstatMap.get(k);
          numstatMap.set(k, prev
            ? { additions: prev.additions + v.additions, deletions: prev.deletions + v.deletions, binary: prev.binary || v.binary }
            : v);
        }
      }
      for (const diffRaw of [diffStaged, diffUnstaged]) {
        if (!diffRaw) continue;
        for (const [k, v] of splitUnifiedDiffByFile(diffRaw)) {
          if (!diffMap.has(k) || scope === "working") diffMap.set(k, v);
        }
      }
    }
  }

  const orderedPaths = [...new Set([...statusMap.keys(), ...diffMap.keys(), ...numstatMap.keys()])].sort();
  const totalFiles = orderedPaths.length;
  let bundleTruncated = orderedPaths.length > MAX_BUNDLE_FILES;
  let remainingBudget = MAX_TOTAL_BUNDLE_DIFF_CHARS;
  let totalAdditions = 0;
  let totalDeletions = 0;
  const files: GitDiffBundleFile[] = [];

  for (const filePath of orderedPaths.slice(0, MAX_BUNDLE_FILES)) {
    const status = statusMap.get(filePath) ?? "modified";
    const statEntry = numstatMap.get(filePath);
    let additions = statEntry?.additions ?? 0;
    let deletions = statEntry?.deletions ?? 0;
    let binary = statEntry?.binary ?? false;
    let rawDiff = diffMap.get(filePath) ?? "";
    let fileTruncated = false;

    if (!rawDiff && status === "untracked") {
      try {
        const abs = path.resolve(repositoryRoot, filePath);
        if (abs.startsWith(repositoryRoot + path.sep)) {
          const st = await lstat(abs);
          if (st.isFile()) {
            const buf = await readFile(abs);
            const headSlice = buf.subarray(0, 4096);
            if (headSlice.includes(0)) {
              binary = true;
              rawDiff = `Binary file ${filePath} (${buf.byteLength} bytes)`;
            } else {
              const clipped = buf.byteLength > MAX_UNTRACKED_PREVIEW_BYTES
                ? buf.subarray(0, MAX_UNTRACKED_PREVIEW_BYTES).toString("utf8")
                : buf.toString("utf8");
              const synth = buildSyntheticUntrackedDiff(filePath, clipped);
              rawDiff = synth.diff;
              additions = synth.additions;
              fileTruncated = synth.truncated || buf.byteLength > MAX_UNTRACKED_PREVIEW_BYTES;
            }
          }
        }
      } catch {
        rawDiff = "";
      }
    }

    if (binary && !rawDiff) {
      rawDiff = `Binary file ${filePath} modified`;
    }

    const clamped = clampDiffText(rawDiff, remainingBudget);
    remainingBudget = Math.max(0, remainingBudget - clamped.text.length);
    if (clamped.truncated) {
      fileTruncated = true;
      bundleTruncated = true;
    }

    totalAdditions += additions;
    totalDeletions += deletions;
    files.push({
      filePath,
      status,
      additions,
      deletions,
      diff: clamped.text,
      ...(fileTruncated ? { truncated: true } : {}),
      ...(binary ? { binary: true } : {}),
    });
  }

  return {
    isGitRepository: true,
    rootPath: repositoryRoot,
    scope,
    branch,
    defaultBranch,
    baseRef,
    aheadOfDefaultCount,
    totalFiles,
    totalAdditions,
    totalDeletions,
    truncated: bundleTruncated,
    files,
  };
}
