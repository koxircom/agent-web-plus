import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeQuickActionsConfig,
  parseQuickActionTurnMessages,
  formatComposerModesStatusText,
  isVideoFile,
  isTextFile,
} from "./native-composer-workflow-engine.ts";

test("quick-action config normalizer and turn parser work deterministically", () => {
  const cfg = normalizeQuickActionsConfig({
    schemaVersion: 1,
    revision: 2,
    enabled: true,
    actions: [{ id: "go", label: "继续", message: "继续", condition: "ready", mode: "send", priority: 10, enabled: true }],
  });
  assert.equal(cfg?.actions.length, 1);
  const parsed = parseQuickActionTurnMessages([
    { role: "user", content: "hi" },
    { role: "assistant", id: "a1", content: [{ type: "toolCall", name: "select_quick_action", id: "tc1" }] },
    { role: "toolResult", toolName: "select_quick_action", toolCallId: "tc1", details: { ok: true, revision: 1, action: cfg.actions[0], reason: "ready" } },
  ], ["u1", "a1", "t1"], cfg);
  assert.equal(parsed?.action?.id, "go");
});

test("composer mode status sanitizer and file classifiers behave properly", () => {
  assert.equal(formatComposerModesStatusText('{"version":1,"mode":"plan"} | extra'), "计划模式 | extra");
  assert.equal(isVideoFile("demo.mp4"), true);
  assert.equal(isTextFile({ name: "notes.md", type: "text/markdown" }), true);
});
