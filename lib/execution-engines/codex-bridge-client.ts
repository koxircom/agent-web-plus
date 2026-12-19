import { bridgeSafetyGateReason } from "./codex-bridge-safety-gate";
import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { appendConnectionDiagnostic, currentConnectionDiagnosticContext } from "../connection-diagnostics-server";
import { CONNECTION_TRACE_HEADER, connectionErrorFields, connectionFailureReason, diagnosticRoute, sessionIdFromDiagnosticUrl } from "../connection-diagnostics";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readCodexConnectionRegistry, LEGACY_CODEX_CONNECTION_ID } from "../codex-connection-registry";
import { readExecutionEngineSettings } from "../execution-engine-settings";

type Connection = {
  signature: string;
  cookie: string;
  csrf: string;
  generation: number;
  registryRevision?: number;
  flight?: Promise<void>;
};
type BridgeCodexConfig = { enabled: boolean; url: string; username: string; password: string };
type ResolvedBridgeConnection = {
  connectionId?: string;
  cacheKey: string;
  explicit: boolean;
  registryRevision?: number;
  config: BridgeCodexConfig;
};

export interface CodexBridgeRequestOptions {
  bytes?: Uint8Array;
  contentType?: string;
  timeout?: number;
  signal?: AbortSignal;
  connectionId?: string;
  connectionIdentity?: string;
}

const key = Symbol.for("pi-web.codex-bridge-connection");
const stateMapKey = Symbol.for("pi-web.codex-bridge-connections");
const globals = globalThis as unknown as Record<symbol, unknown>;

function connectionStateMap(): Map<string, Connection> {
  const stored = globals[stateMapKey];
  if (stored instanceof Map) return stored as Map<string, Connection>;
  const created = new Map<string, Connection>();
  globals[stateMapKey] = created;
  return created;
}

function invalidConnectionError(message: string): CodexBridgeError {
  return new CodexBridgeError(message, 409, "codex_connection_required");
}

function staleConnectionError(message: string): CodexBridgeError {
  return new CodexBridgeError(message, 409, "codex_session_refresh");
}

function isValidConnectionId(id: unknown): id is string {
  return id === LEGACY_CODEX_CONNECTION_ID
    || (typeof id === "string" && /^cc_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id));
}

async function resolveBridgeConnection(connectionId?: string): Promise<ResolvedBridgeConnection> {
  if (connectionId === undefined) {
    const config = (await readExecutionEngineSettings()).codex;
    return { cacheKey: "legacy", explicit: false, config };
  }
  if (!isValidConnectionId(connectionId)) throw invalidConnectionError("Codex 连接标识格式不正确");
  const registry = await readCodexConnectionRegistry();
  const connection = registry.connections.find((item) => item.id === connectionId);
  if (!connection || !connection.enabled || !connection.url) {
    throw invalidConnectionError("指定 Codex 连接不存在、已停用或尚未配置");
  }
  const cacheKey = connectionId === LEGACY_CODEX_CONNECTION_ID
    ? "legacy"
    : getAgentDir() + "::" + connectionId;
  return {
    connectionId,
    cacheKey,
    explicit: true,
    registryRevision: registry.revision,
    config: {
      enabled: connection.enabled,
      url: connection.url,
      username: connection.username,
      password: connection.password,
    },
  };
}

function stateForConnection(resolved: ResolvedBridgeConnection, signature: string): Connection {
  if (!resolved.explicit) {
    let state = globals[key] as Connection | undefined;
    if (!state || state.signature !== signature) {
      state = { signature, cookie: "", csrf: "", generation: 0 };
      globals[key] = state;
    }
    return state;
  }

  if (resolved.cacheKey === "legacy") {
    let state = globals[key] as Connection | undefined;
    if (state && state.signature === signature) {
      state.registryRevision = Math.max(state.registryRevision ?? 0, resolved.registryRevision ?? 0);
      return state;
    }
    if (state && (state.registryRevision ?? 0) > (resolved.registryRevision ?? 0)) {
      throw staleConnectionError("Codex 连接配置已变化，请重新读取后重试");
    }
    state = {
      signature,
      cookie: "",
      csrf: "",
      generation: 0,
      registryRevision: resolved.registryRevision,
    };
    globals[key] = state;
    return state;
  }

  const states = connectionStateMap();
  const existing = states.get(resolved.cacheKey);
  const revision = resolved.registryRevision ?? 0;
  if (existing && existing.signature === signature) {
    existing.registryRevision = Math.max(existing.registryRevision ?? 0, revision);
    return existing;
  }
  if (existing && revision < (existing.registryRevision ?? 0)) {
    throw staleConnectionError("Codex 连接配置已变化，请重新读取后重试");
  }

  const state: Connection = {
    signature,
    cookie: "",
    csrf: "",
    generation: 0,
    registryRevision: revision,
  };
  states.set(resolved.cacheKey, state);
  return state;
}

async function assertCurrentConnectionState(resolved: ResolvedBridgeConnection, state: Connection): Promise<void> {
  if (!resolved.explicit || !resolved.connectionId) return;
  const cachedState = () => resolved.cacheKey === "legacy"
    ? globals[key] as Connection | undefined
    : connectionStateMap().get(resolved.cacheKey);
  if (cachedState() !== state) throw staleConnectionError("Codex 连接凭据已变化，请重新打开会话");

  let registry;
  try {
    registry = await readCodexConnectionRegistry();
  } catch {
    throw new CodexBridgeError("无法核验 Codex 连接配置，请重新读取后重试", 503, "codex_connection_required");
  }
  const current = registry.connections.find((item) => item.id === resolved.connectionId);
  if (!current || !current.enabled || !current.url) {
    throw staleConnectionError("Codex 连接已停用或删除，请重新打开会话");
  }
  const currentConfig = {
    enabled: current.enabled,
    url: current.url,
    username: current.username,
    password: current.password,
  };
  const currentSignature = createHash("sha256").update(JSON.stringify(currentConfig)).digest("hex");
  if (currentSignature !== state.signature) {
    throw staleConnectionError("Codex 连接凭据或地址已变化，请重新打开会话");
  }
  if (cachedState() !== state) throw staleConnectionError("Codex 连接凭据已变化，请重新打开会话");
  state.registryRevision = Math.max(state.registryRevision ?? 0, registry.revision);
}

function waitForSharedFlight(flight: Promise<void>, signal?: AbortSignal) {
  if (!signal) return flight;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    flight.then(() => { cleanup(); resolve(); }, error => { cleanup(); reject(error); });
  });
}

export class CodexBridgeError extends Error {
  constructor(message: string, public readonly status = 502, public readonly code?: string, public readonly dispatched?: boolean,
    public readonly retryable = status >= 500 || status === 408 || status === 429) { super(message); }
}
export async function codexBridgeRequest(path: string, body?: unknown, options?: CodexBridgeRequestOptions) {
  if (!path.startsWith("/api/") || path.includes("\\")) throw new Error("无效 Codex 服务路径");
  const resolved = await resolveBridgeConnection(options?.connectionId);
  const config = resolved.config;
  if (!config.enabled || !config.url) throw new CodexBridgeError("Codex 引擎尚未启用或配置", 409, "codex_connection_required");
  const signature = createHash("sha256").update(JSON.stringify(config)).digest("hex");
  if (options?.connectionIdentity && options.connectionIdentity !== signature) throw new CodexBridgeError("执行端配置已改变，请重新打开会话", 409, "codex_session_refresh");
  const assertSafetyGate = () => {
    const reason = bridgeSafetyGateReason(resolved.connectionId, config.url);
    if (reason) throw new CodexBridgeError(
      reason === "blocked" ? "此 Codex 连接已暂停访问以防止意外执行；本次请求未发送。请勿重试结果未确认的操作。"
        : "Codex 安全暂停配置无效，已阻止发送请求。",
      409, "codex_safety_paused", false, false);
  };
  assertSafetyGate();
  const target = stateForConnection(resolved, signature);
  const endpoint = config.url;
  const origin = new URL(endpoint).origin;
  const request = async (
    route: string,
    value?: unknown,
    binary?: Uint8Array,
    requestSignal: AbortSignal | null | undefined = options?.signal,
    timeout = options?.timeout ?? (route.includes("/changes?") ? 20000 : route.includes("/settings") ? 15000 : 10000),
  ) => {
    const headers: Record<string, string> = { Origin: origin };
    const parent = currentConnectionDiagnosticContext();
    const traceId = parent?.traceId ?? randomUUID();
    headers[CONNECTION_TRACE_HEADER] = traceId;
    const started = performance.now();
    const logFailure = (error: unknown, status?: number, cancelled = false) => appendConnectionDiagnostic({
      version: 1, at: new Date().toISOString(), source: "bridge", event: "failure", operation: "upstream", engine: "codex", traceId,
      sessionId: parent?.sessionId ?? sessionIdFromDiagnosticUrl(route), route: diagnosticRoute(route), status,
      reason: cancelled ? "request_cancelled" : connectionFailureReason(error, status),
      durationMs: performance.now() - started, timeoutMs: timeout, ...connectionErrorFields(error),
    });
    if (target.cookie) headers.Cookie = target.cookie;
    if (value !== undefined || binary) {
      headers["Content-Type"] = binary ? options?.contentType || "application/octet-stream" : "application/json";
      if (target.csrf) headers["X-CSRF-Token"] = target.csrf;
    }
    assertSafetyGate(); // Recheck after asynchronous authentication waits; preserve non-retryable refusal.
    try {
      const response = await fetch(endpoint + route, {
        method: value !== undefined || binary ? "POST" : "GET", headers,
        body: binary ? Buffer.from(binary) : value !== undefined ? JSON.stringify(value) : undefined,
        cache: "no-store", redirect: "error", signal: requestSignal ? AbortSignal.any([requestSignal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
      });
      if (!response.ok) logFailure(null, response.status);
      return response;
    } catch (error) {
      if (requestSignal?.aborted) { logFailure(error, 499, true); throw requestSignal.reason ?? error; }
      const isTimeout = error instanceof Error && (error.name === "TimeoutError" || (error.name === "AbortError" && !requestSignal?.aborted));
      logFailure(error, isTimeout ? 504 : 502);
      if (isTimeout) {
        if (value !== undefined || binary) {
          throw new CodexBridgeError(
            "Codex 操作响应超时，当前设置未在时限内确认生效；写操作未自动重发，请刷新核对",
            504,
            "codex_timeout",
            undefined,
            false,
          );
        }
        throw new CodexBridgeError("Codex 请求响应超时，请稍后刷新重试", 504, "codex_timeout", undefined, true);
      }
      throw new CodexBridgeError("Codex 执行端暂时不可达；Pi 引擎可继续使用", 502, "codex_connection_required", undefined, true);
    }
  };
  const authenticate = async () => {
    if (target.csrf) return;
    if (options?.signal?.aborted) {
      throw options.signal.reason ?? new DOMException("The operation was aborted", "AbortError");
    }
    if (!target.flight) {
      const flightPromise = (async () => {
        let nextCookie = "";
        {
          const response = await request("/api/login", { username: config.username, password: config.password }, undefined, null, 10000);
          if (!response.ok) throw new CodexBridgeError("Codex 服务登录失败，请检查连接配置", response.status, "codex_connection_required");
          nextCookie = response.headers.getSetCookie().map(v => v.split(";", 1)[0]).join("; ");
        }
        const prevCookie = target.cookie;
        target.cookie = nextCookie;
        try {
          const response = await request("/api/auth", undefined, undefined, null, 10000);
          if (!response.ok) throw new CodexBridgeError("无法核对 Codex 服务认证", response.status, "codex_connection_required");
          const auth = await response.json();
          if (auth.authenticated === false) throw new CodexBridgeError("Codex 服务需要有效认证", 401, "codex_connection_required");
          target.csrf = auth.csrf || "anonymous";
          target.generation++;
        } catch (authError) {
          if (target.cookie === nextCookie) target.cookie = prevCookie;
          throw authError;
        }
      })().finally(() => { target.flight = undefined; });
      // Prevent unhandled rejection when the only waiter aborts before rejection settles.
      void flightPromise.catch(() => {});
      target.flight = flightPromise;
    }
    await waitForSharedFlight(target.flight, options?.signal);
  };
  await authenticate();
  // This locked reread fences changes made while login was in flight. The
  // config check and network dispatch are not atomic, so a smaller dispatch
  // window remains without holding the shared state lock across network I/O.
  await assertCurrentConnectionState(resolved, target);
  let generation = target.generation;
  let response = await request(path, body, options?.bytes);
  if (response.status === 401) {
    // A late response using the old cookie must not invalidate a newer login.
    if (target.generation === generation && !target.flight) { target.csrf = ""; target.cookie = ""; }
    // Read-only requests may reauthenticate once. Writes keep their original
    // receipt/uncertainty contract and are never replayed by this transport.
    if (body === undefined && !options?.bytes) {
      await response.body?.cancel();
      await authenticate();
      await assertCurrentConnectionState(resolved, target);
      generation = target.generation;
      response = await request(path);
    }
  }
  if (!response.ok) {
    if (response.status === 401 && target.generation === generation && !target.flight) { target.csrf = ""; target.cookie = ""; }
    const result = await response.json().catch(() => ({}));
    throw new CodexBridgeError(result.error || "Codex 服务未完成操作", response.status, result.code, result.dispatched,
      response.status >= 500 || response.status === 408 || response.status === 429);
  }
  return response;
}
export async function codexBridgeConnectionIdentity(connectionId: string): Promise<string> {
  const { config } = await resolveBridgeConnection(connectionId);
  return createHash("sha256").update(JSON.stringify(config)).digest("hex");
}

// JSON schemas are validated by the native connector; consumers narrow each response.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function codexBridgeJson(path: string, body?: unknown, options?: Pick<CodexBridgeRequestOptions, "connectionId" | "connectionIdentity" | "timeout" | "signal">): Promise<any> {
  return (await codexBridgeRequest(path, body, options)).json();
}
