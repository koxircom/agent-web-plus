import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: {
    "@": process.cwd(),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
});

const { createSwarmBoardStore, subscribeSwarmBoardEvents } = await jiti.import("./swarm-board-store.ts");
const {
  SWARM_POST_MESSAGE_TOOL,
  SWARM_READ_BOARD_TOOL,
  SWARM_SPAWN_WORKER_TOOL,
  createSwarmSpawnWorkerTool,
  createSwarmWorkerTools,
  mergeSwarmToolsIntoAllowlist,
} = await jiti.import("./swarm-worker-tools.ts");

async function createTempStore(t) {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-swarm-tools-")));
  const agentDir = path.join(root, "agent");
  const workDir = path.join(root, "work");
  await mkdir(agentDir, { recursive: true });
  await mkdir(workDir, { recursive: true });
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    agentDir,
    workDir,
    store: createSwarmBoardStore({ agentDir }),
  };
}

test("swarm_read_board supports sinceSeq, limit, path/secret redaction, and length cap", async (t) => {
  const { workDir, store } = await createTempStore(t);
  const board = store.createBoard({
    title: "工具读取测试",
    goal: `读取 ${workDir}/secret.txt ghp_secret1234567890abcdef`,
    cwd: workDir,
    executionBackend: "durable",
    workers: [
      { id: "impl", name: "impl", role: "实现", task: "写代码" },
      { id: "verifier", name: "verifier", role: "验收", task: "核查", needs: ["impl"], isolation: "shared" },
    ],
  });

  store.appendMessage(board.id, { from: "impl", text: "进度 1: 已扫描接口" });
  store.appendMessage(board.id, { from: "impl", text: `进度 2: 路径 ${workDir}/a.ts token=sk-proj-secret1234567890` });
  store.appendMessage(board.id, { from: "verifier", text: "进度 3: 准备校验" });

  const tools = createSwarmWorkerTools({
    swarmId: board.id,
    workerId: "impl",
    workerName: "impl",
    readOnly: false,
    store,
    spawnDynamicWorker: async () => {
      throw new Error("unused");
    },
    redactPaths: [workDir],
  });

  const readTool = tools.find((item) => item.name === SWARM_READ_BOARD_TOOL);
  assert.ok(readTool, "swarm_read_board must be created");
  assert.equal(readTool.annotations?.readOnlyHint, true);

  const resAll = await readTool.execute("tc-1", { sinceSeq: 1, limit: 2 });
  assert.notEqual(resAll.isError, true);
  const text = resAll.content[0].text;
  assert.match(text, /后端: durable/);
  assert.match(text, /#3/);
  assert.match(text, /#4/);
  assert.doesNotMatch(text, /#2 \[update\] impl: 进度 1/);
  assert.equal(text.includes(workDir), false, "host workspace path must be redacted");
  assert.equal(text.includes("ghp_secret1234567890abcdef"), false, "github token must be redacted");
  assert.equal(text.includes("sk-proj-secret1234567890"), false, "api key must be redacted");
  assert.equal(resAll.details.returnedMessages, 2);
});

test("swarm_post_message persists messages with mentions/kinds and emits realtime event", async (t) => {
  const { workDir, store } = await createTempStore(t);
  const board = store.createBoard({
    title: "消息工具测试",
    goal: "测试 Worker 主动发消息",
    cwd: workDir,
    workers: [
      { id: "impl", name: "impl", role: "实现", task: "实现" },
      { id: "verifier", name: "verifier", role: "验收", task: "验收", needs: ["impl"], isolation: "shared" },
    ],
  });

  const events = [];
  const unsub = subscribeSwarmBoardEvents(board.id, (ev) => events.push(ev));
  t.after(unsub);

  const tools = createSwarmWorkerTools({
    swarmId: board.id,
    workerId: "impl",
    workerName: "impl",
    readOnly: true,
    store,
  });
  const postTool = tools.find((item) => item.name === SWARM_POST_MESSAGE_TOOL);
  assert.ok(postTool);

  const emptyErr = await postTool.execute("tc-empty", { body: "   ", kind: "chat" });
  assert.equal(emptyErr.isError, true);

  const handoffRes = await postTool.execute("tc-handoff", {
    body: "接口层已完成，请接手验收",
    mentions: ["verifier"],
    kind: "handoff",
  });
  assert.notEqual(handoffRes.isError, true);
  assert.equal(handoffRes.details.toolKind, "handoff");
  assert.deepEqual(handoffRes.details.mentions, ["verifier"]);

  const reqRes = await postTool.execute("tc-decision", {
    body: "需要确认是否保留旧接口",
    mentions: ["@all"],
    kind: "decision_request",
  });
  assert.notEqual(reqRes.isError, true);

  const updated = store.getBoard(board.id);
  const lastTwo = updated.messages.slice(-2);
  assert.match(lastTwo[0].text, /\[交接\] 接口层已完成/);
  assert.deepEqual(lastTwo[0].mentions, ["verifier"]);
  assert.match(lastTwo[1].text, /\[请示拍板\] 需要确认是否保留旧接口/);
  assert.deepEqual(lastTwo[1].mentions, ["all"]);
  assert.ok(events.some((e) => e.type === "message_posted" && e.message?.seq === lastTwo[0].seq));
});

test("enforces read-only guard on swarm_spawn_worker and merges roleTools allowlists safely", async (t) => {
  const { workDir, store } = await createTempStore(t);
  const board = store.createBoard({
    title: "权限边界测试",
    goal: "验证只读角色禁止派生",
    cwd: workDir,
    workers: [{ id: "verifier", name: "verifier", rolePreset: "verifier", task: "核查" }],
  });

  let spawnCalled = false;
  const roTools = createSwarmWorkerTools({
    swarmId: board.id,
    workerId: "verifier",
    workerName: "verifier",
    readOnly: true,
    store,
    spawnDynamicWorker: async () => {
      spawnCalled = true;
      throw new Error("should not be called");
    },
  });
  assert.deepEqual(
    roTools.map((tItem) => tItem.name),
    [SWARM_READ_BOARD_TOOL, SWARM_POST_MESSAGE_TOOL],
  );
  assert.equal(roTools.some((tItem) => tItem.name === SWARM_SPAWN_WORKER_TOOL), false);

  // Even direct tool execution refuses when readOnly=true
  const directSpawnTool = createSwarmSpawnWorkerTool({
    swarmId: board.id,
    workerId: "verifier",
    workerName: "verifier",
    readOnly: true,
    store,
    spawnDynamicWorker: async () => {
      spawnCalled = true;
      return board.workers[0];
    },
  });
  const denied = await directSpawnTool.execute("tc-deny", {
    name: "rogue-child",
    prompt: "尝试越权写操作",
  });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /只读/);
  assert.equal(spawnCalled, false);

  // Writable worker receives all 3 tools and executes spawnDynamicWorker
  let capturedSpawnArgs = null;
  const rwTools = createSwarmWorkerTools({
    swarmId: board.id,
    workerId: "impl",
    workerName: "impl",
    readOnly: false,
    store,
    spawnDynamicWorker: async (swarmId, parentWorkerId, input) => {
      capturedSpawnArgs = { swarmId, parentWorkerId, input };
      return {
        id: "helper-tests",
        name: input.name,
        role: input.role || input.name,
        task: input.prompt,
        status: "waiting",
        outcome: "pending",
        needs: input.dependsOn ?? [],
        onUpstreamFailure: "skip",
        isolation: input.isolation ?? "worktree",
        effectiveIsolation: "worktree",
        worktreeBranch: `swarm/${swarmId}/helper-tests`,
        gateRepairs: 0,
        spawnedByWorkerId: parentWorkerId,
        updatedAt: new Date().toISOString(),
      };
    },
  });
  assert.deepEqual(
    rwTools.map((tItem) => tItem.name),
    [SWARM_READ_BOARD_TOOL, SWARM_POST_MESSAGE_TOOL, SWARM_SPAWN_WORKER_TOOL],
  );
  const spawnTool = rwTools.find((tItem) => tItem.name === SWARM_SPAWN_WORKER_TOOL);
  const okSpawn = await spawnTool.execute("tc-spawn", {
    name: "helper-tests",
    role: "测试补齐",
    prompt: "补充单元测试",
    dependsOn: ["verifier"],
    profile: "worker",
    isolation: "worktree",
  });
  assert.notEqual(okSpawn.isError, true);
  assert.equal(capturedSpawnArgs?.swarmId, board.id);
  assert.equal(capturedSpawnArgs?.parentWorkerId, "impl");
  assert.equal(capturedSpawnArgs?.input.name, "helper-tests");
  assert.match(okSpawn.content[0].text, /@helper-tests/);

  // Role tools allowlist merging
  assert.deepEqual(
    mergeSwarmToolsIntoAllowlist(["read", "grep", "find", "ls", "bash"], true),
    ["read", "grep", "find", "ls", "bash", SWARM_READ_BOARD_TOOL, SWARM_POST_MESSAGE_TOOL],
  );
  assert.deepEqual(
    mergeSwarmToolsIntoAllowlist(["read", "write", "edit"], false),
    ["read", "write", "edit", SWARM_READ_BOARD_TOOL, SWARM_POST_MESSAGE_TOOL, SWARM_SPAWN_WORKER_TOOL],
  );
  assert.equal(mergeSwarmToolsIntoAllowlist(undefined, false), undefined);
});
