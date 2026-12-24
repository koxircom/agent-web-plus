export interface OptimisticSteerImage {
  data: string;
  mimeType: string;
  alt?: string;
}

export interface OptimisticSteerEntry {
  sessionId: string;
  token: string;
  requestId?: string | null;
  text: string;
  images?: OptimisticSteerImage[];
  timestamp: number;
  status: "pending" | "promoted";
}

type Listener = () => void;

const MAX_SESSIONS = 32;
const MAX_ENTRIES_PER_SESSION = 64;
const MAX_CONSUMED_KEYS_PER_SESSION = 128;
const EMPTY_ENTRIES: OptimisticSteerEntry[] = [];

const entriesBySession = new Map<string, OptimisticSteerEntry[]>();
const consumedMessageKeysBySession = new Map<string, Set<string>>();
const reconciledRequestIdsBySession = new Map<string, Set<string>>();
const listeners = new Set<Listener>();
let snapshotVersion = 0;

function getOrCreateConsumedKeys(sessionId: string): Set<string> {
  let keys = consumedMessageKeysBySession.get(sessionId);
  if (keys) {
    consumedMessageKeysBySession.delete(sessionId);
    consumedMessageKeysBySession.set(sessionId, keys);
    return keys;
  }
  if (consumedMessageKeysBySession.size >= MAX_SESSIONS) {
    const oldest = consumedMessageKeysBySession.keys().next().value;
    if (oldest !== undefined) consumedMessageKeysBySession.delete(oldest);
  }
  keys = new Set<string>();
  consumedMessageKeysBySession.set(sessionId, keys);
  return keys;
}

function recordConsumedMessageKey(sessionId: string, key: string): void {
  const keys = getOrCreateConsumedKeys(sessionId);
  if (keys.has(key)) return;
  keys.add(key);
  while (keys.size > MAX_CONSUMED_KEYS_PER_SESSION) {
    const oldest = keys.values().next().value;
    if (oldest === undefined) break;
    keys.delete(oldest);
  }
}

function recordReconciledRequestId(sessionId: string, requestId: string | null | undefined): void {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  const reqId = typeof requestId === "string" ? requestId.trim() : "";
  if (!sid || !reqId) return;
  let ids = reconciledRequestIdsBySession.get(sid);
  if (ids) {
    reconciledRequestIdsBySession.delete(sid);
    reconciledRequestIdsBySession.set(sid, ids);
  } else {
    if (reconciledRequestIdsBySession.size >= MAX_SESSIONS) {
      const oldestSession = reconciledRequestIdsBySession.keys().next().value;
      if (oldestSession !== undefined) reconciledRequestIdsBySession.delete(oldestSession);
    }
    ids = new Set<string>();
    reconciledRequestIdsBySession.set(sid, ids);
  }
  ids.add(reqId);
  while (ids.size > MAX_CONSUMED_KEYS_PER_SESSION) {
    const oldest = ids.values().next().value;
    if (oldest === undefined) break;
    ids.delete(oldest);
  }
}

export function isOptimisticSteerReconciled(
  sessionId: string | null | undefined,
  requestId: string | null | undefined,
): boolean {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  const reqId = typeof requestId === "string" ? requestId.trim() : "";
  if (!sid || !reqId) return false;
  return reconciledRequestIdsBySession.get(sid)?.has(reqId) ?? false;
}

function notify(): void {
  snapshotVersion += 1;
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ignore subscriber errors so store updates never abort peer renders.
    }
  });
}

function getOrCreateBucket(sessionId: string): OptimisticSteerEntry[] {
  let bucket = entriesBySession.get(sessionId);
  if (bucket) {
    entriesBySession.delete(sessionId);
    entriesBySession.set(sessionId, bucket);
    return bucket;
  }
  if (entriesBySession.size >= MAX_SESSIONS) {
    const oldest = entriesBySession.keys().next().value;
    if (oldest !== undefined) entriesBySession.delete(oldest);
  }
  bucket = [];
  entriesBySession.set(sessionId, bucket);
  return bucket;
}

function normalizeText(value: string): string {
  return value.replace(/\r\n/g, "\n").trim();
}

function extractUserMessageText(message: { role?: string; content?: unknown }): string {
  if (message.role !== "user") return "";
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter((block): block is { type: string; text?: string } => Boolean(block && typeof block === "object" && (block as { type?: unknown }).type === "text"))
    .map((block) => (typeof block.text === "string" ? block.text : ""))
    .join("\n");
}

export function subscribeOptimisticSteers(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getOptimisticSteersVersion(): number {
  return snapshotVersion;
}

export function addOptimisticSteer(input: {
  sessionId: string;
  token: string;
  requestId?: string | null;
  text: string;
  images?: OptimisticSteerImage[];
  timestamp?: number;
}): OptimisticSteerEntry | null {
  const sid = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!sid || !token) return null;

  const bucket = getOrCreateBucket(sid);
  const entry: OptimisticSteerEntry = {
    sessionId: sid,
    token,
    requestId: input.requestId ?? null,
    text: input.text,
    images: input.images?.length ? [...input.images] : undefined,
    timestamp: typeof input.timestamp === "number" ? input.timestamp : Date.now(),
    status: "pending",
  };
  const existingIdx = bucket.findIndex((item) => item.token === token);
  if (existingIdx >= 0) {
    bucket[existingIdx] = entry;
  } else {
    bucket.push(entry);
    while (bucket.length > MAX_ENTRIES_PER_SESSION) {
      bucket.shift();
    }
  }
  notify();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("awp:optimistic-steer-added", { detail: { sessionId: sid, token } }));
  }
  return entry;
}

export function markOptimisticSteerPromoted(sessionId: string, token: string): void {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  const normToken = typeof token === "string" ? token.trim() : "";
  if (!sid || !normToken) return;
  const bucket = entriesBySession.get(sid);
  if (!bucket) return;
  const item = bucket.find((entry) => entry.token === normToken);
  if (!item || item.status === "promoted") return;
  item.status = "promoted";
  notify();
}

export function removeOptimisticSteer(sessionId: string, token: string): void {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  const normToken = typeof token === "string" ? token.trim() : "";
  if (!sid || !normToken) return;
  const bucket = entriesBySession.get(sid);
  if (!bucket) return;
  const next = bucket.filter((entry) => entry.token !== normToken);
  if (next.length === bucket.length) return;
  if (next.length === 0) {
    entriesBySession.delete(sid);
  } else {
    entriesBySession.set(sid, next);
  }
  notify();
}

export function getOptimisticSteers(sessionId: string | null | undefined): readonly OptimisticSteerEntry[] {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid) return EMPTY_ENTRIES;
  return entriesBySession.get(sid) ?? EMPTY_ENTRIES;
}

export function isOptimisticSteerActive(
  sessionId: string | null | undefined,
  token?: string | null,
  requestId?: string | null,
): boolean {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid) return false;
  const bucket = entriesBySession.get(sid);
  if (!bucket || bucket.length === 0) return false;
  const normToken = typeof token === "string" && token.trim() ? token.trim() : null;
  const normReqId = typeof requestId === "string" && requestId.trim() ? requestId.trim() : null;
  return bucket.some(
    (entry) => (normToken && entry.token === normToken) || (normReqId && entry.requestId === normReqId),
  );
}

/**
 * Reconcile active optimistic steer entries against real messages returned by the server/stream.
 * Matches each optimistic entry strictly 1-to-1 against an unconsumed user message
 * (exact requestId/clientRequestId pass first, then oldest-first text + timestamp fallback),
 * recording consumed message keys so consecutive identical-text steers never prematurely
 * match the same echoed user message and bounce back into the queue bar.
 */
export function reconcileOptimisticSteers(
  sessionId: string | null | undefined,
  messages: ReadonlyArray<{
    id?: string;
    role?: string;
    content?: unknown;
    timestamp?: number;
    clientRequestId?: string;
    requestId?: string;
  }>,
  options?: {
    getMessageRequestId?: (message: {
      id?: string;
      role?: string;
      content?: unknown;
      timestamp?: number;
      clientRequestId?: string;
      requestId?: string;
    }) => string | undefined | null;
  },
): boolean {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid) return false;
  const bucket = entriesBySession.get(sid);
  if (!bucket || bucket.length === 0) return false;

  const consumedKeys = consumedMessageKeysBySession.get(sid);
  const usedMessageIndices = new Set<number>();

  // Precompute normalized text, requestId, timestamp, and stable dedupe key per user message.
  const occurrenceBySig = new Map<string, number>();
  const userCandidates: Array<{
    index: number;
    reqId: string | null;
    timestamp: number;
    text: string;
    key: string;
  }> = [];

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role !== "user") continue;
    const resolvedReqId = options?.getMessageRequestId?.(msg)?.trim();
    const reqId = resolvedReqId || (msg.requestId ?? msg.clientRequestId ?? "").trim() || null;
    const msgId = typeof msg.id === "string" && msg.id.trim() ? msg.id.trim() : null;
    const timestamp = typeof msg.timestamp === "number" ? msg.timestamp : 0;
    const text = normalizeText(extractUserMessageText(msg));
    let key: string;
    if (reqId) {
      key = `req:${reqId}`;
    } else if (msgId) {
      key = `id:${msgId}`;
    } else {
      const sig = `ts:${timestamp}:txt:${text}`;
      const occ = occurrenceBySig.get(sig) ?? 0;
      occurrenceBySig.set(sig, occ + 1);
      key = `${sig}:occ:${occ}`;
    }
    userCandidates.push({ index: i, reqId, timestamp, text, key });
  }

  const matchedTokens = new Set<string>();

  // Pass 1: exact requestId/clientRequestId matching (never steals another entry's message).
  for (const entry of bucket) {
    const entryReqId = typeof entry.requestId === "string" && entry.requestId.trim() ? entry.requestId.trim() : null;
    if (!entryReqId) continue;
    const candidate = userCandidates.find(
      (c) => !usedMessageIndices.has(c.index) && c.reqId === entryReqId,
    );
    if (candidate) {
      usedMessageIndices.add(candidate.index);
      recordConsumedMessageKey(sid, candidate.key);
      matchedTokens.add(entry.token);
    }
  }

  // Pass 2: oldest-first 1-to-1 text + timestamp fallback against unconsumed user messages.
  const unmatchedByAge = bucket
    .filter((entry) => !matchedTokens.has(entry.token))
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp);

  for (const entry of unmatchedByAge) {
    const entryReqId = typeof entry.requestId === "string" && entry.requestId.trim() ? entry.requestId.trim() : null;
    const normalizedEntryText = normalizeText(entry.text);
    if (!normalizedEntryText) continue;

    const candidate = userCandidates.find((c) => {
      if (usedMessageIndices.has(c.index)) return false;
      if (consumedKeys?.has(c.key)) return false;
      if (entryReqId && c.reqId && c.reqId !== entryReqId) return false;
      if (c.timestamp > 0 && c.timestamp < entry.timestamp - 10_000) return false;
      return c.text === normalizedEntryText;
    });

    if (candidate) {
      usedMessageIndices.add(candidate.index);
      recordConsumedMessageKey(sid, candidate.key);
      matchedTokens.add(entry.token);
    }
  }

  if (matchedTokens.size === 0) return false;
  for (const entry of bucket) {
    if (matchedTokens.has(entry.token) && entry.requestId) {
      recordReconciledRequestId(sid, entry.requestId);
    }
  }
  const remaining = bucket.filter((entry) => !matchedTokens.has(entry.token));
  if (remaining.length === 0) {
    entriesBySession.delete(sid);
  } else {
    entriesBySession.set(sid, remaining);
  }
  notify();
  return true;
}
