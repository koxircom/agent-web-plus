import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});

const {
  HALF_MONTH_REFRESH_MS,
  syncModelPricingCatalog,
  readPersistedPricingCatalogSync,
  getModelPricingCatalogPath,
} = await jiti.import("./model-pricing-sync.ts");

const {
  calculateTokenCostUsd,
  resolvePricingRateFromMap,
} = await jiti.import("./token-cost-pricing.ts");

test("half-monthly sync updates zero/null models in models.json, preserves manual & free, and respects 15-day cadence", async () => {
  assert.equal(HALF_MONTH_REFRESH_MS, 15 * 24 * 60 * 60 * 1000);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pricing-sync-test-"));
  try {
    const modelsJsonPath = path.join(tmpDir, "models.json");
    fs.writeFileSync(modelsJsonPath, JSON.stringify({
      providers: {
        workbuddy2api: {
          models: [
            { id: "gemini-4-hydrogen", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
            { id: "hy4flash-free", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
            { id: "custom-paid", cost: { input: 9.5, output: 19.0, cacheRead: 0.9, cacheWrite: 0 } },
          ],
        },
        sub2api: {
          models: [{ id: "gpt-6.1-sol" }],
        },
        sub2api_local: {
          models: [{ id: "qwen4-35b", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
        },
      },
    }, null, 2));

    let nowMs = 1_797_000_000_000;
    let fetchCalls = 0;
    const mockFetch = async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify({
        google: {
          id: "google",
          name: "Google",
          models: {
            "gemini-4-hydrogen": { id: "gemini-4-hydrogen", cost: { input: 1.5, output: 7.5, cache_read: 0.075 } },
          },
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    };

    const r1 = await syncModelPricingCatalog({ agentDir: tmpDir, fetchImpl: mockFetch, now: () => nowMs });
    assert.equal(r1.updated, true);
    assert.equal(r1.remoteFetched, true);
    assert.equal(fetchCalls, 1);
    assert.equal(r1.modelsJsonUpdated, 2); // gemini-4-hydrogen + gpt-6.1-sol

    const savedModels = JSON.parse(fs.readFileSync(modelsJsonPath, "utf-8"));
    assert.equal(savedModels.providers.workbuddy2api.models[0].cost.input, 1.5);
    assert.equal(savedModels.providers.workbuddy2api.models[0].cost.output, 7.5);
    assert.equal(savedModels.providers.workbuddy2api.models[1].cost.input, 0); // hy4flash-free stays 0
    assert.equal(savedModels.providers.workbuddy2api.models[2].cost.input, 9.5); // manual preserved
    assert.equal(savedModels.providers.sub2api.models[0].cost.input, 2); // gpt-6.1-sol backfilled
    assert.equal(savedModels.providers.sub2api_local.models[0].cost.input, 0); // local stays 0

    assert.ok(fs.existsSync(getModelPricingCatalogPath(tmpDir)));
    const map = readPersistedPricingCatalogSync(tmpDir);
    const rate = resolvePricingRateFromMap(map, "gemini-4-hydrogen", "workbuddy2api");
    assert.ok(rate);
    const usd = calculateTokenCostUsd({ input: 1_000_000, output: 200_000, cacheRead: 1_000_000, cacheWrite: 0 }, rate);
    assert.ok(Math.abs(usd - (1.5 + 1.5 + 0.075)) < 1e-6);

    // Calling again within 15 days skips remote fetch
    nowMs += 10 * 24 * 60 * 60 * 1000;
    const r2 = await syncModelPricingCatalog({ agentDir: tmpDir, fetchImpl: mockFetch, now: () => nowMs });
    assert.equal(r2.updated, false);
    assert.equal(fetchCalls, 1);

    // After 15 days, runs again automatically
    nowMs += 6 * 24 * 60 * 60 * 1000;
    const r3 = await syncModelPricingCatalog({ agentDir: tmpDir, fetchImpl: mockFetch, now: () => nowMs });
    assert.equal(r3.updated, true);
    assert.equal(fetchCalls, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
