import type { AgentMessage } from "./types";
import type { PendingPromptSubmission } from "./prompt-submissions";
import { userMessageKey } from "./prompt-recovery";
type ObservationSnapshot = { sessionId: string; observedPromptEntryIds?: Record<string, string>; context: { messages: AgentMessage[]; entryIds: string[] } };
/** Presentation only: callers must not release durable backups using this evidence. */
export function observedPromptRequestIds(rows: PendingPromptSubmission[], snapshot: ObservationSnapshot | null | undefined, currentSessionId: string | null | undefined): string[] {
  if (!snapshot || snapshot.sessionId !== currentSessionId || snapshot.context.messages.length !== snapshot.context.entryIds.length) return [];
  const mapping = snapshot.observedPromptEntryIds ?? {};
  const values = Object.values(mapping);
  return rows.flatMap(row => {
    if (row.sessionId !== currentSessionId || row.status === "staged" || row.status === "recalled") return [];
    const entryId = mapping[row.requestId];
    if (!entryId || values.filter(id => id === entryId).length !== 1 || snapshot.context.entryIds.filter(id => id === entryId).length !== 1) return [];
    const message = snapshot.context.messages[snapshot.context.entryIds.indexOf(entryId)];
    if (message?.role !== "user") return [];
    const original = {role:"user", content:[{type:"text",text:row.message}, ...(row.images ?? []).map(image => ({type:"image",...image}))]} as AgentMessage;
    return userMessageKey(original) === userMessageKey(message) ? [row.requestId] : [];
  });
}
