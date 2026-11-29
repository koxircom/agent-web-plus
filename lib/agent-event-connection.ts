import { beginConnectionAttempt } from "./connection-diagnostics-client.ts";
import type { AgentEventLike } from "./agent-event-wire";
import type { DebugEventConnectionSnapshot, DebugStreamCloseReason } from "./debug-types";

export interface AgentEventSourceLike {
  readonly readyState: number;
  onmessage: ((event: MessageEvent<string>) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

export type AgentEventConnectionStatus = "ready_timeout" | "startup_error" | "closed";

export class AgentEventConnectionError extends Error {
  constructor(public readonly status: AgentEventConnectionStatus, message?: string) {
    super(message ?? (
      status === "ready_timeout"
        ? "连接会话超时，正在恢复连接。"
        : "会话连接已断开，正在恢复连接。"
    ));
    this.name = "AgentEventConnectionError";
  }
}

type Attempt = {
  promise: Promise<void>;
  ready: boolean;
  succeed(): void;
  fail(error: AgentEventConnectionError): void;
};

type Connection = {
  sessionId: string;
  source: AgentEventSourceLike;
  attempt: Attempt;
  diagnostic: ReturnType<typeof beginConnectionAttempt>;
  openedAt: number;
  connectedAt: number | null;
  lastSeenAt: number | null;
  lastHeartbeatAt: number | null;
  events: number;
};

type FailReason = NonNullable<DebugEventConnectionSnapshot["lastError"]>["reason"];

export interface AgentEventConnectionOptions {
  createSource(sessionId: string): AgentEventSourceLike;
  onEvent(event: AgentEventLike, sessionId: string): void;
  shouldMaintain(sessionId: string): boolean;
  readinessTimeoutMs: number;
  reconnectDelayMs: number;
  heartbeatTimeoutMs?: number;
  onUnexpectedError?(error: unknown): void;
}

const EVENT_SOURCE_OPEN = 1;

/** Owns the EventSource, agent-readiness handshake, and passive reconnect. */
export class AgentEventConnection {
  private current: Connection | null = null;
  private retry: { sessionId: string; timer: ReturnType<typeof setTimeout>; dueAt: number } | null = null;
  private retryGeneration = 0;
  private retryAttempts = 0;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private opens = 0;
  private retries = 0;
  private lastError: DebugEventConnectionSnapshot["lastError"] = null;
  private lastClose: DebugEventConnectionSnapshot["lastClose"] = null;

  constructor(private readonly options: AgentEventConnectionOptions) {}

  close(reason?: DebugStreamCloseReason): void {
    const openError = this.lastError !== null && !(this.lastClose && this.lastClose.at >= this.lastError.at);
    if (this.current || this.retry || openError) this.lastClose = { reason: reason ?? null, at: Date.now() };
    this.stopRetrying();
    if (this.current) this.discard(this.current, new AgentEventConnectionError("closed"));
  }

  snapshot(): DebugEventConnectionSnapshot {
    const connection = this.current;
    const retry = this.retry;
    return {
      sessionId: connection?.sessionId ?? retry?.sessionId ?? null,
      state: connection ? (connection.attempt.ready ? "connected" : "connecting") : retry ? "retrying" : "idle",
      readyState: connection ? connection.source.readyState : null,
      openedAt: connection?.openedAt ?? null,
      connectedAt: connection?.connectedAt ?? null,
      lastSeenAt: connection?.lastSeenAt ?? null,
      lastHeartbeatAt: connection?.lastHeartbeatAt ?? null,
      events: connection?.events ?? 0,
      opens: this.opens,
      retries: this.retries,
      retryDueAt: retry?.dueAt ?? null,
      watchdogArmed: this.heartbeatTimer !== null,
      staleAfterMs: this.options.heartbeatTimeoutMs ?? null,
      lastError: this.lastError ? { ...this.lastError } : null,
      lastClose: this.lastClose ? { ...this.lastClose } : null,
    };
  }

  maintain(sessionId: string): void {
    if (!this.options.shouldMaintain(sessionId)) return;
    const retryGeneration = this.retryGeneration;
    void this.ensureConnected(sessionId).catch((error) => {
      if (retryGeneration !== this.retryGeneration) return;
      if (error instanceof AgentEventConnectionError) {
        if (error.status === "startup_error") this.stopRetrying();
        else this.scheduleRetry(sessionId);
      } else {
        this.options.onUnexpectedError?.(error);
      }
    });
  }

  async ensureConnected(sessionId: string): Promise<void> {
    while (true) {
      let connection = this.current;
      if (!connection || connection.sessionId !== sessionId) {
        connection = this.open(sessionId);
      } else if (
        connection.attempt.ready
        && connection.source.readyState === EVENT_SOURCE_OPEN
      ) {
        return;
      }

      await connection.attempt.promise;
      if (this.current !== connection) {
        if (this.current?.sessionId === sessionId) continue;
        throw new AgentEventConnectionError("closed");
      }
      if (connection.source.readyState === EVENT_SOURCE_OPEN) return;

      // A once-ready EventSource may otherwise remain CONNECTING indefinitely.
      this.lastClose = { reason: "stuck", at: Date.now() };
      this.discard(connection, new AgentEventConnectionError("closed"));
    }
  }

  private open(sessionId: string): Connection {
    if (this.current) {
      this.lastClose = { reason: "replaced", at: Date.now() };
      this.discard(this.current, new AgentEventConnectionError("closed"));
    }

    const diagnostic = beginConnectionAttempt({ operation: "session_handshake", url: `/api/agent/${encodeURIComponent(sessionId)}/events`,
      sessionId, engine: sessionId.startsWith("codex:") ? "codex" : "pi", timeoutMs: this.options.readinessTimeoutMs });
    let source: AgentEventSourceLike;
    try {
      source = this.options.createSource(sessionId);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.lastError = { reason: "error", message: msg, at: Date.now() };
      diagnostic.fail(error);
      throw new AgentEventConnectionError("closed", msg);
    }
    this.opens += 1;

    let settled = false;
    let resolve!: () => void;
    let reject!: (error: AgentEventConnectionError) => void;
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    const timeout = setTimeout(() => {
      this.fail(connection, new AgentEventConnectionError("ready_timeout"), "ready_timeout");
    }, this.options.readinessTimeoutMs);
    const attempt: Attempt = {
      promise,
      ready: false,
      succeed() {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve();
      },
      fail(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(error);
      },
    };
    const openedAt = Date.now();
    const connection: Connection = {
      sessionId,
      source,
      attempt,
      diagnostic,
      openedAt,
      connectedAt: null,
      lastSeenAt: null,
      lastHeartbeatAt: null,
      events: 0,
    };
    this.current = connection;

    source.onmessage = (message) => {
      if (this.current !== connection) return;
      connection.lastSeenAt = Date.now();
      let event: AgentEventLike;
      try {
        event = JSON.parse(message.data) as AgentEventLike;
      } catch {
        return;
      }
      if (!event || typeof event.type !== "string") return;
      // Data heartbeats are observable by EventSource; comment-only keepalives
      // cannot detect a half-open mobile connection from the browser.
      if (attempt.ready) this.watchHeartbeat(connection);
      if (event.type === "heartbeat") {
        connection.lastHeartbeatAt = connection.lastSeenAt;
        return;
      }

      if (event.type === "connected") {
        connection.connectedAt ??= connection.lastSeenAt;
        diagnostic.success();
        attempt.ready = true;
        attempt.succeed();
        this.stopRetrying();
        this.watchHeartbeat(connection);
      } else if (event.type === "startup_error") {
        const msg = typeof event.errorMessage === "string" ? event.errorMessage : undefined;
        this.fail(
          connection,
          new AgentEventConnectionError(event.retryable === true ? "closed" : "startup_error", msg),
          event.retryable === true ? "error" : "startup_error",
        );
        return;
      }
      connection.events += 1;
      this.options.onEvent(event, connection.sessionId);
    };
    source.onerror = () => {
      this.fail(connection, new AgentEventConnectionError("closed"), "error");
    };

    return connection;
  }

  private fail(connection: Connection, error: AgentEventConnectionError, reason: FailReason): void {
    if (this.current !== connection) return;
    this.lastError = { reason, message: reason === "startup_error" ? error.message : null, at: Date.now() };
    if (!connection.attempt.ready) connection.diagnostic.fail(error, {
      reason: error.status === "ready_timeout" ? "request_timeout" : error.status === "startup_error" ? "startup_error" : "network_error",
    });
    this.discard(connection, error);
    if (error.status === "startup_error") this.stopRetrying();
    else this.scheduleRetry(connection.sessionId);
  }

  private discard(connection: Connection, error: AgentEventConnectionError): void {
    connection.attempt.fail(error);
    connection.source.close();
    if (this.current === connection) {
      this.current = null;
      if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private watchHeartbeat(connection: Connection): void {
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
    if (!this.options.heartbeatTimeoutMs) return;
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      const diagnostic = beginConnectionAttempt({ operation: "session_handshake", url: `/api/agent/${encodeURIComponent(connection.sessionId)}/events`,
        sessionId: connection.sessionId, timeoutMs: this.options.heartbeatTimeoutMs });
      diagnostic.fail(null, { reason: "heartbeat_timeout" });
      this.fail(connection, new AgentEventConnectionError("closed"), "stale");
    }, this.options.heartbeatTimeoutMs);
  }

  private scheduleRetry(sessionId: string): void {
    if (!this.options.shouldMaintain(sessionId)) return;
    if (this.retry?.sessionId === sessionId) return;
    this.clearRetry();

    const delay = Math.min(this.options.reconnectDelayMs * 2 ** Math.min(this.retryAttempts++, 10), 10_000);
    const timer = setTimeout(() => {
      if (this.retry?.timer !== timer) return;
      this.retry = null;
      this.retries += 1;
      this.maintain(sessionId);
    }, delay);
    this.retry = { sessionId, timer, dueAt: Date.now() + delay };
  }

  private stopRetrying(): void {
    this.retryGeneration += 1;
    this.retryAttempts = 0;
    this.clearRetry();
  }

  private clearRetry(): void {
    if (this.retry) clearTimeout(this.retry.timer);
    this.retry = null;
  }
}
