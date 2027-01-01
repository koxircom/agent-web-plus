import { spawn, type ChildProcessByStdio } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AgentEventLike } from "../agent-event-wire";
import type { AgentEventStreamSession } from "../agent-event-stream";
import { SESSION_SYNC_PROTOCOL } from "../session-sync-protocol";
import {
  decodeCodexSessionId,
  encodeNativeCodexSessionId,
  isNativeCodexSessionId,
} from "../codex-connection-session-id";
import { ProjectStatusLedger } from "../project-status-ledger";
import {
  isLiveFeishuDeliveryBlocked,
  notifyDurableRunTerminal,
} from "../feishu-webhook-notifier";
import {
  cancelPromptDelivery,
  commitPromptDelivery,
  recallPromptDelivery,
} from "../prompt-delivery";
import { onModelsCacheInvalidate } from "../models-cache";
import { attachSessionProjectInfo, getSessionListVersion, invalidateSessionListCache } from "../session-reader";
import { createTaskTiming, type TaskTiming } from "../task-timing";
import type { AgentMessage, AgentUsage, ExtensionUiRequest, SessionInfo } from "../types";
import { readInstalledCodexCliVersion } from "./codex-cli-updater";
import {
  clearNativeCodexAuthFiles,
  readNativeCodexSettings,
  resolveNativeCodexBinaryPath,
  saveNativeCodexSettings,
  toPublicNativeCodexSettings,
  type NativeCodexSettings,
  type PublicNativeCodexSettings,
} from "./codex-native-settings";
import {
  ensureCodexSharedEnvironment,
  resolveWorkspaceExtraSkillRoots,
  type CodexSharedEnvSyncResult,
} from "./shared-agent-env";
import {
  discoverCodexPiSharedCatalog,
  formatCodexThreadPublicModelId,
  parsePiSharedCodexModelId,
  type CodexPiSharedCatalog,
  type CodexPiSharedProviderConfig,
} from "./codex-pi-shared-models";

export const NATIVE_CODEX_PROVIDER_ID = "codex";

export const DEFAULT_CODEX_MODES: ReadonlyArray<{ id: "default" | "plan"; name: string; description: string }> = [
  { id: "default", name: "Default", description: "默认执行模式，可直接读写文件与执行命令" },
  { id: "plan", name: "Plan", description: "计划模式，先产出实施计划再执行变更" },
];

const CODEX_NATIVE_SLASH_COMMANDS: ReadonlyArray<{ name: string; description: string; source: "extension" }> = [
  { name: "review", description: "运行 Codex 原生代码审查（默认未提交更改；支持 --base <分支> / --commit <sha> / 自定义说明）", source: "extension" },
  { name: "compact", description: "立即压缩当前 Codex 会话上下文", source: "extension" },
  { name: "plan", description: "切换到 Codex 计划协作模式（先分析方案再修改）", source: "extension" },
  { name: "default", description: "切换回 Codex 默认执行模式", source: "extension" },
  { name: "fast", description: "切换 Codex 极速模式（Fast / 标准，支持 /fast on 或 /fast off）", source: "extension" },
  { name: "revert", description: "将 Codex 会话回滚到上一轮对话之前", source: "extension" },
];

function normalizeCodexModeId(raw: unknown): "default" | "plan" | null {
  if (raw === "plan" || raw === "default") return raw;
  return null;
}

function normalizeCodexServiceTier(raw: unknown): "default" | "fast" | null {
  if (raw === "fast") return "fast";
  if (raw === "default" || raw === "standard" || raw === null) return "default";
  return null;
}

export function parseCodexReviewTarget(command: Record<string, unknown>, rawArgs?: string): Record<string, unknown> {
  if (command.target && typeof command.target === "object" && !Array.isArray(command.target)) {
    const t = command.target as Record<string, unknown>;
    if (typeof t.type === "string" && ["uncommittedChanges", "baseBranch", "commit", "custom"].includes(t.type)) {
      return t;
    }
  }
  const text = (typeof command.instructions === "string" ? command.instructions : (rawArgs ?? "")).trim();
  if (!text) return { type: "uncommittedChanges" };
  const baseMatch = /^(?:--base|base)\s+(\S+)$/i.exec(text);
  if (baseMatch) return { type: "baseBranch", branch: baseMatch[1]! };
  const commitMatch = /^(?:--commit|commit)\s+([0-9a-f]{6,40})(?:\s+(.+))?$/i.exec(text);
  if (commitMatch) {
    return {
      type: "commit",
      sha: commitMatch[1]!,
      ...(commitMatch[2] ? { title: commitMatch[2].trim() } : {}),
    };
  }
  return { type: "custom", instructions: text };
}

function summarizeCollabAgentStates(states: unknown): string {
  if (!states || typeof states !== "object") return "";
  const entries = Object.entries(states as Record<string, unknown>);
  if (entries.length === 0) return "";
  return entries
    .map(([tid, st]) => {
      if (!st || typeof st !== "object") return `${tid}: ${String(st)}`;
      const rec = st as Record<string, unknown>;
      const status = typeof rec.status === "string" ? rec.status : "unknown";
      const msg = typeof rec.message === "string" && rec.message.trim()
        ? ` — ${rec.message.trim().slice(0, 240)}`
        : "";
      return `${tid.slice(0, 12)}: ${status}${msg}`;
    })
    .join("\n");
}

function scanColdCodexSkills(
  homeDir: string | undefined,
  cwd: string,
): Array<{ name: string; description?: string; source: "skill" }> {
  const seen = new Set<string>();
  const out: Array<{ name: string; description?: string; source: "skill" }> = [];
  const roots = [
    homeDir ? join(homeDir, "skills") : "",
    join(getAgentDir(), "skills"),
    cwd ? join(cwd, ".agents", "skills") : "",
    cwd ? join(cwd, ".pi", "skills") : "",
  ].filter((r) => r && existsSync(r));
  for (const root of roots) {
    let entries;
    try { entries = readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if ((!ent.isDirectory() && !ent.isSymbolicLink()) || ent.name.startsWith(".")) continue;
      const skillMd = join(root, ent.name, "SKILL.md");
      if (!existsSync(skillMd)) continue;
      let name = ent.name;
      let description = "";
      try {
        const raw = readFileSync(skillMd, "utf8").slice(0, 2048);
        const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
        if (fm) {
          const nMatch = /^name:\s*(.+)$/m.exec(fm[1]!);
          const dMatch = /^description:\s*(.+)$/m.exec(fm[1]!);
          if (nMatch?.[1]) name = nMatch[1].trim().replace(/^["']|["']$/g, "");
          if (dMatch?.[1]) description = dMatch[1].trim().replace(/^["']|["']$/g, "");
        }
      } catch {}
      const key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      out.push({ name, ...(description ? { description } : {}), source: "skill" });
    }
  }
  return out;
}

export class NativeCodexError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status = 502, code?: string) {
    super(message);
    this.name = "NativeCodexError";
    this.status = status;
    this.code = code;
  }
}

export interface NativeCodexModelItem {
  id: string;
  name: string;
  description?: string;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: string[];
  isDefault?: boolean;
}

export interface NativeCodexAccountInfo {
  type: "chatgpt" | "apiKey" | "custom" | string;
  email?: string | null;
  planType?: string | null;
  workspaceName?: string | null;
}

export interface NativeCodexEnvironmentStatus {
  installed: boolean;
  binaryPath: string;
  version: string | null;
  authenticated: boolean;
  account: NativeCodexAccountInfo | null;
  authReason: string | null;
  models: NativeCodexModelItem[];
  currentModelId: string | null;
  thinkingLevelsByModel: Record<string, string[]>;
  currentThinkingLevel: string | null;
  sharedEnv: CodexSharedEnvSyncResult | null;
  settings: PublicNativeCodexSettings;
  error?: string;
}

export interface NativeCodexLoginFlowSnapshot {
  flowId: string;
  kind: "device" | "oauth";
  loginId: string | null;
  verificationUrl: string | null;
  userCode: string | null;
  authUrl: string | null;
  completed: boolean;
  success: boolean;
  error: string | null;
}

type JsonRpcId = number | string;

interface PendingRpcCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  method: string;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveNativeLoginFlow {
  flowId: string;
  kind: "device" | "oauth";
  client: CodexAppServerClient;
  loginId: string | null;
  verificationUrl: string | null;
  userCode: string | null;
  authUrl: string | null;
  completed: boolean;
  success: boolean;
  error: string | null;
  createdAt: number;
  cleanupTimer: ReturnType<typeof setTimeout>;
}

interface CachedCodexSessionListSlot {
  at: number;
  sessions: SessionInfo[];
  retryAfter?: number;
}

interface NativeCodexDiscoveryState {
  generation: number;
  sessionGeneration: number;
  cachedProbe: {
    at: number;
    settingsFp: string;
    status: NativeCodexEnvironmentStatus;
    retryAfter?: number;
  } | null;
  cachedModels: {
    at: number;
    models: NativeCodexModelItem[];
    currentModelId: string | null;
    thinkingLevelsByModel: Record<string, string[]>;
    currentThinkingLevel: string | null;
  } | null;
  cachedActiveSessions: CachedCodexSessionListSlot | null;
  cachedArchivedSessions: CachedCodexSessionListSlot | null;
  cachedPiSharedCatalog: {
    at: number;
    agentDir: string;
    catalog: CodexPiSharedCatalog;
  } | null;
  cachedEnvSync: {
    at: number;
    fingerprint: string;
    sharedEnv: CodexSharedEnvSyncResult | null;
  } | null;
  inFlightPiSharedCatalog: Promise<CodexPiSharedCatalog | null> | null;
  inFlightProbe: Promise<NativeCodexEnvironmentStatus> | null;
  inFlightListActive: Promise<{ sessions: SessionInfo[]; sessionListVersion: number; runningSessionIds: string[]; completionNotificationSuppressedSessionIds: string[] }> | null;
  inFlightListArchived: Promise<{ sessions: SessionInfo[]; sessionListVersion: number; runningSessionIds: string[]; completionNotificationSuppressedSessionIds: string[] }> | null;
}

const RUNTIME_MAP_KEY = Symbol.for("pi-web.codex-native-runtimes");
const INFLIGHT_RUNTIME_MAP_KEY = Symbol.for("pi-web.codex-native-runtimes-inflight");
const INFLIGHT_READ_MAP_KEY = Symbol.for("pi-web.codex-native-reads-inflight");
const PENDING_EVENT_LISTENERS_KEY = Symbol.for("pi-web.codex-native-pending-event-listeners");
const SNAPSHOT_CACHE_KEY = Symbol.for("pi-web.codex-native-snapshot-cache");
const SHARED_CLIENT_POOL_KEY = Symbol.for("pi-web.codex-native-shared-client-pool");
const SHARED_CLIENT_POOL_INFLIGHT_KEY = Symbol.for("pi-web.codex-native-shared-client-pool-inflight");
const SHARED_CLIENT_POOL_GEN_KEY = Symbol.for("pi-web.codex-native-shared-client-pool-gen");
const PI_MODELS_INVALIDATE_HOOK_KEY = Symbol.for("pi-web.codex-native-pi-models-hook");
const IDLE_SWEEPER_KEY = Symbol.for("pi-web.codex-native-idle-sweeper");
const DELETED_SESSIONS_KEY = Symbol.for("pi-web.codex-native-deleted-sessions");
const LOGIN_FLOW_KEY = Symbol.for("pi-web.codex-native-login-flow");
const STATUS_LEDGER_KEY = Symbol.for("pi-web.codex-native-status-ledger");
const DISCOVERY_STATE_KEY = Symbol.for("pi-web.codex-native-discovery-state");
const globals = globalThis as unknown as Record<symbol, unknown>;

const MODEL_CACHE_TTL_MS = 5 * 60_000;
const PROBE_CACHE_FRESH_MS = 15 * 60_000;
const PROBE_CACHE_SWR_MS = 12 * 60 * 60_000;
const SESSION_CACHE_FRESH_MS = 20_000;
const SESSION_CACHE_SWR_MS = 60 * 60_000;
const CACHE_RETRY_BACKOFF_MS = 10_000;
const ENV_SYNC_CACHE_TTL_MS = 5 * 60_000;
const SHARED_CLIENT_IDLE_TTL_MS = 5 * 60_000;
const CODEX_IDLE_RUNTIME_TIMEOUT_MS = 10 * 60_000;
const CODEX_IDLE_SWEEP_INTERVAL_MS = 2 * 60_000;
const CODEX_MAX_IDLE_RUNTIMES = 4;
const CODEX_SNAPSHOT_CACHE_MAX = 64;
const CODEX_MAX_STDOUT_LINE_BYTES = 128 * 1024 * 1024;
const CODEX_MAX_STDERR_CHARS = 8_192;
const CODEX_SIGKILL_GRACE_MS = 2_000;

function runtimeMap(): Map<string, NativeCodexRuntime> {
  const existing = globals[RUNTIME_MAP_KEY];
  if (existing instanceof Map) return existing as Map<string, NativeCodexRuntime>;
  const created = new Map<string, NativeCodexRuntime>();
  globals[RUNTIME_MAP_KEY] = created;
  return created;
}

function getStatusLedger(): ProjectStatusLedger {
  const existing = globals[STATUS_LEDGER_KEY];
  if (existing instanceof ProjectStatusLedger) return existing;
  const created = new ProjectStatusLedger();
  globals[STATUS_LEDGER_KEY] = created;
  return created;
}

interface CachedCodexSnapshotEntry {
  sessionId: string;
  cwd: string;
  name: string | null;
  modelId: string | null;
  modelProvider?: string | null;
  thinkingLevel: string;
  modeId?: "default" | "plan";
  serviceTier?: "default" | "fast";
  messages: AgentMessage[];
  createdIso: string;
  modifiedIso: string;
  rolloutMtimeMs: number | null;
  rolloutSize: number | null;
  revision: string;
  contextUsage: { tokens: number; contextWindow: number } | null;
  savedAt: number;
}

interface SharedClientPoolEntry {
  fingerprint: string;
  client: CodexAppServerClient;
  idleTimer: ReturnType<typeof setTimeout> | null;
  activeOps: number;
}

function inFlightRuntimeMap(): Map<string, Promise<NativeCodexRuntime>> {
  const existing = globals[INFLIGHT_RUNTIME_MAP_KEY];
  if (existing instanceof Map) return existing as Map<string, Promise<NativeCodexRuntime>>;
  const created = new Map<string, Promise<NativeCodexRuntime>>();
  globals[INFLIGHT_RUNTIME_MAP_KEY] = created;
  return created;
}

function inFlightReadMap(): Map<string, Promise<unknown>> {
  const existing = globals[INFLIGHT_READ_MAP_KEY];
  if (existing instanceof Map) return existing as Map<string, Promise<unknown>>;
  const created = new Map<string, Promise<unknown>>();
  globals[INFLIGHT_READ_MAP_KEY] = created;
  return created;
}

function pendingEventListenersMap(): Map<string, Set<(event: AgentEventLike) => void>> {
  const existing = globals[PENDING_EVENT_LISTENERS_KEY];
  if (existing instanceof Map) return existing as Map<string, Set<(event: AgentEventLike) => void>>;
  const created = new Map<string, Set<(event: AgentEventLike) => void>>();
  globals[PENDING_EVENT_LISTENERS_KEY] = created;
  return created;
}

function snapshotCacheMap(): Map<string, CachedCodexSnapshotEntry> {
  const existing = globals[SNAPSHOT_CACHE_KEY];
  if (existing instanceof Map) return existing as Map<string, CachedCodexSnapshotEntry>;
  const created = new Map<string, CachedCodexSnapshotEntry>();
  globals[SNAPSHOT_CACHE_KEY] = created;
  return created;
}

function deletedSessionsSet(): Set<string> {
  const existing = globals[DELETED_SESSIONS_KEY];
  if (existing instanceof Set) return existing as Set<string>;
  const created = new Set<string>();
  globals[DELETED_SESSIONS_KEY] = created;
  return created;
}

interface InFlightSharedPoolInit {
  fingerprint: string;
  promise: Promise<SharedClientPoolEntry>;
}

function getSharedClientPool(): SharedClientPoolEntry | null {
  return (globals[SHARED_CLIENT_POOL_KEY] as SharedClientPoolEntry | null) ?? null;
}

function setSharedClientPool(entry: SharedClientPoolEntry | null): void {
  globals[SHARED_CLIENT_POOL_KEY] = entry;
}

function getSharedPoolGeneration(): number {
  return typeof globals[SHARED_CLIENT_POOL_GEN_KEY] === "number"
    ? (globals[SHARED_CLIENT_POOL_GEN_KEY] as number)
    : 0;
}

function bumpSharedPoolGeneration(): number {
  const next = getSharedPoolGeneration() + 1;
  globals[SHARED_CLIENT_POOL_GEN_KEY] = next;
  return next;
}

function getInFlightSharedPoolMaps(): Map<string, Promise<SharedClientPoolEntry>> {
  const cur = globals[SHARED_CLIENT_POOL_INFLIGHT_KEY];
  if (cur instanceof Map) return cur as Map<string, Promise<SharedClientPoolEntry>>;
  const created = new Map<string, Promise<SharedClientPoolEntry>>();
  globals[SHARED_CLIENT_POOL_INFLIGHT_KEY] = created;
  return created;
}

export function disposeSharedNativeCodexClient(): void {
  bumpSharedPoolGeneration();
  getInFlightSharedPoolMaps().clear();
  const entry = getSharedClientPool();
  if (!entry) return;
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  setSharedClientPool(null);
  if (entry.activeOps === 0) {
    entry.client.close();
  }
}

function ensureCodexIdleSweeperStarted(): void {
  if (globals[IDLE_SWEEPER_KEY]) return;
  const timer = setInterval(() => {
    void sweepIdleNativeCodexRuntimes();
  }, CODEX_IDLE_SWEEP_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  globals[IDLE_SWEEPER_KEY] = timer;
}

async function sweepIdleNativeCodexRuntimes(excludeSessionId?: string): Promise<void> {
  const map = runtimeMap();
  const now = Date.now();
  const evict: NativeCodexRuntime[] = [];
  const idleCandidates: NativeCodexRuntime[] = [];
  for (const runtime of map.values()) {
    if (runtime.id === excludeSessionId) continue;
    if (!runtime.isIdleDisposable()) continue;
    if (now - runtime.getLastActivityAt() >= CODEX_IDLE_RUNTIME_TIMEOUT_MS) {
      evict.push(runtime);
    } else {
      idleCandidates.push(runtime);
    }
  }
  if (idleCandidates.length > CODEX_MAX_IDLE_RUNTIMES) {
    idleCandidates.sort((a, b) => a.getLastActivityAt() - b.getLastActivityAt());
    const overflow = idleCandidates.length - CODEX_MAX_IDLE_RUNTIMES;
    for (let i = 0; i < overflow; i += 1) {
      evict.push(idleCandidates[i]!);
    }
  }
  for (const runtime of evict) {
    if (map.get(runtime.id) === runtime) map.delete(runtime.id);
    await runtime.unsubscribeAndDispose().catch(() => runtime.dispose());
  }
}

function ensurePiModelsInvalidationHookRegistered(): void {
  if (globals[PI_MODELS_INVALIDATE_HOOK_KEY]) return;
  globals[PI_MODELS_INVALIDATE_HOOK_KEY] = onModelsCacheInvalidate(() => {
    const state = globals[DISCOVERY_STATE_KEY] as NativeCodexDiscoveryState | undefined;
    if (!state) return;
    state.generation = (state.generation || 0) + 1;
    state.cachedPiSharedCatalog = null;
    state.cachedEnvSync = null;
    state.cachedProbe = null;
    state.inFlightPiSharedCatalog = null;
    state.inFlightProbe = null;
  });
}

function discoveryState(): NativeCodexDiscoveryState {
  ensurePiModelsInvalidationHookRegistered();
  let state = globals[DISCOVERY_STATE_KEY] as NativeCodexDiscoveryState | undefined;
  if (!state) {
    state = {
      generation: 0,
      sessionGeneration: 0,
      cachedProbe: null,
      cachedModels: null,
      cachedActiveSessions: null,
      cachedArchivedSessions: null,
      cachedPiSharedCatalog: null,
      cachedEnvSync: null,
      inFlightPiSharedCatalog: null,
      inFlightProbe: null,
      inFlightListActive: null,
      inFlightListArchived: null,
    };
    globals[DISCOVERY_STATE_KEY] = state;
  } else {
    state.generation ??= 0;
    state.sessionGeneration ??= 0;
    state.cachedProbe ??= null;
    state.cachedActiveSessions ??= null;
    state.cachedArchivedSessions ??= null;
    state.cachedEnvSync ??= null;
    state.inFlightPiSharedCatalog ??= null;
  }
  return state;
}

function getActiveLoginFlow(): ActiveNativeLoginFlow | null {
  return (globals[LOGIN_FLOW_KEY] as ActiveNativeLoginFlow | null) ?? null;
}

function setActiveLoginFlow(flow: ActiveNativeLoginFlow | null): void {
  globals[LOGIN_FLOW_KEY] = flow;
}

let cachedClientVersion: string | undefined;
function resolveClientVersion(): string {
  const envVer = process.env.NEXT_PUBLIC_APP_VERSION?.trim();
  if (envVer) return envVer;
  if (cachedClientVersion) return cachedClientVersion;
  try {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { version?: unknown };
    cachedClientVersion = typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : "0.0.0";
  } catch {
    cachedClientVersion = "0.0.0";
  }
  return cachedClientVersion;
}

export function buildNativeCodexChildEnv(
  settings: NativeCodexSettings,
  extraEnvVars?: Record<string, string>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CODEX_HOME: settings.homeDir,
    PI_CODING_AGENT_DIR: getAgentDir(),
    // Ported from T3 Code (CodexProvider.ts:609): isolate models_cache.json originator.
    CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "agent-web-plus",
    ...(extraEnvVars ?? {}),
  };
  if (settings.apiKey) {
    env.OPENAI_API_KEY = settings.apiKey;
    env.AWP_CODEX_API_KEY = settings.apiKey;
    if (settings.baseUrl) env.OPENAI_BASE_URL = settings.baseUrl;
  } else {
    // Ported from T3 Code (CodexManagedRuntime.ts:126): prevent host env vars from
    // hijacking ChatGPT OAuth authentication when apiKey is unset.
    delete env.OPENAI_API_KEY;
    delete env.OPENAI_BASE_URL;
    delete env.AWP_CODEX_API_KEY;
  }
  return env;
}

export function mapPermissionPolicyToCodex(policy: "ask" | "bypass"): {
  approvalPolicy: "never" | "on-request";
  sandbox: "danger-full-access" | "workspace-write";
} {
  if (policy === "ask") {
    return { approvalPolicy: "on-request", sandbox: "workspace-write" };
  }
  return { approvalPolicy: "never", sandbox: "danger-full-access" };
}

export function mapPermissionPolicyToSandboxPolicy(policy: "ask" | "bypass"): {
  type: "dangerFullAccess" | "workspaceWrite";
} {
  return policy === "ask" ? { type: "workspaceWrite" } : { type: "dangerFullAccess" };
}

export function extractCodexStderrExcerpt(rawStderr: string): string {
  const cleaned = stripVTControlCharacters(rawStderr || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^note:\s*run with `RUST_BACKTRACE=1`/i.test(l));
  if (cleaned.length === 0) return "";
  return cleaned.slice(-4).join(" | ").slice(-400);
}

export function sanitizeWellFormedText(text: string): string {
  if (!text) return "";
  const maybe = text as string & { toWellFormed?: () => string };
  if (typeof maybe.toWellFormed === "function") return maybe.toWellFormed();
  return text.replace(/[\uD800-\uDFFF]/g, "\uFFFD");
}

/**
 * Ported from T3 Code (CodexManagedErrors.ts): classify Codex error payloads into
 * actionable Chinese messages for rate limits, encrypted history issues, and transport errors.
 */
export function classifyNativeCodexError(rawError: unknown, fallback = "Codex 执行出错"): string {
  const rec = (rawError && typeof rawError === "object" ? rawError : {}) as Record<string, unknown>;
  const additional = typeof rec.additionalDetails === "string" ? rec.additionalDetails.trim() : "";
  const msg = typeof rec.message === "string" ? rec.message.trim() : (typeof rawError === "string" ? rawError.trim() : "");
  const code = typeof rec.codexErrorInfo === "string"
    ? rec.codexErrorInfo
    : (rec.codexErrorInfo && typeof rec.codexErrorInfo === "object"
      ? Object.keys(rec.codexErrorInfo as Record<string, unknown>)[0] || ""
      : "");
  const httpStatus = rec.codexErrorInfo && typeof rec.codexErrorInfo === "object"
    ? Number(((rec.codexErrorInfo as Record<string, Record<string, unknown>>).responseTooManyFailedAttempts?.httpStatusCode) ?? 0)
    : 0;
  const combined = `${code} ${additional} ${msg}`.trim();
  if (!combined) return fallback;

  if (
    /usageLimitExceeded|rateLimitExceeded|subscription_sharing_usage_limit_exceeded|rate_limit|429/i.test(combined)
    || httpStatus === 429
  ) {
    return `Codex 配额/限流受限：${(additional || msg || code).slice(0, 260)}`;
  }
  if (/invalid_encrypted_content/i.test(combined)) {
    return "Codex 会话加密历史上下文已失效（invalid_encrypted_content），建议新建会话继续。";
  }
  if (/already has an active writer/i.test(combined)) {
    return "该 Codex 会话正被其他客户端写入占用（active writer），请稍候或关闭其他占用端后重试。";
  }
  if (/responseStreamDisconnected|httpConnectionFailed|unexpected EOF|ECONNRESET|ETIMEDOUT/i.test(combined)) {
    return `Codex 上游网络连接中断：${(additional || msg || code).slice(0, 220)}`;
  }
  return (additional || msg || fallback).slice(0, 320);
}

/**
 * Ported from T3 Code (CodexMcpElicitation.ts): describe and validate MCP elicitation
 * requests so URL mode / unfillable required schemas safely cancel instead of
 * permanently declining browser/MCP access for the entire thread.
 */
export function buildCodexMcpElicitationDecision(
  params: Record<string, unknown>,
  decision: "accept" | "accept_for_session" | "decline" | "cancel",
): Record<string, unknown> {
  const mode = typeof params.mode === "string" ? params.mode : "";
  if (decision === "cancel" || mode === "url") {
    return { action: "cancel" };
  }
  if (decision === "decline") {
    return { action: "decline" };
  }
  const schema = params.requestedSchema && typeof params.requestedSchema === "object"
    ? (params.requestedSchema as { properties?: Record<string, Record<string, unknown>>; required?: unknown[] })
    : null;
  const required = Array.isArray(schema?.required) ? schema!.required.filter((k): k is string => typeof k === "string") : [];
  const props = schema?.properties && typeof schema.properties === "object" ? schema.properties : {};
  const content: Record<string, unknown> = {};
  for (const key of required) {
    const prop = props[key];
    if (prop && "default" in prop) {
      content[key] = prop.default;
    } else if (prop?.type === "boolean") {
      content[key] = true;
    } else {
      // Unfillable required input -> safely cancel instead of invalid accept
      return { action: "cancel" };
    }
  }
  return {
    action: "accept",
    ...(Object.keys(content).length > 0 ? { content } : {}),
    ...(decision === "accept_for_session" ? { _meta: { persist: "session" } } : {}),
  };
}

function readNativeCodexRolloutFingerprint(
  homeDir: string | undefined,
  rawThreadId: string,
): { mtimeMs: number; size: number } | null {
  if (!homeDir || !rawThreadId) return null;
  const suffix = `${rawThreadId}.jsonl`;
  const roots = [join(homeDir, "sessions"), join(homeDir, "archived_sessions")];
  const stack: Array<{ dir: string; depth: number }> = roots.filter((d) => existsSync(d)).map((dir) => ({ dir, depth: 0 }));
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = join(cur.dir, ent.name);
      if (ent.isFile() && ent.name.endsWith(suffix)) {
        try {
          const st = statSync(full);
          return { mtimeMs: Math.trunc(st.mtimeMs), size: st.size };
        } catch {
          return null;
        }
      }
      if (ent.isDirectory() && cur.depth < 4) {
        stack.push({ dir: full, depth: cur.depth + 1 });
      }
    }
  }
  return null;
}

function buildCodexSnapshotRevision(
  msgCount: number,
  rolloutFp: { mtimeMs: number; size: number } | null,
  modifiedIso?: string,
): string {
  if (rolloutFp) {
    return `codex-native:v2:${msgCount}:${rolloutFp.mtimeMs}-${rolloutFp.size}`;
  }
  const modMs = modifiedIso ? Date.parse(modifiedIso) : 0;
  return `codex-native:v2:${msgCount}:${Number.isFinite(modMs) ? modMs : 0}`;
}

function putCachedCodexSnapshot(entry: CachedCodexSnapshotEntry): void {
  const cache = snapshotCacheMap();
  if (cache.has(entry.sessionId)) cache.delete(entry.sessionId);
  cache.set(entry.sessionId, entry);
  while (cache.size > CODEX_SNAPSHOT_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
    else break;
  }
}

class CodexAppServerClient {
  private child: ChildProcessByStdio<Writable, Readable, Readable>;
  private buffer = "";
  private stderrTail = "";
  private nonJsonLines = 0;
  private nextId = 1;
  private closed = false;
  serverVersion: string | null = null;
  private pending = new Map<JsonRpcId, PendingRpcCall>();
  private notificationListeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  private serverRequestHandler: ((method: string, params: Record<string, unknown>, rpcId: JsonRpcId) => Promise<unknown>) | null = null;
  private closeListeners = new Set<(reason: string) => void>();

  constructor(binaryPath: string, env: NodeJS.ProcessEnv, cwd?: string) {
    // Ported from T3 Code (codexLaunchArgs.ts:21): thread_unload_delay_secs=0 immediately
    // releases CODEX_HOME thread-writer-locks after unload to prevent -32600 writer collisions.
    this.child = spawn(binaryPath, ["app-server", "-c", "thread_unload_delay_secs=0"], {
      cwd: cwd && existsSync(cwd) ? cwd : undefined,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    this.child.stdin.on("error", () => {
      // Prevent unhandled EPIPE on sudden child exit
    });

    this.child.stdout.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      if (Buffer.byteLength(this.buffer, "utf8") > CODEX_MAX_STDOUT_LINE_BYTES) {
        this.failAll("Codex app-server 输出单行超过 128 MiB 上限，已断开连接");
        this.close();
        return;
      }
      let nlIdx: number;
      while ((nlIdx = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, nlIdx).trim();
        this.buffer = this.buffer.slice(nlIdx + 1);
        if (!line) continue;
        this.handleLine(line);
      }
    });

    this.child.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-CODEX_MAX_STDERR_CHARS);
    });

    this.child.on("error", (err) => {
      this.failAll(`Codex app-server 启动失败: ${err.message}`);
    });

    this.child.once("exit", (code, signal) => {
      const detail = extractCodexStderrExcerpt(this.stderrTail);
      const reason = detail
        ? `Codex app-server 已退出 (code=${code ?? "null"}, signal=${signal ?? "null"}): ${detail}`
        : `Codex app-server 已退出 (code=${code ?? "null"}, signal=${signal ?? "null"})`;
      this.failAll(reason);
    });
  }

  get isAlive(): boolean {
    return !this.closed && !this.child.killed && this.child.exitCode === null;
  }

  onNotification(listener: (method: string, params: Record<string, unknown>) => void): () => void {
    this.notificationListeners.add(listener);
    return () => { this.notificationListeners.delete(listener); };
  }

  onClose(listener: (reason: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => { this.closeListeners.delete(listener); };
  }

  setServerRequestHandler(handler: (method: string, params: Record<string, unknown>, rpcId: JsonRpcId) => Promise<unknown>): void {
    this.serverRequestHandler = handler;
  }

  async initialize(): Promise<Record<string, unknown>> {
    let init: Record<string, unknown> = {};
    try {
      init = await this.request("initialize", {
        clientInfo: { name: "agent-web-plus", title: "Agent Web Plus", version: resolveClientVersion() },
        capabilities: {
          experimentalApi: true,
          // Ported from T3 Code (CodexAdapter.ts:386): avoid huge git diffs broadcast on every edit
          optOutNotificationMethods: ["turn/diff/updated"],
        },
      }, 30_000) as Record<string, unknown>;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/already initialized/i.test(msg)) throw err;
    }
    const ua = typeof init?.userAgent === "string" ? init.userAgent : "";
    const verMatch = /\/(\d+\.\d+\.\d+[^\s)]*)/.exec(ua);
    if (verMatch) this.serverVersion = verMatch[1]!;
    this.notify("initialized");
    return init;
  }

  request(method: string, params?: Record<string, unknown>, timeoutMs = 30_000): Promise<unknown> {
    if (!this.isAlive) {
      return Promise.reject(new NativeCodexError("Codex app-server 连接已断开", 502, "CODEX_NATIVE_DISCONNECTED"));
    }
    const id = this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new NativeCodexError(`Codex app-server 请求超时 (${method})`, 504, "CODEX_NATIVE_TIMEOUT"));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, method, timer });
      try {
        const payload = JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        });
        this.child.stdin.write(`${payload}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    if (!this.isAlive) return;
    try {
      const payload = JSON.stringify({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      });
      this.child.stdin.write(`${payload}\n`);
    } catch {
      // Ignore write error on closing pipe
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(new NativeCodexError("Codex app-server 连接已关闭", 499, "CODEX_NATIVE_CLOSED"));
    }
    this.pending.clear();
    try { this.child.stdin.end(); } catch {}
    const child = this.child;
    if (!child.killed && child.exitCode === null) {
      try { child.kill("SIGTERM"); } catch {}
      const killTimer = setTimeout(() => {
        if (!child.killed && child.exitCode === null) {
          try { child.kill("SIGKILL"); } catch {}
        }
      }, CODEX_SIGKILL_GRACE_MS);
      if (typeof killTimer.unref === "function") killTimer.unref();
    }
  }

  private failAll(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(new NativeCodexError(reason, 502, "CODEX_NATIVE_EXITED"));
    }
    this.pending.clear();
    for (const listener of this.closeListeners) {
      try { listener(reason); } catch {}
    }
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
      this.nonJsonLines = 0;
    } catch {
      this.nonJsonLines += 1;
      if (this.nonJsonLines > 100) {
        this.failAll("Codex app-server 输出流异常（连续超过 100 行非 JSON 文本）");
        this.close();
      }
      return;
    }

    const hasId = msg.id !== undefined && msg.id !== null;
    const method = typeof msg.method === "string" ? msg.method : null;

    if (hasId && !method) {
      const call = this.pending.get(msg.id as JsonRpcId);
      if (!call) return;
      clearTimeout(call.timer);
      this.pending.delete(msg.id as JsonRpcId);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { message?: unknown; code?: unknown };
        call.reject(new NativeCodexError(
          typeof errObj.message === "string" && errObj.message ? errObj.message : `Codex RPC error (${call.method})`,
          502,
          errObj.code !== undefined ? String(errObj.code) : undefined,
        ));
      } else {
        call.resolve(msg.result);
      }
      return;
    }

    if (method && !hasId) {
      const params = msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
        ? (msg.params as Record<string, unknown>)
        : {};
      for (const listener of this.notificationListeners) {
        try { listener(method, params); } catch {}
      }
      return;
    }

    if (method && hasId) {
      const reqId = msg.id as JsonRpcId;
      const params = msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
        ? (msg.params as Record<string, unknown>)
        : {};
      const handler = this.serverRequestHandler;
      if (!handler) {
        // Ported from T3 Code (client.ts:223): never auto-accept unhandled server requests!
        this.writeRpcError(reqId, -32601, `Method not found: ${method}`);
        return;
      }
      void handler(method, params, reqId)
        .then((result) => this.writeRpcResponse(reqId, result))
        .catch((err) => {
          const code = err && typeof err === "object" && "rpcCode" in err ? Number((err as { rpcCode?: unknown }).rpcCode) : -32000;
          this.writeRpcError(reqId, Number.isFinite(code) ? code : -32000, err instanceof Error ? err.message : String(err));
        });
    }
  }

  private writeRpcResponse(id: JsonRpcId, result: unknown): void {
    if (!this.isAlive) return;
    try {
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
    } catch {}
  }

  private writeRpcError(id: JsonRpcId, code: number, message: string): void {
    if (!this.isAlive) return;
    try {
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
    } catch {}
  }
}

const PI_SHARED_CATALOG_TTL_MS = 5 * 60_000;

async function getPiSharedCatalogForCodex(
  settings: NativeCodexSettings,
  options: { force?: boolean; cwd?: string } = {},
): Promise<CodexPiSharedCatalog | null> {
  if (settings.sharePiModels === false) return null;
  const agentDir = getAgentDir();
  const state = discoveryState();
  if (
    !options.force
    && state.cachedPiSharedCatalog
    && state.cachedPiSharedCatalog.agentDir === agentDir
    && Date.now() - state.cachedPiSharedCatalog.at < PI_SHARED_CATALOG_TTL_MS
  ) {
    return state.cachedPiSharedCatalog.catalog;
  }
  if (!options.force && state.inFlightPiSharedCatalog) {
    return await state.inFlightPiSharedCatalog;
  }
  const gen = state.generation;
  const flight = discoverCodexPiSharedCatalog({ agentDir, cwd: options.cwd })
    .then((catalog) => {
      if (catalog && state.generation === gen) {
        state.cachedPiSharedCatalog = { at: Date.now(), agentDir, catalog };
      }
      return catalog;
    })
    .catch(() => state.cachedPiSharedCatalog?.catalog ?? null)
    .finally(() => {
      if (state.inFlightPiSharedCatalog === flight) {
        state.inFlightPiSharedCatalog = null;
      }
    });
  if (!options.force) state.inFlightPiSharedCatalog = flight;
  return await flight;
}

function listAllConfiguredModelProviders(
  settings: NativeCodexSettings,
  piCatalog: CodexPiSharedCatalog | null,
): string[] {
  const set = new Set<string>(["openai"]);
  if (settings.baseUrl) set.add("awp_custom");
  for (const p of piCatalog?.providers ?? []) {
    set.add(p.codexProviderId);
  }
  return [...set];
}

async function prepareAndSyncCodexEnv(
  settings: NativeCodexSettings,
  options: { force?: boolean; cwd?: string } = {},
): Promise<{ sharedEnv: CodexSharedEnvSyncResult | null; piCatalog: CodexPiSharedCatalog | null }> {
  const agentDir = getAgentDir();
  const piCatalog = await getPiSharedCatalogForCodex(settings, options);
  const envFp = [
    settings.homeDir,
    agentDir,
    settings.baseUrl || "",
    settings.permissionPolicy,
    settings.defaultModel || "",
    settings.defaultReasoningEffort || "",
    settings.sharePiModels === false ? "nopi" : (piCatalog?.fingerprint || "pi0"),
  ].join("|");
  const state = discoveryState();
  if (
    !options.force
    && state.cachedEnvSync
    && state.cachedEnvSync.fingerprint === envFp
    && Date.now() - state.cachedEnvSync.at < ENV_SYNC_CACHE_TTL_MS
    && existsSync(settings.homeDir)
  ) {
    return { sharedEnv: state.cachedEnvSync.sharedEnv, piCatalog };
  }
  const gen = state.generation;
  await mkdir(settings.homeDir, { recursive: true });
  const sharedEnv = await ensureCodexSharedEnvironment({
    codexHomeDir: settings.homeDir,
    agentDir,
    baseUrl: settings.baseUrl,
    permissionPolicy: settings.permissionPolicy,
    defaultModel: settings.defaultModel,
    defaultReasoningEffort: settings.defaultReasoningEffort,
    piModelProviders: piCatalog?.providers ?? [],
  }).catch(() => null);
  if (sharedEnv && state.generation === gen) {
    state.cachedEnvSync = { at: Date.now(), fingerprint: envFp, sharedEnv };
  }
  return { sharedEnv, piCatalog };
}

function computeCodexPoolFingerprint(
  settings: NativeCodexSettings,
  binaryPath: string,
  piCatalog?: CodexPiSharedCatalog | null,
): string {
  const keyHash = settings.apiKey ? createHash("sha256").update(settings.apiKey).digest("hex").slice(0, 12) : "oauth";
  const piFp = settings.sharePiModels === false ? "nopi" : (piCatalog?.fingerprint || "pi0");
  return `${binaryPath}|${settings.homeDir}|${settings.baseUrl || ""}|${settings.permissionPolicy}|${keyHash}|${piFp}`;
}

function scheduleSharedPoolIdleClose(entry: SharedClientPoolEntry): void {
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    const cur = getSharedClientPool();
    if (cur === entry && entry.activeOps === 0) {
      setSharedClientPool(null);
      entry.client.close();
    }
  }, SHARED_CLIENT_IDLE_TTL_MS);
  if (typeof entry.idleTimer.unref === "function") entry.idleTimer.unref();
}

/**
 * Ported from T3 Code (CodexProvider.ts:905-954): reuse a warm shared
 * codex app-server for control-plane RPCs (account/read, model/list, thread/list,
 * thread/read, rename/archive/delete) with 30s idle auto-close and 1-shot retry
 * on stale connection instead of spawning/killing a new CLI on every read.
 */
async function withOneShotNativeCodex<T>(
  settings: NativeCodexSettings,
  op: (client: CodexAppServerClient, sharedEnv: CodexSharedEnvSyncResult | null, piCatalog: CodexPiSharedCatalog | null) => Promise<T>,
  cwd?: string,
  options?: {
    forcePiSync?: boolean;
    preSynced?: { sharedEnv: CodexSharedEnvSyncResult | null; piCatalog: CodexPiSharedCatalog | null };
  },
): Promise<T> {
  const { sharedEnv, piCatalog } = options?.preSynced
    ?? (await prepareAndSyncCodexEnv(settings, { force: options?.forcePiSync, cwd }));
  const binaryPath = resolveNativeCodexBinaryPath(settings);
  if (!binaryPath || (!existsSync(binaryPath) && !(await readInstalledCodexCliVersion(binaryPath)))) {
    throw new NativeCodexError("尚未安装内置 Codex CLI（@openai/codex），请先在设置中一键安装", 400, "CODEX_CLI_NOT_INSTALLED");
  }
  const fp = computeCodexPoolFingerprint(settings, binaryPath, piCatalog);

  const acquirePoolEntry = async (): Promise<SharedClientPoolEntry> => {
    let entry = getSharedClientPool();
    if (entry && (entry.fingerprint !== fp || !entry.client.isAlive)) {
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
      }
      setSharedClientPool(null);
      if (entry.activeOps === 0) {
        entry.client.close();
      }
      entry = null;
    }
    if (entry) return entry;

    const inflightMap = getInFlightSharedPoolMaps();
    const existingInit = inflightMap.get(fp);
    if (existingInit) {
      return await existingInit;
    }

    const poolGen = getSharedPoolGeneration();
    const initPromise = (async (): Promise<SharedClientPoolEntry> => {
      const client = new CodexAppServerClient(binaryPath, buildNativeCodexChildEnv(settings, piCatalog?.envVars), cwd);
      try {
        await client.initialize();
      } catch (initErr) {
        client.close();
        throw initErr;
      }
      const createdEntry: SharedClientPoolEntry = { fingerprint: fp, client, idleTimer: null, activeOps: 0 };
      if (getSharedPoolGeneration() === poolGen) {
        const prev = getSharedClientPool();
        if (prev && prev !== createdEntry) {
          if (prev.idleTimer) clearTimeout(prev.idleTimer);
          if (prev.activeOps === 0) prev.client.close();
        }
        setSharedClientPool(createdEntry);
        client.onClose(() => {
          if (getSharedClientPool() === createdEntry) {
            if (createdEntry.idleTimer) clearTimeout(createdEntry.idleTimer);
            setSharedClientPool(null);
          }
        });
      }
      return createdEntry;
    })().finally(() => {
      if (inflightMap.get(fp) === initPromise) {
        inflightMap.delete(fp);
      }
    });

    inflightMap.set(fp, initPromise);
    return await initPromise;
  };

  const runAttempt = async (allowRetry: boolean): Promise<T> => {
    const entry = await acquirePoolEntry();
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    entry.activeOps += 1;
    try {
      return await op(entry.client, sharedEnv, piCatalog);
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code) : "";
      if (allowRetry && (!entry.client.isAlive || code === "CODEX_NATIVE_DISCONNECTED" || code === "CODEX_NATIVE_EXITED")) {
        if (getSharedClientPool() === entry) setSharedClientPool(null);
        if (entry.activeOps <= 1) entry.client.close();
        return await runAttempt(false);
      }
      throw err;
    } finally {
      entry.activeOps = Math.max(0, entry.activeOps - 1);
      if (entry.activeOps === 0) {
        if (getSharedClientPool() === entry && entry.client.isAlive) {
          scheduleSharedPoolIdleClose(entry);
        } else {
          entry.client.close();
        }
      }
    }
  };

  return await runAttempt(true);
}

function normalizeModelCatalog(rawList: unknown): {
  models: NativeCodexModelItem[];
  currentModelId: string | null;
  thinkingLevelsByModel: Record<string, string[]>;
  currentThinkingLevel: string | null;
} {
  const data = Array.isArray((rawList as { data?: unknown })?.data)
    ? ((rawList as { data: Array<Record<string, unknown>> }).data)
    : [];
  const models: NativeCodexModelItem[] = [];
  const thinkingLevelsByModel: Record<string, string[]> = {};
  let defaultModel: NativeCodexModelItem | null = null;

  for (const item of data) {
    if (!item || typeof item !== "object" || item.hidden === true) continue;
    const id = typeof item.model === "string" && item.model.trim()
      ? item.model.trim()
      : typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : "";
    if (!id) continue;
    const name = typeof item.displayName === "string" && item.displayName.trim() ? item.displayName.trim() : id;
    const description = typeof item.description === "string" ? item.description : undefined;
    const defaultEffort = typeof item.defaultReasoningEffort === "string" && item.defaultReasoningEffort.trim()
      ? item.defaultReasoningEffort.trim()
      : "medium";
    const rawEfforts = Array.isArray(item.supportedReasoningEfforts)
      ? item.supportedReasoningEfforts
          .map((entry) => {
            if (typeof entry === "string") return entry.trim();
            if (entry && typeof entry === "object" && typeof (entry as { reasoningEffort?: unknown }).reasoningEffort === "string") {
              return String((entry as { reasoningEffort: string }).reasoningEffort).trim();
            }
            return "";
          })
          .filter(Boolean)
      : [];
    const supported = rawEfforts.length > 0 ? Array.from(new Set(rawEfforts)) : [defaultEffort];
    const normalized: NativeCodexModelItem = {
      id,
      name,
      ...(description ? { description } : {}),
      defaultReasoningEffort: defaultEffort,
      supportedReasoningEfforts: supported,
      isDefault: item.isDefault === true,
    };
    models.push(normalized);
    thinkingLevelsByModel[id] = supported;
    if (normalized.isDefault && !defaultModel) defaultModel = normalized;
  }

  const picked = defaultModel ?? models[0] ?? null;
  return {
    models,
    currentModelId: picked?.id ?? null,
    thinkingLevelsByModel,
    currentThinkingLevel: picked?.defaultReasoningEffort ?? null,
  };
}

export function resetNativeCodexDiscoveryCaches(): void {
  const state = discoveryState();
  state.generation += 1;
  state.sessionGeneration += 1;
  state.cachedProbe = null;
  state.cachedModels = null;
  state.cachedActiveSessions = null;
  state.cachedArchivedSessions = null;
  state.cachedPiSharedCatalog = null;
  state.cachedEnvSync = null;
  state.inFlightPiSharedCatalog = null;
  state.inFlightProbe = null;
  state.inFlightListActive = null;
  state.inFlightListArchived = null;
  snapshotCacheMap().clear();
  disposeSharedNativeCodexClient();
}

export function invalidateNativeCodexSessionListCache(): void {
  const state = discoveryState();
  state.sessionGeneration += 1;
  state.cachedActiveSessions = null;
  state.cachedArchivedSessions = null;
  state.inFlightListActive = null;
  state.inFlightListArchived = null;
  invalidateSessionListCache();
}

export function hasWarmNativeCodexCaches(maxAgeMs = 45 * 60_000): boolean {
  const state = discoveryState();
  const now = Date.now();
  const probeWarm = Boolean(state.cachedProbe && now - state.cachedProbe.at < maxAgeMs);
  if (!probeWarm) return false;
  if (!state.cachedProbe?.status.installed) return true;
  return Boolean(state.cachedActiveSessions && now - state.cachedActiveSessions.at < maxAgeMs);
}

export async function warmNativeCodexDiscoveryCaches(preferredCwd?: string): Promise<void> {
  const status = await probeNativeCodexEnvironment(false, preferredCwd);
  if (status.installed && !status.error) {
    await listNativeCodexSessions({ archived: false, force: false });
  }
}

function computeProbeSettingsFingerprint(settings: NativeCodexSettings): string {
  const keyTag = settings.apiKey ? createHash("sha256").update(settings.apiKey).digest("hex").slice(0, 12) : "nokey";
  return [
    settings.binaryPath || "",
    settings.homeDir,
    settings.baseUrl || "",
    settings.permissionPolicy,
    settings.defaultModel || "",
    settings.defaultReasoningEffort || "",
    settings.sharePiModels !== false ? "share1" : "share0",
    keyTag,
  ].join("|");
}

export async function probeNativeCodexEnvironment(
  force = false,
  preferredCwd?: string,
): Promise<NativeCodexEnvironmentStatus> {
  const state = discoveryState();
  if (!force && state.cachedProbe) {
    const settings = await readNativeCodexSettings();
    const settingsFp = computeProbeSettingsFingerprint(settings);
    if (state.cachedProbe.settingsFp === settingsFp) {
      const now = Date.now();
      const age = now - state.cachedProbe.at;
      if (age < PROBE_CACHE_FRESH_MS) {
        return state.cachedProbe.status;
      }
      if (age < PROBE_CACHE_SWR_MS) {
        if (!state.inFlightProbe && (state.cachedProbe.retryAfter ?? 0) <= now) {
          void refreshNativeCodexProbe(false, preferredCwd).catch(() => {});
        }
        return state.cachedProbe.status;
      }
    }
  }
  return await refreshNativeCodexProbe(force, preferredCwd);
}

async function refreshNativeCodexProbe(
  force: boolean,
  preferredCwd?: string,
): Promise<NativeCodexEnvironmentStatus> {
  const state = discoveryState();
  if (!force && state.inFlightProbe) return await state.inFlightProbe;

  const gen = state.generation;
  let capturedSettingsFp = "";
  const run = (async (): Promise<NativeCodexEnvironmentStatus> => {
    const settings = await readNativeCodexSettings();
    capturedSettingsFp = computeProbeSettingsFingerprint(settings);
    const pubSettings = toPublicNativeCodexSettings(settings);
    const binaryPath = resolveNativeCodexBinaryPath(settings);
    const preSynced = await prepareAndSyncCodexEnv(settings, { force, cwd: preferredCwd });
    const { sharedEnv } = preSynced;
    const version = await readInstalledCodexCliVersion(binaryPath);

    if (!version) {
      return {
        installed: false,
        binaryPath,
        version: null,
        authenticated: false,
        account: null,
        authReason: "尚未安装内置 Codex CLI（@openai/codex），请先一键安装",
        models: [],
        currentModelId: null,
        thinkingLevelsByModel: {},
        currentThinkingLevel: null,
        sharedEnv,
        settings: pubSettings,
      };
    }

    try {
      return await withOneShotNativeCodex(settings, async (client, synced, piCatalog) => {
        const acctResp = await client.request("account/read", { refreshToken: false }, 10_000).catch(() => null) as {
          account?: { type?: string; email?: string | null; planType?: string | null; workspaceName?: string | null } | null;
          requiresOpenaiAuth?: boolean;
        } | null;

        const hasCustomEndpointAuth = Boolean(settings.baseUrl && settings.apiKey);
        const rawAccount = acctResp?.account ?? null;
        const hasDirectCodexAuth = Boolean(rawAccount || hasCustomEndpointAuth || acctResp?.requiresOpenaiAuth === false);
        const piSharedModels: NativeCodexModelItem[] = (piCatalog?.models ?? []).map((m) => ({
          id: m.id,
          name: m.name,
          description: m.description,
          defaultReasoningEffort: m.defaultReasoningEffort,
          supportedReasoningEfforts: m.supportedReasoningEfforts,
          isDefault: m.id === piCatalog?.defaultModelId,
        }));
        const hasPiSharedModels = piSharedModels.length > 0;
        const account: NativeCodexAccountInfo | null = rawAccount
          ? {
              type: String(rawAccount.type || "chatgpt"),
              email: rawAccount.email ?? null,
              planType: rawAccount.planType ?? null,
              workspaceName: rawAccount.workspaceName ?? null,
            }
          : hasCustomEndpointAuth
            ? { type: "custom", email: null, planType: "custom-endpoint", workspaceName: settings.baseUrl }
            : hasPiSharedModels
              ? {
                  type: "pi-shared",
                  email: null,
                  planType: `Pi 共享模型（${piCatalog!.providers.length} 个提供方 / ${piSharedModels.length} 个模型）`,
                  workspaceName: piCatalog!.excludedGoogleProviders.length > 0
                    ? `已排除 Google 账号登录：${piCatalog!.excludedGoogleProviders.join(", ")}`
                    : "已自动排除 Google 账号 OAuth 登录模型",
                }
              : null;
        const authenticated = hasDirectCodexAuth || hasPiSharedModels;
        const authReason = authenticated
          ? null
          : "尚未登录 ChatGPT 账号，也未检测到可共享的非 Google Pi 模型；请在设置中登录或配置 Pi 模型";

        let nativeModels: NativeCodexModelItem[] = !force && state.cachedModels && Date.now() - state.cachedModels.at < MODEL_CACHE_TTL_MS
          ? state.cachedModels.models
          : [];
        let nativeDefaultId = state.cachedModels?.currentModelId ?? null;
        let nativeThinkingMap = state.cachedModels?.thinkingLevelsByModel ?? {};
        let nativeThinkingDefault = state.cachedModels?.currentThinkingLevel ?? null;

        if (hasDirectCodexAuth && (force || nativeModels.length === 0)) {
          // Ported from T3 Code (CodexProvider.ts:521): paginate model/list until nextCursor is null.
          const allRawModels: unknown[] = [];
          let cursor: string | undefined;
          for (let page = 0; page < 10; page += 1) {
            const resp = await client.request("model/list", { limit: 100, ...(cursor ? { cursor } : {}) }, 15_000).catch(() => null) as { data?: unknown[]; nextCursor?: string | null } | null;
            if (!resp || !Array.isArray(resp.data)) break;
            allRawModels.push(...resp.data);
            if (typeof resp.nextCursor === "string" && resp.nextCursor && resp.nextCursor !== cursor) {
              cursor = resp.nextCursor;
            } else {
              break;
            }
          }
          const parsed = normalizeModelCatalog({ data: allRawModels });
          if (parsed.models.length > 0) {
            nativeModels = parsed.models;
            nativeDefaultId = parsed.currentModelId;
            nativeThinkingMap = parsed.thinkingLevelsByModel;
            nativeThinkingDefault = parsed.currentThinkingLevel;
            state.cachedModels = {
              at: Date.now(),
              models: nativeModels,
              currentModelId: nativeDefaultId,
              thinkingLevelsByModel: nativeThinkingMap,
              currentThinkingLevel: nativeThinkingDefault,
            };
          }
        }

        const mergedModels: NativeCodexModelItem[] = [
          ...(hasDirectCodexAuth ? nativeModels : []),
          ...piSharedModels,
        ];
        const thinkingLevelsByModel: Record<string, string[]> = {
          ...(hasDirectCodexAuth ? nativeThinkingMap : {}),
        };
        for (const pm of piSharedModels) {
          thinkingLevelsByModel[pm.id] = pm.supportedReasoningEfforts;
        }
        const resolvedDefaultId = (settings.defaultModel && mergedModels.some((m) => m.id === settings.defaultModel))
          ? settings.defaultModel
          : (hasDirectCodexAuth && nativeDefaultId
              ? nativeDefaultId
              : (piCatalog?.defaultModelId ?? mergedModels[0]?.id ?? null));
        const resolvedThinking = settings.defaultReasoningEffort
          || (hasDirectCodexAuth ? nativeThinkingDefault : null)
          || mergedModels.find((m) => m.id === resolvedDefaultId)?.defaultReasoningEffort
          || "high";

        return {
          installed: true,
          binaryPath,
          version,
          authenticated,
          account,
          authReason,
          models: mergedModels,
          currentModelId: resolvedDefaultId,
          thinkingLevelsByModel,
          currentThinkingLevel: resolvedThinking,
          sharedEnv: synced ?? sharedEnv,
          settings: pubSettings,
        };
      }, preferredCwd, { forcePiSync: force, preSynced });
    } catch (error) {
      return {
        installed: true,
        binaryPath,
        version,
        authenticated: false,
        account: null,
        authReason: error instanceof Error ? error.message : String(error),
        models: [],
        currentModelId: null,
        thinkingLevelsByModel: {},
        currentThinkingLevel: null,
        sharedEnv,
        settings: pubSettings,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  })()
    .then((status) => {
      if (state.generation === gen) {
        if (!status.error) {
          state.cachedProbe = { at: Date.now(), settingsFp: capturedSettingsFp, status };
        } else if (state.cachedProbe && !force && state.cachedProbe.settingsFp === capturedSettingsFp) {
          state.cachedProbe.retryAfter = Date.now() + CACHE_RETRY_BACKOFF_MS;
          return state.cachedProbe.status;
        }
      }
      return status;
    })
    .finally(() => {
      if (state.inFlightProbe === run) state.inFlightProbe = null;
    });

  if (!force) state.inFlightProbe = run;
  return await run;
}

function snapshotLoginFlow(flow: ActiveNativeLoginFlow): NativeCodexLoginFlowSnapshot {
  return {
    flowId: flow.flowId,
    kind: flow.kind,
    loginId: flow.loginId,
    verificationUrl: flow.verificationUrl,
    userCode: flow.userCode,
    authUrl: flow.authUrl,
    completed: flow.completed,
    success: flow.success,
    error: flow.error,
  };
}

function disposeLoginFlow(flow: ActiveNativeLoginFlow | null): void {
  if (!flow) return;
  clearTimeout(flow.cleanupTimer);
  flow.client.close();
  if (getActiveLoginFlow()?.flowId === flow.flowId) {
    setActiveLoginFlow(null);
  }
}

export async function startNativeCodexLogin(kind: "device" | "oauth" = "device"): Promise<NativeCodexLoginFlowSnapshot> {
  disposeLoginFlow(getActiveLoginFlow());

  const settings = await readNativeCodexSettings();
  await prepareAndSyncCodexEnv(settings);
  const binaryPath = resolveNativeCodexBinaryPath(settings);
  const version = await readInstalledCodexCliVersion(binaryPath);
  if (!version) {
    throw new NativeCodexError("请先一键安装内置 Codex CLI 后再登录", 400, "CODEX_CLI_NOT_INSTALLED");
  }

  // Clear custom baseUrl/apiKey auth override if user explicitly signs into ChatGPT OAuth.
  const client = new CodexAppServerClient(binaryPath, buildNativeCodexChildEnv({ ...settings, apiKey: "" }));
  await client.initialize();

  const flowId = randomUUID();
  const cleanupTimer = setTimeout(() => {
    const cur = getActiveLoginFlow();
    if (cur && cur.flowId === flowId && !cur.completed) {
      cur.completed = true;
      cur.success = false;
      cur.error = "登录授权已超时（超过 10 分钟），请重新发起登录";
      cur.client.close();
    }
  }, 10 * 60_000);

  const flow: ActiveNativeLoginFlow = {
    flowId,
    kind,
    client,
    loginId: null,
    verificationUrl: null,
    userCode: null,
    authUrl: null,
    completed: false,
    success: false,
    error: null,
    createdAt: Date.now(),
    cleanupTimer,
  };
  setActiveLoginFlow(flow);

  client.onNotification((method, params) => {
    if (method !== "account/login/completed") return;
    flow.completed = true;
    flow.success = params.success === true;
    flow.error = typeof params.error === "string" && params.error ? params.error : null;
    clearTimeout(flow.cleanupTimer);
    resetNativeCodexDiscoveryCaches();
    client.close();
  });

  client.onClose((reason) => {
    if (!flow.completed) {
      flow.completed = true;
      flow.success = false;
      flow.error = reason;
      clearTimeout(flow.cleanupTimer);
    }
  });

  try {
    const loginParams = kind === "device" ? { type: "chatgptDeviceCode" } : { type: "chatgpt" };
    const resp = await client.request("account/login/start", loginParams, 20_000) as Record<string, unknown>;
    flow.loginId = typeof resp.loginId === "string" ? resp.loginId : null;
    flow.verificationUrl = typeof resp.verificationUrl === "string" ? resp.verificationUrl : null;
    flow.userCode = typeof resp.userCode === "string" ? resp.userCode : null;
    flow.authUrl = typeof resp.authUrl === "string" ? resp.authUrl : null;
    return snapshotLoginFlow(flow);
  } catch (error) {
    disposeLoginFlow(flow);
    throw error;
  }
}

export function getNativeCodexLoginFlowStatus(flowId?: string): NativeCodexLoginFlowSnapshot | null {
  const flow = getActiveLoginFlow();
  if (!flow) return null;
  if (flowId && flow.flowId !== flowId) return null;
  return snapshotLoginFlow(flow);
}

export function cancelNativeCodexLoginFlow(flowId?: string): { ok: true } {
  const flow = getActiveLoginFlow();
  if (flow && (!flowId || flow.flowId === flowId)) {
    if (flow.loginId && flow.client.isAlive) {
      void flow.client.request("account/login/cancel", { loginId: flow.loginId }, 3_000).catch(() => {});
    }
    disposeLoginFlow(flow);
  }
  return { ok: true };
}

export async function loginNativeCodexWithApiKey(apiKey: string, baseUrl?: string): Promise<NativeCodexEnvironmentStatus> {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) throw new NativeCodexError("API Key 不能为空", 400);
  await saveNativeCodexSettings({
    apiKey: trimmedKey,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
  });
  const settings = await readNativeCodexSettings();
  await prepareAndSyncCodexEnv(settings);
  if (!settings.baseUrl) {
    await withOneShotNativeCodex(settings, async (client) => {
      await client.request("account/login/start", { type: "apiKey", apiKey: trimmedKey }, 15_000);
    }).catch(() => {});
  }
  resetNativeCodexDiscoveryCaches();
  return await probeNativeCodexEnvironment(true);
}

export async function logoutNativeCodex(): Promise<{ ok: true }> {
  disposeLoginFlow(getActiveLoginFlow());
  const settings = await readNativeCodexSettings();
  await withOneShotNativeCodex(settings, async (client) => {
    await client.request("account/logout", {}, 10_000).catch(() => {});
  }).catch(() => {});
  await clearNativeCodexAuthFiles(settings.homeDir);
  await saveNativeCodexSettings({ clearApiKey: true });
  resetNativeCodexDiscoveryCaches();
  await disposeAllNativeCodexRuntimes();
  return { ok: true };
}

export async function disposeAllNativeCodexRuntimes(): Promise<void> {
  disposeSharedNativeCodexClient();
  const runtimes = [...runtimeMap().values()];
  runtimeMap().clear();
  for (const runtime of runtimes) {
    runtime.dispose();
  }
}

export function getRunningNativeCodexSessionIds(): string[] {
  const ids: string[] = [];
  for (const [id, runtime] of runtimeMap().entries()) {
    if (runtime.isStreaming) ids.push(id);
  }
  return ids;
}

export function getNativeCodexProjectStatusSnapshot() {
  const runningIds = getRunningNativeCodexSessionIds();
  const pending = [...runtimeMap().values()]
    .filter((runtime) => runtime.isAlive())
    .map((runtime) => ({
      sessionId: runtime.id,
      pendingRequests: runtime.getPendingProjectRequests(),
    }));
  return getStatusLedger().snapshot(runningIds, pending);
}

export async function nativeCodexRunningStatus() {
  return {
    ...getNativeCodexProjectStatusSnapshot(),
    sessionListVersion: getSessionListVersion(),
    runningSessionIds: getRunningNativeCodexSessionIds(),
    completionNotificationSuppressedSessionIds: [],
  };
}

export async function nativeCodexModels(cwd?: string) {
  const status = await probeNativeCodexEnvironment(false, cwd);
  const thinkingLevels: Record<string, string[]> = {};
  for (const m of status.models) {
    thinkingLevels[`${NATIVE_CODEX_PROVIDER_ID}:${m.id}`] = m.supportedReasoningEfforts.length > 0
      ? m.supportedReasoningEfforts
      : ["medium"];
  }
  const resolvedDefaultId = status.currentModelId || status.models[0]?.id || null;
  const resolvedEffort = status.currentThinkingLevel
    || (resolvedDefaultId ? status.thinkingLevelsByModel[resolvedDefaultId]?.[0] : null)
    || "high";
  const authReason = status.authReason || "请先在设置 → 执行引擎 → Codex 中安装并登录";

  return {
    engine: "codex" as const,
    models: Object.fromEntries(status.models.map((m) => [`${NATIVE_CODEX_PROVIDER_ID}:${m.id}`, m.name || m.id])),
    modelList: status.models.map((m) => ({
      id: m.id,
      name: m.name || m.id,
      provider: NATIVE_CODEX_PROVIDER_ID,
      input: ["text", "image"],
    })),
    defaultModel: resolvedDefaultId ? { provider: NATIVE_CODEX_PROVIDER_ID, modelId: resolvedDefaultId } : null,
    thinkingLevels,
    thinkingLevelMaps: {},
    thinkingLevelPins: {},
    defaultThinkingLevel: resolvedEffort,
    ...(!status.authenticated
      ? {
          authRequired: true,
          authReason,
          modelError: authReason,
        }
      : {}),
  };
}

function secondsToIso(sec: unknown, fallbackMs = Date.now()): string {
  const num = typeof sec === "number" && Number.isFinite(sec) ? sec : null;
  if (num === null) return new Date(fallbackMs).toISOString();
  return new Date(num > 1e12 ? num : num * 1000).toISOString();
}

function mapThreadSummaryToSessionInfo(
  thread: Record<string, unknown>,
  archived = false,
  piProviders: readonly CodexPiSharedProviderConfig[] = [],
): SessionInfo {
  const rawId = String(thread.id || "");
  const id = encodeNativeCodexSessionId(rawId);
  const cwd = typeof thread.cwd === "string" && thread.cwd.trim() ? thread.cwd.trim() : "/workspace";
  const name = typeof thread.name === "string" && thread.name.trim() ? thread.name.trim() : undefined;
  const preview = typeof thread.preview === "string" && thread.preview.trim() ? thread.preview.trim() : "";
  const created = secondsToIso(thread.createdAt);
  const modified = secondsToIso(thread.updatedAt ?? thread.recencyAt ?? thread.createdAt);
  const rawModel = typeof thread.model === "string" && thread.model.trim() ? thread.model.trim() : undefined;
  const threadProv = typeof thread.modelProvider === "string" && thread.modelProvider.trim() ? thread.modelProvider.trim() : undefined;
  const model = formatCodexThreadPublicModelId(threadProv, rawModel, piProviders) ?? undefined;
  const effort = typeof thread.reasoningEffort === "string" && thread.reasoningEffort.trim()
    ? thread.reasoningEffort.trim()
    : undefined;
  const turns = Array.isArray(thread.turns) ? thread.turns : [];

  return {
    id,
    path: `codex-native://${rawId}`,
    cwd,
    name: name || (preview ? preview.slice(0, 80) : undefined),
    created,
    modified,
    messageCount: turns.length * 2,
    firstMessage: preview || name || "(Codex 新会话)",
    lastMessage: preview || name || "",
    lastMessageRole: "user",
    model,
    provider: NATIVE_CODEX_PROVIDER_ID,
    thinkingLevel: effort,
    ...(archived ? { archived: true } : {}),
  } as SessionInfo;
}

async function overlayLiveNativeCodexRuntimes(
  baseSessions: readonly SessionInfo[],
  archived: boolean,
): Promise<SessionInfo[]> {
  if (archived || runtimeMap().size === 0) {
    return [...baseSessions];
  }
  const byId = new Map<string, SessionInfo>();
  for (const s of baseSessions) {
    byId.set(s.id, s);
  }
  let addedUnattached = false;
  for (const runtime of runtimeMap().values()) {
    const existing = byId.get(runtime.id);
    if (!existing) {
      byId.set(runtime.id, runtime.toSessionInfo());
      addedUnattached = true;
    } else {
      byId.set(runtime.id, {
        ...existing,
        ...(runtime.title ? { name: runtime.title } : {}),
        ...(runtime.currentModelId ? { model: runtime.currentModelId } : {}),
        ...(runtime.currentThinkingLevel ? { thinkingLevel: runtime.currentThinkingLevel } : {}),
      });
    }
  }
  const merged = [...byId.values()].sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified));
  return addedUnattached ? await attachSessionProjectInfo(merged) : merged;
}

export async function listNativeCodexSessions(options: {
  archived?: boolean;
  force?: boolean;
} = {}): Promise<{
  sessions: SessionInfo[];
  sessionListVersion: number;
  runningSessionIds: string[];
  completionNotificationSuppressedSessionIds: string[];
}> {
  const archived = options.archived === true;
  const state = discoveryState();
  const cachedSlot = archived ? state.cachedArchivedSessions : state.cachedActiveSessions;
  if (!options.force && cachedSlot) {
    const now = Date.now();
    const age = now - cachedSlot.at;
    if (age < SESSION_CACHE_FRESH_MS) {
      return {
        sessions: await overlayLiveNativeCodexRuntimes(cachedSlot.sessions, archived),
        sessionListVersion: getSessionListVersion(),
        runningSessionIds: getRunningNativeCodexSessionIds(),
        completionNotificationSuppressedSessionIds: [],
      };
    }
    if (age < SESSION_CACHE_SWR_MS) {
      const existingFlight = archived ? state.inFlightListArchived : state.inFlightListActive;
      if (!existingFlight && (cachedSlot.retryAfter ?? 0) <= now) {
        void refreshNativeCodexSessions(archived, false).catch(() => {});
      }
      return {
        sessions: await overlayLiveNativeCodexRuntimes(cachedSlot.sessions, archived),
        sessionListVersion: getSessionListVersion(),
        runningSessionIds: getRunningNativeCodexSessionIds(),
        completionNotificationSuppressedSessionIds: [],
      };
    }
  }
  return await refreshNativeCodexSessions(archived, Boolean(options.force));
}

async function refreshNativeCodexSessions(
  archived: boolean,
  force: boolean,
): Promise<{
  sessions: SessionInfo[];
  sessionListVersion: number;
  runningSessionIds: string[];
  completionNotificationSuppressedSessionIds: string[];
}> {
  const state = discoveryState();
  const existingFlight = archived ? state.inFlightListArchived : state.inFlightListActive;
  if (!force && existingFlight) return await existingFlight;

  const sessGen = state.sessionGeneration;
  const flight = (async () => {
    const settings = await readNativeCodexSettings();
    let threads: Array<Record<string, unknown>> = [];
    let piProvidersForMap: CodexPiSharedProviderConfig[] = [];
    let rpcFailed = false;
    try {
      threads = await withOneShotNativeCodex(settings, async (client, _synced, piCatalog) => {
        piProvidersForMap = piCatalog?.providers ?? [];
        const modelProviders = listAllConfiguredModelProviders(settings, piCatalog);
        const resp = await client.request("thread/list", {
          limit: 100,
          archived,
          sortKey: "updated_at",
          sortDirection: "desc",
          ...(modelProviders.length > 0 ? { modelProviders } : {}),
        }, 12_000) as { data?: Array<Record<string, unknown>> } | null;
        return Array.isArray(resp?.data) ? resp.data : [];
      });
    } catch {
      rpcFailed = true;
      threads = [];
    }

    const prevSlot = archived ? state.cachedArchivedSessions : state.cachedActiveSessions;
    if (rpcFailed && prevSlot && !force) {
      if (state.sessionGeneration === sessGen) {
        prevSlot.retryAfter = Date.now() + CACHE_RETRY_BACKOFF_MS;
      }
      return {
        sessions: await overlayLiveNativeCodexRuntimes(prevSlot.sessions, archived),
        sessionListVersion: getSessionListVersion(),
        runningSessionIds: getRunningNativeCodexSessionIds(),
        completionNotificationSuppressedSessionIds: [],
      };
    }

    const byId = new Map<string, SessionInfo>();
    for (const thread of threads) {
      if (!thread || typeof thread.id !== "string" || !thread.id) continue;
      try {
        const info = mapThreadSummaryToSessionInfo(thread, archived, piProvidersForMap);
        byId.set(info.id, info);
      } catch {
        // Ignore malformed thread IDs
      }
    }

    if (!archived) {
      for (const runtime of runtimeMap().values()) {
        if (!byId.has(runtime.id)) {
          byId.set(runtime.id, runtime.toSessionInfo());
        } else {
          const existing = byId.get(runtime.id)!;
          byId.set(runtime.id, {
            ...existing,
            ...(runtime.title ? { name: runtime.title } : {}),
            ...(runtime.currentModelId ? { model: runtime.currentModelId } : {}),
            ...(runtime.currentThinkingLevel ? { thinkingLevel: runtime.currentThinkingLevel } : {}),
          });
        }
      }
    }

    const sessions = await attachSessionProjectInfo(
      [...byId.values()].sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified)),
    );
    if (!rpcFailed && state.sessionGeneration === sessGen) {
      const nextSlot: CachedCodexSessionListSlot = { at: Date.now(), sessions };
      if (archived) state.cachedArchivedSessions = nextSlot;
      else state.cachedActiveSessions = nextSlot;
    }
    return {
      sessions,
      sessionListVersion: getSessionListVersion(),
      runningSessionIds: getRunningNativeCodexSessionIds(),
      completionNotificationSuppressedSessionIds: [],
    };
  })().finally(() => {
    if (archived && state.inFlightListArchived === flight) state.inFlightListArchived = null;
    if (!archived && state.inFlightListActive === flight) state.inFlightListActive = null;
  });
  if (archived) state.inFlightListArchived = flight;
  else state.inFlightListActive = flight;
  return await flight;
}

function projectUserInputsToContent(inputs: unknown[]): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  for (const item of inputs) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string" && rec.text) {
      blocks.push({ type: "text", text: rec.text });
    } else if (rec.type === "image" && typeof rec.url === "string") {
      const dataMatch = /^data:([^;]+);base64,(.+)$/.exec(rec.url);
      if (dataMatch) {
        blocks.push({ type: "image", mimeType: dataMatch[1], data: dataMatch[2] });
      }
    } else if (rec.type === "localImage" && typeof rec.path === "string" && rec.path) {
      try {
        if (existsSync(rec.path)) {
          const buf = readFileSync(rec.path);
          if (buf.length > 0 && buf.length <= 12 * 1024 * 1024) {
            const lower = rec.path.toLowerCase();
            const mimeType = lower.endsWith(".png") ? "image/png" : lower.endsWith(".webp") ? "image/webp" : "image/jpeg";
            blocks.push({ type: "image", mimeType, data: buf.toString("base64") });
            continue;
          }
        }
      } catch {}
    }
  }
  return blocks;
}

function summarizeFileChanges(changes: unknown): string {
  if (!Array.isArray(changes) || changes.length === 0) return "已应用文件更改";
  return changes
    .map((c) => {
      if (!c || typeof c !== "object") return "";
      const rec = c as Record<string, unknown>;
      const path = typeof rec.path === "string" ? rec.path : "";
      const kind = typeof rec.kind === "string" ? rec.kind : (rec.kind && typeof rec.kind === "object" ? String((rec.kind as { type?: unknown }).type || "edit") : "edit");
      return path ? `${kind}: ${path}` : "";
    })
    .filter(Boolean)
    .join("\n") || "已应用文件更改";
}

/**
 * Ported from T3 Code (CodexTurnTokenUsage.ts + codexUsage.ts):
 * Codex inputTokens ALREADY includes cachedInputTokens + cacheWriteInputTokens,
 * and outputTokens ALREADY includes reasoningOutputTokens. Subtract cached slices
 * for Pi's uncached input field and never double-count reasoningOutputTokens!
 */
export function buildUsageFromBreakdown(raw: unknown): AgentUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const rawInput = Math.max(0, Number(r.inputTokens) || 0);
  const cacheRead = Math.min(rawInput, Math.max(0, Number(r.cachedInputTokens) || 0));
  const cacheWrite = Math.min(rawInput - cacheRead, Math.max(0, Number(r.cacheWriteInputTokens) || 0));
  const input = Math.max(0, rawInput - cacheRead - cacheWrite);
  const output = Math.max(0, Number(r.outputTokens) || 0);
  const totalTokens = Number(r.totalTokens) || (rawInput + output);
  if (totalTokens <= 0 && rawInput <= 0 && output <= 0) return undefined;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function addAgentUsages(a: AgentUsage | null, b: AgentUsage): AgentUsage {
  if (!a) return { ...b, cost: { ...b.cost } };
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cost: {
      input: a.cost.input + b.cost.input,
      output: a.cost.output + b.cost.output,
      cacheRead: a.cost.cacheRead + b.cost.cacheRead,
      cacheWrite: a.cost.cacheWrite + b.cost.cacheWrite,
      total: a.cost.total + b.cost.total,
    },
  };
}

function diffRawTokenCounters(
  cur: Record<string, unknown>,
  prev: Record<string, unknown>,
): Record<string, unknown> | null {
  const curIn = Math.max(0, Number(cur.inputTokens) || 0);
  const prevIn = Math.max(0, Number(prev.inputTokens) || 0);
  const curOut = Math.max(0, Number(cur.outputTokens) || 0);
  const prevOut = Math.max(0, Number(prev.outputTokens) || 0);
  const curCacheR = Math.max(0, Number(cur.cachedInputTokens) || 0);
  const prevCacheR = Math.max(0, Number(prev.cachedInputTokens) || 0);
  const curCacheW = Math.max(0, Number(cur.cacheWriteInputTokens) || 0);
  const prevCacheW = Math.max(0, Number(prev.cacheWriteInputTokens) || 0);
  if (curIn < prevIn || curOut < prevOut || curCacheR < prevCacheR || curCacheW < prevCacheW) {
    return null; // Counter reset/rollback -> caller falls back to `last`
  }
  const dIn = curIn - prevIn;
  const dOut = curOut - prevOut;
  const dCacheR = curCacheR - prevCacheR;
  const dCacheW = curCacheW - prevCacheW;
  if (dIn === 0 && dOut === 0 && dCacheR === 0 && dCacheW === 0) return null;
  return {
    inputTokens: dIn,
    outputTokens: dOut,
    cachedInputTokens: dCacheR,
    cacheWriteInputTokens: dCacheW,
    totalTokens: dIn + dOut,
  };
}

export function projectCodexTurnsToMessages(
  turns: Array<Record<string, unknown>>,
  modelId: string | null,
): AgentMessage[] {
  const messages: AgentMessage[] = [];
  for (const turn of turns) {
    if (!turn || typeof turn !== "object") continue;
    const items = Array.isArray(turn.items) ? (turn.items as Array<Record<string, unknown>>) : [];
    const turnStartedMs = typeof turn.startedAt === "number"
      ? (turn.startedAt > 1e12 ? turn.startedAt : turn.startedAt * 1000)
      : Date.now();
    const turnCompletedMs = typeof turn.completedAt === "number"
      ? (turn.completedAt > 1e12 ? turn.completedAt : turn.completedAt * 1000)
      : turnStartedMs;

    let assistantBlocks: Array<Record<string, unknown>> = [];
    let pendingToolResults: AgentMessage[] = [];
    let assistantTs = turnStartedMs;

    const flushAssistant = () => {
      if (assistantBlocks.length > 0) {
        messages.push({
          role: "assistant",
          content: assistantBlocks,
          model: modelId ?? undefined,
          provider: NATIVE_CODEX_PROVIDER_ID,
          timestamp: assistantTs,
          stopReason: pendingToolResults.length > 0 ? "toolUse" : "stop",
          ...(typeof turn.durationMs === "number" && pendingToolResults.length === 0
            ? { durationMs: turn.durationMs }
            : {}),
        } as unknown as AgentMessage);
        assistantBlocks = [];
      }
      for (const tr of pendingToolResults) messages.push(tr);
      pendingToolResults = [];
    };

    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const type = String(item.type || "");
      const itemTs = typeof item.startedAtMs === "number" ? item.startedAtMs : turnStartedMs;
      const itemId = typeof item.id === "string" && item.id ? item.id : randomUUID();

      if (type === "userMessage") {
        flushAssistant();
        const content = projectUserInputsToContent(Array.isArray(item.content) ? item.content : []);
        messages.push({
          role: "user",
          content: content.length > 0 ? content : [{ type: "text", text: "" }],
          timestamp: itemTs,
        } as unknown as AgentMessage);
        continue;
      }

      if (assistantBlocks.length === 0) assistantTs = itemTs;

      if (type === "reasoning") {
        const parts: string[] = [];
        if (Array.isArray(item.summary)) parts.push(...item.summary.filter((s): s is string => typeof s === "string" && s.trim().length > 0));
        if (Array.isArray(item.content)) parts.push(...item.content.filter((s): s is string => typeof s === "string" && s.trim().length > 0));
        const text = parts.join("\n\n").trim();
        if (text) assistantBlocks.push({ type: "thinking", thinking: text });
        continue;
      }

      if (type === "agentMessage") {
        const text = typeof item.text === "string" ? item.text : "";
        if (text) assistantBlocks.push({ type: "text", text });
        continue;
      }

      if (type === "plan") {
        // Ported from T3 Code (CodexAdapter.ts:5635): proposed plan is visible output, not hidden thinking.
        const text = typeof item.text === "string" ? item.text : "";
        if (text) assistantBlocks.push({ type: "text", text });
        continue;
      }

      if (type === "commandExecution") {
        const command = typeof item.command === "string" ? item.command : "";
        const cwd = typeof item.cwd === "string" ? item.cwd : "";
        const output = typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : "";
        const exitCode = typeof item.exitCode === "number" ? item.exitCode : null;
        assistantBlocks.push({
          type: "toolCall",
          id: itemId,
          name: "bash",
          arguments: { command, ...(cwd ? { cwd } : {}) },
        });
        pendingToolResults.push({
          role: "toolResult",
          toolCallId: itemId,
          toolName: "bash",
          content: [{ type: "text", text: output || (exitCode === 0 ? "(命令执行完成)" : `退出码: ${exitCode ?? "unknown"}`) }],
          isError: (exitCode !== null && exitCode !== 0) || item.status === "failed" || item.status === "declined",
          timestamp: typeof item.completedAtMs === "number" ? item.completedAtMs : turnCompletedMs,
        } as unknown as AgentMessage);
        flushAssistant();
        continue;
      }

      if (type === "fileChange") {
        const summary = summarizeFileChanges(item.changes);
        assistantBlocks.push({
          type: "toolCall",
          id: itemId,
          name: "edit",
          arguments: { summary, changes: item.changes ?? [] },
        });
        pendingToolResults.push({
          role: "toolResult",
          toolCallId: itemId,
          toolName: "edit",
          content: [{ type: "text", text: summary }],
          isError: item.status === "failed" || item.status === "declined",
          timestamp: typeof item.completedAtMs === "number" ? item.completedAtMs : turnCompletedMs,
        } as unknown as AgentMessage);
        flushAssistant();
        continue;
      }

      if (type === "mcpToolCall" || type === "dynamicToolCall") {
        const toolName = type === "mcpToolCall"
          ? `mcp:${String(item.server || "server")}:${String(item.tool || "tool")}`
          : String(item.tool || "tool");
        const resultText = item.error
          ? JSON.stringify(item.error)
          : item.result
            ? (typeof item.result === "string" ? item.result : JSON.stringify(item.result))
            : item.contentItems
              ? JSON.stringify(item.contentItems)
              : "";
        assistantBlocks.push({
          type: "toolCall",
          id: itemId,
          name: toolName,
          arguments: item.arguments ?? {},
        });
        pendingToolResults.push({
          role: "toolResult",
          toolCallId: itemId,
          toolName,
          content: [{ type: "text", text: resultText || "(工具执行完成)" }],
          isError: Boolean(item.error) || item.status === "failed" || item.success === false,
          timestamp: typeof item.completedAtMs === "number" ? item.completedAtMs : turnCompletedMs,
        } as unknown as AgentMessage);
        flushAssistant();
        continue;
      }

      if (type === "webSearch") {
        const query = typeof item.query === "string" ? item.query : JSON.stringify(item);
        assistantBlocks.push({ type: "toolCall", id: itemId, name: "web_search", arguments: { query } });
        pendingToolResults.push({
          role: "toolResult",
          toolCallId: itemId,
          toolName: "web_search",
          content: [{ type: "text", text: typeof item.action === "string" ? item.action : query }],
          isError: false,
          timestamp: typeof item.completedAtMs === "number" ? item.completedAtMs : turnCompletedMs,
        } as unknown as AgentMessage);
        flushAssistant();
        continue;
      }

      if (type === "collabAgentToolCall") {
        const collabTool = typeof item.tool === "string" && item.tool ? item.tool : "collab";
        const toolName = `subagent:${collabTool}`;
        const receiverThreadIds = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
        const status = typeof item.status === "string" ? item.status : "completed";
        const statesSummary = summarizeCollabAgentStates(item.agentsStates);
        const resultText = statesSummary
          ? `[${status}]\n${statesSummary}`
          : `[${status}] ${receiverThreadIds.length > 0 ? `子代理: ${receiverThreadIds.join(", ")}` : "子代理协作完成"}`;
        assistantBlocks.push({
          type: "toolCall",
          id: itemId,
          name: toolName,
          arguments: {
            tool: collabTool,
            ...(typeof item.prompt === "string" && item.prompt ? { prompt: item.prompt } : {}),
            ...(typeof item.model === "string" && item.model ? { model: item.model } : {}),
            ...(typeof item.reasoningEffort === "string" && item.reasoningEffort ? { reasoningEffort: item.reasoningEffort } : {}),
            ...(receiverThreadIds.length > 0 ? { receiverThreadIds } : {}),
          },
        });
        pendingToolResults.push({
          role: "toolResult",
          toolCallId: itemId,
          toolName,
          content: [{ type: "text", text: resultText }],
          isError: status === "failed",
          timestamp: typeof item.completedAtMs === "number" ? item.completedAtMs : turnCompletedMs,
        } as unknown as AgentMessage);
        flushAssistant();
        continue;
      }

      if (type === "subAgentActivity") {
        const agentPath = typeof item.agentPath === "string" && item.agentPath ? item.agentPath : "subagent";
        const kind = typeof item.kind === "string" && item.kind ? item.kind : "activity";
        const toolName = `subagent:${agentPath}`;
        assistantBlocks.push({
          type: "toolCall",
          id: itemId,
          name: toolName,
          arguments: {
            agentPath,
            kind,
            ...(typeof item.agentThreadId === "string" ? { agentThreadId: item.agentThreadId } : {}),
            ...(typeof item.model === "string" && item.model ? { model: item.model } : {}),
            ...(typeof item.reasoningEffort === "string" && item.reasoningEffort ? { reasoningEffort: item.reasoningEffort } : {}),
          },
        });
        pendingToolResults.push({
          role: "toolResult",
          toolCallId: itemId,
          toolName,
          content: [{ type: "text", text: `子代理状态：${kind}（${agentPath}）` }],
          isError: false,
          timestamp: typeof item.completedAtMs === "number" ? item.completedAtMs : turnCompletedMs,
        } as unknown as AgentMessage);
        flushAssistant();
        continue;
      }

      if (type === "enteredReviewMode" || type === "exitedReviewMode") {
        const review = typeof item.review === "string" ? item.review : "";
        const phase = type === "enteredReviewMode" ? "start" : "complete";
        assistantBlocks.push({
          type: "toolCall",
          id: itemId,
          name: "code_review",
          arguments: { phase, target: review },
        });
        pendingToolResults.push({
          role: "toolResult",
          toolCallId: itemId,
          toolName: "code_review",
          content: [{ type: "text", text: phase === "start" ? `开始代码审查：${review || "uncommittedChanges"}` : `代码审查完成：${review || "done"}` }],
          isError: false,
          timestamp: typeof item.completedAtMs === "number" ? item.completedAtMs : turnCompletedMs,
        } as unknown as AgentMessage);
        flushAssistant();
      }
    }

    flushAssistant();
  }
  return messages;
}

interface PendingApprovalEntry {
  requestId: string;
  rpcRequestId: JsonRpcId;
  uiRequest: ExtensionUiRequest;
  kind: "command" | "file" | "user_input" | "permissions" | "mcp_elicitation" | "legacy_command" | "legacy_patch";
  rawParams?: Record<string, unknown>;
  questions?: Array<{ id: string; header: string; question: string; options?: Array<{ label: string; description?: string }> | null }>;
  resolve: (response: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class NativeCodexRuntime {
  readonly id: string;
  readonly rawThreadId: string;
  cwd: string;
  title?: string;
  currentModelId: string | null = null;
  currentModelProvider: string | null = null;
  currentThinkingLevel: string | null = null;
  currentModeId: "default" | "plan" = "default";
  currentServiceTier: "default" | "fast" = "default";
  isStreaming = false;
  streamingMessage: unknown = null;

  private modeExplicitlySet = false;
  private serviceTierExplicitlySet = false;
  private turnIds: string[] = [];
  private cachedCommands: { at: number; items: Array<{ name: string; description?: string; source?: string }> } | null = null;

  private client: CodexAppServerClient | null = null;
  private connected = false;
  hasHydratedMessages = false;
  private lastActivityAt = Date.now();
  private settings: NativeCodexSettings | null = null;
  private connectPromise: Promise<void> | null = null;
  private listeners = new Set<(event: AgentEventLike) => void>();
  private messages: AgentMessage[] = [];
  private activeTurnId: string | null = null;
  private activeTurnStartedAt: number | null = null;
  private activeTurnFirstTokenAt: number | null = null;
  private activeTurnDecodeStartAt: number | null = null;
  private activeTurnDecodeAccumMs = 0;
  private activeTurnUsage: AgentUsage | null = null;
  private tokenTotalBaseline: Record<string, unknown> | null = null;
  private latestTotalTokens = 0;
  private latestTurnError: string | null = null;
  private activeTaskTiming: TaskTiming | null = null;
  private activeAssistantBlocks: Array<Record<string, unknown>> = [];
  private activeItemMap = new Map<string, { type: string; blockIndex: number; text: string; name?: string; args?: unknown; sections?: Map<string, string> }>();
  private pendingApprovals = new Map<string, PendingApprovalEntry>();
  private sessionApprovals = new Set<string>();
  private pendingSteers = new Map<string, { userMsg: AgentMessage; requestId?: string; emitted: boolean }>();
  private threadClosedWaiters: Array<() => void> = [];
  private latestContextTokens = 0;
  private latestContextWindow = 0;
  private tempUploadDir: string | null = null;
  private recentRequests = new Map<string, { text: string; at: number }>();
  private followUpQueue: Array<{ id: string; text: string; images: unknown; requestId?: string }> = [];
  private batchStartedAt: number | null = null;
  private batchTaskCount = 0;
  private batchFailedCount = 0;
  private batchLastTurnId: string | null = null;
  private batchLastStopReason = "stop";
  private abortRequested = false;

  constructor(sessionId: string, cwd: string, title?: string) {
    this.id = sessionId;
    this.rawThreadId = decodeCodexSessionId(sessionId).threadId;
    this.cwd = cwd;
    this.title = title;
    this.attachPendingListeners(sessionId);
  }

  touchActivity(): void {
    this.lastActivityAt = Date.now();
  }

  getLastActivityAt(): number {
    return this.lastActivityAt;
  }

  isIdleDisposable(): boolean {
    return !this.isStreaming
      && !this.connectPromise
      && this.pendingApprovals.size === 0
      && this.followUpQueue.length === 0;
  }

  attachPendingListeners(sessionId: string): void {
    const pending = pendingEventListenersMap().get(sessionId);
    if (!pending || pending.size === 0) return;
    for (const listener of pending) this.listeners.add(listener);
  }

  pendingRequests(): AgentEventLike[] {
    return this.getPendingExtensionUiRequests();
  }

  isAlive(): boolean {
    return Boolean(this.connected && this.client?.isAlive);
  }

  isRunning(): boolean {
    return this.isStreaming;
  }

  getCurrentTaskTiming(): TaskTiming | null {
    return this.activeTaskTiming;
  }

  getPendingExtensionUiRequests(): AgentEventLike[] {
    return [...this.pendingApprovals.values()].map((p) => p.uiRequest as unknown as AgentEventLike);
  }

  getPendingProjectRequests(): Array<{ id: string; method: string; title?: string; message?: string }> {
    return [...this.pendingApprovals.values()].map((p) => ({
      id: p.requestId,
      method: p.uiRequest.method,
      title: "title" in p.uiRequest ? p.uiRequest.title : undefined,
      message: "message" in p.uiRequest ? p.uiRequest.message : undefined,
    }));
  }

  getSessionSettingsEvent(): AgentEventLike {
    return {
      type: "session_settings",
      sessionId: this.id,
      model: this.currentModelId ? { provider: NATIVE_CODEX_PROVIDER_ID, id: this.currentModelId } : null,
      thinkingLevel: this.currentThinkingLevel ?? "high",
      modeId: this.currentModeId,
      availableModes: [...DEFAULT_CODEX_MODES],
      serviceTier: this.currentServiceTier,
    } as AgentEventLike;
  }

  onEvent(listener: (event: AgentEventLike) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(event: AgentEventLike): void {
    this.touchActivity();
    const pending = pendingEventListenersMap().get(this.id);
    if (pending && pending.size > 0) {
      for (const listener of pending) this.listeners.add(listener);
    }
    for (const listener of this.listeners) {
      try { listener(event); } catch {}
    }
  }

  toSessionInfo(): SessionInfo {
    const now = new Date().toISOString();
    return {
      id: this.id,
      path: `codex-native://${this.rawThreadId}`,
      cwd: this.cwd,
      name: this.title,
      created: now,
      modified: now,
      messageCount: this.messages.length,
      firstMessage: this.title || "(Codex 新会话)",
      lastMessage: this.title || "",
      lastMessageRole: "user",
      model: this.currentModelId ?? undefined,
      provider: NATIVE_CODEX_PROVIDER_ID,
      thinkingLevel: this.currentThinkingLevel ?? undefined,
    } as SessionInfo;
  }

  getQueuedMessages() {
    return {
      steering: [] as string[],
      followUp: this.followUpQueue.map((item) => item.text),
      requestIds: {
        steering: [] as Array<string | null>,
        followUp: this.followUpQueue.map((item) => item.requestId ?? null),
      },
      queueTokens: {
        steering: [] as string[],
        followUp: this.followUpQueue.map((item) => item.id),
      },
    };
  }

  private emitQueueUpdate(): void {
    this.emit({ type: "queue_update", ...this.getQueuedMessages() } as AgentEventLike);
  }

  private resetBatchTracking(): void {
    this.batchStartedAt = null;
    this.batchTaskCount = 0;
    this.batchFailedCount = 0;
    this.batchLastTurnId = null;
    this.batchLastStopReason = "stop";
    this.abortRequested = false;
  }

  private async dispatchTurnNow(
    message: string,
    images: unknown,
    requestId?: string,
  ): Promise<{ accepted: boolean; sessionId: string; turnId: string | null }> {
    await this.ensureConnected("load");
    const inputs = await this.buildUserInputs(message, images);

    const userMsg = {
      role: "user",
      content: projectUserInputsToContent(inputs),
      timestamp: Date.now(),
    } as unknown as AgentMessage;
    this.messages.push(userMsg);
    this.emit({ type: "message_start", message: userMsg });
    this.emit({ type: "message_end", message: userMsg });
    if (requestId) {
      this.recentRequests.set(requestId, { text: message, at: Date.now() });
    }
    if (this.batchStartedAt === null) {
      this.batchStartedAt = Date.now();
      this.batchTaskCount = 0;
      this.batchFailedCount = 0;
      this.batchLastTurnId = null;
      this.batchLastStopReason = "stop";
      this.abortRequested = false;
    }

    const policy = this.settings?.permissionPolicy ?? "bypass";
    const { approvalPolicy } = mapPermissionPolicyToCodex(policy);
    const sandboxPolicy = mapPermissionPolicyToSandboxPolicy(policy);
    this.latestTurnError = null;
    const rawWireModel = parsePiSharedCodexModelId(this.currentModelId)?.rawModelId ?? this.currentModelId;
    const turnParams: Record<string, unknown> = {
      threadId: this.rawThreadId,
      clientUserMessageId: requestId ?? null,
      input: inputs,
      cwd: this.cwd,
      approvalPolicy,
      sandboxPolicy,
      summary: "auto",
      ...(rawWireModel ? { model: rawWireModel } : {}),
      ...(this.currentThinkingLevel ? { effort: this.currentThinkingLevel } : {}),
    };
    if (this.currentModeId === "plan" || this.modeExplicitlySet) {
      const fallbackRaw = parsePiSharedCodexModelId(this.settings?.defaultModel)?.rawModelId ?? this.settings?.defaultModel;
      const effectiveModel = rawWireModel || fallbackRaw || "gpt-5.4";
      turnParams.collaborationMode = {
        mode: this.currentModeId,
        settings: {
          model: effectiveModel,
          reasoning_effort: this.currentThinkingLevel || null,
          developer_instructions: null,
        },
      };
    }
    if (this.currentServiceTier === "fast") {
      turnParams.serviceTier = "fast";
    } else if (this.serviceTierExplicitlySet) {
      turnParams.serviceTier = null;
    }
    const resp = await this.client!.request("turn/start", turnParams, 30_000) as { turn?: { id?: string } } | null;
    if (resp?.turn?.id) {
      this.activeTurnId = resp.turn.id;
      if (!this.turnIds.includes(resp.turn.id)) this.turnIds.push(resp.turn.id);
    }
    this.isStreaming = true;
    return { accepted: true, sessionId: this.id, turnId: this.activeTurnId };
  }

  private async steerRunningTurnNow(
    message: string,
    images: unknown,
    requestId?: string,
  ): Promise<void> {
    await this.ensureConnected("load");
    const inputs = await this.buildUserInputs(message, images);
    const steerClientId = requestId || `steer-${randomUUID()}`;
    const userMsg = {
      role: "user",
      content: projectUserInputsToContent(inputs),
      timestamp: Date.now(),
    } as unknown as AgentMessage;
    this.pendingSteers.set(steerClientId, { userMsg, requestId, emitted: false });
    try {
      await this.client!.request("turn/steer", {
        threadId: this.rawThreadId,
        expectedTurnId: this.activeTurnId,
        clientUserMessageId: steerClientId,
        input: inputs,
      }, 20_000);
      const pending = this.pendingSteers.get(steerClientId);
      if (pending && !pending.emitted) {
        pending.emitted = true;
        this.messages.push(userMsg);
        this.emit({ type: "message_start", message: userMsg });
        this.emit({ type: "message_end", message: userMsg });
      }
      this.pendingSteers.delete(steerClientId);
      if (requestId) {
        this.recentRequests.set(requestId, { text: message, at: Date.now() });
      }
    } catch (steerErr) {
      this.pendingSteers.delete(steerClientId);
      const steerMsg = steerErr instanceof Error ? steerErr.message : String(steerErr);
      const turnAlreadyEnded = !this.isStreaming
        || /expectedTurnId|no active turn|turn .* completed|not active|not running/i.test(steerMsg);
      if (turnAlreadyEnded) {
        await this.dispatchTurnNow(message, images, requestId);
      } else {
        throw steerErr;
      }
    }
  }

  getState() {
    return {
      sessionId: this.id,
      cwd: this.cwd,
      isStreaming: this.isStreaming,
      model: this.currentModelId ? { provider: NATIVE_CODEX_PROVIDER_ID, id: this.currentModelId, name: this.currentModelId } : null,
      thinkingLevel: this.currentThinkingLevel ?? "high",
      modeId: this.currentModeId,
      availableModes: [...DEFAULT_CODEX_MODES],
      serviceTier: this.currentServiceTier,
      sessionName: this.title ?? null,
      contextUsage: this.latestContextWindow > 0
        ? { tokens: this.latestContextTokens, contextWindow: this.latestContextWindow }
        : null,
      queuedMessages: this.getQueuedMessages(),
      messages: this.messages,
      pendingExtensionUiRequests: this.getPendingExtensionUiRequests(),
    };
  }

  getMessages(): AgentMessage[] {
    return [...this.messages];
  }

  hasPersistedRequest(requestId: string, text?: string): boolean {
    const rec = this.recentRequests.get(requestId);
    if (rec && (!text || rec.text === text)) return true;
    return false;
  }

  async unsubscribeAndDispose(): Promise<void> {
    if (this.client?.isAlive) {
      await this.client.request("thread/unsubscribe", { threadId: this.rawThreadId }, 4_000).catch(() => {});
    }
    this.dispose();
  }

  dispose(): void {
    for (const entry of this.pendingApprovals.values()) {
      clearTimeout(entry.timer);
      entry.resolve(entry.kind === "mcp_elicitation" ? { action: "cancel" } : entry.kind === "permissions" ? { permissions: {}, scope: "turn" } : { decision: "cancel" });
    }
    this.pendingApprovals.clear();
    this.pendingSteers.clear();
    this.connected = false;
    this.client?.close();
    this.client = null;
    this.isStreaming = false;
    this.streamingMessage = null;
    if (this.tempUploadDir) {
      void rm(this.tempUploadDir, { recursive: true, force: true }).catch(() => {});
      this.tempUploadDir = null;
    }
  }

  async ensureConnected(mode: "new" | "load" = "load"): Promise<void> {
    this.touchActivity();
    if (this.connected && this.client?.isAlive) return;
    if (this.connectPromise) return await this.connectPromise;
    this.connectPromise = this.connectInternal(mode).finally(() => {
      this.connectPromise = null;
    });
    return await this.connectPromise;
  }

  private waitForThreadClosed(timeoutMs = 10_000): Promise<void> {
    return new Promise<void>((resolveWait) => {
      const timer = setTimeout(() => {
        this.threadClosedWaiters = this.threadClosedWaiters.filter((fn) => fn !== done);
        resolveWait();
      }, timeoutMs);
      const done = () => {
        clearTimeout(timer);
        resolveWait();
      };
      this.threadClosedWaiters.push(done);
    });
  }

  private async connectInternal(mode: "new" | "load"): Promise<void> {
    const settings = await readNativeCodexSettings();
    if (this.settings && this.settings.permissionPolicy !== settings.permissionPolicy) {
      this.sessionApprovals.clear();
    }
    this.settings = settings;
    const { sharedEnv, piCatalog } = await prepareAndSyncCodexEnv(settings, { cwd: this.cwd });
    const binaryPath = resolveNativeCodexBinaryPath(settings);
    if (!binaryPath || (!existsSync(binaryPath) && !(await readInstalledCodexCliVersion(binaryPath)))) {
      throw new NativeCodexError("尚未安装内置 Codex CLI（@openai/codex），请先在设置中一键安装", 400, "CODEX_CLI_NOT_INSTALLED");
    }

    const client = new CodexAppServerClient(binaryPath, buildNativeCodexChildEnv(settings, piCatalog?.envVars), this.cwd);
    client.onNotification((method, params) => this.handleNotification(method, params));
    client.setServerRequestHandler((method, params, rpcId) => this.handleServerRequest(method, params, rpcId));
    client.onClose((reason) => {
      if (this.client === client) {
        this.connected = false;
        this.client = null;
        if (this.isStreaming) {
          this.isStreaming = false;
          this.streamingMessage = null;
          this.activeTaskTiming = null;
          this.emit({ type: "error", message: reason });
          this.emit({ type: "agent_end", messages: this.messages });
        }
      }
    });

    try {
      await client.initialize();

      // Register workspace-local .pi/skills / .agents/skills as extra skill roots without polluting Git repos.
      if (this.cwd && existsSync(this.cwd)) {
        const extraRoots = await resolveWorkspaceExtraSkillRoots(this.cwd, sharedEnv?.skillRoots ?? []);
        if (extraRoots.length > 0) {
          await client.request("skills/extraRoots/set", { extraRoots }, 8_000).catch(() => {});
        }
      }

      const { approvalPolicy, sandbox } = mapPermissionPolicyToCodex(settings.permissionPolicy);
      const effectiveEffort = this.currentThinkingLevel || settings.defaultReasoningEffort || undefined;
      const threadConfig: Record<string, unknown> = {
        "tools.update_plan.enabled": true,
        mcp_optional_startup_grace_ms: 10_000,
        "features.concurrent_reasoning_summaries": true,
        ...(effectiveEffort ? { model_reasoning_effort: effectiveEffort } : {}),
      };

      if (mode === "load") {
        const inferredProvider = this.currentModelProvider
          ?? parsePiSharedCodexModelId(this.currentModelId)?.codexProviderId
          ?? (settings.baseUrl ? "awp_custom" : undefined);
        const buildResumeParams = (providerOverride?: string) => ({
          threadId: this.rawThreadId,
          cwd: this.cwd && existsSync(this.cwd) ? this.cwd : undefined,
          approvalPolicy,
          sandbox,
          config: threadConfig,
          ...(this.messages.length > 0 ? { excludeTurns: true } : {}),
          ...(providerOverride ? { modelProvider: providerOverride } : {}),
        });
        const callResume = async (providerOverride?: string) => await client.request("thread/resume", buildResumeParams(providerOverride), 20_000) as {
          thread?: Record<string, unknown>;
          model?: string | null;
          modelProvider?: string | null;
          reasoningEffort?: string | null;
          collaborationMode?: { mode?: unknown } | null;
          serviceTier?: string | null;
          cwd?: string;
        };

        let resumed: {
          thread?: Record<string, unknown>;
          model?: string | null;
          modelProvider?: string | null;
          reasoningEffort?: string | null;
          collaborationMode?: { mode?: unknown } | null;
          serviceTier?: string | null;
          cwd?: string;
        };
        try {
          resumed = await callResume(inferredProvider);
        } catch (resumeErr) {
          const msg = resumeErr instanceof Error ? resumeErr.message : String(resumeErr);
          const providerMismatch = /Cannot change this thread's model provider from `([^`]+)` to `([^`]+)`/i.exec(msg);
          // Ported from T3 Code (CodexAdapter.ts:8939-8967): auto-unarchive, await closing thread, or self-heal bound modelProvider.
          if (providerMismatch?.[1]) {
            resumed = await callResume(providerMismatch[1]);
          } else if (/\bsession \S+ is archived\b|\bcodex unarchive\b/i.test(msg)) {
            await client.request("thread/unarchive", { threadId: this.rawThreadId }, 10_000);
            resumed = await callResume(inferredProvider);
          } else if (/\bthread \S+ is closing\b/i.test(msg)) {
            await this.waitForThreadClosed(10_000);
            resumed = await callResume(inferredProvider);
          } else if (/already has an active writer/i.test(msg)) {
            throw new NativeCodexError(classifyNativeCodexError(msg), 409, "CODEX_ACTIVE_WRITER");
          } else {
            throw resumeErr;
          }
        }

        this.client = client;
        if (resumed.cwd) this.cwd = resumed.cwd;
        const resolvedProvider = (typeof resumed.modelProvider === "string" && resumed.modelProvider.trim())
          ? resumed.modelProvider.trim()
          : (typeof resumed.thread?.modelProvider === "string" && resumed.thread.modelProvider.trim()
              ? resumed.thread.modelProvider.trim()
              : (inferredProvider ?? null));
        if (resolvedProvider) this.currentModelProvider = resolvedProvider;
        const publicResumedModel = formatCodexThreadPublicModelId(this.currentModelProvider, resumed.model, piCatalog?.providers ?? []);
        if (publicResumedModel && !this.currentModelId) this.currentModelId = publicResumedModel;
        if (resumed.reasoningEffort && !this.currentThinkingLevel) this.currentThinkingLevel = resumed.reasoningEffort;
        const resumedMode = normalizeCodexModeId(resumed.collaborationMode?.mode);
        if (resumedMode && !this.modeExplicitlySet) this.currentModeId = resumedMode;
        const resumedTier = normalizeCodexServiceTier(resumed.serviceTier);
        if (resumedTier && !this.serviceTierExplicitlySet) this.currentServiceTier = resumedTier;
        if (resumed.thread) {
          if (typeof resumed.thread.name === "string" && resumed.thread.name.trim()) {
            this.title = resumed.thread.name.trim();
          }
          const turns = Array.isArray(resumed.thread.turns) ? (resumed.thread.turns as Array<Record<string, unknown>>) : [];
          if (turns.length > 0) {
            this.turnIds = turns
              .map((t) => (t && typeof t.id === "string" && t.id ? t.id : ""))
              .filter(Boolean);
            this.messages = projectCodexTurnsToMessages(turns, this.currentModelId);
            this.hasHydratedMessages = true;
          }
        }
      } else {
        this.client = client;
      }
      this.connected = true;
      this.touchActivity();
      ensureCodexIdleSweeperStarted();
      void sweepIdleNativeCodexRuntimes(this.id);
    } catch (connectErr) {
      this.connected = false;
      if (this.client === client) this.client = null;
      client.close();
      throw connectErr;
    }
  }

  attachStartedThread(client: CodexAppServerClient, startResp: Record<string, unknown>, settings: NativeCodexSettings): void {
    this.settings = settings;
    this.client = client;
    this.connected = true;
    this.hasHydratedMessages = true;
    this.touchActivity();
    if (typeof startResp.cwd === "string" && startResp.cwd) this.cwd = startResp.cwd;
    if (typeof startResp.modelProvider === "string" && startResp.modelProvider.trim()) {
      this.currentModelProvider = startResp.modelProvider.trim();
    }
    if (typeof startResp.model === "string" && startResp.model) {
      const piProviders = discoveryState().cachedPiSharedCatalog?.catalog.providers ?? [];
      this.currentModelId = formatCodexThreadPublicModelId(this.currentModelProvider, startResp.model, piProviders) ?? startResp.model;
    }
    if (typeof startResp.reasoningEffort === "string" && startResp.reasoningEffort) {
      this.currentThinkingLevel = startResp.reasoningEffort;
    }
    const startMode = normalizeCodexModeId((startResp.collaborationMode as { mode?: unknown } | null)?.mode);
    if (startMode) this.currentModeId = startMode;
    const startTier = normalizeCodexServiceTier(startResp.serviceTier);
    if (startTier) this.currentServiceTier = startTier;
    client.onNotification((method, params) => this.handleNotification(method, params));
    client.setServerRequestHandler((method, params, rpcId) => this.handleServerRequest(method, params, rpcId));
    client.onClose((reason) => {
      if (this.client === client) {
        this.connected = false;
        this.client = null;
        if (this.isStreaming) {
          this.isStreaming = false;
          this.streamingMessage = null;
          this.activeTaskTiming = null;
          this.emit({ type: "error", message: reason });
          this.emit({ type: "agent_end", messages: this.messages });
        }
      }
    });
    ensureCodexIdleSweeperStarted();
    void sweepIdleNativeCodexRuntimes(this.id);
  }

  private buildStreamingAssistantSnapshot(): Record<string, unknown> {
    return {
      role: "assistant",
      content: [...this.activeAssistantBlocks],
      model: this.currentModelId ?? undefined,
      provider: NATIVE_CODEX_PROVIDER_ID,
      timestamp: this.activeTurnStartedAt ?? Date.now(),
      ...(this.activeTurnUsage ? { usage: this.activeTurnUsage } : {}),
    };
  }

  private markFirstToken(): void {
    const now = Date.now();
    if (this.activeTurnFirstTokenAt === null) {
      this.activeTurnFirstTokenAt = now;
    }
    if (this.activeTurnDecodeStartAt === null) {
      this.activeTurnDecodeStartAt = now;
    }
  }

  private pauseDecodeClock(): void {
    if (this.activeTurnDecodeStartAt !== null) {
      this.activeTurnDecodeAccumMs += Math.max(0, Date.now() - this.activeTurnDecodeStartAt);
      this.activeTurnDecodeStartAt = null;
    }
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    const threadId = typeof params.threadId === "string" ? params.threadId : null;
    if (threadId && threadId !== this.rawThreadId) return;

    switch (method) {
      case "turn/started": {
        const turn = (params.turn && typeof params.turn === "object" ? params.turn : {}) as Record<string, unknown>;
        this.activeTurnId = typeof turn.id === "string" ? turn.id : this.activeTurnId;
        if (this.activeTurnId && !this.turnIds.includes(this.activeTurnId)) {
          this.turnIds.push(this.activeTurnId);
        }
        this.isStreaming = true;
        this.activeTurnStartedAt = Date.now();
        this.activeTurnFirstTokenAt = null;
        this.activeTurnDecodeStartAt = null;
        this.activeTurnDecodeAccumMs = 0;
        this.activeTurnUsage = null;
        this.activeAssistantBlocks = [];
        this.activeItemMap.clear();
        this.activeTaskTiming = createTaskTiming(this.activeTurnStartedAt, {
          taskId: this.activeTurnId || `codex-turn-${this.activeTurnStartedAt}`,
        });
        this.streamingMessage = this.buildStreamingAssistantSnapshot();
        this.emit({ type: "agent_start" });
        this.emit({ type: "turn_start" });
        this.emit({ type: "message_start", message: this.streamingMessage });
        return;
      }

      case "item/started": {
        const item = (params.item && typeof params.item === "object" ? params.item : {}) as Record<string, unknown>;
        const itemType = String(item.type || "");
        const itemId = typeof item.id === "string" ? item.id : randomUUID();
        if (itemType === "userMessage") {
          // Ported from T3 Code (CodexSteerReceipts.ts): confirm pending steer receipt on userMessage echo.
          const cid = typeof item.clientId === "string" ? item.clientId : "";
          if (cid && this.pendingSteers.has(cid)) {
            const st = this.pendingSteers.get(cid)!;
            if (!st.emitted) {
              st.emitted = true;
              this.messages.push(st.userMsg);
              this.emit({ type: "message_start", message: st.userMsg });
              this.emit({ type: "message_end", message: st.userMsg });
            }
            this.pendingSteers.delete(cid);
          }
          return;
        }
        if (itemType === "contextCompaction") {
          this.emit({ type: "auto_compaction_start", reason: "threshold" } as AgentEventLike);
          return;
        }
        if (itemType === "reasoning") {
          const blockIndex = this.activeAssistantBlocks.length;
          this.activeAssistantBlocks.push({ type: "thinking", thinking: "" });
          this.activeItemMap.set(itemId, { type: "thinking", blockIndex, text: "", sections: new Map() });
          this.streamingMessage = this.buildStreamingAssistantSnapshot();
          return;
        }
        if (itemType === "plan") {
          // Proposed plan is visible text, not collapsed thinking
          const blockIndex = this.activeAssistantBlocks.length;
          this.activeAssistantBlocks.push({ type: "text", text: "" });
          this.activeItemMap.set(itemId, { type: "text", blockIndex, text: "" });
          this.streamingMessage = this.buildStreamingAssistantSnapshot();
          return;
        }
        if (itemType === "agentMessage") {
          const blockIndex = this.activeAssistantBlocks.length;
          this.activeAssistantBlocks.push({ type: "text", text: "" });
          this.activeItemMap.set(itemId, { type: "text", blockIndex, text: "" });
          this.streamingMessage = this.buildStreamingAssistantSnapshot();
          return;
        }
        if (itemType === "collabAgentToolCall") {
          this.pauseDecodeClock();
          const collabTool = typeof item.tool === "string" && item.tool ? item.tool : "collab";
          const toolName = `subagent:${collabTool}`;
          const receiverThreadIds = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
          const args = {
            tool: collabTool,
            ...(typeof item.prompt === "string" && item.prompt ? { prompt: item.prompt } : {}),
            ...(typeof item.model === "string" && item.model ? { model: item.model } : {}),
            ...(typeof item.reasoningEffort === "string" && item.reasoningEffort ? { reasoningEffort: item.reasoningEffort } : {}),
            ...(receiverThreadIds.length > 0 ? { receiverThreadIds } : {}),
          };
          const blockIndex = this.activeAssistantBlocks.length;
          this.activeAssistantBlocks.push({ type: "toolCall", id: itemId, name: toolName, arguments: args });
          this.activeItemMap.set(itemId, { type: "tool", blockIndex, text: "", name: toolName, args });
          this.streamingMessage = this.buildStreamingAssistantSnapshot();
          this.emit({ type: "tool_execution_start", toolCallId: itemId, toolName, args });
          return;
        }
        if (itemType === "subAgentActivity") {
          this.pauseDecodeClock();
          const agentPath = typeof item.agentPath === "string" && item.agentPath ? item.agentPath : "subagent";
          const kind = typeof item.kind === "string" && item.kind ? item.kind : "activity";
          const toolName = `subagent:${agentPath}`;
          const args = {
            agentPath,
            kind,
            ...(typeof item.agentThreadId === "string" ? { agentThreadId: item.agentThreadId } : {}),
            ...(typeof item.model === "string" && item.model ? { model: item.model } : {}),
            ...(typeof item.reasoningEffort === "string" && item.reasoningEffort ? { reasoningEffort: item.reasoningEffort } : {}),
          };
          const blockIndex = this.activeAssistantBlocks.length;
          this.activeAssistantBlocks.push({ type: "toolCall", id: itemId, name: toolName, arguments: args });
          this.activeItemMap.set(itemId, { type: "tool", blockIndex, text: "", name: toolName, args });
          this.streamingMessage = this.buildStreamingAssistantSnapshot();
          this.emit({ type: "tool_execution_start", toolCallId: itemId, toolName, args });
          return;
        }
        if (itemType === "enteredReviewMode" || itemType === "exitedReviewMode") {
          this.pauseDecodeClock();
          const review = typeof item.review === "string" ? item.review : "";
          const phase = itemType === "enteredReviewMode" ? "start" : "complete";
          const args = { phase, target: review };
          const blockIndex = this.activeAssistantBlocks.length;
          this.activeAssistantBlocks.push({ type: "toolCall", id: itemId, name: "code_review", arguments: args });
          this.activeItemMap.set(itemId, { type: "tool", blockIndex, text: "", name: "code_review", args });
          this.streamingMessage = this.buildStreamingAssistantSnapshot();
          this.emit({ type: "tool_execution_start", toolCallId: itemId, toolName: "code_review", args });
          return;
        }
        if (itemType === "commandExecution" || itemType === "fileChange" || itemType === "mcpToolCall" || itemType === "dynamicToolCall" || itemType === "webSearch") {
          this.pauseDecodeClock();
          const toolName = itemType === "commandExecution"
            ? "bash"
            : itemType === "fileChange"
              ? "edit"
              : itemType === "mcpToolCall"
                ? `mcp:${String(item.server || "server")}:${String(item.tool || "tool")}`
                : itemType === "webSearch"
                  ? "web_search"
                  : String(item.tool || "tool");
          const args = itemType === "commandExecution"
            ? { command: String(item.command || ""), ...(item.cwd ? { cwd: String(item.cwd) } : {}) }
            : itemType === "fileChange"
              ? { summary: summarizeFileChanges(item.changes) }
              : itemType === "webSearch"
                ? { query: String(item.query || "") }
                : (item.arguments ?? {});
          const blockIndex = this.activeAssistantBlocks.length;
          this.activeAssistantBlocks.push({ type: "toolCall", id: itemId, name: toolName, arguments: args });
          this.activeItemMap.set(itemId, { type: "tool", blockIndex, text: "", name: toolName, args });
          this.streamingMessage = this.buildStreamingAssistantSnapshot();
          this.emit({
            type: "tool_execution_start",
            toolCallId: itemId,
            toolName,
            args,
          });
        }
        return;
      }

      case "item/agentMessage/delta": {
        const itemId = String(params.itemId || "");
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (!delta) return;
        this.markFirstToken();
        let entry = this.activeItemMap.get(itemId);
        if (!entry) {
          const blockIndex = this.activeAssistantBlocks.length;
          this.activeAssistantBlocks.push({ type: "text", text: "" });
          entry = { type: "text", blockIndex, text: "" };
          this.activeItemMap.set(itemId, entry);
        }
        entry.text += delta;
        this.activeAssistantBlocks[entry.blockIndex] = { type: "text", text: entry.text };
        this.streamingMessage = this.buildStreamingAssistantSnapshot();
        this.emit({
          type: "message_update",
          message: this.streamingMessage,
          assistantMessageEvent: { type: "text_delta", contentIndex: entry.blockIndex, delta },
        });
        return;
      }

      case "item/plan/delta": {
        const itemId = String(params.itemId || "");
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (!delta) return;
        this.markFirstToken();
        let entry = this.activeItemMap.get(itemId);
        if (!entry) {
          const blockIndex = this.activeAssistantBlocks.length;
          this.activeAssistantBlocks.push({ type: "text", text: "" });
          entry = { type: "text", blockIndex, text: "" };
          this.activeItemMap.set(itemId, entry);
        }
        entry.text += delta;
        this.activeAssistantBlocks[entry.blockIndex] = { type: "text", text: entry.text };
        this.streamingMessage = this.buildStreamingAssistantSnapshot();
        this.emit({
          type: "message_update",
          message: this.streamingMessage,
          assistantMessageEvent: { type: "text_delta", contentIndex: entry.blockIndex, delta },
        });
        return;
      }

      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta": {
        const itemId = String(params.itemId || "");
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (!delta) return;
        this.markFirstToken();
        let entry = this.activeItemMap.get(itemId);
        if (!entry) {
          const blockIndex = this.activeAssistantBlocks.length;
          this.activeAssistantBlocks.push({ type: "thinking", thinking: "" });
          entry = { type: "thinking", blockIndex, text: "", sections: new Map() };
          this.activeItemMap.set(itemId, entry);
        }
        // Ported from T3 Code (CodexAdapter.ts:4890): keep reasoning summary/content sections separated by blank lines.
        const secKey = method === "item/reasoning/summaryTextDelta"
          ? `s:${String(params.summaryIndex ?? 0)}`
          : `c:${String(params.contentIndex ?? 0)}`;
        if (!entry.sections) entry.sections = new Map();
        entry.sections.set(secKey, (entry.sections.get(secKey) || "") + delta);
        entry.text = Array.from(entry.sections.values()).filter(Boolean).join("\n\n");
        this.activeAssistantBlocks[entry.blockIndex] = { type: "thinking", thinking: entry.text };
        this.streamingMessage = this.buildStreamingAssistantSnapshot();
        this.emit({
          type: "message_update",
          message: this.streamingMessage,
          assistantMessageEvent: { type: "thinking_delta", contentIndex: entry.blockIndex, delta },
        });
        return;
      }

      case "item/commandExecution/outputDelta":
      case "item/fileChange/outputDelta": {
        const itemId = String(params.itemId || "");
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (!delta) return;
        const entry = this.activeItemMap.get(itemId);
        if (!entry) return;
        entry.text = (entry.text + delta).slice(-64 * 1024);
        this.emit({
          type: "tool_execution_update",
          toolCallId: itemId,
          toolName: entry.name || "bash",
          args: entry.args ?? {},
          partialResult: { content: [{ type: "text", text: entry.text }] },
        });
        return;
      }

      case "item/completed": {
        const item = (params.item && typeof params.item === "object" ? params.item : {}) as Record<string, unknown>;
        const itemType = String(item.type || "");
        const itemId = typeof item.id === "string" ? item.id : "";
        const entry = this.activeItemMap.get(itemId);

        if (itemType === "contextCompaction") {
          this.emit({ type: "auto_compaction_end", result: { summary: "上下文已完成压缩" }, aborted: false } as AgentEventLike);
          return;
        }
        if ((itemType === "agentMessage" || itemType === "plan") && typeof item.text === "string" && entry) {
          this.pauseDecodeClock();
          entry.text = item.text;
          this.activeAssistantBlocks[entry.blockIndex] = { type: "text", text: item.text };
          this.streamingMessage = this.buildStreamingAssistantSnapshot();
          return;
        }
        if (itemType === "reasoning" && entry) {
          this.pauseDecodeClock();
          const parts: string[] = [];
          if (Array.isArray(item.summary)) parts.push(...item.summary.filter((s): s is string => typeof s === "string" && s.trim().length > 0));
          if (Array.isArray(item.content)) parts.push(...item.content.filter((s): s is string => typeof s === "string" && s.trim().length > 0));
          const full = parts.join("\n\n").trim();
          if (full) {
            entry.text = full;
            this.activeAssistantBlocks[entry.blockIndex] = { type: "thinking", thinking: full };
          }
          this.streamingMessage = this.buildStreamingAssistantSnapshot();
          return;
        }
        if (
          itemType === "commandExecution"
          || itemType === "fileChange"
          || itemType === "mcpToolCall"
          || itemType === "dynamicToolCall"
          || itemType === "webSearch"
          || itemType === "collabAgentToolCall"
          || itemType === "subAgentActivity"
          || itemType === "enteredReviewMode"
          || itemType === "exitedReviewMode"
        ) {
          const toolName = entry?.name || (
            itemType === "commandExecution"
              ? "bash"
              : itemType === "fileChange"
                ? "edit"
                : itemType === "collabAgentToolCall"
                  ? `subagent:${String(item.tool || "collab")}`
                  : itemType === "subAgentActivity"
                    ? `subagent:${String(item.agentPath || "subagent")}`
                    : (itemType === "enteredReviewMode" || itemType === "exitedReviewMode")
                      ? "code_review"
                      : "tool"
          );
          let resultText = entry?.text || "";
          let isError = false;
          if (itemType === "commandExecution") {
            if (typeof item.aggregatedOutput === "string") resultText = item.aggregatedOutput;
            const exitCode = typeof item.exitCode === "number" ? item.exitCode : null;
            isError = (exitCode !== null && exitCode !== 0) || item.status === "failed" || item.status === "declined";
            if (!resultText) resultText = isError ? `退出码: ${exitCode}` : "(命令执行完成)";
          } else if (itemType === "fileChange") {
            resultText = summarizeFileChanges(item.changes);
            isError = item.status === "failed" || item.status === "declined";
          } else if (itemType === "mcpToolCall" || itemType === "dynamicToolCall") {
            isError = Boolean(item.error) || item.status === "failed" || item.success === false;
            resultText = item.error
              ? JSON.stringify(item.error)
              : item.result
                ? (typeof item.result === "string" ? item.result : JSON.stringify(item.result))
                : "(工具执行完成)";
          } else if (itemType === "collabAgentToolCall") {
            const status = typeof item.status === "string" ? item.status : "completed";
            const receiverThreadIds = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
            const statesSummary = summarizeCollabAgentStates(item.agentsStates);
            isError = status === "failed";
            resultText = statesSummary
              ? `[${status}]\n${statesSummary}`
              : `[${status}] ${receiverThreadIds.length > 0 ? `子代理: ${receiverThreadIds.join(", ")}` : "子代理协作完成"}`;
          } else if (itemType === "subAgentActivity") {
            const agentPath = typeof item.agentPath === "string" && item.agentPath ? item.agentPath : "subagent";
            const kind = typeof item.kind === "string" && item.kind ? item.kind : "activity";
            resultText = `子代理状态：${kind}（${agentPath}）`;
          } else if (itemType === "enteredReviewMode" || itemType === "exitedReviewMode") {
            const review = typeof item.review === "string" ? item.review : "";
            resultText = itemType === "enteredReviewMode"
              ? `开始代码审查：${review || "uncommittedChanges"}`
              : `代码审查完成：${review || "done"}`;
          }
          this.emit({
            type: "tool_execution_end",
            toolCallId: itemId,
            toolName,
            result: { content: [{ type: "text", text: resultText }] },
            isError,
          });
          // Align live message history with projectCodexTurnsToMessages: flush assistant tool step + toolResult.
          if (this.activeAssistantBlocks.length > 0) {
            const stepAssistant = {
              role: "assistant",
              content: [...this.activeAssistantBlocks],
              model: this.currentModelId ?? undefined,
              provider: NATIVE_CODEX_PROVIDER_ID,
              timestamp: this.activeTurnStartedAt ?? Date.now(),
              stopReason: "toolUse",
            } as unknown as AgentMessage;
            this.messages.push(stepAssistant);
            this.activeAssistantBlocks = [];
            this.activeItemMap.clear();
          }
          const toolResultMsg = {
            role: "toolResult",
            toolCallId: itemId,
            toolName,
            content: [{ type: "text", text: resultText }],
            isError,
            timestamp: Date.now(),
          } as unknown as AgentMessage;
          this.messages.push(toolResultMsg);
          this.streamingMessage = this.buildStreamingAssistantSnapshot();
        }
        return;
      }

      case "thread/tokenUsage/updated": {
        // Ported from T3 Code (CodexTurnTokenUsage.ts + CodexAdapter.ts:345-358):
        // 1. Context window occupancy uses `last.totalTokens` (NOT cumulative `total`!).
        // 2. Per-turn usage accumulates deltas from `total - baseline`, falling back to `last` on reset.
        const usageObj = params.tokenUsage as { total?: Record<string, unknown>; last?: Record<string, unknown>; modelContextWindow?: unknown } | undefined;
        const rawLast = usageObj?.last && typeof usageObj.last === "object" ? usageObj.last : undefined;
        const rawTotal = usageObj?.total && typeof usageObj.total === "object" ? usageObj.total : undefined;
        const lastUsage = buildUsageFromBreakdown(rawLast);

        if (rawTotal) {
          const totalSum = Number(rawTotal.totalTokens) || ((Number(rawTotal.inputTokens) || 0) + (Number(rawTotal.outputTokens) || 0));
          if (totalSum > 0) this.latestTotalTokens = Math.max(this.latestTotalTokens, totalSum);
          if (this.tokenTotalBaseline) {
            const deltaRaw = diffRawTokenCounters(rawTotal, this.tokenTotalBaseline);
            const deltaUsage = deltaRaw ? buildUsageFromBreakdown(deltaRaw) : undefined;
            if (deltaUsage) {
              this.activeTurnUsage = addAgentUsages(this.activeTurnUsage, deltaUsage);
            } else if (lastUsage) {
              this.activeTurnUsage = addAgentUsages(this.activeTurnUsage, lastUsage);
            }
          } else if (lastUsage) {
            this.activeTurnUsage = addAgentUsages(this.activeTurnUsage, lastUsage);
          }
          this.tokenTotalBaseline = { ...rawTotal };
        } else if (lastUsage) {
          this.activeTurnUsage = addAgentUsages(this.activeTurnUsage, lastUsage);
        }

        if (typeof usageObj?.modelContextWindow === "number" && usageObj.modelContextWindow > 0) {
          this.latestContextWindow = usageObj.modelContextWindow;
        }
        if (rawLast) {
          const lastTotal = Number(rawLast.totalTokens);
          const fallbackLast = (Number(rawLast.inputTokens) || 0) + (Number(rawLast.outputTokens) || 0);
          const ctxTokens = Number.isFinite(lastTotal) && lastTotal > 0 ? lastTotal : fallbackLast;
          if (ctxTokens > 0) this.latestContextTokens = ctxTokens;
        }
        this.emit({
          type: "session_usage",
          sessionId: this.id,
          usage: {
            tokens: this.latestContextTokens,
            contextWindow: this.latestContextWindow,
            totalTokens: this.latestTotalTokens,
          },
        } as AgentEventLike);
        return;
      }

      case "serverRequest/resolved": {
        const resolvedId = params.requestId;
        for (const [uiId, entry] of this.pendingApprovals.entries()) {
          if (String(entry.rpcRequestId) === String(resolvedId)) {
            clearTimeout(entry.timer);
            this.pendingApprovals.delete(uiId);
            this.emit({ type: "extension_ui_closed", id: uiId } as AgentEventLike);
            break;
          }
        }
        return;
      }

      case "model/rerouted": {
        const piProviders = discoveryState().cachedPiSharedCatalog?.catalog.providers ?? [];
        const rawTo = typeof params.toModel === "string" && params.toModel.trim() ? params.toModel.trim() : null;
        const toModel = formatCodexThreadPublicModelId(this.currentModelProvider, rawTo, piProviders);
        if (toModel && toModel !== this.currentModelId) {
          this.currentModelId = toModel;
          this.emit(this.getSessionSettingsEvent());
        }
        return;
      }

      case "thread/settings/updated": {
        const ts = (params.threadSettings && typeof params.threadSettings === "object"
          ? params.threadSettings
          : params) as Record<string, unknown>;
        const prov = typeof ts.modelProvider === "string" && ts.modelProvider.trim() ? ts.modelProvider.trim() : null;
        if (prov) this.currentModelProvider = prov;
        const piProviders = discoveryState().cachedPiSharedCatalog?.catalog.providers ?? [];
        const rawM = typeof ts.model === "string" && ts.model.trim()
          ? ts.model.trim()
          : (typeof params.model === "string" && params.model.trim() ? params.model.trim() : null);
        const m = formatCodexThreadPublicModelId(this.currentModelProvider, rawM, piProviders);
        const rawEffort = ts.effort ?? ts.reasoningEffort ?? params.reasoningEffort ?? params.effort;
        const e = typeof rawEffort === "string" && rawEffort.trim() ? rawEffort.trim() : null;
        const rawMode = (ts.collaborationMode as { mode?: unknown } | null)?.mode
          ?? (params.collaborationMode as { mode?: unknown } | null)?.mode;
        const nextMode = normalizeCodexModeId(rawMode);
        const hasTierField = "serviceTier" in ts || "serviceTier" in params;
        const rawTier = "serviceTier" in ts ? ts.serviceTier : params.serviceTier;
        const nextTier = hasTierField ? normalizeCodexServiceTier(rawTier) : null;
        let changed = false;
        if (m && m !== this.currentModelId) { this.currentModelId = m; changed = true; }
        if (e && e !== this.currentThinkingLevel) { this.currentThinkingLevel = e; changed = true; }
        if (nextMode && nextMode !== this.currentModeId) { this.currentModeId = nextMode; changed = true; }
        if (nextTier && nextTier !== this.currentServiceTier) { this.currentServiceTier = nextTier; changed = true; }
        if (changed) this.emit(this.getSessionSettingsEvent());
        return;
      }

      case "thread/closed": {
        const waiters = this.threadClosedWaiters.splice(0, this.threadClosedWaiters.length);
        for (const fn of waiters) fn();
        return;
      }

      case "turn/plan/updated": {
        const planItems = Array.isArray(params.plan) ? params.plan : [];
        if (planItems.length > 0) {
          this.emit({
            type: "plan_update",
            sessionId: this.id,
            explanation: typeof params.explanation === "string" ? params.explanation : undefined,
            plan: planItems,
          } as AgentEventLike);
        }
        return;
      }

      case "thread/name/updated": {
        const nextName = typeof params.threadName === "string" ? params.threadName.trim() : "";
        if (nextName) {
          this.title = nextName;
          invalidateNativeCodexSessionListCache();
          this.emit({ type: "session_name_updated", sessionId: this.id, name: nextName } as AgentEventLike);
        }
        return;
      }

      case "error": {
        // Ported from T3 Code (CodexAdapter.ts:6307): suppress fatal error emit during internal willRetry reconnects.
        if (params.willRetry === true) return;
        const msg = classifyNativeCodexError(params.error, "Codex 执行出错");
        this.latestTurnError = msg;
        this.emit({ type: "error", message: msg });
        return;
      }

      case "turn/completed": {
        this.pauseDecodeClock();
        const turn = (params.turn && typeof params.turn === "object" ? params.turn : {}) as Record<string, unknown>;
        const now = Date.now();
        const durationMs = typeof turn.durationMs === "number" && turn.durationMs > 0
          ? turn.durationMs
          : this.activeTurnStartedAt
            ? Math.max(1, now - this.activeTurnStartedAt)
            : undefined;
        const decodeDurationMs = this.activeTurnDecodeAccumMs > 0 ? this.activeTurnDecodeAccumMs : undefined;
        const completedTurnId = typeof turn.id === "string" && turn.id
          ? turn.id
          : (this.activeTurnId || `codex-turn-${now}`);
        const stopReason = turn.status === "interrupted" ? "aborted" : turn.status === "failed" ? "error" : "stop";
        const turnErrorMsg = stopReason === "error"
          ? classifyNativeCodexError(turn.error ?? this.latestTurnError, "Codex 执行失败")
          : null;
        if (turnErrorMsg && turnErrorMsg !== this.latestTurnError) {
          this.emit({ type: "error", message: turnErrorMsg });
        }
        this.latestTurnError = null;
        this.pendingSteers.clear();

        const finalBlocks = this.activeAssistantBlocks.length > 0
          ? [...this.activeAssistantBlocks]
          : (turnErrorMsg ? [{ type: "text", text: `⚠️ ${turnErrorMsg}` }] : [{ type: "text", text: "" }]);
        const finalMessage = {
          role: "assistant",
          content: finalBlocks,
          model: this.currentModelId ?? undefined,
          provider: NATIVE_CODEX_PROVIDER_ID,
          timestamp: this.activeTurnStartedAt ?? now,
          stopReason,
          ...(turnErrorMsg ? { errorMessage: turnErrorMsg } : {}),
          ...(this.activeTurnUsage ? { usage: this.activeTurnUsage } : {}),
          ...(durationMs ? { durationMs } : {}),
          ...(decodeDurationMs ? { decodeDurationMs } : {}),
          ...(this.activeTurnFirstTokenAt ? { firstTokenAt: this.activeTurnFirstTokenAt } : {}),
        } as unknown as AgentMessage;

        this.messages.push(finalMessage);
        this.hasHydratedMessages = true;
        this.streamingMessage = null;
        this.activeTurnId = null;
        this.activeTaskTiming = null;
        this.activeAssistantBlocks = [];
        this.activeItemMap.clear();
        snapshotCacheMap().delete(this.id);
        invalidateNativeCodexSessionListCache();

        if (stopReason !== "aborted") {
          if (this.batchStartedAt === null) {
            this.batchStartedAt = this.activeTurnStartedAt ?? now;
          }
          this.batchTaskCount += 1;
          this.batchLastTurnId = completedTurnId;
          if (stopReason === "error") this.batchFailedCount += 1;
          this.batchLastStopReason = stopReason;
        } else {
          this.abortRequested = true;
        }

        this.emit({ type: "message_end", message: finalMessage });
        this.emit({ type: "turn_end", message: finalMessage, toolResults: [] });

        // Keep draining queued follow-up tasks BEFORE emitting agent_end or Feishu completion notices.
        const nextQueued = !this.abortRequested && stopReason !== "aborted" && this.client?.isAlive
          ? this.followUpQueue.shift() ?? null
          : null;
        if (nextQueued) {
          this.emitQueueUpdate();
          void this.dispatchTurnNow(nextQueued.text, nextQueued.images, nextQueued.requestId).catch((err) => {
            const errMsg = err instanceof Error ? err.message : String(err);
            this.isStreaming = false;
            this.batchFailedCount += 1;
            this.batchLastStopReason = errMsg.slice(0, 140);
            this.emit({ type: "error", message: errMsg });
            this.emit({ type: "agent_end", messages: this.messages });
            if (!this.abortRequested && !isLiveFeishuDeliveryBlocked() && this.followUpQueue.length === 0) {
              notifyDurableRunTerminal({
                sessionId: this.id,
                runId: this.batchLastTurnId || `codex-err-${Date.now()}`,
                source: "codex",
                sessionTitle: this.title,
                status: "failed",
                durationMs: Math.max(1, Date.now() - (this.batchStartedAt ?? now)),
                stopReason: this.batchLastStopReason,
                queuedTaskCount: Math.max(1, this.batchTaskCount),
                enforceMinDuration: true,
              });
            }
            this.resetBatchTracking();
          });
          return;
        }

        this.isStreaming = false;
        this.emit({ type: "agent_end", messages: this.messages });

        if (
          !this.abortRequested
          && stopReason !== "aborted"
          && this.batchTaskCount > 0
          && this.followUpQueue.length === 0
          && !isLiveFeishuDeliveryBlocked()
        ) {
          notifyDurableRunTerminal({
            sessionId: this.id,
            runId: this.batchLastTurnId || completedTurnId,
            source: "codex",
            sessionTitle: this.title,
            status: this.batchFailedCount > 0 ? "failed" : "completed",
            durationMs: Math.max(1, now - (this.batchStartedAt ?? this.activeTurnStartedAt ?? now)),
            stopReason: this.batchLastStopReason,
            queuedTaskCount: this.batchTaskCount,
            enforceMinDuration: true,
          });
        }
        this.resetBatchTracking();
        return;
      }
    }
  }

  private async handleServerRequest(method: string, params: Record<string, unknown>, rpcRequestId: JsonRpcId): Promise<unknown> {
    const policy = this.settings?.permissionPolicy ?? "bypass";
    if (
      (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval")
      && policy === "bypass"
    ) {
      return { decision: "accept" };
    }
    if ((method === "execCommandApproval" || method === "applyPatchApproval") && policy === "bypass") {
      return { decision: "approved" };
    }
    if (method === "item/permissions/requestApproval" && policy === "bypass") {
      return { permissions: params.permissions ?? {}, scope: "session" };
    }

    // Ported from T3 Code (CodexMcpElicitation.ts): handle mcpServer/elicitation/request properly
    if (method === "mcpServer/elicitation/request") {
      const mode = typeof params.mode === "string" ? params.mode : "";
      if (mode === "url") {
        return { action: "cancel" };
      }
      if (policy === "bypass") {
        return buildCodexMcpElicitationDecision(params, "accept");
      }
      const requestId = `codex-ui-${randomUUID()}`;
      const serverName = typeof params.serverName === "string" && params.serverName ? params.serverName : "MCP";
      const promptMsg = typeof params.message === "string" && params.message ? params.message : "请求操作确认";
      const uiRequest: ExtensionUiRequest = {
        type: "extension_ui_request",
        id: requestId,
        method: "select",
        title: `Codex MCP (${serverName})：${promptMsg}`,
        options: ["允许本次", "本会话始终允许", "拒绝"],
      };
      return await new Promise((resolvePromise) => {
        const timer = setTimeout(() => {
          this.pendingApprovals.delete(requestId);
          resolvePromise({ action: "cancel" });
        }, 10 * 60_000);
        this.pendingApprovals.set(requestId, {
          requestId,
          rpcRequestId,
          uiRequest,
          kind: "mcp_elicitation",
          rawParams: params,
          resolve: resolvePromise,
          timer,
        });
        this.emit(uiRequest as unknown as AgentEventLike);
      });
    }

    if (method === "item/permissions/requestApproval") {
      const requestId = `codex-ui-${randomUUID()}`;
      const permDesc = (() => {
        try { return JSON.stringify(params.permissions ?? {}).slice(0, 220); } catch { return "扩展权限"; }
      })();
      const uiRequest: ExtensionUiRequest = {
        type: "extension_ui_request",
        id: requestId,
        method: "select",
        title: `Codex 请求额外权限：${permDesc}`,
        options: ["允许本次", "本会话始终允许", "拒绝"],
      };
      return await new Promise((resolvePromise) => {
        const timer = setTimeout(() => {
          this.pendingApprovals.delete(requestId);
          resolvePromise({ permissions: {}, scope: "turn" });
        }, 10 * 60_000);
        this.pendingApprovals.set(requestId, {
          requestId,
          rpcRequestId,
          uiRequest,
          kind: "permissions",
          rawParams: params,
          resolve: resolvePromise,
          timer,
        });
        this.emit(uiRequest as unknown as AgentEventLike);
      });
    }

    if (method === "item/tool/requestUserInput") {
      const questions = Array.isArray(params.questions)
        ? (params.questions as Array<{ id: string; header: string; question: string; options?: Array<{ label: string; description?: string }> | null }>)
        : [];
      const answers: Record<string, { answers: string[] }> = {};
      const list = questions.length > 0 ? questions : [{ id: "answer", header: "", question: "Codex 需要你的确认", options: null }];
      for (const q of list) {
        const requestId = `codex-ui-${randomUUID()}`;
        const questionTitle = q?.header && q?.question
          ? `${q.header}：${q.question}`
          : (q?.question || q?.header || "Codex 需要你的确认");
        const uiRequest: ExtensionUiRequest = q?.options && q.options.length > 0
          ? {
              type: "extension_ui_request",
              id: requestId,
              method: "select",
              title: questionTitle,
              options: q.options.map((o) => o.label),
            }
          : {
              type: "extension_ui_request",
              id: requestId,
              method: "input",
              title: questionTitle,
              placeholder: "请输入回复",
            };
        const single = await new Promise<{ cancelled?: boolean; value?: string }>((resolvePromise) => {
          const timer = setTimeout(() => {
            this.pendingApprovals.delete(requestId);
            resolvePromise({ cancelled: true });
          }, 10 * 60_000);
          this.pendingApprovals.set(requestId, {
            requestId,
            rpcRequestId,
            uiRequest,
            kind: "user_input",
            questions: [q],
            resolve: (resp) => resolvePromise(resp as { cancelled?: boolean; value?: string }),
            timer,
          });
          this.emit(uiRequest as unknown as AgentEventLike);
        });
        if (single.cancelled) return { answers };
        answers[q.id || "answer"] = { answers: single.value ? [single.value] : [] };
      }
      return { answers };
    }

    const isLegacyCommand = method === "execCommandApproval";
    const isLegacyPatch = method === "applyPatchApproval";
    const isCommand = method === "item/commandExecution/requestApproval" || isLegacyCommand;
    const isFile = method === "item/fileChange/requestApproval" || isLegacyPatch;
    if (!isCommand && !isFile) {
      const err = new Error(`Method not found: ${method}`) as Error & { rpcCode?: number };
      err.rpcCode = -32601;
      throw err;
    }

    // Ported from T3 Code (CodexAdapter.ts:2775): app-level sessionApprovals cache
    const approvalKindKey = `${policy}:${isCommand ? "command" : "file"}`;
    if (this.sessionApprovals.has(approvalKindKey)) {
      return isLegacyCommand || isLegacyPatch
        ? { decision: "approved_for_session" }
        : { decision: "acceptForSession" };
    }

    const requestId = `codex-ui-${randomUUID()}`;
    const summary = isCommand
      ? `执行命令：${String(params.command || "(shell command)")}`
      : `修改文件：${String(params.reason || params.grantRoot || "(workspace edit)")}`;
    const uiRequest: ExtensionUiRequest = {
      type: "extension_ui_request",
      id: requestId,
      method: "select",
      title: `${isCommand ? "Codex 请求执行命令" : "Codex 请求修改文件"}：${summary}`,
      options: ["允许本次", "本会话始终允许", "拒绝"],
    };

    return await new Promise((resolvePromise) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(requestId);
        resolvePromise(isLegacyCommand || isLegacyPatch ? { decision: "abort" } : { decision: "decline" });
      }, 10 * 60_000);
      this.pendingApprovals.set(requestId, {
        requestId,
        rpcRequestId,
        uiRequest,
        kind: isLegacyCommand ? "legacy_command" : isLegacyPatch ? "legacy_patch" : (isCommand ? "command" : "file"),
        resolve: resolvePromise,
        timer,
      });
      this.emit(uiRequest as unknown as AgentEventLike);
    });
  }

  private async buildUserInputs(
    text: string,
    rawImages: unknown,
  ): Promise<Array<Record<string, unknown>>> {
    const inputs: Array<Record<string, unknown>> = [];
    if (text) {
      inputs.push({ type: "text", text: sanitizeWellFormedText(text), text_elements: [] });
    }
    if (Array.isArray(rawImages) && rawImages.length > 0) {
      if (!this.tempUploadDir) {
        this.tempUploadDir = join(tmpdir(), `awp-codex-img-${this.rawThreadId}`);
        await mkdir(this.tempUploadDir, { recursive: true });
      }
      for (const img of rawImages) {
        if (!img || typeof img !== "object") continue;
        const rec = img as { mimeType?: unknown; data?: unknown };
        const mimeType = typeof rec.mimeType === "string" ? rec.mimeType.trim() : "";
        const data = typeof rec.data === "string" ? rec.data : "";
        if (!mimeType || !data) continue;
        const ext = mimeType.includes("png") ? "png" : mimeType.includes("webp") ? "webp" : "jpg";
        const filePath = join(this.tempUploadDir, `${randomUUID()}.${ext}`);
        await writeFile(filePath, Buffer.from(data, "base64"));
        inputs.push({ type: "localImage", path: filePath });
      }
    }
    return inputs;
  }

  async send(command: Record<string, unknown>): Promise<unknown> {
    const type = typeof command.type === "string" ? command.type : "";
    switch (type) {
      case "get_state":
        return this.getState();
      case "get_messages":
        return { messages: this.getMessages() };
      case "get_commands": {
        const forceReload = command.forceReload === true;
        if (!forceReload && this.cachedCommands && Date.now() - this.cachedCommands.at < 60_000) {
          return { commands: this.cachedCommands.items };
        }
        const byName = new Map<string, { name: string; description?: string; source?: string }>();
        for (const cmd of CODEX_NATIVE_SLASH_COMMANDS) {
          byName.set(cmd.name.toLowerCase(), { ...cmd });
        }
        let loadedFromRpc = false;
        if (this.connected && this.client?.isAlive) {
          try {
            const resp = await this.client.request("skills/list", {
              cwds: [this.cwd],
              forceReload,
            }, 6_000) as { data?: Array<{ skills?: Array<Record<string, unknown>> }> } | null;
            if (Array.isArray(resp?.data)) {
              loadedFromRpc = true;
              for (const bucket of resp.data) {
                const skills = Array.isArray(bucket?.skills) ? bucket.skills : [];
                for (const sk of skills) {
                  if (!sk || typeof sk !== "object" || sk.enabled === false) continue;
                  const name = typeof sk.name === "string" ? sk.name.trim() : "";
                  if (!name || byName.has(name.toLowerCase())) continue;
                  const desc = typeof sk.shortDescription === "string" && sk.shortDescription.trim()
                    ? sk.shortDescription.trim()
                    : (typeof sk.description === "string" && sk.description.trim() ? sk.description.trim() : undefined);
                  byName.set(name.toLowerCase(), { name, ...(desc ? { description: desc } : {}), source: "skill" });
                }
              }
            }
          } catch {
            // Fall through to zero-spawn filesystem scan
          }
        }
        if (!loadedFromRpc) {
          const settings = this.settings ?? await readNativeCodexSettings().catch(() => null);
          for (const sk of scanColdCodexSkills(settings?.homeDir, this.cwd)) {
            if (!byName.has(sk.name.toLowerCase())) {
              byName.set(sk.name.toLowerCase(), sk);
            }
          }
        }
        const items = [...byName.values()];
        this.cachedCommands = { at: Date.now(), items };
        return { commands: items };
      }
      case "get_session_stats":
        return {
          sessionId: this.id,
          tokens: { total: this.latestContextTokens },
          contextWindow: this.latestContextWindow,
        };
      case "set_model": {
        const modelId = typeof command.modelId === "string" ? command.modelId.trim() : "";
        if (modelId) {
          const parsedPi = parsePiSharedCodexModelId(modelId);
          const targetProvider = parsedPi
            ? parsedPi.codexProviderId
            : (this.settings?.baseUrl ? "awp_custom" : "openai");
          if (
            this.currentModelProvider
            && this.currentModelProvider !== targetProvider
            && (this.connected || this.messages.length > 0)
          ) {
            const curLabel = this.currentModelProvider.replace(/^awp_pi_/, "Pi:");
            const nextLabel = targetProvider.replace(/^awp_pi_/, "Pi:");
            throw new NativeCodexError(
              `当前 Codex 会话已绑定提供方 ${curLabel}，Codex 协议不支持在已有会话中跨提供方切换至 ${nextLabel}；可切换同提供方下的其他模型，或新建会话使用目标模型。`,
              409,
            );
          }
          if (!this.currentModelProvider) this.currentModelProvider = targetProvider;
          this.currentModelId = modelId;
          this.emit(this.getSessionSettingsEvent());
        }
        return { model: this.currentModelId ? { provider: NATIVE_CODEX_PROVIDER_ID, id: this.currentModelId } : null };
      }
      case "set_thinking_level": {
        const level = typeof command.level === "string" ? command.level.trim() : "";
        if (level) {
          this.currentThinkingLevel = level;
          this.emit(this.getSessionSettingsEvent());
        }
        return { thinkingLevel: this.currentThinkingLevel };
      }
      case "set_mode": {
        const nextMode = normalizeCodexModeId(command.modeId ?? command.mode);
        if (!nextMode) {
          throw new NativeCodexError(`不支持的 Codex 模式：${String(command.modeId ?? command.mode ?? "")}`, 400);
        }
        this.currentModeId = nextMode;
        this.modeExplicitlySet = true;
        const cached = snapshotCacheMap().get(this.id);
        if (cached) cached.modeId = nextMode;
        this.emit(this.getSessionSettingsEvent());
        return { ok: true, modeId: this.currentModeId, availableModes: [...DEFAULT_CODEX_MODES] };
      }
      case "set_service_tier": {
        const rawTier = command.serviceTier ?? command.tier;
        const nextTier = normalizeCodexServiceTier(rawTier);
        if (!nextTier) {
          throw new NativeCodexError(`不支持的 Codex 服务档位：${String(rawTier ?? "")}`, 400);
        }
        this.currentServiceTier = nextTier;
        this.serviceTierExplicitlySet = true;
        const cached = snapshotCacheMap().get(this.id);
        if (cached) cached.serviceTier = nextTier;
        this.emit(this.getSessionSettingsEvent());
        return { ok: true, serviceTier: this.currentServiceTier };
      }
      case "fork": {
        await this.ensureConnected("load");
        const lastTurnId = typeof command.lastTurnId === "string" && command.lastTurnId.trim() ? command.lastTurnId.trim() : undefined;
        const beforeTurnId = typeof command.beforeTurnId === "string" && command.beforeTurnId.trim() ? command.beforeTurnId.trim() : undefined;
        const policy = this.settings?.permissionPolicy ?? "bypass";
        const { approvalPolicy, sandbox } = mapPermissionPolicyToCodex(policy);
        const forkResp = await this.client!.request("thread/fork", {
          threadId: this.rawThreadId,
          cwd: this.cwd,
          approvalPolicy,
          sandbox,
          ...(this.currentModelId ? { model: parsePiSharedCodexModelId(this.currentModelId)?.rawModelId ?? this.currentModelId } : {}),
          ...(this.currentModelProvider ? { modelProvider: this.currentModelProvider } : {}),
          ...(this.currentServiceTier === "fast" ? { serviceTier: "fast" } : {}),
          ...(lastTurnId ? { lastTurnId } : {}),
          ...(!lastTurnId && beforeTurnId ? { beforeTurnId } : {}),
        }, 20_000) as { thread?: { id?: string } } | null;
        const forkedRawId = forkResp?.thread?.id;
        if (!forkedRawId) {
          throw new NativeCodexError("Codex thread/fork 未返回新会话 thread.id", 502);
        }
        const newSessionId = encodeNativeCodexSessionId(forkedRawId);
        invalidateNativeCodexSessionListCache();
        return { cancelled: false, newSessionId, sessionId: newSessionId };
      }
      case "revert": {
        if (this.isStreaming) {
          throw new NativeCodexError("Codex 正在生成回复，无法回滚，请先停止当前任务", 409);
        }
        await this.ensureConnected("load");
        let beforeTurnId = typeof command.beforeTurnId === "string" && command.beforeTurnId.trim()
          ? command.beforeTurnId.trim()
          : (this.turnIds.length > 0 ? this.turnIds[this.turnIds.length - 1] : "");
        if (!beforeTurnId) {
          const readResp = await this.client!.request("thread/read", {
            threadId: this.rawThreadId,
            includeTurns: true,
          }, 15_000) as { thread?: { turns?: Array<{ id?: unknown }> } } | null;
          const turns = Array.isArray(readResp?.thread?.turns) ? readResp!.thread!.turns! : [];
          this.turnIds = turns.map((t) => (typeof t?.id === "string" ? t.id : "")).filter(Boolean);
          beforeTurnId = this.turnIds[this.turnIds.length - 1] ?? "";
        }
        if (!beforeTurnId) {
          throw new NativeCodexError("当前 Codex 会话没有可回滚的对话轮次", 400);
        }
        await this.client!.request("thread/revert", {
          threadId: this.rawThreadId,
          beforeTurnId,
        }, 20_000);
        const cutIdx = this.turnIds.indexOf(beforeTurnId);
        if (cutIdx >= 0) this.turnIds = this.turnIds.slice(0, cutIdx);
        snapshotCacheMap().delete(this.id);
        this.hasHydratedMessages = false;
        try {
          const reread = await this.client!.request("thread/read", {
            threadId: this.rawThreadId,
            includeTurns: true,
          }, 15_000) as { thread?: { turns?: Array<Record<string, unknown>> } } | null;
          const turns = Array.isArray(reread?.thread?.turns) ? reread!.thread!.turns! : [];
          this.turnIds = turns.map((t) => (typeof t?.id === "string" ? t.id : "")).filter(Boolean);
          this.messages = projectCodexTurnsToMessages(turns, this.currentModelId);
          this.hasHydratedMessages = true;
        } catch {
          this.messages = [];
        }
        invalidateNativeCodexSessionListCache();
        this.emit({ type: "session_history_changed", sessionId: this.id } as AgentEventLike);
        return { ok: true, beforeTurnId, remainingMessages: this.messages.length };
      }
      case "review": {
        if (this.isStreaming) {
          throw new NativeCodexError("Codex 当前正在执行任务，请等待完成后再发起代码审查", 409);
        }
        await this.ensureConnected("load");
        const target = parseCodexReviewTarget(command);
        this.latestTurnError = null;
        if (this.batchStartedAt === null) {
          this.batchStartedAt = Date.now();
          this.batchTaskCount = 0;
          this.batchFailedCount = 0;
          this.batchLastTurnId = null;
          this.batchLastStopReason = "stop";
          this.abortRequested = false;
        }
        const resp = await this.client!.request("review/start", {
          threadId: this.rawThreadId,
          target,
          delivery: "inline",
        }, 30_000) as { turn?: { id?: string } } | null;
        if (resp?.turn?.id) {
          this.activeTurnId = resp.turn.id;
          if (!this.turnIds.includes(resp.turn.id)) this.turnIds.push(resp.turn.id);
        }
        this.isStreaming = true;
        return { accepted: true, sessionId: this.id, review: true, turnId: this.activeTurnId };
      }
      case "set_session_name": {
        const name = typeof command.name === "string" ? command.name.trim() : "";
        if (!name) throw new NativeCodexError("会话名称不能为空", 400);
        await this.ensureConnected("load");
        await this.client!.request("thread/name/set", { threadId: this.rawThreadId, name }, 10_000);
        this.title = name;
        invalidateNativeCodexSessionListCache();
        this.emit({ type: "session_name_updated", sessionId: this.id, name } as AgentEventLike);
        return { ok: true, name };
      }
      case "abort": {
        this.abortRequested = true;
        if (this.followUpQueue.length > 0) {
          for (const item of this.followUpQueue) {
            if (item.requestId) {
              try { cancelPromptDelivery(this.id, item.requestId); } catch {}
            }
          }
          this.followUpQueue = [];
          this.emitQueueUpdate();
        }
        if (this.client?.isAlive && this.activeTurnId) {
          await this.client.request("turn/interrupt", {
            threadId: this.rawThreadId,
            turnId: this.activeTurnId,
          }, 10_000).catch(() => {});
        }
        return { ok: true };
      }
      case "cancel_queued":
      case "remove_queued": {
        const token = typeof command.queueToken === "string" ? command.queueToken : "";
        const reqId = typeof command.requestId === "string" ? command.requestId : "";
        const idx = this.followUpQueue.findIndex(
          (item) => (token && item.id === token) || (reqId && item.requestId === reqId),
        );
        if (idx >= 0) {
          const [removed] = this.followUpQueue.splice(idx, 1);
          if (removed?.requestId) {
            try { cancelPromptDelivery(this.id, removed.requestId); } catch {}
          }
          this.emitQueueUpdate();
          return { ok: true, removed: true };
        }
        return { ok: true, removed: false };
      }
      case "get_queue_actions": {
        return {
          version: 2,
          reorder: true,
          steering: [],
          followUp: this.followUpQueue.map((item) => ({
            token: item.id,
            text: item.text,
            imageCount: Array.isArray(item.images) ? item.images.length : 0,
          })),
        };
      }
      case "get_queued_message": {
        const token = typeof command.token === "string" ? command.token.trim() : "";
        const item = this.followUpQueue.find((entry) => entry.id === token);
        if (!item) {
          throw new Error(`Token invalid or message no longer in queue: ${token}`);
        }
        return {
          text: item.text,
          kind: "followUp" as const,
          token: item.id,
          images: Array.isArray(item.images) ? item.images : [],
          ...(item.requestId ? { requestId: item.requestId } : {}),
        };
      }
      case "promote_queued_message": {
        if (!this.isStreaming) {
          throw new Error("Cannot promote queued message: session is not streaming");
        }
        const token = typeof command.token === "string" ? command.token.trim() : "";
        if (!token) {
          throw new Error("Invalid token: token must be a non-empty string");
        }
        const idx = this.followUpQueue.findIndex((entry) => entry.id === token);
        if (idx < 0) {
          throw new Error(`Token invalid or message no longer in follow-up queue: ${token}`);
        }
        const [item] = this.followUpQueue.splice(idx, 1);
        this.emitQueueUpdate();
        await this.steerRunningTurnNow(item!.text, item!.images, item!.requestId);
        return {
          version: 2,
          queuedMessages: this.getQueuedMessages(),
        };
      }
      case "recall_queued_message": {
        const token = typeof command.token === "string" ? command.token.trim() : "";
        const idx = this.followUpQueue.findIndex((entry) => entry.id === token);
        if (idx < 0) {
          throw new Error(`Token invalid or message no longer in queue: ${token}`);
        }
        const [item] = this.followUpQueue.splice(idx, 1);
        if (item!.requestId) {
          try { recallPromptDelivery(this.id, item!.requestId); } catch {}
        }
        this.emitQueueUpdate();
        return {
          version: 2,
          text: item!.text,
          kind: "followUp" as const,
          token: item!.id,
          images: Array.isArray(item!.images) ? item!.images : [],
          ...(item!.requestId
            ? { requestId: item!.requestId, recalledPromptRequestIds: [item!.requestId] }
            : {}),
        };
      }
      case "delete_queued_message": {
        const token = typeof command.token === "string" ? command.token.trim() : "";
        const idx = this.followUpQueue.findIndex((entry) => entry.id === token);
        if (idx < 0) {
          throw new Error(`Token invalid or message no longer in queue: ${token}`);
        }
        const [item] = this.followUpQueue.splice(idx, 1);
        if (item!.requestId) {
          try { cancelPromptDelivery(this.id, item!.requestId); } catch {}
        }
        this.emitQueueUpdate();
        return {
          version: 2,
          success: true,
          ...(item!.requestId ? { cancelledPromptRequestIds: [item!.requestId] } : {}),
        };
      }
      case "recall_all_queued_messages": {
        const expectedTokens = command.tokens;
        if (!Array.isArray(expectedTokens)) {
          throw new Error("expectedTokens is required and must be an array of string tokens");
        }
        const currentTokens = this.followUpQueue.map((entry) => entry.id);
        if (
          currentTokens.length !== expectedTokens.length
          || currentTokens.some((tok, idx) => tok !== expectedTokens[idx])
        ) {
          throw new Error("Queue state changed concurrently: expectedTokens mismatch");
        }
        const entries = this.followUpQueue.map((item) => ({
          token: item.id,
          text: item.text,
          kind: "followUp" as const,
          images: Array.isArray(item.images) ? item.images : [],
          ...(item.requestId ? { requestId: item.requestId } : {}),
        }));
        for (const item of this.followUpQueue) {
          if (item.requestId) {
            try { recallPromptDelivery(this.id, item.requestId); } catch {}
          }
        }
        const recalledPromptRequestIds = this.followUpQueue
          .map((item) => item.requestId)
          .filter((id): id is string => Boolean(id));
        this.followUpQueue = [];
        this.emitQueueUpdate();
        return {
          version: 2,
          entries,
          recalledPromptRequestIds,
        };
      }
      case "reorder_queued_message": {
        const expectedTokens = command.tokens;
        const token = typeof command.token === "string" ? command.token : "";
        const targetToken = typeof command.targetToken === "string" ? command.targetToken : "";
        const currentTokens = this.followUpQueue.map((entry) => entry.id);
        if (
          !Array.isArray(expectedTokens)
          || currentTokens.length !== expectedTokens.length
          || currentTokens.some((tok, idx) => tok !== expectedTokens[idx])
        ) {
          throw new Error("Queue state changed concurrently: expectedTokens mismatch");
        }
        const from = currentTokens.indexOf(token);
        const to = currentTokens.indexOf(targetToken);
        if (from < 0 || to < 0) {
          throw new Error("Invalid reorder: token not found in queue");
        }
        if (from !== to) {
          const [moved] = this.followUpQueue.splice(from, 1);
          this.followUpQueue.splice(to, 0, moved!);
          this.emitQueueUpdate();
        }
        return {
          version: 2,
          queuedMessages: this.getQueuedMessages(),
        };
      }
      case "clear_queue": {
        const items = [...this.followUpQueue];
        for (const item of items) {
          if (item.requestId) {
            try { recallPromptDelivery(this.id, item.requestId); } catch {}
          }
        }
        this.followUpQueue = [];
        this.emitQueueUpdate();
        return {
          ok: true,
          recalled: items.map((i) => ({ text: i.text, images: i.images, requestId: i.requestId ?? null })),
          text: items.map((i) => i.text).filter(Boolean).join("\n\n"),
          queuedMessages: this.getQueuedMessages(),
        };
      }
      case "compact": {
        await this.ensureConnected("load");
        await this.client!.request("thread/compact/start", { threadId: this.rawThreadId }, 20_000);
        return { ok: true };
      }
      case "extension_ui_response": {
        const reqId = typeof command.id === "string" ? command.id : "";
        const pending = this.pendingApprovals.get(reqId);
        if (!pending) return { ok: false };
        clearTimeout(pending.timer);
        this.pendingApprovals.delete(reqId);
        const value = typeof command.value === "string" ? command.value : "";
        const cancelled = command.cancelled === true;
        const policy = this.settings?.permissionPolicy ?? "bypass";
        if (pending.kind === "user_input") {
          pending.resolve({ cancelled, value });
        } else if (pending.kind === "mcp_elicitation") {
          const dec = cancelled ? "cancel" : value === "拒绝" ? "decline" : value === "本会话始终允许" ? "accept_for_session" : "accept";
          pending.resolve(buildCodexMcpElicitationDecision(pending.rawParams ?? {}, dec));
        } else if (pending.kind === "permissions") {
          if (cancelled || value === "拒绝") {
            pending.resolve({ permissions: {}, scope: "turn" });
          } else {
            pending.resolve({
              permissions: pending.rawParams?.permissions ?? {},
              scope: value === "本会话始终允许" ? "session" : "turn",
            });
          }
        } else if (pending.kind === "legacy_command" || pending.kind === "legacy_patch") {
          if (cancelled || value === "拒绝") {
            pending.resolve({ decision: "abort" });
          } else if (value === "本会话始终允许") {
            this.sessionApprovals.add(`${policy}:${pending.kind === "legacy_command" ? "command" : "file"}`);
            pending.resolve({ decision: "approved_for_session" });
          } else {
            pending.resolve({ decision: "approved" });
          }
        } else if (cancelled || value === "拒绝") {
          pending.resolve({ decision: "decline" });
        } else if (value === "本会话始终允许") {
          this.sessionApprovals.add(`${policy}:${pending.kind === "command" ? "command" : "file"}`);
          pending.resolve({ decision: "acceptForSession" });
        } else {
          pending.resolve({ decision: "accept" });
        }
        return { ok: true };
      }
      case "prompt":
      case "steer":
      case "follow_up": {
        const message = typeof command.message === "string" ? command.message : "";
        const requestId = typeof command.requestId === "string" ? command.requestId : undefined;
        const images = command.images;
        if (!message.trim() && (!Array.isArray(images) || images.length === 0)) {
          throw new NativeCodexError("消息内容不能为空", 400);
        }
        const isSteer = this.isStreaming && Boolean(this.activeTurnId) && (type === "steer" || command.streamingBehavior === "steer");
        if (this.isStreaming && !isSteer) {
          const queueToken = `codex-q-${randomUUID()}`;
          this.followUpQueue.push({ id: queueToken, text: message, images, requestId });
          if (requestId) {
            this.recentRequests.set(requestId, { text: message, at: Date.now() });
            await Promise.resolve(commitPromptDelivery(this.id, requestId, { handled: true })).catch(() => {});
          }
          this.emitQueueUpdate();
          return { accepted: true, queued: true, queueToken, sessionId: this.id };
        }

        try {
          if (isSteer) {
            await this.steerRunningTurnNow(message, images, requestId);
          } else if (
            (!Array.isArray(images) || images.length === 0)
            && /^\/review(?:\s+([\s\S]*))?$/i.test(message.trim())
          ) {
            const match = /^\/review(?:\s+([\s\S]*))?$/i.exec(message.trim());
            const reviewRes = await this.send({ type: "review", instructions: match?.[1]?.trim() ?? "" }) as Record<string, unknown>;
            if (requestId) {
              this.recentRequests.set(requestId, { text: message, at: Date.now() });
              await Promise.resolve(commitPromptDelivery(this.id, requestId, { handled: true })).catch(() => {});
            }
            return reviewRes;
          } else {
            await this.dispatchTurnNow(message, images, requestId);
          }
          if (requestId) {
            await Promise.resolve(commitPromptDelivery(this.id, requestId, { handled: true })).catch(() => {});
          }
          return { accepted: true, sessionId: this.id, turnId: this.activeTurnId };
        } catch (err) {
          if (requestId) {
            recallPromptDelivery(this.id, requestId);
            cancelPromptDelivery(this.id, requestId);
          }
          throw err;
        }
      }
      default:
        return { ok: true };
    }
  }
}

export function peekNativeCodexRuntime(sessionId: string): NativeCodexRuntime | undefined {
  return runtimeMap().get(sessionId);
}

/**
 * Zero-spawn /state helper for native Codex sessions (mirrors readAcpSessionStateFast).
 */
export async function readNativeCodexSessionStateFast(
  sessionId: string,
  isExtensionUiQuery: boolean,
): Promise<Record<string, unknown>> {
  const existing = runtimeMap().get(sessionId);
  if (existing) {
    existing.touchActivity();
    if (isExtensionUiQuery) {
      return {
        running: existing.isStreaming,
        runtimeAlive: existing.isAlive(),
        pendingExtensionUiRequests: existing.getPendingExtensionUiRequests(),
      };
    }
    return {
      running: existing.isStreaming,
      runtimeAlive: existing.isAlive(),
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
  const cached = snapshotCacheMap().get(sessionId);
  const dState = discoveryState();
  const summary = (dState.cachedActiveSessions?.sessions.find((s) => s.id === sessionId) ?? dState.cachedArchivedSessions?.sessions.find((s) => s.id === sessionId)) as (SessionInfo & { model?: string; thinkingLevel?: string }) | undefined;
  const effectiveModelId = cached?.modelId ?? summary?.model ?? null;
  const effectiveThinking = cached?.thinkingLevel ?? summary?.thinkingLevel ?? "high";
  return {
    running: false,
    runtimeAlive: false,
    state: {
      sessionId,
      cwd: cached?.cwd ?? summary?.cwd ?? "/workspace",
      isStreaming: false,
      model: effectiveModelId ? { provider: NATIVE_CODEX_PROVIDER_ID, id: effectiveModelId, name: effectiveModelId } : null,
      thinkingLevel: effectiveThinking,
      modeId: cached?.modeId ?? "default",
      availableModes: [...DEFAULT_CODEX_MODES],
      serviceTier: cached?.serviceTier ?? "default",
      sessionName: cached?.name ?? summary?.name ?? null,
      contextUsage: cached?.contextUsage ?? null,
      queuedMessages: { steering: [], followUp: [], requestIds: { steering: [], followUp: [] }, queueTokens: { steering: [], followUp: [] } },
      messages: cached?.messages ?? [],
      pendingExtensionUiRequests: [],
    },
  };
}

/**
 * Zero-spawn lazy SSE event proxy for native Codex sessions.
 * Fixes the cold-open session_shutdown disconnect bug in multiplex/events routes:
 * history-only views stay alive (isAlive() === true) until a live runtime starts.
 */
export function getNativeCodexEventStreamSession(sessionId: string): AgentEventStreamSession {
  return {
    get isStreaming(): boolean {
      return runtimeMap().get(sessionId)?.isStreaming ?? false;
    },
    get streamingMessage(): unknown {
      return runtimeMap().get(sessionId)?.streamingMessage ?? null;
    },
    isAlive(): boolean {
      return !deletedSessionsSet().has(sessionId);
    },
    onEvent(listener: (event: AgentEventLike) => void): () => void {
      const pMap = pendingEventListenersMap();
      let set = pMap.get(sessionId);
      if (!set) {
        set = new Set();
        pMap.set(sessionId, set);
      }
      set.add(listener);
      const live = runtimeMap().get(sessionId);
      const unsubLive = live ? live.onEvent(listener) : null;
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) pMap.delete(sessionId);
        unsubLive?.();
      };
    },
    getPendingExtensionUiRequests(): AgentEventLike[] {
      return runtimeMap().get(sessionId)?.getPendingExtensionUiRequests() ?? [];
    },
    getCurrentTaskTiming(): TaskTiming | null {
      return runtimeMap().get(sessionId)?.getCurrentTaskTiming() ?? null;
    },
    getSessionSettingsEvent(): AgentEventLike | null {
      const live = runtimeMap().get(sessionId);
      if (live) return live.getSessionSettingsEvent();
      const cached = snapshotCacheMap().get(sessionId);
      if (!cached) return null;
      return {
        type: "session_settings",
        sessionId,
        model: cached.modelId ? { provider: NATIVE_CODEX_PROVIDER_ID, id: cached.modelId } : null,
        thinkingLevel: cached.thinkingLevel,
        modeId: cached.modeId ?? "default",
        availableModes: [...DEFAULT_CODEX_MODES],
        serviceTier: cached.serviceTier ?? "default",
      } as AgentEventLike;
    },
  };
}

export async function getNativeCodexRuntime(sessionId: string, cwdHint?: string): Promise<NativeCodexRuntime> {
  if (!isNativeCodexSessionId(sessionId)) {
    throw new NativeCodexError("无效的内置 Codex 会话标识", 400);
  }
  const existing = runtimeMap().get(sessionId);
  if (existing) {
    existing.touchActivity();
    return existing;
  }
  const inFlight = inFlightRuntimeMap();
  const pending = inFlight.get(sessionId);
  if (pending) return await pending;

  const createPromise = (async (): Promise<NativeCodexRuntime> => {
    let cwd = cwdHint || "/workspace";
    let title: string | undefined;
    let initialMessages: AgentMessage[] = [];
    let modelId: string | null = null;
    let modelProvider: string | null = null;
    let reasoningEffort: string | null = null;

    const cached = snapshotCacheMap().get(sessionId);
    if (cached) {
      cwd = cached.cwd || cwd;
      title = cached.name ?? undefined;
      initialMessages = cached.messages;
      modelId = cached.modelId;
      modelProvider = cached.modelProvider ?? null;
      reasoningEffort = cached.thinkingLevel;
    } else {
      try {
        const settings = await readNativeCodexSettings();
        let piProviders: CodexPiSharedProviderConfig[] = [];
        const readResp = await withOneShotNativeCodex(settings, async (client, _synced, piCatalog) => {
          piProviders = piCatalog?.providers ?? [];
          return await client.request("thread/read", {
            threadId: decodeCodexSessionId(sessionId).threadId,
            includeTurns: true,
          }, 15_000) as { thread?: Record<string, unknown> } | null;
        });
        const thread = readResp?.thread;
        if (thread) {
          if (typeof thread.cwd === "string" && thread.cwd) cwd = thread.cwd;
          if (typeof thread.name === "string" && thread.name.trim()) title = thread.name.trim();
          if (typeof thread.modelProvider === "string" && thread.modelProvider.trim()) modelProvider = thread.modelProvider.trim();
          if (typeof thread.model === "string" && thread.model) {
            modelId = formatCodexThreadPublicModelId(modelProvider, thread.model, piProviders) ?? thread.model;
          }
          if (typeof thread.reasoningEffort === "string" && thread.reasoningEffort) reasoningEffort = thread.reasoningEffort;
          if (Array.isArray(thread.turns)) {
            initialMessages = projectCodexTurnsToMessages(thread.turns as Array<Record<string, unknown>>, modelId);
          }
        }
      } catch {
        // Allow lazy connect on first send
      }
    }

    const runtime = new NativeCodexRuntime(sessionId, cwd, title);
    runtime.currentModelId = modelId;
    runtime.currentModelProvider = modelProvider ?? parsePiSharedCodexModelId(modelId)?.codexProviderId ?? null;
    runtime.currentThinkingLevel = reasoningEffort;
    if (initialMessages.length > 0) {
      (runtime as unknown as { messages: AgentMessage[] }).messages = initialMessages;
      runtime.hasHydratedMessages = true;
    }
    runtimeMap().set(sessionId, runtime);
    ensureCodexIdleSweeperStarted();
    return runtime;
  })().finally(() => {
    if (inFlight.get(sessionId) === createPromise) inFlight.delete(sessionId);
  });
  inFlight.set(sessionId, createPromise);
  return await createPromise;
}

export async function createNativeCodexSession(
  cwd: string,
  command: Record<string, unknown>,
): Promise<Record<string, unknown> & { sessionId: string }> {
  const effectiveCwd = cwd && existsSync(cwd) ? cwd : (existsSync("/workspace") ? "/workspace" : process.cwd());
  const settings = await readNativeCodexSettings();
  const { sharedEnv, piCatalog } = await prepareAndSyncCodexEnv(settings, { cwd: effectiveCwd });
  const binaryPath = resolveNativeCodexBinaryPath(settings);
  const version = await readInstalledCodexCliVersion(binaryPath);
  if (!version) {
    throw new NativeCodexError("尚未安装内置 Codex CLI（@openai/codex），请先在设置中一键安装", 400, "CODEX_CLI_NOT_INSTALLED");
  }

  const client = new CodexAppServerClient(binaryPath, buildNativeCodexChildEnv(settings, piCatalog?.envVars), effectiveCwd);
  try {
    await client.initialize();
    const extraRoots = await resolveWorkspaceExtraSkillRoots(effectiveCwd, sharedEnv?.skillRoots ?? []);
    if (extraRoots.length > 0) {
      await client.request("skills/extraRoots/set", { extraRoots }, 8_000).catch(() => {});
    }

    let requestedModel = typeof command.modelId === "string" && command.modelId.trim()
      ? command.modelId.trim()
      : (settings.defaultModel || undefined);
    if (!requestedModel && !settings.baseUrl && !settings.apiKey && piCatalog?.defaultModelId) {
      const acctResp = await client.request("account/read", { refreshToken: false }, 6_000).catch(() => null) as { account?: unknown; requiresOpenaiAuth?: boolean } | null;
      const hasDirectAuth = Boolean(acctResp?.account || acctResp?.requiresOpenaiAuth === false);
      if (!hasDirectAuth) requestedModel = piCatalog.defaultModelId;
    }
    const parsedPiModel = parsePiSharedCodexModelId(requestedModel);
    const codexModelProvider = parsedPiModel
      ? parsedPiModel.codexProviderId
      : (settings.baseUrl ? "awp_custom" : undefined);
    const codexWireModel = parsedPiModel ? parsedPiModel.rawModelId : requestedModel;
    const requestedEffort = typeof command.thinkingLevel === "string" && command.thinkingLevel.trim()
      ? command.thinkingLevel.trim()
      : (settings.defaultReasoningEffort || undefined);
    const requestedMode = normalizeCodexModeId(command.modeId ?? command.mode);
    const requestedServiceTier = normalizeCodexServiceTier(command.serviceTier ?? command.tier);
    const { approvalPolicy, sandbox } = mapPermissionPolicyToCodex(settings.permissionPolicy);

    const startResp = await client.request("thread/start", {
      cwd: effectiveCwd,
      approvalPolicy,
      sandbox,
      config: {
        "tools.update_plan.enabled": true,
        mcp_optional_startup_grace_ms: 10_000,
        "features.concurrent_reasoning_summaries": true,
        ...(requestedEffort ? { model_reasoning_effort: requestedEffort } : {}),
      },
      ...(codexWireModel ? { model: codexWireModel } : {}),
      ...(requestedServiceTier === "fast" ? { serviceTier: "fast" } : {}),
      ...(codexModelProvider ? { modelProvider: codexModelProvider } : {}),
    }, 20_000) as { thread?: { id?: string }; model?: string; modelProvider?: string; reasoningEffort?: string | null; serviceTier?: string | null; cwd?: string };

    const rawThreadId = startResp?.thread?.id;
    if (!rawThreadId) {
      throw new NativeCodexError("Codex app-server 未返回新会话 thread.id", 502);
    }

    const sessionId = encodeNativeCodexSessionId(rawThreadId);
    const runtime = new NativeCodexRuntime(sessionId, startResp.cwd || effectiveCwd);
    runtime.attachStartedThread(client, startResp as Record<string, unknown>, settings);
    if (codexModelProvider) runtime.currentModelProvider = codexModelProvider;
    if (requestedModel) runtime.currentModelId = requestedModel;
    if (requestedEffort) runtime.currentThinkingLevel = requestedEffort;
    if (requestedMode) await runtime.send({ type: "set_mode", modeId: requestedMode }).catch(() => {});
    if (requestedServiceTier) await runtime.send({ type: "set_service_tier", serviceTier: requestedServiceTier }).catch(() => {});
    runtimeMap().set(sessionId, runtime);
    invalidateNativeCodexSessionListCache();

    const cmdType = typeof command.type === "string" ? command.type : "";
    if (typeof command.sessionName === "string" && command.sessionName.trim()) {
      await runtime.send({ type: "set_session_name", name: command.sessionName.trim() }).catch(() => {});
    }
    if (cmdType === "prompt" && (typeof command.message === "string" || Array.isArray(command.images))) {
      const promptRes = await runtime.send(command) as Record<string, unknown>;
      return {
        ...runtime.getState(),
        ...promptRes,
        sessionId,
      };
    }

    return {
      ...runtime.getState(),
      sessionId,
      accepted: true,
    };
  } catch (error) {
    client.close();
    throw error;
  }
}

function aggregateCodexMessagesStats(messages: readonly AgentMessage[]) {
  let userMessages = 0;
  let assistantMessages = 0;
  let toolCalls = 0;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let cost = 0;
  for (const m of messages) {
    if (m.role === "user") userMessages += 1;
    else if (m.role === "assistant") {
      assistantMessages += 1;
      const content = Array.isArray(m.content) ? m.content : [];
      for (const b of content) {
        if (b && typeof b === "object" && (b as { type?: unknown }).type === "toolCall") toolCalls += 1;
      }
      const u = (m as { usage?: AgentUsage }).usage;
      if (u) {
        input += u.input ?? 0;
        output += u.output ?? 0;
        cacheRead += u.cacheRead ?? 0;
        cacheWrite += u.cacheWrite ?? 0;
        cost += u.cost?.total ?? 0;
      }
    }
  }
  return {
    totalMessages: messages.length,
    userMessages,
    assistantMessages,
    toolCalls,
    tokens: { input, output, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite },
    cost,
  };
}

export async function readNativeCodexSession(sessionId: string, request?: Request) {
  const rawThreadId = decodeCodexSessionId(sessionId).threadId;
  const query = request ? new URL(request.url).searchParams : null;
  const isSync = query?.get("sync") === "1";
  const baseRevision = query?.get("baseRevision")?.trim() || null;
  const force = query?.get("force") === "1";

  const live = runtimeMap().get(sessionId);
  const settings = await readNativeCodexSettings();
  const rolloutFp = readNativeCodexRolloutFingerprint(settings.homeDir, rawThreadId);
  const cached = snapshotCacheMap().get(sessionId);

  // Fast path 1: warm snapshot cache matches rollout fingerprint (or no rollout file & within 60s)
  const cacheHit = !force
    && !live?.isStreaming
    && cached
    && (rolloutFp
      ? cached.rolloutMtimeMs === rolloutFp.mtimeMs && cached.rolloutSize === rolloutFp.size
      : (Date.now() - cached.savedAt < 60_000));

  if (cacheHit && isSync && baseRevision && baseRevision === cached.revision) {
    return {
      protocol: SESSION_SYNC_PROTOCOL,
      mode: "unchanged" as const,
      revision: cached.revision,
    };
  }

  let cwd = live?.cwd || cached?.cwd || "/workspace";
  let name = live?.title ?? cached?.name ?? null;
  let modelId = live?.currentModelId ?? cached?.modelId ?? null;
  let modelProvider = live?.currentModelProvider ?? cached?.modelProvider ?? null;
  let thinkingLevel = live?.currentThinkingLevel ?? cached?.thinkingLevel ?? "high";
  let messages: AgentMessage[] = live?.hasHydratedMessages ? live.getMessages() : (cacheHit ? cached.messages : []);
  let createdIso = cached?.createdIso ?? new Date().toISOString();
  let modifiedIso = cached?.modifiedIso ?? createdIso;

  const liveHydrated = Boolean(live && (live.isStreaming || (live.hasHydratedMessages && !force)));
  if (!liveHydrated && !cacheHit) {
    // Single-flight dedupe concurrent thread/read calls for the exact same session
    const reads = inFlightReadMap();
    let flight = reads.get(sessionId) as Promise<Record<string, unknown> | null> | undefined;
    if (!flight || force) {
      flight = withOneShotNativeCodex(settings, async (client) => {
        const readResp = await client.request("thread/read", {
          threadId: rawThreadId,
          includeTurns: true,
        }, 20_000) as { thread?: Record<string, unknown> } | null;
        return readResp?.thread ?? null;
      }).finally(() => {
        if (reads.get(sessionId) === flight) reads.delete(sessionId);
      });
      reads.set(sessionId, flight);
    }
    const thread = await flight;
    if (!thread) {
      throw new NativeCodexError("未找到该内置 Codex 会话", 404);
    }
    modelProvider = typeof thread.modelProvider === "string" && thread.modelProvider.trim() ? thread.modelProvider.trim() : modelProvider;
    if (typeof thread.model === "string" && thread.model.trim()) {
      const piProviders = discoveryState().cachedPiSharedCatalog?.catalog.providers ?? [];
      modelId = formatCodexThreadPublicModelId(modelProvider, thread.model, piProviders) ?? thread.model;
    }
    thinkingLevel = typeof thread.reasoningEffort === "string" ? thread.reasoningEffort : thinkingLevel;
    const turns = Array.isArray(thread.turns) ? (thread.turns as Array<Record<string, unknown>>) : [];
    messages = projectCodexTurnsToMessages(turns, modelId);
    cwd = typeof thread.cwd === "string" && thread.cwd ? thread.cwd : cwd;
    name = typeof thread.name === "string" && thread.name.trim() ? thread.name.trim() : name;
    createdIso = secondsToIso(thread.createdAt);
    modifiedIso = secondsToIso(thread.updatedAt ?? thread.recencyAt ?? thread.createdAt);
  }

  const state = live?.getState();
  const contextUsage = state?.contextUsage ?? cached?.contextUsage ?? null;
  const revision = live?.isStreaming
    ? null
    : buildCodexSnapshotRevision(messages.length, rolloutFp, modifiedIso);

  if (!live?.isStreaming && revision) {
    putCachedCodexSnapshot({
      sessionId,
      cwd,
      name,
      modelId,
      modelProvider,
      thinkingLevel,
      modeId: live?.currentModeId ?? cached?.modeId ?? "default",
      serviceTier: live?.currentServiceTier ?? cached?.serviceTier ?? "default",
      messages,
      createdIso,
      modifiedIso,
      rolloutMtimeMs: rolloutFp?.mtimeMs ?? null,
      rolloutSize: rolloutFp?.size ?? null,
      revision,
      contextUsage,
      savedAt: Date.now(),
    });
  }

  if (isSync && baseRevision && revision && baseRevision === revision) {
    return {
      protocol: SESSION_SYNC_PROTOCOL,
      mode: "unchanged" as const,
      revision,
    };
  }

  const firstUser = messages.find((m) => m.role === "user");
  const firstText = firstUser
    ? (typeof firstUser.content === "string"
        ? firstUser.content
        : firstUser.content.filter((b) => b.type === "text").map((b) => (b as { text?: string }).text || "").join(" "))
    : "";
  const [info] = await attachSessionProjectInfo([{
    path: `codex-native://${rawThreadId}`,
    id: sessionId,
    cwd,
    ...(name ? { name } : {}),
    created: createdIso,
    modified: modifiedIso,
    messageCount: messages.length,
    firstMessage: name || firstText || "(内置 Codex 会话)",
    ...(modelId ? { model: modelId, provider: NATIVE_CODEX_PROVIDER_ID } : {}),
  }]);

  if (query?.get("lookup") === "1") {
    return query.get("restore") === "1"
      ? { exists: true, sessionId, info }
      : { exists: true, sessionId };
  }

  const aggStats = aggregateCodexMessagesStats(messages);
  const effectiveModelId = modelId || "codex";

  return {
    sessionId,
    filePath: sessionId,
    header: { type: "session", id: sessionId, cwd, timestamp: createdIso },
    info,
    sessionName: name,
    totalActiveMs: 0,
    tree: [],
    treeFormat: "summary" as const,
    leafId: null,
    snapshotRevision: revision,
    promptEntryIds: {},
    promptEntryAttempts: {},
    stats: aggStats,
    usage: {
      tokens: aggStats.tokens,
      contextUsage,
      cost: aggStats.cost,
    },
    capabilities: { branch: true, compact: true, tools: false },
    context: {
      messages,
      entryIds: messages.map((_, i) => `codex-native-${i}`),
      oldestEntryId: null,
      hasMore: false,
      thinkingLevel,
      model: { provider: NATIVE_CODEX_PROVIDER_ID, modelId: effectiveModelId },
    },
  };
}

export async function nativeCodexSessionPage(sessionId: string) {
  const detail = await readNativeCodexSession(sessionId);
  const ctx = "context" in detail ? detail.context : undefined;
  const usage = "usage" in detail ? detail.usage : undefined;
  const header = "header" in detail ? detail.header : undefined;
  return {
    context: {
      messages: ctx?.messages ?? [],
      entryIds: ctx?.entryIds ?? [],
      model: ctx?.model ?? { provider: NATIVE_CODEX_PROVIDER_ID, modelId: "codex" },
      thinkingLevel: ctx?.thinkingLevel ?? "high",
      totalTokens: usage?.tokens?.total ?? 0,
      hasEarlierMessages: false,
      totalMessages: ctx?.messages?.length ?? 0,
      cwd: header?.cwd ?? "/workspace",
    },
  };
}

export async function deleteNativeCodexSession(sessionId: string): Promise<{ ok: true }> {
  const rawThreadId = decodeCodexSessionId(sessionId).threadId;
  deletedSessionsSet().add(sessionId);
  snapshotCacheMap().delete(sessionId);
  const live = runtimeMap().get(sessionId);
  if (live) {
    live.dispose();
    runtimeMap().delete(sessionId);
  }
  const settings = await readNativeCodexSettings();
  await withOneShotNativeCodex(settings, async (client) => {
    await client.request("thread/delete", { threadId: rawThreadId }, 15_000);
  });
  invalidateNativeCodexSessionListCache();
  return { ok: true };
}

export async function renameNativeCodexSession(sessionId: string, name: string): Promise<{ ok: true; name: string }> {
  const trimmed = name.trim();
  if (!trimmed) throw new NativeCodexError("会话名称不能为空", 400);
  const rawThreadId = decodeCodexSessionId(sessionId).threadId;
  const settings = await readNativeCodexSettings();
  await withOneShotNativeCodex(settings, async (client) => {
    await client.request("thread/name/set", { threadId: rawThreadId, name: trimmed }, 12_000);
  });
  const live = runtimeMap().get(sessionId);
  if (live) live.title = trimmed;
  const cached = snapshotCacheMap().get(sessionId);
  if (cached) cached.name = trimmed;
  invalidateNativeCodexSessionListCache();
  return { ok: true, name: trimmed };
}

export async function nativeCodexArchiveSession(sessionId: string, archive: boolean): Promise<{ ok: true }> {
  const rawThreadId = decodeCodexSessionId(sessionId).threadId;
  const settings = await readNativeCodexSettings();
  await withOneShotNativeCodex(settings, async (client) => {
    await client.request(archive ? "thread/archive" : "thread/unarchive", { threadId: rawThreadId }, 12_000);
  });
  invalidateNativeCodexSessionListCache();
  return { ok: true };
}

export async function searchNativeCodexSessions(query: string): Promise<import("../session-search").SessionSearchResponse> {
  const needle = query.trim().toLowerCase();
  if (!needle) return { results: [], truncated: false };
  const listed = await listNativeCodexSessions({ force: false });
  const results: import("../session-search").SessionSearchResult[] = [];
  for (const s of listed.sessions) {
    const haystack = `${s.name || s.firstMessage || ""} ${s.cwd || ""}`;
    const at = haystack.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    results.push({
      session: s,
      searchTimestamp: Date.parse(s.modified) || Date.now(),
      blockIndex: 0,
      before: haystack.slice(Math.max(0, at - 80), at),
      match: haystack.slice(at, at + needle.length),
      after: haystack.slice(at + needle.length, at + needle.length + 80),
    });
    if (results.length >= 40) break;
  }
  return { results, truncated: false };
}

export async function nativeCodexNavigationIndex(sessionId: string) {
  const detail = await readNativeCodexSession(sessionId);
  const msgs = ("context" in detail ? detail.context?.messages : undefined) ?? [];
  const turns: Array<{ index: number; entryId: string; preview: string }> = [];
  let idx = 0;
  for (let i = 0; i < msgs.length; i += 1) {
    const m = msgs[i] as unknown as { role?: string; content?: unknown };
    if (m?.role !== "user") continue;
    const text = Array.isArray(m.content)
      ? m.content
          .filter((b): b is { type: string; text?: string } => Boolean(b && typeof b === "object"))
          .map((b) => (b.type === "text" && typeof b.text === "string" ? b.text : ""))
          .join(" ")
          .trim()
      : typeof m.content === "string"
        ? m.content.trim()
        : "";
    turns.push({ index: idx++, entryId: `codex-native-${i}`, preview: text.slice(0, 120) });
  }
  return { sessionId, turns };
}

export async function nativeCodexSessionMembership(sessionId: string): Promise<{
  sessionId: string;
  membership: "active" | "archived" | "missing" | "unknown";
}> {
  const rawThreadId = decodeCodexSessionId(sessionId).threadId;
  try {
    const settings = await readNativeCodexSettings();
    const res = await withOneShotNativeCodex(settings, async (client, _synced, piCatalog) => {
      const modelProviders = listAllConfiguredModelProviders(settings, piCatalog);
      const active = await client.request("thread/list", { includedThreadIds: [rawThreadId], archived: false, ...(modelProviders.length > 0 ? { modelProviders } : {}) }, 10_000) as { data?: unknown[] };
      if (Array.isArray(active?.data) && active.data.length > 0) return "active" as const;
      const arch = await client.request("thread/list", { includedThreadIds: [rawThreadId], archived: true, ...(modelProviders.length > 0 ? { modelProviders } : {}) }, 10_000) as { data?: unknown[] };
      if (Array.isArray(arch?.data) && arch.data.length > 0) return "archived" as const;
      return "missing" as const;
    });
    return { sessionId, membership: res };
  } catch {
    return { sessionId, membership: "unknown" };
  }
}

export function hasNativeCodexPersistedRequest(sessionId: string, requestId: string, text?: string): boolean {
  return runtimeMap().get(sessionId)?.hasPersistedRequest(requestId, text) ?? false;
}
