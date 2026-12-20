import assert from "node:assert/strict";
import test from "node:test";
import {
  SWARM_COMMAND_NAME,
  executeSwarmSlashCommand,
  formatSwarmHelpText,
  isBareSwarmCommandText,
  isSwarmCommandText,
  parseSwarmCommand,
} from "./swarm-command.ts";

test("isSwarmCommandText matches only exact /swarm commands", () => {
  assert.equal(SWARM_COMMAND_NAME, "swarm");
  assert.equal(isSwarmCommandText("/swarm"), true);
  assert.equal(isSwarmCommandText("  /swarm status"), true);
  assert.equal(isSwarmCommandText("/swarm\n重构鉴权"), true);
  assert.equal(isSwarmCommandText("/swarm2 test"), false);
  assert.equal(isSwarmCommandText("/swarms"), false);
  assert.equal(isSwarmCommandText("swarm status"), false);
});

test("parseSwarmCommand parses start, status, stop, steer, help, flags, and escape separator", () => {
  assert.equal(parseSwarmCommand("普通聊天消息"), null);

  const empty = parseSwarmCommand("/swarm");
  assert.equal(empty?.kind, "help");
  assert.equal(empty?.error, undefined);

  const help = parseSwarmCommand("/swarm help");
  assert.equal(help?.kind, "help");
  assert.match(formatSwarmHelpText(), /\/swarm steer/);

  const statusAll = parseSwarmCommand("/swarm status");
  assert.deepEqual(statusAll, { kind: "status", raw: "/swarm status" });

  const statusOne = parseSwarmCommand("/swarm status swarm-2026-abcd");
  assert.equal(statusOne?.kind, "status");
  assert.equal(statusOne?.swarmId, "swarm-2026-abcd");

  const stopOne = parseSwarmCommand("/swarm stop swarm-2026-abcd 发现回归");
  assert.equal(stopOne?.kind, "stop");
  assert.equal(stopOne?.swarmId, "swarm-2026-abcd");
  assert.equal(stopOne?.reason, "发现回归");

  const steer = parseSwarmCommand("/swarm steer @backend 请补充 DAG 环依赖单测");
  assert.equal(steer?.kind, "steer");
  assert.equal(steer?.worker, "backend");
  assert.equal(steer?.instruction, "请补充 DAG 环依赖单测");

  const steerWithId = parseSwarmCommand("/swarm steer --id swarm-99 qa 改用只读核验");
  assert.equal(steerWithId?.kind, "steer");
  assert.equal(steerWithId?.swarmId, "swarm-99");
  assert.equal(steerWithId?.worker, "qa");
  assert.equal(steerWithId?.instruction, "改用只读核验");

  const badSteer = parseSwarmCommand("/swarm steer backend");
  assert.equal(badSteer?.kind, "help");
  assert.ok(badSteer?.error);

  const start = parseSwarmCommand(
    '/swarm -c 4 --isolation worktree --gate "npm run typecheck" --expect "0 errors" --workers api,ui,qa 完成 v1.8.0 协作模块',
  );
  assert.equal(start?.kind, "start");
  assert.equal(start?.goal, "完成 v1.8.0 协作模块");
  assert.equal(start?.options.maxConcurrency, 4);
  assert.equal(start?.options.isolation, "worktree");
  assert.equal(start?.options.gateCommand, "npm run typecheck");
  assert.equal(start?.options.gateExpect, "0 errors");
  assert.deepEqual(start?.options.workers, ["api", "ui", "qa"]);

  const escaped = parseSwarmCommand("/swarm -- status 检查状态页渲染");
  assert.equal(escaped?.kind, "start");
  assert.equal(escaped?.goal, "status 检查状态页渲染");

  const badConcurrency = parseSwarmCommand("/swarm --concurrency 9 做个大任务");
  assert.equal(badConcurrency?.kind, "help");
  assert.match(badConcurrency?.error ?? "", /1–6/);
});

test("executeSwarmSlashCommand dispatches all subcommands cleanly", async () => {
  const sampleBoard = {
    version: 1,
    id: "swarm-demo-01",
    title: "测试目标",
    goal: "测试目标",
    isGitRepo: true,
    baseBranch: "main",
    status: "running",
    maxConcurrency: 3,
    defaultIsolation: "worktree",
    workers: [
      {
        id: "backend",
        name: "backend",
        role: "后端",
        task: "写后端",
        status: "working",
        outcome: "pending",
        needs: [],
        onUpstreamFailure: "skip",
        isolation: "worktree",
        worktreeBranch: "swarm/demo/backend",
        gateRepairs: 0,
        updatedAt: "2026-11-29T06:00:00.000Z",
      },
    ],
    tasks: [],
    messages: [],
    lastSeq: 1,
    merges: [],
    createdAt: "2026-11-29T06:00:00.000Z",
    updatedAt: "2026-11-29T06:00:00.000Z",
  };

  const calls = [];
  const adapter = {
    async startSwarm(params) {
      calls.push(["start", params]);
      return sampleBoard;
    },
    async getStatus(params) {
      calls.push(["status", params]);
      return { board: sampleBoard, boards: [] };
    },
    async stopSwarm(params) {
      calls.push(["stop", params]);
      return { board: { ...sampleBoard, status: "aborted" }, stoppedWorkers: ["backend"] };
    },
    async steerWorker(params) {
      calls.push(["steer", params]);
      return {
        board: sampleBoard,
        worker: sampleBoard.workers[0],
        message: {
          seq: 2,
          from: "user",
          mentions: ["backend"],
          text: `@backend ${params.instruction}`,
          createdAt: "2026-11-29T06:01:00.000Z",
          kind: "steer",
        },
        deliveredToRuntime: true,
      };
    },
  };

  const ctx = { sessionId: "sess-1", cwd: "/tmp/demo" };
  const notSwarm = await executeSwarmSlashCommand(ctx, "hello", adapter);
  assert.equal(notSwarm.handled, false);

  const started = await executeSwarmSlashCommand(ctx, "/swarm --shared 构建看板", adapter);
  assert.equal(started.handled, true);
  assert.equal(started.ok, true);
  assert.equal(started.subcommand, "start");
  assert.match(started.text, /swarm-demo-01/);

  const status = await executeSwarmSlashCommand(ctx, "/swarm status swarm-demo-01", adapter);
  assert.equal(status.handled, true);
  assert.equal(status.ok, true);
  assert.match(status.text, /backend/);

  const steered = await executeSwarmSlashCommand(ctx, "/swarm steer @backend 补齐测试", adapter);
  assert.equal(steered.handled, true);
  assert.equal(steered.ok, true);
  assert.match(steered.text, /#2/);

  const stopped = await executeSwarmSlashCommand(ctx, "/swarm stop swarm-demo-01", adapter);
  assert.equal(stopped.handled, true);
  assert.equal(stopped.ok, true);
  assert.match(stopped.text, /已中止/);

  assert.equal(calls.length, 4);
});

test("isBareSwarmCommandText matches only bare /swarm without subcommands or goal args", () => {
  assert.equal(isBareSwarmCommandText("/swarm"), true);
  assert.equal(isBareSwarmCommandText("  /swarm   "), true);
  assert.equal(isBareSwarmCommandText("/swarm status"), false);
  assert.equal(isBareSwarmCommandText("/swarm 实现登录"), false);
  assert.equal(isBareSwarmCommandText("/swarms"), false);
});

test("parseSwarmCommand & executeSwarmSlashCommand support --chain <name> and --chain=<name>", async () => {
  const parsed = parseSwarmCommand("/swarm --chain feature --concurrency 3 实现登录鉴权");
  assert.equal(parsed?.kind, "start");
  if (parsed?.kind === "start") {
    assert.equal(parsed.options.chain, "feature");
    assert.equal(parsed.options.maxConcurrency, 3);
    assert.equal(parsed.goal, "实现登录鉴权");
  }

  const parsedEq = parseSwarmCommand("/swarm --chain=audit 全仓安全检查");
  assert.equal(parsedEq?.kind, "start");
  if (parsedEq?.kind === "start") {
    assert.equal(parsedEq.options.chain, "audit");
    assert.equal(parsedEq.goal, "全仓安全检查");
  }

  let capturedChain = "";
  const res = await executeSwarmSlashCommand(
    { sessionId: "sess-chain-1", cwd: "/tmp/demo" },
    "/swarm --chain=parallel-fix 修复并发竞态",
    {
      async startSwarm(params) {
        capturedChain = params.chain ?? "";
        return {
          version: 1,
          id: "swarm-chain-01",
          title: "Chain 测试",
          goal: params.goal,
          isGitRepo: false,
          status: "running",
          maxConcurrency: params.maxConcurrency,
          defaultIsolation: params.isolation,
          workers: [],
          tasks: [],
          messages: [],
          lastSeq: 1,
          merges: [],
          createdAt: "2026-11-29T06:00:00.000Z",
          updatedAt: "2026-11-29T06:00:00.000Z",
        };
      },
      async getStatus() {
        return { board: null, boards: [] };
      },
      async stopSwarm() {
        return { board: null, stoppedWorkers: [] };
      },
      async steerWorker() {
        throw new Error("unused");
      },
    },
  );
  assert.equal(res.handled, true);
  assert.equal(res.ok, true);
  assert.equal(capturedChain, "parallel-fix");
});

test("parseSwarmCommand & executeSwarmSlashCommand support --auto/--no-auto and /swarm resume [id]", async () => {
  const autoStart = parseSwarmCommand("/swarm --auto 实现断点恢复");
  assert.equal(autoStart?.kind, "start");
  if (autoStart?.kind === "start") {
    assert.equal(autoStart.options.autoPlan, true);
    assert.equal(autoStart.goal, "实现断点恢复");
  }

  const noAutoStart = parseSwarmCommand("/swarm --no-auto 仅用默认模板");
  assert.equal(noAutoStart?.kind, "start");
  if (noAutoStart?.kind === "start") {
    assert.equal(noAutoStart.options.autoPlan, false);
    assert.equal(noAutoStart.goal, "仅用默认模板");
  }

  const resumeBare = parseSwarmCommand("/swarm resume");
  assert.deepEqual(resumeBare, { kind: "resume", raw: "/swarm resume" });

  const resumeWithId = parseSwarmCommand("/swarm resume swarm-2026-9999");
  assert.deepEqual(resumeWithId, {
    kind: "resume",
    raw: "/swarm resume swarm-2026-9999",
    swarmId: "swarm-2026-9999",
  });

  assert.match(formatSwarmHelpText(), /\/swarm resume/);
  assert.match(formatSwarmHelpText(), /--auto/);

  let capturedAutoPlan;
  let capturedResumeId;
  const sampleBoard = {
    version: 1,
    id: "swarm-res-1",
    title: "续跑测试",
    goal: "断点续跑",
    isGitRepo: false,
    status: "running",
    resumeCount: 2,
    maxConcurrency: 2,
    defaultIsolation: "shared",
    workers: [],
    tasks: [],
    messages: [],
    lastSeq: 1,
    merges: [],
    createdAt: "2026-11-29T06:00:00.000Z",
    updatedAt: "2026-11-29T06:00:00.000Z",
  };

  const adapter = {
    async startSwarm(params) {
      capturedAutoPlan = params.autoPlan;
      return sampleBoard;
    },
    async getStatus() {
      return { board: null, boards: [] };
    },
    async stopSwarm() {
      return { board: null, stoppedWorkers: [] };
    },
    async steerWorker() {
      throw new Error("unused");
    },
    async resumeSwarm(params) {
      capturedResumeId = params.swarmId;
      return { board: sampleBoard };
    },
  };

  const startRes = await executeSwarmSlashCommand(
    { sessionId: "sess-r1", cwd: "/tmp/demo" },
    "/swarm --no-auto 断点测试",
    adapter,
  );
  assert.equal(startRes.ok, true);
  assert.equal(capturedAutoPlan, false);

  const resumeRes = await executeSwarmSlashCommand(
    { sessionId: "sess-r1", cwd: "/tmp/demo" },
    "/swarm resume swarm-res-1",
    adapter,
  );
  assert.equal(resumeRes.handled, true);
  assert.equal(resumeRes.subcommand, "resume");
  assert.equal(resumeRes.ok, true);
  assert.equal(capturedResumeId, "swarm-res-1");
  assert.match(resumeRes.text, /第 2 次续跑/);

  // Backward-compatible adapter without resumeSwarm
  const legacyRes = await executeSwarmSlashCommand(
    { sessionId: "sess-r1" },
    "/swarm resume",
    {
      startSwarm: adapter.startSwarm,
      getStatus: adapter.getStatus,
      stopSwarm: adapter.stopSwarm,
      steerWorker: adapter.steerWorker,
    },
  );
  assert.equal(legacyRes.handled, true);
  assert.equal(legacyRes.subcommand, "resume");
  assert.equal(legacyRes.ok, false);
});

test("parseSwarmCommand & executeSwarmSlashCommand support --durable composed with --chain/--auto/--shared", async () => {
  const parsed = parseSwarmCommand("/swarm --durable --chain feature --shared --auto 构建持久协作任务");
  assert.equal(parsed?.kind, "start");
  if (parsed?.kind === "start") {
    assert.equal(parsed.options.executionBackend, "durable");
    assert.equal(parsed.options.chain, "feature");
    assert.equal(parsed.options.isolation, "shared");
    assert.equal(parsed.options.autoPlan, true);
    assert.equal(parsed.goal, "构建持久协作任务");
  }

  const parsedSubagent = parseSwarmCommand("/swarm --no-durable 普通模式");
  assert.equal(parsedSubagent?.kind, "start");
  if (parsedSubagent?.kind === "start") {
    assert.equal(parsedSubagent.options.executionBackend, "subagent");
  }

  assert.match(formatSwarmHelpText(), /--durable/);

  let capturedBackend;
  const res = await executeSwarmSlashCommand(
    { sessionId: "sess-dur-1", cwd: "/tmp/demo" },
    "/swarm --durable --shared 持久化执行测试",
    {
      async startSwarm(params) {
        capturedBackend = params.executionBackend;
        return {
          version: 1,
          id: "swarm-dur-1",
          title: "持久测试",
          goal: params.goal,
          isGitRepo: false,
          status: "running",
          maxConcurrency: params.maxConcurrency,
          defaultIsolation: params.isolation,
          executionBackend: params.executionBackend,
          workers: [],
          tasks: [],
          messages: [],
          lastSeq: 1,
          merges: [],
          createdAt: "2026-11-29T06:00:00.000Z",
          updatedAt: "2026-11-29T06:00:00.000Z",
        };
      },
      async getStatus() {
        return { board: null, boards: [] };
      },
      async stopSwarm() {
        return { board: null, stoppedWorkers: [] };
      },
      async steerWorker() {
        throw new Error("unused");
      },
    },
  );
  assert.equal(res.handled, true);
  assert.equal(res.ok, true);
  assert.equal(capturedBackend, "durable");
});

test("supports trailing /swarm suffix after goal text while ignoring prose and paths", () => {
  assert.equal(isSwarmCommandText("安装到群晖30141 ，同时提交到GitHub /swarm"), true);
  const trailing = parseSwarmCommand("安装到群晖30141 ，同时提交到GitHub /swarm");
  assert.equal(trailing?.kind, "start");
  assert.equal(trailing?.goal, "安装到群晖30141 ，同时提交到GitHub");
  assert.equal(trailing?.options.maxConcurrency, 3);

  const trailingWithFlags = parseSwarmCommand("修复所有测试 /swarm -c 4 --isolation shared");
  assert.equal(trailingWithFlags?.kind, "start");
  assert.equal(trailingWithFlags?.goal, "修复所有测试");
  assert.equal(trailingWithFlags?.options.maxConcurrency, 4);
  assert.equal(trailingWithFlags?.options.isolation, "shared");

  assert.equal(isSwarmCommandText("请问 /swarm 是什么功能？"), false);
  assert.equal(parseSwarmCommand("请问 /swarm 是什么功能？"), null);
  assert.equal(isSwarmCommandText("检查路径 /api/swarm"), false);
  assert.equal(isSwarmCommandText("请参考 `/swarm`"), false);
  assert.equal(isSwarmCommandText("```text\n目标 /swarm\n```"), false);
});
