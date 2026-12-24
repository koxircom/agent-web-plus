import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  subagentStatusToIndicatorState,
  unifiedSubagentStatusToIndicatorState,
  subagentStatusToDetailStatus,
  unifiedSubagentStatusToDetailStatus,
  subagentIndicatorStateForSession,
  subagentDetailStatusForSession,
  summarizeSubagentIndicatorStates,
  summarizeSubagentStatuses,
  formatSubagentStatusLabel,
  formatSubagentPillTooltip,
  buildSubagentPillModel,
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

test("detail status mapping preserves interrupted vs waiting vs paused and unifies labels", () => {
  assert.equal(subagentStatusToDetailStatus("aborted"), "interrupted");
  assert.equal(subagentStatusToDetailStatus("interrupted"), "interrupted");
  assert.equal(subagentStatusToDetailStatus("queued"), "waiting");
  assert.equal(subagentStatusToDetailStatus("paused"), "paused");
  assert.equal(subagentStatusToDetailStatus("failed"), "failed");
  assert.equal(unifiedSubagentStatusToDetailStatus("queued"), "waiting");
  assert.equal(unifiedSubagentStatusToDetailStatus("waiting_decision"), "waiting");
  assert.equal(unifiedSubagentStatusToDetailStatus("aborted"), "interrupted");

  assert.equal(formatSubagentStatusLabel("running", "zh-CN"), "运行中");
  assert.equal(formatSubagentStatusLabel("failed", "zh-CN"), "已失败");
  assert.equal(formatSubagentStatusLabel("aborted", "zh-CN"), "已中断");
  assert.equal(formatSubagentStatusLabel("interrupted", "zh-CN"), "已中断");
  assert.equal(formatSubagentStatusLabel("queued", "zh-CN"), "等待中");
  assert.equal(formatSubagentStatusLabel("paused", "zh-CN"), "已暂停");
  assert.equal(formatSubagentStatusLabel("completed", "zh-CN"), "已完成");
});

test("summary priority prefers running > failed > paused > completed and builds ordered non-zero buckets", () => {
  assert.equal(summarizeSubagentIndicatorStates([]), null);
  assert.equal(summarizeSubagentStatuses([]), null);

  const singleDone = summarizeSubagentStatuses(["completed"]);
  assert.equal(singleDone.state, "completed");
  assert.equal(singleDone.count, 1);
  assert.equal(singleDone.allCompleted, true);
  assert.deepEqual(singleDone.buckets, []);
  assert.deepEqual(singleDone.counts, { running: 0, paused: 0, failed: 0, completed: 1 });

  const interruptedAndDone = summarizeSubagentStatuses(["completed", "interrupted"]);
  assert.equal(interruptedAndDone.state, "paused");
  assert.equal(interruptedAndDone.count, 2);
  assert.equal(interruptedAndDone.allCompleted, false);
  assert.deepEqual(interruptedAndDone.buckets, [
    { state: "paused", count: 1 },
    { state: "completed", count: 1 },
  ]);
  assert.equal(
    formatSubagentPillTooltip(interruptedAndDone.detailCounts, interruptedAndDone.count, "zh-CN"),
    "子代理共 2 个：已中断 1 · 已完成 1",
  );

  const allFour = summarizeSubagentStatuses(["completed", "completed", "interrupted", "failed", "running"]);
  assert.equal(allFour.state, "running");
  assert.equal(allFour.count, 5);
  assert.equal(allFour.allCompleted, false);
  assert.deepEqual(allFour.buckets, [
    { state: "running", count: 1 },
    { state: "failed", count: 1 },
    { state: "paused", count: 1 },
    { state: "completed", count: 2 },
  ]);
  assert.equal(
    formatSubagentPillTooltip(allFour.detailCounts, allFour.count, "zh-CN"),
    "子代理共 5 个：运行中 1 · 已失败 1 · 已中断 1 · 已完成 2",
  );
});

test("buildSubagentPillModel handles zero, single, mixed, and all-completed noise-reduction states", () => {
  assert.equal(buildSubagentPillModel({ detailStatuses: [] }), null);
  assert.equal(buildSubagentPillModel({ count: 0 }), null);

  const allDone = buildSubagentPillModel({ detailStatuses: ["completed", "completed"], locale: "zh-CN" });
  assert.equal(allDone.total, 2);
  assert.equal(allDone.allCompleted, true);
  assert.deepEqual(allDone.buckets, []);
  assert.equal(allDone.tooltip, "子代理共 2 个：已完成 2");

  const runningAndDone = buildSubagentPillModel({ detailStatuses: ["running", "completed", "completed"], locale: "zh-CN" });
  assert.equal(runningAndDone.total, 3);
  assert.equal(runningAndDone.allCompleted, false);
  assert.deepEqual(runningAndDone.buckets, [
    { state: "running", count: 1 },
    { state: "completed", count: 2 },
  ]);
  assert.equal(runningAndDone.tooltip, "子代理共 3 个：运行中 1 · 已完成 2");

  const singleInterrupted = buildSubagentPillModel({ detailStatuses: ["aborted"], locale: "zh-CN" });
  assert.equal(singleInterrupted.total, 1);
  assert.equal(singleInterrupted.allCompleted, false);
  assert.deepEqual(singleInterrupted.buckets, [{ state: "paused", count: 1 }]);
  assert.equal(singleInterrupted.tooltip, "子代理共 1 个：已中断 1");
});

test("subagentIndicatorStateForSession and subagentDetailStatusForSession respect relation and live running override", () => {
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
  assert.equal(
    subagentDetailStatusForSession(
      { ...base, relation: { ...base.relation, status: "aborted" } },
      new Set(),
    ),
    "interrupted",
  );
  assert.equal(
    subagentDetailStatusForSession(
      { ...base, relation: { ...base.relation, status: "running" } },
      new Set(),
    ),
    "interrupted",
  );
  assert.equal(
    subagentDetailStatusForSession(
      { ...base, relation: { ...base.relation, status: "running" } },
      new Set(["sub-1"]),
    ),
    "running",
  );
});
