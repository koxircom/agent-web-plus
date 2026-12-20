import type { AgentMessage } from "./types";
import type { PendingPromptSubmission } from "./prompt-submissions";
import { piOriginalMatchesMessage, userMessageKey, userMessageObservedIdentity } from "./prompt-recovery";
type ObservationSnapshot = { sessionId: string; observedPromptEntryIds?: Record<string, string>; context: { messages: AgentMessage[]; entryIds: string[] } };
/** Presentation only: callers must not release durable backups using this evidence. */
export function observedPromptRequestIds(rows: PendingPromptSubmission[], snapshot: ObservationSnapshot | null | undefined, currentSessionId: string | null | undefined): string[] {
  if (!snapshot || snapshot.sessionId !== currentSessionId || snapshot.context.messages.length !== snapshot.context.entryIds.length) return [];
  const mapping = { ...(snapshot.observedPromptEntryIds ?? {}) };
  const conflicts = new Set<string>();
  for (const row of rows) {
    if (row.sessionId !== currentSessionId || row.sessionId.startsWith("codex:") || !row.observedEntryId || row.observedEntryConflict) continue;
    if (mapping[row.requestId] && mapping[row.requestId] !== row.observedEntryId) conflicts.add(row.requestId);
    else mapping[row.requestId] = row.observedEntryId;
  }
  const values = Object.values(mapping);
  return rows.flatMap(row => {
    if (row.sessionId !== currentSessionId || row.status === "staged" || row.status === "recalled" || row.observedEntryConflict || conflicts.has(row.requestId)) return [];
    const entryId = mapping[row.requestId];
    if (!entryId || values.filter(id => id === entryId).length !== 1 || snapshot.context.entryIds.filter(id => id === entryId).length !== 1) return [];
    const message = snapshot.context.messages[snapshot.context.entryIds.indexOf(entryId)];
    if (message?.role !== "user") return [];
    if (!row.sessionId.startsWith("codex:")) {
      const allowMissingReplayImages = row.sessionId.startsWith("acp:");
      return piOriginalMatchesMessage(row, message, allowMissingReplayImages ? { allowMissingReplayImages: true } : undefined)
        ? [row.requestId]
        : [];
    }
    const original = {role:"user", content:[{type:"text",text:row.message}, ...(row.images ?? []).map(image => ({type:"image",...image}))]} as AgentMessage;
    return userMessageKey(original) === userMessageKey(message) ? [row.requestId] : [];
  });
}

/** A live Pi event only hides a backup when its entry and original agree. */
export function observedLivePiPromptRequestIds(rows: PendingPromptSubmission[], messages: AgentMessage[], sessionId: string | null | undefined, persistedEntries: Record<string, string> = {}): string[] {
  if (!sessionId || sessionId.startsWith("codex:")) return [];
  const requests = new Map<string, { message: AgentMessage; entryId: string; count: number }>();
  const entryCounts = new Map<string, number>();
  const rowCounts = new Map<string, number>();
  for (const row of rows) if (row.sessionId === sessionId) rowCounts.set(row.requestId, (rowCounts.get(row.requestId) ?? 0) + 1);
  for (const message of messages) {
    const identity = userMessageObservedIdentity(message);
    if (identity?.sessionId !== sessionId || !identity.requestId || !identity.entryId) continue;
    const prior = requests.get(identity.requestId);
    requests.set(identity.requestId, { message, entryId: identity.entryId, count: (prior?.count ?? 0) + 1 });
    entryCounts.set(identity.entryId, (entryCounts.get(identity.entryId) ?? 0) + 1);
  }
  return rows.flatMap(row => {
    if (row.sessionId !== sessionId || row.status === "staged" || row.status === "recalled" || row.observedEntryConflict) return [];
    const match = requests.get(row.requestId);
    if (!match || match.count !== 1 || entryCounts.get(match.entryId) !== 1 || rowCounts.get(row.requestId) !== 1
      || (row.observedEntryId && row.observedEntryId !== match.entryId)
      || (persistedEntries[row.requestId] && persistedEntries[row.requestId] !== match.entryId)) return [];
    const allowMissingReplayImages = sessionId.startsWith("acp:");
    return piOriginalMatchesMessage(row, match.message, allowMissingReplayImages ? { allowMissingReplayImages: true } : undefined)
      ? [row.requestId]
      : [];
  });
}

/** Suppress historical uncertain backups from the queue tray until initial post-reload proof/receipt checks settle. */
export function selectQueueRetainedSubmissions(
  unconfirmed: PendingPromptSubmission[],
  mountTimeMs: number,
  settledKeys: ReadonlySet<string>,
  keyFn: (sessionId: string, requestId: string) => string,
  hiddenKeys?: ReadonlySet<string>,
): PendingPromptSubmission[] {
  return unconfirmed.filter((row) => {
    const key = keyFn(row.sessionId, row.requestId);
    if (hiddenKeys?.has(key)) return false;
    const isHistorical = row.createdAt < mountTimeMs;
    if (!isHistorical) return true;
    if (row.status !== "uncertain" && row.status !== "unconfirmed" && !row.terminalObserved) return true;
    return settledKeys.has(key);
  });
}

/** Hide queue tray backups while session transcript is still loading from empty state on hard refresh. */
export function selectComposerQueueRetainedSubmissions(
  loading: boolean,
  messageCount: number,
  queueRetainedSubmissions: PendingPromptSubmission[],
): PendingPromptSubmission[] {
  return loading && messageCount === 0 ? [] : queueRetainedSubmissions;
}
