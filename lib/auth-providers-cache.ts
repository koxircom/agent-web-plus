import { resolve } from "node:path";
import { getAgentDir, type ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  buildApiKeyProviderList,
  buildOAuthProviderList,
} from "@/lib/provider-listing";
import { collectProviderListingInputs } from "@/lib/provider-listing-runtime";
import {
  computeModelRuntimeFingerprint,
  getCachedModelRuntimeWithExtensions,
} from "@/lib/model-runtime";

export const AUTH_PROVIDERS_CACHE_TTL_MS = 10 * 60 * 1000;
export const AUTH_PROVIDERS_SWR_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface AuthProvidersPayload {
  providers: ReturnType<typeof buildOAuthProviderList>;
  oauthProviders: ReturnType<typeof buildOAuthProviderList>;
  apiKeyProviders: ReturnType<typeof buildApiKeyProviderList>;
}

interface AuthProvidersCacheEntry {
  sig: string;
  payload: AuthProvidersPayload;
  expiresAt: number;
  staleUntil: number;
}

interface AuthProvidersCacheState {
  entries: Map<string, AuthProvidersCacheEntry>;
  inFlight: Map<string, Promise<AuthProvidersPayload>>;
  generation: number;
}

declare global {
  var __piAuthProvidersCacheState: AuthProvidersCacheState | undefined;
}

function getAuthProvidersCacheState(): AuthProvidersCacheState {
  if (!globalThis.__piAuthProvidersCacheState) {
    globalThis.__piAuthProvidersCacheState = {
      entries: new Map(),
      inFlight: new Map(),
      generation: 0,
    };
  }
  globalThis.__piOnAuthProvidersCacheInvalidate = invalidateAuthProvidersCache;
  return globalThis.__piAuthProvidersCacheState;
}

export function invalidateAuthProvidersCache(): void {
  const state = getAuthProvidersCacheState();
  state.generation += 1;
  state.entries.clear();
  state.inFlight.clear();
}

export async function buildAuthProvidersPayloadFromRuntime(
  modelRuntime: ModelRuntime,
): Promise<AuthProvidersPayload> {
  const inputs = await collectProviderListingInputs(modelRuntime);
  const oauthProviders = buildOAuthProviderList(inputs);
  const apiKeyProviders = buildApiKeyProviderList(inputs);
  return { providers: oauthProviders, oauthProviders, apiKeyProviders };
}

export interface AuthProvidersCacheDeps {
  getAgentDir?: () => string;
  getFingerprint?: (agentDir: string) => string;
  loadRuntime?: () => Promise<ModelRuntime>;
  now?: () => number;
}

export async function getCachedAuthProvidersPayload(
  deps: AuthProvidersCacheDeps = {},
): Promise<AuthProvidersPayload> {
  const agentDir = (deps.getAgentDir ?? getAgentDir)();
  const key = resolve(agentDir);
  const getFingerprint = deps.getFingerprint ?? computeModelRuntimeFingerprint;
  const sig = getFingerprint(agentDir);
  const nowFn = deps.now ?? Date.now;
  const now = nowFn();
  const state = getAuthProvidersCacheState();
  const cached = state.entries.get(key);

  if (cached && cached.sig === sig && cached.expiresAt > now) {
    return cached.payload;
  }

  const refreshInFlight = () => {
    const existing = state.inFlight.get(key);
    if (existing) return existing;
    const generation = state.generation;
    const promise = Promise.resolve()
      .then(async () => {
        const runtime = await (deps.loadRuntime ?? getCachedModelRuntimeWithExtensions)();
        return buildAuthProvidersPayloadFromRuntime(runtime);
      })
      .then((payload) => {
        if (state.generation === generation && state.inFlight.get(key) === promise) {
          const finishedAt = nowFn();
          state.entries.set(key, {
            sig: getFingerprint(agentDir),
            payload,
            expiresAt: finishedAt + AUTH_PROVIDERS_CACHE_TTL_MS,
            staleUntil: finishedAt + AUTH_PROVIDERS_CACHE_TTL_MS + AUTH_PROVIDERS_SWR_WINDOW_MS,
          });
        }
        return payload;
      })
      .finally(() => {
        if (state.inFlight.get(key) === promise) {
          state.inFlight.delete(key);
        }
      });
    state.inFlight.set(key, promise);
    return promise;
  };

  if (cached && cached.sig === sig && cached.staleUntil > now) {
    void refreshInFlight().catch(() => {});
    return cached.payload;
  }

  return refreshInFlight();
}

export async function warmAuthProvidersCache(): Promise<void> {
  try {
    await getCachedAuthProvidersPayload();
  } catch {
    // Warmup is best-effort; routes fall back to live computation if extensions fail at boot.
  }
}
