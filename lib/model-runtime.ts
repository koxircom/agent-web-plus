import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  createAgentSessionServices,
  getAgentDir,
  SettingsManager,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { withYieldingExtensionServices } from "./extension-cache-warmer";

const MODEL_RUNTIME_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MODEL_RUNTIME_SWR_WINDOW_MS = 24 * 60 * 60 * 1000;

interface ModelRuntimeCacheEntry {
  sig: string;
  runtime: ModelRuntime;
  expiresAt: number;
}

interface ModelRuntimeCacheState {
  entries: Map<string, ModelRuntimeCacheEntry>;
  inFlight: Map<string, Promise<ModelRuntime>>;
  generation: number;
}

declare global {
  var __piModelRuntimeCacheState: ModelRuntimeCacheState | undefined;
}

declare global {
  var __piOnModelsCacheInvalidate: (() => void) | undefined;
  var __piOnAuthProvidersCacheInvalidate: (() => void) | undefined;
}

function getModelRuntimeCacheState(): ModelRuntimeCacheState {
  if (!globalThis.__piModelRuntimeCacheState) {
    globalThis.__piModelRuntimeCacheState = {
      entries: new Map(),
      inFlight: new Map(),
      generation: 0,
    };
  }
  globalThis.__piOnModelsCacheInvalidate = invalidateModelRuntimeCache;
  return globalThis.__piModelRuntimeCacheState;
}

export function invalidateModelRuntimeCache(): void {
  const state = getModelRuntimeCacheState();
  state.generation += 1;
  state.entries.clear();
  state.inFlight.clear();
  globalThis.__piOnAuthProvidersCacheInvalidate?.();
}

function statToken(filePath: string): string {
  try {
    const st = statSync(filePath);
    return `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch {
    return "missing";
  }
}

export function computeModelRuntimeFingerprint(agentDir = getAgentDir()): string {
  return [
    resolve(agentDir),
    statToken(join(agentDir, "auth.json")),
    statToken(join(agentDir, "models.json")),
    statToken(join(agentDir, "models-store.json")),
    statToken(join(agentDir, "settings.json")),
    statToken(join(agentDir, "extensions")),
    statToken(join(agentDir, "npm", "package.json")),
    statToken(join(agentDir, "tmp", "models-dev-cache.json")),
  ].join("|");
}

/**
 * ModelRuntime that also includes providers registered by extensions (an
 * extension that calls `registerProvider` / `createProvider` during resource
 * loading). A bare `ModelRuntime.create()` only knows built-in providers plus
 * models.json, so extension-registered providers were invisible to the
 * provider-listing and auth routes.
 *
 * The agent dir acts as cwd so project-local extensions stay out; global
 * package extensions always load. Not cached: mutation/auth-write routes need
 * guaranteed uncached credentials and network behavior.
 */
export async function createModelRuntimeWithExtensions(): Promise<ModelRuntime> {
  const agentDir = getAgentDir();
  const services = await withYieldingExtensionServices(agentDir, agentDir, {}, () =>
    createAgentSessionServices({
      cwd: agentDir,
      agentDir,
      resourceLoaderOptions: {
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        disabledBuiltinExtensions: ["mcp"],
      },
    }),
  );
  return services.modelRuntime;
}

/**
 * Cached variant for read-only metadata routes (`GET /api/auth/providers`,
 * `GET /api/models/enabled`), invalidated automatically when credential/model/settings
 * files change on disk or via `invalidateModelRuntimeCache()`.
 */
export async function getCachedModelRuntimeWithExtensions(): Promise<ModelRuntime> {
  const agentDir = getAgentDir();
  const sig = computeModelRuntimeFingerprint(agentDir);
  const key = resolve(agentDir);
  const state = getModelRuntimeCacheState();
  const cached = state.entries.get(key);
  const now = Date.now();
  const swrDeadline = cached ? cached.expiresAt - MODEL_RUNTIME_CACHE_TTL_MS + MODEL_RUNTIME_SWR_WINDOW_MS : 0;
  if (cached && cached.sig === sig && cached.expiresAt > now) {
    return cached.runtime;
  }

  const refreshInFlight = () => {
    const existing = state.inFlight.get(key);
    if (existing) return existing;
    const generation = state.generation;
    const promise = Promise.resolve()
      .then(() => createModelRuntimeWithExtensions())
      .then((runtime) => {
        if (state.generation === generation && state.inFlight.get(key) === promise) {
          state.entries.set(key, {
            sig: computeModelRuntimeFingerprint(agentDir),
            runtime,
            expiresAt: Date.now() + MODEL_RUNTIME_CACHE_TTL_MS,
          });
        }
        return runtime;
      })
      .finally(() => {
        if (state.inFlight.get(key) === promise) {
          state.inFlight.delete(key);
        }
      });
    state.inFlight.set(key, promise);
    return promise;
  };

  if (cached && cached.sig === sig && swrDeadline > now) {
    void refreshInFlight().catch(() => {});
    return cached.runtime;
  }

  return refreshInFlight();
}

/**
 * The options pi's TUI passes to `ModelRuntime.login()`. Sign in with ChatGPT
 * (the `openai` provider's OAuth) refuses to start without this installation's
 * device ID; pi creates it on first use and keeps it as `deviceId` in the
 * global settings.json, so the TUI and Agent Web Plus sign in as the same host.
 * `flush()` waits for that first write.
 */
export function createLoginOptions(agentDir = getAgentDir()) {
  const settingsManager = SettingsManager.create(agentDir, agentDir);
  return {
    options: { getDeviceId: () => settingsManager.getOrCreateDeviceId() },
    flush: () => settingsManager.flush(),
  };
}
