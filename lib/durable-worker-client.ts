import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Next.js / control-plane IPC client and on-demand process manager for the
 * independent Pi Durable Sidecar Worker (`bin/awp-durable-worker.mjs`).
 *
 * Security & resilience invariants:
 * - Connects ONLY to local Unix Domain Sockets (`0o600`) or loopback
 *   `127.0.0.1` endpoints authenticated by the `0o600` per-startup Bearer token
 *   in `<data-dir>/durable/worker-runtime.json`.
 * - Launches the Sidecar strictly detached (`detached: true`, `stdio: "ignore"`,
 *   `windowsHide: true`, `child.unref()`) so it outlives Next.js restarts.
 * - Gracefully degrades to `journal-rpc` whenever the Sidecar is disabled via
 *   `PI_WEB_DURABLE_BACKEND=journal-rpc` or temporarily unavailable, never
 *   blocking regular chat sessions.
 * - Public status projections omit every host filesystem path, port, and token.
 */

export type DurableWorkerTransportKind = "unix-socket" | "loopback-http" | "tcp-http" | "none";
export type DurableClientBackendKind = "pi-durable-worker" | "journal-rpc";

export interface WorkerRuntimeDescriptor {
  version: number;
  instanceId?: string;
  pid: number;
  startedAt: number;
  storage: "sqlite-wal";
  transport: "unix-socket" | "loopback-http" | "tcp-http";
  socketPath?: string;
  host?: string;
  port?: number;
  token: string;
}

export interface DurableCapabilitiesCounts {
  contextFilesCount: number;
  skillCount: number;
  mcpServersCount: number;
  mcpToolCount: number;
  extensionCount?: number;
  extensionToolCount?: number;
  deferredToolCount?: number;
  toolSearchEnabled?: boolean;
}

export interface DurableCapabilityContextFile {
  name: string;
  scope: "agent" | "project" | "append_system" | string;
  bytes: number;
  truncated: boolean;
}

export interface DurableCapabilitySkill {
  name: string;
  description: string;
  scope?: string;
  disableModelInvocation?: boolean;
}

export interface DurableCapabilityMcpTool {
  name: string;
  originalName?: string;
  description?: string;
  replay: "unsafe" | string;
  deferred?: boolean;
}

export interface DurableCapabilityMcpServer {
  name: string;
  type: "http" | "sse" | "stdio" | "unknown" | string;
  enabled: boolean;
  status: "connected" | "disabled" | "error" | "skipped" | string;
  prefix?: string;
  toolCount: number;
  deferredToolCount?: number;
  tools?: DurableCapabilityMcpTool[];
  error?: string;
}

export interface DurableCapabilityMcpStatus {
  disabled: boolean;
  serverCount: number;
  connectedServerCount?: number;
  configuredServerCount?: number;
  toolCount: number;
  deferredToolCount?: number;
  deferThreshold?: number | null;
  untrustedProjectSkipped?: boolean;
  configError?: string;
  servers: DurableCapabilityMcpServer[];
}

export interface DurableCapabilityExtensionTool {
  name: string;
  description?: string;
  replay: "unsafe" | string;
  deferred?: boolean;
}

export interface DurableCapabilityExtensionEntry {
  name: string;
  status: "loaded" | "skipped" | "disabled" | "error" | string;
  toolCount: number;
  deferredToolCount?: number;
  tools?: DurableCapabilityExtensionTool[];
  reason?: string;
  error?: string;
}

export interface DurableCapabilityExtensionsStatus {
  disabled: boolean;
  extensionCount: number;
  toolCount: number;
  deferredToolCount: number;
  extensions: DurableCapabilityExtensionEntry[];
}

export interface DurableCapabilitiesResponse {
  ok: boolean;
  contextFiles: DurableCapabilityContextFile[];
  skills: DurableCapabilitySkill[];
  mcp: DurableCapabilityMcpStatus;
  extensions?: DurableCapabilityExtensionsStatus;
  capabilities?: DurableCapabilitiesCounts;
  reason?: string;
}

export interface ReloadDurableCapabilitiesOptions {
  cwd?: string;
  trustedCwds?: string[];
}

export interface ReloadDurableCapabilitiesResult {
  ok: boolean;
  reloaded?: boolean;
  contextFiles?: DurableCapabilityContextFile[];
  skills?: DurableCapabilitySkill[];
  mcp?: DurableCapabilityMcpStatus;
  extensions?: DurableCapabilityExtensionsStatus;
  capabilities?: DurableCapabilitiesCounts;
  reason?: string;
}

export interface DurableWorkerHealthResponse {
  ok: true;
  instanceId?: string;
  pid: number;
  uptimeSeconds: number;
  startedAt?: number;
  storage: "sqlite-wal";
  transport: "unix-socket" | "loopback-http" | "tcp-http";
  scheduling: "paused" | "running" | "closing";
  activeRuns: number;
  resumedCount: number;
  sseClients?: number;
  capabilities?: DurableCapabilitiesCounts;
}

export interface PublicDurableWorkerStatus {
  enabled: boolean;
  backend: DurableClientBackendKind;
  running: boolean;
  healthy: boolean;
  external?: boolean;
  pid: number | null;
  uptimeSeconds: number | null;
  storage: "sqlite-wal" | "json-journal";
  transport: DurableWorkerTransportKind;
  activeRuns: number;
  resumedCount: number;
  fallbackActive: boolean;
  capabilities?: DurableCapabilitiesCounts;
  reason?: string;
}

export interface DurableWorkerTaskNode {
  id: number;
  kind: string;
  conversationId: number;
  sessionId: string | null;
  cwd?: string;
  readOnly?: boolean;
  owner?: number | null;
  background?: boolean;
  abortRequested: boolean;
  status: "pending" | "running" | "waiting" | "sleeping" | "completing";
  phase?: string;
  until?: number;
  blocked?: string;
}

export interface DurableWorkerActiveSubmission {
  id: number;
  requestId: string | null;
  conversationId: number;
  sessionId: string | null;
  status: string;
  type: string;
}

export interface DurableWorkerRecentSubmission {
  requestId: string;
  submissionId: number;
  conversationId: number;
  sessionId: string;
  promptSummary?: string;
  whenBusy?: string;
  taskId?: number | null;
  status?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface DurableWorkerTaskGraph {
  ok: boolean;
  scheduling: string;
  resumedCount: number;
  activeRuns: number;
  tasks: DurableWorkerTaskNode[];
  submissions: DurableWorkerActiveSubmission[];
  recentSubmissions: DurableWorkerRecentSubmission[];
}

export interface DurableSeedEntry {
  entryId?: string;
  role: "user" | "assistant" | "toolResult";
  message: Record<string, unknown>;
}

export interface DurableToolSlot {
  callId: string;
  name: string;
  status: "pending" | "running" | "sleeping" | "waiting" | "done";
  output?: string;
  droppedBytes?: number;
  droppedLines?: number;
  details?: unknown;
  diagnostics?: Array<{ severity: "info" | "warn" | "error"; message: string; code?: string }>;
  taskId?: number;
  unoffered?: true;
  entry?: number;
}

export interface DurableNestedToolSlot {
  callId: string;
  name: string;
  status: "pending" | "running" | "sleeping" | "waiting" | "done";
  output?: string;
  droppedBytes?: number;
  droppedLines?: number;
  details?: unknown;
  diagnostics?: Array<{ severity: "info" | "warn" | "error"; message: string; code?: string }>;
  parentCallId: string;
  parentTaskId: number;
  taskId: number;
  arguments: Record<string, unknown>;
  summary?: {
    isError: boolean;
    durationMs?: number;
    usage?: unknown;
    error?: string;
  };
}

export interface DurableRunFailure {
  taskId: number;
  inputs: number[];
  reason: string;
  detail?: string;
  first?: number;
}

export interface DurableLiveState {
  run?: {
    taskId: number;
    inputs: number[];
    turns: number;
    first?: number;
    afterRun?: { tasks?: number[] };
    yield?: { answer: number; tasks: number[] };
  };
  generation?: {
    attempt: number;
    message?: Record<string, unknown>;
    retry?: { at: number; error: string };
    deferred?: { pollAt: number };
  };
  tools?: DurableToolSlot[];
  nestedTools?: DurableNestedToolSlot[];
  compactions?: Array<{
    taskId: number;
    trigger: string;
    blocking: boolean;
    attempt: number;
    retry?: { at: number; error: string };
  }>;
  compactionFailure?: {
    taskId: number;
    trigger: string;
    error: string;
  };
  runFailure?: DurableRunFailure;
}

export interface DurableEntryRecord {
  id: number;
  conversationId: number;
  kind: string;
  model?: Array<Record<string, unknown>>;
  data?: unknown;
  head?: number;
  edits?: unknown[];
  byTaskId?: number;
}

export interface DurableConversationStateResponse {
  ok: boolean;
  exists: boolean;
  sessionId: string;
  conversationId: number | null;
  active: boolean;
  live: DurableLiveState | null;
  entries: DurableEntryRecord[];
  latestEntryId: number;
  runFailure: DurableRunFailure | null;
}

export interface DurableConversationStreamView {
  sessionId: string;
  conversationId: number;
  active: boolean;
  live: DurableLiveState;
  entries: DurableEntryRecord[];
  latestEntryId: number;
  runFailure: DurableRunFailure | null;
}

export interface ReloadDurableModelsResult {
  ok: boolean;
  refreshed?: boolean;
  providers?: string[];
  error?: string | null;
  reason?: string;
}

export interface SubmitDurableTaskInput {
  sessionId: string;
  prompt: string;
  cwd?: string;
  requestId?: string;
  whenBusy?: "steer" | "followUp" | "reject";
  model?: { provider: string; modelId: string };
  thinkingLevel?: string;
  instructions?: string;
  seedEntries?: DurableSeedEntry[];
  seedWatermarkId?: string;
  deferMs?: number;
  readOnly?: boolean;
  swarmContext?: {
    swarmId: string;
    workerId: string;
    workerName: string;
    readOnly?: boolean;
    boardsDir?: string;
  };
  backendOverride?: DurableClientBackendKind;
}

export type DurableDeliveryState = "accepted" | "not_sent" | "rejected" | "unknown";

export interface DurableSubmissionStatusResponse {
  ok: boolean;
  found: boolean;
  requestId: string;
  sessionId: string | null;
  conversationId: number | null;
  submissionId: number | null;
  taskId: number | null;
  status: string | null;
  active: boolean;
  latestEntryId: number;
  settled: boolean;
  assistantText?: string;
  reason?: string;
}

export type SubmitDurableTaskResult =
  | {
      ok: true;
      fallback: false;
      backend: "pi-durable-worker";
      deliveryState: "accepted";
      fallbackAllowed: false;
      deduplicated: boolean;
      requestId: string;
      sessionId: string;
      conversationId: number;
      submissionId: number;
      taskId: number | null;
      status: string;
      baselineEntryId?: number;
      worker: PublicDurableWorkerStatus;
    }
  | {
      ok: false;
      fallback: true;
      backend: "journal-rpc";
      deliveryState: "not_sent";
      fallbackAllowed: true;
      reason: string;
      worker: PublicDurableWorkerStatus;
    }
  | {
      ok: false;
      fallback: false;
      backend: "pi-durable-worker";
      deliveryState: "rejected" | "unknown";
      fallbackAllowed: false;
      statusCode?: number;
      requestId?: string;
      reason: string;
      worker: PublicDurableWorkerStatus;
    };

export interface AbortDurableTaskInput {
  sessionId?: string;
  conversationId?: number;
  submissionId?: number;
  taskId?: number;
  submissionOnly?: boolean;
  includeBackground?: boolean;
}

export interface AbortDurableTaskResult {
  ok: boolean;
  aborted: boolean;
  workerRunning: boolean;
  submissionResult?: string | null;
  conversationAborted?: boolean;
  reason?: string;
}

export interface ResumeDurableWorkerResult {
  ok: boolean;
  scheduling?: string;
  activeRuns?: number;
  resumedCount?: number;
  reason?: string;
}

export interface DurableWorkerEventFrame {
  event: string;
  data: unknown;
}

export interface DurableWorkerEventSubscription {
  close(): void;
}

export interface DurableWorkerClientOptions {
  dataDir?: string;
  workerScriptPath?: string;
  nodeExecPath?: string;
  transport?: "auto" | "unix" | "tcp";
  env?: Record<string, string | undefined>;
  requestTimeoutMs?: number;
  startTimeoutMs?: number;
  extraWorkerEnv?: Record<string, string | undefined>;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 4_000;
const DEFAULT_START_TIMEOUT_MS = 15_000;

interface ResolvedConnectionTarget {
  transport: "unix-socket" | "loopback-http" | "tcp-http";
  socketPath?: string;
  host?: string;
  port?: number;
  token: string;
  pid?: number;
}

export function isExternalDurableWorkerMode(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.PI_WEB_DURABLE_EXTERNAL?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function isDurableWorkerBackendEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.PI_WEB_DURABLE_BACKEND?.trim().toLowerCase();
  if (!raw) return true;
  if (raw === "journal-rpc" || raw === "journal" || raw === "disabled" || raw === "off") {
    return false;
  }
  return raw === "pi-durable-worker" || raw === "worker";
}

export function resolveDurableDataDir(
  explicitDataDir?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  if (explicitDataDir && explicitDataDir.trim()) {
    return resolve(explicitDataDir.trim());
  }
  const fromEnv = env.PI_WEB_DURABLE_DATA_DIR?.trim();
  if (fromEnv) return resolve(fromEnv);
  const agentDir =
    env.PI_CODING_AGENT_DIR?.trim()
    || env.PI_AGENT_DIR?.trim()
    || join(homedir(), ".pi", "agent");
  return resolve(agentDir);
}

export function resolveDurableRuntimePaths(
  explicitDataDir?: string,
  env: Record<string, string | undefined> = process.env,
): {
  dataDir: string;
  durableDir: string;
  runtimeFile: string;
  lockFile: string;
  socketPath: string;
  dbPath: string;
} {
  const dataDir = resolveDurableDataDir(explicitDataDir, env);
  const durableDir = basename(dataDir) === "durable" ? dataDir : join(dataDir, "durable");
  return {
    dataDir,
    durableDir,
    runtimeFile: join(durableDir, "worker-runtime.json"),
    lockFile: join(durableDir, "worker.lock"),
    socketPath: env.PI_WEB_DURABLE_SOCKET_PATH?.trim()
      ? resolve(env.PI_WEB_DURABLE_SOCKET_PATH.trim())
      : join(durableDir, "worker.sock"),
    dbPath: env.PI_WEB_DURABLE_SQLITE_PATH?.trim()
      ? resolve(env.PI_WEB_DURABLE_SQLITE_PATH.trim())
      : join(durableDir, "sessions.sqlite"),
  };
}

export function resolveWorkerScriptPath(
  explicitPath?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  if (explicitPath?.trim()) {
    return resolve(explicitPath.trim());
  }
  if (env.PI_WEB_DURABLE_WORKER_SCRIPT?.trim()) {
    return resolve(env.PI_WEB_DURABLE_WORKER_SCRIPT.trim());
  }
  const candidates: string[] = [
    resolve(process.cwd(), "bin", "awp-durable-worker.mjs"),
  ];
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    candidates.push(resolve(here, "..", "bin", "awp-durable-worker.mjs"));
  } catch {
    // Bundled runtimes may omit file URLs; cwd candidate handles that.
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function sanitizeClientReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "worker_unavailable");
  const singleLine = raw.replace(/\s+/g, " ").trim();
  const scrubbed = singleLine
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/(?:\/[A-Za-z0-9._-]+){2,}/g, "[path]")
    .replace(/[A-Za-z]:\\[^\s"']+/g, "[path]");
  return scrubbed.slice(0, 160) || "worker_unavailable";
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === "127.0.0.1" || normalized === "localhost";
}

function isValidExternalHost(host: string): boolean {
  const trimmed = host.trim();
  if (!trimmed || trimmed.length > 253) return false;
  if (/[\s/?#@:\\*]/.test(trimmed)) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  const unbracketed =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;
  if (unbracketed === "0.0.0.0" || unbracketed === "::") return false;
  if (isIP(unbracketed) !== 0) return true;
  return /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(
    trimmed,
  );
}

function readRuntimeDescriptor(
  runtimeFile: string,
  allowNonLoopback = false,
): WorkerRuntimeDescriptor | null {
  if (!existsSync(runtimeFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(runtimeFile, "utf8")) as Partial<WorkerRuntimeDescriptor> & {
      transport?: string;
    };
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.token !== "string" || !parsed.token.trim()) return null;
    if (parsed.transport === "unix-socket") {
      if (typeof parsed.socketPath !== "string" || !parsed.socketPath.trim()) return null;
      return {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        instanceId: typeof parsed.instanceId === "string" ? parsed.instanceId : undefined,
        pid: typeof parsed.pid === "number" ? parsed.pid : 0,
        startedAt: typeof parsed.startedAt === "number" ? parsed.startedAt : 0,
        storage: "sqlite-wal",
        transport: "unix-socket",
        socketPath: parsed.socketPath,
        token: parsed.token,
      };
    }
    if (
      parsed.transport === "loopback-http"
      || (allowNonLoopback && (parsed.transport === "tcp-http" || parsed.transport === "http"))
    ) {
      if (
        typeof parsed.host !== "string"
        || typeof parsed.port !== "number"
        || !Number.isInteger(parsed.port)
        || parsed.port <= 0
        || parsed.port > 65535
      ) {
        return null;
      }
      const loopback = isLoopbackHost(parsed.host);
      if (!allowNonLoopback && !loopback) {
        return null;
      }
      if (allowNonLoopback && !loopback && !isValidExternalHost(parsed.host)) {
        return null;
      }
      const normalizedHost = loopback ? "127.0.0.1" : parsed.host.trim();
      return {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        instanceId: typeof parsed.instanceId === "string" ? parsed.instanceId : undefined,
        pid: typeof parsed.pid === "number" ? parsed.pid : 0,
        startedAt: typeof parsed.startedAt === "number" ? parsed.startedAt : 0,
        storage: "sqlite-wal",
        transport: loopback ? "loopback-http" : "tcp-http",
        host: normalizedHost,
        port: parsed.port,
        token: parsed.token,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function resolveConnectionTarget(
  runtimeFile: string,
  env: Record<string, string | undefined>,
): ResolvedConnectionTarget | null {
  const externalMode = isExternalDurableWorkerMode(env);
  const descriptor = readRuntimeDescriptor(runtimeFile, externalMode);
  const envToken = env.PI_WEB_DURABLE_TOKEN?.trim();

  if (externalMode) {
    const externalUrl = env.PI_WEB_DURABLE_URL?.trim();
    if (externalUrl) {
      const token = envToken || descriptor?.token;
      if (!token) return null;
      if (externalUrl.startsWith("unix://")) {
        const sock = externalUrl.slice("unix://".length).trim();
        if (sock) {
          return {
            transport: "unix-socket",
            socketPath: sock,
            token,
            pid: descriptor?.pid,
          };
        }
      } else {
        try {
          const parsed = new URL(externalUrl);
          if (
            parsed.protocol === "http:"
            && !parsed.username
            && !parsed.password
            && isValidExternalHost(parsed.hostname)
          ) {
            const port = parsed.port ? Number.parseInt(parsed.port, 10) : 80;
            if (Number.isInteger(port) && port > 0 && port <= 65535) {
              const loopback = isLoopbackHost(parsed.hostname);
              return {
                transport: loopback ? "loopback-http" : "tcp-http",
                host: loopback ? "127.0.0.1" : parsed.hostname,
                port,
                token,
                pid: descriptor?.pid,
              };
            }
          }
        } catch {
          // Ignore malformed PI_WEB_DURABLE_URL and fall back to runtime descriptor.
        }
      }
    }
  }

  const explicitEndpoint = env.PI_WEB_DURABLE_WORKER_ENDPOINT?.trim();

  if (explicitEndpoint) {
    const token = (externalMode ? envToken : undefined) || descriptor?.token;
    if (explicitEndpoint.startsWith("unix://")) {
      const sock = explicitEndpoint.slice("unix://".length);
      if (sock && token) {
        return {
          transport: "unix-socket",
          socketPath: sock,
          token,
          pid: descriptor?.pid,
        };
      }
    } else {
      try {
        const parsed = new URL(explicitEndpoint);
        const hostAllowed = externalMode
          ? isValidExternalHost(parsed.hostname)
          : isLoopbackHost(parsed.hostname);
        if (parsed.protocol === "http:" && hostAllowed && parsed.port && token) {
          const port = Number.parseInt(parsed.port, 10);
          if (Number.isInteger(port) && port > 0 && port <= 65535) {
            const loopback = isLoopbackHost(parsed.hostname);
            return {
              transport: loopback ? "loopback-http" : "tcp-http",
              host: loopback ? "127.0.0.1" : parsed.hostname,
              port,
              token,
              pid: descriptor?.pid,
            };
          }
        }
      } catch {
        // Ignore malformed endpoint; fall back to runtime descriptor.
      }
    }
  }

  if (!descriptor) return null;
  const resolvedToken = (externalMode ? envToken : undefined) || descriptor.token;
  if (descriptor.transport === "unix-socket" && descriptor.socketPath) {
    return {
      transport: "unix-socket",
      socketPath: descriptor.socketPath,
      token: resolvedToken,
      pid: descriptor.pid,
    };
  }
  if ((descriptor.transport === "loopback-http" || descriptor.transport === "tcp-http") && descriptor.port) {
    return {
      transport: descriptor.transport,
      host: descriptor.host || "127.0.0.1",
      port: descriptor.port,
      token: resolvedToken,
      pid: descriptor.pid,
    };
  }
  return null;
}

interface WorkerRequestError extends Error {
  code?: string;
  socketWritten?: boolean;
  timedOut?: boolean;
  invalidJson?: boolean;
}

const PRE_CONNECT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ENOENT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EACCES",
  "ENOTSOCK",
]);

function requestWorkerJson<T>(
  target: ResolvedConnectionTarget,
  method: "GET" | "POST",
  reqPath: string,
  body: unknown | undefined,
  timeoutMs: number,
): Promise<{ statusCode: number; data: T }> {
  return new Promise((resolveReq, rejectReq) => {
    const serialized = body !== undefined ? JSON.stringify(body) : undefined;
    const headers: Record<string, string | number> = {
      Accept: "application/json",
      Authorization: `Bearer ${target.token}`,
    };
    if (serialized !== undefined) {
      headers["Content-Type"] = "application/json; charset=utf-8";
      headers["Content-Length"] = Buffer.byteLength(serialized);
    }

    const reqOptions: http.RequestOptions =
      target.transport === "unix-socket"
        ? { socketPath: target.socketPath, path: reqPath, method, headers }
        : { host: target.host || "127.0.0.1", port: target.port, path: reqPath, method, headers };

    let settled = false;
    let socketConnected = false;
    let writeInvoked = false;
    let timedOut = false;
    let sockRef: { bytesWritten?: number; connecting?: boolean; once: (ev: string, fn: () => void) => void } | null = null;
    let initialBytes = 0;

    const hasWrittenToSocket = (): boolean =>
      socketConnected
      && (serialized === undefined
        ? writeInvoked
        : writeInvoked && (sockRef ? (sockRef.bytesWritten ?? 0) > initialBytes : true));

    const fail = (err: unknown, opts: { invalidJson?: boolean; forceWritten?: boolean } = {}) => {
      if (settled) return;
      settled = true;
      const wrapped: WorkerRequestError = err instanceof Error ? err : new Error(String(err));
      wrapped.socketWritten = opts.forceWritten ?? hasWrittenToSocket();
      if (timedOut) wrapped.timedOut = true;
      if (opts.invalidJson) wrapped.invalidJson = true;
      rejectReq(wrapped);
    };

    const req = http.request(reqOptions, (res) => {
      let ended = false;
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("error", (err) => {
        fail(err, { forceWritten: true });
      });
      res.on("close", () => {
        if (!ended) {
          fail(new Error("Durable worker IPC response closed before end"), { forceWritten: true });
        }
      });
      res.on("end", () => {
        ended = true;
        if (settled) return;
        const raw = Buffer.concat(chunks).toString("utf8");
        try {
          const parsed = raw ? (JSON.parse(raw) as T) : ({} as T);
          settled = true;
          resolveReq({ statusCode: res.statusCode ?? 0, data: parsed });
        } catch (parseErr) {
          fail(parseErr, { invalidJson: true, forceWritten: true });
        }
      });
    });

    req.on("socket", (sock) => {
      sockRef = sock;
      initialBytes = sock.bytesWritten ?? 0;
      if (!sock.connecting) {
        socketConnected = true;
      } else {
        sock.once("connect", () => {
          socketConnected = true;
        });
      }
    });

    req.setTimeout(timeoutMs, () => {
      timedOut = true;
      req.destroy(new Error("Durable worker IPC request timed out"));
    });
    req.on("error", (err) => fail(err));
    if (serialized !== undefined) {
      req.write(serialized);
    }
    writeInvoked = true;
    req.end();
  });
}

function openWorkerSseStream(
  target: ResolvedConnectionTarget,
  reqPath: string,
  onFrame: (frame: DurableWorkerEventFrame) => void,
  callbacks: { onError?: (error: Error) => void; onEnd?: () => void } = {},
): Promise<DurableWorkerEventSubscription | null> {
  const headers = {
    Accept: "text/event-stream",
    Authorization: `Bearer ${target.token}`,
  };
  const reqOptions: http.RequestOptions =
    target.transport === "unix-socket"
      ? { socketPath: target.socketPath, path: reqPath, method: "GET", headers }
      : { host: target.host || "127.0.0.1", port: target.port, path: reqPath, method: "GET", headers };

  return new Promise((resolveSub) => {
    let settled = false;
    let closed = false;
    let buffer = "";

    const req = http.request(reqOptions, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        if (!settled) {
          settled = true;
          resolveSub(null);
        }
        return;
      }

      if (!settled) {
        settled = true;
        resolveSub({
          close() {
            closed = true;
            try {
              res.destroy();
            } catch {
              // ignore
            }
            try {
              req.destroy();
            } catch {
              // ignore
            }
          },
        });
      }

      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk;
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const rawFrame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf("\n\n");

          if (!rawFrame.trim() || rawFrame.startsWith(":")) continue;
          let eventName = "message";
          const dataLines: string[] = [];
          for (const line of rawFrame.split("\n")) {
            if (line.startsWith("event:")) {
              eventName = line.slice("event:".length).trim();
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice("data:".length).trim());
            }
          }
          if (dataLines.length > 0) {
            const joined = dataLines.join("\n");
            try {
              onFrame({ event: eventName, data: JSON.parse(joined) });
            } catch {
              onFrame({ event: eventName, data: joined });
            }
          }
        }
      });

      res.on("end", () => {
        if (!closed) {
          closed = true;
          callbacks.onEnd?.();
        }
      });

      res.on("error", (err) => {
        if (!closed) {
          callbacks.onError?.(err);
        }
      });
    });

    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        resolveSub(null);
        return;
      }
      if (!closed) callbacks.onError?.(err);
    });
    req.end();
  });
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

export interface DurableWorkerClient {
  readonly dataDir: string;
  readonly durableDir: string;
  isEnabled(): boolean;
  probeHealth(): Promise<DurableWorkerHealthResponse | null>;
  getStatus(): Promise<PublicDurableWorkerStatus>;
  ensureRunning(): Promise<PublicDurableWorkerStatus>;
  ensureWorker(): Promise<PublicDurableWorkerStatus>;
  submit(input: SubmitDurableTaskInput): Promise<SubmitDurableTaskResult>;
  getSubmissionStatus(requestId: string, sessionId?: string): Promise<DurableSubmissionStatusResponse>;
  getTaskGraph(sessionId?: string): Promise<DurableWorkerTaskGraph>;
  getConversationState(
    sessionId: string,
    afterEntryId?: number,
  ): Promise<DurableConversationStateResponse | null>;
  subscribeConversationStream(
    sessionId: string,
    onView: (view: DurableConversationStreamView) => void,
    options?: {
      afterEntryId?: number;
      onError?: (error: Error) => void;
      onEnd?: () => void;
    },
  ): Promise<DurableWorkerEventSubscription | null>;
  reloadModels(): Promise<ReloadDurableModelsResult>;
  getCapabilities(cwd?: string): Promise<DurableCapabilitiesResponse | null>;
  reloadCapabilities(options?: ReloadDurableCapabilitiesOptions): Promise<ReloadDurableCapabilitiesResult>;
  abort(input: AbortDurableTaskInput): Promise<AbortDurableTaskResult>;
  resume(): Promise<ResumeDurableWorkerResult>;
  requestShutdown?: () => Promise<{ ok: boolean; reason?: string }>;
  subscribeEvents(
    onEvent: (frame: DurableWorkerEventFrame) => void,
    options?: { sessionId?: string; onError?: (error: Error) => void },
  ): Promise<DurableWorkerEventSubscription | null>;
}

const inflightEnsureByDir = new Map<string, Promise<PublicDurableWorkerStatus>>();

export function createDurableWorkerClient(
  options: DurableWorkerClientOptions = {},
): DurableWorkerClient {
  const env = options.env ?? process.env;
  const paths = resolveDurableRuntimePaths(options.dataDir, env);
  const requestTimeoutMs = Math.max(500, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
  const startTimeoutMs = Math.max(1_000, options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS);
  const nodeExecPath = options.nodeExecPath || process.execPath;

  function isEnabled(): boolean {
    return isDurableWorkerBackendEnabled(env);
  }

  function isExternalMode(): boolean {
    return isExternalDurableWorkerMode(env);
  }

  function makeDisabledStatus(): PublicDurableWorkerStatus {
    const external = isExternalMode();
    return {
      enabled: false,
      backend: "journal-rpc",
      running: false,
      healthy: false,
      ...(external ? { external: true } : {}),
      pid: null,
      uptimeSeconds: null,
      storage: "json-journal",
      transport: "none",
      activeRuns: 0,
      resumedCount: 0,
      fallbackActive: false,
      reason: "已配置回退至 journal-rpc 轨道",
    };
  }

  function makeFallbackStatus(reason: string): PublicDurableWorkerStatus {
    const external = isExternalMode();
    return {
      enabled: true,
      backend: "pi-durable-worker",
      running: false,
      healthy: false,
      ...(external ? { external: true } : {}),
      pid: null,
      uptimeSeconds: null,
      storage: "json-journal",
      transport: "none",
      activeRuns: 0,
      resumedCount: 0,
      fallbackActive: true,
      reason,
    };
  }

  function normalizeCapabilitiesCounts(raw: unknown): DurableCapabilitiesCounts | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    const toCount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
    return {
      contextFilesCount: toCount(obj.contextFilesCount),
      skillCount: toCount(obj.skillCount),
      mcpServersCount: toCount(obj.mcpServersCount),
      mcpToolCount: toCount(obj.mcpToolCount),
      extensionCount: toCount(obj.extensionCount),
      extensionToolCount: toCount(obj.extensionToolCount),
      deferredToolCount: toCount(obj.deferredToolCount),
      toolSearchEnabled: Boolean(obj.toolSearchEnabled),
    };
  }

  function toPublicHealthyStatus(health: DurableWorkerHealthResponse): PublicDurableWorkerStatus {
    const capabilities = normalizeCapabilitiesCounts(health.capabilities);
    const external = isExternalMode();
    const transport: DurableWorkerTransportKind =
      health.transport === "unix-socket"
        ? "unix-socket"
        : health.transport === "tcp-http"
          ? "tcp-http"
          : "loopback-http";
    return {
      enabled: true,
      backend: "pi-durable-worker",
      running: true,
      healthy: Boolean(health.ok),
      ...(external ? { external: true } : {}),
      pid: typeof health.pid === "number" ? health.pid : null,
      uptimeSeconds: typeof health.uptimeSeconds === "number" ? health.uptimeSeconds : 0,
      storage: "sqlite-wal",
      transport,
      activeRuns: typeof health.activeRuns === "number" ? health.activeRuns : 0,
      resumedCount: typeof health.resumedCount === "number" ? health.resumedCount : 0,
      fallbackActive: false,
      ...(capabilities ? { capabilities } : {}),
    };
  }

  async function probeHealth(): Promise<DurableWorkerHealthResponse | null> {
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) return null;
    try {
      const res = await requestWorkerJson<DurableWorkerHealthResponse>(
        target,
        "GET",
        "/health",
        undefined,
        requestTimeoutMs,
      );
      if (res.statusCode === 200 && res.data?.ok) {
        return res.data;
      }
      return null;
    } catch {
      return null;
    }
  }

  async function probeHealthWithShortRetry(budgetMs: number): Promise<DurableWorkerHealthResponse | null> {
    const first = await probeHealth();
    if (first) return first;
    const deadline = Date.now() + Math.max(0, budgetMs);
    while (Date.now() < deadline) {
      await sleepMs(100);
      const next = await probeHealth();
      if (next) return next;
    }
    return null;
  }

  async function getStatus(): Promise<PublicDurableWorkerStatus> {
    if (!isEnabled()) return makeDisabledStatus();
    const external = isExternalMode();
    const health = external
      ? await probeHealthWithShortRetry(Math.min(requestTimeoutMs, 400))
      : await probeHealth();
    if (health) return toPublicHealthyStatus(health);
    return {
      enabled: true,
      backend: "pi-durable-worker",
      running: false,
      healthy: false,
      ...(external ? { external: true } : {}),
      pid: null,
      uptimeSeconds: null,
      storage: "sqlite-wal",
      transport: "none",
      activeRuns: 0,
      resumedCount: 0,
      fallbackActive: false,
      reason: external
        ? "外部 Sidecar 容器尚未就绪或不可达"
        : "Sidecar 进程尚未启动，将在首次持久化任务或手动拉起时按需启动",
    };
  }

  async function spawnAndWait(): Promise<PublicDurableWorkerStatus> {
    if (!isEnabled()) return makeDisabledStatus();

    if (isExternalMode()) {
      // External Sidecar container mode: never spawn inside the Web container;
      // probe /health via UDS/HTTP with short retries instead of process.kill(pid, 0).
      const health = await probeHealthWithShortRetry(Math.min(startTimeoutMs, 1_500));
      if (health) return toPublicHealthyStatus(health);
      return makeFallbackStatus("外部 Sidecar 不可达，已优雅回退至 journal-rpc");
    }

    const alreadyHealthy = await probeHealth();
    if (alreadyHealthy) return toPublicHealthyStatus(alreadyHealthy);

    const scriptPath = resolveWorkerScriptPath(options.workerScriptPath, env);
    if (!existsSync(scriptPath)) {
      return makeFallbackStatus("未找到独立 Sidecar Worker 入口脚本，已回退至 journal-rpc");
    }

    const args = [scriptPath, "--data-dir", paths.dataDir];
    if (options.transport && options.transport !== "auto") {
      args.push("--transport", options.transport);
    }

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...env,
      ...(options.extraWorkerEnv ?? {}),
      PI_WEB_DURABLE_DATA_DIR: paths.dataDir,
    };

    try {
      const child = spawn(nodeExecPath, args, {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: childEnv,
      });
      child.unref();
    } catch (error) {
      return makeFallbackStatus(`Sidecar 拉起失败（${sanitizeClientReason(error)}），已回退至 journal-rpc`);
    }

    const deadline = Date.now() + startTimeoutMs;
    while (Date.now() < deadline) {
      const health = await probeHealth();
      if (health) return toPublicHealthyStatus(health);
      await sleepMs(80);
    }

    return makeFallbackStatus("Sidecar 启动超时，已优雅回退至 journal-rpc");
  }

  async function ensureRunning(): Promise<PublicDurableWorkerStatus> {
    if (!isEnabled()) return makeDisabledStatus();
    const flightKey = `${paths.durableDir}|${isExternalMode() ? (env.PI_WEB_DURABLE_URL?.trim() || "ext") : "local"}`;
    const existingFlight = inflightEnsureByDir.get(flightKey);
    if (existingFlight) return existingFlight;

    const flight = spawnAndWait().finally(() => {
      if (inflightEnsureByDir.get(flightKey) === flight) {
        inflightEnsureByDir.delete(flightKey);
      }
    });
    inflightEnsureByDir.set(flightKey, flight);
    return flight;
  }

  async function submit(input: SubmitDurableTaskInput): Promise<SubmitDurableTaskResult> {
    if (input.backendOverride === "journal-rpc" || !isEnabled()) {
      return {
        ok: false,
        fallback: true,
        backend: "journal-rpc",
        deliveryState: "not_sent",
        fallbackAllowed: true,
        reason: input.backendOverride === "journal-rpc"
          ? "调用方显式指定 journal-rpc 后端"
          : "AGENT_WEB_DURABLE_BACKEND 已设置为 journal-rpc",
        worker: makeDisabledStatus(),
      };
    }

    const status = await ensureRunning();
    if (!status.running || !status.healthy) {
      return {
        ok: false,
        fallback: true,
        backend: "journal-rpc",
        deliveryState: "not_sent",
        fallbackAllowed: true,
        reason: status.reason ?? "Sidecar 不可用，已回退至 journal-rpc",
        worker: status,
      };
    }

    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) {
      return {
        ok: false,
        fallback: true,
        backend: "journal-rpc",
        deliveryState: "not_sent",
        fallbackAllowed: true,
        reason: "Sidecar 运行态描述文件不可用，已回退至 journal-rpc",
        worker: makeFallbackStatus("Sidecar 运行态描述文件不可用"),
      };
    }

    try {
      const res = await requestWorkerJson<{
        ok?: boolean;
        deduplicated?: boolean;
        requestId?: string;
        sessionId?: string;
        conversationId?: number;
        submissionId?: number;
        taskId?: number | null;
        status?: string;
        error?: string;
      }>(
        target,
        "POST",
        "/submissions",
        {
          sessionId: input.sessionId,
          prompt: input.prompt,
          ...(input.cwd ? { cwd: input.cwd } : {}),
          ...(input.requestId ? { requestId: input.requestId } : {}),
          whenBusy: input.whenBusy ?? "followUp",
          ...(input.model ? { model: input.model } : {}),
          ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
          ...(typeof input.instructions === "string" ? { instructions: input.instructions } : {}),
          ...(Array.isArray(input.seedEntries) && input.seedEntries.length > 0
            ? { seedEntries: input.seedEntries }
            : {}),
          ...(input.seedWatermarkId ? { seedWatermarkId: input.seedWatermarkId } : {}),
          ...(typeof input.deferMs === "number" && input.deferMs > 0 ? { deferMs: input.deferMs } : {}),
          ...(input.readOnly === true ? { readOnly: true } : {}),
          ...(input.swarmContext ? { swarmContext: input.swarmContext } : {}),
        },
        requestTimeoutMs,
      );

      if (res.statusCode >= 200 && res.statusCode < 300 && res.data?.ok) {
        const refreshed = (await probeHealth()) ?? null;
        return {
          ok: true,
          fallback: false,
          backend: "pi-durable-worker",
          deliveryState: "accepted",
          fallbackAllowed: false,
          deduplicated: Boolean(res.data.deduplicated),
          requestId: String(res.data.requestId ?? input.requestId ?? ""),
          sessionId: String(res.data.sessionId ?? input.sessionId),
          conversationId: Number(res.data.conversationId ?? 1),
          submissionId: Number(res.data.submissionId ?? 0),
          taskId: typeof res.data.taskId === "number" ? res.data.taskId : null,
          status: String(res.data.status ?? "queued"),
          ...(typeof (res.data as { baselineEntryId?: unknown }).baselineEntryId === "number"
            ? { baselineEntryId: (res.data as { baselineEntryId: number }).baselineEntryId }
            : {}),
          worker: refreshed ? toPublicHealthyStatus(refreshed) : status,
        };
      }

      const errReason = sanitizeClientReason(res.data?.error ?? `HTTP ${res.statusCode}`);
      if (res.statusCode >= 400 && res.statusCode < 500) {
        return {
          ok: false,
          fallback: false,
          backend: "pi-durable-worker",
          deliveryState: "rejected",
          fallbackAllowed: false,
          statusCode: res.statusCode,
          ...(input.requestId ? { requestId: input.requestId } : {}),
          reason: `Sidecar 拒绝了任务提交（${errReason}）`,
          worker: status,
        };
      }

      return {
        ok: false,
        fallback: false,
        backend: "pi-durable-worker",
        deliveryState: "unknown",
        fallbackAllowed: false,
        statusCode: res.statusCode,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        reason: `Sidecar 交付结果未知（${errReason}）`,
        worker: status,
      };
    } catch (error) {
      const reqErr = error as WorkerRequestError;
      const errReason = sanitizeClientReason(error);
      const errCode = typeof reqErr?.code === "string" ? reqErr.code : "";
      const isPreConnectNotSent =
        reqErr?.socketWritten === false
        && !reqErr?.timedOut
        && !reqErr?.invalidJson
        && PRE_CONNECT_ERROR_CODES.has(errCode);

      if (isPreConnectNotSent) {
        return {
          ok: false,
          fallback: true,
          backend: "journal-rpc",
          deliveryState: "not_sent",
          fallbackAllowed: true,
          reason: `Sidecar 连接未建立（${errReason}），已回退至 journal-rpc`,
          worker: makeFallbackStatus(errReason),
        };
      }

      return {
        ok: false,
        fallback: false,
        backend: "pi-durable-worker",
        deliveryState: "unknown",
        fallbackAllowed: false,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        reason: `Sidecar 交付状态未知（${errReason}）`,
        worker: status,
      };
    }
  }

  async function getSubmissionStatus(
    requestId: string,
    sessionId?: string,
  ): Promise<DurableSubmissionStatusResponse> {
    const trimmedReqId = requestId.trim();
    const empty = (reason?: string): DurableSubmissionStatusResponse => ({
      ok: false,
      found: false,
      requestId: trimmedReqId,
      sessionId: sessionId ?? null,
      conversationId: null,
      submissionId: null,
      taskId: null,
      status: null,
      active: false,
      latestEntryId: 0,
      settled: false,
      ...(reason ? { reason } : {}),
    });
    if (!trimmedReqId) return empty("requestId 不能为空");
    if (!isEnabled()) return empty("Sidecar 后端已禁用");
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) return empty("Sidecar 运行态描述文件不可用");
    const params = new URLSearchParams({ requestId: trimmedReqId });
    if (sessionId?.trim()) params.set("sessionId", sessionId.trim());
    try {
      const res = await requestWorkerJson<Partial<DurableSubmissionStatusResponse> & { error?: string }>(
        target,
        "GET",
        `/submissions/status?${params.toString()}`,
        undefined,
        requestTimeoutMs,
      );
      if (res.statusCode === 200 && res.data?.ok) {
        return {
          ok: true,
          found: Boolean(res.data.found),
          requestId: String(res.data.requestId ?? trimmedReqId),
          sessionId: typeof res.data.sessionId === "string" ? res.data.sessionId : (sessionId ?? null),
          conversationId: typeof res.data.conversationId === "number" ? res.data.conversationId : null,
          submissionId: typeof res.data.submissionId === "number" ? res.data.submissionId : null,
          taskId: typeof res.data.taskId === "number" ? res.data.taskId : null,
          status: typeof res.data.status === "string" ? res.data.status : null,
          active: Boolean(res.data.active),
          latestEntryId: typeof res.data.latestEntryId === "number" ? res.data.latestEntryId : 0,
          settled: Boolean(res.data.settled),
          ...(typeof res.data.assistantText === "string" && res.data.assistantText
            ? { assistantText: res.data.assistantText }
            : {}),
        };
      }
      return empty(sanitizeClientReason(res.data?.error ?? `HTTP ${res.statusCode}`));
    } catch (error) {
      return empty(sanitizeClientReason(error));
    }
  }

  async function getTaskGraph(sessionId?: string): Promise<DurableWorkerTaskGraph> {
    const empty: DurableWorkerTaskGraph = {
      ok: false,
      scheduling: "stopped",
      resumedCount: 0,
      activeRuns: 0,
      tasks: [],
      submissions: [],
      recentSubmissions: [],
    };
    if (!isEnabled()) return empty;
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) return empty;
    const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
    try {
      const res = await requestWorkerJson<DurableWorkerTaskGraph>(
        target,
        "GET",
        `/task-graph${query}`,
        undefined,
        requestTimeoutMs,
      );
      if (res.statusCode === 200 && res.data?.ok) {
        return {
          ok: true,
          scheduling: String(res.data.scheduling ?? "running"),
          resumedCount: Number(res.data.resumedCount ?? 0),
          activeRuns: Number(res.data.activeRuns ?? 0),
          tasks: Array.isArray(res.data.tasks) ? res.data.tasks : [],
          submissions: Array.isArray(res.data.submissions) ? res.data.submissions : [],
          recentSubmissions: Array.isArray(res.data.recentSubmissions) ? res.data.recentSubmissions : [],
        };
      }
      return empty;
    } catch {
      return empty;
    }
  }

  async function getConversationState(
    sessionId: string,
    afterEntryId = 0,
  ): Promise<DurableConversationStateResponse | null> {
    if (!isEnabled()) return null;
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) return null;
    const params = new URLSearchParams({ sessionId });
    if (afterEntryId > 0) params.set("afterEntryId", String(afterEntryId));
    try {
      const res = await requestWorkerJson<DurableConversationStateResponse>(
        target,
        "GET",
        `/conversations/state?${params.toString()}`,
        undefined,
        requestTimeoutMs,
      );
      if (res.statusCode === 200 && res.data?.ok) {
        return res.data;
      }
      return null;
    } catch {
      return null;
    }
  }

  async function subscribeConversationStream(
    sessionId: string,
    onView: (view: DurableConversationStreamView) => void,
    subOptions: {
      afterEntryId?: number;
      onError?: (error: Error) => void;
      onEnd?: () => void;
    } = {},
  ): Promise<DurableWorkerEventSubscription | null> {
    if (!isEnabled()) return null;
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) return null;

    const params = new URLSearchParams({ sessionId });
    if (typeof subOptions.afterEntryId === "number" && subOptions.afterEntryId > 0) {
      params.set("afterEntryId", String(subOptions.afterEntryId));
    }

    return openWorkerSseStream(
      target,
      `/conversations/stream?${params.toString()}`,
      (frame) => {
        if (frame.event === "view" && frame.data && typeof frame.data === "object") {
          onView(frame.data as DurableConversationStreamView);
        } else if (frame.event === "error") {
          const msg =
            frame.data && typeof frame.data === "object" && "message" in frame.data
              ? String((frame.data as { message?: unknown }).message ?? "stream_error")
              : "stream_error";
          subOptions.onError?.(new Error(msg));
        }
      },
      {
        onError: subOptions.onError,
        onEnd: subOptions.onEnd,
      },
    );
  }

  async function getCapabilities(cwd?: string): Promise<DurableCapabilitiesResponse | null> {
    if (!isEnabled()) return null;
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) return null;
    const query = typeof cwd === "string" && cwd.trim()
      ? `?cwd=${encodeURIComponent(cwd.trim())}`
      : "";
    try {
      const res = await requestWorkerJson<DurableCapabilitiesResponse>(
        target,
        "GET",
        `/capabilities${query}`,
        undefined,
        requestTimeoutMs,
      );
      if (res.statusCode === 200 && res.data?.ok) {
        return res.data;
      }
      return null;
    } catch {
      return null;
    }
  }

  async function reloadCapabilities(
    reloadOptions: ReloadDurableCapabilitiesOptions = {},
  ): Promise<ReloadDurableCapabilitiesResult> {
    if (!isEnabled()) {
      return { ok: false, reason: "Sidecar 后端已禁用" };
    }
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) {
      return { ok: false, reason: "Sidecar 运行态描述文件不可用" };
    }
    try {
      const res = await requestWorkerJson<ReloadDurableCapabilitiesResult>(
        target,
        "POST",
        "/reload-capabilities",
        {
          ...(typeof reloadOptions.cwd === "string" && reloadOptions.cwd.trim()
            ? { cwd: reloadOptions.cwd.trim() }
            : {}),
          ...(Array.isArray(reloadOptions.trustedCwds) && reloadOptions.trustedCwds.length > 0
            ? { trustedCwds: reloadOptions.trustedCwds }
            : {}),
        },
        requestTimeoutMs,
      );
      if (res.statusCode >= 200 && res.statusCode < 300 && res.data?.ok) {
        return res.data;
      }
      return {
        ok: false,
        reason: sanitizeClientReason((res.data as { error?: unknown })?.error ?? `HTTP ${res.statusCode}`),
      };
    } catch (error) {
      return { ok: false, reason: sanitizeClientReason(error) };
    }
  }

  async function reloadModels(): Promise<ReloadDurableModelsResult> {
    if (!isEnabled()) {
      return { ok: false, reason: "Sidecar 后端已禁用" };
    }
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) {
      return { ok: false, reason: "Sidecar 运行态描述文件不可用" };
    }
    try {
      const res = await requestWorkerJson<ReloadDurableModelsResult>(
        target,
        "POST",
        "/reload-models",
        {},
        requestTimeoutMs,
      );
      if (res.statusCode >= 200 && res.statusCode < 300 && res.data?.ok) {
        return res.data;
      }
      return { ok: false, reason: sanitizeClientReason((res.data as { error?: unknown })?.error ?? `HTTP ${res.statusCode}`) };
    } catch (error) {
      return { ok: false, reason: sanitizeClientReason(error) };
    }
  }

  async function abort(input: AbortDurableTaskInput): Promise<AbortDurableTaskResult> {
    if (!isEnabled()) {
      return { ok: true, aborted: false, workerRunning: false };
    }
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) {
      return { ok: true, aborted: false, workerRunning: false };
    }
    try {
      const res = await requestWorkerJson<{
        ok?: boolean;
        aborted?: boolean;
        submissionResult?: string | null;
        conversationAborted?: boolean;
        error?: string;
      }>(
        target,
        "POST",
        "/abort",
        input,
        requestTimeoutMs,
      );
      if (res.statusCode >= 200 && res.statusCode < 300 && res.data?.ok) {
        return {
          ok: true,
          aborted: Boolean(res.data.aborted),
          workerRunning: true,
          submissionResult: typeof res.data.submissionResult === "string" ? res.data.submissionResult : null,
          conversationAborted: Boolean(res.data.conversationAborted),
        };
      }
      return {
        ok: false,
        aborted: false,
        workerRunning: true,
        reason: sanitizeClientReason(res.data?.error ?? `HTTP ${res.statusCode}`),
      };
    } catch (error) {
      return {
        ok: false,
        aborted: false,
        workerRunning: false,
        reason: sanitizeClientReason(error),
      };
    }
  }

  async function resume(): Promise<ResumeDurableWorkerResult> {
    if (!isEnabled()) {
      return { ok: false, reason: "Sidecar 后端已禁用" };
    }
    const status = await ensureRunning();
    if (!status.running || !status.healthy) {
      return { ok: false, reason: status.reason ?? "Sidecar 未就绪" };
    }
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) return { ok: false, reason: "Sidecar 运行态描述文件不可用" };
    try {
      const res = await requestWorkerJson<{
        ok?: boolean;
        scheduling?: string;
        activeRuns?: number;
        resumedCount?: number;
        error?: string;
      }>(target, "POST", "/resume", {}, requestTimeoutMs);
      if (res.statusCode === 200 && res.data?.ok) {
        return {
          ok: true,
          scheduling: res.data.scheduling,
          activeRuns: res.data.activeRuns,
          resumedCount: res.data.resumedCount,
        };
      }
      return { ok: false, reason: sanitizeClientReason(res.data?.error ?? `HTTP ${res.statusCode}`) };
    } catch (error) {
      return { ok: false, reason: sanitizeClientReason(error) };
    }
  }

  async function requestShutdown(): Promise<{ ok: boolean; reason?: string }> {
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) return { ok: false, reason: "Sidecar 运行态描述文件不可用" };
    try {
      const res = await requestWorkerJson<{ ok?: boolean; error?: string }>(
        target,
        "POST",
        "/shutdown",
        {},
        requestTimeoutMs,
      );
      if (res.statusCode === 200 && res.data?.ok) {
        return { ok: true };
      }
      return { ok: false, reason: sanitizeClientReason(res.data?.error ?? `HTTP ${res.statusCode}`) };
    } catch (error) {
      return { ok: false, reason: sanitizeClientReason(error) };
    }
  }

  async function subscribeEvents(
    onEvent: (frame: DurableWorkerEventFrame) => void,
    subOptions: { sessionId?: string; onError?: (error: Error) => void } = {},
  ): Promise<DurableWorkerEventSubscription | null> {
    if (!isEnabled()) return null;
    const target = resolveConnectionTarget(paths.runtimeFile, env);
    if (!target) return null;

    const query = subOptions.sessionId
      ? `?sessionId=${encodeURIComponent(subOptions.sessionId)}`
      : "";
    return openWorkerSseStream(target, `/events${query}`, onEvent, {
      onError: subOptions.onError,
    });
  }

  return {
    dataDir: paths.dataDir,
    durableDir: paths.durableDir,
    isEnabled,
    probeHealth,
    getStatus,
    ensureRunning,
    ensureWorker: ensureRunning,
    submit,
    getSubmissionStatus,
    getTaskGraph,
    getConversationState,
    subscribeConversationStream,
    reloadModels,
    getCapabilities,
    reloadCapabilities,
    abort,
    resume,
    requestShutdown,
    subscribeEvents,
  };
}

declare global {
  var __piDurableWorkerClient: DurableWorkerClient | undefined;
}

export function getDurableWorkerClient(
  options?: DurableWorkerClientOptions,
): DurableWorkerClient {
  if (
    options
    && (options.dataDir
      || options.workerScriptPath
      || options.nodeExecPath
      || options.transport
      || options.env
      || options.requestTimeoutMs
      || options.startTimeoutMs
      || options.extraWorkerEnv)
  ) {
    return createDurableWorkerClient(options);
  }
  if (!globalThis.__piDurableWorkerClient) {
    globalThis.__piDurableWorkerClient = createDurableWorkerClient();
  }
  return globalThis.__piDurableWorkerClient;
}

export function resetDurableWorkerClientForTests(): void {
  globalThis.__piDurableWorkerClient = undefined;
}
