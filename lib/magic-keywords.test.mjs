import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const mod = jiti("./magic-keywords.ts");

test("maskNonProse ignores magic keywords inside code fences, inline code, HTML comments, and paths", () => {
  const prompt = [
    "请看下这个文档：",
    "```ts",
    "const mode = 'ultrathink';",
    "```",
    "以及 `chillax` 行内代码和 docs/orchestrate/plan.md 路径。",
    "<!-- ultrathink -->",
  ].join("\n");

  assert.equal(mod.containsMagicKeyword(prompt, "ultrathink"), false);
  assert.equal(mod.containsMagicKeyword(prompt, "chillax"), false);
  assert.equal(mod.containsMagicKeyword(prompt, "orchestrate"), false);
});

test("resolveMagicKeywordTurnPlan selects highest thinking for ultrathink and lowest for chillax", () => {
  const ultra = mod.resolveMagicKeywordTurnPlan({
    text: "请 ultrathink 深入分析这个并发竞态",
    supportedThinkingLevels: ["minimal", "low", "medium", "high", "xhigh"],
    currentThinkingLevel: "medium",
    hasSubagents: true,
    config: { enabled: true, ultrathink: true, chillax: true, orchestrate: true },
  });
  assert.equal(ultra.targetThinkingLevel, "xhigh");
  assert.ok(ultra.promptBlock && ultra.promptBlock.includes("Multi-step reasoning"));

  const chill = mod.resolveMagicKeywordTurnPlan({
    text: "chillax 帮我看下这个字段名",
    supportedThinkingLevels: ["off", "low", "medium", "high"],
    currentThinkingLevel: "high",
    hasSubagents: true,
    config: { enabled: true, ultrathink: true, chillax: true, orchestrate: true },
  });
  assert.equal(chill.targetThinkingLevel, "low");
  assert.ok(chill.promptBlock && chill.promptBlock.includes("Light touch"));

  const orch = mod.resolveMagicKeywordTurnPlan({
    text: "请 orchestrate 多个子代理并行排查",
    supportedThinkingLevels: ["medium", "high"],
    currentThinkingLevel: "medium",
    hasSubagents: true,
    config: { enabled: true, ultrathink: true, chillax: true, orchestrate: true },
  });
  assert.equal(orch.targetThinkingLevel, null);
  assert.ok(orch.promptBlock && orch.promptBlock.includes("orchestration request"));
});

test("pending magic keyword notice is consumed once per session", () => {
  mod.setPendingMagicKeywordNotice("sess-mk-1", "<system-notice>test</system-notice>");
  assert.equal(mod.consumePendingMagicKeywordNotice("sess-mk-1"), "<system-notice>test</system-notice>");
  assert.equal(mod.consumePendingMagicKeywordNotice("sess-mk-1"), null);
});
