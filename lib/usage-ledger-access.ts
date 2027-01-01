import { loadNativeCommonJs, resolveUsageGuardBinDir } from "./usage-delete-guard";
import { canUserAccessSession } from "./web-session-access";
import type { ResolvedWebUser } from "./web-users";
import path from "node:path";

interface UsageLedgerCoreModule {
  fields: string[];
  aggregate: (ledger: Record<string, unknown>) => Record<string, unknown>;
}

const guardBinDir = resolveUsageGuardBinDir();
const ledgerCore = loadNativeCommonJs<UsageLedgerCoreModule>(
  path.join(guardBinDir, "usage-ledger-core.js"),
);

/**
 * Filters a global usage ledger snapshot strictly to sessions accessible by a `member` user,
 * stripping unowned session metadata/titles/buckets/ACP admin totals and recomputing `totals`
 * so `PiUsageLedger.validate(filtered)` passes cleanly.
 */
export async function filterUsageLedgerForMember(
  rawLedger: Record<string, unknown>,
  webUser: ResolvedWebUser,
): Promise<Record<string, unknown>> {
  const rawSessions =
    rawLedger.sessions && typeof rawLedger.sessions === "object" && !Array.isArray(rawLedger.sessions)
      ? (rawLedger.sessions as Record<string, Record<string, unknown>>)
      : {};

  const accessMemo = new Map<string, Promise<boolean>>();
  const canAccess = (sessionId: unknown): Promise<boolean> => {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      return Promise.resolve(false);
    }
    const id = sessionId.trim();
    let pending = accessMemo.get(id);
    if (!pending) {
      const knownCwd =
        typeof rawSessions[id]?.cwd === "string" && rawSessions[id].cwd
          ? (rawSessions[id].cwd as string)
          : undefined;
      pending = canUserAccessSession(id, webUser, knownCwd);
      accessMemo.set(id, pending);
    }
    return pending;
  };

  const filteredSessions: Record<string, Record<string, unknown>> = {};
  for (const [sessionId, meta] of Object.entries(rawSessions)) {
    if (await canAccess(sessionId)) {
      filteredSessions[sessionId] = meta;
    }
  }

  const rawBuckets = Array.isArray(rawLedger.buckets) ? rawLedger.buckets : [];
  const filteredBuckets: unknown[] = [];
  for (const bucket of rawBuckets) {
    if (!bucket || typeof bucket !== "object") continue;
    const sid = (bucket as { sessionId?: unknown }).sessionId;
    if (await canAccess(sid)) {
      filteredBuckets.push(bucket);
    }
  }

  const next: Record<string, unknown> = {
    ...rawLedger,
    buckets: filteredBuckets,
    sessions: filteredSessions,
  };

  // Strip server-wide admin ACP usage & unscoped unaccounted records from member view
  delete next.acpUsage;
  if (next.engineStatus && typeof next.engineStatus === "object" && !Array.isArray(next.engineStatus)) {
    const cleanEngineStatus = { ...(next.engineStatus as Record<string, unknown>) };
    delete cleanEngineStatus.acp;
    next.engineStatus = cleanEngineStatus;
  }
  if (Array.isArray(next.unaccounted)) {
    const cleanUnaccounted: unknown[] = [];
    for (const item of next.unaccounted) {
      const sid = (item as { sessionId?: unknown } | null)?.sessionId;
      if (await canAccess(sid)) cleanUnaccounted.push(item);
    }
    next.unaccounted = cleanUnaccounted;
  }
  if (Array.isArray(next.pending)) {
    const cleanPending: unknown[] = [];
    for (const item of next.pending) {
      const sid = (item as { sessionId?: unknown } | null)?.sessionId;
      if (await canAccess(sid)) cleanPending.push(item);
    }
    next.pending = cleanPending;
  }

  if (next.totals && typeof next.totals === "object") {
    const aggregated = ledgerCore.aggregate(next);
    const recomputedTotals: Record<string, number> = {};
    for (const field of ledgerCore.fields) {
      const val = aggregated[field];
      recomputedTotals[field] = typeof val === "number" && Number.isSafeInteger(val) ? val : 0;
    }
    next.totals = recomputedTotals;
  }

  return next;
}
