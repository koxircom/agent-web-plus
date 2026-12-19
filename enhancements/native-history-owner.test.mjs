import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync(new URL("./modules/03-session-cache-and-sync-engine.js", import.meta.url), "utf8");
const ast = ts.createSourceFile("enhancement.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
let declaration;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "applyHistoryCompatibility") declaration = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(declaration, "history compatibility owner exists");

test("native page bypasses speculative legacy deduplication and scroll capture, legacy page remains supported", async () => {
  const calls = [];
  const scope = { Headers, getCurrentSessionId: () => "session-A", extractSessionIdFromUrl: () => "session-A",
    deduplicateHistoryPage: async (_url, response) => { calls.push("dedup"); return response; },
    armHistoryScrollRestore: () => calls.push("anchor") };
  vm.createContext(scope);
  vm.runInContext(`${declaration}; globalThis.apply = applyHistoryCompatibility`, scope);
  const response = { ok: true };
  const url = "/api/sessions/session-A/context?before=tail";
  assert.equal(await scope.apply(response, url, { headers: { "X-Pi-Native-History": "1" } }, "GET", url, "session-A"), response);
  assert.deepEqual(calls, []);
  assert.equal(await scope.apply(response, url, {}, "GET", url, "session-A"), response);
  assert.deepEqual(calls, ["dedup", "anchor"]);
});
