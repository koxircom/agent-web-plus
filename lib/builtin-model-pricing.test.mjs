import test from "node:test";
import assert from "node:assert/strict";
import { findBuiltinModelPricing } from "./builtin-model-pricing.ts";

test("findBuiltinModelPricing resolves exact models with >272K tiers and gemini pricing", () => {
  const sol = findBuiltinModelPricing("gpt-6.1-sol", "sub2api");
  assert.ok(sol);
  assert.equal(sol.provider, "openai-codex");
  assert.equal(sol.matchedBy, "exact");
  assert.equal(sol.cost.input, 2);
  assert.equal(sol.cost.output, 10);
  assert.equal(sol.cost.cacheRead, 0.1);
  assert.equal(sol.cost.cacheWrite, 2.5);
  assert.equal(Array.isArray(sol.cost.tiers), true);
  assert.equal(sol.cost.tiers[0].inputTokensAbove, 272000);
  assert.equal(sol.cost.tiers[0].input, 4);

  const hydrogen = findBuiltinModelPricing("gemini-4-hydrogen");
  assert.ok(hydrogen);
  assert.equal(hydrogen.cost.input, 1.5);
  assert.equal(hydrogen.cost.output, 7.5);
  assert.equal(hydrogen.cost.cacheRead, 0.075);
});

test("findBuiltinModelPricing normalizes provider prefixes and effort suffixes", () => {
  const flashHigh = findBuiltinModelPricing("gemini-3.8-flash-high", "sub2api_cpa");
  assert.ok(flashHigh);
  assert.equal(flashHigh.modelId, "gemini-3.8-flash");
  assert.equal(flashHigh.matchedBy, "alias");
  assert.equal(flashHigh.cost.input, 0.75);
  assert.equal(flashHigh.cost.output, 3.75);
  assert.equal(flashHigh.cost.cacheRead, 0.075);

  const prefixed = findBuiltinModelPricing("sub2api/gpt-6.1-terra");
  assert.ok(prefixed);
  assert.equal(prefixed.modelId, "gpt-6.1-terra");
  assert.equal(prefixed.matchedBy, "alias");
  assert.equal(prefixed.cost.input, 1);
});
