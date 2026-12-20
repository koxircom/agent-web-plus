import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  SwarmStoreError,
  SWARM_OWNER_LEASE_TIMEOUT_MS,
  createSwarmBoardStore,
  isSwarmBoardOwnerAlive,
  isValidSwarmId,
  parseSwarmMentions,
  sanitizeSwarmText,
  subscribeSwarmBoardEvents,
} from "./swarm-board-store.ts";
import { isTerminalBoardStatus } from "./swarm-types.ts";

function makeTempAgentDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-swarm-store-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("persists boards atomically with 0o600 permissions under <agent-dir>/state/swarm-boards", (t) => {
  const agentDir = makeTempAgentDir(t);
  let now = Date.parse("2026-11-29T06:00:00.000Z");
  const store = createSwarmBoardStore({ agentDir, nowFn: () => now });

  const created = store.createBoard({
    id: "swarm-alpha-01",
    title: "重构鉴权模块",
    goal: "并行完成后端与单测",
    parentSessionId: "sess-parent-1",
    cwd: path.join(agentDir, "workspace-demo"),
    isGitRepo: true,
    baseBranch: "main",
    maxConcurrency: 4,
    defaultIsolation: "worktree",
    workers: [
      { name: "backend", role: "后端实现", task: "实现 API 与存储" },
      { name: "verifier", role: "验收测试", task: "验证全量用例", needs: ["backend"], isolation: "shared" },
    ],
  });

  assert.equal(created.id, "swarm-alpha-01");
  assert.equal(created.workspaceLabel, "workspace-demo");
  assert.equal(created.workers.length, 2);
  assert.equal(created.tasks.length, 2);
  assert.equal(created.workers[1].needs[0], created.workers[0].id);
  assert.equal(created.lastSeq, 1);
  assert.equal(created.messages.length, 1);

  const expectedFile = path.join(agentDir, "state", "swarm-boards", "swarm-alpha-01.json");
  assert.equal(fs.existsSync(expectedFile), true);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(expectedFile).mode & 0o777, 0o600);
  }

  // Public board never leaks host cwd or agentDir.
  const serialized = JSON.stringify(created);
  assert.equal(serialized.includes(agentDir), false);

  const list = store.listBoards();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "swarm-alpha-01");
  assert.equal(list[0].workerCount, 2);

  // Filter by parentSessionId
  assert.equal(store.listBoards({ parentSessionId: "sess-parent-1" }).length, 1);
  assert.equal(store.listBoards({ parentSessionId: "other-session" }).length, 0);

  // Reload from disk via a second store instance
  const store2 = createSwarmBoardStore({ agentDir });
  const reloaded = store2.getBoard("swarm-alpha-01");
  assert.deepEqual(reloaded, created);

  assert.equal(store2.deleteBoard("swarm-alpha-01"), true);
  assert.equal(store2.getBoard("swarm-alpha-01"), null);
  assert.equal(store2.deleteBoard("swarm-alpha-01"), false);
});

test("rejects path traversal and unsafe swarm IDs", (t) => {
  const agentDir = makeTempAgentDir(t);
  const store = createSwarmBoardStore({ agentDir });

  for (const unsafe of [
    "",
    "..",
    "../escape",
    "a/b",
    "a\\b",
    "bad id with space",
    ".hidden",
    "foo..bar",
    "a".repeat(120),
  ]) {
    assert.equal(isValidSwarmId(unsafe), false, `expected invalid id: ${unsafe}`);
    assert.throws(
      () => store.getBoard(unsafe),
      (err) => err instanceof SwarmStoreError && err.code === "invalid-id",
    );
  }
});

test("enforces monotonic message seq, @mention parsing, status transitions, and event bus delivery", (t) => {
  const agentDir = makeTempAgentDir(t);
  let now = Date.parse("2026-11-29T06:10:00.000Z");
  const store = createSwarmBoardStore({ agentDir, nowFn: () => now });

  const board = store.createBoard({
    id: "swarm-events-01",
    goal: "测试状态迁移与消息板",
    workers: [
      { name: "api-worker", role: "API", task: "写接口" },
      { name: "qa-worker", role: "QA", task: "跑单测", needs: ["api-worker"] },
    ],
  });

  const received = [];
  const unsubscribe = subscribeSwarmBoardEvents(board.id, (ev) => {
    received.push(ev);
  });
  t.after(unsubscribe);

  now += 1000;
  const w1 = store.updateWorker(board.id, "api-worker", {
    status: "working",
    worktreeBranch: "swarm/events/api-worker",
  });
  assert.equal(w1.worker.status, "working");

  now += 1000;
  const t1 = store.updateTask(board.id, "task-api-worker", { status: "claimed" });
  assert.equal(t1.task.status, "claimed");
  const t2 = store.updateTask(board.id, "task-api-worker", { status: "running" });
  assert.equal(t2.task.status, "running");
  const t3 = store.updateTask(board.id, "task-api-worker", { status: "done", summary: "API 已完成" });
  assert.equal(t3.task.status, "done");

  // Terminal task cannot transition back to pending.
  assert.throws(
    () => store.updateTask(board.id, "task-api-worker", { status: "pending" }),
    (err) => err instanceof SwarmStoreError && err.code === "invalid-transition",
  );

  // Append messages with monotonic seq and mention parsing (including Chinese punctuation).
  now += 1000;
  const m1 = store.appendMessage(board.id, {
    from: "coordinator",
    kind: "steer",
    text: "请 @api-worker 与 @all 注意，先补齐边界测试，再通知@qa-worker！",
  });
  assert.equal(m1.message.seq, 2);
  assert.deepEqual(m1.message.mentions, ["api-worker", "all", "qa-worker"]);

  now += 1000;
  const m2 = store.appendMessage(board.id, {
    from: "api-worker",
    kind: "done",
    text: "已完成修改 /Users/demo/secret/file.ts token=ghp_testfixture1234567890abcdef",
  });
  assert.equal(m2.message.seq, 3);
  assert.equal(m2.message.text.includes("/Users/demo"), false);
  assert.equal(m2.message.text.includes("ghp_testfixture1234567890abcdef"), false);
  assert.match(m2.message.text, /\[path\]/);
  assert.match(m2.message.text, /\[redacted\]/);

  // Event bus delivered worker_updated, task_updated x3, message_posted x2
  assert.equal(received.length, 6);
  assert.equal(received[0].type, "worker_updated");
  assert.equal(received[4].type, "message_posted");
  assert.equal(received[4].message.seq, 2);
  assert.equal(received[5].type, "message_posted");
  assert.equal(received[5].message.seq, 3);

  unsubscribe();
  store.appendMessage(board.id, { from: "user", text: "after unsubscribe" });
  assert.equal(received.length, 6);
});

test("parseSwarmMentions and sanitizeSwarmText handle edge cases cleanly", () => {
  assert.deepEqual(
    parseSwarmMentions("@All 请看 @Backend 和 @backend，忽略 foo@example.com", [
      { id: "backend", name: "Backend" },
    ]),
    ["all", "Backend"],
  );

  const sanitized = sanitizeSwarmText("Error in lib/swarm-types.ts at /tmp/secret/run.log and C:\\Users\\demo\\x.ts", {
    redactPaths: ["/custom/host/repo"],
  });
  assert.match(sanitized, /lib\/swarm-types\.ts/);
  assert.equal(sanitized.includes("/tmp/secret"), false);
  assert.equal(sanitized.includes("C:\\Users\\demo"), false);
});

test("supports planning replaceBoardPlan, markBoardInterrupted, prepareBoardForResume, and non-terminal planning/interrupted statuses", (t) => {
  assert.equal(isTerminalBoardStatus("planning"), false);
  assert.equal(isTerminalBoardStatus("interrupted"), false);

  const agentDir = makeTempAgentDir(t);
  let now = Date.parse("2026-11-29T07:00:00.000Z");
  const store = createSwarmBoardStore({ agentDir, nowFn: () => now });

  const planningBoard = store.createBoard({
    id: "swarm-plan-resume-01",
    goal: "自动规划并断点续跑",
    initialStatus: "planning",
    planMode: "auto",
    workers: [],
  });
  assert.equal(planningBoard.status, "planning");
  assert.equal(planningBoard.planMode, "auto");
  assert.equal(planningBoard.workers.length, 0);

  now += 1000;
  const planned = store.replaceBoardPlan(planningBoard.id, {
    planMode: "auto",
    planSummary: "拆解为 scout -> worker -> verifier",
    status: "running",
    workers: [
      { id: "scout", name: "scout", role: "侦察", task: "扫描文件", isolation: "shared" },
      { id: "worker", name: "worker", role: "实现", task: "写代码", needs: ["scout"] },
      { id: "verifier", name: "verifier", role: "验收", task: "跑测试", needs: ["worker"], isolation: "shared" },
    ],
    messageText: "规划完成",
  });
  assert.equal(planned.status, "running");
  assert.equal(planned.workers.length, 3);
  assert.equal(planned.tasks.length, 3);
  assert.equal(planned.planSummary, "拆解为 scout -> worker -> verifier");

  // Simulate scout done, worker working, verifier waiting
  store.updateWorker(planningBoard.id, "scout", { status: "done", outcome: "passed", summary: "侦察完成" });
  store.updateTask(planningBoard.id, "scout", { status: "done", summary: "侦察完成" });
  store.updateWorker(planningBoard.id, "worker", { status: "working", worktreeBranch: "swarm/p/worker" });

  now += 1000;
  const interrupted = store.markBoardInterrupted(planningBoard.id, "服务重启");
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.interruptedReason, "服务重启");
  assert.equal(interrupted.workers.find((w) => w.id === "scout")?.status, "done");
  assert.equal(interrupted.workers.find((w) => w.id === "scout")?.summary, "侦察完成");
  assert.equal(interrupted.workers.find((w) => w.id === "worker")?.status, "blocked");
  assert.match(interrupted.workers.find((w) => w.id === "worker")?.error ?? "", /恢复执行/);
  assert.equal(interrupted.workers.find((w) => w.id === "verifier")?.status, "waiting");

  now += 1000;
  const resumed = store.prepareBoardForResume(planningBoard.id);
  assert.equal(resumed.status, "running");
  assert.equal(resumed.resumeCount, 1);
  assert.equal(resumed.workers.find((w) => w.id === "scout")?.status, "done", "done worker preserved");
  assert.equal(resumed.workers.find((w) => w.id === "worker")?.status, "waiting", "blocked worker reset to waiting");
  assert.equal(resumed.workers.find((w) => w.id === "verifier")?.status, "waiting");

  // Running board cannot be prepared for resume
  assert.throws(
    () => store.prepareBoardForResume(planningBoard.id),
    (err) => err instanceof SwarmStoreError && err.statusCode === 409,
  );
});

test("T5 contract: persists artifact, verificationState, verifiedArtifactShas, and marks verified workers stale when upstream artifact headSha advances", (t) => {
  const agentDir = makeTempAgentDir(t);
  const store = createSwarmBoardStore({ agentDir });
  const board = store.createBoard({
    id: "swarm-t5-store",
    goal: "测试产物契约与过期检测",
    cwd: path.join(agentDir, "ws"),
    isGitRepo: true,
    workers: [
      { id: "impl", name: "impl", role: "实现", task: "写代码", isolation: "worktree" },
      { id: "verify", name: "verify", role: "验收", task: "验收代码", needs: ["impl"], isolation: "shared", gateCommand: "npm test" },
    ],
  });

  store.updateWorker(board.id, "impl", {
    status: "done",
    outcome: "unverified",
    verificationState: "unverified",
    verificationEvidence: "none",
    artifact: {
      baseSha: "1111111111111111111111111111111111111111",
      headSha: "2222222222222222222222222222222222222222",
      changedFiles: ["src/a.ts", path.join(agentDir, "secret.txt")],
      commitCount: 1,
      worktreeBranch: "swarm/swarm-t5-store/impl",
      capturedAt: new Date().toISOString(),
    },
  });

  store.updateWorker(board.id, "verify", {
    status: "done",
    outcome: "passed",
    verificationState: "verified",
    verificationEvidence: "objective_gate",
    verifiedArtifactShas: { impl: "2222222222222222222222222222222222222222" },
  });

  const saved = store.getBoard(board.id);
  const impl = saved.workers.find((w) => w.id === "impl");
  const verify = saved.workers.find((w) => w.id === "verify");
  assert.equal(impl.outcome, "unverified");
  assert.equal(impl.artifact.headSha, "2222222222222222222222222222222222222222");
  assert.equal(JSON.stringify(impl).includes(agentDir), false);
  assert.equal(verify.verificationState, "verified");
  assert.equal(verify.verifiedArtifactShas.impl, "2222222222222222222222222222222222222222");

  // Advance impl's artifact headSha -> verify automatically becomes stale!
  store.updateWorker(board.id, "impl", {
    artifact: {
      headSha: "3333333333333333333333333333333333333333",
      changedFiles: ["src/a.ts", "src/b.ts"],
      commitCount: 2,
      capturedAt: new Date().toISOString(),
    },
  });

  const afterAdvance = store.getBoard(board.id);
  const staleVerify = afterAdvance.workers.find((w) => w.id === "verify");
  assert.equal(staleVerify.verificationState, "stale");
  assert.equal(staleVerify.outcome, "unverified");
});

test("owner lease claim, touch, clear and liveness checks prevent cross-process hijack", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-swarm-owner-"));
  let nowMs = 1_700_000_000_000;
  const store = createSwarmBoardStore({ boardsDir: dir, nowFn: () => nowMs });
  store.createBoard({
    id: "sw-owner-test",
    goal: "test owner lease",
    cwd: dir,
    workers: [{ id: "w1", name: "w1", task: "noop", isolation: "shared" }],
  });

  const leaseA = {
    pid: process.pid,
    instanceId: "inst-a",
    hostname: os.hostname(),
    startedAt: new Date(nowMs).toISOString(),
    heartbeatAt: new Date(nowMs).toISOString(),
  };
  const leaseB = {
    pid: process.pid,
    instanceId: "inst-b",
    hostname: os.hostname(),
    startedAt: new Date(nowMs).toISOString(),
    heartbeatAt: new Date(nowMs).toISOString(),
  };

  assert.equal(isSwarmBoardOwnerAlive(leaseA, nowMs), true);
  assert.equal(isSwarmBoardOwnerAlive({ ...leaseA, pid: 999999999 }, nowMs), false);
  assert.equal(isSwarmBoardOwnerAlive(leaseA, nowMs + SWARM_OWNER_LEASE_TIMEOUT_MS + 1), false);

  assert.equal(store.claimBoardOwner("sw-owner-test", leaseA).claimed, true);
  const blocked = store.claimBoardOwner("sw-owner-test", leaseB);
  assert.equal(blocked.claimed, false);
  assert.equal(blocked.existingOwner?.instanceId, "inst-a");

  nowMs += 30_000;
  assert.equal(store.touchBoardOwner("sw-owner-test", "inst-b"), false);
  assert.equal(store.touchBoardOwner("sw-owner-test", "inst-a"), true);

  assert.equal(store.clearBoardOwner("sw-owner-test", "inst-b"), false);
  assert.equal(store.clearBoardOwner("sw-owner-test", "inst-a"), true);
  assert.equal(store.claimBoardOwner("sw-owner-test", leaseB).claimed, true);
});
