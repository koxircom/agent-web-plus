/**
 * Adapted from oh-my-pi (OMP) `packages/coding-agent/src/session/retry-fallback-chains.ts`
 * and `packages/coding-agent/src/session/retry-fallback-reason.ts` (MIT License).
 */
import { readOmpFeaturesConfig, type RetryFallbackOn, type RetryFallbackRevertPolicy } from "./omp-features-config";

export interface RetryFallbackSelector {
  raw: string;
  provider: string;
  id: string;
  thinkingLevel?: string;
}

export interface RetryFallbackModelLookup {
  find(provider: string, id: string): unknown | undefined;
  hasProvider?: (provider: string) => boolean;
}

export interface ActiveRetryFallbackState {
  chainKey: string;
  originalProvider: string;
  originalModelId: string;
  originalSelector: string;
  originalThinkingLevel?: string;
  currentProvider: string;
  currentModelId: string;
  switchedAt: number;
  cooldownUntil: number;
  revertPolicy: RetryFallbackRevertPolicy;
  reason?: string;
}

export type FailureClass = "usage-limit" | "transient" | "auth-or-policy" | "hard";

const RETRY_BACKOFF_MAX_DELAY_MS = 8_000;
const RETRY_BACKOFF_JITTER_RATIO = 0.25;
const THINKING_SUFFIX_SET = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "auto"]);

interface FallbackRuntimeState {
  /** modelKey (provider/id) -> cooldownUntil */
  modelCooldowns: Map<string, number>;
  /** sessionId -> active fallback state */
  sessionFallbacks: Map<string, ActiveRetryFallbackState>;
}

const FALLBACK_STATE_KEY = Symbol.for("pi-web.retryFallbackState.v1");

function getFallbackState(): FallbackRuntimeState {
  const g = globalThis as Record<symbol, FallbackRuntimeState | undefined>;
  if (!g[FALLBACK_STATE_KEY]) {
    g[FALLBACK_STATE_KEY] = {
      modelCooldowns: new Map(),
      sessionFallbacks: new Map(),
    };
  }
  return g[FALLBACK_STATE_KEY]!;
}

export function resetRetryFallbackStateForTests(): void {
  const state = getFallbackState();
  state.modelCooldowns.clear();
  state.sessionFallbacks.clear();
}

export function calculateRetryBackoffDelayMs(baseDelayMs: number, attempt: number): number {
  const cappedDelayMs = Math.min(Math.max(0, baseDelayMs) * 2 ** Math.max(0, attempt - 1), RETRY_BACKOFF_MAX_DELAY_MS);
  const jitter = 1 - Math.random() * RETRY_BACKOFF_JITTER_RATIO;
  return cappedDelayMs * jitter;
}

export function classifyProviderFailure(errorText: string): FailureClass {
  const lower = errorText.toLowerCase();
  if (
    /\b429\b/.test(lower)
    || /rate[\s_-]?limit|too many requests|usage limit|quota|tpm|rpm|exceeded your current quota|retry in \d/.test(lower)
  ) {
    return "usage-limit";
  }
  if (
    /\b401\b|\b403\b/.test(lower)
    || /invalid api key|unauthorized|forbidden|authentication|account.*disabled|policy/.test(lower)
  ) {
    return "auth-or-policy";
  }
  if (
    /\b500\b|\b502\b|\b503\b|\b504\b|\b408\b/.test(lower)
    || /overloaded|service unavailable|timed out|timeout|socket|econnreset|fetch failed|stream_incomplete/.test(lower)
  ) {
    return "transient";
  }
  return "hard";
}

export function retryFallbackAdmits(fallbackOn: RetryFallbackOn, failureClass: FailureClass): boolean {
  if (fallbackOn === "usage-limit") return failureClass === "usage-limit";
  if (fallbackOn === "except-usage-limit") return failureClass !== "usage-limit";
  return true;
}

export function parseRetryFallbackSelector(selector: string): RetryFallbackSelector | undefined {
  const trimmed = selector.trim();
  if (!trimmed) return undefined;
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx <= 0 || slashIdx === trimmed.length - 1) return undefined;
  const provider = trimmed.slice(0, slashIdx).trim();
  const rest = trimmed.slice(slashIdx + 1).trim();
  if (!provider || !rest) return undefined;

  const colonIdx = rest.lastIndexOf(":");
  if (colonIdx > 0) {
    const candidateSuffix = rest.slice(colonIdx + 1).trim().toLowerCase();
    if (THINKING_SUFFIX_SET.has(candidateSuffix)) {
      const id = rest.slice(0, colonIdx).trim();
      if (id) {
        return { raw: trimmed, provider, id, thinkingLevel: candidateSuffix };
      }
    }
  }
  return { raw: trimmed, provider, id: rest };
}

export function formatRetryFallbackBaseSelector(selector: Pick<RetryFallbackSelector, "provider" | "id">): string {
  return `${selector.provider}/${selector.id}`;
}

export function isWildcardSelector(key: string): boolean {
  return key.includes("/*");
}

function resolveWildcardTarget(entry: string, current: RetryFallbackSelector): RetryFallbackSelector | undefined {
  if (!isWildcardSelector(entry)) return parseRetryFallbackSelector(entry);
  const slashIdx = entry.indexOf("/");
  if (slashIdx <= 0) return undefined;
  const targetProvider = entry.slice(0, slashIdx).trim();
  const pattern = entry.slice(slashIdx + 1).trim();
  if (pattern === "*") {
    return { raw: `${targetProvider}/${current.id}`, provider: targetProvider, id: current.id };
  }
  if (pattern.endsWith("/*")) {
    const prefix = pattern.slice(0, -2);
    const bareId = current.id.includes("/") ? current.id.slice(current.id.lastIndexOf("/") + 1) : current.id;
    const nextId = prefix ? `${prefix}/${bareId}` : bareId;
    return { raw: `${targetProvider}/${nextId}`, provider: targetProvider, id: nextId };
  }
  return undefined;
}

export function resolveFallbackChainKey(
  chains: Record<string, string[]>,
  currentProvider: string,
  currentModelId: string,
  thinkingLevel?: string,
): string | undefined {
  const exactWithThinking = thinkingLevel ? `${currentProvider}/${currentModelId}:${thinkingLevel}` : undefined;
  const exactBase = `${currentProvider}/${currentModelId}`;

  if (exactWithThinking && Array.isArray(chains[exactWithThinking]) && chains[exactWithThinking].length > 0) {
    return exactWithThinking;
  }
  if (Array.isArray(chains[exactBase]) && chains[exactBase].length > 0) {
    return exactBase;
  }

  let bestWildcard: string | undefined;
  let bestPrefixLen = -1;
  for (const key of Object.keys(chains)) {
    if (!isWildcardSelector(key) || !Array.isArray(chains[key]) || chains[key]!.length === 0) continue;
    const slash = key.indexOf("/");
    const prov = key.slice(0, slash);
    const rest = key.slice(slash + 1);
    if (prov !== currentProvider) continue;
    if (rest === "*" && bestPrefixLen < 0) {
      bestWildcard = key;
      bestPrefixLen = 0;
    } else if (rest.endsWith("/*")) {
      const prefix = rest.slice(0, -2);
      if (currentModelId.startsWith(`${prefix}/`) && prefix.length > bestPrefixLen) {
        bestWildcard = key;
        bestPrefixLen = prefix.length;
      }
    }
  }
  if (bestWildcard) return bestWildcard;

  if (Array.isArray(chains.default) && chains.default.length > 0) {
    return "default";
  }
  return undefined;
}

export function markModelCooldown(provider: string, modelId: string, cooldownMs: number, now = Date.now()): void {
  getFallbackState().modelCooldowns.set(`${provider}/${modelId}`, now + Math.max(1_000, cooldownMs));
}

export function isModelCoolingDown(provider: string, modelId: string, now = Date.now()): boolean {
  const key = `${provider}/${modelId}`;
  const state = getFallbackState();
  const until = state.modelCooldowns.get(key);
  if (!until) return false;
  if (until <= now) {
    state.modelCooldowns.delete(key);
    return false;
  }
  return true;
}

export function findNextFallbackCandidate(options: {
  chains: Record<string, string[]>;
  currentProvider: string;
  currentModelId: string;
  thinkingLevel?: string;
  modelLookup?: RetryFallbackModelLookup;
  now?: number;
}): { chainKey: string; candidate: RetryFallbackSelector } | null {
  const { chains, currentProvider, currentModelId, thinkingLevel, modelLookup, now = Date.now() } = options;
  const chainKey = resolveFallbackChainKey(chains, currentProvider, currentModelId, thinkingLevel);
  if (!chainKey) return null;

  const entries = chains[chainKey] ?? [];
  const currentSelector: RetryFallbackSelector = {
    raw: `${currentProvider}/${currentModelId}`,
    provider: currentProvider,
    id: currentModelId,
    thinkingLevel,
  };

  for (const rawEntry of entries) {
    const candidate = resolveWildcardTarget(rawEntry, currentSelector);
    if (!candidate) continue;
    if (candidate.provider === currentProvider && candidate.id === currentModelId) continue;
    if (isModelCoolingDown(candidate.provider, candidate.id, now)) continue;
    if (modelLookup && !modelLookup.find(candidate.provider, candidate.id)) continue;
    return { chainKey, candidate };
  }
  return null;
}

export function selectFallbackForFailedSession(options: {
  sessionId: string;
  currentProvider: string;
  currentModelId: string;
  currentThinkingLevel?: string;
  errorText: string;
  modelLookup?: RetryFallbackModelLookup;
  agentDir?: string;
  now?: number;
}): {
  state: ActiveRetryFallbackState;
  candidate: RetryFallbackSelector;
} | null {
  const cfg = readOmpFeaturesConfig(options.agentDir);
  if (!cfg.resilience.fallbackEnabled) return null;
  const now = options.now ?? Date.now();
  const failureClass = classifyProviderFailure(options.errorText);
  if (!retryFallbackAdmits(cfg.resilience.fallbackOn, failureClass)) return null;

  const existing = getFallbackState().sessionFallbacks.get(options.sessionId);
  const originalProvider = existing?.originalProvider ?? options.currentProvider;
  const originalModelId = existing?.originalModelId ?? options.currentModelId;
  const originalThinkingLevel = existing?.originalThinkingLevel ?? options.currentThinkingLevel;

  markModelCooldown(options.currentProvider, options.currentModelId, cfg.resilience.modelCooldownMs, now);

  const match = findNextFallbackCandidate({
    chains: cfg.resilience.fallbackChains,
    currentProvider: options.currentProvider,
    currentModelId: options.currentModelId,
    thinkingLevel: options.currentThinkingLevel,
    modelLookup: options.modelLookup,
    now,
  });
  if (!match) return null;

  const activeState: ActiveRetryFallbackState = {
    chainKey: match.chainKey,
    originalProvider,
    originalModelId,
    originalSelector: `${originalProvider}/${originalModelId}`,
    originalThinkingLevel,
    currentProvider: match.candidate.provider,
    currentModelId: match.candidate.id,
    switchedAt: now,
    cooldownUntil: now + cfg.resilience.modelCooldownMs,
    revertPolicy: cfg.resilience.fallbackRevertPolicy,
    reason: options.errorText,
  };
  getFallbackState().sessionFallbacks.set(options.sessionId, activeState);
  return { state: activeState, candidate: match.candidate };
}

export function getActiveSessionFallback(sessionId: string): ActiveRetryFallbackState | undefined {
  return getFallbackState().sessionFallbacks.get(sessionId);
}

export function clearActiveSessionFallback(sessionId: string): void {
  getFallbackState().sessionFallbacks.delete(sessionId);
}

/**
 * Check if an active fallback session can revert to its original primary model
 * (when `fallbackRevertPolicy === "cooldown-expiry"` and primary cooldown has expired).
 */
export function checkFallbackRevertTarget(
  sessionId: string,
  now = Date.now(),
): { provider: string; id: string; thinkingLevel?: string } | null {
  const state = getFallbackState().sessionFallbacks.get(sessionId);
  if (!state || state.revertPolicy !== "cooldown-expiry") return null;
  if (isModelCoolingDown(state.originalProvider, state.originalModelId, now)) return null;
  if (now < state.cooldownUntil) return null;
  getFallbackState().sessionFallbacks.delete(sessionId);
  return {
    provider: state.originalProvider,
    id: state.originalModelId,
    thinkingLevel: state.originalThinkingLevel,
  };
}
