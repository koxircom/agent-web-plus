import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  normalizeWorkerSlug,
  resolveRoleModelForWorker,
  sanitizeSwarmText,
} from "./swarm-board-store.ts";
import { mayReadProjectConfigNow } from "./project-trust.ts";
import { validateSwarmDag } from "./swarm-orchestrator.ts";
import { getBuiltinRolePreset } from "./swarm-presets.ts";
import {
  SWARM_MAX_CONCURRENCY,
  type CreateSwarmWorkerInput,
  type SwarmIsolationMode,
  type SwarmRoleModels,
} from "./swarm-types.ts";

export const PLANNER_MIN_WORKERS = 1;
export const PLANNER_MAX_WORKERS = 6;
export const DEFAULT_PLANNER_TIMEOUT_MS = 45_000;

const ALLOWED_PLANNER_ROLE_PRESETS = new Set(["scout", "researcher", "worker", "verifier"]);

const IGNORED_SCOUT_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  ".turbo",
  ".cache",
  "coverage",
  "__pycache__",
  "target",
  ".venv",
  "venv",
  ".pytest_cache",
  ".mypy_cache",
]);

export interface WorkspaceScoutSummary {
  cwd: string;
  exists: boolean;
  isGitRepo: boolean;
  gitBranch: string | null;
  topDirs: string[];
  sampleFiles: string[];
  manifests: string[];
  packageName?: string;
  scripts: Record<string, string>;
  suggestedGateCommand?: string;
  readmeExcerpt?: string;
  agentsExcerpt?: string;
  summaryText: string;
}

export interface ParsePlannedDagOptions {
  isolation?: SwarmIsolationMode;
  gateCommand?: string;
  gateExpect?: string;
  roleModels?: SwarmRoleModels;
  minWorkers?: number;
  maxWorkers?: number;
}

export interface ParsedPlannedDag {
  workers: CreateSwarmWorkerInput[];
  planSummary: string;
}

export type PlannerLlmFn = (input: {
  prompt: string;
  goal: string;
  scout: WorkspaceScoutSummary;
  model?: string;
  signal: AbortSignal;
}) => Promise<string>;

export interface PlanSwarmDagInput {
  goal: string;
  cwd?: string;
  parentSessionId?: string;
  isolation?: SwarmIsolationMode;
  gateCommand?: string;
  gateExpect?: string;
  roleModels?: SwarmRoleModels;
  plannerLlm?: PlannerLlmFn;
  allowStandaloneModel?: boolean;
  timeoutMs?: number;
}

export interface PlanSwarmDagResult {
  workers: CreateSwarmWorkerInput[];
  planSummary: string;
  scoutSummary: string;
  scout: WorkspaceScoutSummary;
  usedLlm: boolean;
  fallbackReason?: string;
}

async function readGitBranchReadOnly(cwd: string): Promise<{ isGitRepo: boolean; gitBranch: string | null }> {
  return await new Promise((resolvePromise) => {
    let settled = false;
    const child = spawn(
      "git",
      ["-C", cwd, "-c", "core.fsmonitor=false", "rev-parse", "--abbrev-ref", "HEAD"],
      {
        env: {
          ...process.env,
          LC_ALL: "C",
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
        },
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    );

    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch {}
      resolvePromise({ isGitRepo: false, gitBranch: null });
    }, 3_000);
    timer.unref?.();

    child.stdout.on("data", (chunk: Buffer) => {
      if (chunks.reduce((sum, c) => sum + c.length, 0) < 4096) {
        chunks.push(chunk);
      }
    });
    child.on("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ isGitRepo: false, gitBranch: null });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        resolvePromise({ isGitRepo: false, gitBranch: null });
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      resolvePromise({
        isGitRepo: true,
        gitBranch: raw && raw !== "HEAD" ? raw : null,
      });
    });
  });
}

async function readSafeExcerpt(filePath: string, maxChars = 600): Promise<string | undefined> {
  try {
    const st = await stat(filePath);
    if (!st.isFile() || st.size === 0) return undefined;
    const raw = await readFile(filePath, "utf8");
    const cleaned = sanitizeSwarmText(raw.slice(0, maxChars * 2), {
      maxChars,
      preserveNewlines: true,
    });
    return cleaned || undefined;
  } catch {
    return undefined;
  }
}

function deriveSuggestedGateCommand(
  manifests: readonly string[],
  scripts: Record<string, string>,
): string | undefined {
  const parts: string[] = [];
  if (scripts.typecheck) {
    parts.push("npm run typecheck");
  }
  if (scripts.test && !/no test specified/i.test(scripts.test)) {
    parts.push("npm test");
  } else if (scripts.lint && parts.length === 0) {
    parts.push("npm run lint");
  } else if (scripts.build && parts.length === 0) {
    parts.push("npm run build");
  }
  if (parts.length > 0) {
    return parts.join(" && ");
  }
  if (manifests.includes("pyproject.toml")) return "pytest";
  if (manifests.includes("Cargo.toml")) return "cargo test";
  if (manifests.includes("go.mod")) return "go test ./...";
  return undefined;
}

/**
 * Strictly read-only workspace reconnaissance: scans directory layout (ignoring
 * `.git`, `node_modules`, `.next`), detects manifests/scripts, reads brief
 * `README.md` / `AGENTS.md` excerpts, and checks current git branch without
 * mutating any file or git state.
 */
export async function scoutWorkspaceReadOnly(cwd?: string): Promise<WorkspaceScoutSummary> {
  const normalizedCwd = typeof cwd === "string" && cwd.trim() ? path.resolve(cwd.trim()) : "";
  if (!normalizedCwd || !existsSync(normalizedCwd)) {
    return {
      cwd: normalizedCwd,
      exists: false,
      isGitRepo: false,
      gitBranch: null,
      topDirs: [],
      sampleFiles: [],
      manifests: [],
      scripts: {},
      summaryText: "未提供有效工作区目录，按通用协作流程拆解。",
    };
  }

  let isDir = false;
  try {
    isDir = (await stat(normalizedCwd)).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    return {
      cwd: normalizedCwd,
      exists: false,
      isGitRepo: false,
      gitBranch: null,
      topDirs: [],
      sampleFiles: [],
      manifests: [],
      scripts: {},
      summaryText: "工作区路径不是有效目录，按通用协作流程拆解。",
    };
  }

  const topDirs: string[] = [];
  const sampleFiles: string[] = [];
  const manifests: string[] = [];
  const manifestNames = new Set([
    "package.json",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "tsconfig.json",
    "Makefile",
  ]);

  const MAX_FILES = 90;
  const MAX_DEPTH = 3;

  const walk = async (dir: string, relBase: string, depth: number): Promise<void> => {
    if (sampleFiles.length >= MAX_FILES || depth > MAX_DEPTH) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (sampleFiles.length >= MAX_FILES) break;
      const name = entry.name;
      if (IGNORED_SCOUT_DIRS.has(name)) continue;
      if (entry.isSymbolicLink()) continue;

      const relPath = relBase ? `${relBase}/${name}` : name;
      if (entry.isDirectory()) {
        if (depth === 0) {
          topDirs.push(name);
        }
        await walk(path.join(dir, name), relPath, depth + 1);
      } else if (entry.isFile()) {
        if (depth === 0 && manifestNames.has(name)) {
          manifests.push(name);
        }
        sampleFiles.push(relPath);
      }
    }
  };

  await walk(normalizedCwd, "", 0);

  let packageName: string | undefined;
  const scripts: Record<string, string> = {};
  if (manifests.includes("package.json")) {
    try {
      const pkgRaw = await readFile(path.join(normalizedCwd, "package.json"), "utf8");
      const pkg = JSON.parse(pkgRaw) as { name?: unknown; scripts?: unknown };
      if (typeof pkg.name === "string" && pkg.name.trim()) {
        packageName = pkg.name.trim();
      }
      if (pkg.scripts && typeof pkg.scripts === "object" && !Array.isArray(pkg.scripts)) {
        for (const [k, v] of Object.entries(pkg.scripts as Record<string, unknown>)) {
          if (typeof v === "string" && v.trim()) {
            scripts[k] = v.trim();
          }
        }
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  const [gitInfo, readmeExcerpt, agentsExcerpt] = await Promise.all([
    readGitBranchReadOnly(normalizedCwd),
    readSafeExcerpt(path.join(normalizedCwd, "README.md"), 500),
    readSafeExcerpt(path.join(normalizedCwd, "AGENTS.md"), 500),
  ]);

  const suggestedGateCommand = deriveSuggestedGateCommand(manifests, scripts);

  const summaryParts: string[] = [];
  if (packageName) summaryParts.push(`项目名称：${packageName}`);
  if (gitInfo.isGitRepo) {
    summaryParts.push(`Git 分支：${gitInfo.gitBranch ?? "(detached)"}`);
  } else {
    summaryParts.push("Git 状态：非 Git 仓库");
  }
  if (manifests.length > 0) summaryParts.push(`识别清单：${manifests.join(", ")}`);
  const scriptNames = Object.keys(scripts);
  if (scriptNames.length > 0) {
    summaryParts.push(
      `可用脚本：${scriptNames.slice(0, 10).map((k) => `${k} (${scripts[k]})`).join("；")}`,
    );
  }
  if (suggestedGateCommand) summaryParts.push(`建议校验门禁：${suggestedGateCommand}`);
  if (topDirs.length > 0) summaryParts.push(`顶层目录：${topDirs.slice(0, 16).join(", ")}`);
  if (sampleFiles.length > 0) summaryParts.push(`关键文件样本：${sampleFiles.slice(0, 28).join(", ")}`);
  if (agentsExcerpt) summaryParts.push(`AGENTS.md 摘要：\n${agentsExcerpt}`);
  if (readmeExcerpt) summaryParts.push(`README.md 摘要：\n${readmeExcerpt}`);

  return {
    cwd: normalizedCwd,
    exists: true,
    isGitRepo: gitInfo.isGitRepo,
    gitBranch: gitInfo.gitBranch,
    topDirs,
    sampleFiles,
    manifests,
    ...(packageName ? { packageName } : {}),
    scripts,
    ...(suggestedGateCommand ? { suggestedGateCommand } : {}),
    ...(readmeExcerpt ? { readmeExcerpt } : {}),
    ...(agentsExcerpt ? { agentsExcerpt } : {}),
    summaryText: sanitizeSwarmText(summaryParts.join("\n"), {
      maxChars: 3500,
      redactPaths: [normalizedCwd],
      preserveNewlines: true,
    }),
  };
}

function extractJsonCandidate(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("规划响应为空");
  }

  const fenceMatch = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(trimmed);
  if (fenceMatch?.[1]?.trim()) {
    return fenceMatch[1].trim();
  }

  const firstObj = trimmed.indexOf("{");
  const lastObj = trimmed.lastIndexOf("}");
  const firstArr = trimmed.indexOf("[");
  const lastArr = trimmed.lastIndexOf("]");

  if (firstObj !== -1 && lastObj > firstObj && (firstArr === -1 || firstObj < firstArr)) {
    return trimmed.slice(firstObj, lastObj + 1);
  }
  if (firstArr !== -1 && lastArr > firstArr) {
    return trimmed.slice(firstArr, lastArr + 1);
  }

  return trimmed;
}

/**
 * Parse and strictly validate an LLM-generated JSON DAG response.
 * Rejects invalid JSON, out-of-range worker counts, unrecognized rolePresets,
 * unknown upstream references, and dependency cycles via `validateSwarmDag`.
 */
export function parsePlannedDagResponse(
  rawText: string,
  options: ParsePlannedDagOptions = {},
): ParsedPlannedDag {
  const minWorkers = Math.max(1, options.minWorkers ?? PLANNER_MIN_WORKERS);
  const maxWorkers = Math.min(SWARM_MAX_CONCURRENCY, options.maxWorkers ?? PLANNER_MAX_WORKERS);

  const jsonCandidate = extractJsonCandidate(rawText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonCandidate);
  } catch (err) {
    throw new Error(`JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
  }

  let rawWorkers: unknown;
  let planSummary = "";
  if (Array.isArray(parsed)) {
    rawWorkers = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    rawWorkers = obj.workers ?? obj.steps ?? obj.nodes;
    if (typeof obj.planSummary === "string" && obj.planSummary.trim()) {
      planSummary = obj.planSummary.trim();
    } else if (typeof obj.summary === "string" && obj.summary.trim()) {
      planSummary = obj.summary.trim();
    }
  }

  if (!Array.isArray(rawWorkers)) {
    throw new Error("规划 JSON 缺少 workers 数组");
  }
  if (rawWorkers.length < minWorkers || rawWorkers.length > maxWorkers) {
    throw new Error(`Worker 数量必须在 ${minWorkers}–${maxWorkers} 之间，当前为 ${rawWorkers.length}`);
  }

  const usedSlugs = new Set<string>();
  const usedNames = new Set<string>();
  const aliasToId = new Map<string, string>();
  const normalizedWorkers: CreateSwarmWorkerInput[] = [];

  for (let i = 0; i < rawWorkers.length; i += 1) {
    const item = rawWorkers[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`workers[${i}] 必须为对象`);
    }
    const obj = item as Record<string, unknown>;

    const rawRolePreset =
      typeof obj.rolePreset === "string"
        ? obj.rolePreset.trim().toLowerCase()
        : typeof obj.preset === "string"
          ? obj.preset.trim().toLowerCase()
          : "";
    if (!rawRolePreset || !ALLOWED_PLANNER_ROLE_PRESETS.has(rawRolePreset)) {
      throw new Error(
        `workers[${i}].rolePreset 无效：${rawRolePreset || "(空)"}，仅允许 scout/researcher/worker/verifier`,
      );
    }

    const rawName =
      typeof obj.name === "string" && obj.name.trim()
        ? obj.name.trim()
        : typeof obj.id === "string" && obj.id.trim()
          ? obj.id.trim()
          : "";
    if (!rawName) {
      throw new Error(`workers[${i}].name 不能为空`);
    }

    const task = typeof obj.task === "string" && obj.task.trim() ? obj.task.trim() : "";
    if (!task) {
      throw new Error(`workers[${i}].task 不能为空`);
    }

    const baseSlug = normalizeWorkerSlug(
      typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : rawName,
      i,
    );
    let uniqueSlug = baseSlug;
    let suffix = 2;
    while (usedSlugs.has(uniqueSlug)) {
      uniqueSlug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }
    usedSlugs.add(uniqueSlug);

    let uniqueName = rawName;
    let nameSuffix = 2;
    while (usedNames.has(uniqueName.toLowerCase())) {
      uniqueName = `${rawName}-${nameSuffix}`;
      nameSuffix += 1;
    }
    usedNames.add(uniqueName.toLowerCase());

    if (typeof obj.id === "string" && obj.id.trim() && !aliasToId.has(obj.id.trim().toLowerCase())) {
      aliasToId.set(obj.id.trim().toLowerCase(), uniqueSlug);
    }
    if (!aliasToId.has(rawName.toLowerCase())) {
      aliasToId.set(rawName.toLowerCase(), uniqueSlug);
    }
    aliasToId.set(uniqueSlug.toLowerCase(), uniqueSlug);
    aliasToId.set(uniqueName.toLowerCase(), uniqueSlug);

    const preset = getBuiltinRolePreset(rawRolePreset);
    const role =
      typeof obj.role === "string" && obj.role.trim()
        ? obj.role.trim()
        : preset?.role ?? rawRolePreset;

    const needs = Array.isArray(obj.needs)
      ? obj.needs.map((n) => String(n).trim()).filter(Boolean)
      : [];

    const defaultIsolation: SwarmIsolationMode = preset?.readOnly
      ? "shared"
      : (options.isolation ?? preset?.isolation ?? "worktree");
    const isolation: SwarmIsolationMode =
      obj.isolation === "shared" || obj.isolation === "worktree"
        ? (preset?.readOnly ? "shared" : obj.isolation)
        : defaultIsolation;

    const onUpstreamFailure: "skip" | "continue" =
      obj.onUpstreamFailure === "continue" ? "continue" : "skip";

    const rawGateCmd =
      typeof obj.gateCommand === "string" && obj.gateCommand.trim() && !/\u0000/.test(obj.gateCommand)
        ? obj.gateCommand.trim()
        : undefined;
    const rawGateExpect =
      typeof obj.gateExpect === "string" && obj.gateExpect.trim() && !/\u0000/.test(obj.gateExpect)
        ? obj.gateExpect.trim()
        : undefined;

    const effectiveGateCmd =
      !preset?.readOnly && options.gateCommand
        ? options.gateCommand
        : rawGateCmd;
    const effectiveGateExpect =
      !preset?.readOnly && options.gateCommand && options.gateExpect
        ? options.gateExpect
        : rawGateExpect;

    const rawExplicitModel =
      typeof obj.model === "string" && obj.model.trim() && !/[\u0000-\u001f]/.test(obj.model)
        ? obj.model.trim().slice(0, 160)
        : undefined;
    const assignedModel = resolveRoleModelForWorker(
      { model: rawExplicitModel, rolePreset: rawRolePreset, name: uniqueName },
      options.roleModels,
    );

    normalizedWorkers.push({
      id: uniqueSlug,
      name: uniqueName,
      role,
      rolePreset: rawRolePreset,
      ...(assignedModel ? { model: assignedModel } : {}),
      task,
      needs,
      onUpstreamFailure,
      isolation,
      ...(effectiveGateCmd ? { gateCommand: effectiveGateCmd } : {}),
      ...(effectiveGateExpect ? { gateExpect: effectiveGateExpect } : {}),
    });
  }

  for (const w of normalizedWorkers) {
    const resolvedNeeds: string[] = [];
    const seenNeed = new Set<string>();
    for (const rawNeed of w.needs ?? []) {
      const resolved = aliasToId.get(rawNeed.toLowerCase()) ?? rawNeed;
      if (!seenNeed.has(resolved)) {
        seenNeed.add(resolved);
        resolvedNeeds.push(resolved);
      }
    }
    w.needs = resolvedNeeds;
  }

  validateSwarmDag(
    normalizedWorkers.map((w) => ({
      id: w.id!,
      name: w.name,
      needs: w.needs ?? [],
    })),
  );

  const summaryText =
    planSummary
    || `智能拆解 ${normalizedWorkers.length} 个协作节点：${normalizedWorkers.map((w) => `${w.name}(${w.rolePreset})`).join(" → ")}`;

  return {
    workers: normalizedWorkers,
    planSummary: sanitizeSwarmText(summaryText, { maxChars: 400, preserveNewlines: false }),
  };
}

/**
 * Deterministic read-only scout heuristic fallback DAG when no LLM is available,
 * planning times out, or the LLM output fails validation.
 */
export function buildScoutHeuristicFallbackDag(
  goal: string,
  scout: WorkspaceScoutSummary,
  options: ParsePlannedDagOptions = {},
): ParsedPlannedDag {
  const cleanGoal = goal.trim() || "多代理协作任务";
  const writeIsolation: SwarmIsolationMode = options.isolation === "shared" ? "shared" : "worktree";

  const dirsHint = scout.topDirs.length > 0
    ? `顶层目录（${scout.topDirs.slice(0, 8).join("、")}）`
    : "当前工作区";
  const filesHint = scout.sampleFiles.length > 0
    ? `关键文件（${scout.sampleFiles.slice(0, 10).join("、")}）`
    : "现有文件";
  const manifestsHint = scout.manifests.length > 0
    ? `清单（${scout.manifests.join("、")}）`
    : "无显式包清单";

  const detectedChecks: string[] = [];
  if (scout.scripts.typecheck) detectedChecks.push(`npm run typecheck（${scout.scripts.typecheck}）`);
  if (scout.scripts.test && !/no test specified/i.test(scout.scripts.test)) {
    detectedChecks.push(`npm test（${scout.scripts.test}）`);
  }
  if (scout.scripts.lint) detectedChecks.push(`npm run lint（${scout.scripts.lint}）`);
  if (detectedChecks.length === 0 && scout.suggestedGateCommand) {
    detectedChecks.push(scout.suggestedGateCommand);
  }

  const hasBackendOrLib = scout.topDirs.some((d) => /^(lib|server|api|backend|src)$/i.test(d));
  const hasFrontendOrApp = scout.topDirs.some((d) => /^(app|components|ui|frontend|pages|web)$/i.test(d));
  const goalHintsSplit = /(?:前后端|接口.*前端|前端.*接口|并行|api.*ui|backend.*frontend)/i.test(cleanGoal);
  const useParallelWorkers = (hasBackendOrLib && hasFrontendOrApp) || goalHintsSplit;

  const workers: CreateSwarmWorkerInput[] = [
    {
      id: "scout",
      name: "scout",
      role: "只读代码侦察",
      rolePreset: "scout",
      task: `围绕目标「${cleanGoal}」只读侦察${dirsHint}与${filesHint}（${manifestsHint}），明确受影响文件边界、类型契约与测试入口。`,
      needs: [],
      onUpstreamFailure: "skip",
      isolation: "shared",
    },
  ];

  const workerIds: string[] = [];
  if (useParallelWorkers) {
    const coreDirs = scout.topDirs.filter((d) => /^(lib|server|api|backend|src|scripts)$/i.test(d));
    const uiDirs = scout.topDirs.filter((d) => /^(app|components|ui|frontend|pages|web|hooks)$/i.test(d));
    workers.push(
      {
        id: "core-worker",
        name: "core-worker",
        role: "核心与后端实现",
        rolePreset: "worker",
        task: `基于侦察结果实现目标「${cleanGoal}」的核心逻辑/接口部分${coreDirs.length > 0 ? `（重点范围：${coreDirs.join("、")}）` : ""}，并补齐对应单元测试。`,
        needs: ["scout"],
        onUpstreamFailure: "skip",
        isolation: writeIsolation,
        ...(options.gateCommand ? { gateCommand: options.gateCommand } : {}),
        ...(options.gateExpect ? { gateExpect: options.gateExpect } : {}),
      },
      {
        id: "ui-worker",
        name: "ui-worker",
        role: "界面与联调实现",
        rolePreset: "worker",
        task: `基于侦察结果实现目标「${cleanGoal}」的交互界面/集成适配部分${uiDirs.length > 0 ? `（重点范围：${uiDirs.join("、")}）` : ""}，保持与核心契约对齐并补齐测试。`,
        needs: ["scout"],
        onUpstreamFailure: "skip",
        isolation: writeIsolation,
        ...(options.gateCommand ? { gateCommand: options.gateCommand } : {}),
        ...(options.gateExpect ? { gateExpect: options.gateExpect } : {}),
      },
    );
    workerIds.push("core-worker", "ui-worker");
  } else {
    workers.push({
      id: "worker",
      name: "worker",
      role: "独立编码实现",
      rolePreset: "worker",
      task: `基于侦察摘要完成目标「${cleanGoal}」的代码改动与单元测试（参考文件：${scout.sampleFiles.slice(0, 6).join("、") || "工作区现有模块"}）。`,
      needs: ["scout"],
      onUpstreamFailure: "skip",
      isolation: writeIsolation,
      ...(options.gateCommand ? { gateCommand: options.gateCommand } : {}),
      ...(options.gateExpect ? { gateExpect: options.gateExpect } : {}),
    });
    workerIds.push("worker");
  }

  const gateHintText = detectedChecks.length > 0
    ? `请优先执行已识别的校验脚本作为门禁检查：${detectedChecks.join("；")}`
    : (options.gateCommand
        ? `请核验门禁命令 ${options.gateCommand} 的执行结果`
        : "请运行项目对应测试与静态检查命令核验改动");

  workers.push({
    id: "verifier",
    name: "verifier",
    role: "独立对抗验收",
    rolePreset: "verifier",
    task: `针对目标「${cleanGoal}」独立核查上游改动与边界条件。${gateHintText}，输出带实测命令结果的验收结论。`,
    needs: workerIds,
    onUpstreamFailure: "skip",
    isolation: "shared",
  });

  for (const w of workers) {
    const assignedModel = resolveRoleModelForWorker(w, options.roleModels);
    if (assignedModel) {
      w.model = assignedModel;
    }
  }

  validateSwarmDag(
    workers.map((w) => ({
      id: w.id!,
      name: w.name,
      needs: w.needs ?? [],
    })),
  );

  const gateBrief = scout.suggestedGateCommand ? `；门禁建议：${scout.suggestedGateCommand}` : "";
  return {
    workers,
    planSummary: `启发式侦察拆解 ${workers.length} 个节点（${workers.map((w) => w.name).join(" → ")}，${manifestsHint}${gateBrief}）`,
  };
}

function buildPlannerPrompt(goal: string, scout: WorkspaceScoutSummary): string {
  return [
    "你是 AWP Swarm 任务规划器。请根据用户协作目标与工作区只读侦察摘要，拆解为 2–6 个无环有向任务节点（DAG）并输出严格 JSON。",
    "",
    `[协作目标]\n${goal.trim()}`,
    "",
    `[工作区只读侦察摘要]\n${scout.summaryText}`,
    "",
    "[输出约束]",
    "1. 仅输出一个 JSON 对象，格式如下（不要包含多余解释）：",
    '{"planSummary":"一句话中文规划说明","workers":[{"id":"scout","name":"scout","rolePreset":"scout","role":"只读侦察","task":"...","needs":[]}]}',
    "2. 节点数 2–6 个（简单任务可 1–3 个，最多 6 个），id/name 使用小写英文 slug（如 scout、api-worker、ui-worker、verifier）。",
    "3. rolePreset 必须严格取自：scout（只读侦察）、researcher（方案调研）、worker（隔离编码实现）、verifier（独立对抗验收）。",
    "4. needs 为前置节点 id 数组，严禁出现循环依赖或引用不存在的节点。",
    "5. 写任务尽量拆分不重叠的文件边界以支持并行；末尾通常安排 verifier 节点并在 task 中指明校验命令。",
  ].join("\n");
}

function extractTextFromSession(session: {
  getLastAssistantText?: () => string;
  messages?: unknown[];
  agent?: { state?: { messages?: unknown[] } };
}, streamed: string): string {
  const direct = session.getLastAssistantText?.()?.trim();
  if (direct) return direct;
  const msgs = session.messages ?? session.agent?.state?.messages;
  if (Array.isArray(msgs)) {
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i] as { role?: unknown; content?: unknown } | undefined;
      if (m?.role !== "assistant") continue;
      if (typeof m.content === "string" && m.content.trim()) return m.content.trim();
      if (Array.isArray(m.content)) {
        const text = m.content
          .map((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text"
            ? String((b as { text?: unknown }).text ?? "")
            : ""))
          .join("\n")
          .trim();
        if (text) return text;
      }
    }
  }
  return streamed.trim();
}

function resolveRequestedPlannerModel(
  spec: string | undefined,
  parentModel: unknown,
  modelRuntime: unknown,
): unknown {
  const clean = typeof spec === "string" ? spec.trim() : "";
  if (!clean) return parentModel;
  const runtime = modelRuntime as {
    findModel?: (provider: string, id: string) => unknown;
    getAllModels?: () => Array<{ provider?: string; id?: string }>;
  } | undefined;
  if (clean.includes("/")) {
    const slash = clean.indexOf("/");
    const provider = clean.slice(0, slash).trim();
    const id = clean.slice(slash + 1).trim();
    if (provider && id && typeof runtime?.findModel === "function") {
      const hit = runtime.findModel(provider, id);
      if (hit) return hit;
    }
  }
  const all = typeof runtime?.getAllModels === "function" ? runtime.getAllModels() : [];
  const lower = clean.toLowerCase();
  const byId = all.find(
    (m) => typeof m?.id === "string" && (m.id.toLowerCase() === lower || `${m.provider ?? ""}/${m.id}`.toLowerCase() === lower),
  );
  return byId ?? parentModel;
}

async function runHostModelPlanner(params: {
  prompt: string;
  cwd?: string;
  parentSessionId?: string;
  model?: string;
  allowStandaloneModel?: boolean;
  signal: AbortSignal;
}): Promise<string> {
  if (!params.parentSessionId && !params.allowStandaloneModel) {
    throw new Error("NO_HOST_MODEL");
  }
  let parentModelRuntime: unknown;
  let parentModel: unknown;
  let parentCwd: string | undefined;
  if (params.parentSessionId) {
    try {
      const rpcMod = await import("./rpc-manager");
      const parent = rpcMod.getRpcSession(params.parentSessionId);
      if (parent?.isAlive()) {
        parentModelRuntime = (parent.inner as unknown as { modelRuntime?: unknown }).modelRuntime;
        parentModel = parent.inner?.model;
        parentCwd = parent.cwd;
      }
    } catch {
      // Fallback to standalone SettingsManager + ModelRuntime resolution.
    }
  }

  const sdk = await import("@earendil-works/pi-coding-agent");
  const workspaceCwd = params.cwd || parentCwd || process.cwd();
  const agentDir = sdk.getAgentDir();
  const settingsManager = sdk.SettingsManager.create(workspaceCwd, agentDir);
  const allowProjectConfig = mayReadProjectConfigNow(workspaceCwd, agentDir);
  const services = await sdk.createAgentSessionServices({
    cwd: workspaceCwd,
    agentDir,
    ...(parentModelRuntime ? { modelRuntime: parentModelRuntime as never } : {}),
    settingsManager,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: !allowProjectConfig,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: !allowProjectConfig,
      appendSystemPrompt: [
        "你是只读任务规划器，仅分析工作区结构并输出合法 JSON DAG，严禁修改任何文件。",
      ],
    },
  });

  const runtimeForModels = ((services as { modelRuntime?: unknown }).modelRuntime ?? parentModelRuntime) as {
    findModel?: (provider: string, id: string) => unknown;
    getModel?: (provider: string, id: string) => unknown;
    getAllModels?: () => Array<{ provider?: string; id?: string }>;
    getAvailableSnapshot?: () => unknown[];
    getAvailable?: () => Promise<unknown[]>;
    getModels?: () => unknown[];
  } | undefined;

  let baseModel = parentModel;
  if (!baseModel && runtimeForModels) {
    const sm = settingsManager as unknown as {
      getDefaultProvider?: () => string | undefined;
      getDefaultModel?: () => string | undefined;
    };
    const dp = sm.getDefaultProvider?.();
    const dm = sm.getDefaultModel?.();
    if (dp && dm) {
      baseModel = runtimeForModels.getModel?.(dp, dm) ?? runtimeForModels.findModel?.(dp, dm);
    }
    if (!baseModel) {
      const snap = runtimeForModels.getAvailableSnapshot?.();
      if (Array.isArray(snap) && snap.length > 0 && snap[0]) baseModel = snap[0];
    }
    if (!baseModel && typeof runtimeForModels.getAvailable === "function") {
      const avail = await runtimeForModels.getAvailable().catch(() => []);
      if (Array.isArray(avail) && avail.length > 0 && avail[0]) baseModel = avail[0];
    }
    if (!baseModel) {
      const all = runtimeForModels.getModels?.() ?? runtimeForModels.getAllModels?.() ?? [];
      if (Array.isArray(all) && all.length > 0 && all[0]) baseModel = all[0];
    }
  }

  const sessionManager = sdk.SessionManager.inMemory(workspaceCwd);
  const resolvedPlannerModel = resolveRequestedPlannerModel(
    params.model,
    baseModel,
    runtimeForModels,
  );
  if (!resolvedPlannerModel) {
    throw new Error("NO_HOST_MODEL");
  }
  const { session } = await sdk.createAgentSessionFromServices({
    services,
    sessionManager,
    model: resolvedPlannerModel as never,
    tools: ["read", "grep", "find", "ls"],
  });

  let streamed = "";
  const unsub = typeof (session as { subscribe?: unknown }).subscribe === "function"
    ? session.subscribe((ev: unknown) => {
        if (!ev || typeof ev !== "object") return;
        const rec = ev as { type?: unknown; message?: { role?: unknown; content?: unknown } };
        if (rec.type === "message_end" && rec.message?.role === "assistant" && Array.isArray(rec.message.content)) {
          const text = rec.message.content
            .map((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text"
              ? String((b as { text?: unknown }).text ?? "")
              : ""))
            .join("\n")
            .trim();
          if (text) streamed = text;
        }
      })
    : undefined;

  const onAbort = () => {
    void session.abort().catch(() => {});
  };
  if (params.signal.aborted) {
    onAbort();
    throw new Error("智能规划已中止");
  }
  params.signal.addEventListener("abort", onAbort, { once: true });

  try {
    await session.prompt(params.prompt, { source: "rpc" });
    const out = extractTextFromSession(session as never, streamed);
    if (!out) throw new Error("规划模型返回空响应");
    return out;
  } finally {
    unsub?.();
    params.signal.removeEventListener("abort", onAbort);
    try {
      (session as { dispose?: () => void }).dispose?.();
    } catch {
      // Best-effort SDK session cleanup.
    }
  }
}

/**
 * Plan a Swarm DAG automatically using read-only workspace reconnaissance first,
 * then invoking the host LLM (or an injected `plannerLlm` for unit tests), and
 * transparently falling back to `buildScoutHeuristicFallbackDag` on timeout,
 * unavailable model, or malformed/cyclic output.
 */
export async function planSwarmDag(input: PlanSwarmDagInput): Promise<PlanSwarmDagResult> {
  const goal = typeof input.goal === "string" ? input.goal.trim() : "";
  if (!goal) {
    throw new Error("协作目标不能为空");
  }

  const scout = await scoutWorkspaceReadOnly(input.cwd);
  const prompt = buildPlannerPrompt(goal, scout);
  const timeoutMs = Math.max(50, Math.floor(input.timeoutMs ?? DEFAULT_PLANNER_TIMEOUT_MS));
  const plannerModel = input.roleModels?.planner?.trim() || undefined;
  const parseOptions: ParsePlannedDagOptions = {
    isolation: input.isolation,
    gateCommand: input.gateCommand,
    gateExpect: input.gateExpect,
    roleModels: input.roleModels,
  };

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;

  try {
    const invokePromise = input.plannerLlm
      ? input.plannerLlm({
          prompt,
          goal,
          scout,
          ...(plannerModel ? { model: plannerModel } : {}),
          signal: controller.signal,
        })
      : runHostModelPlanner({
          prompt,
          cwd: input.cwd,
          parentSessionId: input.parentSessionId,
          ...(plannerModel ? { model: plannerModel } : {}),
          ...(input.allowStandaloneModel ? { allowStandaloneModel: true } : {}),
          signal: controller.signal,
        });

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`PLANNER_TIMEOUT:${timeoutMs}`));
      }, timeoutMs);
      timer.unref?.();
    });

    const rawText = await Promise.race([invokePromise, timeoutPromise]);
    const parsed = parsePlannedDagResponse(rawText, parseOptions);

    return {
      workers: parsed.workers,
      planSummary: parsed.planSummary,
      scoutSummary: scout.summaryText,
      scout,
      usedLlm: true,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    let fallbackReason: string;
    if (msg === "NO_HOST_MODEL") {
      fallbackReason = "未检测到可用宿主模型，已自动使用只读侦察启发式拆解";
    } else if (msg.startsWith("PLANNER_TIMEOUT:")) {
      fallbackReason = `智能规划超时（>${timeoutMs}ms），已自动降级为只读侦察启发式拆解`;
    } else {
      fallbackReason = `智能规划输出不可用（${sanitizeSwarmText(msg, { maxChars: 160, preserveNewlines: false })}），已自动降级为只读侦察启发式拆解`;
    }

    const fallback = buildScoutHeuristicFallbackDag(goal, scout, parseOptions);
    return {
      workers: fallback.workers,
      planSummary: fallback.planSummary,
      scoutSummary: scout.summaryText,
      scout,
      usedLlm: false,
      fallbackReason,
    };
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}
