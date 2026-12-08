export interface DiscoveredModel {
  id: string;
  name?: string;
  input?: string[];
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  compat?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeModelId(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("models/") ? trimmed.slice("models/".length) : trimmed;
}

function positiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  return undefined;
}

function hasNonEmptyList(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.some((item) => {
    if (typeof item === "string") return item.trim().length > 0;
    if (isRecord(item)) return Object.keys(item).length > 0;
    return false;
  });
}

function extractContextWindow(record: Record<string, unknown>): number | undefined {
  for (const key of [
    "context_length",
    "contextWindow",
    "max_context_window",
    "max_context_length",
    "max_model_len",
    "max_input_tokens",
    "inputTokenLimit",
  ] as const) {
    const num = positiveInt(record[key]);
    if (num !== undefined) return num;
  }

  const cw = record.context_window;
  const cwDirect = positiveInt(cw);
  if (cwDirect !== undefined) return cwDirect;
  if (isRecord(cw)) {
    if (Array.isArray(cw.supported)) {
      const candidates = cw.supported
        .map((item) => positiveInt(item))
        .filter((item): item is number => item !== undefined);
      if (candidates.length > 0) return Math.max(...candidates);
    }
    const cwDefault = positiveInt(cw.default);
    if (cwDefault !== undefined) return cwDefault;
  }

  if (isRecord(record.limit)) {
    const limitCtx = positiveInt(record.limit.context);
    if (limitCtx !== undefined) return limitCtx;
  }
  if (isRecord(record.top_provider)) {
    const topCtx = positiveInt(record.top_provider.context_length);
    if (topCtx !== undefined) return topCtx;
  }

  return positiveInt(record.max_allowed_size);
}

function extractMaxTokens(record: Record<string, unknown>): number | undefined {
  for (const key of [
    "max_output_tokens",
    "maxTokens",
    "max_completion_tokens",
    "outputTokenLimit",
  ] as const) {
    const num = positiveInt(record[key]);
    if (num !== undefined) return num;
  }
  if (isRecord(record.limit)) {
    const limitOut = positiveInt(record.limit.output);
    if (limitOut !== undefined) return limitOut;
  }
  if (isRecord(record.top_provider)) {
    const topOut = positiveInt(record.top_provider.max_completion_tokens);
    if (topOut !== undefined) return topOut;
  }
  return undefined;
}

function collectLowerStrings(value: unknown, out: string[]): boolean {
  if (!Array.isArray(value)) return false;
  let sawAny = false;
  for (const item of value) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim().toLowerCase());
      sawAny = true;
    }
  }
  return sawAny;
}

function extractInputModalities(record: Record<string, unknown>): string[] | undefined {
  const tokens: string[] = [];
  let hasExplicitModalities = false;

  if (Array.isArray(record.modalities)) {
    if (collectLowerStrings(record.modalities, tokens)) hasExplicitModalities = true;
  } else if (isRecord(record.modalities)) {
    if (collectLowerStrings(record.modalities.input, tokens)) hasExplicitModalities = true;
  }

  if (collectLowerStrings(record.input_modalities, tokens)) hasExplicitModalities = true;
  if (collectLowerStrings(record.input, tokens)) hasExplicitModalities = true;

  if (isRecord(record.architecture)) {
    if (collectLowerStrings(record.architecture.input_modalities, tokens)) {
      hasExplicitModalities = true;
    }
    const modality = cleanString(record.architecture.modality);
    if (modality) {
      const inputSide = modality.split("->")[0] ?? modality;
      for (const part of inputSide.split(/[+,/\s]+/)) {
        const token = part.trim().toLowerCase();
        if (token) {
          tokens.push(token);
          hasExplicitModalities = true;
        }
      }
    }
  }

  let hasVisionSignal =
    record.supports_images === true
    || record.supports_vision === true
    || record.vision === true
    || record.multimodal === true;

  if (isRecord(record.capabilities)) {
    const caps = record.capabilities;
    if (
      caps.vision === true
      || caps.image_input === true
      || caps.images === true
      || caps.image === true
    ) {
      hasVisionSignal = true;
    }
  } else if (Array.isArray(record.capabilities)) {
    for (const cap of record.capabilities) {
      if (typeof cap !== "string") continue;
      const lower = cap.trim().toLowerCase();
      if (
        lower === "vision"
        || lower === "image"
        || lower === "images"
        || lower === "image_input"
        || lower === "multimodal"
      ) {
        hasVisionSignal = true;
      }
    }
  }

  if (hasVisionSignal || tokens.some((token) => token === "image" || token === "vision")) {
    return ["text", "image"];
  }
  if (hasExplicitModalities || tokens.includes("text")) {
    return ["text"];
  }
  return undefined;
}

function extractReasoningAndCompat(record: Record<string, unknown>): {
  reasoning?: boolean;
  compat?: Record<string, unknown>;
} {
  const hasEffortLevels =
    hasNonEmptyList(record.reasoning_supported_efforts)
    || hasNonEmptyList(record.supported_reasoning_levels)
    || hasNonEmptyList(record.supported_efforts)
    || record.supports_reasoning_effort === true
    || record.supports_reasoning === true;

  const capabilitiesReasoning =
    (isRecord(record.capabilities) && record.capabilities.reasoning === true)
    || (Array.isArray(record.capabilities) && record.capabilities.some((cap) => {
      if (typeof cap !== "string") return false;
      const lower = cap.trim().toLowerCase();
      return lower === "reasoning" || lower === "thinking";
    }));

  const hasReasoning =
    record.reasoning === true
    || record.supports_reasoning === true
    || record.only_reasoning === true
    || capabilitiesReasoning
    || hasEffortLevels;

  const result: { reasoning?: boolean; compat?: Record<string, unknown> } = {};
  if (hasReasoning) result.reasoning = true;
  if (hasEffortLevels) result.compat = { supportsReasoningEffort: true };
  return result;
}

function extractParentRef(record: Record<string, unknown>): string | undefined {
  const raw = cleanString(record.paid_variant_of) ?? cleanString(record.base_model);
  if (!raw) return undefined;
  const normalized = normalizeModelId(raw);
  return normalized || undefined;
}

interface ParsedEntry {
  model: DiscoveredModel;
  parentRef?: string;
}

function modelFromValue(value: unknown): ParsedEntry | null {
  if (typeof value === "string") {
    const id = value.trim();
    return id ? { model: { id } } : null;
  }
  if (!isRecord(value)) return null;

  const rawId = cleanString(value.id) ?? cleanString(value.model) ?? cleanString(value.name);
  if (!rawId) return null;
  const id = normalizeModelId(rawId);
  if (!id) return null;
  const name = cleanString(value.display_name)
    ?? cleanString(value.displayName)
    ?? (cleanString(value.id) || cleanString(value.model) ? cleanString(value.name) : undefined);

  const model: DiscoveredModel = name && name !== id ? { id, name } : { id };

  const input = extractInputModalities(value);
  if (input) model.input = input;

  const { reasoning, compat } = extractReasoningAndCompat(value);
  if (reasoning !== undefined) model.reasoning = reasoning;

  const contextWindow = extractContextWindow(value);
  if (contextWindow !== undefined) model.contextWindow = contextWindow;

  const maxTokens = extractMaxTokens(value);
  if (maxTokens !== undefined) model.maxTokens = maxTokens;

  if (compat) model.compat = compat;

  return { model, parentRef: extractParentRef(value) };
}

function listFromResponse(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return [];
  for (const key of ["data", "models", "results", "items"]) {
    const candidate = value[key];
    if (Array.isArray(candidate)) return candidate;
    if (isRecord(candidate)) return Object.values(candidate);
  }
  return [];
}

function resolveParent(
  byId: ReadonlyMap<string, DiscoveredModel>,
  childId: string,
  parentRef: string,
): DiscoveredModel | undefined {
  const direct = byId.get(parentRef);
  if (direct && direct.id !== childId) return direct;

  if (!parentRef.includes(":") && childId.includes(":")) {
    const realm = childId.slice(0, childId.indexOf(":"));
    const withRealm = byId.get(`${realm}:${parentRef}`);
    if (withRealm && withRealm.id !== childId) return withRealm;
  }

  if (parentRef.includes(":")) {
    const bare = parentRef.slice(parentRef.indexOf(":") + 1);
    const bareMatch = byId.get(bare);
    if (bareMatch && bareMatch.id !== childId) return bareMatch;
  }

  return undefined;
}

export function parseDiscoveredModels(value: unknown): DiscoveredModel[] {
  const seen = new Set<string>();
  const entries: ParsedEntry[] = [];
  const byId = new Map<string, DiscoveredModel>();

  for (const item of listFromResponse(value)) {
    const parsed = modelFromValue(item);
    if (!parsed || seen.has(parsed.model.id)) continue;
    seen.add(parsed.model.id);
    entries.push(parsed);
    byId.set(parsed.model.id, parsed.model);
  }

  for (const { model, parentRef } of entries) {
    if (!parentRef) continue;
    const parent = resolveParent(byId, model.id, parentRef);
    if (!parent) continue;

    if (!model.input && parent.input) model.input = [...parent.input];
    if (model.reasoning === undefined && parent.reasoning !== undefined) {
      model.reasoning = parent.reasoning;
    }
    if (model.contextWindow === undefined && parent.contextWindow !== undefined) {
      model.contextWindow = parent.contextWindow;
    }
    if (model.maxTokens === undefined && parent.maxTokens !== undefined) {
      model.maxTokens = parent.maxTokens;
    }
    if (!model.compat && parent.compat) {
      model.compat = { ...parent.compat };
    }
  }

  return entries
    .map((entry) => entry.model)
    .sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id, undefined, {
      numeric: true,
      sensitivity: "base",
    }));
}

export function buildModelsListUrl(baseUrl: string, api: string): URL {
  const url = new URL(baseUrl.trim());
  const trimmedPath = url.pathname.replace(/\/+$/, "");

  if (!/\/models$/i.test(trimmedPath)) {
    let path = trimmedPath;
    if (api === "anthropic-messages" && !/\/v\d+(?:beta)?$/i.test(path)) path += "/v1";
    if (api === "google-generative-ai" && !/\/v\d+(?:beta)?$/i.test(path)) path += "/v1beta";
    url.pathname = `${path}/models`.replace(/\/+/g, "/");
  }

  if (api === "anthropic-messages" && !url.searchParams.has("limit")) {
    url.searchParams.set("limit", "1000");
  }
  if (api === "google-generative-ai" && !url.searchParams.has("pageSize")) {
    url.searchParams.set("pageSize", "1000");
  }
  return url;
}
