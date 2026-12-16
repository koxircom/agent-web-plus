/**
 * Bounded monotonic-sequence ring buffer for multiplexed SSE replay & gap detection.
 *
 * Inspired by pingdotgg/t3code's LiveStreamBudget (`maxItems = 1000`, `maxBytes = 8 MiB`).
 * Provides O(1) append/eviction, UTF-8 byte-accurate budget enforcement, O(log N)
 * `replayAfter(afterSeq)` lookups, and deterministic gap signaling so reconnecting
 * clients only re-snapshot when their cursor actually fell out of the retained window.
 */

import { BoundedLruMap } from "./bounded-cache.ts";

export const DEFAULT_EVENT_BUFFER_MAX_ITEMS = 1000;
export const DEFAULT_EVENT_BUFFER_MAX_BYTES = 8 * 1024 * 1024;
export const DEFAULT_EVENT_BUFFER_MAX_CHANNELS = 512;
const MAX_TRACKED_EVICTED_CHANNELS = 2048;

const MIN_EVENT_FRAME_OVERHEAD_BYTES = 32;
const sharedEncoder = new TextEncoder();

export interface SequencedEvent<TPayload = unknown> {
  readonly seq: number;
  readonly channel: string;
  readonly payload: TPayload;
  readonly timestamp: number;
  readonly byteSize: number;
}

export interface EventSequenceBufferOptions {
  maxItems?: number;
  maxBytes?: number;
  maxChannels?: number;
  now?: () => number;
}

export interface AppendEventOptions {
  seq?: number;
  timestamp?: number;
  byteSize?: number;
}

export type ReplayGapReason = "evicted" | "ahead" | "invalid";

export interface EventReplaySuccess<TPayload = unknown> {
  gap: false;
  events: SequencedEvent<TPayload>[];
  earliestSeq: number | null;
  latestSeq: number;
}

export interface EventReplayGap {
  gap: true;
  reason: ReplayGapReason;
  events: [];
  earliestSeq: number | null;
  latestSeq: number;
}

export type EventReplayResult<TPayload = unknown> =
  | EventReplaySuccess<TPayload>
  | EventReplayGap;

export interface ReplayAfterOptions {
  channels?: ReadonlySet<string> | readonly string[];
  knownLatestSeq?: number;
}

export interface EventSequenceBufferStats {
  itemCount: number;
  totalBytes: number;
  maxItems: number;
  maxBytes: number;
  earliestSeq: number | null;
  latestSeq: number;
  evictedThroughSeq: number;
  evictedCount: number;
  oversizedCount: number;
}

export interface ChannelGapDescriptor {
  channel: string;
  reason: ReplayGapReason;
  earliestSeq: number | null;
  latestSeq: number;
}

export interface ChannelRegistryReplayResult<TPayload = unknown> {
  gap: boolean;
  reason: ReplayGapReason | null;
  gapChannels: ChannelGapDescriptor[];
  events: SequencedEvent<TPayload>[];
  earliestSeq: number | null;
  latestSeq: number;
}

export interface ChannelRegistryGlobalStats {
  latestSeq: number;
  totalItems: number;
  totalBytes: number;
  maxItems: number;
  maxBytes: number;
  channelCount: number;
  evictedCount: number;
  oversizedCount: number;
}

function normalizePositiveInt(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

/**
 * Estimate UTF-8 serialized byte weight of an event payload and channel envelope.
 * Never throws on circular or non-JSON values.
 */
export function estimateEventByteSize(payload: unknown, channel = ""): number {
  const channelBytes = channel ? sharedEncoder.encode(channel).byteLength : 0;
  let payloadBytes = 0;
  if (typeof payload === "string") {
    payloadBytes = sharedEncoder.encode(payload).byteLength;
  } else if (payload instanceof Uint8Array) {
    payloadBytes = payload.byteLength;
  } else if (payload !== undefined) {
    try {
      const json = JSON.stringify(payload);
      payloadBytes = json === undefined ? 4 : sharedEncoder.encode(json).byteLength;
    } catch {
      payloadBytes = sharedEncoder.encode(String(payload)).byteLength;
    }
  }
  return Math.max(1, channelBytes + payloadBytes + MIN_EVENT_FRAME_OVERHEAD_BYTES);
}

/**
 * Single bounded circular ring buffer with item count and UTF-8 byte budgets.
 */
export class EventSequenceBuffer<TPayload = unknown> {
  readonly maxItems: number;
  readonly maxBytes: number;

  private readonly now: () => number;
  private readonly slots: Array<SequencedEvent<TPayload> | undefined>;
  private head = 0;
  private count = 0;
  private _totalBytes = 0;
  private _latestSeq = 0;
  private _evictedThroughSeq = 0;
  private _evictedCount = 0;
  private _oversizedCount = 0;

  constructor(options: EventSequenceBufferOptions = {}) {
    this.maxItems = normalizePositiveInt(
      options.maxItems,
      DEFAULT_EVENT_BUFFER_MAX_ITEMS,
      "maxItems",
    );
    this.maxBytes = normalizePositiveInt(
      options.maxBytes,
      DEFAULT_EVENT_BUFFER_MAX_BYTES,
      "maxBytes",
    );
    this.now = options.now ?? Date.now;
    this.slots = new Array<SequencedEvent<TPayload> | undefined>(this.maxItems);
  }

  get size(): number {
    return this.count;
  }

  get totalBytes(): number {
    return this._totalBytes;
  }

  get latestSeq(): number {
    return this._latestSeq;
  }

  get evictedThroughSeq(): number {
    return this._evictedThroughSeq;
  }

  get earliestSeq(): number | null {
    if (this.count === 0) return null;
    return this.slots[this.head]?.seq ?? null;
  }

  getLatestEvent(): SequencedEvent<TPayload> | null {
    if (this.count === 0) return null;
    return this.slotAt(this.count - 1);
  }

  private slotAt(offset: number): SequencedEvent<TPayload> {
    const idx = (this.head + offset) % this.maxItems;
    return this.slots[idx] as SequencedEvent<TPayload>;
  }

  /**
   * Evict the oldest retained entry in O(1), advancing `evictedThroughSeq`.
   */
  evictOldest(): SequencedEvent<TPayload> | null {
    if (this.count === 0) return null;
    const evicted = this.slots[this.head]!;
    this.slots[this.head] = undefined;
    this.head = (this.head + 1) % this.maxItems;
    this.count -= 1;
    this._totalBytes = Math.max(0, this._totalBytes - evicted.byteSize);
    if (evicted.seq > this._evictedThroughSeq) {
      this._evictedThroughSeq = evicted.seq;
    }
    this._evictedCount += 1;
    return evicted;
  }

  /**
   * Append an event into the ring buffer, enforcing item & byte budgets.
   * Oversized single events (`byteSize > maxBytes`) are not stored in memory
   * but still advance `latestSeq` and `evictedThroughSeq` so replay reports a gap.
   */
  append(
    channel: string,
    payload: TPayload,
    options: AppendEventOptions = {},
  ): SequencedEvent<TPayload> {
    const seq = options.seq !== undefined ? options.seq : this._latestSeq + 1;
    if (!Number.isSafeInteger(seq) || seq <= this._latestSeq) {
      throw new RangeError(
        `Event sequence must be strictly increasing (got ${String(seq)}, latest is ${this._latestSeq})`,
      );
    }
    const byteSize = options.byteSize !== undefined
      ? normalizePositiveInt(options.byteSize, 1, "byteSize")
      : estimateEventByteSize(payload, channel);
    const timestamp = options.timestamp ?? this.now();

    const record: SequencedEvent<TPayload> = {
      seq,
      channel,
      payload,
      timestamp,
      byteSize,
    };

    this._latestSeq = seq;

    if (byteSize > this.maxBytes) {
      // Never retain an entry larger than the total budget; evict older entries
      // and advance evictedThroughSeq through this seq so reconnects re-snapshot.
      while (this.count > 0) {
        this.evictOldest();
      }
      this._evictedThroughSeq = seq;
      this._oversizedCount += 1;
      return record;
    }

    while (
      this.count > 0
      && (this.count >= this.maxItems || this._totalBytes + byteSize > this.maxBytes)
    ) {
      this.evictOldest();
    }

    const tail = (this.head + this.count) % this.maxItems;
    this.slots[tail] = record;
    this.count += 1;
    this._totalBytes += byteSize;
    return record;
  }

  /**
   * Return all retained events strictly after `afterSeq`, or `{ gap: true }`
   * if `afterSeq` was evicted, lies ahead of the server sequence, or is invalid.
   */
  replayAfter(
    afterSeq: number,
    options: ReplayAfterOptions = {},
  ): EventReplayResult<TPayload> {
    const earliestSeq = this.earliestSeq;
    const latestSeq = this._latestSeq;

    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
      return {
        gap: true,
        reason: "invalid",
        events: [],
        earliestSeq,
        latestSeq,
      };
    }

    const effectiveLatest = options.knownLatestSeq !== undefined
      ? Math.max(latestSeq, options.knownLatestSeq)
      : latestSeq;

    if (afterSeq > effectiveLatest) {
      return {
        gap: true,
        reason: "ahead",
        events: [],
        earliestSeq,
        latestSeq,
      };
    }

    if (afterSeq < this._evictedThroughSeq) {
      return {
        gap: true,
        reason: "evicted",
        events: [],
        earliestSeq,
        latestSeq,
      };
    }

    if (this.count === 0 || afterSeq >= latestSeq) {
      return {
        gap: false,
        events: [],
        earliestSeq,
        latestSeq,
      };
    }

    // Binary search for the smallest offset with slot.seq > afterSeq.
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.slotAt(mid).seq <= afterSeq) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    const channelFilter = options.channels
      ? (options.channels instanceof Set ? options.channels : new Set(options.channels))
      : null;

    const events: SequencedEvent<TPayload>[] = [];
    for (let i = lo; i < this.count; i += 1) {
      const entry = this.slotAt(i);
      if (!channelFilter || channelFilter.has(entry.channel)) {
        events.push(entry);
      }
    }

    return {
      gap: false,
      events,
      earliestSeq,
      latestSeq,
    };
  }

  /**
   * Drop retained entries. By default preserves monotonic sequence and advances
   * `evictedThroughSeq` to `latestSeq` so clients know history was cleared.
   */
  clear(options: { resetSequence?: boolean } = {}): void {
    for (let i = 0; i < this.count; i += 1) {
      this.slots[(this.head + i) % this.maxItems] = undefined;
    }
    this.head = 0;
    this.count = 0;
    this._totalBytes = 0;
    if (options.resetSequence) {
      this._latestSeq = 0;
      this._evictedThroughSeq = 0;
      this._evictedCount = 0;
      this._oversizedCount = 0;
    } else {
      this._evictedThroughSeq = Math.max(this._evictedThroughSeq, this._latestSeq);
    }
  }

  getStats(): EventSequenceBufferStats {
    return {
      itemCount: this.count,
      totalBytes: this._totalBytes,
      maxItems: this.maxItems,
      maxBytes: this.maxBytes,
      earliestSeq: this.earliestSeq,
      latestSeq: this._latestSeq,
      evictedThroughSeq: this._evictedThroughSeq,
      evictedCount: this._evictedCount,
      oversizedCount: this._oversizedCount,
    };
  }
}

/**
 * Multi-channel registry coordinating a single global monotonic sequence across
 * per-channel ring buffers while strictly enforcing global item and byte budgets.
 *
 * When global pressure forces eviction, noisy channels with >1 retained entries
 * shed their oldest events first so low-frequency control channels (such as
 * `browser-title`) do not trigger spurious reconnect gaps.
 */
export class ChannelSequenceBufferRegistry<TPayload = unknown> {
  readonly maxItems: number;
  readonly maxBytes: number;
  readonly maxChannels: number;

  private readonly now: () => number;
  private readonly buffers = new Map<string, EventSequenceBuffer<TPayload>>();
  private readonly evictedChannels = new BoundedLruMap<string, number>({ maxSize: MAX_TRACKED_EVICTED_CHANNELS });
  private _globalLatestSeq = 0;
  private _totalItems = 0;
  private _totalBytes = 0;
  private _evictedCount = 0;
  private _oversizedCount = 0;

  constructor(options: EventSequenceBufferOptions = {}) {
    this.maxItems = normalizePositiveInt(
      options.maxItems,
      DEFAULT_EVENT_BUFFER_MAX_ITEMS,
      "maxItems",
    );
    this.maxBytes = normalizePositiveInt(
      options.maxBytes,
      DEFAULT_EVENT_BUFFER_MAX_BYTES,
      "maxBytes",
    );
    this.maxChannels = normalizePositiveInt(
      options.maxChannels,
      DEFAULT_EVENT_BUFFER_MAX_CHANNELS,
      "maxChannels",
    );
    this.now = options.now ?? Date.now;
  }

  getLatestSeq(): number {
    return this._globalLatestSeq;
  }

  getLatestEvent(channel: string): SequencedEvent<TPayload> | null {
    return this.buffers.get(channel)?.getLatestEvent() ?? null;
  }

  private evictOneChannel(): void {
    // Prefer dropping an already-empty channel first, otherwise evict the
    // least-recently-used channel with the oldest latestSeq.
    let emptyKey: string | null = null;
    let lruKey: string | null = null;
    let lruSeq = Number.POSITIVE_INFINITY;

    for (const [key, buf] of this.buffers) {
      if (buf.size === 0) {
        emptyKey = key;
        break;
      }
      if (buf.latestSeq < lruSeq) {
        lruSeq = buf.latestSeq;
        lruKey = key;
      }
    }

    const victimKey = emptyKey ?? lruKey;
    if (!victimKey) return;
    const victim = this.buffers.get(victimKey);
    this.buffers.delete(victimKey);
    if (!victim) return;

    if (victim.size > 0) {
      this._totalItems = Math.max(0, this._totalItems - victim.size);
      this._totalBytes = Math.max(0, this._totalBytes - victim.totalBytes);
      this._evictedCount += victim.size;
    }
    if (victim.latestSeq > 0) {
      this.evictedChannels.set(victimKey, victim.latestSeq);
    }
  }

  private getOrCreateChannelBuffer(channel: string): EventSequenceBuffer<TPayload> {
    let buffer = this.buffers.get(channel);
    if (buffer) {
      // Refresh LRU position on activity.
      this.buffers.delete(channel);
      this.buffers.set(channel, buffer);
      return buffer;
    }
    while (this.buffers.size >= this.maxChannels) {
      this.evictOneChannel();
    }
    buffer = new EventSequenceBuffer<TPayload>({
      maxItems: this.maxItems,
      maxBytes: this.maxBytes,
      now: this.now,
    });
    this.evictedChannels.delete(channel);
    this.buffers.set(channel, buffer);
    return buffer;
  }

  private selectEvictionVictim(preferByBytes: boolean): EventSequenceBuffer<TPayload> | null {
    let noisyVictim: EventSequenceBuffer<TPayload> | null = null;
    let noisyScore = -1;
    let oldestVictim: EventSequenceBuffer<TPayload> | null = null;
    let oldestSeq = Number.POSITIVE_INFINITY;

    for (const buffer of this.buffers.values()) {
      if (buffer.size === 0) continue;
      const earliest = buffer.earliestSeq ?? Number.POSITIVE_INFINITY;
      if (earliest < oldestSeq) {
        oldestSeq = earliest;
        oldestVictim = buffer;
      }
      if (buffer.size > 1) {
        const score = preferByBytes ? buffer.totalBytes : buffer.size;
        if (
          score > noisyScore
          || (score === noisyScore && earliest < (noisyVictim?.earliestSeq ?? Number.POSITIVE_INFINITY))
        ) {
          noisyScore = score;
          noisyVictim = buffer;
        }
      }
    }

    return noisyVictim ?? oldestVictim;
  }

  publish(
    channel: string,
    payload: TPayload,
    options: { timestamp?: number; byteSize?: number } = {},
  ): SequencedEvent<TPayload> {
    const seq = ++this._globalLatestSeq;
    const byteSize = options.byteSize !== undefined
      ? normalizePositiveInt(options.byteSize, 1, "byteSize")
      : estimateEventByteSize(payload, channel);
    const buffer = this.getOrCreateChannelBuffer(channel);

    if (byteSize > this.maxBytes) {
      const prevItems = buffer.size;
      const prevBytes = buffer.totalBytes;
      const record = buffer.append(channel, payload, {
        seq,
        timestamp: options.timestamp,
        byteSize,
      });
      this._totalItems = Math.max(0, this._totalItems - prevItems);
      this._totalBytes = Math.max(0, this._totalBytes - prevBytes);
      this._evictedCount += prevItems;
      this._oversizedCount += 1;
      return record;
    }

    while (
      this._totalItems > 0
      && (this._totalItems >= this.maxItems || this._totalBytes + byteSize > this.maxBytes)
    ) {
      const preferByBytes = this._totalBytes + byteSize > this.maxBytes;
      const victim = this.selectEvictionVictim(preferByBytes);
      if (!victim) break;
      const evicted = victim.evictOldest();
      if (!evicted) break;
      this._totalItems = Math.max(0, this._totalItems - 1);
      this._totalBytes = Math.max(0, this._totalBytes - evicted.byteSize);
      this._evictedCount += 1;
    }

    const beforeItems = buffer.size;
    const beforeBytes = buffer.totalBytes;
    const record = buffer.append(channel, payload, {
      seq,
      timestamp: options.timestamp,
      byteSize,
    });
    const afterItems = buffer.size;
    const afterBytes = buffer.totalBytes;

    this._totalItems = Math.max(0, this._totalItems + (afterItems - beforeItems));
    this._totalBytes = Math.max(0, this._totalBytes + (afterBytes - beforeBytes));
    return record;
  }

  replayAfter(
    afterSeq: number,
    channels: readonly string[],
  ): ChannelRegistryReplayResult<TPayload> {
    const uniqueChannels = [...new Set(channels)];
    let earliestSeq: number | null = null;
    for (const channel of uniqueChannels) {
      const earliest = this.buffers.get(channel)?.earliestSeq ?? null;
      if (earliest !== null && (earliestSeq === null || earliest < earliestSeq)) {
        earliestSeq = earliest;
      }
    }

    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
      return {
        gap: true,
        reason: "invalid",
        gapChannels: uniqueChannels.map((channel) => ({
          channel,
          reason: "invalid",
          earliestSeq: this.buffers.get(channel)?.earliestSeq ?? null,
          latestSeq: this._globalLatestSeq,
        })),
        events: [],
        earliestSeq,
        latestSeq: this._globalLatestSeq,
      };
    }

    if (afterSeq > this._globalLatestSeq) {
      return {
        gap: true,
        reason: "ahead",
        gapChannels: uniqueChannels.map((channel) => ({
          channel,
          reason: "ahead",
          earliestSeq: this.buffers.get(channel)?.earliestSeq ?? null,
          latestSeq: this._globalLatestSeq,
        })),
        events: [],
        earliestSeq,
        latestSeq: this._globalLatestSeq,
      };
    }

    const gapChannels: ChannelGapDescriptor[] = [];
    const merged: SequencedEvent<TPayload>[] = [];

    for (const channel of uniqueChannels) {
      const buffer = this.buffers.get(channel);
      if (!buffer) {
        const evictedAt = this.evictedChannels.peek(channel);
        if (evictedAt !== undefined && afterSeq < evictedAt) {
          gapChannels.push({
            channel,
            reason: "evicted",
            earliestSeq: null,
            latestSeq: this._globalLatestSeq,
          });
        }
        continue;
      }
      const result = buffer.replayAfter(afterSeq, {
        knownLatestSeq: this._globalLatestSeq,
      });
      if (result.gap) {
        gapChannels.push({
          channel,
          reason: result.reason,
          earliestSeq: result.earliestSeq,
          latestSeq: this._globalLatestSeq,
        });
      } else if (result.events.length > 0) {
        merged.push(...result.events);
      }
    }

    merged.sort((a, b) => a.seq - b.seq);

    return {
      gap: gapChannels.length > 0,
      reason: gapChannels.length > 0 ? gapChannels[0]!.reason : null,
      gapChannels,
      events: merged,
      earliestSeq,
      latestSeq: this._globalLatestSeq,
    };
  }

  getChannelStats(channel: string): EventSequenceBufferStats | null {
    return this.buffers.get(channel)?.getStats() ?? null;
  }

  getGlobalStats(): ChannelRegistryGlobalStats {
    return {
      latestSeq: this._globalLatestSeq,
      totalItems: this._totalItems,
      totalBytes: this._totalBytes,
      maxItems: this.maxItems,
      maxBytes: this.maxBytes,
      channelCount: this.buffers.size,
      evictedCount: this._evictedCount,
      oversizedCount: this._oversizedCount,
    };
  }

  clear(options: { resetSequence?: boolean } = {}): void {
    if (options.resetSequence) {
      this.buffers.clear();
      this.evictedChannels.clear();
      this._globalLatestSeq = 0;
      this._totalItems = 0;
      this._totalBytes = 0;
      this._evictedCount = 0;
      this._oversizedCount = 0;
      return;
    }
    for (const buffer of this.buffers.values()) {
      buffer.clear({ resetSequence: false });
    }
    this._totalItems = 0;
    this._totalBytes = 0;
  }
}

const MULTIPLEX_REGISTRY_SYMBOL = Symbol.for("pi-web.multiplexEventSequenceRegistry");

/**
 * Shared process-wide multiplex sequence registry (crosses Next.js route module graphs).
 */
export function getSharedMultiplexSequenceRegistry(): ChannelSequenceBufferRegistry<unknown> {
  const store = globalThis as Record<symbol, unknown>;
  const existing = store[MULTIPLEX_REGISTRY_SYMBOL];
  if (existing instanceof ChannelSequenceBufferRegistry) {
    return existing;
  }
  const created = new ChannelSequenceBufferRegistry<unknown>({
    maxItems: DEFAULT_EVENT_BUFFER_MAX_ITEMS,
    maxBytes: DEFAULT_EVENT_BUFFER_MAX_BYTES,
  });
  store[MULTIPLEX_REGISTRY_SYMBOL] = created;
  return created;
}

export function resetSharedMultiplexSequenceRegistryForTesting(
  options?: EventSequenceBufferOptions,
): ChannelSequenceBufferRegistry<unknown> {
  const store = globalThis as Record<symbol, unknown>;
  const created = new ChannelSequenceBufferRegistry<unknown>(options);
  store[MULTIPLEX_REGISTRY_SYMBOL] = created;
  return created;
}
