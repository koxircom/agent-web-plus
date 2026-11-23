const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(new URL("../modules/02-plugin-registry-and-settings-schema.js", `file://${__filename}`), "utf8");
const parsed = ts.createSourceFile("02-plugin-registry-and-settings-schema.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
let declaration;
const visit = (node) => {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "processSearchResults") declaration = node;
  ts.forEachChild(node, visit);
};
visit(parsed);
assert.ok(declaration, "must extract the actual enhancement search processor");
const processSearchResults = new Function("deps", `with(deps){${declaration.getText(parsed)}; return processSearchResults;}`)({
  ARCHIVED_SESSION_STORAGE_KEY: "archived",
  isPluginEnabled: () => true,
  readStoredSessionIds: () => new Set(["archived-new", "archived-old"]),
  getCurrentProjectStatusKey: () => "/work/current",
  getSessionProjectStatusKey: (session) => session.projectKey,
  isSessionInCurrentProject: (session, current) => session.projectKey === current,
  getSessionProjectKey: (session) => session.projectKey || session.cwd || "other",
});

test("search annotations preserve global recency order and mark first group rows in-place", () => {
  const results = [
    { session: { id: "current-new", projectKey: "/work/current" } },
    { session: { id: "archived-new", projectKey: "/work/old" } },
    { session: { id: "other-new", projectKey: "/work/other" } },
    { session: { id: "current-old", projectKey: "/work/current" } },
    { session: { id: "other-old", projectKey: "/work/other" } },
    { session: { id: "archived-old", projectKey: "/work/current" } },
  ];
  const processed = processSearchResults(results);
  assert.deepEqual(processed.map((item) => item.session.id), results.map((item) => item.session.id));
  assert.deepEqual(processed.map((item) => item.searchGroup), ["current", "archived", "other", "current", "other", "archived"]);
  assert.equal(processed[1].isFirstArchived, undefined);
  assert.equal(processed[1].archivedSearchCount, undefined);
  assert.equal(processed[5].isFirstArchived, undefined);
  assert.equal(processed[2].isFirstOther, true);
  assert.equal(processed[2].otherSearchCount, 2);
  assert.equal(processed[4].isFirstOther, false);
  assert.equal(processed[2].isFirstInProject, true);
  assert.equal(processed[4].isFirstInProject, false);
  assert.equal(processed[4].projectSearchCount, undefined);
});
