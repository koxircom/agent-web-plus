import { fetchSharedModelsConfig } from "./shared-models-config-fetch.ts";
import { isRestrictedMemberClient } from "./web-user-client.ts";
export interface ArchiveEntryRecord {
  id: string;
  name?: string;
  cwd?: string;
  archivedAt?: number;
}

export interface ArchiveFreshState {
  invalid?: boolean;
  error?: string;
  generation?: number;
  legacy: { blocked?: boolean };
  operations: Array<{ sessionId?: string; entry?: ArchiveEntryRecord }>;
  base: { entries: ArchiveEntryRecord[] } | null;
  snapshot: { exists?: boolean; entries: ArchiveEntryRecord[] };
}

export interface ArchiveStateEngineDeps {
  isDisposed: () => boolean;
  isLoginPage?: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  getPluginSetting: (featureId: string, key: string) => unknown;
  setPluginSetting: (featureId: string, key: string, value: unknown) => unknown;
  knownSessionsMap: Map<string, Record<string, unknown>>;
  knownSessionTitles: Map<string, string>;
  computeSessionTitle: (session: Record<string, unknown>) => string;
  readArchiveStateFresh: () => Promise<ArchiveFreshState>;
  writeStoredArchivedEntries: (entries: ArchiveEntryRecord[], expectedGeneration?: number) => Promise<boolean>;
  readStoredArchivedEntries: () => ArchiveEntryRecord[];
  commitArchiveSnapshotAndBase: (
    expectedGeneration: number | undefined,
    entries: ArchiveEntryRecord[],
    baseEntries: ArchiveEntryRecord[],
    revision: number,
  ) => Promise<{ ok: boolean }>;
  readArchiveServerSnapshot: () => Promise<{ entries: ArchiveEntryRecord[]; revision: number }>;
  reconcileArchiveSnapshots: (
    baseEntries: ArchiveEntryRecord[],
    localEntries: ArchiveEntryRecord[],
    remoteEntries: ArchiveEntryRecord[],
  ) => { status: string; entries: ArchiveEntryRecord[]; conflicts?: unknown[]; pending?: Array<{ id: string }> };
  normalizeArchivedEntry: (item: unknown) => ArchiveEntryRecord | null;
  archiveEntryMap: (entries: ArchiveEntryRecord[]) => Map<string, ArchiveEntryRecord> | null;
  archiveRecordEqual: (left: ArchiveEntryRecord | null, right: ArchiveEntryRecord | null) => boolean;
  setArchiveSyncStatus: (status: string, details?: Record<string, unknown>) => void;
  refreshArchiveIntentView: () => void;
  performArchiveIntentMutation: (specs: Array<{ id: string; action: string; entry: ArchiveEntryRecord | null }>) => Promise<{ ok: boolean; count?: number; error?: string }>;
  getLocalArchivedRevision: () => number;
  setLocalArchivedRevision: (rev: number, expectedGeneration?: number) => Promise<void>;
  readStoredSessionIds: (key: string) => Set<string>;
  writeStoredSessionIds: (key: string, ids: Set<string> | string[]) => void;
  getPinnedStorageKey: () => string;
  getArchivedStorageKey: () => string;
  getCrossDeviceSyncChannel?: () => BroadcastChannel | null | undefined;
  runWithModelsConfigLock: <T>(task: () => Promise<T>) => Promise<T>;
  fetchModelsConfigBounded: (url: string, options?: RequestInit & { readJson?: boolean }, timeoutMs?: number) => Promise<{ resp: Response; json: unknown }>;
  requestSessionListRefresh: (loading?: boolean, force?: boolean) => void;
  reconcileUnreadSessions: () => void;
  isSessionRecentlyArchived: (sessionId: string) => boolean;
  getLatestKnownSessionGroups: () => unknown[] | null;
  processSessionGroups: (groups: unknown[]) => unknown;
  syncSessionSectionHeaders: () => void;
  renderArchivedPanel: (panel: Element, nav: Element | null) => void;
  showToast?: (message: string, icon?: unknown, duration?: number) => void;
  sessionArchiveIcon?: unknown;
}

const PINNED_REVISION_STORAGE_KEY = "pi-enh-session-pinned-rev";
const DEFAULT_RETENTION_DAYS = 60;

let hasPendingArchivedPush = false;
let archivedPersistSeq = 0;
let archivedPersistFailures = 0;
let pendingPersistArchivedTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPersistArchivedResolvers: Array<(ok: boolean) => void> = [];
let latestArchivedEntriesToPersist: ArchiveEntryRecord[] | null = null;
let isSyncingArchivedTitles = false;
let activeArchivedSyncPromise: Promise<void> | null = null;
let pendingPersistPinnedTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPersistPinnedResolvers: Array<(ok: boolean) => void> = [];
let latestPinnedIdsToPersist: string[] | null = null;
let activePinnedSyncPromise: Promise<void> | null = null;

export function resetArchiveStateEngineForTest(): void {
  hasPendingArchivedPush = false;
  archivedPersistSeq = 0;
  archivedPersistFailures = 0;
  if (pendingPersistArchivedTimer) { clearTimeout(pendingPersistArchivedTimer); pendingPersistArchivedTimer = null; }
  pendingPersistArchivedResolvers = [];
  latestArchivedEntriesToPersist = null;
  isSyncingArchivedTitles = false;
  activeArchivedSyncPromise = null;
  if (pendingPersistPinnedTimer) { clearTimeout(pendingPersistPinnedTimer); pendingPersistPinnedTimer = null; }
  pendingPersistPinnedResolvers = [];
  latestPinnedIdsToPersist = null;
  activePinnedSyncPromise = null;
}

function getWinRecord(): Record<string, unknown> {
  return typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : {};
}

export function archiveSnapshotMapsEqual(
  left: ArchiveEntryRecord[] | null | undefined,
  right: ArchiveEntryRecord[] | null | undefined,
  deps: Pick<ArchiveStateEngineDeps, "archiveEntryMap" | "archiveRecordEqual">,
): boolean {
  const a = deps.archiveEntryMap(left || []);
  const b = deps.archiveEntryMap(right || []);
  return Boolean(a && b && a.size === b.size && [...a].every(([id, entry]) => deps.archiveRecordEqual(entry, b.get(id) || null)));
}

export async function persistArchiveSnapshotConditionally(
  entriesToPersist: ArchiveEntryRecord[] | undefined,
  deps: ArchiveStateEngineDeps,
): Promise<boolean> {
  if (deps.isDisposed()) return false;
  const localState = await deps.readArchiveStateFresh();
  if (localState.invalid || localState.legacy.blocked || localState.operations.length) {
    deps.setArchiveSyncStatus(localState.legacy?.blocked ? "conflict" : "unverified", {
      reason: "archive-state-unavailable-or-pending",
      readOnly: true,
    });
    return false;
  }
  const desired = Array.isArray(entriesToPersist)
    ? entriesToPersist.map(deps.normalizeArchivedEntry).filter((x): x is ArchiveEntryRecord => Boolean(x))
    : localState.snapshot.entries;
  if (!archiveSnapshotMapsEqual(desired, localState.snapshot.entries, deps)) {
    deps.setArchiveSyncStatus("conflict", { reason: "stale-local-snapshot", readOnly: true });
    return false;
  }
  let remote: { entries: ArchiveEntryRecord[]; revision: number };
  try {
    remote = await deps.readArchiveServerSnapshot();
  } catch (error) {
    deps.setArchiveSyncStatus("unverified", { reason: "read-failed" });
    console.error("[pi-enh] 读取归档状态失败，保留本地意图:", (error as Error)?.message || error);
    return false;
  }
  const win = getWinRecord();
  if (!localState.base) {
    if ((!localState.snapshot.exists || archiveSnapshotMapsEqual(localState.snapshot.entries, remote.entries, deps))
      && archiveSnapshotMapsEqual(desired, remote.entries, deps)) {
      const result = await deps.commitArchiveSnapshotAndBase(localState.generation, localState.snapshot.entries, remote.entries, remote.revision);
      if (!result.ok) {
        deps.setArchiveSyncStatus("conflict", { reason: "local-generation-changed", readOnly: true });
        return false;
      }
      deps.setArchiveSyncStatus("clean", { revision: remote.revision });
      return true;
    }
    win.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__ = remote.entries;
    deps.setArchiveSyncStatus("unverified", { reason: "missing-base", readOnly: true });
    console.warn("[pi-enh] 缺少可信归档基线，保留本地意图且不提交");
    return false;
  }
  const reconciliation = deps.reconcileArchiveSnapshots(localState.base.entries, desired, remote.entries);
  if (reconciliation.status !== "clean") {
    win.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__ = remote.entries;
    deps.setArchiveSyncStatus(reconciliation.status, { conflicts: reconciliation.conflicts || [], readOnly: true });
    console.warn("[pi-enh] 归档意图需人工重新发起，旧快照未提交");
    return false;
  }
  const result = await deps.commitArchiveSnapshotAndBase(localState.generation, localState.snapshot.entries, remote.entries, remote.revision);
  if (!result.ok) {
    deps.setArchiveSyncStatus("conflict", { reason: "local-generation-changed", readOnly: true });
    return false;
  }
  deps.setArchiveSyncStatus("clean", { revision: remote.revision });
  return true;
}

export function persistArchivedSessionsToServer(
  entriesToPersist: ArchiveEntryRecord[] | undefined,
  _customRevision: number | undefined,
  immediate = false,
  automatic = false,
  deps: ArchiveStateEngineDeps,
): Promise<boolean> {
  if (deps.isDisposed()) return Promise.resolve(false);
  latestArchivedEntriesToPersist = Array.isArray(entriesToPersist) ? entriesToPersist : deps.readStoredArchivedEntries();
  hasPendingArchivedPush = true;
  archivedPersistSeq++;
  if (!automatic) archivedPersistFailures = 0;

  return new Promise((resolve) => {
    pendingPersistArchivedResolvers.push(resolve);
    const triggerPersist = () => {
      if (pendingPersistArchivedTimer) {
        clearTimeout(pendingPersistArchivedTimer);
        pendingPersistArchivedTimer = null;
      }
      const resolvers = pendingPersistArchivedResolvers;
      pendingPersistArchivedResolvers = [];
      const latestEntries = latestArchivedEntriesToPersist || deps.readStoredArchivedEntries();
      persistArchiveSnapshotConditionally(latestEntries, deps).then((ok) => {
        if (ok) archivedPersistFailures = 0;
        resolvers.forEach((resolver) => resolver(ok));
      }).catch((error) => {
        archivedPersistFailures += 1;
        console.error("[pi-enh] 归档条件写入失败，保留本地意图:", error?.message || error);
        resolvers.forEach((resolver) => resolver(false));
      });
    };

    if (immediate) triggerPersist();
    else {
      if (pendingPersistArchivedTimer) clearTimeout(pendingPersistArchivedTimer);
      pendingPersistArchivedTimer = setTimeout(triggerPersist, 150);
    }
  });
}

export async function syncArchivedTitles(deps: ArchiveStateEngineDeps): Promise<void> {
  if (deps.isLoginPage?.() || isSyncingArchivedTitles) return;
  isSyncingArchivedTitles = true;
  try {
    const initialState = await deps.readArchiveStateFresh();
    if (initialState.invalid || initialState.legacy.blocked || initialState.operations.length) return;
    const res = await fetch("/api/sessions", { cache: "no-store" });
    if (!res?.ok) return;
    const data = await res.json();
    const sessions = Array.isArray(data?.sessions) ? (data.sessions as Array<Record<string, unknown>>) : [];
    for (const session of sessions) {
      const id = typeof session?.id === "string" ? session.id : "";
      if (!id) continue;
      deps.knownSessionsMap.set(id, session);
      deps.knownSessionTitles.set(id, deps.computeSessionTitle(session));
    }

    const entries = initialState.snapshot.entries.map((entry) => ({ ...entry }));
    let updated = false;
    for (const entry of entries) {
      const found = sessions.find((session) => session.id === entry.id);
      if (!found) continue;
      const freshTitle = deps.computeSessionTitle(found);
      if (entry.name !== freshTitle || entry.name === entry.id || !entry.name) {
        entry.name = freshTitle;
        updated = true;
      }
      if (typeof found.cwd === "string" && found.cwd && !entry.cwd) {
        entry.cwd = found.cwd;
        updated = true;
      }
    }
    if (updated) {
      const saved = await deps.writeStoredArchivedEntries(entries, initialState.generation);
      if (!saved) {
        deps.setArchiveSyncStatus("conflict", { reason: "title-refresh-generation-changed", readOnly: true });
        return;
      }
      void persistArchivedSessionsToServer(entries, undefined, false, false, deps);
      if (typeof document !== "undefined") {
        const panel = document.querySelector(".pi-enh-archived-panel");
        const nav = document.querySelector(".settings-section-tabs");
        if (panel && (panel as HTMLElement).style.display !== "none") deps.renderArchivedPanel(panel, nav);
      }
    }
  } catch {
    deps.setArchiveSyncStatus("unverified", { reason: "title-refresh-failed", readOnly: true });
  } finally {
    isSyncingArchivedTitles = false;
  }
}

export function syncManifestArchivedEntries(force = false, deps: ArchiveStateEngineDeps): Promise<void> {
  if (activeArchivedSyncPromise) return activeArchivedSyncPromise;
  const win = getWinRecord();
  activeArchivedSyncPromise = (async () => {
    const local = await deps.readArchiveStateFresh();
    if (local.invalid || local.legacy.blocked) {
      deps.setArchiveSyncStatus("unverified", { reason: "archive-store-blocked", readOnly: true });
      win.__PI_ENH_ARCHIVED_MANIFEST__ = deps.readStoredArchivedEntries();
      return;
    }
    if (local.operations.length) {
      deps.setArchiveSyncStatus("pending", {
        ids: local.operations.map((operation) => operation.sessionId),
        readOnly: true,
      });
      win.__PI_ENH_ARCHIVED_MANIFEST__ = deps.readStoredArchivedEntries();
      return;
    }

    try {
      const remote = await deps.readArchiveServerSnapshot();
      if (!local.base) {
        if (!local.snapshot.exists) {
          if (!remote.entries.length) {
            let staticManifest: ArchiveEntryRecord[] = [];
            if (Array.isArray(win.__PI_ENH_ARCHIVED_MANIFEST__)) {
              staticManifest = win.__PI_ENH_ARCHIVED_MANIFEST__.map(deps.normalizeArchivedEntry).filter((x): x is ArchiveEntryRecord => Boolean(x));
            } else if (!(await isRestrictedMemberClient())) {
              try {
                const response = await fetch("/pi-archived-manifest.json?v=" + Date.now(), { cache: "no-store" });
                if (response?.ok) {
                  const data = await response.json();
                  if (Array.isArray(data)) {
                    staticManifest = data.map(deps.normalizeArchivedEntry).filter((x): x is ArchiveEntryRecord => Boolean(x));
                  }
                }
              } catch (error) {
                console.warn("[pi-enh] 读取静态归档清单失败:", (error as Error)?.message || error);
              }
            }
            if (staticManifest.length) {
              const saved = await deps.writeStoredArchivedEntries(staticManifest, local.generation);
              if (!saved) {
                deps.setArchiveSyncStatus("conflict", { reason: "local-generation-changed", readOnly: true });
                return;
              }
              win.__PI_ENH_ARCHIVED_MANIFEST__ = deps.readStoredArchivedEntries();
              deps.setArchiveSyncStatus("unverified", { reason: "static-manifest", readOnly: true });
              deps.refreshArchiveIntentView();
              return;
            }
          }
          const result = await deps.commitArchiveSnapshotAndBase(local.generation, remote.entries, remote.entries, remote.revision);
          if (!result.ok) {
            deps.setArchiveSyncStatus("conflict", { reason: "local-generation-changed", readOnly: true });
            return;
          }
          win.__PI_ENH_ARCHIVED_MANIFEST__ = deps.readStoredArchivedEntries();
          hasPendingArchivedPush = false;
          deps.setArchiveSyncStatus("clean", { revision: remote.revision });
          deps.refreshArchiveIntentView();
          return;
        }
        if (archiveSnapshotMapsEqual(local.snapshot.entries, remote.entries, deps)) {
          const result = await deps.commitArchiveSnapshotAndBase(local.generation, local.snapshot.entries, remote.entries, remote.revision);
          if (!result.ok) {
            deps.setArchiveSyncStatus("conflict", { reason: "local-generation-changed", readOnly: true });
            return;
          }
          win.__PI_ENH_ARCHIVE_MANIFEST__ = local.snapshot.entries;
          deps.setArchiveSyncStatus("clean", { revision: remote.revision });
          return;
        }
        deps.setArchiveSyncStatus("unverified", {
          reason: "missing-base",
          readOnly: true,
          localIds: local.snapshot.entries.map((entry) => entry.id),
          remoteIds: remote.entries.map((entry) => entry.id),
        });
        win.__PI_ENH_ARCHIVED_MANIFEST__ = local.snapshot.entries;
        console.warn("[pi-enh] 无可信归档基线且本地与服务端不同；保留本地意图，不覆盖任一侧");
        return;
      }

      const reconciliation = deps.reconcileArchiveSnapshots(local.base.entries, local.snapshot.entries, remote.entries);
      if (reconciliation.status === "unverified") {
        deps.setArchiveSyncStatus("unverified", { reason: "snapshot-invalid", readOnly: true });
        win.__PI_ENH_ARCHIVED_MANIFEST__ = local.snapshot.entries;
        return;
      }
      if (reconciliation.status === "conflict") {
        deps.setArchiveSyncStatus("conflict", { conflicts: reconciliation.conflicts, readOnly: true });
        win.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__ = remote.entries;
        win.__PI_ENH_ARCHIVED_MANIFEST__ = local.snapshot.entries;
        console.warn("[pi-enh] 归档状态冲突；本地意图和服务端快照均保留，未重放");
        return;
      }

      const result = await deps.commitArchiveSnapshotAndBase(local.generation, reconciliation.entries, remote.entries, remote.revision);
      if (!result.ok) {
        deps.setArchiveSyncStatus("conflict", { reason: "local-generation-changed", readOnly: true });
        win.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__ = remote.entries;
        return;
      }
      win.__PI_ENH_ARCHIVED_MANIFEST__ = reconciliation.entries;
      hasPendingArchivedPush = false;
      deps.setArchiveSyncStatus(reconciliation.status, {
        revision: remote.revision,
        pendingIds: (reconciliation.pending || []).map((operation) => operation.id),
        readOnly: true,
      });
      if (force || !archiveSnapshotMapsEqual(local.snapshot.entries, reconciliation.entries, deps)) deps.refreshArchiveIntentView();
    } catch (error) {
      deps.setArchiveSyncStatus("unverified", { reason: "read-failed", readOnly: true });
      console.error("[pi-enh] 归档同步读取失败；保留本地状态:", (error as Error)?.message || error);
    }
  })().finally(() => {
    activeArchivedSyncPromise = null;
  });
  return activeArchivedSyncPromise;
}

export function readManifestPinnedIds(): string[] {
  let manifestList: unknown = Array.isArray(getWinRecord().__PI_ENH_PINNED_MANIFEST__) ? getWinRecord().__PI_ENH_PINNED_MANIFEST__ : [];
  if (!Array.isArray(manifestList) && manifestList && typeof manifestList === "object") {
    const rec = manifestList as Record<string, unknown>;
    if (Array.isArray(rec.pinned)) manifestList = rec.pinned;
    else if (Array.isArray(rec.sessions)) manifestList = rec.sessions;
  }
  if (!Array.isArray(manifestList)) return [];
  const ids: string[] = [];
  for (const item of manifestList) {
    if (typeof item === "string" && item.trim()) ids.push(item.trim());
    else if (item && typeof item === "object" && typeof (item as Record<string, unknown>).id === "string") {
      const id = ((item as Record<string, string>).id).trim();
      if (id) ids.push(id);
    }
  }
  return ids;
}

export function getLocalPinnedRevision(): number {
  try { return Number(localStorage.getItem(PINNED_REVISION_STORAGE_KEY)) || 0; } catch { return 0; }
}

export function setLocalPinnedRevision(rev: number): void {
  try { localStorage.setItem(PINNED_REVISION_STORAGE_KEY, String(rev)); } catch {}
}

export async function persistPinnedSessionsToServer(pinnedIdsSet: Set<string> | undefined, deps: ArchiveStateEngineDeps): Promise<boolean> {
  if (deps.isDisposed()) return false;
  const ids = Array.from(pinnedIdsSet || deps.readStoredSessionIds(deps.getPinnedStorageKey()));
  latestPinnedIdsToPersist = ids;
  if (pinnedIdsSet) deps.writeStoredSessionIds(deps.getPinnedStorageKey(), ids);
  const revision = Date.now();
  setLocalPinnedRevision(revision);

  try {
    deps.getCrossDeviceSyncChannel?.()?.postMessage({
      type: "pinned_sessions_updated",
      pinnedIds: ids,
      revision,
      at: Date.now(),
    });
  } catch {}

  return new Promise((resolve) => {
    pendingPersistPinnedResolvers.push(resolve);
    if (pendingPersistPinnedTimer) clearTimeout(pendingPersistPinnedTimer);
    pendingPersistPinnedTimer = setTimeout(() => {
      pendingPersistPinnedTimer = null;
      const currentResolvers = pendingPersistPinnedResolvers;
      pendingPersistPinnedResolvers = [];

      void deps.runWithModelsConfigLock(async () => {
        if (deps.isDisposed()) {
          currentResolvers.forEach((r) => r(false));
          return false;
        }
        try {
          const useMemberState = await isRestrictedMemberClient();
          let currentConfig: Record<string, unknown> | null = useMemberState ? {} : null;
          if (!useMemberState) {
            try {
              const { resp: getResp, json } = await deps.fetchModelsConfigBounded("/api/models-config", { cache: "no-store", readJson: true });
              const data = json as Record<string, unknown> | null;
              if (getResp?.ok && data && typeof data === "object" && !Array.isArray(data) && data.providers && typeof data.providers === "object" && !Array.isArray(data.providers)) {
                currentConfig = data;
              } else {
                console.error("[pi-enh] models-config GET returned invalid data for pinned sessions");
              }
            } catch (e) {
              console.error("[pi-enh] models-config GET network error for pinned sessions:", (e as Error)?.message || "network error");
            }
          }
          if (!currentConfig || deps.isDisposed()) {
            currentResolvers.forEach((r) => r(false));
            return false;
          }
          const currentIds = latestPinnedIdsToPersist || Array.from(deps.readStoredSessionIds(deps.getPinnedStorageKey()));
          const pinnedSessionsPayload = currentIds.map((id) => ({
            id,
            name: deps.knownSessionTitles.get(id) || "",
            pinnedAt: Date.now(),
          }));
          const putUrl = useMemberState ? "/api/user-ui-state" : "/api/models-config";
          const putBody = useMemberState
            ? { pinnedSessions: pinnedSessionsPayload, pinnedRevision: revision }
            : { ...currentConfig, pinnedSessions: pinnedSessionsPayload, pinnedRevision: revision };
          const { resp: putResp } = await deps.fetchModelsConfigBounded(putUrl, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(putBody),
            readJson: false,
          });
          const ok = Boolean(putResp?.ok) && !deps.isDisposed();
          if (ok) getWinRecord().__PI_ENH_PINNED_MANIFEST__ = pinnedSessionsPayload;
          else console.error("[pi-enh] persistPinnedSessionsToServer PUT failed:", putResp?.status, putResp?.statusText);
          currentResolvers.forEach((r) => r(ok));
          return ok;
        } catch (err) {
          console.error("[pi-enh] persistPinnedSessionsToServer error:", (err as Error)?.message || "unknown error");
          currentResolvers.forEach((r) => r(false));
          return false;
        }
      });
    }, 150);
  });
}

export function syncManifestPinnedEntries(force = false, deps: ArchiveStateEngineDeps): Promise<void> {
  if (activePinnedSyncPromise) return activePinnedSyncPromise;
  activePinnedSyncPromise = (async () => {
    try {
      const activeFetch = typeof window !== "undefined" && typeof window.fetch === "function"
        ? window.fetch.bind(window)
        : (typeof fetch === "function" ? fetch : null);
      if (!activeFetch) return;

      let remoteIds: string[] | null = null;
      let remoteRevision = 0;
      let remotePayload: unknown = null;

      try {
        const useMemberState = await isRestrictedMemberClient();
        const endpoint = useMemberState ? "/api/user-ui-state" : "/api/models-config";
        const { resp, json } = await fetchSharedModelsConfig(endpoint, { cache: "no-store" }, activeFetch);
        if (resp?.ok) {
          const data = json as any;
          if (Array.isArray(data?.pinnedSessions)) {
            remoteIds = data.pinnedSessions.map((e: unknown) => (typeof e === "string" ? e.trim() : (e as Record<string, string>)?.id?.trim())).filter(Boolean);
            remoteRevision = Number(data?.pinnedRevision) || 0;
            remotePayload = data.pinnedSessions;
          }
        }
      } catch {}

      if (remoteIds === null) {
        try {
          const res = await activeFetch("/pi-pinned-manifest.json?v=" + Date.now(), { cache: "no-store" });
          if (res?.ok) {
            const json = await res.json();
            const arr = Array.isArray(json) ? json : (Array.isArray(json?.pinned) ? json.pinned : (Array.isArray(json?.sessions) ? json.sessions : null));
            if (Array.isArray(arr)) {
              remoteIds = arr.map((e: unknown) => (typeof e === "string" ? e.trim() : (e as Record<string, string>)?.id?.trim())).filter(Boolean);
              remotePayload = arr;
            }
          }
        } catch {}
      }

      if (remoteIds === null) {
        const builtIn = readManifestPinnedIds();
        if (builtIn.length > 0) remoteIds = builtIn;
      }
      if (remoteIds === null) return;

      const localRev = getLocalPinnedRevision();
      const localRaw = localStorage.getItem(deps.getPinnedStorageKey());
      const isFirstVisit = localRaw === null;
      const currentStored = deps.readStoredSessionIds(deps.getPinnedStorageKey());
      const nextSet = new Set(remoteIds);
      let collectionChanged = nextSet.size !== currentStored.size;
      if (!collectionChanged) {
        for (const id of nextSet) {
          if (!currentStored.has(id)) {
            collectionChanged = true;
            break;
          }
        }
      }

      const shouldApply = force || isFirstVisit || (remoteRevision > 0 && remoteRevision > localRev) || (remoteRevision >= 0 && remoteRevision === localRev);
      if (shouldApply) {
        if (remoteRevision >= 0) setLocalPinnedRevision(Math.max(localRev, remoteRevision));
        if (remotePayload) getWinRecord().__PI_ENH_PINNED_MANIFEST__ = remotePayload;
        if (isFirstVisit || force || (remoteRevision > localRev) || collectionChanged) {
          deps.writeStoredSessionIds(deps.getPinnedStorageKey(), nextSet);
        }
        if (collectionChanged || force || isFirstVisit) {
          deps.requestSessionListRefresh();
          deps.reconcileUnreadSessions();
        }
      }
    } catch {
    } finally {
      activePinnedSyncPromise = null;
    }
  })();
  return activePinnedSyncPromise;
}

export function toggleSessionPin(sessionId: string, deps: ArchiveStateEngineDeps): boolean {
  if (!sessionId) return false;
  const pinnedIds = deps.readStoredSessionIds(deps.getPinnedStorageKey());
  const isPinned = pinnedIds.has(sessionId);
  if (isPinned) pinnedIds.delete(sessionId);
  else pinnedIds.add(sessionId);
  deps.writeStoredSessionIds(deps.getPinnedStorageKey(), pinnedIds);
  const win = getWinRecord();
  if (Array.isArray(win.__PI_ENH_PINNED_MANIFEST__)) {
    const nextManifest: unknown[] = (win.__PI_ENH_PINNED_MANIFEST__ as unknown[]).filter((e: unknown) => (
      typeof e === "string" ? e !== sessionId : (e as Record<string, string>)?.id !== sessionId
    ));
    if (!isPinned) nextManifest.push(sessionId);
    win.__PI_ENH_PINNED_MANIFEST__ = nextManifest;
  }
  const latestGroups = deps.getLatestKnownSessionGroups();
  if (Array.isArray(latestGroups) && latestGroups.length > 0) deps.processSessionGroups(latestGroups);
  deps.syncSessionSectionHeaders();
  void persistPinnedSessionsToServer(pinnedIds, deps);
  return !isPinned;
}

export async function archiveSession(
  sessionId: string,
  meta: { name?: string; cwd?: string; archivedAt?: number } = {},
  deps: ArchiveStateEngineDeps,
): Promise<{ ok: boolean; count?: number; pending?: boolean; error?: string }> {
  if (!sessionId || typeof sessionId !== "string") {
    return { ok: false, count: 0, error: "请选择有效的会话" };
  }
  const state = await deps.readArchiveStateFresh();
  if (state.invalid || state.legacy.blocked) {
    return { ok: false, count: 0, pending: true, error: state.error || "归档状态无法核实，操作已禁用" };
  }
  const pending = state.operations.find((operation) => operation.sessionId === sessionId);
  const existing = state.snapshot.entries.find((entry) => entry.id === sessionId);
  const knownTitle = deps.knownSessionTitles.get(sessionId);
  const finalName = (meta.name && meta.name !== sessionId)
    ? meta.name
    : (existing?.name || knownTitle || pending?.entry?.name || sessionId.slice(0, 12));
  const entry: ArchiveEntryRecord = existing || pending?.entry || {
    id: sessionId,
    name: finalName,
    cwd: typeof meta.cwd === "string" ? meta.cwd : "",
    archivedAt: typeof meta.archivedAt === "number" && meta.archivedAt > 0 ? meta.archivedAt : Date.now(),
  };
  return deps.performArchiveIntentMutation([{ id: sessionId, action: "archive", entry }]);
}

export async function restoreArchivedSessions(
  sessionIds: Array<string | { id: string }>,
  deps: ArchiveStateEngineDeps,
): Promise<{ ok: boolean; count?: number; pending?: boolean; error?: string }> {
  if (!Array.isArray(sessionIds) || sessionIds.length === 0 || sessionIds.length > 500) {
    return { ok: false, count: 0, error: "请选择有效的会话" };
  }
  const ids = sessionIds.map((item) => (typeof item === "string" ? item : item?.id));
  if (!ids.every((id) => typeof id === "string" && id && id.length <= 512 && id.trim() === id) || new Set(ids).size !== ids.length) {
    return { ok: false, count: 0, error: "请选择有效的会话" };
  }
  const state = await deps.readArchiveStateFresh();
  if (state.invalid || state.legacy.blocked) {
    return { ok: false, count: ids.length, pending: true, error: state.error || "归档状态无法核实，操作已禁用" };
  }
  const specs = ids.map((id) => ({
    id,
    action: "restore",
    entry: state.snapshot.entries.find((entry) => entry.id === id)
      || state.operations.find((operation) => operation.sessionId === id)?.entry
      || null,
  }));
  return deps.performArchiveIntentMutation(specs);
}

export async function restoreArchivedSession(
  sessionId: string,
  deps: ArchiveStateEngineDeps,
): Promise<{ ok: boolean; count?: number; pending?: boolean; error?: string }> {
  if (!sessionId || typeof sessionId !== "string") {
    return { ok: false, count: 0, error: "请选择有效的会话" };
  }
  return restoreArchivedSessions([sessionId], deps);
}

export function isArchiveAutoRestoreOnPromptEnabled(deps: Pick<ArchiveStateEngineDeps, "getPluginSetting">): boolean {
  const val = deps.getPluginSetting("session-pin-archive", "autoRestoreOnPrompt");
  return val === undefined || Number(val) === 1 || val === true;
}

export async function handleSessionWakeupIfArchived(sessionId: string, deps: ArchiveStateEngineDeps): Promise<boolean> {
  if (!sessionId || !deps.isPluginEnabled("session-pin-archive") || !isArchiveAutoRestoreOnPromptEnabled(deps)) return false;
  if (deps.isSessionRecentlyArchived(sessionId)) return false;
  const archivedIds = deps.readStoredSessionIds(deps.getArchivedStorageKey());
  if (!archivedIds.has(sessionId)) return false;

  const result = await restoreArchivedSession(sessionId, deps);
  if (result?.ok) {
    deps.requestSessionListRefresh();
    deps.showToast?.("已自动唤醒会话并恢复至列表", deps.sessionArchiveIcon);
    if (typeof document !== "undefined") {
      const panel = document.querySelector(".pi-enh-archived-panel");
      const nav = document.querySelector(".settings-section-tabs");
      if (panel && (panel as HTMLElement).style.display !== "none") deps.renderArchivedPanel(panel, nav);
    }
    return true;
  }
  if (result?.error) deps.showToast?.(result.error, deps.sessionArchiveIcon, 6500);
  return false;
}

export function getArchiveRetentionDays(deps: Pick<ArchiveStateEngineDeps, "getPluginSetting">): number {
  return (deps.getPluginSetting("session-pin-archive", "retentionDays") as number | undefined) ?? DEFAULT_RETENTION_DAYS;
}

export function setArchiveRetentionDays(days: number, deps: Pick<ArchiveStateEngineDeps, "setPluginSetting">): unknown {
  return deps.setPluginSetting("session-pin-archive", "retentionDays", days);
}

export async function purgeExpiredArchives(deps: ArchiveStateEngineDeps): Promise<number> {
  const retentionDays = getArchiveRetentionDays(deps);
  if (retentionDays <= 0) return 0;

  const cutoffTime = Date.now() - (retentionDays * 86400000);
  const archiveState = await deps.readArchiveStateFresh();
  if (archiveState.invalid || archiveState.legacy.blocked || archiveState.operations.length) return 0;
  const entries = archiveState.snapshot.entries.slice();
  const expired = entries.filter((e) => e.archivedAt && e.archivedAt < cutoffTime);
  if (expired.length === 0) return 0;

  let purgedCount = 0;
  const successfullyPurgedIds = new Set<string>();
  for (const exp of expired) {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(exp.id)}`, { method: "DELETE" });
      if (res && (res.ok || res.status === 404)) {
        successfullyPurgedIds.add(exp.id);
        purgedCount += 1;
      } else {
        throw new Error(`HTTP ${res?.status || "unavailable"}`);
      }
    } catch (e) {
      console.error("[pi-enh] expired archive deletion failed; entry retained:", exp.id, e);
    }
  }

  if (purgedCount > 0) {
    const remaining = entries.filter((entry) => !successfullyPurgedIds.has(entry.id));
    const saved = await deps.writeStoredArchivedEntries(remaining, archiveState.generation);
    if (!saved) {
      deps.setArchiveSyncStatus("conflict", { reason: "purge-generation-changed", readOnly: true });
      console.warn("[pi-enh] 归档状态在清理期间已变化；保留现有归档快照");
      return purgedCount;
    }
    const win = getWinRecord();
    if (Array.isArray(win.__PI_ENH_ARCHIVED_MANIFEST__)) {
      win.__PI_ENH_ARCHIVED_MANIFEST__ = win.__PI_ENH_ARCHIVED_MANIFEST__.filter((entry: unknown) => (
        typeof entry === "string" ? !successfullyPurgedIds.has(entry) : !successfullyPurgedIds.has((entry as ArchiveEntryRecord)?.id)
      ));
    }
    void persistArchivedSessionsToServer(remaining, undefined, true, false, deps);
    deps.requestSessionListRefresh();
    if (typeof document !== "undefined") {
      const panel = document.querySelector(".pi-enh-archived-panel");
      const nav = document.querySelector(".settings-section-tabs");
      if (panel && (panel as HTMLElement).style.display !== "none") deps.renderArchivedPanel(panel, nav);
    }
  }

  return purgedCount;
}

export function getArchiveRuntimeFlags(): { hasPendingArchivedPush: boolean; archivedPersistSeq: number; archivedPersistFailures: number } {
  return { hasPendingArchivedPush, archivedPersistSeq, archivedPersistFailures };
}

export interface NativeArchiveStateEngineApi {
  archiveSnapshotMapsEqual: typeof archiveSnapshotMapsEqual;
  persistArchiveSnapshotConditionally: typeof persistArchiveSnapshotConditionally;
  persistArchivedSessionsToServer: typeof persistArchivedSessionsToServer;
  syncArchivedTitles: typeof syncArchivedTitles;
  syncManifestArchivedEntries: typeof syncManifestArchivedEntries;
  readManifestPinnedIds: typeof readManifestPinnedIds;
  getLocalPinnedRevision: typeof getLocalPinnedRevision;
  setLocalPinnedRevision: typeof setLocalPinnedRevision;
  persistPinnedSessionsToServer: typeof persistPinnedSessionsToServer;
  syncManifestPinnedEntries: typeof syncManifestPinnedEntries;
  toggleSessionPin: typeof toggleSessionPin;
  archiveSession: typeof archiveSession;
  restoreArchivedSessions: typeof restoreArchivedSessions;
  restoreArchivedSession: typeof restoreArchivedSession;
  isArchiveAutoRestoreOnPromptEnabled: typeof isArchiveAutoRestoreOnPromptEnabled;
  handleSessionWakeupIfArchived: typeof handleSessionWakeupIfArchived;
  getArchiveRetentionDays: typeof getArchiveRetentionDays;
  setArchiveRetentionDays: typeof setArchiveRetentionDays;
  purgeExpiredArchives: typeof purgeExpiredArchives;
}

export function createNativeArchiveStateEngine(): NativeArchiveStateEngineApi {
  return {
    archiveSnapshotMapsEqual,
    persistArchiveSnapshotConditionally,
    persistArchivedSessionsToServer,
    syncArchivedTitles,
    syncManifestArchivedEntries,
    readManifestPinnedIds,
    getLocalPinnedRevision,
    setLocalPinnedRevision,
    persistPinnedSessionsToServer,
    syncManifestPinnedEntries,
    toggleSessionPin,
    archiveSession,
    restoreArchivedSessions,
    restoreArchivedSession,
    isArchiveAutoRestoreOnPromptEnabled,
    handleSessionWakeupIfArchived,
    getArchiveRetentionDays,
    setArchiveRetentionDays,
    purgeExpiredArchives,
  };
}

export function installNativeArchiveStateEngine(): NativeArchiveStateEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as { __PI_ENH_ARCHIVE_STATE_ENGINE__?: NativeArchiveStateEngineApi };
  if (win.__PI_ENH_ARCHIVE_STATE_ENGINE__) return win.__PI_ENH_ARCHIVE_STATE_ENGINE__;
  const api = createNativeArchiveStateEngine();
  win.__PI_ENH_ARCHIVE_STATE_ENGINE__ = api;
  window.dispatchEvent(new Event("pi-enh-archive-state-ready"));
  return api;
}
