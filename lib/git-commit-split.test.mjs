import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const mod = jiti("./git-commit-split.ts");

test("computeDependencyOrder sorts DAG and detects cycles", () => {
  const order = mod.computeDependencyOrder([
    { index: 0, title: "A", category: "core", message: "core", dependencies: [], changes: [] },
    { index: 1, title: "B", category: "ui", message: "ui", dependencies: [0], changes: [] },
    { index: 2, title: "C", category: "test", message: "test", dependencies: [1], changes: [] },
  ]);
  assert.deepEqual(order, [0, 1, 2]);

  const cyclic = mod.computeDependencyOrder([
    { index: 0, title: "A", category: "core", message: "a", dependencies: [1], changes: [] },
    { index: 1, title: "B", category: "ui", message: "b", dependencies: [0], changes: [] },
  ]);
  assert.ok(!Array.isArray(cyclic));
  assert.ok(cyclic.error.includes("Circular dependency"));
});

test("buildHeuristicSplitCommitPlan orders core -> ui -> test -> docs and assigns package-lock.json", () => {
  const plan = mod.buildHeuristicSplitCommitPlan([
    { filePath: "README.md" },
    { filePath: "lib/core.test.mjs" },
    { filePath: "components/Button.tsx" },
    { filePath: "package.json" },
    { filePath: "package-lock.json" },
    { filePath: "lib/engine.ts" },
  ]);

  assert.equal(plan.commits.length, 5);
  assert.deepEqual(
    plan.commits.map((c) => c.category),
    ["core", "ui", "test", "config", "docs"],
  );
  const configCommit = plan.commits.find((c) => c.category === "config");
  assert.ok(configCommit.changes.some((ch) => ch.path === "package-lock.json"));
  const validation = mod.validateSplitCommitPlan(plan, [
    "README.md",
    "lib/core.test.mjs",
    "components/Button.tsx",
    "package.json",
    "package-lock.json",
    "lib/engine.ts",
  ]);
  assert.equal(validation.valid, true);
});
