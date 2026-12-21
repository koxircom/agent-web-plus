import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  subagentStatusToIndicatorState,
  unifiedSubagentStatusToIndicatorState,
  subagentIndicatorStateForSession,
  summarizeSubagentIndicatorStates,
} = await jiti.import("./subagent-status-indicator.ts");

test("subagent statuses normalize into running / paused / failed / completed", () => {
  assert.equal(subagentStatusToIndicatorState("running"), "running");
  assert.equal(subagentStatusToIndicatorState("starting"), "running");
  assert.equal(subagentStatusToIndicatorState("queued"), "paused");
  assert.equal(subagentStatusToIndicatorState("aborted"), "paused");
  assert.equal(subagentStatusToIndicatorState("interrupted"), "paused");
  assert.equal(subagentStatusToIndicatorState("failed"), "failed");
  assert.equal(subagentStatusToIndicatorState("completed"), "completed");
  assert.equal(subagentStatusToIndicatorState(undefined), "completed");
});

test("unified codex/acp statuses normalize into the same four visual states", () => {
  assert.equal(unifiedSubagentStatusToIndicatorState("running"), "running");
  assert.equal(unifiedSubagentStatusToIndicatorState("queued"), "running");
  assert.equal(unifiedSubagentStatusToIndicatorState("waiting_decision"), "paused");
  assert.equal(unifiedSubagentStatusToIndicatorState("needs_review"), "paused");
  assert.equal(unifiedSubagentStatusToIndicatorState("aborted"), "paused");
  assert.equal(unifiedSubagentStatusToIndicatorState("failed"), "failed");
  assert.equal(unifiedSubagentStatusToIndicatorState("completed"), "completed");
});

test("summary priority prefers running > failed > paused > completed and keeps counts", () => {
  assert.equal(summarizeSubagentIndicatorStates([]), null);
  const single = summarizeSubagentIndicatorStates(["completed"]);
  assert.deepEqual(single, {
    state: "completed",
    count: 1,
    counts: { running: 0, paused: 0, failed: 0, completed: 1 },
  });
  const mixed = summarizeSubagentIndicatorStates(["completed", "paused", "failed", "running"]);
  assert.equal(mixed.state, "running");
  assert.equal(mixed.count, 4);
  assert.deepEqual(mixed.counts, { running: 1, paused: 1, failed: 1, completed: 1 });
  assert.equal(summarizeSubagentIndicatorStates(["completed", "paused", "failed"]).state, "failed");
  assert.equal(summarizeSubagentIndicatorStates(["completed", "paused"]).state, "paused");
});

test("subagentIndicatorStateForSession respects relation and live running override", () => {
  const base = {
    path: "/tmp/sub.jsonl",
    id: "sub-1",
    cwd: "/workspace",
    created: "2026-12-01T00:00:00Z",
    modified: "2026-12-01T00:00:00Z",
    messageCount: 2,
    firstMessage: "task",
    relation: { kind: "subagent", parentSessionId: "root-1", profile: "Explore", description: "task", status: "completed" },
  };
  assert.equal(subagentIndicatorStateForSession({ ...base, relation: undefined }, new Set()), null);
  assert.equal(subagentIndicatorStateForSession(base, new Set()), "completed");
  assert.equal(subagentIndicatorStateForSession(base, new Set(["sub-1"])), "running");
  assert.equal(
    subagentIndicatorStateForSession(
      { ...base, relation: { ...base.relation, status: "aborted" } },
      new Set(),
    ),
    "paused",
  );
});
