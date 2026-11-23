import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import test from "node:test";
import ts from "typescript";

// Execute the component's actual confirmation callback without a network or
// production session; the browser regression covers the rendered controls.
function createConfirmedDelete(handler) {
  const source = ts.createSourceFile("ChatInput.tsx", readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "handleGoalDelete" && ts.isCallExpression(node.initializer)) callback = node.initializer.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(callback, "goal delete callback exists");
  let fallbackCalls = 0, resetCount = 0;
  const context = { exports: {}, window: handler ? { __PI_ENH_HANDLE_COMPOSER_GOAL_ACTION__: handler } : {},
    snapshot: { goal: { sessionId: "fixture" }, sessionId: "fixture" }, deleteConfirming: true,
    deleteConfirmTimerRef: { current: null }, setDeleteConfirming(value) { assert.equal(value, false); resetCount++; },
    exitMode() { fallbackCalls++; }, clearTimeout };
  const script = ts.transpileModule(`exports.invoke = ${callback.getText(source)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  new Script(script).runInNewContext(context);
  return { invoke: () => context.exports.invoke({ stopPropagation() {}, currentTarget: {} }), counts: () => ({ fallbackCalls, resetCount }) };
}

test("goal deletion never automatically retries a rejected or failed operation", async () => {
  for (const outcome of [false, true, "throw"]) {
    let calls = 0;
    const fixture = createConfirmedDelete(async (action, sessionId) => { calls++; assert.equal(action, "delete"); assert.equal(sessionId, "fixture"); if (outcome === "throw") throw new Error("fixture"); return outcome; });
    await fixture.invoke();
    assert.equal(calls, 1);
    assert.deepEqual(fixture.counts(), { fallbackCalls: 0, resetCount: 1 });
  }
  const missing = createConfirmedDelete(null);
  await missing.invoke();
  assert.deepEqual(missing.counts(), { fallbackCalls: 1, resetCount: 1 });
});
