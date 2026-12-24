export type ModelBrand =
  | "gemini"
  | "claude"
  | "openai"
  | "google"
  | "anthropic"
  | "deepseek"
  | "qwen"
  | "zai"
  | "kimi"
  | "minimax"
  | "grok"
  | "xai"
  | "mistral"
  | "meta"
  | "cohere"
  | "perplexity"
  | "nvidia"
  | "groq"
  | "openrouter"
  | "huggingface"
  | "cerebras"
  | "cloudflare"
  | "vercel"
  | "githubcopilot"
  | "aws"
  | "azure"
  | "opencode"
  | "fireworks"
  | "together"
  | "xiaomimimo"
  | "antgroup"
  | "baseten"
  | "radius"
  | "typesafe"
  | "workbuddy";

export interface ModelBrandInput {
  provider?: string | null;
  modelId?: string | null;
  name?: string | null;
}

const PROVIDER_BRAND_MAP: Record<string, ModelBrand> = {
  anthropic: "anthropic",
  claude: "claude",
  openai: "openai",
  "openai-codex": "openai",
  google: "google",
  "google-vertex": "google",
  "google-ai-ultra": "google",
  "google-gemini-cli": "gemini",
  "google-antigravity": "gemini",
  "ant-ling": "antgroup",
  gemini: "gemini",
  deepseek: "deepseek",
  qwen: "qwen",
  "qwen-token-plan": "qwen",
  "qwen-token-plan-cn": "qwen",
  "qwen-token-plan-individual": "qwen",
  "qwen-token-plan-individual-cn": "qwen",
  dashscope: "qwen",
  alibaba: "qwen",
  zhipu: "zai",
  zai: "zai",
  "zai-coding-cn": "zai",
  "z-ai": "zai",
  kimi: "kimi",
  "kimi-coding": "kimi",
  moonshot: "kimi",
  moonshotai: "kimi",
  "moonshotai-cn": "kimi",
  minimax: "minimax",
  "minimax-cn": "minimax",
  xai: "xai",
  "x-ai": "xai",
  grok: "grok",
  mistral: "mistral",
  mistralai: "mistral",
  meta: "meta",
  "meta-llama": "meta",
  cohere: "cohere",
  perplexity: "perplexity",
  nvidia: "nvidia",
  groq: "groq",
  baseten: "baseten",
  radius: "radius",
  typesafe: "typesafe",
  openrouter: "openrouter",
  huggingface: "huggingface",
  cerebras: "cerebras",
  cloudflare: "cloudflare",
  "cloudflare-ai-gateway": "cloudflare",
  "cloudflare-workers-ai": "cloudflare",
  vercel: "vercel",
  "vercel-ai-gateway": "vercel",
  "github-copilot": "githubcopilot",
  githubcopilot: "githubcopilot",
  "amazon-bedrock": "aws",
  bedrock: "aws",
  aws: "aws",
  azure: "azure",
  "azure-openai-responses": "azure",
  opencode: "opencode",
  "opencode-go": "opencode",
  fireworks: "fireworks",
  together: "together",
  workbuddy: "workbuddy",
  workbuddy2api: "workbuddy",
  xiaomi: "xiaomimimo",
  xiaomimimo: "xiaomimimo",
  "xiaomi-token-plan-ams": "xiaomimimo",
  "xiaomi-token-plan-cn": "xiaomimimo",
  "xiaomi-token-plan-sgp": "xiaomimimo",
};

const MODEL_FAMILY_RULES: readonly [RegExp, ModelBrand][] = [
  [/gemini|antigravity/i, "gemini"],
  [/claude|(?:^|[/:._\s-])(?:sonnet|opus|haiku)(?:[-._\s]?\d|$)/i, "claude"],
  [/(?:^|[/:._\s-])(?:gpt(?:$|[-._\d])|codex|chatgpt|dall-e|whisper|sora|openai|o[134](?:$|[-._\s]))/i, "openai"],
  [/deepseek/i, "deepseek"],
  [/(?:^|[/:._\s-])(?:qwen|qwq|qvq|tongyi)/i, "qwen"],
  [/(?:^|[/:._\s-])(?:chatglm|glm(?:$|[-._\d])|zhipu|z\.?ai)/i, "zai"],
  [/kimi|moonshot/i, "kimi"],
  [/minimax|abab/i, "minimax"],
  [/(?:^|[/:._\s-])grok(?:$|[-._\d\s])/i, "grok"],
  [/mistral|mixtral|codestral|pixtral|ministral|devstral|magistral/i, "mistral"],
  [/llama|meta-llama/i, "meta"],
  [/(?:^|[/:._\s-])(?:xiaomi|xiaomimimo|mimo(?:$|[-._\d\s]))/i, "xiaomimimo"],
  [/(?:^|[/:._\s-])(?:cohere|command[-_ ]?(?:r|a|\+)|aya[-._\d])/i, "cohere"],
  [/perplexity|(?:^|[/:._\s-])sonar(?:$|[-._\s])/i, "perplexity"],
  [/nvidia|nemotron/i, "nvidia"],
  [/(?:^|[/:._\s-])(?:gemma(?:$|[-._\d\s])|imagen|veo|palm)/i, "google"],
  [/copilot/i, "githubcopilot"],
  [/(?:^|[/:._\s-])(?:amazon[.-]|bedrock|nova-(?:pro|lite|micro|premier))/i, "aws"],
];

function matchNamespacedModelProvider(modelId: string): ModelBrand | null {
  const slash = modelId.indexOf("/");
  if (slash <= 0) return null;
  const prefix = modelId.slice(0, slash).trim().toLowerCase();
  return PROVIDER_BRAND_MAP[prefix] ?? null;
}

/**
 * Resolves the vendor/model-family brand for a model option, active selection,
 * or message badge. Model ID/name takes precedence over provider so proxy or
 * gateway providers (e.g. Sub2API, OpenRouter) display each underlying model's
 * own brand logo rather than a single generic icon.
 */
export function resolveModelBrand(input?: ModelBrandInput | null): ModelBrand | null {
  if (!input) return null;
  const modelId = (input.modelId ?? "").trim();
  const name = (input.name ?? "").trim();
  const candidate = `${modelId} ${name}`.trim();

  if (candidate) {
    for (const [pattern, brand] of MODEL_FAMILY_RULES) {
      if (pattern.test(candidate)) return brand;
    }
    if (modelId) {
      const ns = matchNamespacedModelProvider(modelId);
      if (ns) return ns;
    }
  }

  const provider = (input.provider ?? "").trim().toLowerCase();
  if (!provider) return null;
  return PROVIDER_BRAND_MAP[provider] ?? null;
}

/**
 * Resolves a provider group header logo when either the provider itself is
 * a known first-party vendor or every recognized model in that group belongs
 * to the same brand family (common for dedicated Sub2API/CPA endpoints).
 */
export function resolveProviderGroupBrand(
  provider: string,
  options: readonly ModelBrandInput[],
): ModelBrand | null {
  const direct = resolveModelBrand({ provider });
  if (direct) return direct;

  let shared: ModelBrand | null = null;
  for (const option of options) {
    const brand = resolveModelBrand({
      provider: option.provider ?? provider,
      modelId: option.modelId,
      name: option.name,
    });
    if (!brand) continue;
    if (shared === null) shared = brand;
    else if (shared !== brand) return null;
  }
  return shared;
}
