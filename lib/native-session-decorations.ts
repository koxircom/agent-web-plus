import { fetchSharedModelsConfig } from "./shared-models-config-fetch.ts";
import { isRestrictedMemberClient } from "./web-user-client.ts";
export const DECORATION_OP_PREFIX = "pi-enh-decoration-op-v2:";
export const DURABLE_STATE_REVISION_KEY = "pi-enh-durable-state-rev";
export const CLIENT_ID_STORAGE_KEY = "pi-enh-client-id";

export interface DecorationOperation {
  opId: string;
  type: string;
  timestamp: number;
  tag?: {
    id: string;
    name: string;
    color?: string;
    createdAt?: unknown;
    updatedAt?: unknown;
  };
  tagId?: string;
  updates?: { name?: string; color?: string };
  sessionId?: string;
  color?: string;
  clientId?: string;
  values?: Record<string, string>;
}

export interface DurableStatePayload {
  sessionTagsDefinitions?: Array<{ id: string; name: string; color?: string }>;
  sessionTagMappings?: Record<string, string[]>;
  sessionColors?: Record<string, string>;
  sessionColorsRevision?: number;
  sessionTagsRevision?: number;
  enhancementSettingsByClient?: Record<string, unknown>;
}

export interface NativeDecorationsEnv {
  pendingOperations: DecorationOperation[];
  sessionColorIds: Set<string>;
  enhancementSettingsStorageKey?: string;
  hasStoredEnhancementConfigInitially?: () => boolean;
  isDisposed?: () => boolean;
  isPluginEnabled?: (id: string) => boolean;
  showToast?: (msg: string, icon?: unknown, duration?: number) => void;
  readSessionTagsDefinitions?: () => Array<{ id: string; name: string; color?: string }>;
  writeSessionTagsDefinitions?: (defs: Array<{ id: string; name: string; color?: string }>) => void;
  readSessionTagMappings?: () => Record<string, string[]>;
  writeSessionTagMappings?: (mappings: Record<string, string[]>) => void;
  syncSessionTags?: () => void;
  replayPendingDecorationOperations?: (
    baseDefs: Array<{ id: string; name: string; color?: string }>,
    baseMappings: Record<string, string[]>,
  ) => {
    defs: Array<{ id: string; name: string; color?: string }>;
    mappings: Record<string, string[]>;
  };
  readSessionColors?: () => Record<string, string>;
  writeSessionColors?: (colors: Record<string, string>) => void;
  syncSessionColorEffects?: () => void;
  getLocalSessionColorsRevision?: () => number;
  setLocalSessionColorsRevision?: (rev: number) => void;
  setLocalSessionTagsRevision?: (rev: number) => void;
  runWithModelsConfigLock?: <T>(fn: () => Promise<T>) => Promise<T>;
  fetchModelsConfigBounded?: (
    url: string,
    init?: RequestInit & { readJson?: boolean },
    timeoutMs?: number,
  ) => Promise<{ resp?: Response; json?: Record<string, unknown> }>;
  postCrossDeviceColors?: (colors: Record<string, string>, revision: number) => void;
  syncDurableState?: (force?: boolean) => Promise<void>;
}

const DURABLE_RETRY_DELAYS = [1000, 2000, 4000, 8000, 16000, 30000];
let lastKnownOutboxTimestamp = 0;
let durableRetryAttempt = 0;
let durableRetryTimer: ReturnType<typeof setTimeout> | null = null;
let durableStateCommitLock: Promise<boolean> = Promise.resolve(true);
let decorationOpSequence = 0;
let pendingPersistTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPersistResolvers: Array<(ok: boolean) => void> = [];
let activeColorsSyncPromise: Promise<void> | null = null;

export function notifyDecorationSaveWarning(
  message = "尚未可靠保存，请勿关闭页面",
  showToast?: NativeDecorationsEnv["showToast"],
): void {
  try {
    if (typeof showToast === "function") {
      showToast(message, undefined, 6000);
    } else {
      console.warn(`[pi-enh] ${message}`);
    }
  } catch {
    console.warn(`[pi-enh] ${message}`);
  }
}

export function isDurableStateEnabled(): boolean {
  return (
    typeof window !== "undefined" &&
    (window as unknown as { __PI_ENH_NATIVE_STATE_API__?: boolean })
      .__PI_ENH_NATIVE_STATE_API__ !== false
  );
}

export function getLocalDurableStateRevision(): number {
  try {
    return Number(localStorage.getItem(DURABLE_STATE_REVISION_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function setLocalDurableStateRevision(rev: number): void {
  try {
    localStorage.setItem(DURABLE_STATE_REVISION_KEY, String(rev));
  } catch {
    // Ignore storage errors.
  }
}

export function generateDecorationOpUuid(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // Fallback below.
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getOrCreateDecorationClientId(): string {
  try {
    let id = localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (!id || typeof id !== "string" || id.length < 8) {
      id = `client_${generateDecorationOpUuid()}`;
      localStorage.setItem(CLIENT_ID_STORAGE_KEY, id);
    }
    return id;
  } catch {
    return `client_fallback_${generateDecorationOpUuid()}`;
  }
}

export function getNextOutboxTimestamp(): number {
  const ts = Math.max(Date.now(), lastKnownOutboxTimestamp + 1);
  lastKnownOutboxTimestamp = ts;
  return ts;
}

export function isValidDurablePostResponse(
  result: Record<string, any> | null | undefined,
  sentOpIds: string[],
): boolean {
  if (!result || typeof result !== "object" || result.ok !== true) return false;
  if (result.storageVersion !== 1) return false;
  if (!Number.isInteger(result.revision) || result.revision <= 0) return false;
  if (!result.state || typeof result.state !== "object" || Array.isArray(result.state)) {
    return false;
  }
  if (!Array.isArray(result.state.sessionTagsDefinitions)) return false;
  if (
    !result.state.sessionTagMappings ||
    typeof result.state.sessionTagMappings !== "object" ||
    Array.isArray(result.state.sessionTagMappings)
  ) {
    return false;
  }
  if (
    !result.state.sessionColors ||
    typeof result.state.sessionColors !== "object" ||
    Array.isArray(result.state.sessionColors)
  ) {
    return false;
  }
  if (
    !result.state.enhancementSettingsByClient ||
    typeof result.state.enhancementSettingsByClient !== "object" ||
    Array.isArray(result.state.enhancementSettingsByClient)
  ) {
    return false;
  }
  if (!Array.isArray(result.acknowledgedOpIds)) return false;
  const sentSet = new Set(sentOpIds);
  for (const ackId of result.acknowledgedOpIds) {
    if (typeof ackId !== "string" || !sentSet.has(ackId)) return false;
  }
  return new Set(result.acknowledgedOpIds).size === sentSet.size;
}

export function sanitizeOperationForServer(
  op: DecorationOperation | Record<string, any> | null | undefined,
): DecorationOperation | null {
  if (!op || typeof op !== "object") return null;
  const opId = String(op.opId || "");
  const timestamp = Number(op.timestamp) || Date.now();
  const type = op.type;

  switch (type) {
    case "tag_create": {
      if (!op.tag || typeof op.tag !== "object") return null;
      const tag: NonNullable<DecorationOperation["tag"]> = {
        id: String(op.tag.id || ""),
        name: String(op.tag.name || "").slice(0, 100),
      };
      if (op.tag.color) tag.color = String(op.tag.color).slice(0, 50);
      if (op.tag.createdAt !== undefined) tag.createdAt = op.tag.createdAt;
      if (op.tag.updatedAt !== undefined) tag.updatedAt = op.tag.updatedAt;
      return { opId, type, timestamp, tag };
    }
    case "tag_update": {
      if (!op.tagId || !op.updates || typeof op.updates !== "object") return null;
      const updates: { name?: string; color?: string } = {};
      if (op.updates.name !== undefined) updates.name = String(op.updates.name).slice(0, 100);
      if (op.updates.color !== undefined) updates.color = String(op.updates.color).slice(0, 50);
      return { opId, type, timestamp, tagId: String(op.tagId), updates };
    }
    case "tag_delete":
      return op.tagId ? { opId, type, timestamp, tagId: String(op.tagId) } : null;
    case "session_tag_add":
    case "session_tag_remove":
      return op.sessionId && op.tagId
        ? { opId, type, timestamp, sessionId: String(op.sessionId), tagId: String(op.tagId) }
        : null;
    case "session_tag_clear":
    case "session_color_clear":
      return op.sessionId
        ? { opId, type, timestamp, sessionId: String(op.sessionId) }
        : null;
    case "session_color_set":
      return op.sessionId && typeof op.color === "string"
        ? { opId, type, timestamp, sessionId: String(op.sessionId), color: String(op.color).slice(0, 50) }
        : null;
    case "preferences_snapshot": {
      if (!op.clientId || !op.values || typeof op.values !== "object") return null;
      const safeValues: Record<string, string> = {};
      for (const [k, v] of Object.entries(op.values)) {
        if ((k === "pi-enh-settings-v1" || k.startsWith("pi-enh-plugin-")) && typeof v === "string") {
          safeValues[k] = v;
        }
      }
      return { opId, type, timestamp, clientId: String(op.clientId), values: safeValues };
    }
    default:
      return null;
  }
}

export function collectPreferenceSnapshotValues(
  mainKey = "pi-enh-settings-v1",
): Record<string, string> {
  const values: Record<string, string> = {};
  if (typeof localStorage === "undefined" || !localStorage) return values;
  try {
    const mainSettings = localStorage.getItem(mainKey);
    if (typeof mainSettings === "string") values[mainKey] = mainSettings;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("pi-enh-plugin-")) {
        const val = localStorage.getItem(key);
        if (typeof val === "string") values[key] = val;
      }
    }
  } catch {
    // Ignore storage errors.
  }
  return values;
}

export function applyDecorationOperations(
  baseConfig: DurableStatePayload,
  operations: DecorationOperation[],
  sessionColorIds: Set<string>,
): {
  updatedConfig: DurableStatePayload;
  hasColorChanges: boolean;
  hasTagChanges: boolean;
  tagIdRemap: Map<string, string>;
} {
  const updatedConfig: DurableStatePayload = {
    ...baseConfig,
    sessionColors: { ...(baseConfig?.sessionColors || {}) },
    sessionTagsDefinitions: Array.isArray(baseConfig?.sessionTagsDefinitions)
      ? baseConfig.sessionTagsDefinitions.map((t) => ({ ...t }))
      : [],
    sessionTagMappings:
      baseConfig?.sessionTagMappings &&
      typeof baseConfig.sessionTagMappings === "object" &&
      !Array.isArray(baseConfig.sessionTagMappings)
        ? Object.fromEntries(
            Object.entries(baseConfig.sessionTagMappings).map(([k, v]) => [
              k,
              Array.isArray(v) ? [...v] : [],
            ]),
          )
        : {},
  };

  let hasColorChanges = false;
  let hasTagChanges = false;
  const tagIdRemap = new Map<string, string>();

  for (const op of operations) {
    if (!op || typeof op !== "object") continue;
    if (op.type === "preferences_snapshot") continue;

    if (op.type === "session_color_set") {
      if (op.sessionId && typeof op.color === "string" && sessionColorIds.has(op.color)) {
        updatedConfig.sessionColors![op.sessionId] = op.color;
        hasColorChanges = true;
      }
    } else if (op.type === "session_color_clear") {
      if (op.sessionId && updatedConfig.sessionColors![op.sessionId]) {
        delete updatedConfig.sessionColors![op.sessionId];
        hasColorChanges = true;
      }
    } else if (op.type === "tag_create") {
      if (op.tag && op.tag.id && typeof op.tag.name === "string") {
        const trimmedName = op.tag.name.trim().toLowerCase();
        const existingRemote = updatedConfig.sessionTagsDefinitions!.find(
          (t) => (t?.name || "").trim().toLowerCase() === trimmedName,
        );
        if (existingRemote) {
          tagIdRemap.set(op.tag.id, existingRemote.id);
        } else {
          updatedConfig.sessionTagsDefinitions!.push({ ...op.tag });
        }
        hasTagChanges = true;
      }
    } else if (op.type === "tag_update" && op.tagId) {
      const targetId = tagIdRemap.get(op.tagId) || op.tagId;
      const targetTag = updatedConfig.sessionTagsDefinitions!.find((t) => t.id === targetId);
      if (targetTag && op.updates) {
        if (typeof op.updates.name === "string" && op.updates.name.trim()) {
          targetTag.name = op.updates.name.trim();
        }
        if (typeof op.updates.color === "string" && op.updates.color.trim()) {
          targetTag.color = op.updates.color.trim();
        }
        hasTagChanges = true;
      }
    } else if (op.type === "tag_delete" && op.tagId) {
      const targetId = tagIdRemap.get(op.tagId) || op.tagId;
      const beforeLen = updatedConfig.sessionTagsDefinitions!.length;
      updatedConfig.sessionTagsDefinitions = updatedConfig.sessionTagsDefinitions!.filter(
        (t) => t.id !== targetId,
      );
      if (updatedConfig.sessionTagsDefinitions.length !== beforeLen) hasTagChanges = true;
      for (const sId of Object.keys(updatedConfig.sessionTagMappings!)) {
        const list = updatedConfig.sessionTagMappings![sId];
        if (Array.isArray(list) && list.includes(targetId)) {
          const next = list.filter((id) => id !== targetId);
          if (next.length === 0) delete updatedConfig.sessionTagMappings![sId];
          else updatedConfig.sessionTagMappings![sId] = next;
          hasTagChanges = true;
        }
      }
    } else if (op.type === "session_tag_add" && op.sessionId && op.tagId) {
      const targetId = tagIdRemap.get(op.tagId) || op.tagId;
      if (!updatedConfig.sessionTagsDefinitions!.some((tag) => tag?.id === targetId)) continue;
      const currentList = Array.isArray(updatedConfig.sessionTagMappings![op.sessionId])
        ? [...updatedConfig.sessionTagMappings![op.sessionId]]
        : [];
      if (!currentList.includes(targetId)) {
        currentList.push(targetId);
        updatedConfig.sessionTagMappings![op.sessionId] = currentList;
        hasTagChanges = true;
      }
    } else if (op.type === "session_tag_remove" && op.sessionId && op.tagId) {
      const targetId = tagIdRemap.get(op.tagId) || op.tagId;
      const list = updatedConfig.sessionTagMappings![op.sessionId];
      if (Array.isArray(list)) {
        const filtered = list.filter((id) => id !== targetId);
        if (filtered.length !== list.length) {
          if (filtered.length === 0) delete updatedConfig.sessionTagMappings![op.sessionId];
          else updatedConfig.sessionTagMappings![op.sessionId] = filtered;
          hasTagChanges = true;
        }
      }
    } else if (op.type === "session_tag_clear" && op.sessionId) {
      if (updatedConfig.sessionTagMappings![op.sessionId]) {
        delete updatedConfig.sessionTagMappings![op.sessionId];
        hasTagChanges = true;
      }
    }
  }

  if (!hasColorChanges) {
    if (baseConfig && typeof baseConfig.sessionColors !== "undefined") {
      updatedConfig.sessionColors = baseConfig.sessionColors;
    } else {
      delete updatedConfig.sessionColors;
    }
    if (baseConfig && typeof baseConfig.sessionColorsRevision !== "undefined") {
      updatedConfig.sessionColorsRevision = baseConfig.sessionColorsRevision;
    } else {
      delete updatedConfig.sessionColorsRevision;
    }
  }

  if (!hasTagChanges) {
    if (baseConfig && typeof baseConfig.sessionTagsDefinitions !== "undefined") {
      updatedConfig.sessionTagsDefinitions = baseConfig.sessionTagsDefinitions;
    } else {
      delete updatedConfig.sessionTagsDefinitions;
    }
    if (baseConfig && typeof baseConfig.sessionTagMappings !== "undefined") {
      updatedConfig.sessionTagMappings = baseConfig.sessionTagMappings;
    } else {
      delete updatedConfig.sessionTagMappings;
    }
    if (baseConfig && typeof baseConfig.sessionTagsRevision !== "undefined") {
      updatedConfig.sessionTagsRevision = baseConfig.sessionTagsRevision;
    } else {
      delete updatedConfig.sessionTagsRevision;
    }
  }

  return { updatedConfig, hasColorChanges, hasTagChanges, tagIdRemap };
}

export function resetDurableRetry(): void {
  durableRetryAttempt = 0;
  if (durableRetryTimer) {
    clearTimeout(durableRetryTimer);
    durableRetryTimer = null;
  }
}

export function scheduleDurableStateRetry(env: NativeDecorationsEnv): void {
  if (env.isDisposed?.() || !isDurableStateEnabled()) return;
  if (durableRetryTimer) return;
  if (env.pendingOperations.length === 0) {
    durableRetryAttempt = 0;
    return;
  }
  if (durableRetryAttempt >= DURABLE_RETRY_DELAYS.length) {
    console.warn("[pi-enh] 独立状态重试达上限(30s)，暂停定时轮询，等待网络恢复(online)或用户新操作");
    return;
  }
  const delay = DURABLE_RETRY_DELAYS[Math.min(durableRetryAttempt, DURABLE_RETRY_DELAYS.length - 1)];
  durableRetryAttempt++;
  durableRetryTimer = setTimeout(() => {
    durableRetryTimer = null;
    if (!env.isDisposed?.() && isDurableStateEnabled() && env.pendingOperations.length > 0) {
      void persistDecorationsToServer(env);
    }
  }, delay);
}

export function restorePendingDecorationOperationsFromStorage(env: NativeDecorationsEnv): void {
  if (!isDurableStateEnabled() || typeof localStorage === "undefined" || !localStorage) return;
  try {
    const recovered: DecorationOperation[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(DECORATION_OP_PREFIX)) {
        try {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          let op: DecorationOperation | null = null;
          try {
            op = JSON.parse(raw) as DecorationOperation;
          } catch (jsonErr) {
            console.warn("[pi-enh] 发现损坏的 Outbox 记录(坏JSON)，保全原键不删除:", key, jsonErr);
            continue;
          }
          if (op && typeof op === "object" && op.opId && op.type) {
            recovered.push(op);
            const ts = Number(op.timestamp) || 0;
            if (ts > lastKnownOutboxTimestamp) lastKnownOutboxTimestamp = ts;
          }
        } catch (e) {
          console.warn("[pi-enh] 读取 Outbox 异常，保全原键:", key, e);
        }
      }
    }
    if (recovered.length > 0) {
      recovered.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
      const existingIds = new Set(env.pendingOperations.map((o) => o.opId));
      for (const op of recovered) {
        if (!existingIds.has(op.opId)) {
          env.pendingOperations.push(op);
          existingIds.add(op.opId);
        }
      }
      env.pendingOperations.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
    }
  } catch {
    // Ignore storage errors.
  }
}

export function recordDecorationOperation(
  op: Omit<DecorationOperation, "opId" | "timestamp">,
  env: NativeDecorationsEnv,
): DecorationOperation {
  decorationOpSequence += 1;
  void decorationOpSequence;
  const opId = generateDecorationOpUuid();
  const timestamp = getNextOutboxTimestamp();
  const record: DecorationOperation = { ...op, opId, timestamp };
  if (isDurableStateEnabled() && typeof localStorage !== "undefined" && localStorage) {
    try {
      localStorage.setItem(DECORATION_OP_PREFIX + opId, JSON.stringify(record));
    } catch (e) {
      console.error("[pi-enh] 无法写入本地 Outbox 键:", e);
      notifyDecorationSaveWarning("尚未可靠保存，请勿关闭页面", env.showToast);
    }
  }
  env.pendingOperations.push(record);
  return record;
}

export function queuePreferencesSnapshotIfNeeded(
  env: NativeDecorationsEnv,
  snapshotValues: Record<string, string> | null = null,
): void {
  if (!isDurableStateEnabled()) return;
  if (env.isPluginEnabled && !env.isPluginEnabled("enhancement-settings-archive")) return;
  if (env.hasStoredEnhancementConfigInitially && !env.hasStoredEnhancementConfigInitially()) return;

  const clientId = getOrCreateDecorationClientId();
  const values = snapshotValues || collectPreferenceSnapshotValues(env.enhancementSettingsStorageKey);
  if (Object.keys(values).length === 0) return;
  const serialized = JSON.stringify(values);
  let lastPendingSnapshot: DecorationOperation | null = null;
  for (let i = env.pendingOperations.length - 1; i >= 0; i--) {
    const op = env.pendingOperations[i];
    if (op && op.type === "preferences_snapshot" && op.clientId === clientId) {
      lastPendingSnapshot = op;
      break;
    }
  }
  if (lastPendingSnapshot) {
    if (JSON.stringify(lastPendingSnapshot.values) === serialized) return;
  } else {
    try {
      if (localStorage.getItem("pi-enh-preferences-archived-v1") === serialized) return;
    } catch {
      // Ignore storage error.
    }
  }
  recordDecorationOperation({ type: "preferences_snapshot", clientId, values }, env);
  void persistDecorationsToServer(env);
}

export function applyDurableStateToLocal(
  state: DurableStatePayload,
  env: NativeDecorationsEnv,
): void {
  if (!state || typeof state !== "object") return;
  if (Array.isArray(state.sessionTagsDefinitions)) {
    const rawDefs = state.sessionTagsDefinitions;
    const rawMappings =
      state.sessionTagMappings && typeof state.sessionTagMappings === "object" && !Array.isArray(state.sessionTagMappings)
        ? state.sessionTagMappings
        : {};
    const replayed = env.replayPendingDecorationOperations
      ? env.replayPendingDecorationOperations(rawDefs, rawMappings)
      : { defs: rawDefs, mappings: rawMappings };
    env.writeSessionTagsDefinitions?.(replayed.defs);
    env.writeSessionTagMappings?.(replayed.mappings);
    env.syncSessionTags?.();
  }
  if (state.sessionColors && typeof state.sessionColors === "object" && !Array.isArray(state.sessionColors)) {
    const validRemoteColors = Object.fromEntries(
      Object.entries(state.sessionColors).filter(
        ([sId, c]) => sId && env.sessionColorIds.has(c),
      ),
    );
    for (const op of env.pendingOperations) {
      if (op?.type === "session_color_set" && op.sessionId && op.color && env.sessionColorIds.has(op.color)) {
        validRemoteColors[op.sessionId] = op.color;
      } else if (op?.type === "session_color_clear" && op.sessionId) {
        delete validRemoteColors[op.sessionId];
      }
    }
    env.writeSessionColors?.(validRemoteColors);
    env.syncSessionColorEffects?.();
  }
}

export function applyLocalTagRemap(remap: Map<string, string>, env: NativeDecorationsEnv): void {
  if (!remap || !(remap instanceof Map) || remap.size === 0) return;
  try {
    const defs = env.readSessionTagsDefinitions?.() || [];
    let defsChanged = false;
    for (const tag of defs) {
      if (tag && remap.has(tag.id)) {
        tag.id = remap.get(tag.id)!;
        defsChanged = true;
      }
    }
    if (defsChanged) {
      const seen = new Set<string>();
      const uniqueDefs = [];
      for (const t of defs) {
        if (!seen.has(t.id)) {
          seen.add(t.id);
          uniqueDefs.push(t);
        }
      }
      env.writeSessionTagsDefinitions?.(uniqueDefs);
    }

    const mappings = env.readSessionTagMappings?.() || {};
    let mappingsChanged = false;
    for (const [sId, list] of Object.entries(mappings)) {
      if (Array.isArray(list)) {
        let listModified = false;
        const nextList = list.map((id) => {
          if (remap.has(id)) {
            listModified = true;
            return remap.get(id)!;
          }
          return id;
        });
        if (listModified) {
          mappings[sId] = Array.from(new Set(nextList));
          mappingsChanged = true;
        }
      }
    }
    if (mappingsChanged) env.writeSessionTagMappings?.(mappings);

    for (const op of env.pendingOperations) {
      if (!op) continue;
      if (op.tagId && remap.has(op.tagId)) op.tagId = remap.get(op.tagId);
      if (op.tag?.id && remap.has(op.tag.id)) op.tag.id = remap.get(op.tag.id)!;
    }
  } catch {
    // Ignore storage errors.
  }
}

export async function persistDecorationsToServer(env: NativeDecorationsEnv): Promise<boolean> {
  if (env.isDisposed?.()) return false;
  if (env.pendingOperations.length === 0) return true;
  return new Promise<boolean>((resolve) => {
    pendingPersistResolvers.push(resolve);
    if (pendingPersistTimer) clearTimeout(pendingPersistTimer);
    pendingPersistTimer = setTimeout(() => {
      pendingPersistTimer = null;
      const currentResolvers = pendingPersistResolvers;
      pendingPersistResolvers = [];

      if (isDurableStateEnabled()) {
        durableStateCommitLock = durableStateCommitLock
          .then(async () => {
            if (env.isDisposed?.()) {
              currentResolvers.forEach((r) => r(false));
              return false;
            }
            if (env.pendingOperations.length === 0) {
              currentResolvers.forEach((r) => r(true));
              return true;
            }
            const batchToCommit = env.pendingOperations
              .slice(0, 100)
              .map((op) => JSON.parse(JSON.stringify(op)));
            const sanitizedOperations = batchToCommit
              .map(sanitizeOperationForServer)
              .filter((item): item is DecorationOperation => Boolean(item));
            if (sanitizedOperations.length === 0) {
              currentResolvers.forEach((r) => r(false));
              return false;
            }
            const sentOpIds = sanitizedOperations.map((o) => o.opId);
            try {
              const endpoint = "/api/enhancement-state/operations";
              const fetchFn = env.fetchModelsConfigBounded;
              const fetchRes = fetchFn
                ? await fetchFn(
                    endpoint,
                    {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      credentials: "include",
                      body: JSON.stringify({ operations: sanitizedOperations }),
                      readJson: true,
                    },
                    15000,
                  )
                : await fetch(endpoint, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify({ operations: sanitizedOperations }),
                  }).then(async (resp) => ({ resp, json: await resp.json().catch(() => null) }));
              const resp = fetchRes?.resp;
              const result = fetchRes?.json as Record<string, any> | null;
              if (!resp?.ok || !isValidDurablePostResponse(result, sentOpIds)) {
                scheduleDurableStateRetry(env);
                currentResolvers.forEach((r) => r(false));
                return false;
              }
              resetDurableRetry();
              const ackSet = new Set<string>(result!.acknowledgedOpIds);
              for (const op of sanitizedOperations) {
                if (op.type === "preferences_snapshot" && ackSet.has(op.opId)) {
                  try {
                    localStorage.setItem("pi-enh-preferences-archived-v1", JSON.stringify(op.values));
                  } catch {
                    // Ignore storage error.
                  }
                }
              }
              for (const id of ackSet) {
                try {
                  localStorage?.removeItem(DECORATION_OP_PREFIX + id);
                } catch {
                  // Ignore storage error.
                }
              }
              const remaining = env.pendingOperations.filter((op) => !ackSet.has(op.opId));
              env.pendingOperations.length = 0;
              env.pendingOperations.push(...remaining);

              if (result!.tagIdRemap && typeof result!.tagIdRemap === "object") {
                const remapMap = new Map<string, string>(Object.entries(result!.tagIdRemap));
                if (remapMap.size > 0) applyLocalTagRemap(remapMap, env);
              }
              const respRev = Number(result!.revision) || 0;
              const currentLocalRev = getLocalDurableStateRevision();
              if (respRev >= currentLocalRev) {
                setLocalDurableStateRevision(respRev);
                if (result!.state && typeof result!.state === "object") {
                  applyDurableStateToLocal(result!.state, env);
                }
              }
              if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
                try { window.dispatchEvent(new CustomEvent("pi-enh-durable-state-mutated")); } catch {}
              }
              if (env.pendingOperations.length > 0 && !env.isDisposed?.()) {
                void persistDecorationsToServer(env);
              }
              currentResolvers.forEach((r) => r(true));
              return true;
            } catch {
              scheduleDurableStateRetry(env);
              currentResolvers.forEach((r) => r(false));
              return false;
            }
          })
          .catch(() => {
            scheduleDurableStateRetry(env);
            currentResolvers.forEach((r) => r(false));
            return false;
          });
        return;
      }

      const runLock = env.runWithModelsConfigLock || ((fn: () => Promise<boolean>) => fn());
      void runLock(async () => {
        if (env.isDisposed?.()) {
          currentResolvers.forEach((r) => r(false));
          return false;
        }
        if (env.pendingOperations.length === 0) {
          currentResolvers.forEach((r) => r(true));
          return true;
        }
        const batchToCommit = env.pendingOperations.map((op) =>
          JSON.parse(JSON.stringify(op)),
        ) as DecorationOperation[];
        try {
          const fetchFn = env.fetchModelsConfigBounded;
          if (!fetchFn) {
            currentResolvers.forEach((r) => r(false));
            return false;
          }
          const useMemberState = await isRestrictedMemberClient();
          const endpoint = useMemberState ? "/api/user-ui-state" : "/api/models-config";
          const { resp: getResp, json: data } = await fetchFn(endpoint, {
            cache: "no-store",
            readJson: true,
          });
          const currentConfig =
            getResp?.ok && data && typeof data === "object" && !Array.isArray(data) && (useMemberState || (data as Record<string, unknown>).providers)
              ? (data as DurableStatePayload)
              : null;
          if (!currentConfig || env.isDisposed?.()) {
            currentResolvers.forEach((r) => r(false));
            return false;
          }
          const { updatedConfig, hasColorChanges, hasTagChanges, tagIdRemap } =
            applyDecorationOperations(currentConfig, batchToCommit, env.sessionColorIds);
          const clearBatch = () => {
            const batchIds = new Set(batchToCommit.map((op) => op.opId));
            for (const id of batchIds) {
              try {
                localStorage?.removeItem(DECORATION_OP_PREFIX + id);
              } catch {
                // Ignore storage error.
              }
            }
            const remaining = env.pendingOperations.filter((op) => !batchIds.has(op.opId));
            env.pendingOperations.length = 0;
            env.pendingOperations.push(...remaining);
          };
          if (!hasColorChanges && !hasTagChanges) {
            clearBatch();
            currentResolvers.forEach((r) => r(true));
            return true;
          }
          const now = Date.now();
          const putPayload: DurableStatePayload = useMemberState ? {} : { ...updatedConfig };
          if (useMemberState) {
            if (hasColorChanges) {
              putPayload.sessionColors = updatedConfig.sessionColors ?? {};
              putPayload.sessionColorsRevision = now;
            }
            if (hasTagChanges) {
              putPayload.sessionTagsDefinitions = updatedConfig.sessionTagsDefinitions ?? [];
              putPayload.sessionTagMappings = updatedConfig.sessionTagMappings ?? {};
              putPayload.sessionTagsRevision = now;
            }
          } else {
            if (hasColorChanges) putPayload.sessionColorsRevision = now;
            if (hasTagChanges) putPayload.sessionTagsRevision = now;
          }
          const { resp: putResp } = await fetchFn(endpoint, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(putPayload),
            readJson: false,
          });
          if (!putResp?.ok || env.isDisposed?.()) {
            currentResolvers.forEach((r) => r(false));
            return false;
          }
          clearBatch();
          if (tagIdRemap.size > 0) applyLocalTagRemap(tagIdRemap, env);
          if (hasColorChanges) env.setLocalSessionColorsRevision?.(now);
          if (hasTagChanges) env.setLocalSessionTagsRevision?.(now);
          currentResolvers.forEach((r) => r(true));
          return true;
        } catch {
          currentResolvers.forEach((r) => r(false));
          return false;
        }
      });
    }, 150);
  });
}

export function syncManifestSessionColors(
  force: boolean,
  env: NativeDecorationsEnv,
): Promise<void> {
  if (isDurableStateEnabled()) {
    return env.syncDurableState ? env.syncDurableState(force) : Promise.resolve();
  }
  if (activeColorsSyncPromise) return activeColorsSyncPromise;
  activeColorsSyncPromise = (async () => {
    try {
      const useMemberState = await isRestrictedMemberClient();
      const endpoint = useMemberState ? "/api/user-ui-state" : "/api/models-config";
      const { resp, json } = await fetchSharedModelsConfig(endpoint, { cache: "no-store" });
      if (!resp?.ok) return;
      const data = json as Record<string, any>;
      const remoteColors = data?.sessionColors;
      const remoteRevision = Number(data?.sessionColorsRevision) || 0;
      if (!remoteColors || typeof remoteColors !== "object" || Array.isArray(remoteColors)) {
        return;
      }
      const localRev = env.getLocalSessionColorsRevision?.() ?? 0;
      const localRaw = localStorage.getItem("pi-enh-session-colors-v1");
      const isLocalEmpty = !localRaw || localRaw === "{}";
      if (force || isLocalEmpty || (remoteRevision > 0 && remoteRevision >= localRev)) {
        const validRemoteColors = Object.fromEntries(
          Object.entries(remoteColors).filter(
            ([sessionId, color]) => sessionId && env.sessionColorIds.has(color as string),
          ),
        ) as Record<string, string>;
        for (const op of env.pendingOperations) {
          if (op?.type === "session_color_set" && op.sessionId && op.color && env.sessionColorIds.has(op.color)) {
            validRemoteColors[op.sessionId] = op.color;
          } else if (op?.type === "session_color_clear" && op.sessionId) {
            delete validRemoteColors[op.sessionId];
          }
        }
        env.writeSessionColors?.(validRemoteColors);
        if (remoteRevision > 0) env.setLocalSessionColorsRevision?.(remoteRevision);
        env.syncSessionColorEffects?.();
      }
    } catch {
      // Ignore transient errors.
    } finally {
      activeColorsSyncPromise = null;
    }
  })();
  return activeColorsSyncPromise;
}

export function installNativeDecorationsBridge(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as Record<string, unknown>;
  w.__PI_ENH_NATIVE_DECORATIONS__ = {
    DECORATION_OP_PREFIX,
    generateDecorationOpUuid,
    DURABLE_STATE_REVISION_KEY,
    notifySaveWarning: notifyDecorationSaveWarning,
    scheduleDurableStateRetry,
    resetDurableRetry,
    isValidDurablePostResponse,
    isDurableStateEnabled,
    getLocalDurableStateRevision,
    setLocalDurableStateRevision,
    getOrCreateClientId: getOrCreateDecorationClientId,
    sanitizeOperationForServer,
    collectPreferenceSnapshotValues,
    queuePreferencesSnapshotIfNeeded,
    restorePendingDecorationOperationsFromStorage,
    applyDurableStateToLocal,
    recordDecorationOperation,
    applyDecorationOperations,
    applyLocalTagRemap,
    persistDecorationsToServer,
    syncManifestSessionColors,
  };
  window.dispatchEvent(new Event("pi-enh-native-decorations-ready"));
}
