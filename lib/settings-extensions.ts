import { SETTINGS_SECTION_VALUES, type SettingsSection } from "./settings-navigation";
import {
  createFastPluginReader,
  ENHANCEMENT_METADATA,
  type StorageGetter,
} from "./enhancement-settings.generated";

export type SettingsExtensionId =
  | "enhancements"
  | "archived"
  | "usage";

export interface SettingsExtensionDefinition {
  id: SettingsExtensionId;
  label: string;
  pluginId?: string;
  legacyTabAttr: string;
  requiresProject: boolean;
}

export const LEGACY_SETTINGS_EXTENSIONS: readonly SettingsExtensionDefinition[] = [
  {
    id: "enhancements",
    label: "增强插件",
    legacyTabAttr: "plugins",
    requiresProject: false,
  },
  {
    id: "archived",
    label: "已归档",
    pluginId: "session-pin-archive",
    legacyTabAttr: "archived",
    requiresProject: false,
  },
  {
    id: "usage",
    label: "用量统计",
    pluginId: "usage-cost-dashboard",
    legacyTabAttr: "usage",
    requiresProject: false,
  },
] as const;

const readBrowserPluginPreference = createFastPluginReader((key) => {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
}, ENHANCEMENT_METADATA);

export function isSettingsPluginEnabled(pluginId: string, storageGetter?: StorageGetter): boolean {
  return storageGetter
    ? createFastPluginReader(storageGetter, ENHANCEMENT_METADATA)(pluginId)
    : readBrowserPluginPreference(pluginId);
}

export function isExtensionEnabled(
  def: SettingsExtensionDefinition,
  storageGetter?: StorageGetter,
): boolean {
  return !def.pluginId || isSettingsPluginEnabled(def.pluginId, storageGetter);
}

export interface SettingsShortcut {
  id: SettingsSection;
  label: string;
}

type PreferenceListener = () => void;

class SettingsExtensionRegistry {
  private tabActions = new Map<string, () => void>();
  private preferenceListeners: Set<PreferenceListener> = new Set();
  private sidebarShortcuts: readonly SettingsShortcut[] | null = null;
  private shortcutListeners = new Set<() => void>();
  private dispatchingPreferenceEvent = false;

  public getSidebarShortcuts = (): readonly SettingsShortcut[] | null => this.sidebarShortcuts;

  public subscribeSidebarShortcuts = (listener: () => void): (() => void) => {
    this.shortcutListeners.add(listener);
    return () => { this.shortcutListeners.delete(listener); };
  };

  public setSidebarShortcuts(shortcuts: readonly { id: string; label: string }[] | null): void {
    const seen = new Set<string>();
    const normalized: SettingsShortcut[] = [];
    for (const item of shortcuts ?? []) {
      const id = item?.id === "settings" ? "general" : item?.id;
      if (!SETTINGS_SECTION_VALUES.includes(id as SettingsSection) || seen.has(id)) continue;
      seen.add(id);
      normalized.push({ id: id as SettingsSection, label: typeof item.label === "string" ? item.label : id });
    }
    const next = shortcuts === null ? null : normalized;
    if (JSON.stringify(next) === JSON.stringify(this.sidebarShortcuts)) return;
    this.sidebarShortcuts = next;
    for (const listener of this.shortcutListeners) listener();
  }

  public registerTabAction(id: string, action: () => void): () => void {
    this.tabActions.set(id, action);
    return () => {
      if (this.tabActions.get(id) === action) this.tabActions.delete(id);
    };
  }

  public invokeTabAction(id: string): boolean {
    const action = this.tabActions.get(id);
    if (!action || !isSettingsPluginEnabled("settings-tab-shortcuts")) return false;
    action();
    return true;
  }

  public notifyPreferencesChanged(detail?: unknown): void {
    for (const listener of this.preferenceListeners) {
      try {
        listener();
      } catch (err) {
        console.error("Error in settings preference listener:", err);
      }
    }
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && !this.dispatchingPreferenceEvent) {
      this.dispatchingPreferenceEvent = true;
      try {
        const event = typeof CustomEvent === "function" && detail !== undefined
          ? new CustomEvent("pi-enh-settings-changed", { detail })
          : new Event("pi-enh-settings-changed");
        window.dispatchEvent(event);
      } catch {
        try {
          window.dispatchEvent(new Event("pi-enh-settings-changed"));
        } catch {}
      } finally {
        this.dispatchingPreferenceEvent = false;
      }
    }
  }

  public subscribePreferences(listener: PreferenceListener): () => void {
    this.preferenceListeners.add(listener);
    return () => {
      this.preferenceListeners.delete(listener);
    };
  }
}

export const settingsExtensionRegistry = new SettingsExtensionRegistry();
