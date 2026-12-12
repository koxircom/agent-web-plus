/* eslint-disable @typescript-eslint/no-explicit-any */
import catalog from "./native-plugin-registry-catalog.json" with { type: "json" };
import {
  ENHANCEMENT_METADATA,
  isEnhancementPluginFastActive,
  type StorageGetter,
} from "./enhancement-settings.generated.ts";

export type { StorageGetter };

export interface PluginSettingDefinition {
  type: "number" | "range" | "select" | "boolean";
  defaultValue: any;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<string | number>;
  legacyKey?: string;
}

export interface EnhancementPluginEntry {
  id: string;
  name: string;
  desc: string;
  category: string;
  defaultEnabled: boolean;
  alwaysOn?: boolean;
  alwaysOff?: boolean;
  version?: string;
  settings?: any[];
  [key: string]: any;
}

export interface EnhancementModuleEntry {
  id: string;
  name: string;
  desc: string;
  category: string;
  version?: string;
  defaultEnabled: boolean;
  alwaysOn?: boolean;
  alwaysOff?: boolean;
  builtin?: boolean;
  features: string[];
  settings?: any[];
  [key: string]: any;
}

export interface EnhancementConfig {
  schemaVersion: number;
  modules: Record<string, { enabled: boolean; [key: string]: any }>;
  features: Record<string, { enabled: boolean; [key: string]: any }>;
  settings: Record<string, Record<string, any>>;
  [key: string]: any;
}

export const ENHANCEMENT_SETTINGS_SCHEMA_VERSION = 1;
export const ENHANCEMENT_SETTINGS_STORAGE_KEY = "pi-enh-settings-v1";
export const ENHANCEMENT_SETTINGS_CHANGE_EVENT = "pi-enh-settings-change";
export const ENHANCEMENT_SETTINGS_CHANGED_EVENT = "pi-enh-settings-changed";

export const ENHANCEMENT_PLUGINS: EnhancementPluginEntry[] = (catalog.plugins as any[]).map((p) => ({ ...p }));
export const ENHANCEMENT_PLUGIN_SETTINGS: Record<string, Record<string, PluginSettingDefinition>> =
  catalog.pluginSettings as Record<string, Record<string, PluginSettingDefinition>>;
export const ENHANCEMENT_MODULE_SETTINGS: Record<string, any[]> = catalog.moduleSettings as Record<string, any[]>;
export const ENHANCEMENT_MODULES: EnhancementModuleEntry[] = (catalog.modules as any[]).map((m) => ({
  ...m,
  settings: ENHANCEMENT_MODULE_SETTINGS[m.id] || m.settings || [],
}));

export interface PluginRegistryControllerDeps {
  storageGet?: (key: string) => string | null;
  storageSet?: (key: string, value: string) => void;
  onPluginStateChanged?: (id: string, enabled: boolean) => void;
  syncPanelControls?: () => void;
  enforceCacheLru?: () => void;
  onSettingsChange?: (config: EnhancementConfig) => void;
  modules?: EnhancementModuleEntry[];
  plugins?: EnhancementPluginEntry[];
  pluginSettings?: Record<string, Record<string, PluginSettingDefinition>>;
}

export function createPluginRegistryController(deps: PluginRegistryControllerDeps = {}) {
  const modules = deps.modules ?? ENHANCEMENT_MODULES;
  const plugins = deps.plugins ?? ENHANCEMENT_PLUGINS;
  const pluginSettings = deps.pluginSettings ?? ENHANCEMENT_PLUGIN_SETTINGS;
  const modulesById = new Map<string, EnhancementModuleEntry>();
  const pluginsById = new Map<string, EnhancementPluginEntry>();
  const moduleByPluginId = new Map<string, EnhancementModuleEntry>();
  for (const mod of modules) {
    modulesById.set(mod.id, mod);
    if (Array.isArray(mod.features)) {
      for (const fid of mod.features) {
        if (!moduleByPluginId.has(fid)) moduleByPluginId.set(fid, mod);
      }
    }
  }
  for (const plugin of plugins) {
    pluginsById.set(plugin.id, plugin);
  }

  const usesBrowserLocalStorage = typeof deps.storageGet !== "function";
  let cachedHasRaw = false;
  let cachedRawStr: string | null = null;
  let cachedReadOnlyConfig: EnhancementConfig | null = null;
  let cachedCheckedAt = 0;
  const cachedPluginEnabled = new Map<string, boolean>();
  const CACHE_FAST_WINDOW_MS = 250;

  const invalidateConfigCache = (): void => {
    cachedReadOnlyConfig = null;
    cachedCheckedAt = 0;
    cachedPluginEnabled.clear();
  };

  if (usesBrowserLocalStorage && typeof window !== "undefined" && typeof window.addEventListener === "function") {
    try {
      window.addEventListener("storage", (ev: StorageEvent) => {
        if (!ev || ev.key === null || ev.key === ENHANCEMENT_SETTINGS_STORAGE_KEY || ev.key.startsWith("pi-enh-")) {
          invalidateConfigCache();
        }
      });
    } catch {}
  }

  const readStorage = (key: string): string | null => {
    if (typeof deps.storageGet === "function") {
      try {
        const val = deps.storageGet(key);
        return val === undefined ? null : val;
      } catch {
        return null;
      }
    }
    try {
      return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
    } catch {
      return null;
    }
  };

  const writeStorage = (key: string, value: string): void => {
    invalidateConfigCache();
    if (typeof deps.storageSet === "function") {
      try {
        deps.storageSet(key, value);
      } catch {}
      return;
    }
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
    } catch {}
  };

  function getEnhancementModule(moduleId: string): EnhancementModuleEntry | null {
    return modulesById.get(moduleId) || null;
  }

  function getModuleForPlugin(featureId: string): EnhancementModuleEntry | null {
    return moduleByPluginId.get(featureId) || null;
  }

  function getPluginSettingDefinition(featureId: string, key: string): PluginSettingDefinition | null {
    return pluginSettings[featureId]?.[key] || null;
  }

  function normalizePluginSetting(definition: PluginSettingDefinition | null, value: any): any {
    if (!definition) return value;
    const defVal = definition.defaultValue;
    if (definition.type === "select") {
      const options = Array.isArray(definition.options) ? definition.options : [];
      if (options.includes(value)) return value;
      const numeric = Number(value);
      if (Number.isFinite(numeric) && options.includes(numeric)) return numeric;
      const matched = options.find((opt) => String(opt) === String(value));
      return matched !== undefined ? matched : defVal;
    }
    if (definition.type === "boolean") {
      if (typeof value === "boolean") return value;
      if (value === "true" || value === "1" || value === 1) return true;
      if (value === "false" || value === "0" || value === 0) return false;
      return Boolean(defVal);
    }
    if (definition.type === "number" || definition.type === "range") {
      const n = Number(value);
      if (!Number.isFinite(n)) return defVal;
      let next = n;
      if (typeof definition.min === "number") next = Math.max(definition.min, next);
      if (typeof definition.max === "number") next = Math.min(definition.max, next);
      const step = typeof definition.step === "number" && definition.step > 0 ? definition.step : 1;
      const base = typeof definition.min === "number" ? definition.min : 0;
      next = base + Math.round((next - base) / step) * step;
      if (typeof definition.min === "number") next = Math.max(definition.min, next);
      if (typeof definition.max === "number") next = Math.min(definition.max, next);
      return next;
    }
    return value !== undefined ? value : defVal;
  }

  function createDefaultEnhancementConfig(includeLegacyPreferences: boolean): EnhancementConfig {
    const config: EnhancementConfig = {
      schemaVersion: ENHANCEMENT_SETTINGS_SCHEMA_VERSION,
      modules: {},
      features: {},
      settings: {},
    };
    for (const mod of modules) {
      config.modules[mod.id] = {
        enabled: mod.alwaysOff ? false : mod.alwaysOn ? true : mod.defaultEnabled !== false,
      };
    }
    for (const plugin of plugins) {
      let enabled = plugin.alwaysOff ? false : plugin.alwaysOn ? true : plugin.defaultEnabled !== false;
      if (includeLegacyPreferences && !plugin.alwaysOn && !plugin.alwaysOff) {
        const legacy = readStorage(`pi-enh-plugin-${plugin.id}`);
        if (legacy === "true") enabled = true;
        else if (legacy === "false") enabled = false;
      }
      config.features[plugin.id] = { enabled };
    }
    for (const [featureId, definitions] of Object.entries(pluginSettings)) {
      const featureSettings: Record<string, any> = {};
      for (const [key, def] of Object.entries(definitions)) {
        let candidate = def.defaultValue;
        if (includeLegacyPreferences && def.legacyKey) {
          const legacyVal = readStorage(def.legacyKey);
          if (legacyVal !== null && legacyVal !== "") candidate = legacyVal;
        }
        featureSettings[key] = normalizePluginSetting(def, candidate);
      }
      config.settings[featureId] = featureSettings;
    }
    return config;
  }

  function normalizeEnhancementConfig(raw: any): EnhancementConfig {
    const base = createDefaultEnhancementConfig(raw == null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return base;
    }
    const out: EnhancementConfig = {
      ...raw,
      schemaVersion: ENHANCEMENT_SETTINGS_SCHEMA_VERSION,
      modules: { ...base.modules },
      features: { ...base.features },
      settings: { ...base.settings },
    };

    if (raw.modules && typeof raw.modules === "object" && !Array.isArray(raw.modules)) {
      for (const [modId, modVal] of Object.entries<any>(raw.modules)) {
        const modDef = getEnhancementModule(modId);
        if (modDef?.alwaysOn) {
          out.modules[modId] = { ...(modVal && typeof modVal === "object" ? modVal : {}), enabled: true };
        } else if (modDef?.alwaysOff) {
          out.modules[modId] = { ...(modVal && typeof modVal === "object" ? modVal : {}), enabled: false };
        } else if (modVal && typeof modVal === "object" && typeof modVal.enabled === "boolean") {
          out.modules[modId] = { ...out.modules[modId], ...modVal, enabled: modVal.enabled };
        } else if (modVal && typeof modVal === "object") {
          out.modules[modId] = { ...out.modules[modId], ...modVal };
        }
      }
    }

    if (raw.features && typeof raw.features === "object" && !Array.isArray(raw.features)) {
      for (const [featId, featVal] of Object.entries<any>(raw.features)) {
        const pluginDef = pluginsById.get(featId);
        if (pluginDef?.alwaysOn) {
          out.features[featId] = { ...(featVal && typeof featVal === "object" ? featVal : {}), enabled: true };
        } else if (pluginDef?.alwaysOff) {
          out.features[featId] = { ...(featVal && typeof featVal === "object" ? featVal : {}), enabled: false };
        } else if (featVal && typeof featVal === "object" && typeof featVal.enabled === "boolean") {
          out.features[featId] = { ...out.features[featId], ...featVal, enabled: featVal.enabled };
        } else if (featVal && typeof featVal === "object") {
          out.features[featId] = { ...out.features[featId], ...featVal };
        }
      }
    }

    if (raw.settings && typeof raw.settings === "object" && !Array.isArray(raw.settings)) {
      for (const [featureId, rawFeatureSettings] of Object.entries<any>(raw.settings)) {
        if (!rawFeatureSettings || typeof rawFeatureSettings !== "object" || Array.isArray(rawFeatureSettings)) {
          continue;
        }
        const defs = pluginSettings[featureId];
        const nextFeatureSettings: Record<string, any> = { ...(out.settings[featureId] || {}) };
        for (const [k, v] of Object.entries(rawFeatureSettings)) {
          const def = defs?.[k] || null;
          nextFeatureSettings[k] = def ? normalizePluginSetting(def, v) : v;
        }
        out.settings[featureId] = nextFeatureSettings;
      }
    }

    return out;
  }

  function cloneEnhancementConfig(cfg: EnhancementConfig): EnhancementConfig {
    const nextModules: Record<string, { enabled: boolean; [key: string]: any }> = {};
    for (const [k, v] of Object.entries(cfg.modules || {})) {
      nextModules[k] = v && typeof v === "object" ? { ...v } : { enabled: Boolean(v) };
    }
    const nextFeatures: Record<string, { enabled: boolean; [key: string]: any }> = {};
    for (const [k, v] of Object.entries(cfg.features || {})) {
      nextFeatures[k] = v && typeof v === "object" ? { ...v } : { enabled: Boolean(v) };
    }
    const nextSettings: Record<string, Record<string, any>> = {};
    for (const [k, v] of Object.entries(cfg.settings || {})) {
      nextSettings[k] = v && typeof v === "object" ? { ...v } : {};
    }
    return {
      ...cfg,
      modules: nextModules,
      features: nextFeatures,
      settings: nextSettings,
    };
  }

  function getEnhancementConfigReadOnly(): EnhancementConfig {
    const now = Date.now();
    if (usesBrowserLocalStorage && cachedReadOnlyConfig !== null && now - cachedCheckedAt < CACHE_FAST_WINDOW_MS) {
      return cachedReadOnlyConfig;
    }
    const rawStr = readStorage(ENHANCEMENT_SETTINGS_STORAGE_KEY);
    if (rawStr !== null) {
      if (cachedReadOnlyConfig !== null && cachedHasRaw && cachedRawStr === rawStr) {
        cachedCheckedAt = now;
        return cachedReadOnlyConfig;
      }
      let next: EnhancementConfig | null = null;
      if (rawStr) {
        try {
          const parsed = JSON.parse(rawStr);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            next = normalizeEnhancementConfig(parsed);
          }
        } catch {}
      }
      const computed = next ?? createDefaultEnhancementConfig(true);
      cachedHasRaw = true;
      cachedRawStr = rawStr;
      cachedReadOnlyConfig = computed;
      cachedCheckedAt = now;
      cachedPluginEnabled.clear();
      return computed;
    }
    if (cachedReadOnlyConfig !== null && !cachedHasRaw) {
      cachedCheckedAt = now;
      return cachedReadOnlyConfig;
    }
    const defaults = createDefaultEnhancementConfig(true);
    cachedHasRaw = false;
    cachedRawStr = null;
    cachedReadOnlyConfig = defaults;
    cachedCheckedAt = now;
    cachedPluginEnabled.clear();
    return defaults;
  }

  function getEnhancementConfig(): EnhancementConfig {
    return cloneEnhancementConfig(getEnhancementConfigReadOnly());
  }

  function writeEnhancementConfig(config: EnhancementConfig): EnhancementConfig {
    const normalized = normalizeEnhancementConfig(config);
    const serialized = JSON.stringify(normalized);
    writeStorage(ENHANCEMENT_SETTINGS_STORAGE_KEY, serialized);
    cachedHasRaw = true;
    cachedRawStr = serialized;
    cachedReadOnlyConfig = normalized;
    cachedCheckedAt = Date.now();
    cachedPluginEnabled.clear();
    try {
      deps.onSettingsChange?.(normalized);
    } catch {}
    return normalized;
  }

  function getPluginSetting(featureId: string, key: string): any {
    const cfg = getEnhancementConfigReadOnly();
    const def = getPluginSettingDefinition(featureId, key);
    if (cfg.settings[featureId] && Object.prototype.hasOwnProperty.call(cfg.settings[featureId], key)) {
      return def ? normalizePluginSetting(def, cfg.settings[featureId][key]) : cfg.settings[featureId][key];
    }
    return def ? def.defaultValue : undefined;
  }

  function setPluginSetting(featureId: string, key: string, value: any): any {
    const cfg = getEnhancementConfig();
    const def = getPluginSettingDefinition(featureId, key);
    const normalizedVal = def ? normalizePluginSetting(def, value) : value;
    if (!cfg.settings[featureId] || typeof cfg.settings[featureId] !== "object") {
      cfg.settings[featureId] = {};
    }
    cfg.settings[featureId][key] = normalizedVal;
    writeEnhancementConfig(cfg);
    if (def?.legacyKey) {
      writeStorage(def.legacyKey, String(normalizedVal));
    }
    if (featureId === "session-memory-cache") {
      try {
        deps.enforceCacheLru?.();
      } catch {}
    }
    try {
      deps.syncPanelControls?.();
    } catch {}
    return normalizedVal;
  }

  function isModuleEnabledFromConfig(mod: EnhancementModuleEntry, cfg: EnhancementConfig): boolean {
    if (mod.alwaysOn) return true;
    if (mod.alwaysOff) return false;
    const entry = cfg.modules?.[mod.id];
    return entry && typeof entry.enabled === "boolean" ? entry.enabled : mod.defaultEnabled !== false;
  }

  function isPluginSelectedFromConfig(plugin: EnhancementPluginEntry, cfg: EnhancementConfig): boolean {
    if (plugin.alwaysOn) return true;
    if (plugin.alwaysOff) return false;
    const entry = cfg.features?.[plugin.id];
    return entry && typeof entry.enabled === "boolean" ? entry.enabled : plugin.defaultEnabled !== false;
  }

  function isModuleEnabled(moduleId: string): boolean {
    const mod = modulesById.get(moduleId);
    if (!mod) return true;
    if (mod.alwaysOn) return true;
    if (mod.alwaysOff) return false;
    return isModuleEnabledFromConfig(mod, getEnhancementConfigReadOnly());
  }

  function isPluginSelected(id: string): boolean {
    const plugin = pluginsById.get(id);
    if (!plugin) return true;
    if (plugin.alwaysOn) return true;
    if (plugin.alwaysOff) return false;
    return isPluginSelectedFromConfig(plugin, getEnhancementConfigReadOnly());
  }

  function isPluginEnabled(id: string): boolean {
    const plugin = pluginsById.get(id);
    if (!plugin) return true;
    if (plugin.builtin || plugin.alwaysOn) return true;
    if (plugin.alwaysOff) return false;
    const cfg = getEnhancementConfigReadOnly();
    const cached = cachedPluginEnabled.get(id);
    if (cached !== undefined) return cached;
    const mod = moduleByPluginId.get(id);
    const enabled = mod && !isModuleEnabledFromConfig(mod, cfg) ? false : isPluginSelectedFromConfig(plugin, cfg);
    cachedPluginEnabled.set(id, enabled);
    return enabled;
  }

  function setModuleEnabled(moduleId: string, enabled: boolean): void {
    const mod = getEnhancementModule(moduleId);
    if (!mod) return;
    if (mod.alwaysOn && !enabled) return;
    if (mod.alwaysOff && enabled) return;
    const cfg = getEnhancementConfig();
    cfg.modules[moduleId] = { ...(cfg.modules[moduleId] || {}), enabled: Boolean(enabled) };
    writeEnhancementConfig(cfg);
    for (const fid of mod.features || []) {
      try {
        deps.onPluginStateChanged?.(fid, isPluginEnabled(fid));
      } catch {}
    }
    try {
      deps.syncPanelControls?.();
    } catch {}
  }

  function getModuleState(moduleId: string) {
    const mod = getEnhancementModule(moduleId);
    if (!mod) return null;
    const features = Array.isArray(mod.features) ? mod.features : [];
    const total = features.length;
    const enabled = isModuleEnabled(moduleId);
    let selected = 0;
    let enabledCount = 0;
    for (const fid of features) {
      if (isPluginSelected(fid)) selected += 1;
      if (isPluginEnabled(fid)) enabledCount += 1;
    }
    const active = enabled ? selected : 0;
    const state = active === 0 ? "off" : active === total ? "on" : "partial";
    return { state, active, selected, total, enabled, selectedCount: selected, enabledCount };
  }

  function toggleModuleFromPanel(moduleId: string): void {
    const mod = getEnhancementModule(moduleId);
    if (!mod || mod.alwaysOn || mod.alwaysOff) return;
    const st = getModuleState(moduleId);
    if (!st) return;
    if (st.active > 0) {
      setModuleEnabled(moduleId, false);
      return;
    }
    // All children explicitly off: enable only safe defaults, never opt-in previews/permissions.
    if (st.selected === 0 && mod.features.length > 0) {
      const cfg = getEnhancementConfig();
      for (const fid of mod.features) {
        const pluginDef = pluginsById.get(fid);
        if (pluginDef?.defaultEnabled && !pluginDef?.alwaysOff) {
          cfg.features[fid] = { ...(cfg.features[fid] || {}), enabled: true };
          writeStorage(`pi-enh-plugin-${fid}`, "true");
        }
      }
      writeEnhancementConfig(cfg);
    }
    setModuleEnabled(moduleId, true);
  }

  function setPluginEnabled(id: string, enabled: boolean): void {
    const plugin = pluginsById.get(id);
    if (!plugin) return;
    if (plugin.alwaysOn && !enabled) return;
    if (plugin.alwaysOff && enabled) return;
    const cfg = getEnhancementConfig();
    cfg.features[id] = { ...(cfg.features[id] || {}), enabled: Boolean(enabled) };
    writeEnhancementConfig(cfg);
    writeStorage(`pi-enh-plugin-${id}`, enabled ? "true" : "false");
    try {
      deps.onPluginStateChanged?.(id, isPluginEnabled(id));
    } catch {}
    try {
      deps.syncPanelControls?.();
    } catch {}
  }

  function resetEnhancementSettings(): void {
    const defaults = createDefaultEnhancementConfig(false);
    for (const plugin of plugins) {
      writeStorage(`pi-enh-plugin-${plugin.id}`, String(plugin.defaultEnabled !== false));
    }
    for (const [featureId, definitions] of Object.entries(pluginSettings)) {
      for (const def of Object.values(definitions)) {
        if (def.legacyKey) {
          writeStorage(def.legacyKey, String(def.defaultValue));
        }
      }
    }
    writeEnhancementConfig(defaults);
    for (const plugin of plugins) {
      try {
        deps.onPluginStateChanged?.(plugin.id, isPluginEnabled(plugin.id));
      } catch {}
    }
    try {
      deps.syncPanelControls?.();
    } catch {}
  }

  return {
    getEnhancementModule,
    getModuleForPlugin,
    getPluginSettingDefinition,
    normalizePluginSetting,
    createDefaultEnhancementConfig,
    normalizeEnhancementConfig,
    getEnhancementConfig,
    writeEnhancementConfig,
    getPluginSetting,
    setPluginSetting,
    isModuleEnabled,
    setModuleEnabled,
    isPluginSelected,
    getModuleState,
    toggleModuleFromPanel,
    resetEnhancementSettings,
    isPluginEnabled,
    setPluginEnabled,
  };
}

export function removeSessionItemCompact(docArg?: any): void {
  const doc = docArg ?? (typeof document !== "undefined" ? document : null);
  doc?.documentElement?.classList?.remove?.("pi-enh-session-compact-active");
}

export function syncSessionItemCompact(deps: {
  doc?: any;
  isPluginEnabled: (id: string) => boolean;
  isSearchOpen?: () => boolean;
}): void {
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) return;
  if (!deps.isPluginEnabled("session-item-compact")) {
    removeSessionItemCompact(doc);
    return;
  }
  if (typeof deps.isSearchOpen === "function" && deps.isSearchOpen()) {
    removeSessionItemCompact(doc);
    return;
  }
  doc.documentElement?.classList?.add?.("pi-enh-session-compact-active");
}

export function getSearchTagFilterState(deps: { activeTagId: string | null; readTags: () => any[] }) {
  const tags = deps.readTags();
  return {
    activeTagId: deps.activeTagId,
    activeTag: deps.activeTagId ? tags.find((t) => t.id === deps.activeTagId) || null : null,
    tags,
  };
}

export function setSearchTagFilter(
  tagId: string | null,
  deps: {
    getActiveTagId: () => string | null;
    setActiveTagId: (v: string | null) => void;
    win?: any;
    syncFilterBar?: () => void;
    filterSearchResults?: () => void;
  },
): string | null {
  const current = deps.getActiveTagId();
  const next = !tagId || tagId === current ? null : String(tagId);
  deps.setActiveTagId(next);
  try {
    deps.syncFilterBar?.();
  } catch {}
  try {
    deps.filterSearchResults?.();
  } catch {}
  try {
    const w = deps.win ?? (typeof window !== "undefined" ? window : null);
    w?.dispatchEvent?.(new Event("pi:session-tag-filter-change"));
  } catch {}
  return next;
}

type PluginRegistryController = ReturnType<typeof createPluginRegistryController>;

const preferenceListeners = new Set<() => void>();
const snapshotSyncHooks = new Set<() => void>();

let browserController: PluginRegistryController | null = null;
let browserControllerWindow: Window | null = null;
let browserControllerStorage: Storage | null = null;
let detachWindowListeners: (() => void) | undefined;
let isNotifyingListeners = false;

function notifyPreferenceListeners(): void {
  if (isNotifyingListeners) return;
  isNotifyingListeners = true;
  try {
    for (const listener of [...preferenceListeners]) {
      try {
        listener();
      } catch (err) {
        console.error("[enhancement-preferences-store] listener error:", err);
      }
    }
  } finally {
    isNotifyingListeners = false;
  }
}

export function invalidateEnhancementPreferencesCache(): void {
  browserController = null;
  browserControllerWindow = null;
  browserControllerStorage = null;
}

export function registerPreferenceSnapshotSync(syncFn: () => void): () => void {
  snapshotSyncHooks.add(syncFn);
  return () => {
    snapshotSyncHooks.delete(syncFn);
  };
}

function triggerSnapshotSync(): void {
  for (const hook of [...snapshotSyncHooks]) {
    try {
      hook();
    } catch {
      // Best-effort durable preference backup.
    }
  }
}

export function dispatchEnhancementPluginStateEvents(
  id: string,
  enabled: boolean,
  targetWindow: Window | undefined = typeof window !== "undefined" ? window : undefined,
): void {
  if (!targetWindow) return;
  const dispatch = (ev: Event) => {
    try {
      targetWindow.dispatchEvent(ev);
    } catch {
      // Ignore event dispatch failure in restricted environments.
    }
  };
  if (id === "model-generation-speed") dispatch(new Event("pi:native-model-speed-change"));
  if (id === "task-tool-auto-collapse") dispatch(new Event("pi-enh-process-collapse-change"));
  if (id === "compaction-auto-collapse") dispatch(new Event("pi:compaction-preferences-change"));
  if (id === "session-item-compact") {
    if (enabled) syncSessionItemCompact({ doc: typeof document !== "undefined" ? document : null, isPluginEnabled: isEnhancementPluginEnabled });
    else removeSessionItemCompact(typeof document !== "undefined" ? document : null);
  }
  if (id === "excel-sheet-preview") {
    dispatch(new CustomEvent("pi:excel-sheet-preview-preferences-change", { detail: { enabled: Boolean(enabled) } }));
  }
  if ([
    "composer-modes",
    "model-thinking-memory",
    "composer-clean-placeholder",
    "turn-number-indicator",
    "turn-duration",
    "model-generation-speed",
    "turn-usage-total",
    "tool-card-layout-stability",
  ].includes(id)) {
    dispatch(new Event("pi-native-composer-preferences-change"));
  }
  if (id === "model-thinking-memory" || id === "thinking-persistence") {
    dispatch(new CustomEvent("pi:thinking-persistence-change", { detail: { enabled: Boolean(enabled) } }));
  }
  if (id === "composer-file-paste") {
    dispatch(new CustomEvent("pi:composer-file-paste-preferences-change", { detail: { enabled: Boolean(enabled) } }));
  }
  if (id === "session-search-shortcut" || id === "session-search-project-folding") {
    dispatch(new Event("pi:session-search-preferences-change"));
  }
}

function getBrowserController(): PluginRegistryController | null {
  if (typeof window === "undefined") {
    invalidateEnhancementPreferencesCache();
    return null;
  }
  let currentStorage: Storage | null = null;
  try {
    currentStorage = window.localStorage ?? null;
  } catch {
    currentStorage = null;
  }
  if (
    browserController &&
    browserControllerWindow === window &&
    browserControllerStorage === currentStorage
  ) {
    return browserController;
  }
  browserController = null;
  browserControllerWindow = window;
  browserControllerStorage = currentStorage;

  browserController = createPluginRegistryController({
    storageGet: (key) => {
      try {
        return typeof window !== "undefined" && window.localStorage ? window.localStorage.getItem(key) : null;
      } catch {
        return null;
      }
    },
    storageSet: (key, value) => {
      try {
        if (typeof window !== "undefined") window.localStorage?.setItem(key, value);
      } catch {
        // Storage quota or restricted mode; keep in-memory state consistent.
      }
    },
    onPluginStateChanged: (id, enabled) => {
      dispatchEnhancementPluginStateEvents(id, enabled, typeof window !== "undefined" ? window : undefined);
    },
    onSettingsChange: (cfg) => {
      const currentWin = typeof window !== "undefined" ? window : undefined;
      for (const eventName of [ENHANCEMENT_SETTINGS_CHANGE_EVENT, ENHANCEMENT_SETTINGS_CHANGED_EVENT]) {
        try {
          currentWin?.dispatchEvent?.(new CustomEvent(eventName, { detail: cfg }));
        } catch {
          // Ignore dispatch errors.
        }
      }
      triggerSnapshotSync();
      notifyPreferenceListeners();
    },
    modules: ENHANCEMENT_MODULES,
    plugins: ENHANCEMENT_PLUGINS,
    pluginSettings: ENHANCEMENT_PLUGIN_SETTINGS,
  });

  return browserController;
}

function ensureWindowSubscriptions(): void {
  if (detachWindowListeners || typeof window === "undefined") return;
  const onStorage = (event: StorageEvent) => {
    if (
      event.key !== null &&
      event.key !== ENHANCEMENT_SETTINGS_STORAGE_KEY &&
      !event.key.startsWith("pi-enh-")
    ) {
      return;
    }
    invalidateEnhancementPreferencesCache();
    notifyPreferenceListeners();
  };
  const onExternalSettingsChange = () => {
    if (isNotifyingListeners) return;
    invalidateEnhancementPreferencesCache();
    notifyPreferenceListeners();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(ENHANCEMENT_SETTINGS_CHANGED_EVENT, onExternalSettingsChange);
  window.addEventListener(ENHANCEMENT_SETTINGS_CHANGE_EVENT, onExternalSettingsChange);
  window.addEventListener("pi-enh-durable-state-mutated", onExternalSettingsChange);
  detachWindowListeners = () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(ENHANCEMENT_SETTINGS_CHANGED_EVENT, onExternalSettingsChange);
    window.removeEventListener(ENHANCEMENT_SETTINGS_CHANGE_EVENT, onExternalSettingsChange);
    window.removeEventListener("pi-enh-durable-state-mutated", onExternalSettingsChange);
  };
}

export function subscribeEnhancementPreferences(listener: () => void): () => void {
  preferenceListeners.add(listener);
  if (preferenceListeners.size === 1) {
    ensureWindowSubscriptions();
  }
  return () => {
    preferenceListeners.delete(listener);
    if (preferenceListeners.size === 0) {
      detachWindowListeners?.();
      detachWindowListeners = undefined;
    }
  };
}

export function isEnhancementPluginEnabled(
  pluginId: string,
  storageGetter?: StorageGetter,
): boolean {
  if (storageGetter) {
    return isEnhancementPluginFastActive(pluginId, storageGetter);
  }
  if (typeof window === "undefined") {
    return isEnhancementPluginFastActive(pluginId, () => null);
  }
  if (Object.prototype.hasOwnProperty.call(ENHANCEMENT_METADATA, pluginId)) {
    const info = ENHANCEMENT_METADATA[pluginId];
    if (info.alwaysOn) return true;
    if (info.alwaysOff) return false;
  }
  const ctrl = getBrowserController();
  return ctrl ? ctrl.isPluginEnabled(pluginId) : isEnhancementPluginFastActive(pluginId);
}

export function isEnhancementModuleEnabled(moduleId: string): boolean {
  const ctrl = getBrowserController();
  return ctrl ? ctrl.isModuleEnabled(moduleId) : true;
}

export function isEnhancementPluginSelected(pluginId: string): boolean {
  const ctrl = getBrowserController();
  return ctrl ? ctrl.isPluginSelected(pluginId) : isEnhancementPluginEnabled(pluginId);
}

export function getEnhancementModule(moduleId: string): EnhancementModuleEntry | null {
  const ctrl = getBrowserController();
  if (ctrl) return ctrl.getEnhancementModule(moduleId);
  return ENHANCEMENT_MODULES.find((mod) => mod.id === moduleId) ?? null;
}

export function getEnhancementModuleState(moduleId: string) {
  return getBrowserController()?.getModuleState(moduleId) ?? null;
}

export function setEnhancementPluginEnabled(pluginId: string, enabled: boolean): void {
  getBrowserController()?.setPluginEnabled(pluginId, enabled);
  notifyPreferenceListeners();
}

export function setEnhancementModuleEnabled(moduleId: string, enabled: boolean): void {
  getBrowserController()?.setModuleEnabled(moduleId, enabled);
  notifyPreferenceListeners();
}

export function toggleEnhancementModule(moduleId: string): void {
  getBrowserController()?.toggleModuleFromPanel(moduleId);
  notifyPreferenceListeners();
}

export function getEnhancementPluginSettingDefinition(
  featureId: string,
  key: string,
): PluginSettingDefinition | null {
  return getBrowserController()?.getPluginSettingDefinition(featureId, key)
    ?? ENHANCEMENT_PLUGIN_SETTINGS[featureId]?.[key]
    ?? null;
}

export function getEnhancementPluginSetting(featureId: string, key: string): unknown {
  const ctrl = getBrowserController();
  if (ctrl) return ctrl.getPluginSetting(featureId, key);
  return ENHANCEMENT_PLUGIN_SETTINGS[featureId]?.[key]?.defaultValue;
}

export function setEnhancementPluginSetting(featureId: string, key: string, value: unknown): unknown {
  const ctrl = getBrowserController();
  const next = ctrl ? ctrl.setPluginSetting(featureId, key, value) : value;
  notifyPreferenceListeners();
  return next;
}

export function getEnhancementConfig(): EnhancementConfig | null {
  return getBrowserController()?.getEnhancementConfig() ?? null;
}

export function resetEnhancementPreferences(): void {
  getBrowserController()?.resetEnhancementSettings();
  notifyPreferenceListeners();
}
