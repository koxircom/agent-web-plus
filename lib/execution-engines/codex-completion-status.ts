export type CodexCompletionRows = {
  version: 1;
  available: boolean;
  sessions: { sessionId: string; pendingTurnIds: string[] }[];
  unknownThreads?: string[];
};
const unavailable = (): CodexCompletionRows => ({ version: 1, available: false, sessions: [] });

/** Reconcile every catalog batch. Partial or malformed results are unknown,
 * never a trustworthy empty result. The injected reader owns source identity. */
export async function readCodexCompletionRows(
  source: string,
  threadIds: string[],
  read: (source: string, threadIds: string[]) => Promise<unknown>,
): Promise<CodexCompletionRows> {
  if (!source || !Array.isArray(threadIds) || threadIds.some(id => typeof id !== "string" || !id) || new Set(threadIds).size !== threadIds.length) return unavailable();
  const chunks: string[][] = [];
  for (let i = 0; i < threadIds.length; i += 100) chunks.push(threadIds.slice(i, i + 100));
  if (!chunks.length) chunks.push([]); // Establish the source activation boundary.
  const sessions: CodexCompletionRows["sessions"] = [];
  const allSessions = new Set<string>();
  const unknownThreads = new Set<string>();
  let complete = true;
  // Bounded concurrency avoids blocking status transport on a large catalog.
  for (let i = 0; i < chunks.length; i += 4) {
    const batch = chunks.slice(i, i + 4);
    const results = await Promise.all(batch.map(async ids => {
      try { return await read(source, ids); } catch { return null; }
    }));
    for (let j = 0; j < results.length; j++) {
      const raw = results[j] as { version?: unknown; available?: unknown; sessions?: unknown; unknownThreads?: unknown } | null;
      if (!raw || raw.version !== 1 || raw.available !== true || !Array.isArray(raw.sessions)) { complete = false; continue; }
      const allowed = new Set(batch[j]);
      if (raw.unknownThreads !== undefined) {
        if (!Array.isArray(raw.unknownThreads)) { complete = false; continue; }
        for (const id of raw.unknownThreads) {
          if (typeof id !== "string" || !allowed.has(id) || unknownThreads.has(id)) { complete = false; continue; }
          unknownThreads.add(id);
        }
      }
      for (const value of raw.sessions) {
        if (!value || typeof value !== "object") { complete = false; continue; }
        const row = value as { sessionId?: unknown; pendingTurnIds?: unknown };
        if (typeof row.sessionId !== "string" || !allowed.has(row.sessionId) || allSessions.has(row.sessionId) ||
            !Array.isArray(row.pendingTurnIds) || row.pendingTurnIds.length === 0 ||
            row.pendingTurnIds.some(id => typeof id !== "string" || !id) || new Set(row.pendingTurnIds).size !== row.pendingTurnIds.length) {
          complete = false; continue;
        }
        allSessions.add(row.sessionId);
        sessions.push({ sessionId: row.sessionId, pendingTurnIds: row.pendingTurnIds as string[] });
      }
    }
  }
  return complete ? { version: 1, available: true, sessions, ...(unknownThreads.size ? { unknownThreads: [...unknownThreads] } : {}) } : unavailable();
}
