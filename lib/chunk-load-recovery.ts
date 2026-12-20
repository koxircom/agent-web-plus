const CHUNK_LOAD_ERROR_PATTERN =
  /Loading chunk [\w-]+ failed|ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;

export const CHUNK_RELOAD_STORAGE_KEY = "pi-web:chunk-reload-at";
export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const visited = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth++) {
    if (visited.has(current)) break;
    visited.add(current);
    const record = current as { name?: unknown; message?: unknown; cause?: unknown };
    if (record.name === "ChunkLoadError") return true;
    if (typeof record.message === "string" && CHUNK_LOAD_ERROR_PATTERN.test(record.message)) {
      return true;
    }
    current = record.cause;
  }
  return false;
}

export function shouldAutoReloadForChunkError(
  storage: Pick<Storage, "getItem" | "setItem"> | null | undefined,
  nowMs = Date.now(),
  cooldownMs = CHUNK_RELOAD_COOLDOWN_MS,
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (raw) {
      const prev = Number(raw);
      if (Number.isFinite(prev) && nowMs - prev < cooldownMs) {
        return false;
      }
    }
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(nowMs));
    return true;
  } catch {
    return false;
  }
}
