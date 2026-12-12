import { fetchSharedModelsConfig, invalidateSharedModelsConfigCache } from "./shared-models-config-fetch.ts";
import { isRestrictedMemberClient } from "./web-user-client.ts";
import { discardPromptSubmissionsForSession } from "./prompt-submissions";
import { clearDraft } from "./draft-store";
import { deleteSessionViewSnapshot } from "./session-view-cache";
import { clearTabOpenSession } from "./tab-session";
import { clearLastOpen } from "./workspace-memory";

function cleanupArchivedSessionLocalState(sessionId: string): void {
  if (!sessionId) return;
  try { discardPromptSubmissionsForSession(sessionId); } catch {}
  try { clearDraft(sessionId); } catch {}
  try { deleteSessionViewSnapshot(sessionId); } catch {}
  try { clearTabOpenSession(sessionId); } catch {}
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem("pi-web:last-open-by-workspace");
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [workspaceKey, rememberedId] of Object.entries(parsed as Record<string, unknown>)) {
            if (rememberedId === sessionId) clearLastOpen(workspaceKey);
          }
        }
      }
    }
  } catch {}
}
export interface ShortcutItem {
  id: string;
  label: string;
  iconHtml?: string;
}

export interface SettingsPanelsShortcutsDeps {
  getCrossDeviceSyncChannel?: () => BroadcastChannel | null | undefined;
  isPluginEnabled?: (id: string) => boolean;
}

export interface ArchivedEntry {
  id: string;
  name?: string;
  cwd?: string;
  archivedAt?: number;
}

export interface ArchiveStoreStatus {
  ready?: boolean;
  available?: boolean;
  blocked?: boolean;
  reason?: string;
  generation?: number;
  operations?: Array<Record<string, unknown>>;
}

export interface ArchivedPanelDeps {
  knownSessionsMap?: Map<string, Record<string, unknown>>;
  knownSessionTitles?: Map<string, string>;
  showToast?: (message: string, icon?: unknown, duration?: number) => void;
  sessionDeleteIcon?: unknown;
  sessionArchiveIcon?: unknown;
  escapeHtml?: (text: unknown) => string;
  readStoredArchivedEntries: () => ArchivedEntry[];
  writeStoredArchivedEntries: (entries: ArchivedEntry[], expectedGeneration?: number) => Promise<boolean>;
  persistArchivedSessionsToServer: (entries: ArchivedEntry[], customRevision?: number, immediate?: boolean, automatic?: boolean) => Promise<boolean>;
  deleteArchivedSession: (sessionId: string) => Promise<void>;
  restoreArchivedSession: (sessionId: string) => Promise<{ ok?: boolean; error?: string } | null | undefined>;
  restoreArchivedSessions: (sessionIds: string[]) => Promise<{ ok?: boolean; count?: number; error?: string } | null | undefined>;
  requestSessionListRefresh: (loading?: boolean, force?: boolean) => void;
  renderArchivedPanel: (panel: HTMLElement, nav: Element | null) => void;
  getArchivedPanelSearchQuery: () => string;
  setArchivedPanelSearchQuery: (q: string) => void;
  getSelectedArchivedIds: () => Set<string>;
  getLastCheckedArchivedIndex: () => number | null;
  setLastCheckedArchivedIndex: (idx: number | null) => void;
  getIsDateCleanPanelOpen: () => boolean;
  setIsDateCleanPanelOpen: (open: boolean) => void;
  getArchivedDateCutoffValue: () => string;
  setArchivedDateCutoffValue: (val: string) => void;
  getArchiveFenceCapabilities: () => WeakMap<Element, unknown>;
}


export const SECTION_SHORTCUT_METADATA: Record<string, { id: string; label: string; aliasId?: string }> = {
  general: { id: "settings", label: "常规", aliasId: "general" },
  settings: { id: "settings", label: "常规", aliasId: "general" },
  "browser-tab": { id: "browser-tab", label: "浏览器标签页" },
  help: { id: "help", label: "帮助" },
  notifications: { id: "notifications", label: "通知管理" },
  models: { id: "models", label: "模型" },
  skills: { id: "skills", label: "技能" },
  agents: { id: "agents", label: "子代理" },
  plugins: { id: "plugins", label: "插件" },
  mcp: { id: "mcp", label: "MCP" },
  "execution-engine": { id: "execution-engine", label: "执行引擎" },
  collaboration: { id: "collaboration", label: "协作接力" },
  enhancements: { id: "enhancements", label: "增强插件" },
  archived: { id: "archived", label: "已归档" },
  usage: { id: "usage", label: "用量统计" },
  tags: { id: "tags", label: "会话标签" },
};

export interface NativeSettingsPanelsEngineApi {
  SECTION_SHORTCUT_METADATA: typeof SECTION_SHORTCUT_METADATA;
  SHORTCUT_ICONS: Record<string, string>;
  getLocalShortcutsRevision: () => number;
  setLocalShortcutsRevision: (rev: number) => void;
  persistQuickShortcutsToServer: (list: ShortcutItem[], deps?: SettingsPanelsShortcutsDeps) => Promise<boolean>;
  syncManifestQuickShortcuts: (force?: boolean, deps?: SettingsPanelsShortcutsDeps) => Promise<void>;
  getStoredQuickShortcuts: () => ShortcutItem[];
  setStoredQuickShortcuts: (list: ShortcutItem[], shouldPersist?: boolean, deps?: SettingsPanelsShortcutsDeps) => void;
  syncBottomShortcutsBar: (deps?: SettingsPanelsShortcutsDeps) => void;
  triggerShortcutNavigation: (shortcutId: string) => void;
  removeBottomShortcutsBar: () => void;
  getDefaultArchivedDateCutoff: () => string;
  getArchivedEntryTimestamp: (entry: ArchivedEntry | null | undefined, knownSessionsMap?: Map<string, Record<string, unknown>>) => number;
  getSessionIdsBeforeDate: (dateStr: string, entries: ArchivedEntry[], knownSessionsMap?: Map<string, Record<string, unknown>>) => string[];
  executeBatchDeleteArchived: (targetIds: string[], panel: HTMLElement | null, nav: Element | null, triggerBtn: HTMLButtonElement | null, deps: ArchivedPanelDeps) => Promise<void>;
  formatArchiveDate: (archivedAt?: number) => string;
  formatCwdShort: (cwd?: string) => string;
  renderArchivedPanelBody: (
    panel: HTMLElement,
    nav: Element | null,
    ctx: { allEntries: ArchivedEntry[]; archiveReviewMarkup: string },
    deps: ArchivedPanelDeps,
  ) => void;
  bindQuickActionsEditor: (panel: HTMLElement, deps: QuickActionsEditorActionDeps) => void;
  getSubagentDispatchOriginSessionId: (getCurrentSessionId: () => string) => string;
  syncSubagentDispatchRemoteState: (deps: SubagentDispatchRemoteDeps) => Promise<boolean>;
  commitSubagentDispatchRemoteState: (enabled: boolean, deps: SubagentDispatchRemoteDeps) => Promise<boolean>;
  enqueueSubagentDispatchCommit: (enabled: boolean, deps: SubagentDispatchRemoteDeps) => Promise<boolean>;
  renderModuleSettingControl: (setting: ModuleSettingItem, disabled: boolean, deps: PanelControlsSyncDeps) => string;
  getKernelHealthSummary: (deps: PanelControlsSyncDeps) => KernelHealthSummary;
  renderKernelHealthBadgeHtml: (deps: PanelControlsSyncDeps) => string;
  syncEnhancementPanelControls: (deps: PanelControlsSyncDeps) => void;
  isBrowserIdleForHotReload: (deps: HotReloadDeps) => boolean;
  checkScriptUpdate: (deps: HotReloadDeps) => Promise<void>;
  checkImmutableBundleAndHotSyncOnBoot: (deps: HotReloadDeps) => Promise<void>;
  cleanupEnhancementDomAndGlobals: (deps: CleanupDomDeps) => void;
}

export interface QuickActionsEditorActionDeps {
  getDraftConfig: () => { actions: Array<Record<string, unknown>>; [k: string]: unknown };
  setDraftConfig: (cfg: { actions: Array<Record<string, unknown>>; [k: string]: unknown }) => void;
  setSyncStatus: (status: string) => void;
  getSyncLabel: () => string;
  cloneQuickAction: (item: Record<string, unknown>) => Record<string, unknown>;
  normalizeQuickActionsConfig: (cfg: Record<string, unknown>) => { actions: Array<Record<string, unknown>>; [k: string]: unknown } | null;
  defaultQuickActions: Array<Record<string, unknown>>;
  maxItems: number;
  persistDraft: () => void;
  saveConfig: (cfg: { actions: Array<Record<string, unknown>>; [k: string]: unknown }) => Promise<unknown>;
  refreshEditorDom: (panel: HTMLElement) => void;
}

export interface SubagentDispatchRemoteDeps {
  clientId: string;
  prefKey: string;
  originSessionKey: string;
  resumeTokenKey: string;
  moduleId: string;
  getCurrentSessionId: () => string;
  isModuleEnabled: (id: string) => boolean;
  setModuleEnabled: (id: string, enabled: boolean) => void;
  generateDecorationOpUuid: () => string;
  getDurableStateBaseUrl: () => string;
  getDurableStateInstanceParam: () => string;
  fetchSubagentJson: (url: string, options?: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

export interface ModuleSettingItem {
  kind?: string;
  featureId?: string;
  key?: string;
  label?: string;
  description?: string;
  action?: string;
  unit?: string;
}

export interface ModuleDefinitionItem {
  id: string;
  settings?: ModuleSettingItem[];
}

export interface ModuleStateSnapshot {
  state: string;
  active: number;
  selected: number;
  total: number;
}

export interface PanelControlsSyncDeps {
  enhancementModules: ModuleDefinitionItem[];
  enhancementPluginsCount: number;
  suiteVersion: string;
  subagentDispatchModuleId: string;
  getModuleState: (id: string) => ModuleStateSnapshot | null;
  isModuleEnabled: (id: string) => boolean;
  isPluginSelected: (id: string) => boolean;
  isPluginEnabled: (id: string) => boolean;
  getPluginSettingDefinition: (featureId: string, key: string) => { type: string; min?: number; max?: number; step?: number; options?: Array<string | number> } | null;
  getPluginSetting: (featureId: string, key: string) => unknown;
  getSessionMemoryCacheLimit: () => number;
  isMobileEnvironment: () => boolean;
  moduleStateLabel: (state: ModuleStateSnapshot, enabled?: boolean) => string;
  syncSubagentModelControlDisabled: (control: Element) => void;
  refreshQuickActionsEditorDom: (panel: Element) => void;
  getSyncOperationErrorsSize: () => number;
}

export interface KernelHealthSummary {
  state: string;
  text: string;
  title: string;
  totalIsolated: number;
  isInline: boolean;
}

export interface HotReloadDeps {
  isLoginPage: () => boolean;
  isLiveRunning: () => boolean;
}

export interface CleanupDomDeps {
  removeHooks?: Array<(() => void) | undefined>;
}

const SHORTCUTS_STORAGE_KEY = "pi-web-quick-shortcuts";
const SHORTCUTS_REVISION_STORAGE_KEY = "pi-web-quick-shortcuts-revision";
const DEFAULT_SHORTCUTS: ShortcutItem[] = [
  { id: "enhancements", label: "增强插件" },
  { id: "archived", label: "已归档" },
  { id: "usage", label: "Pi 统计" },
  { id: "settings", label: "设置" },
];

export const SHORTCUT_ICONS: Record<string, string> = {
  general: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7h-9M14 17H5"></path><circle cx="7" cy="7" r="3"></circle><circle cx="17" cy="17" r="3"></circle></svg>`,
  settings: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7h-9M14 17H5"></path><circle cx="7" cy="7" r="3"></circle><circle cx="17" cy="17" r="3"></circle></svg>`,
  models: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"></rect><rect x="9" y="9" width="6" height="6"></rect><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 15h3M1 9h3M1 15h3"></path></svg>`,
  skills: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 2-10 5 10 5 10-5-10-5Z"></path><path d="m2 12 10 5 10-5M2 17l10 5 10-5"></path></svg>`,
  agents: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="7" width="14" height="11" rx="2"></rect><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4"></path></svg>`,
  plugins: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 7V2M15 7V2M6 13V8a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v5a6 6 0 0 1-12 0ZM12 19v3"></path></svg>`,
  enhancements: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"></path></svg>`,
  archived: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8v13H3V8"></path><path d="M1 3h22v5H1z"></path><path d="M10 12h4"></path></svg>`,
  notifications: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"></path><path d="M10 21h4"></path></svg>`,
  tags: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line></svg>`,
};

let isPersistingShortcutsToServer = false;
let pendingPersistShortcutsTimer: ReturnType<typeof setTimeout> | null = null;
let pendingQuickShortcutsPersistRequest: { list: ShortcutItem[]; revision: number; resolve: (saved: boolean) => void } | null = null;
let activeShortcutsSyncPromise: Promise<void> | null = null;
let initialShortcutsSyncAttempted = false;

export function resetSettingsPanelsEngineStateForTest(): void {
  if (pendingPersistShortcutsTimer) {
    clearTimeout(pendingPersistShortcutsTimer);
    pendingPersistShortcutsTimer = null;
  }
  isPersistingShortcutsToServer = false;
  pendingQuickShortcutsPersistRequest = null;
  activeShortcutsSyncPromise = null;
  initialShortcutsSyncAttempted = false;
}

function defaultEscapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getActiveFetch(): typeof fetch | null {
  if (typeof window !== "undefined" && typeof window.fetch === "function") return window.fetch.bind(window);
  if (typeof fetch === "function") return fetch;
  return null;
}

export function getLocalShortcutsRevision(): number {
  try {
    return Number(localStorage.getItem(SHORTCUTS_REVISION_STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function setLocalShortcutsRevision(rev: number): void {
  try {
    localStorage.setItem(SHORTCUTS_REVISION_STORAGE_KEY, String(rev));
  } catch {}
}

export function getStoredQuickShortcuts(): ShortcutItem[] {
  try {
    const raw = localStorage.getItem(SHORTCUTS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const isLegacyDefault = parsed.length === 3 &&
          parsed.some((s) => s.id === "models") &&
          parsed.some((s) => s.id === "skills") &&
          parsed.some((s) => s.id === "settings") &&
          !parsed.some((s) => s.id === "enhancements" || s.id === "archived");
        if (!isLegacyDefault) {
          let modified = false;
          for (const item of parsed) {
            if (item.id === "archived" && item.label === "已归档会话") {
              item.label = "已归档";
              modified = true;
            }
          }
          if (modified) {
            try { localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(parsed)); } catch {}
          }
          return parsed;
        }
      }
    }
  } catch {}

  const manifest = (typeof window !== "undefined" ? (window as unknown as Record<string, unknown>).__PI_ENH_SHORTCUTS_MANIFEST__ : null);
  if (Array.isArray(manifest) && manifest.length > 0) {
    const normalizedManifest = manifest.map((item: ShortcutItem) =>
      item.id === "archived" && item.label === "已归档会话" ? { ...item, label: "已归档" } : item
    );
    try {
      localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(normalizedManifest));
    } catch {}
    return [...normalizedManifest];
  }

  return DEFAULT_SHORTCUTS.map((item) => ({ ...item }));
}

export async function persistQuickShortcutsToServer(list: ShortcutItem[], deps?: SettingsPanelsShortcutsDeps): Promise<boolean> {
  if (pendingPersistShortcutsTimer) {
    clearTimeout(pendingPersistShortcutsTimer);
    pendingPersistShortcutsTimer = null;
  }
  const revision = Math.max(Date.now(), getLocalShortcutsRevision() + 1);
  const snapshot = Array.isArray(list) ? list.map((item) => ({ ...item })) : [];
  setLocalShortcutsRevision(revision);

  try {
    deps?.getCrossDeviceSyncChannel?.()?.postMessage({
      type: "quick_shortcuts_updated",
      shortcuts: snapshot,
      revision,
      at: Date.now(),
    });
  } catch {}

  return new Promise<boolean>((resolve) => {
    if (pendingQuickShortcutsPersistRequest) {
      pendingQuickShortcutsPersistRequest.resolve(false);
    }
    pendingQuickShortcutsPersistRequest = { list: snapshot, revision, resolve };

    const schedulePendingPersist = () => {
      if (pendingPersistShortcutsTimer) clearTimeout(pendingPersistShortcutsTimer);
      pendingPersistShortcutsTimer = setTimeout(async () => {
        pendingPersistShortcutsTimer = null;
        if (!pendingQuickShortcutsPersistRequest || isPersistingShortcutsToServer) return;

        const request = pendingQuickShortcutsPersistRequest;
        pendingQuickShortcutsPersistRequest = null;
        isPersistingShortcutsToServer = true;
        let saved = false;
        try {
          const activeFetch = getActiveFetch();
          if (!activeFetch) return;

          const useMemberState = await isRestrictedMemberClient();
          const endpoint = useMemberState ? "/api/user-ui-state" : "/api/models-config";
          const { resp: getResp, json: currentConfigRaw } = await fetchSharedModelsConfig(endpoint, { cache: "no-store" }, activeFetch);
          if (!getResp?.ok) return;
          const currentConfig = currentConfigRaw as Record<string, any>;
          if (!currentConfig || typeof currentConfig !== "object" || Array.isArray(currentConfig)) return;
          if ((Number(currentConfig.shortcutsRevision) || 0) > request.revision) return;

          const putPayload = useMemberState
            ? {
                quickShortcuts: request.list,
                shortcutsRevision: request.revision,
              }
            : {
                ...currentConfig,
                quickShortcuts: request.list,
                shortcutsRevision: request.revision,
              };

          invalidateSharedModelsConfigCache(endpoint);
          const putResp = await activeFetch(endpoint, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(putPayload),
          });
          invalidateSharedModelsConfigCache(endpoint);

          if (putResp?.ok) {
            if (typeof window !== "undefined") {
              (window as unknown as Record<string, unknown>).__PI_ENH_SHORTCUTS_MANIFEST__ = request.list;
            }
            saved = true;
          }
        } catch {
          saved = false;
        } finally {
          isPersistingShortcutsToServer = false;
          request.resolve(saved);
          if (pendingQuickShortcutsPersistRequest) schedulePendingPersist();
        }
      }, 150);
    };

    schedulePendingPersist();
  });
}

export function setStoredQuickShortcuts(list: ShortcutItem[], shouldPersist = true, deps?: SettingsPanelsShortcutsDeps): void {
  try {
    const nextList = (!Array.isArray(list) || list.length === 0) ? [{ id: "settings", label: "设置" }] : list;
    localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(nextList));
    if (shouldPersist) {
      void persistQuickShortcutsToServer(nextList, deps);
    }
  } catch {}
}

export async function syncManifestQuickShortcuts(force = false, deps?: SettingsPanelsShortcutsDeps): Promise<void> {
  if (activeShortcutsSyncPromise) return activeShortcutsSyncPromise;
  activeShortcutsSyncPromise = (async () => {
    try {
      const activeFetch = getActiveFetch();
      if (!activeFetch) return;

      let remoteList: ShortcutItem[] | null = null;
      let remoteRevision = 0;

      try {
        const useMemberState = await isRestrictedMemberClient();
        const endpoint = useMemberState ? "/api/user-ui-state" : "/api/models-config";
        const { resp, json } = await fetchSharedModelsConfig(endpoint, { cache: "no-store" }, activeFetch);
        if (resp?.ok) {
          const data = json as any;
          if (Array.isArray(data?.quickShortcuts) && data.quickShortcuts.length > 0) {
            remoteList = data.quickShortcuts;
            remoteRevision = Number(data?.shortcutsRevision) || 0;
          }
        }
      } catch {}

      if (!remoteList || remoteList.length === 0) {
        const fallback = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>).__PI_ENH_SHORTCUTS_MANIFEST__ : null;
        if (Array.isArray(fallback) && fallback.length > 0) {
          remoteList = fallback as ShortcutItem[];
        }
      }

      if (!remoteList || remoteList.length === 0) return;

      remoteList = remoteList.map((item) =>
        item.id === "archived" && item.label === "已归档会话" ? { ...item, label: "已归档" } : item
      );

      const localRev = getLocalShortcutsRevision();
      const currentStored = getStoredQuickShortcuts();
      const isLocalEmpty = !localStorage.getItem(SHORTCUTS_STORAGE_KEY);
      const isListEqual = Array.isArray(currentStored) &&
        currentStored.length === remoteList.length &&
        currentStored.every((item, idx) => item.id === remoteList![idx].id && item.label === remoteList![idx].label);

      const shouldApply = force || isLocalEmpty || (remoteRevision > 0 && remoteRevision > localRev) || (!localRev && !isListEqual);

      if (shouldApply) {
        if (!isListEqual) {
          setStoredQuickShortcuts(remoteList, false, deps);
          if (remoteRevision > 0) setLocalShortcutsRevision(remoteRevision);
          if (typeof window !== "undefined") {
            (window as unknown as Record<string, unknown>).__PI_ENH_SHORTCUTS_MANIFEST__ = remoteList;
          }
          syncBottomShortcutsBar(deps);
        } else if (remoteRevision > 0 && remoteRevision > localRev) {
          setLocalShortcutsRevision(remoteRevision);
        }
      }
    } catch {
    } finally {
      activeShortcutsSyncPromise = null;
    }
  })();
  return activeShortcutsSyncPromise;
}

export function syncBottomShortcutsBar(deps?: SettingsPanelsShortcutsDeps): void {
  if (typeof window === "undefined") return;
  const win = window as unknown as {
    __PI_WEB_SETTINGS_NATIVE__?: { setSidebarShortcuts?: (shortcuts: ShortcutItem[] | null) => void };
  };
  const abi = win.__PI_WEB_SETTINGS_NATIVE__;
  if (!abi?.setSidebarShortcuts) return;
  if (deps?.isPluginEnabled && !deps.isPluginEnabled("settings-tab-shortcuts")) {
    abi.setSidebarShortcuts(null);
    return;
  }
  if (!initialShortcutsSyncAttempted) {
    initialShortcutsSyncAttempted = true;
    void syncManifestQuickShortcuts(false, deps);
  }
  abi.setSidebarShortcuts(getStoredQuickShortcuts());
}

export function triggerShortcutNavigation(shortcutId: string): void {
  if (typeof window === "undefined") return;
  const win = window as unknown as {
    __PI_ENH_PRELOAD_MODELS_CACHE__?: () => Promise<void>;
    __PI_WEB_SETTINGS_NATIVE__?: {
      isModalOpen?: () => boolean;
      activateSection?: (section: string) => boolean;
      setSidebarShortcuts?: (shortcuts: ShortcutItem[] | null) => void;
    };
    __PI_ENH_OPEN_SETTINGS__?: (section: string) => void;
    __PI_OPEN_SETTINGS__?: (section: string) => void;
  };
  if (shortcutId === "models" && typeof win.__PI_ENH_PRELOAD_MODELS_CACHE__ === "function") {
    void win.__PI_ENH_PRELOAD_MODELS_CACHE__();
  }
  const targetSection = shortcutId === "settings" ? "general" : shortcutId;
  const abi = win.__PI_WEB_SETTINGS_NATIVE__;
  if (abi && typeof abi.isModalOpen === "function" && abi.isModalOpen()) {
    if (typeof abi.activateSection === "function") {
      try {
        if (abi.activateSection(targetSection)) return;
      } catch {}
    }
  }
  if (typeof win.__PI_ENH_OPEN_SETTINGS__ === "function") {
    try {
      win.__PI_ENH_OPEN_SETTINGS__(targetSection);
      return;
    } catch {}
  }
  if (typeof win.__PI_OPEN_SETTINGS__ === "function") {
    try {
      win.__PI_OPEN_SETTINGS__(targetSection);
      return;
    } catch {}
  }
  if (abi && typeof abi.activateSection === "function") {
    try {
      abi.activateSection(targetSection);
    } catch {}
  }
}

export function removeBottomShortcutsBar(): void {
  if (typeof window === "undefined") return;
  const abi = (window as unknown as {
    __PI_WEB_SETTINGS_NATIVE__?: { setSidebarShortcuts?: (shortcuts: ShortcutItem[] | null) => void };
  }).__PI_WEB_SETTINGS_NATIVE__;
  abi?.setSidebarShortcuts?.(null);
}

export function getDefaultArchivedDateCutoff(): string {
  const d = new Date(Date.now() - 30 * 86400000);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function getArchivedEntryTimestamp(
  entry: ArchivedEntry | null | undefined,
  knownSessionsMap?: Map<string, Record<string, unknown>>,
): number {
  if (!entry) return 0;
  if (entry.archivedAt && Number(entry.archivedAt) > 0) return Number(entry.archivedAt);
  const session = knownSessionsMap?.get(entry.id);
  const rawTime = session?.modified || session?.createdAt || session?.updatedAt || session?.lastModified || session?.time || session?.timestamp;
  if (rawTime) {
    const parsed = typeof rawTime === "number" ? rawTime : Date.parse(String(rawTime));
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

export function getSessionIdsBeforeDate(
  dateStr: string,
  entries: ArchivedEntry[],
  knownSessionsMap?: Map<string, Record<string, unknown>>,
): string[] {
  if (!dateStr || !Array.isArray(entries)) return [];
  const parts = String(dateStr).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return [];
  const cutoffTime = new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0).getTime();
  if (Number.isNaN(cutoffTime)) return [];
  const matched: string[] = [];
  for (const entry of entries) {
    const t = getArchivedEntryTimestamp(entry, knownSessionsMap);
    if (t > 0 && t < cutoffTime) {
      matched.push(entry.id);
    }
  }
  return matched;
}

export function formatArchiveDate(archivedAt?: number): string {
  if (!archivedAt) return "";
  const d = new Date(archivedAt);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const isSameYear = d.getFullYear() === now.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const isToday = isSameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (isToday) return `今天 ${hh}:${mm}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = isSameYear && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate();
  if (isYesterday) return `昨天 ${hh}:${mm}`;
  if (isSameYear) return `${m}/${day} ${hh}:${mm}`;
  return `${d.getFullYear()}/${m}/${day} ${hh}:${mm}`;
}

export function formatCwdShort(cwd?: string): string {
  if (!cwd) return "";
  const s = String(cwd).trim();
  if (s.length <= 22) return s;
  const parts = s.split(/[\\/]/).filter(Boolean);
  if (parts.length >= 2) {
    const sep = s.includes("\\") ? "\\" : "/";
    return `${parts[0]}${sep}…${sep}${parts[parts.length - 1]}`;
  }
  return s.slice(0, 20) + "…";
}

type ArchivedConfirmButton = HTMLButtonElement & { _confirmTimer?: ReturnType<typeof setTimeout> | null };
const ARCHIVED_DELETE_BTN_SELECTOR = '[data-action="delete-archived-session"], [data-action="batch-delete-selected"], [data-action="delete-before-date"]';
const archivedPanelCleanupMap = new WeakMap<HTMLElement, () => void>();

function resetArchivedConfirmBtn(targetBtn: ArchivedConfirmButton | null): void {
  if (!targetBtn) return;
  if (targetBtn._confirmTimer) {
    clearTimeout(targetBtn._confirmTimer);
    targetBtn._confirmTimer = null;
  }
  targetBtn.setAttribute("data-stage", "init");
  targetBtn.classList.remove("pi-enh-archived-delete-confirming");
  const action = targetBtn.getAttribute("data-action");
  if (action === "delete-archived-session") {
    targetBtn.title = "彻底删除此会话";
    targetBtn.innerHTML = `
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>
      <span>删除</span>
    `;
  } else if (typeof targetBtn.dataset.defaultHtml === "string") {
    targetBtn.innerHTML = targetBtn.dataset.defaultHtml;
  }
}

function resetAllArchivedConfirmBtns(scopePanel: ParentNode, exceptBtn?: HTMLButtonElement | null): void {
  for (const btn of scopePanel.querySelectorAll<ArchivedConfirmButton>(ARCHIVED_DELETE_BTN_SELECTOR)) {
    if (btn !== exceptBtn && btn.getAttribute("data-stage") === "confirm") {
      resetArchivedConfirmBtn(btn);
    }
  }
}

export async function executeBatchDeleteArchived(
  targetIds: string[],
  panel: HTMLElement | null,
  nav: Element | null,
  triggerBtn: HTMLButtonElement | null,
  deps: ArchivedPanelDeps,
): Promise<void> {
  if (!targetIds || targetIds.length === 0) return;
  const showToast = deps.showToast || (() => {});
  const win = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : {};
  const readArchiveState = win.__PI_ENH_READ_ARCHIVE_STATE__ as (() => Promise<{
    invalid?: boolean;
    legacy?: { blocked?: boolean };
    operations?: unknown[];
    generation?: number;
    snapshot: { entries: ArchivedEntry[] };
  }>) | undefined;

  if (typeof readArchiveState !== "function") {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      resetArchivedConfirmBtn(triggerBtn);
    }
    showToast("归档状态存储不可用，已停止删除", deps.sessionDeleteIcon, 6500);
    return;
  }
  const initialArchiveState = await readArchiveState();
  if (initialArchiveState.invalid || initialArchiveState.legacy?.blocked || initialArchiveState.operations?.length) {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      resetArchivedConfirmBtn(triggerBtn);
    }
    showToast("归档状态待核对，已停止删除；本地意图仍保留", deps.sessionDeleteIcon, 6500);
    return;
  }
  const initialBtnHtml = triggerBtn ? (triggerBtn.dataset.defaultHtml ?? triggerBtn.innerHTML) : "";
  if (triggerBtn) {
    triggerBtn.setAttribute("data-stage", "init");
    triggerBtn.classList.remove("pi-enh-archived-delete-confirming");
    triggerBtn.disabled = true;
    triggerBtn.innerHTML = `<span style="font-size: 11.5px;">正在删除 (0/${targetIds.length})...</span>`;
  }

  showToast(`正在后台删除 ${targetIds.length} 个会话…`, deps.sessionDeleteIcon);

  let successCount = 0;
  let failCount = 0;
  const succeededIds = new Set<string>();
  const selectedArchivedIds = deps.getSelectedArchivedIds();

  try {
    for (let i = 0; i < targetIds.length; i++) {
      const sid = targetIds[i];
      if (triggerBtn) {
        triggerBtn.innerHTML = `<span style="font-size: 11.5px;">正在删除 (${i + 1}/${targetIds.length})...</span>`;
      }
      try {
        await deps.deleteArchivedSession(sid);
        cleanupArchivedSessionLocalState(sid);
        successCount++;
        succeededIds.add(sid);
        selectedArchivedIds.delete(sid);
      } catch (err) {
        failCount++;
        console.warn("[pi-enh] 批量删除底层实体清理提示:", sid, err);
      }
    }

    if (succeededIds.size > 0) {
      const currentArchiveState = await readArchiveState();
      if (currentArchiveState.invalid || currentArchiveState.legacy?.blocked || currentArchiveState.operations?.length) {
        showToast("底层会话已删除，但归档状态有并发变化；原本地归档意图已保留", deps.sessionDeleteIcon, 7000);
      } else {
        const nextEntries = currentArchiveState.snapshot.entries.filter((entry) => !succeededIds.has(entry.id));
        const saved = await deps.writeStoredArchivedEntries(nextEntries, currentArchiveState.generation);
        if (!saved) {
          showToast("底层会话已删除，但归档快照未能安全更新；原状态已保留", deps.sessionDeleteIcon, 7000);
        } else {
          if (Array.isArray(win.__PI_ENH_ARCHIVED_MANIFEST__)) {
            win.__PI_ENH_ARCHIVED_MANIFEST__ = win.__PI_ENH_ARCHIVED_MANIFEST__.filter((entry: unknown) => (
              typeof entry === "string" ? !succeededIds.has(entry) : !succeededIds.has((entry as ArchivedEntry)?.id)
            ));
          }
          const persisted = await deps.persistArchivedSessionsToServer(nextEntries, undefined, true);
          if (!persisted) showToast("归档列表尚未核对服务器状态；本地状态仍已保存", deps.sessionDeleteIcon, 6500);
        }
      }
    }
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.innerHTML = initialBtnHtml;
    }
    deps.requestSessionListRefresh(false, true);
    if (panel && nav) {
      deps.renderArchivedPanel(panel, nav);
    }
  }

  if (failCount === 0) {
    showToast(`已成功删除 ${successCount} 个已归档会话`, deps.sessionDeleteIcon);
  } else if (successCount === 0) {
    showToast(`删除失败：${failCount} 个会话未能删除，已保留选中`, deps.sessionDeleteIcon);
  } else {
    showToast(`批量删除完成：成功 ${successCount} 个，失败 ${failCount} 个（已保留选中）`, deps.sessionDeleteIcon);
  }
}

export function renderArchivedPanelBody(
  panel: HTMLElement,
  nav: Element | null,
  ctx: { allEntries: ArchivedEntry[]; archiveReviewMarkup: string },
  deps: ArchivedPanelDeps,
): void {
  const { allEntries, archiveReviewMarkup } = ctx;
  const escapeHtml = deps.escapeHtml || defaultEscapeHtml;
  const knownSessionTitles = deps.knownSessionTitles || new Map<string, string>();
  const knownSessionsMap = deps.knownSessionsMap;
  const selectedArchivedIds = deps.getSelectedArchivedIds();
  const showToast = deps.showToast || (() => {});
  const win = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : {};

  const allEntryIds = new Set(allEntries.map((e) => e.id));
  for (const sid of selectedArchivedIds) {
    if (!allEntryIds.has(sid)) selectedArchivedIds.delete(sid);
  }

  const archivedPanelSearchQuery = deps.getArchivedPanelSearchQuery();
  const query = archivedPanelSearchQuery.trim().toLowerCase();
  const filteredEntries = allEntries.filter((entry) => {
    if (!query) return true;
    const title = (knownSessionTitles.get(entry.id) || entry.name || "").toLowerCase();
    const id = (entry.id || "").toLowerCase();
    const cwd = (entry.cwd || "").toLowerCase();
    return title.includes(query) || id.includes(query) || cwd.includes(query);
  });

  const isSearching = Boolean(query);
  const countBadgeText = isSearching ? `显示 ${filteredEntries.length} / ${allEntries.length} 个` : `共 ${allEntries.length} 个`;

  const effectiveDateValue = deps.getArchivedDateCutoffValue() || getDefaultArchivedDateCutoff();
  const idsBeforeDate = getSessionIdsBeforeDate(effectiveDateValue, allEntries, knownSessionsMap);
  const beforeDateCount = idsBeforeDate.length;

  const selectedCount = selectedArchivedIds.size;
  const filteredSelectedCount = filteredEntries.filter((e) => selectedArchivedIds.has(e.id)).length;
  const isAllSelected = filteredEntries.length > 0 && filteredSelectedCount === filteredEntries.length;
  const isDateCleanPanelOpen = deps.getIsDateCleanPanelOpen();

  function renderArchivedListItemsHtml(entriesToShow: ArchivedEntry[], searchingFlag: boolean): string {
    if (allEntries.length === 0) {
      return `
        <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 56px 20px; color: var(--text-muted); text-align: center;">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.35; margin-bottom: 12px;">
            <path d="M21 8v13H3V8"></path><path d="M1 3h22v5H1z"></path><path d="M10 12h4"></path>
          </svg>
          <div style="font-size: 14px; font-weight: 500; color: var(--text);">暂无已归档的会话</div>
          <div style="font-size: 12px; margin-top: 5px; max-width: 340px; line-height: 1.5;">
            鼠标悬浮在左侧侧边栏会话行上，点击右侧的“⋯”按钮并选择“归档会话”，即可将不需要频繁查阅的会话收纳至此处。
          </div>
        </div>`;
    }
    if (searchingFlag && entriesToShow.length === 0) {
      return `
        <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 48px 20px; color: var(--text-muted); text-align: center;">
          <div style="font-size: 13.5px; color: var(--text);">未找到匹配“${escapeHtml(deps.getArchivedPanelSearchQuery())}”的已归档会话</div>
          <div style="font-size: 12px; margin-top: 5px;">请尝试缩短关键词或搜索其他词汇。</div>
        </div>`;
    }
    return `
      <div style="display: flex; flex-direction: column; gap: 8px; max-width: 100%;">
        ${entriesToShow.map((entry, index) => {
          const displayName = knownSessionTitles.get(entry.id) || (entry.name && entry.name !== entry.id ? entry.name : entry.id.slice(0, 12));
          const fullDateStr = entry.archivedAt ? new Date(entry.archivedAt).toLocaleString() : "";
          const shortDateStr = formatArchiveDate(entry.archivedAt);
          const isSelected = selectedArchivedIds.has(entry.id);
          const shortCwd = formatCwdShort(entry.cwd);
          return `
            <div class="pi-enh-archived-item${isSelected ? " is-selected" : ""}">
              <div class="pi-enh-archived-item-main">
                <label class="pi-enh-archived-checkbox-wrap" title="选择会话（按住 Shift 可连续多选）">
                  <input type="checkbox" class="pi-enh-archived-checkbox" data-action="toggle-select-archived" data-session-id="${encodeURIComponent(entry.id)}" data-index="${index}" ${isSelected ? "checked" : ""}>
                </label>
                <div class="pi-enh-archived-title-row">
                  <svg class="pi-enh-archived-title-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
                  <span class="pi-enh-archived-title" title="${escapeHtml(displayName)}（点击可展开/收起完整标题）">${escapeHtml(displayName)}</span>
                </div>
              </div>
              <div class="pi-enh-archived-item-footer">
                <div class="pi-enh-archived-meta-row">
                  ${entry.cwd ? `<span class="pi-enh-archived-meta-tag pi-enh-archived-meta-cwd" title="工作目录: ${escapeHtml(entry.cwd)}"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg><span class="pi-enh-archived-tag-text">${escapeHtml(shortCwd)}</span></span>` : ""}
                  ${shortDateStr ? `<span class="pi-enh-archived-meta-tag pi-enh-archived-meta-date" title="归档时间: ${escapeHtml(fullDateStr)}"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 14 14"></polyline></svg><span class="pi-enh-archived-tag-text">${escapeHtml(shortDateStr)}</span></span>` : ""}
                  <span class="pi-enh-archived-meta-tag pi-enh-archived-meta-id" title="完整会话 ID: ${escapeHtml(entry.id)}"><span class="pi-enh-archived-tag-text">ID: ${escapeHtml(entry.id.slice(0, 8))}…</span></span>
                </div>
                <div class="pi-enh-archived-actions">
                  <button type="button" class="pi-enh-btn-sm pi-enh-archived-restore-btn" data-action="restore-archived-session" data-session-id="${encodeURIComponent(entry.id)}" title="还原到侧边栏主列表">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg>
                    <span>还原</span>
                  </button>
                  <button type="button" class="pi-enh-btn-sm pi-enh-archived-delete-btn" data-action="delete-archived-session" data-session-id="${encodeURIComponent(entry.id)}" data-stage="init" title="彻底删除此会话">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>
                    <span>删除</span>
                  </button>
                </div>
              </div>
            </div>`;
        }).join("")}
      </div>`;
  }

  panel.innerHTML = `
    <div class="settings-general-container" style="display: flex; flex-direction: column; gap: 10px; min-height: 100%;">
      ${archiveReviewMarkup}
      <div class="pi-enh-archived-toolbar">
        <div class="pi-enh-archived-header-row">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <h2 class="settings-general-title" style="margin: 0; font-size: 16px; font-weight: 650; color: var(--text); display: flex; align-items: center; gap: 8px;">
              <span>已归档</span>
              <span style="font-size: 11.5px; padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); font-weight: 500;" data-archived-count>${countBadgeText}</span>
            </h2>
          </div>
          ${allEntries.length > 0 ? `
            <button type="button" class="pi-enh-btn-sm" data-action="restore-all-archived" style="white-space: nowrap; padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer; flex-shrink: 0;">
              全部还原
            </button>
          ` : ""}
        </div>
        <p style="margin: 4px 0 10px; font-size: 11.5px; color: var(--text-muted); line-height: 1.45;">
          这些会话已从侧边栏主列表中隐藏。支持批量选择、按住 Shift 连续多选、一键还原或彻底删除，亦可按日期批量清理。
        </p>

        ${allEntries.length > 0 ? `
          <div style="display: flex; align-items: center; gap: 10px;">
            <label class="pi-enh-plugin-search-wrap" style="flex: 1 1 auto; width: 100%;">
              <svg class="pi-enh-plugin-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path></svg>
              <input class="pi-enh-plugin-search" type="search" data-archived-search aria-label="搜索已归档会话" placeholder="搜索已归档会话标题、ID 或工作目录…" value="${escapeHtml(archivedPanelSearchQuery)}">
            </label>
          </div>

          <div class="pi-enh-archived-batch-bar">
            <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; width: 100%;">
              <label class="pi-enh-archived-select-all-wrap" style="display: inline-flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; font-size: 12.5px; font-weight: 500; color: var(--text);">
                <input type="checkbox" data-action="toggle-select-all-archived" class="pi-enh-archived-checkbox" ${isAllSelected ? "checked" : ""}>
                <span>全选</span>
              </label>
              <span style="font-size: 12px; color: var(--text-muted); line-height: 1.2;" data-archived-selection-info>
                ${selectedCount > 0 ? `已勾选 <strong style="color: var(--text);">${selectedCount}</strong> 项` : `共 ${filteredEntries.length} 项`}
              </span>

              <div style="margin-left: auto; display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                ${selectedCount > 0 ? `
                  <button type="button" class="pi-enh-btn-sm" data-action="batch-restore-selected" style="display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer;">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg>
                    <span>批量还原 (${selectedCount})</span>
                  </button>
                  <button type="button" class="pi-enh-btn-sm pi-enh-archived-delete-btn" data-action="batch-delete-selected" data-stage="init" style="display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer;">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path></svg>
                    <span>批量删除 (${selectedCount})</span>
                  </button>
                  <button type="button" class="pi-enh-btn-sm" data-action="clear-archived-selection" style="padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer;">
                    取消选择
                  </button>
                ` : ""}
                <button type="button" class="pi-enh-btn-sm" data-action="toggle-date-clean-panel" style="display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer; background: ${isDateCleanPanelOpen ? "var(--bg-hover)" : "transparent"};">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                  <span>按日期清理${isDateCleanPanelOpen ? " ▲" : " ▼"}</span>
                </button>
              </div>
            </div>
          </div>

          ${isDateCleanPanelOpen ? `
            <div class="pi-enh-archived-date-panel">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                <div style="font-size: 13px; font-weight: 500; color: var(--text); display: flex; align-items: center; gap: 6px;">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 14 14"></polyline></svg>
                  <span>按日期批量清理对话</span>
                </div>
                <span style="font-size: 11.5px; color: var(--text-muted);">清理在此日期（00:00:00）之前归档的所有会话</span>
              </div>

              <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text);">
                  <span>选择截止日期：</span>
                  <input type="date" class="pi-enh-archived-date-input" data-archived-date-input value="${effectiveDateValue}">
                </label>

                <div style="display: inline-flex; align-items: center; gap: 4px;">
                  <button type="button" class="pi-enh-btn-sm" data-action="quick-date-preset" data-days="7" style="padding: 2px 8px; font-size: 11.5px;">7天前</button>
                  <button type="button" class="pi-enh-btn-sm" data-action="quick-date-preset" data-days="30" style="padding: 2px 8px; font-size: 11.5px;">30天前</button>
                  <button type="button" class="pi-enh-btn-sm" data-action="quick-date-preset" data-days="60" style="padding: 2px 8px; font-size: 11.5px;">60天前</button>
                  <button type="button" class="pi-enh-btn-sm" data-action="quick-date-preset" data-days="90" style="padding: 2px 8px; font-size: 11.5px;">90天前</button>
                </div>
              </div>

              <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-top: 6px; border-top: 1px solid var(--border, #27272a); flex-wrap: wrap;">
                <div style="font-size: 12px; color: var(--text);">
                  符合条件的早于此日期的会话：<strong style="color: ${beforeDateCount > 0 ? "var(--accent, #3b82f6)" : "var(--text-muted)"}; font-size: 13px;" data-date-clean-count>${beforeDateCount}</strong> 个
                </div>
                <div style="display: inline-flex; align-items: center; gap: 8px;">
                  <button type="button" class="pi-enh-btn-sm" data-action="select-before-date" ${beforeDateCount === 0 ? "disabled" : ""} style="padding: 4px 10px; font-size: 12px;">
                    勾选这 ${beforeDateCount} 个会话
                  </button>
                  <button type="button" class="pi-enh-btn-sm pi-enh-archived-delete-btn" data-action="delete-before-date" data-stage="init" ${beforeDateCount === 0 ? "disabled" : ""} style="padding: 4px 10px; font-size: 12px;">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path></svg>
                    <span>一键删除 (${beforeDateCount})</span>
                  </button>
                </div>
              </div>
            </div>
          ` : ""}
        ` : ""}
      </div>

      <div data-archived-list-wrap>
        ${renderArchivedListItemsHtml(filteredEntries, isSearching)}
      </div>
    </div>
  `;

  let currentFilteredEntries = filteredEntries;
  const archivedListWrap = panel.querySelector<HTMLElement>("[data-archived-list-wrap]");

  function bindArchivedListHandlers(scopeEl: Element, activeFiltered: ArchivedEntry[]): void {
    const checkboxes = scopeEl.querySelectorAll<HTMLInputElement>('[data-action="toggle-select-archived"]');
    for (const cb of checkboxes) {
      cb.addEventListener("click", (e) => {
        e.stopPropagation();
        const currIndex = Number(cb.getAttribute("data-index"));
        const isShift = Boolean(e.shiftKey);
        const isChecked = cb.checked;
        const sid = decodeURIComponent(cb.getAttribute("data-session-id") || "");
        const lastIdx = deps.getLastCheckedArchivedIndex();

        if (isShift && lastIdx !== null && lastIdx !== currIndex) {
          const start = Math.min(lastIdx, currIndex);
          const end = Math.max(lastIdx, currIndex);
          for (let i = start; i <= end; i++) {
            const item = activeFiltered[i];
            if (item && item.id) {
              if (isChecked) selectedArchivedIds.add(item.id);
              else selectedArchivedIds.delete(item.id);
            }
          }
        } else if (sid) {
          if (isChecked) selectedArchivedIds.add(sid);
          else selectedArchivedIds.delete(sid);
        }
        deps.setLastCheckedArchivedIndex(currIndex);
        deps.renderArchivedPanel(panel, nav);
      });
    }
  }

  archivedPanelCleanupMap.get(panel)?.();
  const handlePanelClick = (e: Event) => {
    const target = e.target as Element | null;
    if (!target?.closest || !target.closest(ARCHIVED_DELETE_BTN_SELECTOR)) {
      resetAllArchivedConfirmBtns(panel);
    }
  };
  const handlePanelEscape = (event: KeyboardEvent) => {
    if (!panel.isConnected) {
      archivedPanelCleanupMap.get(panel)?.();
      return;
    }
    if (event.key !== "Escape" || event.isComposing) return;
    const hasArmed = Array.from(panel.querySelectorAll<ArchivedConfirmButton>(ARCHIVED_DELETE_BTN_SELECTOR))
      .some((btn) => btn.getAttribute("data-stage") === "confirm");
    if (!hasArmed) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    resetAllArchivedConfirmBtns(panel);
  };
  panel.addEventListener("click", handlePanelClick);
  if (typeof document !== "undefined") {
    document.addEventListener("keydown", handlePanelEscape, true);
  }
  archivedPanelCleanupMap.set(panel, () => {
    panel.removeEventListener("click", handlePanelClick);
    if (typeof document !== "undefined") {
      document.removeEventListener("keydown", handlePanelEscape, true);
    }
    for (const btn of panel.querySelectorAll<ArchivedConfirmButton>(ARCHIVED_DELETE_BTN_SELECTOR)) {
      if (btn._confirmTimer) {
        clearTimeout(btn._confirmTimer);
        btn._confirmTimer = null;
      }
    }
    archivedPanelCleanupMap.delete(panel);
  });

  function bindArchivedRowActions(scopeEl: Element): void {
    for (const btn of scopeEl.querySelectorAll<HTMLButtonElement>('[data-action="restore-archived-session"]')) {
      btn.addEventListener("click", async () => {
        let sessionId = "";
        try { sessionId = decodeURIComponent(btn.getAttribute("data-session-id") || ""); } catch {}
        if (!sessionId) return;
        btn.disabled = true;
        try {
          const result = await deps.restoreArchivedSession(sessionId);
          if (result?.ok) showToast("已确认还原会话", deps.sessionArchiveIcon);
          else showToast(result?.error || "还原未确认；本地操作意图已保留", deps.sessionArchiveIcon, 6500);
        } catch (error) {
          showToast((error as Error)?.message || "还原结果待确认；本地操作意图已保留", deps.sessionArchiveIcon, 6500);
        } finally {
          deps.requestSessionListRefresh(false, true);
          if (typeof win.__PI_ENH_RERENDER_SESSIONS__ === "function") {
            try { (win.__PI_ENH_RERENDER_SESSIONS__ as () => void)(); } catch {}
          }
          deps.renderArchivedPanel(panel, nav);
        }
      });
    }

    const deleteButtons = scopeEl.querySelectorAll<ArchivedConfirmButton>('[data-action="delete-archived-session"]');
    for (const btn of deleteButtons) {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const stage = btn.getAttribute("data-stage") || "init";
        if (stage !== "confirm") {
          resetAllArchivedConfirmBtns(panel, btn);
          btn.setAttribute("data-stage", "confirm");
          btn.classList.add("pi-enh-archived-delete-confirming");
          btn.title = "再次点击彻底删除此会话";
          btn.innerHTML = `
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
            <span>确认</span>
          `;
          if (btn._confirmTimer) clearTimeout(btn._confirmTimer);
          btn._confirmTimer = setTimeout(() => resetArchivedConfirmBtn(btn), 4500);
          return;
        }

        if (btn._confirmTimer) {
          clearTimeout(btn._confirmTimer);
          btn._confirmTimer = null;
        }
        btn.disabled = true;
        btn.innerHTML = `<span style="font-size: 11.5px;">正在删除...</span>`;

        let sessionId = "";
        try { sessionId = decodeURIComponent(btn.getAttribute("data-session-id") || ""); } catch {}
        if (!sessionId) {
          btn.disabled = false;
          resetArchivedConfirmBtn(btn);
          return;
        }

        const readArchiveState = win.__PI_ENH_READ_ARCHIVE_STATE__ as (() => Promise<{
          invalid?: boolean;
          legacy?: { blocked?: boolean };
          operations?: unknown[];
          generation?: number;
          snapshot: { entries: ArchivedEntry[] };
        }>) | undefined;
        if (typeof readArchiveState !== "function") {
          btn.disabled = false;
          resetArchivedConfirmBtn(btn);
          showToast("归档状态存储不可用，已停止删除", deps.sessionDeleteIcon, 6500);
          return;
        }
        const archiveState = await readArchiveState();
        if (archiveState.invalid || archiveState.legacy?.blocked || archiveState.operations?.length) {
          btn.disabled = false;
          resetArchivedConfirmBtn(btn);
          showToast("归档状态待核对，已停止删除；本地意图仍保留", deps.sessionDeleteIcon, 6500);
          return;
        }
        const nextEntries = archiveState.snapshot.entries.filter((entry) => entry.id !== sessionId);
        const saved = await deps.writeStoredArchivedEntries(nextEntries, archiveState.generation);
        if (!saved) {
          btn.disabled = false;
          resetArchivedConfirmBtn(btn);
          showToast("归档状态已并发更新，已停止删除；原意图仍保留", deps.sessionDeleteIcon, 6500);
          return;
        }
        if (Array.isArray(win.__PI_ENH_ARCHIVED_MANIFEST__)) {
          win.__PI_ENH_ARCHIVED_MANIFEST__ = win.__PI_ENH_ARCHIVED_MANIFEST__.filter((entry: unknown) => (
            typeof entry === "string" ? entry !== sessionId : (entry as ArchivedEntry)?.id !== sessionId
          ));
        }
        selectedArchivedIds.delete(sessionId);
        deps.renderArchivedPanel(panel, nav);
        const persisted = await deps.persistArchivedSessionsToServer(nextEntries, undefined, true);
        if (!persisted) showToast("归档列表尚未核对服务器状态；本地状态已保存", deps.sessionArchiveIcon, 6500);

        try {
          await deps.deleteArchivedSession(sessionId);
          cleanupArchivedSessionLocalState(sessionId);
          showToast("已删除归档会话", deps.sessionDeleteIcon);
        } catch (err) {
          showToast("归档元数据已更新，但底层会话删除失败：" + escapeHtml((err as Error)?.message || String(err)), deps.sessionDeleteIcon, 7000);
        } finally {
          deps.requestSessionListRefresh(false, true);
          btn.disabled = false;
        }
      });
    }

    panel.querySelector('[data-action="restore-all-archived"]')?.addEventListener("click", async (event) => {
      const all = deps.readStoredArchivedEntries();
      if (all.length === 0) return;
      const allIds = all.map((item) => item.id).filter(Boolean);
      const button = event.currentTarget as HTMLButtonElement | null;
      if (button) button.disabled = true;
      try {
        const result = await deps.restoreArchivedSessions(allIds);
        if (result?.ok) {
          selectedArchivedIds.clear();
          deps.setLastCheckedArchivedIndex(null);
          showToast("已确认还原 " + result.count + " 个会话", deps.sessionArchiveIcon);
        } else {
          showToast(result?.error || "批量还原未确认；本地意图已保留", deps.sessionArchiveIcon, 6500);
        }
      } catch (error) {
        showToast((error as Error)?.message || "批量还原结果待确认；本地操作意图已保留", deps.sessionArchiveIcon, 6500);
      } finally {
        deps.requestSessionListRefresh(false, true);
        if (typeof win.__PI_ENH_RERENDER_SESSIONS__ === "function") {
          try { (win.__PI_ENH_RERENDER_SESSIONS__ as () => void)(); } catch {}
        }
        deps.renderArchivedPanel(panel, nav);
      }
    });

    for (const titleEl of scopeEl.querySelectorAll(".pi-enh-archived-title")) {
      titleEl.addEventListener("click", (e) => {
        e.stopPropagation();
        titleEl.classList.toggle("is-expanded");
      });
    }
  }

  const searchInput = panel.querySelector<HTMLInputElement>("[data-archived-search]");
  if (searchInput) {
    let isImeComposing = false;
    const applyFilterInPlace = () => {
      const val = searchInput.value || "";
      deps.setArchivedPanelSearchQuery(val);
      const q = val.trim().toLowerCase();
      const nextFiltered = allEntries.filter((entry) => {
        if (!q) return true;
        const title = (knownSessionTitles.get(entry.id) || entry.name || "").toLowerCase();
        const id = (entry.id || "").toLowerCase();
        const cwd = (entry.cwd || "").toLowerCase();
        return title.includes(q) || id.includes(q) || cwd.includes(q);
      });
      currentFilteredEntries = nextFiltered;
      if (archivedListWrap) {
        archivedListWrap.innerHTML = renderArchivedListItemsHtml(nextFiltered, Boolean(q));
        bindArchivedListHandlers(archivedListWrap, nextFiltered);
        bindArchivedRowActions(archivedListWrap);
      }
      const badge = panel.querySelector("[data-archived-count]");
      if (badge) badge.textContent = q ? `显示 ${nextFiltered.length} / ${allEntries.length} 个` : `共 ${allEntries.length} 个`;
      const selInfo = panel.querySelector("[data-archived-selection-info]");
      if (selInfo) selInfo.innerHTML = selectedArchivedIds.size > 0 ? `已勾选 <strong style="color: var(--text);">${selectedArchivedIds.size}</strong> 项` : `共 ${nextFiltered.length} 项`;
      const allCb = panel.querySelector<HTMLInputElement>('[data-action="toggle-select-all-archived"]');
      if (allCb) {
        const fsCount = nextFiltered.filter((e) => selectedArchivedIds.has(e.id)).length;
        allCb.checked = nextFiltered.length > 0 && fsCount === nextFiltered.length;
      }
    };
    searchInput.addEventListener("compositionstart", () => { isImeComposing = true; });
    searchInput.addEventListener("compositionend", () => {
      isImeComposing = false;
      applyFilterInPlace();
    });
    searchInput.addEventListener("input", () => {
      if (!isImeComposing) applyFilterInPlace();
    });
  }

  const checkPendingArchiveButton = panel.querySelector<HTMLButtonElement>('[data-action="check-pending-archive"]');
  if (checkPendingArchiveButton) {
    checkPendingArchiveButton.addEventListener("click", async () => {
      checkPendingArchiveButton.disabled = true;
      deps.getArchiveFenceCapabilities().delete(panel);
      try {
        const check = win.__PI_ENH_RETRY_PENDING_ARCHIVE_INTENTS__ as (() => Promise<{ error?: string }>) | undefined;
        if (typeof check !== "function") throw new Error("当前版本无法只读核对归档状态");
        const result = await check();
        showToast(result?.error || "只读核对完成；原本地意图仍保留", deps.sessionArchiveIcon, 6500);
      } catch (error) {
        showToast((error as Error)?.message || "只读核对失败；原本地意图仍保留", deps.sessionArchiveIcon, 6500);
      } finally {
        deps.renderArchivedPanel(panel, nav);
      }
    });
  }

  bindArchivedListHandlers(archivedListWrap || panel, currentFilteredEntries);

  const selectAllCb = panel.querySelector<HTMLInputElement>('[data-action="toggle-select-all-archived"]');
  if (selectAllCb) {
    selectAllCb.addEventListener("change", () => {
      const checked = selectAllCb.checked;
      for (const entry of currentFilteredEntries) {
        if (checked) selectedArchivedIds.add(entry.id);
        else selectedArchivedIds.delete(entry.id);
      }
      deps.setLastCheckedArchivedIndex(null);
      deps.renderArchivedPanel(panel, nav);
    });
  }

  const batchRestoreBtn = panel.querySelector<HTMLButtonElement>('[data-action="batch-restore-selected"]');
  if (batchRestoreBtn) {
    batchRestoreBtn.addEventListener("click", async () => {
      const idsToRestore = [...selectedArchivedIds].filter((id) => allEntryIds.has(id));
      if (!idsToRestore.length) return;
      batchRestoreBtn.disabled = true;
      try {
        const result = await deps.restoreArchivedSessions(idsToRestore);
        if (result?.ok) {
          idsToRestore.forEach((id) => selectedArchivedIds.delete(id));
          deps.setLastCheckedArchivedIndex(null);
          showToast("已确认批量还原 " + result.count + " 个会话", deps.sessionArchiveIcon);
        } else {
          showToast(result?.error || "批量还原未确认；本地意图已保留", deps.sessionArchiveIcon, 6500);
        }
      } catch (error) {
        showToast((error as Error)?.message || "批量还原结果待确认；本地意图已保留", deps.sessionArchiveIcon, 6500);
      } finally {
        deps.requestSessionListRefresh(false, true);
        if (typeof win.__PI_ENH_RERENDER_SESSIONS__ === "function") {
          try { (win.__PI_ENH_RERENDER_SESSIONS__ as () => void)(); } catch {}
        }
        deps.renderArchivedPanel(panel, nav);
      }
    });
  }

  const batchDeleteBtn = panel.querySelector<ArchivedConfirmButton>('[data-action="batch-delete-selected"]');
  if (batchDeleteBtn) {
    batchDeleteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const stage = batchDeleteBtn.getAttribute("data-stage") || "init";
      if (stage !== "confirm") {
        resetAllArchivedConfirmBtns(panel, batchDeleteBtn);
        if (typeof batchDeleteBtn.dataset.defaultHtml !== "string") {
          batchDeleteBtn.dataset.defaultHtml = batchDeleteBtn.innerHTML;
        }
        batchDeleteBtn.setAttribute("data-stage", "confirm");
        batchDeleteBtn.classList.add("pi-enh-archived-delete-confirming");
        batchDeleteBtn.innerHTML = `
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="20 6 9 17 4 12"></polyline></svg>
          <span>确认彻底删除 (${selectedArchivedIds.size}) 项？</span>
        `;
        if (batchDeleteBtn._confirmTimer) clearTimeout(batchDeleteBtn._confirmTimer);
        batchDeleteBtn._confirmTimer = setTimeout(() => resetArchivedConfirmBtn(batchDeleteBtn), 4500);
        return;
      }
      if (batchDeleteBtn._confirmTimer) {
        clearTimeout(batchDeleteBtn._confirmTimer);
        batchDeleteBtn._confirmTimer = null;
      }
      void executeBatchDeleteArchived([...selectedArchivedIds], panel, nav, batchDeleteBtn, deps);
    });
  }

  panel.querySelector('[data-action="clear-archived-selection"]')?.addEventListener("click", () => {
    selectedArchivedIds.clear();
    deps.setLastCheckedArchivedIndex(null);
    deps.renderArchivedPanel(panel, nav);
  });

  panel.querySelector('[data-action="toggle-date-clean-panel"]')?.addEventListener("click", () => {
    deps.setIsDateCleanPanelOpen(!deps.getIsDateCleanPanelOpen());
    deps.renderArchivedPanel(panel, nav);
  });

  const dateInput = panel.querySelector<HTMLInputElement>("[data-archived-date-input]");
  if (dateInput) {
    dateInput.addEventListener("change", () => {
      deps.setArchivedDateCutoffValue(dateInput.value || getDefaultArchivedDateCutoff());
      deps.renderArchivedPanel(panel, nav);
    });
  }

  for (const pb of panel.querySelectorAll('[data-action="quick-date-preset"]')) {
    pb.addEventListener("click", () => {
      const days = Number(pb.getAttribute("data-days")) || 30;
      const d = new Date(Date.now() - days * 86400000);
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const dd = String(d.getDate()).padStart(2, "0");
      deps.setArchivedDateCutoffValue(`${yyyy}-${mm}-${dd}`);
      deps.renderArchivedPanel(panel, nav);
    });
  }

  panel.querySelector('[data-action="select-before-date"]')?.addEventListener("click", () => {
    const ids = getSessionIdsBeforeDate(effectiveDateValue, allEntries, knownSessionsMap);
    for (const id of ids) selectedArchivedIds.add(id);
    deps.renderArchivedPanel(panel, nav);
    showToast(`已勾选 ${ids.length} 个早于 ${effectiveDateValue} 的会话`, deps.sessionArchiveIcon);
  });

  const deleteBeforeDateBtn = panel.querySelector<ArchivedConfirmButton>('[data-action="delete-before-date"]');
  if (deleteBeforeDateBtn) {
    deleteBeforeDateBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const stage = deleteBeforeDateBtn.getAttribute("data-stage") || "init";
      const ids = getSessionIdsBeforeDate(effectiveDateValue, allEntries, knownSessionsMap);
      if (ids.length === 0) return;

      if (stage !== "confirm") {
        resetAllArchivedConfirmBtns(panel, deleteBeforeDateBtn);
        if (typeof deleteBeforeDateBtn.dataset.defaultHtml !== "string") {
          deleteBeforeDateBtn.dataset.defaultHtml = deleteBeforeDateBtn.innerHTML;
        }
        deleteBeforeDateBtn.setAttribute("data-stage", "confirm");
        deleteBeforeDateBtn.classList.add("pi-enh-archived-delete-confirming");
        deleteBeforeDateBtn.innerHTML = `
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="20 6 9 17 4 12"></polyline></svg>
          <span>确认彻底删除这 ${ids.length} 个会话？</span>
        `;
        if (deleteBeforeDateBtn._confirmTimer) clearTimeout(deleteBeforeDateBtn._confirmTimer);
        deleteBeforeDateBtn._confirmTimer = setTimeout(() => resetArchivedConfirmBtn(deleteBeforeDateBtn), 4500);
        return;
      }
      if (deleteBeforeDateBtn._confirmTimer) {
        clearTimeout(deleteBeforeDateBtn._confirmTimer);
        deleteBeforeDateBtn._confirmTimer = null;
      }
      void executeBatchDeleteArchived(ids, panel, nav, deleteBeforeDateBtn, deps);
    });
  }

  bindArchivedRowActions(archivedListWrap || panel);
}

// ── Quick Actions Editor, Subagent Remote State, Panel Sync, Hot Reload & Cleanup ──
const KERNEL_SHIELD_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><polyline points="9 12 11 14 15 10"></polyline></svg>';

let subagentDispatchCommitPromise: Promise<boolean> = Promise.resolve(false);
let subagentDispatchGeneration = 0;
let currentScriptTag: string | null = null;

function escapePanelHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function createCustomQuickAction(source: Record<string, unknown> | null = null): Record<string, unknown> {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const srcLabel = typeof source?.label === "string" ? source.label : "";
  return {
    id: `custom-${suffix}`,
    label: source ? `${srcLabel}副本`.slice(0, 24) : "新快捷回复",
    message: source?.message || "新快捷回复",
    condition: source?.condition || "请描述此快捷回复应在什么语义场景下显示。",
    mode: source?.mode || "fill",
    priority: source?.priority || 10,
    enabled: true,
  };
}

function updateQuickActionDraft(
  index: number,
  field: string,
  value: unknown,
  deps: QuickActionsEditorActionDeps,
): boolean {
  const draft = deps.getDraftConfig();
  const actions = draft.actions.map(deps.cloneQuickAction);
  if (!Number.isInteger(index) || index < 0 || index >= actions.length) return false;
  if (field === "enabled") actions[index].enabled = Boolean(value);
  else if (field === "priority") actions[index].priority = Number.parseInt(String(value), 10);
  else if (["label", "message", "condition", "mode"].includes(field)) actions[index][field] = String(value);
  else return false;
  const normalized = deps.normalizeQuickActionsConfig({ ...draft, actions });
  if (!normalized) return false;
  deps.setDraftConfig(normalized);
  deps.setSyncStatus("dirty");
  deps.persistDraft();
  return true;
}

function mutateQuickActions(
  command: string,
  index: number,
  deps: QuickActionsEditorActionDeps,
): boolean {
  const draft = deps.getDraftConfig();
  let actions = draft.actions.map(deps.cloneQuickAction);
  if (command === "add" && actions.length < deps.maxItems) actions.push(createCustomQuickAction());
  else if (command === "duplicate" && actions[index] && actions.length < deps.maxItems) {
    actions.splice(index + 1, 0, createCustomQuickAction(actions[index]));
  } else if (command === "delete" && actions[index]) actions.splice(index, 1);
  else if (command === "up" && index > 0) [actions[index - 1], actions[index]] = [actions[index], actions[index - 1]];
  else if (command === "down" && index >= 0 && index < actions.length - 1) {
    [actions[index], actions[index + 1]] = [actions[index + 1], actions[index]];
  } else if (command === "reset") actions = deps.defaultQuickActions.map(deps.cloneQuickAction);
  else return false;
  if (command === "up" || command === "down") {
    actions.forEach((action, position) => { action.priority = (actions.length - position) * 10; });
  }
  const normalized = deps.normalizeQuickActionsConfig({ ...draft, actions });
  if (!normalized) return false;
  deps.setDraftConfig(normalized);
  deps.setSyncStatus("dirty");
  deps.persistDraft();
  return true;
}

export function bindQuickActionsEditor(panel: HTMLElement, deps: QuickActionsEditorActionDeps): void {
  panel.addEventListener("input", (event) => {
    const target = event.target as (HTMLInputElement | null);
    const field = target?.getAttribute?.("data-quick-action-field");
    if (!field || field === "enabled" || field === "mode") return;
    const index = Number.parseInt(String(target?.getAttribute("data-quick-action-index") ?? "-1"), 10);
    updateQuickActionDraft(index, field, target?.value, deps);
    const state = panel.querySelector("[data-quick-actions-sync-state]");
    if (state) state.textContent = deps.getSyncLabel();
  });
  panel.addEventListener("change", (event) => {
    const target = event.target as (HTMLInputElement | null);
    const field = target?.getAttribute?.("data-quick-action-field");
    if (!field) return;
    const index = Number.parseInt(String(target?.getAttribute("data-quick-action-index") ?? "-1"), 10);
    const value = field === "enabled" ? Boolean(target?.checked) : target?.value;
    if (updateQuickActionDraft(index, field, value, deps)) deps.refreshEditorDom(panel);
  });
  panel.addEventListener("click", (event) => {
    const target = event.target as (Element | null);
    const button = target?.closest?.("[data-quick-action-command]") as (HTMLButtonElement | null);
    const command = button?.getAttribute?.("data-quick-action-command");
    if (!button || !command || button.disabled) return;
    const index = Number.parseInt(String(button.getAttribute("data-quick-action-index") ?? "-1"), 10);
    if (command === "save") {
      void deps.saveConfig(deps.getDraftConfig());
    } else if (mutateQuickActions(command, index, deps)) {
      deps.refreshEditorDom(panel);
      if (command === "reset") void deps.saveConfig(deps.getDraftConfig());
    }
  });
}

export function getSubagentDispatchOriginSessionId(getCurrentSessionId: () => string): string {
  try {
    let raw = String(getCurrentSessionId?.() || "");
    if (!raw && typeof window !== "undefined" && window.location) {
      raw = new URLSearchParams(window.location.search).get("session") || "";
    }
    const match = raw.trim().match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    return match ? match[0] : "";
  } catch {
    return "";
  }
}

export async function syncSubagentDispatchRemoteState(deps: SubagentDispatchRemoteDeps): Promise<boolean> {
  const currentGen = ++subagentDispatchGeneration;
  try {
    const isNative = (window as unknown as Record<string, unknown>).__PI_ENH_NATIVE_STATE_API__ === true;
    const url = isNative
      ? `${deps.getDurableStateBaseUrl()}/enhancement-state`
      : `${deps.getDurableStateBaseUrl()}/enhancement-state?instance=${deps.getDurableStateInstanceParam()}`;
    const data = await deps.fetchSubagentJson(url, { timeoutMs: 20000 }) as Record<string, unknown>;
    if (currentGen !== subagentDispatchGeneration) return false;
    const stateObj = data?.state as Record<string, unknown> | undefined;
    const clients = stateObj?.enhancementSettingsByClient as Record<string, unknown> | undefined;
    if (!data || data.ok !== true || !Number.isInteger(data.revision) || Number(data.revision) < 0 || !clients || typeof clients !== "object" || Array.isArray(clients)) {
      return false;
    }
    const remoteSettings = clients[deps.clientId] as Record<string, unknown> | undefined;
    let remoteEnabled = true;
    if (remoteSettings !== undefined) {
      if (!remoteSettings || typeof remoteSettings !== "object" || Array.isArray(remoteSettings)) return false;
      if (deps.prefKey in remoteSettings) {
        const rawVal = remoteSettings[deps.prefKey];
        if (rawVal !== "true" && rawVal !== "false") return false;
        remoteEnabled = rawVal === "true";
      }
    }
    if (currentGen !== subagentDispatchGeneration) return false;
    if (deps.isModuleEnabled(deps.moduleId) !== remoteEnabled) {
      deps.setModuleEnabled(deps.moduleId, remoteEnabled);
    }
    return true;
  } catch {
    return false;
  }
}

export async function commitSubagentDispatchRemoteState(
  enabled: boolean,
  deps: SubagentDispatchRemoteDeps,
): Promise<boolean> {
  const isCurrentlyEnabled = deps.isModuleEnabled(deps.moduleId);
  const opId = deps.generateDecorationOpUuid();
  const timestamp = Date.now();
  const isNative = (window as unknown as Record<string, unknown>).__PI_ENH_NATIVE_STATE_API__ === true;
  const url = isNative
    ? `${deps.getDurableStateBaseUrl()}/enhancement-state/operations`
    : `${deps.getDurableStateBaseUrl()}/enhancement-state/operations?instance=${deps.getDurableStateInstanceParam()}`;
  const originSession = getSubagentDispatchOriginSessionId(deps.getCurrentSessionId);

  const values: Record<string, string> = {
    [deps.prefKey]: String(enabled),
    [deps.originSessionKey]: originSession,
  };
  if (!enabled || (enabled && !isCurrentlyEnabled)) {
    values[deps.resumeTokenKey] = !enabled ? "" : opId;
  }

  const payload = {
    operations: [
      {
        opId,
        type: "preferences_snapshot",
        timestamp,
        clientId: deps.clientId,
        values,
      },
    ],
  };

  const result = await deps.fetchSubagentJson(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    timeoutMs: 20000,
  }) as Record<string, unknown>;

  if (!result || result.ok !== true) {
    throw new Error(String(result?.error || "服务端写入状态失败"));
  }
  const revision = Number(result?.revision);
  const ackOps = Array.isArray(result?.acknowledgedOpIds) ? result.acknowledgedOpIds : [];
  const stateObj = result?.state as Record<string, unknown> | undefined;
  const clients = stateObj?.enhancementSettingsByClient as Record<string, unknown> | undefined;
  const clientPrefs = clients?.[deps.clientId] as Record<string, unknown> | undefined;

  if (
    !Number.isInteger(revision) ||
    revision <= 0 ||
    !ackOps.includes(opId) ||
    !clientPrefs ||
    typeof clientPrefs !== "object" ||
    Array.isArray(clientPrefs)
  ) {
    throw new Error("服务端未确认写入或落盘状态不完整");
  }

  for (const [key, expectedVal] of Object.entries(values)) {
    if (clientPrefs[key] !== expectedVal) {
      throw new Error("服务端未确认写入或落盘状态不完整");
    }
  }

  subagentDispatchGeneration++;
  deps.setModuleEnabled(deps.moduleId, enabled);
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try { window.dispatchEvent(new CustomEvent("pi-enh-durable-state-mutated")); } catch {}
  }
  return true;
}

export function enqueueSubagentDispatchCommit(
  enabled: boolean,
  deps: SubagentDispatchRemoteDeps,
): Promise<boolean> {
  const task = () => commitSubagentDispatchRemoteState(enabled, deps);
  subagentDispatchCommitPromise = subagentDispatchCommitPromise.then(task, task);
  return subagentDispatchCommitPromise;
}

export function renderModuleSettingControl(
  setting: ModuleSettingItem,
  disabled: boolean,
  deps: PanelControlsSyncDeps,
): string {
  if (setting.kind === "subagent-model") {
    const featureId = escapePanelHtml(setting.featureId || "");
    const label = escapePanelHtml(setting.label || "子 Agent 独立模型与思考深度");
    const description = escapePanelHtml(setting.description || "为每个子 Agent 独立配置专属模型与思考深度；单次调用显式参数优先。");
    return `<div class="pi-enh-subagent-model-setting" data-subagent-model-control data-subagent-model-feature="${featureId}">
        <div class="pi-enh-subagent-model-header">
          <div class="pi-enh-subagent-model-copy">
            <span class="pi-enh-subagent-model-label">${label}</span>
            <span class="pi-enh-subagent-model-description">${description}</span>
            <span class="pi-enh-subagent-model-policy-hint" data-subagent-model-policy-hint>关闭仅禁止新派发；已运行任务继续。重新开启后，运行会话按需恢复委派，不重复任务。</span>
            <span class="pi-enh-subagent-model-cwd" data-subagent-model-cwd>当前 cwd：读取中…</span>
          </div>
          <button type="button" class="pi-enh-btn-sm" data-subagent-model-reload ${disabled ? "disabled" : ""}>重新读取</button>
        </div>
        <div class="pi-enh-subagent-matrix-body" data-subagent-matrix-body>
          <div class="pi-enh-subagent-message">正在读取状态…</div>
        </div>
        <span class="pi-enh-subagent-model-status" data-subagent-model-status role="status" aria-live="polite">正在读取模型设置…</span>
      </div>`;
  }
  if (setting.kind === "action") {
    return `<button type="button" class="pi-enh-btn-sm" data-plugin-action="${setting.action || ""}" ${disabled ? "disabled" : ""}>${setting.label || ""}</button>`;
  }
  const featureId = setting.featureId || "";
  const key = setting.key || "";
  const definition = deps.getPluginSettingDefinition(featureId, key);
  if (!definition) return "";
  const value = deps.getPluginSetting(featureId, key);
  const identity = `${featureId}:${key}`;
  const legacyDataAttribute = featureId === "minimap-full-nav" && key === "initialTurns"
    ? "data-minimap-initial-turns"
    : featureId === "minimap-full-nav" && key === "stepTurns"
      ? "data-minimap-step-turns"
      : featureId === "session-pin-archive" && key === "retentionDays"
        ? "data-archive-retention-select"
        : "";
  if (definition.type === "select") {
    const getOptionLabel = (option: string | number) => {
      if (key === "autoRestoreOnPrompt") {
        return option === 1 ? "自动唤醒（恢复至列表并置顶）" : "保持归档（不自动恢复）";
      }
      if (key === "deviceMode") {
        if (option === "desktop") return "强制电脑桌面（Enter 发送，Shift+Enter 换行）";
        if (option === "mobile") return "强制移动端（Enter 换行，点击发送）";
        return "智能自动识别（精准区分触屏电脑与手机）";
      }
      return option === 0 ? "永不自动删除" : `${option} 天后自动删除`;
    };
    return `<label class="pi-enh-plugin-number-setting"><span>${setting.label || ""}</span><select ${legacyDataAttribute} data-plugin-setting="${identity}" aria-label="${setting.label || ""}" ${disabled ? "disabled" : ""}>${(definition.options || []).map((option) => `<option value="${option}" ${String(value) === String(option) ? "selected" : ""}>${getOptionLabel(option)}</option>`).join("")}</select></label>`;
  }
  if (definition.type === "range") {
    const isMobile = deps.isMobileEnvironment();
    const minVal = isMobile && key === "maxSessions" ? 5 : definition.min;
    const maxVal = isMobile && key === "maxSessions" ? 30 : definition.max;
    const currentVal = isMobile && key === "maxSessions" ? deps.getSessionMemoryCacheLimit() : value;
    const hintText = key === "maxRows"
      ? "(默认4行，之前为8行，推荐2~8行)"
      : isMobile && key === "maxSessions"
        ? "(手机端默认15，推荐10~25)"
        : key === "swipeDistance"
          ? "(默认30，推荐20~50)"
          : "(推荐 30~80)";
    return `<div class="pi-enh-plugin-range-setting" style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;"><span>${setting.label || ""}</span><input type="range" data-plugin-setting-range="${identity}" min="${minVal}" max="${maxVal}" step="${definition.step || 1}" value="${currentVal}" ${disabled ? "disabled" : ""} style="width:110px;accent-color:var(--accent,#38bdf8);cursor:pointer;" aria-label="${setting.label || ""}滑块"><input ${legacyDataAttribute} type="number" inputmode="numeric" data-plugin-setting="${identity}" aria-label="${setting.label || ""}" min="${minVal}" max="${maxVal}" step="${definition.step || 1}" value="${currentVal}" ${disabled ? "disabled" : ""} style="width:48px;padding:2px 4px;border-radius:5px;background:var(--bg-hover,rgba(255,255,255,0.08));border:1px solid var(--border,#27272a);color:var(--text,#f4f4f5);font-size:11.5px;text-align:center;"><span>${setting.unit || ""}</span><span style="font-size:11px;opacity:0.65;color:var(--text-muted,#a1a1aa);">${hintText}</span></div>`;
  }
  return `<label class="pi-enh-plugin-number-setting"><span>${setting.label || ""}</span><input ${legacyDataAttribute} type="number" inputmode="numeric" data-plugin-setting="${identity}" aria-label="${setting.label || ""}" min="${definition.min}" max="${definition.max}" step="1" value="${value}" ${disabled ? "disabled" : ""}><span>${setting.unit || ""}</span></label>`;
}

export function getKernelHealthSummary(deps: PanelControlsSyncDeps): KernelHealthSummary {
  const kh = (typeof window !== "undefined" && (window as unknown as { __PI_ENH_KERNEL_HEALTH__?: Record<string, unknown> }).__PI_ENH_KERNEL_HEALTH__) || null;
  const isolatedList = Array.isArray(kh?.isolatedErrors) ? (kh.isolatedErrors as Array<{ step?: string; error?: string }>) : [];
  const totalIsolated = isolatedList.length + deps.getSyncOperationErrorsSize();
  const isInline = typeof document !== "undefined" && !document.getElementById("pi-web-enhancements-script");
  const modeLabel = isInline ? "首帧 0ms 内联直出" : "热载沙箱运行中";
  const state = totalIsolated === 0 ? "healthy" : "isolated-warn";
  const text = totalIsolated === 0
    ? `微内核沙箱：0 异常 · ${modeLabel}`
    : `微内核沙箱：已隔离 ${totalIsolated} 项异常 · ${modeLabel}`;
  const bootTimeStr = kh?.bootedAt ? new Date(Number(kh.bootedAt)).toLocaleTimeString() : "即时";
  const editionStr = String(kh?.edition || "koxir-standalone-1.0.0");
  const detailLines = [
    `发行版内核：${editionStr} (v${deps.suiteVersion})`,
    `加载模式：${isInline ? "layout chunk 编译期静态内联 (0 网络请求 / 0ms 延迟)" : "动态热重载模式"}`,
    `首屏同步挂载：${kh?.initialSyncCompleted !== false ? "已完成 (initialDomSyncImmediate)" : "等待中"}`,
    `启动时间：${bootTimeStr}`,
    `已注册插件：${deps.enhancementPluginsCount} 项 (${deps.enhancementModules.length} 个模块)`,
    `异常隔离计数：${totalIsolated} 项`,
  ];
  if (isolatedList.length > 0) {
    detailLines.push(`隔离详情：${isolatedList.map((e) => `${e.step}: ${e.error}`).join("; ")}`);
  }
  return { state, text, title: detailLines.join(" | "), totalIsolated, isInline };
}

export function renderKernelHealthBadgeHtml(deps: PanelControlsSyncDeps): string {
  const summary = getKernelHealthSummary(deps);
  return `<span class="pi-enh-kernel-health-badge" data-kernel-health-badge data-state="${summary.state}" title="${escapePanelHtml(summary.title)}">${KERNEL_SHIELD_SVG}<span data-kernel-health-text>${escapePanelHtml(summary.text)}</span></span>`;
}

export function syncEnhancementPanelControls(deps: PanelControlsSyncDeps): void {
  if (typeof document === "undefined") return;
  const panel = document.querySelector(".pi-enh-plugins-panel");
  if (!panel) return;
  for (const row of panel.querySelectorAll("[data-module-row]")) {
    const id = row.getAttribute("data-module-row") || "";
    const state = deps.getModuleState(id);
    if (!state) continue;
    const enabled = deps.isModuleEnabled(id);
    const disabled = !enabled;
    row.setAttribute("data-enabled", String(enabled));
    const master = row.querySelector("[data-module-toggle]");
    const label = row.querySelector("[data-module-status]");

    if (id === deps.subagentDispatchModuleId) {
      if (master) {
        master.setAttribute("aria-checked", String(enabled));
        master.setAttribute("data-state", enabled ? "on" : "off");
        master.setAttribute("title", enabled ? "关闭整组，保留子功能选择" : (state.selected ? "恢复之前的子功能选择" : "开启默认子功能（不启用实验与授权功能）"));
      }
      if (label) {
        label.textContent = deps.moduleStateLabel(state, enabled);
        label.setAttribute("data-state", enabled ? "on" : "off");
      }
    } else {
      if (master) {
        master.setAttribute("aria-checked", state.state === "partial" ? "mixed" : String(state.state === "on"));
        master.setAttribute("data-state", state.state);
        master.setAttribute("title", state.active ? "关闭整组，保留子功能选择" : (state.selected ? "恢复之前的子功能选择" : "开启默认子功能（不启用实验与授权功能）"));
      }
      if (label) {
        label.textContent = deps.moduleStateLabel(state);
        label.setAttribute("data-state", state.state);
      }
    }
    const details = row.querySelector("[data-module-settings]");
    details?.setAttribute("data-module-disabled", String(disabled));
    for (const toggle of row.querySelectorAll("[data-plugin-toggle]")) {
      const btn = toggle as HTMLButtonElement;
      const pluginId = btn.getAttribute("data-plugin-toggle") || "";
      const selected = deps.isPluginSelected(pluginId);
      btn.setAttribute("aria-checked", String(selected));
      btn.setAttribute("title", selected ? "点击禁用" : "点击启用");
      btn.disabled = disabled;
    }
    for (const el of row.querySelectorAll("[data-plugin-setting]")) {
      const input = el as HTMLInputElement;
      const [featureId, key] = (input.getAttribute("data-plugin-setting") || ":").split(":");
      input.disabled = disabled || !deps.isPluginEnabled(featureId);
      if (document.activeElement !== input) input.value = String(deps.getPluginSetting(featureId, key));
    }
    for (const el of row.querySelectorAll("[data-plugin-setting-range]")) {
      const range = el as HTMLInputElement;
      const [featureId, key] = (range.getAttribute("data-plugin-setting-range") || ":").split(":");
      range.disabled = disabled || !deps.isPluginEnabled(featureId);
      if (document.activeElement !== range) range.value = String(deps.getPluginSetting(featureId, key));
    }
    for (const control of row.querySelectorAll("[data-subagent-model-control]")) {
      deps.syncSubagentModelControlDisabled(control);
    }
    for (const el of row.querySelectorAll("[data-plugin-action], [data-attention-sound-preview]")) {
      (el as HTMLButtonElement).disabled = disabled;
    }
  }
  deps.refreshQuickActionsEditorDom(panel);
  const count = panel.querySelector("[data-enabled-count]");
  if (count) count.textContent = `${deps.enhancementModules.filter((m) => (deps.getModuleState(m.id)?.active || 0) > 0).length} / ${deps.enhancementModules.length} 个模块已启用`;
  const khBadge = panel.querySelector("[data-kernel-health-badge]");
  if (khBadge) {
    const summary = getKernelHealthSummary(deps);
    khBadge.setAttribute("data-state", summary.state);
    khBadge.setAttribute("title", summary.title);
    const khText = khBadge.querySelector("[data-kernel-health-text]");
    if (khText) khText.textContent = summary.text;
    else khBadge.innerHTML = `${KERNEL_SHIELD_SVG}<span data-kernel-health-text>${escapePanelHtml(summary.text)}</span>`;
  }
}

export function isBrowserIdleForHotReload(deps: HotReloadDeps): boolean {
  if (deps.isLiveRunning()) return false;
  if (typeof document === "undefined") return true;
  const active = document.activeElement as HTMLElement | null;
  if (active && (active.tagName === "TEXTAREA" || active.tagName === "INPUT" || active.isContentEditable)) {
    return false;
  }
  if (document.querySelector(".pi-enh-menu, .pi-enh-quote-bar, .pi-enh-annotation-editor, .pi-enh-annotation-list")) {
    return false;
  }
  return true;
}

export async function checkScriptUpdate(deps: HotReloadDeps): Promise<void> {
  if (deps.isLoginPage()) return;
  try {
    const res = await fetch("/pi-web-enhancements.js", { method: "HEAD", cache: "no-cache" });
    if (!res.ok) return;
    const tag = res.headers.get("etag") || res.headers.get("last-modified");
    if (!tag) return;
    if (currentScriptTag === null) {
      currentScriptTag = tag;
      return;
    }
    if (tag !== currentScriptTag) {
      if (!isBrowserIdleForHotReload(deps)) return;
      currentScriptTag = tag;
      const win = window as unknown as Record<string, unknown>;
      if (typeof win.__PI_ENH_RELOAD__ === "function") {
        if (typeof win.__PI_WEB_ENHANCEMENTS_CLEANUP__ === "function") {
          try { (win.__PI_WEB_ENHANCEMENTS_CLEANUP__ as () => void)(); } catch {}
        }
        console.log("[Pi Web Enhancements] Silently reloading latest patch...");
        (win.__PI_ENH_RELOAD__ as () => void)();
      }
    }
  } catch {}
}

export async function checkImmutableBundleAndHotSyncOnBoot(deps: HotReloadDeps): Promise<void> {
  if (typeof window === "undefined" || deps.isLoginPage()) return;
  try {
    const res = await fetch(`/pi-web-enhancement-loader.js?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    const text = await res.text();
    const m = text.match(/window\.__PI_ENH_ASSET_BUILD__\s*=\s*"([a-f0-9]{16})"/);
    const serverBuild = m ? m[1] : null;
    const win = window as unknown as Record<string, unknown>;
    const currentBuild = win.__PI_ENH_ASSET_BUILD__;
    if (serverBuild && currentBuild && serverBuild !== currentBuild) {
      console.warn(`[Pi Enh] Stale immutable bundle detected (local: ${String(currentBuild)}, server: ${serverBuild}). Auto-healing browser disk cache...`);
      try {
        const scripts = Array.from(document.querySelectorAll("script[src]"))
          .map((s) => s.getAttribute("src"))
          .filter((src): src is string => Boolean(src && (src.includes("/chunks/app/layout-") || src.includes("/chunks/app/page-"))));
        for (const s of scripts) void fetch(s, { cache: "reload" }).catch(() => {});
      } catch {}
      if (typeof win.__PI_ENH_RELOAD__ === "function") {
        if (typeof win.__PI_WEB_ENHANCEMENTS_CLEANUP__ === "function") {
          try { (win.__PI_WEB_ENHANCEMENTS_CLEANUP__ as () => void)(); } catch {}
        }
        (win.__PI_ENH_RELOAD__ as (force?: boolean) => void)(true);
      }
    }
  } catch {}
}

export function cleanupEnhancementDomAndGlobals(deps: CleanupDomDeps): void {
  for (const fn of deps.removeHooks || []) {
    try { fn?.(); } catch {}
  }
  if (typeof document !== "undefined") {
    document.documentElement?.classList.remove("pi-enh-tool-collapse-active", "pi-enh-native-message-font-active");
    for (const el of document.querySelectorAll(".pi-enh-menu, .pi-enh-quote-bar, #pi-enh-protocol-frame, .pi-enh-draft-badge, .pi-enh-search-group-divider, .pi-enh-search-archived-badge, .pi-enh-search-restore-btn, .pi-enh-attachments-bar, .pi-enh-attachment-card, .pi-enh-video-preview-backdrop, dialog.pi-enh-image-zoom-dialog, .pi-enh-toast, .pi-enh-annotation-rail, .pi-enh-duration-badge, .pi-enh-minimap-header")) {
      try { el.remove(); } catch {}
    }
  }
}

export function createNativeSettingsPanelsEngine(): NativeSettingsPanelsEngineApi {
  return {
    SECTION_SHORTCUT_METADATA,
    SHORTCUT_ICONS,
    getLocalShortcutsRevision,
    setLocalShortcutsRevision,
    persistQuickShortcutsToServer,
    syncManifestQuickShortcuts,
    getStoredQuickShortcuts,
    setStoredQuickShortcuts,
    syncBottomShortcutsBar,
    triggerShortcutNavigation,
    removeBottomShortcutsBar,
    getDefaultArchivedDateCutoff,
    getArchivedEntryTimestamp,
    getSessionIdsBeforeDate,
    executeBatchDeleteArchived,
    formatArchiveDate,
    formatCwdShort,
    renderArchivedPanelBody,
    bindQuickActionsEditor,
    getSubagentDispatchOriginSessionId,
    syncSubagentDispatchRemoteState,
    commitSubagentDispatchRemoteState,
    enqueueSubagentDispatchCommit,
    renderModuleSettingControl,
    getKernelHealthSummary,
    renderKernelHealthBadgeHtml,
    syncEnhancementPanelControls,
    isBrowserIdleForHotReload,
    checkScriptUpdate,
    checkImmutableBundleAndHotSyncOnBoot,
    cleanupEnhancementDomAndGlobals,
  };
}

export function installNativeSettingsPanelsEngine(): NativeSettingsPanelsEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    __PI_ENH_SETTINGS_PANELS_ENGINE__?: NativeSettingsPanelsEngineApi;
  };
  if (win.__PI_ENH_SETTINGS_PANELS_ENGINE__) {
    return win.__PI_ENH_SETTINGS_PANELS_ENGINE__;
  }
  const api = createNativeSettingsPanelsEngine();
  win.__PI_ENH_SETTINGS_PANELS_ENGINE__ = api;
  window.dispatchEvent(new Event("pi-enh-settings-panels-ready"));
  return api;
}
