/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Lazy-loaded session model metadata cache, persistence, bounded fetch queue,
 * and cross-tab storage synchronization extracted from enhancement module 02.
 */

export const SESSION_MODEL_STORAGE_KEY = "pi-enh-session-model-meta-v1";
export const SESSION_MODEL_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export interface SessionModelMetadataEntry {
  provider: string;
  modelId: string;
  thinkingLevel: string;
  expiresAt: number;
  updatedAt: number;
}

export function isDraftSessionModelId(sessionId: unknown): boolean {
  return typeof sessionId === "string" && sessionId.startsWith("new:");
}

export function readPersistedSessionModelEntry(
  storage: Storage | null | undefined,
  sessionId: string,
): SessionModelMetadataEntry | null {
  if (!storage || !sessionId || isDraftSessionModelId(sessionId)) return null;
  try {
    const raw = storage.getItem(SESSION_MODEL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const item = parsed && typeof parsed === "object" ? parsed[sessionId] : null;
    if (!item || typeof item !== "object" || typeof item.modelId !== "string" || !item.modelId) return null;
    const updatedAt = Number(item.updatedAt) || 0;
    return {
      provider: typeof item.provider === "string" ? item.provider : "",
      modelId: item.modelId,
      thinkingLevel: typeof item.thinkingLevel === "string" ? item.thinkingLevel : "off",
      expiresAt: updatedAt + SESSION_MODEL_CACHE_TTL_MS,
      updatedAt,
    };
  } catch {
    return null;
  }
}

export interface ModelMetadataControllerDeps {
  window?: any;
  localStorage?: Storage | null;
  fetchFn?: typeof fetch;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => any;
  isDisposed: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  isSessionDeleted: (id: string) => boolean;
  addManagedTimeout: (fn: () => void, ms: number) => any;
  getInFlightSessionDetailRequests?: () => Set<string> | undefined;
}

export function createModelMetadataController(deps: ModelMetadataControllerDeps) {
  const sessionModelMetadata = new Map<string, SessionModelMetadataEntry>();
  const sessionModelRequests = new Set<string>();
  const sessionModelControllers = new Map<string, AbortController>();
  const sessionModelRevisions = new Map<string, number>();
  const pendingModelMetadataQueue: string[] = [];
  let activeModelMetadataWorkers = 0;

  function loadPersistedSessionModelMetadata(): void {
    try {
      const raw = deps.localStorage?.getItem?.(SESSION_MODEL_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null) return;
      for (const [sId, item] of Object.entries<any>(parsed)) {
        if (!sId || isDraftSessionModelId(sId) || !item || typeof item !== "object" || typeof item.modelId !== "string" || !item.modelId) continue;
        const updatedAt = Number(item.updatedAt) || 0;
        sessionModelMetadata.set(sId, {
          provider: typeof item.provider === "string" ? item.provider : "",
          modelId: item.modelId,
          thinkingLevel: typeof item.thinkingLevel === "string" ? item.thinkingLevel : "off",
          expiresAt: updatedAt + SESSION_MODEL_CACHE_TTL_MS,
          updatedAt,
        });
      }
    } catch {}
  }

  function persistSessionModelMetadata(): void {
    try {
      const validEntries: Array<{ id: string; provider: string; modelId: string; thinkingLevel: string; updatedAt: number }> = [];
      for (const [sId, meta] of sessionModelMetadata.entries()) {
        if (!sId || isDraftSessionModelId(sId) || !meta?.modelId) continue;
        validEntries.push({
          id: sId,
          provider: meta.provider || "",
          modelId: meta.modelId || "",
          thinkingLevel: meta.thinkingLevel || "off",
          updatedAt: meta.updatedAt || (deps.now ? deps.now() : Date.now()),
        });
      }
      validEntries.sort((a, b) => b.updatedAt - a.updatedAt);
      const trimmed = validEntries.slice(0, 200);
      const toStore: Record<string, { provider: string; modelId: string; thinkingLevel: string; updatedAt: number }> = {};
      for (const item of trimmed) {
        toStore[item.id] = {
          provider: item.provider,
          modelId: item.modelId,
          thinkingLevel: item.thinkingLevel,
          updatedAt: item.updatedAt,
        };
      }
      deps.localStorage?.setItem?.(SESSION_MODEL_STORAGE_KEY, JSON.stringify(toStore));
    } catch {}
  }

  function publishSessionModelMetadata(sessionId: string): void {
    const win = deps.window;
    if (win && typeof win.dispatchEvent === "function" && typeof CustomEvent !== "undefined") {
      try {
        win.dispatchEvent(new CustomEvent("pi:session-model-metadata-change", { detail: { sessionId } }));
      } catch {}
    }
  }

  function recordSessionModelMetadataFromPayload(sessionId: string, payload: any): void {
    if (!sessionId || isDraftSessionModelId(sessionId) || typeof payload?.context?.model?.modelId !== "string" || !payload.context.model.modelId || !deps.isPluginEnabled("session-model-label")) return;
    const m = payload.context.model;
    const now = (deps.now ? deps.now() : Date.now());
    sessionModelMetadata.set(sessionId, {
      provider: typeof m.provider === "string" ? m.provider : "",
      modelId: m.modelId,
      thinkingLevel: typeof payload.context.thinkingLevel === "string" ? payload.context.thinkingLevel : "off",
      expiresAt: now + SESSION_MODEL_CACHE_TTL_MS,
      updatedAt: now,
    });
    sessionModelRevisions.set(sessionId, (sessionModelRevisions.get(sessionId) || 0) + 1);
    persistSessionModelMetadata();
    publishSessionModelMetadata(sessionId);
  }

  async function fetchSessionModelMetadata(sessionId: string): Promise<void> {
    if (!sessionId || isDraftSessionModelId(sessionId) || deps.isSessionDeleted(sessionId) || sessionModelRequests.has(sessionId)) return;
    const revision = sessionModelRevisions.get(sessionId) || 0;
    const controller = new AbortController();
    sessionModelRequests.add(sessionId);
    sessionModelControllers.set(sessionId, controller);
    const fetcher = deps.fetchFn || (typeof fetch === "function" ? fetch : null);
    try {
      if (!fetcher) throw new Error("fetch unavailable");
      const signal = typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
        : controller.signal;
      const response = await fetcher(`/api/sessions/${encodeURIComponent(sessionId)}?deferThinking=1&deferMedia=1&tail=1`, {
        cache: "no-store",
        signal,
      });
      if (!response?.ok) throw new Error("session metadata unavailable");
      const payload = await response.json();
      if (deps.isDisposed() || controller.signal.aborted || !deps.isPluginEnabled("session-model-label") || (sessionModelRevisions.get(sessionId) || 0) !== revision) return;
      const model = payload?.context?.model;
      const now = (deps.now ? deps.now() : Date.now());
      sessionModelMetadata.set(sessionId, {
        provider: typeof model?.provider === "string" ? model.provider : "",
        modelId: typeof model?.modelId === "string" ? model.modelId : "",
        thinkingLevel: typeof payload?.context?.thinkingLevel === "string" ? payload.context.thinkingLevel : "off",
        expiresAt: now + SESSION_MODEL_CACHE_TTL_MS,
        updatedAt: now,
      });
      if (model?.modelId) persistSessionModelMetadata();
      publishSessionModelMetadata(sessionId);
    } catch {
      if (deps.isDisposed() || controller.signal.aborted || !deps.isPluginEnabled("session-model-label") || (sessionModelRevisions.get(sessionId) || 0) !== revision) return;
      const previous = sessionModelMetadata.get(sessionId);
      const now = (deps.now ? deps.now() : Date.now());
      sessionModelMetadata.set(sessionId, {
        provider: previous?.provider || "",
        modelId: previous?.modelId || "",
        thinkingLevel: previous?.thinkingLevel || "off",
        expiresAt: now + 5000,
        updatedAt: previous?.updatedAt || now,
      });
      publishSessionModelMetadata(sessionId);
      deps.addManagedTimeout(() => publishSessionModelMetadata(sessionId), 5000);
    } finally {
      sessionModelRequests.delete(sessionId);
      if (sessionModelControllers.get(sessionId) === controller) sessionModelControllers.delete(sessionId);
      if (controller.signal.aborted && !deps.isDisposed() && deps.isPluginEnabled("session-model-label")) {
        publishSessionModelMetadata(sessionId);
      }
    }
  }

  function stopSessionModelRequests(): void {
    pendingModelMetadataQueue.length = 0;
    for (const controller of sessionModelControllers.values()) controller.abort();
  }

  function pumpSessionModelMetadataQueue(): void {
    if (activeModelMetadataWorkers >= 1 || pendingModelMetadataQueue.length === 0) return;
    activeModelMetadataWorkers += 1;
    (deps.setTimeoutFn ?? setTimeout)(async () => {
      try {
        while (pendingModelMetadataQueue.length > 0 && !deps.isDisposed() && deps.isPluginEnabled("session-model-label")) {
          const inFlight = deps.getInFlightSessionDetailRequests?.();
          if (inFlight && inFlight.size > 0) {
            await new Promise((r) => setTimeout(r, 250));
            continue;
          }
          const sid = pendingModelMetadataQueue.shift();
          if (!sid || deps.isSessionDeleted(sid)) continue;
          const existing = sessionModelMetadata.get(sid);
          if (existing && existing.expiresAt > (deps.now ? deps.now() : Date.now())) continue;
          await fetchSessionModelMetadata(sid);
          await new Promise((r) => setTimeout(r, 80));
        }
      } finally {
        activeModelMetadataWorkers = Math.max(0, activeModelMetadataWorkers - 1);
      }
    }, 600);
  }

  function enqueueSessionModelMetadata(sessionId: string): void {
    if (!sessionId || isDraftSessionModelId(sessionId) || sessionModelRequests.has(sessionId)) return;
    if (!pendingModelMetadataQueue.includes(sessionId)) pendingModelMetadataQueue.push(sessionId);
    pumpSessionModelMetadataQueue();
  }

  function cancelDeletedSession(sessionId: string): void {
    if (!sessionId) return;
    for (let i = pendingModelMetadataQueue.length - 1; i >= 0; i -= 1) {
      if (pendingModelMetadataQueue[i] === sessionId) pendingModelMetadataQueue.splice(i, 1);
    }
    sessionModelControllers.get(sessionId)?.abort();
  }

  function handleStorageEvent(event: StorageEvent | { key?: string | null; newValue?: string | null }): void {
    if (event?.key !== SESSION_MODEL_STORAGE_KEY || !event?.newValue) return;
    try {
      const incoming = JSON.parse(event.newValue);
      for (const [id, item] of Object.entries<any>(incoming || {})) {
        const updatedAt = Number(item?.updatedAt) || 0;
        if (!id || typeof item?.modelId !== "string" || !item.modelId || updatedAt <= (sessionModelMetadata.get(id)?.updatedAt || 0)) continue;
        sessionModelRevisions.set(id, (sessionModelRevisions.get(id) || 0) + 1);
        sessionModelMetadata.set(id, {
          provider: typeof item.provider === "string" ? item.provider : "",
          modelId: item.modelId,
          thinkingLevel: typeof item.thinkingLevel === "string" ? item.thinkingLevel : "off",
          updatedAt,
          expiresAt: updatedAt + SESSION_MODEL_CACHE_TTL_MS,
        });
        publishSessionModelMetadata(id);
      }
    } catch {}
  }

  const store = {
    get(id: string) {
      return !id || isDraftSessionModelId(id) ? null : sessionModelMetadata.get(id) || null;
    },
    request(id: string) {
      if (!id || isDraftSessionModelId(id) || deps.isDisposed() || deps.isSessionDeleted(id) || !deps.isPluginEnabled("session-model-label")) return;
      if (id.startsWith("codex:")) return;
      const item = sessionModelMetadata.get(id);
      if (!item || item.expiresAt <= (deps.now ? deps.now() : Date.now())) enqueueSessionModelMetadata(id);
    },
  };

  loadPersistedSessionModelMetadata();

  return {
    isDraftSessionModelId,
    loadPersistedSessionModelMetadata,
    persistSessionModelMetadata,
    recordSessionModelMetadataFromPayload,
    publishSessionModelMetadata,
    fetchSessionModelMetadata,
    stopSessionModelRequests,
    enqueueSessionModelMetadata,
    pumpSessionModelMetadataQueue,
    cancelDeletedSession,
    handleStorageEvent,
    getStore: () => store,
    getPendingQueue: () => pendingModelMetadataQueue,
    getControllers: () => sessionModelControllers,
    getMetadataMap: () => sessionModelMetadata,
  };
}

export interface NativeModelMetadataEngineApi {
  SESSION_MODEL_STORAGE_KEY: string;
  SESSION_MODEL_CACHE_TTL_MS: number;
  isDraftSessionModelId: typeof isDraftSessionModelId;
  readPersistedSessionModelEntry: typeof readPersistedSessionModelEntry;
  createModelMetadataController: typeof createModelMetadataController;
}

export function createNativeModelMetadataEngine(): NativeModelMetadataEngineApi {
  return {
    SESSION_MODEL_STORAGE_KEY,
    SESSION_MODEL_CACHE_TTL_MS,
    isDraftSessionModelId,
    readPersistedSessionModelEntry,
    createModelMetadataController,
  };
}

export function installNativeModelMetadataEngine(): NativeModelMetadataEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as any;
  const api = win.__PI_ENH_MODEL_METADATA_ENGINE__ || createNativeModelMetadataEngine();
  win.__PI_ENH_MODEL_METADATA_ENGINE__ = api;
  try {
    win.dispatchEvent(new CustomEvent("pi-enh-model-metadata-ready", { detail: api }));
  } catch {}
  return api;
}
