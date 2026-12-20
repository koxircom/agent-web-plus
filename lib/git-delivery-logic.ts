import type { GitFileStatus } from "./git-types";
import type { SplitCommitGroup, SplitCommitPlan } from "./git-commit-split";

export type GitDeliveryAction =
  | "commit"
  | "push"
  | "create_pr"
  | "commit_push"
  | "commit_push_pr"
  | "pull"
  | "suggest"
  | "suggest_split"
  | "split_commit";

export type GitDeliveryStackedAction = Exclude<GitDeliveryAction, "pull" | "suggest" | "suggest_split" | "split_commit">;

export interface GitDeliveryPullRequestInfo {
  number: number;
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  baseBranch: string;
  headBranch: string;
  isDraft: boolean;
}

export interface GitDeliveryStatus {
  isGitRepository: boolean;
  repositoryRoot: string | null;
  branch: string | null;
  defaultBranch: string | null;
  isDefaultBranch: boolean;
  hasUpstream: boolean;
  upstreamRef: string | null;
  hasRemote: boolean;
  remoteName: string | null;
  remoteUrl: string | null;
  aheadCount: number;
  behindCount: number;
  aheadOfDefaultCount: number;
  hasWorkingTreeChanges: boolean;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  pr: GitDeliveryPullRequestInfo | null;
  ghAvailable: boolean;
  ghHint: string | null;
}

export interface GitDeliveryQuickAction {
  kind: "run_action" | "pull" | "open_pr" | "hint";
  action?: GitDeliveryStackedAction;
  label: string;
  disabled: boolean;
  hint?: string;
}

export interface GitDeliverySuggestion {
  commitSubject: string;
  commitBody: string;
  commitMessage: string;
  prTitle: string;
  prBody: string;
  suggestedBranch: string;
}

export interface GitDeliveryActionResult {
  action: GitDeliveryAction;
  status: GitDeliveryStatus;
  branchCreated?: string | null;
  commit?: {
    status: "created" | "skipped_no_changes" | "skipped_not_requested";
    sha?: string | null;
    summary?: string | null;
  };
  push?: {
    status: "pushed" | "skipped_up_to_date" | "skipped_not_requested";
    remote?: string | null;
    upstream?: string | null;
  };
  pull?: {
    status: "pulled" | "up_to_date" | "skipped_not_requested";
    summary?: string | null;
  };
  pr?: {
    status: "created" | "opened_existing" | "skipped_not_requested";
    number?: number | null;
    url?: string | null;
    title?: string | null;
    state?: "open" | "closed" | "merged";
    isDraft?: boolean;
  };
  suggestion?: GitDeliverySuggestion;
  splitPlan?: SplitCommitPlan;
  splitCommits?: Array<{ index: number; sha: string | null; subject: string; files: string[] }>;
  summaryText: string;
}

export type { SplitCommitGroup, SplitCommitPlan };

export function nonRepositoryDeliveryStatus(): GitDeliveryStatus {
  return {
    isGitRepository: false,
    repositoryRoot: null,
    branch: null,
    defaultBranch: null,
    isDefaultBranch: false,
    hasUpstream: false,
    upstreamRef: null,
    hasRemote: false,
    remoteName: null,
    remoteUrl: null,
    aheadCount: 0,
    behindCount: 0,
    aheadOfDefaultCount: 0,
    hasWorkingTreeChanges: false,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    pr: null,
    ghAvailable: false,
    ghHint: null,
  };
}

/** Sanitize a free-form branch hint or commit title into a valid git branch fragment. */
export function sanitizeBranchFragment(raw: string): string {
  const normalized = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/['"`]/g, "")
    .replace(/^[./\s_-]+|[./\s_-]+$/g, "");

  const fragment = normalized
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/\/+/g, "/")
    .replace(/-+/g, "-")
    .replace(/^[./_-]+|[./_-]+$/g, "")
    .slice(0, 56)
    .replace(/[./_-]+$/g, "");

  return fragment.length > 0 ? fragment : "update";
}

export function sanitizeFeatureBranchName(raw: string): string {
  const sanitized = sanitizeBranchFragment(raw);
  return sanitized.includes("/") ? sanitized : `feat/${sanitized}`;
}

/** Pick a non-colliding feature/<slug> branch name (adapted from T3 Code). */
export function resolveAutoFeatureBranchName(
  existingBranchNames: readonly string[],
  preferredBranch?: string,
): string {
  const preferred = preferredBranch?.trim();
  const baseBranch = sanitizeFeatureBranchName(preferred && preferred.length > 0 ? preferred : "feat/update");
  const lowerExisting = existingBranchNames.map((name) => name.toLowerCase());
  const existingSet = new Set(lowerExisting);
  const parts = baseBranch.split("/");
  let resolved = "";

  for (const [index, part] of parts.entries()) {
    const base = resolved ? `${resolved}/${part}` : part;
    let candidate = base;
    let suffix = 2;
    while (
      existingSet.has(candidate.toLowerCase()) ||
      (index === parts.length - 1 &&
        lowerExisting.some((name) => name.startsWith(`${candidate.toLowerCase()}/`)))
    ) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    resolved = candidate;
  }

  return resolved;
}

/** Resolve the single primary CTA matching T3 Code's git delivery state machine. */
export function resolveGitQuickAction(
  status: GitDeliveryStatus | null,
  isBusy: boolean,
): GitDeliveryQuickAction {
  if (isBusy) {
    return {
      kind: "hint",
      label: "执行中…",
      disabled: true,
      hint: "Git 操作正在执行，请稍候。",
    };
  }
  if (!status || !status.isGitRepository) {
    return {
      kind: "hint",
      label: "提交",
      disabled: true,
      hint: "当前目录不是 Git 仓库。",
    };
  }
  if (!status.branch) {
    return {
      kind: "hint",
      label: "提交",
      disabled: true,
      hint: "当前处于分离头指针（Detached HEAD），请先切换到分支再推送或创建 PR。",
    };
  }

  const hasOpenPr = status.pr?.state === "open";
  const isBehind = status.behindCount > 0;
  const isAhead = status.aheadCount > 0;
  const hasDefaultDelta = (status.aheadOfDefaultCount || status.aheadCount) > 0;
  const canPush = status.hasUpstream || status.hasRemote;

  if (status.hasWorkingTreeChanges) {
    if (isBehind || !canPush) {
      return { kind: "run_action", action: "commit", label: "提交", disabled: false };
    }
    if (hasOpenPr || status.isDefaultBranch) {
      return { kind: "run_action", action: "commit_push", label: "提交并推送", disabled: false };
    }
    return {
      kind: "run_action",
      action: "commit_push_pr",
      label: status.ghAvailable ? "提交并创建 PR" : "提交并推送",
      disabled: false,
    };
  }

  if (isBehind) {
    return {
      kind: "pull",
      label: `拉取更新 (↓${status.behindCount})`,
      disabled: false,
      hint: "远端有新提交，建议先拉取更新。",
    };
  }

  if (isAhead && canPush) {
    if (hasOpenPr || status.isDefaultBranch) {
      return {
        kind: "run_action",
        action: "push",
        label: `推送 (↑${status.aheadCount})`,
        disabled: false,
      };
    }
    return {
      kind: "run_action",
      action: status.ghAvailable ? "create_pr" : "push",
      label: status.ghAvailable ? "推送并创建 PR" : `推送 (↑${status.aheadCount})`,
      disabled: false,
    };
  }

  if (hasOpenPr) {
    return {
      kind: "open_pr",
      label: `查看 PR #${status.pr!.number}`,
      disabled: false,
    };
  }

  if (!status.isDefaultBranch && hasDefaultDelta && status.ghAvailable && canPush) {
    return {
      kind: "run_action",
      action: "create_pr",
      label: "创建 PR",
      disabled: false,
    };
  }

  return {
    kind: "hint",
    label: "已同步",
    disabled: true,
    hint: status.hasRemote ? "当前工作区与远端已同步。" : "工作区干净，尚未配置远端仓库。",
  };
}

export function parseCustomCommitMessage(raw: string): { subject: string; body: string } | null {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return null;
  const lines = normalized.split("\n");
  const subject = (lines[0] ?? "").trim().slice(0, 120);
  if (!subject) return null;
  const body = lines.slice(1).join("\n").trim();
  return { subject, body };
}

export function parseAheadBehindCounts(raw: string): { aheadCount: number; behindCount: number } {
  const parts = raw.trim().split(/\s+/);
  if (parts.length !== 2) return { aheadCount: 0, behindCount: 0 };
  const behind = Number.parseInt(parts[0] ?? "0", 10);
  const ahead = Number.parseInt(parts[1] ?? "0", 10);
  return {
    aheadCount: Number.isFinite(ahead) && ahead > 0 ? ahead : 0,
    behindCount: Number.isFinite(behind) && behind > 0 ? behind : 0,
  };
}

export function normalizePrState(raw: string | undefined | null): "open" | "closed" | "merged" {
  const value = String(raw ?? "").trim().toUpperCase();
  if (value === "MERGED") return "merged";
  if (value === "CLOSED") return "closed";
  return "open";
}

function inferCommitType(paths: readonly string[]): "test" | "docs" | "chore" | "fix" | "feat" {
  if (paths.length > 0 && paths.every((p) => /\.(md|mdx|txt)$/i.test(p) || p.startsWith("docs/"))) {
    return "docs";
  }
  if (paths.length > 0 && paths.every((p) => /\.(test|spec)\./i.test(p) || p.includes("/tests/"))) {
    return "test";
  }
  if (paths.length > 0 && paths.every((p) => /(package\.json|package-lock\.json|tsconfig|\.github\/)/.test(p))) {
    return "chore";
  }
  return "feat";
}

function summarizeAreas(paths: readonly string[]): string {
  const buckets = new Set<string>();
  for (const p of paths) {
    const clean = p.replace(/^\.\//, "");
    const segs = clean.split("/");
    if (segs.length >= 2) {
      buckets.add(`${segs[0]}/${segs[1]}`);
    } else if (segs[0]) {
      buckets.add(segs[0]);
    }
    if (buckets.size >= 3) break;
  }
  if (buckets.size === 0) return "workspace";
  return [...buckets].join(", ");
}

export interface GitDeliverySuggestionFileInput {
  filePath?: string;
  path?: string;
  status: string;
}

function toDisplayRelativePath(
  item: GitDeliverySuggestionFileInput,
  repositoryRoot?: string | null,
): string {
  const raw = (item.path ?? item.filePath ?? "").replace(/\\/g, "/");
  if (!raw) return "";
  if (repositoryRoot) {
    const normRoot = repositoryRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normRoot && raw.startsWith(`${normRoot}/`)) {
      return raw.slice(normRoot.length + 1);
    }
  }
  return raw;
}

/** Generate clean commit message & PR template heuristically from changed files & unpushed subjects. */
export function buildCommitAndPrSuggestion(input: {
  branch: string | null;
  repositoryRoot?: string | null;
  files: readonly GitDeliverySuggestionFileInput[];
  totalAdditions?: number;
  totalDeletions?: number;
  recentCommitSubjects?: readonly string[];
}): GitDeliverySuggestion {
  const normalizedFiles = input.files
    .map((f) => ({
      relPath: toDisplayRelativePath(f, input.repositoryRoot),
      status: f.status,
    }))
    .filter((f) => f.relPath.length > 0);
  const relPaths = normalizedFiles.map((f) => f.relPath);
  const totalAdd = input.totalAdditions ?? 0;
  const totalDel = input.totalDeletions ?? 0;
  const type = inferCommitType(relPaths);
  const areas = summarizeAreas(relPaths);
  const branchSlug = input.branch && !/^(main|master|develop|trunk)$/i.test(input.branch)
    ? input.branch.split("/").pop()?.replace(/[-_]+/g, " ") ?? ""
    : "";

  let commitSubject = "";
  if (relPaths.length === 1) {
    commitSubject = `${type}: update ${relPaths[0]}`;
  } else if (relPaths.length > 1) {
    commitSubject = `${type}: update ${areas} (${relPaths.length} files)`;
  } else if (input.recentCommitSubjects && input.recentCommitSubjects.length > 0) {
    commitSubject = input.recentCommitSubjects[0]!;
  } else if (branchSlug) {
    commitSubject = `${type}: ${branchSlug}`;
  } else {
    commitSubject = "chore: update workspace";
  }
  commitSubject = commitSubject.slice(0, 96);

  const fileBullets = normalizedFiles
    .slice(0, 12)
    .map((f) => `- \`${f.relPath}\` (${f.status})`);
  if (normalizedFiles.length > 12) {
    fileBullets.push(`- ...and ${normalizedFiles.length - 12} more files`);
  }

  const statLabel = totalAdd > 0 || totalDel > 0 ? ` (+${totalAdd}/-${totalDel})` : "";
  const commitBody = fileBullets.length > 0
    ? `Changed ${normalizedFiles.length} file(s)${statLabel}:\n${fileBullets.join("\n")}`
    : "";
  const commitMessage = commitBody ? `${commitSubject}\n\n${commitBody}` : commitSubject;

  const prTitle =
    input.recentCommitSubjects && input.recentCommitSubjects.length === 1 && relPaths.length === 0
      ? input.recentCommitSubjects[0]!
      : commitSubject;

  const prBodyParts: string[] = ["## 变更摘要", ""];
  if (input.recentCommitSubjects && input.recentCommitSubjects.length > 0) {
    prBodyParts.push("### 提交记录", ...input.recentCommitSubjects.slice(0, 10).map((s) => `- ${s}`), "");
  }
  if (fileBullets.length > 0) {
    prBodyParts.push(`### 改动文件 (${normalizedFiles.length} 个文件${statLabel})`, ...fileBullets, "");
  }
  if (prBodyParts.length <= 2) {
    prBodyParts.push(`- 分支：\`${input.branch ?? "HEAD"}\``);
  }

  return {
    commitSubject,
    commitBody,
    commitMessage,
    prTitle,
    prBody: prBodyParts.join("\n").trim(),
    suggestedBranch: sanitizeFeatureBranchName(commitSubject.replace(/^[a-z]+:\s*/i, "")),
  };
}

export type GitDiffBundleScope = "working" | "branch";

export interface GitDiffBundleFile {
  filePath: string;
  status: string;
  additions: number;
  deletions: number;
  diff: string;
  truncated?: boolean;
  binary?: boolean;
}

export interface GitDiffBundleResult {
  isGitRepository: boolean;
  rootPath: string;
  scope: GitDiffBundleScope;
  branch: string | null;
  defaultBranch: string | null;
  baseRef: string | null;
  aheadOfDefaultCount: number;
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  truncated: boolean;
  files: GitDiffBundleFile[];
}

export interface GitNumstatEntry {
  additions: number;
  deletions: number;
  binary: boolean;
}

/**
 * Parses `git diff --numstat -z` output cleanly into per-path stats.
 */
export function parseGitNumstatOutput(raw: string): Map<string, GitNumstatEntry> {
  const result = new Map<string, GitNumstatEntry>();
  if (!raw) return result;
  const tokens = raw.split("\0");
  let idx = 0;
  while (idx < tokens.length) {
    const token = tokens[idx++];
    if (!token) continue;
    const match = token.match(/^(\d+|-)\t(\d+|-)\t(.*)$/);
    if (!match) continue;
    const [, addRaw, delRaw, pathPart] = match;
    let filePath = pathPart;
    // In `-z` rename mode (`\t\0old\0new`), pathPart is empty and the next two NUL entries are old/new paths.
    if (!filePath && idx + 1 < tokens.length) {
      idx += 1; // skip old path
      filePath = tokens[idx++] || "";
    }
    if (!filePath) continue;
    const binary = addRaw === "-" || delRaw === "-";
    result.set(filePath, {
      additions: binary ? 0 : Number.parseInt(addRaw, 10) || 0,
      deletions: binary ? 0 : Number.parseInt(delRaw, 10) || 0,
      binary,
    });
  }
  return result;
}

/**
 * Splits a multi-file `git diff` string on `diff --git a/... b/...` boundaries into a map keyed by destination path.
 */
export function splitUnifiedDiffByFile(rawDiff: string): Map<string, string> {
  const chunks = new Map<string, string>();
  if (!rawDiff.trim()) return chunks;
  const lines = rawDiff.split(/\r?\n/);
  let currentPath: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (currentPath && buffer.length > 0) {
      chunks.set(currentPath, buffer.join("\n"));
    }
    buffer = [];
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      const plusMatch = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      currentPath = plusMatch ? plusMatch[2] : null;
      buffer.push(line);
      continue;
    }
    if (line.startsWith("+++ b/")) {
      currentPath = line.slice("+++ b/".length);
    }
    if (currentPath !== null) {
      buffer.push(line);
    }
  }
  flush();
  return chunks;
}

/**
 * Formats an untracked text file into a valid unified diff hunk preview.
 */
export function buildSyntheticUntrackedDiff(filePath: string, content: string, maxLines = 220): { diff: string; additions: number; truncated: boolean } {
  const lines = content.split(/\r?\n/);
  const truncated = lines.length > maxLines;
  const slice = truncated ? lines.slice(0, maxLines) : lines;
  const body = slice.map((l) => `+${l}`).join("\n");
  const diff = [
    `diff --git a/${filePath} b/${filePath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${slice.length} @@`,
    body,
    ...(truncated ? [`\\ ... (${lines.length - maxLines} more lines omitted)`] : []),
  ].join("\n");
  return { diff, additions: lines.length, truncated };
}

/**
 * Builds a concise AI code review prompt referencing changed files and diff stats.
 */
export function buildMultiDiffReviewPrompt(bundle: GitDiffBundleResult): string {
  const scopeLabel = bundle.scope === "branch"
    ? `分支 ${bundle.branch ?? "(current)"} 相对 ${bundle.baseRef ?? bundle.defaultBranch ?? "main"} 的全部改动`
    : `当前分支 ${bundle.branch ?? "(HEAD)"} 工作区未提交变更`;
  const lines = bundle.files.slice(0, 25).map((f) => `- \`${f.filePath}\` (${f.status}, +${f.additions}/-${f.deletions})`);
  if (bundle.totalFiles > 25) {
    lines.push(`- ... 其余 ${bundle.totalFiles - 25} 个文件`);
  }
  return [
    `请帮我审阅${scopeLabel}（共 ${bundle.totalFiles} 个文件，+${bundle.totalAdditions}/-${bundle.totalDeletions}），重点检查逻辑漏洞、边界条件、并发竞态与安全隐患，并给出可执行的改进建议：`,
    "",
    ...lines,
  ].join("\n");
}
