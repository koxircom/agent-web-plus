import type { PendingPromptSubmission } from "./prompt-submissions";

export interface OptimisticQueueIdentity {
  token?: string | null;
  requestId?: string | null;
  text?: string;
  kind?: "steer" | "follow-up" | "steering" | "followUp";
}

export interface DeliveredUserMessage {
  text: string;
  timestamp?: number;
  hasAssistantReplyAfter?: boolean;
  clientObservedAt?: number;
}

const DELIVERED_TEXT_CLOCK_SKEW_MS = 5000;
const SENDING_TEXT_CLOCK_SKEW_MS = 3000;
const REPLIED_TURN_CLOCK_SKEW_MS = 500;
const MAX_RECONCILED_SESSIONS = 32;
const MAX_RECONCILED_IDS_PER_SESSION = 128;

const textReconciledRequestIdsBySession = new Map<string, Set<string>>();

export function markDeliveredTextReconciled(
  sessionId: string | null | undefined,
  requestId: string | null | undefined,
): void {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  const reqId = typeof requestId === "string" ? requestId.trim() : "";
  if (!sid || !reqId) return;
  let ids = textReconciledRequestIdsBySession.get(sid);
  if (ids) {
    textReconciledRequestIdsBySession.delete(sid);
    textReconciledRequestIdsBySession.set(sid, ids);
  } else {
    if (textReconciledRequestIdsBySession.size >= MAX_RECONCILED_SESSIONS) {
      const oldestSession = textReconciledRequestIdsBySession.keys().next().value;
      if (oldestSession !== undefined) textReconciledRequestIdsBySession.delete(oldestSession);
    }
    ids = new Set<string>();
    textReconciledRequestIdsBySession.set(sid, ids);
  }
  ids.add(reqId);
  while (ids.size > MAX_RECONCILED_IDS_PER_SESSION) {
    const oldest = ids.values().next().value;
    if (oldest === undefined) break;
    ids.delete(oldest);
  }
}

export function isDeliveredTextReconciled(
  sessionId: string | null | undefined,
  requestId: string | null | undefined,
): boolean {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  const reqId = typeof requestId === "string" ? requestId.trim() : "";
  if (!sid || !reqId) return false;
  return textReconciledRequestIdsBySession.get(sid)?.has(reqId) ?? false;
}

function normalizeKind(kind: OptimisticQueueIdentity["kind"]): "steer" | "follow-up" | null {
  if (kind === "steer" || kind === "steering") return "steer";
  if (kind === "follow-up" || kind === "followUp") return "follow-up";
  return null;
}

function normalizeText(text: unknown): string {
  return typeof text === "string" ? text.replace(/\r\n/g, "\n").trim() : "";
}

/**
 * Presentation-only identity match between a queue/backup row and an optimistic
 * steer (for example after promoting a queued follow-up or immediately after a
 * steer send). Exact requestId wins; token matches legacy/bound queue rows.
 * Text is only used when one side lacks a requestId so distinct same-text
 * submissions are never hidden from the real queue.
 */
export function matchesOptimisticQueueIdentity(
  row: OptimisticQueueIdentity,
  steer: OptimisticQueueIdentity,
): boolean {
  const rowToken = typeof row.token === "string" && row.token.trim() ? row.token.trim() : null;
  const steerToken = typeof steer.token === "string" && steer.token.trim() ? steer.token.trim() : null;
  if (rowToken && steerToken && rowToken === steerToken) return true;
  const rowRequestId = typeof row.requestId === "string" && row.requestId.trim() ? row.requestId.trim() : null;
  const steerRequestId = typeof steer.requestId === "string" && steer.requestId.trim() ? steer.requestId.trim() : null;
  if (rowRequestId && steerRequestId) return rowRequestId === steerRequestId;
  const rowText = normalizeText(row.text);
  const steerText = normalizeText(steer.text);
  if (!rowText || !steerText || rowText !== steerText) return false;
  const rowKind = normalizeKind(row.kind);
  const steerKind = normalizeKind(steer.kind);
  return !rowKind || !steerKind || rowKind === steerKind;
}

export function isShadowedByOptimisticQueueIdentity(
  row: OptimisticQueueIdentity,
  optimistic: readonly OptimisticQueueIdentity[],
): boolean {
  return optimistic.some((steer) => matchesOptimisticQueueIdentity(row, steer));
}

interface NormalizedDeliveredEntry {
  text: string;
  timestamp?: number;
  clientObservedAt?: number;
  hasAssistantReplyAfter: boolean;
  used: boolean;
}

function claimDeliveredMessageMatch(
  row: PendingPromptSubmission,
  pool: NormalizedDeliveredEntry[],
  options: { allowTimeless: boolean; skewMs: number; repliedSkewMs?: number },
): boolean {
  const rowText = normalizeText(row.message);
  if (!rowText || pool.length === 0) return false;
  const hasCreatedAt = typeof row.createdAt === "number" && Number.isFinite(row.createdAt);
  const repliedSkewMs = options.repliedSkewMs ?? REPLIED_TURN_CLOCK_SKEW_MS;

  let bestIdx = -1;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let i = 0; i < pool.length; i += 1) {
    const entry = pool[i];
    if (entry.used || entry.text !== rowText) continue;
    // Prefer same-clock browser observation timestamp over server timestamp to eliminate
    // cross-host NTP skew (e.g., client clock ahead of Synology NAS by >500ms).
    const effectiveTimestamp =
      typeof entry.clientObservedAt === "number" && Number.isFinite(entry.clientObservedAt)
        ? entry.clientObservedAt
        : entry.timestamp;
    const hasMsgTimestamp = typeof effectiveTimestamp === "number" && Number.isFinite(effectiveTimestamp);
    if (entry.hasAssistantReplyAfter) {
      // Never let a timeless historical turn that already received an assistant reply
      // swallow a newly queued submission with the same text.
      if (!hasMsgTimestamp || !hasCreatedAt) continue;
      if (effectiveTimestamp! < row.createdAt - repliedSkewMs) continue;
      const delta = effectiveTimestamp! - row.createdAt;
      const score = delta >= 0 ? delta : Math.abs(delta) + 1_000_000;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    } else if (hasCreatedAt && hasMsgTimestamp) {
      if (effectiveTimestamp! < row.createdAt - options.skewMs) continue;
      // Prefer messages persisted at or after row.createdAt, closest in time.
      const delta = effectiveTimestamp! - row.createdAt;
      const score = delta >= 0 ? delta : Math.abs(delta) + 1_000_000;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    } else if (!hasMsgTimestamp) {
      if (!options.allowTimeless) continue;
      const score = 2_000_000 + i;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    } else {
      const score = 2_000_000 + i;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
  }

  if (bestIdx >= 0) {
    pool[bestIdx].used = true;
    return true;
  }
  return false;
}

export function selectVisibleRetainedSubmissions(params: {
  sessionId: string;
  retainedSubmissions: readonly PendingPromptSubmission[];
  nativeRequestIds: readonly (string | null | undefined)[];
  deliveredRequestIds: readonly string[];
  deliveredUserMessages?: ReadonlyArray<DeliveredUserMessage>;
  optimistic: readonly OptimisticQueueIdentity[];
  isRecalled: (token?: string | null, requestId?: string | null) => boolean;
  isReconciled?: (requestId?: string | null) => boolean;
  reconciledOut?: string[];
}): PendingPromptSubmission[] {
  const {
    sessionId,
    retainedSubmissions,
    nativeRequestIds,
    deliveredRequestIds,
    deliveredUserMessages,
    optimistic,
    isRecalled,
    isReconciled,
    reconciledOut,
  } = params;
  const nativeSet = new Set<string>();
  const deliveredSet = new Set<string>();
  for (const id of nativeRequestIds) if (typeof id === "string" && id) nativeSet.add(id);
  for (const id of deliveredRequestIds) if (typeof id === "string" && id) deliveredSet.add(id);

  const deliveredPool: NormalizedDeliveredEntry[] = [];
  if (deliveredUserMessages && deliveredUserMessages.length > 0) {
    for (const msg of deliveredUserMessages) {
      const text = normalizeText(msg?.text);
      if (!text) continue;
      deliveredPool.push({
        text,
        timestamp: typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp) ? msg.timestamp : undefined,
        clientObservedAt: typeof msg.clientObservedAt === "number" && Number.isFinite(msg.clientObservedAt) ? msg.clientObservedAt : undefined,
        hasAssistantReplyAfter: msg.hasAssistantReplyAfter === true,
        used: false,
      });
    }
  }

  // First pass: any submission already matched by deliveredRequestIds or optimistic reconciliation
  // consumes one matching delivered user message 1:1 so it cannot also swallow a later same-text row.
  const candidates: Array<{ row: PendingPromptSubmission; order: number }> = [];
  for (let i = 0; i < retainedSubmissions.length; i += 1) {
    const row = retainedSubmissions[i];
    if (row.sessionId !== sessionId || !row.streamingBehavior) continue;
    if (row.status === "recalled" || row.status === "staged") continue;
    if (isRecalled(null, row.requestId)) continue;
    if (deliveredSet.has(row.requestId) || isReconciled?.(row.requestId)) {
      if (deliveredPool.length > 0) {
        claimDeliveredMessageMatch(row, deliveredPool, {
          allowTimeless: true,
          skewMs: DELIVERED_TEXT_CLOCK_SKEW_MS,
          repliedSkewMs: DELIVERED_TEXT_CLOCK_SKEW_MS,
        });
      }
      continue;
    }
    if (nativeSet.has(row.requestId)) continue;
    if (isShadowedByOptimisticQueueIdentity({
      requestId: row.requestId,
      text: row.message,
      kind: row.streamingBehavior === "steer" ? "steer" : "follow-up",
    }, optimistic)) continue;
    candidates.push({ row, order: i });
  }

  if (deliveredPool.length === 0 || candidates.length === 0) {
    return candidates.map((item) => item.row);
  }

  // Second pass: reconcile remaining accepted/sending/uncertain/unconfirmed backups oldest-first with 1:1 consumption.
  const sortedByAge = [...candidates].sort((a, b) => {
    const aTime = typeof a.row.createdAt === "number" && Number.isFinite(a.row.createdAt) ? a.row.createdAt : 0;
    const bTime = typeof b.row.createdAt === "number" && Number.isFinite(b.row.createdAt) ? b.row.createdAt : 0;
    return aTime - bTime || a.order - b.order;
  });

  const hiddenOrders = new Set<number>();
  for (const item of sortedByAge) {
    const { row, order } = item;
    if (
      row.status !== "accepted" &&
      row.status !== "sending" &&
      row.status !== "uncertain" &&
      row.status !== "unconfirmed"
    ) continue;
    const isSending = row.status === "sending";
    const matched = claimDeliveredMessageMatch(row, deliveredPool, {
      allowTimeless: !isSending,
      skewMs: isSending ? SENDING_TEXT_CLOCK_SKEW_MS : DELIVERED_TEXT_CLOCK_SKEW_MS,
      repliedSkewMs: REPLIED_TURN_CLOCK_SKEW_MS,
    });
    if (matched) {
      hiddenOrders.add(order);
      if (reconciledOut && row.requestId) {
        reconciledOut.push(row.requestId);
      }
    }
  }

  return candidates
    .filter((item) => !hiddenOrders.has(item.order))
    .map((item) => item.row);
}
