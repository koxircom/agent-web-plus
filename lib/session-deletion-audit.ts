import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type SessionDeletionOrigin = "api-single" | "api-batch" | "native";
type Plan = { operationId: string; origin: SessionDeletionOrigin; requestedIds: string[]; resolvedIds: string[] };

export interface SessionDeletionTombstone {
  sessionId: string;
  deletedAt: string;
  operationId?: string;
  origin?: SessionDeletionOrigin;
}

const tombstoneCache = new Map<string, { fingerprint: string; byId: Map<string, SessionDeletionTombstone> }>();

function auditFilePath(agentDir = getAgentDir()): string {
  return join(agentDir, "state", "session-deletions-v1.jsonl");
}

function readDeletionIndex(file: string): Map<string, SessionDeletionTombstone> {
  if (!existsSync(file)) {
    tombstoneCache.delete(file);
    return new Map();
  }
  let fingerprint = "";
  try {
    const stats = statSync(file);
    if (!stats.isFile()) return new Map();
    fingerprint = `${stats.ino}:${stats.size}:${stats.mtimeMs}`;
  } catch {
    return new Map();
  }
  const cached = tombstoneCache.get(file);
  if (cached && cached.fingerprint === fingerprint) return cached.byId;

  const byId = new Map<string, SessionDeletionTombstone>();
  try {
    const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let record: {
        phase?: unknown;
        deletedIds?: unknown;
        at?: unknown;
        operationId?: unknown;
        origin?: unknown;
      };
      try {
        record = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (record.phase !== "completed" && record.phase !== "failed-or-partial") continue;
      if (!Array.isArray(record.deletedIds)) continue;
      const deletedAt = typeof record.at === "string" && record.at ? record.at : new Date(0).toISOString();
      const operationId = typeof record.operationId === "string" ? record.operationId : undefined;
      const origin = record.origin === "api-single" || record.origin === "api-batch" || record.origin === "native"
        ? record.origin
        : undefined;
      for (const sid of record.deletedIds) {
        if (typeof sid !== "string" || !sid) continue;
        byId.set(sid, { sessionId: sid, deletedAt, ...(operationId ? { operationId } : {}), ...(origin ? { origin } : {}) });
      }
    }
  } catch {
    return new Map();
  }
  tombstoneCache.set(file, { fingerprint, byId });
  if (tombstoneCache.size > 16) tombstoneCache.delete(tombstoneCache.keys().next().value!);
  return byId;
}

/** Lookup whether `sessionId` has a confirmed deletion tombstone in `session-deletions-v1.jsonl`. */
export function findSessionDeletionTombstone(
  sessionId: string,
  agentDir = getAgentDir(),
): SessionDeletionTombstone | null {
  if (typeof sessionId !== "string" || !sessionId) return null;
  try {
    return readDeletionIndex(auditFilePath(agentDir)).get(sessionId) ?? null;
  } catch {
    return null;
  }
}

/** Small metadata journal. It contains no transcript, credentials or client IP.
 * The durable plan precedes mutation; a failed outcome write never undoes or
 * misreports an already successful deletion. External unlink is not attributed. */
export function createSessionDeletionAudit(agentDir = getAgentDir()) {
  const dir = join(agentDir, "state"), file = auditFilePath(agentDir);
  const write = (record: object) => {
    const firstCreated = mkdirSync(dir, { recursive: true, mode: 0o700 });
    const existed = existsSync(file);
    const fd = openSync(file, "a", 0o600);
    try { writeFileSync(fd, JSON.stringify({ schema: 1, at: new Date().toISOString(), ...record }) + "\n"); fsyncSync(fd); }
    finally { closeSync(fd); }
    tombstoneCache.delete(file);
    if (!existed && process.platform !== "win32") {
      const parent = openSync(dir, "r"); try { fsyncSync(parent); } finally { closeSync(parent); }
    }
    if (firstCreated && process.platform !== "win32") {
      for (let current = dir; ; current = dirname(current)) {
        const parent = openSync(dirname(current), "r"); try { fsyncSync(parent); } finally { closeSync(parent); }
        if (current === firstCreated) break;
      }
    }
  };
  return {
    begin(requestedIds: string[], resolvedIds: string[], origin: SessionDeletionOrigin): Plan {
      const plan = { operationId: randomUUID(), origin, requestedIds: [...requestedIds], resolvedIds: [...resolvedIds] };
      write({ ...plan, phase: "planned" });
      return plan;
    },
    finish(plan: Plan, outcome: { deletedIds: string[]; missingIds: string[]; failedIds: string[] }) {
      write({ ...plan, ...outcome, phase: outcome.failedIds.length ? "failed-or-partial" : "completed" });
    },
  };
}

/** Best-effort tombstone append for external-engine (Codex) deletions confirmed by upstream. */
export function recordConfirmedExternalSessionDeletions(
  deletedIds: string[],
  origin: SessionDeletionOrigin,
  agentDir = getAgentDir(),
): void {
  const ids = [...new Set(deletedIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (ids.length === 0) return;
  try {
    const audit = createSessionDeletionAudit(agentDir);
    const plan = audit.begin(ids, ids, origin);
    audit.finish(plan, { deletedIds: ids, missingIds: [], failedIds: [] });
  } catch {
    // External deletion already succeeded; never fail the caller on best-effort audit write.
  }
}
