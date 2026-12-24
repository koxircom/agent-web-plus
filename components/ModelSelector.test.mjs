import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { ModelSelector, groupAndSortModelOptions } = await jiti.import("./ModelSelector.tsx");
const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");

test("groupAndSortModelOptions groups by provider and sorts deterministically regardless of input order", () => {
  const inputA = [
    { provider: "workbuddy2api", modelId: "deepseek-v4-pro", name: "Deepseek-V4-Pro" },
    { provider: "sub2api_local", modelId: "qwen4-35b", name: "Qwen4 35B Local" },
    { provider: "agx", modelId: "gemini-neon-pro", name: "Gemini Neon Pro (AGX)" },
    { provider: "google-ai-ultra", modelId: "gemini-4-neon", name: "Gemini 4 Neon" },
    { provider: "agx", modelId: "gemini-auto", name: "Gemini Auto (AGX)" },
    { provider: "google-ai-ultra", modelId: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
    { provider: "workbuddy2api", modelId: "deepseek-v4.1-flash", name: "Deepseek-V4.1-Flash" },
  ];
  const inputB = [...inputA].reverse();

  const groupedA = groupAndSortModelOptions(inputA);
  const groupedB = groupAndSortModelOptions(inputB);

  assert.deepEqual(
    groupedA.map((g) => g.provider),
    ["agx", "google-ai-ultra", "sub2api_local", "workbuddy2api"],
  );
  assert.deepEqual(groupedA, groupedB);
  assert.deepEqual(
    groupedA[0].options.map((m) => m.name),
    ["Gemini Auto (AGX)", "Gemini Neon Pro (AGX)"],
  );
  assert.deepEqual(
    groupedA[1].options.map((m) => m.name),
    ["Gemini 4 Hydrogen", "Gemini 4 Neon"],
  );
});

test("ModelSelector accepts defaultOpen/initialAnchorRect and avoids rAF polling hack in LazyToolbarModelSelector", () => {
  const selectorSrc = readFileSync(new URL("./ModelSelector.tsx", import.meta.url), "utf8");
  const lazySrc = readFileSync(new URL("./chat-input/ChatInputLazyControls.tsx", import.meta.url), "utf8");

  assert.match(selectorSrc, /defaultOpen\?:\s*boolean/);
  assert.match(selectorSrc, /initialAnchorRect\?:\s*ModelSelectorAnchorRect \| null/);
  assert.match(selectorSrc, /useState\(\(\) => Boolean\(defaultOpen && !locked\)\)/);
  assert.match(selectorSrc, /useLayoutEffect\(/);
  assert.match(selectorSrc, /groupAndSortModelOptions\(filteredOptions\)/);
  assert.match(selectorSrc, /data-model-provider-header=\{group\.provider\}/);
  assert.match(selectorSrc, /loading \? "加载模型…" : t\("chat\.noAvailableModels"\)/);
  // Single-provider real model menus must still show their group header on initial/partial load.
  assert.match(selectorSrc, /showIcon && !compactMenu && group\.provider !== "unknown"/);

  // LazyToolbarModelSelector must pass defaultOpen directly instead of 20-frame rAF + btn.click().
  assert.doesNotMatch(lazySrc, /\+\+attempts\s*<\s*20/);
  assert.doesNotMatch(lazySrc, /btn\.click\(\)/);
  assert.match(lazySrc, /defaultOpen=\{pendingOpen\}/);
  assert.match(lazySrc, /initialAnchorRect=\{pendingAnchorRect\}/);
});

test("ModelSelector renders aria-expanded=true on initial render when defaultOpen is set", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ModelSelector, {
        options: [{ provider: "agx", modelId: "gemini-auto", name: "Gemini Auto (AGX)" }],
        value: { provider: "agx", modelId: "gemini-auto" },
        onChange() {},
        defaultOpen: true,
        initialAnchorRect: { top: 400, right: 260, bottom: 432, left: 40, width: 220 },
      }),
    ),
  );

  assert.match(html, /aria-expanded="true"/);
});

test("ModelSelector grays locked model logos and exposes recovery hints while keeping partial colored", () => {
  const selectorSrc = readFileSync(new URL("./ModelSelector.tsx", import.meta.url), "utf8");
  assert.match(selectorSrc, /useModelQuotaLocks/);
  assert.match(selectorSrc, /exhausted=\{selectedExhausted\}/);
  assert.match(selectorSrc, /exhausted=\{optionExhausted\}/);
  assert.match(selectorSrc, /exhausted=\{groupExhausted\}/);
  assert.match(selectorSrc, /formatQuotaLockHint/);
  assert.match(selectorSrc, /formatQuotaLockTrailing/);

  const lockedLock = {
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
  const partialLock = {
    ...lockedLock,
    modelId: "deepseek-v4.1-flash",
    realm: "global",
    state: "partial",
    total: 7,
    servable: 6,
    locked: 1,
    unlockAt: new Date(2026, 11, 20, 11, 28, 0).getTime(),
  };
  const lockedHtml = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ModelSelector, {
        options: [{ provider: "workbuddy2api", modelId: "cn:deepseek-v4.1-flash", name: "Deepseek-V4.1-Flash" }],
        value: { provider: "workbuddy2api", modelId: "cn:deepseek-v4.1-flash" },
        onChange() {},
        quotaLocks: [lockedLock, partialLock],
      }),
    ),
  );
  assert.match(lockedHtml, /data-model-logo-exhausted="true"/);
  assert.match(lockedHtml, /filter:grayscale\(1\)/);
  assert.match(lockedHtml, /额度已用完 · 预计 (?:\d{2}-\d{2} )?\d{2}:\d{2} 恢复/);

  const partialHtml = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ModelSelector, {
        options: [{ provider: "workbuddy2api", modelId: "deepseek-v4.1-flash", name: "Deepseek-V4.1-Flash" }],
        value: { provider: "workbuddy2api", modelId: "deepseek-v4.1-flash" },
        onChange() {},
        quotaLocks: [lockedLock, partialLock],
      }),
    ),
  );
  assert.doesNotMatch(partialHtml, /data-model-logo-exhausted="true"/);
  assert.doesNotMatch(partialHtml, /额度已用完/);
});
