"use client";

import { useSyncExternalStore } from "react";
import type { ModelQuotaLockItem, ModelQuotaLocksSnapshot, ModelQuotaStatusResponse } from "@/lib/model-quota-locks";

const EMPTY_SNAPSHOT: ModelQuotaLocksSnapshot = { locks: [], fetchedAt: null };
const INITIAL_DELAY_MS = 800;
const UNLOCK_BUFFER_MS = 2_500;
const MAX_UNLOCK_TIMER_MS = 6 * 60 * 60 * 1000;
const STALE_REFRESH_MIN_INTERVAL_MS = 3_000;

let snapshot: ModelQuotaLocksSnapshot = EMPTY_SNAPSHOT;
const listeners = new Set<() => void>();
let started = false;
let initialRequested = false;
let initialTimer: ReturnType<typeof setTimeout> | null = null;
let unlockTimer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
let lastStaleRefreshAt = 0;

function emit(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {}
  }
}

function clearUnlockTimer(): void {
  if (unlockTimer !== null) {
    clearTimeout(unlockTimer);
    unlockTimer = null;
  }
}

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function scheduleUnlockRefresh(locks: readonly ModelQuotaLockItem[]): void {
  clearUnlockTimer();
  if (typeof window === "undefined" || isDocumentHidden()) return;
  const now = Date.now();
  const upcoming = locks
    .filter((lock) => lock.state === "locked" && typeof lock.unlockAt === "number" && lock.unlockAt > now)
    .map((lock) => lock.unlockAt as number);
  if (upcoming.length === 0) return;
  const earliest = Math.min(...upcoming);
  const delay = Math.min(Math.max(0, earliest - now + UNLOCK_BUFFER_MS), MAX_UNLOCK_TIMER_MS);
  unlockTimer = setTimeout(() => {
    unlockTimer = null;
    if (isDocumentHidden()) {
      scheduleUnlockRefresh(snapshot.locks);
      return;
    }
    void fetchLocks(true);
  }, delay);
}

function fetchLocks(forceRefresh: boolean = false): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (inFlight) {
    if (forceRefresh) return inFlight.then(() => fetchLocks(true));
    return inFlight;
  }
  const url = forceRefresh ? "/api/models/quota-status?refresh=1" : "/api/models/quota-status";
  const request = fetch(url, {
    method: "GET",
    cache: "no-store",
    headers: { Accept: "application/json" },
  })
    .then(async (response) => {
      if (!response.ok) return null;
      return (await response.json()) as Partial<ModelQuotaStatusResponse>;
    })
    .then((data) => {
      if (!data || data.ok !== true || !Array.isArray(data.locks)) return;
      if (data.degraded && snapshot.locks.length > 0) {
        scheduleUnlockRefresh(snapshot.locks);
        return;
      }
      snapshot = {
        locks: data.locks,
        fetchedAt: typeof data.fetchedAt === "number" ? data.fetchedAt : Date.now(),
      };
      emit();
      scheduleUnlockRefresh(snapshot.locks);
    })
    .catch(() => {})
    .finally(() => {
      inFlight = null;
    });
  inFlight = request;
  return request;
}

function onQuota429(): void {
  void fetchLocks(true);
}

function onVisibilityChange(): void {
  if (typeof document === "undefined") return;
  if (document.visibilityState === "hidden") {
    clearUnlockTimer();
    return;
  }
  if (!initialRequested) {
    initialRequested = true;
    void fetchLocks(false);
    return;
  }
  const now = Date.now();
  const hasOverdueLocked = snapshot.locks.some(
    (lock) => lock.state === "locked" && typeof lock.unlockAt === "number" && lock.unlockAt <= now,
  );
  if (hasOverdueLocked && now - lastStaleRefreshAt > STALE_REFRESH_MIN_INTERVAL_MS) {
    lastStaleRefreshAt = now;
    void fetchLocks(true);
    return;
  }
  scheduleUnlockRefresh(snapshot.locks);
}

function start(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("awp:model-quota-429", onQuota429);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (!isDocumentHidden()) {
    initialTimer = setTimeout(() => {
      initialTimer = null;
      if (isDocumentHidden()) return;
      initialRequested = true;
      void fetchLocks(false);
    }, INITIAL_DELAY_MS);
  }
  scheduleUnlockRefresh(snapshot.locks);
}

function stop(): void {
  if (!started) return;
  started = false;
  if (initialTimer !== null) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
  clearUnlockTimer();
  window.removeEventListener("awp:model-quota-429", onQuota429);
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

function getSnapshot(): ModelQuotaLocksSnapshot {
  return snapshot;
}

function getServerSnapshot(): ModelQuotaLocksSnapshot {
  return EMPTY_SNAPSHOT;
}

export interface UseModelQuotaLocksResult extends ModelQuotaLocksSnapshot {
  refresh: (forceRefresh?: boolean) => Promise<void>;
}

/**
 * Shared lightweight quota-lock store: no polling. It fetches on mount/open,
 * on explicit `awp:model-quota-429` events, and once at the earliest unlock time.
 */
export function useModelQuotaLocks(): UseModelQuotaLocksResult {
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return {
    locks: current.locks,
    fetchedAt: current.fetchedAt,
    refresh: fetchLocks,
  };
}
