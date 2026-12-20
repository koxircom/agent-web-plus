/* eslint-disable @typescript-eslint/no-explicit-any */
import { discardPromptSubmissionsForSession } from "./prompt-submissions";
import { clearDraft } from "./draft-store";
import { deleteSessionViewSnapshot } from "./session-view-cache";
import { clearTabOpenSession } from "./tab-session";
import { clearLastOpen } from "./workspace-memory";
/**
 * Lazy-loaded registry helpers controller extracted from enhancement module 02:
 * durable decorations sync, models config locking, session tags CRUD/popover wiring,
 * archive IDB/state delegation, session deletion cleanup, and sidebar virtual layout.
 */

export const DEFAULT_TAG_PALETTE = [
  { name: "天蓝", color: "#38bdf8", bg: "rgba(56, 189, 248, 0.16)", border: "rgba(56, 189, 248, 0.35)" },
  { name: "翠绿", color: "#34d399", bg: "rgba(52, 211, 153, 0.16)", border: "rgba(52, 211, 153, 0.35)" },
  { name: "珊瑚橙", color: "#fb923c", bg: "rgba(251, 146, 60, 0.16)", border: "rgba(251, 146, 60, 0.35)" },
  { name: "玫红", color: "#f472b6", bg: "rgba(244, 114, 182, 0.16)", border: "rgba(244, 114, 182, 0.35)" },
  { name: "紫罗兰", color: "#a78bfa", bg: "rgba(167, 139, 250, 0.16)", border: "rgba(167, 139, 250, 0.35)" },
  { name: "青碧", color: "#2dd4bf", bg: "rgba(45, 212, 191, 0.16)", border: "rgba(45, 212, 191, 0.35)" },
  { name: "琥珀黄", color: "#facc15", bg: "rgba(250, 204, 21, 0.16)", border: "rgba(250, 204, 21, 0.35)" },
  { name: "朱红", color: "#fb7185", bg: "rgba(251, 113, 133, 0.16)", border: "rgba(251, 113, 133, 0.35)" },
  { name: "靛蓝", color: "#818cf8", bg: "rgba(129, 140, 248, 0.16)", border: "rgba(129, 140, 248, 0.35)" },
  { name: "薄荷绿", color: "#4ade80", bg: "rgba(74, 222, 128, 0.16)", border: "rgba(74, 222, 128, 0.35)" },
  { name: "洋红", color: "#e879f9", bg: "rgba(232, 121, 249, 0.16)", border: "rgba(232, 121, 249, 0.35)" },
  { name: "石墨灰", color: "#9ca3af", bg: "rgba(156, 163, 175, 0.16)", border: "rgba(156, 163, 175, 0.35)" },
];

export function getTagPaletteItem(colorHex: string) {
  return DEFAULT_TAG_PALETTE.find((p) => p.color.toLowerCase() === String(colorHex || "").toLowerCase()) || DEFAULT_TAG_PALETTE[0];
}

export function createRegistryHelpersController(deps: {
  window?: any;
  localStorage?: any;
  document?: any;
  consoleWarn?: (...args: any[]) => void;
  consoleError?: (...args: any[]) => void;
  isDisposed: () => boolean;
  isLoginPage?: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  getPluginSetting: (fid: string, k: string) => any;
  setPluginSetting: (fid: string, k: string, v: any) => void;
  getBaseFetch: () => any;
  consumeInitialDurableState?: () => any;
  getSidebarMetadataEngine: () => any;
  getArchiveIdbEngine: () => any;
  getArchiveStateEngine: () => any;
  getSidebarGroupsEngine: () => any;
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
  showToast?: (msg: string, icon?: any, duration?: number) => void;
  sessionArchiveIcon?: any;
  withMutationGuard?: (fn: () => void) => void;
  syncSessionTags: () => void;
  closeSessionTagsPopover: (alsoCloseMenu?: boolean) => void;
  getActiveSessionTagsTriggerItem: () => any;
  setActiveSessionTagsTriggerItem: (v: any) => void;
  triggerShortcutNavigation?: (id: string) => void;
  closeMenu?: () => void;
  requestSessionListRefresh: (loading?: boolean, force?: boolean) => void;
  reconcileUnreadSessions: () => void;
  getRecentlyRestoredArchivedIds: () => Set<string>;
  markSessionAsRecentlyArchived: (sid: string) => void;
  unmarkSessionAsRecentlyArchived: (sid: string) => void;
  markSessionAsRecentlyRestored: (sid: string) => void;
  unmarkSessionAsRecentlyRestored: (sid: string) => void;
  isSessionRecentlyArchived: (sid: string) => boolean;
  computeSessionTitle: (s: any) => string;
  getLocalArchivedRevision: () => number;
  setLocalArchivedRevision: (rev: number, gen?: any) => any;
  getHasPendingArchivedPush: () => boolean;
  setHasPendingArchivedPush: (v: boolean) => void;
  renderArchivedPanel?: (panel: any, nav: any) => void;
  getLatestKnownSessionGroups: () => any[];
  setLatestKnownSessionGroups: (g: any[]) => void;
  getActiveSessionFilterTagId: () => string;
  scheduleImmediateSidebarRowsSync: () => void;
  getCurrentProjectStatusKey?: () => any;
  getSessionProjectStatusKey?: (s: any) => any;
  getCrossDeviceSyncChannel?: () => any;
  saveSessionTagsBackupSnapshotIfNeeded?: (ld: any, lm: any, lr: any, rd: any, rm: any) => any;
  notifySaveWarningOverride?: (msg?: string) => void;
  isValidDurablePostResponseOverride?: (res: any, sentOpIds: any[]) => boolean;
  applyDurableStateToLocalOverride?: (state: any) => void;
  setLocalDurableStateRevisionOverride?: (rev: number) => void;
}) {
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const storage = deps.localStorage ?? win.localStorage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  const doc = deps.document ?? (typeof document !== "undefined" ? document : null);
  const warn = deps.consoleWarn ?? ((...a: any[]) => console.warn(...a));
  const errLog = deps.consoleError ?? ((...a: any[]) => console.error(...a));

  let modelsConfigLock: Promise<any> = Promise.resolve();
  let decorationOpSequence = 0;
  let activeDurableStateSyncPromise: Promise<void> | null = null;
  let archiveIdbRuntime: any = null;

  function getDecorationsBridge() {
    return win?.__PI_ENH_NATIVE_DECORATIONS__ ?? null;
  }

  function runWithModelsConfigLock<T>(task: () => Promise<T>): Promise<T> {
    const nextLock = modelsConfigLock.then(() => task(), () => task());
    modelsConfigLock = nextLock.catch(() => {});
    return nextLock;
  }

  async function fetchModelsConfigBounded(url: string, options: any = {}, timeoutMs = 15000) {
    const engine = deps.getSidebarMetadataEngine();
    if (engine?.fetchModelsConfigBounded) {
      return engine.fetchModelsConfigBounded(url, options, timeoutMs, {
        isDisposed: deps.isDisposed,
        getBaseFetch: deps.getBaseFetch,
      });
    }
    const activeFetch = deps.getBaseFetch() || win?.fetch || fetch;
    const resp = await activeFetch(url, options);
    const json = options?.readJson !== false && resp && (resp.ok || resp.status === 200) ? await resp.json() : null;
    return { resp, json };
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
  function removeSessionColorEffects(): void {
    if (!doc?.querySelectorAll) return;
    for (const row of doc.querySelectorAll("[data-pi-enh-session-color]")) row.removeAttribute("data-pi-enh-session-color");
  }
  function syncSessionColorEffects(): void {
    removeSessionColorEffects();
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
      syncSessionColorEffects,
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
    };
  }

  function saveSessionTagsBackupSnapshotIfNeeded(localDefs: any, localMappings: any, localRev: any, remoteDefs: any, remoteMappings: any) {
    return deps.getSidebarMetadataEngine()?.saveSessionTagsBackupSnapshotIfNeeded?.(localDefs, localMappings, localRev, remoteDefs, remoteMappings) || { needed: false, ok: true };
  }
  function replayPendingDecorationOperations(baseDefs: any, baseMappings: any, operations: any) {
    return deps.getSidebarMetadataEngine()?.replayPendingDecorationOperations?.(baseDefs, baseMappings, operations, getSidebarMetadataEngineDeps()) || { defs: baseDefs, mappings: baseMappings };
  }
  async function persistSessionTagsToServer() {
    return deps.getSidebarMetadataEngine()?.persistSessionTagsToServer?.(getSidebarMetadataEngineDeps()) ?? false;
  }
  function syncManifestSessionTags(force = false) {
    const engine = deps.getSidebarMetadataEngine();
    if (engine?.syncManifestSessionTags) return engine.syncManifestSessionTags(force, getSidebarMetadataEngineDeps());
    return Promise.resolve();
  }
  function getRecommendedTagColor(existingTags: any) {
    return deps.getSidebarMetadataEngine()?.getRecommendedTagColor?.(existingTags);
  }
  function createSessionTag(name: string, color: any = null) {
    return deps.getSidebarMetadataEngine()?.createSessionTag?.(name, color, getSidebarMetadataEngineDeps());
  }
  function updateSessionTag(tagId: string, updates: any) {
    return Boolean(deps.getSidebarMetadataEngine()?.updateSessionTag?.(tagId, updates, getSidebarMetadataEngineDeps()));
  }
  function deleteSessionTag(tagId: string) {
    return Boolean(deps.getSidebarMetadataEngine()?.deleteSessionTag?.(tagId, getSidebarMetadataEngineDeps()));
  }
  function getSessionTagIds(sessionId: string): string[] {
    return deps.getSidebarMetadataEngine()?.getSessionTagIds?.(sessionId, getSidebarMetadataEngineDeps()) || [];
  }
  function getSessionTags(sessionId: string): any[] {
    const validTags = readSessionTagsDefinitions();
    const validMap = new Map(validTags.map((t) => [t.id, t]));
    return getSessionTagIds(sessionId).map((id) => validMap.get(id)).filter(Boolean);
  }
  function toggleSessionTag(sessionId: string, tagId: string): boolean {
    return Boolean(deps.getSidebarMetadataEngine()?.toggleSessionTag?.(sessionId, tagId, getSidebarMetadataEngineDeps()));
  }
  function addSessionTag(sessionId: string, tagId: string): boolean {
    return Boolean(deps.getSidebarMetadataEngine()?.addSessionTag?.(sessionId, tagId, getSidebarMetadataEngineDeps()));
  }
  function clearSessionTags(sessionId: string): boolean {
    return Boolean(deps.getSidebarMetadataEngine()?.clearSessionTags?.(sessionId, getSidebarMetadataEngineDeps()));
  }

  function openSessionTagsPopover(sessionId: string, triggerItem: any, event: any, triggerRect: any): void {
    deps.closeSessionTagsPopover(false);
    if (!sessionId || !deps.isPluginEnabled("session-tags")) return;
    const openNative = win?.__PI_ENH_OPEN_NATIVE_SESSION_TAGS_POPOVER__;
    if (typeof openNative !== "function") return;
    deps.setActiveSessionTagsTriggerItem(triggerItem || null);
    openNative({
      sessionId,
      triggerItem: triggerItem || null,
      clientX: event?.clientX,
      clientY: event?.clientY,
      triggerRect: triggerRect || null,
      readDefinitions: readSessionTagsDefinitions,
      getSessionTagIds,
      getRecommendedColor: getRecommendedTagColor,
      toggleSessionTag,
      createSessionTag,
      clearSessionTags,
      openManageTags: () => deps.triggerShortcutNavigation?.("tags"),
      showToast: (msg: string) => { deps.showToast?.(msg); },
      closeMenu: () => { deps.closeMenu?.(); },
      onSyncTriggerClass: (item: any, open: boolean) => {
        if (!item) return;
        if (open) item.classList?.add?.("is-submenu-open");
        else item.classList?.remove?.("is-submenu-open");
      },
    });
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
    const eng = deps.getArchiveIdbEngine();
    if (!eng?.createArchiveIdbRuntime) return null;
    archiveIdbRuntime = eng.createArchiveIdbRuntime({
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
      renderArchivedPanel: (panel: any, nav: any) => deps.renderArchivedPanel?.(panel, nav),
    });
    return archiveIdbRuntime;
  }
  function withArchiveIdbRuntime<T>(fn: (rt: any) => T, fallbackValue: T): T {
    const rt = getArchiveIdbRuntime();
    return rt ? fn(rt) : fallbackValue;
  }
  const archiveStateCacheProxy = {
    get legacy() { return getArchiveIdbRuntime()?.getArchiveStateCache?.()?.legacy || { blocked: true }; },
    get generation() { return getArchiveIdbRuntime()?.getArchiveStateCache?.()?.generation ?? null; },
    get revision() { return getArchiveIdbRuntime()?.getArchiveStateCache?.()?.revision ?? 0; },
  };
  function archiveStatePresent(): boolean {
    return Boolean(getArchiveIdbRuntime()?.getArchiveStateCache?.());
  }
  function normalizeArchivedEntry(item: any) {
    const rt = getArchiveIdbRuntime();
    if (rt) return rt.normalizeArchivedEntry(item);
    if (!item) return null;
    const id = typeof item === "string" ? item.trim() : String(item.id || "").trim();
    return id ? { id, name: deps.knownSessionTitles?.get(id) || item.name || id, cwd: item.cwd || "", archivedAt: Number(item.archivedAt) || Date.now() } : null;
  }
  const readArchiveStateFresh = () => withArchiveIdbRuntime((rt) => rt.readArchiveStateFresh(), Promise.resolve({ invalid: true, error: "归档存储引擎尚未就绪" }));
  const mutateArchiveState = (mutator: any) => withArchiveIdbRuntime((rt) => rt.mutateArchiveState(mutator), Promise.resolve({ ok: false, error: "归档存储引擎尚未就绪" }));
  const refreshArchiveStateCache = () => withArchiveIdbRuntime((rt) => rt.refreshArchiveStateCache(), Promise.resolve(false));
  const readStoredArchivedEntries = () => withArchiveIdbRuntime((rt) => rt.readStoredArchivedEntries(), []);
  const writeStoredArchivedEntries = (entries: any, expectedGeneration?: any) => withArchiveIdbRuntime((rt) => rt.writeStoredArchivedEntries(entries, expectedGeneration), Promise.resolve(false));
  const commitArchiveSnapshotAndBase = (expectedGeneration: any, entries: any, baseEntries: any, revision: any, clearOperations: any = null) =>
    withArchiveIdbRuntime((rt) => rt.commitArchiveSnapshotAndBase(expectedGeneration, entries, baseEntries, revision, clearOperations), Promise.resolve({ ok: false, error: "归档存储引擎尚未就绪" }));
  const archiveRecordEqual = (left: any, right: any) => {
    const rt = getArchiveIdbRuntime();
    return rt ? rt.archiveRecordEqual(left, right) : JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
  };
  const archiveEntryMap = (entries: any) => withArchiveIdbRuntime((rt) => rt.archiveEntryMap(entries), new Map());
  const reconcileArchiveSnapshots = (baseEntries: any, localEntries: any, remoteEntries: any) =>
    withArchiveIdbRuntime((rt) => rt.reconcileArchiveSnapshots(baseEntries, localEntries, remoteEntries), { status: "unverified", local: localEntries, remote: remoteEntries });
  async function readArchiveServerSnapshot() {
    const rt = getArchiveIdbRuntime();
    if (!rt) throw new Error("归档存储引擎尚未就绪");
    return rt.readArchiveServerSnapshot();
  }
  const setArchiveSyncStatus = (status: string, details: any = {}) => withArchiveIdbRuntime((rt) => rt.setArchiveSyncStatus(status, details), undefined);
  const refreshArchiveIntentView = () => withArchiveIdbRuntime((rt) => rt.refreshArchiveIntentView(), undefined);
  const performArchiveIntentMutation = (inputSpecs: any) => withArchiveIdbRuntime((rt) => rt.performArchiveIntentMutation(inputSpecs), Promise.resolve({ ok: false, count: 0, error: "归档存储引擎尚未就绪" }));
  const retryPendingArchiveIntents = () => withArchiveIdbRuntime((rt) => rt.retryPendingArchiveIntents(), Promise.resolve({ ok: false, count: 0, error: "归档存储引擎尚未就绪" }));
  const fencePendingArchiveIntent = (sessionId: string, operationId: string) => withArchiveIdbRuntime((rt) => rt.fencePendingArchiveIntent(sessionId, operationId), Promise.resolve({ ok: false, error: "归档存储引擎尚未就绪" }));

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
      syncSessionSectionHeaders,
      renderArchivedPanel: (panel: any, nav: any) => deps.renderArchivedPanel?.(panel, nav),
      showToast: deps.showToast,
      sessionArchiveIcon: deps.sessionArchiveIcon,
    };
  }

  function readStoredSessionIds(storageKey: string): Set<string> {
    if (storageKey === deps.archivedSessionStorageKey) {
      const stored = readStoredArchivedEntries();
      if (stored.length > 0) return new Set(stored.map((e: any) => e.id));
      const rawArchive = withArchiveIdbRuntime(
        (rt) => (typeof rt.readRawStoredArchivedState === "function" ? rt.readRawStoredArchivedState() : { exists: true }),
        { exists: false },
      );
      if (!rawArchive?.exists) {
        const bootstrapArchived = win?.__PI_ENH_BOOTSTRAP_ARCHIVED_IDS__;
        if (Array.isArray(bootstrapArchived) && bootstrapArchived.length > 0) {
          return new Set(bootstrapArchived.filter((id: unknown): id is string => typeof id === "string" && id.length > 0));
        }
      }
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
      const manifestIds = deps.getArchiveStateEngine()?.readManifestPinnedIds?.() || [];
      if (manifestIds.length > 0) return new Set(manifestIds);
    }
    return new Set(localParsed);
  }
  function writeStoredSessionIds(storageKey: string, ids: Set<string>): void {
    try {
      storage?.setItem?.(storageKey, JSON.stringify([...ids]));
    } catch {}
  }

  function isSessionDeleted(sessionId: string): boolean {
    if (!sessionId) return false;
    if (deps.getPendingDeletedSessionIds().has(sessionId)) return true;
    const confirmed = deps.getConfirmedDeletedSessionIds();
    const expiresAt = confirmed.get(sessionId);
    if (expiresAt) {
      if (Date.now() < expiresAt) return true;
      confirmed.delete(sessionId);
    }
    return false;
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
    try { win?.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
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
    try { win?.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
  }

  function persistPinnedSessionsToServer(pinnedIdsSet: Set<string>) {
    return deps.getArchiveStateEngine()?.persistPinnedSessionsToServer?.(pinnedIdsSet, getArchiveStateEngineDeps()) || Promise.resolve(false);
  }
  function syncManifestPinnedEntries(force = false) {
    return deps.getArchiveStateEngine()?.syncManifestPinnedEntries?.(force, getArchiveStateEngineDeps()) || Promise.resolve();
  }
  function persistArchivedSessionsToServer(entriesToPersist: any, customRevision?: any, immediate = false, automatic = false) {
    return deps.getArchiveStateEngine()?.persistArchivedSessionsToServer?.(entriesToPersist, customRevision, immediate, automatic, getArchiveStateEngineDeps()) || Promise.resolve(false);
  }
  function syncArchivedTitles() {
    return deps.getArchiveStateEngine()?.syncArchivedTitles?.(getArchiveStateEngineDeps()) || Promise.resolve();
  }
  function syncManifestArchivedEntries(force = false) {
    return deps.getArchiveStateEngine()?.syncManifestArchivedEntries?.(force, getArchiveStateEngineDeps()) || Promise.resolve();
  }
  function toggleSessionPin(sessionId: string): boolean {
    return Boolean(deps.getArchiveStateEngine()?.toggleSessionPin?.(sessionId, getArchiveStateEngineDeps()));
  }
  async function archiveSession(sessionId: string, meta: any = {}) {
    return (await deps.getArchiveStateEngine()?.archiveSession?.(sessionId, meta, getArchiveStateEngineDeps())) || { ok: false, count: 0, error: "归档引擎未就绪" };
  }
  async function restoreArchivedSessions(sessionIds: string[]) {
    return (await deps.getArchiveStateEngine()?.restoreArchivedSessions?.(sessionIds, getArchiveStateEngineDeps())) || { ok: false, count: 0, error: "归档引擎未就绪" };
  }
  async function restoreArchivedSession(sessionId: string) {
    return (await deps.getArchiveStateEngine()?.restoreArchivedSession?.(sessionId, getArchiveStateEngineDeps())) || { ok: false, count: 0, error: "归档引擎未就绪" };
  }
  async function handleSessionWakeupIfArchived(sessionId: string): Promise<boolean> {
    return Boolean(await deps.getArchiveStateEngine()?.handleSessionWakeupIfArchived?.(sessionId, getArchiveStateEngineDeps()));
  }
  function getArchiveRetentionDays(): number {
    return deps.getArchiveStateEngine()?.getArchiveRetentionDays?.(getArchiveStateEngineDeps()) ?? 60;
  }
  function setArchiveRetentionDays(days: number) {
    return deps.getArchiveStateEngine()?.setArchiveRetentionDays?.(days, getArchiveStateEngineDeps());
  }
  async function purgeExpiredArchives(): Promise<number> {
    return (await deps.getArchiveStateEngine()?.purgeExpiredArchives?.(getArchiveStateEngineDeps())) || 0;
  }
  function isArchiveAutoRestoreOnPromptEnabled(): boolean {
    return deps.getArchiveStateEngine()?.isArchiveAutoRestoreOnPromptEnabled?.(getArchiveStateEngineDeps()) ?? deps.getPluginSetting("session-pin-archive", "autoRestoreOnPrompt") === 1;
  }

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
        if (Array.isArray(win?.__PI_ENH_PINNED_MANIFEST__)) {
          win.__PI_ENH_PINNED_MANIFEST__ = win.__PI_ENH_PINNED_MANIFEST__.filter((e: any) => (typeof e === "string" ? e !== sessionId : e?.id !== sessionId));
        }
        void persistPinnedSessionsToServer(pinnedIds);
      }
      if (!sessionId.startsWith("codex:")) {
        const doRestore = restoreArchivedOverride ?? restoreArchivedSession;
        void doRestore(sessionId).then((result: any) => {
          if (!result?.ok) errLog("[pi-enh] 删除会话后的归档还原未确认:", result?.error || "状态待确认");
        });
      }
      try { clearSessionTags(sessionId); } catch {}
      try { discardPromptSubmissionsForSession(sessionId); } catch {}
      try { clearDraft(sessionId); } catch {}
      try { deleteSessionViewSnapshot(sessionId); } catch {}
      try { clearTabOpenSession(sessionId); } catch {}
      try {
        const storage = deps.localStorage ?? win?.localStorage ?? null;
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
          if (typeof win?.__PI_ENH_SET_UNREAD_SESSION__ === "function") {
            win.__PI_ENH_SET_UNREAD_SESSION__(sessionId, false);
          }
        }
      } catch {}
    } catch {}
  }

  function ensureSessionLayoutSnapshot(groups: any[]) {
    return deps.getSidebarMetadataEngine()?.ensureSessionLayoutSnapshot?.(groups, getSidebarMetadataEngineDeps()) || null;
  }
  function getSessionItemHeight(sessionId: string): number {
    return deps.getSidebarMetadataEngine()?.getSessionItemHeight?.(sessionId, getSidebarMetadataEngineDeps()) || deps.sessionNormalItemHeight;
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
      recentsTop: pinnedCount > 0 && pinnedCount < groups.length ? snapshot.recentsHeaderTop : null,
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
    const engine = deps.getSidebarMetadataEngine();
    if (engine?.getSessionItemTop) return engine.getSessionItemTop(index, groups, getSidebarMetadataEngineDeps(), getPinnedSessionCount);
    return deps.sessionNormalItemHeight * index;
  }
  function getSessionHeaders(r: any, groups: any[]) {
    return deps.getSidebarMetadataEngine()?.getSessionHeaders?.(r, groups, getSessionSectionLayout) || [];
  }
  function resolveVirtualContainerSessionGroups(entries: any) {
    return deps.getSidebarMetadataEngine()?.resolveVirtualContainerSessionGroups?.(entries, deps.getLatestKnownSessionGroups()) || null;
  }
  function removeSessionSectionHeaders(targetContainer: any = null): void {
    if (!doc) return;
    const scope = targetContainer && typeof targetContainer.querySelectorAll === "function" ? targetContainer : doc;
    const fallbackNodes = scope.querySelectorAll?.('.pi-enh-session-section-header[data-pi-enh-fallback="true"]');
    if (!fallbackNodes || fallbackNodes.length === 0) return;
    const doRemove = () => {
      for (const node of fallbackNodes) {
        if (typeof node.closest === "function" && node.closest("[data-pi-native-session-list-root='true']")) continue;
        if (targetContainer && node.parentElement !== targetContainer) continue;
        node.remove();
      }
    };
    if (deps.withMutationGuard) deps.withMutationGuard(doRemove);
    else doRemove();
  }
  function applySessionSectionHeaderStyle(el: any, section: any, topPx: number): void {
    deps.getSidebarGroupsEngine()?.applySessionSectionHeaderStyle?.(el, section, topPx, deps.sessionPinnedHeaderHeight, deps.sessionRecentsHeaderHeight);
  }
  function syncSessionSectionHeaders(): void {
    deps.getSidebarGroupsEngine()?.syncSessionSectionHeaders?.(getSidebarGroupsDeps());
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
      getLatestKnownSessionGroups: deps.getLatestKnownSessionGroups,
      scheduleImmediateSidebarRowsSync: deps.scheduleImmediateSidebarRowsSync,
      getCurrentProjectStatusKey: deps.getCurrentProjectStatusKey,
      getSessionProjectStatusKey: deps.getSessionProjectStatusKey,
      isDisposed: deps.isDisposed,
      removeSessionSectionHeaders,
      resolveVirtualContainerSessionGroups,
      getPinnedSessionCount,
      getSessionSectionLayout,
      withMutationGuard: deps.withMutationGuard,
      sessionPinnedHeaderHeight: deps.sessionPinnedHeaderHeight,
      sessionRecentsHeaderHeight: deps.sessionRecentsHeaderHeight,
    };
  }
  function processSessionGroups(groups: any[]) {
    const eng = deps.getSidebarGroupsEngine();
    return eng?.processSessionGroups ? eng.processSessionGroups(groups, getSidebarGroupsDeps()) : groups;
  }
  function processSearchResults(results: any[]) {
    const eng = deps.getSidebarGroupsEngine();
    return eng?.processSearchResults ? eng.processSearchResults(results, getSidebarGroupsDeps()) : results;
  }
  function getSearchArchiveSnapshot() {
    const cache = getArchiveIdbRuntime()?.getArchiveStateCache?.() ?? null;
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
    removeSessionColorEffects,
    syncSessionColorEffects,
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
    openSessionTagsPopover,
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
    getSessionHeaders,
    resolveVirtualContainerSessionGroups,
    removeSessionSectionHeaders,
    applySessionSectionHeaderStyle,
    syncSessionSectionHeaders,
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


export const SESSION_ODOO_ADDON_BASE_MARGIN = 4;
export const SESSION_ODOO_ADDON_ROW_HEIGHT = 24;

export function getSessionOdooAddonsExtraHeightImpl(addonsCount: number): number {
  if (!addonsCount || addonsCount <= 0) return 0;
  return SESSION_ODOO_ADDON_BASE_MARGIN + addonsCount * SESSION_ODOO_ADDON_ROW_HEIGHT;
}

export function isLatestSessionForOdooAddonImpl(sessionId: string, technical: string, manifest: any): boolean {
  if (typeof sessionId !== "string" || !sessionId.trim()) return false;
  if (typeof technical !== "string" || !/^[a-z][a-z0-9_]*$/.test(technical)) return false;
  const latestSid = manifest?.latestByAddon?.[technical]?.sessionId;
  return typeof latestSid === "string" && latestSid.trim() !== "" && latestSid.trim() === sessionId.trim();
}

export function extractOdooAddonVersionImpl(text: unknown): string | undefined {
  const raw = typeof text === "string" ? text : "";
  const matches = [...raw.matchAll(/v?(\d+(?:\.\d+){1,})/gi)].map((m) => m[1]);
  return matches.length ? matches[matches.length - 1] : undefined;
}

export function compareOdooAddonVersionsImpl(a: string | undefined, b: string | undefined): number {
  if (!a || !b) return 0;
  const pa = a.split(".").map((n) => Number(n) || 0);
  const pb = b.split(".").map((n) => Number(n) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export function resolveOdooAddonReleaseStateImpl(
  itemVersion: string | undefined,
  productionVersion: string | undefined,
  testVersion: string | undefined,
): "latest" | "test-pending" | "stale" | "unknown" {
  if (!itemVersion) return "unknown";
  if (productionVersion) {
    const prodCmp = compareOdooAddonVersionsImpl(itemVersion, productionVersion);
    const testAhead = Boolean(testVersion) && compareOdooAddonVersionsImpl(testVersion, productionVersion) > 0;
    const reachesTest = testAhead && compareOdooAddonVersionsImpl(itemVersion, testVersion) >= 0;
    if (prodCmp < 0) {
      if (reachesTest) return "test-pending";
      return "stale";
    }
    if (reachesTest) return "test-pending";
    return "latest";
  }
  if (testVersion) {
    return compareOdooAddonVersionsImpl(itemVersion, testVersion) >= 0 ? "latest" : "stale";
  }
  return "unknown";
}

export function isConfirmedOdooAddonStatusImpl(status: unknown): boolean {
  if (typeof status !== "string") return false;
  const s = status.trim();
  if (!s || /未安装|uninstalled|not\s+installed|需人工审核|待讨论|未成功|部署失败|升级失败|failed|未改动|未改|未更新|未升级|无变动|无变化|未变动|unchanged|兼容但未改|保持兼容[，,\s]+未改|兼容[，,\s]+无变动/i.test(s)) return false;
  if (/已更新|已升级|已部署|已发布|已修改|updated|upgraded/i.test(s)) return true;
  const hasCompat = /保持兼容|已保持兼容|兼容|compatible/i.test(s);
  const hasVer = /(?:\d+\.)+\d+.*?(?:->|→|至|=>).*?(?:\d+\.)+\d+/i.test(s) || /v?\d+(?:\.\d+)+.*?(?:->|→|至|=>).*?v?\d+(?:\.\d+)+/i.test(s);
  return hasCompat && hasVer;
}

export function normalizeSessionOdooAddonItemsImpl(items: any, sessionId = "", manifest: any = null): any[] {
  if (!Array.isArray(items)) return [];
  const unique = new Map();
  for (const item of items) {
    const technical = typeof item === "string" ? item : item?.technical;
    if (typeof technical !== "string" || !/^[a-z][a-z0-9_]*$/.test(technical)) continue;
    const status = typeof item?.status === "string" ? item.status : "";
    if (!isConfirmedOdooAddonStatusImpl(status)) continue;
    const normalizedItem: any = { technical, status };
    if (item?.updatedAt) normalizedItem.updatedAt = item.updatedAt;
    if (item?.name) normalizedItem.name = item.name;
    const itemVersion = (typeof item?.version === "string" && item.version.trim())
      ? item.version.trim()
      : extractOdooAddonVersionImpl(status);
    const latestByAddonEntry = manifest?.latestByAddon?.[technical];
    const latestVersion = (typeof manifest?.latestVersions?.[technical] === "string" && manifest.latestVersions[technical].trim())
      ? manifest.latestVersions[technical].trim()
      : (typeof latestByAddonEntry?.version === "string" && latestByAddonEntry.version.trim()
        ? latestByAddonEntry.version.trim()
        : undefined);
    const testVersion = (typeof manifest?.testVersions?.[technical] === "string" && manifest.testVersions[technical].trim())
      ? manifest.testVersions[technical].trim()
      : undefined;
    let isLatest: boolean;
    let releaseState: string;
    if (itemVersion && (latestVersion || testVersion)) {
      releaseState = resolveOdooAddonReleaseStateImpl(itemVersion, latestVersion, testVersion);
      isLatest = releaseState === "latest";
    } else {
      isLatest = sessionId ? isLatestSessionForOdooAddonImpl(sessionId, technical, manifest) : false;
      releaseState = isLatest ? "latest" : "unknown";
    }
    const tone = releaseState === "latest" ? "latest" : (releaseState === "test-pending" ? "test-pending" : (/兼容|compat/i.test(status) ? "compat" : (/待|需|warn|fail/i.test(status) ? "warning" : "default")));
    const latestSourceRaw = manifest?.latestSources?.[technical] || latestByAddonEntry;
    const latestSource = latestSourceRaw ? {
      ...(latestSourceRaw.sessionId ? { sessionId: latestSourceRaw.sessionId } : {}),
      ...(latestSourceRaw.updatedAt ? { updatedAt: latestSourceRaw.updatedAt } : {}),
      ...(latestSourceRaw.version ? { version: latestSourceRaw.version } : {}),
      ...(latestSourceRaw.engine ? { engine: latestSourceRaw.engine } : {}),
      ...(latestSourceRaw.sessionTitle ? { sessionTitle: latestSourceRaw.sessionTitle } : {}),
    } : undefined;
    Object.defineProperties(normalizedItem, {
      isLatest: { value: isLatest, enumerable: false, configurable: true, writable: true },
      tone: { value: tone, enumerable: false, configurable: true, writable: true },
      version: { value: itemVersion, enumerable: false, configurable: true, writable: true },
      latestVersion: { value: latestVersion, enumerable: false, configurable: true, writable: true },
      testVersion: { value: testVersion, enumerable: false, configurable: true, writable: true },
      releaseState: { value: releaseState, enumerable: false, configurable: true, writable: true },
      latestSource: { value: latestSource, enumerable: false, configurable: true, writable: true },
    });
    unique.set(technical, normalizedItem);
  }
  return [...unique.values()];
}

export function computeSessionTitleImpl(session: any): string {
  if (!session) return "";
  if (session.name) return session.name;
  let firstMsg = session.firstMessage || "";
  const skillMatch = firstMsg.match(/^<skill name="([^"\n]+)" location="([^"\n]+)">\nReferences are relative to [^\n]+\.\n\n([\s\S]*)\n<\/skill>(?:\n\n([\s\S]+))?$/);
  if (skillMatch) {
    firstMsg = skillMatch[4] ? `/skill:${skillMatch[1]} ${skillMatch[4]}` : `/skill:${skillMatch[1]}`;
  }
  return firstMsg.slice(0, 50) || (session.id ? session.id.slice(0, 12) : "未命名会话");
}

export function extractSessionTitleFromRowImpl(row: any, fallbackId?: string): string {
  if (!row) return fallbackId ? fallbackId.slice(0, 12) : "";
  const titleDiv = row.querySelector?.("div[title]");
  const divTitle = titleDiv?.getAttribute?.("title")?.trim();
  if (divTitle && divTitle !== fallbackId) return divTitle;
  const spanText = titleDiv?.querySelector?.("span")?.textContent?.trim();
  if (spanText && spanText !== fallbackId) return spanText;
  const anySpan = row.querySelector?.("span");
  const text = anySpan?.textContent?.trim();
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
    const notifyNativeDeletion = win ? win.__PI_ENH_SESSION_DELETED__ : null;
    if (typeof notifyNativeDeletion === "function") {
      for (const sid of deletedIds) notifyNativeDeletion(sid);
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

export function getComposerMaxRowsImpl(getPluginSetting: (id: string, k: string) => any, storage?: Storage | null): number {
  const val = getPluginSetting("codex-composer-layout", "maxRows");
  if (typeof val === "number" && val >= 2 && val <= 30) return val;
  try {
    const legacy = storage?.getItem?.("pi-enh-composer-max-rows");
    if (legacy) {
      const n = parseInt(legacy, 10);
      if (n >= 2 && n <= 30) return n;
    }
  } catch {}
  return 4;
}

export function setComposerMaxRowsImpl(rows: any, setPluginSetting: (id: string, k: string, v: any) => void, storage?: Storage | null, win?: any): number {
  const n = Math.max(2, Math.min(20, Math.round(Number(rows) || 4)));
  setPluginSetting("codex-composer-layout", "maxRows", n);
  try { storage?.setItem?.("pi-enh-composer-max-rows", String(n)); } catch {}
  try { win?.dispatchEvent?.(new CustomEvent("pi:composer-preferences-change", { detail: { maxRows: n } })); } catch {}
  return n;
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

export function markSessionAsDeletedImpl(sessionId: string, retentionMs: number, pending: Set<string>, confirmed: Map<string, number>, cancelModel: (id: string) => void, win?: any): void {
  if (!sessionId) return;
  pending.add(sessionId);
  confirmed.set(sessionId, Date.now() + retentionMs);
  cancelModel(sessionId);
  try { win?.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
}

export function restoreSessionDeleteStateImpl(sessionId: string, pending: Set<string>, confirmed: Map<string, number>, publishModel: (id: string) => void, win?: any): void {
  if (!sessionId) return;
  pending.delete(sessionId);
  confirmed.delete(sessionId);
  publishModel(sessionId);
  try { win?.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
}

export interface NativeRegistryHelpersEngineApi {
  isSessionDeleted: typeof isSessionDeletedImpl;
  markSessionAsDeleted: typeof markSessionAsDeletedImpl;
  restoreSessionDeleteState: typeof restoreSessionDeleteStateImpl;
  getSessionOdooAddonsExtraHeight: typeof getSessionOdooAddonsExtraHeightImpl;
  isLatestSessionForOdooAddon: typeof isLatestSessionForOdooAddonImpl;
  isConfirmedOdooAddonStatus: typeof isConfirmedOdooAddonStatusImpl;
  normalizeSessionOdooAddonItems: typeof normalizeSessionOdooAddonItemsImpl;
  computeSessionTitle: typeof computeSessionTitleImpl;
  extractSessionTitleFromRow: typeof extractSessionTitleFromRowImpl;
  deleteArchivedSession: typeof deleteArchivedSessionImpl;
  getComposerMaxRows: typeof getComposerMaxRowsImpl;
  setComposerMaxRows: typeof setComposerMaxRowsImpl;
  DEFAULT_TAG_PALETTE: typeof DEFAULT_TAG_PALETTE;
  getTagPaletteItem: typeof getTagPaletteItem;
  createRegistryHelpersController: typeof createRegistryHelpersController;
}

export function createNativeRegistryHelpersEngine(): NativeRegistryHelpersEngineApi {
  return {
    isSessionDeleted: isSessionDeletedImpl,
    markSessionAsDeleted: markSessionAsDeletedImpl,
    restoreSessionDeleteState: restoreSessionDeleteStateImpl,
    getSessionOdooAddonsExtraHeight: getSessionOdooAddonsExtraHeightImpl,
    isLatestSessionForOdooAddon: isLatestSessionForOdooAddonImpl,
    isConfirmedOdooAddonStatus: isConfirmedOdooAddonStatusImpl,
    normalizeSessionOdooAddonItems: normalizeSessionOdooAddonItemsImpl,
    computeSessionTitle: computeSessionTitleImpl,
    extractSessionTitleFromRow: extractSessionTitleFromRowImpl,
    deleteArchivedSession: deleteArchivedSessionImpl,
    getComposerMaxRows: getComposerMaxRowsImpl,
    setComposerMaxRows: setComposerMaxRowsImpl,
    DEFAULT_TAG_PALETTE,
    getTagPaletteItem,
    createRegistryHelpersController,
  };
}

