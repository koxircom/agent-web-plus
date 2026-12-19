/**
 * Exponential backoff for password authentication failures.
 *
 * - Single-operator mode (`!multiUserEnabled`): feeds one shared global counter
 *   (compatible with direct 127.0.0.1 binding where client IP is unavailable).
 * - Multi-user mode (`multiUserEnabled`): uses dual-dimension scoped buckets:
 *   1. Per-account bucket (`user:<normalized>`) so failed attempts against one
 *      account cannot DoS other legitimate accounts, AND spoofing IP headers
 *      cannot bypass per-account throttling.
 *   2. Optional per-client-IP spray bucket (`ip-spray:<ip>`, only when a real
 *      client IP is available or `PI_WEB_TRUST_PROXY=1`), with a small grace
 *      window so a single typo behind shared NAT does not block teammates while
 *      cross-account password spraying is throttled.
 */

export const AUTH_THROTTLE_BASE_DELAY_MS = 1_000;
export const AUTH_THROTTLE_MAX_DELAY_MS = 60_000;

/**
 * Idle time after the last failure before the counter is forgotten. It must be
 * longer than the maximum delay, otherwise waiting out one block would restart
 * the backoff from the base delay and hand an attacker a fresh burst of guesses.
 */
export const AUTH_THROTTLE_RESET_AFTER_MS = 5 * 60_000;

/** Upper bound on concurrent scoped throttle buckets to prevent memory exhaustion. */
export const MAX_AUTH_THROTTLE_BUCKETS = 4_096;

/** Failures allowed per IP before cross-account spray backoff kicks in. */
export const AUTH_THROTTLE_IP_SPRAY_GRACE = 5;

export interface AuthThrottleState {
  failures: number;
  lastFailureAt: number;
  blockedUntil: number;
}

export interface ScopedAuthThrottleDescriptor {
  /** Primary account-scoped key (or "global" in single-user mode). */
  accountKey: string;
  /** Optional IP-level spray-protection key (only set when client IP is trusted/known). */
  ipSprayKey: string | null;
}

const STATE_KEY = "pi-web:auth-throttle";
const BUCKETS_KEY = "pi-web:auth-throttle-buckets";

function freshState(): AuthThrottleState {
  return { failures: 0, lastFailureAt: 0, blockedUntil: 0 };
}

export function createAuthThrottleState(): AuthThrottleState {
  return freshState();
}

/** Stored on `globalThis` so the counter survives Next.js hot reloads. */
function getGlobalState(): AuthThrottleState {
  const store = globalThis as Record<PropertyKey, unknown>;
  const key = Symbol.for(STATE_KEY);
  const existing = store[key];
  if (isState(existing)) return existing;
  const created = freshState();
  store[key] = created;
  return created;
}

function getScopedBuckets(): Map<string, AuthThrottleState> {
  const store = globalThis as Record<PropertyKey, unknown>;
  const key = Symbol.for(BUCKETS_KEY);
  const existing = store[key];
  if (existing instanceof Map) return existing as Map<string, AuthThrottleState>;
  const created = new Map<string, AuthThrottleState>();
  store[key] = created;
  return created;
}

function isState(value: unknown): value is AuthThrottleState {
  return typeof value === "object"
    && value !== null
    && typeof (value as AuthThrottleState).failures === "number"
    && typeof (value as AuthThrottleState).lastFailureAt === "number"
    && typeof (value as AuthThrottleState).blockedUntil === "number";
}

function expireIfStale(state: AuthThrottleState, now: number): void {
  if (state.failures > 0 && now - state.lastFailureAt >= AUTH_THROTTLE_RESET_AFTER_MS) {
    Object.assign(state, freshState());
  }
}

function pruneBuckets(buckets: Map<string, AuthThrottleState>, now: number): void {
  if (buckets.size < MAX_AUTH_THROTTLE_BUCKETS) return;
  for (const [k, state] of buckets) {
    if (state.failures === 0 || now - state.lastFailureAt >= AUTH_THROTTLE_RESET_AFTER_MS) {
      buckets.delete(k);
    }
  }
  while (buckets.size >= MAX_AUTH_THROTTLE_BUCKETS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

function getOrCreateBucket(buckets: Map<string, AuthThrottleState>, key: string, now: number): AuthThrottleState {
  const existing = buckets.get(key);
  if (existing) {
    // Refresh insertion order for LRU eviction.
    buckets.delete(key);
    buckets.set(key, existing);
    return existing;
  }
  pruneBuckets(buckets, now);
  const created = freshState();
  buckets.set(key, created);
  return created;
}

export function backoffDelayMs(failures: number): number {
  if (failures <= 0) return 0;
  const exponent = Math.min(failures - 1, 31);
  return Math.min(AUTH_THROTTLE_BASE_DELAY_MS * 2 ** exponent, AUTH_THROTTLE_MAX_DELAY_MS);
}

/**
 * Milliseconds the caller must still wait before another attempt is accepted,
 * or 0 when attempts are allowed.
 */
export function getAuthRetryAfterMs(
  now = Date.now(),
  state: AuthThrottleState = getGlobalState(),
): number {
  expireIfStale(state, now);
  return Math.max(0, state.blockedUntil - now);
}

/** Records a failed attempt and returns the delay now imposed on the next one. */
export function recordAuthFailure(
  now = Date.now(),
  state: AuthThrottleState = getGlobalState(),
): number {
  expireIfStale(state, now);
  state.failures += 1;
  state.lastFailureAt = now;
  const delay = backoffDelayMs(state.failures);
  state.blockedUntil = now + delay;
  return delay;
}

export function recordAuthSuccess(state?: AuthThrottleState): void {
  if (state) {
    Object.assign(state, freshState());
    return;
  }
  Object.assign(getGlobalState(), freshState());
  getScopedBuckets().clear();
}

/** Whole seconds for the `Retry-After` header; never less than 1 while blocked. */
export function retryAfterSeconds(retryAfterMs: number): number {
  return Math.max(1, Math.ceil(retryAfterMs / 1000));
}

function normalizeClientIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const first = raw.split(",")[0]?.trim() ?? "";
  if (!first || first.length > 128) return null;
  // Strip IPv4-mapped IPv6 prefix for consistent bucketing
  const cleaned = first.toLowerCase().replace(/^::ffff:/, "");
  return /^[0-9a-f:.%-]+$/i.test(cleaned) ? cleaned : null;
}

/**
 * Extracts a client IP for optional spray protection.
 * Proxy headers (`x-forwarded-for` / `x-real-ip`) are ONLY honored when
 * `PI_WEB_TRUST_PROXY=1` is explicitly configured.
 */
export function extractTrustedClientIp(
  request: { headers?: { get(name: string): string | null }; ip?: string | null } | null | undefined,
  trustProxy = process.env.PI_WEB_TRUST_PROXY === "1",
): string | null {
  if (!request) return null;
  if (trustProxy && request.headers) {
    const forwarded = normalizeClientIp(request.headers.get("x-forwarded-for"));
    if (forwarded) return forwarded;
    const realIp = normalizeClientIp(request.headers.get("x-real-ip"));
    if (realIp) return realIp;
  }
  if (typeof request.ip === "string") {
    const directIp = normalizeClientIp(request.ip);
    if (directIp) return directIp;
  }
  return null;
}

/**
 * Computes the throttle bucket keys for a login attempt.
 * - Single-user mode uses the legacy global bucket (`accountKey: "global"`).
 * - Multi-user mode scopes by normalized account (`user:<name>`) plus an
 *   optional IP-level spray bucket when a trusted IP is present.
 */
export function resolveAuthThrottleScope(
  request: { headers?: { get(name: string): string | null }; ip?: string | null } | null | undefined,
  username: string | undefined,
  multiUserEnabled: boolean,
  trustProxy = process.env.PI_WEB_TRUST_PROXY === "1",
): ScopedAuthThrottleDescriptor {
  if (!multiUserEnabled) {
    return { accountKey: "global", ipSprayKey: null };
  }
  const normalizedUser = typeof username === "string" ? username.trim().toLowerCase().slice(0, 128) : "";
  const accountKey = normalizedUser ? `user:${normalizedUser}` : "user:__legacy__";
  const clientIp = extractTrustedClientIp(request, trustProxy);
  return {
    accountKey,
    ipSprayKey: clientIp ? `ip-spray:${clientIp}` : null,
  };
}

export function getScopedAuthRetryAfterMs(
  scope: ScopedAuthThrottleDescriptor,
  now = Date.now(),
  buckets: Map<string, AuthThrottleState> = getScopedBuckets(),
): number {
  if (scope.accountKey === "global") {
    return getAuthRetryAfterMs(now);
  }
  let maxRetryMs = 0;
  const accountState = buckets.get(scope.accountKey);
  if (accountState) {
    const wait = getAuthRetryAfterMs(now, accountState);
    if (accountState.failures === 0) buckets.delete(scope.accountKey);
    if (wait > maxRetryMs) maxRetryMs = wait;
  }
  if (scope.ipSprayKey) {
    const ipState = buckets.get(scope.ipSprayKey);
    if (ipState) {
      const wait = getAuthRetryAfterMs(now, ipState);
      if (ipState.failures === 0) buckets.delete(scope.ipSprayKey);
      if (wait > maxRetryMs) maxRetryMs = wait;
    }
  }
  return maxRetryMs;
}

export function recordScopedAuthFailure(
  scope: ScopedAuthThrottleDescriptor,
  now = Date.now(),
  buckets: Map<string, AuthThrottleState> = getScopedBuckets(),
): number {
  if (scope.accountKey === "global") {
    return recordAuthFailure(now);
  }
  const accountState = getOrCreateBucket(buckets, scope.accountKey, now);
  let delayMs = recordAuthFailure(now, accountState);

  if (scope.ipSprayKey) {
    const ipState = getOrCreateBucket(buckets, scope.ipSprayKey, now);
    expireIfStale(ipState, now);
    ipState.failures += 1;
    ipState.lastFailureAt = now;
    const effectiveSprayFailures = ipState.failures - AUTH_THROTTLE_IP_SPRAY_GRACE;
    if (effectiveSprayFailures > 0) {
      const sprayDelay = backoffDelayMs(effectiveSprayFailures);
      ipState.blockedUntil = now + sprayDelay;
      if (sprayDelay > delayMs) delayMs = sprayDelay;
    }
  }

  return delayMs;
}

export function recordScopedAuthSuccess(
  scope: ScopedAuthThrottleDescriptor,
  buckets: Map<string, AuthThrottleState> = getScopedBuckets(),
): void {
  if (scope.accountKey === "global") {
    recordAuthSuccess(getGlobalState());
    return;
  }
  buckets.delete(scope.accountKey);
  if (scope.ipSprayKey) {
    const ipState = buckets.get(scope.ipSprayKey);
    if (ipState) {
      // Reward legitimate login from this IP by clearing spray pressure.
      buckets.delete(scope.ipSprayKey);
    }
  }
}
