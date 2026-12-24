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

export const OPTIMISTIC_READ_GUARD_TTL_MS = 8_000;
export const OPTIMISTIC_READ_POST_SETTLE_GRACE_MS = 1_500;

export interface OptimisticReadGuardEntry {
  readAt: number;
  settledAt?: number;
}

export type OptimisticReadGuardMap = Map<string, OptimisticReadGuardEntry>;

export function recordOptimisticRead(
  guard: OptimisticReadGuardMap,
  ids: readonly string[],
  now = Date.now(),
): void {
  for (const id of ids) {
    if (typeof id === "string" && id.length > 0) {
      const prev = guard.get(id);
      guard.set(id, { readAt: Math.max(prev?.readAt ?? 0, now) });
    }
  }
}

export function settleOptimisticRead(
  guard: OptimisticReadGuardMap,
  ids: readonly string[],
  settledAt = Date.now(),
  expectedReadAt?: number,
): void {
  for (const id of ids) {
    const prev = guard.get(id);
    if (!prev) continue;
    if (expectedReadAt !== undefined && prev.readAt !== expectedReadAt) continue;
    guard.set(id, {
      readAt: prev.readAt,
      settledAt: Math.max(prev.settledAt ?? 0, settledAt),
    });
  }
}

export function shouldClearOptimisticReadOnCatalogAdvance(params: {
  guard: OptimisticReadGuardEntry | undefined;
  fetchStartedAt: number;
  inFlightSync?: boolean;
  previousObservedAt: number;
  prevMsgCount: number | null;
  nextMsgCount: number | null;
  prevUpdatedAt: number;
  nextUpdatedAt: number;
}): boolean {
  const {
    guard,
    fetchStartedAt,
    inFlightSync = false,
    previousObservedAt,
    prevMsgCount,
    nextMsgCount,
    prevUpdatedAt,
    nextUpdatedAt,
  } = params;
  if (!guard || inFlightSync) return false;
  if (fetchStartedAt < guard.readAt) return false;
  const updatedAfterRead =
    Number.isFinite(nextUpdatedAt) &&
    nextUpdatedAt > guard.readAt &&
    (!Number.isFinite(prevUpdatedAt) || nextUpdatedAt > prevUpdatedAt);
  const countAdvancedAfterRead =
    previousObservedAt >= guard.readAt &&
    prevMsgCount !== null &&
    nextMsgCount !== null &&
    nextMsgCount > prevMsgCount;
  return updatedAfterRead || countAdvancedAfterRead;
}

export function clearOptimisticRead(
  guard: OptimisticReadGuardMap,
  ids: readonly string[],
): void {
  for (const id of ids) {
    guard.delete(id);
  }
}

/**
 * Reconciles a server-reported unread set against recent/in-flight optimistic reads:
 * - Suppresses any session currently syncing read (`inFlightReadIds.has(id)`).
 * - Always suppresses stale snapshots started before the click (`snapshotStartedAt < readAt`).
 * - Once backend read sync settles (`settledAt`), narrows suppression to a short cache-lag
 *   window (`snapshotStartedAt < settledAt + postSettleGraceMs`, default 1500ms) so fast
 *   1-2s subsequent background replies are never swallowed for 8s.
 * - Releases the guard immediately once a post-read server snapshot confirms the session
 *   is no longer unread (or once the applicable grace window elapses).
 */
export function reconcileServerUnreadWithOptimisticReads(
  serverUnreadIds: Iterable<string>,
  guard: OptimisticReadGuardMap,
  options: {
    inFlightReadIds?: ReadonlySet<string>;
    snapshotStartedAt?: number;
    now?: number;
    ttlMs?: number;
    postSettleGraceMs?: number;
  } = {},
): Set<string> {
  const now = typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();
  const snapshotStartedAt =
    typeof options.snapshotStartedAt === "number" && Number.isFinite(options.snapshotStartedAt)
      ? options.snapshotStartedAt
      : now;
  const ttlMs = options.ttlMs ?? OPTIMISTIC_READ_GUARD_TTL_MS;
  const postSettleGraceMs = options.postSettleGraceMs ?? OPTIMISTIC_READ_POST_SETTLE_GRACE_MS;
  const inFlight = options.inFlightReadIds;

  const rawSet = new Set<string>();
  for (const id of serverUnreadIds) {
    if (typeof id === "string" && id.length > 0) rawSet.add(id);
  }

  for (const [id, entry] of [...guard.entries()]) {
    if (inFlight?.has(id)) continue;
    if (snapshotStartedAt >= entry.readAt && !rawSet.has(id)) {
      guard.delete(id);
      continue;
    }
    if (entry.settledAt !== undefined) {
      if (snapshotStartedAt >= entry.settledAt + postSettleGraceMs) {
        guard.delete(id);
      }
      continue;
    }
    if (snapshotStartedAt >= entry.readAt && now - entry.readAt >= ttlMs) {
      guard.delete(id);
    }
  }

  const next = new Set<string>();
  for (const id of rawSet) {
    if (inFlight?.has(id)) continue;
    const entry = guard.get(id);
    if (entry !== undefined) {
      if (snapshotStartedAt < entry.readAt) continue;
      if (entry.settledAt !== undefined) {
        if (snapshotStartedAt < entry.settledAt + postSettleGraceMs) continue;
      } else if (now - entry.readAt < ttlMs) {
        continue;
      }
    }
    next.add(id);
  }
  return next;
}
