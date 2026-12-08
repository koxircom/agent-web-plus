import { getCachedModelNamesSnapshot } from "./models-cache";
import { readModelsConfig } from "./models-config-store";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Synchronously builds a `provider:modelId -> displayName` map for SSR shellBoot
 * so first paint displays friendly model names without waiting on `/api/models`.
 */
export function readBootstrapModelNames(modelsPath?: string): Record<string, string> {
  const names: Record<string, string> = { ...getCachedModelNamesSnapshot() };
  try {
    const config = readModelsConfig(modelsPath);
    if (!isRecord(config.providers)) return names;
    for (const [providerId, provider] of Object.entries(config.providers)) {
      if (!isRecord(provider) || !Array.isArray(provider.models)) continue;
      for (const model of provider.models) {
        if (!isRecord(model)) continue;
        const id = typeof model.id === "string" ? model.id.trim() : "";
        const displayName = typeof model.name === "string" ? model.name.trim() : "";
        if (providerId && id && displayName) {
          names[`${providerId}:${id}`] = displayName;
        }
      }
    }
  } catch {
    // Missing or unreadable models.json must never block SSR page rendering.
  }
  return names;
}
