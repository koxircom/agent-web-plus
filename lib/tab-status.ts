import { workspaceKeyOf } from "./workspace-memory";
import type { TabStatusSnapshot } from "./tab-favicon";

export interface TabCatalogSession {
  id: string;
  cwd: string;
  projectRoot?: string | null;
  projectKey?: string | null;
}

/** A tab consumes the native sidebar's existing, already epoch-fenced status
 * event. It never guesses task completion or associates messages by content. */
export interface NativeTabStatusEnvelope {
  engine: "pi" | "codex";
  payload: unknown;
  unreadSessionIds?: unknown;
  unreadKnown?: boolean;
  catalog: TabCatalogSession[];
}

function comparablePath(value: string): string {
  let result = value.replace(/\\/g, "/").replace(/\/+$/, "");
  // Windows drive and UNC roots are case-insensitive; Unix paths are not.
  if (/^[a-z]:\//i.test(result) || result.startsWith("//")) result = result.toLowerCase();
  return result;
}

function unknown(): TabStatusSnapshot { return { healthy: false }; }

/** Resolve only exact server session IDs to an unambiguous workspace identity.
 * Missing/contradictory data is unknown, not an empty or completed project. */
export function deriveNativeTabStatus(
  envelope: NativeTabStatusEnvelope | null | undefined,
  engine: "pi" | "codex",
  activeCwd: string | null,
  selectedSessionId: string | null,
): TabStatusSnapshot {
  if (!envelope || envelope.engine !== engine || !activeCwd || !Array.isArray(envelope.catalog)) return unknown();
  const payload = envelope.payload as {
    runningSessionIds?: unknown;
    statusSnapshot?: { version?: unknown; epoch?: unknown; revision?: unknown; executions?: unknown };
    interactionState?: { version?: unknown; sessions?: unknown };
    completionReview?: unknown;
  } | null;
  if (!payload || !Array.isArray(payload.runningSessionIds) ||
      payload.runningSessionIds.some(id => typeof id !== "string" || !id) ||
      new Set(payload.runningSessionIds).size !== payload.runningSessionIds.length) return unknown();
  const stamp = payload.statusSnapshot, interactions = payload.interactionState;
  if (stamp?.version !== 1 || typeof stamp.epoch !== "string" || !stamp.epoch ||
      !Number.isSafeInteger(stamp.revision) || (stamp.revision as number) < 0 || !Array.isArray(stamp.executions) ||
      interactions?.version !== 1 || !Array.isArray(interactions.sessions)) return unknown();

  const running = new Set(payload.runningSessionIds as string[]), executionIds = new Set<string>();
  for (const raw of stamp.executions) {
    if (!raw || typeof raw !== "object") return unknown();
    const item = raw as { sessionId?: unknown; state?: unknown };
    if (typeof item.sessionId !== "string" || !item.sessionId || executionIds.has(item.sessionId) ||
        !["running", "idle", "ended", "failed", "stopped"].includes(String(item.state))) return unknown();
    executionIds.add(item.sessionId);
    if ((item.state === "running") !== running.has(item.sessionId)) return unknown();
  }
  if ([...running].some(id => !executionIds.has(id))) return unknown();

  const rows = new Map<string, TabCatalogSession>();
  for (const row of envelope.catalog) {
    if (!row || typeof row.id !== "string" || !row.id || typeof row.cwd !== "string" || rows.has(row.id)) return unknown();
    rows.set(row.id, row);
  }
  const cwd = comparablePath(activeCwd);
  const matches = [...rows.values()].filter(row =>
    comparablePath(row.projectRoot || row.cwd) === cwd || comparablePath(row.cwd) === cwd);
  const selected = selectedSessionId ? rows.get(selectedSessionId) : undefined;
  const selectedMatch = selected && matches.includes(selected) ? selected : undefined;
  const keys = new Set(matches.map(row => workspaceKeyOf(row)));
  const target = selectedMatch ? workspaceKeyOf(selectedMatch) : keys.size === 1 ? [...keys][0] : null;

  const pendingIds = new Set<string>();
  for (const raw of interactions.sessions) {
    if (!raw || typeof raw !== "object") return unknown();
    const item = raw as { sessionId?: unknown; pendingRequests?: unknown };
    if (typeof item.sessionId !== "string" || !item.sessionId || pendingIds.has(item.sessionId) || !Array.isArray(item.pendingRequests)) return unknown();
    const requestIds = new Set<string>();
    for (const request of item.pendingRequests) {
      if (!request || typeof request !== "object") return unknown();
      const r = request as { id?: unknown; method?: unknown };
      if (typeof r.id !== "string" || !r.id || requestIds.has(r.id) ||
          !["select", "confirm", "input", "editor", "custom"].includes(String(r.method))) return unknown();
      requestIds.add(r.id);
    }
    // Track even empty entries to reject duplicate session records.
    pendingIds.add(item.sessionId);
  }
  const waiting = interactions.sessions.filter(raw => (raw as { pendingRequests: unknown[] }).pendingRequests.length > 0)
    .map(raw => (raw as { sessionId: string }).sessionId);
  const activeIds = new Set([...running, ...waiting]);
  if ([...activeIds].some(id => !rows.has(id))) return unknown();
  // The native list and favicon share one hydrated unread authority. Legacy
  // completion-review receipts must never resurrect an already-read indicator.
  const ids = envelope.unreadSessionIds;
  const validUnread = envelope.unreadKnown === true && Array.isArray(ids)
    && ids.every(id => typeof id === "string" && id.length > 0) && new Set(ids).size === ids.length;
  const completion = validUnread
    ? { completionReviewKnown: true, completed: (ids as string[]).filter(id => {
        const row = rows.get(id); return row && target !== null && workspaceKeyOf(row) === target;
      }).length }
    : { completionReviewKnown: false };
  if (target === null) return activeIds.size ? unknown() : { healthy: true, running: 0, attention: 0, ...completion };
  let runningCount = 0, attentionCount = 0;
  for (const id of running) if (workspaceKeyOf(rows.get(id)!) === target) runningCount++;
  for (const id of waiting) if (workspaceKeyOf(rows.get(id)!) === target) attentionCount++;
  return { healthy: true, running: runningCount, attention: attentionCount, ...completion };
}
