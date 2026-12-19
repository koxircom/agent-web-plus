import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CURATED_MODEL_PRICING, type PricingRate } from "./token-cost-pricing";

export const HALF_MONTH_REFRESH_MS = 15 * 24 * 60 * 60 * 1000;

export interface PersistedPricingCatalog {
  version: 1;
  updatedAt: string;
  nextUpdateAt: string;
  source: string;
  models: Record<string, PricingRate>;
}

interface CatalogMemCache {
  path: string;
  mtimeMs: number;
  catalog: PersistedPricingCatalog;
}

declare global {
  var __piPricingCatalogMemCache: CatalogMemCache | undefined;
}

export function getDefaultAgentDir(): string {
  const envDir = process.env.PI_CODING_AGENT_DIR;
  if (envDir && envDir.trim()) {
    const trimmed = envDir.trim();
    if (trimmed === "~") return os.homedir();
    if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
      return path.join(os.homedir(), trimmed.slice(2));
    }
    return trimmed;
  }
  return path.join(os.homedir(), ".pi", "agent");
}

export function getModelPricingCatalogPath(agentDir?: string): string {
  return path.join(agentDir ?? getDefaultAgentDir(), "state", "model-pricing-catalog.json");
}

export function readPersistedCatalogFile(catalogPath: string): PersistedPricingCatalog | null {
  try {
    if (!fs.existsSync(catalogPath)) return null;
    const stat = fs.statSync(catalogPath);
    const cached = globalThis.__piPricingCatalogMemCache;
    if (cached && cached.path === catalogPath && cached.mtimeMs === stat.mtimeMs) {
      return cached.catalog;
    }
    const parsed = JSON.parse(fs.readFileSync(catalogPath, "utf-8")) as Partial<PersistedPricingCatalog>;
    if (!parsed || parsed.version !== 1 || typeof parsed.models !== "object" || !parsed.models) return null;
    const catalog: PersistedPricingCatalog = {
      version: 1,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(stat.mtimeMs).toISOString(),
      nextUpdateAt: typeof parsed.nextUpdateAt === "string"
        ? parsed.nextUpdateAt
        : new Date(stat.mtimeMs + HALF_MONTH_REFRESH_MS).toISOString(),
      source: typeof parsed.source === "string" ? parsed.source : "persisted",
      models: parsed.models as Record<string, PricingRate>,
    };
    globalThis.__piPricingCatalogMemCache = { path: catalogPath, mtimeMs: stat.mtimeMs, catalog };
    return catalog;
  } catch {
    return null;
  }
}

export function isPricingCatalogDue(catalog: PersistedPricingCatalog | null, nowMs = Date.now()): boolean {
  if (!catalog) return true;
  const updatedMs = Date.parse(catalog.updatedAt);
  if (!Number.isFinite(updatedMs)) return true;
  return nowMs - updatedMs >= HALF_MONTH_REFRESH_MS;
}

/** Pure synchronous catalog reader safe for CJS workers without SDK imports. */
export function readPersistedPricingCatalogSync(agentDir?: string): Record<string, PricingRate> {
  const catalogPath = getModelPricingCatalogPath(agentDir);
  const persisted = readPersistedCatalogFile(catalogPath);
  return {
    ...CURATED_MODEL_PRICING,
    ...(persisted?.models ?? {}),
  };
}

export function readPricingCatalogMetaSync(agentDir?: string): { updatedAt: string | null; nextUpdateAt: string | null } {
  const persisted = readPersistedCatalogFile(getModelPricingCatalogPath(agentDir));
  return {
    updatedAt: persisted?.updatedAt ?? null,
    nextUpdateAt: persisted?.nextUpdateAt ?? null,
  };
}
