import type { DebugSessionLifecycle } from "../debug-types";
import { ProjectStatusLedger } from "../project-status-ledger";
import type { AgentSessionWrapper } from "./AgentSessionWrapper";

export type SessionLifecycleEntry = DebugSessionLifecycle;

declare global {
  var __piSessions: Map<string, AgentSessionWrapper> | undefined;
  var __piProjectStatusLedger: ProjectStatusLedger | undefined;
  var __piStartLocks: Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> | undefined;
  var __piStartRegisteredIds: Map<string, string> | undefined;
  var __piSessionLifecycles: Map<string, SessionLifecycleEntry> | undefined;
  var __piSessionOwnerDeliveryHandoffs: Map<string, Promise<void>> | undefined;
  var __piStartingSessionCwds: Map<string, number> | undefined;
}

const SESSION_LIFECYCLE_CAP = 500;

export function readSessionLifecycles(): Map<string, SessionLifecycleEntry> | undefined {
  return globalThis.__piSessionLifecycles instanceof Map ? globalThis.__piSessionLifecycles : undefined;
}

export function noteSessionStart(sessionId: string): void {
  try {
    if (!(globalThis.__piSessionLifecycles instanceof Map)) globalThis.__piSessionLifecycles = new Map();
    const map = globalThis.__piSessionLifecycles;
    const now = Date.now();
    const existing = map.get(sessionId);
    if (existing) {
      map.delete(sessionId);
      existing.starts += 1;
      existing.lastStartedAt = now;
      map.set(sessionId, existing);
    } else {
      if (map.size >= SESSION_LIFECYCLE_CAP) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(sessionId, { starts: 1, firstStartedAt: now, lastStartedAt: now, lastClosedAt: null });
    }
  } catch {
    // Lifecycle bookkeeping never fails session startup.
  }
}

export function noteSessionClose(sessionId: string): void {
  try {
    const existing = readSessionLifecycles()?.get(sessionId);
    if (existing) existing.lastClosedAt = Date.now();
  } catch {
    // Lifecycle bookkeeping never fails teardown.
  }
}

export function recordStartRegisteredId(startKey: string, realSessionId: string): void {
  try {
    if (startKey === realSessionId) return;
    if (!(globalThis.__piStartRegisteredIds instanceof Map)) globalThis.__piStartRegisteredIds = new Map();
    globalThis.__piStartRegisteredIds.set(startKey, realSessionId);
  } catch {
    // Bookkeeping only.
  }
}

export function forgetStartRegisteredId(startKey: string): void {
  try {
    if (globalThis.__piStartRegisteredIds instanceof Map) globalThis.__piStartRegisteredIds.delete(startKey);
  } catch {
    // Bookkeeping only.
  }
}

export function getSessionOwnerDeliveryHandoffs(): Map<string, Promise<void>> {
  if (!globalThis.__piSessionOwnerDeliveryHandoffs) globalThis.__piSessionOwnerDeliveryHandoffs = new Map();
  return globalThis.__piSessionOwnerDeliveryHandoffs;
}

export function retainSessionOwnerForDeliveryCommits(sessionId: string, wait: Promise<void>): void {
  const handoffs = getSessionOwnerDeliveryHandoffs();
  const previous = handoffs.get(sessionId);
  const barrier = previous ? Promise.all([previous, wait]).then(() => undefined) : wait;
  handoffs.set(sessionId, barrier);
  void barrier.then(() => {
    if (handoffs.get(sessionId) === barrier) handoffs.delete(sessionId);
  }, () => {
    if (handoffs.get(sessionId) === barrier) handoffs.delete(sessionId);
  });
}

export function getProjectStatusLedger(): ProjectStatusLedger {
  if (!globalThis.__piProjectStatusLedger) {
    globalThis.__piProjectStatusLedger = new ProjectStatusLedger();
  }
  return globalThis.__piProjectStatusLedger;
}
