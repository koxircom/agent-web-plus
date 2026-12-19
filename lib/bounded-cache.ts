/**
 * Bounded LRU map with optional TTL eviction for in-process caches and registries.
 * Pure TypeScript with zero Node/DOM dependencies so it works across server,
 * client, Next.js bundler, and native Node ESM tests.
 */

export interface BoundedLruMapOptions {
  /** Maximum number of entries retained in memory. Must be a positive integer. */
  maxSize: number;
  /** Optional entry time-to-live in milliseconds. */
  ttlMs?: number;
  /** Clock provider (defaults to `Date.now`). */
  now?: () => number;
  /** Optional eviction callback invoked whenever an entry is dropped by capacity or TTL. */
  onEvict?: (key: unknown, value: unknown, reason: "capacity" | "expired") => void;
}

interface CacheEntry<V> {
  value: V;
  expiresAt: number | null;
}

export class BoundedLruMap<K, V> {
  readonly maxSize: number;
  readonly ttlMs: number | null;

  private readonly now: () => number;
  private readonly onEvict?: (key: unknown, value: unknown, reason: "capacity" | "expired") => void;
  private readonly store = new Map<K, CacheEntry<V>>();

  constructor(options: BoundedLruMapOptions) {
    if (!Number.isSafeInteger(options.maxSize) || options.maxSize <= 0) {
      throw new RangeError("maxSize must be a positive safe integer");
    }
    if (options.ttlMs !== undefined && (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0)) {
      throw new RangeError("ttlMs must be a positive finite number");
    }
    this.maxSize = options.maxSize;
    this.ttlMs = options.ttlMs ?? null;
    this.now = options.now ?? Date.now;
    this.onEvict = options.onEvict;
  }

  get size(): number {
    return this.store.size;
  }

  private isExpired(entry: CacheEntry<V>, ts: number): boolean {
    return entry.expiresAt !== null && ts >= entry.expiresAt;
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    const ts = this.now();
    if (this.isExpired(entry, ts)) {
      this.store.delete(key);
      this.onEvict?.(key, entry.value, "expired");
      return undefined;
    }
    // Refresh recency (Map preserves insertion order)
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  peek(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (this.isExpired(entry, this.now())) {
      this.store.delete(key);
      this.onEvict?.(key, entry.value, "expired");
      return undefined;
    }
    return entry.value;
  }

  has(key: K): boolean {
    return this.peek(key) !== undefined;
  }

  set(key: K, value: V, ttlMsOverride?: number): this {
    const ts = this.now();
    const effectiveTtl = ttlMsOverride ?? this.ttlMs;
    const expiresAt = effectiveTtl !== null && effectiveTtl > 0 ? ts + effectiveTtl : null;

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxSize) {
      this.pruneExpired(ts);
      while (this.store.size >= this.maxSize) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey === undefined) break;
        const oldestEntry = this.store.get(oldestKey);
        this.store.delete(oldestKey);
        if (oldestEntry) {
          this.onEvict?.(oldestKey, oldestEntry.value, "capacity");
        }
      }
    }

    this.store.set(key, { value, expiresAt });
    return this;
  }

  delete(key: K): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  pruneExpired(ts = this.now()): number {
    if (this.ttlMs === null) {
      let removed = 0;
      for (const [k, entry] of this.store) {
        if (this.isExpired(entry, ts)) {
          this.store.delete(k);
          this.onEvict?.(k, entry.value, "expired");
          removed += 1;
        }
      }
      return removed;
    }
    let removed = 0;
    for (const [k, entry] of this.store) {
      if (this.isExpired(entry, ts)) {
        this.store.delete(k);
        this.onEvict?.(k, entry.value, "expired");
        removed += 1;
      }
    }
    return removed;
  }

  *keys(): IterableIterator<K> {
    const ts = this.now();
    for (const [k, entry] of this.store) {
      if (this.isExpired(entry, ts)) {
        this.store.delete(k);
        this.onEvict?.(k, entry.value, "expired");
        continue;
      }
      yield k;
    }
  }

  *values(): IterableIterator<V> {
    const ts = this.now();
    for (const [k, entry] of this.store) {
      if (this.isExpired(entry, ts)) {
        this.store.delete(k);
        this.onEvict?.(k, entry.value, "expired");
        continue;
      }
      yield entry.value;
    }
  }

  *entries(): IterableIterator<[K, V]> {
    const ts = this.now();
    for (const [k, entry] of this.store) {
      if (this.isExpired(entry, ts)) {
        this.store.delete(k);
        this.onEvict?.(k, entry.value, "expired");
        continue;
      }
      yield [k, entry.value];
    }
  }

  [Symbol.iterator](): IterableIterator<[K, V]> {
    return this.entries();
  }
}

/**
 * Helper for bounding plain `Map<K, V>` instances in place (preserving external
 * references to `globalThis`-stored maps while preventing unbounded growth).
 * Entries are evicted oldest-first; if `isEvictable` is provided, non-evictable
 * entries (such as active/pending items) are skipped.
 */
export function pruneMapToCapacity<K, V>(
  map: Map<K, V>,
  maxSize: number,
  isEvictable?: (value: V, key: K) => boolean,
  onEvict?: (key: K, value: V) => void,
): number {
  if (map.size <= maxSize) return 0;
  let removed = 0;
  for (const [key, value] of map) {
    if (map.size <= maxSize) break;
    if (isEvictable && !isEvictable(value, key)) continue;
    map.delete(key);
    onEvict?.(key, value);
    removed += 1;
  }
  return removed;
}

/** Refreshes a key's recency in an insertion-ordered `Map` and bounds capacity. */
export function setBoundedMapEntry<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize: number,
  isEvictable?: (value: V, key: K) => boolean,
  onEvict?: (key: K, value: V) => void,
): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  if (map.size > maxSize) {
    pruneMapToCapacity(map, maxSize, isEvictable, onEvict);
  }
}
