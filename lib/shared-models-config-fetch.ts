const SHARED_MODELS_CONFIG_TTL_MS = 2000;

interface CachedEntry {
  status: number;
  bodyText: string;
  json: unknown;
  ts: number;
}

interface SharedFetchState {
  inFlight: Map<string, Promise<CachedEntry | null>>;
  entries: Map<string, CachedEntry>;
  testOverrideEnabled: boolean | null;
}

declare global {
  var __piSharedModelsConfigFetchState: SharedFetchState | undefined;
}

function getSharedFetchState(): SharedFetchState {
  if (!globalThis.__piSharedModelsConfigFetchState) {
    globalThis.__piSharedModelsConfigFetchState = {
      inFlight: new Map(),
      entries: new Map(),
      testOverrideEnabled: null,
    };
  }
  return globalThis.__piSharedModelsConfigFetchState;
}

function isSharedCacheAllowed(): boolean {
  const override = getSharedFetchState().testOverrideEnabled;
  if (override !== null) return override;
  return (
    typeof window !== "undefined"
    && typeof HTMLElement === "function"
    && typeof document !== "undefined"
  );
}

export function setSharedModelsConfigCacheEnabledForTests(enabled: boolean | null): void {
  const state = getSharedFetchState();
  state.testOverrideEnabled = enabled;
  state.inFlight.clear();
  state.entries.clear();
}

export function invalidateSharedModelsConfigCache(url?: string): void {
  const state = getSharedFetchState();
  if (!url) {
    state.inFlight.clear();
    state.entries.clear();
    return;
  }
  state.inFlight.delete(url);
  state.entries.delete(url);
}

function responseFromEntry(entry: CachedEntry): Response {
  return new Response(entry.bodyText, {
    status: entry.status,
    headers: { "Content-Type": "application/json" },
  });
}

function cloneJsonValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

export async function fetchSharedModelsConfig(
  url: string,
  options: RequestInit = {},
  fetchImpl?: typeof fetch,
  ttlMs = SHARED_MODELS_CONFIG_TTL_MS,
): Promise<{ resp: Response; json: unknown }> {
  const activeFetch =
    fetchImpl
    ?? (typeof window !== "undefined" && typeof window.fetch === "function"
      ? window.fetch.bind(window)
      : (typeof fetch === "function" ? fetch : null));
  if (!activeFetch) {
    throw new Error("Fetch unavailable");
  }

  const method = (options.method || "GET").toUpperCase();
  const isCacheableUrl = url === "/api/models-config" || url === "/api/user-ui-state";
  if (method !== "GET" || !isCacheableUrl || !isSharedCacheAllowed()) {
    if (method !== "GET" && isCacheableUrl) {
      invalidateSharedModelsConfigCache(url);
    }
    const resp = await activeFetch(url, options);
    let json: unknown = null;
    if (resp && resp.ok && typeof resp.json === "function") {
      try {
        json = await resp.json();
      } catch {
        json = null;
      }
    }
    if (method !== "GET" && isCacheableUrl) {
      invalidateSharedModelsConfigCache(url);
    }
    return { resp, json };
  }

  const state = getSharedFetchState();
  const cached = state.entries.get(url);
  if (ttlMs > 0 && cached && Date.now() - cached.ts < ttlMs) {
    return {
      resp: responseFromEntry(cached),
      json: cloneJsonValue(cached.json),
    };
  }

  const existing = ttlMs > 0 ? state.inFlight.get(url) : undefined;
  if (existing) {
    const entry = await existing;
    if (entry) {
      return {
        resp: responseFromEntry(entry),
        json: cloneJsonValue(entry.json),
      };
    }
  }

  let fallbackResp: Response | null = null;
  const promise = (async (): Promise<CachedEntry | null> => {
    const resp = await activeFetch(url, { ...options, method: "GET", cache: options.cache ?? "no-store" });
    fallbackResp = resp;
    if (!resp?.ok || typeof resp.json !== "function") {
      return null;
    }
    let parsed: unknown = null;
    let bodyText = "";
    try {
      parsed = await resp.json();
      bodyText = JSON.stringify(parsed ?? null);
    } catch {
      return null;
    }
    const entry: CachedEntry = {
      status: resp.status || 200,
      bodyText,
      json: parsed,
      ts: Date.now(),
    };
    state.entries.set(url, entry);
    return entry;
  })().finally(() => {
    if (state.inFlight.get(url) === promise) {
      state.inFlight.delete(url);
    }
  });

  state.inFlight.set(url, promise);
  const entry = await promise;
  if (entry) {
    return {
      resp: responseFromEntry(entry),
      json: cloneJsonValue(entry.json),
    };
  }
  return {
    resp: fallbackResp ?? new Response("{}", { status: 500 }),
    json: null,
  };
}

export const SERVER_MANAGED_MODELS_CONFIG_KEYS = [
  "archivedSessions",
  "archivedRevision",
  "sessionTagsDefinitions",
  "sessionTagMappings",
  "sessionColors",
  "sessionTagsRevision",
  "sessionColorsRevision",
  "enhancementStateRevision",
] as const;

export const UI_SLICE_MODELS_CONFIG_KEYS = [
  "pinnedSessions",
  "pinnedRevision",
  "sessionReadWatermarks",
  "sessionReadWatermarksRevision",
  "quickShortcuts",
  "shortcutsRevision",
] as const;

export function stripModelsConfigOverlaysInPlace(
  target: Record<string, unknown>,
  options?: { includeUiSlices?: boolean },
): void {
  for (const key of SERVER_MANAGED_MODELS_CONFIG_KEYS) {
    delete target[key];
  }
  if (options?.includeUiSlices) {
    for (const key of UI_SLICE_MODELS_CONFIG_KEYS) {
      delete target[key];
    }
  }
}
