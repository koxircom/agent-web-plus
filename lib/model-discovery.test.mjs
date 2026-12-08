import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject(path) {
  try {
    const { createJiti } = await import("jiti");
    return createJiti(import.meta.url).import(path);
  } catch {
    return import(path);
  }
}

const { buildModelsListUrl, parseDiscoveredModels } = await loadSubject("./model-discovery.ts");
const { resolveModelDiscoveryAuth } = await loadSubject("./model-discovery-auth.ts");

test("builds protocol-appropriate model list URLs", () => {
  assert.equal(buildModelsListUrl("https://api.example.com/v1/", "openai-completions").toString(), "https://api.example.com/v1/models");
  assert.equal(buildModelsListUrl("https://api.anthropic.com", "anthropic-messages").toString(), "https://api.anthropic.com/v1/models?limit=1000");
  assert.equal(buildModelsListUrl("https://generativelanguage.googleapis.com", "google-generative-ai").toString(), "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000");
  assert.equal(buildModelsListUrl("https://api.example.com/custom/models", "openai-responses").toString(), "https://api.example.com/custom/models");
});

test("parses OpenAI, Anthropic, Google, and string model lists", () => {
  assert.deepEqual(parseDiscoveredModels({ data: [{ id: "gpt-5" }, { id: "claude", display_name: "Claude" }] }), [
    { id: "claude", name: "Claude" },
    { id: "gpt-5" },
  ]);
  assert.deepEqual(parseDiscoveredModels({ models: [{ name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro" }] }), [
    { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
  ]);
  assert.deepEqual(parseDiscoveredModels(["zeta", "alpha", "alpha"]), [
    { id: "alpha" },
    { id: "zeta" },
  ]);
});

test("resolves environment-backed headers without an API key", async () => {
  process.env.PI_WEB_DISCOVERY_TEST_TOKEN = "resolved-token";
  try {
    const auth = await resolveModelDiscoveryAuth("pi-web-header-only-test", {
      baseUrl: "https://example.invalid/v1",
      api: "openai-completions",
      headers: { "X-Discovery-Token": "$PI_WEB_DISCOVERY_TEST_TOKEN" },
    });
    assert.equal(auth.apiKey, undefined);
    assert.deepEqual(auth.headers, { "X-Discovery-Token": "resolved-token" });
  } finally {
    delete process.env.PI_WEB_DISCOVERY_TEST_TOKEN;
  }
});

test("extracts workbuddy2api capabilities and inherits parent fields for paid_variant_of models", () => {
  const models = parseDiscoveredModels({
    data: [
      {
        id: "global:deepseek-v4.1-flash-sg",
        name: "Deepseek-V4.1-Flash（付费）",
        context_window: { default: 300000, supported: [300000, 1000000] },
        max_allowed_size: 1000000,
        paid_variant_of: "global:deepseek-v4.1-flash",
        supports_images: true,
        supports_reasoning: true,
        only_reasoning: true,
      },
      {
        id: "global:deepseek-v4.1-flash",
        name: "Deepseek-V4.1-Flash",
        context_length: 1000000,
        context_window: { default: 300000, supported: [300000, 1000000] },
        max_output_tokens: 393216,
        modalities: { input: ["text", "image"], output: ["text"] },
        reasoning: true,
        supports_images: true,
        supports_reasoning: true,
        reasoning_supported_efforts: ["low", "high", "max", "off"],
      },
      {
        id: "global:hy4flash",
        name: "Hy4 flash（付费）",
        context_window: { default: 300000, supported: [300000, 600000, 960000] },
        max_allowed_size: 1000000,
        paid_variant_of: "global:hy4flash-free",
        supports_images: true,
        supports_reasoning: true,
        only_reasoning: true,
      },
      {
        id: "global:hy4flash-free",
        name: "Hy4 flash",
        context_length: 960000,
        max_output_tokens: 64000,
        modalities: { input: ["text", "image"], output: ["text"] },
        reasoning: true,
        supports_images: true,
        supports_reasoning: true,
        supported_reasoning_levels: [{ effort: "high" }],
      },
    ],
  });

  const byId = new Map(models.map((m) => [m.id, m]));
  assert.deepEqual(byId.get("global:deepseek-v4.1-flash-sg"), {
    id: "global:deepseek-v4.1-flash-sg",
    name: "Deepseek-V4.1-Flash（付费）",
    input: ["text", "image"],
    reasoning: true,
    contextWindow: 1000000,
    maxTokens: 393216,
    compat: { supportsReasoningEffort: true },
  });
  assert.deepEqual(byId.get("global:hy4flash"), {
    id: "global:hy4flash",
    name: "Hy4 flash（付费）",
    input: ["text", "image"],
    reasoning: true,
    contextWindow: 960000,
    maxTokens: 64000,
    compat: { supportsReasoningEffort: true },
  });
});

test("extracts OpenRouter, vLLM, Gemini, and explicit text-only capabilities", () => {
  const models = parseDiscoveredModels({
    data: [
      {
        id: "openrouter/vision-model",
        architecture: { input_modalities: ["text", "image"], modality: "text+image->text" },
        context_length: 200000,
        top_provider: { max_completion_tokens: 16384 },
        capabilities: { vision: true, reasoning: true },
      },
      {
        id: "vllm/qwen3-vl",
        max_model_len: 65536,
        limit: { output: 8192 },
        capabilities: ["vision", "thinking"],
      },
      {
        id: "text-only-pro",
        modalities: { input: ["text"], output: ["text"] },
        context_length: 128000,
        max_output_tokens: 8192,
      },
    ],
  });

  const byId = new Map(models.map((m) => [m.id, m]));
  assert.deepEqual(byId.get("openrouter/vision-model"), {
    id: "openrouter/vision-model",
    input: ["text", "image"],
    reasoning: true,
    contextWindow: 200000,
    maxTokens: 16384,
  });
  assert.deepEqual(byId.get("vllm/qwen3-vl"), {
    id: "vllm/qwen3-vl",
    input: ["text", "image"],
    reasoning: true,
    contextWindow: 65536,
    maxTokens: 8192,
  });
  assert.deepEqual(byId.get("text-only-pro"), {
    id: "text-only-pro",
    input: ["text"],
    contextWindow: 128000,
    maxTokens: 8192,
  });
});

