/**
 * Durable Sidecar Parity Bridge (`lib/durable-parity-bridge.mjs`).
 *
 * Aligns the out-of-process `@earendil-works/pi-durable` Sidecar Worker with
 * AWP / Pi coding-agent runtime capabilities:
 * 1. Rule & prompt context loading (`AGENTS.md` / `CLAUDE.md`, `APPEND_SYSTEM.md`,
 *    cwd -> git root project rules with realpath deduplication and byte budget).
 * 2. Skills discovery & XML prompt formatting via `@earendil-works/pi-coding-agent`.
 * 3. Prompt extension (`awp-parity`: `awp_context` + `awp_skills`) with
 *    deduplication when `input.agent.instructions` already includes the content.
 * 4. MCP bridge (`awp-mcp`) supporting HTTP/SSE and Stdio (`@earendil-works/pi-mcp`)
 *    servers, `PI_WEB_DISABLE_MCP` kill-switch, fail-closed `replay: "unsafe"`,
 *    reserved tool protection, trusted project config boundary, and strict
 *    credential/URL sanitization for `/capabilities`.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";

import {
  formatSkillsForPrompt,
  getAgentDir,
  loadSkills,
} from "@earendil-works/pi-coding-agent";
import {
  defineExtension,
  defineTool,
  section,
} from "@earendil-works/pi-durable";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import {
  McpClient,
  normalizeMcpInputSchema,
  StdioTransport,
  toMcpModelContent,
} from "@earendil-works/pi-mcp";

export const DEFAULT_MAX_CONTEXT_BYTES = 256 * 1024;
export const DEFAULT_PROMPT_CONTEXT_CACHE_TTL_MS = 5000;
export const MAX_PROMPT_CONTEXT_CACHE_ENTRIES = 32;
export const DEFAULT_MCP_DEFER_THRESHOLD = 12;
export const RESERVED_BUILTIN_TOOL_NAMES = new Set(["read", "write", "edit", "bash", "tool_search"]);

const CONTEXT_RULE_CANDIDATES = [
  "AGENTS.override.md",
  "AGENTS.md",
  "CLAUDE.md",
];

/**
 * Resolves the Pi agent directory (`PI_CODING_AGENT_DIR` -> `PI_AGENT_DIR` -> `getAgentDir()`).
 */
export function resolveDurableAgentDir(env = process.env) {
  const explicit = env?.PI_CODING_AGENT_DIR?.trim() || env?.PI_AGENT_DIR?.trim();
  if (explicit) return resolve(explicit);
  try {
    return resolve(getAgentDir());
  } catch {
    return resolve(join(homedir(), ".pi", "agent"));
  }
}

/**
 * Returns `true` when `PI_WEB_DISABLE_MCP` is set to a non-empty value other than `"0"` or `"false"`.
 */
export function isMcpDisabled(env = process.env) {
  const raw = env?.PI_WEB_DISABLE_MCP;
  if (typeof raw !== "string") return false;
  const normalized = raw.trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false";
}

/**
 * Resolves the MCP deferred-tool threshold from `PI_WEB_DURABLE_MCP_DEFER_THRESHOLD`.
 * - Integer `>= 0`: defer when total registered MCP tools exceed this count (`0` defers all MCP tools).
 * - `"-1"`, `"off"`, `"false"`, `"disable"`, `"disabled"`: disables threshold-based deferral (`null`).
 * - Unset / invalid: defaults to `DEFAULT_MCP_DEFER_THRESHOLD` (`12`).
 */
export function resolveMcpDeferThreshold(env = process.env) {
  const raw = env?.PI_WEB_DURABLE_MCP_DEFER_THRESHOLD;
  if (raw === undefined || raw === null) return DEFAULT_MCP_DEFER_THRESHOLD;
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) return DEFAULT_MCP_DEFER_THRESHOLD;
  if (
    normalized === "-1"
    || normalized === "off"
    || normalized === "false"
    || normalized === "disable"
    || normalized === "disabled"
  ) {
    return null;
  }
  if (/^\d+$/.test(normalized)) {
    const parsed = Number.parseInt(normalized, 10);
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  if (/^-\d+$/.test(normalized)) {
    return null;
  }
  return DEFAULT_MCP_DEFER_THRESHOLD;
}

/**
 * Creates the `tool-search` Durable extension exposing `tool_search` so the model
 * can discover and load deferred MCP/extension tools on demand.
 */
export function createDurableToolSearchExtension() {
  return createToolSearchExtension();
}

function safeRealpath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

function isRegularFile(targetPath) {
  try {
    return existsSync(targetPath) && statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

function findGitRoot(startDir) {
  let current = resolve(startDir);
  while (true) {
    if (existsSync(join(current, ".git"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function findRuleFileInDir(dir) {
  for (const candidate of CONTEXT_RULE_CANDIDATES) {
    const filePath = join(dir, candidate);
    if (isRegularFile(filePath)) {
      return filePath;
    }
  }
  return null;
}

function collectDirectoryChainForCwd(cwd) {
  const resolvedCwd = resolve(cwd);
  const gitRoot = findGitRoot(resolvedCwd);
  if (!gitRoot) {
    return [resolvedCwd];
  }
  const chain = [];
  let current = resolvedCwd;
  while (true) {
    chain.unshift(current);
    if (current === gitRoot) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return chain;
}

function truncateUtf8ToBytes(text, maxBytes) {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  const marker = "\n[...truncated]";
  const markerBytes = Buffer.byteLength(marker, "utf8");
  if (maxBytes <= markerBytes) {
    return buf.subarray(0, maxBytes).toString("utf8");
  }
  const sliceLen = maxBytes - markerBytes;
  let truncated = buf.subarray(0, sliceLen).toString("utf8");
  // Drop a possible trailing replacement char caused by splitting a multi-byte character.
  if (truncated.endsWith("\uFFFD")) {
    truncated = truncated.slice(0, -1);
  }
  return `${truncated}${marker}`;
}

const durablePromptContextCache = new Map();
const durablePromptContextCacheStats = {
  hits: 0,
  misses: 0,
  invalidations: 0,
  bypasses: 0,
};

/**
 * Resolves the TTL (ms) for `loadDurablePromptContext` LRU cache from
 * `PI_WEB_DURABLE_CONTEXT_CACHE_TTL_MS`. `"0"` / `"false"` / `"off"` disables caching.
 */
export function resolvePromptContextCacheTtlMs(env = process.env) {
  const raw = env?.PI_WEB_DURABLE_CONTEXT_CACHE_TTL_MS;
  if (raw === undefined || raw === null) return DEFAULT_PROMPT_CONTEXT_CACHE_TTL_MS;
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) return DEFAULT_PROMPT_CONTEXT_CACHE_TTL_MS;
  if (
    normalized === "0"
    || normalized === "off"
    || normalized === "false"
    || normalized === "disable"
    || normalized === "disabled"
    || /^-\d+$/.test(normalized)
  ) {
    return 0;
  }
  if (/^\d+$/.test(normalized)) {
    const parsed = Number.parseInt(normalized, 10);
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return DEFAULT_PROMPT_CONTEXT_CACHE_TTL_MS;
}

/**
 * Clears all cached `loadDurablePromptContext` entries.
 */
export function invalidateDurablePromptContextCache() {
  durablePromptContextCache.clear();
  durablePromptContextCacheStats.invalidations += 1;
}

/**
 * Returns cache hit/miss/invalidation metrics for observability and tests.
 */
export function getDurablePromptContextCacheStats() {
  return {
    size: durablePromptContextCache.size,
    maxEntries: MAX_PROMPT_CONTEXT_CACHE_ENTRIES,
    hits: durablePromptContextCacheStats.hits,
    misses: durablePromptContextCacheStats.misses,
    invalidations: durablePromptContextCacheStats.invalidations,
    bypasses: durablePromptContextCacheStats.bypasses,
  };
}

function statPathSignature(targetPath) {
  try {
    const st = statSync(targetPath);
    return `${st.isDirectory() ? "d" : "f"}:${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

function matchesPromptContextStatTargets(statTargets) {
  for (const target of statTargets) {
    if (statPathSignature(target.path) !== target.sig) {
      return false;
    }
  }
  return true;
}

function buildPromptContextStatTargets({ agentDir, cwd, projectDirs, contextFiles, skills }) {
  const targetPaths = new Set();
  for (const candidate of CONTEXT_RULE_CANDIDATES) {
    targetPaths.add(join(agentDir, candidate));
  }
  targetPaths.add(join(agentDir, "APPEND_SYSTEM.md"));
  for (const dir of projectDirs) {
    for (const candidate of CONTEXT_RULE_CANDIDATES) {
      targetPaths.add(join(dir, candidate));
    }
  }
  for (const file of contextFiles) {
    if (file?.realPath) targetPaths.add(file.realPath);
  }
  targetPaths.add(join(agentDir, "skills"));
  if (cwd) {
    targetPaths.add(join(cwd, ".pi", "skills"));
  }
  for (const skill of skills) {
    if (typeof skill?.filePath === "string" && skill.filePath) {
      targetPaths.add(skill.filePath);
    }
  }
  const targets = [];
  for (const p of targetPaths) {
    targets.push({ path: p, sig: statPathSignature(p) });
  }
  return targets;
}

/**
 * Loads global and project context rules (`AGENTS.md`/`CLAUDE.md`, `APPEND_SYSTEM.md`)
 * plus skills via `@earendil-works/pi-coding-agent`.
 */
export function loadDurablePromptContext(options = {}) {
  const effectiveEnv = options.env ?? process.env;
  const agentDir = options.agentDir
    ? resolve(options.agentDir)
    : resolveDurableAgentDir(effectiveEnv);
  const cwd = typeof options.cwd === "string" && options.cwd.trim()
    ? resolve(options.cwd.trim())
    : undefined;
  const maxTotalBytes =
    typeof options.maxTotalBytes === "number"
    && Number.isFinite(options.maxTotalBytes)
    && options.maxTotalBytes > 0
      ? Math.floor(options.maxTotalBytes)
      : DEFAULT_MAX_CONTEXT_BYTES;

  const ttlMs = resolvePromptContextCacheTtlMs(effectiveEnv);
  const cacheKey = `${agentDir}::${cwd ?? ""}::${maxTotalBytes}`;
  if (ttlMs > 0) {
    const cached = durablePromptContextCache.get(cacheKey);
    if (
      cached
      && (Date.now() - cached.cachedAt) < ttlMs
      && matchesPromptContextStatTargets(cached.statTargets)
    ) {
      durablePromptContextCache.delete(cacheKey);
      durablePromptContextCache.set(cacheKey, cached);
      durablePromptContextCacheStats.hits += 1;
      return cached.result;
    }
    durablePromptContextCacheStats.misses += 1;
  } else {
    durablePromptContextCacheStats.bypasses += 1;
  }

  const seenRealPaths = new Set();
  const candidates = [];

  // 1. Global agent rule file (<agentDir>/AGENTS.md or CLAUDE.md)
  const globalRuleFile = findRuleFileInDir(agentDir);
  if (globalRuleFile) {
    candidates.push({ scope: "agent", filePath: globalRuleFile });
  }

  // 2. Project rule files from git root (or cwd) down to cwd
  const projectDirs = cwd ? collectDirectoryChainForCwd(cwd) : [];
  if (cwd) {
    for (const dir of projectDirs) {
      const ruleFile = findRuleFileInDir(dir);
      if (ruleFile) {
        candidates.push({ scope: "project", filePath: ruleFile });
      }
    }
  }

  // 3. Global APPEND_SYSTEM.md (<agentDir>/APPEND_SYSTEM.md)
  const appendSystemPath = join(agentDir, "APPEND_SYSTEM.md");
  if (isRegularFile(appendSystemPath)) {
    candidates.push({ scope: "append_system", filePath: appendSystemPath });
  }

  const contextFiles = [];
  let usedBytes = 0;
  let anyTruncated = false;

  for (const item of candidates) {
    const realPath = safeRealpath(item.filePath);
    if (seenRealPaths.has(realPath)) continue;
    seenRealPaths.add(realPath);

    let rawContent = "";
    try {
      rawContent = readFileSync(realPath, "utf8");
    } catch {
      continue;
    }

    const originalBytes = Buffer.byteLength(rawContent, "utf8");
    const remaining = Math.max(0, maxTotalBytes - usedBytes);
    if (remaining === 0) {
      anyTruncated = true;
      continue;
    }

    let content = rawContent;
    let truncated = false;
    let bytes = originalBytes;
    if (originalBytes > remaining) {
      content = truncateUtf8ToBytes(rawContent, remaining);
      bytes = Buffer.byteLength(content, "utf8");
      truncated = true;
      anyTruncated = true;
    }

    usedBytes += bytes;
    contextFiles.push({
      scope: item.scope,
      name: basename(item.filePath),
      bytes,
      originalBytes,
      truncated,
      realPath,
      content,
    });
  }

  const ruleTextParts = contextFiles
    .filter((f) => f.scope !== "append_system" && f.content.trim())
    .map((f) => f.content);
  const appendTextParts = contextFiles
    .filter((f) => f.scope === "append_system" && f.content.trim())
    .map((f) => f.content);

  const contextText = ruleTextParts.join("\n\n");
  const appendSystemText = appendTextParts.join("\n\n");
  const combinedContextText = [contextText, appendSystemText].filter(Boolean).join("\n\n");

  let skills = [];
  let skillDiagnostics = [];
  let skillsPrompt = "";
  try {
    const skillResult = loadSkills({
      cwd: cwd || agentDir,
      agentDir,
      skillPaths: [],
      includeDefaults: true,
    });
    skills = Array.isArray(skillResult?.skills) ? skillResult.skills : [];
    skillDiagnostics = Array.isArray(skillResult?.diagnostics) ? skillResult.diagnostics : [];
    skillsPrompt = skills.length > 0 ? formatSkillsForPrompt(skills, "read") : "";
  } catch {
    skills = [];
    skillDiagnostics = [];
    skillsPrompt = "";
  }

  const result = {
    agentDir,
    cwd: cwd ?? null,
    maxTotalBytes,
    totalBytes: usedBytes,
    truncated: anyTruncated,
    contextFiles,
    contextText,
    appendSystemText,
    combinedContextText,
    skills,
    skillDiagnostics,
    skillsPrompt,
  };

  if (ttlMs > 0) {
    const statTargets = buildPromptContextStatTargets({
      agentDir,
      cwd,
      projectDirs,
      contextFiles,
      skills,
    });
    if (durablePromptContextCache.has(cacheKey)) {
      durablePromptContextCache.delete(cacheKey);
    } else if (durablePromptContextCache.size >= MAX_PROMPT_CONTEXT_CACHE_ENTRIES) {
      const oldestKey = durablePromptContextCache.keys().next().value;
      if (oldestKey !== undefined) {
        durablePromptContextCache.delete(oldestKey);
      }
    }
    durablePromptContextCache.set(cacheKey, {
      cachedAt: Date.now(),
      statTargets,
      result,
    });
  }

  return result;
}

function instructionsAlreadyContainRule(instructions, content) {
  const trimmed = typeof content === "string" ? content.trim() : "";
  if (!trimmed) return true;
  if (!instructions) return false;
  if (instructions.includes(trimmed)) return true;

  // When a context file was slightly truncated or normalized, verify both head & mid anchors.
  if (trimmed.length > 160) {
    const head = trimmed.slice(0, 160);
    const midStart = Math.max(0, Math.floor(trimmed.length / 2) - 60);
    const mid = trimmed.slice(midStart, midStart + 120);
    if (instructions.includes(head) && instructions.includes(mid)) {
      return true;
    }
  }
  return false;
}

/**
 * Builds the `awp-parity` durable extension injecting `awp_context` and `awp_skills`
 * sections when not already present in `input.agent.instructions`.
 */
export function createAwpParityExtension(options = {}) {
  const agentDir = options.agentDir
    ? resolve(options.agentDir)
    : resolveDurableAgentDir(options.env ?? process.env);
  const maxTotalBytes = options.maxTotalBytes;

  return defineExtension({
    name: "awp-parity",
    sections: [
      section("awp_context", (input) => {
        const cwd =
          typeof input?.agent?.cwd === "string" && input.agent.cwd.trim()
            ? input.agent.cwd.trim()
            : undefined;
        const loaded = loadDurablePromptContext({
          agentDir,
          cwd,
          ...(maxTotalBytes !== undefined ? { maxTotalBytes } : {}),
          ...(options.env ? { env: options.env } : {}),
        });
        if (loaded.contextFiles.length === 0) return undefined;

        const instructions =
          typeof input?.agent?.instructions === "string" ? input.agent.instructions : "";
        const missing = loaded.contextFiles.filter(
          (file) => file.content.trim() && !instructionsAlreadyContainRule(instructions, file.content),
        );
        if (missing.length === 0) return undefined;

        return missing
          .map((file) => `<!-- ${file.scope}:${file.name} -->\n${file.content}`)
          .join("\n\n");
      }),
      section("awp_skills", (input) => {
        const cwd =
          typeof input?.agent?.cwd === "string" && input.agent.cwd.trim()
            ? input.agent.cwd.trim()
            : undefined;
        const instructions =
          typeof input?.agent?.instructions === "string" ? input.agent.instructions : "";
        if (instructions.includes("<available_skills>")) {
          return undefined;
        }
        const loaded = loadDurablePromptContext({
          agentDir,
          cwd,
          ...(maxTotalBytes !== undefined ? { maxTotalBytes } : {}),
          ...(options.env ? { env: options.env } : {}),
        });
        if (!loaded.skillsPrompt || !loaded.skillsPrompt.trim()) {
          return undefined;
        }
        return loaded.skillsPrompt;
      }),
    ],
  });
}

// ---------------------------------------------------------------------------
// Sanitization & MCP helpers
// ---------------------------------------------------------------------------

/**
 * Strips credentials, Bearer tokens, private URLs, IP:port endpoints, and host paths.
 */
export function sanitizeMcpError(error) {
  const raw = error instanceof Error ? error.message : String(error ?? "mcp_error");
  const singleLine = raw.replace(/\s+/g, " ").trim();
  const scrubbed = singleLine
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]")
    .replace(/\b(?:token|api[_-]?key|secret|password|authorization)\s*[:=]\s*\S+/gi, "[redacted]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "[host]")
    .replace(/(?:\/[A-Za-z0-9._-]+){2,}/g, "[path]")
    .replace(/[A-Za-z]:\\[^\s"']+/g, "[path]");
  return scrubbed.slice(0, 200) || "mcp_error";
}

function expandEnvPlaceholders(value, env) {
  if (typeof value !== "string") return value;
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, varName) => {
    const resolved = env?.[varName];
    return typeof resolved === "string" ? resolved : "";
  });
}

function parseMcpResponseText(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  let lastDataResult;
  let foundDataLine = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    foundDataLine = true;
    try {
      const json = JSON.parse(payload);
      if (json && typeof json === "object") {
        if (json.error !== undefined) {
          throw new Error(json.error?.message || JSON.stringify(json.error));
        }
        if (json.result !== undefined) {
          lastDataResult = json.result;
        } else {
          lastDataResult = json;
        }
      }
    } catch (err) {
      if (err instanceof Error && !(err instanceof SyntaxError)) {
        throw err;
      }
    }
  }

  if (foundDataLine && lastDataResult !== undefined) {
    return lastDataResult;
  }

  try {
    const json = JSON.parse(text);
    if (json && typeof json === "object") {
      if (json.error !== undefined) {
        throw new Error(json.error?.message || JSON.stringify(json.error));
      }
      if (json.result !== undefined) return json.result;
    }
    return json;
  } catch (err) {
    if (err instanceof Error && !(err instanceof SyntaxError)) {
      throw err;
    }
  }

  return { content: [{ type: "text", text: String(text ?? "") }] };
}

function safeMcpParametersSchema(inputSchema) {
  if (!inputSchema || typeof inputSchema !== "object" || Array.isArray(inputSchema)) {
    return { type: "object", properties: {} };
  }
  try {
    const normalized = normalizeMcpInputSchema(inputSchema);
    if (!normalized || typeof normalized !== "object" || normalized.type !== "object") {
      return { type: "object", properties: {} };
    }
    return normalized;
  } catch {
    return { type: "object", properties: {} };
  }
}

function normalizeMcpCallResult(rawResult) {
  if (rawResult && typeof rawResult === "object" && Array.isArray(rawResult.content)) {
    return {
      content: rawResult.content,
      ...(rawResult.structuredContent !== undefined
        ? { structuredContent: rawResult.structuredContent }
        : {}),
      isError: Boolean(rawResult.isError),
    };
  }
  if (
    rawResult
    && typeof rawResult === "object"
    && rawResult.structuredContent !== undefined
  ) {
    return {
      content: [],
      structuredContent: rawResult.structuredContent,
      isError: Boolean(rawResult.isError),
    };
  }
  if (typeof rawResult === "string") {
    return {
      content: [{ type: "text", text: rawResult }],
      isError: false,
    };
  }
  return {
    content: [{ type: "text", text: JSON.stringify(rawResult ?? null, null, 2) }],
    isError: Boolean(rawResult?.isError),
  };
}

function sanitizeJsonDetails(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

function resolveServerTimeoutMs(serverCfg, fallbackMs) {
  if (typeof serverCfg.timeoutMs === "number" && Number.isFinite(serverCfg.timeoutMs) && serverCfg.timeoutMs > 0) {
    return Math.floor(serverCfg.timeoutMs);
  }
  if (typeof serverCfg.timeout === "number" && Number.isFinite(serverCfg.timeout) && serverCfg.timeout > 0) {
    return Math.floor(serverCfg.timeout * 1000);
  }
  return fallbackMs;
}

function inferMcpServerType(serverCfg) {
  const raw = typeof serverCfg?.type === "string" ? serverCfg.type.trim().toLowerCase() : "";
  if (raw === "http" || raw === "sse" || raw === "stdio") return raw;
  if (typeof serverCfg?.command === "string" && serverCfg.command.trim()) return "stdio";
  if (typeof serverCfg?.url === "string" && serverCfg.url.trim()) return "http";
  return "unknown";
}

function buildTrustedCwdSet(trustedCwds, env) {
  const set = new Set();
  if (Array.isArray(trustedCwds) || trustedCwds instanceof Set) {
    for (const item of trustedCwds) {
      if (typeof item === "string" && item.trim()) {
        set.add(safeRealpath(item.trim()));
      }
    }
  }
  const envList = env?.PI_WEB_TRUSTED_CWDS;
  if (typeof envList === "string" && envList.trim()) {
    for (const part of envList.split(delimiter)) {
      if (part.trim()) {
        set.add(safeRealpath(part.trim()));
      }
    }
  }
  return set;
}

function readMcpJsonFile(filePath) {
  if (!isRegularFile(filePath)) return null;
  const parsed = JSON.parse(readFileSync(filePath, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid mcp.json format");
  }
  return parsed;
}

function buildHttpMcpHeaders(serverCfg, env) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (serverCfg.headers && typeof serverCfg.headers === "object" && !Array.isArray(serverCfg.headers)) {
    for (const [key, rawVal] of Object.entries(serverCfg.headers)) {
      if (typeof rawVal !== "string") continue;
      const expanded = expandEnvPlaceholders(rawVal, env).trim();
      if (!expanded) continue;
      if (key.toLowerCase() === "authorization" && /^Bearer$/i.test(expanded)) {
        continue;
      }
      headers[key] = expanded;
    }
  }
  const explicitToken =
    (typeof serverCfg.bearerToken === "string" && serverCfg.bearerToken.trim())
    || (typeof serverCfg.bearerTokenEnv === "string"
      && typeof env?.[serverCfg.bearerTokenEnv] === "string"
      && env[serverCfg.bearerTokenEnv].trim());
  const hasAuthHeader = Object.keys(headers).some((k) => k.toLowerCase() === "authorization");
  if (explicitToken && !hasAuthHeader) {
    headers.Authorization = `Bearer ${explicitToken}`;
  }
  return headers;
}

function sanitizeContextFilesForSnapshot(contextFiles) {
  return contextFiles.map((f) => ({
    name: f.name,
    scope: f.scope,
    bytes: f.bytes,
    truncated: Boolean(f.truncated),
  }));
}

function sanitizeSkillsForSnapshot(skills) {
  return skills.map((s) => ({
    name: s.name,
    description: s.description,
    scope: s.sourceInfo?.scope ?? s.sourceInfo?.source ?? "local",
    disableModelInvocation: Boolean(s.disableModelInvocation),
  }));
}

/**
 * Builds a sanitized capabilities snapshot suitable for `/capabilities` & `/health`.
 */
export function toSanitizedPromptCapabilities(loaded) {
  return {
    contextFiles: sanitizeContextFilesForSnapshot(loaded?.contextFiles ?? []),
    skills: sanitizeSkillsForSnapshot(loaded?.skills ?? []),
  };
}

/**
 * Creates the Durable MCP Bridge managing HTTP/SSE and Stdio MCP connections,
 * hot-reload (`reload()`), tool registration (`buildExtension()`), and sanitized
 * capability snapshots (`getCapabilitiesSnapshot(cwd)`).
 */
export function createDurableMcpBridge(options = {}) {
  const agentDir = options.agentDir
    ? resolve(options.agentDir)
    : resolveDurableAgentDir(options.env ?? process.env);
  const baseEnv = options.env ?? process.env;
  const baseTrustedCwds = options.trustedCwds ?? [];

  let activeClients = [];
  let registeredTools = [];
  let serverSnapshots = [];
  let lastDisabled = isMcpDisabled(baseEnv);
  let lastDeferThreshold = resolveMcpDeferThreshold(baseEnv);
  let lastUntrustedSkipped = false;
  let lastConfigError = null;
  let nextRpcId = 1;
  const failedCooldownMs = Number.isFinite(options.failureCooldownMs) && options.failureCooldownMs >= 0
    ? Number(options.failureCooldownMs)
    : 60_000;
  const failedCooldownByKey = new Map();

  function serverCooldownKey(serverName, serverCfg) {
    try {
      return `${serverName}:${JSON.stringify(serverCfg)}`;
    } catch {
      return serverName;
    }
  }

  async function closeActiveClients() {
    const clients = activeClients;
    activeClients = [];
    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          await client.close();
        } catch {
          // Best-effort shutdown of stdio MCP transports.
        }
      }),
    );
  }

  async function connectHttpServer(serverName, serverCfg, env) {
    const url = expandEnvPlaceholders(String(serverCfg.url ?? ""), env).trim();
    if (!url) {
      throw new Error("Missing HTTP MCP server URL");
    }
    const headers = buildHttpMcpHeaders(serverCfg, env);
    const handshakeTimeoutMs = Math.min(resolveServerTimeoutMs(serverCfg, 6_000), 6_000);
    const callTimeoutMs = resolveServerTimeoutMs(serverCfg, 60_000);

    const initRes = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextRpcId++,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "awp-durable", version: "1.0.0" },
        },
      }),
      signal: AbortSignal.timeout(handshakeTimeoutMs),
    });
    if (!initRes.ok) {
      throw new Error(`HTTP ${initRes.status} on initialize`);
    }
    await initRes.text().then(parseMcpResponseText);

    const sessionId = initRes.headers.get("mcp-session-id");
    if (sessionId) {
      headers["mcp-session-id"] = sessionId;
    }

    const toolsRes = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextRpcId++,
        method: "tools/list",
        params: {},
      }),
      signal: AbortSignal.timeout(handshakeTimeoutMs),
    });
    if (!toolsRes.ok) {
      throw new Error(`HTTP ${toolsRes.status} on tools/list`);
    }
    const toolsText = await toolsRes.text();
    const toolsResult = parseMcpResponseText(toolsText);
    const tools = Array.isArray(toolsResult?.tools) ? toolsResult.tools : [];

    const callTool = async (remoteToolName, args, signal) => {
      const timeoutSignal = AbortSignal.timeout(callTimeoutMs);
      const combinedSignal = signal
        ? AbortSignal.any([signal, timeoutSignal])
        : timeoutSignal;

      const callRes = await fetch(url, {
        method: "POST",
        headers: { ...headers },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: nextRpcId++,
          method: "tools/call",
          params: {
            name: remoteToolName,
            arguments: args ?? {},
          },
        }),
        signal: combinedSignal,
      });
      if (!callRes.ok) {
        throw new Error(`HTTP ${callRes.status} on tools/call`);
      }
      const callText = await callRes.text();
      return parseMcpResponseText(callText);
    };

    return { tools, callTool };
  }

  async function connectStdioServer(serverCfg, env) {
    const command = typeof serverCfg.command === "string" ? serverCfg.command.trim() : "";
    if (!command) {
      throw new Error("Missing stdio MCP command");
    }
    const args = Array.isArray(serverCfg.args) ? serverCfg.args.map((a) => String(a)) : [];
    const handshakeTimeoutMs = resolveServerTimeoutMs(serverCfg, 10_000);
    const callTimeoutMs = resolveServerTimeoutMs(serverCfg, 60_000);

    const mergedEnv = {};
    for (const [k, v] of Object.entries(env ?? {})) {
      if (typeof v === "string") mergedEnv[k] = v;
    }
    if (serverCfg.env && typeof serverCfg.env === "object" && !Array.isArray(serverCfg.env)) {
      for (const [k, v] of Object.entries(serverCfg.env)) {
        if (typeof v === "string") {
          mergedEnv[k] = expandEnvPlaceholders(v, env);
        }
      }
    }

    const transport = new StdioTransport({
      command,
      args,
      ...(typeof serverCfg.cwd === "string" && serverCfg.cwd.trim()
        ? { cwd: serverCfg.cwd.trim() }
        : {}),
      env: mergedEnv,
      inheritEnv: serverCfg.inheritEnv !== false,
      stderr: "pipe",
    });
    const client = new McpClient({
      name: "awp-durable",
      version: "1.0.0",
      requestTimeoutMs: handshakeTimeoutMs,
    });
    activeClients.push(client);
    await client.connect(transport);
    const tools = await client.listTools({ timeoutMs: handshakeTimeoutMs });

    const callTool = async (remoteToolName, toolArgs, signal) => {
      return client.callTool(remoteToolName, toolArgs ?? {}, {
        ...(signal ? { signal } : {}),
        timeoutMs: callTimeoutMs,
      });
    };

    return { tools: Array.isArray(tools) ? tools : [], callTool };
  }

  async function reload(reloadOptions = {}) {
    if (reloadOptions?.force === true) {
      failedCooldownByKey.clear();
    }
    invalidateDurablePromptContextCache();
    await closeActiveClients();
    registeredTools = [];
    serverSnapshots = [];
    lastUntrustedSkipped = false;
    lastConfigError = null;

    const effectiveEnv = reloadOptions.env ?? baseEnv;
    lastDeferThreshold = resolveMcpDeferThreshold(effectiveEnv);
    lastDisabled = isMcpDisabled(effectiveEnv);
    if (lastDisabled) {
      return getMcpStatus();
    }

    const mergedServers = {};
    const globalMcpPath = join(agentDir, "mcp.json");
    try {
      const globalCfg = readMcpJsonFile(globalMcpPath);
      if (globalCfg?.mcpServers && typeof globalCfg.mcpServers === "object") {
        Object.assign(mergedServers, globalCfg.mcpServers);
      }
    } catch (error) {
      lastConfigError = sanitizeMcpError(error);
      console.warn(`[awp-mcp] Failed to parse global mcp.json: ${lastConfigError}`);
    }

    const targetCwd = typeof reloadOptions.cwd === "string" && reloadOptions.cwd.trim()
      ? resolve(reloadOptions.cwd.trim())
      : undefined;
    if (targetCwd) {
      const projectMcpPath = join(targetCwd, ".pi", "mcp.json");
      if (isRegularFile(projectMcpPath)) {
        const trustedSet = buildTrustedCwdSet(
          [...(Array.isArray(baseTrustedCwds) ? baseTrustedCwds : []), ...(reloadOptions.trustedCwds ?? [])],
          effectiveEnv,
        );
        if (trustedSet.has(safeRealpath(targetCwd))) {
          try {
            const projCfg = readMcpJsonFile(projectMcpPath);
            if (projCfg?.mcpServers && typeof projCfg.mcpServers === "object") {
              Object.assign(mergedServers, projCfg.mcpServers);
            }
          } catch (error) {
            lastConfigError = sanitizeMcpError(error);
            console.warn(`[awp-mcp] Failed to parse trusted project mcp.json: ${lastConfigError}`);
          }
        } else {
          lastUntrustedSkipped = true;
        }
      }
    }

    const seenToolNames = new Set();
    const stagedServers = [];
    let totalCandidateTools = 0;

    const validEntries = Object.entries(mergedServers).filter(
      ([, serverCfg]) => Boolean(serverCfg && typeof serverCfg === "object" && !Array.isArray(serverCfg)),
    );

    const probeResults = await Promise.all(
      validEntries.map(async ([serverName, serverCfg]) => {
        const serverType = inferMcpServerType(serverCfg);
        const prefix = serverCfg.prefix !== undefined ? String(serverCfg.prefix) : serverName;

        if (serverCfg.enabled === false) {
          return {
            kind: "disabled",
            snapshot: {
              name: serverName,
              type: serverType,
              enabled: false,
              status: "disabled",
              prefix,
              toolCount: 0,
              deferredToolCount: 0,
              tools: [],
            },
          };
        }

        const cooldownKey = serverCooldownKey(serverName, serverCfg);
        const now = Date.now();
        const cooldownHit = reloadOptions?.force !== true ? failedCooldownByKey.get(cooldownKey) : undefined;
        if (cooldownHit && cooldownHit.expiresAt > now) {
          return {
            kind: "error",
            snapshot: {
              name: serverName,
              type: serverType,
              enabled: true,
              status: "error",
              prefix,
              toolCount: 0,
              deferredToolCount: 0,
              tools: [],
              error: cooldownHit.error,
            },
          };
        }

        try {
          let connected;
          if (serverType === "http" || serverType === "sse") {
            connected = await connectHttpServer(serverName, serverCfg, effectiveEnv);
          } else if (serverType === "stdio") {
            connected = await connectStdioServer(serverCfg, effectiveEnv);
          } else {
            throw new Error("Unsupported MCP server transport");
          }
          failedCooldownByKey.delete(cooldownKey);
          return {
            kind: "raw_connected",
            serverName,
            serverType,
            prefix,
            explicitDeferred: typeof serverCfg.deferred === "boolean" ? serverCfg.deferred : undefined,
            connected,
          };
        } catch (error) {
          const sanitized = sanitizeMcpError(error);
          if (failedCooldownMs > 0) {
            failedCooldownByKey.set(cooldownKey, {
              expiresAt: Date.now() + failedCooldownMs,
              error: sanitized,
            });
          }
          console.warn(`[awp-mcp] Failed to connect MCP server "${serverName}": ${sanitized}`);
          return {
            kind: "error",
            snapshot: {
              name: serverName,
              type: serverType,
              enabled: true,
              status: "error",
              prefix,
              toolCount: 0,
              deferredToolCount: 0,
              tools: [],
              error: sanitized,
            },
          };
        }
      }),
    );

    for (const probed of probeResults) {
      if (probed.kind !== "raw_connected") {
        stagedServers.push(probed);
        continue;
      }
      const { serverName, serverType, prefix, explicitDeferred, connected } = probed;
      const acceptedTools = [];
      for (const tool of connected.tools) {
        if (!tool || typeof tool.name !== "string" || !tool.name.trim()) continue;
        const toolName = prefix ? `${prefix}_${tool.name}` : tool.name;

        if (RESERVED_BUILTIN_TOOL_NAMES.has(toolName)) {
          console.warn(`[awp-mcp] Refusing to override built-in tool "${toolName}" from server "${serverName}".`);
          continue;
        }
        if (seenToolNames.has(toolName)) {
          console.warn(`[awp-mcp] Skipping duplicate tool "${toolName}" from server "${serverName}".`);
          continue;
        }

        seenToolNames.add(toolName);
        acceptedTools.push({ tool, toolName });
      }

      totalCandidateTools += acceptedTools.length;
      stagedServers.push({
        kind: "connected",
        serverName,
        serverType,
        prefix,
        explicitDeferred,
        connected,
        acceptedTools,
      });
    }

    const exceedsDeferThreshold = lastDeferThreshold !== null && totalCandidateTools > lastDeferThreshold;

    for (const staged of stagedServers) {
      if (staged.kind !== "connected") {
        serverSnapshots.push(staged.snapshot);
        continue;
      }

      const { serverName, serverType, prefix, explicitDeferred, connected, acceptedTools } = staged;
      const isServerDeferred = explicitDeferred !== undefined ? explicitDeferred : exceedsDeferThreshold;
      const serverToolSummaries = [];

      for (const { tool, toolName } of acceptedTools) {
        const description =
          typeof tool.description === "string" && tool.description.trim()
            ? tool.description.trim()
            : `MCP tool ${tool.name} from server ${serverName}`;
        const parameters = safeMcpParametersSchema(tool.inputSchema);

        const registeredTool = defineTool({
          name: toolName,
          label: tool.annotations?.title || `${serverName}: ${tool.name}`,
          description,
          parameters,
          replay: "unsafe",
          ...(isServerDeferred ? { deferred: true } : {}),
          async execute(args, _api, context) {
            try {
              const rawResult = await connected.callTool(
                tool.name,
                args && typeof args === "object" ? args : {},
                context?.abortSignal,
              );
              const normalized = normalizeMcpCallResult(rawResult);
              const output = await toMcpModelContent(serverName, normalized);
              return {
                output,
                ...(normalized.isError ? { isError: true } : {}),
                details: sanitizeJsonDetails(normalized),
              };
            } catch (err) {
              const msg = sanitizeMcpError(err);
              return {
                output: [{ type: "text", text: `MCP tool [${serverName}/${tool.name}] error: ${msg}` }],
                isError: true,
              };
            }
          },
        });

        registeredTools.push(registeredTool);
        serverToolSummaries.push({
          name: toolName,
          originalName: tool.name,
          description,
          replay: "unsafe",
          deferred: Boolean(isServerDeferred),
        });
      }

      const serverDeferredCount = serverToolSummaries.filter((t) => t.deferred).length;
      serverSnapshots.push({
        name: serverName,
        type: serverType,
        enabled: true,
        status: "connected",
        prefix,
        toolCount: serverToolSummaries.length,
        deferredToolCount: serverDeferredCount,
        tools: serverToolSummaries,
      });
    }

    return getMcpStatus();
  }

  function buildExtension() {
    return defineExtension({
      name: "awp-mcp",
      tools: [...registeredTools],
    });
  }

  function getMcpStatus() {
    const connectedServerCount = serverSnapshots.filter((s) => s.status === "connected").length;
    const deferredToolCount = registeredTools.filter((t) => t.deferred === true).length;
    return {
      disabled: lastDisabled,
      serverCount: connectedServerCount,
      connectedServerCount,
      configuredServerCount: serverSnapshots.length,
      toolCount: registeredTools.length,
      deferredToolCount,
      deferThreshold: lastDeferThreshold,
      untrustedProjectSkipped: lastUntrustedSkipped,
      ...(lastConfigError ? { configError: lastConfigError } : {}),
      servers: serverSnapshots.map((s) => ({
        ...s,
        tools: s.tools.map((t) => ({ ...t })),
      })),
    };
  }

  function getCapabilitiesSnapshot(cwd) {
    const promptLoaded = loadDurablePromptContext({
      agentDir,
      ...(typeof cwd === "string" && cwd.trim() ? { cwd: cwd.trim() } : {}),
      env: baseEnv,
    });
    const prompt = toSanitizedPromptCapabilities(promptLoaded);
    const mcp = getMcpStatus();
    return {
      contextFiles: prompt.contextFiles,
      skills: prompt.skills,
      mcp,
      counts: {
        contextFilesCount: prompt.contextFiles.length,
        skillCount: prompt.skills.length,
        mcpServersCount: mcp.connectedServerCount,
        mcpToolCount: mcp.toolCount,
        deferredToolCount: mcp.deferredToolCount,
      },
    };
  }

  async function close() {
    await closeActiveClients();
  }

  return {
    reload,
    buildExtension,
    getCapabilitiesSnapshot,
    getMcpStatus,
    close,
  };
}
