import { sessionCompletionView, markSessionCompletionsViewed, type SessionCompletionView } from "./session-completion-view";
/** Capture once on an explicit read action. No later response mutates unread state. */
export function captureReadReceipt(envelope: unknown, engine: "pi" | "codex" | "acp", id: string, now: number): SessionCompletionView | null {
  const view = sessionCompletionView(envelope, engine, id, now);
  return view ? { ...view, turnIds: [...view.turnIds] } : null;
}
export function acknowledgeExplicitRead(envelope: unknown, engine: "pi" | "codex" | "acp", id: string, now: number,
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

export type NativeUnreadLedgerEntry = { unread: boolean; at: number };
export type NativeUnreadLedger = Record<string, NativeUnreadLedgerEntry>;
const MAX_UNREAD_LEDGER_ENTRIES = 500;

export function nativeUnreadLedgerKey(engine: string): string {
  return "awp-native-unread-ledger-v1:" + engine;
}

function parseUnreadArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
  } catch { return []; }
}

function parseNativeUnreadLedgerRaw(raw: string | null | undefined): NativeUnreadLedger {
  const result: NativeUnreadLedger = Object.create(null);
  if (!raw) return result;
  try {
    const parsed: unknown = JSON.parse(raw);
    const entries = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { version?: unknown; entries?: unknown }).entries
      : null;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) return result;
    for (const [id, value] of Object.entries(entries)) {
      if (!id || !value || typeof value !== "object") continue;
      const entry = value as { unread?: unknown; at?: unknown };
      if (typeof entry.unread === "boolean" && typeof entry.at === "number" && Number.isFinite(entry.at)) {
        result[id] = { unread: entry.unread, at: entry.at };
      }
    }
  } catch { /* ignore corrupted ledger */ }
  return result;
}

export function readNativeUnreadLedger(
  local: Pick<Storage, "getItem"> | null | undefined,
  engine: string,
): NativeUnreadLedger {
  if (!local || typeof local.getItem !== "function") return Object.create(null);
  try { return parseNativeUnreadLedgerRaw(local.getItem(nativeUnreadLedgerKey(engine))); }
  catch { return Object.create(null); }
}

function trimLedgerEntries(entries: NativeUnreadLedger): NativeUnreadLedger {
  const list = Object.entries(entries);
  if (list.length <= MAX_UNREAD_LEDGER_ENTRIES) return entries;
  list.sort((a, b) => b[1].at - a[1].at);
  const trimmed: NativeUnreadLedger = Object.create(null);
  for (const [id, value] of list.slice(0, MAX_UNREAD_LEDGER_ENTRIES)) trimmed[id] = value;
  return trimmed;
}

export function recordNativeUnreadDelta(
  local: (Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>) | null | undefined,
  legacyKey: string,
  engine: string,
  ids: readonly string[],
  unread: boolean,
  options?: { onlyIfTracked?: boolean; now?: number },
): boolean {
  const uniqueIds = [...new Set(ids)].filter((id): id is string => typeof id === "string" && id.length > 0);
  if (!uniqueIds.length || !local || typeof local.getItem !== "function" || typeof local.setItem !== "function") return false;
  try {
    const ledgerKey = nativeUnreadLedgerKey(engine);
    const ledger = parseNativeUnreadLedgerRaw(local.getItem(ledgerKey));
    const legacyRaw = local.getItem(legacyKey);
    const legacyIds = parseUnreadArray(legacyRaw);
    const legacySet = new Set(legacyIds);
    const anyInLegacy = uniqueIds.some((id) => legacySet.has(id));
    if (options?.onlyIfTracked && !anyInLegacy && !uniqueIds.some((id) => ledger[id]?.unread === true)) {
      return false;
    }
    const baseNow = typeof options?.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();
    let maxPrevAt = 0;
    for (const value of Object.values(ledger)) {
      if (value.at > maxPrevAt) maxPrevAt = value.at;
    }
    const stamp = Math.max(baseNow, maxPrevAt + 1);
    let ledgerChanged = false;
    for (const id of uniqueIds) {
      const prev = ledger[id];
      if (!prev || prev.unread !== unread) {
        ledger[id] = { unread, at: stamp };
        ledgerChanged = true;
      }
    }
    if (ledgerChanged) {
      local.setItem(ledgerKey, JSON.stringify({ version: 1, entries: trimLedgerEntries(ledger) }));
    }
    let legacyPruned = false;
    if (!unread && anyInLegacy) {
      for (const id of uniqueIds) legacySet.delete(id);
      if (legacySet.size === 0 && typeof local.removeItem === "function") local.removeItem(legacyKey);
      else local.setItem(legacyKey, JSON.stringify([...legacySet]));
      legacyPruned = true;
    }
    return ledgerChanged || legacyPruned;
  } catch { return false; }
}

export function diffNativeUnreadLedger(
  oldRaw: string | null | undefined,
  newRaw: string | null | undefined,
): { newlyRead: string[]; newlyUnread: string[] } {
  const prev = parseNativeUnreadLedgerRaw(oldRaw);
  const next = parseNativeUnreadLedgerRaw(newRaw);
  const newlyRead: string[] = [];
  const newlyUnread: string[] = [];
  for (const [id, nextEntry] of Object.entries(next)) {
    const prevEntry = prev[id];
    if (prevEntry && prevEntry.unread === nextEntry.unread && nextEntry.at <= prevEntry.at) continue;
    if (nextEntry.unread) newlyUnread.push(id);
    else newlyRead.push(id);
  }
  return { newlyRead, newlyUnread };
}

/** Per-tab persistence prevents an old shared-set write erasing a newer result on refresh,
 * while the per-ID ledger prevents already-read sessions from resurrecting across tabs. */
export function restoreNativeUnread(
  local: Pick<Storage, "getItem">,
  tab: Pick<Storage, "getItem" | "setItem">,
  legacyKey: string,
  engine: string,
): Set<string> {
  const key = "awp-native-unread-v1:" + engine;
  const tabRaw = tab.getItem(key);
  const ledger = readNativeUnreadLedger(local, engine);
  const ids = new Set<string>();
  if (tabRaw === null) {
    for (const id of parseUnreadArray(local.getItem(legacyKey))) {
      if (ledger[id]?.unread !== false) ids.add(id);
    }
  } else {
    for (const id of parseUnreadArray(tabRaw)) {
      if (ledger[id]?.unread !== false) ids.add(id);
    }
  }
  for (const [id, entry] of Object.entries(ledger)) {
    if (entry.unread) ids.add(id);
  }
  tab.setItem(key, JSON.stringify([...ids]));
  return ids;
}
export function persistNativeUnread(tab: Pick<Storage, "setItem">, engine: string, ids: ReadonlySet<string>): void {
  tab.setItem("awp-native-unread-v1:" + engine, JSON.stringify([...ids]));
}
