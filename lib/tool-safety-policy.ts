import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getAgentDir, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file";

export type ToolSafetyMode = "auto" | "confirm_destructive" | "read_only";

export type DestructiveToolCategory =
  | "destructive_rm"
  | "git_destructive"
  | "db_destructive"
  | "container_destructive"
  | "system_destructive";

export type ToolSafetyDecision =
  | { decision: "allow" }
  | { decision: "block"; reason: string }
  | {
      decision: "confirm";
      category: DestructiveToolCategory;
      label: string;
      reason: string;
    };

export interface ToolSafetyPolicyState {
  mode: ToolSafetyMode;
  updatedAt: string | null;
}

export const DEFAULT_TOOL_SAFETY_MODE: ToolSafetyMode = "auto";
export const TOOL_SAFETY_POLICY_EXTENSION_NAME = "pi-web-tool-safety-policy";
export const READ_ONLY_BLOCK_REASON = "当前处于只读安全模式，已拦截写入或修改操作";
export const NO_UI_CONFIRM_BLOCK_REASON = "无交互界面，高危操作已安全拦截";

export const TOOL_SAFETY_APPROVAL_OPTIONS = [
  "允许本次执行",
  "本会话放行此类操作",
  "拒绝执行",
] as const;

const VALID_MODES = new Set<ToolSafetyMode>(["auto", "confirm_destructive", "read_only"]);

interface CachedPolicyEntry {
  mode: ToolSafetyMode;
  updatedAt: string | null;
}

const policyCache = new Map<string, CachedPolicyEntry>();

export function isToolSafetyMode(value: unknown): value is ToolSafetyMode {
  return typeof value === "string" && VALID_MODES.has(value as ToolSafetyMode);
}

export function getToolSafetyPolicyPath(agentDir = getAgentDir()): string {
  return join(agentDir, "state", "tool-safety-policy.json");
}

function resolvePolicyPath(agentDir = getAgentDir()): string {
  return resolve(getToolSafetyPolicyPath(agentDir));
}

export function invalidateToolSafetyPolicyCache(agentDir?: string): void {
  if (agentDir !== undefined) {
    policyCache.delete(resolvePolicyPath(agentDir));
    return;
  }
  policyCache.clear();
}

function readPolicyFromDisk(resolvedPath: string): CachedPolicyEntry {
  try {
    const raw = readFileSync(resolvedPath, "utf8");
    const parsed = JSON.parse(raw) as { mode?: unknown; updatedAt?: unknown };
    const mode = isToolSafetyMode(parsed?.mode) ? parsed.mode : DEFAULT_TOOL_SAFETY_MODE;
    const updatedAt = typeof parsed?.updatedAt === "string" ? parsed.updatedAt : null;
    return { mode, updatedAt };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return { mode: DEFAULT_TOOL_SAFETY_MODE, updatedAt: null };
    }
    return { mode: DEFAULT_TOOL_SAFETY_MODE, updatedAt: null };
  }
}

export function readToolSafetyPolicy(agentDir = getAgentDir()): ToolSafetyPolicyState {
  const resolvedPath = resolvePolicyPath(agentDir);
  const cached = policyCache.get(resolvedPath);
  if (cached) {
    return { mode: cached.mode, updatedAt: cached.updatedAt };
  }
  const entry = readPolicyFromDisk(resolvedPath);
  policyCache.set(resolvedPath, entry);
  return { mode: entry.mode, updatedAt: entry.updatedAt };
}

export function getToolSafetyMode(agentDir = getAgentDir()): ToolSafetyMode {
  const resolvedPath = resolvePolicyPath(agentDir);
  const cached = policyCache.get(resolvedPath);
  if (cached) {
    return cached.mode;
  }
  const entry = readPolicyFromDisk(resolvedPath);
  policyCache.set(resolvedPath, entry);
  return entry.mode;
}

export function setToolSafetyMode(
  mode: ToolSafetyMode,
  agentDir = getAgentDir(),
): ToolSafetyPolicyState {
  if (!isToolSafetyMode(mode)) {
    throw new Error("无效的安全策略模式");
  }
  const resolvedPath = resolvePolicyPath(agentDir);
  const updatedAt = new Date().toISOString();
  mkdirSync(dirname(resolvedPath), { recursive: true });
  writePrivateFileAtomicSync(
    resolvedPath,
    `${JSON.stringify({ mode, updatedAt }, null, 2)}\n`,
  );
  // 写入后同步失效并刷新内存缓存，保证后续 tool_call 零磁盘 IO 且立即生效
  policyCache.delete(resolvedPath);
  policyCache.set(resolvedPath, { mode, updatedAt });
  return { mode, updatedAt };
}

const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);
const WRITE_TOOLS = new Set(["write", "edit", "apply_patch", "codemode"]);

const READ_ONLY_COMMANDS = new Set([
  "ls",
  "ll",
  "dir",
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "pwd",
  "which",
  "whereis",
  "type",
  "whoami",
  "id",
  "uname",
  "hostname",
  "date",
  "uptime",
  "df",
  "du",
  "free",
  "ps",
  "env",
  "printenv",
  "echo",
  "printf",
  "stat",
  "file",
  "readlink",
  "realpath",
  "basename",
  "dirname",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "ack",
  "tree",
  "diff",
  "cmp",
  "md5sum",
  "sha256sum",
  "shasum",
  "sort",
  "uniq",
  "cut",
  "tr",
  "nl",
  "column",
  "true",
  "false",
  "test",
  "[",
]);

const READ_ONLY_GIT_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "cat-file",
  "blame",
  "shortlog",
  "describe",
  "grep",
]);

const FIND_MUTATING_FLAGS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprintf",
  "-fls",
  "-fprint0",
]);

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=[^\s]*$/;

function tokenizeShellSegment(segment: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") {
        escaping = true;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "\\") {
      escaping = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (quote !== null || escaping) {
    return null;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function splitShellPipelines(command: string): string[] | null {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    const next = command[i + 1];

    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === "`" || (ch === "$" && next === "(")) {
        return null;
      }
      current += ch;
      if (ch === "\\") {
        escaping = true;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }

    if (ch === "\\") {
      current += ch;
      escaping = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      current += ch;
      quote = ch;
      continue;
    }
    if (ch === "`" || (ch === "$" && next === "(") || (ch === "<" && next === "(") || (ch === ">" && next === "(")) {
      return null;
    }
    if (ch === ">") {
      const rest = command.slice(i);
      if (/^>(?:\/dev\/null|&1|&2)(?:\s|$|[;|&])/.test(rest)) {
        const match = /^>(?:\/dev\/null|&1|&2)/.exec(rest)!;
        current += match[0];
        i += match[0].length - 1;
        continue;
      }
      return null;
    }
    if (ch === ";" || ch === "\n") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }
    if (ch === "|" || ch === "&") {
      if (ch === "&" && next !== "&") {
        const prev = i > 0 ? command[i - 1] : "";
        if (prev === ">" && (next === "1" || next === "2")) {
          current += ch;
          continue;
        }
        return null;
      }
      if (!current.trim()) return null;
      segments.push(current.trim());
      current = "";
      if (next === ch) i += 1;
      continue;
    }
    current += ch;
  }

  if (quote !== null || escaping) return null;
  if (current.trim()) segments.push(current.trim());
  return segments.length > 0 ? segments : null;
}

function isReadOnlyGitCommand(args: string[]): boolean {
  let idx = 0;
  while (idx < args.length) {
    const token = args[idx]!;
    if (token === "-C" || token === "-c" || token === "--git-dir" || token === "--work-tree" || token === "--namespace") {
      idx += 2;
      continue;
    }
    if (
      token.startsWith("--git-dir=") ||
      token.startsWith("--work-tree=") ||
      token.startsWith("-c") ||
      token.startsWith("-C") ||
      token === "--no-pager" ||
      token === "-p" ||
      token === "--paginate" ||
      token === "--bare"
    ) {
      idx += 1;
      continue;
    }
    break;
  }

  const subcommand = args[idx];
  if (!subcommand) return false;
  if (READ_ONLY_GIT_SUBCOMMANDS.has(subcommand)) {
    return true;
  }

  const rest = args.slice(idx + 1);
  if (subcommand === "branch") {
    return !rest.some((arg) =>
      /^-[a-zA-Z]*[dDmMcC]/.test(arg) ||
      arg === "--delete" ||
      arg === "--move" ||
      arg === "--copy" ||
      arg === "--set-upstream-to" ||
      arg === "--unset-upstream",
    ) && rest.every((arg) => arg.startsWith("-"));
  }
  if (subcommand === "tag") {
    return rest.length === 0 || rest.some((arg) => arg === "-l" || arg === "--list" || arg === "-v" || arg === "--verify");
  }
  if (subcommand === "remote") {
    return rest.length === 0 || rest[0] === "-v" || rest[0] === "--verbose" || rest[0] === "show";
  }
  if (subcommand === "config") {
    return rest.some((arg) => arg === "--get" || arg === "--get-all" || arg === "--list" || arg === "-l");
  }
  if (subcommand === "reflog") {
    return !rest.some((arg) => arg === "expire" || arg === "delete" || arg === "drop");
  }
  return false;
}

function isReadOnlySingleSegment(segment: string): boolean {
  const cleaned = segment.replace(/\b[12]>(?:\/dev\/null|&1|&2)\b/g, "").trim();
  if (!cleaned) return false;
  const tokens = tokenizeShellSegment(cleaned);
  if (!tokens || tokens.length === 0) return false;

  let cmdIndex = 0;
  while (cmdIndex < tokens.length && ENV_ASSIGNMENT_RE.test(tokens[cmdIndex]!)) {
    cmdIndex += 1;
  }
  if (cmdIndex >= tokens.length) return false;

  const rawCmd = tokens[cmdIndex]!;
  const cmdName = rawCmd.includes("/") ? rawCmd.slice(rawCmd.lastIndexOf("/") + 1) : rawCmd;
  const args = tokens.slice(cmdIndex + 1);

  if (cmdName === "git") {
    return isReadOnlyGitCommand(args);
  }
  if (cmdName === "find") {
    return !args.some((arg) => FIND_MUTATING_FLAGS.has(arg));
  }
  if (cmdName === "sed") {
    return !args.some((arg) => arg === "--in-place" || /^-[a-zA-Z]*i/.test(arg));
  }
  return READ_ONLY_COMMANDS.has(cmdName);
}

export function isReadOnlyShellCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  const segments = splitShellPipelines(trimmed);
  if (!segments) return false;
  return segments.every((segment) => isReadOnlySingleSegment(segment));
}

interface DestructiveRule {
  category: DestructiveToolCategory;
  label: string;
  patterns: readonly RegExp[];
  describe: (command: string) => string;
}

const DESTRUCTIVE_RULES: readonly DestructiveRule[] = [
  {
    category: "destructive_rm",
    label: "递归强制删除或系统目录删改",
    patterns: [
      /(?:^|[;&|\s(])(?:sudo\s+)?rm\s+[^;&|\n]*(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\b[^;&|\n]*--force\b|--force\b[^;&|\n]*--recursive\b)/i,
      /(?:^|[;&|\s(])(?:sudo\s+)?rm\s+[^;&|\n]*-[a-zA-Z]*r[a-zA-Z]*\s+[^;&|\n]*-[a-zA-Z]*f\b/i,
      /(?:^|[;&|\s(])(?:sudo\s+)?rm\s+[^;&|\n]*-[a-zA-Z]*f[a-zA-Z]*\s+[^;&|\n]*-[a-zA-Z]*r\b/i,
      /(?:^|[;&|\s(])(?:sudo\s+)?rm\s+[^;&|\n]*\s+(?:\/+\*?|\/(?:etc|usr|bin|sbin|var|boot|lib|lib64|home|root|opt|sys|proc)\b|~(?:\/|\s|$)|\$HOME\b)/i,
      /\bRemove-Item\b[^;\n]*-Recurse\b[^;\n]*-Force\b/i,
      /\bRemove-Item\b[^;\n]*-Force\b[^;\n]*-Recurse\b/i,
    ],
    describe: (cmd) => `检测到高危删除操作（${cmd.slice(0, 80)}）`,
  },
  {
    category: "git_destructive",
    label: "高危 Git 历史覆写或工作区清理",
    patterns: [
      /\bgit(?:\s+-C\s+\S+|\s+-c\s+\S+|\s+--no-pager)*\s+push\b[^;&|\n]*(?:\s--force(?:-with-lease)?\b|\s-[a-zA-Z]*f\b)/i,
      /\bgit(?:\s+-C\s+\S+|\s+-c\s+\S+|\s+--no-pager)*\s+reset\b[^;&|\n]*\s--hard\b/i,
      /\bgit(?:\s+-C\s+\S+|\s+-c\s+\S+|\s+--no-pager)*\s+clean\b[^;&|\n]*(?:\s-[a-zA-Z]*f[a-zA-Z]*\b|\s--force\b)/i,
    ],
    describe: (cmd) => `检测到高危 Git 破坏性操作（${cmd.slice(0, 80)}）`,
  },
  {
    category: "db_destructive",
    label: "高危数据库删库或清表操作",
    patterns: [
      /\bDROP\s+(?:DATABASE|SCHEMA|TABLE)\b/i,
      /\bTRUNCATE\s+TABLE\b/i,
      /\bdropdb\b/i,
      /\bredis-cli\b[^;&|\n]*\bFLUSH(?:ALL|DB)\b/i,
    ],
    describe: (cmd) => `检测到高危数据库破坏性语句（${cmd.slice(0, 80)}）`,
  },
  {
    category: "container_destructive",
    label: "高危容器或镜像删除/停止操作",
    patterns: [
      /\bdocker\s+(?:rm|rmi|stop|kill)\b/i,
      /\bdocker\s+(?:system|volume|image|container|network)\s+prune\b/i,
      /\bdocker(?:\s+compose|-compose)\s+down\b[^;&|\n]*(?:\s-v\b|\s--volumes\b)/i,
    ],
    describe: (cmd) => `检测到高危容器管理操作（${cmd.slice(0, 80)}）`,
  },
  {
    category: "system_destructive",
    label: "高危系统级磁盘/权限/电源操作",
    patterns: [
      /\bmkfs(?:\.[a-z0-9]+)?\b/i,
      /\bdd\b[^;&|\n]*\bif=/i,
      /\bchmod\s+(?:-R|--recursive)\s+777\b/i,
      /(?:^|[;&|\s])(?:sudo\s+)?(?:shutdown|reboot|poweroff|halt)(?:\s|$|[;&|])/i,
      /\bkill\s+-9\s+1(?:\s|$|[;&|])/i,
    ],
    describe: (cmd) => `检测到高危系统级命令（${cmd.slice(0, 80)}）`,
  },
];

function classifyDestructiveCommand(command: string): DestructiveRule | null {
  for (const rule of DESTRUCTIVE_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(command))) {
      return rule;
    }
  }
  return null;
}

export function evaluateToolCallSafety(
  mode: ToolSafetyMode,
  toolName: string,
  input?: Record<string, unknown> | null,
  sessionAllowlist?: ReadonlySet<string>,
): ToolSafetyDecision {
  if (mode === "auto") {
    return { decision: "allow" };
  }

  const normalizedTool = String(toolName || "").trim();

  if (mode === "read_only") {
    if (READ_ONLY_TOOLS.has(normalizedTool)) {
      return { decision: "allow" };
    }
    if (WRITE_TOOLS.has(normalizedTool)) {
      return { decision: "block", reason: READ_ONLY_BLOCK_REASON };
    }
    if (normalizedTool === "bash" || normalizedTool === "powershell") {
      const command = typeof input?.command === "string" ? input.command : "";
      if (isReadOnlyShellCommand(command)) {
        return { decision: "allow" };
      }
      return { decision: "block", reason: READ_ONLY_BLOCK_REASON };
    }
    return { decision: "allow" };
  }

  if (mode === "confirm_destructive") {
    if (normalizedTool !== "bash" && normalizedTool !== "powershell") {
      return { decision: "allow" };
    }
    const command = typeof input?.command === "string" ? input.command.trim() : "";
    if (!command) {
      return { decision: "allow" };
    }
    const matched = classifyDestructiveCommand(command);
    if (!matched) {
      return { decision: "allow" };
    }
    if (sessionAllowlist?.has(matched.category)) {
      return { decision: "allow" };
    }
    return {
      decision: "confirm",
      category: matched.category,
      label: matched.label,
      reason: matched.describe(command),
    };
  }

  return { decision: "allow" };
}

export function createToolSafetyPolicyExtension(options?: { agentDir?: string }): InlineExtension {
  return {
    name: TOOL_SAFETY_POLICY_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      const sessionAllowlist = new Set<DestructiveToolCategory>();

      pi.on("tool_call", async (event, ctx) => {
        const mode = getToolSafetyMode(options?.agentDir);
        if (mode === "auto") {
          return undefined;
        }

        const evaluation = evaluateToolCallSafety(
          mode,
          event.toolName,
          event.input as Record<string, unknown> | undefined,
          sessionAllowlist,
        );

        if (evaluation.decision === "allow") {
          return undefined;
        }

        if (evaluation.decision === "block") {
          return { block: true, reason: evaluation.reason };
        }

        if (!ctx?.hasUI) {
          return { block: true, reason: NO_UI_CONFIRM_BLOCK_REASON };
        }

        const choice = await ctx.ui.select(
          `高危操作审批：${evaluation.label}\n${evaluation.reason}`,
          [...TOOL_SAFETY_APPROVAL_OPTIONS],
        );

        if (choice === TOOL_SAFETY_APPROVAL_OPTIONS[0]) {
          return undefined;
        }
        if (choice === TOOL_SAFETY_APPROVAL_OPTIONS[1]) {
          sessionAllowlist.add(evaluation.category);
          return undefined;
        }
        return {
          block: true,
          reason: `已拒绝高危操作（${evaluation.label}）`,
        };
      });
    },
  };
}
