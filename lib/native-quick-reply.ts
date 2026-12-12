/** The quick action is a snapshot of one assistant reply in one session. */
export type NativeQuickReply = Readonly<{
  id: string;
  label: string;
  message: string;
  mode: "send" | "fill";
  sessionId: string;
  assistantEntryId: string;
  revision: number;
}>;

const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
export function parseNativeQuickReply(value: unknown): NativeQuickReply | null {
  if (!value || typeof value !== "object") return null;
  const action = value as Record<string, unknown>;
  if (!nonempty(action.id) || !nonempty(action.label) || !nonempty(action.message)
      || !nonempty(action.sessionId) || !nonempty(action.assistantEntryId)
      || !Number.isSafeInteger(action.revision) || Number(action.revision) < 0
      || (action.mode !== "send" && action.mode !== "fill")) return null;
  return { id: action.id, label: action.label, message: action.message, mode: action.mode,
    sessionId: action.sessionId, assistantEntryId: action.assistantEntryId, revision: Number(action.revision) };
}

export function sameNativeQuickReply(a: NativeQuickReply | null, b: NativeQuickReply | null): boolean {
  return Boolean(a && b && a.id === b.id && a.label === b.label && a.message === b.message && a.mode === b.mode
    && a.sessionId === b.sessionId && a.assistantEntryId === b.assistantEntryId && a.revision === b.revision);
}

/** A later user entry or an assistant without a persisted ID invalidates older actions. */
export function latestQuickReplyEntryId(messages: readonly { role?: unknown }[], entryIds: readonly unknown[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return null;
    if (messages[index]?.role === "assistant") return nonempty(entryIds[index]) ? entryIds[index] as string : null;
  }
  return null;
}

export type NativeQuickReplyContext = Readonly<{
  sessionId: string | null | undefined;
  assistantEntryId: string | null | undefined;
  isStreaming: boolean;
  hasText: boolean;
  hasAttachments: boolean;
  hasAnnotations: boolean;
  suppressed: boolean;
}>;

/** Recheck the live snapshot immediately before acting on a rendered action. */
export function validNativeQuickReply(
  displayed: NativeQuickReply | null,
  current: NativeQuickReply | null,
  context: NativeQuickReplyContext,
): boolean {
  return Boolean(displayed && sameNativeQuickReply(displayed, current)
    && displayed.sessionId === context.sessionId && displayed.assistantEntryId === context.assistantEntryId
    && !context.isStreaming && !context.hasText && !context.hasAttachments && !context.hasAnnotations && !context.suppressed);
}
