import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelQuotaLockItem } from "./model-quota-locks";

// Configure via WORKBUDDY2API_PANEL_URL (or explicit option); keep no private endpoint in source.
export const WORKBUDDY2API_DEFAULT_PANEL_URL = "";
export const WORKBUDDY_MODEL_LOCKS_TTL_MS = 20_000;
export const WORKBUDDY_MODEL_LOCKS_MIN_REFRESH_INTERVAL_MS = 3_000;
export const WORKBUDDY_MODEL_LOCKS_TIMEOUT_MS = 4_000;
export const WORKBUDDY_MODEL_LOCKS_STALE_GRACE_MS = 30_000;

export interface WorkbuddyModelLocksSnapshot {
  fetchedAt: number;
  source: "workbuddy2api";
  configured: boolean;
  status: "ok" | "unconfigured" | "error";
  locks: ModelQuotaLockItem[];
}

export interface GetWorkbuddyModelLocksOptions {
  panelUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  forceRefresh?: boolean;
  ttlMs?: number;
  minRefreshIntervalMs?: number;
  timeoutMs?: number;
  modelsJsonPath?: string;
}

let cachedSnapshot: WorkbuddyModelLocksSnapshot | null = null;
let inflight: Promise<WorkbuddyModelLocksSnapshot> | null = null;
let lastForcedRefreshAt = 0;

export function clearWorkbuddyModelLocksCache(): void {
  cachedSnapshot = null;
  inflight = null;
  lastForcedRefreshAt = 0;
}

function toNonNegativeInt(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function parseTimeMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    if (value >= 1_000_000_000_000) return Math.floor(value);
    if (value >= 1_000_000_000) return Math.floor(value * 1_000);
    return null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{10,13}$/.test(trimmed)) return parseTimeMs(Number(trimmed));
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function parseReasonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {}
  }
  return null;
}

function parseReasonCode(reason: Record<string, unknown> | null): number | null {
  if (!reason) return null;
  const raw = reason.code;
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.floor(raw);
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) return Number(raw.trim());
  return null;
}

/** Only a generic Chinese summary is exposed; raw upstream reason text is never forwarded. */
function describeReasonCode(code: number | null): string | undefined {
  if (code === null) return undefined;
  if (code === 6004) return "使用量已超出频率限制";
  return `上游限流（代码 ${code}）`;
}

/**
 * Convert `/panel/api/overview` payload into sanitized quota lock items.
 * Strictly reads `model_locks`; `accounts` and any identity/token/proxy fields are ignored.
 */
export function parseWorkbuddyModelLocks(payload: unknown, nowMs: number = Date.now()): ModelQuotaLockItem[] {
  if (!payload || typeof payload !== "object") return [];
  const rawLocks = (payload as { model_locks?: unknown }).model_locks;
  if (!Array.isArray(rawLocks)) return [];

  const items: ModelQuotaLockItem[] = [];
  for (const rawEntry of rawLocks) {
    if (!rawEntry || typeof rawEntry !== "object") continue;
    const entry = rawEntry as Record<string, unknown>;
    const rawModel = typeof entry.model === "string" ? entry.model.trim() : "";
    if (!rawModel) continue;

    const realm = typeof entry.realm === "string" && entry.realm.trim() ? entry.realm.trim() : "global";
    const total = toNonNegativeInt(entry.total);
    const servable = toNonNegativeInt(entry.servable);
    const locked = toNonNegativeInt(entry.locked);
    const rawState = typeof entry.state === "string" ? entry.state.trim().toLowerCase() : "";

    const isLocked = rawState === "locked" || (servable === 0 && total > 0);
    const isPartial = !isLocked && (rawState === "partial" || (servable > 0 && locked > 0));
    if (!isLocked && !isPartial) continue;
    const state: ModelQuotaLockItem["state"] = isLocked ? "locked" : "partial";

    const reason = parseReasonObject(entry.reason);
    const reasonCode = parseReasonCode(reason);
    const unlockAt =
      parseTimeMs(entry.unlock_at)
      ?? parseTimeMs(entry.unlockAt)
      ?? parseTimeMs(reason?.resetAt)
      ?? parseTimeMs(reason?.reset_at);
    const fullyUnlockAt = parseTimeMs(entry.fully_unlock_at) ?? parseTimeMs(entry.fullyUnlockAt);

    // Drop stale fully-locked entries after a short grace window; partial locks remain visible.
    if (state === "locked" && unlockAt !== null && unlockAt <= nowMs && nowMs - unlockAt > WORKBUDDY_MODEL_LOCKS_STALE_GRACE_MS) {
      continue;
    }

    const modelId = realm === "cn" ? `cn:${rawModel}` : realm === "global" ? rawModel : `${realm}:${rawModel}`;
    const reasonText = describeReasonCode(reasonCode);
    items.push({
      provider: "workbuddy2api",
      modelId,
      rawModel,
      realm,
      state,
      total,
      servable,
      locked,
      unlockAt,
      fullyUnlockAt,
      reasonCode,
      ...(reasonText ? { reasonText } : {}),
    });
  }
  return items;
}

function resolvePanelUrl(explicit?: string): string {
  const raw = (explicit ?? process.env.WORKBUDDY2API_PANEL_URL ?? WORKBUDDY2API_DEFAULT_PANEL_URL).trim();
  return raw.replace(/\/+$/, "");
}

function readExplicitPanelKeyFromModelsJson(modelsJsonPath?: string): string | null {
  try {
    const agentDir = process.env.PI_CODING_AGENT_DIR || process.env.PI_AGENT_DIR || join(homedir(), ".pi", "agent");
    const path = modelsJsonPath || join(agentDir, "models.json");
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      providers?: Record<string, Record<string, unknown>>;
    };
    const provider = parsed?.providers?.workbuddy2api;
    if (!provider || typeof provider !== "object") return null;
    for (const field of ["panelApiKey", "workbuddyPanelApiKey", "workbuddy2apiPanelKey"]) {
      const value = provider[field];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  } catch {}
  return null;
}

function resolveApiKey(explicit?: string, modelsJsonPath?: string): string | null {
  const envKey = explicit ?? process.env.WORKBUDDY2API_API_KEY;
  if (typeof envKey === "string" && envKey.trim()) return envKey.trim();
  return readExplicitPanelKeyFromModelsJson(modelsJsonPath);
}

export async function getWorkbuddyModelLocks(
  options: GetWorkbuddyModelLocksOptions = {},
): Promise<WorkbuddyModelLocksSnapshot> {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = Math.max(0, options.ttlMs ?? WORKBUDDY_MODEL_LOCKS_TTL_MS);
  const minRefreshIntervalMs = Math.max(0, options.minRefreshIntervalMs ?? WORKBUDDY_MODEL_LOCKS_MIN_REFRESH_INTERVAL_MS);
  const timeoutMs = Math.max(1, options.timeoutMs ?? WORKBUDDY_MODEL_LOCKS_TIMEOUT_MS);
  const forceRefresh = options.forceRefresh === true;

  if (forceRefresh && cachedSnapshot && nowMs - lastForcedRefreshAt < minRefreshIntervalMs) {
    return cachedSnapshot;
  }
  if (!forceRefresh && cachedSnapshot && nowMs - cachedSnapshot.fetchedAt < ttlMs) {
    return cachedSnapshot;
  }
  if (inflight) return inflight;

  const panelUrl = resolvePanelUrl(options.panelUrl);
  const apiKey = resolveApiKey(options.apiKey, options.modelsJsonPath);
  if (!panelUrl || !apiKey) {
    const snapshot: WorkbuddyModelLocksSnapshot = {
      fetchedAt: nowMs,
      source: "workbuddy2api",
      configured: false,
      status: "unconfigured",
      locks: [],
    };
    cachedSnapshot = snapshot;
    return snapshot;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const request = (async (): Promise<WorkbuddyModelLocksSnapshot> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${panelUrl}/panel/api/overview`, {
        method: "GET",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: controller.signal,
      });
      if (!response || !response.ok) {
        return { fetchedAt: nowMs, source: "workbuddy2api", configured: true, status: "error", locks: [] };
      }
      const payload = await response.json();
      const locks = parseWorkbuddyModelLocks(payload, nowMs);
      return { fetchedAt: nowMs, source: "workbuddy2api", configured: true, status: "ok", locks };
    } catch {
      return { fetchedAt: nowMs, source: "workbuddy2api", configured: true, status: "error", locks: [] };
    } finally {
      clearTimeout(timer);
    }
  })();

  inflight = request
    .then((snapshot) => {
      cachedSnapshot = snapshot;
      if (forceRefresh) lastForcedRefreshAt = nowMs;
      return snapshot;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
