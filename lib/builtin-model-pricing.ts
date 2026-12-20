import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface BuiltinModelCostTier {
  inputTokensAbove: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface BuiltinModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tiers?: BuiltinModelCostTier[];
}

export interface BuiltinModelPricingMatch {
  provider: string;
  modelId: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  cost: BuiltinModelCost;
  matchedBy: "exact" | "alias";
}

interface RawBuiltinModelRecord {
  id: string;
  name: string;
  provider: string;
  contextWindow?: number;
  maxTokens?: number;
  cost: BuiltinModelCost;
}

const SUFFIX_RE = /-(?:xhigh|minimal|thinking|medium|high|low|max|fast)$/i;
const DEFAULT_PROVIDER_ORDER = ["openai-codex", "openai", "google", "google-gemini-cli", "google-vertex", "anthropic", "deepseek", "openrouter"];

let cachedCatalog: RawBuiltinModelRecord[] | null = null;

function isValidNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function sanitizeCost(raw: unknown): BuiltinModelCost | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (!isValidNumber(c.input) || !isValidNumber(c.output) || !isValidNumber(c.cacheRead) || !isValidNumber(c.cacheWrite)) {
    return null;
  }
  const out: BuiltinModelCost = {
    input: c.input,
    output: c.output,
    cacheRead: c.cacheRead,
    cacheWrite: c.cacheWrite,
  };
  if (Array.isArray(c.tiers) && c.tiers.length > 0) {
    const validTiers: BuiltinModelCostTier[] = [];
    for (const t of c.tiers) {
      if (!t || typeof t !== "object") continue;
      const tr = t as Record<string, unknown>;
      if (
        isValidNumber(tr.inputTokensAbove)
        && isValidNumber(tr.input)
        && isValidNumber(tr.output)
        && isValidNumber(tr.cacheRead)
        && isValidNumber(tr.cacheWrite)
      ) {
        validTiers.push({
          inputTokensAbove: tr.inputTokensAbove,
          input: tr.input,
          output: tr.output,
          cacheRead: tr.cacheRead,
          cacheWrite: tr.cacheWrite,
        });
      }
    }
    if (validTiers.length > 0) out.tiers = validTiers;
  }
  return out;
}

function resolveBuiltinDataDir(): string {
  const metaResolve = (import.meta as unknown as { resolve?: (specifier: string) => string }).resolve;
  if (typeof metaResolve === "function") {
    try {
      const entry = fileURLToPath(metaResolve("@earendil-works/pi-ai"));
      const candidate = path.join(path.dirname(entry), "providers", "data");
      if (existsSync(candidate)) return candidate;
    } catch {
      // fall back to directory walk
    }
  }
  const roots = [path.dirname(fileURLToPath(import.meta.url)), process.cwd()];
  for (const startDir of roots) {
    let cur = startDir;
    for (let i = 0; i < 8; i += 1) {
      const candidate = path.join(cur, "node_modules", "@earendil-works", "pi-ai", "dist", "providers", "data");
      if (existsSync(candidate)) return candidate;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  throw new Error("Could not locate @earendil-works/pi-ai/dist/providers/data");
}

export function loadBuiltinModelCatalog(): RawBuiltinModelRecord[] {
  if (cachedCatalog) return cachedCatalog;
  const records: RawBuiltinModelRecord[] = [];
  const dataDir = resolveBuiltinDataDir();
  for (const fileName of readdirSync(dataDir).filter((n) => n.endsWith(".json")).sort()) {
    try {
      const parsed = JSON.parse(readFileSync(path.join(dataDir, fileName), "utf8")) as Record<string, unknown>;
      for (const apiModels of Object.values(parsed)) {
        if (!apiModels || typeof apiModels !== "object" || Array.isArray(apiModels)) continue;
        for (const item of Object.values(apiModels as Record<string, unknown>)) {
          if (!item || typeof item !== "object" || Array.isArray(item)) continue;
          const rec = item as Record<string, unknown>;
          const id = typeof rec.id === "string" ? rec.id.trim() : "";
          const provider = typeof rec.provider === "string" ? rec.provider.trim() : fileName.replace(/\.json$/, "");
          const cost = sanitizeCost(rec.cost);
          if (!id || !provider || !cost) continue;
          if (cost.input === 0 && cost.output === 0 && cost.cacheRead === 0 && cost.cacheWrite === 0) continue;
          records.push({
            id,
            name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : id,
            provider,
            ...(isValidNumber(rec.contextWindow) ? { contextWindow: rec.contextWindow } : {}),
            ...(isValidNumber(rec.maxTokens) ? { maxTokens: rec.maxTokens } : {}),
            cost,
          });
        }
      }
    } catch {
      // Ignore malformed catalog files.
    }
  }
  cachedCatalog = records;
  return records;
}

function providerRank(provider: string, preferredProvider?: string): number {
  const pref = preferredProvider?.trim().toLowerCase();
  const p = provider.toLowerCase();
  if (pref && p === pref) return 0;
  const idx = DEFAULT_PROVIDER_ORDER.indexOf(p);
  return idx >= 0 ? idx + 1 : 99;
}

function normalizeCandidateIds(rawId: string): { exact: string; aliases: string[] } {
  const exact = rawId.trim().toLowerCase();
  const strippedPrefix = exact.includes("/") ? exact.slice(exact.lastIndexOf("/") + 1) : exact;
  const aliases = new Set<string>();
  if (strippedPrefix && strippedPrefix !== exact) aliases.add(strippedPrefix);
  let cur = strippedPrefix;
  for (let i = 0; i < 3; i += 1) {
    const next = cur.replace(SUFFIX_RE, "");
    if (!next || next === cur) break;
    aliases.add(next);
    cur = next;
  }
  return { exact, aliases: [...aliases] };
}

export function findBuiltinModelPricing(
  modelId: string,
  preferredProvider?: string,
): BuiltinModelPricingMatch | null {
  const query = modelId.trim();
  if (!query) return null;
  const catalog = loadBuiltinModelCatalog();
  const { exact, aliases } = normalizeCandidateIds(query);

  const exactMatches = catalog
    .filter((rec) => rec.id.toLowerCase() === exact)
    .sort((a, b) => providerRank(a.provider, preferredProvider) - providerRank(b.provider, preferredProvider));
  if (exactMatches.length > 0) {
    const best = exactMatches[0];
    return {
      provider: best.provider,
      modelId: best.id,
      name: best.name,
      ...(best.contextWindow !== undefined ? { contextWindow: best.contextWindow } : {}),
      ...(best.maxTokens !== undefined ? { maxTokens: best.maxTokens } : {}),
      cost: structuredClone(best.cost),
      matchedBy: "exact",
    };
  }

  for (const alias of aliases) {
    const aliasMatches = catalog
      .filter((rec) => rec.id.toLowerCase() === alias)
      .sort((a, b) => providerRank(a.provider, preferredProvider) - providerRank(b.provider, preferredProvider));
    if (aliasMatches.length > 0) {
      const best = aliasMatches[0];
      return {
        provider: best.provider,
        modelId: best.id,
        name: best.name,
        ...(best.contextWindow !== undefined ? { contextWindow: best.contextWindow } : {}),
        ...(best.maxTokens !== undefined ? { maxTokens: best.maxTokens } : {}),
        cost: structuredClone(best.cost),
        matchedBy: "alias",
      };
    }
  }
  return null;
}
