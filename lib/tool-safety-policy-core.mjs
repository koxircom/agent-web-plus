import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const DEFAULT_TOOL_SAFETY_MODE = "auto";
export const TOOL_SAFETY_POLICY_EXTENSION_NAME = "pi-web-tool-safety-policy";
export const READ_ONLY_BLOCK_REASON = "当前处于只读安全模式，已拦截写入或修改操作";
export const NO_UI_CONFIRM_BLOCK_REASON = "无交互界面，高危操作已安全拦截";

export const TOOL_SAFETY_APPROVAL_OPTIONS = Object.freeze([
  "允许本次执行",
  "本会话放行此类操作",
  "拒绝执行",
]);

export const TOOL_SAFETY_BACKEND_CAPABILITIES = Object.freeze({
  pi: "enforced",
  durable: "enforced",
  swarmSubagent: "enforced",
  codex: "native_sandbox_only",
});

export const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls", "tool_search", "swarm_read_board", "swarm_post_message"]);
export const WRITE_TOOLS = new Set(["write", "edit", "hashline_edit", "apply_patch", "codemode"]);

const VALID_MODES = new Set(["auto", "confirm_destructive", "read_only"]);

const policyCache = new Map();

export function resolveDefaultAgentDir() {
  const explicit = process.env.PI_CODING_AGENT_DIR?.trim() || process.env.PI_AGENT_DIR?.trim();
  if (explicit) {
    return resolve(explicit);
  }
  return resolve(join(homedir(), ".pi", "agent"));
}

export function isToolSafetyMode(value) {
  return typeof value === "string" && VALID_MODES.has(value);
}

export function getToolSafetyPolicyPath(agentDir = resolveDefaultAgentDir()) {
  if (typeof agentDir === "string" && agentDir.endsWith(".json")) {
    return resolve(agentDir);
  }
  return join(agentDir, "state", "tool-safety-policy.json");
}

function resolvePolicyPath(agentDir = resolveDefaultAgentDir()) {
  return resolve(getToolSafetyPolicyPath(agentDir));
}

export function invalidateToolSafetyPolicyCache(agentDir) {
  if (agentDir !== undefined) {
    policyCache.delete(resolvePolicyPath(agentDir));
    return;
  }
  policyCache.clear();
}

export const clearToolSafetyPolicyCacheForTests = invalidateToolSafetyPolicyCache;

function writePrivateFileAtomicSync(path, contents) {
  const dir = dirname(path);
  const tempPath = join(dir, `.${path.split(/[/\\]/).pop()}-${randomUUID()}.tmp`);
  let operationFailed = false;

  try {
    writeFileSync(tempPath, contents, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    renameSync(tempPath, path);
  } catch (error) {
    operationFailed = true;
    throw error;
  } finally {
    try {
      unlinkSync(tempPath);
    } catch (error) {
      if (error?.code !== "ENOENT" && !operationFailed) {
        throw error;
      }
    }
  }
}

function failClosedFromCache(cached) {
  if (cached?.lastValidMode && cached.lastValidMode !== "auto") {
    return {
      mode: cached.lastValidMode,
      updatedAt: cached.lastValidUpdatedAt ?? null,
    };
  }
  return {
    mode: "read_only",
    updatedAt: null,
  };
}

export function readToolSafetyPolicySync(agentDir = resolveDefaultAgentDir()) {
  const resolvedPath = resolvePolicyPath(agentDir);
  const cached = policyCache.get(resolvedPath);

  let stat;
  try {
    stat = statSync(resolvedPath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      policyCache.set(resolvedPath, {
        mode: DEFAULT_TOOL_SAFETY_MODE,
        updatedAt: null,
        corrupted: false,
        mtimeMs: null,
        ctimeMs: null,
        size: null,
        ino: null,
        raw: null,
        lastValidMode: null,
        lastValidUpdatedAt: null,
      });
      return {
        mode: DEFAULT_TOOL_SAFETY_MODE,
        updatedAt: null,
        corrupted: false,
      };
    }
    const fallback = failClosedFromCache(cached);
    return {
      mode: fallback.mode,
      updatedAt: fallback.updatedAt,
      corrupted: true,
    };
  }

  if (
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.ctimeMs === stat.ctimeMs &&
    cached.size === stat.size &&
    cached.ino === stat.ino
  ) {
    return {
      mode: cached.mode,
      updatedAt: cached.updatedAt,
      corrupted: Boolean(cached.corrupted),
    };
  }

  let raw;
  try {
    raw = readFileSync(resolvedPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      policyCache.set(resolvedPath, {
        mode: DEFAULT_TOOL_SAFETY_MODE,
        updatedAt: null,
        corrupted: false,
        mtimeMs: null,
        ctimeMs: null,
        size: null,
        ino: null,
        raw: null,
        lastValidMode: null,
        lastValidUpdatedAt: null,
      });
      return {
        mode: DEFAULT_TOOL_SAFETY_MODE,
        updatedAt: null,
        corrupted: false,
      };
    }
    const fallback = failClosedFromCache(cached);
    return {
      mode: fallback.mode,
      updatedAt: fallback.updatedAt,
      corrupted: true,
    };
  }

  if (cached && cached.raw === raw) {
    cached.mtimeMs = stat.mtimeMs;
    cached.ctimeMs = stat.ctimeMs;
    cached.size = stat.size;
    cached.ino = stat.ino;
    return {
      mode: cached.mode,
      updatedAt: cached.updatedAt,
      corrupted: Boolean(cached.corrupted),
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const fallback = failClosedFromCache(cached);
    policyCache.set(resolvedPath, {
      mode: fallback.mode,
      updatedAt: fallback.updatedAt,
      corrupted: true,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      size: stat.size,
      ino: stat.ino,
      raw,
      lastValidMode: cached?.lastValidMode ?? null,
      lastValidUpdatedAt: cached?.lastValidUpdatedAt ?? null,
    });
    return {
      mode: fallback.mode,
      updatedAt: fallback.updatedAt,
      corrupted: true,
    };
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !isToolSafetyMode(parsed.mode)
  ) {
    const fallback = failClosedFromCache(cached);
    policyCache.set(resolvedPath, {
      mode: fallback.mode,
      updatedAt: fallback.updatedAt,
      corrupted: true,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      size: stat.size,
      ino: stat.ino,
      raw,
      lastValidMode: cached?.lastValidMode ?? null,
      lastValidUpdatedAt: cached?.lastValidUpdatedAt ?? null,
    });
    return {
      mode: fallback.mode,
      updatedAt: fallback.updatedAt,
      corrupted: true,
    };
  }

  const mode = parsed.mode;
  const updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : null;
  policyCache.set(resolvedPath, {
    mode,
    updatedAt,
    corrupted: false,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    size: stat.size,
    ino: stat.ino,
    raw,
    lastValidMode: mode,
    lastValidUpdatedAt: updatedAt,
  });
  return {
    mode,
    updatedAt,
    corrupted: false,
  };
}

export function getToolSafetyModeSync(agentDir = resolveDefaultAgentDir()) {
  return readToolSafetyPolicySync(agentDir).mode;
}

export function setToolSafetyModeSync(mode, agentDir = resolveDefaultAgentDir()) {
  if (!isToolSafetyMode(mode)) {
    throw new Error("无效的安全策略模式");
  }
  const resolvedPath = resolvePolicyPath(agentDir);
  const updatedAt = new Date().toISOString();
  const payload = `${JSON.stringify({ mode, updatedAt }, null, 2)}\n`;
  mkdirSync(dirname(resolvedPath), { recursive: true });
  writePrivateFileAtomicSync(resolvedPath, payload);
  let stat = null;
  try {
    stat = statSync(resolvedPath);
  } catch {
    stat = null;
  }
  policyCache.set(resolvedPath, {
    mode,
    updatedAt,
    corrupted: false,
    mtimeMs: stat ? stat.mtimeMs : null,
    ctimeMs: stat ? stat.ctimeMs : null,
    size: stat ? stat.size : null,
    ino: stat ? stat.ino : null,
    raw: payload,
    lastValidMode: mode,
    lastValidUpdatedAt: updatedAt,
  });
  return { mode, updatedAt };
}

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

const POWERSHELL_WRITE_CMDLETS = new Set([
  "set-content",
  "out-file",
  "add-content",
  "new-item",
  "remove-item",
  "move-item",
  "copy-item",
  "clear-content",
  "rename-item",
  "set-item",
  "set-itemproperty",
  "new-itemproperty",
  "remove-itemproperty",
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
const SAFE_REDIRECT_TOKEN_RE = /^(?:[12])?>(?:\/dev\/null|&1|&2)$/;

function tokenizeShellSegmentWithMeta(segment) {
  const tokens = [];
  let current = "";
  let quoted = false;
  let hasToken = false;
  let quote = null;
  let escaping = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (escaping) {
      current += ch;
      hasToken = true;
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
      hasToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      quoted = true;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push({ value: current, quoted });
        current = "";
        quoted = false;
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (quote !== null || escaping) {
    return null;
  }
  if (hasToken) {
    tokens.push({ value: current, quoted });
  }
  return tokens;
}

function splitShellPipelines(command) {
  const segments = [];
  let current = "";
  let quote = null;
  let escaping = false;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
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
    if (
      ch === "`" ||
      (ch === "$" && next === "(") ||
      (ch === "<" && next === "(") ||
      (ch === ">" && next === "(")
    ) {
      return null;
    }
    if (ch === "<" && next === ">") {
      return null;
    }
    if (ch === ">") {
      // Only allow exact >/dev/null, >&1, >&2 (optionally prefixed with 1 or 2 as an isolated fd).
      if (i > 0 && /\d/.test(command[i - 1])) {
        const prefixCheck = /(?:^|[\s;|&])([12])$/.exec(current);
        if (!prefixCheck) {
          return null;
        }
      }
      const rest = command.slice(i);
      const match = /^>(?:\/dev\/null|&1|&2)(?=\s|$|[;|&])/.exec(rest);
      if (match) {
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

function isReadOnlySortCommand(args) {
  let afterDoubleDash = false;
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (afterDoubleDash) {
      i += 1;
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      i += 1;
      continue;
    }
    if (
      arg === "--output" ||
      arg.startsWith("--output=") ||
      arg === "--compress-program" ||
      arg.startsWith("--compress-program=")
    ) {
      return false;
    }
    if (arg.startsWith("-") && !arg.startsWith("--") && arg.length > 1) {
      const flags = arg.slice(1);
      for (let j = 0; j < flags.length; j += 1) {
        const flag = flags[j];
        if (flag === "o") {
          return false;
        }
        // Options taking an attached or next-token argument; their value is not a flag cluster.
        if (flag === "S" || flag === "T" || flag === "k" || flag === "t") {
          if (j === flags.length - 1) {
            i += 1;
          }
          break;
        }
      }
    }
    i += 1;
  }
  return true;
}

function isReadOnlyUniqCommand(args) {
  let afterDoubleDash = false;
  let positionalCount = 0;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (afterDoubleDash) {
      positionalCount += 1;
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (arg === "-") {
      positionalCount += 1;
      continue;
    }
    if (
      arg === "-f" ||
      arg === "-s" ||
      arg === "-w" ||
      arg === "--skip-fields" ||
      arg === "--skip-chars" ||
      arg === "--check-chars"
    ) {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    positionalCount += 1;
  }
  return positionalCount < 2;
}

function hasSedWriteAction(script) {
  let i = 0;
  const len = script.length;

  const skipDelimited = (delim) => {
    while (i < len) {
      const c = script[i];
      i += 1;
      if (c === "\\") {
        if (i < len) i += 1;
        continue;
      }
      if (c === delim) {
        return true;
      }
    }
    return false;
  };

  while (i < len) {
    while (i < len && (script[i] === " " || script[i] === "\t" || script[i] === ";" || script[i] === "\n" || script[i] === "\r" || script[i] === "{" || script[i] === "}")) {
      i += 1;
    }
    if (i >= len) break;

    // Comment line
    if (script[i] === "#") {
      while (i < len && script[i] !== "\n") i += 1;
      continue;
    }

    // Optional addresses (numbers, $, /re/, \crec, comma/plus/tilde, !)
    while (i < len) {
      while (i < len && (script[i] === " " || script[i] === "\t" || script[i] === "," || script[i] === "!")) {
        i += 1;
      }
      if (i >= len) break;
      const ch = script[i];
      if (ch === "$" || (ch >= "0" && ch <= "9") || ch === "~" || ch === "+") {
        i += 1;
        while (i < len && script[i] >= "0" && script[i] <= "9") i += 1;
        continue;
      }
      if (ch === "/") {
        i += 1;
        skipDelimited("/");
        continue;
      }
      if (ch === "\\" && i + 1 < len) {
        const delim = script[i + 1];
        i += 2;
        skipDelimited(delim);
        continue;
      }
      break;
    }

    while (i < len && (script[i] === " " || script[i] === "\t" || script[i] === "!")) {
      i += 1;
    }
    if (i >= len) break;

    const cmd = script[i];
    if (cmd === ";" || cmd === "\n" || cmd === "\r" || cmd === "}" || cmd === "{") {
      i += 1;
      continue;
    }
    i += 1;

    if (cmd === "w" || cmd === "W" || cmd === "e") {
      return true;
    }

    if (cmd === "s" || cmd === "y") {
      if (i >= len) break;
      const delim = script[i];
      i += 1;
      skipDelimited(delim);
      skipDelimited(delim);
      if (cmd === "s") {
        while (i < len && script[i] !== ";" && script[i] !== "\n" && script[i] !== "\r" && script[i] !== "}" && script[i] !== " " && script[i] !== "\t") {
          const flag = script[i];
          if (flag === "w" || flag === "W" || flag === "e") {
            return true;
          }
          i += 1;
        }
      }
      continue;
    }

    // Other commands (p, d, g, G, h, H, n, N, q, Q, a, i, c, r, R, b, t, T, :, =, l)
    while (i < len && script[i] !== ";" && script[i] !== "\n" && script[i] !== "\r" && script[i] !== "}") {
      if (script[i] === "\\" && i + 1 < len) {
        i += 2;
        continue;
      }
      i += 1;
    }
  }

  return false;
}

function isReadOnlySedCommand(args) {
  const scripts = [];
  let hasExplicitScript = false;
  let afterDoubleDash = false;
  let expectScriptNext = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (expectScriptNext) {
      scripts.push(arg);
      hasExplicitScript = true;
      expectScriptNext = false;
      continue;
    }
    if (afterDoubleDash) {
      if (!hasExplicitScript) {
        scripts.push(arg);
        hasExplicitScript = true;
      }
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (arg === "--in-place" || arg.startsWith("--in-place=")) {
      return false;
    }
    if (arg === "-f" || arg === "--file" || arg.startsWith("--file=")) {
      return false;
    }
    if (arg === "-e" || arg === "--expression") {
      expectScriptNext = true;
      continue;
    }
    if (arg.startsWith("--expression=")) {
      scripts.push(arg.slice("--expression=".length));
      hasExplicitScript = true;
      continue;
    }
    if (arg.startsWith("-") && !arg.startsWith("--") && arg.length > 1) {
      const flags = arg.slice(1);
      if (flags.includes("i") || flags.includes("f")) {
        return false;
      }
      const eIndex = flags.indexOf("e");
      if (eIndex !== -1) {
        if (eIndex === flags.length - 1) {
          expectScriptNext = true;
        } else {
          scripts.push(flags.slice(eIndex + 1));
          hasExplicitScript = true;
        }
      }
      continue;
    }
    if (!hasExplicitScript) {
      scripts.push(arg);
      hasExplicitScript = true;
    }
  }

  if (expectScriptNext) {
    return false;
  }
  return !scripts.some((script) => hasSedWriteAction(script));
}

function isReadOnlyGitCommand(args) {
  // Reject dangerous git flags before "--" regardless of placement.
  for (const arg of args) {
    if (arg === "--") break;
    if (
      arg === "--output" ||
      arg.startsWith("--output=") ||
      arg === "--ext-diff" ||
      arg === "--textconv" ||
      arg === "-c" ||
      arg.startsWith("-c") ||
      arg === "--config-env" ||
      arg.startsWith("--config-env=") ||
      arg === "--exec-path" ||
      arg.startsWith("--exec-path=") ||
      arg === "--exec" ||
      arg.startsWith("--exec=")
    ) {
      return false;
    }
  }

  let idx = 0;
  while (idx < args.length) {
    const token = args[idx];
    if (token === "-C" || token === "--git-dir" || token === "--work-tree" || token === "--namespace") {
      idx += 2;
      continue;
    }
    if (
      token.startsWith("--git-dir=") ||
      token.startsWith("--work-tree=") ||
      token.startsWith("--namespace=") ||
      token.startsWith("-C") ||
      token === "--no-pager" ||
      token === "-p" ||
      token === "--paginate" ||
      token === "--bare"
    ) {
      idx += 1;
      continue;
    }
    if (token.startsWith("-")) {
      return false;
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
    return (
      !rest.some(
        (arg) =>
          /^-[a-zA-Z]*[dDmMcCf]/.test(arg) ||
          arg === "--delete" ||
          arg === "--move" ||
          arg === "--copy" ||
          arg === "--force" ||
          arg === "--set-upstream-to" ||
          arg === "--unset-upstream" ||
          arg === "--edit-description" ||
          arg === "--create-reflog",
      ) && rest.every((arg) => arg.startsWith("-"))
    );
  }
  if (subcommand === "tag") {
    if (
      rest.some(
        (arg) =>
          /^-[a-zA-Z]*[dDasfmFeu]/.test(arg) ||
          arg === "--delete" ||
          arg === "--annotate" ||
          arg === "--sign" ||
          arg === "--force" ||
          arg === "--message" ||
          arg === "--file" ||
          arg === "--edit" ||
          arg === "--local-user" ||
          arg === "--create-reflog",
      )
    ) {
      return false;
    }
    return (
      rest.length === 0 ||
      rest.some((arg) => arg === "-l" || arg === "--list" || arg === "-v" || arg === "--verify")
    );
  }
  if (subcommand === "remote") {
    return (
      rest.length === 0 ||
      rest[0] === "-v" ||
      rest[0] === "--verbose" ||
      (rest[0] === "show" && rest.length <= 2)
    );
  }
  if (subcommand === "config") {
    const writeFlags = new Set([
      "--add",
      "--replace-all",
      "--unset",
      "--unset-all",
      "--rename-section",
      "--remove-section",
      "--edit",
      "-e",
      "--fixed-value",
      "--comment",
      "--append",
    ]);
    let hasList = false;
    let hasGet = false;
    let positional = 0;
    let skipNext = false;
    for (const arg of rest) {
      if (skipNext) {
        skipNext = false;
        continue;
      }
      if (writeFlags.has(arg) || arg.startsWith("--comment=")) {
        return false;
      }
      if (arg === "--list" || arg === "-l") {
        hasList = true;
        continue;
      }
      if (arg === "--get" || arg === "--get-all" || arg === "--get-regexp") {
        hasGet = true;
        continue;
      }
      if (arg === "--default" || arg === "--type" || arg === "-f" || arg === "--file" || arg === "--blob") {
        skipNext = true;
        continue;
      }
      if (arg.startsWith("-")) {
        continue;
      }
      positional += 1;
    }
    if (hasList) return positional === 0 && !skipNext;
    if (hasGet) return positional <= 1 && !skipNext;
    return false;
  }
  if (subcommand === "reflog") {
    if (rest.some((arg) => arg === "expire" || arg === "delete" || arg === "drop")) {
      return false;
    }
    return rest.length === 0 || rest[0] === "show" || rest[0] === "exists" || rest[0].startsWith("-");
  }
  return false;
}

function isReadOnlySingleSegment(segment) {
  const tokensWithMeta = tokenizeShellSegmentWithMeta(segment);
  if (!tokensWithMeta || tokensWithMeta.length === 0) return false;

  const tokens = tokensWithMeta
    .filter((token) => token.quoted || !SAFE_REDIRECT_TOKEN_RE.test(token.value))
    .map((token) => token.value);
  if (tokens.length === 0) return false;

  const DANGEROUS_ENV_VAR_RE = /^(?:LD_|DYLD_|GIT_|LESS|PAGER|VISUAL|EDITOR|BROWSER|SHELL|BASH_ENV|ENV|ZDOTDIR|PATH|NODE_OPTIONS|PYTHON|RUBY|PERL|IFS|CDPATH)/i;
  let cmdIndex = 0;
  while (cmdIndex < tokens.length && ENV_ASSIGNMENT_RE.test(tokens[cmdIndex])) {
    const eqIdx = tokens[cmdIndex].indexOf("=");
    const varName = eqIdx > 0 ? tokens[cmdIndex].slice(0, eqIdx) : tokens[cmdIndex];
    if (DANGEROUS_ENV_VAR_RE.test(varName)) return false;
    cmdIndex += 1;
  }
  if (cmdIndex >= tokens.length) return false;

  const rawCmd = tokens[cmdIndex];
  if (rawCmd.includes("/") || rawCmd.includes("\\")) {
    const trustedPrefixes = ["/bin/", "/usr/bin/", "/usr/local/bin/"];
    if (!trustedPrefixes.some((p) => rawCmd.startsWith(p)) || rawCmd.includes("..")) {
      return false;
    }
  }
  const cmdName = rawCmd.includes("/") ? rawCmd.slice(rawCmd.lastIndexOf("/") + 1) : rawCmd;
  const args = tokens.slice(cmdIndex + 1);

  if (POWERSHELL_WRITE_CMDLETS.has(cmdName.toLowerCase())) {
    return false;
  }
  if (cmdName === "env") {
    // Only allow bare `env` / `env -0` / `env --null` inspection; block `env <command>` execution.
    return args.every((arg) => arg === "-0" || arg === "--null");
  }
  if (cmdName === "rg") {
    if (args.some((arg) => arg === "--pre" || arg.startsWith("--pre=") || arg === "--pre-glob" || arg.startsWith("--pre-glob="))) {
      return false;
    }
  }
  if (cmdName === "less" || cmdName === "more") {
    if (args.some((arg) => arg === "-o" || arg === "-O" || arg.startsWith("-o") || arg.startsWith("-O") || arg.startsWith("--log-file") || arg === "-p" && false)) {
      return false;
    }
  }
  if (cmdName === "git") {
    if (args.some((arg) => arg === "--open-files-in-pager" || arg.startsWith("--open-files-in-pager="))) {
      return false;
    }
    return isReadOnlyGitCommand(args);
  }
  if (cmdName === "find") {
    return !args.some(
      (arg) =>
        FIND_MUTATING_FLAGS.has(arg) ||
        arg.startsWith("-exec") ||
        arg.startsWith("-ok") ||
        arg.startsWith("-fprint"),
    );
  }
  if (cmdName === "sed") {
    return isReadOnlySedCommand(args);
  }
  if (cmdName === "sort") {
    return isReadOnlySortCommand(args);
  }
  if (cmdName === "uniq") {
    return isReadOnlyUniqCommand(args);
  }
  return READ_ONLY_COMMANDS.has(cmdName);
}

export function isReadOnlyShellCommand(command) {
  if (typeof command !== "string") return false;
  const trimmed = command.trim();
  if (!trimmed) return false;
  const segments = splitShellPipelines(trimmed);
  if (!segments) return false;
  return segments.every((segment) => isReadOnlySingleSegment(segment));
}

const DESTRUCTIVE_RULES = [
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

function classifyDestructiveCommand(command) {
  for (const rule of DESTRUCTIVE_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(command))) {
      return rule;
    }
  }
  return null;
}

function isTrustedReadOnlyTool(toolName, trustedReadOnlyTools) {
  if (!trustedReadOnlyTools) return false;
  if (typeof trustedReadOnlyTools.has === "function") {
    return trustedReadOnlyTools.has(toolName);
  }
  if (typeof trustedReadOnlyTools[Symbol.iterator] === "function") {
    for (const item of trustedReadOnlyTools) {
      if (item === toolName) return true;
    }
  }
  return false;
}

export function evaluateToolCallSafety(
  mode,
  toolName,
  input,
  sessionAllowlist,
  options,
) {
  let effectiveMode;
  if (options?.modeOverride !== undefined) {
    if (!isToolSafetyMode(options.modeOverride)) {
      effectiveMode = "read_only";
    } else if (mode === "read_only") {
      effectiveMode = "read_only";
    } else {
      effectiveMode = options.modeOverride;
    }
  } else {
    effectiveMode = isToolSafetyMode(mode) ? mode : "read_only";
  }

  if (effectiveMode === "auto") {
    return { decision: "allow" };
  }

  const normalizedTool = String(toolName || "").trim();

  if (effectiveMode === "read_only") {
    if (!normalizedTool) {
      return { decision: "block", reason: READ_ONLY_BLOCK_REASON };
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
    if (READ_ONLY_TOOLS.has(normalizedTool)) {
      return { decision: "allow" };
    }
    if (isTrustedReadOnlyTool(normalizedTool, options?.trustedReadOnlyTools)) {
      return { decision: "allow" };
    }
    return { decision: "block", reason: READ_ONLY_BLOCK_REASON };
  }

  if (effectiveMode === "confirm_destructive") {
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

  return { decision: "block", reason: READ_ONLY_BLOCK_REASON };
}
