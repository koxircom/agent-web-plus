import * as acp from "@agentclientprotocol/sdk";
import { execFile, spawn, type ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import type { AgentEventLike } from "../agent-event-wire";
import { createTaskTiming, type TaskTiming } from "../task-timing";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getAllowedFileRoots, isFilePathAllowed } from "../file-access";
import { attachSessionProjectInfo } from "../session-reader";
import { mergeSessionStats } from "../session-stats";
import type { SessionSearchResponse, SessionSearchResult } from "../session-search";
import type { AgentMessage, AgentUsage, ExtensionUiRequest, SessionInfo } from "../types";
import { enrichAcpUsageWithCost, readAcpConversationDbFingerprint, readAcpConversationDbLastStepError, readAcpConversationDbMaxStepIdx, readAcpConversationDbOutcomeAfter, readAcpConversationDbUsage, resolveAcpPricingRate, type AcpDbTurnUsage } from "./acp-history-usage";
import { ACP_SYNC_EXECUTION_GUIDANCE, detectAcpPrematureBackgroundTurnEnd } from "./acp-turn-guard";
import { SESSION_SYNC_PROTOCOL } from "../session-sync-protocol";
import type { AgentEventStreamSession } from "../agent-event-stream";
import { clampModelThinkingLevel, type ModelThinkingLevel } from "../model-thinking-level";
import { ProjectStatusLedger } from "../project-status-ledger";
import { globalMcpConfigPath, projectMcpConfigPath } from "../mcp-config-read";
import { mayReadProjectConfigNow } from "../project-trust";
import { findSessionDeletionTombstone } from "../session-deletion-audit";
import {
  cancelPromptDelivery,
  commitPromptDelivery,
  getUncommittedPromptSubmissions,
  recallPromptDelivery,
} from "../prompt-delivery";
import {
  isLiveFeishuDeliveryBlocked,
  notifyAskUserInteractive,
  notifyDurableRunTerminal,
} from "../feishu-webhook-notifier";
import {
  ACP_PROVIDER_ID,
  AcpTranscriptAssembler,
  buildAcpPermissionUiRequest,
  createElicitationUiRequest,
  extractAcpConfigOptions,
  extractAcpPromptUsage,
  extractAcpSessionModelsAndModes,
  mapAcpCommandsUpdate,
  mapAcpSessionListToSessionInfo,
  mapAcpUsageUpdate,
  normalizeAcpStopReason,
  resolveAcpModelAndThinking,
  resolveAcpModelContextWindow,
  type AcpModelCatalogItem,
  type AcpSessionModesAndModels,
  type AcpSlashCommandItem,
} from "./acp-projection";
import { decodeAcpSessionId, encodeAcpSessionId } from "./acp-session-id";
import {
  cloneAcpSessionJournal,
  deleteAcpSessionJournal,
  readAcpSessionJournal,
  readAllAcpSessionJournals,
  recordAcpTranscriptSnapshot,
  recordAcpTurnMetrics,
  recordAcpUserTurn,
  recordAcpViewedTurns,
  updateAcpSessionJournalMeta,
  type AcpJournalContextUsage,
  type AcpSessionJournalV1,
} from "./acp-session-journal";
import {
  clearAcpHomeAuthFiles,
  readAcpSettings,
  resolveAcpBinaryPath,
  toPublicAcpSettings,
  type AcpSettings,
  type PublicAcpSettings,
} from "./acp-settings";
import { ensureAcpSharedEnvironment } from "./acp-shared-env";

const execFileAsync = promisify(execFile);

const ACP_LOG_PRUNE_INTERVAL_MS = 10 * 60 * 1000;
const ACP_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ACP_LOG_MAX_FILES = 50;
let lastAcpLogPruneAt = 0;

export async function pruneStaleAcpServerLogs(
  logDir: string,
  activeLogFile: string | null,
  options?: { nowMs?: number; maxAgeMs?: number; maxFiles?: number; force?: boolean },
): Promise<number> {
  const nowMs = options?.nowMs ?? Date.now();
  if (!options?.force && nowMs - lastAcpLogPruneAt < ACP_LOG_PRUNE_INTERVAL_MS) {
    return 0;
  }
  lastAcpLogPruneAt = nowMs;
  const maxAgeMs = options?.maxAgeMs ?? ACP_LOG_MAX_AGE_MS;
  const maxFiles = options?.maxFiles ?? ACP_LOG_MAX_FILES;
  let entries: string[];
  try {
    entries = (await readdir(logDir)).filter((name) => /^acp-server-.*\.log$/.test(name));
  } catch {
    return 0;
  }
  const activeResolved = activeLogFile ? resolve(activeLogFile) : null;
  const files: Array<{ fullPath: string; mtimeMs: number }> = [];
  for (const name of entries) {
    const fullPath = join(logDir, name);
    if (activeResolved && resolve(fullPath) === activeResolved) continue;
    try {
      const st = await stat(fullPath);
      if (st.isFile()) files.push({ fullPath, mtimeMs: st.mtimeMs });
    } catch {
      // Skip vanished or unreadable files.
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let removed = 0;
  for (let i = 0; i < files.length; i += 1) {
    const item = files[i];
    const tooOld = nowMs - item.mtimeMs > maxAgeMs;
    const overCap = i >= maxFiles;
    if (!tooOld && !overCap) continue;
    try {
      await rm(item.fullPath, { force: true });
      removed += 1;
    } catch {
      // Ignore files held open or concurrently removed.
    }
  }
  return removed;
}


function normalizeAcpPromptText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function normalizeIncomingAcpImages(raw: unknown): Array<{ mimeType: string; data: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ mimeType: string; data: string }> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as {
      mimeType?: unknown;
      data?: unknown;
      source?: { media_type?: unknown; data?: unknown };
    };
    const mimeType = typeof obj.mimeType === "string" && obj.mimeType.trim()
      ? obj.mimeType.trim()
      : (typeof obj.source?.media_type === "string" && obj.source.media_type.trim() ? obj.source.media_type.trim() : "");
    const data = typeof obj.data === "string" && obj.data.length > 0
      ? obj.data
      : (typeof obj.source?.data === "string" && obj.source.data.length > 0 ? obj.source.data : "");
    if (mimeType && data) out.push({ mimeType, data });
  }
  return out;
}

let cachedAcpClientVersion: string | undefined;

export function resolveAcpClientVersion(): string {
  const envVer = process.env.NEXT_PUBLIC_APP_VERSION?.trim();
  if (envVer) return envVer;
  if (cachedAcpClientVersion) return cachedAcpClientVersion;
  try {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { version?: unknown };
    cachedAcpClientVersion = typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : "0.0.0";
  } catch {
    cachedAcpClientVersion = "0.0.0";
  }
  return cachedAcpClientVersion;
}

export class AcpBridgeError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status = 502, code?: string) {
    super(message);
    this.name = "AcpBridgeError";
    this.status = status;
    this.code = code;
  }
}

export interface AcpAuthMethodInfo {
  id: string;
  name: string;
  description?: string;
}

export interface AcpEnvironmentStatus {
  installed: boolean;
  binaryPath: string;
  version: string | null;
  authenticated: boolean;
  authReason: string | null;
  agentInfo: { name: string; version: string } | null;
  authMethods: AcpAuthMethodInfo[];
  models: AcpModelCatalogItem[];
  currentModelId: string | null;
  thinkingLevelsByModel?: Record<string, string[]>;
  currentThinkingLevel?: string | null;
  settings: PublicAcpSettings;
  error?: string;
}

interface PendingPermissionEntry {
  requestId: string;
  uiRequest: ExtensionUiRequest;
  options: Array<{ optionId: string; name: string; kind: string }>;
  resolve: (outcome: acp.RequestPermissionOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface QueuedAcpPrompt {
  id: string;
  text: string;
  images: Array<{ mimeType: string; data: string }>;
  requestId?: string;
  behavior: "steer" | "followUp";
}

interface PendingElicitationEntry {
  requestId: string;
  elicitationId?: string;
  uiRequest: ExtensionUiRequest;
  mode: string;
  resolve: (response: acp.CreateElicitationResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_ACP_TERMINALS = 8;
const MAX_ACP_TERMINAL_OUTPUT_BYTES = 256 * 1024;

interface AcpManagedTerminal {
  id: string;
  child: ChildProcessByStdio<Writable, Readable, Readable>;
  output: string;
  truncated: boolean;
  exited: boolean;
  exitCode: number | null;
  signal: string | null;
  exitPromise: Promise<{ exitCode: number | null; signal: string | null }>;
}

export interface AcpSubagentSnapshot {
  id: string;
  title?: string;
  nickname?: string;
  role?: string;
  description?: string;
  status?: string;
  model?: string;
  updatedAt: string;
}

function appendBoundedTerminalOutput(term: AcpManagedTerminal, text: string): void {
  if (!text) return;
  const combined = term.output + text;
  if (Buffer.byteLength(combined, "utf8") <= MAX_ACP_TERMINAL_OUTPUT_BYTES) {
    term.output = combined;
    return;
  }
  term.truncated = true;
  term.output = Buffer.from(combined, "utf8").subarray(-MAX_ACP_TERMINAL_OUTPUT_BYTES).toString("utf8");
}

type AcpHttpMcpServer = Extract<acp.McpServer, { type: "http" }>;

function parseHttpMcpFile(rawText: string): AcpHttpMcpServer[] {
  try {
    const parsed = JSON.parse(rawText) as { mcpServers?: Record<string, unknown> } | null;
    const servers = parsed?.mcpServers;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) return [];
    const out: AcpHttpMcpServer[] = [];
    for (const [name, entry] of Object.entries(servers)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      if (rec.disabled === true || rec.enabled === false) continue;
      const rawUrl = typeof rec.url === "string" ? rec.url.trim() : "";
      if (!rawUrl || (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://"))) continue;
      const transport = typeof rec.transport === "string" ? rec.transport.toLowerCase() : typeof rec.type === "string" ? rec.type.toLowerCase() : "";
      if (transport && transport !== "http" && transport !== "streamable-http" && transport !== "sse") continue;
      const headers: Array<{ name: string; value: string }> = [];
      if (rec.headers && typeof rec.headers === "object" && !Array.isArray(rec.headers)) {
        for (const [hk, hv] of Object.entries(rec.headers as Record<string, unknown>)) {
          if (typeof hv === "string" && !/\$\{[^}]+\}/.test(hv)) {
            headers.push({ name: hk, value: hv });
          }
        }
      }
      out.push({ type: "http", name, url: rawUrl, headers });
    }
    return out;
  } catch {
    return [];
  }
}

const ACP_PROMPT_STEERING_MIN_VERSION = [1, 5, 0] as const;
const ACP_EAGER_MCP_MIN_VERSION = [1, 5, 26] as const;
const ACP_BUSY_PROMPT_RETRY_MS = 1_000;
const ACP_BUSY_PROMPT_MAX_RETRIES = 3;
const ACP_PROFILE_MCP_POLL_INTERVAL_MS = 250;
const ACP_PROFILE_MCP_READY_TIMEOUT_MS = 10_000;
const ACP_SILENT_PROMPT_VERIFY_DEFAULT_MS = 10_000;
const ACP_PROMPT_INACTIVITY_TIMEOUT_MS = 15 * 60_000;
const ACP_PROMPT_INACTIVITY_SLICE_MS = 60_000;
const ACP_HOST_SLEEP_TOLERANCE_MS = 10_000;
const ACP_LS_HTTP_PORT_RE = /^I.* server\.go:\d+\] Language server listening on random port at (\d+) for HTTP\r?$/m;
const ACP_MCP_TERMINAL_STATUSES = new Set([
  "MCP_SERVER_STATUS_READY",
  "MCP_SERVER_STATUS_ERROR",
  "MCP_SERVER_STATUS_DISABLED_BY_ADMIN",
]);
const DEFAULT_ACP_MODES: ReadonlyArray<{ id: string; name: string; description?: string }> = [
  { id: "default", name: "Default", description: "按权限策略询问并执行编辑与命令。" },
  { id: "accept-edits", name: "Accept edits", description: "工作区内自动批准文件编辑。" },
  { id: "plan", name: "Plan", description: "先仔细规划方案再执行任务。" },
];

const ACP_PROMPT_ACTIVITY_UPDATES = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "agent_message",
  "agent_thought",
  "tool_call",
  "tool_call_update",
  "plan",
  "plan_update",
  "plan_removed",
  "compaction_update",
  "compaction_summary_chunk",
]);

function resolveAcpSilentVerifyMs(): number {
  const raw = process.env.AWP_ACP_SILENT_VERIFY_MS;
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 120_000) return parsed;
  }
  return ACP_SILENT_PROMPT_VERIFY_DEFAULT_MS;
}

function resolveAcpInactivityTimeoutMs(): number {
  const raw = process.env.AWP_ACP_INACTIVITY_TIMEOUT_MS;
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 100 && parsed <= 3_600_000) return parsed;
  }
  return ACP_PROMPT_INACTIVITY_TIMEOUT_MS;
}

export function parseAcpSemver(rawVersion?: string | null): readonly [number, number, number] | null {
  if (!rawVersion || typeof rawVersion !== "string") return null;
  const m = /^(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/.exec(rawVersion.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])] as const;
}

export function compareAcpSemver(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

export function acpSupportsNativePromptSteer(agentVersion?: string | null): boolean {
  const parsed = parseAcpSemver(agentVersion);
  return parsed !== null && compareAcpSemver(parsed, ACP_PROMPT_STEERING_MIN_VERSION) >= 0;
}

export function acpSupportsSystemPromptAppend(agentCaps?: acp.AgentCapabilities | null): boolean {
  const meta = (agentCaps as { _meta?: { antigravity?: { systemPrompt?: { append?: unknown } } } } | null)?._meta;
  return meta?.antigravity?.systemPrompt?.append === true;
}

export function buildAcpSessionMeta(options: {
  agentCapabilities?: acp.AgentCapabilities | null;
  agentVersion?: string | null;
  cwd?: string;
  mcpServers?: readonly acp.McpServer[];
}): Record<string, unknown> | undefined {
  const agyMeta: Record<string, unknown> = {};
  if (acpSupportsSystemPromptAppend(options.agentCapabilities)) {
    const cwdNote = options.cwd ? `Current workspace: ${options.cwd}. ` : "";
    agyMeta.systemPrompt = {
      append: `${cwdNote}Running inside Agent Web Plus (non-interactive web client). Prefer direct native file edits and verified command execution; report concrete results concisely.`,
    };
  }
  const parsedVer = parseAcpSemver(options.agentVersion);
  const eagerNames = (options.mcpServers ?? [])
    .map((s) => (s && typeof s === "object" && "name" in s && typeof s.name === "string" ? s.name.trim() : ""))
    .filter(Boolean);
  if (eagerNames.length > 0 && parsedVer !== null && compareAcpSemver(parsedVer, ACP_EAGER_MCP_MIN_VERSION) >= 0) {
    agyMeta.eagerMcpServers = Array.from(new Set(eagerNames));
  }
  if (Object.keys(agyMeta).length === 0) return undefined;
  return { antigravity: agyMeta };
}

function parseJsonStripBom(raw: string): Record<string, unknown> | null {
  try {
    const cleaned = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Ported from T3 Code (AntigravityAcpSupport.ts): read enabled MCP server names
 * from `<homeDir>/.gemini/config/mcp_config.json` and enabled plugins so we:
 *  (1) never duplicate profile MCPs via session mcpServers (`<name>_<hash>`);
 *  (2) can poll GetMcpServerStates before the first prompt.
 */
export async function readAcpProfileMcpNames(homeDir?: string | null): Promise<Set<string>> {
  const names = new Set<string>();
  if (!homeDir) return names;
  const configDir = join(homeDir, ".gemini", "config");
  const mainRaw = await readFile(join(configDir, "mcp_config.json"), "utf8").catch(() => "");
  const mainParsed = mainRaw ? parseJsonStripBom(mainRaw) : null;
  const mainServers = mainParsed?.mcpServers;
  if (mainServers && typeof mainServers === "object" && !Array.isArray(mainServers)) {
    for (const [name, entry] of Object.entries(mainServers as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      if ((entry as { disabled?: unknown }).disabled === true) continue;
      if (name.trim()) names.add(name.trim());
    }
  }
  const configRaw = await readFile(join(configDir, "config.json"), "utf8").catch(() => "");
  const configParsed = configRaw ? parseJsonStripBom(configRaw) : null;
  const pluginsCfg = (configParsed?.plugins && typeof configParsed.plugins === "object" && !Array.isArray(configParsed.plugins))
    ? (configParsed.plugins as Record<string, { enabled?: unknown }>)
    : {};
  const pluginsDir = join(configDir, "plugins");
  const pluginEntries = await readdir(pluginsDir, { withFileTypes: true }).catch(() => []);
  const pluginDirs = pluginEntries
    .filter((d) => d.isDirectory() || d.isSymbolicLink())
    .map((d) => d.name)
    .sort();
  for (const plugin of pluginDirs) {
    const pluginRoot = join(pluginsDir, plugin);
    const cfgEntry = pluginsCfg[plugin];
    if (cfgEntry?.enabled === false) continue;
    let manifest: Record<string, unknown> | null = null;
    for (const rel of [join(".antigravity-plugin", "plugin.json"), join(".gemini-plugin", "plugin.json"), "plugin.json"]) {
      const mRaw = await readFile(join(pluginRoot, rel), "utf8").catch(() => "");
      if (mRaw) {
        manifest = parseJsonStripBom(mRaw);
        if (manifest) break;
      }
    }
    if (manifest?.disabled === true && cfgEntry?.enabled !== true) continue;
    const pMcpRaw = await readFile(join(pluginRoot, "mcp_config.json"), "utf8").catch(() => "");
    const pMcpParsed = pMcpRaw ? parseJsonStripBom(pMcpRaw) : null;
    const pServers = pMcpParsed?.mcpServers;
    if (pServers && typeof pServers === "object" && !Array.isArray(pServers)) {
      for (const [srvName, entry] of Object.entries(pServers as Record<string, unknown>)) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        if ((entry as { disabled?: unknown }).disabled === true) continue;
        if (srvName.trim()) names.add(`${plugin}_${srvName.trim()}`);
      }
    }
  }
  return names;
}

export function extractAcpLanguageServerPortFromLog(logText: string): number | null {
  const m = ACP_LS_HTTP_PORT_RE.exec(logText);
  if (!m) return null;
  const port = Number(m[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : null;
}

/**
 * Ported from T3 Code (AntigravityAcpSupport.ts): before the first prompt on a
 * fresh agy child, read the per-process log file for the loopback HTTP port and
 * poll GetMcpServerStates (250ms interval, 10s fail-open timeout) so profile
 * MCP tools are registered before turn 1 starts.
 */
export async function waitForAcpProfileMcpServersReady(options: {
  logFile: string;
  profileMcpNames: ReadonlySet<string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  if (!options.logFile || options.profileMcpNames.size === 0) return true;
  const timeoutMs = options.timeoutMs ?? ACP_PROFILE_MCP_READY_TIMEOUT_MS;
  const pollMs = options.pollIntervalMs ?? ACP_PROFILE_MCP_POLL_INTERVAL_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const deadline = Date.now() + timeoutMs;

  let port: number | null = null;
  while (Date.now() < deadline && !options.signal?.aborted) {
    const logText = await readFile(options.logFile, "utf8").catch(() => "");
    port = extractAcpLanguageServerPortFromLog(logText);
    if (port !== null) break;
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(10, deadline - Date.now()))));
  }
  if (port === null || options.signal?.aborted) return false;

  const url = `http://127.0.0.1:${port}/exa.language_server_pb.LanguageServerService/GetMcpServerStates`;
  while (Date.now() < deadline && !options.signal?.aborted) {
    try {
      const ctrl = new AbortController();
      const reqTimer = setTimeout(() => ctrl.abort(), Math.min(2_500, Math.max(200, deadline - Date.now())));
      const onOuterAbort = () => ctrl.abort();
      options.signal?.addEventListener("abort", onOuterAbort, { once: true });
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers: {
            "Connect-Protocol-Version": "1",
            "Content-Type": "application/json",
          },
          body: "{}",
          redirect: "error",
          signal: ctrl.signal,
        });
      } finally {
        clearTimeout(reqTimer);
        options.signal?.removeEventListener("abort", onOuterAbort);
      }
      if (!res.ok) return true; // Fail open per T3 Code
      const body = await res.json().catch(() => null) as {
        states?: Array<{ spec?: { serverName?: unknown }; status?: unknown }>;
      } | null;
      if (!body || !Array.isArray(body.states)) return true;
      const doneNames = new Set<string>();
      for (const st of body.states) {
        const name = typeof st?.spec?.serverName === "string" ? st.spec.serverName : "";
        const status = typeof st?.status === "string" ? st.status : "";
        if (name && ACP_MCP_TERMINAL_STATUSES.has(status)) {
          doneNames.add(name);
        }
      }
      let allDone = true;
      for (const required of options.profileMcpNames) {
        if (!doneNames.has(required)) {
          allDone = false;
          break;
        }
      }
      if (allDone) return true;
    } catch {
      // Fail open on connection/network error per T3 Code
      return true;
    }
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(10, deadline - Date.now()))));
  }
  return false;
}

async function resolveAcpHttpMcpServers(
  cwd: string,
  agentCaps?: acp.AgentCapabilities | null,
  profileMcpNames?: ReadonlySet<string>,
): Promise<acp.McpServer[]> {
  // T3 Code acceptsUnadvertisedHttpMcp: only skip if agent explicitly declares http: false
  if (agentCaps && agentCaps.mcpCapabilities && agentCaps.mcpCapabilities.http === false) {
    return [];
  }
  const byName = new Map<string, AcpHttpMcpServer>();
  try {
    const agentDir = getAgentDir();
    const globalRaw = await readFile(globalMcpConfigPath(agentDir), "utf8").catch(() => "");
    for (const srv of parseHttpMcpFile(globalRaw)) {
      if (!profileMcpNames?.has(srv.name)) byName.set(srv.name, srv);
    }
    if (cwd && mayReadProjectConfigNow(cwd, agentDir)) {
      const projRaw = await readFile(projectMcpConfigPath(cwd), "utf8").catch(() => "");
      for (const srv of parseHttpMcpFile(projRaw)) {
        if (!profileMcpNames?.has(srv.name)) byName.set(srv.name, srv);
      }
    }
  } catch {
    // Non-fatal: continue with empty MCP list.
  }
  return Array.from(byName.values());
}

interface ActiveOAuthFlow {
  id: string;
  child: ChildProcessByStdio<Writable, Readable, Readable>;
  authUrl: string | null;
  outputTail: string;
  completed: boolean;
  success: boolean;
  error: string | null;
  createdAt: number;
}

const RUNTIME_MAP_KEY = Symbol.for("pi-web.acp-runtimes");
const INFLIGHT_RUNTIME_MAP_KEY = Symbol.for("pi-web.acp-runtimes-inflight");
const PENDING_EVENT_LISTENERS_KEY = Symbol.for("pi-web.acp-pending-event-listeners");
const IDLE_SWEEPER_KEY = Symbol.for("pi-web.acp-idle-sweeper");
const LOGIN_FLOW_KEY = Symbol.for("pi-web.acp-oauth-flow");
const ACP_STATUS_LEDGER_KEY = Symbol.for("pi-web.acp-project-status-ledger");
const ACP_IDLE_TIMEOUT_MS = 30 * 60_000;
const ACP_IDLE_SWEEP_INTERVAL_MS = 5 * 60_000;
const ACP_MAX_IDLE_RUNTIMES = 4;
const globals = globalThis as unknown as Record<symbol, unknown>;

function runtimeMap(): Map<string, AcpRuntime> {
  const existing = globals[RUNTIME_MAP_KEY];
  if (existing instanceof Map) return existing as Map<string, AcpRuntime>;
  const created = new Map<string, AcpRuntime>();
  globals[RUNTIME_MAP_KEY] = created;
  return created;
}

function inFlightRuntimeMap(): Map<string, Promise<AcpRuntime>> {
  const existing = globals[INFLIGHT_RUNTIME_MAP_KEY];
  if (existing instanceof Map) return existing as Map<string, Promise<AcpRuntime>>;
  const created = new Map<string, Promise<AcpRuntime>>();
  globals[INFLIGHT_RUNTIME_MAP_KEY] = created;
  return created;
}

function pendingEventListenersMap(): Map<string, Set<(event: AgentEventLike) => void>> {
  const existing = globals[PENDING_EVENT_LISTENERS_KEY];
  if (existing instanceof Map) return existing as Map<string, Set<(event: AgentEventLike) => void>>;
  const created = new Map<string, Set<(event: AgentEventLike) => void>>();
  globals[PENDING_EVENT_LISTENERS_KEY] = created;
  return created;
}

function ensureAcpIdleSweeperStarted(): void {
  if (globals[IDLE_SWEEPER_KEY]) return;
  const timer = setInterval(() => {
    void sweepIdleAcpRuntimes();
  }, ACP_IDLE_SWEEP_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  globals[IDLE_SWEEPER_KEY] = timer;
}

async function sweepIdleAcpRuntimes(excludeSessionId?: string): Promise<void> {
  const map = runtimeMap();
  const now = Date.now();
  const evict: AcpRuntime[] = [];
  const idleCandidates: AcpRuntime[] = [];
  for (const runtime of map.values()) {
    if (runtime.id === excludeSessionId) continue;
    if (!runtime.isIdleDisposable()) continue;
    if (now - runtime.getLastActivityAt() >= ACP_IDLE_TIMEOUT_MS) {
      evict.push(runtime);
    } else {
      idleCandidates.push(runtime);
    }
  }
  if (idleCandidates.length > ACP_MAX_IDLE_RUNTIMES) {
    idleCandidates.sort((a, b) => a.getLastActivityAt() - b.getLastActivityAt());
    const overflow = idleCandidates.length - ACP_MAX_IDLE_RUNTIMES;
    for (let i = 0; i < overflow; i += 1) {
      evict.push(idleCandidates[i]!);
    }
  }
  for (const runtime of evict) {
    if (map.get(runtime.id) === runtime) map.delete(runtime.id);
    await runtime.dispose().catch(() => {});
  }
}

function getAcpProjectStatusLedger(): ProjectStatusLedger {
  const existing = globals[ACP_STATUS_LEDGER_KEY];
  if (existing instanceof ProjectStatusLedger) return existing;
  const created = new ProjectStatusLedger();
  globals[ACP_STATUS_LEDGER_KEY] = created;
  return created;
}

function getActiveLoginFlow(): ActiveOAuthFlow | null {
  return (globals[LOGIN_FLOW_KEY] as ActiveOAuthFlow | null) ?? null;
}

function setActiveLoginFlow(flow: ActiveOAuthFlow | null): void {
  globals[LOGIN_FLOW_KEY] = flow;
}

export function buildAcpChildEnv(settings: AcpSettings): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: settings.homeDir,
    PI_CODING_AGENT_DIR: getAgentDir(),
    AGY_CLI_DISABLE_AUTO_UPDATE: "1",
    ...(settings.apiKey ? { GEMINI_API_KEY: settings.apiKey } : {}),
  };
}

function spawnArgsForSettings(settings: AcpSettings, logFile?: string | null): string[] {
  const args = ["acp", "--stdio"];
  if (settings.sandbox) args.push("--sandbox");
  if (settings.permissionPolicy === "bypass") args.push("--dangerously-skip-permissions");
  if (logFile) args.push("--log-file", logFile);
  return args;
}

function extractLineRange(text: string, line?: number | null, limit?: number | null): string {
  if (!line && !limit) return text;
  const lines = text.split("\n");
  const start = Math.max(0, (line && line > 0 ? line : 1) - 1);
  const count = limit && limit > 0 ? limit : lines.length - start;
  return lines.slice(start, start + count).join("\n");
}

async function resolveAllowedWorkspacePath(rawPath: string, sessionCwd: string): Promise<string> {
  const resolved = resolve(sessionCwd, rawPath);
  const roots = await getAllowedFileRoots();
  roots.add(resolve(sessionCwd));
  if (!isFilePathAllowed(resolved, roots)) {
    throw acp.RequestError.invalidParams(`路径超出允许的工作区范围: ${rawPath}`);
  }
  return resolved;
}

export interface AcpLocalCliStatus {
  installed: boolean;
  binaryPath: string;
  version: string | null;
  enabled: boolean;
}

export async function readAcpLocalCliStatus(): Promise<AcpLocalCliStatus> {
  const settings = await readAcpSettings();
  const binaryPath = resolveAcpBinaryPath(settings);
  const version = await readInstalledAcpCliVersion(binaryPath);
  return {
    installed: Boolean(version),
    binaryPath,
    version,
    enabled: settings.enabled,
  };
}

const ACP_CLI_VERSION_CACHE_TTL_MS = 5 * 60_000;
const ACP_CLI_VERSION_CACHE_KEY = "__pi_awp_acp_cli_version_cache_v1__";

interface AcpCliVersionCacheEntry {
  statKey: string;
  version: string;
  expiresAt: number;
}

function acpCliVersionCache(): Map<string, AcpCliVersionCacheEntry> {
  const g = globalThis as Record<string, unknown>;
  if (!(g[ACP_CLI_VERSION_CACHE_KEY] instanceof Map)) {
    g[ACP_CLI_VERSION_CACHE_KEY] = new Map<string, AcpCliVersionCacheEntry>();
  }
  return g[ACP_CLI_VERSION_CACHE_KEY] as Map<string, AcpCliVersionCacheEntry>;
}

function acpBinaryStatKey(binaryPath: string): string | null {
  try {
    const info = statSync(binaryPath);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return null;
  }
}

export function invalidateAcpCliVersionCache(binaryPath?: string): void {
  if (!binaryPath) {
    acpCliVersionCache().clear();
    return;
  }
  acpCliVersionCache().delete(binaryPath);
}

export async function readInstalledAcpCliVersion(binaryPath: string): Promise<string | null> {
  try {
    const isPath = binaryPath.includes("/") || binaryPath.includes("\\");
    let statKey: string | null = null;
    if (isPath) {
      if (!existsSync(binaryPath)) return null;
      statKey = acpBinaryStatKey(binaryPath);
    }
    const cache = acpCliVersionCache();
    const cached = statKey ? cache.get(binaryPath) : undefined;
    if (cached && statKey && cached.statKey === statKey && cached.expiresAt > Date.now()) {
      return cached.version;
    }
    const { stdout } = await execFileAsync(binaryPath, ["--version"], { timeout: 5_000 });
    const trimmed = String(stdout || "").trim().split(/\s+/)[0];
    if (trimmed && statKey) {
      cache.set(binaryPath, { statKey, version: trimmed, expiresAt: Date.now() + ACP_CLI_VERSION_CACHE_TTL_MS });
    }
    return trimmed || null;
  } catch {
    return null;
  }
}

async function withOneShotAcpConnection<T>(
  settings: AcpSettings,
  op: (ctx: acp.ClientContext, initResp: acp.InitializeResponse) => Promise<T>,
  cwdFallback = "/workspace",
): Promise<T> {
  await mkdir(settings.homeDir, { recursive: true });
  await ensureAcpSharedEnvironment({ acpHomeDir: settings.homeDir, agentDir: getAgentDir() }).catch(() => {});
  const binaryPath = resolveAcpBinaryPath(settings);
  if (!(await readInstalledAcpCliVersion(binaryPath))) {
    throw new AcpBridgeError("未安装官方 Antigravity CLI（agy），请先一键安装", 400, "ACP_CLI_NOT_INSTALLED");
  }
  const child = spawn(binaryPath, ["acp", "--stdio"], {
    env: buildAcpChildEnv(settings),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const spawnErrRef: { current: Error | null } = { current: null };
  child.on("error", (err) => {
    spawnErrRef.current = err;
  });
  let stderrTail = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000);
  });
  const stream = acp.ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  );
  const app = acp.client({ name: "agent-web-plus-probe" })
    .onRequest("session/request_permission", async () => ({ outcome: { outcome: "cancelled" } }))
    .onRequest("fs/read_text_file", async ({ params }) => {
      const target = await resolveAllowedWorkspacePath(params.path, cwdFallback);
      const text = await readFile(target, "utf8");
      return { content: extractLineRange(text, params.line, params.limit) };
    })
    .onRequest("fs/write_text_file", async () => {
      throw acp.RequestError.methodNotFound("fs/write_text_file");
    });

  const conn = app.connect(stream);
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const work = async () => {
      const initResp = await conn.agent.request(acp.AGENT_METHODS.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: false } },
        clientInfo: { name: "agent-web-plus", version: resolveAcpClientVersion() },
      });
      if (settings.apiKey) {
        await conn.agent.request(acp.AGENT_METHODS.authenticate, { methodId: "gemini-api-key" }).catch(() => {});
      }
      return await op(conn.agent, initResp);
    };
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        if (!child.killed) child.kill("SIGTERM");
        reject(new Error("Antigravity CLI 检测超时"));
      }, 15_000);
    });
    return await Promise.race([work(), timeoutPromise]);
  } catch (error) {
    if (spawnErrRef.current) {
      throw new AcpBridgeError(`无法启动 Antigravity CLI: ${spawnErrRef.current.message}`, 502, "ACP_SPAWN_ERROR");
    }
    if (error instanceof acp.RequestError) throw error;
    const detail = stderrTail.trim();
    throw new Error(detail ? `${error instanceof Error ? error.message : String(error)} (${detail})` : (error instanceof Error ? error.message : String(error)));
  } finally {
    if (timer) clearTimeout(timer);
    conn.close();
    if (!child.killed) child.kill("SIGTERM");
  }
}

function isAuthRequiredError(error: unknown): boolean {
  if (error instanceof acp.RequestError && error.code === -32000) return true;
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return msg.includes("Authentication required") || msg.includes("-32000");
}

interface AcpCachedCatalog {
  at: number;
  cwd: string;
  models: AcpModelCatalogItem[];
  currentModelId: string | null;
  thinkingLevelsByModel: Record<string, string[]>;
  currentThinkingLevel: string | null;
}

const ACP_CATALOG_CACHE_TTL_MS = 5 * 60_000;
const ACP_ENV_CACHE_TTL_AUTHENTICATED_MS = 5 * 60_000;
const ACP_ENV_CACHE_TTL_UNAUTHENTICATED_MS = 60_000;
const ACP_ENV_CACHE_TTL_ERROR_MS = 15_000;

interface AcpEnvironmentCacheIdentity {
  settingsKey: string;
  binarySig: string;
}

interface AcpEnvironmentCacheEntry extends AcpEnvironmentCacheIdentity {
  at: number;
  status: AcpEnvironmentStatus;
}

interface AcpDiscoveryGlobalState {
  cachedCatalog: AcpCachedCatalog | null;
  cachedEnvironment: AcpEnvironmentCacheEntry | null;
  cachedSessionList: { at: number; unauthenticated?: boolean; sessions: SessionInfo[] } | null;
  inFlightProbe: Promise<AcpEnvironmentStatus> | null;
  inFlightProbeIdentity: AcpEnvironmentCacheIdentity | null;
  inFlightSessionList: Promise<SessionInfo[]> | null;
  inFlightForceSessionList: Promise<SessionInfo[]> | null;
}

function acpEnvironmentCacheIdentity(settings: AcpSettings, binaryPath: string): AcpEnvironmentCacheIdentity {
  const binarySig = acpBinaryStatKey(binaryPath) ?? (existsSync(binaryPath) ? "unreadable" : "missing");
  return { settingsKey: JSON.stringify(settings), binarySig };
}

function acpEnvironmentCacheTtlMs(status: AcpEnvironmentStatus): number {
  if (!status.installed) return ACP_ENV_CACHE_TTL_ERROR_MS;
  if (status.error) return ACP_ENV_CACHE_TTL_ERROR_MS;
  return status.authenticated ? ACP_ENV_CACHE_TTL_AUTHENTICATED_MS : ACP_ENV_CACHE_TTL_UNAUTHENTICATED_MS;
}

const ACP_DISCOVERY_STATE_KEY = "__pi_awp_acp_discovery_state_v1__";

function acpDiscoveryState(): AcpDiscoveryGlobalState {
  const g = globalThis as Record<string, unknown>;
  if (!g[ACP_DISCOVERY_STATE_KEY]) {
    g[ACP_DISCOVERY_STATE_KEY] = {
      cachedCatalog: null,
      cachedEnvironment: null,
      cachedSessionList: null,
      inFlightProbe: null,
      inFlightProbeIdentity: null,
      inFlightSessionList: null,
      inFlightForceSessionList: null,
    } satisfies AcpDiscoveryGlobalState;
  }
  const state = g[ACP_DISCOVERY_STATE_KEY] as AcpDiscoveryGlobalState;
  if (state.cachedEnvironment === undefined) state.cachedEnvironment = null;
  if (state.inFlightProbeIdentity === undefined) state.inFlightProbeIdentity = null;
  if (state.inFlightSessionList === undefined) state.inFlightSessionList = null;
  if (state.inFlightForceSessionList === undefined) state.inFlightForceSessionList = null;
  return state;
}

function findReusableAcpRuntime(settings: AcpSettings, opts?: { idleOnly?: boolean; requireCatalog?: boolean }): AcpRuntime | null {
  for (const runtime of runtimeMap().values()) {
    if (!runtime.isAlive() || runtime.isReplaying()) continue;
    if (!runtime.matchesSettings(settings)) continue;
    if (opts?.idleOnly && runtime.isStreaming) continue;
    if (opts?.requireCatalog && !runtime.getCatalogSnapshot()) continue;
    return runtime;
  }
  return null;
}

async function computeProbeAcpEnvironment(
  force: boolean,
  preferredCwd: string | undefined,
  settings: AcpSettings,
  binaryPath: string,
  discovery: AcpDiscoveryGlobalState,
): Promise<AcpEnvironmentStatus> {
  const version = await readInstalledAcpCliVersion(binaryPath);
  const pubSettings = toPublicAcpSettings(settings);
  if (!version) {
    return {
      installed: false,
      binaryPath,
      version: null,
      authenticated: false,
      authReason: "未找到官方 Antigravity CLI（agy）可执行文件",
      agentInfo: null,
      authMethods: [],
      models: [],
      currentModelId: null,
      thinkingLevelsByModel: {},
      currentThinkingLevel: null,
      settings: pubSettings,
    };
  }

  if (!force) {
    const warmRuntime = findReusableAcpRuntime(settings, { requireCatalog: true });
    const runtimeCatalog = warmRuntime?.getCatalogSnapshot() ?? null;
    if (warmRuntime && runtimeCatalog) {
      let verifiedLive = warmRuntime.isStreaming;
      if (!verifiedLive) {
        const listed = await warmRuntime.requestSessionListOnConnection(4_000).catch(() => null);
        verifiedLive = listed !== null;
      }
      if (verifiedLive) {
        discovery.cachedCatalog = {
          at: Date.now(),
          cwd: warmRuntime.cwd || preferredCwd || "/workspace",
          models: runtimeCatalog.models,
          currentModelId: runtimeCatalog.currentModelId,
          thinkingLevelsByModel: runtimeCatalog.thinkingLevelsByModel,
          currentThinkingLevel: runtimeCatalog.currentThinkingLevel,
        };
        return {
          installed: true,
          binaryPath,
          version,
          authenticated: true,
          authReason: null,
          agentInfo: runtimeCatalog.agentInfo,
          authMethods: runtimeCatalog.authMethods,
          models: runtimeCatalog.models,
          currentModelId: runtimeCatalog.currentModelId,
          thinkingLevelsByModel: runtimeCatalog.thinkingLevelsByModel,
          currentThinkingLevel: runtimeCatalog.currentThinkingLevel,
          settings: pubSettings,
        };
      }
    }
  }

  try {
    return await withOneShotAcpConnection(settings, async (agent, initResp) => {
      const authMethods = (initResp.authMethods ?? []).map((m) => ({
        id: m.id,
        name: m.name,
        ...(m.description ? { description: m.description } : {}),
      }));
      const agentInfo = initResp.agentInfo
        ? { name: initResp.agentInfo.name, version: initResp.agentInfo.version }
        : null;

      let authenticated = false;
      let authReason: string | null = null;
      let probeError: string | undefined;
      const cacheHit = !force && discovery.cachedCatalog && Date.now() - discovery.cachedCatalog.at < ACP_CATALOG_CACHE_TTL_MS && discovery.cachedCatalog.models.length > 0;
      let models = cacheHit ? discovery.cachedCatalog!.models : [];
      let currentModelId = cacheHit ? discovery.cachedCatalog!.currentModelId : null;
      let thinkingLevelsByModel = cacheHit ? discovery.cachedCatalog!.thinkingLevelsByModel : {};
      let currentThinkingLevel = cacheHit ? discovery.cachedCatalog!.currentThinkingLevel : null;

      if (force || models.length === 0) {
        try {
          const probeCwd = preferredCwd && existsSync(preferredCwd)
            ? preferredCwd
            : (existsSync("/workspace") ? "/workspace" : process.cwd());
          const created = await agent.request(acp.AGENT_METHODS.session_new, { cwd: probeCwd, mcpServers: [] });
          authenticated = true;
          const parsed = extractAcpSessionModelsAndModes(created);
          models = parsed.models;
          currentModelId = parsed.currentModelId;
          thinkingLevelsByModel = parsed.thinkingLevelsByModel;
          currentThinkingLevel = parsed.currentThinkingLevel;
          if (models.length > 0) {
            discovery.cachedCatalog = {
              at: Date.now(),
              cwd: probeCwd,
              models,
              currentModelId,
              thinkingLevelsByModel,
              currentThinkingLevel,
            };
          }
          await agent.request(acp.AGENT_METHODS.session_close, { sessionId: created.sessionId }).catch(() => {});
        } catch (newErr) {
          if (isAuthRequiredError(newErr)) {
            authenticated = false;
            authReason = "尚未登录 Google 账号或配置 Gemini API Key";
          } else {
            const newErrMsg = newErr instanceof Error ? newErr.message : String(newErr);
            try {
              await agent.request(acp.AGENT_METHODS.session_list, {});
              authenticated = true;
              probeError = newErrMsg;
            } catch (listErr) {
              if (isAuthRequiredError(listErr)) {
                authenticated = false;
                authReason = "尚未登录 Google 账号或配置 Gemini API Key";
              } else {
                authenticated = false;
                const listMsg = listErr instanceof Error ? listErr.message : String(listErr);
                authReason = listMsg;
                probeError = listMsg;
              }
            }
          }
        }
      } else {
        try {
          await agent.request(acp.AGENT_METHODS.session_list, {});
          authenticated = true;
        } catch (listErr) {
          if (isAuthRequiredError(listErr)) {
            authenticated = false;
            authReason = "尚未登录 Google 账号或配置 Gemini API Key";
          } else {
            authenticated = false;
            const listMsg = listErr instanceof Error ? listErr.message : String(listErr);
            authReason = listMsg;
            probeError = listMsg;
          }
        }
      }

      return {
        installed: true,
        binaryPath,
        version,
        authenticated,
        authReason,
        agentInfo,
        authMethods,
        models,
        currentModelId,
        thinkingLevelsByModel,
        currentThinkingLevel,
        settings: pubSettings,
        ...(probeError ? { error: probeError } : {}),
      };
    });
  } catch (error) {
    return {
      installed: true,
      binaryPath,
      version,
      authenticated: false,
      authReason: error instanceof Error ? error.message : String(error),
      agentInfo: null,
      authMethods: [],
      models: [],
      currentModelId: null,
      thinkingLevelsByModel: {},
      currentThinkingLevel: null,
      settings: pubSettings,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function executeAcpProbeAndCache(
  force: boolean,
  preferredCwd: string | undefined,
  settings: AcpSettings,
  binaryPath: string,
  identity: AcpEnvironmentCacheIdentity,
): Promise<AcpEnvironmentStatus> {
  const discovery = acpDiscoveryState();
  const status = await computeProbeAcpEnvironment(force, preferredCwd, settings, binaryPath, discovery);
  discovery.cachedEnvironment = { at: Date.now(), ...identity, status };
  return status;
}

async function runProbeAcpEnvironment(force = false, preferredCwd?: string): Promise<AcpEnvironmentStatus> {
  const discovery = acpDiscoveryState();
  const settings = await readAcpSettings();
  const binaryPath = resolveAcpBinaryPath(settings);
  const identity = acpEnvironmentCacheIdentity(settings, binaryPath);
  const sameIdentity = (candidate: AcpEnvironmentCacheIdentity | null) => Boolean(
    candidate && candidate.settingsKey === identity.settingsKey && candidate.binarySig === identity.binarySig,
  );
  const cached = discovery.cachedEnvironment;
  if (!force && cached && sameIdentity(cached)) {
    if (Date.now() - cached.at < acpEnvironmentCacheTtlMs(cached.status)) {
      return cached.status;
    }
    // Stale-while-revalidate: serve the last known status immediately and refresh once in the background.
    if (!discovery.inFlightProbe || !sameIdentity(discovery.inFlightProbeIdentity)) {
      const refresh = executeAcpProbeAndCache(true, preferredCwd, settings, binaryPath, identity).finally(() => {
        if (discovery.inFlightProbe === refresh) {
          discovery.inFlightProbe = null;
          discovery.inFlightProbeIdentity = null;
        }
      });
      discovery.inFlightProbe = refresh;
      discovery.inFlightProbeIdentity = identity;
      void refresh.catch(() => {});
    }
    return cached.status;
  }
  if (!force && discovery.inFlightProbe && sameIdentity(discovery.inFlightProbeIdentity)) {
    return await discovery.inFlightProbe;
  }
  const run = executeAcpProbeAndCache(force, preferredCwd, settings, binaryPath, identity).finally(() => {
    if (discovery.inFlightProbe === run) {
      discovery.inFlightProbe = null;
      discovery.inFlightProbeIdentity = null;
    }
  });
  if (!force) {
    discovery.inFlightProbe = run;
    discovery.inFlightProbeIdentity = identity;
  }
  return await run;
}

export async function probeAcpEnvironment(force = false, preferredCwd?: string): Promise<AcpEnvironmentStatus> {
  return await runProbeAcpEnvironment(force, preferredCwd);
}

export function resetAcpDiscoveryCaches(): void {
  const discovery = acpDiscoveryState();
  discovery.cachedCatalog = null;
  discovery.cachedEnvironment = null;
  discovery.cachedSessionList = null;
  discovery.inFlightProbe = null;
  discovery.inFlightProbeIdentity = null;
  discovery.inFlightSessionList = null;
  discovery.inFlightForceSessionList = null;
  invalidateAcpCliVersionCache();
}

export function invalidateAcpSessionListCache(): void {
  acpDiscoveryState().cachedSessionList = null;
}

export function getRunningAcpSessionIds(): string[] {
  const ids: string[] = [];
  for (const [id, runtime] of runtimeMap().entries()) {
    if (runtime.isStreaming) ids.push(id);
  }
  return ids;
}

export function getAcpProjectStatusSnapshot() {
  const runningIds = getRunningAcpSessionIds();
  const pending = [...runtimeMap().values()]
    .filter((runtime) => runtime.isAlive())
    .map((runtime) => ({
      sessionId: runtime.id,
      pendingRequests: runtime.getPendingProjectRequests(),
    }));
  // Same sample as statusSnapshot; a second running-ids sample in the route
  // can disagree on a run boundary and make the client reject the payload.
  return { ...getAcpProjectStatusLedger().snapshot(runningIds, pending), runningSessionIds: runningIds };
}

export async function acpModels(cwd?: string) {
  const discovery = acpDiscoveryState();
  const settings = await readAcpSettings();
  let warmCache = settings.enabled && discovery.cachedCatalog && Date.now() - discovery.cachedCatalog.at < ACP_CATALOG_CACHE_TTL_MS && discovery.cachedCatalog.models.length > 0
    ? discovery.cachedCatalog
    : null;
  if (!warmCache && settings.enabled) {
    const liveRuntime = findReusableAcpRuntime(settings, { requireCatalog: true });
    const snap = liveRuntime?.getCatalogSnapshot() ?? null;
    if (liveRuntime && snap) {
      warmCache = {
        at: Date.now(),
        cwd: liveRuntime.cwd || cwd || "/workspace",
        models: snap.models,
        currentModelId: snap.currentModelId,
        thinkingLevelsByModel: snap.thinkingLevelsByModel,
        currentThinkingLevel: snap.currentThinkingLevel,
      };
      discovery.cachedCatalog = warmCache;
    }
  }
  const status: AcpEnvironmentStatus = warmCache
    ? {
        installed: true,
        binaryPath: resolveAcpBinaryPath(settings),
        version: null,
        authenticated: true,
        authReason: null,
        agentInfo: null,
        authMethods: [],
        models: warmCache.models,
        currentModelId: warmCache.currentModelId,
        thinkingLevelsByModel: warmCache.thinkingLevelsByModel,
        currentThinkingLevel: warmCache.currentThinkingLevel,
        settings: toPublicAcpSettings(settings),
      }
    : await probeAcpEnvironment(false, cwd);
  if (status.models.length === 0) {
    if (status.error) {
      throw new AcpBridgeError(status.error, 503, "ACP_PROBE_FAILED");
    }
    if (status.authenticated) {
      throw new AcpBridgeError(status.authReason || "暂时无法获取 Antigravity 模型列表，请稍后重试", 503, "ACP_MODELS_EMPTY");
    }
  }
  const thinkingLevelsByModel = status.thinkingLevelsByModel ?? {};
  const resolvedDefault = resolveAcpModelAndThinking(
    {
      models: status.models,
      currentModelId: status.currentModelId,
      thinkingLevelsByModel,
      currentThinkingLevel: status.currentThinkingLevel ?? null,
    },
    settings.defaultModel || status.currentModelId || status.models[0]?.id || "gemini-4-neon",
  );
  const thinkingLevels: Record<string, string[]> = {};
  for (const m of status.models) {
    const levels = thinkingLevelsByModel[m.id];
    thinkingLevels[`${ACP_PROVIDER_ID}:${m.id}`] = levels && levels.length > 0 ? levels : ["off"];
  }
  const unauthenticatedReason = status.authReason || "请先在设置 → 执行引擎 → Antigravity 中完成官方认证";
  return {
    engine: "acp" as const,
    models: Object.fromEntries(status.models.map((m) => [`${ACP_PROVIDER_ID}:${m.id}`, m.name || m.id])),
    modelList: status.models.map((m) => ({
      id: m.id,
      name: m.name || m.id,
      provider: ACP_PROVIDER_ID,
      input: ["text", "image"],
    })),
    defaultModel: status.models.length > 0 ? { provider: ACP_PROVIDER_ID, modelId: resolvedDefault.baseModelId } : null,
    thinkingLevels,
    thinkingLevelMaps: {},
    thinkingLevelPins: {},
    defaultThinkingLevel: status.models.length > 0 ? resolvedDefault.thinkingLevel : "off",
    ...(!status.authenticated && status.models.length === 0
      ? {
          authRequired: true,
          authReason: unauthenticatedReason,
          modelError: unauthenticatedReason,
        }
      : {}),
  };
}

async function fetchAcpSessionsInternal(settings: AcpSettings, discovery: AcpDiscoveryGlobalState): Promise<SessionInfo[]> {
  const binaryPath = resolveAcpBinaryPath(settings);
  if (!(await readInstalledAcpCliVersion(binaryPath))) {
    return [];
  }
  try {
    const idleRuntime = findReusableAcpRuntime(settings, { idleOnly: true });
    let resp: acp.ListSessionsResponse | null = null;
    if (idleRuntime) {
      resp = await idleRuntime.requestSessionListOnConnection(4_000).catch(() => null);
    }
    if (!resp) {
      resp = await withOneShotAcpConnection(settings, async (agent) => {
        return await agent.request(acp.AGENT_METHODS.session_list, {});
      });
    }
    const journals = await readAllAcpSessionJournals().catch(() => new Map());
    const baseList = mapAcpSessionListToSessionInfo(resp?.sessions ?? []);
    const mergedById = new Map<string, SessionInfo>();
    for (const item of baseList) {
      if (findSessionDeletionTombstone(item.id)) continue;
      const rawId = decodeAcpSessionId(item.id);
      const journal = journals.get(rawId);
      if (journal) {
        const lastMetric = journal.turnMetrics.at(-1);
        const model = lastMetric?.modelId || journal.modelId;
        const thinking = lastMetric?.thinkingLevel || journal.thinkingLevel;
        mergedById.set(item.id, {
          ...item,
          ...(journal.title ? { name: journal.title } : {}),
          messageCount: Math.max(item.messageCount ?? 0, (journal.userTurns?.length ?? 0) * 2),
          ...(model ? { model: `${ACP_PROVIDER_ID}/${model}` } : {}),
          ...(thinking ? { thinkingLevel: thinking } : {}),
        });
      } else {
        mergedById.set(item.id, item);
      }
    }
    for (const [id, runtime] of runtimeMap().entries()) {
      if (findSessionDeletionTombstone(id)) continue;
      const runtimeMsgs = runtime.getMessages();
      const msgCount = runtimeMsgs.length;
      const existing = mergedById.get(id);
      if (existing) {
        mergedById.set(id, {
          ...existing,
          ...(runtime.title ? { name: runtime.title } : {}),
          messageCount: Math.max(existing.messageCount ?? 0, msgCount),
          ...(runtime.isStreaming ? { modified: new Date().toISOString() } : {}),
        });
      } else if (runtime.cwd && (runtime.isAlive() || runtime.isStreaming || msgCount > 0)) {
        const { createdIso, modifiedIso } = deriveAcpSessionTimeBounds(runtimeMsgs, runtime.isStreaming);
        const firstUser = runtimeMsgs.find((m) => m.role === "user");
        const firstText = firstUser
          ? (typeof firstUser.content === "string"
              ? firstUser.content
              : firstUser.content.filter((b) => b.type === "text").map((b) => b.text).join(" "))
          : "";
        mergedById.set(id, {
          id,
          path: id,
          cwd: runtime.cwd,
          ...(runtime.title ? { name: runtime.title } : {}),
          created: createdIso,
          modified: modifiedIso,
          messageCount: msgCount,
          firstMessage: runtime.title || firstText || "(Antigravity ACP 会话)",
        });
      }
    }
    const list = await attachSessionProjectInfo(Array.from(mergedById.values()));
    discovery.cachedSessionList = { at: Date.now(), unauthenticated: false, sessions: list };
    return list;
  } catch (err) {
    if (isAuthRequiredError(err)) {
      discovery.cachedSessionList = { at: Date.now(), unauthenticated: true, sessions: [] };
      return [];
    }
    return discovery.cachedSessionList?.sessions ?? [];
  }
}

export async function listAcpSessions(force = false): Promise<SessionInfo[]> {
  const discovery = acpDiscoveryState();
  const settings = await readAcpSettings();
  if (!settings.enabled) {
    discovery.cachedSessionList = null;
    return [];
  }
  const ttlMs = discovery.cachedSessionList?.unauthenticated ? 60_000 : 15_000;
  if (!force && discovery.cachedSessionList && Date.now() - discovery.cachedSessionList.at < ttlMs) {
    return discovery.cachedSessionList.sessions;
  }
  if (force) {
    if (discovery.inFlightForceSessionList) {
      return await discovery.inFlightForceSessionList;
    }
    const run = fetchAcpSessionsInternal(settings, discovery).finally(() => {
      if (discovery.inFlightForceSessionList === run) discovery.inFlightForceSessionList = null;
    });
    discovery.inFlightForceSessionList = run;
    return await run;
  }
  if (discovery.inFlightSessionList) {
    return await discovery.inFlightSessionList;
  }
  if (discovery.inFlightForceSessionList) {
    return await discovery.inFlightForceSessionList;
  }
  const run = fetchAcpSessionsInternal(settings, discovery).finally(() => {
    if (discovery.inFlightSessionList === run) discovery.inFlightSessionList = null;
  });
  discovery.inFlightSessionList = run;
  return await run;
}

export async function startAcpOAuthLogin(): Promise<{
  flowId: string;
  authUrl: string | null;
  output: string;
  completed: boolean;
  error: string | null;
}> {
  const previous = getActiveLoginFlow();
  if (previous && !previous.completed && !previous.child.killed) {
    previous.child.kill("SIGTERM");
  }

  const settings = await readAcpSettings();
  const binaryPath = resolveAcpBinaryPath(settings);
  if (!(await readInstalledAcpCliVersion(binaryPath))) {
    throw new AcpBridgeError("未安装官方 Antigravity CLI（agy），请先一键安装", 400, "ACP_CLI_NOT_INSTALLED");
  }
  await mkdir(settings.homeDir, { recursive: true });
  await ensureAcpSharedEnvironment({ acpHomeDir: settings.homeDir, agentDir: getAgentDir() }).catch(() => {});
  const child = spawn(binaryPath, ["acp", "--login"], {
    env: { ...process.env, HOME: settings.homeDir, PI_CODING_AGENT_DIR: getAgentDir() },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const flow: ActiveOAuthFlow = {
    id: randomUUID(),
    child,
    authUrl: null,
    outputTail: "",
    completed: false,
    success: false,
    error: null,
    createdAt: Date.now(),
  };
  setActiveLoginFlow(flow);

  const capture = (chunk: Buffer) => {
    flow.outputTail = (flow.outputTail + chunk.toString("utf8")).slice(-4000);
    const urlMatch = flow.outputTail.match(/https:\/\/accounts\.google\.com\/[^\s]+/);
    if (urlMatch) flow.authUrl = urlMatch[0];
  };
  child.on("error", (err) => {
    flow.completed = true;
    flow.success = false;
    flow.error = `无法启动 AGY 登录进程: ${err.message}`;
  });
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  child.once("exit", (code) => {
    flow.completed = true;
    flow.success = code === 0;
    if (code !== 0 && !flow.error) {
      flow.error = `登录进程退出（code=${String(code)}）`;
    }
  });

  // Wait briefly (up to 4s) for the official Google OAuth URL to appear on stdout.
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline && !flow.authUrl && !flow.completed) {
    await new Promise((r) => setTimeout(r, 120));
  }

  return {
    flowId: flow.id,
    authUrl: flow.authUrl,
    output: flow.outputTail,
    completed: flow.completed,
    error: flow.error,
  };
}

export async function submitAcpOAuthLoginCode(flowId: string, codeOrUrl: string): Promise<{
  ok: boolean;
  authenticated: boolean;
  output: string;
  error?: string;
}> {
  const flow = getActiveLoginFlow();
  if (!flow || flow.id !== flowId) {
    throw new Error("官方登录会话已过期，请重新点击获取授权链接。");
  }
  const value = codeOrUrl.trim();
  if (!value) throw new Error("请输入 Google 授权码或回调 URL");
  if (flow.completed) {
    return {
      ok: flow.success,
      authenticated: flow.success,
      output: flow.outputTail,
      ...(flow.error ? { error: flow.error } : {}),
    };
  }
  flow.child.stdin.write(value + "\n");
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !flow.completed) {
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!flow.completed) {
    flow.child.kill("SIGTERM");
    throw new Error("等待 Google 官方授权校验超时，请重试。");
  }
  resetAcpDiscoveryCaches();
  return {
    ok: flow.success,
    authenticated: flow.success,
    output: flow.outputTail,
    ...(!flow.success ? { error: flow.error || flow.outputTail || "授权未完成" } : {}),
  };
}

export async function logoutAcp(): Promise<{ ok: true }> {
  const settings = await readAcpSettings();
  try {
    await withOneShotAcpConnection(settings, async (agent) => {
      await agent.request(acp.AGENT_METHODS.logout, {}).catch(() => {});
    });
  } catch {
    // Also clear local CLI credential files below.
  }
  await clearAcpHomeAuthFiles(settings.homeDir);
  resetAcpDiscoveryCaches();
  return { ok: true };
}

export class AcpRuntime {
  readonly id: string;
  readonly rawSessionId: string;
  cwd: string;
  title: string | undefined;
  private listeners = new Set<(event: AgentEventLike) => void>();
  private child: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  private conn: acp.ClientConnection | null = null;
  private settings: AcpSettings | null = null;
  private assembler = new AcpTranscriptAssembler("gemini-4-neon");
  private availableModels: AcpModelCatalogItem[] = [];
  private availableModes: Array<{ id: string; name: string }> = [];
  private thinkingLevelsByModel: Record<string, string[]> = {};
  private compositeModelIds: Record<string, Record<string, string>> = {};
  private supportsConfigOptions = false;
  private currentModelId = "gemini-4-neon";
  private currentThinkingLevel = "high";
  private currentModeId = "default";
  private isCompacting = false;
  private compactSummaryBuffer = "";
  private running = false;
  private replaying = false;
  private connected = false;
  private lastActivityAt = Date.now();
  private readyPromise: Promise<void> | null = null;
  private pendingPermissions = new Map<string, PendingPermissionEntry>();
  private pendingElicitations = new Map<string, PendingElicitationEntry>();
  private terminals = new Map<string, AcpManagedTerminal>();
  private agentCapabilities: acp.AgentCapabilities | null = null;
  private agentInfo: { name: string; version: string } | null = null;
  private authMethods: AcpAuthMethodInfo[] = [];
  private availableCommands: AcpSlashCommandItem[] = [];
  private subagents = new Map<string, AcpSubagentSnapshot>();
  private latestContextUsage: AcpJournalContextUsage | null = null;
  private promptEntryIds = new Map<string, string>();
  private completedTurnCount = 0;
  private activeTurnStartedAt = 0;
  private activeTurnIndex = 0;
  private activeTurnUsage: AgentUsage | undefined;
  private titleLocked = false;
  private abortRequested = false;
  private steeringInterrupt = false;
  private steeringQueue: QueuedAcpPrompt[] = [];
  private followUpQueue: QueuedAcpPrompt[] = [];
  private activeRequestId: string | undefined;
  private activeTurnRunId: string | undefined;
  private handledRequestIds = new Set<string>();
  private liveSpeedTimer: ReturnType<typeof setInterval> | null = null;
  private liveSpeedPayload = "";
  private supportsNativePromptSteer = false;
  private profileMcpNames = new Set<string>();
  private profileMcpLogFile: string | null = null;
  private profileMcpChecked = false;
  private profileMcpAbort: AbortController | null = null;
  private replyOpen = false;
  private promptActivitySeq = 0;
  private lastProgressAt = 0;
  private activeTurnStartDbIdx = -1;
  private activeSteerSwap: ((next: QueuedAcpPrompt) => void) | null = null;
  private activeSilentRetire: ((outcome: { kind: "completed" | "error"; error?: string }) => void) | null = null;
  private nativeSteerDispatchTimer: ReturnType<typeof setTimeout> | null = null;
  private unsettledVerifyTimer: ReturnType<typeof setTimeout> | null = null;
  private unsettledVerifyGen = 0;
  private inactivityWatchAbort: AbortController | null = null;

  constructor(sessionId: string, cwd: string, title?: string, titleLocked = false) {
    this.id = sessionId;
    this.rawSessionId = decodeAcpSessionId(sessionId);
    this.cwd = cwd;
    this.title = title;
    this.titleLocked = titleLocked;
    this.attachPendingListeners(sessionId);
  }

  touchActivity(): void {
    this.lastActivityAt = Date.now();
  }

  getLastActivityAt(): number {
    return this.lastActivityAt;
  }

  isIdleDisposable(): boolean {
    return !this.running
      && !this.replaying
      && !this.readyPromise
      && this.pendingPermissions.size === 0
      && this.pendingElicitations.size === 0;
  }

  attachPendingListeners(sessionId: string): void {
    const pending = pendingEventListenersMap().get(sessionId);
    if (!pending || pending.size === 0) return;
    for (const listener of pending) {
      this.listeners.add(listener);
    }
  }

  get isStreaming(): boolean {
    return this.running;
  }

  get streamingMessage(): unknown {
    return this.assembler.activeAssistant;
  }

  isAlive(): boolean {
    return Boolean(this.connected && this.conn && this.child && !this.child.killed);
  }

  isRunning(): boolean {
    return this.running;
  }

  isReplaying(): boolean {
    return this.replaying;
  }

  matchesSettings(settings: AcpSettings): boolean {
    if (!this.settings) return false;
    return (
      resolveAcpBinaryPath(this.settings) === resolveAcpBinaryPath(settings)
      && this.settings.homeDir === settings.homeDir
      && (this.settings.apiKey ?? "") === (settings.apiKey ?? "")
    );
  }

  getCatalogSnapshot(): {
    models: AcpModelCatalogItem[];
    currentModelId: string | null;
    thinkingLevelsByModel: Record<string, string[]>;
    currentThinkingLevel: string | null;
    agentInfo: { name: string; version: string } | null;
    authMethods: AcpAuthMethodInfo[];
  } | null {
    if (this.availableModels.length === 0) return null;
    return {
      models: [...this.availableModels],
      currentModelId: this.currentModelId || null,
      thinkingLevelsByModel: { ...this.thinkingLevelsByModel },
      currentThinkingLevel: this.currentThinkingLevel || null,
      agentInfo: this.agentInfo,
      authMethods: [...this.authMethods],
    };
  }

  async requestSessionListOnConnection(timeoutMs = 4_000): Promise<acp.ListSessionsResponse | null> {
    const conn = this.conn;
    if (!conn || !this.isAlive() || this.replaying) return null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const req = conn.agent.request(acp.AGENT_METHODS.session_list, {});
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      });
      return await Promise.race([req, timeout]);
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  getCurrentTaskTiming(): TaskTiming | null {
    if (!this.running || this.activeTurnStartedAt <= 0) return null;
    const taskId = this.activeTurnRunId || this.activeRequestId;
    if (!taskId) return null;
    return createTaskTiming(this.activeTurnStartedAt, {
      taskId,
      ...(this.activeRequestId ? { requestId: this.activeRequestId } : {}),
    });
  }

  getMessages(): AgentMessage[] {
    return [...this.assembler.messages];
  }

  getSettledMessages(): AgentMessage[] {
    const msgs = this.assembler.messages;
    const active = this.assembler.activeAssistant;
    if (!this.running || !active) return [...msgs];
    const activeIdx = msgs.lastIndexOf(active);
    if (activeIdx < 0) return [...msgs];
    return [...msgs.slice(0, activeIdx), ...msgs.slice(activeIdx + 1)];
  }

  hasPersistedUserText(text: string): boolean {
    const normalized = normalizeAcpPromptText(text);
    if (!normalized) return false;
    return this.assembler.messages.some((m) => {
      if (m.role !== "user") return false;
      const body = typeof m.content === "string"
        ? m.content
        : m.content.filter((b) => b.type === "text").map((b) => b.text).join(" ");
      return normalizeAcpPromptText(body) === normalized;
    });
  }

  hasPersistedUserRequest(requestId?: string, text?: string): boolean {
    if (requestId) {
      return this.promptEntryIds.has(requestId);
    }
    return text ? this.hasPersistedUserText(text) : false;
  }

  getPromptEntryIds(): Record<string, string> {
    return Object.fromEntries(this.promptEntryIds.entries());
  }

  canFork(): boolean {
    const caps = this.agentCapabilities as { sessionCapabilities?: { fork?: unknown }; session_capabilities?: { fork?: unknown } } | null;
    return Boolean(caps?.sessionCapabilities?.fork || caps?.session_capabilities?.fork);
  }

  getSubagents(): AcpSubagentSnapshot[] {
    return Array.from(this.subagents.values());
  }

  getAvailableCommands(): AcpSlashCommandItem[] {
    return [...this.availableCommands];
  }

  getPendingExtensionUiRequests(): AgentEventLike[] {
    return [
      ...Array.from(this.pendingPermissions.values()).map((entry) => entry.uiRequest as unknown as AgentEventLike),
      ...Array.from(this.pendingElicitations.values()).map((entry) => entry.uiRequest as unknown as AgentEventLike),
    ];
  }

  getPendingProjectRequests(): Array<{ id: string; method: string }> {
    return [
      ...Array.from(this.pendingPermissions.values()).map((entry) => ({
        id: entry.requestId,
        method: entry.uiRequest.method || "select",
      })),
      ...Array.from(this.pendingElicitations.values()).map((entry) => ({
        id: entry.requestId,
        method: entry.uiRequest.method || "input",
      })),
    ];
  }

  private applyExtractedCatalog(parsed: AcpSessionModesAndModels): void {
    if (parsed.models.length > 0) this.availableModels = parsed.models;
    if (parsed.modes.length > 0) this.availableModes = parsed.modes;
    if (Object.keys(parsed.thinkingLevelsByModel).length > 0) {
      this.thinkingLevelsByModel = { ...this.thinkingLevelsByModel, ...parsed.thinkingLevelsByModel };
    }
    if (Object.keys(parsed.compositeModelIds).length > 0) {
      this.compositeModelIds = { ...this.compositeModelIds, ...parsed.compositeModelIds };
    }
    if (parsed.supportsConfigOptions) this.supportsConfigOptions = true;
    if (parsed.currentModelId) {
      this.currentModelId = parsed.currentModelId;
      this.assembler.setModelId(this.currentModelId);
    }
    if (parsed.currentThinkingLevel) {
      this.currentThinkingLevel = parsed.currentThinkingLevel;
    }
    if (parsed.currentModeId) this.currentModeId = parsed.currentModeId;
  }

  private syncFromConfigOptionsPayload(payload: unknown): void {
    const cfg = extractAcpConfigOptions(payload);
    if (!cfg.supportsConfigOptions) return;
    this.supportsConfigOptions = true;
    if (cfg.models && cfg.models.length > 0) this.availableModels = cfg.models;
    if (cfg.currentModelId) {
      this.currentModelId = cfg.currentModelId;
      this.assembler.setModelId(this.currentModelId);
    }
    if (cfg.hasThoughtLevelOption && cfg.thinkingLevels && cfg.thinkingLevels.length > 0) {
      this.thinkingLevelsByModel[this.currentModelId] = cfg.thinkingLevels;
      if (cfg.currentThinkingLevel) this.currentThinkingLevel = cfg.currentThinkingLevel;
    } else if (cfg.models !== null && !cfg.hasThoughtLevelOption) {
      this.thinkingLevelsByModel[this.currentModelId] = ["off"];
      this.currentThinkingLevel = "off";
    }
    if (cfg.modes && cfg.modes.length > 0) this.availableModes = cfg.modes;
    if (cfg.currentModeId) this.currentModeId = cfg.currentModeId;
  }

  private async applyModelOnConnection(conn: acp.ClientConnection, sessionId: string, requestedModelId: string): Promise<void> {
    const resolved = resolveAcpModelAndThinking(
      {
        models: this.availableModels,
        currentModelId: this.currentModelId,
        thinkingLevelsByModel: this.thinkingLevelsByModel,
        compositeModelIds: this.compositeModelIds,
        currentThinkingLevel: this.currentThinkingLevel,
      },
      requestedModelId,
    );
    if (this.supportsConfigOptions) {
      const resp = await conn.agent.request("session/set_config_option", {
        sessionId,
        configId: "model",
        value: resolved.baseModelId,
      });
      this.syncFromConfigOptionsPayload(resp);
      if (resolved.implicitThinkingLevel) {
        const supported = this.thinkingLevelsByModel[this.currentModelId] ?? ["off"];
        const clamped = clampModelThinkingLevel(resolved.implicitThinkingLevel, supported);
        if (clamped && clamped !== "off" && supported.includes(clamped)) {
          const tResp = await conn.agent.request("session/set_config_option", {
            sessionId,
            configId: "thought_level",
            value: clamped,
          });
          this.syncFromConfigOptionsPayload(tResp);
        }
      }
      return;
    }
    await conn.agent.request("session/set_model", {
      sessionId,
      modelId: resolved.compositeModelId || requestedModelId,
    });
    this.currentModelId = resolved.baseModelId;
    this.currentThinkingLevel = resolved.thinkingLevel;
    this.assembler.setModelId(this.currentModelId);
  }

  private async applyThinkingOnConnection(conn: acp.ClientConnection, sessionId: string, requestedLevel: string): Promise<void> {
    const supported = this.thinkingLevelsByModel[this.currentModelId] ?? ["off"];
    const normalized = requestedLevel.trim().toLowerCase();
    if (!supported.length || (supported.length === 1 && supported[0] === "off")) {
      this.currentThinkingLevel = "off";
      return;
    }
    const targetLevel = normalized === "auto"
      ? (supported.includes("high") ? "high" : supported[0])
      : (clampModelThinkingLevel(normalized as ModelThinkingLevel, supported) ?? supported[0]);
    if (!targetLevel) {
      this.currentThinkingLevel = supported[0] ?? "off";
      return;
    }
    if (targetLevel === "off" && !supported.includes("off")) {
      this.currentThinkingLevel = supported[0] ?? "off";
      return;
    }
    if (this.supportsConfigOptions) {
      const resp = await conn.agent.request("session/set_config_option", {
        sessionId,
        configId: "thought_level",
        value: targetLevel,
      });
      this.syncFromConfigOptionsPayload(resp);
      return;
    }
    const compositeId = this.compositeModelIds[this.currentModelId]?.[targetLevel] ?? this.currentModelId;
    await conn.agent.request("session/set_model", { sessionId, modelId: compositeId });
    this.currentThinkingLevel = targetLevel;
  }

  getSessionSettingsEvent(): AgentEventLike {
    return {
      type: "session_settings",
      sessionId: this.id,
      model: { provider: ACP_PROVIDER_ID, id: this.currentModelId },
      thinkingLevel: this.currentThinkingLevel || "off",
      modeId: this.currentModeId || "default",
      availableModes: this.availableModes.length > 0 ? this.availableModes : [...DEFAULT_ACP_MODES],
    };
  }

  getContextUsage(): AcpJournalContextUsage | null {
    if (this.latestContextUsage) return this.latestContextUsage;
    const stats = this.buildSessionStats();
    const total = stats.tokens.input + stats.tokens.cacheRead + stats.tokens.output;
    if (total <= 0) return null;
    const contextWindow = resolveAcpModelContextWindow(this.currentModelId);
    return {
      tokens: total,
      contextWindow,
      percent: Math.max(0, Math.min(100, (total / contextWindow) * 100)),
    };
  }

  getState() {
    return {
      sessionId: this.id,
      cwd: this.cwd,
      sessionName: this.title,
      isStreaming: this.running,
      isCompacting: this.isCompacting,
      taskTiming: this.getCurrentTaskTiming(),
      model: { provider: ACP_PROVIDER_ID, id: this.currentModelId, modelId: this.currentModelId },
      thinkingLevel: this.currentThinkingLevel || "off",
      modeId: this.currentModeId || "default",
      autoCompactionEnabled: false,
      contextUsage: this.getContextUsage(),
      queuedMessages: this.getQueuedMessages(),
      availableModels: this.availableModels,
      availableModes: this.availableModes.length > 0 ? this.availableModes : [...DEFAULT_ACP_MODES],
    };
  }

  buildSessionStats() {
    const base = mergeSessionStats(undefined, [], this.assembler.messages, {
      resolveRate: (model) => resolveAcpPricingRate(model),
    });
    if (this.running && this.activeTurnUsage && !this.assembler.activeAssistant?.usage) {
      const live = enrichAcpUsageWithCost(this.activeTurnUsage, this.currentModelId);
      const liveTotal = (live.input ?? 0) + (live.output ?? 0) + (live.cacheRead ?? 0) + (live.cacheWrite ?? 0);
      if (liveTotal > 0) {
        return {
          ...base,
          tokens: {
            input: base.tokens.input + (live.input ?? 0),
            output: base.tokens.output + (live.output ?? 0),
            cacheRead: base.tokens.cacheRead + (live.cacheRead ?? 0),
            cacheWrite: base.tokens.cacheWrite + (live.cacheWrite ?? 0),
            total: base.tokens.total + liveTotal,
          },
          cost: base.cost + (live.cost?.total ?? 0),
        };
      }
    }
    return base;
  }

  buildSessionUsageSnapshot() {
    const stats = this.buildSessionStats();
    return {
      contextUsage: this.getContextUsage(),
      tokens: stats.tokens.total > 0 ? stats.tokens : null,
    };
  }

  getQueuedMessages() {
    return {
      steering: this.steeringQueue.map((item) => item.text),
      followUp: this.followUpQueue.map((item) => item.text),
      requestIds: {
        steering: this.steeringQueue.map((item) => item.requestId ?? null),
        followUp: this.followUpQueue.map((item) => item.requestId ?? null),
      },
      queueTokens: {
        steering: this.steeringQueue.map((item) => item.id),
        followUp: this.followUpQueue.map((item) => item.id),
      },
    };
  }

  clientQueuedMessages() {
    return this.getQueuedMessages();
  }

  refreshSettings(next: AcpSettings): void {
    this.settings = next;
  }

  private emitQueueUpdate(): void {
    this.emit({ type: "queue_update", ...this.getQueuedMessages() });
  }

  private allQueuedItems(): QueuedAcpPrompt[] {
    return [...this.steeringQueue, ...this.followUpQueue];
  }

  private findQueuedItem(command: Record<string, unknown>): { list: QueuedAcpPrompt[]; listIndex: number; item: QueuedAcpPrompt } | null {
    const token = typeof command.token === "string" && command.token.trim() ? command.token.trim() : null;
    const reqId = typeof command.requestId === "string" && command.requestId.trim() ? command.requestId.trim() : null;
    if (token) {
      const si = this.steeringQueue.findIndex((i) => i.id === token);
      if (si >= 0) return { list: this.steeringQueue, listIndex: si, item: this.steeringQueue[si] };
      const fi = this.followUpQueue.findIndex((i) => i.id === token);
      if (fi >= 0) return { list: this.followUpQueue, listIndex: fi, item: this.followUpQueue[fi] };
    }
    if (reqId) {
      const si = this.steeringQueue.findIndex((i) => i.requestId === reqId);
      if (si >= 0) return { list: this.steeringQueue, listIndex: si, item: this.steeringQueue[si] };
      const fi = this.followUpQueue.findIndex((i) => i.requestId === reqId);
      if (fi >= 0) return { list: this.followUpQueue, listIndex: fi, item: this.followUpQueue[fi] };
    }
    const idx = typeof command.index === "number" && Number.isInteger(command.index) ? command.index : -1;
    if (idx >= 0) {
      if (idx < this.steeringQueue.length) {
        return { list: this.steeringQueue, listIndex: idx, item: this.steeringQueue[idx] };
      }
      const fi = idx - this.steeringQueue.length;
      if (fi >= 0 && fi < this.followUpQueue.length) {
        return { list: this.followUpQueue, listIndex: fi, item: this.followUpQueue[fi] };
      }
    }
    return null;
  }

  /**
   * Live speed metrics for the running turn: the ACP CLI writes per-step rows
   * (timestamps + real provider token counts) into its SQLite conversation DB
   * as each step finishes. Poll it while a turn is running and push the turn's
   * authoritative decode/generation numbers to the client so the live badge
   * never falls back to char-estimated output tokens.
   */
  private stopLiveSpeedPolling(emitReset = false): void {
    if (this.liveSpeedTimer) {
      clearInterval(this.liveSpeedTimer);
      this.liveSpeedTimer = null;
    }
    this.liveSpeedPayload = "";
    if (emitReset) this.emit({ type: "turn_speed_metrics", turnIndex: this.activeTurnIndex, metrics: null });
  }

  private clearNativeSteerTimer(): void {
    if (this.nativeSteerDispatchTimer) {
      clearTimeout(this.nativeSteerDispatchTimer);
      this.nativeSteerDispatchTimer = null;
    }
  }

  private cancelUnsettledReplyVerification(): void {
    this.unsettledVerifyGen += 1;
    if (this.unsettledVerifyTimer) {
      clearTimeout(this.unsettledVerifyTimer);
      this.unsettledVerifyTimer = null;
    }
  }

  private stopInactivityWatchdog(): void {
    if (this.inactivityWatchAbort) {
      this.inactivityWatchAbort.abort();
      this.inactivityWatchAbort = null;
    }
  }

  private hasInProgressTools(): boolean {
    for (const msg of this.assembler.messages) {
      if (msg.role === "toolResult" && (msg as { inProgress?: unknown }).inProgress === true) {
        return true;
      }
    }
    return false;
  }

  private scheduleNativePromptSteerIfQueued(): void {
    if (!this.running || !this.supportsNativePromptSteer || this.abortRequested) return;
    if (this.pendingPermissions.size > 0 || this.pendingElicitations.size > 0) return;
    if (this.steeringQueue.length === 0 || !this.activeSteerSwap) return;
    if (this.nativeSteerDispatchTimer) return;
    // 5ms micro-window preserves synchronous Queue v2 RPCs (promote -> recall_all)
    // while feeling instantaneous and avoiding session/cancel subagent kills.
    this.nativeSteerDispatchTimer = setTimeout(() => {
      this.nativeSteerDispatchTimer = null;
      if (!this.running || !this.supportsNativePromptSteer || this.abortRequested) return;
      if (this.pendingPermissions.size > 0 || this.pendingElicitations.size > 0) return;
      if (this.steeringQueue.length === 0 || !this.activeSteerSwap) return;
      const nextSteer = this.steeringQueue.shift()!;
      this.emitQueueUpdate();
      const swap = this.activeSteerSwap;
      this.activeSteerSwap = null;
      this.cancelUnsettledReplyVerification();
      swap(nextSteer);
    }, 5);
  }

  /**
   * Ported from T3 Code (adapter.ts:11859 + AntigravityTurnOutcome.ts):
   * After usage_update closes a reply, if session/prompt stays silent for 10s
   * with no new activity/tools/permissions, inspect Cortex SQLite read-only to
   * confirm plannerFinal (step_type=15, status=3) or step_type=17 error and
   * cleanly retire the hung RPC + recycle agy child.
   */
  private scheduleUnsettledReplyVerification(): void {
    this.cancelUnsettledReplyVerification();
    if (!this.running || this.abortRequested || this.replyOpen || !this.activeSilentRetire) return;
    if (this.steeringQueue.length > 0) return;
    if (this.pendingPermissions.size > 0 || this.pendingElicitations.size > 0) return;
    if (this.hasInProgressTools()) return;
    const homeDir = this.settings?.homeDir;
    if (!homeDir) return;

    const gen = this.unsettledVerifyGen;
    const capturedActivitySeq = this.promptActivitySeq;
    const capturedStartIdx = this.activeTurnStartDbIdx;
    const delayMs = resolveAcpSilentVerifyMs();

    this.unsettledVerifyTimer = setTimeout(() => {
      this.unsettledVerifyTimer = null;
      if (gen !== this.unsettledVerifyGen) return;
      if (!this.running || this.abortRequested || this.replyOpen || !this.activeSilentRetire) return;
      if (this.promptActivitySeq !== capturedActivitySeq) return;
      if (this.steeringQueue.length > 0) return;
      if (this.pendingPermissions.size > 0 || this.pendingElicitations.size > 0) return;
      if (this.hasInProgressTools()) return;

      const outcome = readAcpConversationDbOutcomeAfter(homeDir, this.rawSessionId, capturedStartIdx);
      if (!outcome) return;
      if (outcome.stepError) {
        const retire = this.activeSilentRetire;
        this.activeSilentRetire = null;
        retire({ kind: "error", error: outcome.stepError.message });
      } else if (outcome.plannerFinal) {
        const retire = this.activeSilentRetire;
        this.activeSilentRetire = null;
        retire({ kind: "completed" });
      }
    }, delayMs);
    const t = this.unsettledVerifyTimer as unknown as { unref?: () => void };
    if (typeof t.unref === "function") t.unref();
  }

  /**
   * Ported from T3 Code (adapter.ts:11979): 15-minute prompt inactivity watchdog
   * using 60s sleep slices with 10s host-sleep tolerance.
   */
  private startInactivityWatchdog(startDbIdx: number): void {
    this.stopInactivityWatchdog();
    const ctrl = new AbortController();
    this.inactivityWatchAbort = ctrl;
    this.lastProgressAt = Date.now();
    const timeoutMs = resolveAcpInactivityTimeoutMs();
    const sliceMs = Math.min(ACP_PROMPT_INACTIVITY_SLICE_MS, Math.max(50, Math.floor(timeoutMs / 2)));

    void (async () => {
      while (!ctrl.signal.aborted && this.running && this.activeSilentRetire) {
        const tBefore = Date.now();
        await new Promise<void>((resolveSleep) => {
          const timer = setTimeout(resolveSleep, sliceMs);
          const unrefable = timer as unknown as { unref?: () => void };
          if (typeof unrefable.unref === "function") unrefable.unref();
          const onAbort = () => {
            clearTimeout(timer);
            resolveSleep();
          };
          ctrl.signal.addEventListener("abort", onAbort, { once: true });
        });
        if (ctrl.signal.aborted || !this.running || !this.activeSilentRetire) return;
        const elapsedSlice = Date.now() - tBefore;
        if (elapsedSlice > sliceMs + ACP_HOST_SLEEP_TOLERANCE_MS) {
          this.lastProgressAt = Date.now();
          continue;
        }
        if (this.pendingPermissions.size > 0 || this.pendingElicitations.size > 0 || this.hasInProgressTools()) {
          this.lastProgressAt = Date.now();
          continue;
        }
        if (Date.now() - this.lastProgressAt < timeoutMs) continue;

        const homeDir = this.settings?.homeDir;
        const outcome = homeDir ? readAcpConversationDbOutcomeAfter(homeDir, this.rawSessionId, startDbIdx) : null;
        const retire = this.activeSilentRetire;
        this.activeSilentRetire = null;
        if (!retire) return;
        if (outcome?.plannerFinal) {
          retire({ kind: "completed" });
        } else if (outcome?.stepError) {
          retire({ kind: "error", error: outcome.stepError.message });
        } else {
          retire({ kind: "error", error: "Antigravity 会话超过 15 分钟无响应，已自动结束并准备重建连接。" });
        }
        return;
      }
    })();
  }

  private async recycleConnectionAfterSilentRetire(): Promise<void> {
    const oldConn = this.conn;
    const oldChild = this.child;
    this.connected = false;
    this.conn = null;
    this.child = null;
    this.profileMcpChecked = false;
    try { oldConn?.close(); } catch {}
    if (oldChild && !oldChild.killed) {
      try { oldChild.kill("SIGTERM"); } catch {}
    }
    this.cleanupProfileMcpLogFile();
  }

  private cleanupProfileMcpLogFile(): void {
    const file = this.profileMcpLogFile;
    this.profileMcpLogFile = null;
    if (file) {
      void rm(file, { force: true }).catch(() => {});
    }
  }

  private startLiveSpeedPolling(turnIndex: number): void {
    this.stopLiveSpeedPolling(false);
    const homeDir = this.settings?.homeDir;
    if (!homeDir) return;
    this.emit({ type: "turn_speed_metrics", turnIndex, metrics: null });
    const poll = () => {
      if (!this.running || this.activeTurnIndex !== turnIndex) return;
      let turn: AcpDbTurnUsage | undefined;
      try {
        turn = readAcpConversationDbUsage(homeDir, this.rawSessionId)?.turns.find((t) => t.turnIndex === turnIndex);
      } catch {
        return;
      }
      if (!turn) return;
      const outputTokens = turn.usage?.output;
      const metrics = {
        ...(typeof outputTokens === "number" && outputTokens > 0 ? { outputTokens } : {}),
        ...(turn.generationDurationMs ? { generationDurationMs: turn.generationDurationMs } : {}),
        ...(turn.decodeDurationMs ? { decodeDurationMs: turn.decodeDurationMs } : {}),
        ...(turn.decodeOutputTokens ? { decodeOutputTokens: turn.decodeOutputTokens } : {}),
        ...(turn.ttftMs ? { ttftMs: turn.ttftMs } : {}),
        ...(turn.generationStepCount ? { generationStepCount: turn.generationStepCount } : {}),
      };
      if (Object.keys(metrics).length === 0) return;
      const payload = JSON.stringify(metrics);
      if (payload === this.liveSpeedPayload) return;
      this.liveSpeedPayload = payload;
      this.emit({ type: "turn_speed_metrics", turnIndex, metrics });
    };
    this.liveSpeedTimer = setInterval(poll, 1000);
    const timer = this.liveSpeedTimer as unknown as { unref?: () => void };
    if (typeof timer.unref === "function") timer.unref();
    poll();
  }

  private startPromptLoop(initial: { text: string; images: Array<{ mimeType: string; data: string }>; requestId?: string }): void {
    const initialRunId = getAcpProjectStatusLedger().begin(this.id);
    const initialStartedAt = Date.now();
    this.running = true;
    this.abortRequested = false;
    this.steeringInterrupt = false;
    this.activeRequestId = initial.requestId;
    this.activeTurnRunId = initialRunId;
    this.activeTurnStartedAt = initialStartedAt;
    const initialTiming = this.getCurrentTaskTiming();
    this.emit({ type: "agent_start", ...(initialTiming ? { taskTiming: initialTiming } : {}) });

    void (async () => {
      let current: { text: string; images: Array<{ mimeType: string; data: string }>; requestId?: string } | null = initial;
      let lastRequestId = initial.requestId;
      let isFirstTurn = true;
      const batchStartedAt = initialStartedAt;
      let batchTaskCount = 0;
      let batchFailedCount = 0;
      let batchLastRunId = initialRunId;
      let batchLastStatus: "completed" | "failed" = "completed";
      let batchLastStopReason = "stop";
      let batchSuppressedByAbort = false;
      try {
        while (current) {
          this.activeRequestId = current.requestId;
          lastRequestId = current.requestId ?? lastRequestId;
          this.steeringInterrupt = false;
          const turnRunId = isFirstTurn ? initialRunId : getAcpProjectStatusLedger().begin(this.id);
          this.activeTurnRunId = turnRunId;
          const turnIndex = this.completedTurnCount;
          const turnStartedAt = isFirstTurn ? initialStartedAt : Date.now();
          isFirstTurn = false;
          this.activeTurnIndex = turnIndex;
          this.activeTurnStartedAt = turnStartedAt;
          this.activeTurnUsage = undefined;
          const blocks: acp.ContentBlock[] = [];
          if (current.text) blocks.push({ type: "text", text: current.text });
          for (const img of current.images) {
            blocks.push({ type: "image", mimeType: img.mimeType, data: img.data });
          }
          const userEntryIndex = this.assembler.messages.length;
          const userEntryId = `acp-${userEntryIndex}`;
          if (current.requestId) this.promptEntryIds.set(current.requestId, userEntryId);
          for (const ev of this.assembler.beginUserTurn(current.text, current.images, true, {
            requestId: current.requestId,
            entryId: userEntryId,
            queuedMessages: this.getQueuedMessages(),
            timestamp: turnStartedAt,
          })) {
            this.emit(ev);
          }
          // Persist text/images to the ACP sidecar journal BEFORE committing
          // prompt-delivery (commit drops command.images from durable store).
          await recordAcpUserTurn(this.rawSessionId, this.cwd, {
            turnIndex,
            ...(current.requestId ? { requestId: current.requestId } : {}),
            text: current.text,
            ...(current.images.length > 0 ? { images: current.images } : {}),
            timestamp: turnStartedAt,
          });
          if (current.requestId) {
            await commitPromptDelivery(this.id, current.requestId, { handled: true }).catch(() => {});
          }
          this.startLiveSpeedPolling(turnIndex);

          // T3 Code Phase-2: wait once per agy child for profile MCPs to reach terminal state before turn 1.
          if (!this.profileMcpChecked && this.profileMcpLogFile && this.profileMcpNames.size > 0) {
            this.profileMcpChecked = true;
            const mcpAbort = new AbortController();
            this.profileMcpAbort = mcpAbort;
            await waitForAcpProfileMcpServersReady({
              logFile: this.profileMcpLogFile,
              profileMcpNames: this.profileMcpNames,
              signal: mcpAbort.signal,
            }).catch(() => false);
            if (this.profileMcpAbort === mcpAbort) this.profileMcpAbort = null;
            if (this.abortRequested || !this.conn) {
              batchSuppressedByAbort = true;
              current = null;
              break;
            }
          }

          const homeDirAtStart = this.settings?.homeDir;
          this.activeTurnStartDbIdx = homeDirAtStart
            ? readAcpConversationDbMaxStepIdx(homeDirAtStart, this.rawSessionId)
            : -1;
          this.replyOpen = true;
          this.lastProgressAt = Date.now();
          this.cancelUnsettledReplyVerification();

          let nativeSteerNext: QueuedAcpPrompt | null = null;
          let silentRetireOutcome: { kind: "completed" | "error"; error?: string } | null = null;
          let recycleConnection = false;

          const steerSwapPromise = new Promise<{ kind: "native_steer"; next: QueuedAcpPrompt }>((resolveSwap) => {
            this.activeSteerSwap = (next) => resolveSwap({ kind: "native_steer", next });
          });
          const silentRetirePromise = new Promise<{ kind: "silent_retire"; outcome: { kind: "completed" | "error"; error?: string } }>((resolveRetire) => {
            this.activeSilentRetire = (outcome) => resolveRetire({ kind: "silent_retire", outcome });
          });
          this.startInactivityWatchdog(this.activeTurnStartDbIdx);
          if (this.supportsNativePromptSteer && this.steeringQueue.length > 0) {
            this.scheduleNativePromptSteerIfQueued();
          }

          const sendPromptWithBusyRetry = async (): Promise<acp.PromptResponse> => {
            let attempt = 0;
            while (true) {
              try {
                return await this.conn!.agent.request(acp.AGENT_METHODS.session_prompt, {
                  sessionId: this.rawSessionId,
                  prompt: blocks,
                });
              } catch (promptErr) {
                const msg = promptErr instanceof Error ? promptErr.message : String(promptErr);
                if (!this.abortRequested && this.conn && /^Agent is already processing/i.test(msg) && attempt < ACP_BUSY_PROMPT_MAX_RETRIES) {
                  attempt += 1;
                  await new Promise((r) => setTimeout(r, ACP_BUSY_PROMPT_RETRY_MS));
                  continue;
                }
                throw promptErr;
              }
            }
          };

          try {
            const wirePromise = sendPromptWithBusyRetry();
            const raced = await Promise.race([
              wirePromise.then((resp) => ({ kind: "wire" as const, resp })),
              steerSwapPromise,
              silentRetirePromise,
            ]);
            this.activeSteerSwap = null;
            this.activeSilentRetire = null;
            this.clearNativeSteerTimer();
            this.cancelUnsettledReplyVerification();
            this.stopInactivityWatchdog();

            let resp: acp.PromptResponse;
            let isNativeSteerSwitch = false;
            if (raced.kind === "native_steer") {
              isNativeSteerSwitch = true;
              nativeSteerNext = raced.next;
              // Superseded prompt: still harvest late usage, ignore stopReason/errors.
              void wirePromise.then(
                (lateResp) => {
                  const lateUsage = extractAcpPromptUsage(lateResp);
                  if (lateUsage && !this.activeTurnUsage) {
                    this.activeTurnUsage = enrichAcpUsageWithCost(lateUsage, this.currentModelId);
                  }
                },
                () => {},
              );
              resp = { stopReason: "end_turn" } as acp.PromptResponse;
            } else if (raced.kind === "silent_retire") {
              silentRetireOutcome = raced.outcome;
              recycleConnection = true;
              void wirePromise.catch(() => {});
              resp = { stopReason: raced.outcome.kind === "error" ? "error" : "end_turn" } as unknown as acp.PromptResponse;
            } else {
              resp = raced.resp;
            }

            if (this.activeTurnRunId === turnRunId) {
              const isSteerSwitch = isNativeSteerSwitch || (this.steeringInterrupt && !this.abortRequested);
              const rawExtractedUsage = extractAcpPromptUsage(resp) ?? this.activeTurnUsage;
              const extractedUsage = rawExtractedUsage
                ? enrichAcpUsageWithCost(rawExtractedUsage, this.currentModelId)
                : undefined;
              this.activeTurnUsage = undefined;
              const homeDirForSpeed = this.settings?.homeDir;
              const dbTurn = homeDirForSpeed
                ? readAcpConversationDbUsage(homeDirForSpeed, this.rawSessionId)?.turns.find((t) => t.turnIndex === turnIndex)
                : undefined;
              const speedMetrics = dbTurn
                ? {
                    ...(dbTurn.generationDurationMs ? { generationDurationMs: dbTurn.generationDurationMs } : {}),
                    ...(dbTurn.decodeDurationMs ? { decodeDurationMs: dbTurn.decodeDurationMs } : {}),
                    ...(dbTurn.decodeOutputTokens ? { decodeOutputTokens: dbTurn.decodeOutputTokens } : {}),
                    ...(dbTurn.ttftMs ? { ttftMs: dbTurn.ttftMs } : {}),
                    ...(dbTurn.generationStepCount ? { generationStepCount: dbTurn.generationStepCount } : {}),
                  }
                : undefined;
              // Ported from T3 Code (AntigravityTurnOutcome.ts): agy acp can return
              // end_turn with empty assistant reply when Cortex recorded step_type=17 error.
              let hiddenTurnError: string | undefined = silentRetireOutcome?.kind === "error"
                ? silentRetireOutcome.error
                : undefined;
              if (!hiddenTurnError && !isSteerSwitch && !this.abortRequested && resp.stopReason === "end_turn" && homeDirForSpeed) {
                const stepErr = readAcpConversationDbLastStepError(homeDirForSpeed, this.rawSessionId, this.activeTurnStartDbIdx);
                if (stepErr) hiddenTurnError = stepErr.message;
              }
              for (const ev of this.assembler.finalizeTurn(
                hiddenTurnError ? "error" : (isSteerSwitch ? "end_turn" : resp.stopReason),
                extractedUsage,
                hiddenTurnError,
                true,
                { steered: isSteerSwitch, ...(speedMetrics ? { speedMetrics } : {}) },
              )) {
                this.emit(ev);
              }
              const turnCompletedAt = Date.now();
              this.completedTurnCount = turnIndex + 1;
              const ctxUsage = this.getContextUsage();
              if (extractedUsage || ctxUsage) {
                this.emit({ type: "session_usage", sessionId: this.id, usage: this.buildSessionUsageSnapshot() });
              }
              void recordAcpTurnMetrics(this.rawSessionId, this.cwd, {
                turnIndex,
                modelId: this.currentModelId,
                thinkingLevel: this.currentThinkingLevel,
                ...(extractedUsage ? { usage: extractedUsage } : {}),
                ...(ctxUsage ? { contextUsage: ctxUsage } : {}),
                startedAt: turnStartedAt,
                completedAt: turnCompletedAt,
                ...(speedMetrics ?? {}),
              }).then(() => this.persistTranscriptSnapshot());
              const normStop = hiddenTurnError
                ? "error"
                : isSteerSwitch
                  ? "stop"
                  : normalizeAcpStopReason(resp.stopReason);
              if (!isSteerSwitch) {
                batchTaskCount += 1;
                batchLastRunId = turnRunId;
                if (normStop === "error") {
                  batchFailedCount += 1;
                  batchLastStatus = "failed";
                  batchLastStopReason = normStop;
                } else {
                  batchLastStatus = batchFailedCount > 0 ? "failed" : "completed";
                  batchLastStopReason = normStop;
                }
              }
              const settledMessages = this.assembler.messages;
              const lastMsgIdx = settledMessages.length - 1;
              const terminalEntryId = lastMsgIdx >= 0 && settledMessages[lastMsgIdx]?.role === "assistant"
                ? `acp-${lastMsgIdx}`
                : undefined;
              getAcpProjectStatusLedger().finish(
                this.id,
                normStop,
                isSteerSwitch,
                turnRunId,
                terminalEntryId,
              );
              this.activeTurnRunId = undefined;
            }
          } catch (error) {
            this.activeSteerSwap = null;
            this.activeSilentRetire = null;
            this.clearNativeSteerTimer();
            this.cancelUnsettledReplyVerification();
            this.stopInactivityWatchdog();
            if (this.activeTurnRunId === turnRunId) {
              const errMsg = error instanceof Error ? error.message : String(error);
              const isSteerSwitch = this.steeringInterrupt && !this.abortRequested;
              const suppressedCancel = this.abortRequested || isSteerSwitch;
              const catchUsage = this.activeTurnUsage
                ? enrichAcpUsageWithCost(this.activeTurnUsage, this.currentModelId)
                : undefined;
              this.activeTurnUsage = undefined;
              for (const ev of this.assembler.finalizeTurn(
                isSteerSwitch ? "end_turn" : (this.abortRequested ? "cancelled" : "error"),
                catchUsage,
                suppressedCancel ? undefined : errMsg,
                true,
                { steered: isSteerSwitch },
              )) {
                this.emit(ev);
              }
              this.completedTurnCount = turnIndex + 1;
              const catchCtxUsage = this.getContextUsage();
              if (catchUsage || catchCtxUsage) {
                this.emit({ type: "session_usage", sessionId: this.id, usage: this.buildSessionUsageSnapshot() });
              }
              void recordAcpTurnMetrics(this.rawSessionId, this.cwd, {
                turnIndex,
                modelId: this.currentModelId,
                thinkingLevel: this.currentThinkingLevel,
                ...(catchUsage ? { usage: catchUsage } : {}),
                ...(catchCtxUsage ? { contextUsage: catchCtxUsage } : {}),
                startedAt: turnStartedAt,
                completedAt: Date.now(),
              });
              if (this.abortRequested) {
                batchSuppressedByAbort = true;
              } else if (!suppressedCancel) {
                batchTaskCount += 1;
                batchFailedCount += 1;
                batchLastRunId = turnRunId;
                batchLastStatus = "failed";
                batchLastStopReason = errMsg.slice(0, 140);
              }
              const catchMessages = this.assembler.messages;
              const catchLastIdx = catchMessages.length - 1;
              const catchTerminalEntryId = catchLastIdx >= 0 && catchMessages[catchLastIdx]?.role === "assistant"
                ? `acp-${catchLastIdx}`
                : undefined;
              getAcpProjectStatusLedger().finish(
                this.id,
                this.abortRequested ? "aborted" : this.steeringInterrupt ? "stop" : "error",
                this.steeringInterrupt && !this.abortRequested,
                turnRunId,
                catchTerminalEntryId,
              );
              this.activeTurnRunId = undefined;
            }
          }

          if (recycleConnection) {
            await this.recycleConnectionAfterSilentRetire();
          }

          if (this.abortRequested || (!this.conn && !recycleConnection)) {
            if (this.abortRequested) batchSuppressedByAbort = true;
            current = null;
            break;
          }
          const prematureEndCheck = !this.abortRequested && !nativeSteerNext && this.steeringQueue.length === 0
            ? detectAcpPrematureBackgroundTurnEnd(this.assembler.messages, userEntryIndex)
            : { premature: false };
          if (prematureEndCheck.premature && this.followUpQueue.length > 0) {
            const heldCount = this.followUpQueue.length;
            console.warn("[acp-engine] " + this.id + ": held " + heldCount + " followUp(s) after premature end_turn (" + prematureEndCheck.reason + "). " + ACP_SYNC_EXECUTION_GUIDANCE);
            this.emitQueueUpdate();
            this.emit({
              type: "error",
              message: `检测到上一回合后台命令未结束，已暂停自动出队 ${heldCount} 条消息（可手动引导或发送）`,
            });
          }
          const next = nativeSteerNext ?? this.steeringQueue.shift() ?? (prematureEndCheck.premature ? null : this.followUpQueue.shift()) ?? null;
          if (next) {
            if (!nativeSteerNext) this.emitQueueUpdate();
            if (recycleConnection && !this.conn) {
              try {
                await this.ensureConnected("load");
              } catch {
                current = null;
                break;
              }
            }
            current = { text: next.text, images: next.images, requestId: next.requestId };
          } else {
            current = null;
          }
        }
        // Only notify Feishu once the entire session queue is completely drained.
        const queueFullyDrained = this.steeringQueue.length === 0 && this.followUpQueue.length === 0;
        if (
          queueFullyDrained
          && !batchSuppressedByAbort
          && !this.abortRequested
          && batchTaskCount > 0
          && !isLiveFeishuDeliveryBlocked()
        ) {
          notifyDurableRunTerminal({
            sessionId: this.id,
            runId: batchLastRunId,
            source: "antigravity",
            sessionTitle: this.title || initial.text,
            status: batchLastStatus,
            durationMs: Math.max(1, Date.now() - batchStartedAt),
            stopReason: batchLastStopReason,
            queuedTaskCount: batchTaskCount,
            enforceMinDuration: true,
          });
        }
      } finally {
        this.stopLiveSpeedPolling(true);
        this.clearNativeSteerTimer();
        this.cancelUnsettledReplyVerification();
        this.stopInactivityWatchdog();
        this.activeSteerSwap = null;
        this.activeSilentRetire = null;
        this.replyOpen = false;
        this.running = false;
        this.steeringInterrupt = false;
        this.activeRequestId = undefined;
        this.activeTurnStartedAt = 0;
        if (this.activeTurnRunId) {
          getAcpProjectStatusLedger().finish(this.id, this.abortRequested ? "aborted" : "error", false, this.activeTurnRunId);
          this.activeTurnRunId = undefined;
        }
        this.emit({ type: "agent_end", messages: this.assembler.messages });
        this.emit({ type: "agent_settled" });
        this.emit({ type: "prompt_done", ...(lastRequestId ? { requestId: lastRequestId } : {}) });
      }
    })();
  }

  onEvent(listener: (event: AgentEventLike) => void): () => void {
    this.listeners.add(listener);
    for (const pending of this.getPendingExtensionUiRequests()) {
      try {
        listener(pending);
      } catch {
        // Isolate replay listener failures
      }
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: AgentEventLike): void {
    this.touchActivity();
    const pending = pendingEventListenersMap().get(this.id);
    if (pending && pending.size > 0) {
      for (const listener of pending) this.listeners.add(listener);
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate listener failures
      }
    }
  }

  private settlePendingPermissions(outcome: acp.RequestPermissionOutcome): void {
    for (const [id, entry] of this.pendingPermissions.entries()) {
      clearTimeout(entry.timer);
      entry.resolve(outcome);
      this.pendingPermissions.delete(id);
      this.emit({ type: "extension_ui_closed", id });
    }
    for (const [id, entry] of this.pendingElicitations.entries()) {
      clearTimeout(entry.timer);
      entry.resolve({ action: "cancel" });
      this.pendingElicitations.delete(id);
      this.emit({ type: "extension_ui_closed", id });
    }
  }

  private killAllTerminals(): void {
    for (const term of this.terminals.values()) {
      if (!term.exited && !term.child.killed) {
        try { term.child.kill("SIGTERM"); } catch {}
      }
    }
    this.terminals.clear();
  }

  async ensureConnected(mode: "new" | "load" = "load"): Promise<void> {
    this.touchActivity();
    if (this.connected && this.conn && this.child && !this.child.killed) return;
    if (this.readyPromise) return await this.readyPromise;
    this.readyPromise = this.connectInternal(mode).finally(() => {
      this.readyPromise = null;
    });
    return await this.readyPromise;
  }

  private async connectInternal(mode: "new" | "load"): Promise<void> {
    const settings = await readAcpSettings();
    this.settings = settings;
    await mkdir(settings.homeDir, { recursive: true });
    await ensureAcpSharedEnvironment({ acpHomeDir: settings.homeDir, agentDir: getAgentDir() }).catch(() => {});
    const binaryPath = resolveAcpBinaryPath(settings);
    if (!(await readInstalledAcpCliVersion(binaryPath))) {
      throw new AcpBridgeError("未安装官方 Antigravity CLI（agy），请先一键安装", 400, "ACP_CLI_NOT_INSTALLED");
    }
    this.profileMcpNames = await readAcpProfileMcpNames(settings.homeDir).catch(() => new Set<string>());
    this.profileMcpChecked = false;
    this.cleanupProfileMcpLogFile();
    let logFile: string | null = null;
    if (this.profileMcpNames.size > 0) {
      const logDir = join(settings.homeDir, ".gemini", "antigravity-cli", "log");
      await mkdir(logDir, { recursive: true }).catch(() => {});
      logFile = join(logDir, `acp-server-awp-${randomUUID()}.log`);
      this.profileMcpLogFile = logFile;
      void pruneStaleAcpServerLogs(logDir, logFile).catch(() => {});
    }
    const child = spawn(binaryPath, spawnArgsForSettings(settings, logFile), {
      env: buildAcpChildEnv(settings),
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.on("error", (err) => {
      this.emit({ type: "error", message: `Antigravity CLI 启动失败: ${err.message}` });
    });
    // Always drain stderr so the OS pipe buffer (64 KiB on Linux) never deadlocks the CLI subprocess.
    child.stderr?.resume();
    this.child = child;

    const stream = acp.ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    );

    const app = acp.client({ name: `awp-acp-${this.rawSessionId}` })
      .onNotification("session/update", async ({ params }) => {
        if (params.sessionId !== this.rawSessionId) return;
        const emitLive = !this.replaying;
        const update = params.update as { sessionUpdate?: string } & Record<string, unknown>;
        switch (update?.sessionUpdate) {
          case "config_option_update": {
            this.syncFromConfigOptionsPayload(update);
            void updateAcpSessionJournalMeta(this.rawSessionId, this.cwd, {
              modelId: this.currentModelId,
              thinkingLevel: this.currentThinkingLevel,
              modeId: this.currentModeId,
            });
            if (emitLive) this.emit(this.getSessionSettingsEvent());
            return;
          }
          case "current_mode_update": {
            const nextMode = typeof update.currentModeId === "string" ? update.currentModeId.trim() : "";
            if (nextMode) this.currentModeId = nextMode;
            void updateAcpSessionJournalMeta(this.rawSessionId, this.cwd, { modeId: this.currentModeId });
            if (emitLive) this.emit(this.getSessionSettingsEvent());
            return;
          }
          case "usage_update": {
            const mapped = mapAcpUsageUpdate(update);
            const liveUsage = extractAcpPromptUsage(update);
            if (liveUsage) {
              this.activeTurnUsage = enrichAcpUsageWithCost(liveUsage, this.currentModelId);
            }
            if (mapped) {
              this.latestContextUsage = mapped.contextUsage;
              void updateAcpSessionJournalMeta(this.rawSessionId, this.cwd, { latestContextUsage: mapped.contextUsage });
            }
            if ((mapped || liveUsage) && emitLive) {
              this.emit({ type: "session_usage", sessionId: this.id, usage: this.buildSessionUsageSnapshot() });
            }
            if (emitLive && this.running) {
              this.replyOpen = false;
              this.scheduleUnsettledReplyVerification();
            }
            return;
          }
          case "available_commands_update": {
            this.availableCommands = mapAcpCommandsUpdate(update);
            if (emitLive) {
              this.emit({ type: "commands_update", commands: this.availableCommands });
            }
            return;
          }
          case "session_info_update": {
            const rawTitle = typeof update.title === "string" ? update.title.trim() : update.title === null ? "" : undefined;
            if (rawTitle !== undefined) {
              if (this.titleLocked) return;
              if (!emitLive) {
                if (rawTitle && !this.title) this.title = rawTitle;
                return;
              }
              this.title = rawTitle || undefined;
              invalidateAcpSessionListCache();
              if (rawTitle) {
                void updateAcpSessionJournalMeta(this.rawSessionId, this.cwd, { title: rawTitle });
              }
              if (this.title) {
                this.emit({ type: "session_name_updated", sessionId: this.id, name: this.title });
              }
            }
            return;
          }
          case "subagent_update": {
            const subId = typeof update.sessionId === "string" ? update.sessionId : "";
            if (subId) {
              const prev = this.subagents.get(subId);
              this.subagents.set(subId, {
                id: subId,
                title: typeof update.title === "string" ? update.title : update.title === null ? undefined : prev?.title,
                description: typeof update.description === "string" ? update.description : update.description === null ? undefined : prev?.description,
                status: typeof update.status === "string" ? update.status : prev?.status,
                model: typeof update.model === "string" ? update.model : prev?.model,
                updatedAt: new Date().toISOString(),
              });
            }
            return;
          }
          case "compaction_summary_chunk":
          case "compaction_update": {
            if (this.isCompacting) {
              const content = (update as { content?: { text?: unknown }; summary?: unknown; text?: unknown }).content;
              const chunk = typeof content?.text === "string"
                ? content.text
                : typeof (update as { summary?: unknown }).summary === "string"
                  ? String((update as { summary?: unknown }).summary)
                  : typeof (update as { text?: unknown }).text === "string"
                    ? String((update as { text?: unknown }).text)
                    : "";
              if (chunk) this.compactSummaryBuffer += chunk;
            }
            if (emitLive && this.running) {
              this.promptActivitySeq += 1;
              this.lastProgressAt = Date.now();
            }
            return;
          }
          default: {
            if (this.isCompacting && update?.sessionUpdate === "agent_message_chunk") {
              const content = (update as { content?: { text?: unknown } }).content;
              if (typeof content?.text === "string" && content.text) {
                this.compactSummaryBuffer += content.text;
              }
              return;
            }
            if (emitLive && this.running && update?.sessionUpdate && ACP_PROMPT_ACTIVITY_UPDATES.has(update.sessionUpdate)) {
              this.promptActivitySeq += 1;
              this.lastProgressAt = Date.now();
              this.replyOpen = true;
              this.cancelUnsettledReplyVerification();
            }
            const events = this.assembler.applyUpdate(params.update, emitLive);
            if (emitLive) {
              for (const ev of events) this.emit(ev);
            }
          }
        }
      })
      .onRequest("fs/read_text_file", async ({ params }) => {
        const target = await resolveAllowedWorkspacePath(params.path, this.cwd);
        const text = await readFile(target, "utf8");
        return { content: extractLineRange(text, params.line, params.limit) };
      })
      .onRequest("fs/write_text_file", async ({ params }) => {
        const target = await resolveAllowedWorkspacePath(params.path, this.cwd);
        await writeFile(target, params.content, "utf8");
        return {};
      })
      .onRequest("terminal/create", async ({ params }) => {
        if (this.terminals.size >= MAX_ACP_TERMINALS) {
          for (const [existingId, existingTerm] of this.terminals.entries()) {
            if (existingTerm.exited) {
              this.terminals.delete(existingId);
              if (this.terminals.size < MAX_ACP_TERMINALS) break;
            }
          }
        }
        if (this.terminals.size >= MAX_ACP_TERMINALS) {
          throw acp.RequestError.invalidParams("同时运行的受控终端数量已达上限");
        }
        const termCwd = params.cwd
          ? await resolveAllowedWorkspacePath(params.cwd, this.cwd)
          : this.cwd;
        const cmd = String(params.command || "").trim();
        if (!cmd) throw acp.RequestError.invalidParams("terminal command 不能为空");
        const args = Array.isArray(params.args) ? params.args.map((a) => String(a)) : [];
        const envOverlay: Record<string, string> = {};
        if (Array.isArray(params.env)) {
          for (const item of params.env) {
            if (item && typeof item.name === "string" && typeof item.value === "string") {
              envOverlay[item.name] = item.value;
            }
          }
        }
        const tChild = spawn(cmd, args, {
          cwd: termCwd,
          env: { ...process.env, PI_CODING_AGENT_DIR: getAgentDir(), ...envOverlay },
          stdio: ["pipe", "pipe", "pipe"],
        });
        const terminalId = `acp-term-${randomUUID()}`;
        let resolveExit!: (res: { exitCode: number | null; signal: string | null }) => void;
        const exitPromise = new Promise<{ exitCode: number | null; signal: string | null }>((res) => {
          resolveExit = res;
        });
        const term: AcpManagedTerminal = {
          id: terminalId,
          child: tChild,
          output: "",
          truncated: false,
          exited: false,
          exitCode: null,
          signal: null,
          exitPromise,
        };
        tChild.stdout.on("data", (buf: Buffer) => appendBoundedTerminalOutput(term, buf.toString("utf8")));
        tChild.stderr.on("data", (buf: Buffer) => appendBoundedTerminalOutput(term, buf.toString("utf8")));
        tChild.once("exit", (code, sig) => {
          term.exited = true;
          term.exitCode = typeof code === "number" ? code : null;
          term.signal = typeof sig === "string" ? sig : null;
          resolveExit({ exitCode: term.exitCode, signal: term.signal });
        });
        tChild.once("error", (err) => {
          appendBoundedTerminalOutput(term, `\n${err.message}`);
          term.exited = true;
          term.exitCode = 1;
          resolveExit({ exitCode: 1, signal: null });
        });
        this.terminals.set(terminalId, term);
        return { terminalId };
      })
      .onRequest("terminal/output", async ({ params }) => {
        const term = this.terminals.get(params.terminalId);
        if (!term) throw acp.RequestError.invalidParams("未知的 terminalId");
        return {
          output: term.output,
          truncated: term.truncated,
          ...(term.exited ? { exitStatus: { exitCode: term.exitCode, signal: term.signal } } : {}),
        };
      })
      .onRequest("terminal/wait_for_exit", async ({ params }) => {
        const term = this.terminals.get(params.terminalId);
        if (!term) throw acp.RequestError.invalidParams("未知的 terminalId");
        return await term.exitPromise;
      })
      .onRequest("terminal/kill", async ({ params }) => {
        const term = this.terminals.get(params.terminalId);
        if (term && !term.exited && !term.child.killed) {
          term.child.kill("SIGTERM");
        }
        return {};
      })
      .onRequest("terminal/release", async ({ params }) => {
        const term = this.terminals.get(params.terminalId);
        if (term) {
          if (!term.exited && !term.child.killed) term.child.kill("SIGTERM");
          this.terminals.delete(params.terminalId);
        }
        return {};
      })
      .onRequest("elicitation/create", async ({ params }) => {
        const elicitationId = (params as { elicitationId?: string }).elicitationId;
        return await new Promise<acp.CreateElicitationResponse>((resolvePromise) => {
          const reqId = `acp-elicit-${randomUUID()}`;
          const uiRequest = createElicitationUiRequest(reqId, params);
          const timer = setTimeout(() => {
            this.pendingElicitations.delete(reqId);
            this.emit({ type: "extension_ui_closed", id: reqId });
            resolvePromise({ action: "cancel" });
          }, 120_000);
          this.pendingElicitations.set(reqId, {
            requestId: reqId,
            ...(elicitationId ? { elicitationId } : {}),
            uiRequest,
            mode: String(params.mode || "form"),
            resolve: resolvePromise,
            timer,
          });
          this.emit(uiRequest as unknown as AgentEventLike);
          if (!isLiveFeishuDeliveryBlocked()) {
            const q = "title" in uiRequest
              ? uiRequest.title
              : ("message" in uiRequest ? uiRequest.message : "Antigravity 需要确认");
            const opts = "options" in uiRequest && Array.isArray(uiRequest.options) ? uiRequest.options : [];
            notifyAskUserInteractive({
              sessionId: this.id,
              requestId: reqId,
              question: q,
              method: uiRequest.method === "confirm" ? "confirm" : uiRequest.method === "input" ? "input" : "select",
              options: opts,
            });
          }
        });
      })
      .onNotification("elicitation/complete", async ({ params }) => {
        const targetId = params.elicitationId;
        for (const [reqId, entry] of this.pendingElicitations.entries()) {
          if (entry.elicitationId === targetId) {
            clearTimeout(entry.timer);
            this.pendingElicitations.delete(reqId);
            this.emit({ type: "extension_ui_closed", id: reqId });
            entry.resolve({ action: "accept" } as acp.CreateElicitationResponse);
          }
        }
      })
      .onRequest("session/request_permission", async ({ params }) => {
        const options = (params.options ?? []).map((o) => ({
          optionId: o.optionId,
          name: o.name,
          kind: String(o.kind),
        }));
        const policy = this.settings?.permissionPolicy ?? "ask";
        const isEditKind = params.toolCall?.kind === "edit";
        if (policy === "bypass" || (policy === "accept-edits" && isEditKind)) {
          const allow = options.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ?? options[0];
          if (allow) {
            return { outcome: { outcome: "selected", optionId: allow.optionId } };
          }
        }
        return await new Promise<acp.RequestPermissionResponse>((resolvePromise) => {
          const reqId = `acp-perm-${randomUUID()}`;
          const uiRequest = buildAcpPermissionUiRequest(reqId, params);
          const timer = setTimeout(() => {
            this.pendingPermissions.delete(reqId);
            this.emit({ type: "extension_ui_closed", id: reqId });
            resolvePromise({ outcome: { outcome: "cancelled" } });
          }, 120_000);
          this.pendingPermissions.set(reqId, {
            requestId: reqId,
            uiRequest,
            options,
            resolve: (outcome) => resolvePromise({ outcome }),
            timer,
          });
          this.emit(uiRequest as unknown as AgentEventLike);
          if (!isLiveFeishuDeliveryBlocked()) {
            const q = "title" in uiRequest
              ? uiRequest.title
              : ("message" in uiRequest ? uiRequest.message : "Antigravity 需要确认");
            const opts = "options" in uiRequest && Array.isArray(uiRequest.options) ? uiRequest.options : [];
            notifyAskUserInteractive({
              sessionId: this.id,
              requestId: reqId,
              question: q,
              method: uiRequest.method === "confirm" ? "confirm" : uiRequest.method === "input" ? "input" : "select",
              options: opts,
            });
          }
        });
      });

    const conn = app.connect(stream);
    this.conn = conn;

    child.once("exit", (code) => {
      if (this.child === child) {
        this.connected = false;
        this.conn = null;
        this.child = null;
      }
      this.settlePendingPermissions({ outcome: "cancelled" });
      this.killAllTerminals();
      if (this.running && this.activeTurnRunId) {
        const finishedRunId = this.activeTurnRunId;
        this.activeTurnRunId = undefined;
        this.activeTurnStartedAt = 0;
        this.running = false;
        const reason = this.abortRequested ? "aborted" : "error";
        const errMsg = this.abortRequested ? undefined : `Antigravity CLI 进程意外退出 (code=${String(code)})`;
        for (const ev of this.assembler.finalizeTurn(reason, undefined, errMsg, true)) this.emit(ev);
        getAcpProjectStatusLedger().finish(this.id, reason, false, finishedRunId);
      }
    });

    try {
      const initResp = await conn.agent.request(acp.AGENT_METHODS.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: false },
          terminal: false,
          elicitation: { form: {} },
          session: { notices: {}, compaction: {} },
        } as acp.ClientCapabilities,
        clientInfo: {
          name: "agent-web-plus",
          title: "Agent Web Plus",
          version: resolveAcpClientVersion(),
        },
      });
      this.agentCapabilities = initResp.agentCapabilities ?? null;
      this.agentInfo = initResp.agentInfo
        ? { name: initResp.agentInfo.name, version: initResp.agentInfo.version }
        : null;
      this.supportsNativePromptSteer = acpSupportsNativePromptSteer(this.agentInfo?.version);
      this.authMethods = (initResp.authMethods ?? []).map((m) => ({
        id: m.id,
        name: m.name,
        ...(m.description ? { description: m.description } : {}),
      }));

      if (settings.apiKey) {
        await conn.agent.request(acp.AGENT_METHODS.authenticate, { methodId: "gemini-api-key" }).catch(() => {});
      } else if (this.authMethods.some((m) => m.id === "oauth-personal")) {
        await conn.agent.request(acp.AGENT_METHODS.authenticate, { methodId: "oauth-personal" }).catch(() => {});
      }

      const mcpServers = await resolveAcpHttpMcpServers(this.cwd, this.agentCapabilities, this.profileMcpNames);
      const sessionMeta = buildAcpSessionMeta({
        agentCapabilities: this.agentCapabilities,
        agentVersion: this.agentInfo?.version,
        cwd: this.cwd,
        mcpServers,
      });

      if (mode === "new") {
        let created: acp.NewSessionResponse;
        try {
          created = await conn.agent.request(acp.AGENT_METHODS.session_new, {
            cwd: this.cwd,
            mcpServers,
            ...(sessionMeta ? { _meta: sessionMeta } : {}),
          } as acp.NewSessionRequest);
        } catch (err) {
          if (isAuthRequiredError(err)) {
            throw new AcpBridgeError("请先在设置 → 执行引擎 → Antigravity 中完成官方认证", 401, "acp_auth_required");
          }
          throw err;
        }
        const parsed = extractAcpSessionModelsAndModes(created);
        this.applyExtractedCatalog(parsed);
        const initialCmds = mapAcpCommandsUpdate(created);
        if (initialCmds.length > 0) this.availableCommands = initialCmds;
        if (settings.defaultModel) {
          const resolved = resolveAcpModelAndThinking(parsed, settings.defaultModel);
          if (resolved.baseModelId !== parsed.currentModelId || resolved.implicitThinkingLevel) {
            await this.applyModelOnConnection(conn, created.sessionId, settings.defaultModel).catch(() => {});
          }
        }
        if (created.sessionId !== this.rawSessionId) {
          (this as { rawSessionId: string }).rawSessionId = created.sessionId;
        }
        void updateAcpSessionJournalMeta(this.rawSessionId, this.cwd, {
          ...(this.title ? { title: this.title } : {}),
          modelId: this.currentModelId,
          thinkingLevel: this.currentThinkingLevel,
          modeId: this.currentModeId,
        });
        this.connected = true;
      } else {
        const journalBeforeConnect = await readAcpSessionJournal(this.rawSessionId).catch(() => null);
        if (this.assembler.messages.length === 0 && journalBeforeConnect?.cachedMessages?.length) {
          const dbFp = readAcpConversationDbFingerprint(settings.homeDir, this.rawSessionId);
          const fpMatches = !dbFp
            || (journalBeforeConnect.cachedDbMtimeMs === dbFp.mtimeMs && journalBeforeConnect.cachedDbSize === dbFp.size);
          if (fpMatches) {
            this.assembler.hydrateSettledMessages(journalBeforeConnect.cachedMessages);
            if (journalBeforeConnect.cachedPromptEntryIds) {
              for (const [reqId, entryId] of Object.entries(journalBeforeConnect.cachedPromptEntryIds)) {
                this.promptEntryIds.set(reqId, entryId);
              }
            }
            if (journalBeforeConnect.titleLocked) this.titleLocked = true;
            if (journalBeforeConnect.title) this.title = journalBeforeConnect.title;
            if (journalBeforeConnect.latestContextUsage && !this.latestContextUsage) {
              this.latestContextUsage = journalBeforeConnect.latestContextUsage;
            }
            this.completedTurnCount = this.assembler.messages.filter((m) => m.role === "user").length;
          }
        }
        const canResume = this.assembler.messages.length > 0
          && Boolean((this.agentCapabilities as { sessionCapabilities?: { resume?: unknown }; session_capabilities?: { resume?: unknown } } | null)?.sessionCapabilities?.resume
            || (this.agentCapabilities as { session_capabilities?: { resume?: unknown } } | null)?.session_capabilities?.resume);
        let resumedOk = false;
        if (canResume) {
          try {
            const resumed = await (conn.agent.request as unknown as (m: string, p: unknown) => Promise<unknown>)("session/resume", {
              sessionId: this.rawSessionId,
              cwd: this.cwd,
              mcpServers,
              ...(sessionMeta ? { _meta: sessionMeta } : {}),
            });
            const parsed = extractAcpSessionModelsAndModes(resumed);
            this.applyExtractedCatalog(parsed);
            const cmds = mapAcpCommandsUpdate(resumed);
            if (cmds.length > 0) this.availableCommands = cmds;
            await this.restoreSavedSessionConfig(conn, journalBeforeConnect);
            resumedOk = true;
          } catch {
            // Fall back cleanly to full session/load replay below.
          }
        }
        if (!resumedOk) {
          await this.reloadFromDiskOnConnection(conn, mcpServers, sessionMeta);
        }
        this.connected = true;
      }
      this.touchActivity();
      ensureAcpIdleSweeperStarted();
      void sweepIdleAcpRuntimes(this.id);
    } catch (connectErr) {
      this.connected = false;
      if (this.conn === conn) this.conn = null;
      if (this.child === child) this.child = null;
      try { conn.close(); } catch {}
      if (!child.killed) {
        try { child.kill("SIGTERM"); } catch {}
      }
      throw connectErr;
    }
  }

  private async reloadFromDiskOnConnection(
    conn: acp.ClientConnection,
    mcpServers: acp.McpServer[],
    sessionMeta?: Record<string, unknown>,
  ): Promise<void> {
    this.assembler.reset();
    this.replaying = true;
    try {
      const loaded = await conn.agent.request(acp.AGENT_METHODS.session_load, {
        sessionId: this.rawSessionId,
        cwd: this.cwd,
        mcpServers,
        ...(sessionMeta ? { _meta: sessionMeta } : {}),
      } as acp.LoadSessionRequest);
      this.assembler.finishReplay();
      const parsed = extractAcpSessionModelsAndModes(loaded);
      this.applyExtractedCatalog(parsed);
      const cmds = mapAcpCommandsUpdate(loaded);
      if (cmds.length > 0) this.availableCommands = cmds;
      let journal = await readAcpSessionJournal(this.rawSessionId);
      const userCount = this.assembler.messages.filter((m) => m.role === "user").length;
      const metricByTurn = new Map((journal?.turnMetrics ?? []).map((m) => [m.turnIndex, m]));
      const needsDbBackfill = Array.from({ length: userCount }, (_, idx) => idx).some((idx) => {
        const m = metricByTurn.get(idx);
        const hasUsage = Boolean(m?.usage && ((m.usage.input ?? 0) + (m.usage.output ?? 0) + (m.usage.cacheRead ?? 0) + (m.usage.cacheWrite ?? 0)) > 0);
        const hasTiming = Boolean(m?.startedAt && m.startedAt > 0 && m?.completedAt && m.completedAt > 0);
        const hasOutputWithoutSpeedTiming = Boolean((m?.usage?.output ?? 0) > 0 && !(m?.generationDurationMs && m.generationDurationMs > 0));
        return !hasUsage || !hasTiming || hasOutputWithoutSpeedTiming;
      });
      if (needsDbBackfill) {
        const homeDir = this.settings?.homeDir ?? (await readAcpSettings().catch(() => null))?.homeDir;
        if (homeDir) {
          const dbUsage = readAcpConversationDbUsage(homeDir, this.rawSessionId);
          if (dbUsage) {
            let added = false;
            for (const turn of dbUsage.turns) {
              const existing = metricByTurn.get(turn.turnIndex);
              const existingHasUsage = Boolean(
                existing?.usage
                && ((existing.usage.input ?? 0) + (existing.usage.output ?? 0) + (existing.usage.cacheRead ?? 0) + (existing.usage.cacheWrite ?? 0)) > 0,
              );
              const needUsage = !existingHasUsage && Boolean(turn.usage);
              const needStart = !(existing?.startedAt && existing.startedAt > 0) && Boolean(turn.startedAt && turn.startedAt > 0);
              const needEnd = !(existing?.completedAt && existing.completedAt > 0) && Boolean(turn.completedAt && turn.completedAt > 0);
              const needGenTiming = !(existing?.generationDurationMs && existing.generationDurationMs > 0) && Boolean(turn.generationDurationMs && turn.generationDurationMs > 0);
              if (!needUsage && !needStart && !needEnd && !needGenTiming) continue;
              const modelId = existing?.modelId || turn.modelId || this.currentModelId;
              await recordAcpTurnMetrics(this.rawSessionId, this.cwd, {
                turnIndex: turn.turnIndex,
                ...(modelId ? { modelId } : {}),
                ...(needUsage && turn.usage ? { usage: enrichAcpUsageWithCost(turn.usage, modelId) } : {}),
                ...(needStart ? { startedAt: turn.startedAt } : {}),
                ...(needEnd ? { completedAt: turn.completedAt } : {}),
                ...(needGenTiming && turn.generationDurationMs ? { generationDurationMs: turn.generationDurationMs } : {}),
                ...(needGenTiming && turn.decodeDurationMs ? { decodeDurationMs: turn.decodeDurationMs } : {}),
                ...(needGenTiming && turn.decodeOutputTokens ? { decodeOutputTokens: turn.decodeOutputTokens } : {}),
                ...(needGenTiming && turn.ttftMs ? { ttftMs: turn.ttftMs } : {}),
                ...(needGenTiming && turn.generationStepCount ? { generationStepCount: turn.generationStepCount } : {}),
              });
              added = true;
            }
            if (!this.latestContextUsage && !journal?.latestContextUsage && dbUsage.latestContextTokens > 0) {
              const ctxWindow = resolveAcpModelContextWindow(dbUsage.lastModelId || this.currentModelId);
              const seededCtx = {
                tokens: dbUsage.latestContextTokens,
                contextWindow: ctxWindow,
                percent: Math.max(0, Math.min(100, (dbUsage.latestContextTokens / ctxWindow) * 100)),
              };
              this.latestContextUsage = seededCtx;
              await updateAcpSessionJournalMeta(this.rawSessionId, this.cwd, { latestContextUsage: seededCtx });
              added = true;
            }
            if (added) {
              journal = await readAcpSessionJournal(this.rawSessionId);
            }
          }
        }
      }
      const rehydrated = this.assembler.rehydrateFromJournal(journal);
      for (const msg of this.assembler.messages) {
        if (msg.role === "assistant" && msg.usage && !((msg.usage.cost?.total ?? 0) > 0)) {
          msg.usage = enrichAcpUsageWithCost(msg.usage, msg.model || this.currentModelId);
        }
      }
      for (const [reqId, entryId] of Object.entries(rehydrated)) {
        this.promptEntryIds.set(reqId, entryId);
      }
      await this.reconcilePendingDeliveriesOnLoad();
      if (journal) {
        if (journal.titleLocked) this.titleLocked = true;
        if (journal.title) this.title = journal.title;
        if (journal.latestContextUsage && !this.latestContextUsage) {
          this.latestContextUsage = journal.latestContextUsage;
        }
      }
      this.completedTurnCount = this.assembler.messages.filter((m) => m.role === "user").length;
      await this.restoreSavedSessionConfig(conn, journal);
      await this.persistTranscriptSnapshot();
    } finally {
      this.replaying = false;
    }
  }

  private async restoreSavedSessionConfig(conn: acp.ClientConnection, journal: AcpSessionJournalV1 | null): Promise<void> {
    if (!journal) return;
    // Ported from T3 Code (adapter.ts:10805-10910): restore saved model first,
    // let config options update, then restore saved thinkingLevel & modeId.
    if (journal.modelId && journal.modelId !== this.currentModelId) {
      await this.applyModelOnConnection(conn, this.rawSessionId, journal.modelId).catch(() => {});
    }
    if (journal.thinkingLevel && journal.thinkingLevel !== this.currentThinkingLevel) {
      await this.applyThinkingOnConnection(conn, this.rawSessionId, journal.thinkingLevel).catch(() => {});
    }
    if (journal.modeId && journal.modeId !== this.currentModeId && this.availableModes.some((m) => m.id === journal.modeId)) {
      await conn.agent.request(acp.AGENT_METHODS.session_set_mode, {
        sessionId: this.rawSessionId,
        modeId: journal.modeId,
      }).then(() => {
        this.currentModeId = journal.modeId!;
      }).catch(() => {});
    }
  }

  private async persistTranscriptSnapshot(): Promise<void> {
    const settled = this.getSettledMessages();
    if (settled.length === 0) return;
    const homeDir = this.settings?.homeDir ?? (await readAcpSettings().catch(() => null))?.homeDir;
    const dbFp = homeDir ? readAcpConversationDbFingerprint(homeDir, this.rawSessionId) : null;
    await recordAcpTranscriptSnapshot(this.rawSessionId, this.cwd, {
      messages: settled,
      ...(dbFp ? { dbMtimeMs: dbFp.mtimeMs, dbSize: dbFp.size } : {}),
      promptEntryIds: this.getPromptEntryIds(),
      ...(this.title ? { title: this.title, ...(this.titleLocked ? { titleLocked: true } : {}) } : {}),
      modelId: this.currentModelId,
      thinkingLevel: this.currentThinkingLevel,
      modeId: this.currentModeId,
      ...(this.latestContextUsage ? { latestContextUsage: this.latestContextUsage } : {}),
    });
  }

  private async reconcilePendingDeliveriesOnLoad(): Promise<void> {
    let pendingRows: ReturnType<typeof getUncommittedPromptSubmissions> = [];
    try {
      pendingRows = getUncommittedPromptSubmissions(this.id);
    } catch {
      return;
    }
    if (pendingRows.length === 0) return;

    const activeIds = new Set<string>();
    if (this.activeRequestId) activeIds.add(this.activeRequestId);
    for (const q of this.steeringQueue) if (q.requestId) activeIds.add(q.requestId);
    for (const q of this.followUpQueue) if (q.requestId) activeIds.add(q.requestId);

    const loadedUsers: Array<{
      turnIdx: number;
      msgIdx: number;
      msg: Extract<AgentMessage, { role: "user" }>;
      rawText: string;
      normText: string;
    }> = [];
    for (let i = 0; i < this.assembler.messages.length; i += 1) {
      const m = this.assembler.messages[i];
      if (!m || m.role !== "user") continue;
      const rawText = typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content
              .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
              .map((b) => b.text)
              .join("")
          : "";
      loadedUsers.push({
        turnIdx: loadedUsers.length,
        msgIdx: i,
        msg: m,
        rawText,
        normText: normalizeAcpPromptText(rawText),
      });
    }
    if (loadedUsers.length === 0) return;

    const usedTurns = new Set<number>();
    for (const row of pendingRows) {
      if (!row?.requestId || row.status === "recalled" || row.status === "staged" || activeIds.has(row.requestId)) {
        continue;
      }
      const normRow = normalizeAcpPromptText(row.message);
      const rowImages = normalizeIncomingAcpImages(row.images);
      let matched = loadedUsers.find((u) => {
        if (usedTurns.has(u.turnIdx)) return false;
        if (normRow) return u.normText === normRow;
        return !u.normText && rowImages.length > 0;
      });
      let isDuplicateFallback = false;
      if (!matched && normRow) {
        matched = loadedUsers.find((u) => u.normText === normRow);
        isDuplicateFallback = Boolean(matched);
      }
      if (!matched) continue;
      usedTurns.add(matched.turnIdx);
      this.promptEntryIds.set(row.requestId, `acp-${matched.msgIdx}`);
      this.handledRequestIds.add(row.requestId);

      const hasImages = Array.isArray(matched.msg.content) && matched.msg.content.some((b) => b.type === "image");
      if (!hasImages && rowImages.length > 0) {
        const nextContent: Array<{ type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } }> = [];
        if (matched.rawText) nextContent.push({ type: "text", text: matched.rawText });
        for (const img of rowImages) {
          nextContent.push({ type: "image", source: { type: "base64", media_type: img.mimeType, data: img.data } });
        }
        matched.msg.content = nextContent;
      }

      if (!isDuplicateFallback || (!hasImages && rowImages.length > 0)) {
        await recordAcpUserTurn(this.rawSessionId, this.cwd, {
          turnIndex: matched.turnIdx,
          requestId: row.requestId,
          text: matched.rawText || row.message,
          ...(rowImages.length > 0 ? { images: rowImages } : {}),
          timestamp: row.createdAt || matched.msg.timestamp || Date.now(),
        });
      }
      await commitPromptDelivery(this.id, row.requestId, { handled: true }).catch(() => {});
    }
  }

  async forceDiskReload(): Promise<void> {
    await this.ensureConnected("load");
    if (!this.conn) return;
    const mcpServers = await resolveAcpHttpMcpServers(this.cwd, this.agentCapabilities, this.profileMcpNames);
    await this.reloadFromDiskOnConnection(this.conn, mcpServers);
  }

  async send(command: Record<string, unknown>): Promise<unknown> {
    const cmdType = typeof command.type === "string" ? command.type : "";
    switch (cmdType) {
      case "get_state":
        await this.ensureConnected("load").catch(() => {});
        return this.getState();

      case "get_messages":
        await this.ensureConnected("load");
        return { messages: this.getMessages() };

      case "get_tools":
        return [];

      case "get_commands":
        await this.ensureConnected("load").catch(() => {});
        return { commands: this.availableCommands };

      case "fork": {
        await this.ensureConnected("load");
        const mcpServers = await resolveAcpHttpMcpServers(this.cwd, this.agentCapabilities, this.profileMcpNames);
        const forkMeta = buildAcpSessionMeta({
          agentCapabilities: this.agentCapabilities,
          agentVersion: this.agentInfo?.version,
          cwd: this.cwd,
          mcpServers,
        });
        const forked = await (this.conn!.agent.request as unknown as (m: string, p: unknown) => Promise<unknown>)("session/fork", {
          sessionId: this.rawSessionId,
          cwd: this.cwd,
          mcpServers,
          ...(forkMeta ? { _meta: forkMeta } : {}),
        }) as { sessionId?: string };
        const rawNewId = typeof forked?.sessionId === "string" ? forked.sessionId.trim() : "";
        if (!rawNewId) throw new Error("Antigravity CLI 未返回分叉后的会话 ID");
        const newSessionId = encodeAcpSessionId(rawNewId);
        const forkedLocked = Boolean(this.title && this.titleLocked);
        const forkedRuntime = new AcpRuntime(newSessionId, this.cwd, this.title ? `${this.title} (分支)` : undefined, forkedLocked);
        runtimeMap().set(newSessionId, forkedRuntime);
        invalidateAcpSessionListCache();
        await cloneAcpSessionJournal(this.rawSessionId, rawNewId, this.cwd, {
          ...(forkedRuntime.title ? { title: forkedRuntime.title, ...(forkedLocked ? { titleLocked: true } : {}) } : {}),
          modelId: this.currentModelId,
          thinkingLevel: this.currentThinkingLevel,
          modeId: this.currentModeId,
        });
        return { newSessionId };
      }

      case "get_session_stats":
        return {
          sessionId: this.id,
          sessionName: this.title,
          ...this.buildSessionStats(),
        };

      case "get_last_assistant_text": {
        const messages = this.assembler.messages;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const msg = messages[i];
          if (msg.role !== "assistant") continue;
          const text = Array.isArray(msg.content)
            ? msg.content
                .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
                .map((b) => b.text)
                .join("\n")
            : "";
          if (text.trim()) return { text };
        }
        return { text: "" };
      }

      case "set_model": {
        await this.ensureConnected("load");
        const modelId = typeof command.modelId === "string" ? command.modelId.trim() : "";
        if (!modelId) throw new Error("modelId is required");
        await this.applyModelOnConnection(this.conn!, this.rawSessionId, modelId);
        void updateAcpSessionJournalMeta(this.rawSessionId, this.cwd, {
          modelId: this.currentModelId,
          thinkingLevel: this.currentThinkingLevel,
        });
        this.emit(this.getSessionSettingsEvent());
        return {
          ok: true,
          provider: ACP_PROVIDER_ID,
          id: this.currentModelId,
          model: { provider: ACP_PROVIDER_ID, modelId: this.currentModelId },
          thinkingLevel: this.currentThinkingLevel,
        };
      }

      case "set_thinking_level": {
        await this.ensureConnected("load");
        const requested = String(command.level ?? command.thinkingLevel ?? "").trim();
        await this.applyThinkingOnConnection(this.conn!, this.rawSessionId, requested);
        void updateAcpSessionJournalMeta(this.rawSessionId, this.cwd, {
          thinkingLevel: this.currentThinkingLevel,
        });
        this.emit(this.getSessionSettingsEvent());
        return { ok: true, thinkingLevel: this.currentThinkingLevel };
      }

      case "set_mode": {
        await this.ensureConnected("load");
        const requested = String(command.modeId || "default").trim();
        const effectiveModes = this.availableModes.length > 0 ? this.availableModes : [...DEFAULT_ACP_MODES];
        const modeId = effectiveModes.some((m) => m.id === requested) ? requested : "default";
        await this.conn!.agent.request(acp.AGENT_METHODS.session_set_mode, {
          sessionId: this.rawSessionId,
          modeId,
        }).catch(() => {});
        this.currentModeId = modeId;
        void updateAcpSessionJournalMeta(this.rawSessionId, this.cwd, { modeId });
        this.emit(this.getSessionSettingsEvent());
        return { ok: true, modeId, availableModes: effectiveModes };
      }

      case "compact": {
        if (this.running || this.isCompacting) {
          throw new Error("Antigravity 会话正在执行中，请等待当前任务完成后再压缩上下文");
        }
        await this.ensureConnected("load");
        const instructions = typeof command.customInstructions === "string" ? command.customInstructions.trim() : "";
        const compactText = instructions ? `/compact ${instructions}` : "/compact";
        const tokensBefore = this.getContextUsage()?.tokens ?? null;
        this.isCompacting = true;
        this.compactSummaryBuffer = "";
        this.emit({ type: "compaction_start", reason: "manual" });
        try {
          await this.conn!.agent.request(acp.AGENT_METHODS.session_prompt, {
            sessionId: this.rawSessionId,
            prompt: [{ type: "text", text: compactText }],
          });
          const summary = this.compactSummaryBuffer.trim() || "Antigravity 上下文已完成压缩";
          this.emit({ type: "compaction_end", result: { summary, ...(tokensBefore !== null ? { tokensBefore } : {}) } });
          const usageSnap = this.buildSessionUsageSnapshot();
          this.emit({ type: "session_usage", sessionId: this.id, usage: usageSnap });
          return { ok: true, summary, ...(tokensBefore !== null ? { tokensBefore } : {}) };
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          this.emit({ type: "compaction_end", aborted: true, errorMessage: errMsg });
          throw err;
        } finally {
          this.isCompacting = false;
          this.compactSummaryBuffer = "";
        }
      }

      case "set_session_name": {
        await this.ensureConnected("load");
        const name = typeof command.name === "string" ? command.name.trim() : "";
        if (!name) throw new Error("name is required");
        // agy v1.5.30 may return -32601 Method not found: session/set_title;
        // degrade cleanly to local sidecar journal persistence.
        await (this.conn!.agent.request as unknown as (m: string, p: unknown) => Promise<unknown>)(
          "session/set_title",
          { sessionId: this.rawSessionId, title: name },
        ).catch(() => {});
        this.title = name;
        this.titleLocked = true;
        invalidateAcpSessionListCache();
        await updateAcpSessionJournalMeta(this.rawSessionId, this.cwd, { title: name, titleLocked: true });
        return { ok: true, name };
      }

      case "extension_ui_response": {
        const reqId = typeof command.id === "string" ? command.id : "";
        const entry = this.pendingPermissions.get(reqId);
        if (entry) {
          clearTimeout(entry.timer);
          this.pendingPermissions.delete(reqId);
          this.emit({ type: "extension_ui_closed", id: reqId });
          if (command.cancelled === true) {
            entry.resolve({ outcome: "cancelled" });
            return { ok: true };
          }
          const rawVal = typeof command.value === "string" ? command.value : "";
          const matched = entry.options.find((o) => `${o.name} [${o.kind}]` === rawVal || o.optionId === rawVal);
          entry.resolve(matched
            ? { outcome: "selected", optionId: matched.optionId }
            : { outcome: "cancelled" });
          return { ok: true };
        }
        const elicit = this.pendingElicitations.get(reqId);
        if (!elicit) return { ok: false };
        clearTimeout(elicit.timer);
        this.pendingElicitations.delete(reqId);
        this.emit({ type: "extension_ui_closed", id: reqId });
        if (command.cancelled === true) {
          elicit.resolve({ action: "cancel" });
          return { ok: true };
        }
        if (elicit.mode === "url") {
          elicit.resolve({ action: command.confirmed === false ? "decline" : "accept" });
          return { ok: true };
        }
        let content: Record<string, string | number | boolean | string[]> = {};
        if (typeof command.value === "string" && command.value.trim()) {
          try {
            const parsed = JSON.parse(command.value);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              content = parsed as Record<string, string | number | boolean | string[]>;
            } else {
              content = { value: command.value };
            }
          } catch {
            content = { value: command.value };
          }
        }
        elicit.resolve({ action: "accept", content });
        return { ok: true };
      }

      case "get_queue_actions":
        return {
          version: 2,
          reorder: true,
          steering: this.steeringQueue.map((item) => ({
            token: item.id,
            text: item.text,
            imageCount: item.images.length,
          })),
          followUp: this.followUpQueue.map((item) => ({
            token: item.id,
            text: item.text,
            imageCount: item.images.length,
          })),
        };

      case "get_queued_message": {
        const found = this.findQueuedItem(command);
        if (!found) {
          throw new Error(`Token invalid or message no longer in queue: ${String(command.token ?? "")}`);
        }
        return {
          text: found.item.text,
          kind: found.item.behavior === "steer" ? "steering" : "followUp",
          token: found.item.id,
          images: found.item.images,
          ...(found.item.requestId ? { requestId: found.item.requestId } : {}),
        };
      }

      case "promote_queued_message": {
        if (!this.running) {
          throw new Error("Cannot promote queued message: session is not streaming");
        }
        const token = typeof command.token === "string" ? command.token.trim() : "";
        if (!token) {
          throw new Error("Invalid token: token must be a non-empty string");
        }
        const followIdx = this.followUpQueue.findIndex((i) => i.id === token);
        if (followIdx < 0) {
          throw new Error(`Token invalid or message no longer in follow-up queue: ${token}`);
        }
        const [item] = this.followUpQueue.splice(followIdx, 1);
        item.behavior = "steer";
        this.steeringQueue.push(item);
        this.emitQueueUpdate();
        if (this.running && this.conn) {
          if (this.supportsNativePromptSteer && this.pendingPermissions.size === 0 && this.pendingElicitations.size === 0) {
            this.scheduleNativePromptSteerIfQueued();
          } else if (!this.steeringInterrupt) {
            this.steeringInterrupt = true;
            this.settlePendingPermissions({ outcome: "cancelled" });
            await this.conn.agent.notify(acp.AGENT_METHODS.session_cancel, { sessionId: this.rawSessionId }).catch(() => {});
          }
        }
        return {
          version: 2,
          queuedMessages: this.getQueuedMessages(),
        };
      }

      case "recall_queued_message": {
        const found = this.findQueuedItem(command);
        if (!found) {
          throw new Error(`Token invalid or message no longer in queue: ${String(command.token ?? "")}`);
        }
        found.list.splice(found.listIndex, 1);
        if (found.item.requestId) {
          this.handledRequestIds.delete(found.item.requestId);
          try { recallPromptDelivery(this.id, found.item.requestId); } catch {}
        }
        this.emitQueueUpdate();
        const kind = found.item.behavior === "steer" ? "steering" : "followUp";
        return {
          version: 2,
          text: found.item.text,
          kind,
          token: found.item.id,
          images: found.item.images,
          ...(found.item.requestId
            ? { requestId: found.item.requestId, recalledPromptRequestIds: [found.item.requestId] }
            : {}),
        };
      }

      case "delete_queued_message": {
        const found = this.findQueuedItem(command);
        if (!found) {
          throw new Error(`Token invalid or message no longer in queue: ${String(command.token ?? "")}`);
        }
        found.list.splice(found.listIndex, 1);
        if (found.item.requestId) {
          this.handledRequestIds.delete(found.item.requestId);
          try { cancelPromptDelivery(this.id, found.item.requestId); } catch {}
        }
        this.emitQueueUpdate();
        return {
          version: 2,
          success: true,
          ...(found.item.requestId ? { cancelledPromptRequestIds: [found.item.requestId] } : {}),
        };
      }

      case "recall_all_queued_messages": {
        const expectedTokens = command.tokens;
        if (!Array.isArray(expectedTokens)) {
          throw new Error("expectedTokens is required and must be an array of string tokens");
        }
        const items = this.allQueuedItems();
        const currentTokens = items.map((i) => i.id);
        if (
          currentTokens.length !== expectedTokens.length ||
          currentTokens.some((tok, idx) => tok !== expectedTokens[idx])
        ) {
          throw new Error("Queue state changed concurrently: expectedTokens mismatch");
        }
        const entries = items.map((i) => ({
          token: i.id,
          text: i.text,
          kind: (i.behavior === "steer" ? "steering" : "followUp") as "steering" | "followUp",
          images: i.images,
          ...(i.requestId ? { requestId: i.requestId } : {}),
        }));
        for (const item of items) {
          if (item.requestId) {
            this.handledRequestIds.delete(item.requestId);
            try { recallPromptDelivery(this.id, item.requestId); } catch {}
          }
        }
        this.steeringQueue = [];
        this.followUpQueue = [];
        this.emitQueueUpdate();
        return {
          version: 2,
          entries,
          recalledPromptRequestIds: items.map((i) => i.requestId).filter((id): id is string => Boolean(id)),
        };
      }

      case "reorder_queued_message": {
        const expectedTokens = command.tokens;
        const token = typeof command.token === "string" ? command.token : "";
        const targetToken = typeof command.targetToken === "string" ? command.targetToken : "";
        const items = this.allQueuedItems();
        const currentTokens = items.map((i) => i.id);
        if (
          !Array.isArray(expectedTokens) ||
          currentTokens.length !== expectedTokens.length ||
          currentTokens.some((tok, idx) => tok !== expectedTokens[idx])
        ) {
          throw new Error("Queue state changed concurrently: expectedTokens mismatch");
        }
        const from = currentTokens.indexOf(token);
        const to = currentTokens.indexOf(targetToken);
        const split = this.steeringQueue.length;
        if (from < 0 || to < 0 || (from < split) !== (to < split)) {
          throw new Error("Invalid reorder: messages must belong to the same queue");
        }
        if (from !== to) {
          const list = from < split ? this.steeringQueue : this.followUpQueue;
          const fromIdx = from < split ? from : from - split;
          const toIdx = to < split ? to : to - split;
          const [moved] = list.splice(fromIdx, 1);
          list.splice(toIdx, 0, moved);
          this.emitQueueUpdate();
        }
        return {
          version: 2,
          queuedMessages: this.getQueuedMessages(),
        };
      }

      case "clear_queue": {
        const items = this.allQueuedItems();
        for (const item of items) {
          if (item.requestId) {
            this.handledRequestIds.delete(item.requestId);
            try { recallPromptDelivery(this.id, item.requestId); } catch {}
          }
        }
        this.steeringQueue = [];
        this.followUpQueue = [];
        this.emitQueueUpdate();
        return {
          ok: true,
          recalled: items.map((i) => ({ text: i.text, images: i.images, requestId: i.requestId ?? null })),
          text: items.map((i) => i.text).filter(Boolean).join("\n\n"),
          queuedMessages: this.getQueuedMessages(),
        };
      }

      case "abort": {
        this.steeringInterrupt = false;
        this.abortRequested = true;
        this.clearNativeSteerTimer();
        this.cancelUnsettledReplyVerification();
        this.stopInactivityWatchdog();
        this.profileMcpAbort?.abort();
        this.settlePendingPermissions({ outcome: "cancelled" });
        if (this.conn) {
          await this.conn.agent.notify(acp.AGENT_METHODS.session_cancel, { sessionId: this.rawSessionId }).catch(() => {});
        }
        return { ok: true };
      }

      case "prompt": {
        await this.ensureConnected("load");
        const text = typeof command.message === "string" ? command.message : "";
        const images = normalizeIncomingAcpImages(command.images);
        if (!text && images.length === 0) throw new Error("Prompt message is empty");

        const requestId = typeof command.requestId === "string" && command.requestId.trim()
          ? command.requestId.trim()
          : undefined;
        if (requestId && this.handledRequestIds.has(requestId)) {
          return {
            success: true,
            accepted: true,
            duplicate: true,
            queuedMessages: this.getQueuedMessages(),
            requestId,
          };
        }
        if (requestId) {
          this.handledRequestIds.add(requestId);
          if (this.handledRequestIds.size > 200) {
            const oldest = this.handledRequestIds.values().next().value;
            if (oldest) this.handledRequestIds.delete(oldest);
          }
        }

        if (this.running) {
          const behavior: "steer" | "followUp" = command.streamingBehavior === "steer" ? "steer" : "followUp";
          const entry: QueuedAcpPrompt = {
            id: randomUUID(),
            text,
            images,
            requestId,
            behavior,
          };
          if (behavior === "steer") this.steeringQueue.push(entry);
          else this.followUpQueue.push(entry);
          this.emitQueueUpdate();
          if (behavior === "steer" && this.conn) {
            if (this.supportsNativePromptSteer && this.pendingPermissions.size === 0 && this.pendingElicitations.size === 0) {
              this.scheduleNativePromptSteerIfQueued();
            } else if (!this.steeringInterrupt) {
              this.steeringInterrupt = true;
              this.settlePendingPermissions({ outcome: "cancelled" });
              await this.conn.agent.notify(acp.AGENT_METHODS.session_cancel, { sessionId: this.rawSessionId }).catch(() => {});
            }
          }
          return {
            success: true,
            accepted: true,
            queued: true,
            queuedMessages: this.getQueuedMessages(),
            ...(requestId ? { requestId } : {}),
          };
        }

        this.startPromptLoop({ text, images, requestId });

        return {
          success: true,
          accepted: true,
          queuedMessages: this.getQueuedMessages(),
          ...(requestId ? { requestId } : {}),
        };
      }

      default:
        return { ok: true };
    }
  }

  async dispose(): Promise<void> {
    this.stopLiveSpeedPolling(false);
    this.clearNativeSteerTimer();
    this.cancelUnsettledReplyVerification();
    this.stopInactivityWatchdog();
    this.profileMcpAbort?.abort();
    this.cleanupProfileMcpLogFile();
    this.settlePendingPermissions({ outcome: "cancelled" });
    try {
      if (this.conn) {
        await this.conn.agent.request(acp.AGENT_METHODS.session_close, { sessionId: this.rawSessionId }).catch(() => {});
        this.conn.close();
      }
    } finally {
      this.connected = false;
      this.killAllTerminals();
      this.conn = null;
      if (this.child && !this.child.killed) this.child.kill("SIGTERM");
      this.child = null;
    }
  }
}

export function peekAcpRuntime(sessionId: string): AcpRuntime | undefined {
  return runtimeMap().get(sessionId);
}

export function refreshActiveAcpRuntimeSettings(next: AcpSettings): void {
  for (const runtime of runtimeMap().values()) {
    runtime.refreshSettings(next);
  }
}

export async function disposeAllAcpRuntimes(): Promise<void> {
  const map = runtimeMap();
  const runtimes = [...map.values()];
  map.clear();
  await Promise.allSettled(runtimes.map((runtime) => runtime.dispose()));
}

export async function getAcpRuntime(sessionId: string, cwdHint?: string): Promise<AcpRuntime> {
  const rawId = decodeAcpSessionId(sessionId);
  const map = runtimeMap();
  const inFlight = inFlightRuntimeMap();
  const existing = map.get(sessionId);
  if (existing) {
    existing.touchActivity();
    if (!existing.isAlive() || existing.isReplaying()) {
      const pending = inFlight.get(sessionId);
      if (pending) return await pending;
      await existing.ensureConnected("load");
    }
    return existing;
  }
  const pending = inFlight.get(sessionId);
  if (pending) return await pending;

  const task = (async (): Promise<AcpRuntime> => {
    let cwd = cwdHint;
    let title: string | undefined;
    const journal = await readAcpSessionJournal(rawId).catch(() => null);
    if (!cwd) {
      if (journal?.cwd) {
        cwd = journal.cwd;
        title = journal.title;
      } else {
        const listed = await listAcpSessions();
        const match = listed.find((s) => s.id === sessionId);
        cwd = match?.cwd || "/workspace";
        title = match?.name;
      }
    }
    const titleLocked = Boolean(journal?.titleLocked);
    if (journal?.title && (titleLocked || !title)) {
      title = journal.title;
    }
    const runtime = new AcpRuntime(sessionId, cwd, title, titleLocked);
    map.set(sessionId, runtime);
    try {
      await runtime.ensureConnected("load");
    } catch (err) {
      if (map.get(sessionId) === runtime) {
        map.delete(sessionId);
      }
      await runtime.dispose().catch(() => {});
      throw err;
    }
    return runtime;
  })();

  inFlight.set(sessionId, task);
  try {
    return await task;
  } finally {
    if (inFlight.get(sessionId) === task) {
      inFlight.delete(sessionId);
    }
  }
}

export async function readAcpSessionStateFast(
  sessionId: string,
  isExtensionUiQuery = false,
): Promise<Record<string, unknown>> {
  const existing = peekAcpRuntime(sessionId);
  if (existing?.isAlive()) {
    existing.touchActivity();
    if (isExtensionUiQuery) {
      return {
        running: existing.isStreaming,
        runtimeAlive: true,
        pendingExtensionUiRequests: existing.getPendingExtensionUiRequests(),
      };
    }
    return {
      running: existing.isStreaming,
      runtimeAlive: true,
      state: existing.getState(),
    };
  }
  if (isExtensionUiQuery) {
    return {
      running: false,
      runtimeAlive: false,
      pendingExtensionUiRequests: [],
    };
  }
  const rawId = decodeAcpSessionId(sessionId);
  const journal = await readAcpSessionJournal(rawId).catch(() => null);
  const cachedEntry = acpDiscoveryState().cachedSessionList?.sessions.find((s) => s.id === sessionId);
  const modelId = journal?.modelId || "gemini-4-neon";
  const thinkingLevel = journal?.thinkingLevel || "high";
  const cwd = journal?.cwd || cachedEntry?.cwd || "/workspace";
  return {
    running: false,
    runtimeAlive: false,
    state: {
      sessionId,
      cwd,
      sessionName: journal?.title || cachedEntry?.name,
      isStreaming: false,
      taskTiming: null,
      model: { provider: ACP_PROVIDER_ID, id: modelId, modelId },
      thinkingLevel,
      modeId: journal?.modeId || "default",
      autoCompactionEnabled: false,
      contextUsage: journal?.latestContextUsage ?? null,
      queuedMessages: { steering: [], followUp: [], requestIds: { steering: [], followUp: [] }, queueTokens: { steering: [], followUp: [] } },
      availableModels: acpDiscoveryState().cachedCatalog?.models ?? [],
      availableModes: [...DEFAULT_ACP_MODES],
    },
  };
}

/**
 * Returns a lazy AgentEventStreamSession for ACP sessions so opening a cold
 * historical session never spawns a 300 MB `agy` child process solely to idle-listen.
 * The moment any live AcpRuntime starts for this sessionId, listeners auto-bind.
 */
export function getAcpEventStreamSession(sessionId: string): AgentEventStreamSession {
  const existing = peekAcpRuntime(sessionId);
  if (existing?.isAlive()) {
    return existing;
  }
  return {
    get isStreaming() {
      return peekAcpRuntime(sessionId)?.isStreaming ?? false;
    },
    get streamingMessage() {
      return peekAcpRuntime(sessionId)?.streamingMessage ?? null;
    },
    isAlive() {
      return peekAcpRuntime(sessionId)?.isAlive() ?? false;
    },
    isRunning() {
      return peekAcpRuntime(sessionId)?.isRunning() ?? false;
    },
    getCurrentTaskTiming() {
      return peekAcpRuntime(sessionId)?.getCurrentTaskTiming() ?? null;
    },
    getPendingExtensionUiRequests() {
      return peekAcpRuntime(sessionId)?.getPendingExtensionUiRequests() ?? [];
    },
    getSessionSettingsEvent() {
      return peekAcpRuntime(sessionId)?.getSessionSettingsEvent() ?? null;
    },
    onEvent(listener: (event: AgentEventLike) => void): () => void {
      const live = peekAcpRuntime(sessionId);
      if (live) {
        return live.onEvent(listener);
      }
      const registry = pendingEventListenersMap();
      let set = registry.get(sessionId);
      if (!set) {
        set = new Set();
        registry.set(sessionId, set);
      }
      set.add(listener);
      return () => {
        const current = registry.get(sessionId);
        if (current) {
          current.delete(listener);
          if (current.size === 0) registry.delete(sessionId);
        }
        const active = peekAcpRuntime(sessionId);
        if (active) {
          // Detach if it was already promoted to live runtime
          (active as unknown as { listeners?: Set<(event: AgentEventLike) => void> }).listeners?.delete(listener);
        }
      };
    },
  };
}

export async function createAcpSession(cwd: string, command: Record<string, unknown>): Promise<Record<string, unknown>> {
  const settings = await readAcpSettings();
  await mkdir(settings.homeDir, { recursive: true });
  const binaryPath = resolveAcpBinaryPath(settings);
  const placeholderId = encodeAcpSessionId(randomUUID());
  const tempRuntime = new AcpRuntime(placeholderId, cwd);

  // Connect with mode="new" and adopt real ACP sessionId returned by agy acp
  await (tempRuntime as unknown as { ensureConnected(mode: "new" | "load"): Promise<void> }).ensureConnected("new");
  const realSessionId = encodeAcpSessionId(tempRuntime.rawSessionId);
  Object.defineProperty(tempRuntime, "id", { value: realSessionId, enumerable: true, configurable: true });
  tempRuntime.attachPendingListeners(realSessionId);
  runtimeMap().set(realSessionId, tempRuntime);
  invalidateAcpSessionListCache();

  const requestedModel = typeof command.modelId === "string" ? command.modelId.trim() : "";
  if (requestedModel) {
    await tempRuntime.send({ type: "set_model", modelId: requestedModel });
  }
  const requestedThinking = typeof command.thinkingLevel === "string" ? command.thinkingLevel.trim() : "";
  if (requestedThinking) {
    await tempRuntime.send({ type: "set_thinking_level", level: requestedThinking });
  }
  const requestedMode = typeof command.modeId === "string" ? command.modeId.trim() : "";
  if (requestedMode && requestedMode !== "default") {
    await tempRuntime.send({ type: "set_mode", modeId: requestedMode }).catch(() => {});
  }
  if (typeof command.sessionName === "string" && command.sessionName.trim()) {
    await tempRuntime.send({ type: "set_session_name", name: command.sessionName.trim() }).catch(() => {});
  }

  if (command.type === "prompt") {
    const promptRes = await tempRuntime.send(command) as Record<string, unknown>;
    return {
      ...tempRuntime.getState(),
      ...promptRes,
    };
  }
  void binaryPath;
  return tempRuntime.getState();
}

function deriveAcpSessionTimeBounds(
  messages: readonly AgentMessage[],
  isStreaming: boolean,
  fallback?: { created?: string; modified?: string },
): { createdIso: string; modifiedIso: string } {
  let firstTs = 0;
  let lastTs = 0;
  for (const m of messages) {
    const ts = typeof m.timestamp === "number" && Number.isFinite(m.timestamp) && m.timestamp > 0 ? m.timestamp : 0;
    const comp = m.role === "assistant" && typeof m.completedAt === "number" && Number.isFinite(m.completedAt) && m.completedAt > 0
      ? m.completedAt
      : 0;
    if (ts > 0 && (firstTs === 0 || ts < firstTs)) firstTs = ts;
    const endTs = Math.max(ts, comp);
    if (endTs > lastTs) lastTs = endTs;
  }
  const nowIso = new Date().toISOString();
  const createdIso = firstTs > 0 ? new Date(firstTs).toISOString() : (fallback?.created || nowIso);
  const modifiedIso = isStreaming
    ? nowIso
    : (lastTs > 0 ? new Date(lastTs).toISOString() : (fallback?.modified || createdIso));
  return { createdIso, modifiedIso };
}

function computeAcpSnapshotRevision(
  messages: readonly AgentMessage[],
  dbFp: { mtimeMs: number; size: number } | null,
): string {
  const last = messages.at(-1) as { timestamp?: number; completedAt?: number } | undefined;
  const tailTs = Math.max(
    typeof last?.timestamp === "number" ? last.timestamp : 0,
    typeof last?.completedAt === "number" ? last.completedAt : 0,
  );
  return dbFp
    ? `acp:v2:${messages.length}:${dbFp.mtimeMs}-${dbFp.size}`
    : `acp:v2:${messages.length}:${tailTs}`;
}

export async function readAcpSession(sessionId: string, request?: Request) {
  if (findSessionDeletionTombstone(sessionId)) {
    throw new AcpBridgeError("Session deleted", 404, "session_deleted");
  }
  const query = request ? new URL(request.url).searchParams : null;
  const force = query?.get("force") === "1";
  const wantsSync = query?.get("sync") === "1";
  const baseRevision = query?.get("baseRevision") || null;
  const rawId = decodeAcpSessionId(sessionId);

  // Fast zero-spawn path (inspired by T3 Code lazy runtime):
  // If no live ACP process exists for this session and we have a fresh
  // persisted transcript snapshot in the sidecar journal whose DB fingerprint
  // matches, serve it in <20ms without spawning a 300 MB `agy` process!
  const existingRuntime = peekAcpRuntime(sessionId);
  if (!existingRuntime && !force) {
    const [journal, settings] = await Promise.all([
      readAcpSessionJournal(rawId).catch(() => null),
      readAcpSettings().catch(() => null),
    ]);
    if (journal?.cachedMessages && journal.cachedMessages.length > 0) {
      const dbFp = settings?.homeDir ? readAcpConversationDbFingerprint(settings.homeDir, rawId) : null;
      const fpMatches = !dbFp
        || (journal.cachedDbMtimeMs === dbFp.mtimeMs && journal.cachedDbSize === dbFp.size);
      if (fpMatches) {
        const messages = journal.cachedMessages;
        const snapshotRevision = computeAcpSnapshotRevision(messages, dbFp);
        if (wantsSync && baseRevision && baseRevision === snapshotRevision && query?.get("lookup") !== "1") {
          return {
            protocol: SESSION_SYNC_PROTOCOL,
            mode: "unchanged" as const,
            revision: snapshotRevision,
          };
        }
        const modelId = journal.modelId || "gemini-4-neon";
        const thinkingLevel = journal.thinkingLevel || "high";
        const stats = mergeSessionStats(undefined, [], messages, {
          resolveRate: (model) => resolveAcpPricingRate(model),
        });
        const totalTokens = stats.tokens.input + stats.tokens.cacheRead + stats.tokens.output;
        const ctxWindow = resolveAcpModelContextWindow(modelId);
        const contextUsage = journal.latestContextUsage
          ?? (totalTokens > 0
            ? {
                tokens: totalTokens,
                contextWindow: ctxWindow,
                percent: Math.max(0, Math.min(100, (totalTokens / ctxWindow) * 100)),
              }
            : null);
        const usage = {
          contextUsage,
          tokens: stats.tokens.total > 0 ? stats.tokens : null,
        };
        const firstUser = messages.find((m) => m.role === "user");
        const firstText = firstUser
          ? (typeof firstUser.content === "string"
              ? firstUser.content
              : firstUser.content.filter((b) => b.type === "text").map((b) => b.text).join(" "))
          : "";
        const cachedEntry = acpDiscoveryState().cachedSessionList?.sessions.find((s) => s.id === sessionId);
        const { createdIso, modifiedIso } = deriveAcpSessionTimeBounds(messages, false, cachedEntry);
        const sessionName = journal.title || cachedEntry?.name;
        const cwd = journal.cwd || cachedEntry?.cwd || "/workspace";
        const [info] = await attachSessionProjectInfo([{
          path: sessionId,
          id: sessionId,
          cwd,
          ...(sessionName ? { name: sessionName } : {}),
          created: createdIso,
          modified: modifiedIso,
          messageCount: messages.length,
          firstMessage: sessionName || firstText || "(Antigravity ACP 会话)",
        }]);
        if (query?.get("lookup") === "1") {
          return query.get("restore") === "1"
            ? { exists: true, sessionId, info }
            : { exists: true, sessionId };
        }
        return {
          sessionId,
          filePath: sessionId,
          header: { type: "session", id: sessionId, cwd, timestamp: createdIso },
          info,
          sessionName,
          totalActiveMs: 0,
          tree: [],
          treeFormat: "summary" as const,
          leafId: null,
          snapshotRevision,
          promptEntryIds: journal.cachedPromptEntryIds ?? {},
          promptEntryAttempts: {},
          stats,
          usage,
          capabilities: { branch: true, compact: true, tools: false },
          context: {
            messages,
            entryIds: messages.map((_, i) => `acp-${i}`),
            oldestEntryId: null,
            hasMore: false,
            thinkingLevel,
            model: { provider: ACP_PROVIDER_ID, modelId },
          },
        };
      }
    }
  }

  const runtime = await getAcpRuntime(sessionId);
  const state = runtime.getState();
  const allMessages = runtime.getMessages();
  const messages = runtime.getSettledMessages();
  const settings = await readAcpSettings().catch(() => null);
  const dbFp = settings?.homeDir ? readAcpConversationDbFingerprint(settings.homeDir, rawId) : null;
  const snapshotRevision = runtime.isStreaming ? null : computeAcpSnapshotRevision(messages, dbFp);
  if (wantsSync && !force && !runtime.isStreaming && snapshotRevision && baseRevision && baseRevision === snapshotRevision && query?.get("lookup") !== "1") {
    return {
      protocol: SESSION_SYNC_PROTOCOL,
      mode: "unchanged" as const,
      revision: snapshotRevision,
    };
  }
  const stats = runtime.buildSessionStats();
  const usage = runtime.buildSessionUsageSnapshot();
  const firstUser = allMessages.find((m) => m.role === "user");
  const firstText = firstUser
    ? (typeof firstUser.content === "string"
        ? firstUser.content
        : firstUser.content.filter((b) => b.type === "text").map((b) => b.text).join(" "))
    : "";
  const cachedEntry = acpDiscoveryState().cachedSessionList?.sessions.find((s) => s.id === sessionId);
  const { createdIso, modifiedIso } = deriveAcpSessionTimeBounds(allMessages, runtime.isStreaming, cachedEntry);
  const [info] = await attachSessionProjectInfo([{
    path: sessionId,
    id: sessionId,
    cwd: state.cwd,
    ...(state.sessionName ? { name: state.sessionName } : {}),
    created: createdIso,
    modified: modifiedIso,
    messageCount: allMessages.length,
    firstMessage: state.sessionName || firstText || "(Antigravity ACP 会话)",
  }]);
  if (query?.get("lookup") === "1") {
    return query.get("restore") === "1"
      ? { exists: true, sessionId, info }
      : { exists: true, sessionId };
  }
  return {
    sessionId,
    filePath: sessionId,
    header: { type: "session", id: sessionId, cwd: state.cwd, timestamp: createdIso },
    info,
    sessionName: state.sessionName,
    totalActiveMs: 0,
    tree: [],
    treeFormat: "summary" as const,
    leafId: null,
    snapshotRevision,
    promptEntryIds: runtime.getPromptEntryIds(),
    promptEntryAttempts: {},
    stats,
    usage,
    capabilities: { branch: runtime.canFork(), compact: true, tools: false },
    context: {
      messages,
      entryIds: messages.map((_, i) => `acp-${i}`),
      oldestEntryId: null,
      hasMore: false,
      thinkingLevel: state.thinkingLevel,
      model: { provider: state.model.provider, modelId: state.model.modelId },
    },
  };
}

export async function acpSessionPage(sessionId: string) {
  const runtime = await getAcpRuntime(sessionId);
  const state = runtime.getState();
  const messages = runtime.getSettledMessages();
  const usage = runtime.buildSessionUsageSnapshot();
  return {
    context: {
      messages,
      entryIds: messages.map((_, i) => `acp-${i}`),
      model: { provider: state.model.provider, modelId: state.model.modelId },
      thinkingLevel: state.thinkingLevel,
      totalTokens: usage.tokens?.total ?? 0,
      hasEarlierMessages: false,
      totalMessages: messages.length,
      cwd: state.cwd,
    },
  };
}

export async function deleteAcpSession(sessionId: string): Promise<{ ok: true }> {
  const rawId = decodeAcpSessionId(sessionId);
  const map = runtimeMap();
  const existing = map.get(sessionId);
  if (existing) {
    await existing.dispose().catch(() => {});
    map.delete(sessionId);
  }
  getAcpProjectStatusLedger().forget(sessionId);
  invalidateAcpSessionListCache();
  await deleteAcpSessionJournal(rawId).catch(() => {});
  const settings = await readAcpSettings();
  try {
    await withOneShotAcpConnection(settings, async (agent) => {
      await agent.request(acp.AGENT_METHODS.session_delete, { sessionId: rawId }).catch(() => {});
    });
  } catch {
    // Ignore if session already removed or delete unsupported
  }
  if (/^[a-zA-Z0-9._-]+$/.test(rawId) && settings.homeDir) {
    const cliRoot = join(settings.homeDir, ".gemini", "antigravity-cli");
    await rm(join(cliRoot, "brain", rawId), { recursive: true, force: true }).catch(() => {});
    await rm(join(cliRoot, "annotations", `${rawId}.pbtxt`), { force: true }).catch(() => {});
  }
  return { ok: true };
}

function buildSearchSnippet(source: string, matchStart: number, matchLen: number): { before: string; match: string; after: string } {
  const ctx = 36;
  const start = Math.max(0, matchStart - ctx);
  const end = Math.min(source.length, matchStart + matchLen + ctx);
  return {
    before: (start > 0 ? "…" : "") + source.slice(start, matchStart),
    match: source.slice(matchStart, matchStart + matchLen),
    after: source.slice(matchStart + matchLen, end) + (end < source.length ? "…" : ""),
  };
}

function extractSearchableMessageText(msg: AgentMessage): string {
  if (msg.role === "user") {
    return typeof msg.content === "string"
      ? msg.content
      : msg.content.filter((b) => b.type === "text").map((b) => b.text).join(" ");
  }
  if (msg.role === "assistant" && Array.isArray(msg.content)) {
    return msg.content
      .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join(" ");
  }
  if (msg.role === "toolResult" && Array.isArray(msg.content)) {
    return msg.content
      .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join(" ");
  }
  return "";
}

export async function searchAcpSessions(
  query: string,
  signal?: AbortSignal,
  targetSessionId?: string,
): Promise<SessionSearchResponse> {
  const results: SessionSearchResult[] = [];
  if (!query || signal?.aborted) return { results, truncated: false };
  const needle = query.toLocaleLowerCase();
  const maxResults = 120;
  const sessions = await listAcpSessions(false).catch(() => [] as SessionInfo[]);
  const live = runtimeMap();
  const candidates = targetSessionId
    ? sessions.filter((s) => s.id === targetSessionId)
    : sessions;
  for (const session of candidates) {
    if (findSessionDeletionTombstone(session.id)) continue;
    if (signal?.aborted || results.length >= maxResults) {
      return { results, truncated: results.length >= maxResults };
    }
    const ts = Date.parse(session.modified || session.created || "");
    const searchTimestamp = Number.isFinite(ts) ? ts : null;
    const runtime = live.get(session.id);
    let matchedInMessages = false;
    if (runtime) {
      const msgs = runtime.getMessages();
      for (let i = 0; i < msgs.length; i += 1) {
        const text = extractSearchableMessageText(msgs[i]);
        if (!text) continue;
        const idx = text.toLocaleLowerCase().indexOf(needle);
        if (idx >= 0) {
          matchedInMessages = true;
          const snippet = buildSearchSnippet(text, idx, needle.length);
          results.push({
            session,
            searchTimestamp,
            entryId: `acp-${i}`,
            blockIndex: i,
            ...snippet,
          });
          if (results.length >= maxResults) {
            return { results, truncated: true };
          }
        }
      }
    }
    if (!matchedInMessages) {
      const hay = [session.name, session.firstMessage, session.cwd, session.id].filter(Boolean).join(" · ");
      const idx = hay.toLocaleLowerCase().indexOf(needle);
      if (idx >= 0) {
        const snippet = buildSearchSnippet(hay, idx, needle.length);
        results.push({
          session,
          searchTimestamp,
          blockIndex: 0,
          ...snippet,
        });
      }
    }
  }
  return { results, truncated: false };
}


export async function hasAcpPersistedRequest(
  sessionId: string,
  requestId: string,
  expectedText?: string,
): Promise<boolean> {
  const rawId = decodeAcpSessionId(sessionId);
  const live = runtimeMap().get(sessionId);
  if (live?.hasPersistedUserRequest(requestId, expectedText)) {
    return true;
  }
  const journal = await readAcpSessionJournal(rawId).catch(() => null);
  if (!journal) return false;
  if (journal.userTurns.some((turn) => turn.requestId === requestId)) {
    return true;
  }
  const normalized = expectedText ? normalizeAcpPromptText(expectedText) : "";
  if (normalized) {
    return journal.userTurns.some((turn) => normalizeAcpPromptText(turn.text) === normalized);
  }
  return false;
}

export async function acpNavigationIndex(sessionId: string): Promise<{
  totalTurns: number;
  turns: Array<{ number: number; preview: string }>;
}> {
  const runtime = await getAcpRuntime(sessionId);
  const messages = runtime.getMessages();
  const turns: Array<{ number: number; preview: string }> = [];
  let turnNumber = 0;
  for (const msg of messages) {
    if (msg.role !== "user") continue;
    turnNumber += 1;
    if (turns.length >= 1000) continue;
    const rawText = typeof msg.content === "string"
      ? msg.content
      : msg.content.filter((b) => b.type === "text").map((b) => b.text).join(" ");
    const clean = rawText.replace(/\s+/g, " ").trim();
    const preview = Array.from(clean).slice(0, 200).join("");
    turns.push({ number: turnNumber, preview: preview || `第 ${turnNumber} 轮` });
  }
  return { totalTurns: turnNumber, turns };
}

const ACP_SUBAGENT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function unwrapAgyToolArg(value: unknown): string {
  if (typeof value !== "string") {
    return value === undefined || value === null ? "" : String(value);
  }
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      // Keep original string if not JSON-encoded.
    }
  }
  return value;
}

function toUnixSeconds(value: string | number | undefined): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1_000_000_000_000 ? Math.floor(value / 1000) : Math.floor(value);
  }
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  return undefined;
}

interface DiscoveredAcpSubagent {
  id: string;
  parentId: string;
  title: string;
  nickname?: string;
  role?: string;
  status: string;
  updated?: number;
}

async function discoverAcpLocalSubagents(
  rawSessionId: string,
  parentSessionId: string,
  homeDir: string,
  parentRunning: boolean,
): Promise<DiscoveredAcpSubagent[]> {
  if (!ACP_SUBAGENT_UUID_RE.test(rawSessionId) || !homeDir) return [];
  const brainDir = join(homeDir, ".gemini", "antigravity-cli", "brain");
  const parentTranscript = join(brainDir, rawSessionId, ".system_generated", "logs", "transcript.jsonl");
  if (!existsSync(parentTranscript)) return [];

  let rawText = "";
  try {
    const st = await stat(parentTranscript);
    if (st.size <= 0 || st.size > 16 * 1024 * 1024) return [];
    rawText = await readFile(parentTranscript, "utf8");
  } catch {
    return [];
  }

  const pendingInvocations: Array<{ role?: string; typeName?: string; prompt?: string; createdAt?: string }> = [];
  const discovered = new Map<string, { role?: string; typeName?: string; prompt?: string; createdAt?: string }>();
  const repliedSenders = new Set<string>();

  for (const line of rawText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const createdAt = typeof obj.created_at === "string" ? obj.created_at : undefined;
    if (obj.type === "PLANNER_RESPONSE" && Array.isArray(obj.tool_calls)) {
      for (const tc of obj.tool_calls) {
        if (!tc || typeof tc !== "object") continue;
        const rec = tc as { name?: unknown; args?: Record<string, unknown> };
        if (rec.name !== "invoke_subagent") continue;
        const args = rec.args && typeof rec.args === "object" ? rec.args : {};
        pendingInvocations.push({
          role: unwrapAgyToolArg(args.Role).trim() || undefined,
          typeName: unwrapAgyToolArg(args.TypeName).trim() || undefined,
          prompt: unwrapAgyToolArg(args.Prompt).trim() || undefined,
          createdAt,
        });
      }
      continue;
    }
    const content = typeof obj.content === "string" ? obj.content : "";
    if (!content) continue;
    if (obj.type === "GENERIC" && content.includes("Created the following subagent:")) {
      const idMatch = content.match(/"conversationId"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i);
      if (idMatch) {
        const subId = idMatch[1];
        const spec = pendingInvocations.shift() ?? {};
        if (!discovered.has(subId)) {
          discovered.set(subId, { ...spec, createdAt: spec.createdAt ?? createdAt });
        }
      }
    } else if (obj.type === "SYSTEM_MESSAGE") {
      for (const m of content.matchAll(/\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi)) {
        repliedSenders.add(m[1]);
      }
    }
  }

  if (discovered.size === 0) return [];
  const results: DiscoveredAcpSubagent[] = [];
  for (const [subId, meta] of discovered.entries()) {
    const childTranscript = join(brainDir, subId, ".system_generated", "logs", "transcript.jsonl");
    let status = repliedSenders.has(subId) ? "completed" : (parentRunning ? "inProgress" : "interrupted");
    let updated = toUnixSeconds(meta.createdAt);
    try {
      const childStat = await stat(childTranscript);
      updated = Math.floor(childStat.mtimeMs / 1000);
      if (childStat.size > 0 && childStat.size <= 8 * 1024 * 1024) {
        const childText = await readFile(childTranscript, "utf8");
        const lines = childText.trimEnd().split(/\r?\n/);
        for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i -= 1) {
          try {
            const last = JSON.parse(lines[i]) as Record<string, unknown>;
            const lastStatus = typeof last.status === "string" ? last.status.toUpperCase() : "";
            if (lastStatus === "ERROR" || lastStatus === "FAILED") {
              status = "failed";
              break;
            }
            if (
              last.type === "PLANNER_RESPONSE"
              && lastStatus === "DONE"
              && (!Array.isArray(last.tool_calls) || last.tool_calls.length === 0)
            ) {
              status = "completed";
              break;
            }
            if (repliedSenders.has(subId)) {
              status = "completed";
              break;
            }
            break;
          } catch {
            continue;
          }
        }
      }
    } catch {
      // Child transcript may not exist yet while starting.
    }
    const promptSummary = meta.prompt
      ? meta.prompt.split(/\r?\n/, 1)[0].trim().slice(0, 80)
      : "";
    results.push({
      id: subId,
      parentId: parentSessionId,
      title: meta.role || promptSummary || subId.slice(0, 12),
      ...(meta.role ? { nickname: meta.role } : {}),
      ...(meta.typeName ? { role: meta.typeName } : {}),
      status,
      updated,
    });
  }
  return results;
}

async function readAcpLocalSubagentTurns(
  subId: string,
  homeDir: string,
  fallbackStatus: string,
): Promise<Array<{ id: string; status?: string; messages: Array<{ id: string; role: string; kind?: string; text?: string; title?: string; output?: string }> }>> {
  if (!ACP_SUBAGENT_UUID_RE.test(subId) || !homeDir) return [];
  const childTranscript = join(homeDir, ".gemini", "antigravity-cli", "brain", subId, ".system_generated", "logs", "transcript.jsonl");
  if (!existsSync(childTranscript)) return [];

  let rawText = "";
  try {
    const st = await stat(childTranscript);
    if (st.size <= 0 || st.size > 8 * 1024 * 1024) return [];
    rawText = await readFile(childTranscript, "utf8");
  } catch {
    return [];
  }

  const messages: Array<{ id: string; role: string; kind?: string; text?: string; title?: string; output?: string }> = [];
  const lines = rawText.split(/\r?\n/);
  let msgSeq = 0;
  let capturedPrompt = false;

  for (const line of lines) {
    if (!line.trim() || messages.length >= 160) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const content = typeof obj.content === "string" ? obj.content.trim() : "";
    if (!capturedPrompt && (obj.type === "SYSTEM_MESSAGE" || obj.type === "USER_INPUT") && content) {
      capturedPrompt = true;
      const cleaned = content
        .replace(/^The following is a <SYSTEM_MESSAGE>[\s\S]*?<SYSTEM_MESSAGE>\s*/i, "")
        .replace(/<\/SYSTEM_MESSAGE>\s*$/i, "")
        .trim();
      messages.push({
        id: `acp-sub-msg-${++msgSeq}`,
        role: "user",
        text: cleaned.slice(0, 4000),
      });
      continue;
    }
    if (obj.type === "PLANNER_RESPONSE") {
      if (Array.isArray(obj.tool_calls)) {
        for (const tc of obj.tool_calls) {
          if (!tc || typeof tc !== "object") continue;
          const rec = tc as { name?: unknown; args?: Record<string, unknown> };
          const name = typeof rec.name === "string" ? rec.name : "tool";
          const args = rec.args && typeof rec.args === "object" ? rec.args : {};
          if (name === "send_message") {
            const report = unwrapAgyToolArg(args.Message).trim();
            if (report) {
              messages.push({
                id: `acp-sub-msg-${++msgSeq}`,
                role: "assistant",
                text: report.slice(0, 24000),
              });
            }
          } else {
            const summaryPairs = Object.entries(args)
              .slice(0, 3)
              .map(([k, v]) => `${k}: ${unwrapAgyToolArg(v).replace(/\s+/g, " ").trim().slice(0, 140)}`);
            messages.push({
              id: `acp-sub-msg-${++msgSeq}`,
              role: "activity",
              kind: "storedToolEvent",
              title: name,
              text: summaryPairs.join("\n"),
            });
          }
        }
      }
      if (content) {
        messages.push({
          id: `acp-sub-msg-${++msgSeq}`,
          role: "assistant",
          text: content.slice(0, 12000),
        });
      }
    }
  }

  return messages.length > 0
    ? [{ id: "acp-sub-turn-1", status: fallbackStatus, messages }]
    : [];
}

export async function getAcpSubagents(sessionId: string, agentId?: string | null) {
  const rawId = decodeAcpSessionId(sessionId);
  const live = peekAcpRuntime(sessionId);
  const settings = await readAcpSettings().catch(() => null);
  const homeDir = settings?.homeDir || "";

  const merged = new Map<string, DiscoveredAcpSubagent>();
  if (live) {
    for (const item of live.getSubagents()) {
      merged.set(item.id, {
        id: item.id,
        parentId: sessionId,
        title: item.title || item.id,
        ...(item.nickname ? { nickname: item.nickname } : {}),
        ...(item.role ? { role: item.role } : {}),
        status: item.status || "unknown",
        updated: toUnixSeconds(item.updatedAt),
      });
    }
  }
  const localSubagents = await discoverAcpLocalSubagents(
    rawId,
    sessionId,
    homeDir,
    Boolean(live?.isStreaming),
  );
  for (const item of localSubagents) {
    const existing = merged.get(item.id);
    if (!existing) {
      merged.set(item.id, item);
    } else {
      merged.set(item.id, {
        ...item,
        ...existing,
        updated: existing.updated ?? item.updated,
      });
    }
  }

  const list = [...merged.values()].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  if (agentId) {
    const found = list.find((item) => item.id === agentId);
    if (!found) {
      throw new AcpBridgeError("未找到对应的 Antigravity 子智能体记录", 404, "ACP_SUBAGENT_NOT_FOUND");
    }
    const turns = await readAcpLocalSubagentTurns(found.id, homeDir, found.status);
    return {
      id: found.id,
      parentId: sessionId,
      title: found.title,
      ...(found.nickname ? { nickname: found.nickname } : {}),
      ...(found.role ? { role: found.role } : {}),
      status: found.status,
      turns,
      historyComplete: true,
      saved: true,
      updated: found.updated,
    };
  }
  return {
    agents: list.map((item) => ({
      id: item.id,
      parentId: sessionId,
      title: item.title,
      ...(item.nickname ? { nickname: item.nickname } : {}),
      ...(item.role ? { role: item.role } : {}),
      updated: item.updated,
      archived: false,
      status: item.status,
    })),
    limited: false,
  };
}

export async function markAcpCompletionsViewed(sessionId: string, turnIds: string[]): Promise<void> {
  const rawId = decodeAcpSessionId(sessionId);
  await recordAcpViewedTurns(rawId, turnIds);
}
