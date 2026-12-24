import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { transform } from "esbuild";

const source = await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
const syntax = ts.createSourceFile("SessionSidebar.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let restoreEffect;
const visit = node => {
  if (ts.isCallExpression(node) && node.expression.getText(syntax) === "useEffect"
      && node.getText(syntax).includes("if (initialSessionId && !restoredRef.current)")) {
    restoreEffect = node.getText(syntax);
  }
  ts.forEachChild(node, visit);
};
visit(syntax);
assert.ok(restoreEffect, "initial session restore effect not found");

const executable = (await transform(restoreEffect, {
  loader: "tsx",
  target: "es2022",
})).code;

function makeHarness() {
  const odoo = { id: "synthetic-odoo", cwd: "/synthetic/odoo", projectKey: "/synthetic/odoo" };
  const work = { id: "synthetic-work-session", cwd: "/synthetic/work", projectKey: "/synthetic/work" };
  const context = vm.createContext({
    allSessions: [odoo],
    selectedCwd: null,
    initialSessionId: work.id,
    skipInitialProjectSelection: false,
    executionEngine: "pi",
    isCodexEngine: false,
    isAcpEngine: false,
    registeredCodexProjects: [],
    restoredRef: { current: false },
    hiddenProjects: [],
    hiddenScope: { engine: "pi", connectionId: null },
    recentProjects: [{ root: odoo.cwd, key: odoo.projectKey }],
    selectedSessionId: null,
    selectedCwdChanges: [],
    selectedSessions: [],
    initialRestoreDone: 0,
    useEffect(effect) { context.restoreEffect = effect; },
    setSelectedCwd(cwd) { context.selectedCwd = cwd; context.selectedCwdChanges.push(cwd); },
    setInitialRestoreError() {},
    onSelectSession(session) { context.selectedSessions.push(session); },
    onInitialRestoreDone() { context.initialRestoreDone += 1; },
  });
  vm.runInContext(executable, context);
  return { context, odoo, work };
}

test("an explicit Pi session missing from the first catalogue stays pending instead of selecting the first project", () => {
  const { context } = makeHarness();
  context.restoreEffect();

  assert.equal(context.restoredRef.current, false, "a partial first catalogue is not proof that the URL session is gone");
  assert.equal(context.initialRestoreDone, 0, "do not complete navigation while the requested session is unresolved");
  assert.equal(context.selectedCwd, null, "the first recent project must not replace the requested session context");
  assert.deepEqual(context.selectedSessions, []);
});
