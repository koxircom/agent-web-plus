/* eslint-disable @typescript-eslint/no-explicit-any */
import { discardPromptSubmissionsForSession } from "../prompt-submissions";
import { clearDraft } from "../draft-store";
import { deleteSessionViewSnapshot } from "../session-view-cache";
import { clearTabOpenSession } from "../tab-session";
import { clearLastOpen } from "../workspace-memory";
import { createArchiveIdbRuntime } from "./archive-idb";
import {
  archiveSession as archiveSessionState,
  getArchiveRetentionDays as getArchiveRetentionDaysState,
  handleSessionWakeupIfArchived as handleSessionWakeupIfArchivedState,
  isArchiveAutoRestoreOnPromptEnabled as isArchiveAutoRestoreOnPromptEnabledState,
  persistArchivedSessionsToServer as persistArchivedSessionsToServerState,
  persistPinnedSessionsToServer as persistPinnedSessionsToServerState,
  purgeExpiredArchives as purgeExpiredArchivesState,
  readManifestPinnedIds,
  removeFromPinnedManifestCache,
  restoreArchivedSession as restoreArchivedSessionState,
  restoreArchivedSessions as restoreArchivedSessionsState,
  setArchiveRetentionDays as setArchiveRetentionDaysState,
  syncArchivedTitles as syncArchivedTitlesState,
  syncManifestArchivedEntries as syncManifestArchivedEntriesState,
  syncManifestPinnedEntries as syncManifestPinnedEntriesState,
  toggleSessionPin as toggleSessionPinState,
} from "./archive-pin-state";
import {
  processSearchResults as processSearchResultsGroups,
  processSessionGroups as processSessionGroupsList,
} from "./session-groups";
import {
  addSessionTag as addSessionTagMeta,
  clearSessionTags as clearSessionTagsMeta,
  createSessionTag as createSessionTagMeta,
  DEFAULT_TAG_PALETTE,
  deleteSessionTag as deleteSessionTagMeta,
  ensureSessionLayoutSnapshot as ensureSessionLayoutSnapshotMeta,
  fetchModelsConfigBounded as fetchModelsConfigBoundedMeta,
  getRecommendedTagColor as getRecommendedTagColorMeta,
  getSessionItemHeight as getSessionItemHeightMeta,
  getSessionItemTop as getSessionItemTopMeta,
  getSessionTagIds as getSessionTagIdsMeta,
  getTagPaletteItem,
  replayPendingDecorationOperations as replayPendingDecorationOperationsMeta,
  saveSessionTagsBackupSnapshotIfNeeded as saveSessionTagsBackupSnapshotIfNeededMeta,
  syncManifestSessionTags as syncManifestSessionTagsMeta,
  toggleSessionTag as toggleSessionTagMeta,
  updateSessionTag as updateSessionTagMeta,
} from "./session-metadata";

export { DEFAULT_TAG_PALETTE, getTagPaletteItem };

export function createRegistryHelpersController(deps: {
  window?: any;
  localStorage?: any;
  consoleWarn?: (...args: any[]) => void;
  consoleError?: (...args: any[]) => void;
  isDisposed: () => boolean;
  isLoginPage?: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  getPluginSetting: (fid: string, k: string) => any;
  setPluginSetting: (fid: string, k: string, v: any) => void;
  getBaseFetch: () => any;
  consumeInitialDurableState?: () => any;
  getSidebarMetadataEngine?: () => any;
  getPendingDecorationOperations: () => any[];
  getPendingPersistDecorationsTimer: () => any;
  setPendingPersistDecorationsTimer: (t: any) => void;
  getPendingPersistDecorationsResolvers: () => Array<(v: boolean) => void>;
  getPendingDeletedSessionIds: () => Set<string>;
  getConfirmedDeletedSessionIds: () => Map<string, number>;
  getPendingModelMetadataQueue: () => string[];
  getSessionModelControllers: () => Map<string, AbortController>;
  publishSessionModelMetadata: (sid: string) => void;
  sessionColorIds: Set<string>;
  enhancementSettingsStorageKey: string;
  hasStoredEnhancementConfigInitially: () => boolean;
  sessionColorStorageKey: string;
  sessionColorsRevisionKey: string;
  decorationOpPrefix: string;
  durableStateRevisionKey: string;
  sessionTagsStorageKey: string;
  sessionTagMappingStorageKey: string;
  sessionTagsRevisionKey: string;
  pinnedSessionStorageKey: string;
  archivedSessionStorageKey: string;
  archivedRevisionStorageKey: string;
  sessionPinnedHeaderHeight: number;
  sessionRecentsHeaderHeight: number;
  sessionNormalItemHeight: number;
  knownSessionsMap: Map<string, any>;
  knownSessionTitles: Map<string, string>;
  sessionMemoryCache: Map<string, any>;
  persistentSessionEpochs: Map<string, any>;
  activeCleanups: Array<() => void>;
  invalidatePersistentSession: (sid: string) => any;
  markSessionRunning: (sid: string, running: boolean) => void;
  readUnreadSessionIds: () => Set<string>;
  writeUnreadSessionIds: (ids: Set<string>) => void;
  onClearUnreadSession?: (sid: string) => void;
  showToast?: (msg: string, icon?: any, duration?: number) => void;
  sessionArchiveIcon?: any;
  syncSessionTags: () => void;
  requestSessionListRefresh: (loading?: boolean, force?: boolean) => void;
  onRerenderSessions?: () => void;
  reconcileUnreadSessions: () => void;
  getRecentlyRestoredArchivedIds: () => Set<string>;
  markSessionAsRecentlyArchived: (sid: string) => void;
  unmarkSessionAsRecentlyArchived: (sid: string) => void;
  markSessionAsRecentlyRestored: (sid: string) => void;
  unmarkSessionAsRecentlyRestored: (sid: string) => void;
  isSessionRecentlyArchived: (sid: string) => boolean;
  computeSessionTitle: (s: any) => string;
  getLocalArchivedRevision: () => number;
  setLocalArchivedRevision: (rev: number, expectedGen?: number) => any;
  getHasPendingArchivedPush: () => boolean;
  setHasPendingArchivedPush: (v: boolean) => void;
  getLatestKnownSessionGroups: () => any[];
  setLatestKnownSessionGroups: (g: any[]) => void;
  getActiveSessionFilterTagId: () => string;
  getCurrentProjectStatusKey: () => string | null;
  getSessionProjectStatusKey: (s: any) => string | null;
  getCrossDeviceSyncChannel?: () => any;
  saveSessionTagsBackupSnapshotIfNeeded?: (localDefs: any, localMappings: any, localRev: any, remoteDefs: any, remoteMappings: any) => any;
  isValidDurablePostResponseOverride?: (res: any, sentOpIds: any[]) => boolean;
  applyDurableStateToLocalOverride?: (state: any) => void;
  setLocalDurableStateRevisionOverride?: (rev: number) => void;
  notifySaveWarningOverride?: (msg?: string) => void;
}) {
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const storage = deps.localStorage ?? win.localStorage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  const warn = deps.consoleWarn ?? ((...a: any[]) => console.warn(...a));
  const errLog = deps.consoleError ?? ((...a: any[]) => console.error(...a));

  let modelsConfigLock: Promise<any> = Promise.resolve();
  let decorationOpSequence = 0;
  let activeDurableStateSyncPromise: Promise<void> | null = null;
  let archiveIdbRuntime: ReturnType<typeof createArchiveIdbRuntime> | null = null;

  function getDecorationsBridge() {
    return win?.__PI_ENH_NATIVE_DECORATIONS__ ?? null;
  }

  function runWithModelsConfigLock<T>(task: () => Promise<T>): Promise<T> {
    const nextLock = modelsConfigLock.then(() => task(), () => task());
    modelsConfigLock = nextLock.catch(() => {});
    return nextLock;
  }

  async function fetchModelsConfigBounded(url: string, options: any = {}, timeoutMs = 15000) {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.fetchModelsConfigBounded) {
      return engine.fetchModelsConfigBounded(url, options, timeoutMs, {
        isDisposed: deps.isDisposed,
        getBaseFetch: deps.getBaseFetch,
      });
    }
    return fetchModelsConfigBoundedMeta(url, options, timeoutMs, {
      isDisposed: deps.isDisposed,
      getBaseFetch: deps.getBaseFetch,
    });
  }

  function isDurableStateEnabled(): boolean {
    return Boolean(win && win.__PI_ENH_NATIVE_STATE_API__ !== false);
  }
  function getDurableStateBaseUrl(): string {
    return "/api";
  }
  function getDurableStateInstanceParam(): string {
    try {
      return win?.location?.port === "30142" ? "30142" : "30141";
    } catch {
      return "30141";
    }
  }
  function getLocalDurableStateRevision(): number {
    try {
      return Number(storage?.getItem?.(deps.durableStateRevisionKey)) || 0;
    } catch {
      return 0;
    }
  }
  function setLocalDurableStateRevision(rev: number): void {
    if (deps.setLocalDurableStateRevisionOverride) {
      deps.setLocalDurableStateRevisionOverride(rev);
      return;
    }
    try {
      storage?.setItem?.(deps.durableStateRevisionKey, String(rev));
    } catch {}
  }
  function getLocalSessionColorsRevision(): number {
    try {
      return Number(storage?.getItem?.(deps.sessionColorsRevisionKey)) || 0;
    } catch {
      return 0;
    }
  }
  function setLocalSessionColorsRevision(rev: number): void {
    try {
      storage?.setItem?.(deps.sessionColorsRevisionKey, String(rev));
    } catch {}
  }
  function getLocalSessionTagsRevision(): number {
    try {
      return Number(storage?.getItem?.(deps.sessionTagsRevisionKey)) || 0;
    } catch {
      return 0;
    }
  }
  function setLocalSessionTagsRevision(rev: number): void {
    try {
      storage?.setItem?.(deps.sessionTagsRevisionKey, String(rev));
    } catch {}
  }

  function notifySaveWarning(message = "尚未可靠保存，请勿关闭页面"): void {
    if (deps.notifySaveWarningOverride) {
      deps.notifySaveWarningOverride(message);
      return;
    }
    const b = getDecorationsBridge();
    if (b?.notifySaveWarning) {
      b.notifySaveWarning(message, deps.showToast);
      return;
    }
    try { warn("[pi-enh] " + message); } catch {}
  }
  function resetDurableRetry(): void {
    getDecorationsBridge()?.resetDurableRetry?.();
  }
  function isValidDurablePostResponse(result: any, sentOpIds: any[] = []): boolean {
    if (deps.isValidDurablePostResponseOverride) {
      return deps.isValidDurablePostResponseOverride(result, sentOpIds);
    }
    const b = getDecorationsBridge();
    if (b?.isValidDurablePostResponse) return b.isValidDurablePostResponse(result, sentOpIds);
    return Boolean(
      result &&
        result.ok === true &&
        result.storageVersion === 1 &&
        Number.isInteger(result.revision) &&
        result.revision > 0 &&
        result.state &&
        Array.isArray(result.acknowledgedOpIds),
    );
  }
  function generateDecorationOpUuid(): string {
    const b = getDecorationsBridge();
    if (b?.generateDecorationOpUuid) return b.generateDecorationOpUuid();
    try {
      if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    } catch {}
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function readSessionColors(): Record<string, string> {
    try {
      const stored = JSON.parse(storage?.getItem?.(deps.sessionColorStorageKey) || "{}");
      if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
      return Object.fromEntries(Object.entries(stored).filter(([sId, c]: any) => sId && deps.sessionColorIds.has(c))) as Record<string, string>;
    } catch {
      return {};
    }
  }
  function writeSessionColors(colors: Record<string, string>): void {
    try {
      storage?.setItem?.(deps.sessionColorStorageKey, JSON.stringify(colors));
    } catch {
      notifySaveWarning();
    }
  }

  function readSessionTagsDefinitions(): any[] {
    try {
      const raw = storage?.getItem?.(deps.sessionTagsStorageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((t) => t && typeof t.id === "string" && typeof t.name === "string").map((t) => ({ ...t, palette: getTagPaletteItem(t.color) }))
        : [];
    } catch {
      return [];
    }
  }
  function writeSessionTagsDefinitions(tags: any[]): void {
    try {
      const clean = (Array.isArray(tags) ? tags : []).map(({ id, name, color }) => ({ id, name, color }));
      storage?.setItem?.(deps.sessionTagsStorageKey, JSON.stringify(clean));
    } catch {
      notifySaveWarning();
    }
  }
  function readSessionTagMappings(): Record<string, string[]> {
    try {
      const raw = storage?.getItem?.(deps.sessionTagMappingStorageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  function writeSessionTagMappings(mapping: Record<string, string[]>): void {
    try {
      storage?.setItem?.(deps.sessionTagMappingStorageKey, JSON.stringify(mapping || {}));
    } catch {
      notifySaveWarning();
    }
  }

  function getDecorationsEnv(): any {
    return {
      pendingOperations: deps.getPendingDecorationOperations(),
      sessionColorIds: deps.sessionColorIds,
      enhancementSettingsStorageKey: deps.enhancementSettingsStorageKey,
      hasStoredEnhancementConfigInitially: deps.hasStoredEnhancementConfigInitially,
      isDisposed: deps.isDisposed,
      isPluginEnabled: deps.isPluginEnabled,
      showToast: deps.showToast,
      readSessionTagsDefinitions,
      writeSessionTagsDefinitions,
      readSessionTagMappings,
      writeSessionTagMappings,
      syncSessionTags: deps.syncSessionTags,
      replayPendingDecorationOperations,
      readSessionColors,
      writeSessionColors,
      syncSessionColorEffects: () => {},
      getLocalSessionColorsRevision,
      setLocalSessionColorsRevision,
      setLocalSessionTagsRevision,
      runWithModelsConfigLock,
      fetchModelsConfigBounded,
      syncDurableState,
    };
  }

  function scheduleDurableStateRetry(): void {
    getDecorationsBridge()?.scheduleDurableStateRetry?.(getDecorationsEnv());
  }
  function collectPreferenceSnapshotValues(): Record<string, any> {
    return getDecorationsBridge()?.collectPreferenceSnapshotValues?.(deps.enhancementSettingsStorageKey) ?? {};
  }
  function queuePreferencesSnapshotIfNeeded(snapshotValues: any = null): void {
    getDecorationsBridge()?.queuePreferencesSnapshotIfNeeded?.(getDecorationsEnv(), snapshotValues);
  }
  function restorePendingDecorationOperationsFromStorage(): void {
    getDecorationsBridge()?.restorePendingDecorationOperationsFromStorage?.(getDecorationsEnv());
  }
  function applyDurableStateToLocal(state: any): void {
    if (deps.applyDurableStateToLocalOverride) {
      deps.applyDurableStateToLocalOverride(state);
      return;
    }
    getDecorationsBridge()?.applyDurableStateToLocal?.(state, getDecorationsEnv());
  }

  async function syncDurableState(force = false): Promise<void> {
    if (deps.isDisposed()) return;
    if (activeDurableStateSyncPromise) return activeDurableStateSyncPromise;
    activeDurableStateSyncPromise = (async () => {
      try {
        const isNative = win.__PI_ENH_NATIVE_STATE_API__ !== false;
        const endpoint = isNative
          ? `${getDurableStateBaseUrl()}/enhancement-state`
          : `${getDurableStateBaseUrl()}/enhancement-state?instance=${getDurableStateInstanceParam()}`;
        let res: any;
        let data: any;
        const initial = isNative ? (deps.consumeInitialDurableState?.() ?? win.__PI_ENH_INITIAL_DURABLE_STATE__) : null;
        if (isNative && win.__PI_ENH_INITIAL_DURABLE_STATE__ !== undefined) delete win.__PI_ENH_INITIAL_DURABLE_STATE__;
        if (!force && initial) {
          data = await Promise.resolve(initial);
          res = { ok: data?.ok === true };
        } else {
          try {
            const fetchRes = await fetchModelsConfigBounded(
              endpoint,
              { method: "GET", credentials: "include", cache: "no-store", readJson: true },
              15000,
            );
            res = fetchRes?.resp;
            data = fetchRes?.json;
          } catch (netErr: any) {
            warn("[pi-enh] 独立状态服务读取离线或失败，保留本地缓存:", netErr?.message);
            return;
          }
        }
        if (!res?.ok || !isValidDurablePostResponse({ ...data, acknowledgedOpIds: [] }, [])) {
          warn("[pi-enh] 独立状态服务返回异常或格式错误:", res?.status);
          return;
        }
        const remoteRevision = Number(data.revision) || 0;
        const localDurableRev = getLocalDurableStateRevision();
        const currentLocalDefs = readSessionTagsDefinitions();
        const currentLocalMappings = readSessionTagMappings();
        const isLocalEmpty = currentLocalDefs.length === 0 && Object.keys(currentLocalMappings).length === 0;
        if (localDurableRev > 0 && remoteRevision < localDurableRev) {
          warn(`[pi-enh] 远端 revision (${remoteRevision}) 低于本地当前 revision (${localDurableRev})，即使 force 也拒绝回退覆盖本地状态`);
          return;
        }
        const shouldApply = (localDurableRev === 0 && isLocalEmpty) || remoteRevision >= localDurableRev;
        if (!shouldApply) return;
        const backupResult = deps.saveSessionTagsBackupSnapshotIfNeeded
          ? deps.saveSessionTagsBackupSnapshotIfNeeded(
              currentLocalDefs,
              currentLocalMappings,
              localDurableRev,
              data.state.sessionTagsDefinitions,
              data.state.sessionTagMappings,
            )
          : saveSessionTagsBackupSnapshotIfNeeded(
              currentLocalDefs,
              currentLocalMappings,
              localDurableRev,
              data.state.sessionTagsDefinitions,
              data.state.sessionTagMappings,
            );
        if (backupResult && backupResult.needed && !backupResult.ok) {
          errLog("[pi-enh] 本地标签快照备份写入失败，放弃覆盖本地状态:", backupResult.error);
          return;
        }
        applyDurableStateToLocal(data.state);
        if (remoteRevision > 0) setLocalDurableStateRevision(remoteRevision);
        try { win.dispatchEvent(new (win.CustomEvent || CustomEvent)("pi-enh-session-tags-change")); } catch {}
      } catch (e) {
        errLog("[pi-enh] 独立状态同步异常:", e);
      } finally {
        activeDurableStateSyncPromise = null;
      }
    })();
    return activeDurableStateSyncPromise;
  }

  function recordDecorationOperation(op: any): any {
    const b = getDecorationsBridge();
    if (b?.recordDecorationOperation) return b.recordDecorationOperation(op, getDecorationsEnv());
    const opId = `${Date.now()}-${++decorationOpSequence}`;
    const record = { ...op, opId, timestamp: Date.now() };
    deps.getPendingDecorationOperations().push(record);
    return record;
  }
  function applyDecorationOperations(baseConfig: any, operations: any[]): any {
    return (
      getDecorationsBridge()?.applyDecorationOperations?.(baseConfig, operations, deps.sessionColorIds) ?? {
        updatedConfig: baseConfig,
        hasColorChanges: false,
        hasTagChanges: false,
        tagIdRemap: new Map(),
      }
    );
  }
  function applyLocalTagRemap(remap: any): void {
    getDecorationsBridge()?.applyLocalTagRemap?.(remap, getDecorationsEnv());
  }
  async function persistDecorationsToServer(): Promise<boolean> {
    if (deps.isDisposed()) return false;
    if (deps.getPendingDecorationOperations().length === 0) return true;
    const b = getDecorationsBridge();
    if (b?.persistDecorationsToServer) return b.persistDecorationsToServer(getDecorationsEnv());
    return false;
  }
  async function persistSessionColorsToServer(): Promise<boolean> {
    return persistDecorationsToServer();
  }
  function syncManifestSessionColors(force = false) {
    if (isDurableStateEnabled()) return syncDurableState(force);
    return getDecorationsBridge()?.syncManifestSessionColors?.(force, getDecorationsEnv()) ?? Promise.resolve();
  }

  function getSidebarMetadataEngineDeps(): any {
    return {
      isDisposed: deps.isDisposed,
      isLoginPage: deps.isLoginPage ?? (() => false),
      isPluginEnabled: deps.isPluginEnabled,
      getBaseFetch: deps.getBaseFetch,
      getCrossDeviceSyncChannel: deps.getCrossDeviceSyncChannel ?? (() => null),
      runWithModelsConfigLock,
      isDurableStateEnabled,
      syncDurableState,
      persistDecorationsToServer,
      applyDecorationOperations,
      applyLocalTagRemap,
      getPendingDecorationOperations: deps.getPendingDecorationOperations,
      recordDecorationOperation,
      readSessionTagsDefinitions,
      writeSessionTagsDefinitions,
      readSessionTagMappings,
      writeSessionTagMappings,
      getLocalSessionTagsRevision,
      setLocalSessionTagsRevision,
      getLocalDurableStateRevision,
      syncSessionTags: deps.syncSessionTags,
      readStoredSessionIds,
      getPinnedStorageKey: () => deps.pinnedSessionStorageKey,
      getTagMappingStorageKey: () => deps.sessionTagMappingStorageKey,
      getTagDefsStorageKey: () => deps.sessionTagsStorageKey,
      getLatestKnownSessionGroups: deps.getLatestKnownSessionGroups,
      activeCleanups: deps.activeCleanups,
      onRerenderSessions: deps.onRerenderSessions,
    };
  }

  function saveSessionTagsBackupSnapshotIfNeeded(localDefs: any, localMappings: any, localRev: any, remoteDefs: any, remoteMappings: any) {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.saveSessionTagsBackupSnapshotIfNeeded) {
      return engine.saveSessionTagsBackupSnapshotIfNeeded(localDefs, localMappings, localRev, remoteDefs, remoteMappings);
    }
    return saveSessionTagsBackupSnapshotIfNeededMeta(localDefs, localMappings, localRev, remoteDefs, remoteMappings);
  }
  function replayPendingDecorationOperations(baseDefs: any, baseMappings: any, operations: any) {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.replayPendingDecorationOperations) {
      return engine.replayPendingDecorationOperations(baseDefs, baseMappings, operations, getSidebarMetadataEngineDeps());
    }
    return replayPendingDecorationOperationsMeta(baseDefs, baseMappings, operations, getSidebarMetadataEngineDeps());
  }
  async function persistSessionTagsToServer() {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.persistSessionTagsToServer) return engine.persistSessionTagsToServer(getSidebarMetadataEngineDeps());
    return persistDecorationsToServer();
  }
  function syncManifestSessionTags(force = false) {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.syncManifestSessionTags) return engine.syncManifestSessionTags(force, getSidebarMetadataEngineDeps());
    return syncManifestSessionTagsMeta(force, getSidebarMetadataEngineDeps());
  }
  function getRecommendedTagColor(existingTags: any) {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.getRecommendedTagColor) return engine.getRecommendedTagColor(existingTags);
    return getRecommendedTagColorMeta(existingTags, getSidebarMetadataEngineDeps());
  }
  function createSessionTag(name: string, color: any = null) {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.createSessionTag) return engine.createSessionTag(name, color, getSidebarMetadataEngineDeps());
    return createSessionTagMeta(name, color, getSidebarMetadataEngineDeps());
  }
  function updateSessionTag(tagId: string, updates: any) {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.updateSessionTag) return Boolean(engine.updateSessionTag(tagId, updates, getSidebarMetadataEngineDeps()));
    return updateSessionTagMeta(tagId, updates, getSidebarMetadataEngineDeps());
  }
  function deleteSessionTag(tagId: string) {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.deleteSessionTag) return Boolean(engine.deleteSessionTag(tagId, getSidebarMetadataEngineDeps()));
    return deleteSessionTagMeta(tagId, getSidebarMetadataEngineDeps());
  }
  function getSessionTagIds(sessionId: string): string[] {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.getSessionTagIds) return engine.getSessionTagIds(sessionId, getSidebarMetadataEngineDeps()) || [];
    return getSessionTagIdsMeta(sessionId, getSidebarMetadataEngineDeps());
  }
  function getSessionTags(sessionId: string): any[] {
    const validTags = readSessionTagsDefinitions();
    const validMap = new Map(validTags.map((t) => [t.id, t]));
    return getSessionTagIds(sessionId).map((id) => validMap.get(id)).filter(Boolean);
  }
  function toggleSessionTag(sessionId: string, tagId: string): boolean {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.toggleSessionTag) return Boolean(engine.toggleSessionTag(sessionId, tagId, getSidebarMetadataEngineDeps()));
    return toggleSessionTagMeta(sessionId, tagId, getSidebarMetadataEngineDeps());
  }
  function addSessionTag(sessionId: string, tagId: string): boolean {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.addSessionTag) return Boolean(engine.addSessionTag(sessionId, tagId, getSidebarMetadataEngineDeps()));
    return addSessionTagMeta(sessionId, tagId, getSidebarMetadataEngineDeps());
  }
  function clearSessionTags(sessionId: string): boolean {
    const engine = deps.getSidebarMetadataEngine?.();
    if (engine?.clearSessionTags) return Boolean(engine.clearSessionTags(sessionId, getSidebarMetadataEngineDeps()));
    return clearSessionTagsMeta(sessionId, getSidebarMetadataEngineDeps());
  }

  function registerDurableLifecycle(initialRawEnhancementStorage: string | null): void {
    restorePendingDecorationOperationsFromStorage();
    if (isDurableStateEnabled()) {
      const initialPreferences = collectPreferenceSnapshotValues();
      if (initialRawEnhancementStorage !== null) initialPreferences[deps.enhancementSettingsStorageKey] = initialRawEnhancementStorage;
      if (Object.keys(initialPreferences).length > 0) {
        queuePreferencesSnapshotIfNeeded(initialPreferences);
      }
    }
    if (isDurableStateEnabled() && deps.getPendingDecorationOperations().length > 0) {
      void persistDecorationsToServer();
    }
    if (typeof win?.addEventListener === "function") {
      win.addEventListener("pi-enh-native-decorations-ready", () => {
        if (deps.isDisposed()) return;
        restorePendingDecorationOperationsFromStorage();
        if (isDurableStateEnabled() && deps.getPendingDecorationOperations().length > 0) void persistDecorationsToServer();
      }, { once: true });
      const handleDurableStateOnline = () => {
        if (deps.isDisposed() || !isDurableStateEnabled()) return;
        if (deps.getPendingDecorationOperations().length > 0) {
          resetDurableRetry();
          void persistDecorationsToServer();
        }
      };
      win.addEventListener("online", handleDurableStateOnline);
      const handleStorageOutboxEvent = (e: any) => {
        if (deps.isDisposed() || !isDurableStateEnabled()) return;
        if (e && e.key && e.key.startsWith(deps.decorationOpPrefix)) {
          restorePendingDecorationOperationsFromStorage();
          if (deps.getPendingDecorationOperations().length > 0) scheduleDurableStateRetry();
        }
      };
      win.addEventListener("storage", handleStorageOutboxEvent);
      deps.activeCleanups.push(() => {
        try { win.removeEventListener("online", handleDurableStateOnline); } catch {}
        try { win.removeEventListener("storage", handleStorageOutboxEvent); } catch {}
        resetDurableRetry();
        const resolvers = deps.getPendingPersistDecorationsResolvers();
        resolvers.splice(0).forEach((r) => r(false));
        const timer = deps.getPendingPersistDecorationsTimer();
        if (timer) {
          clearTimeout(timer);
          deps.setPendingPersistDecorationsTimer(null);
        }
      });
    }
  }

  function getArchiveIdbRuntime() {
    if (archiveIdbRuntime) return archiveIdbRuntime;
    archiveIdbRuntime = createArchiveIdbRuntime({
      window: win,
      localStorage: storage,
      archivedSessionStorageKey: deps.archivedSessionStorageKey,
      archivedRevisionStorageKey: deps.archivedRevisionStorageKey,
      knownSessionTitles: deps.knownSessionTitles,
      getRecentlyRestoredArchivedIds: deps.getRecentlyRestoredArchivedIds,
      markSessionAsRecentlyArchived: deps.markSessionAsRecentlyArchived,
      unmarkSessionAsRecentlyArchived: deps.unmarkSessionAsRecentlyArchived,
      markSessionAsRecentlyRestored: deps.markSessionAsRecentlyRestored,
      unmarkSessionAsRecentlyRestored: deps.unmarkSessionAsRecentlyRestored,
      getHasPendingArchivedPush: deps.getHasPendingArchivedPush,
      setHasPendingArchivedPush: deps.setHasPendingArchivedPush,
      requestSessionListRefresh: deps.requestSessionListRefresh,
      onRerenderSessions: deps.onRerenderSessions,
    });
    return archiveIdbRuntime;
  }

  const archiveStateCacheProxy = {
    get legacy() { return getArchiveIdbRuntime().getArchiveStateCache()?.legacy || { blocked: true }; },
    get generation() { return getArchiveIdbRuntime().getArchiveStateCache()?.generation ?? null; },
    get revision() { return getArchiveIdbRuntime().getArchiveStateCache()?.revision ?? 0; },
  };
  function archiveStatePresent(): boolean {
    return Boolean(getArchiveIdbRuntime().getArchiveStateCache());
  }
  function normalizeArchivedEntry(item: any) {
    return getArchiveIdbRuntime().normalizeArchivedEntry(item);
  }
  const readArchiveStateFresh = () => getArchiveIdbRuntime().readArchiveStateFresh();
  const mutateArchiveState = (mutator: any) => getArchiveIdbRuntime().mutateArchiveState(mutator);
  const refreshArchiveStateCache = () => getArchiveIdbRuntime().refreshArchiveStateCache();
  const readStoredArchivedEntries = () => getArchiveIdbRuntime().readStoredArchivedEntries();
  const writeStoredArchivedEntries = (entries: any, expectedGeneration?: any) => getArchiveIdbRuntime().writeStoredArchivedEntries(entries, expectedGeneration);
  const commitArchiveSnapshotAndBase = (expectedGeneration: any, entries: any, baseEntries: any, revision: any, clearOperations: any = null) =>
    getArchiveIdbRuntime().commitArchiveSnapshotAndBase(expectedGeneration, entries, baseEntries, revision, clearOperations);
  const archiveRecordEqual = (left: any, right: any) => getArchiveIdbRuntime().archiveRecordEqual(left, right);
  const archiveEntryMap = (entries: any) => getArchiveIdbRuntime().archiveEntryMap(entries);
  const reconcileArchiveSnapshots = (baseEntries: any, localEntries: any, remoteEntries: any) =>
    getArchiveIdbRuntime().reconcileArchiveSnapshots(baseEntries, localEntries, remoteEntries);
  async function readArchiveServerSnapshot(options?: { bypassCache?: boolean }) {
    return getArchiveIdbRuntime().readArchiveServerSnapshot(options);
  }
  const setArchiveSyncStatus = (status: string, details: any = {}) => getArchiveIdbRuntime().setArchiveSyncStatus(status, details);
  const refreshArchiveIntentView = () => getArchiveIdbRuntime().refreshArchiveIntentView();
  const performArchiveIntentMutation = (inputSpecs: any) => getArchiveIdbRuntime().performArchiveIntentMutation(inputSpecs);
  const retryPendingArchiveIntents = () => getArchiveIdbRuntime().retryPendingArchiveIntents();
  const fencePendingArchiveIntent = (sid: string, opId: string) => getArchiveIdbRuntime().fencePendingArchiveIntent(sid, opId);

  function getArchiveStateEngineDeps(): any {
    return {
      isDisposed: deps.isDisposed,
      isLoginPage: deps.isLoginPage ?? (() => false),
      isPluginEnabled: deps.isPluginEnabled,
      getPluginSetting: deps.getPluginSetting,
      setPluginSetting: deps.setPluginSetting,
      knownSessionsMap: deps.knownSessionsMap,
      knownSessionTitles: deps.knownSessionTitles,
      computeSessionTitle: deps.computeSessionTitle,
      readArchiveStateFresh,
      writeStoredArchivedEntries,
      readStoredArchivedEntries,
      commitArchiveSnapshotAndBase,
      readArchiveServerSnapshot,
      reconcileArchiveSnapshots,
      normalizeArchivedEntry,
      archiveEntryMap,
      archiveRecordEqual,
      setArchiveSyncStatus,
      refreshArchiveIntentView,
      performArchiveIntentMutation,
      getLocalArchivedRevision: deps.getLocalArchivedRevision,
      setLocalArchivedRevision: deps.setLocalArchivedRevision,
      readStoredSessionIds,
      writeStoredSessionIds,
      getPinnedStorageKey: () => deps.pinnedSessionStorageKey,
      getArchivedStorageKey: () => deps.archivedSessionStorageKey,
      getCrossDeviceSyncChannel: deps.getCrossDeviceSyncChannel ?? (() => null),
      runWithModelsConfigLock,
      fetchModelsConfigBounded,
      requestSessionListRefresh: deps.requestSessionListRefresh,
      reconcileUnreadSessions: deps.reconcileUnreadSessions,
      isSessionRecentlyArchived: deps.isSessionRecentlyArchived,
      getLatestKnownSessionGroups: deps.getLatestKnownSessionGroups,
      processSessionGroups,
      showToast: deps.showToast,
      sessionArchiveIcon: deps.sessionArchiveIcon,
    };
  }

  function readStoredSessionIds(storageKey: string): Set<string> {
    if (storageKey === deps.archivedSessionStorageKey) {
      const stored = readStoredArchivedEntries();
      if (stored.length > 0) return new Set(stored.map((e: any) => e.id));
      return new Set();
    }
    let localParsed: string[] = [];
    let hasLocalRecord = false;
    try {
      const raw = storage?.getItem?.(storageKey);
      if (raw !== null && raw !== undefined) {
        hasLocalRecord = true;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) localParsed = parsed.filter((id) => typeof id === "string" && id);
      }
    } catch {}
    if (storageKey === deps.pinnedSessionStorageKey && !hasLocalRecord) {
      const manifestIds = readManifestPinnedIds();
      if (manifestIds.length > 0) return new Set(manifestIds);
    }
    return new Set(localParsed);
  }
  function writeStoredSessionIds(storageKey: string, ids: Set<string> | string[]): void {
    try {
      storage?.setItem?.(storageKey, JSON.stringify([...ids]));
    } catch {}
  }

  function isSessionDeleted(sessionId: string): boolean {
    return isSessionDeletedImpl(sessionId, deps.getPendingDeletedSessionIds(), deps.getConfirmedDeletedSessionIds());
  }
  function markSessionAsDeleted(sessionId: string, retentionMs = 60000): void {
    if (!sessionId) return;
    deps.getPendingDeletedSessionIds().add(sessionId);
    deps.getConfirmedDeletedSessionIds().set(sessionId, Date.now() + retentionMs);
    const queue = deps.getPendingModelMetadataQueue();
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i] === sessionId) queue.splice(i, 1);
    }
    deps.getSessionModelControllers().get(sessionId)?.abort();
    try { deps.onRerenderSessions?.(); } catch {}
  }
  function markSessionDeleteConfirmed(sessionId: string, retentionMs = 60000): void {
    if (!sessionId) return;
    deps.getPendingDeletedSessionIds().delete(sessionId);
    deps.getConfirmedDeletedSessionIds().set(sessionId, Date.now() + retentionMs);
  }
  function restoreSessionDeleteState(sessionId: string): void {
    if (!sessionId) return;
    deps.getPendingDeletedSessionIds().delete(sessionId);
    deps.getConfirmedDeletedSessionIds().delete(sessionId);
    deps.publishSessionModelMetadata(sessionId);
    try { deps.onRerenderSessions?.(); } catch {}
  }

  function persistPinnedSessionsToServer(pinnedIdsSet: Set<string>) {
    return persistPinnedSessionsToServerState(pinnedIdsSet, getArchiveStateEngineDeps());
  }
  function syncManifestPinnedEntries(force = false) {
    return syncManifestPinnedEntriesState(force, getArchiveStateEngineDeps());
  }
  function persistArchivedSessionsToServer(entriesToPersist: any, customRevision?: any, immediate = false, automatic = false) {
    return persistArchivedSessionsToServerState(entriesToPersist, customRevision, immediate, automatic, getArchiveStateEngineDeps());
  }
  function syncArchivedTitles() {
    return syncArchivedTitlesState(getArchiveStateEngineDeps());
  }
  function syncManifestArchivedEntries(force = false) {
    return syncManifestArchivedEntriesState(force, getArchiveStateEngineDeps());
  }
  function toggleSessionPin(sessionId: string): boolean {
    return toggleSessionPinState(sessionId, getArchiveStateEngineDeps());
  }
  async function archiveSession(sessionId: string, meta: any = {}) {
    return archiveSessionState(sessionId, meta, getArchiveStateEngineDeps());
  }
  async function restoreArchivedSessions(sessionIds: string[]) {
    return restoreArchivedSessionsState(sessionIds, getArchiveStateEngineDeps());
  }
  async function restoreArchivedSession(sessionId: string) {
    return restoreArchivedSessionState(sessionId, getArchiveStateEngineDeps());
  }
  async function handleSessionWakeupIfArchived(sessionId: string): Promise<boolean> {
    return handleSessionWakeupIfArchivedState(sessionId, getArchiveStateEngineDeps());
  }
  function getArchiveRetentionDays(): number {
    return getArchiveRetentionDaysState(getArchiveStateEngineDeps());
  }
  function setArchiveRetentionDays(days: number) {
    return setArchiveRetentionDaysState(days, getArchiveStateEngineDeps());
  }
  async function purgeExpiredArchives(): Promise<number> {
    return purgeExpiredArchivesState(getArchiveStateEngineDeps());
  }
  function isArchiveAutoRestoreOnPromptEnabled(): boolean {
    return isArchiveAutoRestoreOnPromptEnabledState(getArchiveStateEngineDeps());
  }

  let archiveRestoreCleanupQueue: Promise<void> | null = null;
  function cleanupDeletedSessionEverywhere(sessionId: string, restoreArchivedOverride?: (sid: string) => Promise<any>): void {
    if (!sessionId) return;
    try { deps.sessionMemoryCache.delete(sessionId); } catch {}
    try { void Promise.resolve(deps.invalidatePersistentSession(sessionId)).catch(() => {}); } catch {}
    try { deps.knownSessionsMap.delete(sessionId); } catch {}
    try { deps.knownSessionTitles.delete(sessionId); } catch {}
    try { deps.persistentSessionEpochs.delete(sessionId); } catch {}
    try { deps.markSessionRunning(sessionId, false); } catch {}
    try {
      const pinnedIds = readStoredSessionIds(deps.pinnedSessionStorageKey);
      if (pinnedIds.has(sessionId)) {
        pinnedIds.delete(sessionId);
        writeStoredSessionIds(deps.pinnedSessionStorageKey, pinnedIds);
        removeFromPinnedManifestCache(sessionId);
        void persistPinnedSessionsToServer(pinnedIds);
      }
      if (!sessionId.startsWith("codex:")) {
        const doRestore = restoreArchivedOverride ?? restoreArchivedSession;
        const shouldRestore = restoreArchivedOverride
          ? true
          : readStoredArchivedEntries().some((entry: any) => entry?.id === sessionId);
        if (shouldRestore) {
          const invokeRestore = () => Promise.resolve(doRestore(sessionId))
            .then((result: any) => {
              if (!result?.ok) errLog("[pi-enh] 删除会话后的归档还原未确认:", result?.error || "状态待确认");
            })
            .catch(() => {});
          const prev = archiveRestoreCleanupQueue;
          const tail = (prev ? prev.then(invokeRestore) : invokeRestore()).finally(() => {
            if (archiveRestoreCleanupQueue === tail) archiveRestoreCleanupQueue = null;
          });
          archiveRestoreCleanupQueue = tail;
        }
      }
      try { clearSessionTags(sessionId); } catch {}
      try { discardPromptSubmissionsForSession(sessionId); } catch {}
      try { clearDraft(sessionId); } catch {}
      try { deleteSessionViewSnapshot(sessionId); } catch {}
      try { clearTabOpenSession(sessionId); } catch {}
      try {
        const raw = storage?.getItem?.("pi-web:last-open-by-workspace");
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            for (const [workspaceKey, rememberedId] of Object.entries(parsed as Record<string, unknown>)) {
              if (rememberedId === sessionId) clearLastOpen(workspaceKey, storage);
            }
          }
        }
      } catch {}
      try {
        const uIds = deps.readUnreadSessionIds();
        if (uIds.has(sessionId)) {
          uIds.delete(sessionId);
          deps.writeUnreadSessionIds(uIds);
          deps.onClearUnreadSession?.(sessionId);
        }
      } catch {}
    } catch {}
  }

  function ensureSessionLayoutSnapshot(groups: any[]) {
    return ensureSessionLayoutSnapshotMeta(groups, getSidebarMetadataEngineDeps());
  }
  function getSessionItemHeight(sessionId: string): number {
    return getSessionItemHeightMeta(sessionId, getSidebarMetadataEngineDeps());
  }
  function getSessionSectionLayout(groups: any[]) {
    if (!Array.isArray(groups) || groups.length === 0) {
      return { pinnedCount: 0, pinnedHeaderHeight: deps.sessionPinnedHeaderHeight, recentsTop: null, recentsHeaderHeight: deps.sessionRecentsHeaderHeight };
    }
    const snapshot = ensureSessionLayoutSnapshot(groups);
    const pinnedCount = snapshot?.pinnedCount || 0;
    return {
      pinnedCount,
      pinnedHeaderHeight: deps.sessionPinnedHeaderHeight,
      recentsTop: pinnedCount > 0 && pinnedCount < groups.length ? snapshot?.recentsHeaderTop ?? null : null,
      recentsHeaderHeight: deps.sessionRecentsHeaderHeight,
    };
  }
  function getPinnedSessionCount(groups: any[]): number {
    return getSessionSectionLayout(groups).pinnedCount;
  }
  function getSessionHeadersHeight(groups: any[]): number {
    if (!Array.isArray(groups) || groups.length === 0) return 0;
    const snapshot = ensureSessionLayoutSnapshot(groups);
    return snapshot ? snapshot.headersHeight : 0;
  }
  function getSessionItemTop(index: number, groups: any[]): number {
    return getSessionItemTopMeta(index, groups, getSidebarMetadataEngineDeps(), getPinnedSessionCount);
  }
  function getSidebarGroupsDeps(): any {
    return {
      isPluginEnabled: deps.isPluginEnabled,
      readStoredSessionIds,
      pinnedStorageKey: deps.pinnedSessionStorageKey,
      archivedStorageKey: deps.archivedSessionStorageKey,
      activeSessionFilterTagId: deps.getActiveSessionFilterTagId(),
      readSessionTagMappings,
      knownSessionsMap: deps.knownSessionsMap,
      knownSessionTitles: deps.knownSessionTitles,
      computeSessionTitle: deps.computeSessionTitle,
      isSessionDeleted,
      setLatestKnownSessionGroups: deps.setLatestKnownSessionGroups,
      getCurrentProjectStatusKey: deps.getCurrentProjectStatusKey,
      getSessionProjectStatusKey: deps.getSessionProjectStatusKey,
    };
  }
  function processSessionGroups(groups: any[]) {
    return processSessionGroupsList(groups, getSidebarGroupsDeps());
  }
  function processSearchResults(results: any[]) {
    return processSearchResultsGroups(results, getSidebarGroupsDeps());
  }
  function getSearchArchiveSnapshot() {
    const cache = getArchiveIdbRuntime().getArchiveStateCache() ?? null;
    return {
      enabled: deps.isPluginEnabled("session-pin-archive"),
      ready: Boolean(cache),
      blocked: !cache || Boolean(cache.legacy?.blocked),
      generation: cache?.generation ?? null,
      ids: deps.isPluginEnabled("session-pin-archive") ? [...readStoredSessionIds(deps.archivedSessionStorageKey)] : [],
    };
  }

  return {
    getDecorationsBridge,
    runWithModelsConfigLock,
    fetchModelsConfigBounded,
    isDurableStateEnabled,
    getDurableStateBaseUrl,
    getDurableStateInstanceParam,
    getLocalDurableStateRevision,
    setLocalDurableStateRevision,
    getLocalSessionColorsRevision,
    setLocalSessionColorsRevision,
    getLocalSessionTagsRevision,
    setLocalSessionTagsRevision,
    notifySaveWarning,
    resetDurableRetry,
    scheduleDurableStateRetry,
    isValidDurablePostResponse,
    generateDecorationOpUuid,
    collectPreferenceSnapshotValues,
    queuePreferencesSnapshotIfNeeded,
    restorePendingDecorationOperationsFromStorage,
    applyDurableStateToLocal,
    syncDurableState,
    recordDecorationOperation,
    applyDecorationOperations,
    applyLocalTagRemap,
    persistDecorationsToServer,
    persistSessionColorsToServer,
    syncManifestSessionColors,
    readSessionColors,
    writeSessionColors,
    getSidebarMetadataEngineDeps,
    saveSessionTagsBackupSnapshotIfNeeded,
    replayPendingDecorationOperations,
    persistSessionTagsToServer,
    syncManifestSessionTags,
    readSessionTagsDefinitions,
    writeSessionTagsDefinitions,
    readSessionTagMappings,
    writeSessionTagMappings,
    getRecommendedTagColor,
    createSessionTag,
    updateSessionTag,
    deleteSessionTag,
    getSessionTagIds,
    getSessionTags,
    toggleSessionTag,
    addSessionTag,
    clearSessionTags,
    registerDurableLifecycle,
    getArchiveIdbRuntime,
    archiveStateCacheProxy,
    archiveStatePresent,
    normalizeArchivedEntry,
    readArchiveStateFresh,
    mutateArchiveState,
    refreshArchiveStateCache,
    readStoredArchivedEntries,
    writeStoredArchivedEntries,
    commitArchiveSnapshotAndBase,
    archiveRecordEqual,
    archiveEntryMap,
    reconcileArchiveSnapshots,
    readArchiveServerSnapshot,
    setArchiveSyncStatus,
    refreshArchiveIntentView,
    performArchiveIntentMutation,
    retryPendingArchiveIntents,
    fencePendingArchiveIntent,
    getArchiveStateEngineDeps,
    readStoredSessionIds,
    writeStoredSessionIds,
    isSessionDeleted,
    markSessionAsDeleted,
    markSessionDeleteConfirmed,
    restoreSessionDeleteState,
    cleanupDeletedSessionEverywhere,
    persistPinnedSessionsToServer,
    syncManifestPinnedEntries,
    persistArchivedSessionsToServer,
    syncArchivedTitles,
    syncManifestArchivedEntries,
    getSidebarGroupsDeps,
    processSessionGroups,
    processSearchResults,
    ensureSessionLayoutSnapshot,
    getSessionItemHeight,
    getSessionSectionLayout,
    getPinnedSessionCount,
    getSessionHeadersHeight,
    getSessionItemTop,
    toggleSessionPin,
    archiveSession,
    restoreArchivedSessions,
    restoreArchivedSession,
    handleSessionWakeupIfArchived,
    getArchiveRetentionDays,
    setArchiveRetentionDays,
    purgeExpiredArchives,
    isArchiveAutoRestoreOnPromptEnabled,
    getSearchArchiveSnapshot,
  };
}

export function computeSessionTitleImpl(session: any): string {
  if (!session) return "";
  if (session.name && session.name.trim()) return session.name.trim();
  if (session.firstMessage && session.firstMessage.trim()) {
    const line = session.firstMessage.trim().split(/\r?\n/)[0].trim();
    if (line.length > 60) return line.slice(0, 60) + "…";
    return line;
  }
  return session.id ? session.id.slice(0, 12) : "未命名会话";
}

export function extractSessionTitleFromRowImpl(row: any, fallbackId?: string): string {
  if (!row) return fallbackId ? fallbackId.slice(0, 12) : "";
  const titleEl = row.querySelector?.(".pi-enh-session-title") || row.querySelector?.("div:first-child > div:first-child");
  const text = (titleEl?.textContent || "").trim();
  if (text && text !== fallbackId) return text;
  return fallbackId ? fallbackId.slice(0, 12) : "";
}

export async function deleteArchivedSessionImpl(sessionId: string, opts: any): Promise<boolean> {
  if (!sessionId) throw new Error("缺少会话 ID");
  const win = opts.window;
  const path = `/api/sessions/${encodeURIComponent(sessionId)}`;
  const receipt = await opts.executeSessionDelete.call(win, sessionId, path, { method: "DELETE" }, opts.baseFetch);
  if (receipt.state !== "confirmed") throw receipt.error;
  const deletedIds: string[] = Array.isArray(receipt.deletedSessionIds) && receipt.deletedSessionIds.length > 0
    ? Array.from(new Set([sessionId, ...receipt.deletedSessionIds.filter((id: unknown) => typeof id === "string" && id)]))
    : [sessionId];
  try {
    const currentId = opts.getCurrentSessionId?.() || (win?.location ? new URLSearchParams(win.location.search).get("session") : null);
    if (typeof opts.notifySessionDeleted === "function") {
      for (const sid of deletedIds) opts.notifySessionDeleted(sid);
    } else {
      opts.requestSessionListRefresh?.(false, false);
    }
    if (currentId && deletedIds.includes(currentId) && win?.location) {
      const url = new URL(win.location.href);
      if (url.searchParams.get("session") === currentId) {
        url.searchParams.delete("session");
        win.history.replaceState(null, "", url.pathname + (url.search ? url.search : ""));
      }
    }
  } catch {}
  return true;
}

export function isSessionDeletedImpl(sessionId: string, pending: Set<string>, confirmed: Map<string, number>): boolean {
  if (!sessionId) return false;
  if (pending.has(sessionId)) return true;
  const expiresAt = confirmed.get(sessionId);
  if (expiresAt) {
    if (Date.now() < expiresAt) return true;
    confirmed.delete(sessionId);
  }
  return false;
}

export function markSessionAsDeletedImpl(
  sessionId: string,
  retentionMs: number,
  pending: Set<string>,
  confirmed: Map<string, number>,
  cancelModel: (id: string) => void,
  onRerenderSessions?: () => void,
): void {
  if (!sessionId) return;
  pending.add(sessionId);
  confirmed.set(sessionId, Date.now() + retentionMs);
  cancelModel(sessionId);
  try { onRerenderSessions?.(); } catch {}
}

export function restoreSessionDeleteStateImpl(
  sessionId: string,
  pending: Set<string>,
  confirmed: Map<string, number>,
  publishModel: (id: string) => void,
  onRerenderSessions?: () => void,
): void {
  if (!sessionId) return;
  pending.delete(sessionId);
  confirmed.delete(sessionId);
  publishModel(sessionId);
  try { onRerenderSessions?.(); } catch {}
}
