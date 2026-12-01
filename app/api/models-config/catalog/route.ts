import { NextResponse } from "next/server";
import {
  flattenModelsDevCatalog,
  recommendModelCatalogPreset,
  searchModelCatalog,
  type ModelCatalogEntry,
} from "@/lib/model-catalog";
import { findBuiltinModelPricing, type BuiltinModelCost } from "@/lib/builtin-model-pricing";

export const dynamic = "force-dynamic";

const MODELS_DEV_URL = "https://models.dev/api.json";
const CATALOG_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;

interface OfficialPricingMatch {
  provider: string;
  modelId: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  cost: BuiltinModelCost;
}

interface CatalogCache {
  entries: ModelCatalogEntry[];
  expiresAt: number;
  inFlight?: Promise<ModelCatalogEntry[]>;
}

declare global {
  var __piModelsDevCatalogCache: CatalogCache | undefined;
}

function getCache(): CatalogCache {
  return globalThis.__piModelsDevCatalogCache ??= { entries: [], expiresAt: 0 };
}

async function fetchCatalog(): Promise<ModelCatalogEntry[]> {
  const response = await fetch(MODELS_DEV_URL, {
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`models.dev returned HTTP ${response.status}`);
  const entries = flattenModelsDevCatalog(await response.json());
  if (entries.length === 0) throw new Error("models.dev returned an empty catalog");
  return entries;
}

async function loadCatalog(options?: { forceRefresh?: boolean }): Promise<ModelCatalogEntry[]> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const cache = getCache();
  if (!forceRefresh && cache.entries.length > 0 && cache.expiresAt > Date.now()) return cache.entries;
  if (!cache.inFlight) {
    cache.inFlight = fetchCatalog().then((entries) => {
      cache.entries = entries;
      cache.expiresAt = Date.now() + CATALOG_TTL_MS;
      return entries;
    }).finally(() => {
      cache.inFlight = undefined;
    });
  }

  try {
    return await cache.inFlight;
  } catch (error) {
    if (!forceRefresh && cache.entries.length > 0) return cache.entries;
    throw error;
  }
}

function toOfficialMatchFromCatalog(
  entries: ModelCatalogEntry[],
  query: string,
  provider: string,
  baseUrl: string,
): OfficialPricingMatch | null {
  const models = searchModelCatalog(entries, query, provider, 10);
  const recommendation = recommendModelCatalogPreset(entries, query, provider, baseUrl);
  const firstCandidate = models[0];
  if (recommendation.price.status === "reliable") {
    const matchingEntry = models.find((m) =>
      (!recommendation.matchedProviderId || m.providerId === recommendation.matchedProviderId)
      && m.cost.input !== undefined
      && m.cost.output !== undefined
    ) ?? firstCandidate;
    return {
      provider: recommendation.matchedProviderId || recommendation.matchedProviderName || matchingEntry?.providerId || provider || "models.dev",
      modelId: matchingEntry?.id || query,
      ...(matchingEntry?.name ? { name: matchingEntry.name } : {}),
      ...(recommendation.preset.contextWindow !== undefined ? { contextWindow: recommendation.preset.contextWindow } : {}),
      ...(recommendation.preset.maxTokens !== undefined ? { maxTokens: recommendation.preset.maxTokens } : {}),
      cost: recommendation.price.cost,
    };
  }
  const exactPriced = models.find((m) => typeof m.cost.input === "number" && typeof m.cost.output === "number");
  if (!exactPriced) return null;
  return {
    provider: exactPriced.providerId || provider || "models.dev",
    modelId: exactPriced.id || query,
    ...(exactPriced.name ? { name: exactPriced.name } : {}),
    ...(exactPriced.contextWindow !== undefined ? { contextWindow: exactPriced.contextWindow } : {}),
    ...(exactPriced.maxTokens !== undefined ? { maxTokens: exactPriced.maxTokens } : {}),
    cost: {
      input: exactPriced.cost.input ?? 0,
      output: exactPriced.cost.output ?? 0,
      cacheRead: exactPriced.cost.cacheRead ?? 0,
      cacheWrite: exactPriced.cost.cacheWrite ?? 0,
    },
  };
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const query = (searchParams.get("q") ?? "").slice(0, 120);
  const provider = (searchParams.get("provider") ?? "").slice(0, 120);
  const baseUrl = (searchParams.get("baseUrl") ?? "").slice(0, 500);
  const refresh = searchParams.get("refresh") === "1";

  if (searchParams.get("builtin") === "1") {
    const match = findBuiltinModelPricing(query, provider);
    return NextResponse.json({
      source: "pi-sdk-builtin",
      match,
      entries: match ? [match] : [],
    });
  }

  if (searchParams.get("pricing") === "1") {
    const refreshedAt = new Date().toISOString();
    let remoteError: string | undefined;
    try {
      const entries = await loadCatalog({ forceRefresh: refresh });
      const remoteMatch = toOfficialMatchFromCatalog(entries, query, provider, baseUrl);
      if (remoteMatch) {
        return NextResponse.json({
          source: "models.dev",
          refreshedAt,
          match: remoteMatch,
          entries: [remoteMatch],
        });
      }
    } catch (error) {
      remoteError = error instanceof Error ? error.message : String(error);
    }

    const fallbackMatch = findBuiltinModelPricing(query, provider);
    return NextResponse.json({
      source: "pi-sdk-builtin-fallback",
      refreshedAt,
      match: fallbackMatch,
      entries: fallbackMatch ? [fallbackMatch] : [],
      ...(remoteError ? { remoteError } : {}),
    });
  }

  const parsedLimit = Number.parseInt(searchParams.get("limit") ?? "50", 10);
  const limit = Number.isFinite(parsedLimit) ? parsedLimit : 50;

  try {
    const entries = await loadCatalog({ forceRefresh: refresh });
    const models = searchModelCatalog(entries, query, provider, limit);
    const recommendation = recommendModelCatalogPreset(entries, query, provider, baseUrl);
    return NextResponse.json({ models, recommendation, source: MODELS_DEV_URL });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
