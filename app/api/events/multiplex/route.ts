import {
  extractSessionSnapshotEvents,
  type AgentEventStreamSession,
} from "@/lib/agent-event-stream";
import {
  AGENT_EVENT_HEARTBEAT_MS,
  isEventIncludedInSnapshot,
  toClientAgentEvent,
  type AgentEventLike,
} from "@/lib/agent-event-wire";
import { resolveAgentDir } from "@/lib/browser-tab-title";
import {
  subscribeBrowserTitle,
  type BrowserTitleSnapshot,
  type SubscriptionHandle,
} from "@/lib/browser-title-subscription";
import { withConnectionDiagnostics } from "@/lib/connection-diagnostics-server";
import {
  getSharedMultiplexSequenceRegistry,
  type SequencedEvent,
} from "@/lib/event-sequence-buffer";
import {
  isCodexSessionId,
  readExecutionEngineSettings,
} from "@/lib/execution-engine-settings";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { isNativeCodexSessionId } from "@/lib/codex-connection-session-id";
import { subscribePromptDeliveries } from "@/lib/prompt-delivery";
import { isApiRequestAllowed } from "@/lib/request-security";
import { buildUnauthorizedHeaders } from "@/lib/web-auth";
import {
  getCompletionNotificationSuppressedRpcSessionIds,
  getRpcProjectStatusSnapshot,
  getRpcSession,
  getRpcWaitingSessionsSnapshot,
  startRpcSession,
} from "@/lib/rpc-manager";
import { acquireSessionLivenessLease } from "@/lib/session-liveness";
import {
  getSessionListVersion,
  resolveSessionPath,
} from "@/lib/session-reader";
import {
  getSwarmBoardStore,
  isValidSwarmId,
  subscribeSwarmBoardEvents,
} from "@/lib/swarm-board-store";
import {
  hasTerminal,
  subscribeTerminal,
  type TerminalEvent,
} from "@/lib/terminal-manager";
import {
  canUserAccessSession,
  canUserAccessTerminal,
  filterRunningStatusPayloadForUser,
} from "@/lib/web-session-access";
import {
  isAnyAuthEnabled,
  resolveEffectiveUserPermissionsForUser,
  resolveRequestWebUser,
  type ResolvedWebUser,
} from "@/lib/web-users";

export const dynamic = "force-dynamic";

const MAX_MULTIPLEX_CHANNELS = 32;
const MULTIPLEX_COALESCE_MS = 50;
const MAX_COALESCED_DELTA_CHUNKS = 512;
const MAX_COALESCED_DELTA_CHARS = 64 * 1024;
const STREAM_HIGH_WATER_MARK_BYTES = 512 * 1024;
const DEFAULT_BACKLOG_LIMIT_BYTES = 16 * 1024 * 1024;
const DEFAULT_RUNNING_POLL_MS = 1000;
const CLOSER_REGISTRY: symbol = Symbol.for("pi-web.agentEventStreamClosers");
const HUB_REGISTRY: symbol = Symbol.for("pi-web.multiplexChannelHub");
const TEST_HOOKS_SYMBOL: symbol = Symbol.for("pi-web.multiplexRouteTestHooks");

type StreamCloser = (closeController: boolean | "error", reason?: Error) => void;

interface MultiplexTestHooks {
  resolveAgentSession?: (sessionId: string) => Promise<AgentEventStreamSession | null> | AgentEventStreamSession | null;
  hasTerminal?: (id: string) => boolean;
  subscribeTerminal?: typeof subscribeTerminal;
  readRunningSnapshot?: (
    engine: "pi" | "codex",
    connectionId?: string,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>;
  runningPollMs?: number;
  heartbeatMs?: number;
  coalesceMs?: number;
  backlogLimitBytes?: number;
}

interface ParsedChannelSpec {
  raw: string;
  kind: "browser-title" | "running" | "agent" | "swarm" | "terminal";
  sessionId?: string;
  swarmId?: string;
  terminalId?: string;
  engine?: "pi" | "codex" | "acp";
  connectionId?: string;
}

interface ChannelStreamListener {
  onEvent: (record: SequencedEvent<unknown>, meta?: { snapshot?: boolean }) => void;
  onError: (channel: string, error: string, status?: number) => void;
  onComment?: (comment: string) => void;
}

interface SharedChannelHubEntry {
  key: string;
  channel: string;
  listeners: Set<ChannelStreamListener>;
  lastFingerprint: string | null;
  lastRecord: SequencedEvent<unknown> | null;
  lastFallbackComment: string | null;
  stopUpstream: () => void;
  ensureInitial?: () => Promise<SequencedEvent<unknown> | null>;
}

interface PendingAgentDelta {
  key: string;
  channel: string;
  eventType: "text_delta" | "thinking_delta";
  hasContentIndex: boolean;
  contentIndex: number | undefined;
  delta: string;
  chunks: number;
  seq: number;
  timestamp: number;
}

interface PendingStateUpdate {
  record: SequencedEvent<unknown>;
  snapshot: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

function getActiveStreamClosers(): Set<StreamCloser> {
  const store = globalThis as Record<symbol, Set<StreamCloser> | undefined>;
  let set = store[CLOSER_REGISTRY];
  if (!set) {
    set = new Set<StreamCloser>();
    store[CLOSER_REGISTRY] = set;
  }
  return set;
}

function getSharedChannelHubMap(): Map<string, SharedChannelHubEntry> {
  const store = globalThis as Record<symbol, Map<string, SharedChannelHubEntry> | undefined>;
  let map = store[HUB_REGISTRY];
  if (!map) {
    map = new Map<string, SharedChannelHubEntry>();
    store[HUB_REGISTRY] = map;
  }
  return map;
}

function getTestHooks(): MultiplexTestHooks | undefined {
  return (globalThis as Record<symbol, MultiplexTestHooks | undefined>)[TEST_HOOKS_SYMBOL];
}

function authenticateMultiplexRequest(req: Request): { ok: true; user: ResolvedWebUser | null } | { ok: false } {
  const password = process.env.PI_WEB_PASSWORD;
  if (!isAnyAuthEnabled(password)) return { ok: true, user: null };
  const user = resolveRequestWebUser(req, password);
  return user ? { ok: true, user } : { ok: false };
}

function isValidSessionToken(value: string): boolean {
  return value.length >= 1 && value.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(value);
}

function parseChannels(url: URL): { channels: ParsedChannelSpec[] } | { error: string } {
  const rawParts: string[] = [];
  for (const value of url.searchParams.getAll("channels")) {
    for (const part of value.split(",")) {
      const trimmed = part.trim();
      if (trimmed) rawParts.push(trimmed);
    }
  }
  for (const value of url.searchParams.getAll("channel")) {
    for (const part of value.split(",")) {
      const trimmed = part.trim();
      if (trimmed) rawParts.push(trimmed);
    }
  }

  const deduped = [...new Set(rawParts)];
  if (deduped.length === 0) {
    return { error: "At least one channel is required" };
  }
  if (deduped.length > MAX_MULTIPLEX_CHANNELS) {
    return { error: `Too many channels requested (max ${MAX_MULTIPLEX_CHANNELS})` };
  }

  const queryEngine = url.searchParams.get("engine");
  const queryConnId = url.searchParams.get("connectionId")?.trim() || undefined;
  const specs: ParsedChannelSpec[] = [];

  for (const raw of deduped) {
    if (raw === "browser-title") {
      specs.push({ raw, kind: "browser-title" });
      continue;
    }
    if (raw === "running") {
      const engine = queryConnId
        ? "codex"
        : queryEngine === "pi" || queryEngine === "codex" || queryEngine === "acp"
          ? queryEngine
          : undefined;
      specs.push({ raw, kind: "running", engine, connectionId: queryConnId });
      continue;
    }
    if (raw === "running:pi") {
      specs.push({ raw, kind: "running", engine: "pi" });
      continue;
    }
    if (raw === "running:acp") {
      specs.push({ raw, kind: "running", engine: "acp" });
      continue;
    }
    if (raw === "running:codex") {
      specs.push({ raw, kind: "running", engine: "codex", connectionId: queryConnId });
      continue;
    }
    if (raw.startsWith("running:codex:")) {
      const connectionId = raw.slice("running:codex:".length);
      if (!isValidSessionToken(connectionId)) {
        return { error: "Invalid running channel" };
      }
      specs.push({ raw, kind: "running", engine: "codex", connectionId });
      continue;
    }
    if (raw.startsWith("agent:")) {
      const sessionId = raw.slice("agent:".length);
      if (!isValidSessionToken(sessionId)) {
        return { error: "Invalid agent channel" };
      }
      specs.push({ raw, kind: "agent", sessionId });
      continue;
    }
    if (raw.startsWith("swarm:")) {
      const swarmId = raw.slice("swarm:".length);
      if (!isValidSwarmId(swarmId)) {
        return { error: "Invalid swarm channel" };
      }
      specs.push({ raw, kind: "swarm", swarmId });
      continue;
    }
    if (raw.startsWith("terminal:")) {
      const terminalId = raw.slice("terminal:".length);
      if (!isValidSessionToken(terminalId)) {
        return { error: "Invalid terminal channel" };
      }
      specs.push({ raw, kind: "terminal", terminalId });
      continue;
    }
    return { error: "Invalid channel" };
  }

  return { channels: specs };
}

function parseAfterSeq(req: Request, url: URL): { afterSeq: number | null } | { error: string } {
  const queryRaw = url.searchParams.get("afterSeq");
  const headerRaw = req.headers.get("last-event-id");
  const raw = (queryRaw !== null && queryRaw.trim() !== "")
    ? queryRaw.trim()
    : (headerRaw !== null && headerRaw.trim() !== "" ? headerRaw.trim() : null);

  if (raw === null) return { afterSeq: null };
  if (!/^\d+$/.test(raw)) {
    return { error: "Invalid afterSeq" };
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return { error: "Invalid afterSeq" };
  }
  return { afterSeq: parsed };
}

function resolveBacklogLimitBytes(): number {
  const hookVal = getTestHooks()?.backlogLimitBytes;
  if (typeof hookVal === "number" && Number.isFinite(hookVal) && hookVal >= 1024) {
    return Math.floor(hookVal);
  }
  const raw = Number(process.env.PI_WEB_SSE_BACKLOG_LIMIT_BYTES);
  return Number.isFinite(raw) && raw >= 64 * 1024 ? raw : DEFAULT_BACKLOG_LIMIT_BYTES;
}

function resolveHeartbeatMs(): number {
  const hookVal = getTestHooks()?.heartbeatMs;
  if (typeof hookVal === "number" && Number.isFinite(hookVal) && hookVal >= 10) {
    return Math.floor(hookVal);
  }
  return AGENT_EVENT_HEARTBEAT_MS;
}

function resolveCoalesceMs(): number {
  const hookVal = getTestHooks()?.coalesceMs;
  if (typeof hookVal === "number" && Number.isFinite(hookVal) && hookVal >= 0) {
    return Math.floor(hookVal);
  }
  return MULTIPLEX_COALESCE_MS;
}

function resolveRunningPollMs(): number {
  const hookVal = getTestHooks()?.runningPollMs;
  if (typeof hookVal === "number" && Number.isFinite(hookVal) && hookVal >= 10) {
    return Math.floor(hookVal);
  }
  return DEFAULT_RUNNING_POLL_MS;
}

function extractCoalescibleAgentDelta(
  event: unknown,
): {
  key: string;
  eventType: "text_delta" | "thinking_delta";
  hasContentIndex: boolean;
  contentIndex: number | undefined;
  delta: string;
} | null {
  if (!event || typeof event !== "object" || Array.isArray(event)) return null;
  const record = event as Record<string, unknown>;
  if (record.type !== "message_update") return null;
  for (const key of Object.keys(record)) {
    if (key !== "type" && key !== "assistantMessageEvent") return null;
  }
  const update = record.assistantMessageEvent;
  if (!update || typeof update !== "object" || Array.isArray(update)) return null;
  const u = update as Record<string, unknown>;
  const eventType = u.type;
  if (eventType !== "text_delta" && eventType !== "thinking_delta") return null;
  if (typeof u.delta !== "string") return null;
  const hasContentIndex = Object.prototype.hasOwnProperty.call(u, "contentIndex");
  const contentIndex = u.contentIndex;
  if (hasContentIndex && (typeof contentIndex !== "number" || !Number.isFinite(contentIndex))) {
    return null;
  }
  for (const key of Object.keys(u)) {
    if (key !== "type" && key !== "contentIndex" && key !== "delta") return null;
  }
  return {
    key: `${eventType}\u0000${hasContentIndex ? String(contentIndex) : "__none__"}`,
    eventType,
    hasContentIndex,
    contentIndex: hasContentIndex ? (contentIndex as number) : undefined,
    delta: u.delta,
  };
}

function isDroppableChannelPayload(channel: string, data: unknown): boolean {
  if (channel === "running" || channel.startsWith("running:")) return true;
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const rec = data as Record<string, unknown>;
  if (rec.type === "tool_execution_update") return true;
  if (rec.type !== "message_update") return false;
  const update = rec.assistantMessageEvent;
  return typeof update === "object"
    && update !== null
    && typeof (update as { type?: unknown }).type === "string"
    && (update as { type: string }).type.endsWith("_delta");
}

function fingerprintTitleSnapshot(snapshot: BrowserTitleSnapshot): string {
  return JSON.stringify([
    snapshot.version,
    snapshot.revision,
    snapshot.title,
    snapshot.appearance ?? null,
  ]);
}

async function readRunningStatusPayload(
  spec: ParsedChannelSpec,
  signal?: AbortSignal,
  user?: ResolvedWebUser | null,
): Promise<Record<string, unknown>> {
  const engine: "pi" | "codex" | "acp" = spec.connectionId
    ? "codex"
    : spec.engine ?? (await readExecutionEngineSettings()).defaultEngine;

  const hookReader = getTestHooks()?.readRunningSnapshot;
  if (hookReader && (engine === "pi" || engine === "codex")) {
    return await hookReader(engine, spec.connectionId, signal);
  }

  if (engine === "acp") {
    const acpMod = await import("@/lib/execution-engines/acp-engine");
    const rawAcp = {
      ...acpMod.getAcpProjectStatusSnapshot(),
      engine: "acp",
      sessionListVersion: getSessionListVersion(),
      completionNotificationSuppressedSessionIds: [],
    };
    return await filterRunningStatusPayloadForUser(rawAcp, user);
  }

  if (engine === "codex") {
    const mod = await import("@/lib/execution-engines/codex-engine");
    const status = await mod.codexRunningStatus(signal, spec.connectionId);
    return await filterRunningStatusPayloadForUser({ ...status, engine: "codex" }, user);
  }

  let waitingSessions: Record<string, unknown> = {};
  let authorityAvailable = false;
  // Start the async waiting-session lookup first so its I/O overlaps with the
  // synchronous status snapshot instead of running strictly sequentially.
  const waitingPromise = getRpcWaitingSessionsSnapshot().catch(() => null);
  const piStatusSnapshot = getRpcProjectStatusSnapshot();
  const waitingResult = await waitingPromise;
  if (waitingResult) {
    waitingSessions = waitingResult.sessions;
    authorityAvailable = waitingResult.authorityAvailable;
  }

  const raw = {
    ...piStatusSnapshot,
    engine: "pi",
    sessionListVersion: getSessionListVersion(),
    completionNotificationSuppressedSessionIds: getCompletionNotificationSuppressedRpcSessionIds(),
    collaborationWaitingSessions: waitingSessions,
    collaborationAuthorityAvailable: authorityAvailable,
  };
  return await filterRunningStatusPayloadForUser(raw, user);
}

function attachBrowserTitleHub(
  listener: ChannelStreamListener,
): {
  unsubscribe: () => void;
  ensureInitial: () => Promise<SequencedEvent<unknown> | null>;
} {
  const agentDir = resolveAgentDir();
  const hubKey = `browser-title:${agentDir}`;
  const hubs = getSharedChannelHubMap();
  const registry = getSharedMultiplexSequenceRegistry();

  let entry = hubs.get(hubKey);
  if (!entry) {
    let sub: SubscriptionHandle | null = null;
    const prevTitleRecord = registry.getLatestEvent("browser-title");
    const prevTitleFingerprint = prevTitleRecord && prevTitleRecord.payload && typeof prevTitleRecord.payload === "object"
      ? fingerprintTitleSnapshot(prevTitleRecord.payload as BrowserTitleSnapshot)
      : null;
    const created: SharedChannelHubEntry = {
      key: hubKey,
      channel: "browser-title",
      listeners: new Set(),
      lastFingerprint: prevTitleFingerprint,
      lastRecord: prevTitleRecord,
      lastFallbackComment: null,
      stopUpstream: () => {
        if (sub) {
          try { sub.unsubscribe(); } catch {}
          sub = null;
        }
      },
    };

    const publishSnapshot = (snapshot: BrowserTitleSnapshot): SequencedEvent<unknown> => {
      const fp = fingerprintTitleSnapshot(snapshot);
      if (created.lastFingerprint === fp && created.lastRecord) {
        return created.lastRecord;
      }
      const record = registry.publish("browser-title", snapshot);
      created.lastFingerprint = fp;
      created.lastRecord = record;
      for (const l of [...created.listeners]) {
        try {
          l.onEvent(record);
        } catch {}
      }
      return record;
    };

    sub = subscribeBrowserTitle(agentDir, {
      onSnapshot(snapshot) {
        publishSnapshot(snapshot);
      },
      onError(err) {
        for (const l of [...created.listeners]) {
          try {
            l.onError("browser-title", err.error);
          } catch {}
        }
      },
      onFallback(info) {
        const comment = `: transport fallback: polling (${info.code})\n\n`;
        created.lastFallbackComment = comment;
        for (const l of [...created.listeners]) {
          try {
            l.onComment?.(comment);
          } catch {}
        }
      },
    });

    created.ensureInitial = async () => {
      if (!sub) return created.lastRecord;
      const snap = await sub.getInitialSnapshot();
      const fp = fingerprintTitleSnapshot(snap);
      if (created.lastFingerprint === fp && created.lastRecord) {
        return created.lastRecord;
      }
      const record = registry.publish("browser-title", snap);
      created.lastFingerprint = fp;
      created.lastRecord = record;
      return record;
    };

    hubs.set(hubKey, created);
    entry = created;
  }

  entry.listeners.add(listener);
  if (entry.lastFallbackComment) {
    listener.onComment?.(entry.lastFallbackComment);
  }

  const activeEntry = entry;
  return {
    unsubscribe: () => {
      if (!activeEntry.listeners.delete(listener)) return;
      if (activeEntry.listeners.size === 0) {
        activeEntry.stopUpstream();
        if (hubs.get(hubKey) === activeEntry) {
          hubs.delete(hubKey);
        }
      }
    },
    ensureInitial: async () => {
      if (!activeEntry.ensureInitial) return activeEntry.lastRecord;
      return await activeEntry.ensureInitial();
    },
  };
}

function attachRunningHub(
  spec: ParsedChannelSpec,
  listener: ChannelStreamListener,
  user?: ResolvedWebUser | null,
): {
  unsubscribe: () => void;
  ensureInitial: () => Promise<SequencedEvent<unknown> | null>;
} {
  const isMemberScoped = Boolean(user && user.role === "member");
  const userScope = isMemberScoped ? `:user:${user!.username}` : "";
  const hubKey = `running:${spec.raw}:${spec.engine ?? "default"}:${spec.connectionId ?? ""}${userScope}`;
  const registryChannelKey = isMemberScoped ? hubKey : spec.raw;
  const hubs = getSharedChannelHubMap();
  const registry = getSharedMultiplexSequenceRegistry();

  let entry = hubs.get(hubKey);
  if (!entry) {
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let inFlight: Promise<SequencedEvent<unknown> | null> | null = null;
    let stopped = false;

    const rawPrevRunningRecord = registry.getLatestEvent(registryChannelKey);
    const prevRunningRecord = rawPrevRunningRecord
      ? (rawPrevRunningRecord.channel === spec.raw ? rawPrevRunningRecord : { ...rawPrevRunningRecord, channel: spec.raw })
      : null;
    const prevRunningFingerprint = prevRunningRecord
      ? JSON.stringify(prevRunningRecord.payload)
      : null;
    const created: SharedChannelHubEntry = {
      key: hubKey,
      channel: spec.raw,
      listeners: new Set(),
      lastFingerprint: prevRunningFingerprint,
      lastRecord: prevRunningRecord,
      lastFallbackComment: null,
      stopUpstream: () => {
        stopped = true;
        if (pollTimer !== null) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      },
    };

    const refresh = (broadcastToListeners: boolean): Promise<SequencedEvent<unknown> | null> => {
      if (stopped) return Promise.resolve(created.lastRecord);
      if (inFlight) return inFlight;
      inFlight = (async () => {
        try {
          const payload = await readRunningStatusPayload(spec, undefined, user);
          if (stopped) return created.lastRecord;
          const fp = JSON.stringify(payload);
          if (created.lastFingerprint === fp && created.lastRecord) {
            return created.lastRecord;
          }
          const published = registry.publish(registryChannelKey, payload);
          const record = published.channel === spec.raw ? published : { ...published, channel: spec.raw };
          created.lastFingerprint = fp;
          created.lastRecord = record;
          if (broadcastToListeners) {
            for (const l of [...created.listeners]) {
              try {
                l.onEvent(record);
              } catch {}
            }
          }
          return record;
        } catch (err) {
          if (!stopped) {
            const msg = err instanceof Error ? err.message : "Failed to read running status";
            for (const l of [...created.listeners]) {
              try {
                l.onError(spec.raw, msg);
              } catch {}
            }
          }
          return created.lastRecord;
        } finally {
          inFlight = null;
        }
      })();
      return inFlight;
    };

    created.ensureInitial = () => refresh(false);
    pollTimer = setInterval(() => {
      void refresh(true);
    }, resolveRunningPollMs());

    hubs.set(hubKey, created);
    entry = created;
  }

  entry.listeners.add(listener);
  const activeEntry = entry;
  return {
    unsubscribe: () => {
      if (!activeEntry.listeners.delete(listener)) return;
      if (activeEntry.listeners.size === 0) {
        activeEntry.stopUpstream();
        if (hubs.get(hubKey) === activeEntry) {
          hubs.delete(hubKey);
        }
      }
    },
    ensureInitial: async () => {
      if (!activeEntry.ensureInitial) return activeEntry.lastRecord;
      return await activeEntry.ensureInitial();
    },
  };
}

async function resolveAgentSession(
  sessionId: string,
  webUser?: ResolvedWebUser | null,
): Promise<AgentEventStreamSession | null> {
  const hookResolver = getTestHooks()?.resolveAgentSession;
  if (hookResolver) {
    return await hookResolver(sessionId);
  }
  if (isNativeCodexSessionId(sessionId)) {
    const mod = await import("@/lib/execution-engines/codex-native-engine");
    return mod.getNativeCodexEventStreamSession(sessionId);
  }
  if (isCodexSessionId(sessionId)) {
    const mod = await import("@/lib/execution-engines/codex-engine");
    return await mod.getCodexRuntime(sessionId);
  }
  if (isAcpSessionId(sessionId)) {
    const mod = await import("@/lib/execution-engines/acp-engine");
    return mod.getAcpEventStreamSession(sessionId);
  }
  const existing = getRpcSession(sessionId);
  if (existing?.isAlive()) {
    return existing;
  }
  const filePath = await resolveSessionPath(sessionId);
  if (!filePath) return null;
  const started = await startRpcSession(sessionId, filePath, undefined, webUser ? { webUser } : undefined);
  return started.session;
}

function attachAgentChannel(
  spec: ParsedChannelSpec,
  includeInitialSnapshot: boolean,
  listener: ChannelStreamListener,
  webUser?: ResolvedWebUser | null,
): { unsubscribe: () => void } {
  const sessionId = spec.sessionId!;
  const channel = spec.raw;
  const registry = getSharedMultiplexSequenceRegistry();

  let closed = false;
  let unsubscribeSession: (() => void) | null = null;
  let unsubscribeInbox: (() => void) | null = null;
  const lease = acquireSessionLivenessLease(sessionId);
  const leaseRenewTimer = setInterval(() => {
    if (!closed) {
      try { lease.renew(); } catch {}
    }
  }, 30_000);
  leaseRenewTimer.unref?.();

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(leaseRenewTimer);
    try { lease.release(); } catch {}
    unsubscribeInbox?.();
    unsubscribeInbox = null;
    unsubscribeSession?.();
    unsubscribeSession = null;
  };

  unsubscribeInbox = subscribePromptDeliveries(sessionId, (requestId, receipt) => {
    if (closed) return;
    const deliveryRec = registry.publish(channel, { type: "prompt_delivery", requestId, receipt });
    listener.onEvent(deliveryRec);
    const inboxRec = registry.publish(channel, { type: "prompt_inbox_changed" });
    listener.onEvent(inboxRec);
  });

  void (async () => {
    try {
      const session = await resolveAgentSession(sessionId, webUser);
      if (closed) return;
      if (!session) {
        listener.onError(channel, "Session not found", 404);
        cleanup();
        return;
      }
      if (session.isAlive && !session.isAlive()) {
        const shutdownRec = registry.publish(channel, { type: "session_shutdown" });
        listener.onEvent(shutdownRec);
        cleanup();
        return;
      }

      const buffered: AgentEventLike[] = [];
      let ready = false;
      let currentSnapshot: unknown = session.streamingMessage;

      const handleRawEvent = (event: AgentEventLike) => {
        if (closed) return;
        if (event.type === "session_shutdown") {
          const shutdownRec = registry.publish(channel, { type: "session_shutdown" });
          listener.onEvent(shutdownRec);
          cleanup();
          return;
        }
        if (!ready) {
          buffered.push(event);
          return;
        }
        if (isEventIncludedInSnapshot(event, currentSnapshot)) return;
        const clientEvent = toClientAgentEvent(event);
        if (clientEvent) {
          const rec = registry.publish(channel, clientEvent);
          listener.onEvent(rec);
        } else if (event.type === "turn_start" || event.type === "turn_end") {
          // Signal boundary flush without emitting omitted SDK lifecycle event.
          listener.onEvent(
            {
              seq: registry.getLatestSeq(),
              channel,
              payload: { type: "__flush_boundary__" },
              timestamp: Date.now(),
              byteSize: 0,
            },
          );
        }
      };

      const stop = session.onEvent(handleRawEvent);
      if (closed) {
        stop();
        return;
      }
      unsubscribeSession = stop;

      if (includeInitialSnapshot) {
        const pendingUiRequests = session.getPendingExtensionUiRequests?.() ?? [];
        const seenUiIds = new Set(
          buffered
            .filter((ev) => ev.type === "extension_ui_request" && typeof ev.id === "string")
            .map((ev) => ev.id as string),
        );
        const mergedBuffered = pendingUiRequests.length > 0
          ? [
              ...pendingUiRequests.filter((req) => typeof req.id !== "string" || !seenUiIds.has(req.id)),
              ...buffered,
            ]
          : buffered;
        const { snapshotEvents, streamingSnapshot } = extractSessionSnapshotEvents(
          session,
          sessionId,
          mergedBuffered,
        );
        currentSnapshot = streamingSnapshot;
        for (const ev of snapshotEvents) {
          if (closed) return;
          const rec = registry.publish(channel, ev);
          listener.onEvent(rec, { snapshot: true });
        }
      } else {
        for (const ev of buffered) {
          if (closed) return;
          const clientEvent = toClientAgentEvent(ev);
          if (clientEvent) {
            const rec = registry.publish(channel, clientEvent);
            listener.onEvent(rec);
          }
        }
        // A resumed subscriber receives replayed history, not a fresh snapshot.
        // Pending blocking UI requests (an unanswered ask_user question) are live
        // state: without this they are only replayed when they happen to sit in the
        // sequence buffer after the resume cursor, so the question stays invisible
        // while the agent waits for an answer.
        const resumedPendingUiRequests = session.getPendingExtensionUiRequests?.() ?? [];
        if (resumedPendingUiRequests.length > 0) {
          const seenUiIds = new Set(
            buffered
              .filter((ev) => ev.type === "extension_ui_request" && typeof ev.id === "string")
              .map((ev) => ev.id as string),
          );
          for (const req of resumedPendingUiRequests) {
            if (closed) return;
            if (typeof req?.id === "string" && seenUiIds.has(req.id)) continue;
            const clientEvent = toClientAgentEvent(req);
            if (!clientEvent) continue;
            const rec = registry.publish(channel, clientEvent);
            listener.onEvent(rec);
          }
        }
      }
      ready = true;
    } catch (error) {
      if (closed) return;
      const msg = error instanceof Error ? error.message : String(error);
      listener.onError(channel, `Failed to start agent: ${msg}`, 500);
      cleanup();
    }
  })();

  return { unsubscribe: cleanup };
}

function attachSwarmChannel(
  spec: ParsedChannelSpec,
  includeInitialSnapshot: boolean,
  listener: ChannelStreamListener,
): { unsubscribe: () => void } {
  const swarmId = spec.swarmId!;
  const channel = spec.raw;
  const registry = getSharedMultiplexSequenceRegistry();
  let closed = false;

  const unsubscribeEvents = subscribeSwarmBoardEvents(swarmId, (event) => {
    if (closed) return;
    const record = registry.publish(channel, event);
    listener.onEvent(record);
  });

  if (includeInitialSnapshot) {
    const board = getSwarmBoardStore().getBoard(swarmId);
    if (!board) {
      listener.onError(channel, "Swarm board not found", 404);
    } else {
      const record = registry.publish(channel, {
        type: "board_snapshot" as const,
        swarmId: board.id,
        seq: board.lastSeq,
        timestamp: board.updatedAt,
        board,
      });
      listener.onEvent(record, { snapshot: true });
    }
  }

  return {
    unsubscribe: () => {
      if (closed) return;
      closed = true;
      unsubscribeEvents();
    },
  };
}

function attachTerminalHub(
  spec: ParsedChannelSpec,
  needsFullSnapshot: boolean,
  listener: ChannelStreamListener,
): {
  unsubscribe: () => void;
  ensureInitial: () => { records: SequencedEvent<unknown>[]; snapshot: boolean };
} | null {
  const terminalId = spec.terminalId!;
  const channel = spec.raw;
  const checkHasTerminal = getTestHooks()?.hasTerminal ?? hasTerminal;
  const doSubscribeTerminal = getTestHooks()?.subscribeTerminal ?? subscribeTerminal;
  if (!checkHasTerminal(terminalId)) {
    return null;
  }

  const hubKey = `terminal:${terminalId}`;
  const hubs = getSharedChannelHubMap();
  const registry = getSharedMultiplexSequenceRegistry();

  let entry = hubs.get(hubKey);
  let createdFresh = false;
  const createdInitialRecords: SequencedEvent<unknown>[] = [];
  let createdSnapshot = false;

  if (!entry) {
    let stopped = false;
    let terminalUnsubscribe: (() => void) | null = null;
    const prevRecord = registry.getLatestEvent(channel);
    const prevPayload = prevRecord && prevRecord.payload && typeof prevRecord.payload === "object"
      ? (prevRecord.payload as Record<string, unknown>)
      : null;
    let lastOffset: number | null =
      prevPayload && prevPayload.type === "output" && typeof prevPayload.offset === "number"
        ? prevPayload.offset
        : null;
    let exitPublished = prevPayload?.type === "exit" || prevPayload?.type === "closed";

    const created: SharedChannelHubEntry = {
      key: hubKey,
      channel,
      listeners: new Set(),
      lastFingerprint: null,
      lastRecord: prevRecord,
      lastFallbackComment: null,
      stopUpstream: () => {
        if (stopped) return;
        stopped = true;
        if (terminalUnsubscribe) {
          try { terminalUnsubscribe(); } catch {}
          terminalUnsubscribe = null;
        }
      },
    };

    const onTerminalEvent = (event: TerminalEvent) => {
      if (stopped) return;
      if (event.type === "output") {
        lastOffset = event.offset;
      } else if (event.type === "exit" || event.type === "closed") {
        exitPublished = true;
      }
      const record = registry.publish(channel, event);
      created.lastRecord = record;
      for (const l of [...created.listeners]) {
        try {
          l.onEvent(record);
        } catch {}
      }
    };

    const sub = doSubscribeTerminal(
      terminalId,
      onTerminalEvent,
      needsFullSnapshot ? undefined : (lastOffset ?? undefined),
    );
    if (!sub) {
      return null;
    }
    terminalUnsubscribe = sub.unsubscribe;
    createdFresh = true;

    if (needsFullSnapshot || lastOffset === null) {
      const outRec = registry.publish(channel, sub.output);
      lastOffset = sub.output.offset;
      created.lastRecord = outRec;
      createdInitialRecords.push(outRec);
      createdSnapshot = true;
      if (sub.exited && !exitPublished) {
        const exitRec = registry.publish(channel, { type: "exit", exitCode: sub.exitCode ?? 0 });
        exitPublished = true;
        created.lastRecord = exitRec;
        createdInitialRecords.push(exitRec);
      }
    } else {
      if (sub.output.reset || sub.output.offset > lastOffset || sub.output.data.length > 0) {
        const deltaRec = registry.publish(channel, sub.output);
        lastOffset = sub.output.offset;
        created.lastRecord = deltaRec;
        createdInitialRecords.push(deltaRec);
      }
      if (sub.exited && !exitPublished) {
        const exitRec = registry.publish(channel, { type: "exit", exitCode: sub.exitCode ?? 0 });
        exitPublished = true;
        created.lastRecord = exitRec;
        createdInitialRecords.push(exitRec);
      }
    }

    hubs.set(hubKey, created);
    entry = created;
  }

  entry.listeners.add(listener);
  const activeEntry = entry;

  return {
    unsubscribe: () => {
      if (!activeEntry.listeners.delete(listener)) return;
      if (activeEntry.listeners.size === 0) {
        activeEntry.stopUpstream();
        if (hubs.get(hubKey) === activeEntry) {
          hubs.delete(hubKey);
        }
      }
    },
    ensureInitial: () => {
      if (createdFresh) {
        return { records: createdInitialRecords, snapshot: createdSnapshot };
      }
      if (!needsFullSnapshot) {
        return { records: [], snapshot: false };
      }
      const snapSub = doSubscribeTerminal(terminalId, () => {}, undefined);
      if (!snapSub) {
        return { records: [], snapshot: false };
      }
      try {
        const outRec = registry.publish(channel, snapSub.output);
        activeEntry.lastRecord = outRec;
        const records: SequencedEvent<unknown>[] = [outRec];
        if (snapSub.exited) {
          const exitRec = registry.publish(channel, { type: "exit", exitCode: snapSub.exitCode ?? 0 });
          activeEntry.lastRecord = exitRec;
          records.push(exitRec);
        }
        return { records, snapshot: true };
      } finally {
        try { snapSub.unsubscribe(); } catch {}
      }
    },
  };
}

async function handleGet(req: Request): Promise<Response> {
  if (!isApiRequestAllowed(req)) {
    return new Response(JSON.stringify({ error: "Untrusted API request" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  const auth = authenticateMultiplexRequest(req);
  if (!auth.ok) {
    return new Response("Authentication required", {
      status: 401,
      headers: buildUnauthorizedHeaders(req, { "Cache-Control": "no-store" }),
    });
  }
  const currentUser = auth.user;

  if (req.signal.aborted) {
    return new Response(null, { status: 204 });
  }

  const url = new URL(req.url);
  const parsedChannels = parseChannels(url);
  if ("error" in parsedChannels) {
    return new Response(JSON.stringify({ error: parsedChannels.error }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const parsedAfter = parseAfterSeq(req, url);
  if ("error" in parsedAfter) {
    return new Response(JSON.stringify({ error: parsedAfter.error }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const channelSpecs = parsedChannels.channels;
  if (currentUser && currentUser.role === "member") {
    for (const spec of channelSpecs) {
      if (spec.kind === "swarm") {
        return new Response(JSON.stringify({ error: "Access denied" }), {
          status: 403,
          headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
        });
      }
      if (spec.kind === "agent" && spec.sessionId && !(await canUserAccessSession(spec.sessionId, currentUser))) {
        return new Response(JSON.stringify({ error: "Access denied" }), {
          status: 403,
          headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
        });
      }
      if (spec.kind === "terminal") {
        const effective = resolveEffectiveUserPermissionsForUser(currentUser);
        if (!effective.permissions.allowTerminal || (spec.terminalId && !canUserAccessTerminal(spec.terminalId, currentUser))) {
          return new Response(JSON.stringify({ error: "Access denied" }), {
            status: 403,
            headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
          });
        }
      }
    }
  }
  const channelNames = channelSpecs.map((c) => c.raw);
  const afterSeq = parsedAfter.afterSeq;
  const registry = getSharedMultiplexSequenceRegistry();
  const activeClosers = getActiveStreamClosers();
  const backlogLimitBytes = resolveBacklogLimitBytes();
  const heartbeatMs = resolveHeartbeatMs();
  const coalesceMs = resolveCoalesceMs();

  let cancelStream: StreamCloser = () => {};

  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const encoder = new TextEncoder();
        let closed = false;
        let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
        let abortHandler: (() => void) | null = null;
        const channelCleanups: Array<() => void> = [];
        const pendingAgentDeltas = new Map<string, PendingAgentDelta>();
        const agentDeltaTimers = new Map<string, ReturnType<typeof setTimeout>>();
        const pendingToolUpdates = new Map<string, Map<unknown, SequencedEvent<unknown>>>();
        const toolUpdateTimers = new Map<string, ReturnType<typeof setTimeout>>();
        const pendingStateUpdates = new Map<string, PendingStateUpdate>();
        const lastStateSentAt = new Map<string, number>();
        const lastEmittedSeqByChannel = new Map<string, number>();

        const cleanup: StreamCloser = (closeController, reason?: Error) => {
          if (closed) return;
          closed = true;
          activeClosers.delete(cleanup);
          if (heartbeatTimer !== null) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
          }
          for (const timer of agentDeltaTimers.values()) clearTimeout(timer);
          agentDeltaTimers.clear();
          pendingAgentDeltas.clear();
          for (const timer of toolUpdateTimers.values()) clearTimeout(timer);
          toolUpdateTimers.clear();
          pendingToolUpdates.clear();
          for (const pending of pendingStateUpdates.values()) {
            if (pending.timer !== null) clearTimeout(pending.timer);
          }
          pendingStateUpdates.clear();
          for (const fn of channelCleanups) {
            try { fn(); } catch {}
          }
          channelCleanups.length = 0;
          if (abortHandler) {
            req.signal.removeEventListener("abort", abortHandler);
            abortHandler = null;
          }
          if (closeController === "error") {
            try {
              controller.error(reason ?? new Error("pi-web server shutting down"));
            } catch {}
          } else if (closeController) {
            try {
              controller.close();
            } catch {}
          }
        };

        cancelStream = cleanup;
        activeClosers.add(cleanup);

        const enqueueText = (text: string, options?: { droppable?: boolean }): boolean => {
          if (closed) return false;
          const desiredSize = controller.desiredSize;
          if (desiredSize === null) {
            cleanup(false);
            return false;
          }
          const queuedBytes = STREAM_HIGH_WATER_MARK_BYTES - desiredSize;
          if (options?.droppable && queuedBytes > STREAM_HIGH_WATER_MARK_BYTES) {
            return false;
          }
          if (queuedBytes > backlogLimitBytes) {
            cleanup(
              "error",
              new Error(
                `pi-web multiplex event stream closed: client backlog exceeded ${Math.round(backlogLimitBytes / 1024)} KB`,
              ),
            );
            return false;
          }
          try {
            controller.enqueue(encoder.encode(text));
            return true;
          } catch {
            cleanup(false);
            return false;
          }
        };

        const emitFrame = (
          payload: Record<string, unknown>,
          options?: { seq?: number; droppable?: boolean },
        ): boolean => {
          const idPrefix = options?.seq !== undefined && options.seq > 0
            ? `id: ${options.seq}\n`
            : "";
          return enqueueText(`${idPrefix}data: ${JSON.stringify(payload)}\n\n`, {
            droppable: options?.droppable,
          });
        };

        const emitSequencedEventImmediate = (
          record: SequencedEvent<unknown>,
          meta?: { snapshot?: boolean; replay?: boolean; droppable?: boolean },
        ) => {
          if (closed) return;
          const lastSeq = lastEmittedSeqByChannel.get(record.channel) ?? 0;
          if (record.seq > 0 && record.seq <= lastSeq) return;
          if (record.seq > 0) {
            lastEmittedSeqByChannel.set(record.channel, record.seq);
          }
          emitFrame(
            {
              type: "event",
              seq: record.seq,
              channel: record.channel,
              data: record.payload,
              timestamp: record.timestamp,
              ...(meta?.snapshot ? { snapshot: true } : {}),
              ...(meta?.replay ? { replay: true } : {}),
            },
            {
              seq: record.seq,
              droppable: meta?.droppable ?? isDroppableChannelPayload(record.channel, record.payload),
            },
          );
        };

        const flushAgentDelta = (channel: string) => {
          const timer = agentDeltaTimers.get(channel);
          if (timer !== undefined) {
            clearTimeout(timer);
            agentDeltaTimers.delete(channel);
          }
          const pending = pendingAgentDeltas.get(channel);
          if (!pending) return;
          pendingAgentDeltas.delete(channel);
          const assistantMessageEvent: Record<string, unknown> = {
            type: pending.eventType,
            ...(pending.hasContentIndex ? { contentIndex: pending.contentIndex } : {}),
            delta: pending.delta,
          };
          emitSequencedEventImmediate(
            {
              seq: pending.seq,
              channel: pending.channel,
              payload: {
                type: "message_update",
                assistantMessageEvent,
              },
              timestamp: pending.timestamp,
              byteSize: 0,
            },
            { droppable: true },
          );
        };

        const flushAgentToolUpdates = (channel: string) => {
          const timer = toolUpdateTimers.get(channel);
          if (timer !== undefined) {
            clearTimeout(timer);
            toolUpdateTimers.delete(channel);
          }
          flushAgentDelta(channel);
          const map = pendingToolUpdates.get(channel);
          if (!map || map.size === 0) return;
          const updates = [...map.values()].sort((a, b) => a.seq - b.seq);
          map.clear();
          for (const rec of updates) {
            emitSequencedEventImmediate(rec, { droppable: true });
          }
        };

        const flushStateChannel = (channel: string) => {
          const pending = pendingStateUpdates.get(channel);
          if (!pending) return;
          if (pending.timer !== null) {
            clearTimeout(pending.timer);
            pending.timer = null;
          }
          pendingStateUpdates.delete(channel);
          lastStateSentAt.set(channel, Date.now());
          emitSequencedEventImmediate(pending.record, {
            snapshot: pending.snapshot,
            droppable: channel !== "browser-title",
          });
        };

        const deliverLiveEvent = (
          record: SequencedEvent<unknown>,
          meta?: { snapshot?: boolean },
        ) => {
          if (closed) return;
          const { channel, payload } = record;

          if (channel.startsWith("agent:")) {
            if (
              payload
              && typeof payload === "object"
              && (payload as { type?: unknown }).type === "__flush_boundary__"
            ) {
              flushAgentDelta(channel);
              return;
            }
            const coalescible = extractCoalescibleAgentDelta(payload);
            if (coalescible && coalesceMs > 0) {
              const existing = pendingAgentDeltas.get(channel);
              if (existing && existing.key !== coalescible.key) {
                flushAgentDelta(channel);
              }
              const current = pendingAgentDeltas.get(channel);
              if (current) {
                current.delta += coalescible.delta;
                current.chunks += 1;
                current.seq = Math.max(current.seq, record.seq);
                current.timestamp = record.timestamp;
              } else {
                pendingAgentDeltas.set(channel, {
                  key: coalescible.key,
                  channel,
                  eventType: coalescible.eventType,
                  hasContentIndex: coalescible.hasContentIndex,
                  contentIndex: coalescible.contentIndex,
                  delta: coalescible.delta,
                  chunks: 1,
                  seq: record.seq,
                  timestamp: record.timestamp,
                });
                agentDeltaTimers.set(
                  channel,
                  setTimeout(() => flushAgentDelta(channel), coalesceMs),
                );
              }
              const updated = pendingAgentDeltas.get(channel);
              if (
                updated
                && (
                  updated.chunks >= MAX_COALESCED_DELTA_CHUNKS
                  || updated.delta.length >= MAX_COALESCED_DELTA_CHARS
                )
              ) {
                flushAgentDelta(channel);
              }
              return;
            }

            // Boundary or non-delta event: preserve strict causal order.
            flushAgentDelta(channel);

            if (
              payload
              && typeof payload === "object"
              && (payload as { type?: unknown }).type === "tool_execution_update"
              && coalesceMs > 0
            ) {
              const toolCallId = (payload as { toolCallId?: unknown }).toolCallId;
              let map = pendingToolUpdates.get(channel);
              if (!map) {
                map = new Map();
                pendingToolUpdates.set(channel, map);
              }
              map.set(toolCallId, record);
              if (!toolUpdateTimers.has(channel)) {
                toolUpdateTimers.set(
                  channel,
                  setTimeout(() => flushAgentToolUpdates(channel), coalesceMs),
                );
              }
              return;
            }

            if (payload && typeof payload === "object") {
              const type = (payload as { type?: unknown }).type;
              if (type === "tool_execution_end") {
                pendingToolUpdates.get(channel)?.delete(
                  (payload as { toolCallId?: unknown }).toolCallId,
                );
              } else if (type === "agent_end" || type === "session_shutdown") {
                pendingToolUpdates.get(channel)?.clear();
              }
            }

            emitSequencedEventImmediate(record, { snapshot: meta?.snapshot });
            return;
          }

          if (channel.startsWith("swarm:") || channel.startsWith("terminal:")) {
            emitSequencedEventImmediate(record, {
              snapshot: meta?.snapshot,
              droppable: false,
            });
            return;
          }

          // State-snapshot channels (`browser-title`, `running`): send initial
          // immediately and throttle bursts within the 50ms window to latest state.
          if (meta?.snapshot || coalesceMs <= 0) {
            const existing = pendingStateUpdates.get(channel);
            if (existing?.timer !== null && existing?.timer !== undefined) {
              clearTimeout(existing.timer);
            }
            pendingStateUpdates.delete(channel);
            lastStateSentAt.set(channel, Date.now());
            emitSequencedEventImmediate(record, {
              snapshot: meta?.snapshot,
              droppable: false,
            });
            return;
          }

          const now = Date.now();
          const lastSent = lastStateSentAt.get(channel);
          if (lastSent === undefined || now - lastSent >= coalesceMs) {
            lastStateSentAt.set(channel, now);
            emitSequencedEventImmediate(record, {
              snapshot: false,
              droppable: channel !== "browser-title",
            });
            return;
          }

          const existing = pendingStateUpdates.get(channel);
          if (existing) {
            existing.record = record;
            return;
          }
          const delay = Math.max(1, coalesceMs - (now - lastSent));
          const pending: PendingStateUpdate = {
            record,
            snapshot: false,
            timer: setTimeout(() => flushStateChannel(channel), delay),
          };
          pendingStateUpdates.set(channel, pending);
        };

        const streamListener: ChannelStreamListener = {
          onEvent(record, meta) {
            deliverLiveEvent(record, meta);
          },
          onError(channel, error, status) {
            if (closed) return;
            flushAgentDelta(channel);
            emitFrame({
              type: "channel_error",
              channel,
              error,
              ...(status !== undefined ? { status } : {}),
              timestamp: Date.now(),
            });
          },
          onComment(comment) {
            enqueueText(comment);
          },
        };

        abortHandler = () => cleanup(true);
        if (req.signal.aborted) {
          cleanup(true);
          return;
        }
        req.signal.addEventListener("abort", abortHandler, { once: true });

        // Flush headers immediately before async channel initialization.
        enqueueText(":\n\n");

        // Handle incremental resume if afterSeq / Last-Event-ID was supplied.
        let replayedCount = 0;
        const gappedChannels = new Set<string>();
        const replayedEvents: SequencedEvent<unknown>[] = [];
        const gapDescriptors: Array<{
          channel: string;
          reason: string;
          earliestSeq: number | null;
          latestSeq: number;
        }> = [];

        if (afterSeq !== null) {
          const replayChannelNames = currentUser && currentUser.role === "member"
            ? channelNames.filter((ch) => ch !== "running" && !ch.startsWith("running:"))
            : channelNames;
          const replay = registry.replayAfter(afterSeq, replayChannelNames);
          for (const g of replay.gapChannels) {
            gappedChannels.add(g.channel);
            gapDescriptors.push(g);
          }
          for (const ev of replay.events) {
            replayedEvents.push(ev);
          }
          replayedCount = replayedEvents.length;
        }

        emitFrame({
          type: "connected",
          channels: channelNames,
          latestSeq: registry.getLatestSeq(),
          replayed: replayedCount,
          timestamp: Date.now(),
        });

        // Emit gap signals first so clients know which channels require re-snapshot.
        for (const gap of gapDescriptors) {
          emitFrame({
            type: "gap",
            channel: gap.channel,
            afterSeq,
            earliestSeq: gap.earliestSeq,
            latestSeq: gap.latestSeq,
            reason: gap.reason,
            timestamp: Date.now(),
          });
        }

        // Emit exact replayed events in strict monotonic seq order.
        for (const ev of replayedEvents) {
          emitSequencedEventImmediate(ev, { replay: true, droppable: false });
        }

        const replayedChannels = new Set(replayedEvents.map((ev) => ev.channel));

        // Attach upstream channels.
        for (const spec of channelSpecs) {
          if (closed) break;
          if (spec.kind === "browser-title") {
            try {
              const handle = attachBrowserTitleHub(streamListener);
              channelCleanups.push(handle.unsubscribe);
              void handle.ensureInitial().then((record) => {
                if (closed || !record) return;
                // On fresh connect, always push initial snapshot; on resume, only push
                // if settings changed while disconnected (record.seq > afterSeq).
                if (afterSeq === null) {
                  deliverLiveEvent(record, { snapshot: true });
                } else if (!gappedChannels.has("browser-title") && record.seq > afterSeq) {
                  deliverLiveEvent(record, { snapshot: false });
                }
              }).catch(() => {
                streamListener.onError("browser-title", "Failed to read fresh settings");
              });
            } catch {
              streamListener.onError("browser-title", "Watcher unavailable");
            }
            continue;
          }

          if (spec.kind === "running") {
            const handle = attachRunningHub(spec, streamListener, currentUser);
            channelCleanups.push(handle.unsubscribe);
            void handle.ensureInitial().then((record) => {
              if (closed || !record) return;
              if (afterSeq === null || currentUser?.role === "member") {
                deliverLiveEvent(record, { snapshot: true });
              } else if (!gappedChannels.has(spec.raw) && record.seq > afterSeq) {
                deliverLiveEvent(record, { snapshot: false });
              }
            }).catch(() => {
              streamListener.onError(spec.raw, "Failed to read running status");
            });
            continue;
          }

          if (spec.kind === "agent") {
            const includeInitial =
              afterSeq === null || gappedChannels.has(spec.raw) || !replayedChannels.has(spec.raw);
            const handle = attachAgentChannel(spec, includeInitial, streamListener, currentUser);
            channelCleanups.push(handle.unsubscribe);
          }

          if (spec.kind === "swarm") {
            const includeInitial =
              afterSeq === null || gappedChannels.has(spec.raw) || !replayedChannels.has(spec.raw);
            const handle = attachSwarmChannel(spec, includeInitial, streamListener);
            channelCleanups.push(handle.unsubscribe);
          }

          if (spec.kind === "terminal") {
            const needsFullSnapshot =
              afterSeq === null || gappedChannels.has(spec.raw) || !replayedChannels.has(spec.raw);
            const handle = attachTerminalHub(spec, needsFullSnapshot, streamListener);
            if (!handle) {
              streamListener.onError(spec.raw, "Terminal not found", 404);
              continue;
            }
            channelCleanups.push(handle.unsubscribe);
            const initial = handle.ensureInitial();
            for (const record of initial.records) {
              if (closed) break;
              deliverLiveEvent(record, { snapshot: initial.snapshot });
            }
          }
        }

        heartbeatTimer = setInterval(() => {
          emitFrame({
            type: "heartbeat",
            latestSeq: registry.getLatestSeq(),
            timestamp: Date.now(),
          });
        }, heartbeatMs);
      },
      cancel() {
        cancelStream(false);
      },
    },
    {
      highWaterMark: STREAM_HIGH_WATER_MARK_BYTES,
      size: (chunk) => chunk.byteLength,
    },
  );

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function GET(req: Request): Promise<Response> {
  return withConnectionDiagnostics(req, () => handleGet(req));
}
