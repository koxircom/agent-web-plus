import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ModelRuntime, SettingsManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { resolveVisibleModels } from "../model-scope";

export const PI_SHARED_MODEL_PREFIX = "pi/";
export const CODEX_PI_PROVIDER_PREFIX = "awp_pi_";

const CODEX_COMPATIBLE_PI_APIS = new Set([
  "openai-responses",
  "openai-codex-responses",
  "openai-completions",
  "azure-openai-responses",
]);

const HARD_BLOCKED_GOOGLE_PROVIDER_RE = /^(google-ai-ultra|google-gemini-cli|google-antigravity|google-oauth|antigravity|gemini-cli|google-vertex|google)$/i;
const GOOGLE_OAUTH_PROVIDER_HINT_RE = /(google|antigravity|gemini[-_]?cli|vertex)/i;
const ENV_KEY_NAME_RE = /^[A-Z][A-Z0-9_]*$/;

export interface CodexPiSharedProviderConfig {
  piProvider: string;
  codexProviderId: string;
  displayName: string;
  baseUrl: string;
  wireApi: "responses";
  envKey: string;
  httpHeaders: Record<string, string>;
  source: "models.json" | "auth.json";
}

export interface CodexPiSharedModelItem {
  /** Public model ID exposed to AWP UI under provider "codex": pi/<piProvider>/<rawModelId> */
  id: string;
  rawModelId: string;
  piProvider: string;
  codexProviderId: string;
  name: string;
  description?: string;
  reasoning: boolean;
  input: string[];
  defaultReasoningEffort: string;
  supportedReasoningEfforts: string[];
  visibleInPi: boolean;
}

export interface CodexPiSharedCatalog {
  providers: CodexPiSharedProviderConfig[];
  models: CodexPiSharedModelItem[];
  /** Runtime-only env map for spawned codex app-server child processes. Never serialize to disk or responses. */
  envVars: Record<string, string>;
  defaultModelId: string | null;
  fingerprint: string;
  excludedGoogleProviders: string[];
}

interface RawPiAuthEntry {
  type?: unknown;
  key?: unknown;
  access?: unknown;
  refresh?: unknown;
  accountId?: unknown;
  expires?: unknown;
}

interface RawPiModelsJsonProvider {
  api?: unknown;
  baseUrl?: unknown;
  apiKey?: unknown;
  headers?: unknown;
  models?: unknown;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function hasUnresolvedTemplate(value: string): boolean {
  return /\$\{[^}]+\}/.test(value) || value.startsWith("!");
}

export function sanitizePiProviderSlug(piProvider: string): string {
  const cleaned = piProvider
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "provider";
}

export function toCodexPiProviderId(piProvider: string): string {
  return `${CODEX_PI_PROVIDER_PREFIX}${sanitizePiProviderSlug(piProvider)}`;
}

export function toCodexPiEnvKey(piProvider: string): string {
  const cleaned = piProvider
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `AWP_PI_KEY_${cleaned || "PROVIDER"}`;
}

export function encodePiSharedCodexModelId(piProvider: string, rawModelId: string): string {
  return `${PI_SHARED_MODEL_PREFIX}${piProvider}/${rawModelId}`;
}

export function parsePiSharedCodexModelId(modelId: string | null | undefined): {
  piProvider: string;
  rawModelId: string;
  codexProviderId: string;
} | null {
  if (!modelId || typeof modelId !== "string") return null;
  const trimmed = modelId.trim();
  if (!trimmed.startsWith(PI_SHARED_MODEL_PREFIX)) return null;
  const rest = trimmed.slice(PI_SHARED_MODEL_PREFIX.length);
  const slashIdx = rest.indexOf("/");
  if (slashIdx <= 0 || slashIdx >= rest.length - 1) return null;
  const piProvider = rest.slice(0, slashIdx).trim();
  const rawModelId = rest.slice(slashIdx + 1).trim();
  if (!piProvider || !rawModelId) return null;
  return {
    piProvider,
    rawModelId,
    codexProviderId: toCodexPiProviderId(piProvider),
  };
}

export function formatCodexThreadPublicModelId(
  codexModelProvider: string | null | undefined,
  rawModelId: string | null | undefined,
  providers: readonly CodexPiSharedProviderConfig[] = [],
): string | null {
  const raw = typeof rawModelId === "string" ? rawModelId.trim() : "";
  if (!raw) return null;
  if (raw.startsWith(PI_SHARED_MODEL_PREFIX)) return raw;
  const prov = typeof codexModelProvider === "string" ? codexModelProvider.trim() : "";
  if (!prov.startsWith(CODEX_PI_PROVIDER_PREFIX)) return raw;
  const matched = providers.find((p) => p.codexProviderId === prov);
  const piProvider = matched?.piProvider ?? prov.slice(CODEX_PI_PROVIDER_PREFIX.length);
  return encodePiSharedCodexModelId(piProvider, raw);
}

/**
 * Strictly excludes Google account OAuth-authenticated providers (e.g. google-ai-ultra,
 * google-gemini-cli, google-antigravity) as well as any non-OpenAI-compatible wire APIs.
 * Only API-key / models.json OpenAI-compatible providers and ChatGPT openai-codex are eligible.
 */
export function isExcludedPiProviderForCodex(
  providerId: string,
  api?: string | null,
  authEntry?: RawPiAuthEntry | null,
): boolean {
  const pid = providerId.trim();
  if (!pid) return true;
  if (HARD_BLOCKED_GOOGLE_PROVIDER_RE.test(pid)) return true;

  const normalizedApi = typeof api === "string" ? api.trim().toLowerCase() : "";
  if (normalizedApi && normalizedApi.startsWith("google-")) return true;
  if (normalizedApi && !CODEX_COMPATIBLE_PI_APIS.has(normalizedApi)) return true;

  const isOAuth = Boolean(
    authEntry
    && (authEntry.type === "oauth"
      || (typeof authEntry.access === "string" && authEntry.access.trim() && !authEntry.key)),
  );
  if (isOAuth) {
    // Hard-block Google OAuth and any unknown OAuth provider; allow only ChatGPT openai-codex.
    if (GOOGLE_OAUTH_PROVIDER_HINT_RE.test(pid)) return true;
    if (pid.toLowerCase() !== "openai-codex") return true;
  }

  return false;
}

export function normalizeCodexBaseUrlForPiProvider(piProvider: string, rawBaseUrl: string): string | null {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  if (piProvider.toLowerCase() === "openai-codex") {
    if (trimmed.endsWith("/backend-api")) return `${trimmed}/codex`;
    return trimmed;
  }
  if (piProvider.toLowerCase() === "deepseek") {
    if (/^https?:\/\/api\.deepseek\.com$/i.test(trimmed)) return `${trimmed}/v1`;
    return trimmed;
  }
  if (!/^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

function resolveModelsJsonApiKey(rawKey: unknown, authEntry?: RawPiAuthEntry | null): string {
  if (typeof rawKey === "string") {
    const trimmed = rawKey.trim();
    if (trimmed && !hasUnresolvedTemplate(trimmed)) {
      if (ENV_KEY_NAME_RE.test(trimmed) && typeof process.env[trimmed] === "string" && process.env[trimmed]!.trim()) {
        return process.env[trimmed]!.trim();
      }
      return trimmed;
    }
  }
  if (authEntry && typeof authEntry.key === "string" && authEntry.key.trim() && !hasUnresolvedTemplate(authEntry.key.trim())) {
    return authEntry.key.trim();
  }
  return "";
}

function extractSafeStaticHeaders(rawHeaders: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeaders || typeof rawHeaders !== "object" || Array.isArray(rawHeaders)) return out;
  for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
    const hk = k.trim();
    if (!hk || /^authorization$/i.test(hk)) continue;
    if (typeof v === "string" && v.trim() && !hasUnresolvedTemplate(v)) {
      out[hk] = v.trim();
    }
  }
  return out;
}

async function readJsonFileSafe<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    if (!raw.trim()) return null;
    return JSON.parse(stripBom(raw)) as T;
  } catch {
    return null;
  }
}

function buildReasoningConfig(reasoning: boolean): {
  defaultReasoningEffort: string;
  supportedReasoningEfforts: string[];
} {
  if (reasoning) {
    return {
      defaultReasoningEffort: "high",
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
    };
  }
  return {
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["medium"],
  };
}

export async function discoverCodexPiSharedCatalog(options: {
  agentDir?: string;
  cwd?: string;
} = {}): Promise<CodexPiSharedCatalog> {
  const agentDir = resolve(options.agentDir || getAgentDir());
  const effectiveCwd = options.cwd && existsSync(options.cwd)
    ? options.cwd
    : (existsSync("/workspace") ? "/workspace" : process.cwd());

  const [modelsJson, authJson, settingsJson] = await Promise.all([
    readJsonFileSafe<{ providers?: Record<string, RawPiModelsJsonProvider> }>(join(agentDir, "models.json")),
    readJsonFileSafe<Record<string, RawPiAuthEntry>>(join(agentDir, "auth.json")),
    readJsonFileSafe<{ defaultProvider?: unknown; defaultModel?: unknown; enabledModels?: unknown }>(join(agentDir, "settings.json")),
  ]);

  const authMap = authJson && typeof authJson === "object" && !Array.isArray(authJson) ? authJson : {};
  const customProviderMap = modelsJson?.providers && typeof modelsJson.providers === "object" && !Array.isArray(modelsJson.providers)
    ? modelsJson.providers
    : {};
  const customProviderNames = new Set(Object.keys(customProviderMap));
  const excludedGoogleProviders = new Set<string>();

  type DiscoveredPiModel = {
    provider: string;
    id: string;
    name: string;
    api: string;
    baseUrl: string;
    reasoning: boolean;
    input: string[];
  };

  let allAvailableModels: DiscoveredPiModel[] = [];
  const visibleKeySet = new Set<string>();
  let authStorageGetApiKey: ((provider: string) => Promise<string | undefined>) | null = null;
  let hasEnabledModelScope = false;
  let modelRuntime: ModelRuntime | null = null;

  try {
    try {
      const runtime = await ModelRuntime.create({
        authPath: join(agentDir, "auth.json"),
        modelsPath: join(agentDir, "models.json"),
        refreshOnCreate: false,
      });
      modelRuntime = runtime;
      await runtime.refresh({ allowNetwork: false });
      const rawAvail = await runtime.getAvailable();
      allAvailableModels = rawAvail.map((m) => ({
        provider: String(m.provider || ""),
        id: String(m.id || ""),
        name: String(m.name || m.id || ""),
        api: String(m.api || ""),
        baseUrl: String(m.baseUrl || ""),
        reasoning: Boolean(m.reasoning),
        input: Array.isArray(m.input) && m.input.length > 0 ? m.input.map(String) : ["text"],
      }));

      const settingsManager = SettingsManager.create(effectiveCwd, agentDir);
      const enabledPatterns = settingsManager.getEnabledModels();
      hasEnabledModelScope = Array.isArray(enabledPatterns) && enabledPatterns.length > 0;
      const scope = await resolveVisibleModels(runtime, enabledPatterns);
      for (const m of scope.visible) {
        visibleKeySet.add(`${m.provider}:${m.id}`);
      }
      authStorageGetApiKey = async (p: string) => (await runtime.getAuth(p))?.auth.apiKey;
    } catch {
    // Fallback to pure models.json + known auth.json entries if Pi SDK services fail to load
    const enabledRaw = Array.isArray(settingsJson?.enabledModels)
      ? settingsJson!.enabledModels.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
    hasEnabledModelScope = enabledRaw.length > 0;
    for (const [pname, pcfg] of Object.entries(customProviderMap)) {
      const baseUrl = typeof pcfg?.baseUrl === "string" ? pcfg.baseUrl : "";
      const defaultApi = typeof pcfg?.api === "string" ? pcfg.api : "openai-completions";
      const list = Array.isArray(pcfg?.models) ? pcfg.models : [];
      for (const rawM of list) {
        if (!rawM || typeof rawM !== "object") continue;
        const rec = rawM as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        if (!id) continue;
        allAvailableModels.push({
          provider: pname,
          id,
          name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : id,
          api: typeof rec.api === "string" && rec.api.trim() ? rec.api.trim() : defaultApi,
          baseUrl,
          reasoning: Boolean(rec.reasoning),
          input: Array.isArray(rec.input) && rec.input.length > 0 ? rec.input.map(String) : ["text"],
        });
      }
    }
  }

  // Group eligible models by Pi provider while enforcing the hard Google OAuth exclusion
  const modelsByProvider = new Map<string, DiscoveredPiModel[]>();
  for (const m of allAvailableModels) {
    if (!m.provider || !m.id) continue;
    const authEntry = authMap[m.provider] ?? null;
    if (isExcludedPiProviderForCodex(m.provider, m.api, authEntry)) {
      if (HARD_BLOCKED_GOOGLE_PROVIDER_RE.test(m.provider) || GOOGLE_OAUTH_PROVIDER_HINT_RE.test(m.provider) || m.api.startsWith("google-")) {
        excludedGoogleProviders.add(m.provider);
      }
      continue;
    }
    const list = modelsByProvider.get(m.provider) ?? [];
    list.push(m);
    modelsByProvider.set(m.provider, list);
  }

  // Also record Google OAuth entries present in auth.json even if no models were loaded
  for (const [pid, a] of Object.entries(authMap)) {
    if (isExcludedPiProviderForCodex(pid, null, a) && (HARD_BLOCKED_GOOGLE_PROVIDER_RE.test(pid) || GOOGLE_OAUTH_PROVIDER_HINT_RE.test(pid))) {
      excludedGoogleProviders.add(pid);
    }
  }

  const providers: CodexPiSharedProviderConfig[] = [];
  const envVars: Record<string, string> = {};
  const sharedModels: CodexPiSharedModelItem[] = [];
  const seenProviderIds = new Set<string>();
  const fpHasher = createHash("sha256");

  for (const [piProvider, rawModels] of modelsByProvider.entries()) {
    const authEntry = authMap[piProvider] ?? null;
    const customCfg = customProviderMap[piProvider] ?? null;
    const rawBaseUrl = (typeof customCfg?.baseUrl === "string" && customCfg.baseUrl.trim())
      ? customCfg.baseUrl.trim()
      : (rawModels[0]?.baseUrl || "");
    const baseUrl = normalizeCodexBaseUrlForPiProvider(piProvider, rawBaseUrl);
    if (!baseUrl) continue;

    // Resolve credential into runtime-only envVars (NEVER written into config.toml!)
    let credential = "";
    if (customCfg) {
      credential = resolveModelsJsonApiKey(customCfg.apiKey, authEntry);
    }
    if (!credential && piProvider.toLowerCase() === "openai-codex") {
      // Single-owner OAuth refresh: let Pi's AuthStorage refresh if needed and hand us ONLY the short-lived access token.
      if (authStorageGetApiKey) {
        credential = (await authStorageGetApiKey(piProvider).catch(() => "")) || "";
      }
      if (!credential && typeof authEntry?.access === "string" && authEntry.access.trim()) {
        const exp = typeof authEntry.expires === "number" ? authEntry.expires : 0;
        if (!exp || exp > Date.now() + 30_000) {
          credential = authEntry.access.trim();
        }
      }
    } else if (!credential && typeof authEntry?.key === "string" && authEntry.key.trim() && !hasUnresolvedTemplate(authEntry.key.trim())) {
      credential = authEntry.key.trim();
    } else if (!credential && authStorageGetApiKey) {
      credential = (await authStorageGetApiKey(piProvider).catch(() => "")) || "";
    }

    if (!credential) continue;

    // Filter out bulky 45+ built-in "openai" legacy models unless explicitly enabled in Pi settings (or no enabledModels scope)
    const isCuratedAlwaysInclude = customProviderNames.has(piProvider)
      || piProvider.toLowerCase() === "openai-codex"
      || piProvider.toLowerCase() === "deepseek";
    const eligibleForUi = rawModels.filter((m) => {
      if (isCuratedAlwaysInclude || !hasEnabledModelScope) return true;
      return visibleKeySet.has(`${m.provider}:${m.id}`);
    });
    if (eligibleForUi.length === 0) continue;

    const codexProviderId = toCodexPiProviderId(piProvider);
    if (seenProviderIds.has(codexProviderId)) continue;
    seenProviderIds.add(codexProviderId);

    const envKey = toCodexPiEnvKey(piProvider);
    const httpHeaders: Record<string, string> = {
      ...extractSafeStaticHeaders(customCfg?.headers),
    };
    if (piProvider.toLowerCase() === "openai-codex" && typeof authEntry?.accountId === "string" && authEntry.accountId.trim()) {
      httpHeaders["ChatGPT-Account-Id"] = authEntry.accountId.trim();
    }

    providers.push({
      piProvider,
      codexProviderId,
      displayName: `Pi · ${piProvider}`,
      baseUrl,
      wireApi: "responses",
      envKey,
      httpHeaders,
      source: customCfg ? "models.json" : "auth.json",
    });
    envVars[envKey] = credential;

    const keyDigest = createHash("sha256").update(credential).digest("hex").slice(0, 12);
    fpHasher.update(`${codexProviderId}|${baseUrl}|${keyDigest}|${JSON.stringify(httpHeaders)}\n`);

    for (const m of eligibleForUi) {
      const reasoningCfg = buildReasoningConfig(m.reasoning);
      const visibleInPi = visibleKeySet.has(`${m.provider}:${m.id}`);
      const cleanName = m.name && m.name !== m.id ? m.name : m.id;
      sharedModels.push({
        id: encodePiSharedCodexModelId(piProvider, m.id),
        rawModelId: m.id,
        piProvider,
        codexProviderId,
        name: `${cleanName} · ${piProvider}`,
        description: `共享自 Pi Agent (${piProvider})`,
        reasoning: m.reasoning,
        input: m.input,
        defaultReasoningEffort: reasoningCfg.defaultReasoningEffort,
        supportedReasoningEfforts: reasoningCfg.supportedReasoningEfforts,
        visibleInPi,
      });
    }
  }

  // Sort: Pi enabledModels visible models first, then openai-codex, then custom gateways & others
  const providerRank = (p: string) => {
    const low = p.toLowerCase();
    if (low === "openai-codex") return 1;
    if (customProviderNames.has(p)) return 2;
    if (low === "deepseek") return 3;
    return 4;
  };
  sharedModels.sort((a, b) => {
    if (a.visibleInPi !== b.visibleInPi) return a.visibleInPi ? -1 : 1;
    const rankDiff = providerRank(a.piProvider) - providerRank(b.piProvider);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });

  // Resolve default shared model: Pi default (if eligible) -> first visible -> first openai-codex -> first shared
  const piDefaultProvider = typeof settingsJson?.defaultProvider === "string" ? settingsJson.defaultProvider.trim() : "";
  const piDefaultModel = typeof settingsJson?.defaultModel === "string" ? settingsJson.defaultModel.trim() : "";
  const piDefaultEncoded = piDefaultProvider && piDefaultModel
    ? encodePiSharedCodexModelId(piDefaultProvider, piDefaultModel)
    : null;
  const defaultModelId = (piDefaultEncoded && sharedModels.some((m) => m.id === piDefaultEncoded))
    ? piDefaultEncoded
    : (sharedModels.find((m) => m.visibleInPi)?.id
      ?? sharedModels.find((m) => m.piProvider.toLowerCase() === "openai-codex")?.id
      ?? sharedModels[0]?.id
      ?? null);

    return {
      providers,
      models: sharedModels,
      envVars,
      defaultModelId,
      fingerprint: fpHasher.digest("hex").slice(0, 16),
      excludedGoogleProviders: [...excludedGoogleProviders].sort(),
    };
  } finally {
    if (modelRuntime) {
      await (modelRuntime as ModelRuntime).dispose().catch(() => {});
    }
  }
}
