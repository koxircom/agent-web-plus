import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";

const { thinkingRestoreDecision, parsePersistedThinkingLevel, THINKING_PERSISTENCE_KEY } = await createJiti(import.meta.url).import("../lib/thinking-persistence.ts");
const file = ts.createSourceFile("hook.ts", await readFile(new URL("./useAgentSession.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
function evaluate(node, scope) {
  const text = ts.transpileModule(`(${node.getText(file)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.trim().replace(/;$/, "");
  return new Function("scope", `with (scope) { return ${text}; }`)(scope);
}
const nodes = [];
function visit(node) { nodes.push(node); ts.forEachChild(node, visit); }
visit(file);
const restore = nodes.find(node => ts.isCallExpression(node) && node.expression.getText(file) === "useEffect" && node.arguments[0]?.getText(file).includes("thinkingRestoreDecision"));
const select = nodes.find(node => ts.isVariableDeclaration(node) && node.name.getText(file) === "recordThinkingLevelChoice");

test("restore targets only the loaded connection and does not repeat after a manual selection", () => {
  assert(restore && select);
  const saved = new Map([[THINKING_PERSISTENCE_KEY, "low"]]), commands = [];
  const scope = {
    window: { localStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) } },
    THINKING_PERSISTENCE_KEY, parsePersistedThinkingLevel, thinkingRestoreDecision,
    session: { id: "b" }, sessionIdRef: { current: "b" }, data: { sessionId: "b" }, isNew: false,
    sessionHookMountedRef: { current: true }, modelCatalogReadyRef: { current: true },
    modelCatalogScopeRef: { current: "source-a" }, modelCatalogScope: "source-b",
    thinkingNativeReady: true, modelsLoading: false, modelSwitching: false, thinkingPersistenceEnabled: true,
    thinkingScope: "session:b", thinkingModelKey: "codex:model", newSessionThinkingLevel: null,
    displayThinkingLevel: "high", modelThinkingLevels: { "codex:model": ["low", "high"] },
    lastThinkingRestoreRef: { current: null }, handleThinkingLevelChange: level => { commands.push(level); },
  };
  const run = evaluate(restore.arguments[0], scope);
  run(); assert.deepEqual(commands, [], "old connection catalog must not trigger a restore");
  scope.modelCatalogScopeRef.current = "source-b";
  run(); assert.deepEqual(commands, ["low"]);
  run(); assert.deepEqual(commands, ["low"], "a render must not repeat the command");
  evaluate(select.initializer.arguments[0], scope)("high");
  assert.equal(saved.get(THINKING_PERSISTENCE_KEY), "high");
  run(); assert.deepEqual(commands, ["low"], "a user choice takes precedence over delayed restoration");
  scope.session = { id: "a" }; scope.sessionIdRef.current = "a"; scope.data = { sessionId: "a" }; scope.thinkingScope = "session:a";
  scope.displayThinkingLevel = "low";
  run(); assert.deepEqual(commands, ["low", "high"], "returning to a session uses the latest user choice");
});
