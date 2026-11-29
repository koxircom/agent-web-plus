/**
 * Per-browser choice of the Agents strip's lock: while locked, the strip also
 * shows on the main agent of a session that has subagents or side chats, not
 * only while the main chat shows one of them. A view choice like the sidebar's
 * folds, not a setting. Falls back to unlocked and never throws in privacy mode
 * or when storage quota is exceeded.
 */

export interface FlagStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const AGENT_STRIP_LOCK_STORAGE_KEY = "pi-web:agent-strip-locked";

function getBrowserStorage(): FlagStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function loadBrowserFlag(key: string, storage: FlagStorage | null = getBrowserStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function saveBrowserFlag(key: string, on: boolean, storage: FlagStorage | null = getBrowserStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(key, String(on));
  } catch {
    // Persistence is best-effort.
  }
}

export function loadAgentStripLocked(storage?: FlagStorage | null): boolean {
  return loadBrowserFlag(AGENT_STRIP_LOCK_STORAGE_KEY, storage);
}

export function saveAgentStripLocked(locked: boolean, storage?: FlagStorage | null): void {
  saveBrowserFlag(AGENT_STRIP_LOCK_STORAGE_KEY, locked, storage);
}
