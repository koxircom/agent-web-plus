/**
 * Single-connection client-side SSE multiplexer with cross-tab BroadcastChannel
 * leader sharing, monotonic `lastSeq` incremental resume, and gap re-snapshot hooks.
 *
 * Pure browser/isomorphic module (zero Node-only dependencies).
 */

import type { AgentEventSourceLike } from "./agent-event-connection";
import type { BrowserTabAppearance } from "./browser-tab-appearance";
import type { EventSourceListener } from "./native-event-batch-client";

export const MULTIPLEX_EVENTS_ENDPOINT = "/api/events/multiplex";
export const MULTIPLEX_BROADCAST_CHANNEL_NAME = "pi-web-event-mux-v1";
export const MULTIPLEX_BROWSER_TITLE_CHANNEL = "browser-title";
export const LEGACY_BROWSER_TITLE_EVENTS_URL = "/api/ui-settings/browser-title/events";
export const BROWSER_TITLE_SNAPSHOT_URL = "/api/ui-settings/browser-title";

export const DEFAULT_MUX_RECONNECT_BASE_MS = 500;
export const DEFAULT_MUX_RECONNECT_MAX_MS = 30_000;
export const DEFAULT_MUX_HEARTBEAT_TIMEOUT_MS = 45_000;
export const DEFAULT_LEADER_ELECTION_TIMEOUT_MS = 120;
export const DEFAULT_LEADER_HEARTBEAT_MS = 2_500;
export const DEFAULT_LEADER_LEASE_TIMEOUT_MS = 7_500;

export interface MuxEventSourceLike {
  readonly url?: string;
  readonly readyState: number;
  onmessage: ((event: { data: string; lastEventId?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onopen?: ((event: unknown) => void) | null;
  close(): void;
}

export interface MuxBroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export interface MuxDeliveredEvent<TData = unknown> {
  seq: number;
  channel: string;
  data: TData;
  timestamp: number;
  snapshot?: boolean;
  replay?: boolean;
  viaBroadcast?: boolean;
}

export interface MuxGapEvent {
  channel: string;
  afterSeq: number | null;
  earliestSeq: number | null;
  latestSeq: number;
  reason: string;
  timestamp: number;
}

export type MuxConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "follower"
  | "reconnecting"
  | "closed";

export type MuxLeaderRole = "idle" | "direct" | "candidate" | "leader" | "follower";

export interface MuxChannelError {
  message: string;
  channel?: string;
  status?: number;
  consecutiveFailures?: number;
}

export interface MuxChannelSubscriber<TData = unknown> {
  onEvent: (event: MuxDeliveredEvent<TData>) => void;
  onGap?: (gap: MuxGapEvent) => void;
  onError?: (error: MuxChannelError) => void;
  onStatusChange?: (status: MuxConnectionStatus) => void;
  onHeartbeat?: () => void;
}

export interface ClientEventMuxOptions {
  endpoint?: string;
  broadcastChannelName?: string;
  enableBroadcastSharing?: boolean;
  shareAllChannels?: boolean;
  isSharedChannel?: (channel: string) => boolean;
  tabId?: string;
  createEventSource?: (url: string) => MuxEventSourceLike;
  createBroadcastChannel?: (name: string) => MuxBroadcastChannelLike | null;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  heartbeatTimeoutMs?: number;
  leaderElectionTimeoutMs?: number;
  leaderHeartbeatMs?: number;
  leaderLeaseTimeoutMs?: number;
  channelSyncDebounceMs?: number;
}

export interface ClientEventMuxState {
  role: MuxLeaderRole;
  status: MuxConnectionStatus;
  tabId: string;
  leaderTabId: string | null;
  subscribedChannels: string[];
  activeStreamChannels: string[];
  lastSeq: number;
  openConnections: number;
  broadcastAvailable: boolean;
  consecutiveFailures: number;
}

type BroadcastWireMessage =
  | {
      kind: "probe";
      tabId: string;
      channels: string[];
      lastSeq: number;
      ts: number;
    }
  | {
      kind: "leader_hello";
      tabId: string;
      channels: string[];
      lastSeq: number;
      ts: number;
    }
  | {
      kind: "follower_interest";
      tabId: string;
      channels: string[];
      lastSeq: number;
      ts: number;
    }
  | {
      kind: "follower_leave";
      tabId: string;
      ts: number;
    }
  | {
      kind: "event";
      tabId: string;
      event: MuxDeliveredEvent<unknown>;
    }
  | {
      kind: "gap";
      tabId: string;
      gap: MuxGapEvent;
    }
  | {
      kind: "leader_resign";
      tabId: string;
      ts: number;
    };

function defaultIsSharedChannel(channel: string): boolean {
  return (
    channel === MULTIPLEX_BROWSER_TITLE_CHANNEL
    || channel === "running"
    || channel.startsWith("running:")
  );
}

function isStateSnapshotChannel(channel: string): boolean {
  return defaultIsSharedChannel(channel);
}

function generateTabId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `tab-${Date.now().toString(36)}-${rand}`;
}

function defaultCreateEventSource(url: string): MuxEventSourceLike {
  if (typeof EventSource !== "function") {
    throw new Error("EventSource is not available in this environment");
  }
  return new EventSource(url) as unknown as MuxEventSourceLike;
}

function defaultCreateBroadcastChannel(name: string): MuxBroadcastChannelLike | null {
  if (typeof BroadcastChannel !== "function") return null;
  try {
    return new BroadcastChannel(name) as unknown as MuxBroadcastChannelLike;
  } catch {
    return null;
  }
}

function sameSortedArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export class ClientEventMux {
  private readonly endpoint: string;
  private readonly broadcastChannelName: string;
  private readonly enableBroadcastSharing: boolean;
  private readonly isSharedChannelFn: (channel: string) => boolean;
  private readonly tabId: string;
  private readonly createEventSource: (url: string) => MuxEventSourceLike;
  private readonly createBroadcastChannel: (name: string) => MuxBroadcastChannelLike | null;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly leaderElectionTimeoutMs: number;
  private readonly leaderHeartbeatMs: number;
  private readonly leaderLeaseTimeoutMs: number;
  private readonly channelSyncDebounceMs: number;

  private readonly subscribers = new Map<string, Set<MuxChannelSubscriber<unknown>>>();
  private readonly lastSeqByChannel = new Map<string, number>();
  private readonly lastEventByChannel = new Map<string, MuxDeliveredEvent<unknown>>();
  private readonly followerChannels = new Map<string, { channels: string[]; seenAt: number }>();

  private source: MuxEventSourceLike | null = null;
  private activeStreamChannels: string[] = [];
  private bc: MuxBroadcastChannelLike | null = null;
  private broadcastAvailable = false;
  private role: MuxLeaderRole = "idle";
  private status: MuxConnectionStatus = "idle";
  private leaderTabId: string | null = null;
  private lastFollowerInterestSentAt = 0;
  private lastSeq = 0;
  private reconnectAttempts = 0;
  private consecutiveFailures = 0;
  private disposed = false;
  private suspended = false;

  private reconcileScheduled = false;
  private reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private electionTimer: ReturnType<typeof setTimeout> | null = null;
  private leaderHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private leaderLeaseTimer: ReturnType<typeof setTimeout> | null = null;
  private beforeUnloadRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private pageHideHandler: (() => void) | null = null;
  private beforeUnloadHandler: (() => void) | null = null;
  private pageShowHandler: ((event?: { persisted?: boolean }) => void) | null = null;
  private freezeHandler: (() => void) | null = null;
  private resumeHandler: (() => void) | null = null;

  constructor(options: ClientEventMuxOptions = {}) {
    this.endpoint = options.endpoint ?? MULTIPLEX_EVENTS_ENDPOINT;
    this.broadcastChannelName = options.broadcastChannelName ?? MULTIPLEX_BROADCAST_CHANNEL_NAME;
    this.enableBroadcastSharing = options.enableBroadcastSharing !== false;
    this.isSharedChannelFn = options.isSharedChannel
      ?? (options.shareAllChannels ? () => true : defaultIsSharedChannel);
    this.tabId = options.tabId ?? generateTabId();
    this.createEventSource = options.createEventSource ?? defaultCreateEventSource;
    this.createBroadcastChannel = options.createBroadcastChannel ?? defaultCreateBroadcastChannel;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? DEFAULT_MUX_RECONNECT_BASE_MS;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? DEFAULT_MUX_RECONNECT_MAX_MS;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_MUX_HEARTBEAT_TIMEOUT_MS;
    this.leaderElectionTimeoutMs = options.leaderElectionTimeoutMs ?? DEFAULT_LEADER_ELECTION_TIMEOUT_MS;
    this.leaderHeartbeatMs = options.leaderHeartbeatMs ?? DEFAULT_LEADER_HEARTBEAT_MS;
    this.leaderLeaseTimeoutMs = options.leaderLeaseTimeoutMs ?? DEFAULT_LEADER_LEASE_TIMEOUT_MS;
    this.channelSyncDebounceMs = options.channelSyncDebounceMs ?? 0;
  }

  subscribe<TData = unknown>(
    channel: string,
    subscriber: MuxChannelSubscriber<TData>,
  ): () => void {
    const normalized = channel.trim();
    if (!normalized) {
      throw new Error("Channel name must be non-empty");
    }
    this.disposed = false;
    this.attachUnloadHandlers();

    let set = this.subscribers.get(normalized);
    const isNewChannel = !set;
    if (!set) {
      set = new Set();
      this.subscribers.set(normalized, set);
    }
    const typedSub = subscriber as MuxChannelSubscriber<unknown>;
    set.add(typedSub);

    // Deliver cached state immediately (async) to late in-page subscribers on state channels.
    if (isStateSnapshotChannel(normalized)) {
      const cached = this.lastEventByChannel.get(normalized);
      if (cached) {
        queueMicrotask(() => {
          if (this.subscribers.get(normalized)?.has(typedSub)) {
            try {
              typedSub.onEvent(cached);
            } catch {}
          }
        });
      }
    }

    const alreadyStreamingChannel = Boolean(
      this.source && this.activeStreamChannels.includes(normalized),
    );
    const alreadyServedAsFollower = Boolean(
      this.role === "follower" && this.isSharedChannelFn(normalized),
    );

    if (isNewChannel || this.role === "idle") {
      this.scheduleReconcile();
      if (this.status !== "idle" && (alreadyStreamingChannel || alreadyServedAsFollower)) {
        try {
          typedSub.onStatusChange?.(this.status);
        } catch {}
      }
    } else if (this.status !== "idle") {
      try {
        typedSub.onStatusChange?.(this.status);
      } catch {}
    }

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const bucket = this.subscribers.get(normalized);
      if (!bucket) return;
      bucket.delete(typedSub);
      if (bucket.size === 0) {
        this.subscribers.delete(normalized);
        this.scheduleReconcile();
      }
    };
  }

  getLastEvent<TData = unknown>(channel: string): MuxDeliveredEvent<TData> | null {
    return (this.lastEventByChannel.get(channel) as MuxDeliveredEvent<TData> | undefined) ?? null;
  }

  getState(): ClientEventMuxState {
    return {
      role: this.role,
      status: this.status,
      tabId: this.tabId,
      leaderTabId: this.leaderTabId,
      subscribedChannels: [...this.subscribers.keys()].sort(),
      activeStreamChannels: [...this.activeStreamChannels],
      lastSeq: this.lastSeq,
      openConnections: this.source ? 1 : 0,
      broadcastAvailable: this.broadcastAvailable,
      consecutiveFailures: this.consecutiveFailures,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.suspended = false;
    if (this.role === "leader") {
      this.postBroadcast({ kind: "leader_resign", tabId: this.tabId, ts: Date.now() });
    } else if (this.role === "follower") {
      this.postBroadcast({ kind: "follower_leave", tabId: this.tabId, ts: Date.now() });
    }
    this.stopAllTimers();
    this.closeSource();
    this.closeBroadcast();
    this.detachUnloadHandlers();
    this.subscribers.clear();
    this.followerChannels.clear();
    this.role = "idle";
    this.leaderTabId = null;
    this.setStatus("closed");
  }

  private setStatus(next: MuxConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const bucket of this.subscribers.values()) {
      for (const sub of [...bucket]) {
        try {
          sub.onStatusChange?.(next);
        } catch {}
      }
    }
  }

  private getLocalChannels(): string[] {
    return [...this.subscribers.keys()].sort();
  }

  private getLocalSharedChannels(): string[] {
    return this.getLocalChannels().filter((ch) => this.isSharedChannelFn(ch));
  }

  private getLocalPrivateChannels(): string[] {
    return this.getLocalChannels().filter((ch) => !this.isSharedChannelFn(ch));
  }

  private computeDesiredStreamChannels(): string[] {
    const local = this.getLocalChannels();
    if (local.length === 0) return [];
    if (this.role === "follower") {
      // Shared channels come from the leader over BroadcastChannel; only private channels need local SSE.
      return this.getLocalPrivateChannels();
    }
    if (this.role === "leader") {
      const merged = new Set<string>(local);
      const now = Date.now();
      for (const [fid, info] of this.followerChannels.entries()) {
        if (now - info.seenAt > this.leaderLeaseTimeoutMs * 2) {
          this.followerChannels.delete(fid);
          continue;
        }
        for (const ch of info.channels) {
          if (this.isSharedChannelFn(ch)) merged.add(ch);
        }
      }
      return [...merged].sort();
    }
    if (this.role === "candidate") {
      // While waiting for leader election on shared channels, still serve private channels immediately.
      return this.getLocalPrivateChannels();
    }
    // "direct" mode
    return local;
  }

  private scheduleReconcile(): void {
    if (this.disposed || this.suspended) return;
    if (this.channelSyncDebounceMs > 0) {
      if (this.reconcileTimer !== null) clearTimeout(this.reconcileTimer);
      this.reconcileTimer = setTimeout(() => {
        this.reconcileTimer = null;
        this.reconcile();
      }, this.channelSyncDebounceMs);
      return;
    }
    if (this.reconcileScheduled) return;
    this.reconcileScheduled = true;
    queueMicrotask(() => {
      this.reconcileScheduled = false;
      this.reconcile();
    });
  }

  private reconcile(): void {
    if (this.disposed || this.suspended) return;
    const localChannels = this.getLocalChannels();

    if (localChannels.length === 0) {
      if (this.role === "leader") {
        this.postBroadcast({ kind: "leader_resign", tabId: this.tabId, ts: Date.now() });
      } else if (this.role === "follower") {
        this.postBroadcast({ kind: "follower_leave", tabId: this.tabId, ts: Date.now() });
      }
      this.suspended = false;
      this.stopAllTimers();
      this.closeSource();
      this.closeBroadcast();
      this.detachUnloadHandlers();
      this.followerChannels.clear();
      this.role = "idle";
      this.leaderTabId = null;
      this.reconnectAttempts = 0;
      this.consecutiveFailures = 0;
      this.setStatus("idle");
      return;
    }

    const sharedLocal = this.getLocalSharedChannels();

    if (sharedLocal.length > 0 && this.enableBroadcastSharing) {
      this.ensureBroadcastOpen();
      if (this.broadcastAvailable) {
        if (this.role === "idle" || this.role === "direct") {
          this.startLeaderElection();
        } else if (this.role === "follower") {
          this.lastFollowerInterestSentAt = Date.now();
          this.postBroadcast({
            kind: "follower_interest",
            tabId: this.tabId,
            channels: sharedLocal,
            lastSeq: this.lastSeq,
            ts: this.lastFollowerInterestSentAt,
          });
        } else if (this.role === "leader") {
          this.postBroadcast({
            kind: "leader_hello",
            tabId: this.tabId,
            channels: this.computeDesiredStreamChannels(),
            lastSeq: this.lastSeq,
            ts: Date.now(),
          });
        }
      } else {
        this.role = "direct";
      }
    } else {
      // Only non-shared channels or broadcast disabled -> direct local connection.
      if (this.role === "leader") {
        this.postBroadcast({ kind: "leader_resign", tabId: this.tabId, ts: Date.now() });
      } else if (this.role === "follower") {
        this.postBroadcast({ kind: "follower_leave", tabId: this.tabId, ts: Date.now() });
      }
      this.clearLeaderTimers();
      this.closeBroadcast();
      this.role = "direct";
      this.leaderTabId = null;
    }

    this.reconcileStream();
  }

  private reconcileStream(): void {
    if (this.suspended) {
      this.closeSource();
      this.clearReconnectTimer();
      this.clearHeartbeatTimer();
      return;
    }
    const desired = this.computeDesiredStreamChannels();
    if (desired.length === 0) {
      this.closeSource();
      this.clearReconnectTimer();
      this.clearHeartbeatTimer();
      if (this.role === "follower") {
        this.setStatus("follower");
      }
      return;
    }

    if (this.source && sameSortedArray(this.activeStreamChannels, desired)) {
      return;
    }

    this.clearReconnectTimer();
    this.openSource(desired);
  }

  private buildStreamUrl(channels: readonly string[]): string {
    const params = new URLSearchParams();
    params.set("channels", channels.join(","));
    if (this.lastSeq > 0 && channels.every((ch) => this.lastSeqByChannel.has(ch))) {
      params.set("afterSeq", String(this.lastSeq));
    }
    return `${this.endpoint}?${params.toString()}`;
  }

  private openSource(channels: string[]): void {
    if (this.disposed || this.suspended) return;
    this.closeSource();
    this.activeStreamChannels = [...channels];
    const url = this.buildStreamUrl(channels);
    this.setStatus(this.reconnectAttempts > 0 ? "reconnecting" : "connecting");

    let es: MuxEventSourceLike;
    try {
      es = this.createEventSource(url);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.handleSourceFailure(message);
      return;
    }

    this.source = es;
    this.armHeartbeatWatchdog();

    es.onmessage = (message) => {
      if (this.source !== es || this.disposed) return;
      this.armHeartbeatWatchdog();
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(message.data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!parsed || typeof parsed.type !== "string") return;

      if (parsed.type === "connected") {
        this.reconnectAttempts = 0;
        this.consecutiveFailures = 0;
        this.setStatus("connected");
        return;
      }

      if (parsed.type === "heartbeat") {
        this.reconnectAttempts = 0;
        this.consecutiveFailures = 0;
        if (this.status !== "connected") this.setStatus("connected");
        this.notifyHeartbeat();
        return;
      }

      if (parsed.type === "event") {
        const channel = typeof parsed.channel === "string" ? parsed.channel : "";
        if (!channel) return;
        const seqFromBody = typeof parsed.seq === "number" && Number.isSafeInteger(parsed.seq)
          ? parsed.seq
          : 0;
        const seqFromId = message.lastEventId && /^\d+$/.test(message.lastEventId)
          ? Number(message.lastEventId)
          : 0;
        const seq = seqFromBody > 0 ? seqFromBody : seqFromId;
        const delivered: MuxDeliveredEvent<unknown> = {
          seq,
          channel,
          data: parsed.data,
          timestamp: typeof parsed.timestamp === "number" ? parsed.timestamp : Date.now(),
          ...(parsed.snapshot === true ? { snapshot: true } : {}),
          ...(parsed.replay === true ? { replay: true } : {}),
        };
        this.reconnectAttempts = 0;
        this.consecutiveFailures = 0;
        if (this.status !== "connected") this.setStatus("connected");
        this.handleDeliveredEvent(delivered, false);
        return;
      }

      if (parsed.type === "gap") {
        const channel = typeof parsed.channel === "string" ? parsed.channel : "";
        if (!channel) return;
        const gap: MuxGapEvent = {
          channel,
          afterSeq: typeof parsed.afterSeq === "number" ? parsed.afterSeq : null,
          earliestSeq: typeof parsed.earliestSeq === "number" ? parsed.earliestSeq : null,
          latestSeq: typeof parsed.latestSeq === "number" ? parsed.latestSeq : 0,
          reason: typeof parsed.reason === "string" ? parsed.reason : "evicted",
          timestamp: typeof parsed.timestamp === "number" ? parsed.timestamp : Date.now(),
        };
        this.handleGapEvent(gap, false);
        return;
      }

      if (parsed.type === "channel_error") {
        const channel = typeof parsed.channel === "string" ? parsed.channel : undefined;
        const msg = typeof parsed.error === "string" ? parsed.error : "Channel error";
        const status = typeof parsed.status === "number" ? parsed.status : undefined;
        this.notifyError({ message: msg, channel, status });
      }
    };

    es.onerror = () => {
      if (this.source !== es || this.disposed) return;
      this.handleSourceFailure("Multiplex event stream disconnected");
    };
  }

  private handleDeliveredEvent(event: MuxDeliveredEvent<unknown>, viaBroadcast: boolean): void {
    const prevSeq = this.lastSeqByChannel.get(event.channel) ?? 0;
    if (event.seq > 0 && event.seq <= prevSeq && !event.snapshot) {
      return;
    }
    if (event.seq > 0) {
      if (event.seq > prevSeq) {
        this.lastSeqByChannel.set(event.channel, event.seq);
      }
      if (event.seq > this.lastSeq) {
        this.lastSeq = event.seq;
      }
    }

    if (isStateSnapshotChannel(event.channel)) {
      this.lastEventByChannel.set(event.channel, event);
    }

    const delivered: MuxDeliveredEvent<unknown> = viaBroadcast
      ? { ...event, viaBroadcast: true }
      : event;

    const bucket = this.subscribers.get(event.channel);
    if (bucket) {
      for (const sub of [...bucket]) {
        try {
          sub.onEvent(delivered);
        } catch {}
      }
    }

    if (!viaBroadcast && this.role === "leader" && this.isSharedChannelFn(event.channel)) {
      this.postBroadcast({
        kind: "event",
        tabId: this.tabId,
        event,
      });
    }
  }

  private handleGapEvent(gap: MuxGapEvent, viaBroadcast: boolean): void {
    if (gap.reason === "ahead") {
      this.lastSeq = gap.latestSeq;
      this.lastSeqByChannel.clear();
    } else if (gap.latestSeq > this.lastSeq) {
      this.lastSeq = gap.latestSeq;
    }

    const bucket = this.subscribers.get(gap.channel);
    if (bucket) {
      for (const sub of [...bucket]) {
        try {
          sub.onGap?.(gap);
        } catch {}
      }
    }

    if (!viaBroadcast && this.role === "leader" && this.isSharedChannelFn(gap.channel)) {
      this.postBroadcast({
        kind: "gap",
        tabId: this.tabId,
        gap,
      });
    }
  }

  private notifyHeartbeat(): void {
    for (const bucket of this.subscribers.values()) {
      for (const sub of [...bucket]) {
        try {
          sub.onHeartbeat?.();
        } catch {}
      }
    }
  }

  private notifyError(error: MuxChannelError): void {
    if (error.channel) {
      const bucket = this.subscribers.get(error.channel);
      if (bucket) {
        for (const sub of [...bucket]) {
          try {
            sub.onError?.(error);
          } catch {}
        }
      }
      return;
    }
    for (const bucket of this.subscribers.values()) {
      for (const sub of [...bucket]) {
        try {
          sub.onError?.(error);
        } catch {}
      }
    }
  }

  private handleSourceFailure(message: string): void {
    this.closeSource();
    this.clearHeartbeatTimer();
    this.consecutiveFailures += 1;
    this.reconnectAttempts += 1;
    this.setStatus("reconnecting");
    this.notifyError({
      message,
      consecutiveFailures: this.consecutiveFailures,
    });

    if (this.disposed || this.computeDesiredStreamChannels().length === 0) return;

    const delay = Math.min(
      this.reconnectBaseDelayMs * 2 ** Math.min(this.reconnectAttempts - 1, 10),
      this.reconnectMaxDelayMs,
    );
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed) return;
      const desired = this.computeDesiredStreamChannels();
      if (desired.length > 0) {
        this.openSource(desired);
      }
    }, delay);
  }

  private armHeartbeatWatchdog(): void {
    this.clearHeartbeatTimer();
    if (this.heartbeatTimeoutMs <= 0 || !this.source) return;
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      if (!this.disposed && this.source) {
        this.handleSourceFailure("Multiplex event stream heartbeat timeout");
      }
    }, this.heartbeatTimeoutMs);
  }

  private ensureBroadcastOpen(): void {
    if (this.bc) return;
    const channel = this.createBroadcastChannel(this.broadcastChannelName);
    if (!channel) {
      this.broadcastAvailable = false;
      return;
    }
    this.bc = channel;
    this.broadcastAvailable = true;
    this.attachUnloadHandlers();

    channel.onmessage = (evt) => {
      if (this.disposed || !evt || typeof evt.data !== "object" || evt.data === null) return;
      this.handleBroadcastMessage(evt.data as BroadcastWireMessage);
    };
  }

  private postBroadcast(msg: BroadcastWireMessage): void {
    if (!this.bc) return;
    try {
      this.bc.postMessage(msg);
    } catch {}
  }

  private startLeaderElection(): void {
    this.clearLeaderTimers();
    this.role = "candidate";
    this.leaderTabId = null;

    this.postBroadcast({
      kind: "probe",
      tabId: this.tabId,
      channels: this.getLocalSharedChannels(),
      lastSeq: this.lastSeq,
      ts: Date.now(),
    });

    this.electionTimer = setTimeout(() => {
      this.electionTimer = null;
      if (this.disposed || this.role !== "candidate") return;
      this.becomeLeader();
    }, this.leaderElectionTimeoutMs);
  }

  private becomeLeader(): void {
    this.clearLeaderTimers();
    this.role = "leader";
    this.leaderTabId = this.tabId;
    this.postBroadcast({
      kind: "leader_hello",
      tabId: this.tabId,
      channels: this.computeDesiredStreamChannels(),
      lastSeq: this.lastSeq,
      ts: Date.now(),
    });
    this.leaderHeartbeatTimer = setInterval(() => {
      if (this.disposed || this.role !== "leader") return;
      this.postBroadcast({
        kind: "leader_hello",
        tabId: this.tabId,
        channels: this.computeDesiredStreamChannels(),
        lastSeq: this.lastSeq,
        ts: Date.now(),
      });
    }, this.leaderHeartbeatMs);
    this.reconcileStream();
  }

  private becomeFollower(leaderId: string): void {
    const prevRole = this.role;
    this.clearLeaderTimers();
    this.role = "follower";
    this.leaderTabId = leaderId;
    this.resetLeaderLeaseTimer();

    const sharedLocal = this.getLocalSharedChannels();
    this.lastFollowerInterestSentAt = Date.now();
    this.postBroadcast({
      kind: "follower_interest",
      tabId: this.tabId,
      channels: sharedLocal,
      lastSeq: this.lastSeq,
      ts: this.lastFollowerInterestSentAt,
    });

    if (prevRole !== "follower") {
      this.reconcileStream();
    }
  }

  private resetLeaderLeaseTimer(): void {
    if (this.leaderLeaseTimer !== null) clearTimeout(this.leaderLeaseTimer);
    this.leaderLeaseTimer = setTimeout(() => {
      this.leaderLeaseTimer = null;
      if (this.disposed || this.role !== "follower") return;
      if (this.getLocalSharedChannels().length > 0) {
        this.startLeaderElection();
      }
    }, this.leaderLeaseTimeoutMs);
  }

  private handleBroadcastMessage(msg: BroadcastWireMessage): void {
    if (!msg || typeof msg.kind !== "string" || msg.tabId === this.tabId) return;

    if (msg.kind === "probe") {
      if (this.role === "leader") {
        if (Array.isArray(msg.channels) && msg.channels.length > 0) {
          this.followerChannels.set(msg.tabId, { channels: msg.channels, seenAt: Date.now() });
          this.reconcileStream();
        }
        this.postBroadcast({
          kind: "leader_hello",
          tabId: this.tabId,
          channels: this.computeDesiredStreamChannels(),
          lastSeq: this.lastSeq,
          ts: Date.now(),
        });
        this.replayCachedSharedEvents(msg.channels);
      } else if (this.role === "candidate" && msg.tabId < this.tabId) {
        // Yield to lower tabId candidate by extending our election wait slightly.
        if (this.electionTimer !== null) {
          clearTimeout(this.electionTimer);
          this.electionTimer = setTimeout(() => {
            this.electionTimer = null;
            if (!this.disposed && this.role === "candidate") {
              this.becomeLeader();
            }
          }, this.leaderElectionTimeoutMs * 2);
        }
      }
      return;
    }

    if (msg.kind === "leader_hello") {
      if (this.role === "leader") {
        // Split-brain resolution: lexicographically smaller tabId stays leader.
        if (msg.tabId < this.tabId) {
          this.becomeFollower(msg.tabId);
        } else {
          this.postBroadcast({
            kind: "leader_hello",
            tabId: this.tabId,
            channels: this.computeDesiredStreamChannels(),
            lastSeq: this.lastSeq,
            ts: Date.now(),
          });
        }
        return;
      }
      if (this.getLocalSharedChannels().length > 0) {
        if (this.role === "follower" && this.leaderTabId === msg.tabId) {
          this.resetLeaderLeaseTimer();
          const now = Date.now();
          const refreshIntervalMs = Math.max(50, Math.floor(this.leaderLeaseTimeoutMs / 2));
          if (now - this.lastFollowerInterestSentAt >= refreshIntervalMs) {
            this.lastFollowerInterestSentAt = now;
            this.postBroadcast({
              kind: "follower_interest",
              tabId: this.tabId,
              channels: this.getLocalSharedChannels(),
              lastSeq: this.lastSeq,
              ts: now,
            });
          }
        } else {
          this.becomeFollower(msg.tabId);
        }
      }
      return;
    }

    if (msg.kind === "follower_interest") {
      if (this.role !== "leader") return;
      const requested = Array.isArray(msg.channels) ? msg.channels : [];
      const prevSet = new Set(this.followerChannels.get(msg.tabId)?.channels ?? []);
      const addedChannels = requested.filter((ch) => !prevSet.has(ch));
      if (requested.length === 0) {
        this.followerChannels.delete(msg.tabId);
      } else {
        this.followerChannels.set(msg.tabId, { channels: requested, seenAt: Date.now() });
      }
      this.reconcileStream();
      if (addedChannels.length > 0) {
        this.replayCachedSharedEvents(addedChannels);
      }
      return;
    }

    if (msg.kind === "follower_leave") {
      if (this.role === "leader" && this.followerChannels.delete(msg.tabId)) {
        this.reconcileStream();
      }
      return;
    }

    if (msg.kind === "leader_resign") {
      if (this.role === "follower" && this.leaderTabId === msg.tabId) {
        if (this.getLocalSharedChannels().length > 0) {
          this.startLeaderElection();
        }
      }
      return;
    }

    if (msg.kind === "event") {
      if (this.role === "follower" && msg.event && typeof msg.event.channel === "string") {
        this.resetLeaderLeaseTimer();
        this.handleDeliveredEvent(msg.event, true);
      }
      return;
    }

    if (msg.kind === "gap") {
      if (this.role === "follower" && msg.gap && typeof msg.gap.channel === "string") {
        this.resetLeaderLeaseTimer();
        this.handleGapEvent(msg.gap, true);
      }
    }
  }

  private replayCachedSharedEvents(channels: readonly string[]): void {
    if (!Array.isArray(channels)) return;
    for (const ch of channels) {
      if (!this.isSharedChannelFn(ch)) continue;
      const cached = this.lastEventByChannel.get(ch);
      if (cached) {
        this.postBroadcast({
          kind: "event",
          tabId: this.tabId,
          event: cached,
        });
      }
    }
  }

  private suspendForPageLifecycle(): void {
    if (this.disposed || this.suspended) return;
    this.suspended = true;
    if (this.role === "leader") {
      this.postBroadcast({ kind: "leader_resign", tabId: this.tabId, ts: Date.now() });
    } else if (this.role === "follower") {
      this.postBroadcast({ kind: "follower_leave", tabId: this.tabId, ts: Date.now() });
    }
    this.stopAllTimers();
    this.closeSource();
    this.followerChannels.clear();
    this.role = "idle";
    this.leaderTabId = null;
  }

  private resumeFromPageLifecycle(): void {
    if (this.disposed) return;
    if (this.beforeUnloadRecoveryTimer !== null) {
      clearTimeout(this.beforeUnloadRecoveryTimer);
      this.beforeUnloadRecoveryTimer = null;
    }
    const wasSuspended = this.suspended;
    this.suspended = false;
    if ((wasSuspended || !this.source) && this.subscribers.size > 0) {
      this.scheduleReconcile();
    }
  }

  private attachUnloadHandlers(): void {
    if (this.pageHideHandler || typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return;
    }
    // Release the HTTP/1.1 SSE socket immediately when the tab hides, reloads,
    // enters bfcache, or is frozen by browser Memory Saver so it never wedges
    // Chrome's 6-connection-per-origin pool.
    this.pageHideHandler = () => {
      this.suspendForPageLifecycle();
    };
    this.beforeUnloadHandler = () => {
      if (this.disposed) return;
      if (this.role === "leader") {
        this.postBroadcast({ kind: "leader_resign", tabId: this.tabId, ts: Date.now() });
      } else if (this.role === "follower") {
        this.postBroadcast({ kind: "follower_leave", tabId: this.tabId, ts: Date.now() });
      }
      this.stopAllTimers();
      this.closeSource();
      this.followerChannels.clear();
      this.role = "idle";
      this.leaderTabId = null;
      // If the user cancels navigation, recover cleanly without leaving the tab offline.
      this.beforeUnloadRecoveryTimer = setTimeout(() => {
        this.beforeUnloadRecoveryTimer = null;
        if (!this.disposed && !this.suspended && this.subscribers.size > 0 && !this.source) {
          this.scheduleReconcile();
        }
      }, 1_500);
    };
    this.pageShowHandler = () => {
      this.resumeFromPageLifecycle();
    };
    window.addEventListener("pagehide", this.pageHideHandler);
    window.addEventListener("beforeunload", this.beforeUnloadHandler);
    window.addEventListener("pageshow", this.pageShowHandler);
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      this.freezeHandler = () => {
        this.suspendForPageLifecycle();
      };
      this.resumeHandler = () => {
        this.resumeFromPageLifecycle();
      };
      document.addEventListener("freeze", this.freezeHandler);
      document.addEventListener("resume", this.resumeHandler);
    }
  }

  private detachUnloadHandlers(): void {
    if (this.pageHideHandler && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("pagehide", this.pageHideHandler);
      if (this.beforeUnloadHandler) window.removeEventListener("beforeunload", this.beforeUnloadHandler);
      if (this.pageShowHandler) window.removeEventListener("pageshow", this.pageShowHandler);
    }
    this.pageHideHandler = null;
    this.beforeUnloadHandler = null;
    this.pageShowHandler = null;
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      if (this.freezeHandler) document.removeEventListener("freeze", this.freezeHandler);
      if (this.resumeHandler) document.removeEventListener("resume", this.resumeHandler);
    }
    this.freezeHandler = null;
    this.resumeHandler = null;
  }

  private closeSource(): void {
    if (!this.source) return;
    const prev = this.source;
    this.source = null;
    this.activeStreamChannels = [];
    prev.onmessage = null;
    prev.onerror = null;
    try {
      prev.close();
    } catch {}
  }

  private closeBroadcast(): void {
    if (!this.bc) return;
    const prev = this.bc;
    this.bc = null;
    this.broadcastAvailable = false;
    prev.onmessage = null;
    try {
      prev.close();
    } catch {}
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearHeartbeatTimer(): void {
    if (this.heartbeatTimer !== null) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearLeaderTimers(): void {
    if (this.electionTimer !== null) {
      clearTimeout(this.electionTimer);
      this.electionTimer = null;
    }
    if (this.leaderHeartbeatTimer !== null) {
      clearInterval(this.leaderHeartbeatTimer);
      this.leaderHeartbeatTimer = null;
    }
    if (this.leaderLeaseTimer !== null) {
      clearTimeout(this.leaderLeaseTimer);
      this.leaderLeaseTimer = null;
    }
  }

  private stopAllTimers(): void {
    if (this.reconcileTimer !== null) {
      clearTimeout(this.reconcileTimer);
      this.reconcileTimer = null;
    }
    if (this.beforeUnloadRecoveryTimer !== null) {
      clearTimeout(this.beforeUnloadRecoveryTimer);
      this.beforeUnloadRecoveryTimer = null;
    }
    this.clearReconnectTimer();
    this.clearHeartbeatTimer();
    this.clearLeaderTimers();
  }
}

let sharedClientMux: ClientEventMux | null = null;

export function getSharedClientEventMux(options?: ClientEventMuxOptions): ClientEventMux {
  if (!sharedClientMux) {
    sharedClientMux = new ClientEventMux(options);
  }
  return sharedClientMux;
}

export function resetSharedClientEventMuxForTesting(): void {
  if (sharedClientMux) {
    sharedClientMux.dispose();
    sharedClientMux = null;
  }
}

export interface ClientBrowserTitleSnapshot {
  version: number;
  revision: number;
  title: string;
  customTitle: string;
  appearance?: BrowserTabAppearance | null;
}

export interface ClientBrowserTitleSubscriber {
  onSnapshot: (snapshot: ClientBrowserTitleSnapshot) => void;
  onError?: (err: { error: string }) => void;
  onGap?: (gap: MuxGapEvent) => void;
  onFallback?: (info: { mode: "legacy-sse"; reason: string }) => void;
}

export interface ClientBrowserTitleSubscribeOptions {
  mux?: ClientEventMux;
  preferMultiplex?: boolean;
  fallbackToLegacy?: boolean;
  multiplexFallbackAfterErrors?: number;
  legacyEventsUrl?: string;
  snapshotUrl?: string;
  createEventSource?: (url: string) => MuxEventSourceLike;
  fetchImpl?: typeof fetch;
}

export interface ClientBrowserTitleSubscriptionHandle {
  unsubscribe: () => void;
  getTransportMode: () => "multiplex" | "legacy-sse" | "closed";
  getLastRevision: () => number;
  resyncSnapshot: () => Promise<ClientBrowserTitleSnapshot | null>;
}

function parseClientBrowserTitleSnapshot(value: unknown): ClientBrowserTitleSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  if (rec.version !== 1) return null;
  if (typeof rec.revision !== "number" || !Number.isSafeInteger(rec.revision) || rec.revision < 0) {
    return null;
  }
  if (typeof rec.title !== "string") return null;
  const customTitle = typeof rec.customTitle === "string" ? rec.customTitle : rec.title.trim();
  const snapshot: ClientBrowserTitleSnapshot = {
    version: 1,
    revision: rec.revision,
    title: rec.title,
    customTitle,
    ...(rec.appearance !== undefined ? { appearance: rec.appearance as BrowserTabAppearance | null } : {}),
  };
  return snapshot;
}

/**
 * Subscribe to live browser-title updates on the client:
 * prefers the shared `/api/events/multiplex` channel (with cross-tab BroadcastChannel
 * sharing and `gap` snapshot resync) and gracefully falls back to the legacy
 * `/api/ui-settings/browser-title/events` SSE endpoint if multiplex is unavailable.
 */
export function subscribeBrowserTitleViaMux(
  subscriber: ClientBrowserTitleSubscriber,
  options: ClientBrowserTitleSubscribeOptions = {},
): ClientBrowserTitleSubscriptionHandle {
  const preferMultiplex = options.preferMultiplex !== false;
  const fallbackToLegacy = options.fallbackToLegacy !== false;
  const fallbackThreshold = Math.max(1, options.multiplexFallbackAfterErrors ?? 1);
  const legacyEventsUrl = options.legacyEventsUrl ?? LEGACY_BROWSER_TITLE_EVENTS_URL;
  const snapshotUrl = options.snapshotUrl ?? BROWSER_TITLE_SNAPSHOT_URL;
  const createEventSource = options.createEventSource ?? defaultCreateEventSource;
  const fetchFn = options.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);

  let mode: "multiplex" | "legacy-sse" | "closed" = preferMultiplex ? "multiplex" : "legacy-sse";
  let lastRevision = -1;
  let lastSignature = "";
  let receivedAnyMultiplexSnapshot = false;
  let multiplexErrors = 0;
  let unsubMux: (() => void) | null = null;
  let legacySource: MuxEventSourceLike | null = null;

  const deliverSnapshot = (raw: unknown): ClientBrowserTitleSnapshot | null => {
    if (mode === "closed") return null;
    const parsed = parseClientBrowserTitleSnapshot(raw);
    if (!parsed) return null;
    if (parsed.revision < lastRevision) return null;
    const signature = JSON.stringify([parsed.revision, parsed.title, parsed.appearance ?? null]);
    if (parsed.revision === lastRevision && signature === lastSignature) {
      return parsed;
    }
    lastRevision = parsed.revision;
    lastSignature = signature;
    try {
      subscriber.onSnapshot(parsed);
    } catch {}
    return parsed;
  };

  const isClosed = (): boolean => mode === "closed";

  const resyncSnapshot = async (): Promise<ClientBrowserTitleSnapshot | null> => {
    if (isClosed() || !fetchFn) return null;
    try {
      const res = await fetchFn(snapshotUrl, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!res.ok || isClosed()) return null;
      const body = await res.json();
      return deliverSnapshot(body);
    } catch {
      return null;
    }
  };

  const closeLegacy = () => {
    if (!legacySource) return;
    const prev = legacySource;
    legacySource = null;
    prev.onmessage = null;
    prev.onerror = null;
    try {
      prev.close();
    } catch {}
  };

  const startLegacy = (reason?: string) => {
    if (mode === "closed") return;
    if (unsubMux) {
      try { unsubMux(); } catch {}
      unsubMux = null;
    }
    mode = "legacy-sse";
    if (reason) {
      try {
        subscriber.onFallback?.({ mode: "legacy-sse", reason });
      } catch {}
    }
    try {
      const es = createEventSource(legacyEventsUrl);
      legacySource = es;
      es.onmessage = (evt) => {
        if (legacySource !== es || mode === "closed") return;
        try {
          deliverSnapshot(JSON.parse(evt.data));
        } catch {}
      };
      es.onerror = () => {
        if (legacySource !== es || mode === "closed") return;
        try {
          subscriber.onError?.({ error: "Legacy browser-title SSE error" });
        } catch {}
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      try {
        subscriber.onError?.({ error: msg || "Failed to connect legacy browser-title SSE" });
      } catch {}
    }
  };

  if (preferMultiplex) {
    const mux = options.mux ?? getSharedClientEventMux();
    unsubMux = mux.subscribe(MULTIPLEX_BROWSER_TITLE_CHANNEL, {
      onEvent(event) {
        if (mode !== "multiplex") return;
        const delivered = deliverSnapshot(event.data);
        if (delivered) {
          receivedAnyMultiplexSnapshot = true;
          multiplexErrors = 0;
        }
      },
      onGap(gap) {
        if (mode !== "multiplex") return;
        try {
          subscriber.onGap?.(gap);
        } catch {}
        void resyncSnapshot();
      },
      onError(err) {
        if (mode !== "multiplex") return;
        multiplexErrors += 1;
        if (!receivedAnyMultiplexSnapshot && fallbackToLegacy && multiplexErrors >= fallbackThreshold) {
          startLegacy(err.message);
          return;
        }
        try {
          subscriber.onError?.({ error: err.message });
        } catch {}
      },
    });
  } else {
    startLegacy();
  }

  return {
    unsubscribe: () => {
      if (mode === "closed") return;
      mode = "closed";
      if (unsubMux) {
        try { unsubMux(); } catch {}
        unsubMux = null;
      }
      closeLegacy();
    },
    getTransportMode: () => mode,
    getLastRevision: () => lastRevision,
    resyncSnapshot,
  };
}


export interface MultiplexedAgentEventSourceOptions {
  mux?: ClientEventMux;
  preferMultiplex?: boolean;
  fallbackToBatch?: boolean;
  fallbackAfterErrors?: number;
  createBatchSource?: (sessionId: string) => AgentEventSourceLike;
}

type FullAgentEventSourceLike = AgentEventSourceLike & {
  onopen?: ((event: Event) => void) | null;
  addEventListener?(type: string, listener: EventSourceListener): void;
  removeEventListener?(type: string, listener: EventSourceListener): void;
  dispatchEvent?(event: Event): boolean;
};

/**
 * Adapts the shared `/api/events/multiplex` `agent:<sessionId>` channel to the
 * browser EventSource-compatible `AgentEventSourceLike` contract, with automatic
 * fallback to `createAgentEventBatchSource(sessionId)` on `gap` or mux failure.
 */
export class MultiplexedAgentEventSource implements AgentEventSourceLike {
  public static readonly CONNECTING = 0;
  public static readonly OPEN = 1;
  public static readonly CLOSED = 2;

  public readonly CONNECTING = 0;
  public readonly OPEN = 1;
  public readonly CLOSED = 2;

  public readonly sessionId: string;
  public readyState = MultiplexedAgentEventSource.CONNECTING;
  public onmessage: ((event: MessageEvent<string>) => void) | null = null;
  public onerror: ((event: Event) => void) | null = null;
  public onopen: ((event: Event) => void) | null = null;

  private readonly channel: string;
  private readonly fallbackToBatch: boolean;
  private readonly fallbackAfterErrors: number;
  private readonly createBatchSource?: (sessionId: string) => AgentEventSourceLike;
  private readonly listeners = new Map<string, Set<EventSourceListener>>();

  private mode: "multiplex" | "batch" | "closed";
  private unsubMux: (() => void) | null = null;
  private batchSource: FullAgentEventSourceLike | null = null;
  private muxErrorCount = 0;
  private isStreaming = false;
  private hasPendingQueue = false;

  constructor(
    sessionId: string,
    options: MultiplexedAgentEventSourceOptions = {},
  ) {
    this.sessionId = sessionId;
    this.channel = `agent:${sessionId}`;
    this.fallbackToBatch = options.fallbackToBatch !== false;
    this.fallbackAfterErrors = Math.max(1, options.fallbackAfterErrors ?? 1);
    this.createBatchSource = options.createBatchSource;

    const preferMultiplex = options.preferMultiplex !== false;
    if (!preferMultiplex) {
      this.mode = "batch";
      this.startBatchFallback();
      return;
    }

    this.mode = "multiplex";
    const mux = options.mux ?? getSharedClientEventMux();
    this.unsubMux = mux.subscribe(this.channel, {
      onEvent: (delivered) => {
        if (this.mode !== "multiplex" || this.readyState === MultiplexedAgentEventSource.CLOSED) return;
        this.muxErrorCount = 0;
        const payload = delivered.data;
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
        const record = payload as Record<string, unknown>;
        const eventType = typeof record.type === "string" ? record.type : "";
        if (!eventType) return;

        this.trackAgentLifecycleState(eventType, record);
        this.ensureOpen();
        if (this.mode !== "multiplex" || this.readyState === MultiplexedAgentEventSource.CLOSED) return;

        this.deliverAgentPayload(eventType, record);
        if (eventType === "session_shutdown") {
          this.emitErrorEvent();
        }
      },
      onHeartbeat: () => {
        if (this.mode !== "multiplex" || this.readyState !== MultiplexedAgentEventSource.OPEN) return;
        const msgEvent = new MessageEvent("message", {
          data: JSON.stringify({ type: "heartbeat" }),
        });
        this.onmessage?.(msgEvent);
        this.dispatchEvent(msgEvent);
      },
      onGap: () => {
        if (this.mode !== "multiplex" || this.readyState === MultiplexedAgentEventSource.CLOSED) return;
        if (this.fallbackToBatch) {
          this.switchToBatch();
        } else {
          this.emitErrorEvent();
        }
      },
      onError: (err) => {
        if (this.mode !== "multiplex" || this.readyState === MultiplexedAgentEventSource.CLOSED) return;
        this.muxErrorCount += 1;
        if (this.fallbackToBatch && (err.channel === this.channel || this.muxErrorCount >= this.fallbackAfterErrors)) {
          this.switchToBatch();
          return;
        }
        this.emitErrorEvent();
      },
    });
  }

  public addEventListener(type: string, listener: EventSourceListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  public removeEventListener(type: string, listener: EventSourceListener): void {
    const set = this.listeners.get(type);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) {
      this.listeners.delete(type);
    }
  }

  public dispatchEvent(event: Event): boolean {
    const set = this.listeners.get(event.type);
    if (set) {
      for (const listener of [...set]) {
        try {
          listener(event as MessageEvent<string> | Event);
        } catch (e) {
          console.error("[agent-web] MultiplexedAgentEventSource listener error:", e);
        }
      }
    }
    return true;
  }

  public getTransportMode(): "multiplex" | "batch" | "closed" {
    return this.mode;
  }

  public getSessionActivityState(): { isStreaming: boolean; hasPendingQueue: boolean } {
    return { isStreaming: this.isStreaming, hasPendingQueue: this.hasPendingQueue };
  }

  public close(): void {
    if (this.readyState === MultiplexedAgentEventSource.CLOSED) return;
    this.readyState = MultiplexedAgentEventSource.CLOSED;
    this.mode = "closed";
    if (this.unsubMux) {
      try { this.unsubMux(); } catch {}
      this.unsubMux = null;
    }
    if (this.batchSource) {
      try { this.batchSource.close(); } catch {}
      this.batchSource = null;
    }
    this.listeners.clear();
  }

  private trackAgentLifecycleState(eventType: string, record: Record<string, unknown>): void {
    if (eventType === "connected") {
      this.isStreaming = Boolean(record.isStreaming);
    } else if (eventType === "agent_start") {
      this.isStreaming = true;
    } else if (eventType === "agent_end") {
      this.isStreaming = false;
    } else if (eventType === "queue_update") {
      const steering = record.steering;
      const followUp = record.followUp;
      this.hasPendingQueue =
        (Array.isArray(steering) && steering.length > 0)
        || (Array.isArray(followUp) && followUp.length > 0);
    }
  }

  private ensureOpen(): void {
    if (this.readyState !== MultiplexedAgentEventSource.CONNECTING) return;
    this.readyState = MultiplexedAgentEventSource.OPEN;
    const openEvent = new Event("open");
    this.onopen?.(openEvent);
    this.dispatchEvent(openEvent);
  }

  private deliverAgentPayload(eventType: string, payload: Record<string, unknown>): void {
    const msgEvent = new MessageEvent("message", {
      data: JSON.stringify(payload),
    });
    this.onmessage?.(msgEvent);
    this.dispatchEvent(msgEvent);
    if (this.readyState === MultiplexedAgentEventSource.CLOSED) return;
    if (eventType && eventType !== "message") {
      this.dispatchEvent(new CustomEvent(eventType, { detail: payload }));
    }
  }

  private emitErrorEvent(): void {
    if (this.readyState === MultiplexedAgentEventSource.CLOSED) return;
    const errEvent = new Event("error");
    this.onerror?.(errEvent);
    this.dispatchEvent(errEvent);
  }

  private switchToBatch(): void {
    if (this.mode !== "multiplex" || this.readyState === MultiplexedAgentEventSource.CLOSED) return;
    if (this.unsubMux) {
      try { this.unsubMux(); } catch {}
      this.unsubMux = null;
    }
    this.mode = "batch";
    this.startBatchFallback();
  }

  private startBatchFallback(): void {
    if (this.readyState === MultiplexedAgentEventSource.CLOSED || this.mode !== "batch") return;
    if (this.createBatchSource) {
      this.attachBatchSourceFactory(this.createBatchSource);
      return;
    }
    void import("./native-event-batch-client")
      .then((mod) => {
        if (this.readyState === MultiplexedAgentEventSource.CLOSED || this.mode !== "batch" || this.batchSource) {
          return;
        }
        this.attachBatchSourceFactory(mod.createAgentEventBatchSource);
      })
      .catch(() => {
        if (this.readyState === MultiplexedAgentEventSource.CLOSED || this.mode !== "batch") return;
        this.emitErrorEvent();
      });
  }

  private attachBatchSourceFactory(factory: (sessionId: string) => AgentEventSourceLike): void {
    if (this.readyState === MultiplexedAgentEventSource.CLOSED || this.mode !== "batch") return;
    let batch: FullAgentEventSourceLike;
    try {
      batch = factory(this.sessionId) as FullAgentEventSourceLike;
    } catch {
      this.emitErrorEvent();
      return;
    }
    this.batchSource = batch;

    batch.onopen = () => {
      if (this.batchSource !== batch || this.readyState === MultiplexedAgentEventSource.CLOSED) return;
      this.ensureOpen();
    };

    batch.onmessage = (message) => {
      if (this.batchSource !== batch || this.readyState === MultiplexedAgentEventSource.CLOSED) return;
      this.ensureOpen();
      if (this.batchSource !== batch || this.readyState === MultiplexedAgentEventSource.CLOSED) return;
      try {
        const parsed = JSON.parse(message.data) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
          this.trackAgentLifecycleState(parsed.type, parsed);
          this.deliverAgentPayload(parsed.type, parsed);
          return;
        }
      } catch {}
      const forwarded = new MessageEvent("message", { data: message.data });
      this.onmessage?.(forwarded);
      this.dispatchEvent(forwarded);
    };

    batch.onerror = () => {
      if (this.batchSource !== batch || this.readyState === MultiplexedAgentEventSource.CLOSED) return;
      this.emitErrorEvent();
    };
  }
}

export function createMultiplexedAgentEventSource(
  sessionId: string,
  options?: MultiplexedAgentEventSourceOptions,
): AgentEventSourceLike {
  return new MultiplexedAgentEventSource(sessionId, options);
}

export interface ClientTerminalOutputEvent {
  type: "output";
  data: string;
  offset: number;
  reset?: boolean;
}

export interface ClientTerminalCallbacks {
  onOutput: (event: ClientTerminalOutputEvent) => void;
  onExit?: (exitCode: number) => void;
  onClosed?: () => void;
  onReady?: () => void;
  onError?: (error: { message: string; status?: number }) => void;
  onFallback?: (info: { mode: "batch-poll"; reason: string }) => void;
  onGap?: (gap: MuxGapEvent) => void;
}

export interface ClientTerminalSubscribeOptions {
  mux?: ClientEventMux;
  preferMultiplex?: boolean;
  fallbackToBatchPoll?: boolean;
  multiplexFallbackAfterErrors?: number;
  initialOffset?: number;
  fetchImpl?: typeof fetch;
  activePollIntervalMs?: number;
  idlePollIntervalMs?: number;
  errorPollIntervalMs?: number;
  isOnline?: () => boolean;
}

export interface ClientTerminalSubscriptionHandle {
  unsubscribe: () => void;
  getTransportMode: () => "multiplex" | "batch-poll" | "closed";
  getLastOffset: () => number | undefined;
}

/**
 * Subscribe to `terminal:<terminalId>` via the shared `/api/events/multiplex`
 * stream, deduplicating repeated snapshots by `offset <= lastOffset`, handling
 * `exit`/`closed` lifecycle transitions, and falling back to short-batch JSON
 * polling (`/api/terminal/<id>/events?format=batch`) when multiplex is unavailable.
 */
export function subscribeTerminalViaMux(
  terminalId: string,
  callbacks: ClientTerminalCallbacks,
  options: ClientTerminalSubscribeOptions = {},
): ClientTerminalSubscriptionHandle {
  const preferMultiplex = options.preferMultiplex !== false;
  const fallbackToBatchPoll = options.fallbackToBatchPoll !== false;
  const fallbackThreshold = Math.max(1, options.multiplexFallbackAfterErrors ?? 1);
  const fetchFn = options.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  const activePollIntervalMs = options.activePollIntervalMs ?? 150;
  const idlePollIntervalMs = options.idlePollIntervalMs ?? 500;
  const errorPollIntervalMs = options.errorPollIntervalMs ?? 1000;
  const isOnline = options.isOnline ?? (() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  const channel = `terminal:${terminalId}`;

  let mode: "multiplex" | "batch-poll" | "closed" = preferMultiplex ? "multiplex" : "batch-poll";
  let lastOffset: number | undefined = options.initialOffset;
  let exited = false;
  let muxErrors = 0;
  let unsubMux: (() => void) | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let activeAbort: AbortController | null = null;
  let pollInFlight = false;

  const stopTransport = () => {
    if (unsubMux) {
      try { unsubMux(); } catch {}
      unsubMux = null;
    }
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
  };

  const handleOutput = (raw: Record<string, unknown>) => {
    if (mode === "closed" || exited) return;
    if (
      raw.type !== "output"
      || typeof raw.data !== "string"
      || typeof raw.offset !== "number"
      || !Number.isFinite(raw.offset)
    ) {
      return;
    }
    if (lastOffset !== undefined && raw.offset <= lastOffset) {
      try { callbacks.onReady?.(); } catch {}
      return;
    }
    lastOffset = raw.offset;
    try { callbacks.onReady?.(); } catch {}
    try {
      callbacks.onOutput({
        type: "output",
        data: raw.data,
        offset: raw.offset,
        ...(raw.reset === true ? { reset: true } : {}),
      });
    } catch {}
  };

  const handleTerminalEvent = (raw: unknown) => {
    if (mode === "closed" || exited) return;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const rec = raw as Record<string, unknown>;
    if (rec.type === "output") {
      handleOutput(rec);
      return;
    }
    if (rec.type === "exit") {
      exited = true;
      mode = "closed";
      stopTransport();
      const exitCode = typeof rec.exitCode === "number" && Number.isFinite(rec.exitCode) ? rec.exitCode : 0;
      try { callbacks.onExit?.(exitCode); } catch {}
      return;
    }
    if (rec.type === "closed") {
      exited = true;
      mode = "closed";
      stopTransport();
      try { callbacks.onClosed?.(); } catch {}
    }
  };

  const schedulePoll = (delayMs: number) => {
    if (mode !== "batch-poll" || exited) return;
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void runPoll();
    }, delayMs);
  };

  const runPoll = async () => {
    if (mode !== "batch-poll" || exited || pollInFlight || !fetchFn) return;
    if (!isOnline()) {
      schedulePoll(errorPollIntervalMs);
      return;
    }
    pollInFlight = true;
    const controller = new AbortController();
    activeAbort = controller;
    const afterParam = lastOffset === undefined ? "" : `&after=${lastOffset}`;
    const url = `/api/terminal/${encodeURIComponent(terminalId)}/events?format=batch${afterParam}`;
    try {
      const res = await fetchFn(url, {
        method: "GET",
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (mode !== "batch-poll" || exited || activeAbort !== controller) return;
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        try { callbacks.onError?.({ message: err.message, status: res.status }); } catch {}
        schedulePoll(errorPollIntervalMs);
        return;
      }
      const data = (await res.json()) as {
        output?: Record<string, unknown>;
        exited?: boolean;
        exitCode?: number | null;
      };
      if (mode !== "batch-poll" || exited || activeAbort !== controller) return;
      if (data.output) {
        handleOutput(data.output);
      }
      if (data.exited) {
        handleTerminalEvent({ type: "exit", exitCode: data.exitCode ?? 0 });
        return;
      }
      const dataLen = typeof data.output?.data === "string" ? data.output.data.length : 0;
      schedulePoll(dataLen > 0 ? activePollIntervalMs : idlePollIntervalMs);
    } catch (err) {
      if (mode !== "batch-poll" || exited || controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      try { callbacks.onError?.({ message: msg }); } catch {}
      schedulePoll(errorPollIntervalMs);
    } finally {
      pollInFlight = false;
      if (activeAbort === controller) activeAbort = null;
    }
  };

  const startBatchPoll = (reason?: string) => {
    if (mode === "closed" || exited) return;
    stopTransport();
    mode = "batch-poll";
    if (reason) {
      try { callbacks.onFallback?.({ mode: "batch-poll", reason }); } catch {}
    }
    void runPoll();
  };

  if (preferMultiplex) {
    const mux = options.mux ?? getSharedClientEventMux();
    unsubMux = mux.subscribe(channel, {
      onEvent(event) {
        if (mode !== "multiplex" || exited) return;
        muxErrors = 0;
        handleTerminalEvent(event.data);
      },
      onGap(gap) {
        if (mode !== "multiplex" || exited) return;
        try { callbacks.onGap?.(gap); } catch {}
        if (fallbackToBatchPoll) {
          startBatchPoll(`gap: ${gap.reason}`);
        }
      },
      onError(err) {
        if (mode !== "multiplex" || exited) return;
        muxErrors += 1;
        if (fallbackToBatchPoll && (err.channel === channel || muxErrors >= fallbackThreshold)) {
          startBatchPoll(err.message);
          return;
        }
        try {
          callbacks.onError?.({
            message: err.message,
            ...(err.status !== undefined ? { status: err.status } : {}),
          });
        } catch {}
      },
    });
  } else {
    startBatchPoll();
  }

  return {
    unsubscribe: () => {
      if (mode === "closed") return;
      mode = "closed";
      stopTransport();
    },
    getTransportMode: () => mode,
    getLastOffset: () => lastOffset,
  };
}
