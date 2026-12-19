import { workspaceKeyOf } from "./workspace-memory";
import type { TabStatusSnapshot } from "./tab-favicon";

export interface TabCatalogSession {
  id: string;
  cwd: string;
  projectRoot?: string | null;
  projectKey?: string | null;
  codexWorkspaceKey?: string | null;
}

/** A tab consumes the native sidebar's existing, already epoch-fenced status
 * event. It never guesses task completion or associates messages by content. */
export interface NativeTabStatusEnvelope {
  engine: "pi" | "codex" | "acp";
  payload: unknown;
  unreadSessionIds?: unknown;
  unreadKnown?: boolean;
  catalog: TabCatalogSession[];
  codexSelection?: { cwd: string | null; key: string | null };
  piSelection?: { cwd: string | null; projectRoot?: string | null; key: string | null };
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
  engine: "pi" | "codex" | "acp",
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

  const running = new Set(payload.runningSessionIds as string[]), executionIds = new Set<string>(), uncertainIds = new Set<string>();
  for (const raw of stamp.executions) {
    if (!raw || typeof raw !== "object") return unknown();
    const item = raw as { sessionId?: unknown; state?: unknown };
    if (typeof item.sessionId !== "string" || !item.sessionId || executionIds.has(item.sessionId) ||
        !["running", "idle", "ended", "failed", "stopped", "unknown"].includes(String(item.state))) return unknown();
    executionIds.add(item.sessionId);
    if (item.state === "unknown") uncertainIds.add(item.sessionId);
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
  const registeredCodex = engine === "codex" && (envelope.codexSelection !== undefined ||
    [...rows.values()].some(row => typeof row.codexWorkspaceKey === "string" && !!row.codexWorkspaceKey));
  const selection = envelope.codexSelection;
  if (registeredCodex && (!selection || typeof selection.cwd !== "string" || !selection.key ||
      comparablePath(selection.cwd) !== cwd)) return unknown();
  const keyOf = (row: TabCatalogSession): string | null => registeredCodex
    ? (typeof row.codexWorkspaceKey === "string" && row.codexWorkspaceKey ? row.codexWorkspaceKey : null)
    : workspaceKeyOf(row);

  const piSelection = engine !== "codex" ? envelope.piSelection : undefined;
  const piSelectedKey = piSelection && typeof piSelection.cwd === "string" && comparablePath(piSelection.cwd) === cwd
    ? (typeof piSelection.key === "string" && piSelection.key
        ? piSelection.key
        : typeof piSelection.projectRoot === "string" && piSelection.projectRoot
          ? piSelection.projectRoot
          : null)
    : null;

  // During navigation the selected session and cwd can update in different
  // renders. Never attribute the old project's activity to the new session.
  const selectedBelongsToPiSelection = Boolean(selected && piSelectedKey && workspaceKeyOf(selected) === piSelectedKey);
  if (selectedSessionId && (!selected || (registeredCodex
    ? keyOf(selected) !== selection!.key : (!matches.includes(selected) && !selectedBelongsToPiSelection)))) return unknown();
  const selectedMatch = selected && (matches.includes(selected) || selectedBelongsToPiSelection) ? selected : undefined;
  const keys = new Set(matches.map(row => workspaceKeyOf(row)));
  const target = registeredCodex
    ? selection!.key
    : selectedMatch
      ? workspaceKeyOf(selectedMatch)
      : keys.size === 1
        ? [...keys][0]
        : piSelectedKey;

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
        const row = rows.get(id); return row && target !== null && keyOf(row) === target;
      }).length }
    : { completionReviewKnown: false };
  if (target === null) return (activeIds.size || uncertainIds.size) ? unknown() : { healthy: true, running: 0, attention: 0, ...completion };
  const uncertain = [...uncertainIds].some(id => {
    const row = rows.get(id);
    return !row || !keyOf(row) || keyOf(row) === target;
  }) || [...running, ...waiting].some(id => !keyOf(rows.get(id)!));
  let runningCount = 0, attentionCount = 0;
  for (const id of running) if (keyOf(rows.get(id)!) === target) runningCount++;
  for (const id of waiting) if (keyOf(rows.get(id)!) === target) attentionCount++;
  // An unknown sibling cannot invalidate positive evidence that this project
  // is running, waiting, or has unread results. Without any such evidence,
  // keep the project unknown instead of claiming that it is idle.
  if (uncertain && !runningCount && !attentionCount && !(completion.completed ?? 0)) return unknown();
  return { healthy: true, running: runningCount, attention: attentionCount, ...completion };
}
