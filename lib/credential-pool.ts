/**
 * Adapted from oh-my-pi (OMP) `packages/coding-agent/src/session/credential-pin.ts` (MIT License)
 * and extended for multi-key round-robin pooling + per-key cooldowns on Node.js.
 */
import { createHash } from "node:crypto";
import { setBoundedMapEntry } from "./bounded-cache.ts";
import { getGlobalSingleton } from "./global-registry.ts";
import { readOmpFeaturesConfig, type CredentialPoolEntry } from "./omp-features-config";

export const MAX_SESSION_CREDENTIAL_PINS = 2048;

export interface SelectedPoolCredential {
  provider: string;
  entryId: string;
  label?: string;
  apiKey: string;
  pinHash: string;
  rotated: boolean;
}

export interface CredentialCooldownState {
  cooldownUntil: number;
  failures: number;
  lastError?: string;
}

interface PoolRuntimeState {
  /** sessionId:provider -> entryId */
  sessionPins: Map<string, string>;
  /** provider -> entryId -> cooldown */
  cooldowns: Map<string, Map<string, CredentialCooldownState>>;
  /** provider -> next RR offset */
  rrCursor: Map<string, number>;
}

const POOL_STATE_KEY = Symbol.for("pi-web.credentialPoolState.v1");

function getPoolState(): PoolRuntimeState {
  return getGlobalSingleton<PoolRuntimeState>(POOL_STATE_KEY, () => ({
    sessionPins: new Map(),
    cooldowns: new Map(),
    rrCursor: new Map(),
  }));
}

export function resetCredentialPoolStateForTests(): void {
  const state = getPoolState();
  state.sessionPins.clear();
  state.cooldowns.clear();
  state.rrCursor.clear();
}

export function credentialPinHash(provider: string, entryId: string, apiKey: string): string {
  const key = [provider, entryId, apiKey].join("\0");
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

function isCoolingDown(state: PoolRuntimeState, provider: string, entryId: string, now: number): boolean {
  const cd = state.cooldowns.get(provider)?.get(entryId);
  if (!cd) return false;
  return cd.cooldownUntil > now;
}

function getPoolEntries(provider: string, agentDir?: string): CredentialPoolEntry[] {
  const cfg = readOmpFeaturesConfig(agentDir);
  if (!cfg.resilience.credentialPoolEnabled) return [];
  const entries = cfg.resilience.credentialPools[provider] ?? [];
  return entries.filter((entry) => entry.enabled && Boolean(entry.apiKey?.trim()));
}

/**
 * Select an available credential for `(sessionId, provider)`:
 * 1) Preserve the session-pinned key while healthy so provider prompt caches stay warm;
 * 2) Otherwise pick the next non-cooling key via round-robin and update the session pin.
 */
export function selectCredentialForSession(
  provider: string,
  sessionId: string,
  options?: { agentDir?: string; now?: number; excludeEntryId?: string },
): SelectedPoolCredential | null {
  const entries = getPoolEntries(provider, options?.agentDir);
  if (entries.length === 0) return null;

  const state = getPoolState();
  const now = options?.now ?? Date.now();
  const pinKey = `${sessionId}:${provider}`;
  const pinnedId = state.sessionPins.get(pinKey);

  if (pinnedId && pinnedId !== options?.excludeEntryId) {
    const pinned = entries.find((e) => e.id === pinnedId);
    if (pinned && !isCoolingDown(state, provider, pinned.id, now)) {
      // Refresh LRU position on active pin hit.
      setBoundedMapEntry(state.sessionPins, pinKey, pinned.id, MAX_SESSION_CREDENTIAL_PINS);
      return {
        provider,
        entryId: pinned.id,
        label: pinned.label,
        apiKey: pinned.apiKey,
        pinHash: credentialPinHash(provider, pinned.id, pinned.apiKey),
        rotated: false,
      };
    }
  }

  const startCursor = state.rrCursor.get(provider) ?? 0;
  for (let offset = 0; offset < entries.length; offset += 1) {
    const idx = (startCursor + offset) % entries.length;
    const candidate = entries[idx]!;
    if (candidate.id === options?.excludeEntryId) continue;
    if (isCoolingDown(state, provider, candidate.id, now)) continue;
    state.rrCursor.set(provider, (idx + 1) % entries.length);
    setBoundedMapEntry(state.sessionPins, pinKey, candidate.id, MAX_SESSION_CREDENTIAL_PINS);
    return {
      provider,
      entryId: candidate.id,
      label: candidate.label,
      apiKey: candidate.apiKey,
      pinHash: credentialPinHash(provider, candidate.id, candidate.apiKey),
      rotated: Boolean(pinnedId && pinnedId !== candidate.id),
    };
  }

  return null;
}

export function getPinnedCredentialEntryId(provider: string, sessionId: string): string | undefined {
  return getPoolState().sessionPins.get(`${sessionId}:${provider}`);
}

export function markCredentialFailure(
  provider: string,
  entryId: string,
  options?: { agentDir?: string; now?: number; error?: string; cooldownMs?: number },
): void {
  const state = getPoolState();
  const now = options?.now ?? Date.now();
  const cfg = readOmpFeaturesConfig(options?.agentDir);
  const baseCooldownMs = options?.cooldownMs ?? cfg.resilience.keyCooldownMs;

  let map = state.cooldowns.get(provider);
  if (!map) {
    map = new Map();
    state.cooldowns.set(provider, map);
  }
  const prev = map.get(entryId);
  const failures = (prev?.failures ?? 0) + 1;
  const multiplier = Math.min(8, 2 ** Math.max(0, failures - 1));
  map.set(entryId, {
    cooldownUntil: now + baseCooldownMs * multiplier,
    failures,
    lastError: options?.error,
  });
}

export function markCredentialSuccess(provider: string, entryId: string): void {
  getPoolState().cooldowns.get(provider)?.delete(entryId);
}

/**
 * Rotate to another healthy key in the same provider pool when a request fails.
 * Returns null if the pool has no alternative healthy key available.
 */
export function rotateCredentialAfterFailure(
  provider: string,
  sessionId: string,
  options?: { agentDir?: string; now?: number; error?: string; cooldownMs?: number },
): SelectedPoolCredential | null {
  const entries = getPoolEntries(provider, options?.agentDir);
  if (entries.length < 2) return null;

  const currentId = getPinnedCredentialEntryId(provider, sessionId) ?? entries[0]?.id;
  if (currentId) {
    markCredentialFailure(provider, currentId, options);
  }
  return selectCredentialForSession(provider, sessionId, {
    ...options,
    excludeEntryId: currentId,
  });
}

export function listCredentialCooldowns(provider: string, now = Date.now()): Record<string, CredentialCooldownState> {
  const map = getPoolState().cooldowns.get(provider);
  if (!map) return {};
  const result: Record<string, CredentialCooldownState> = {};
  for (const [id, cd] of map.entries()) {
    if (cd.cooldownUntil > now) {
      result[id] = { ...cd };
    }
  }
  return result;
}
