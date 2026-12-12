import { useEffect, useState } from "react";
import {
  CURATED_MODEL_PRICING,
  resolvePricingRateFromMap,
  type PricingRate,
} from "./token-cost-pricing";

type PricingMap = Record<string, PricingRate>;

let cachedRates: PricingMap = { ...CURATED_MODEL_PRICING };
let lastFetchedAt = 0;
let inFlightFetch: Promise<PricingMap> | null = null;
const listeners = new Set<(rates: PricingMap) => void>();
const CLIENT_CACHE_TTL_MS = 15 * 60 * 1000;

async function fetchPricingRates(): Promise<PricingMap> {
  if (typeof window === "undefined" || typeof fetch !== "function") return cachedRates;
  if (inFlightFetch) return inFlightFetch;
  inFlightFetch = fetch("/api/usage/pricing", { cache: "no-store", headers: { Accept: "application/json" } })
    .then(async (res) => {
      if (!res.ok) return cachedRates;
      const data = await res.json().catch(() => null) as { models?: Record<string, PricingRate> } | null;
      if (data?.models && typeof data.models === "object") {
        cachedRates = { ...CURATED_MODEL_PRICING, ...data.models };
        lastFetchedAt = Date.now();
        for (const listener of listeners) listener(cachedRates);
      }
      return cachedRates;
    })
    .catch(() => cachedRates)
    .finally(() => {
      inFlightFetch = null;
    });
  return inFlightFetch;
}

export function useUsagePricingRates(): PricingMap {
  const [rates, setRates] = useState<PricingMap>(cachedRates);

  useEffect(() => {
    listeners.add(setRates);
    if (Date.now() - lastFetchedAt > CLIENT_CACHE_TTL_MS) {
      void fetchPricingRates();
    }
    return () => {
      listeners.delete(setRates);
    };
  }, []);

  return rates;
}

export function createPricingRateResolver(rates: PricingMap | null | undefined) {
  const map = rates ?? cachedRates;
  return (modelId?: string | null, provider?: string | null): PricingRate | null =>
    resolvePricingRateFromMap(map, modelId, provider);
}
