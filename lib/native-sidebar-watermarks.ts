import { fetchSharedModelsConfig, invalidateSharedModelsConfigCache, stripModelsConfigOverlaysInPlace } from "./shared-models-config-fetch.ts";
import { isRestrictedMemberClient } from "./web-user-client.ts";
import { isEnhancementPluginEnabled } from "./enhancement-preferences-store";

export const UNREAD_SESSION_STORAGE_KEY = "pi-web:unread-session-ids";
export const SESSION_READ_WATERMARKS_STORAGE_KEY = "pi-enh:session-read-watermarks-v1";
export const READ_WATERMARKS_REVISION_STORAGE_KEY = "pi-enh-session-read-watermarks-rev";
export const PINNED_SESSION_STORAGE_KEY = "pi-enh-session-pinned";
export const PINNED_REVISION_STORAGE_KEY = "pi-enh-session-pinned-rev";
export const DEFAULT_WATERMARK_LIMIT = 120;
export const DEFAULT_PERSIST_DEBOUNCE_MS = 1500;

export interface SessionReadWatermark {
  runId?: string;
  messageCount?: number;
  manualUnread: boolean;
  readAt?: number;
  markedAt?: number;
}

export type SessionReadWatermarkMap = Record<string, SessionReadWatermark>;

export interface WatermarkSessionMeta {
  id: string;
  runId?: string;
  messageCount?: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface WatermarksEnvAdapter {
  isPluginEnabled?: (pluginId: string) => boolean;
  isDisposed?: () => boolean;
  runWithLock?: <T>(fn: () => Promise<T>) => Promise<T>;
  fetchImpl?: typeof fetch;
  storage?: StorageLike | null;
  onCompletedRead?: (sessionId: string) => void;
  onSynced?: () => void;
  getPinnedPatch?: (currentConfig: Record<string, unknown>) => {
    pinnedSessions: Array<{ id: string; name: string; pinnedAt: number }>;
    pinnedRevision: number;
  } | null;
}

export interface NativeWatermarksBridgeApi {
  readSessionReadWatermarks: () => SessionReadWatermarkMap;
  writeSessionReadWatermarks: (watermarks: SessionReadWatermarkMap) => void;
  recordSessionReadWatermark: (sessionId: string, meta?: WatermarkSessionMeta | null, hasLoadedSession?: boolean) => boolean;
  recordSessionManualUnread: (sessionId: string) => boolean;
  persistReadWatermarksToServer: (adapter?: WatermarksEnvAdapter) => Promise<boolean>;
  syncManifestReadWatermarks: (force?: boolean, adapter?: WatermarksEnvAdapter) => Promise<void>;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function getLocalReadWatermarksRevision(storage: StorageLike | null | undefined = defaultStorage()): number {
  if (!storage) return 0;
  try {
    return Number(storage.getItem(READ_WATERMARKS_REVISION_STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function setLocalReadWatermarksRevision(rev: number, storage: StorageLike | null | undefined = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(READ_WATERMARKS_REVISION_STORAGE_KEY, String(rev));
  } catch {
    // Best-effort persistence.
  }
}

export function pruneWatermarks(
  watermarks: SessionReadWatermarkMap | null | undefined,
  limit = DEFAULT_WATERMARK_LIMIT,
): SessionReadWatermarkMap {
  if (!watermarks || typeof watermarks !== "object" || Array.isArray(watermarks)) return {};
  const entries = Object.entries(watermarks);
  if (entries.length <= limit) return { ...watermarks };
  entries.sort((a, b) => {
    const timeA = Number(a[1]?.readAt || a[1]?.markedAt || 0);
    const timeB = Number(b[1]?.readAt || b[1]?.markedAt || 0);
    return timeB - timeA;
  });
  const pruned: SessionReadWatermarkMap = {};
  for (const [id, val] of entries.slice(0, limit)) {
    pruned[id] = val;
  }
  return pruned;
}

export function readSessionReadWatermarks(storage: StorageLike | null | undefined = defaultStorage()): SessionReadWatermarkMap {
  if (!storage) return {};
  try {
    const raw = storage.getItem(SESSION_READ_WATERMARKS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as SessionReadWatermarkMap : {};
  } catch {
    return {};
  }
}

export function writeSessionReadWatermarks(
  watermarks: SessionReadWatermarkMap,
  storage: StorageLike | null | undefined = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(SESSION_READ_WATERMARKS_STORAGE_KEY, JSON.stringify(watermarks));
  } catch {
    // Best-effort persistence.
  }
}

export function readLegacyUnreadSessionIds(storage: StorageLike | null | undefined = defaultStorage()): Set<string> {
  if (!storage) return new Set();
  try {
    const raw = storage.getItem(UNREAD_SESSION_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function writeLegacyUnreadSessionIds(
  ids: ReadonlySet<string> | readonly string[],
  storage: StorageLike | null | undefined = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const arr = Array.from(ids);
    if (arr.length === 0 && typeof storage.removeItem === "function") {
      storage.removeItem(UNREAD_SESSION_STORAGE_KEY);
    } else {
      storage.setItem(UNREAD_SESSION_STORAGE_KEY, JSON.stringify(arr));
    }
  } catch {
    // Best-effort persistence.
  }
}

export function recordSessionReadWatermark(
  sessionId: string,
  meta: WatermarkSessionMeta | null | undefined = null,
  options: {
    hasLoadedSession?: boolean;
    storage?: StorageLike | null;
    now?: number;
  } = {},
): boolean {
  if (!sessionId) return false;
  const hasValidMeta = Boolean(meta && (meta.runId || meta.messageCount));
  if (!options.hasLoadedSession && !hasValidMeta) return false;

  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  const watermarks = readSessionReadWatermarks(storage);
  const existing = watermarks[sessionId];
  const newRunId = String(meta?.runId || "");
  const newMessageCount = Number(meta?.messageCount || 0);

  if (
    existing
    && existing.manualUnread === false
    && String(existing.runId || "") === newRunId
    && Number(existing.messageCount || 0) === newMessageCount
  ) {
    return false;
  }

  watermarks[sessionId] = {
    runId: newRunId,
    messageCount: newMessageCount,
    manualUnread: false,
    readAt: typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now(),
  };
  writeSessionReadWatermarks(watermarks, storage);
  return true;
}

export function recordSessionManualUnread(
  sessionId: string,
  options: {
    storage?: StorageLike | null;
    now?: number;
  } = {},
): boolean {
  if (!sessionId) return false;
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  const watermarks = readSessionReadWatermarks(storage);
  const existing = watermarks[sessionId];
  if (existing && existing.manualUnread === true) return false;

  watermarks[sessionId] = {
    ...(existing || {}),
    manualUnread: true,
    markedAt: typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now(),
  };
  writeSessionReadWatermarks(watermarks, storage);
  return true;
}

export function mergeRemoteSessionReadWatermarks(
  localWatermarks: SessionReadWatermarkMap,
  remoteWatermarks: Record<string, unknown>,
): {
  watermarks: SessionReadWatermarkMap;
  changed: boolean;
  readSessionIds: string[];
} {
  const merged: SessionReadWatermarkMap = { ...localWatermarks };
  let changed = false;
  const readSessionIds: string[] = [];

  for (const [sId, rawWm] of Object.entries(remoteWatermarks)) {
    if (!sId || !rawWm || typeof rawWm !== "object" || Array.isArray(rawWm)) continue;
    const rWm = rawWm as Partial<SessionReadWatermark>;
    const lWm = merged[sId];
    if (!lWm) {
      merged[sId] = {
        ...rWm,
        manualUnread: Boolean(rWm.manualUnread),
      };
      changed = true;
    } else {
      const rTime = Number(rWm.readAt || rWm.markedAt || 0);
      const lTime = Number(lWm.readAt || lWm.markedAt || 0);
      if (rTime > lTime || (Boolean(rWm.manualUnread) !== Boolean(lWm.manualUnread) && rTime >= lTime)) {
        merged[sId] = {
          ...lWm,
          ...rWm,
          manualUnread: Boolean(rWm.manualUnread),
        };
        changed = true;
      }
    }
    if (!rWm.manualUnread) {
      readSessionIds.push(sId);
    }
  }

  return { watermarks: merged, changed, readSessionIds };
}

function defaultPinnedPatch(
  currentConfig: Record<string, unknown>,
  storage: StorageLike | null,
  now: number,
): { pinnedSessions: Array<{ id: string; name: string; pinnedAt: number }>; pinnedRevision: number } | null {
  if (!storage) return null;
  try {
    const rawPinned = storage.getItem(PINNED_SESSION_STORAGE_KEY);
    if (!rawPinned) return null;
    const parsedPinned = JSON.parse(rawPinned);
    if (!Array.isArray(parsedPinned)) return null;
    const localPinnedRev = Number(storage.getItem(PINNED_REVISION_STORAGE_KEY)) || 0;
    const serverPinnedRev = Number(currentConfig.pinnedRevision) || 0;
    if (localPinnedRev < serverPinnedRev) return null;
    const ids = parsedPinned.filter((id): id is string => typeof id === "string" && id.length > 0);
    return {
      pinnedSessions: ids.map((id) => ({ id, name: "", pinnedAt: now })),
      pinnedRevision: Math.max(localPinnedRev, serverPinnedRev),
    };
  } catch {
    return null;
  }
}

export function createSidebarWatermarksSync(options: {
  debounceMs?: number;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  defaultAdapter?: WatermarksEnvAdapter;
} = {}) {
  const debounceMs = options.debounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS;
  const nowFn = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;

  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingResolvers: Array<(ok: boolean) => void> = [];
  let activeSyncPromise: Promise<void> | null = null;
  let defaultLockChain: Promise<unknown> = Promise.resolve();
  let registeredAdapter: WatermarksEnvAdapter = options.defaultAdapter ?? {};

  function setEnvAdapter(adapter: WatermarksEnvAdapter): void {
    registeredAdapter = { ...registeredAdapter, ...adapter };
  }

  function resolveAdapter(override?: WatermarksEnvAdapter): WatermarksEnvAdapter {
    return override ? { ...registeredAdapter, ...override } : registeredAdapter;
  }

  function runSerialized<T>(adapter: WatermarksEnvAdapter, work: () => Promise<T>): Promise<T> {
    if (typeof adapter.runWithLock === "function") {
      return adapter.runWithLock(work);
    }
    const next = defaultLockChain.then(work, work);
    defaultLockChain = next.catch(() => {});
    return next;
  }

  function persistReadWatermarksToServer(override?: WatermarksEnvAdapter): Promise<boolean> {
    const adapter = resolveAdapter(override);
    const pluginCheck = adapter.isPluginEnabled ?? ((id: string) => isEnhancementPluginEnabled(id));
    if (!pluginCheck("session-pin-archive")) {
      return Promise.resolve(false);
    }

    return new Promise((resolve) => {
      pendingResolvers.push(resolve);
      if (pendingTimer) {
        clearTimer(pendingTimer);
      }
      pendingTimer = setTimer(() => {
        pendingTimer = null;
        const resolvers = pendingResolvers;
        pendingResolvers = [];
        const currentAdapter = resolveAdapter(override);

        void runSerialized(currentAdapter, async () => {
          if (currentAdapter.isDisposed?.()) {
            resolvers.forEach((r) => r(false));
            return false;
          }
          const activeFetch = currentAdapter.fetchImpl
            ?? (typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch.bind(window) : (typeof fetch === "function" ? fetch : null));
          if (!activeFetch) {
            resolvers.forEach((r) => r(false));
            return false;
          }
          const storage = currentAdapter.storage !== undefined ? currentAdapter.storage : defaultStorage();
          try {
            const useMemberState = await isRestrictedMemberClient();
            const endpoint = useMemberState ? "/api/user-ui-state" : "/api/models-config";
            let currentConfig: Record<string, unknown> | null = null;
            try {
              const { resp: getResp, json: data } = await fetchSharedModelsConfig(endpoint, { cache: "no-store" }, activeFetch);
              if (getResp?.ok) {
                const rec = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
                if (rec && (useMemberState || ("providers" in rec && rec.providers && typeof rec.providers === "object"))) {
                  currentConfig = rec;
                }
              }
            } catch {
              // Network failure is fail-closed; keep local watermarks untouched.
            }

            if (!currentConfig || currentAdapter.isDisposed?.()) {
              resolvers.forEach((r) => r(false));
              return false;
            }

            const localWatermarks = pruneWatermarks(readSessionReadWatermarks(storage), DEFAULT_WATERMARK_LIMIT);
            const serverRev = Number(currentConfig.sessionReadWatermarksRevision) || 0;
            const now = nowFn();
            const revision = Math.max(now, serverRev + 1, getLocalReadWatermarksRevision(storage) + 1);
            setLocalReadWatermarksRevision(revision, storage);

            const putPayload: Record<string, unknown> = useMemberState
              ? {
                  sessionReadWatermarks: localWatermarks,
                  sessionReadWatermarksRevision: revision,
                }
              : {
                  ...currentConfig,
                  sessionReadWatermarks: localWatermarks,
                  sessionReadWatermarksRevision: revision,
                };
            // Watermark writes only own sessionReadWatermarks (+ explicit pinnedPatch below); strip archive/decorator/shortcut overlays.
            stripModelsConfigOverlaysInPlace(putPayload);
            delete putPayload.quickShortcuts;
            delete putPayload.shortcutsRevision;
            delete putPayload.pinnedSessions;
            delete putPayload.pinnedRevision;

            const pinnedPatch = currentAdapter.getPinnedPatch
              ? currentAdapter.getPinnedPatch(currentConfig)
              : defaultPinnedPatch(currentConfig, storage, now);
            if (pinnedPatch) {
              putPayload.pinnedSessions = pinnedPatch.pinnedSessions;
              putPayload.pinnedRevision = pinnedPatch.pinnedRevision;
            }

            invalidateSharedModelsConfigCache(endpoint);
            const putResp = await activeFetch(endpoint, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(putPayload),
            });
            invalidateSharedModelsConfigCache(endpoint);
            const ok = Boolean(putResp?.ok) && !currentAdapter.isDisposed?.();
            resolvers.forEach((r) => r(ok));
            return ok;
          } catch {
            resolvers.forEach((r) => r(false));
            return false;
          }
        });
      }, debounceMs);
    });
  }

  function syncManifestReadWatermarks(force = false, override?: WatermarksEnvAdapter): Promise<void> {
    if (activeSyncPromise) return activeSyncPromise;
    const adapter = resolveAdapter(override);
    activeSyncPromise = (async () => {
      try {
        const activeFetch = adapter.fetchImpl
          ?? (typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch.bind(window) : (typeof fetch === "function" ? fetch : null));
        if (!activeFetch) return;

        let remoteData: Record<string, unknown> | null = null;
        try {
          const useMemberState = await isRestrictedMemberClient();
          const endpoint = useMemberState ? "/api/user-ui-state" : "/api/models-config";
          const { resp, json: parsed } = await fetchSharedModelsConfig(endpoint, { cache: "no-store" }, activeFetch);
          if (resp?.ok) {
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              remoteData = parsed as Record<string, unknown>;
            }
          }
        } catch {
          // Ignore transient network errors.
        }

        if (!remoteData || !("sessionReadWatermarks" in remoteData)) {
          return;
        }

        const storage = adapter.storage !== undefined ? adapter.storage : defaultStorage();
        const remoteRev = Number(remoteData.sessionReadWatermarksRevision) || 0;
        const localRev = getLocalReadWatermarksRevision(storage);

        if (remoteRev > localRev || force) {
          const remoteWatermarks = remoteData.sessionReadWatermarks && typeof remoteData.sessionReadWatermarks === "object" && !Array.isArray(remoteData.sessionReadWatermarks)
            ? remoteData.sessionReadWatermarks as Record<string, unknown>
            : {};

          const localWatermarks = readSessionReadWatermarks(storage);
          const { watermarks, changed, readSessionIds } = mergeRemoteSessionReadWatermarks(localWatermarks, remoteWatermarks);

          if (changed) {
            writeSessionReadWatermarks(watermarks, storage);
          }

          const nextRev = Math.max(remoteRev, localRev);
          if (nextRev > 0) {
            setLocalReadWatermarksRevision(nextRev, storage);
          }

          if (adapter.onCompletedRead) {
            for (const sId of readSessionIds) {
              adapter.onCompletedRead(sId);
            }
          }
          adapter.onSynced?.();
        }
      } catch {
        // Never throw from background watermark sync.
      } finally {
        activeSyncPromise = null;
      }
    })();
    return activeSyncPromise;
  }

  return {
    setEnvAdapter,
    persistReadWatermarksToServer,
    syncManifestReadWatermarks,
    dispose() {
      if (pendingTimer) {
        clearTimer(pendingTimer);
        pendingTimer = null;
      }
      const resolvers = pendingResolvers;
      pendingResolvers = [];
      resolvers.forEach((r) => r(false));
    },
  };
}

const defaultWatermarksSync = createSidebarWatermarksSync();

export const persistReadWatermarksToServer = (adapter?: WatermarksEnvAdapter) =>
  defaultWatermarksSync.persistReadWatermarksToServer(adapter);

export const syncManifestReadWatermarks = (force = false, adapter?: WatermarksEnvAdapter) =>
  defaultWatermarksSync.syncManifestReadWatermarks(force, adapter);

export const setSidebarWatermarksEnvAdapter = (adapter: WatermarksEnvAdapter) =>
  defaultWatermarksSync.setEnvAdapter(adapter);

export function registerNativeWatermarksBridge(
  targetWindow: (Window & Record<string, unknown>) | undefined = typeof window !== "undefined" ? window as unknown as Window & Record<string, unknown> : undefined,
): () => void {
  if (!targetWindow) return () => {};
  const api: NativeWatermarksBridgeApi = {
    readSessionReadWatermarks: () => readSessionReadWatermarks(),
    writeSessionReadWatermarks: (watermarks) => writeSessionReadWatermarks(watermarks),
    recordSessionReadWatermark: (sessionId, meta, hasLoadedSession = false) =>
      recordSessionReadWatermark(sessionId, meta, { hasLoadedSession }),
    recordSessionManualUnread: (sessionId) => recordSessionManualUnread(sessionId),
    persistReadWatermarksToServer: (adapter) => persistReadWatermarksToServer(adapter),
    syncManifestReadWatermarks: (force, adapter) => syncManifestReadWatermarks(force, adapter),
  };
  targetWindow.__PI_ENH_NATIVE_WATERMARKS__ = api;
  return () => {
    if (targetWindow.__PI_ENH_NATIVE_WATERMARKS__ === api) {
      delete targetWindow.__PI_ENH_NATIVE_WATERMARKS__;
    }
  };
}