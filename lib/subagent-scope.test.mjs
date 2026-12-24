import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { listSessionFamilies, getSessionFamily } = await jiti.import("./session-family.ts");
const { isSubagentVisibleInSession, scopedSubagentsForSession } = await jiti.import("./subagent-scope.ts");

function session(id, relation) {
  return {
    path: `/tmp/${id}.jsonl`,
    id,
    cwd: "/workspace",
    created: "2026-12-01T00:00:00Z",
    modified: "2026-12-01T00:00:00Z",
    messageCount: 1,
    firstMessage: id,
    ...(relation ? { relation } : {}),
  };
}

const sub = (parentSessionId, description, status = "running") => ({
  kind: "subagent",
  parentSessionId,
  profile: "Explore",
  description,
  status,
});

const sessions = [
  session("root-a"),
  session("sub-a1", sub("root-a", "A1")),
  session("sub-a2", sub("root-a", "A2", "completed")),
  session("sub-a1-child", sub("sub-a1", "A1 child", "paused")),
  session("root-b"),
  session("sub-b1", sub("root-b", "B1")),
];
const byId = new Map(sessions.map((item) => [item.id, item]));
const familyA = getSessionFamily(sessions, "root-a");
const familyB = getSessionFamily(sessions, "root-b");
const allFamilyAIds = ["sub-a1", "sub-a1-child", "sub-a2"];

test("parent session sees only its own family's subagent descendants", () => {
  const ids = scopedSubagentsForSession(familyA, "root-a", byId).map((item) => item.id).sort();
  assert.deepEqual(ids, allFamilyAIds);
  const otherIds = scopedSubagentsForSession(familyB, "root-b", byId).map((item) => item.id);
  assert.deepEqual(otherIds, ["sub-b1"]);
});

test("any subagent session keeps the whole family list, including siblings and descendants", () => {
  for (const selectedId of ["sub-a1", "sub-a2", "sub-a1-child"]) {
    const ids = scopedSubagentsForSession(familyA, selectedId, byId).map((item) => item.id).sort();
    assert.deepEqual(ids, allFamilyAIds, `selected ${selectedId}`);
  }
  assert.deepEqual(scopedSubagentsForSession(familyB, "sub-a1", byId), []);
});

test("unrelated or missing sessions never get subagent visibility", () => {
  assert.deepEqual(scopedSubagentsForSession(familyA, "root-b", byId), []);
  assert.deepEqual(scopedSubagentsForSession(familyA, "unknown", byId), []);
  assert.deepEqual(scopedSubagentsForSession(null, "root-a", byId), []);
  assert.deepEqual(scopedSubagentsForSession(familyA, null, byId), []);
  assert.equal(isSubagentVisibleInSession(sessions[1], "root-b", byId), false);
  assert.equal(isSubagentVisibleInSession(sessions[1], "root-a", byId), true);
  assert.equal(isSubagentVisibleInSession(sessions[1], "sub-a1", byId), true);
  assert.equal(isSubagentVisibleInSession(sessions[1], "sub-a2", byId), false);
});

test("a forged family entry from another parent is still filtered out", () => {
  const forgedFamily = { root: familyA.root, subagents: [...familyA.subagents, sessions[5]], latestModified: familyA.latestModified };
  for (const selectedId of ["root-a", "sub-a1", "sub-a2"]) {
    const ids = scopedSubagentsForSession(forgedFamily, selectedId, byId).map((item) => item.id).sort();
    assert.deepEqual(ids, allFamilyAIds, `selected ${selectedId}`);
  }
  assert.deepEqual(scopedSubagentsForSession(forgedFamily, "sub-b1", byId), []);
});

test("listSessionFamilies still groups descendants under their root", () => {
  const families = listSessionFamilies(sessions);
  const rootA = families.find((family) => family.root.id === "root-a");
  assert.ok(rootA);
  assert.equal(rootA.subagents.length, 3);
});
