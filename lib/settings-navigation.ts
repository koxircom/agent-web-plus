export const NATIVE_SETTINGS_SECTION_VALUES = [
  "general",
  "browser-tab",
  "help",
  "notifications",
  "models",
  "skills",
  "agents",
  "plugins",
  "mcp",
  "execution-engine",
  "collaboration",
  "learning",
  "tags",
] as const;

export const EXTENSION_SETTINGS_SECTION_VALUES = [
  "enhancements",
  "archived",
  "usage",
] as const;

export const SETTINGS_SECTION_VALUES = [
  ...NATIVE_SETTINGS_SECTION_VALUES,
  ...EXTENSION_SETTINGS_SECTION_VALUES,
] as const;

export type SettingsSection = (typeof SETTINGS_SECTION_VALUES)[number];
export type SettingsDetailSection = Exclude<(typeof NATIVE_SETTINGS_SECTION_VALUES)[number], "general">;

const STORAGE_KEY = "pi-web:settings-navigation";
// Sections that need a project to show anything. Settings › MCP is not one: it
// lists the global mcp.json without a project and adds a Project group with one.
const PROJECT_SECTIONS = new Set<SettingsSection>(["skills", "agents", "plugins"]);

/** Whether a section is unavailable until a project is open. */
export function settingsSectionRequiresProject(section: SettingsSection): boolean {
  return PROJECT_SECTIONS.has(section);
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface SettingsNavigationState {
  section?: string;
  selections?: Record<string, string>;
}

function getBrowserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isSettingsSection(value: unknown): value is SettingsSection {
  return typeof value === "string"
    && SETTINGS_SECTION_VALUES.includes(value as SettingsSection);
}

function readState(storage: StorageLike): SettingsNavigationState {
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const state = parsed as SettingsNavigationState;
    return {
      section: typeof state.section === "string" ? state.section : undefined,
      selections: state.selections !== null
        && typeof state.selections === "object"
        && !Array.isArray(state.selections)
        ? state.selections
        : undefined,
    };
  } catch {
    return {};
  }
}

function selectionKey(section: SettingsDetailSection, cwd?: string | null): string | null {
  if (section === "models") return section;
  if (cwd) return JSON.stringify([section, cwd]);
  // MCP works without a project; its selection then lives under the bare name,
  // which no project key (always an array) can collide with.
  return section === "mcp" ? section : null;
}

export function getLastSettingsSection(
  cwd: string | null,
  storage: StorageLike | null = getBrowserStorage(),
): SettingsSection {
  if (!storage) return "general";
  try {
    const section = readState(storage).section;
    if (!isSettingsSection(section)) return "general";
    return settingsSectionRequiresProject(section) && !cwd ? "general" : section;
  } catch {
    return "general";
  }
}

export function setLastSettingsSection(
  section: SettingsSection,
  storage: StorageLike | null = getBrowserStorage(),
): void {
  if (!storage) return;
  try {
    const state = readState(storage);
    state.section = section;
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Browser storage is best-effort.
  }
}

export function getLastSettingsSelection(
  section: SettingsDetailSection,
  cwd?: string | null,
  storage: StorageLike | null = getBrowserStorage(),
): string | null {
  if (!storage) return null;
  const key = selectionKey(section, cwd);
  if (!key) return null;
  try {
    const value = readState(storage).selections?.[key];
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function setLastSettingsSelection(
  section: SettingsDetailSection,
  value: string,
  cwd?: string | null,
  storage: StorageLike | null = getBrowserStorage(),
): void {
  if (!storage || !value) return;
  const key = selectionKey(section, cwd);
  if (!key) return;
  try {
    const state = readState(storage);
    state.selections = { ...state.selections, [key]: value };
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Browser storage is best-effort.
  }
}

type OpenSettingsHandler = (section: string) => void;
const primarySettingsHandlers = new Set<OpenSettingsHandler>();
const fallbackSettingsHandlers = new Set<OpenSettingsHandler>();

export function registerOpenSettingsHandler(
  handler: OpenSettingsHandler,
  options?: { fallback?: boolean },
): () => void {
  if (typeof handler !== "function") return () => {};
  const bucket = options?.fallback ? fallbackSettingsHandlers : primarySettingsHandlers;
  bucket.add(handler);
  return () => {
    bucket.delete(handler);
  };
}

export function openSettingsSection(rawSection?: string): boolean {
  const normalized = typeof rawSection === "string" && rawSection.trim()
    ? (rawSection.trim() === "settings" ? "general" : rawSection.trim())
    : "general";
  const primary = [...primarySettingsHandlers].at(-1);
  if (primary) {
    try {
      primary(normalized);
      return true;
    } catch {
      // Fall through to fallback handler.
    }
  }
  const fallback = [...fallbackSettingsHandlers].at(-1);
  if (fallback) {
    try {
      fallback(normalized);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function createSidebarShortcutsFallbackHandler(
  shortcutsHost: ParentNode,
): (section: string) => void {
  return (section: string) => {
    const buttons = shortcutsHost.querySelectorAll<HTMLButtonElement>("button:not(.pi-enh-shortcut-btn)");
    if (section === "models" && buttons[0]) {
      buttons[0].click();
      return;
    }
    if (section === "skills" && buttons[1] && !buttons[1].disabled) {
      buttons[1].click();
      return;
    }
    const settingsBtn = buttons[buttons.length - 1];
    if (settingsBtn) settingsBtn.click();
  };
}
