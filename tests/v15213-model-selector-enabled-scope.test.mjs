import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { buildEngineScopedModelOptions } = await jiti.import("../lib/engine-scoped-model-options.ts");

test("v1.52.13: Pi model options never fall back to unfiltered bootstrap/cached modelNames", () => {
  const cachedNames = {
    "openai:disabled-model": "Disabled Model",
    "openai-codex:gpt-6-astra": "GPT-6 Astra",
    "antigravity-acp:gemini-4-neon": "Gemini 4 Neon",
  };
  assert.deepEqual(buildEngineScopedModelOptions("pi", [], cachedNames, null), []);
  assert.deepEqual(buildEngineScopedModelOptions("codex", [], cachedNames, null), []);
  assert.deepEqual(buildEngineScopedModelOptions("acp", [], cachedNames, null), []);

  const enabled = [
    { provider: "openai", id: "enabled-model", name: "Enabled Model" },
    { provider: "antigravity-acp", id: "gemini-4-neon", name: "Gemini 4 Neon" },
  ];
  assert.deepEqual(
    buildEngineScopedModelOptions("pi", enabled, cachedNames, null).map((o) => `${o.provider}:${o.modelId}`),
    ["openai:enabled-model"],
  );
});

test("v1.52.13: model selector only consumes enabled /api/models list and shows loading placeholder", () => {
  const scopeSrc = fs.readFileSync(path.resolve("lib/engine-scoped-model-options.ts"), "utf8");
  assert.doesNotMatch(scopeSrc, /Object\.entries\(modelNames/);
  assert.match(scopeSrc, /Never fall back to bootstrap\/cached modelNames/);
  assert.match(scopeSrc, /return \[\];/);

  const routeSrc = fs.readFileSync(path.resolve("app/api/models/route.ts"), "utf8");
  const loaderSrc = fs.readFileSync(path.resolve("lib/pi-models-loader.ts"), "utf8");
  assert.match(routeSrc, /loadPiModelsForCwd\(/);
  assert.match(loaderSrc, /resolveVisibleModels\(/);
  assert.match(loaderSrc, /settings\.getEnabledModels\(\)/);

  const selectorSrc = fs.readFileSync(path.resolve("components/ModelSelector.tsx"), "utf8");
  assert.match(selectorSrc, /loading \? "加载模型…" : t\("chat\.noAvailableModels"\)/);
});
