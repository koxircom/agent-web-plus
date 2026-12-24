import { findBuiltinModelPricing } from "./builtin-model-pricing";
import { readModelsConfig } from "./models-config-store";

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function modelIdCandidates(modelId: string): string[] {
  const trimmed = modelId.trim();
  if (!trimmed) return [];
  const out = [trimmed];
  const slash = trimmed.lastIndexOf("/");
  if (slash >= 0 && slash < trimmed.length - 1) {
    const base = trimmed.slice(slash + 1);
    if (base && base !== trimmed) out.push(base);
  }
  return out;
}

function matchesModelId(rawId: unknown, candidates: readonly string[]): boolean {
  if (typeof rawId !== "string") return false;
  const id = rawId.trim().toLowerCase();
  if (!id) return false;
  return candidates.some((candidate) => candidate.toLowerCase() === id);
}

function readConfiguredContextWindow(modelId: string, provider?: string | null): number | undefined {
  const candidates = modelIdCandidates(modelId);
  if (candidates.length === 0) return undefined;
  try {
    const config = readModelsConfig();
    const providers = isRecord(config.providers) ? config.providers : null;
    if (!providers) return undefined;
    const preferredKey = typeof provider === "string" && provider.trim() ? provider.trim() : null;
    const ordered = [
      ...(preferredKey && preferredKey in providers ? [providers[preferredKey]] : []),
      ...Object.entries(providers).filter(([key]) => key !== preferredKey).map(([, value]) => value),
    ];
    for (const rawProvider of ordered) {
      if (!isRecord(rawProvider)) continue;
      const models = Array.isArray(rawProvider.models) ? rawProvider.models : [];
      for (const rawModel of models) {
        if (!isRecord(rawModel) || !matchesModelId(rawModel.id, candidates)) continue;
        const contextWindow = positiveNumber(rawModel.contextWindow);
        if (contextWindow !== undefined) return contextWindow;
      }
      if (isRecord(rawProvider.modelOverrides)) {
        for (const [overrideId, rawOverride] of Object.entries(rawProvider.modelOverrides)) {
          if (!matchesModelId(overrideId, candidates) || !isRecord(rawOverride)) continue;
          const contextWindow = positiveNumber(rawOverride.contextWindow);
          if (contextWindow !== undefined) return contextWindow;
        }
      }
    }
  } catch {
    // Unreadable models.json must not block read-only context display.
  }
  return undefined;
}

/** Resolve the configured/built-in context window for a Pi model without mutating config. */
export function resolveModelContextWindow(
  modelId?: string | null,
  provider?: string | null,
): number | undefined {
  const id = typeof modelId === "string" ? modelId.trim() : "";
  if (!id) return undefined;
  const configured = readConfiguredContextWindow(id, provider);
  if (configured !== undefined) return configured;
  const preferredProvider = typeof provider === "string" && provider.trim() ? provider.trim() : undefined;
  for (const candidate of modelIdCandidates(id)) {
    try {
      const builtin = findBuiltinModelPricing(candidate, preferredProvider);
      const contextWindow = positiveNumber(builtin?.contextWindow);
      if (contextWindow !== undefined) return contextWindow;
    } catch {
      // Built-in catalog unavailable: treat the window as unknown.
    }
  }
  return undefined;
}
