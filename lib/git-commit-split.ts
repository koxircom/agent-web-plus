/**
 * Adapted from oh-my-pi (OMP) `packages/coding-agent/src/commit/agentic/topo-sort.ts`
 * and `packages/coding-agent/src/commit/agentic/lock-files.ts` (MIT License).
 */
import type { GitFileStatus } from "./git-types";

export interface SplitCommitChange {
  path: string;
  kind: "all";
}

export interface SplitCommitGroup {
  index: number;
  title: string;
  category: "core" | "ui" | "test" | "docs" | "config";
  message: string;
  dependencies: number[];
  changes: SplitCommitChange[];
}

export interface SplitCommitPlan {
  commits: SplitCommitGroup[];
  order: number[];
  skippedReason?: string;
}

/** Kahn topological sort for split commit groups; rejects out-of-range edges and cycles. */
export function computeDependencyOrder(
  groups: ReadonlyArray<Pick<SplitCommitGroup, "dependencies">>,
): number[] | { error: string } {
  const total = groups.length;
  const inDegree = new Array<number>(total).fill(0);
  const edges = Array.from({ length: total }, () => new Set<number>());

  for (let index = 0; index < total; index += 1) {
    const dependencies = groups[index]?.dependencies ?? [];
    for (const dependency of dependencies) {
      if (!Number.isInteger(dependency) || dependency < 0 || dependency >= total || dependency === index) {
        return { error: `Invalid dependency index: ${dependency}` };
      }
      if (!edges[dependency]!.has(index)) {
        edges[dependency]!.add(index);
        inDegree[index] += 1;
      }
    }
  }

  const queue: number[] = [];
  for (let index = 0; index < total; index += 1) {
    if (inDegree[index] === 0) queue.push(index);
  }

  const order: number[] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    order.push(current);
    for (const next of edges[current] ?? []) {
      inDegree[next] -= 1;
      if (inDegree[next] === 0) queue.push(next);
    }
  }

  if (order.length !== total) {
    return { error: "Circular dependency detected in split commit plan." };
  }
  return order;
}

export const LOCK_FILE_MANIFESTS: Record<string, readonly string[]> = {
  "package-lock.json": ["package.json"],
  "yarn.lock": ["package.json"],
  "pnpm-lock.yaml": ["package.json", "pnpm-workspace.yaml"],
  "bun.lock": ["package.json"],
  "bun.lockb": ["package.json"],
  "Cargo.lock": ["Cargo.toml"],
  "poetry.lock": ["pyproject.toml"],
  "uv.lock": ["pyproject.toml"],
  "Pipfile.lock": ["Pipfile"],
  "Gemfile.lock": ["Gemfile"],
  "composer.lock": ["composer.json"],
  "go.sum": ["go.mod"],
  "Package.resolved": ["Package.swift"],
  "flake.lock": ["flake.nix"],
};

export const EXCLUDED_LOCK_FILES: ReadonlySet<string> = new Set(Object.keys(LOCK_FILE_MANIFESTS));

function findManifestCommitIndex(plan: Pick<SplitCommitPlan, "commits">, lockDir: string, manifests: readonly string[]): number {
  for (const manifestName of manifests) {
    for (let i = 0; i < plan.commits.length; i++) {
      for (const change of plan.commits[i]!.changes) {
        const normalized = change.path.replaceAll("\\", "/");
        const parts = normalized.split("/");
        const basename = parts[parts.length - 1];
        const dir = parts.slice(0, -1).join("/");
        if (basename === manifestName && dir === lockDir) return i;
      }
    }
  }
  for (const manifestName of manifests) {
    for (let i = 0; i < plan.commits.length; i++) {
      for (const change of plan.commits[i]!.changes) {
        const normalized = change.path.replaceAll("\\", "/");
        const parts = normalized.split("/");
        if (parts[parts.length - 1] === manifestName) return i;
      }
    }
  }
  return plan.commits.length - 1;
}

/**
 * Attach staged/working-tree lock files to the matching manifest commit group
 * (same-dir manifest -> any manifest -> last commit group).
 */
export function assignLockFilesToPlan(plan: Pick<SplitCommitPlan, "commits">, files: readonly string[]): void {
  if (plan.commits.length === 0) return;

  const planned = new Set(plan.commits.flatMap((commit) => commit.changes.map((c) => c.path)));
  const orphanedLockFiles: string[] = [];
  for (const file of files) {
    if (planned.has(file)) continue;
    const basename = file.replaceAll("\\", "/").split("/").pop() ?? "";
    if (EXCLUDED_LOCK_FILES.has(basename)) orphanedLockFiles.push(file);
  }
  if (orphanedLockFiles.length === 0) return;

  for (const lockFile of orphanedLockFiles) {
    const normalized = lockFile.replaceAll("\\", "/");
    const parts = normalized.split("/");
    const basename = parts[parts.length - 1] ?? "";
    const dir = parts.slice(0, -1).join("/");
    const manifests = LOCK_FILE_MANIFESTS[basename] ?? [];
    const targetIndex = findManifestCommitIndex(plan, dir, manifests);
    plan.commits[targetIndex]!.changes.push({ path: lockFile, kind: "all" });
    planned.add(lockFile);
  }
}

function classifyFileCategory(filePath: string): SplitCommitGroup["category"] {
  const p = filePath.replaceAll("\\", "/").toLowerCase();
  const base = p.split("/").pop() ?? p;
  if (
    /(?:^|\/)(?:tests?|__tests__|e2e)\//.test(p)
    || /\.(?:test|spec)\.[a-z0-9]+$/.test(base)
  ) {
    return "test";
  }
  if (
    /(?:^|\/)docs?\//.test(p)
    || /\.(?:md|mdx|txt)$/i.test(base)
    || base === "changelog.md"
  ) {
    return "docs";
  }
  if (
    EXCLUDED_LOCK_FILES.has(filePath.replaceAll("\\", "/").split("/").pop() ?? "")
    || ["package.json", "tsconfig.json", "next.config.ts", "next.config.mjs", "eslint.config.mjs"].includes(base)
    || /^\..*(?:rc|ignore|env.*)$/.test(base)
    || /\.(?:json|ya?ml|toml|cjs)$/i.test(base) && !p.startsWith("app/") && !p.startsWith("lib/") && !p.startsWith("src/")
  ) {
    return "config";
  }
  if (/(?:^|\/)(?:components|app\/.*\.(?:tsx|css)|styles)\//.test(p) || /\.(?:tsx|jsx|css|scss)$/.test(base)) {
    return "ui";
  }
  return "core";
}

function summarizeGroupTitle(category: SplitCommitGroup["category"], files: readonly string[]): { title: string; message: string } {
  const sample = files.slice(0, 2).map((f) => f.split("/").pop()).join(", ");
  const suffix = files.length > 2 ? ` 等 ${files.length} 个文件` : "";
  switch (category) {
    case "core":
      return {
        title: `核心逻辑 (${files.length})`,
        message: `feat: update core modules (${sample}${suffix})`,
      };
    case "ui":
      return {
        title: `界面与交互 (${files.length})`,
        message: `feat(ui): update interface components (${sample}${suffix})`,
      };
    case "test":
      return {
        title: `测试与门禁 (${files.length})`,
        message: `test: update verification specs (${sample}${suffix})`,
      };
    case "docs":
      return {
        title: `文档说明 (${files.length})`,
        message: `docs: update documentation (${sample}${suffix})`,
      };
    case "config":
      return {
        title: `配置与清单 (${files.length})`,
        message: `chore: update project configuration (${sample}${suffix})`,
      };
  }
}

/**
 * Group workspace changes into dependency-ordered atomic commits:
 * core -> ui -> test -> config -> docs, placing lockfiles automatically.
 */
export function buildHeuristicSplitCommitPlan(
  files: ReadonlyArray<Pick<GitFileStatus, "filePath"> | { path: string } | string>,
): SplitCommitPlan {
  const paths = [
    ...new Set(
      files
        .map((item) => (typeof item === "string" ? item : "filePath" in item ? item.filePath : item.path))
        .filter((p): p is string => typeof p === "string" && p.length > 0),
    ),
  ];
  if (paths.length === 0) {
    return { commits: [], order: [], skippedReason: "工作区没有可拆分的变更文件。" };
  }

  const nonLockPaths: string[] = [];
  for (const filePath of paths) {
    const basename = filePath.replaceAll("\\", "/").split("/").pop() ?? "";
    if (!EXCLUDED_LOCK_FILES.has(basename)) nonLockPaths.push(filePath);
  }

  const sourceFiles = nonLockPaths.length > 0 ? nonLockPaths : paths;
  const buckets = new Map<SplitCommitGroup["category"], string[]>();
  const categoryOrder: SplitCommitGroup["category"][] = ["core", "ui", "test", "config", "docs"];

  for (const filePath of sourceFiles) {
    const cat = classifyFileCategory(filePath);
    const list = buckets.get(cat) ?? [];
    list.push(filePath);
    buckets.set(cat, list);
  }

  const rawGroups: Array<{ category: SplitCommitGroup["category"]; files: string[] }> = [];
  for (const cat of categoryOrder) {
    const list = buckets.get(cat);
    if (list && list.length > 0) rawGroups.push({ category: cat, files: list });
  }

  const commits: SplitCommitGroup[] = rawGroups.map((group, idx) => {
    const { title, message } = summarizeGroupTitle(group.category, group.files);
    return {
      index: idx,
      title,
      category: group.category,
      message,
      dependencies: idx === 0 ? [] : [idx - 1],
      changes: group.files.map((filePath) => ({ path: filePath, kind: "all" as const })),
    };
  });

  if (nonLockPaths.length > 0) {
    assignLockFilesToPlan({ commits }, paths);
  }

  const orderResult = computeDependencyOrder(commits);
  if (!Array.isArray(orderResult)) {
    throw new Error(orderResult.error);
  }

  return {
    commits,
    order: orderResult,
  };
}

export function validateSplitCommitPlan(
  plan: { commits: SplitCommitGroup[] },
  expectedFiles?: readonly string[],
): { valid: true; order: number[] } | { valid: false; error: string } {
  if (!plan || !Array.isArray(plan.commits) || plan.commits.length === 0) {
    return { valid: false, error: "拆单计划至少包含一个提交组。" };
  }
  for (const group of plan.commits) {
    if (!group.message?.trim()) {
      return { valid: false, error: `提交组 #${group.index} 缺少提交说明。` };
    }
    if (!Array.isArray(group.changes) || group.changes.length === 0) {
      return { valid: false, error: `提交组 #${group.index} 不包含任何文件。` };
    }
  }
  const order = computeDependencyOrder(plan.commits);
  if (!Array.isArray(order)) {
    return { valid: false, error: order.error };
  }
  if (expectedFiles && expectedFiles.length > 0) {
    const planned = new Set(plan.commits.flatMap((c) => c.changes.map((ch) => ch.path)));
    const missing = expectedFiles.filter((file) => !planned.has(file));
    if (missing.length > 0) {
      return { valid: false, error: `拆单计划遗漏文件: ${missing.join(", ")}` };
    }
  }
  return { valid: true, order };
}
