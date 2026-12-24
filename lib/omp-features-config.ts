import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export type TtsrInterruptMode = "always" | "tool-only" | "never";
export type RetryFallbackOn = "any" | "usage-limit" | "except-usage-limit";
export type RetryFallbackRevertPolicy = "cooldown-expiry" | "never";
export type WatchdogEngine = "pi" | "codex" | "acp";
export type WatchdogReviewMode = "turn" | "agent-end";

export interface CredentialPoolEntry {
  id: string;
  label?: string;
  apiKey: string;
  enabled: boolean;
}

export interface RedactedCredentialPoolEntry {
  id: string;
  label?: string;
  enabled: boolean;
  hasKey: boolean;
  keyPreview: string;
}

export interface TtsrRuleDefinition {
  id: string;
  name: string;
  pattern: string;
  flags?: string;
  scope?: string[];
  globs?: string[];
  interruptMode?: TtsrInterruptMode;
  reminder: string;
  enabled?: boolean;
  builtin?: boolean;
}

export interface OmpFeaturesConfig {
  version: 1;
  magicKeywords: {
    enabled: boolean;
    ultrathink: boolean;
    chillax: boolean;
    orchestrate: boolean;
  };
  gitSplitCommit: {
    enabled: boolean;
  };
  resilience: {
    credentialPoolEnabled: boolean;
    credentialPools: Record<string, CredentialPoolEntry[]>;
    fallbackEnabled: boolean;
    fallbackOn: RetryFallbackOn;
    fallbackRevertPolicy: RetryFallbackRevertPolicy;
    fallbackChains: Record<string, string[]>;
    keyCooldownMs: number;
    modelCooldownMs: number;
  };
  hashlineEdit: {
    enabled: boolean;
  };
  subagentSchema: {
    enabled: boolean;
    maxValidationRetries: number;
  };
  ttsr: {
    enabled: boolean;
    interruptMode: TtsrInterruptMode;
    builtinEnterpriseGuards: boolean;
    disabledRuleIds: string[];
    customRules: TtsrRuleDefinition[];
  };
  watchdog: {
    enabled: boolean;
    engine: WatchdogEngine;
    model: string | null;
    reviewMode: WatchdogReviewMode;
    reviewInterval: number;
    maxNotesPerUpdate: number;
  };
  stagedEdits: {
    enabled: boolean;
  };
  virtualUris: {
    enabled: boolean;
    enableConflict: boolean;
    enableAgent: boolean;
  };
}

export interface RedactedOmpFeaturesConfig extends Omit<OmpFeaturesConfig, "resilience"> {
  resilience: Omit<OmpFeaturesConfig["resilience"], "credentialPools"> & {
    credentialPools: Record<string, RedactedCredentialPoolEntry[]>;
  };
}

export interface OmpFeaturesPatchInput {
  magicKeywords?: Partial<OmpFeaturesConfig["magicKeywords"]>;
  gitSplitCommit?: Partial<OmpFeaturesConfig["gitSplitCommit"]>;
  resilience?: Omit<Partial<OmpFeaturesConfig["resilience"]>, "credentialPools"> & {
    credentialPools?: Record<string, Array<Partial<CredentialPoolEntry> & { id: string }>>;
  };
  hashlineEdit?: Partial<OmpFeaturesConfig["hashlineEdit"]>;
  subagentSchema?: Partial<OmpFeaturesConfig["subagentSchema"]>;
  ttsr?: Partial<OmpFeaturesConfig["ttsr"]>;
  watchdog?: Partial<OmpFeaturesConfig["watchdog"]>;
  stagedEdits?: Partial<OmpFeaturesConfig["stagedEdits"]>;
  virtualUris?: Partial<OmpFeaturesConfig["virtualUris"]>;
}

const OMP_CONFIG_CACHE_KEY = Symbol.for("pi-web.ompFeaturesConfigCache.v1");
function getConfigCache(): Map<string, { sig: string; config: OmpFeaturesConfig }> {
  const g = globalThis as Record<symbol, Map<string, { sig: string; config: OmpFeaturesConfig }> | undefined>;
  if (!g[OMP_CONFIG_CACHE_KEY]) {
    g[OMP_CONFIG_CACHE_KEY] = new Map();
  }
  return g[OMP_CONFIG_CACHE_KEY]!;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveOmpAgentDir(agentDir?: string): string {
  const explicit = agentDir?.trim()
    || process.env.PI_CODING_AGENT_DIR?.trim()
    || process.env.PI_AGENT_DIR?.trim();
  if (explicit) return resolve(explicit);
  return resolve(join(homedir(), ".pi", "agent"));
}

export function getOmpFeaturesConfigPath(agentDir?: string): string {
  const resolved = resolveOmpAgentDir(agentDir);
  if (resolved.endsWith(".json")) return resolved;
  return join(resolved, "state", "omp-features.json");
}

export function getDefaultOmpFeaturesConfig(): OmpFeaturesConfig {
  return {
    version: 1,
    magicKeywords: {
      enabled: true,
      ultrathink: true,
      chillax: true,
      orchestrate: true,
    },
    gitSplitCommit: {
      enabled: true,
    },
    resilience: {
      credentialPoolEnabled: true,
      credentialPools: {},
      fallbackEnabled: true,
      fallbackOn: "any",
      fallbackRevertPolicy: "cooldown-expiry",
      fallbackChains: {},
      keyCooldownMs: 60_000,
      modelCooldownMs: 120_000,
    },
    hashlineEdit: {
      enabled: false,
    },
    subagentSchema: {
      enabled: true,
      maxValidationRetries: 1,
    },
    ttsr: {
      enabled: true,
      interruptMode: "always",
      builtinEnterpriseGuards: true,
      disabledRuleIds: [],
      customRules: [],
    },
    watchdog: {
      enabled: false,
      engine: "pi",
      model: null,
      reviewMode: "turn",
      reviewInterval: 1,
      maxNotesPerUpdate: 3,
    },
    stagedEdits: {
      enabled: false,
    },
    virtualUris: {
      enabled: true,
      enableConflict: true,
      enableAgent: true,
    },
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeInterruptMode(value: unknown, fallback: TtsrInterruptMode): TtsrInterruptMode {
  return value === "always" || value === "tool-only" || value === "never" ? value : fallback;
}

function normalizeFallbackOn(value: unknown, fallback: RetryFallbackOn): RetryFallbackOn {
  return value === "any" || value === "usage-limit" || value === "except-usage-limit" ? value : fallback;
}

function normalizeRevertPolicy(value: unknown, fallback: RetryFallbackRevertPolicy): RetryFallbackRevertPolicy {
  return value === "cooldown-expiry" || value === "never" ? value : fallback;
}

function normalizeWatchdogEngine(value: unknown, fallback: WatchdogEngine): WatchdogEngine {
  return value === "pi" || value === "codex" ? value : fallback;
}

function normalizeWatchdogReviewMode(value: unknown, fallback: WatchdogReviewMode): WatchdogReviewMode {
  return value === "turn" || value === "agent-end" ? value : fallback;
}

function normalizeCredentialPools(
  raw: unknown,
  existingPools?: Record<string, CredentialPoolEntry[]>,
): Record<string, CredentialPoolEntry[]> {
  if (!isRecord(raw)) return existingPools ? structuredClone(existingPools) : {};
  const result: Record<string, CredentialPoolEntry[]> = {};
  for (const [providerRaw, listRaw] of Object.entries(raw)) {
    const provider = providerRaw.trim();
    if (!provider || !Array.isArray(listRaw)) continue;
    const prevById = new Map((existingPools?.[provider] ?? []).map((entry) => [entry.id, entry]));
    const normalized: CredentialPoolEntry[] = [];
    for (const item of listRaw) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : randomUUID();
      const prev = prevById.get(id);
      const apiKeyRaw = typeof item.apiKey === "string" ? item.apiKey.trim() : "";
      const apiKey = apiKeyRaw || prev?.apiKey || "";
      if (!apiKey) continue;
      const label = typeof item.label === "string" && item.label.trim() ? item.label.trim().slice(0, 64) : undefined;
      normalized.push({
        id,
        ...(label ? { label } : {}),
        apiKey,
        enabled: asBoolean(item.enabled, true),
      });
    }
    if (normalized.length > 0) result[provider] = normalized;
  }
  return result;
}

function normalizeFallbackChains(raw: unknown): Record<string, string[]> {
  if (!isRecord(raw)) return {};
  const result: Record<string, string[]> = {};
  for (const [keyRaw, listRaw] of Object.entries(raw)) {
    const key = keyRaw.trim();
    if (!key) continue;
    const items = normalizeStringArray(listRaw);
    if (items.length > 0) result[key] = items;
  }
  return result;
}

function normalizeCustomRules(raw: unknown): TtsrRuleDefinition[] {
  if (!Array.isArray(raw)) return [];
  const out: TtsrRuleDefinition[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const pattern = typeof item.pattern === "string" ? item.pattern : "";
    const reminder = typeof item.reminder === "string" ? item.reminder.trim() : "";
    if (!id || !name || !pattern || !reminder || seen.has(id)) continue;
    seen.add(id);
    const scope = normalizeStringArray(item.scope);
    const globs = normalizeStringArray(item.globs);
    out.push({
      id,
      name,
      pattern,
      ...(typeof item.flags === "string" && item.flags.trim() ? { flags: item.flags.trim() } : {}),
      ...(scope.length > 0 ? { scope } : {}),
      ...(globs.length > 0 ? { globs } : {}),
      ...(item.interruptMode !== undefined ? { interruptMode: normalizeInterruptMode(item.interruptMode, "always") } : {}),
      reminder,
      enabled: asBoolean(item.enabled, true),
      builtin: false,
    });
  }
  return out;
}

export function normalizeOmpFeaturesConfig(raw: unknown): OmpFeaturesConfig {
  const base = getDefaultOmpFeaturesConfig();
  if (!isRecord(raw)) return base;

  const mk = isRecord(raw.magicKeywords) ? raw.magicKeywords : {};
  const gsc = isRecord(raw.gitSplitCommit) ? raw.gitSplitCommit : {};
  const res = isRecord(raw.resilience) ? raw.resilience : {};
  const hl = isRecord(raw.hashlineEdit) ? raw.hashlineEdit : {};
  const ss = isRecord(raw.subagentSchema) ? raw.subagentSchema : {};
  const ttsr = isRecord(raw.ttsr) ? raw.ttsr : {};
  const wd = isRecord(raw.watchdog) ? raw.watchdog : {};
  const se = isRecord(raw.stagedEdits) ? raw.stagedEdits : {};
  const vu = isRecord(raw.virtualUris) ? raw.virtualUris : {};

  return {
    version: 1,
    magicKeywords: {
      enabled: asBoolean(mk.enabled, base.magicKeywords.enabled),
      ultrathink: asBoolean(mk.ultrathink, base.magicKeywords.ultrathink),
      chillax: asBoolean(mk.chillax, base.magicKeywords.chillax),
      orchestrate: asBoolean(mk.orchestrate, base.magicKeywords.orchestrate),
    },
    gitSplitCommit: {
      enabled: asBoolean(gsc.enabled, base.gitSplitCommit.enabled),
    },
    resilience: {
      credentialPoolEnabled: asBoolean(res.credentialPoolEnabled, base.resilience.credentialPoolEnabled),
      credentialPools: normalizeCredentialPools(res.credentialPools),
      fallbackEnabled: asBoolean(res.fallbackEnabled, base.resilience.fallbackEnabled),
      fallbackOn: normalizeFallbackOn(res.fallbackOn, base.resilience.fallbackOn),
      fallbackRevertPolicy: normalizeRevertPolicy(res.fallbackRevertPolicy, base.resilience.fallbackRevertPolicy),
      fallbackChains: normalizeFallbackChains(res.fallbackChains),
      keyCooldownMs: clampInt(res.keyCooldownMs, 1_000, 3_600_000, base.resilience.keyCooldownMs),
      modelCooldownMs: clampInt(res.modelCooldownMs, 1_000, 3_600_000, base.resilience.modelCooldownMs),
    },
    hashlineEdit: {
      enabled: asBoolean(hl.enabled, base.hashlineEdit.enabled),
    },
    subagentSchema: {
      enabled: asBoolean(ss.enabled, base.subagentSchema.enabled),
      maxValidationRetries: clampInt(ss.maxValidationRetries, 0, 3, base.subagentSchema.maxValidationRetries),
    },
    ttsr: {
      enabled: asBoolean(ttsr.enabled, base.ttsr.enabled),
      interruptMode: normalizeInterruptMode(ttsr.interruptMode, base.ttsr.interruptMode),
      builtinEnterpriseGuards: asBoolean(ttsr.builtinEnterpriseGuards, base.ttsr.builtinEnterpriseGuards),
      disabledRuleIds: normalizeStringArray(ttsr.disabledRuleIds),
      customRules: normalizeCustomRules(ttsr.customRules),
    },
    watchdog: {
      enabled: asBoolean(wd.enabled, base.watchdog.enabled),
      engine: normalizeWatchdogEngine(wd.engine, base.watchdog.engine),
      model: typeof wd.model === "string" && wd.model.trim() ? wd.model.trim() : null,
      reviewMode: normalizeWatchdogReviewMode(wd.reviewMode, base.watchdog.reviewMode),
      reviewInterval: clampInt(wd.reviewInterval, 1, 20, base.watchdog.reviewInterval),
      maxNotesPerUpdate: clampInt(wd.maxNotesPerUpdate, 1, 16, base.watchdog.maxNotesPerUpdate),
    },
    stagedEdits: {
      enabled: asBoolean(se.enabled, base.stagedEdits.enabled),
    },
    virtualUris: {
      enabled: asBoolean(vu.enabled, base.virtualUris.enabled),
      enableConflict: asBoolean(vu.enableConflict, base.virtualUris.enableConflict),
      enableAgent: asBoolean(vu.enableAgent, base.virtualUris.enableAgent),
    },
  };
}

export function invalidateOmpFeaturesCache(agentDir?: string): void {
  if (agentDir !== undefined) {
    getConfigCache().delete(getOmpFeaturesConfigPath(agentDir));
    return;
  }
  getConfigCache().clear();
}

function readOmpFeaturesConfigStrict(agentDir?: string): OmpFeaturesConfig {
  const filePath = getOmpFeaturesConfigPath(agentDir);
  if (!existsSync(filePath)) {
    return getDefaultOmpFeaturesConfig();
  }
  const cache = getConfigCache();
  const stat = statSync(filePath);
  const sig = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  const cached = cache.get(filePath);
  if (cached && cached.sig === sig) {
    return structuredClone(cached.config);
  }
  const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
  const normalized = normalizeOmpFeaturesConfig(parsed);
  cache.set(filePath, { sig, config: normalized });
  return structuredClone(normalized);
}

export function readOmpFeaturesConfig(agentDir?: string): OmpFeaturesConfig {
  try {
    return readOmpFeaturesConfigStrict(agentDir);
  } catch {
    return getDefaultOmpFeaturesConfig();
  }
}

function writePrivateAtomicSync(filePath: string, content: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempPath = join(dir, `.${filePath.split(/[/\\]/).pop()}-${randomUUID()}.tmp`);
  let failed = false;
  try {
    writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx", mode: 0o600, flush: true });
    renameSync(tempPath, filePath);
    chmodSync(filePath, 0o600);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      unlinkSync(tempPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT" && !failed) {
        throw error;
      }
    }
  }
}

export function writeOmpFeaturesConfig(config: OmpFeaturesConfig, agentDir?: string): OmpFeaturesConfig {
  const normalized = normalizeOmpFeaturesConfig(config);
  const filePath = getOmpFeaturesConfigPath(agentDir);
  writePrivateAtomicSync(filePath, `${JSON.stringify(normalized, null, 2)}\n`);
  const cache = getConfigCache();
  try {
    const stat = statSync(filePath);
    cache.set(filePath, { sig: `${stat.ino}:${stat.size}:${stat.mtimeMs}`, config: normalized });
  } catch {
    cache.delete(filePath);
  }
  return structuredClone(normalized);
}

export function updateOmpFeaturesConfig(patch: OmpFeaturesPatchInput, agentDir?: string): OmpFeaturesConfig {
  // Use strict read so a transient read/parse failure never overwrites credentialPools or rules with defaults.
  const current = readOmpFeaturesConfigStrict(agentDir);
  const merged: OmpFeaturesConfig = {
    ...current,
    magicKeywords: { ...current.magicKeywords, ...(patch.magicKeywords ?? {}) },
    gitSplitCommit: { ...current.gitSplitCommit, ...(patch.gitSplitCommit ?? {}) },
    resilience: {
      ...current.resilience,
      ...(patch.resilience ?? {}),
      credentialPools: patch.resilience?.credentialPools !== undefined
        ? normalizeCredentialPools(patch.resilience.credentialPools, current.resilience.credentialPools)
        : current.resilience.credentialPools,
      fallbackChains: patch.resilience?.fallbackChains !== undefined
        ? normalizeFallbackChains(patch.resilience.fallbackChains)
        : current.resilience.fallbackChains,
    },
    hashlineEdit: { ...current.hashlineEdit, ...(patch.hashlineEdit ?? {}) },
    subagentSchema: { ...current.subagentSchema, ...(patch.subagentSchema ?? {}) },
    ttsr: {
      ...current.ttsr,
      ...(patch.ttsr ?? {}),
      disabledRuleIds: patch.ttsr?.disabledRuleIds !== undefined
        ? normalizeStringArray(patch.ttsr.disabledRuleIds)
        : current.ttsr.disabledRuleIds,
      customRules: patch.ttsr?.customRules !== undefined
        ? normalizeCustomRules(patch.ttsr.customRules)
        : current.ttsr.customRules,
    },
    watchdog: { ...current.watchdog, ...(patch.watchdog ?? {}) },
    stagedEdits: { ...current.stagedEdits, ...(patch.stagedEdits ?? {}) },
    virtualUris: { ...current.virtualUris, ...(patch.virtualUris ?? {}) },
  };
  return writeOmpFeaturesConfig(merged, agentDir);
}

export function maskApiKeyPreview(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
}

export function redactOmpFeaturesConfig(config: OmpFeaturesConfig): RedactedOmpFeaturesConfig {
  const pools: Record<string, RedactedCredentialPoolEntry[]> = {};
  for (const [provider, entries] of Object.entries(config.resilience.credentialPools)) {
    pools[provider] = entries.map((entry) => ({
      id: entry.id,
      ...(entry.label ? { label: entry.label } : {}),
      enabled: entry.enabled,
      hasKey: Boolean(entry.apiKey),
      keyPreview: maskApiKeyPreview(entry.apiKey),
    }));
  }
  return {
    ...config,
    resilience: {
      ...config.resilience,
      credentialPools: pools,
    },
  };
}
