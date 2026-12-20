import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import test from "node:test";
import ts from "typescript";

// Execute the component's actual confirmation callback without a network or
// production session; the browser regression covers the rendered controls.
function createGoalDelete(options = {}) {
  const source = ts.createSourceFile(
    "NativeComposerModeControls.tsx",
    readFileSync(new URL("./chat-input/NativeComposerModeControls.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let callback;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "handleGoalDelete" && ts.isCallExpression(node.initializer)) {
      callback = node.initializer.arguments[0];
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(callback, "goal delete callback exists");

  const counts = { deletes: 0, confirmReset: 0, deletingTrue: 0, deletingFalse: 0 };
  const context = {
    exports: {},
    snapshot: { goal: { sessionId: "fixture" }, sessionId: "fixture" },
    draftKey: undefined,
    deleteConfirming: options.deleteConfirming ?? true,
    deletingGoalRef: { current: options.deleting ?? false },
    setDeleteConfirming(value) {
      if (value === false) counts.confirmReset += 1;
    },
    setDeletingGoal(value) {
      if (value === true) counts.deletingTrue += 1;
      if (value === false) counts.deletingFalse += 1;
    },
    executeComposerGoalAction: async (action, sessionId, actionOptions) => {
      counts.deletes += 1;
      assert.equal(action, "delete");
      assert.equal(sessionId, "fixture");
      assert.deepEqual(actionOptions, { draftKey: undefined });
      if (options.outcome === "throw") throw new Error("fixture");
      return options.outcome;
    },
  };
  const script = ts.transpileModule(`exports.invoke = ${callback.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Script(script).runInNewContext(context);
  return {
    invoke: () => context.exports.invoke({ stopPropagation() {} }),
    counts: () => counts,
    ref: context.deletingGoalRef,
  };
}

test("goal deletion never automatically retries a rejected or failed operation", async () => {
  for (const outcome of [false, true, "throw"]) {
    const fixture = createGoalDelete({ outcome, deleteConfirming: true });
    await fixture.invoke();
    assert.equal(fixture.counts().deletes, 1);
    assert.equal(fixture.counts().confirmReset, 1);
    assert.equal(fixture.ref.current, false);
  }

  const firstClick = createGoalDelete({ deleteConfirming: false });
  await firstClick.invoke();
  assert.equal(firstClick.counts().deletes, 0, "first click only arms confirmation");
  assert.equal(firstClick.counts().confirmReset, 0);

  const inFlight = createGoalDelete({ deleting: true });
  await inFlight.invoke();
  assert.equal(inFlight.counts().deletes, 0, "in-flight deletion guard blocks duplicate clicks");
});
