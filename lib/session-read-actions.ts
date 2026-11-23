import { sessionCompletionView, markSessionCompletionsViewed, type SessionCompletionView } from "./session-completion-view";
/** Capture once on an explicit read action. No later response mutates unread state. */
export function captureReadReceipt(envelope: unknown, engine: "pi" | "codex", id: string, now: number): SessionCompletionView | null {
  const view = sessionCompletionView(envelope, engine, id, now);
  return view ? { ...view, turnIds: [...view.turnIds] } : null;
}
export function acknowledgeExplicitRead(envelope: unknown, engine: "pi" | "codex", id: string, now: number,
  send: (id: string, view: SessionCompletionView) => Promise<void> = markSessionCompletionsViewed): Promise<boolean> {
  const view = captureReadReceipt(envelope, engine, id, now);
  if (!view) return Promise.resolve(false);
  // Failure retains the server receipt. Only a NEW explicit read may retry;
  // never clear all turns, infer historical reads, or delete later unread state.
  return send(id, view).then(() => true, () => false);
}
export function updateUnreadIds(previous: ReadonlySet<string>, ids: readonly string[], unread: boolean): Set<string> {
  const next = new Set(previous);
  for (const id of ids) { if (unread) next.add(id); else next.delete(id); }
  return next;
}

// Evidence stays in this tab; no storage, cross-tab clearing, or message text.
const viewedPiTerminalEntries = new Set<string>();
const viewKey = (sessionId: string, entryId: string) => JSON.stringify([sessionId, entryId]);
export function recordViewedPiTerminalEntry(sessionId: string, entryId: string): void {
  if (!sessionId || !entryId) return;
  const key = viewKey(sessionId, entryId);
  viewedPiTerminalEntries.delete(key);
  viewedPiTerminalEntries.add(key);
  if (viewedPiTerminalEntries.size > 256) {
    const oldest = viewedPiTerminalEntries.values().next().value;
    if (oldest !== undefined) viewedPiTerminalEntries.delete(oldest);
  }
}
export function hasViewedPiTerminalEntry(sessionId: string, entryId: unknown): boolean {
  return typeof entryId === "string" && viewedPiTerminalEntries.has(viewKey(sessionId, entryId));
}

// Browser-local completion watermarks fence delayed rendered-content callbacks.
const completionGenerations = new Map<string, number>();
export function unreadGeneration(id: string): number { return completionGenerations.get(id) ?? 0; }
export function recordUnreadCompletions(ids: readonly string[]): void {
  for (const id of new Set(ids)) completionGenerations.set(id, unreadGeneration(id) + 1);
}
export function isCurrentUnreadGeneration(id: string, generation: unknown): boolean {
  return Number.isSafeInteger(generation) && generation === unreadGeneration(id);
}

/** Stable content identity, not object identity. Private content stays in memory. */
export function renderedReadContentKey(sessionId: string, entryIds: readonly string[], messages: readonly unknown[]): string {
  return JSON.stringify([sessionId, entryIds.at(-1) ?? null, messages.length, messages.at(-1) ?? null]);
}

/** Per-tab persistence prevents an old shared-set write erasing a newer result on refresh. */
export function restoreNativeUnread(local: Pick<Storage, "getItem">, tab: Pick<Storage, "getItem" | "setItem">, legacyKey: string, engine: string): Set<string> {
  const key = "awp-native-unread-v1:" + engine;
  const raw = tab.getItem(key) ?? local.getItem(legacyKey);
  let ids: string[] = [];
  try { const parsed: unknown = JSON.parse(raw ?? "[]"); if (Array.isArray(parsed)) ids = parsed.filter((id): id is string => typeof id === "string"); } catch {}
  tab.setItem(key, JSON.stringify(ids));
  return new Set(ids);
}
export function persistNativeUnread(tab: Pick<Storage, "setItem">, engine: string, ids: ReadonlySet<string>): void {
  tab.setItem("awp-native-unread-v1:" + engine, JSON.stringify([...ids]));
}
