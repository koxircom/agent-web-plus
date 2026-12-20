export interface PricingRate {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  free?: boolean;
  source?: string;
  provider?: string;
  modelId?: string;
  tiered?: boolean;
}

export interface TokenCountsLike {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/**
 * Curated 2026 reference API rates (USD per 1M tokens) for models configured in
 * AWP providers (`workbuddy2api`, `amd-tokenfactory`, `sub2api`, `google-ai-ultra`,
 * `openai-codex`, etc.) when neither provider response nor models.dev supplies one.
 */
export const CURATED_MODEL_PRICING: Readonly<Record<string, PricingRate>> = {
  "gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-4-argon": { input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "gemini-4-neon": { input: 3.0, output: 15.0, cacheRead: 0.15, cacheWrite: 0, source: "curated" },
  "gemini-4-carbon": { input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "gemini-3.8-flash-high": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-3.8-flash": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-2.0-flash": { input: 0.1, output: 0.4, cacheRead: 0.025, cacheWrite: 0.025, source: "curated" },
  "gemini-1.5-pro": { input: 1.25, output: 5.0, cacheRead: 0.3125, cacheWrite: 0.3125, source: "curated" },
  "deepseek-v4.1-flash": { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0, source: "curated" },
  "deepseek-v4.1-flash-sg": { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0, source: "curated" },
  "deepseek-v4-flash": { input: 0.27, output: 1.1, cacheRead: 0.006, cacheWrite: 0, source: "curated" },
  "deepseek-flash": { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0, source: "curated" },
  "deepseek-v4-pro": { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0, source: "curated" },
  "gpt-6.3-astra": { input: 8.0, output: 40.0, cacheRead: 0.4, cacheWrite: 10.0, source: "curated" },
  "gpt-6.2-astra": { input: 8.0, output: 40.0, cacheRead: 0.4, cacheWrite: 10.0, source: "curated" },
  "gpt-6.2-sol": { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "gpt-6.1-sol": { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "gpt-6.1-terra": { input: 1.0, output: 5.0, cacheRead: 0.05, cacheWrite: 1.25, source: "curated" },
  "gpt-6-astra": { input: 10.0, output: 50.0, cacheRead: 1.0, cacheWrite: 12.5, source: "curated" },
  "gpt-6-sol": { input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 2.5, source: "curated" },
  "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, source: "curated" },
  "gpt-5.6-sol": { input: 4.0, output: 20.0, cacheRead: 0.4, cacheWrite: 5.0, source: "curated" },
  "gpt-5.6-terra": { input: 2.0, output: 12.0, cacheRead: 0.2, cacheWrite: 2.5, source: "curated" },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25, source: "curated" },
  "max-model": { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "glm-5.4": { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0, source: "curated" },
  "glm-5.3": { input: 1.0, output: 3.2, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "glm-5.3-flash": { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0, source: "curated" },
  "kimi-k3.1-pro": { input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "kimi-k3.1-pro-highspeed": { input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "kimi-k3": { input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 0, source: "curated" },
  "minimax-m4": { input: 0.8, output: 3.1, cacheRead: 0.055, cacheWrite: 0, source: "curated" },
  "minimax-m3.1-flash": { input: 0.15, output: 0.6, cacheRead: 0.015, cacheWrite: 0, source: "curated" },
  "grok-4.7": { input: 2.0, output: 6.0, cacheRead: 0.5, cacheWrite: 0, source: "curated" },
  "step-5": { input: 1.0, output: 2.7, cacheRead: 0.1, cacheWrite: 0, source: "curated" },
  "hy4std": { input: 0.834, output: 2.5, cacheRead: 0.042, cacheWrite: 0, source: "curated" },
  "hy4flash": { input: 0.07, output: 0.281, cacheRead: 0.003, cacheWrite: 0, source: "curated" },
  "hy4-flash": { input: 0.07, output: 0.281, cacheRead: 0.003, cacheWrite: 0, source: "curated" },
  "hy4flash-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "gemma-4-31b-it": { input: 0.13, output: 0.38, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "inkling-2-mini": { input: 0.08, output: 0.32, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "mimo-v2.6-flash": { input: 0.14, output: 0.28, cacheRead: 0.003, cacheWrite: 0, source: "curated" },
  "qwen3.8-27b": { input: 0.4, output: 1.2, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "qwen3.8-flash-next": { input: 0.15, output: 0.47, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "qwen4-35b-a3b": { input: 0.06, output: 0.36, cacheRead: 0.003, cacheWrite: 0, source: "curated" },
  "minicpm5-2b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "minicpm-v-4.7-1b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "minicpm-v-4.7-35b-a3b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
};

const SUFFIX_RE = /-(?:xhigh|minimal|thinking|medium|high|low|fast|sg)$/i;

export function isPositivePricingRate(rate: PricingRate | null | undefined): rate is PricingRate {
  if (!rate) return false;
  return rate.input > 0 || rate.output > 0 || rate.cacheRead > 0 || rate.cacheWrite > 0;
}

export function isExplicitFreeModel(modelId?: string | null, provider?: string | null): boolean {
  const p = (provider ?? "").trim().toLowerCase();
  if (p === "sub2api_local" || p === "local" || p === "ollama") return true;
  const m = (modelId ?? "").trim().toLowerCase();
  return m.endsWith("-free") || m.endsWith(":free");
}

function candidateModelKeys(modelId: string, provider?: string | null): string[] {
  const raw = modelId.trim();
  if (!raw) return [];
  const lower = raw.toLowerCase();
  const base = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
  const baseLower = base.toLowerCase();
  const prov = (provider ?? "").trim();
  const provLower = prov.toLowerCase();
  const keys: string[] = [];
  const push = (k: string) => {
    if (k && !keys.includes(k)) keys.push(k);
  };
  if (prov) push(`${prov}/${base}`);
  if (provLower) push(`${provLower}/${baseLower}`);
  push(raw);
  push(lower);
  push(base);
  push(baseLower);

  let cur = baseLower;
  for (let i = 0; i < 3; i += 1) {
    const next = cur.replace(SUFFIX_RE, "");
    if (!next || next === cur) break;
    push(next);
    cur = next;
  }
  return keys;
}

function normalizeRate(raw: unknown): PricingRate | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const input = r.input;
  const output = r.output;
  const cacheRead = r.cacheRead ?? 0;
  const cacheWrite = r.cacheWrite ?? 0;
  if (
    typeof input !== "number" || !Number.isFinite(input) || input < 0
    || typeof output !== "number" || !Number.isFinite(output) || output < 0
    || typeof cacheRead !== "number" || !Number.isFinite(cacheRead) || cacheRead < 0
    || typeof cacheWrite !== "number" || !Number.isFinite(cacheWrite) || cacheWrite < 0
  ) {
    return null;
  }
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(typeof r.free === "boolean" ? { free: r.free } : {}),
    ...(typeof r.source === "string" ? { source: r.source } : {}),
    ...(typeof r.provider === "string" ? { provider: r.provider } : {}),
    ...(typeof r.modelId === "string" ? { modelId: r.modelId } : {}),
    ...(typeof r.tiered === "boolean" ? { tiered: r.tiered } : {}),
  };
}

export function resolvePricingRateFromMap(
  modelsMap: Readonly<Record<string, PricingRate | undefined>> | null | undefined,
  modelId?: string | null,
  provider?: string | null,
): PricingRate | null {
  const id = typeof modelId === "string" ? modelId.trim() : "";
  if (!id) return null;
  if (isExplicitFreeModel(id, provider)) {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" };
  }

  const keys = candidateModelKeys(id, provider);
  if (modelsMap && typeof modelsMap === "object") {
    const lowerIndex = new Map<string, PricingRate>();
    for (const [k, v] of Object.entries(modelsMap)) {
      const rate = normalizeRate(v);
      if (rate) lowerIndex.set(k.toLowerCase(), rate);
    }
    for (const key of keys) {
      const direct = normalizeRate(modelsMap[key]) ?? lowerIndex.get(key.toLowerCase()) ?? null;
      if (direct && (Boolean(direct.free) || isPositivePricingRate(direct))) return direct;
    }
  }

  for (const key of keys) {
    const curated = CURATED_MODEL_PRICING[key.toLowerCase()];
    if (curated) return curated;
  }
  return null;
}

export function calculateTokenCostUsd(
  tokens: TokenCountsLike | null | undefined,
  rate: PricingRate | null | undefined,
): number | null {
  if (!tokens || !rate) return null;
  const input = typeof tokens.input === "number" && Number.isFinite(tokens.input) && tokens.input >= 0 ? tokens.input : 0;
  const output = typeof tokens.output === "number" && Number.isFinite(tokens.output) && tokens.output >= 0 ? tokens.output : 0;
  const cacheRead = typeof tokens.cacheRead === "number" && Number.isFinite(tokens.cacheRead) && tokens.cacheRead >= 0 ? tokens.cacheRead : 0;
  const cacheWrite = typeof tokens.cacheWrite === "number" && Number.isFinite(tokens.cacheWrite) && tokens.cacheWrite >= 0 ? tokens.cacheWrite : 0;
  const total = (
    input * rate.input
    + output * rate.output
    + cacheRead * rate.cacheRead
    + cacheWrite * rate.cacheWrite
  ) / 1_000_000;
  return Number.isFinite(total) && total >= 0 ? total : null;
}
