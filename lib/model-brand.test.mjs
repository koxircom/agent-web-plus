import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { resolveModelBrand, resolveProviderGroupBrand } = await jiti.import("@/lib/model-brand");
const { ModelLogo } = await jiti.import("@/components/ModelLogo");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ChatInput } = await jiti.import("@/components/ChatInput");
const { ModelSelector } = await jiti.import("@/components/ModelSelector");
const { MessageView } = await jiti.import("@/components/MessageView");
const { formatQuotaLockClock, formatQuotaLockHint, formatQuotaLockTrailing, findModelQuotaLock } = await jiti.import("@/lib/model-quota-locks");

test("resolveModelBrand prioritizes underlying model family over proxy/custom provider names", () => {
  assert.equal(resolveModelBrand({ provider: "sub2api", modelId: "gpt-6.1-sol", name: "GPT-6.1 Sol (Sub2API)" }), "openai");
  assert.equal(resolveModelBrand({ provider: "sub2api", modelId: "gpt-6-luna" }), "openai");
  assert.equal(resolveModelBrand({ provider: "sub2api", modelId: "o3-mini" }), "openai");
  assert.equal(resolveModelBrand({ provider: "sub2api_cpa", modelId: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash High (Sub2API)" }), "gemini");
  assert.equal(resolveModelBrand({ provider: "openrouter", modelId: "anthropic/claude-sonnet-4-6" }), "claude");
  assert.equal(resolveModelBrand({ provider: "openrouter", modelId: "custom-vendor", name: "Claude Opus 4.5" }), "claude");
  assert.equal(resolveModelBrand({ provider: "gateway", modelId: "deepseek/deepseek-r1" }), "deepseek");
  assert.equal(resolveModelBrand({ provider: "gateway", modelId: "qwen3-coder-plus" }), "qwen");
  assert.equal(resolveModelBrand({ provider: "gateway", modelId: "glm-5" }), "zai");
  assert.equal(resolveModelBrand({ provider: "gateway", modelId: "kimi-k2-instruct" }), "kimi");
  assert.equal(resolveModelBrand({ provider: "gateway", modelId: "minimax-m2" }), "minimax");
  assert.equal(resolveModelBrand({ provider: "gateway", modelId: "grok-4-heavy" }), "grok");
  assert.equal(resolveModelBrand({ provider: "gateway", modelId: "mistral-large-2" }), "mistral");
  assert.equal(resolveModelBrand({ provider: "gateway", modelId: "meta-llama/llama-3.3-70b" }), "meta");
  assert.equal(resolveModelBrand({ provider: "gateway", modelId: "mimo-v2-flash" }), "xiaomimimo");
  assert.equal(resolveModelBrand({ provider: "gateway", modelId: "gemma-3-27b" }), "google");
});

test("resolveModelBrand falls back cleanly to first-party providers and rejects unrelated substrings", () => {
  assert.equal(resolveModelBrand({ provider: "anthropic" }), "anthropic");
  assert.equal(resolveModelBrand({ provider: "google" }), "google");
  assert.equal(resolveModelBrand({ provider: "google-antigravity" }), "gemini");
  assert.equal(resolveModelBrand({ provider: "openai-codex" }), "openai");
  assert.equal(resolveModelBrand({ provider: "openrouter", modelId: "auto" }), "openrouter");
  assert.equal(resolveModelBrand({ provider: "google-ai-ultra" }), "google");
  assert.equal(resolveModelBrand({ provider: "meta" }), "meta");
  assert.equal(resolveModelBrand({ provider: "radius" }), "radius");
  assert.equal(resolveModelBrand({ provider: "baseten" }), "baseten");
  assert.equal(resolveModelBrand({ provider: "typesafe" }), "typesafe");
  assert.equal(resolveModelBrand({ provider: "qwen-token-plan-cn" }), "qwen");
  assert.equal(resolveModelBrand({ provider: "xiaomi-token-plan-cn" }), "xiaomimimo");
  assert.equal(resolveModelBrand({ provider: "zai-coding-cn" }), "zai");
  assert.equal(resolveModelBrand({ provider: "ant-ling" }), "antgroup");
  assert.equal(resolveModelBrand({ provider: "fixture", modelId: "hero-3" }), null);
  assert.equal(resolveModelBrand(null), null);
});

test("resolveProviderGroupBrand detects uniform proxy groups and avoids branding mixed gateways", () => {
  assert.equal(
    resolveProviderGroupBrand("sub2api", [
      { provider: "sub2api", modelId: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
      { provider: "sub2api", modelId: "gpt-6-luna", name: "GPT-6 Luna" },
    ]),
    "openai",
  );
  assert.equal(
    resolveProviderGroupBrand("sub2api_cpa", [
      { provider: "sub2api_cpa", modelId: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash High" },
    ]),
    "gemini",
  );
  assert.equal(
    resolveProviderGroupBrand("sub2api", [
      { provider: "sub2api", modelId: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
      { provider: "sub2api", modelId: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    ]),
    null,
  );
  assert.equal(resolveProviderGroupBrand("anthropic", []), "anthropic");
});

test("ModelLogo, ChatInput composer trigger, ModelSelector, and MessageView render vendor logos instead of generic chip", () => {
  const gemLogoHtml = renderToStaticMarkup(
    React.createElement(ModelLogo, { provider: "sub2api_cpa", modelId: "gemini-3.8-flash-high", size: 14 }),
  );
  assert.match(gemLogoHtml, /data-model-brand="gemini"/);
  assert.match(gemLogoHtml, /<clipPath id="awp-gem-clip-/);

  const composerGem = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        isStreaming: false,
        model: { provider: "sub2api_cpa", modelId: "gemini-3.8-flash-high" },
        modelList: [
          { provider: "sub2api_cpa", id: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash High" },
          { provider: "sub2api", id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
        ],
      }),
    ),
  );
  assert.match(composerGem, /data-model-brand="gemini"/);
  assert.doesNotMatch(composerGem, /x1="9" y1="20" x2="9" y2="23"/);

  const engineSwitcherHtml = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ModelSelector, {
        options: [{ provider: "engine", modelId: "pi", name: "Pi Agent" }],
        value: { provider: "engine", modelId: "pi" },
        onChange() {},
        showIcon: false,
      }),
    ),
  );
  assert.doesNotMatch(engineSwitcherHtml, /data-model-brand=/);

  const assistantHtml = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(MessageView, {
        message: {
          role: "assistant",
          provider: "sub2api",
          model: "gpt-6.1-sol",
          content: [{ type: "text", text: "ok" }],
        },
      }),
    ),
  );
  assert.match(assistantHtml, /data-model-brand="openai"/);
});

test("workbuddy provider brand and exhausted logo grayscale contract", () => {
  assert.equal(resolveModelBrand({ provider: "workbuddy2api" }), "workbuddy");
  assert.equal(resolveModelBrand({ provider: "workbuddy" }), "workbuddy");
  assert.equal(resolveModelBrand({ provider: "workbuddy2api", modelId: "deepseek-v4.1-flash" }), "deepseek");
  assert.equal(
    resolveProviderGroupBrand("workbuddy2api", [
      { provider: "workbuddy2api", modelId: "deepseek-v4.1-flash" },
      { provider: "workbuddy2api", modelId: "gemini-3.8-flash" },
    ]),
    "workbuddy",
  );

  const normal = renderToStaticMarkup(React.createElement(ModelLogo, {
    provider: "workbuddy2api",
    modelId: "deepseek-v4.1-flash",
    size: 14,
  }));
  assert.doesNotMatch(normal, /data-model-logo-exhausted/);
  assert.doesNotMatch(normal, /grayscale\(1\)/);

  const exhausted = renderToStaticMarkup(React.createElement(ModelLogo, {
    provider: "workbuddy2api",
    modelId: "deepseek-v4.1-flash",
    size: 14,
    exhausted: true,
  }));
  assert.match(exhausted, /data-model-brand="deepseek"/);
  assert.match(exhausted, /data-model-logo-exhausted="true"/);
  assert.match(exhausted, /filter:grayscale\(1\)/);
  assert.match(exhausted, /opacity:0\.48/);
});

test("quota lock formatting distinguishes locked vs partial and formats recovery time", () => {
  const now = new Date(2026, 11, 20, 11, 0, 0).getTime();
  const locked = {
    provider: "workbuddy2api",
    modelId: "cn:deepseek-v4.1-flash",
    rawModel: "deepseek-v4.1-flash",
    realm: "cn",
    state: "locked",
    total: 3,
    servable: 0,
    locked: 3,
    unlockAt: new Date(2026, 11, 20, 11, 10, 0).getTime(),
    fullyUnlockAt: null,
    reasonCode: 6004,
  };
  const partial = {
    ...locked,
    modelId: "deepseek-v4.1-flash",
    realm: "global",
    state: "partial",
    total: 7,
    servable: 6,
    locked: 1,
    unlockAt: new Date(2026, 11, 20, 11, 28, 0).getTime(),
  };
  assert.equal(formatQuotaLockClock(locked.unlockAt, now), "11:10");
  assert.equal(formatQuotaLockClock(new Date(2026, 11, 21, 0, 5, 0).getTime(), now), "12-21 00:05");
  assert.equal(formatQuotaLockHint(locked, now), "额度已用完 · 预计 11:10 恢复");
  assert.equal(formatQuotaLockHint(partial, now), "1/7 冷却 · 11:28 恢复");
  assert.equal(formatQuotaLockTrailing(locked, now), "已耗尽 · 11:10");
  assert.equal(formatQuotaLockTrailing(partial, now), "1/7冷却 · 11:28");
  assert.equal(findModelQuotaLock([locked, partial], "workbuddy2api", "cn:deepseek-v4.1-flash").state, "locked");
  assert.equal(findModelQuotaLock([locked, partial], "workbuddy2api", "deepseek-v4.1-flash").state, "partial");
  assert.equal(findModelQuotaLock([locked], "openai", "cn:deepseek-v4.1-flash"), null);
});

test("ChatInput.tsx itself does not need changes to render brand logos via LazyToolbarModelSelector", () => {
  const lazySrc = readFileSync(new URL("../components/chat-input/ChatInputLazyControls.tsx", import.meta.url), "utf8");
  assert.match(lazySrc, /<ModelLogo/);
  assert.doesNotMatch(lazySrc, /<rect x="4" y="4" width="16" height="16" rx="2"/);
});
