import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import mutex from "./agent-state-mutex.cjs";
import { findBuiltinModelPricing, loadBuiltinModelCatalog } from "./builtin-model-pricing";
import { parseJsonc } from "./jsonc";
import { flattenModelsDevCatalog, recommendModelCatalogPreset } from "./model-catalog";
import { isModelNetworkDisabled, shareModelCatalogRefresh } from "./model-catalog-refresh";
import { invalidateModelsCache } from "./models-cache";
import {
  HALF_MONTH_REFRESH_MS,
  getModelPricingCatalogPath,
  isPricingCatalogDue,
  readPersistedCatalogFile,
  readPricingCatalogMetaSync,
  type PersistedPricingCatalog,
} from "./pricing-catalog-store";
import {
  CURATED_MODEL_PRICING,
  isExplicitFreeModel,
  isPositivePricingRate,
  resolvePricingRateFromMap,
  type PricingRate,
} from "./token-cost-pricing";

export {
  HALF_MONTH_REFRESH_MS,
  getModelPricingCatalogPath,
  isPricingCatalogDue,
  readPricingCatalogMetaSync,
  type PersistedPricingCatalog,
};

const MODELS_DEV_URL = "https://models.dev/api.json";
const FETCH_TIMEOUT_MS = 15_000;
const SCHEDULER_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface SyncPricingOptions {
  agentDir?: string;
  force?: boolean;
  updateModelsJson?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface SyncPricingResult {
  updated: boolean;
  modelsCount: number;
  modelsJsonUpdated: number;
  updatedAt: string;
  nextUpdateAt: string;
  remoteFetched: boolean;
}

declare global {
  var __piPricingSyncInFlight: Promise<SyncPricingResult> | undefined;
  var __piHalfMonthlyPricingTimer: ReturnType<typeof setInterval> | undefined;
}

function isValidNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

export function readPersistedPricingCatalogSync(agentDir?: string): Record<string, PricingRate> {
  const catalogPath = getModelPricingCatalogPath(agentDir ?? getAgentDir());
  const persisted = readPersistedCatalogFile(catalogPath);
  if (isPricingCatalogDue(persisted) && !agentDir && !isModelNetworkDisabled()) {
    // Non-blocking half-monthly background refresh when overdue.
    void syncModelPricingCatalog({ force: false }).catch(() => {});
  }
  return {
    ...CURATED_MODEL_PRICING,
    ...(persisted?.models ?? {}),
  };
}

function writeJsonAtomic(filePath: string, data: unknown, options?: { privateMode?: boolean }): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
  const content = JSON.stringify(data, null, 2) + "\n";
  if (options?.privateMode) {
    fs.writeFileSync(tmpPath, content, { encoding: "utf-8", mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch {}
  } else {
    fs.writeFileSync(tmpPath, content, "utf-8");
    fs.renameSync(tmpPath, filePath);
  }
}

function sanitizeCost(raw: unknown): PricingRate | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (!isValidNumber(c.input) || !isValidNumber(c.output)) return null;
  return {
    input: c.input,
    output: c.output,
    cacheRead: isValidNumber(c.cacheRead) ? c.cacheRead : 0,
    cacheWrite: isValidNumber(c.cacheWrite) ? c.cacheWrite : 0,
  };
}

export async function syncModelPricingCatalog(options: SyncPricingOptions = {}): Promise<SyncPricingResult> {
  if (!options.agentDir && !options.fetchImpl && globalThis.__piPricingSyncInFlight) {
    return globalThis.__piPricingSyncInFlight;
  }

  const run = async (): Promise<SyncPricingResult> => {
    const nowMs = (options.now ?? Date.now)();
    const agentDir = options.agentDir ?? getAgentDir();
    const catalogPath = getModelPricingCatalogPath(agentDir);
    const existing = readPersistedCatalogFile(catalogPath);

    if (!options.force && existing && !isPricingCatalogDue(existing, nowMs)) {
      return {
        updated: false,
        modelsCount: Object.keys(existing.models).length,
        modelsJsonUpdated: 0,
        updatedAt: existing.updatedAt,
        nextUpdateAt: existing.nextUpdateAt,
        remoteFetched: false,
      };
    }

    const models: Record<string, PricingRate> = { ...CURATED_MODEL_PRICING };

    // 1. Merge @earendil-works/pi-ai built-in catalog
    try {
      for (const rec of loadBuiltinModelCatalog()) {
        if (!models[rec.id] || !isPositivePricingRate(models[rec.id])) {
          models[rec.id] = {
            input: rec.cost.input,
            output: rec.cost.output,
            cacheRead: rec.cost.cacheRead,
            cacheWrite: rec.cost.cacheWrite,
            provider: rec.provider,
            modelId: rec.id,
            source: "pi-sdk",
            tiered: Boolean(rec.cost.tiers?.length),
          };
        }
      }
    } catch {
      // Ignore if builtin data dir is unavailable in isolated test runners.
    }

    // 2. Fetch models.dev/api.json (official live rates) unless PI_OFFLINE
    let remoteEntries: ReturnType<typeof flattenModelsDevCatalog> = [];
    let remoteFetched = false;
    if (!isModelNetworkDisabled()) {
      try {
        const doFetch = options.fetchImpl ?? fetch;
        const response = await doFetch(MODELS_DEV_URL, {
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (response.ok) {
          remoteEntries = flattenModelsDevCatalog(await response.json());
          remoteFetched = remoteEntries.length > 0;
        }
      } catch {
        // Network failure degrades cleanly to builtin + curated rates.
      }
      if (!options.agentDir) {
        try { await shareModelCatalogRefresh(); } catch { /* ignore */ }
      }
    }

    if (remoteEntries.length > 0) {
      for (const entry of remoteEntries) {
        if (
          isValidNumber(entry.cost.input)
          && isValidNumber(entry.cost.output)
          && (entry.cost.input > 0 || entry.cost.output > 0)
        ) {
          const shortId = entry.id.includes("/") ? entry.id.slice(entry.id.lastIndexOf("/") + 1) : entry.id;
          const rate: PricingRate = {
            input: entry.cost.input,
            output: entry.cost.output,
            cacheRead: isValidNumber(entry.cost.cacheRead) ? entry.cost.cacheRead : 0,
            cacheWrite: isValidNumber(entry.cost.cacheWrite) ? entry.cost.cacheWrite : 0,
            provider: entry.providerId,
            modelId: shortId,
            source: "models.dev",
          };
          if (!models[shortId] || models[shortId].source !== "manual") {
            models[shortId] = rate;
          }
        }
      }
    }

    // 3. Reconcile models.json: preserve manual non-zero prices and backfill missing/zero prices for paid models
    const modelsJsonPath = path.join(agentDir, "models.json");
    let modelsJsonUpdated = 0;
    if (fs.existsSync(modelsJsonPath)) {
      const { withAgentStateLockSync } = mutex as { withAgentStateLockSync<T>(dir: string, fn: () => T): T };
      try {
        withAgentStateLockSync(agentDir, () => {
          if (!fs.existsSync(modelsJsonPath)) return;
          const rawText = fs.readFileSync(modelsJsonPath, "utf-8");
          const modelsDoc = parseJsonc(rawText) as {
            providers?: Record<string, {
              baseUrl?: string;
              models?: Array<Record<string, unknown>>;
              modelOverrides?: Record<string, Record<string, unknown>>;
            }>;
          };
          const providers = modelsDoc?.providers && typeof modelsDoc.providers === "object" ? modelsDoc.providers : {};
          let docModified = false;

          for (const [providerId, providerCfg] of Object.entries(providers)) {
            if (!providerCfg || typeof providerCfg !== "object") continue;
            const baseUrl = typeof providerCfg.baseUrl === "string" ? providerCfg.baseUrl : "";
            const list = Array.isArray(providerCfg.models) ? providerCfg.models : [];

            for (const modelEntry of list) {
              if (!modelEntry || typeof modelEntry !== "object") continue;
              const modelId = typeof modelEntry.id === "string" ? modelEntry.id.trim() : "";
              if (!modelId) continue;

              const existingCost = sanitizeCost(modelEntry.cost);
              if (existingCost && isPositivePricingRate(existingCost)) {
                models[`${providerId}/${modelId}`] = { ...existingCost, provider: providerId, modelId, source: "manual" };
                models[modelId] = { ...existingCost, provider: providerId, modelId, source: "manual" };
                continue;
              }

              if (isExplicitFreeModel(modelId, providerId)) {
                const freeEntry = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, provider: providerId, modelId, source: "manual" as const };
                models[`${providerId}/${modelId}`] = freeEntry;
                // Only write bare modelId as free when the model id itself is explicitly free
                // (never let a local provider like ollama/sub2api_local zero out a cloud model's bare key).
                if (isExplicitFreeModel(modelId)) {
                  models[modelId] = freeEntry;
                }
                continue;
              }

              // Look up official price from models.dev -> builtin -> curated
              let resolved: PricingRate | null = null;
              if (remoteEntries.length > 0) {
                const rec = recommendModelCatalogPreset(remoteEntries, modelId, providerId, baseUrl);
                if (rec.price.status === "reliable" && isPositivePricingRate(rec.price.cost)) {
                  resolved = { ...rec.price.cost, provider: providerId, modelId, source: "models.dev" };
                }
              }
              if (!resolved) {
                const builtin = findBuiltinModelPricing(modelId, providerId);
                if (builtin && isPositivePricingRate(builtin.cost)) {
                  resolved = { ...builtin.cost, provider: providerId, modelId, source: "pi-sdk" };
                }
              }
              if (!resolved) {
                resolved = resolvePricingRateFromMap(models, modelId, providerId);
              }

              if (resolved && isPositivePricingRate(resolved)) {
                models[`${providerId}/${modelId}`] = { ...resolved, provider: providerId, modelId };
                models[modelId] = { ...resolved, provider: providerId, modelId };
                if (options.updateModelsJson !== false) {
                  modelEntry.cost = {
                    input: resolved.input,
                    output: resolved.output,
                    cacheRead: resolved.cacheRead,
                    cacheWrite: resolved.cacheWrite,
                  };
                  docModified = true;
                  modelsJsonUpdated += 1;
                }
              }
            }

            const overrides = providerCfg.modelOverrides && typeof providerCfg.modelOverrides === "object"
              ? providerCfg.modelOverrides
              : {};
            for (const [modelId, ov] of Object.entries(overrides)) {
              const ovCost = ov && typeof ov === "object" ? sanitizeCost(ov.cost) : null;
              if (ovCost && isPositivePricingRate(ovCost)) {
                models[`${providerId}/${modelId}`] = { ...ovCost, provider: providerId, modelId, source: "manual" };
                models[modelId] = { ...ovCost, provider: providerId, modelId, source: "manual" };
              }
            }
          }

          if (docModified) {
            const backupPath = `${modelsJsonPath}.bak-before-pricing`;
            if (!fs.existsSync(backupPath)) {
              fs.writeFileSync(backupPath, rawText, { encoding: "utf-8", mode: 0o600 });
              try { fs.chmodSync(backupPath, 0o600); } catch {}
            }
            writeJsonAtomic(modelsJsonPath, modelsDoc, { privateMode: true });
            if (!options.agentDir) invalidateModelsCache();
          }
        });
      } catch {
        // Keep existing models.json intact on parse/write error.
      }
    }

    const updatedAt = new Date(nowMs).toISOString();
    const nextUpdateAt = new Date(nowMs + HALF_MONTH_REFRESH_MS).toISOString();
    const payload: PersistedPricingCatalog = {
      version: 1,
      updatedAt,
      nextUpdateAt,
      source: remoteFetched ? "models.dev+pi-sdk+curated" : "pi-sdk+curated",
      models,
    };
    writeJsonAtomic(catalogPath, payload);
    const stat = fs.statSync(catalogPath);
    globalThis.__piPricingCatalogMemCache = { path: catalogPath, mtimeMs: stat.mtimeMs, catalog: payload };

    return {
      updated: true,
      modelsCount: Object.keys(models).length,
      modelsJsonUpdated,
      updatedAt,
      nextUpdateAt,
      remoteFetched,
    };
  };

  if (!options.agentDir && !options.fetchImpl) {
    const p = run().finally(() => {
      globalThis.__piPricingSyncInFlight = undefined;
    });
    globalThis.__piPricingSyncInFlight = p;
    return p;
  }
  return run();
}

export function ensureHalfMonthlyPricingScheduler(): void {
  if (typeof globalThis === "undefined") return;
  const catalogPath = getModelPricingCatalogPath();
  const persisted = readPersistedCatalogFile(catalogPath);
  if (isPricingCatalogDue(persisted) && !isModelNetworkDisabled()) {
    void syncModelPricingCatalog({ force: false }).catch(() => {});
  }
  if (!globalThis.__piHalfMonthlyPricingTimer) {
    const timer = setInterval(() => {
      const current = readPersistedCatalogFile(getModelPricingCatalogPath());
      if (isPricingCatalogDue(current) && !isModelNetworkDisabled()) {
        void syncModelPricingCatalog({ force: false }).catch(() => {});
      }
    }, SCHEDULER_CHECK_INTERVAL_MS);
    if (typeof timer.unref === "function") timer.unref();
    globalThis.__piHalfMonthlyPricingTimer = timer;
  }
}
