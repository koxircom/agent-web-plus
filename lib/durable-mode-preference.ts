export const DURABLE_MODE_STORAGE_PREFIX = "pi:durable-mode:";

export function getDurableModeStorageKey(sessionId?: string | null): string {
  const normalized = typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : "__new__";
  return `${DURABLE_MODE_STORAGE_PREFIX}${normalized}`;
}

export function readDurableModePreference(
  sessionId?: string | null,
  storage: Pick<Storage, "getItem"> | null | undefined = typeof window !== "undefined" ? window.localStorage : null,
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(getDurableModeStorageKey(sessionId)) === "1";
  } catch {
    return false;
  }
}

export function writeDurableModePreference(
  sessionId: string | null | undefined,
  enabled: boolean,
  storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined = typeof window !== "undefined" ? window.localStorage : null,
): void {
  if (!storage) return;
  const key = getDurableModeStorageKey(sessionId);
  try {
    if (enabled) {
      storage.setItem(key, "1");
    } else {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function wrapPromptForDurableMode(message: string, durableModeEnabled: boolean): string {
  if (!durableModeEnabled) return message;
  const trimmed = message.trim();
  if (!trimmed) return message;
  if (trimmed.startsWith("/")) return message;
  return `/durable ${trimmed}`;
}
