import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const { parsePersistedThinkingLevel, thinkingRestoreDecision } = await createJiti(import.meta.url).import("./thinking-persistence.ts");

test("legacy preference parsing preserves exact supported values", () => {
  for (const level of ["auto", "off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]) assert.equal(parsePersistedThinkingLevel(level), level);
  assert.equal(parsePersistedThinkingLevel("HIGH"), null);
  assert.equal(parsePersistedThinkingLevel(null), null);
});

test("restore waits for the owning session and model and honors the plugin switch", () => {
  const input = { enabled: true, ready: true, scope: "session:a", model: "provider:model", preferred: "low", current: "high", supported: ["low", "high"], lastAttempt: null };
  for (const change of [{ enabled: false }, { ready: false }, { scope: null }, { model: null }, { preferred: null }, { preferred: "auto" }]) {
    assert.equal(thinkingRestoreDecision({ ...input, ...change }), null);
  }
  const decision = thinkingRestoreDecision(input);
  assert.equal(decision.level, "low");
  assert.equal(thinkingRestoreDecision({ ...input, lastAttempt: decision.key }), null);
  assert.equal(thinkingRestoreDecision({ ...input, scope: "session:b", lastAttempt: decision.key }).level, "low");
  assert.equal(thinkingRestoreDecision({ ...input, model: "provider:other", lastAttempt: decision.key }).level, "low");
});

test("unsupported levels are not changed and max, xhigh and ultra remain distinct", () => {
  const input = { enabled: true, ready: true, scope: "session:a", model: "provider:model", preferred: "max", current: "xhigh", supported: ["xhigh"], lastAttempt: null };
  assert.equal(thinkingRestoreDecision(input).level, null);
  assert.equal(thinkingRestoreDecision({ ...input, supported: ["max", "xhigh"] }).level, "max");
  assert.equal(thinkingRestoreDecision({ ...input, preferred: "ultra", supported: null }).level, null);
  assert.equal(thinkingRestoreDecision({ ...input, preferred: "ultra", supported: ["ultra"] }).level, "ultra");
  assert.equal(thinkingRestoreDecision({ ...input, preferred: "xhigh", current: "xhigh" }).level, null);
});
