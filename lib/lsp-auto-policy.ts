import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type WorkspaceLspCategory =
  | "odoo_without_odools"
  | "odoo_with_odools"
  | "docs_or_ops"
  | "umbrella_workspace"
  | "typed_code_project"
  | "unknown_empty";

export type LspCategoryDecision = "enable" | "degrade" | "disable";
export type LspWorkspaceOverride = "auto" | "force_enable" | "force_disable";
export type LspHookModeRecommendation = "agent_end" | "edit_write" | "disabled";

export type LspFailureReasonCode =
  | "binary_missing"
  | "crash"
  | "init_failed"
  | "timeout"
  | "no_response"
  | "false_positive_noise";

export interface LspLearnedBlock {
  key: string;
  workspaceRoot: string;
  serverId: string;
  reasonCode: LspFailureReasonCode;
  reason: string;
  errorCount: number;
  noiseRatio: number;
  sample: string;
  fingerprint: string;
  blockedAt: string;
  updatedAt: string;
}

export interface LspFailureStreak {
  count: number;
  lastReasonCode: LspFailureReasonCode;
  lastErrorAt: string;
  lastSample: string;
}

export interface LspPolicyEvent {
  timestamp: string;
  workspaceRoot: string;
  serverId: string;
  outcome: "ok" | LspFailureReasonCode | "manual_override" | "cleared";
  message: string;
  autoDisabled?: boolean;
}

export interface LspAutoPolicyStore {
  version: 1;
  enabled: boolean;
  overrides: Record<string, LspWorkspaceOverride>;
  learnedBlocks: Record<string, LspLearnedBlock>;
  streaks: Record<string, LspFailureStreak>;
  recentEvents: LspPolicyEvent[];
}

export interface WorkspaceLspClassification {
  cwd: string;
  category: WorkspaceLspCategory;
  decision: LspCategoryDecision;
  recommendedHookMode: LspHookModeRecommendation;
  reason: string;
  recommendedServers: string[];
  disabledServers: string[];
  keepStaticAnalyzers: string[];
  missingBinaries: Array<{ serverId: string; binary: string }>;
  fingerprint: string;
  signals: string[];
}

export interface EffectiveLspDecision {
  allowed: boolean;
  effectiveHookMode: LspHookModeRecommendation;
  source:
    | "override_force_enable"
    | "override_force_disable"
    | "policy_bypassed"
    | "readonly_session"
    | "learned_block"
    | "binary_missing"
    | "workspace_rule"
    | "default_enable";
  reason: string;
  classification: WorkspaceLspClassification;
  override: LspWorkspaceOverride;
  learnedBlock: LspLearnedBlock | null;
  fingerprintChanged: boolean;
  autoRecovered?: boolean;
}

export interface LspDiagnosticLike {
  severity?: number;
  code?: string | number;
  source?: string;
  message?: string;
}

export interface DiagnosticsNoiseEvaluation {
  totalErrors: number;
  noiseErrors: number;
  noiseRatio: number;
  isHighNoise: boolean;
  severeNoise: boolean;
  sample: string;
}

export interface RecordLspOutcomeInput {
  cwd: string;
  serverId: string;
  outcome: "ok" | LspFailureReasonCode;
  message?: string;
  diagnostics?: LspDiagnosticLike[];
  fingerprint?: string;
}

const MAX_RECENT_EVENTS = 30;
const STORE_FILENAME = "lsp-auto-policy.json";
export const AUTO_RECOVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COMMAND_EXISTS_TTL_MS = 60_000;
const commandExistsCache = new Map<string, { exists: boolean; expiresAt: number }>();

const ODOO_SUBDIR_MARKERS = ["__manifest__.py", "__openerp__.py"];
const ODOO_ROOT_MARKERS = ["odoo-bin", "odoo.conf", "odoo-server.conf"];
const TYPED_PROJECT_RULES: Array<{
  markers: string[];
  serverId: string;
  binary: string;
  label: string;
}> = [
  { markers: ["tsconfig.json", "jsconfig.json"], serverId: "typescript", binary: "typescript-language-server", label: "TypeScript/JS" },
  { markers: ["go.mod", "go.work"], serverId: "gopls", binary: "gopls", label: "Go" },
  { markers: ["Cargo.toml"], serverId: "rust-analyzer", binary: "rust-analyzer", label: "Rust" },
  { markers: ["pyproject.toml", "pyrightconfig.json", "basedpyrightconfig.json", "ty.toml"], serverId: "pyright", binary: "pyright-langserver", label: "Python" },
];

const DOC_OPS_MARKERS = [
  "mkdocs.yml",
  "mkdocs.yaml",
  ".obsidian",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
];

const UMBRELLA_DIR_NAMES = new Set(["workspace", "work", "projects", "repos", "code", "dev", "src", "root"]);

const CODE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs", ".java", ".kt", ".swift", ".c", ".cpp"]);
const DOC_OPS_EXTS = new Set([".md", ".mdx", ".txt", ".yml", ".yaml", ".json", ".toml", ".sh", ".ps1", ".env", ".png", ".jpg", ".svg", ".pdf"]);

const NOISE_PATTERNS = [
  /reportMissingImports/i,
  /reportMissingModuleSource/i,
  /reportMissingTypeStubs/i,
  /Unable to resolve import/i,
  /Cannot find module/i,
  /Import ["']odoo/i,
  /odoo\.addons/i,
  /No module named/i,
  /could not be resolved/i,
  /from odoo import/i,
];

export function resolvePolicyAgentDir(explicitDir?: string): string {
  const candidate = (explicitDir || process.env.PI_CODING_AGENT_DIR || "").trim();
  if (candidate) return path.resolve(candidate);
  return path.join(os.homedir(), ".pi", "agent");
}

export function resolveAgentBinDir(explicitDir?: string): string {
  return path.join(resolvePolicyAgentDir(explicitDir), "bin");
}

export function getLspPolicyFilePath(agentDir?: string): string {
  return path.join(resolvePolicyAgentDir(agentDir), STORE_FILENAME);
}

function createEmptyStore(): LspAutoPolicyStore {
  return {
    version: 1,
    enabled: true,
    overrides: {},
    learnedBlocks: {},
    streaks: {},
    recentEvents: [],
  };
}

export function normalizeWorkspacePath(cwd: string): string {
  const trimmed = (cwd || "").trim();
  if (!trimmed) return "";
  return path.resolve(trimmed);
}

export function clearCommandExistsCache(): void {
  commandExistsCache.clear();
}

function hasExecutableInDir(dirPath: string, binary: string): boolean {
  if (!dirPath) return false;
  const exts = process.platform === "win32"
    ? [...(process.env.PATHEXT?.split(";") ?? [".EXE", ".CMD", ".BAT"]), ""]
    : [""];
  for (const ext of exts) {
    const full = path.join(dirPath, binary + ext);
    try {
      if (existsSync(full) && statSync(full).isFile()) return true;
    } catch {
      // ignore broken symlink or permission error
    }
  }
  return false;
}

export function defaultCommandExists(binary: string, agentDir?: string): boolean {
  if (!binary || !/^[A-Za-z0-9._-]+$/.test(binary)) return false;
  const agentBinDir = resolveAgentBinDir(agentDir);
  const cacheKey = `${agentBinDir}::${process.env.PATH || ""}::${binary}`;
  const now = Date.now();
  const cached = commandExistsCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.exists;
  }
  let exists = hasExecutableInDir(agentBinDir, binary);
  if (!exists) {
    const cmd = process.platform === "win32" ? "where" : "which";
    const delimiter = process.platform === "win32" ? ";" : ":";
    const currentPath = process.env.PATH || "";
    const nextPath = currentPath.split(delimiter).includes(agentBinDir)
      ? currentPath
      : [agentBinDir, currentPath].filter(Boolean).join(delimiter);
    try {
      const res = spawnSync(cmd, [binary], {
        stdio: "ignore",
        timeout: 2000,
        shell: false,
        env: { ...process.env, PATH: nextPath },
      });
      exists = res.status === 0;
    } catch {
      exists = false;
    }
  }
  commandExistsCache.set(cacheKey, { exists, expiresAt: now + COMMAND_EXISTS_TTL_MS });
  return exists;
}

export function loadLspAutoPolicyStore(agentDir?: string): LspAutoPolicyStore {
  const filePath = getLspPolicyFilePath(agentDir);
  if (!existsSync(filePath)) return createEmptyStore();
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<LspAutoPolicyStore>;
    return {
      version: 1,
      enabled: parsed.enabled !== false,
      overrides: parsed.overrides && typeof parsed.overrides === "object" && !Array.isArray(parsed.overrides)
        ? { ...parsed.overrides }
        : {},
      learnedBlocks: parsed.learnedBlocks && typeof parsed.learnedBlocks === "object" && !Array.isArray(parsed.learnedBlocks)
        ? { ...parsed.learnedBlocks }
        : {},
      streaks: parsed.streaks && typeof parsed.streaks === "object" && !Array.isArray(parsed.streaks)
        ? { ...parsed.streaks }
        : {},
      recentEvents: Array.isArray(parsed.recentEvents) ? parsed.recentEvents.slice(0, MAX_RECENT_EVENTS) : [],
    };
  } catch {
    return createEmptyStore();
  }
}

export function saveLspAutoPolicyStore(store: LspAutoPolicyStore, agentDir?: string): void {
  const filePath = getLspPolicyFilePath(agentDir);
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = path.join(path.dirname(filePath), `.${STORE_FILENAME}.${process.pid}.${Date.now()}.tmp`);
  const payload = JSON.stringify({
    version: 1,
    enabled: store.enabled !== false,
    overrides: store.overrides,
    learnedBlocks: store.learnedBlocks,
    streaks: store.streaks,
    recentEvents: store.recentEvents.slice(0, MAX_RECENT_EVENTS),
  } satisfies LspAutoPolicyStore, null, 2) + "\n";
  try {
    writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup
    }
    throw err;
  }
}

function safeReadDir(dirPath: string): Array<{ name: string; isDirectory: boolean; isFile: boolean }> {
  try {
    return readdirSync(dirPath, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
      isFile: entry.isFile(),
    }));
  } catch {
    return [];
  }
}

function hasAnyMarker(dirPath: string, markers: readonly string[]): string | null {
  for (const m of markers) {
    if (existsSync(path.join(dirPath, m))) return m;
  }
  return null;
}

function computeWorkspaceFingerprint(dirPath: string): string {
  const parts: string[] = [];
  const relevant = [
    "odools.toml",
    "pyproject.toml",
    "pyrightconfig.json",
    "basedpyrightconfig.json",
    "ty.toml",
    "tsconfig.json",
    "jsconfig.json",
    "go.mod",
    "go.work",
    "Cargo.toml",
    "package.json",
    "mkdocs.yml",
    "docker-compose.yml",
  ];
  for (const name of relevant) {
    const full = path.join(dirPath, name);
    try {
      if (existsSync(full)) {
        const st = statSync(full);
        parts.push(`${name}:${st.size}:${Math.trunc(st.mtimeMs)}`);
      }
    } catch {
      // ignore
    }
  }
  return parts.join("|");
}

function detectOdooLayout(dirPath: string, entries: Array<{ name: string; isDirectory: boolean; isFile: boolean }>): { isOdoo: boolean; signals: string[] } {
  const signals: string[] = [];
  const rootManifest = hasAnyMarker(dirPath, ODOO_SUBDIR_MARKERS);
  if (rootManifest) signals.push(rootManifest);
  const rootBin = hasAnyMarker(dirPath, ODOO_ROOT_MARKERS);
  if (rootBin) signals.push(rootBin);

  for (const entry of entries) {
    if (!entry.isDirectory || entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const sub = path.join(dirPath, entry.name);
    const subMarker = hasAnyMarker(sub, [...ODOO_SUBDIR_MARKERS, ...ODOO_ROOT_MARKERS]);
    if (subMarker) {
      signals.push(`${entry.name}/${subMarker}`);
      if (signals.length >= 3) break;
    }
    if (/addons|odoo/i.test(entry.name)) {
      for (const child of safeReadDir(sub).slice(0, 24)) {
        if (!child.isDirectory || child.name.startsWith(".")) continue;
        const childPath = path.join(sub, child.name);
        const addonMarker = hasAnyMarker(childPath, ODOO_SUBDIR_MARKERS);
        if (addonMarker) {
          signals.push(`${entry.name}/${child.name}/${addonMarker}`);
          break;
        }
        if (/addons|odoo/i.test(child.name)) {
          for (const grand of safeReadDir(childPath).slice(0, 8)) {
            if (!grand.isDirectory || grand.name.startsWith(".")) continue;
            const grandMarker = hasAnyMarker(path.join(childPath, grand.name), ODOO_SUBDIR_MARKERS);
            if (grandMarker) {
              signals.push(`${entry.name}/${child.name}/${grand.name}/${grandMarker}`);
              break;
            }
          }
          if (signals.length > 0) break;
        }
      }
    }
  }

  return { isOdoo: signals.length > 0, signals };
}

export function classifyWorkspaceForLsp(
  cwd: string,
  options: { commandExists?: (binary: string) => boolean; agentDir?: string } = {},
): WorkspaceLspClassification {
  const normalized = normalizeWorkspacePath(cwd);
  const cmdExists = options.commandExists ?? ((binary: string) => defaultCommandExists(binary, options.agentDir));

  if (!normalized || !existsSync(normalized)) {
    return {
      cwd: normalized || cwd,
      category: "unknown_empty",
      decision: "disable",
      recommendedHookMode: "disabled",
      reason: "当前工作区目录不存在或尚未选择具体项目，已自动关闭 LSP 避免无效启动。",
      recommendedServers: [],
      disabledServers: [],
      keepStaticAnalyzers: [],
      missingBinaries: [],
      fingerprint: "missing",
      signals: [],
    };
  }

  const entries = safeReadDir(normalized);
  const fingerprint = computeWorkspaceFingerprint(normalized);
  const hasOdooLsConfig = existsSync(path.join(normalized, "odools.toml"));
  const hasOdooLsBin = cmdExists("odoo-ls") || cmdExists("odoo_ls_server");

  // 1) Odoo detection
  const odoo = detectOdooLayout(normalized, entries);
  if (odoo.isOdoo) {
    if (hasOdooLsConfig && hasOdooLsBin) {
      return {
        cwd: normalized,
        category: "odoo_with_odools",
        decision: "enable",
        recommendedHookMode: "agent_end",
        reason: "检测到 Odoo 工程且已配置 odools.toml 与 odoo-ls，仅启用 odoo-ls（关闭泛用 Python LSP）。",
        recommendedServers: ["odoo-ls"],
        disabledServers: ["pyright", "basedpyright", "ty"],
        keepStaticAnalyzers: ["ruff", "ruff-check"],
        missingBinaries: [],
        fingerprint,
        signals: ["odools.toml", ...odoo.signals],
      };
    }
    return {
      cwd: normalized,
      category: "odoo_without_odools",
      decision: "degrade",
      recommendedHookMode: "disabled",
      reason: "检测到 Odoo 项目但未配备可用 odoo-ls；已自动关闭 Pyright/BasedPyright/Ty 避免动态 ORM 误报，保留 Ruff 格式化与静态检查。",
      recommendedServers: [],
      disabledServers: ["pyright", "basedpyright", "ty"],
      keepStaticAnalyzers: ["ruff", "ruff-check"],
      missingBinaries: hasOdooLsConfig ? [{ serverId: "odoo-ls", binary: "odoo-ls" }] : [],
      fingerprint,
      signals: odoo.signals,
    };
  }

  // 2) Root typed code project detection
  const matchedTyped: Array<{ serverId: string; binary: string; marker: string }> = [];
  for (const rule of TYPED_PROJECT_RULES) {
    const m = hasAnyMarker(normalized, rule.markers);
    if (m) matchedTyped.push({ serverId: rule.serverId, binary: rule.binary, marker: m });
  }
  const pkgJson = path.join(normalized, "package.json");
  if (matchedTyped.every((x) => x.serverId !== "typescript") && existsSync(pkgJson)) {
    const hasSrcTs = entries.some((e) => e.isDirectory && (e.name === "src" || e.name === "app" || e.name === "lib"));
    if (hasSrcTs) {
      matchedTyped.push({ serverId: "typescript", binary: "typescript-language-server", marker: "package.json" });
    }
  }

  if (matchedTyped.length > 0) {
    const available: string[] = [];
    const missing: Array<{ serverId: string; binary: string }> = [];
    for (const item of matchedTyped) {
      const ok = item.serverId === "pyright"
        ? (cmdExists("pyright-langserver") || cmdExists("basedpyright-langserver") || cmdExists("ty"))
        : cmdExists(item.binary);
      if (ok) available.push(item.serverId);
      else missing.push({ serverId: item.serverId, binary: item.binary });
    }
    if (available.length > 0) {
      return {
        cwd: normalized,
        category: "typed_code_project",
        decision: "enable",
        recommendedHookMode: "agent_end",
        reason: `识别为强类型代码工程（${matchedTyped.map((m) => m.marker).join(", ")}），已配备 ${available.join(", ")}，推荐在 agent_end 阶段按需诊断。`,
        recommendedServers: available,
        disabledServers: [],
        keepStaticAnalyzers: ["ruff", "ruff-check"],
        missingBinaries: missing,
        fingerprint,
        signals: matchedTyped.map((m) => m.marker),
      };
    }
    return {
      cwd: normalized,
      category: "typed_code_project",
      decision: "disable",
      recommendedHookMode: "disabled",
      reason: `识别为代码工程（${matchedTyped.map((m) => m.marker).join(", ")}），但运行环境尚未安装对应语言服务器（${missing.map((m) => m.binary).join(", ")}），已自动跳过以免启动报错。`,
      recommendedServers: [],
      disabledServers: matchedTyped.map((m) => m.serverId),
      keepStaticAnalyzers: ["ruff", "ruff-check"],
      missingBinaries: missing,
      fingerprint,
      signals: matchedTyped.map((m) => m.marker),
    };
  }

  // 3) Umbrella parent directory check (e.g. /workspace, /workspace/work, home dir with >=2 child repos)
  const baseName = path.basename(normalized).toLowerCase();
  const childProjects = entries.filter((e) => {
    if (!e.isDirectory || e.name.startsWith(".") || e.name === "node_modules") return false;
    return Boolean(hasAnyMarker(path.join(normalized, e.name), ["package.json", "pyproject.toml", "go.mod", "Cargo.toml", "__manifest__.py", ".git"]));
  });
  if (
    normalized === "/"
    || normalized === os.homedir()
    || normalized === os.tmpdir()
    || ((UMBRELLA_DIR_NAMES.has(baseName) || childProjects.length >= 2) && !hasAnyMarker(normalized, ["tsconfig.json", "pyproject.toml", "go.mod", "Cargo.toml"]))
  ) {
    if (childProjects.length >= 2 || normalized === "/" || normalized === os.homedir() || UMBRELLA_DIR_NAMES.has(baseName)) {
      return {
        cwd: normalized,
        category: "umbrella_workspace",
        decision: "disable",
        recommendedHookMode: "disabled",
        reason: "当前处于顶层汇总目录而非单一工程根目录；在此目录开启 LSP 会全量扫描无关子仓库，已自动关闭。",
        recommendedServers: [],
        disabledServers: ["*"],
        keepStaticAnalyzers: [],
        missingBinaries: [],
        fingerprint,
        signals: childProjects.slice(0, 4).map((c) => `${c.name}/`),
      };
    }
  }

  // 4) Docs / Wiki / Ops directory
  const docsMarker = hasAnyMarker(normalized, DOC_OPS_MARKERS);
  const topFiles = entries.filter((e) => e.isFile);
  const hasCodeFile = topFiles.some((f) => CODE_EXTS.has(path.extname(f.name).toLowerCase()));
  const hasDocOpsFile = topFiles.some((f) => DOC_OPS_EXTS.has(path.extname(f.name).toLowerCase()));
  if (docsMarker || (!hasCodeFile && hasDocOpsFile)) {
    return {
      cwd: normalized,
      category: "docs_or_ops",
      decision: "disable",
      recommendedHookMode: "disabled",
      reason: "当前为文档、知识库或运维配置目录，无需代码级 LSP 类型分析，已自动关闭。",
      recommendedServers: [],
      disabledServers: ["*"],
      keepStaticAnalyzers: [],
      missingBinaries: [],
      fingerprint,
      signals: docsMarker ? [docsMarker] : topFiles.slice(0, 4).map((f) => f.name),
    };
  }

  return {
    cwd: normalized,
    category: "unknown_empty",
    decision: "disable",
    recommendedHookMode: "disabled",
    reason: "未识别出强类型工程配置且根目录无源码标识，默认保持关闭以减少无效后台常驻进程。",
    recommendedServers: [],
    disabledServers: [],
    keepStaticAnalyzers: [],
    missingBinaries: [],
    fingerprint,
    signals: [],
  };
}

export function evaluateDiagnosticsNoise(diagnostics: readonly LspDiagnosticLike[]): DiagnosticsNoiseEvaluation {
  const errors = diagnostics.filter((d) => (d.severity ?? 1) === 1);
  if (errors.length === 0) {
    return { totalErrors: 0, noiseErrors: 0, noiseRatio: 0, isHighNoise: false, severeNoise: false, sample: "" };
  }
  let noiseErrors = 0;
  let sample = "";
  for (const diag of errors) {
    const text = `${diag.code ?? ""} ${diag.source ?? ""} ${diag.message ?? ""}`;
    if (NOISE_PATTERNS.some((re) => re.test(text))) {
      noiseErrors += 1;
      if (!sample) sample = String(diag.message || diag.code || "").trim().slice(0, 140);
    }
  }
  const noiseRatio = noiseErrors / errors.length;
  const severeNoise = errors.length >= 12 && noiseRatio >= 0.85;
  const isHighNoise = (errors.length >= 5 && noiseRatio >= 0.7) || (errors.length >= 12 && noiseRatio >= 0.55);
  return {
    totalErrors: errors.length,
    noiseErrors,
    noiseRatio: Number(noiseRatio.toFixed(2)),
    isHighNoise,
    severeNoise,
    sample: sample || String(errors[0]?.message || "").trim().slice(0, 140),
  };
}

function blockKey(workspaceRoot: string, serverId: string): string {
  return `${normalizeWorkspacePath(workspaceRoot)}::${serverId.trim().toLowerCase()}`;
}

function isLearnedBlockStale(
  block: LspLearnedBlock,
  currentFingerprint: string,
  nowMs: number,
): { stale: boolean; reason: "fingerprint" | "ttl" | null } {
  if (block.fingerprint && currentFingerprint && block.fingerprint !== currentFingerprint) {
    return { stale: true, reason: "fingerprint" };
  }
  const ts = Date.parse(block.updatedAt || block.blockedAt || "");
  if (Number.isFinite(ts) && nowMs - ts >= AUTO_RECOVERY_TTL_MS) {
    return { stale: true, reason: "ttl" };
  }
  return { stale: false, reason: null };
}

export function evaluateEffectiveLspDecision(options: {
  cwd: string;
  serverId?: string;
  agentDir?: string;
  readOnlySession?: boolean;
  settingsHookMode?: LspHookModeRecommendation;
  nowMs?: number;
  autoRecover?: boolean;
  commandExists?: (binary: string) => boolean;
}): EffectiveLspDecision {
  const normalizedCwd = normalizeWorkspacePath(options.cwd);
  const store = loadLspAutoPolicyStore(options.agentDir);
  const classification = classifyWorkspaceForLsp(normalizedCwd, {
    commandExists: options.commandExists,
    agentDir: options.agentDir,
  });
  const override: LspWorkspaceOverride = (normalizedCwd && store.overrides[normalizedCwd]) || "auto";
  const serverKey = (options.serverId || "").trim().toLowerCase();
  const nowMs = options.nowMs ?? Date.now();
  let autoRecovered = false;

  const findWorkspaceBlocks = (): LspLearnedBlock[] =>
    Object.values(store.learnedBlocks).filter((b) => normalizeWorkspacePath(b.workspaceRoot) === normalizedCwd);

  if (store.enabled && override === "auto" && !options.readOnlySession && options.autoRecover !== false && normalizedCwd) {
    const candidates = serverKey
      ? (store.learnedBlocks[blockKey(normalizedCwd, serverKey)] ? [store.learnedBlocks[blockKey(normalizedCwd, serverKey)]] : [])
      : findWorkspaceBlocks();
    let changed = false;
    for (const blk of candidates) {
      const check = isLearnedBlockStale(blk, classification.fingerprint, nowMs);
      if (!check.stale) continue;
      delete store.learnedBlocks[blk.key];
      delete store.streaks[blk.key];
      pushEvent(store, {
        timestamp: new Date(nowMs).toISOString(),
        workspaceRoot: normalizedCwd,
        serverId: blk.serverId,
        outcome: "cleared",
        message:
          check.reason === "fingerprint"
            ? `检测到项目依赖/配置或语言服务器环境变化，已自动恢复 ${blk.serverId} 重试`
            : `已超过 7 天自学习冷却期，自动恢复 ${blk.serverId} 重试`,
      });
      changed = true;
      autoRecovered = true;
    }
    if (changed) {
      saveLspAutoPolicyStore(store, options.agentDir);
    }
  }

  const specificBlock = serverKey ? store.learnedBlocks[blockKey(normalizedCwd, serverKey)] ?? null : null;
  const anyWorkspaceBlock = specificBlock ?? findWorkspaceBlocks()[0] ?? null;
  const fingerprintChanged = Boolean(anyWorkspaceBlock && classification.fingerprint && anyWorkspaceBlock.fingerprint !== classification.fingerprint);

  if (override === "force_disable") {
    return {
      allowed: false,
      effectiveHookMode: "disabled",
      source: "override_force_disable",
      reason: "管理员已在设置中为该项目选择「强制关闭 LSP」。",
      classification,
      override,
      learnedBlock: anyWorkspaceBlock,
      fingerprintChanged,
      autoRecovered,
    };
  }

  if (override === "force_enable") {
    return {
      allowed: true,
      effectiveHookMode: options.settingsHookMode && options.settingsHookMode !== "disabled" ? options.settingsHookMode : "agent_end",
      source: "override_force_enable",
      reason: "管理员已为该项目设置「强制开启 LSP」，忽略自动降级规则。",
      classification,
      override,
      learnedBlock: anyWorkspaceBlock,
      fingerprintChanged,
      autoRecovered,
    };
  }

  if (!store.enabled) {
    const fallbackMode: LspHookModeRecommendation = options.settingsHookMode ?? "agent_end";
    return {
      allowed: fallbackMode !== "disabled",
      effectiveHookMode: fallbackMode,
      source: "policy_bypassed",
      reason:
        fallbackMode === "disabled"
          ? "场景自适应策略已关闭，当前按 settings.json 手动配置（disabled）停用。"
          : `场景自适应策略已关闭，按 settings.json 手动配置（${fallbackMode}）直接运行。`,
      classification,
      override,
      learnedBlock: anyWorkspaceBlock,
      fingerprintChanged,
      autoRecovered,
    };
  }

  if (options.readOnlySession) {
    return {
      allowed: false,
      effectiveHookMode: "disabled",
      source: "readonly_session",
      reason: "只读/非编辑会话不启动 LSP 预热与后台诊断。",
      classification,
      override,
      learnedBlock: anyWorkspaceBlock,
      fingerprintChanged,
      autoRecovered,
    };
  }

  if (specificBlock) {
    return {
      allowed: false,
      effectiveHookMode: "disabled",
      source: "learned_block",
      reason: `已通过错误自学习自动关闭 ${specificBlock.serverId}：${specificBlock.reason}`,
      classification,
      override,
      learnedBlock: specificBlock,
      fingerprintChanged,
      autoRecovered,
    };
  }

  if (!serverKey && classification.recommendedServers.length > 0) {
    const blockedRecommended = classification.recommendedServers
      .map((srv) => store.learnedBlocks[blockKey(normalizedCwd, srv)] ?? null)
      .filter((blk): blk is LspLearnedBlock => Boolean(blk));
    if (blockedRecommended.length === classification.recommendedServers.length) {
      const firstBlock = blockedRecommended[0];
      return {
        allowed: false,
        effectiveHookMode: "disabled",
        source: "learned_block",
        reason: `当前项目推荐的所有语言服务器均已触发自学习熔断（${blockedRecommended.map((b) => b.serverId).join(", ")}）：${firstBlock.reason}`,
        classification,
        override,
        learnedBlock: firstBlock,
        fingerprintChanged,
        autoRecovered,
      };
    }
  }

  if (serverKey && classification.disabledServers.includes(serverKey)) {
    return {
      allowed: false,
      effectiveHookMode: "disabled",
      source: "workspace_rule",
      reason: classification.reason,
      classification,
      override,
      learnedBlock: anyWorkspaceBlock,
      fingerprintChanged,
      autoRecovered,
    };
  }

  if (classification.decision !== "enable") {
    const hasMissingBin = classification.missingBinaries.length > 0 && classification.category === "typed_code_project";
    return {
      allowed: false,
      effectiveHookMode: "disabled",
      source: hasMissingBin ? "binary_missing" : "workspace_rule",
      reason: classification.reason,
      classification,
      override,
      learnedBlock: anyWorkspaceBlock,
      fingerprintChanged,
      autoRecovered,
    };
  }

  return {
    allowed: true,
    effectiveHookMode: classification.recommendedHookMode,
    source: "default_enable",
    reason: classification.reason,
    classification,
    override,
    learnedBlock: anyWorkspaceBlock,
    fingerprintChanged,
    autoRecovered,
  };
}

function pushEvent(store: LspAutoPolicyStore, ev: LspPolicyEvent): void {
  store.recentEvents = [ev, ...store.recentEvents].slice(0, MAX_RECENT_EVENTS);
}

export function recordLspOutcome(
  input: RecordLspOutcomeInput,
  agentDir?: string,
): { store: LspAutoPolicyStore; autoDisabled: boolean; block: LspLearnedBlock | null } {
  const root = normalizeWorkspacePath(input.cwd);
  const serverId = (input.serverId || "unknown").trim().toLowerCase();
  const key = blockKey(root, serverId);
  const store = loadLspAutoPolicyStore(agentDir);
  const nowIso = new Date().toISOString();
  const classification = classifyWorkspaceForLsp(root, { agentDir });
  const fingerprint = input.fingerprint || classification.fingerprint;

  if (input.outcome === "ok") {
    const noise = Array.isArray(input.diagnostics)
      ? evaluateDiagnosticsNoise(input.diagnostics)
      : { totalErrors: 0, noiseErrors: 0, noiseRatio: 0, isHighNoise: false, severeNoise: false, sample: "" };

    if (!noise.isHighNoise) {
      delete store.streaks[key];
      saveLspAutoPolicyStore(store, agentDir);
      return { store, autoDisabled: false, block: null };
    }

    // Treat high false-positive noise as false_positive_noise failure
    const prev = store.streaks[key];
    const nextCount = (prev?.lastReasonCode === "false_positive_noise" ? prev.count : 0) + 1;
    const immediateNoiseTrip = noise.severeNoise;
    const shouldBlock = immediateNoiseTrip || nextCount >= 2;
    const reasonText = `检测到 ${noise.noiseErrors}/${noise.totalErrors} 条外部/框架未解析误报噪音（${Math.round(noise.noiseRatio * 100)}%）`;
    store.streaks[key] = {
      count: nextCount,
      lastReasonCode: "false_positive_noise",
      lastErrorAt: nowIso,
      lastSample: noise.sample,
    };

    let block: LspLearnedBlock | null = null;
    if (shouldBlock) {
      block = {
        key,
        workspaceRoot: root,
        serverId,
        reasonCode: "false_positive_noise",
        reason: reasonText,
        errorCount: noise.totalErrors,
        noiseRatio: noise.noiseRatio,
        sample: noise.sample,
        fingerprint,
        blockedAt: store.learnedBlocks[key]?.blockedAt || nowIso,
        updatedAt: nowIso,
      };
      store.learnedBlocks[key] = block;
      delete store.streaks[key];
    }
    pushEvent(store, {
      timestamp: nowIso,
      workspaceRoot: root,
      serverId,
      outcome: "false_positive_noise",
      message: shouldBlock ? `${reasonText}，已自动关闭 ${serverId}` : `${reasonText}（第 ${nextCount} 次观察）`,
      autoDisabled: shouldBlock,
    });
    saveLspAutoPolicyStore(store, agentDir);
    return { store, autoDisabled: shouldBlock, block };
  }

  const prev = store.streaks[key];
  const nextCount = (prev?.lastReasonCode === input.outcome ? prev.count : 0) + 1;
  const threshold = input.outcome === "binary_missing" ? 1 : 2;
  const shouldBlock = nextCount >= threshold;
  const sample = String(input.message || "").trim().slice(0, 160);
  const reasonLabels: Record<LspFailureReasonCode, string> = {
    binary_missing: "未安装语言服务器可执行文件或权限不可执行 (ENOENT/EACCES)",
    crash: "语言服务器进程异常崩溃退出",
    init_failed: "语言服务器初始化握手失败",
    timeout: "诊断请求连续超时无可用响应",
    no_response: "语言服务器连续无响应",
    false_positive_noise: "高频导入/动态框架误报噪音",
  };
  const reasonText = reasonLabels[input.outcome] || input.outcome;
  store.streaks[key] = {
    count: nextCount,
    lastReasonCode: input.outcome,
    lastErrorAt: nowIso,
    lastSample: sample,
  };

  let block: LspLearnedBlock | null = null;
  if (shouldBlock) {
    block = {
      key,
      workspaceRoot: root,
      serverId,
      reasonCode: input.outcome,
      reason: sample ? `${reasonText}：${sample}` : reasonText,
      errorCount: nextCount,
      noiseRatio: input.outcome === "false_positive_noise" ? 1 : 0,
      sample,
      fingerprint,
      blockedAt: store.learnedBlocks[key]?.blockedAt || nowIso,
      updatedAt: nowIso,
    };
    store.learnedBlocks[key] = block;
    delete store.streaks[key];
  }

  pushEvent(store, {
    timestamp: nowIso,
    workspaceRoot: root,
    serverId,
    outcome: input.outcome,
    message: shouldBlock ? `${reasonText}，已自动关闭 ${serverId}` : `${reasonText}（第 ${nextCount} 次失败）`,
    autoDisabled: shouldBlock,
  });
  saveLspAutoPolicyStore(store, agentDir);
  return { store, autoDisabled: shouldBlock, block };
}

export function setGlobalLspPolicyEnabled(enabled: boolean, agentDir?: string): LspAutoPolicyStore {
  const store = loadLspAutoPolicyStore(agentDir);
  store.enabled = Boolean(enabled);
  saveLspAutoPolicyStore(store, agentDir);
  return store;
}

export function setWorkspaceLspOverride(cwd: string, mode: LspWorkspaceOverride, agentDir?: string): LspAutoPolicyStore {
  const root = normalizeWorkspacePath(cwd);
  const store = loadLspAutoPolicyStore(agentDir);
  if (!root) return store;
  if (mode === "auto") {
    delete store.overrides[root];
  } else {
    store.overrides[root] = mode;
  }
  pushEvent(store, {
    timestamp: new Date().toISOString(),
    workspaceRoot: root,
    serverId: "*",
    outcome: "manual_override",
    message: mode === "auto" ? "恢复为智能自动判断" : mode === "force_enable" ? "管理员手动强制开启 LSP" : "管理员手动强制关闭 LSP",
  });
  saveLspAutoPolicyStore(store, agentDir);
  return store;
}

export function clearLearnedLspBlock(key: string, agentDir?: string): LspAutoPolicyStore {
  const store = loadLspAutoPolicyStore(agentDir);
  const existing = store.learnedBlocks[key];
  if (existing) {
    delete store.learnedBlocks[key];
    delete store.streaks[key];
    pushEvent(store, {
      timestamp: new Date().toISOString(),
      workspaceRoot: existing.workspaceRoot,
      serverId: existing.serverId,
      outcome: "cleared",
      message: `管理员清除自学习熔断记录并重新允许 ${existing.serverId}`,
    });
    saveLspAutoPolicyStore(store, agentDir);
  }
  return store;
}

export function clearAllLearnedLspBlocks(agentDir?: string): LspAutoPolicyStore {
  const store = loadLspAutoPolicyStore(agentDir);
  store.learnedBlocks = {};
  store.streaks = {};
  pushEvent(store, {
    timestamp: new Date().toISOString(),
    workspaceRoot: "*",
    serverId: "*",
    outcome: "cleared",
    message: "已清空全部 LSP 自学习熔断记录",
  });
  saveLspAutoPolicyStore(store, agentDir);
  return store;
}
