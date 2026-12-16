import type { AgentMessage } from "@/lib/types";

function extractMessageText(message: Partial<AgentMessage>): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      block && typeof block === "object"
        && (block as { type?: string }).type === "text"
        && typeof (block as { text?: unknown }).text === "string"
        ? (block as { text: string }).text
        : "")
    .filter(Boolean)
    .join("\n");
}

function imageSignature(block: unknown): string {
  if (!block || typeof block !== "object" || (block as { type?: unknown }).type !== "image") return "";
  const source = (block as { source?: unknown }).source;
  if (source && typeof source === "object") {
    const src = source as { type?: unknown; media_type?: unknown; data?: unknown; url?: unknown };
    return [
      src.type === "url" ? "url" : "base64",
      typeof src.media_type === "string" ? src.media_type : "",
      typeof src.data === "string" ? src.data : "",
      typeof src.url === "string" ? src.url : "",
    ].join(":");
  }
  const flat = block as { data?: unknown; mimeType?: unknown };
  return [
    "base64",
    typeof flat.mimeType === "string" ? flat.mimeType : "",
    typeof flat.data === "string" ? flat.data : "",
    "",
  ].join(":");
}

export function userMessageKey(message: Partial<AgentMessage>): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return JSON.stringify({ text: content, images: [] });
  if (!Array.isArray(content)) return JSON.stringify({ text: "", images: [] });
  return JSON.stringify({
    text: extractMessageText(message),
    images: content.map(imageSignature).filter(Boolean),
  });
}

/** Pi prompt text is one exact text block (or a string); images retain their order. */
export function piOriginalMatchesMessage(
  original: { message: string; images?: Array<{data: string; mimeType: string}>; composerRecoveryMemoryOnly?: boolean; composerRecovery?: {files: unknown[]} },
  message: AgentMessage,
  options?: { allowMissingReplayImages?: boolean },
): boolean {
  if (message.role !== "user" || original.composerRecoveryMemoryOnly || original.composerRecovery?.files.length) return false;
  if (typeof message.content === "string") {
    if (original.message === message.content && !(original.images?.length)) return true;
    return Boolean(
      options?.allowMissingReplayImages
      && original.message.trim().length > 0
      && message.content.trim() === original.message.trim(),
    );
  }
  if (!Array.isArray(message.content) || message.content.some(block => !block || (block.type !== "text" && block.type !== "image"))) return false;
  const texts = message.content.filter(block => block.type === "text");
  if (texts.length > 1 || (texts[0]?.text ?? "") !== original.message) return false;
  if (userMessageKey(message) === userMessageKey({role:"user", content:[{type:"text",text:original.message}, ...(original.images ?? []).map(image => ({type:"image",...image}))]} as AgentMessage)) {
    return true;
  }
  if (options?.allowMissingReplayImages && original.message.trim().length > 0) {
    const hasReplayImages = message.content.some((block) => block.type === "image");
    if (!hasReplayImages && extractMessageText(message).trim() === original.message.trim()) return true;
  }
  return false;
}

interface UserMessageIdentity { requestId?: string; entryId?: string; sessionId?: string; awaitingHistory?: boolean; renderKey?: string }
export interface LiveAssistantRunIdentity { sessionId: string; leafId: string | null; runId: number }
interface LiveAssistantEntryIdentity extends LiveAssistantRunIdentity { entryId: string }
// Identity follows the message object through React updates without entering
// the certified wire payload or retaining a second transcript/cache.
const identities = new WeakMap<AgentMessage, UserMessageIdentity>();
const liveAssistantIdentities = new WeakMap<AgentMessage, LiveAssistantEntryIdentity>();
export function bindUserMessageIdentity(message: AgentMessage, identity: UserMessageIdentity): void {
  if (message.role !== "user") return;
  const current = identities.get(message) ?? {};
  identities.set(message, { ...current,
    ...(identity.requestId ? { requestId: identity.requestId } : {}),
    ...(identity.entryId ? { entryId: identity.entryId } : {}),
    ...(identity.sessionId ? { sessionId: identity.sessionId } : {}),
    ...(identity.awaitingHistory !== undefined ? { awaitingHistory: identity.awaitingHistory } : {}),
    ...(identity.renderKey ? { renderKey: identity.renderKey } : {}),
  });
}
export function bindUserHistoryIdentities(messages: AgentMessage[], entryIds: string[], promptEntryIds: Record<string, string> = {}): void {
  const requests = new Map(Object.entries(promptEntryIds).map(([requestId, entryId]) => [entryId, requestId]));
  messages.forEach((message, index) => bindUserMessageIdentity(message, {
    entryId: entryIds[index], requestId: requests.get(entryIds[index]),
  }));
}
export function bindLiveAssistantMessage(message: AgentMessage, identity: LiveAssistantEntryIdentity): void {
  if (message.role !== "assistant" || !identity.sessionId || !identity.entryId || !Number.isSafeInteger(identity.runId)) return;
  liveAssistantIdentities.set(message, identity);
}

export interface HistoryWindowContext {
  hasMore?: boolean;
  tree?: readonly unknown[];
  promptEntryIds?: Record<string, string>;
}

function collectTreeEntryIds(tree?: readonly unknown[]): Set<string> | null {
  if (!Array.isArray(tree) || tree.length === 0) return null;
  const ids = new Set<string>();
  const stack: unknown[] = [...tree];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    const rec = node as { entry?: { id?: unknown }; compressedEntryIds?: unknown; children?: unknown };
    if (typeof rec.entry?.id === "string" && rec.entry.id) ids.add(rec.entry.id);
    if (Array.isArray(rec.compressedEntryIds)) {
      for (const cid of rec.compressedEntryIds) {
        if (typeof cid === "string" && cid) ids.add(cid);
      }
    }
    if (Array.isArray(rec.children)) {
      for (const child of rec.children) stack.push(child);
    }
  }
  return ids.size > 0 ? ids : null;
}

/** Keep only exact assistant entries seen in the active session, leaf, and run until history confirms their IDs. */
export function preserveLiveAssistantMessages(
  history: AgentMessage[], current: AgentMessage[], entryIds: string[], run: LiveAssistantRunIdentity | null,
  windowContext?: HistoryWindowContext,
): AgentMessage[] {
  if (!run) return history;
  const confirmed = new Map(entryIds.map((entryId, index) => [entryId, index]));
  let treeEntryIds: Set<string> | null | undefined;
  const getTreeIds = () => {
    if (treeEntryIds === undefined) treeEntryIds = windowContext?.hasMore ? collectTreeEntryIds(windowContext.tree) : null;
    return treeEntryIds;
  };
  const retained: AgentMessage[] = [];
  const retainedIds = new Set<string>();
  for (const message of current) {
    if (message.role !== "assistant") continue;
    const identity = liveAssistantIdentities.get(message);
    if (!identity || identity.sessionId !== run.sessionId || identity.leafId !== run.leafId
      || identity.runId !== run.runId || retainedIds.has(identity.entryId)) continue;
    const confirmedIndex = confirmed.get(identity.entryId);
    if (confirmedIndex !== undefined) {
      const saved = history[confirmedIndex];
      if (saved?.role === "assistant") bindLiveAssistantMessage(saved, identity);
      continue;
    }
    // Entry already committed in earlier history above the tail window must not be re-appended after newer replies.
    if (windowContext?.hasMore && getTreeIds()?.has(identity.entryId)) continue;
    retained.push(message);
    retainedIds.add(identity.entryId);
  }
  return retained.length ? [...history, ...retained] : history;
}

function sameIdentity(a: AgentMessage, b: AgentMessage): boolean {
  const x = identities.get(a), y = identities.get(b);
  return Boolean(x && y && ((x.entryId && x.entryId === y.entryId) || (x.requestId && x.requestId === y.requestId)));
}
function uniqueUserEntries(messages: AgentMessage[]): AgentMessage[] {
  const entries = new Set<string>(), requests = new Set<string>();
  return messages.filter((message) => {
    const identity = identities.get(message);
    if (!identity) return true;
    const duplicate = Boolean((identity.entryId && entries.has(identity.entryId)) || (identity.requestId && requests.has(identity.requestId)));
    if (identity.entryId) entries.add(identity.entryId);
    if (identity.requestId) requests.add(identity.requestId);
    return !duplicate;
  });
}
export function reconcileUserReceipt(messages: AgentMessage[], requestId: string, entryId: string): AgentMessage[] {
  // A contradictory mapping cannot establish which displayed entry is owned
  // by this receipt. Preserve both rather than replacing existing identities.
  for (const message of messages) {
    const identity = identities.get(message);
    if ((identity?.requestId === requestId && identity.entryId && identity.entryId !== entryId)
      || (identity?.entryId === entryId && identity.requestId && identity.requestId !== requestId)) return messages;
  }
  for (const message of messages) {
    const identity = identities.get(message);
    if (identity?.requestId === requestId || identity?.entryId === entryId) {
      bindUserMessageIdentity(message, { requestId, entryId });
    }
  }
  const result = uniqueUserEntries(messages);
  return result.length === messages.length ? messages : result;
}
export function reconcileDeliveredUserEntry(messages: AgentMessage[], delivered: AgentMessage, pending: OptimisticUserMessage | null): AgentMessage[] {
  const identity = identities.get(delivered);
  const ownsEcho = pending && (identity?.requestId
    ? identity.requestId === pending.requestId
    : !pending.requestId && userMessageKey(delivered) === userMessageKey(pending.message));
  const echo = ownsEcho ? messages.indexOf(pending.message) : -1;
  const existing = messages.findIndex((message, index) => index !== echo && sameIdentity(message, delivered));
  if (existing !== -1) {
    // A native row can precede its exact request identity. Enrich that same
    // row while retiring only its own optimistic preview.
    if (identity) bindUserMessageIdentity(messages[existing], { requestId: identity.requestId, entryId: identity.entryId });
    return echo === -1 ? messages : messages.filter((_, index) => index !== echo);
  }
  if (echo !== -1) bindUserMessageIdentity(delivered, { renderKey: userMessageRenderKey(pending!.message) });
  if (echo !== -1) return messages.map((message, index) => index === echo ? delivered : message);
  return [...messages, delivered];
}

/** One local submission, owned by the session hook until confirmation/rejection.
 * History reads stay authoritative; this echo is only part of the display view.
 */
export interface OptimisticUserMessage {
  sessionId: string | null;
  message: AgentMessage;
  precedingEntryIds: readonly string[];
  requestId?: string;
  clientAttemptId?: string;
}

export function preservePendingUserMessage(
  history: AgentMessage[], entryIds: string[], sessionId: string,
  pending: OptimisticUserMessage | null,
  windowContext?: HistoryWindowContext,
): AgentMessage[] {
  if (!pending || pending.sessionId !== sessionId) return history;
  const previousIds = new Set(pending.precedingEntryIds);
  const key = userMessageKey(pending.message);
  const confirmedIndex = history.findIndex((message, i) => message.role === "user" && (pending.requestId
    ? (identities.get(message)?.requestId === pending.requestId || sameIdentity(message, pending.message))
    : entryIds[i] && !previousIds.has(entryIds[i]) && userMessageKey(message) === key));
  if (confirmedIndex !== -1) {
    // History may arrive before the delivery receipt. Transfer its native
    // identity to the submission owner before dropping the preview, so a
    // subsequent cached window without request mappings cannot resurrect it.
    const confirmed = identities.get(history[confirmedIndex]);
    bindUserMessageIdentity(pending.message, {
      entryId: confirmed?.entryId ?? entryIds[confirmedIndex],
      requestId: confirmed?.requestId,
    });
    return history;
  }
  if (windowContext?.hasMore) {
    const pendingIdentity = identities.get(pending.message);
    const mappedEntryId = pending.requestId ? windowContext.promptEntryIds?.[pending.requestId] : undefined;
    const resolvedEntryId = mappedEntryId ?? pendingIdentity?.entryId;
    if (resolvedEntryId) {
      const treeIds = collectTreeEntryIds(windowContext.tree);
      const committedAboveWindow = treeIds ? treeIds.has(resolvedEntryId) : Boolean(mappedEntryId);
      if (committedAboveWindow) {
        bindUserMessageIdentity(pending.message, {
          entryId: resolvedEntryId,
          requestId: pending.requestId ?? pendingIdentity?.requestId,
        });
        return history;
      }
    }
  }
  return [...history, pending.message];
}

let nextRenderKey = 0;
export function userMessageRenderKey(message: AgentMessage): string | undefined {
  if (message.role !== "user") return undefined;
  const identity = identities.get(message) ?? {};
  if (!identity.renderKey) {
    identity.renderKey = `user-${identity.requestId || identity.entryId || ++nextRenderKey}`;
    identities.set(message, identity);
  }
  return identity.renderKey;
}
export function userMessageRequestId(message: AgentMessage): string | undefined {
  return identities.get(message)?.requestId;
}
export function userMessageObservedIdentity(message: AgentMessage): Readonly<UserMessageIdentity> | undefined {
  return message.role === "user" ? identities.get(message) : undefined;
}
/** Retain only live user handovers absent from the authoritative window.
 * Identity metadata stays on existing messages, outside certified history/cache.
 * A linear identity index avoids scanning the transcript for every live entry.
 */
export function preserveLiveUserMessages(
  history: AgentMessage[], current: AgentMessage[], sessionId: string,
  windowContext?: HistoryWindowContext,
): AgentMessage[] {
  const byEntry = new Map<string, AgentMessage>(), byRequest = new Map<string, AgentMessage>();
  for (const message of history) {
    const identity = identities.get(message);
    if (identity?.entryId) byEntry.set(identity.entryId, message);
    if (identity?.requestId) byRequest.set(identity.requestId, message);
  }
  let treeEntryIds: Set<string> | null | undefined;
  const getTreeIds = () => {
    if (treeEntryIds === undefined) treeEntryIds = windowContext?.hasMore ? collectTreeEntryIds(windowContext.tree) : null;
    return treeEntryIds;
  };
  const retained: AgentMessage[] = [];
  for (const message of current) {
    const identity = identities.get(message);
    if (!identity) continue;
    const saved = (identity.entryId && byEntry.get(identity.entryId)) || (identity.requestId && byRequest.get(identity.requestId));
    if (saved) {
      bindUserMessageIdentity(saved, { requestId: identity.requestId, renderKey: userMessageRenderKey(message) });
      identity.awaitingHistory = false;
    } else if (identity.awaitingHistory && identity.sessionId === sessionId) {
      // On long turns (>tail entries), the turn's opening user prompt ages out above the
      // authoritative tail window. Never teleport an already-committed older user prompt
      // to the bottom of the transcript after the completed assistant answer.
      const mappedEntryId = identity.requestId ? windowContext?.promptEntryIds?.[identity.requestId] : undefined;
      const resolvedEntryId = identity.entryId ?? mappedEntryId;
      const treeIds = getTreeIds();
      const committedAboveWindow = Boolean(
        windowContext?.hasMore
        && resolvedEntryId
        && (treeIds ? treeIds.has(resolvedEntryId) : Boolean(mappedEntryId)),
      );
      if (committedAboveWindow) {
        identity.awaitingHistory = false;
      } else {
        retained.push(message);
      }
    }
  }
  return retained.length ? [...history, ...retained] : history;
}
