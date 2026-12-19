export const TOPBAR_GIT_VISIBLE_STORAGE_KEY = "pi-web:topbar-git:visible";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getBrowserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Whether the top bar displays the Git delivery controls (default OFF). */
export function loadTopbarGitVisible(storage: StorageLike | null = getBrowserStorage()): boolean {
  try {
    return storage?.getItem(TOPBAR_GIT_VISIBLE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveTopbarGitVisible(visible: boolean, storage: StorageLike | null = getBrowserStorage()): void {
  try {
    storage?.setItem(TOPBAR_GIT_VISIBLE_STORAGE_KEY, String(visible));
  } catch {
    // Keep the current page usable when storage is unavailable.
  }
}
