import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const cfgMod = jiti("./omp-features-config.ts");
const mod = jiti("./retry-fallback-chains.ts");

test("retry fallback chain resolves wildcard chains, skips cooled models, and reverts on expiry", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-fallback-"));
  try {
    mod.resetRetryFallbackStateForTests();
    cfgMod.updateOmpFeaturesConfig({
      resilience: {
        fallbackEnabled: true,
        fallbackOn: "usage-limit",
        fallbackRevertPolicy: "cooldown-expiry",
        modelCooldownMs: 30_000,
        fallbackChains: {
          "openai/*": ["anthropic/claude-sonnet-4:high", "deepseek/deepseek-chat"],
        },
      },
    }, dir);

    const lookup = {
      find: (provider, id) => ({ provider, id }),
    };

    const res = mod.selectFallbackForFailedSession({
      sessionId: "sess-fb-1",
      currentProvider: "openai",
      currentModelId: "gpt-5",
      currentThinkingLevel: "medium",
      errorText: "HTTP 429 rate limit exceeded",
      modelLookup: lookup,
      agentDir: dir,
      now: 10_000,
    });
    assert.ok(res);
    assert.equal(res.candidate.provider, "anthropic");
    assert.equal(res.candidate.id, "claude-sonnet-4");
    assert.equal(res.candidate.thinkingLevel, "high");

    // Before cooldown expiry: does not revert yet
    assert.equal(mod.checkFallbackRevertTarget("sess-fb-1", 20_000), null);

    // After cooldown expiry: reverts to original model & thinking level
    const revert = mod.checkFallbackRevertTarget("sess-fb-1", 45_000);
    assert.ok(revert);
    assert.equal(revert.provider, "openai");
    assert.equal(revert.id, "gpt-5");
    assert.equal(revert.thinkingLevel, "medium");
  } finally {
    mod.resetRetryFallbackStateForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
