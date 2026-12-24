import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  buildUnifiedTasksSnapshot,
  computeUnifiedTasksBadgeCount,
  mapCodexSubagentToUnifiedTask,
  mapPiSubagentToUnifiedTask,
  mapSwarmBoardToUnifiedTask,
  partitionUnifiedTasks,
} = await jiti.import("./unified-tasks.ts");

function makePiSubagent(id, overrides = {}) {
  const { relation: relationOverride, ...restOverrides } = overrides;
  return {
    id,
    path: `/tmp/${id}.jsonl`,
    cwd: "/workspace/work",
    name: `子任务-${id}`,
    created: "2026-12-06T00:00:00.000Z",
    modified: "2026-12-06T01:00:00.000Z",
    messageCount: 4,
    ...restOverrides,
    relation: {
      kind: "subagent",
      parentSessionId: "root-1",
      profile: "scout",
      description: `调研任务 ${id}`,
      status: "completed",
      ...(relationOverride ?? {}),
    },
  };
}

test("mapPiSubagentToUnifiedTask reconciles stale running status via live runningSessionIds", () => {
  const staleRunning = makePiSubagent("pi-stale", {
    relation: { status: "running" },
  });
  const liveRunning = makePiSubagent("pi-live", {
    relation: { status: "completed" },
  });
  const runningIds = new Set(["pi-live"]);

  const staleTask = mapPiSubagentToUnifiedTask(staleRunning, runningIds, "zh-CN");
  assert.equal(staleTask.status, "aborted");

  const liveTask = mapPiSubagentToUnifiedTask(liveRunning, runningIds, "zh-CN");
  assert.equal(liveTask.status, "running");

  const nonSubagent = mapPiSubagentToUnifiedTask(
    { id: "root", path: "/tmp/root.jsonl", cwd: "/w", created: "", modified: "", messageCount: 1 },
    runningIds,
    "zh-CN",
  );
  assert.equal(nonSubagent, null);
});

test("mapCodexSubagentToUnifiedTask reconciles archived/dead parent inProgress and unknown to aborted", () => {
  const active = mapCodexSubagentToUnifiedTask(
    {
      id: "cx-1",
      parentSessionId: "codex:conn1:root",
      title: "正在执行分析",
      status: "inProgress",
      archived: false,
      depth: 1,
      childIds: [],
      updated: "2026-12-06T02:00:00.000Z",
    },
    { parentActive: true, locale: "zh-CN" },
  );
  assert.equal(active.status, "running");

  const staleParentStopped = mapCodexSubagentToUnifiedTask(
    {
      id: "cx-2",
      parentSessionId: "codex:conn1:root",
      title: "残留运行标志",
      status: "inProgress",
      archived: false,
      depth: 1,
      childIds: [],
      updated: "2026-12-06T02:00:00.000Z",
    },
    { parentActive: false, locale: "zh-CN" },
  );
  assert.equal(staleParentStopped.status, "aborted");

  const archived = mapCodexSubagentToUnifiedTask(
    {
      id: "cx-3",
      parentSessionId: "codex:conn1:root",
      title: "已归档旧任务",
      status: "inProgress",
      archived: true,
      depth: 1,
      childIds: [],
      updated: "2026-12-06T02:00:00.000Z",
    },
    { parentActive: true, locale: "zh-CN" },
  );
  assert.equal(archived.status, "aborted");

  const unknown = mapCodexSubagentToUnifiedTask(
    {
      id: "cx-4",
      parentSessionId: "codex:conn1:root",
      title: "未知状态任务",
      status: "unknown",
      archived: false,
      depth: 1,
      childIds: [],
      updated: "2026-12-06T02:00:00.000Z",
    },
    { parentActive: true, locale: "zh-CN" },
  );
  assert.equal(unknown.status, "aborted");
});

test("mapSwarmBoardToUnifiedTask distinguishes waiting_decision, running, needs_review, and completed", () => {
  const waitingBoard = mapSwarmBoardToUnifiedTask({
    id: "sw-wait",
    title: "需确认发布方案",
    goal: "发布检查",
    status: "running",
    createdAt: "2026-12-06T00:00:00Z",
    updatedAt: "2026-12-06T01:00:00Z",
    workerCount: 2,
    completedWorkers: 1,
    activeWorkers: 1,
    workingWorkers: 0,
    waitingDecisionWorkers: 1,
    failedWorkers: 0,
    unmergedWorkers: 0,
    unverifiedWorkers: 0,
    messageCount: 3,
  });
  assert.equal(waitingBoard.status, "waiting_decision");

  const reviewBoard = mapSwarmBoardToUnifiedTask({
    id: "sw-rev",
    title: "已完工待合并",
    goal: "实现功能并验证",
    status: "completed",
    createdAt: "2026-12-06T00:00:00Z",
    updatedAt: "2026-12-06T02:00:00Z",
    workerCount: 2,
    completedWorkers: 2,
    activeWorkers: 0,
    workingWorkers: 0,
    waitingDecisionWorkers: 0,
    failedWorkers: 0,
    unmergedWorkers: 1,
    unverifiedWorkers: 0,
    messageCount: 5,
  });
  assert.equal(reviewBoard.status, "needs_review");

  const doneClean = mapSwarmBoardToUnifiedTask({
    id: "sw-done",
    title: "已干净合入",
    goal: "旧任务",
    status: "completed",
    createdAt: "2026-12-06T00:00:00Z",
    updatedAt: "2026-12-06T03:00:00Z",
    workerCount: 2,
    completedWorkers: 2,
    activeWorkers: 0,
    workingWorkers: 0,
    waitingDecisionWorkers: 0,
    failedWorkers: 0,
    unmergedWorkers: 0,
    unverifiedWorkers: 0,
    messageCount: 2,
  });
  assert.equal(doneClean.status, "completed");
});

test("buildUnifiedTasksSnapshot counts only active + waiting_decision + needs_review and excludes 15 historical sessions", () => {
  const historyPi = Array.from({ length: 15 }, (_, i) =>
    makePiSubagent(`hist-${i}`, {
      modified: `2026-12-05T${String(i).padStart(2, "0")}:00:00.000Z`,
      relation: { status: "completed" },
    }),
  );

  // When only historical completed tasks exist, badgeCount MUST be 0 (never 15!)
  const idleSnapshot = buildUnifiedTasksSnapshot({
    piSubagents: historyPi,
    runningSessionIds: new Set(),
    codexSubagents: [],
    swarmBoards: [],
    locale: "zh-CN",
  });
  assert.equal(idleSnapshot.badgeCount, 0);
  assert.equal(idleSnapshot.activeItems.length, 0);
  assert.equal(idleSnapshot.historyItems.length, 15);
  assert.equal(idleSnapshot.counts.completed, 15);

  // Mix waiting_decision, running, needs_review, failed, and 15 completed history items
  const livePi = makePiSubagent("pi-running", { relation: { status: "running" } });
  const mixedSnapshot = buildUnifiedTasksSnapshot({
    piSubagents: [...historyPi, livePi],
    runningSessionIds: new Set(["pi-running"]),
    codexSubagents: [
      {
        id: "cx-done",
        parentSessionId: "codex:c1:r1",
        title: "Codex 已完成",
        status: "completed",
        archived: false,
        depth: 1,
        childIds: [],
        updated: "2026-12-06T04:00:00.000Z",
      },
    ],
    swarmBoards: [
      {
        id: "sw-need-dec",
        title: "等待确认方案",
        goal: "方案拍板",
        status: "running",
        createdAt: "2026-12-06T01:00:00Z",
        updatedAt: "2026-12-06T05:00:00Z",
        workerCount: 2,
        completedWorkers: 0,
        activeWorkers: 1,
        waitingDecisionWorkers: 1,
        failedWorkers: 0,
        unmergedWorkers: 0,
        messageCount: 1,
      },
      {
        id: "sw-review",
        title: "待审阅合并",
        goal: "Diff 交付",
        status: "completed",
        createdAt: "2026-12-06T01:00:00Z",
        updatedAt: "2026-12-06T06:00:00Z",
        workerCount: 1,
        completedWorkers: 1,
        activeWorkers: 0,
        waitingDecisionWorkers: 0,
        failedWorkers: 0,
        unmergedWorkers: 1,
        messageCount: 1,
      },
    ],
    locale: "zh-CN",
  });

  // Badge count = 1 (waiting_decision) + 1 (pi running) + 1 (needs_review) = 3
  assert.equal(mixedSnapshot.badgeCount, 3);
  assert.equal(computeUnifiedTasksBadgeCount(mixedSnapshot.allItems), 3);
  assert.deepEqual(
    mixedSnapshot.activeItems.map((item) => item.status),
    ["waiting_decision", "running", "needs_review"],
  );
  assert.equal(mixedSnapshot.historyItems.length, 16);
  // Most recent history item is Codex completed (2026-12-06T04:00:00.000Z)
  assert.equal(mixedSnapshot.historyItems[0].id, "codex:cx-done");

  const partitioned = partitionUnifiedTasks(mixedSnapshot.allItems);
  assert.equal(partitioned.activeItems.length, 3);
  assert.equal(partitioned.historyItems.length, 16);
});

test("swarm board session scoping helpers and sync hook isolate current session family", async () => {
  const { readFile } = await import("node:fs/promises");
  const { isSwarmBoardOwnedBySession, filterSwarmBoardsForSession } = await jiti.import("./swarm-list-lite.ts");
  const boards = [
    { id: "own", parentSessionId: "sess-a" },
    { id: "other", parentSessionId: "sess-b" },
    { id: "legacy" },
  ];
  assert.equal(isSwarmBoardOwnedBySession(boards[0], "sess-a"), true);
  assert.equal(isSwarmBoardOwnedBySession(boards[1], "sess-a"), false);
  assert.equal(isSwarmBoardOwnedBySession(boards[2], "sess-a"), false);
  assert.deepEqual(filterSwarmBoardsForSession(boards, "sess-a").map((b) => b.id), ["own"]);
  assert.deepEqual(filterSwarmBoardsForSession(boards, null), []);

  const syncSource = await readFile(new URL("../components/app-shell/useUnifiedTasksSync.ts", import.meta.url), "utf8");
  assert.match(syncSource, /\?sessionId=\$\{encodeURIComponent\(normalizedScope\)\}/);
  assert.match(syncSource, /filterSwarmBoardsForSession\(detail\.boards, currentScope\)/);
  assert.match(syncSource, /filterSwarmBoardsForSession\(boards, scopeSessionIdRef\.current\)/);

  const chatSwarmSource = await readFile(new URL("../components/chat-window/useChatWindowSwarmAndStats.ts", import.meta.url), "utf8");
  assert.match(chatSwarmSource, /\?sessionId=\$\{encodeURIComponent\(activeSid\)\}/);
  assert.doesNotMatch(chatSwarmSource, /\?\? \(activeSid \? boards\.find\(\(b\) => b\.parentSessionId === activeSid\) : undefined\)\s*\?\? boards\[0\]/);
});
