export interface SessionMessageBlock {
  type?: string;
  id?: string;
  name?: string;
  text?: string;
  thinking?: string;
  arguments?: unknown;
}

export interface SessionSyncMessage {
  id?: string;
  timestamp?: unknown;
  role?: string;
  stopReason?: string | null;
  content?: string | SessionMessageBlock[] | null;
}

export interface SessionSyncData {
  sessionId?: string;
  snapshotRevision?: string | null;
  leafId?: string | null;
  context?: {
    messages?: SessionSyncMessage[];
    entryIds?: string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface SessionSyncAnchor {
  id: string;
  index: number;
  isLatest: boolean;
  fingerprint: string;
}

export interface SessionSyncPayload {
  protocol?: number;
  mode?: string;
  revision?: string | null;
  baseRevision?: string | null;
  lastEntryId?: string;
  anchor?: Partial<SessionSyncAnchor> | null;
  dropCount?: number;
  keepCount?: number;
  tailMessages?: SessionSyncMessage[];
  data?: SessionSyncData | null;
}

export interface ReconcileSyncResult {
  action: "unchanged" | "reset" | "delta" | "invalid_delta" | "legacy";
  revision?: string | null;
  data?: SessionSyncData | null;
}

export const MAX_SESSION_SYNC_ANCHORS = 16;
export const MAX_SESSION_SYNC_ANCHOR_QUERY_CHARS = 8192;
export const MAX_SESSION_SYNC_ANCHOR_MESSAGE_CHARS = 65536;

export function summarizeStringForSignature(str: unknown): string {
  const s = String(str || "");
  let hash = 2166136261;
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${s.length}:${s.slice(0, 16)}:${s.slice(-16)}:${(hash >>> 0).toString(36)}`;
}

export function getLastMessageContentSignature(msg: unknown): string {
  if (!msg || typeof msg !== "object") return "";
  const typedMsg = msg as SessionSyncMessage;
  if (typeof typedMsg.content === "string") {
    return `str:${summarizeStringForSignature(typedMsg.content)}`;
  }
  if (!Array.isArray(typedMsg.content)) return "";
  return typedMsg.content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const type = String(block.type || "");
      if (type === "text") {
        return `t:${summarizeStringForSignature(block.text)}`;
      }
      if (type === "thinking") {
        return `th:${summarizeStringForSignature(block.thinking)}`;
      }
      if (type === "toolCall") {
        const rawArgs =
          typeof block.arguments === "string"
            ? block.arguments
            : JSON.stringify(block.arguments || {});
        return `tc:${block.id || ""}:${block.name || ""}:${summarizeStringForSignature(rawArgs)}`;
      }
      return `${type}:${block.id || ""}`;
    })
    .join("|");
}

export function hasSessionDataChanged(
  oldData: SessionSyncData | null | undefined,
  newData: SessionSyncData | null | undefined,
): boolean {
  if (!oldData || !newData) return false;
  const oldMsgs = oldData?.context?.messages;
  const newMsgs = newData?.context?.messages;
  if (
    Array.isArray(oldMsgs) &&
    Array.isArray(newMsgs) &&
    oldMsgs.length > 0 &&
    newMsgs.length === 0
  ) {
    return false;
  }
  const oldRev =
    typeof oldData?.snapshotRevision === "string" &&
    oldData.snapshotRevision.length > 0
      ? oldData.snapshotRevision
      : null;
  const newRev =
    typeof newData?.snapshotRevision === "string" &&
    newData.snapshotRevision.length > 0
      ? newData.snapshotRevision
      : null;
  if (oldRev && newRev) {
    return oldRev !== newRev;
  }
  if (oldData?.leafId !== newData?.leafId) return true;
  const oldIds = oldData?.context?.entryIds;
  const newIds = newData?.context?.entryIds;
  if (Array.isArray(oldIds) && Array.isArray(newIds)) {
    if (oldIds.length !== newIds.length) return true;
    for (let i = oldIds.length - 1; i >= 0; i--) {
      if (oldIds[i] !== newIds[i]) return true;
    }
  }
  if (Array.isArray(oldMsgs) && Array.isArray(newMsgs)) {
    if (oldMsgs.length !== newMsgs.length) return true;
    const oldLast = oldMsgs.at(-1);
    const newLast = newMsgs.at(-1);
    if (
      (oldLast?.id || oldLast?.timestamp) !==
      (newLast?.id || newLast?.timestamp)
    ) {
      return true;
    }
    if (oldLast?.role !== newLast?.role) return true;
    if (oldLast?.stopReason !== newLast?.stopReason) return true;
    const oldBlocks = oldLast?.content?.length || 0;
    const newBlocks = newLast?.content?.length || 0;
    if (oldBlocks !== newBlocks) return true;
    if (
      getLastMessageContentSignature(oldLast) !==
      getLastMessageContentSignature(newLast)
    ) {
      return true;
    }
  }
  return false;
}

export function stableSessionSyncJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? "null" : encoded;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSessionSyncJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableSessionSyncJson(record[key])}`)
    .join(",")}}`;
}

export function getSessionSyncAnchorFingerprint(message: unknown): string | null {
  if (!message || typeof message !== "object") return null;
  const typedMsg = message as SessionSyncMessage;
  const source = {
    role: typedMsg.role ?? null,
    stopReason: typedMsg.stopReason ?? null,
    content: typedMsg.content ?? null,
  };
  let encoded: string;
  try {
    const rough = JSON.stringify(source);
    if (
      typeof rough !== "string" ||
      rough.length > MAX_SESSION_SYNC_ANCHOR_MESSAGE_CHARS
    ) {
      return null;
    }
    encoded = stableSessionSyncJson(source);
  } catch {
    return null;
  }
  let hashA = 2166136261;
  let hashB = 2246822519;
  for (let i = 0; i < encoded.length; i++) {
    const code = encoded.charCodeAt(i);
    hashA = Math.imul(hashA ^ code, 16777619);
    hashB = Math.imul(hashB ^ code, 0x85ebca6b);
  }
  return `${encoded.length.toString(36)}:${(hashA >>> 0).toString(16).padStart(8, "0")}${(hashB >>> 0).toString(16).padStart(8, "0")}`;
}

export function buildSessionSyncAnchors(
  data: SessionSyncData | null | undefined,
): SessionSyncAnchor[] {
  const ids = data?.context?.entryIds;
  const messages = data?.context?.messages;
  if (
    !Array.isArray(ids) ||
    !Array.isArray(messages) ||
    ids.length !== messages.length
  ) {
    return [];
  }
  const anchors: SessionSyncAnchor[] = [];
  for (
    let index = ids.length - 1;
    index >= 0 && anchors.length < MAX_SESSION_SYNC_ANCHORS;
    index--
  ) {
    const id = ids[index];
    if (typeof id !== "string" || !id || id.length > 256) continue;
    const fingerprint = getSessionSyncAnchorFingerprint(messages[index]);
    if (!fingerprint) continue;
    anchors.push({
      id,
      index,
      isLatest: index === ids.length - 1,
      fingerprint,
    });
  }
  return anchors;
}

export function buildEnhancementSyncUrl(
  urlStr: string,
  baseRevision: string | null | undefined,
  anchors: SessionSyncAnchor[] | null | undefined,
): string {
  const raw = String(urlStr || "");
  const anchorList = Array.isArray(anchors)
    ? anchors.slice(0, MAX_SESSION_SYNC_ANCHORS)
    : [];
  const anchorJson = anchorList.length ? JSON.stringify(anchorList) : "";
  const encodedAnchors = anchorJson ? encodeURIComponent(anchorJson) : "";
  const safeAnchors =
    encodedAnchors.length <= MAX_SESSION_SYNC_ANCHOR_QUERY_CHARS
      ? encodedAnchors
      : "";
  if (!raw || (!baseRevision && !safeAnchors)) return raw;
  if (
    !/\/api\/sessions\/[^/?#]+(?:[?#]|$)/.test(raw) ||
    /\/api\/sessions\/[^/?#]+\//.test(raw)
  ) {
    return raw;
  }
  const hashIdx = raw.indexOf("#");
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const hash = hashIdx >= 0 ? raw.slice(hashIdx) : "";
  const qIdx = withoutHash.indexOf("?");
  const basePath = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  const rawQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : "";
  const keptPairs = rawQuery
    ? rawQuery
        .split("&")
        .filter(Boolean)
        .filter((part) => {
          const eq = part.indexOf("=");
          const key = eq >= 0 ? part.slice(0, eq) : part;
          return (
            key !== "sync" &&
            key !== "baseRevision" &&
            key !== "lastEntryId" &&
            key !== "anchors"
          );
        })
    : [];
  keptPairs.push("sync=1");
  if (typeof baseRevision === "string" && baseRevision) {
    keptPairs.push(`baseRevision=${encodeURIComponent(baseRevision)}`);
  }
  if (safeAnchors) keptPairs.push(`anchors=${safeAnchors}`);
  return `${basePath}?${keptPairs.join("&")}${hash}`;
}

export function findValidatedSessionSyncAnchor(
  baseData: SessionSyncData | null | undefined,
  payload: SessionSyncPayload | null | undefined,
): number {
  const ids = baseData?.context?.entryIds;
  const messages = baseData?.context?.messages;
  const anchor = payload?.anchor;
  if (
    !Array.isArray(ids) ||
    !Array.isArray(messages) ||
    ids.length !== messages.length ||
    !anchor ||
    typeof anchor !== "object"
  ) {
    return -1;
  }
  if (
    typeof anchor.index !== "number" ||
    !Number.isInteger(anchor.index) ||
    anchor.index < 0 ||
    anchor.index >= ids.length
  ) {
    return -1;
  }
  if (typeof anchor.id !== "string" || ids[anchor.index] !== anchor.id) {
    return -1;
  }
  if (anchor.isLatest !== (anchor.index === ids.length - 1)) return -1;
  const localFingerprint = getSessionSyncAnchorFingerprint(
    messages[anchor.index],
  );
  if (!localFingerprint || localFingerprint !== anchor.fingerprint) return -1;
  if (payload?.lastEntryId !== undefined && payload.lastEntryId !== anchor.id) {
    return -1;
  }
  return anchor.index;
}

export function reconcileEnhancementSyncPayload(
  baseData: SessionSyncData | null | undefined,
  payload: SessionSyncPayload | null | undefined,
): ReconcileSyncResult {
  if (payload && payload.protocol === 1 && typeof payload.mode === "string") {
    if (payload.mode === "unchanged") {
      const stableRevision =
        typeof payload.revision === "string" &&
        payload.revision.length > 0 &&
        payload.revision !== "anchored";
      if (stableRevision && payload.revision === baseData?.snapshotRevision) {
        return { action: "unchanged", revision: payload.revision };
      }
      const anchorIndex = findValidatedSessionSyncAnchor(baseData, payload);
      const baseIds = baseData?.context?.entryIds;
      if (
        Array.isArray(baseIds) &&
        anchorIndex >= 0 &&
        anchorIndex === baseIds.length - 1
      ) {
        const data: SessionSyncData = { ...baseData };
        if (stableRevision) data.snapshotRevision = payload.revision;
        else delete data.snapshotRevision;
        return {
          action: "unchanged",
          revision: payload.revision || "anchored",
          data,
        };
      }
      return { action: "invalid_delta" };
    }
    if (payload.mode === "reset") {
      if (
        payload.data &&
        typeof payload.data === "object" &&
        payload.data.context &&
        Array.isArray(payload.data.context.messages)
      ) {
        const resetRevision =
          payload.revision === "anchored" ? null : payload.revision;
        const resetData =
          payload.data.snapshotRevision === undefined &&
          payload.revision !== undefined
            ? { ...payload.data, snapshotRevision: resetRevision }
            : payload.data;
        return { action: "reset", data: resetData };
      }
      return { action: "invalid_delta" };
    }
    if (payload.mode === "delta") {
      const baseMsgs = baseData?.context?.messages;
      const baseIds = baseData?.context?.entryIds;
      const targetIds = payload.data?.context?.entryIds;
      const anchorIndex = findValidatedSessionSyncAnchor(baseData, payload);
      const stableRevision =
        typeof payload.revision === "string" &&
        payload.revision.length > 0 &&
        payload.revision !== "anchored";
      if (
        !Array.isArray(baseMsgs) ||
        !Array.isArray(baseIds) ||
        baseMsgs.length !== baseIds.length ||
        typeof payload.dropCount !== "number" ||
        !Number.isInteger(payload.dropCount) ||
        typeof payload.keepCount !== "number" ||
        !Number.isInteger(payload.keepCount) ||
        !Array.isArray(payload.tailMessages) ||
        !payload.data ||
        typeof payload.data !== "object" ||
        !payload.data.context ||
        !Array.isArray(targetIds)
      ) {
        return { action: "invalid_delta" };
      }
      const hasValidBaseRev =
        typeof baseData?.snapshotRevision === "string" &&
        Boolean(baseData.snapshotRevision) &&
        baseData.snapshotRevision !== "anchored" &&
        payload.baseRevision === baseData.snapshotRevision;
      if (!hasValidBaseRev && anchorIndex < 0) {
        return { action: "invalid_delta" };
      }
      if (!stableRevision && anchorIndex < 0) {
        return { action: "invalid_delta" };
      }
      if (
        baseData?.sessionId &&
        payload.data.sessionId &&
        baseData.sessionId !== payload.data.sessionId
      ) {
        return { action: "invalid_delta" };
      }
      const dropCount = payload.dropCount;
      const keepCount = payload.keepCount;
      if (
        dropCount < 0 ||
        keepCount < 0 ||
        dropCount + keepCount > baseMsgs.length
      ) {
        return { action: "invalid_delta" };
      }
      if (anchorIndex >= 0 && anchorIndex !== dropCount + keepCount - 1) {
        return { action: "invalid_delta" };
      }
      if (
        targetIds.some((id) => typeof id !== "string" || !id) ||
        new Set(targetIds).size !== targetIds.length
      ) {
        return { action: "invalid_delta" };
      }
      const retainedIds = baseIds.slice(dropCount, dropCount + keepCount);
      if (retainedIds.some((id, idx) => id !== targetIds[idx])) {
        return { action: "invalid_delta" };
      }
      const kept = baseMsgs.slice(dropCount, dropCount + keepCount);
      const mergedMessages = kept.concat(payload.tailMessages);
      if (mergedMessages.length !== targetIds.length) {
        return { action: "invalid_delta" };
      }
      const mergedData: SessionSyncData = {
        ...payload.data,
        snapshotRevision: stableRevision ? payload.revision : null,
        context: {
          ...payload.data.context,
          messages: mergedMessages,
          entryIds: targetIds,
        },
      };
      return { action: "delta", data: mergedData };
    }
    return { action: "invalid_delta" };
  }
  return { action: "legacy", data: (payload as unknown as SessionSyncData) ?? null };
}

export interface NativeSessionSyncHelpersApi {
  summarizeStringForSignature: typeof summarizeStringForSignature;
  getLastMessageContentSignature: typeof getLastMessageContentSignature;
  hasSessionDataChanged: typeof hasSessionDataChanged;
  stableSessionSyncJson: typeof stableSessionSyncJson;
  getSessionSyncAnchorFingerprint: typeof getSessionSyncAnchorFingerprint;
  buildSessionSyncAnchors: typeof buildSessionSyncAnchors;
  buildEnhancementSyncUrl: typeof buildEnhancementSyncUrl;
  findValidatedSessionSyncAnchor: typeof findValidatedSessionSyncAnchor;
  reconcileEnhancementSyncPayload: typeof reconcileEnhancementSyncPayload;
}

export function installNativeSessionSyncHelpers(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as Record<string, unknown>;
  w.__PI_ENH_NATIVE_SYNC_HELPERS__ = {
    summarizeStringForSignature,
    getLastMessageContentSignature,
    hasSessionDataChanged,
    stableSessionSyncJson,
    getSessionSyncAnchorFingerprint,
    buildSessionSyncAnchors,
    buildEnhancementSyncUrl,
    findValidatedSessionSyncAnchor,
    reconcileEnhancementSyncPayload,
  } satisfies NativeSessionSyncHelpersApi;
}
