import {
  HIGH_CONTEXT_WARNING_MIN_PERCENT,
  HIGH_CONTEXT_WARNING_MIN_TOKENS,
  resolveContextUsageMetrics,
  shouldRecommendHighContextCompaction,
} from "./context-compaction-threshold";
import type { ContextUsage } from "./pi-types";
import {
  DEFAULT_DISK_HYGIENE_INTERVAL_MS,
  INITIAL_DISK_HYGIENE_DELAY_MS,
  pruneCodexAutoUpdateDir,
} from "./runtime-disk-hygiene";
import { hasPendingUsageLimitRecovery } from "./usage-limit-recovery";

export {
  HIGH_CONTEXT_WARNING_MIN_PERCENT,
  HIGH_CONTEXT_WARNING_MIN_TOKENS,
  shouldRecommendHighContextCompaction,
};
export const DEFAULT_IDLE_COMPACTION_THRESHOLD_MS = 2 * 60 * 1_000;
export const DEFAULT_IDLE_COMPACTION_MIN_PERCENT = 75;
export const DEFAULT_IDLE_COMPACTION_MIN_TOKENS = 350_000;
export const DEFAULT_IDLE_COMPACTION_COOLDOWN_MS = 30 * 60 * 1_000;
export const DEFAULT_IDLE_COMPACTION_INTERVAL_MS = 30 * 1_000;
export const DEFAULT_IDLE_COMPACTION_AUTH_BACKOFF_MS = 6 * 60 * 60 * 1_000;
export const DEFAULT_WARM_COMPACTION_LEAD_MS = 60 * 1_000;
export const DEFAULT_WARM_COMPACTION_MIN_PERCENT = 50;

export function isNonTransientBillingOrAuthError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error ?? "")).toLowerCase();
  if (!msg) return false;
  return (
    msg.includes("no credits remaining")
    || msg.includes("insufficient_quota")
    || msg.includes("insufficient credits")
    || msg.includes("credit balance")
    || msg.includes("add credits")
    || msg.includes("payment required")
    || msg.includes("invalid_api_key")
    || msg.includes("invalid api key")
    || msg.includes("incorrect api key")
    || msg.includes("authentication failed")
    || /\b402\b/.test(msg)
  );
}

export interface IdleCompactionSessionHandle {
  sessionId: string;
  alive: boolean;
  running: boolean;
  awaitingInput: boolean;
  hasPendingWork: boolean;
  chatOnly: boolean;
  subagent: boolean;
  persisted: boolean;
  autoCompactionEnabled: boolean;
  lastActivityAt: number;
  getContextUsage(): ContextUsage | null | undefined;
  getPromptCacheExpiresAt?(): number | null | undefined;
  isStillIdle(): boolean;
  compact(): Promise<unknown>;
  abortCompaction(): void;
}

export interface IdleCompactionConfig {
  idleThresholdMs: number;
  minContextPercent: number;
  minContextTokens?: number;
  cooldownMs: number;
  skipWhenAnySessionRunning: boolean;
  warmLeadMs?: number;
  warmMinContextPercent?: number;
}

export type IdleCompactionEvaluation =
  | {
      eligible: true;
      percent: number;
      tokens: number;
      idleMs: number;
      trigger?: "idle_threshold" | "warm_pre_expiry";
      promptCacheExpiresAt?: number | null;
    }
  | { eligible: false; reason: string };

export interface IdleCompactionSweepResult {
  checked: number;
  compacted: number;
  skippedBusyServer: boolean;
  skippedReasons: Record<string, number>;
  abortedByActivity: number;
  failed: number;
}

export interface IdleCompactionServiceOptions {
  enabled?: boolean | (() => boolean);
  idleThresholdMs?: number;
  minContextPercent?: number;
  minContextTokens?: number;
  cooldownMs?: number;
  intervalMs?: number;
  authBackoffMs?: number;
  skipWhenAnySessionRunning?: boolean;
  nowFn?: () => number;
  listSessions?: () => IdleCompactionSessionHandle[];
  hasPendingLimitRecovery?: (sessionId: string) => boolean;
  logger?: { warn?: (message: string) => void };
}

export interface IdleCompactionService {
  start(): void;
  stop(): void;
  isAlive(): boolean;
  isCompactingSession(sessionId: string): boolean;
  noteActivity(sessionId: string, abortCompaction?: () => void): void;
  cancelSession(sessionId: string): void;
  forgetSession(sessionId: string): void;
  sweepNow(): Promise<IdleCompactionSweepResult>;
}

function parseDurationEnv(raw: string | undefined, fallbackMs: number, minMs: number, maxMs: number): number {
  if (raw === undefined || raw.trim() === "") return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < minMs || parsed > maxMs) return fallbackMs;
  return Math.floor(parsed);
}

function parsePercentEnv(raw: string | undefined, fallbackPercent: number): number {
  if (raw === undefined || raw.trim() === "") return fallbackPercent;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 10 || parsed > 99) return fallbackPercent;
  return parsed;
}

export function isIdleCompactionEnabled(
  raw: string | undefined = process.env.PI_WEB_IDLE_COMPACTION,
): boolean {
  if (raw === undefined || raw.trim() === "") return true;
  const normalized = raw.trim().toLowerCase();
  if (["0", "false", "off", "no"].includes(normalized)) return false;
  if (["1", "true", "on", "yes"].includes(normalized)) return true;
  return true;
}

export function resolveContextUsagePercent(usage: ContextUsage | null | undefined): number | null {
  if (!usage) return null;
  if (typeof usage.percent === "number" && Number.isFinite(usage.percent) && usage.percent >= 0) {
    return usage.percent;
  }
  if (
    typeof usage.tokens === "number"
    && Number.isFinite(usage.tokens)
    && usage.tokens >= 0
    && typeof usage.contextWindow === "number"
    && Number.isFinite(usage.contextWindow)
    && usage.contextWindow > 0
  ) {
    return (usage.tokens / usage.contextWindow) * 100;
  }
  return null;
}

export function evaluateIdleCompactionCandidate(
  candidate: IdleCompactionSessionHandle,
  options: {
    config: IdleCompactionConfig;
    nowMs: number;
    lastAttemptAt: number | undefined;
    hasPendingLimitRecovery: boolean;
  },
): IdleCompactionEvaluation {
  if (!candidate.alive) return { eligible: false, reason: "not_alive" };
  if (candidate.running) return { eligible: false, reason: "running" };
  if (candidate.awaitingInput) return { eligible: false, reason: "awaiting_input" };
  if (candidate.hasPendingWork) return { eligible: false, reason: "pending_work" };
  if (candidate.chatOnly) return { eligible: false, reason: "chat_only" };
  if (candidate.subagent) return { eligible: false, reason: "subagent" };
  if (!candidate.persisted) return { eligible: false, reason: "unpersisted" };
  if (!candidate.autoCompactionEnabled) return { eligible: false, reason: "auto_compaction_disabled" };
  if (options.hasPendingLimitRecovery) return { eligible: false, reason: "pending_limit_recovery" };

  const idleMs = Math.max(0, options.nowMs - candidate.lastActivityAt);
  const rawExpiresAt = typeof candidate.getPromptCacheExpiresAt === "function"
    ? candidate.getPromptCacheExpiresAt()
    : null;
  const promptCacheExpiresAt = typeof rawExpiresAt === "number" && Number.isFinite(rawExpiresAt) && rawExpiresAt > 0
    ? rawExpiresAt
    : null;
  const warmLeadMs = options.config.warmLeadMs ?? DEFAULT_WARM_COMPACTION_LEAD_MS;
  const warmMinPercent = options.config.warmMinContextPercent ?? DEFAULT_WARM_COMPACTION_MIN_PERCENT;
  const isWarmWindow = promptCacheExpiresAt !== null
    && promptCacheExpiresAt > options.nowMs
    && (promptCacheExpiresAt - options.nowMs) <= warmLeadMs;

  if (!isWarmWindow && idleMs < options.config.idleThresholdMs) {
    return { eligible: false, reason: "not_idle_long_enough" };
  }

  if (
    options.lastAttemptAt !== undefined
    && options.nowMs - options.lastAttemptAt < options.config.cooldownMs
  ) {
    return { eligible: false, reason: "cooldown_active" };
  }

  const metrics = resolveContextUsageMetrics(candidate.getContextUsage());
  if (metrics.percent === null && metrics.tokens === null) {
    return { eligible: false, reason: "context_usage_unavailable" };
  }
  const minTokens = options.config.minContextTokens ?? DEFAULT_IDLE_COMPACTION_MIN_TOKENS;
  const meetsTokens = metrics.tokens !== null && metrics.tokens >= minTokens;
  if (isWarmWindow) {
    const meetsWarmPercent = metrics.percent !== null && metrics.percent >= warmMinPercent;
    if (meetsWarmPercent || meetsTokens) {
      return {
        eligible: true,
        percent: metrics.percent ?? 0,
        tokens: metrics.tokens ?? 0,
        idleMs,
        trigger: "warm_pre_expiry",
        promptCacheExpiresAt,
      };
    }
    return { eligible: false, reason: "below_context_threshold" };
  }
  const meetsPercent = metrics.percent !== null && metrics.percent >= options.config.minContextPercent;
  if (!meetsPercent && !meetsTokens) {
    return { eligible: false, reason: "below_context_threshold" };
  }

  return {
    eligible: true,
    percent: metrics.percent ?? 0,
    tokens: metrics.tokens ?? 0,
    idleMs,
    trigger: "idle_threshold",
    promptCacheExpiresAt,
  };
}

function defaultListIdleCompactionSessions(): IdleCompactionSessionHandle[] {
  const registry = globalThis.__piSessions;
  if (!(registry instanceof Map)) return [];
  const handles: IdleCompactionSessionHandle[] = [];
  for (const wrapper of registry.values()) {
    const provider = wrapper as unknown as { getIdleCompactionHandle?: () => IdleCompactionSessionHandle | null };
    if (typeof provider?.getIdleCompactionHandle !== "function") continue;
    try {
      const handle = provider.getIdleCompactionHandle();
      if (handle) handles.push(handle);
    } catch {
      // Skip malformed or stale wrappers without breaking the sweep.
    }
  }
  return handles;
}

export function createIdleCompactionService(
  options: IdleCompactionServiceOptions = {},
): IdleCompactionService {
  const config: IdleCompactionConfig = {
    idleThresholdMs: options.idleThresholdMs ?? parseDurationEnv(
      process.env.PI_WEB_IDLE_COMPACTION_THRESHOLD_MS,
      DEFAULT_IDLE_COMPACTION_THRESHOLD_MS,
      10_000,
      24 * 60 * 60 * 1_000,
    ),
    minContextPercent: options.minContextPercent ?? parsePercentEnv(
      process.env.PI_WEB_IDLE_COMPACTION_MIN_PERCENT,
      DEFAULT_IDLE_COMPACTION_MIN_PERCENT,
    ),
    minContextTokens: options.minContextTokens ?? parseDurationEnv(
      process.env.PI_WEB_IDLE_COMPACTION_MIN_TOKENS,
      DEFAULT_IDLE_COMPACTION_MIN_TOKENS,
      10_000,
      5_000_000,
    ),
    cooldownMs: options.cooldownMs ?? parseDurationEnv(
      process.env.PI_WEB_IDLE_COMPACTION_COOLDOWN_MS,
      DEFAULT_IDLE_COMPACTION_COOLDOWN_MS,
      60_000,
      24 * 60 * 60 * 1_000,
    ),
    skipWhenAnySessionRunning: options.skipWhenAnySessionRunning ?? true,
  };
  const intervalMs = Math.max(
    100,
    options.intervalMs ?? parseDurationEnv(
      process.env.PI_WEB_IDLE_COMPACTION_INTERVAL_MS,
      DEFAULT_IDLE_COMPACTION_INTERVAL_MS,
      10_000,
      60 * 60 * 1_000,
    ),
  );
  const nowFn = options.nowFn ?? (() => Date.now());
  const listSessions = options.listSessions ?? defaultListIdleCompactionSessions;
  const checkLimitRecovery = options.hasPendingLimitRecovery ?? hasPendingUsageLimitRecovery;
  const logger = options.logger ?? console;
  const authBackoffMs = Math.max(
    1_000,
    options.authBackoffMs ?? DEFAULT_IDLE_COMPACTION_AUTH_BACKOFF_MS,
  );
  let billingOrAuthPausedUntilMs = 0;
  const isEnabled = (): boolean => {
    if (typeof options.enabled === "function") return options.enabled();
    if (typeof options.enabled === "boolean") return options.enabled;
    return isIdleCompactionEnabled();
  };

  let alive = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let hygieneTimeout: ReturnType<typeof setTimeout> | null = null;
  let hygieneTimer: ReturnType<typeof setInterval> | null = null;
  let sweepInFlight: Promise<IdleCompactionSweepResult> | null = null;
  let activeCompaction: { sessionId: string; epoch: number; abort: () => void } | null = null;
  const lastAttemptBySession = new Map<string, number>();
  const activityEpochs = new Map<string, number>();
  const lastActivityOverride = new Map<string, number>();

  const getEpoch = (sessionId: string): number => activityEpochs.get(sessionId) ?? 0;
  const bumpEpoch = (sessionId: string): number => {
    const next = getEpoch(sessionId) + 1;
    activityEpochs.set(sessionId, next);
    return next;
  };

  const abortIfActive = (sessionId: string, externalAbort?: () => void) => {
    if (activeCompaction?.sessionId !== sessionId) return;
    const current = activeCompaction;
    activeCompaction = null;
    try {
      (externalAbort ?? current.abort)();
    } catch {
      // Never throw on compaction cancellation.
    }
  };

  const noteActivity = (sessionId: string, abortCompaction?: () => void) => {
    if (!sessionId) return;
    bumpEpoch(sessionId);
    lastActivityOverride.set(sessionId, nowFn());
    abortIfActive(sessionId, abortCompaction);
  };

  const cancelSession = (sessionId: string) => {
    if (!sessionId) return;
    bumpEpoch(sessionId);
    abortIfActive(sessionId);
  };

  const forgetSession = (sessionId: string) => {
    if (!sessionId) return;
    cancelSession(sessionId);
    lastAttemptBySession.delete(sessionId);
    lastActivityOverride.delete(sessionId);
    activityEpochs.delete(sessionId);
  };

  const runSweep = async (): Promise<IdleCompactionSweepResult> => {
    const result: IdleCompactionSweepResult = {
      checked: 0,
      compacted: 0,
      skippedBusyServer: false,
      skippedReasons: {},
      abortedByActivity: 0,
      failed: 0,
    };

    if (stopped || !isEnabled() || activeCompaction !== null) {
      return result;
    }

    const sessions = listSessions();
    result.checked = sessions.length;
    if (sessions.length === 0) return result;

    // Low-peak guard: do not trigger background compaction while any session is actively running.
    if (config.skipWhenAnySessionRunning && sessions.some((session) => session.alive && session.running)) {
      result.skippedBusyServer = true;
      return result;
    }

    const nowMs = nowFn();
    if (nowMs < billingOrAuthPausedUntilMs) {
      result.skippedReasons.billing_or_auth_backoff = sessions.length;
      return result;
    }
    const eligible: Array<{
      handle: IdleCompactionSessionHandle;
      percent: number;
      tokens: number;
      trigger: "idle_threshold" | "warm_pre_expiry";
      promptCacheExpiresAt: number | null;
    }> = [];

    for (const handle of sessions) {
      const effectiveLastActivity = Math.max(
        handle.lastActivityAt,
        lastActivityOverride.get(handle.sessionId) ?? 0,
      );
      const evaluated = evaluateIdleCompactionCandidate(
        { ...handle, lastActivityAt: effectiveLastActivity },
        {
          config,
          nowMs,
          lastAttemptAt: lastAttemptBySession.get(handle.sessionId),
          hasPendingLimitRecovery: checkLimitRecovery(handle.sessionId),
        },
      );
      if (evaluated.eligible) {
        eligible.push({
          handle,
          percent: evaluated.percent,
          tokens: evaluated.tokens,
          trigger: evaluated.trigger ?? "idle_threshold",
          promptCacheExpiresAt: evaluated.promptCacheExpiresAt ?? null,
        });
      } else {
        result.skippedReasons[evaluated.reason] = (result.skippedReasons[evaluated.reason] ?? 0) + 1;
      }
    }

    if (eligible.length === 0) return result;

    // Prioritize warm pre-expiry sessions (soonest TTL expiry first), then highest context pressure.
    eligible.sort((a, b) => {
      const aWarm = a.trigger === "warm_pre_expiry" ? 1 : 0;
      const bWarm = b.trigger === "warm_pre_expiry" ? 1 : 0;
      if (aWarm !== bWarm) return bWarm - aWarm;
      if (aWarm && bWarm) {
        const aExp = a.promptCacheExpiresAt ?? Number.MAX_SAFE_INTEGER;
        const bExp = b.promptCacheExpiresAt ?? Number.MAX_SAFE_INTEGER;
        if (aExp !== bExp) return aExp - bExp;
      }
      return (b.percent - a.percent) || (b.tokens - a.tokens);
    });
    const chosen = eligible[0]!.handle;
    const epochBefore = getEpoch(chosen.sessionId);

    if (stopped || !chosen.isStillIdle() || getEpoch(chosen.sessionId) !== epochBefore) {
      result.abortedByActivity += 1;
      return result;
    }

    lastAttemptBySession.set(chosen.sessionId, nowMs);
    const activeToken = {
      sessionId: chosen.sessionId,
      epoch: epochBefore,
      abort: () => chosen.abortCompaction(),
    };
    activeCompaction = activeToken;

    try {
      await chosen.compact();
      if (getEpoch(chosen.sessionId) !== epochBefore || stopped) {
        result.abortedByActivity += 1;
      } else {
        result.compacted += 1;
      }
    } catch (error) {
      if (getEpoch(chosen.sessionId) !== epochBefore || stopped) {
        result.abortedByActivity += 1;
      } else {
        result.failed += 1;
        const msg = error instanceof Error ? error.message : String(error);
        if (isNonTransientBillingOrAuthError(error)) {
          billingOrAuthPausedUntilMs = nowMs + authBackoffMs;
          logger.warn?.(
            `[agent-web] idle compaction paused (${Math.round(authBackoffMs / 60_000)}m) due to billing/auth error: ${msg}`,
          );
        } else {
          logger.warn?.(
            `[agent-web] idle compaction failed: ${msg}`,
          );
        }
      }
    } finally {
      if (activeCompaction === activeToken) activeCompaction = null;
    }

    return result;
  };

  const sweepNow = (): Promise<IdleCompactionSweepResult> => {
    if (sweepInFlight) return sweepInFlight;
    sweepInFlight = runSweep().finally(() => {
      sweepInFlight = null;
    });
    return sweepInFlight;
  };

  const start = () => {
    if (alive) return;
    stopped = false;
    alive = true;
    timer = setInterval(() => {
      if (alive && !stopped) void sweepNow();
    }, intervalMs);
    timer.unref?.();
    if (!hygieneTimeout) {
      hygieneTimeout = setTimeout(() => {
        hygieneTimeout = null;
        if (alive && !stopped) {
          try { pruneCodexAutoUpdateDir(); } catch { /* ignore */ }
        }
      }, INITIAL_DISK_HYGIENE_DELAY_MS);
      hygieneTimeout.unref?.();
    }
    if (!hygieneTimer) {
      hygieneTimer = setInterval(() => {
        if (alive && !stopped) {
          try { pruneCodexAutoUpdateDir(); } catch { /* ignore */ }
        }
      }, DEFAULT_DISK_HYGIENE_INTERVAL_MS);
      hygieneTimer.unref?.();
    }
  };

  const stop = () => {
    stopped = true;
    alive = false;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    if (hygieneTimeout !== null) {
      clearTimeout(hygieneTimeout);
      hygieneTimeout = null;
    }
    if (hygieneTimer !== null) {
      clearInterval(hygieneTimer);
      hygieneTimer = null;
    }
    if (activeCompaction) {
      const current = activeCompaction;
      activeCompaction = null;
      try { current.abort(); } catch { /* ignore */ }
    }
  };

  return {
    start,
    stop,
    isAlive: () => alive && !stopped,
    isCompactingSession: (sessionId: string) => activeCompaction?.sessionId === sessionId,
    noteActivity,
    cancelSession,
    forgetSession,
    sweepNow,
  };
}

const IDLE_COMPACTION_KEY: symbol = Symbol.for("pi-web.idleCompaction.v1");

export function getIdleCompactionService(): IdleCompactionService | undefined {
  return (globalThis as Record<symbol, IdleCompactionService | undefined>)[IDLE_COMPACTION_KEY];
}

export function startIdleCompactionService(options?: IdleCompactionServiceOptions): IdleCompactionService {
  const existing = getIdleCompactionService();
  if (existing?.isAlive()) return existing;
  const service = options ? createIdleCompactionService(options) : (existing ?? createIdleCompactionService());
  (globalThis as Record<symbol, IdleCompactionService | undefined>)[IDLE_COMPACTION_KEY] = service;
  service.start();
  return service;
}

export function stopIdleCompactionService(): void {
  const host = globalThis as Record<symbol, IdleCompactionService | undefined>;
  host[IDLE_COMPACTION_KEY]?.stop();
  host[IDLE_COMPACTION_KEY] = undefined;
}

export function noteIdleCompactionActivity(sessionId: string, abortCompaction?: () => void): void {
  getIdleCompactionService()?.noteActivity(sessionId, abortCompaction);
}

export function cancelIdleCompactionSession(sessionId: string): void {
  getIdleCompactionService()?.cancelSession(sessionId);
}

export function forgetIdleCompactionSession(sessionId: string): void {
  getIdleCompactionService()?.forgetSession(sessionId);
}
