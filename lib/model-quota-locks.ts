export type ModelQuotaLockProvider = "workbuddy2api";
export type ModelQuotaLockState = "locked" | "partial";

export interface ModelQuotaLockItem {
  provider: ModelQuotaLockProvider;
  modelId: string;
  rawModel: string;
  realm: string;
  state: ModelQuotaLockState;
  total: number;
  servable: number;
  locked: number;
  unlockAt: number | null;
  fullyUnlockAt: number | null;
  reasonCode?: number | null;
  reasonText?: string;
}

export interface ModelQuotaStatusResponse {
  ok: boolean;
  fetchedAt: number;
  source: ModelQuotaLockProvider;
  configured: boolean;
  locks: ModelQuotaLockItem[];
  degraded?: boolean;
}

export interface ModelQuotaLocksSnapshot {
  locks: ModelQuotaLockItem[];
  fetchedAt: number | null;
}

/**
 * Resolve a WorkBuddy model lock for an AWP modelId without mixing cn/global realms.
 * Exact modelId matches win; `global:<model>` is accepted as an alias for global realm locks.
 */
export function findWorkbuddyModelLock(
  locks: readonly ModelQuotaLockItem[],
  modelId: string | null | undefined,
): ModelQuotaLockItem | null {
  const raw = (modelId ?? "").trim();
  if (!raw) return null;
  let fallback: ModelQuotaLockItem | null = null;
  for (const lock of locks) {
    if (lock.modelId === raw) {
      if (lock.state === "locked") return lock;
      if (!fallback) fallback = lock;
    }
  }
  if (raw.startsWith("global:")) {
    const bare = raw.slice("global:".length).trim();
    if (bare) {
      for (const lock of locks) {
        if (lock.realm === "global" && lock.rawModel === bare) {
          if (lock.state === "locked") return lock;
          if (!fallback) fallback = lock;
        }
      }
    }
  }
  return fallback;
}

export function findModelQuotaLock(
  locks: readonly ModelQuotaLockItem[],
  provider: string | null | undefined,
  modelId: string | null | undefined,
): ModelQuotaLockItem | null {
  if ((provider ?? "").trim().toLowerCase() !== "workbuddy2api") return null;
  return findWorkbuddyModelLock(locks, modelId);
}

export function isModelQuotaExhausted(lock: ModelQuotaLockItem | null | undefined): boolean {
  return lock?.state === "locked";
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function formatQuotaLockClock(epochMs: number, nowMs: number = Date.now()): string {
  const date = new Date(epochMs);
  if (!Number.isFinite(date.getTime())) return "";
  const now = new Date(nowMs);
  const sameDay =
    date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  return sameDay ? time : `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`;
}

/** Locked models get a gray logo + recovery title; partial models stay colored with a compact hint. */
export function formatQuotaLockHint(lock: ModelQuotaLockItem, nowMs: number = Date.now()): string | null {
  const clock = lock.unlockAt !== null ? formatQuotaLockClock(lock.unlockAt, nowMs) : "";
  if (lock.state === "locked") {
    return clock ? `额度已用完 · 预计 ${clock} 恢复` : "额度已用完";
  }
  if (lock.state === "partial" && lock.locked > 0 && lock.total > 0) {
    return clock ? `${lock.locked}/${lock.total} 冷却 · ${clock} 恢复` : `${lock.locked}/${lock.total} 冷却`;
  }
  return null;
}

export function formatQuotaLockTrailing(lock: ModelQuotaLockItem | null, nowMs: number = Date.now()): string | null {
  if (!lock) return null;
  const clock = lock.unlockAt !== null ? formatQuotaLockClock(lock.unlockAt, nowMs) : "";
  if (lock.state === "locked") {
    return clock ? `已耗尽 · ${clock}` : "已耗尽";
  }
  if (lock.state === "partial" && lock.locked > 0 && lock.total > 0) {
    return clock ? `${lock.locked}/${lock.total}冷却 · ${clock}` : `${lock.locked}/${lock.total}冷却`;
  }
  return null;
}
