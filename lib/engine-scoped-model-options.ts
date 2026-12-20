export interface EngineScopedModelOption {
  provider: string;
  modelId: string;
  name: string;
}

export const ACP_MODEL_PROVIDER = "antigravity-acp";

export function buildEngineScopedModelOptions(
  executionEngine: "pi" | "codex" | "acp",
  modelList?: Array<{ provider: string; id: string; name: string }>,
  modelNames?: Record<string, string>,
  model?: { provider: string } | null,
): EngineScopedModelOption[] {
  if (executionEngine === "acp") {
    if (!modelList || modelList.length === 0) return [];
    return modelList
      .filter((m) => m.provider === ACP_MODEL_PROVIDER)
      .map((m) => ({ provider: m.provider, modelId: m.id, name: m.name }));
  }
  if (executionEngine === "codex") {
    if (!modelList || modelList.length === 0) return [];
    return modelList
      .filter((m) => m.provider !== ACP_MODEL_PROVIDER)
      .map((m) => ({ provider: m.provider, modelId: m.id, name: m.name }));
  }
  if (modelList && modelList.length > 0) {
    return modelList
      .filter((m) => m.provider !== ACP_MODEL_PROVIDER)
      .map((m) => ({ provider: m.provider, modelId: m.id, name: m.name }));
  }
  return Object.entries(modelNames ?? {})
    .map(([key, name]) => {
      const sep = key.indexOf(":");
      return {
        provider: sep > 0 ? key.slice(0, sep) : (model?.provider ?? "unknown"),
        modelId: sep > 0 ? key.slice(sep + 1) : key,
        name,
      };
    })
    .filter((option) => option.provider !== ACP_MODEL_PROVIDER);
}
