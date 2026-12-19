import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const ORCHESTRATOR_SYMBOL = Symbol.for("pi-web:swarm-orchestrator-v1");
const STORE_SYMBOL = Symbol.for("pi-web:swarm-board-store-v1");

const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-swarm-route-test-")));
const agentDir = path.join(root, "agent");
const repoDir = path.join(root, "repo");
const outsideDir = path.join(root, "outside");
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousPassword = process.env.PI_WEB_PASSWORD;

process.env.PI_CODING_AGENT_DIR = agentDir;
delete process.env.PI_WEB_PASSWORD;
delete globalThis[ORCHESTRATOR_SYMBOL];
delete globalThis[STORE_SYMBOL];

await mkdir(path.join(agentDir, "sessions"), { recursive: true });
await mkdir(repoDir, { recursive: true });
await mkdir(outsideDir, { recursive: true });

function runGitSync(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      LC_ALL: "C",
      GIT_AUTHOR_NAME: "Route Test",
      GIT_AUTHOR_EMAIL: "route-test@example.invalid",
      GIT_COMMITTER_NAME: "Route Test",
      GIT_COMMITTER_EMAIL: "route-test@example.invalid",
    },
  }).trim();
}

runGitSync(repoDir, ["init", "-b", "main"]);
runGitSync(repoDir, ["config", "user.name", "Route Test"]);
runGitSync(repoDir, ["config", "user.email", "route-test@example.invalid"]);
runGitSync(repoDir, ["config", "commit.gpgsign", "false"]);
await writeFile(path.join(repoDir, "index.txt"), "base\n", "utf8");
runGitSync(repoDir, ["add", "index.txt"]);
runGitSync(repoDir, ["commit", "-m", "initial"]);

const jiti = createJiti(import.meta.url, {
  alias: {
    "@": process.cwd(),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
});

const { allowFileRoot } = await jiti.import("../../../lib/file-access.ts");
const { createSwarmBoardStore } = await jiti.import("../../../lib/swarm-board-store.ts");
const { createSwarmOrchestrator } = await jiti.import("../../../lib/swarm-orchestrator.ts");
const { createWebSessionToken, PI_WEB_SESSION_COOKIE } = await jiti.import("../../../lib/web-auth.ts");
const { CHECKPOINT_REF_ROOT } = await jiti.import("../../../lib/git-checkpoint.ts");
const listRoute = await jiti.import("./route.ts");
const detailRoute = await jiti.import("./[id]/route.ts");
const planRoute = await jiti.import("./plan/route.ts");

allowFileRoot(repoDir);

const mockOrchestrator = createSwarmOrchestrator({
  store: createSwarmBoardStore({ agentDir }),
  executor: {
    async runWorker(ctx) {
      if (ctx.worker.id === "writer") {
        await writeFile(
          path.join(ctx.workspaceCwd, "feature.txt"),
          `written by ${ctx.worker.name}\n`,
          "utf8",
        );
      }
      return {
        status: "done",
        summary: `完成 ${ctx.worker.name}（脱敏检查：${repoDir}/secret ghp_testfixture1234567890abcdef）`,
      };
    },
    async steerWorker() {
      return true;
    },
  },
});
globalThis[ORCHESTRATOR_SYMBOL] = mockOrchestrator;

after(async () => {
  delete globalThis[ORCHESTRATOR_SYMBOL];
  delete globalThis[STORE_SYMBOL];
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (previousPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = previousPassword;
  await rm(root, { recursive: true, force: true });
});

function makeReq(urlPath, method = "GET", body = undefined, headers = {}) {
  const initHeaders = {
    host: "localhost:30141",
    origin: "http://localhost:30141",
    "sec-fetch-site": "same-origin",
    ...headers,
  };
  if (body !== undefined && !Object.keys(initHeaders).some((k) => k.toLowerCase() === "content-type")) {
    initHeaders["content-type"] = "application/json";
  }
  return new Request(`http://localhost:30141${urlPath}`, {
    method,
    headers: initHeaders,
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

test("enforces same-origin, auth password, JSON content-type, allowed cwd, and input validation", async () => {
  // Cross-origin rejected
  const crossRes = await listRoute.GET(
    makeReq("/api/swarm", "GET", undefined, {
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    }),
  );
  assert.equal(crossRes.status, 403);

  // Auth enforced when PI_WEB_PASSWORD is set
  process.env.PI_WEB_PASSWORD = "test-swarm-password";
  try {
    const unauth = await listRoute.GET(makeReq("/api/swarm"));
    assert.equal(unauth.status, 401);

    const token = createWebSessionToken("test-swarm-password");
    const authed = await listRoute.GET(
      makeReq("/api/swarm", "GET", undefined, {
        cookie: `${PI_WEB_SESSION_COOKIE}=${token}`,
      }),
    );
    assert.equal(authed.status, 200);
  } finally {
    delete process.env.PI_WEB_PASSWORD;
  }

  // Non-JSON content-type rejected with 415
  const nonJson = await listRoute.POST(
    makeReq("/api/swarm", "POST", "hello", { "content-type": "text/plain" }),
  );
  assert.equal(nonJson.status, 415);

  // Disallowed cwd rejected with 403
  const forbiddenCwd = await listRoute.POST(
    makeReq("/api/swarm", "POST", { goal: "逃逸目录测试", cwd: outsideDir }),
  );
  assert.equal(forbiddenCwd.status, 403);

  // Cyclic DAG rejected with 400
  const cycleRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "循环依赖测试",
      cwd: repoDir,
      workers: [
        { id: "a", name: "a", task: "t1", needs: ["b"] },
        { id: "b", name: "b", task: "t2", needs: ["a"] },
      ],
    }),
  );
  assert.equal(cycleRes.status, 400);

  // Path traversal ID rejected with 400
  const badIdRes = await detailRoute.GET(makeReq("/api/swarm/.."), {
    params: Promise.resolve({ id: "../escape" }),
  });
  assert.equal(badIdRes.status, 400);

  // Unknown ID returns 404
  const notFoundRes = await detailRoute.GET(makeReq("/api/swarm/swarm-nonexistent"), {
    params: Promise.resolve({ id: "swarm-nonexistent" }),
  });
  assert.equal(notFoundRes.status, 404);
});

test("full REST lifecycle: create, list, detail+diffs (sanitized), post_message, steer, merge+checkpoint, stop, and cleanup", async () => {
  // 1. Create and start swarm in real Git repo
  const createRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      title: "API 全链路验收",
      goal: "验证创建、Diff、消息、纠偏与安全合入",
      parentSessionId: "sess-api-test-1",
      cwd: repoDir,
      maxConcurrency: 2,
      isolation: "worktree",
      workers: [
        { id: "writer", name: "writer", role: "实现", task: "写入 feature.txt" },
        { id: "reviewer", name: "reviewer", role: "审查", task: "验收", needs: ["writer"], isolation: "shared" },
      ],
      autoStart: true,
    }),
  );
  assert.equal(createRes.status, 201);
  assert.equal(createRes.headers.get("cache-control"), "private, no-store");
  const createdBody = await createRes.json();
  assert.equal(createdBody.ok, true);
  assert.equal(createdBody.started, true);
  const swarmId = createdBody.swarm.id;

  await mockOrchestrator.waitForSwarm(swarmId);

  // 2. List swarms
  const listRes = await listRoute.GET(makeReq("/api/swarm?sessionId=sess-api-test-1"));
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.swarms.length, 1);
  assert.equal(listBody.swarms[0].id, swarmId);
  assert.equal(listBody.swarms[0].status, "completed");

  // 3. Get detail + worktree diffs and verify strict path/token redaction
  const detailRes = await detailRoute.GET(makeReq(`/api/swarm/${swarmId}`), {
    params: Promise.resolve({ id: swarmId }),
  });
  assert.equal(detailRes.status, 200);
  const detailBody = await detailRes.json();
  assert.equal(detailBody.swarm.id, swarmId);
  assert.equal(detailBody.diffs.length, 2);

  const serializedDetail = JSON.stringify(detailBody);
  assert.equal(serializedDetail.includes(repoDir), false, "must never leak repoDir");
  assert.equal(serializedDetail.includes(agentDir), false, "must never leak agentDir");
  assert.equal(serializedDetail.includes("ghp_testfixture1234567890abcdef"), false, "must never leak tokens");

  const writerDiff = detailBody.diffs.find((d) => d.workerId === "writer");
  assert.equal(writerDiff?.filesChanged, 1);
  assert.equal(writerDiff?.files[0]?.path, "feature.txt");
  assert.equal(writerDiff?.canMerge, true);

  // 4. post_message
  const msgRes = await detailRoute.POST(
    makeReq(`/api/swarm/${swarmId}`, "POST", {
      action: "post_message",
      from: "operator",
      text: "请 @writer 和 @all 准备合入",
    }),
    { params: Promise.resolve({ id: swarmId }) },
  );
  assert.equal(msgRes.status, 200);
  const msgBody = await msgRes.json();
  assert.equal(msgBody.ok, true);
  assert.deepEqual(msgBody.message.mentions, ["writer", "all"]);

  // 5. steer
  const steerRes = await detailRoute.POST(
    makeReq(`/api/swarm/${swarmId}`, "POST", {
      action: "steer",
      worker: "writer",
      instruction: "保留现有注释风格",
    }),
    { params: Promise.resolve({ id: swarmId }) },
  );
  assert.equal(steerRes.status, 200);
  const steerBody = await steerRes.json();
  assert.equal(steerBody.ok, true);
  assert.equal(steerBody.message.kind, "steer");

  // 6. merge with automatic checkpoint
  const mergeRes = await detailRoute.POST(
    makeReq(`/api/swarm/${swarmId}`, "POST", {
      action: "merge",
      workerId: "writer",
      cleanup: true,
    }),
    { params: Promise.resolve({ id: swarmId }) },
  );
  assert.equal(mergeRes.status, 200);
  const mergeBody = await mergeRes.json();
  assert.equal(mergeBody.ok, true);
  assert.ok(mergeBody.checkpointRef?.startsWith(`${CHECKPOINT_REF_ROOT}/sess-api-test-1/`));
  assert.equal(mergeBody.merges.length, 1);
  assert.equal(await readFile(path.join(repoDir, "feature.txt"), "utf8"), "written by writer\n");

  // 7. Create idle swarm, stop it, and clean up via cleanup + DELETE
  const idleRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "创建后手动停止并删除",
      autoStart: false,
    }),
  );
  assert.equal(idleRes.status, 201);
  const idleId = (await idleRes.json()).swarm.id;

  const stopRes = await detailRoute.POST(
    makeReq(`/api/swarm/${idleId}`, "POST", { action: "stop", reason: "取消测试" }),
    { params: Promise.resolve({ id: idleId }) },
  );
  assert.equal(stopRes.status, 200);
  assert.equal((await stopRes.json()).swarm.status, "aborted");

  const cleanupRes = await detailRoute.POST(
    makeReq(`/api/swarm/${idleId}`, "POST", { action: "cleanup", deleteBoard: true }),
    { params: Promise.resolve({ id: idleId }) },
  );
  assert.equal(cleanupRes.status, 200);
  assert.equal((await cleanupRes.json()).deletedBoard, true);

  const deleteRes = await detailRoute.DELETE(makeReq(`/api/swarm/${swarmId}`, "DELETE"), {
    params: Promise.resolve({ id: swarmId }),
  });
  assert.equal(deleteRes.status, 200);
  assert.equal((await deleteRes.json()).deleted, true);
});

test("GET /api/swarm?includePresets=1 returns presets and POST resolve_decision unblocks waiting_decision worker", async () => {
  const { getSwarmOrchestrator } = await jiti.import("../../../lib/swarm-orchestrator.ts");

  const getRes = await listRoute.GET(makeReq("/api/swarm?includePresets=1", "GET"));
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.ok(Array.isArray(getBody.presets?.roles));
  assert.ok(getBody.presets.roles.some((r) => r.id === "scout"));
  assert.ok(Array.isArray(getBody.presets?.chains));
  assert.ok(getBody.presets.chains.some((c) => c.id === "feature"));

  const { createSwarmOrchestrator } = await jiti.import("../../../lib/swarm-orchestrator.ts");
  const prevOrch = globalThis[ORCHESTRATOR_SYMBOL];
  let reachedDecision;
  const decisionReady = new Promise((r) => { reachedDecision = r; });
  let resolvedAnswer = null;
  const testOrch = createSwarmOrchestrator({
    executor: {
      async runWorker(ctx) {
        if (ctx.worker.id === "scout") {
          const ansPromise = ctx.onDecisionRequest({ question: "是否保留旧接口兼容？", options: ["保留", "移除"] });
          reachedDecision();
          resolvedAnswer = await ansPromise;
          return { status: "done", summary: "resolved:" + resolvedAnswer };
        }
        return { status: "done", summary: "done:" + ctx.worker.id };
      },
    },
  });
  globalThis[ORCHESTRATOR_SYMBOL] = testOrch;
  let chainBoard;
  try {
    const createChainRes = await listRoute.POST(
      makeReq("/api/swarm", "POST", {
        goal: "API Chain 创建测试",
        cwd: repoDir,
        chain: "feature",
        autoStart: true,
      }),
    );
    assert.equal(createChainRes.status, 201);
    chainBoard = (await createChainRes.json()).swarm;
    assert.deepEqual(chainBoard.workers.map((w) => w.name), ["scout", "worker", "verifier"]);

    await decisionReady;
    for (let i = 0; i < 40; i += 1) {
      const cur = testOrch.store.getBoard(chainBoard.id)?.workers.find((w) => w.id === "scout");
      if (cur?.status === "waiting_decision") break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const resolveRes = await detailRoute.POST(
      makeReq(`/api/swarm/${chainBoard.id}`, "POST", {
        action: "resolve_decision",
        worker: "scout",
        answer: "保留",
      }),
      { params: Promise.resolve({ id: chainBoard.id }) },
    );
    assert.equal(resolveRes.status, 200);
    const resolveBody = await resolveRes.json();
    assert.equal(resolveBody.ok, true);
    assert.equal(resolveBody.worker.status, "working");
    assert.equal(resolveBody.worker.pendingDecision, undefined);
    assert.match(resolveBody.message.text, /保留/);

    await testOrch.waitForSwarm(chainBoard.id);
    assert.equal(resolvedAnswer, "保留");
  } finally {
    if (chainBoard?.id) {
      await detailRoute.DELETE(makeReq(`/api/swarm/${chainBoard.id}`, "DELETE"), {
        params: Promise.resolve({ id: chainBoard.id }),
      }).catch(() => {});
    }
    globalThis[ORCHESTRATOR_SYMBOL] = prevOrch;
  }
});

test("POST /api/swarm/plan enforces security & scouts workspace, and POST /api/swarm/[id] action=resume recovers interrupted board", async () => {
  const { getSwarmOrchestrator } = await jiti.import("../../../lib/swarm-orchestrator.ts");

  // 1. /api/swarm/plan security checks
  const forbiddenPlan = await planRoute.POST(
    makeReq("/api/swarm/plan", "POST", { goal: "逃逸检查", cwd: outsideDir }),
  );
  assert.equal(forbiddenPlan.status, 403);

  const emptyGoalPlan = await planRoute.POST(
    makeReq("/api/swarm/plan", "POST", { goal: "   ", cwd: repoDir }),
  );
  assert.equal(emptyGoalPlan.status, 400);

  const validPlanRes = await planRoute.POST(
    makeReq("/api/swarm/plan", "POST", {
      goal: "实现新功能并补充测试",
      cwd: repoDir,
      isolation: "worktree",
    }),
  );
  assert.equal(validPlanRes.status, 200);
  const validPlanBody = await validPlanRes.json();
  assert.equal(validPlanBody.ok, true);
  assert.ok(Array.isArray(validPlanBody.workers) && validPlanBody.workers.length >= 2);
  assert.equal(JSON.stringify(validPlanBody).includes(repoDir), false, "plan response must redact cwd");

  // 2. Create with autoPlan: true and autoStart: false -> idle board with planned workers
  const autoCreateRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "自动只读侦察规划测试",
      cwd: repoDir,
      autoPlan: true,
      autoStart: false,
    }),
  );
  assert.equal(autoCreateRes.status, 201);
  const autoBoard = (await autoCreateRes.json()).swarm;
  assert.equal(autoBoard.planMode, "auto");
  assert.ok(autoBoard.workers.length >= 2);

  // 3. Simulate interrupted board, resume via API, verify done node preserved & completed returns 409
  const orch = getSwarmOrchestrator();
  const firstWorker = autoBoard.workers[0];
  orch.store.updateBoardStatus(autoBoard.id, "running");
  orch.store.updateWorker(autoBoard.id, firstWorker.id, {
    status: "done",
    outcome: "passed",
    summary: "重启前已完成",
  });
  orch.store.updateTask(autoBoard.id, firstWorker.id, { status: "done", summary: "重启前已完成" });
  const secondWorker = autoBoard.workers[1];
  orch.store.updateWorker(autoBoard.id, secondWorker.id, { status: "working" });
  orch.store.markBoardInterrupted(autoBoard.id, "模拟服务重启");

  const resumeRes = await detailRoute.POST(
    makeReq(`/api/swarm/${autoBoard.id}`, "POST", { action: "resume" }),
    { params: Promise.resolve({ id: autoBoard.id }) },
  );
  assert.equal(resumeRes.status, 200);
  const resumeBody = await resumeRes.json();
  assert.equal(resumeBody.ok, true);
  assert.equal(resumeBody.resumed, true);

  const finished = await orch.waitForSwarm(autoBoard.id);
  assert.equal(finished?.status, "completed");
  assert.equal(finished?.resumeCount, 1);
  assert.equal(finished?.workers.find((w) => w.id === firstWorker.id)?.summary, "重启前已完成");

  // Resuming completed board returns 409
  const conflictRes = await detailRoute.POST(
    makeReq(`/api/swarm/${autoBoard.id}`, "POST", { action: "resume" }),
    { params: Promise.resolve({ id: autoBoard.id }) },
  );
  assert.equal(conflictRes.status, 409);

  await detailRoute.DELETE(makeReq(`/api/swarm/${autoBoard.id}`, "DELETE"), {
    params: Promise.resolve({ id: autoBoard.id }),
  });
});

test("POST /api/swarm validates executionBackend strictly and persists durable backend", async () => {
  const invalidBackendRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "非法后端校验",
      cwd: repoDir,
      executionBackend: "invalid-backend",
    }),
  );
  assert.equal(invalidBackendRes.status, 400);
  assert.match((await invalidBackendRes.json()).error ?? "", /executionBackend/);

  const invalidWorkerBackendRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "Worker 级非法后端校验",
      cwd: repoDir,
      workers: [{ name: "w1", task: "do work", executionBackend: "unknown" }],
    }),
  );
  assert.equal(invalidWorkerBackendRes.status, 400);

  const durableRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "Durable 后端创建测试",
      cwd: repoDir,
      executionBackend: "durable",
      autoPlan: false,
      autoStart: false,
    }),
  );
  assert.equal(durableRes.status, 201);
  const durableBody = await durableRes.json();
  assert.equal(durableBody.swarm.executionBackend, "durable");
  assert.equal(durableBody.swarm.workers[0].executionBackend, "durable");

  await detailRoute.DELETE(makeReq(`/api/swarm/${durableBody.swarm.id}`, "DELETE"), {
    params: Promise.resolve({ id: durableBody.swarm.id }),
  });
});

test("GET /api/swarm/[id]?patchWorker returns unified diff and rejects path traversal", async () => {
  const createRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "Patch preview API test",
      cwd: repoDir,
      autoPlan: false,
      autoStart: false,
      workers: [{ name: "w-patch", task: "edit readme", isolation: "worktree" }],
    }),
  );
  assert.equal(createRes.status, 201);
  const { swarm } = await createRes.json();

  const detailRes = await detailRoute.GET(makeReq(`/api/swarm/${swarm.id}`), {
    params: Promise.resolve({ id: swarm.id }),
  });
  assert.equal(detailRes.status, 200);
  const detailJson = await detailRes.json();
  assert.equal(typeof detailJson.usageSummary?.totalTokens, "number");

  const badPatchRes = await detailRoute.GET(
    makeReq(`/api/swarm/${swarm.id}?patchWorker=w-patch&patchFile=../../etc/passwd`),
    { params: Promise.resolve({ id: swarm.id }) },
  );
  assert.equal(badPatchRes.status, 400);

  const emptyPatchRes = await detailRoute.GET(
    makeReq(`/api/swarm/${swarm.id}?patchWorker=w-patch&patchFile=README.md`),
    { params: Promise.resolve({ id: swarm.id }) },
  );
  assert.equal(emptyPatchRes.status, 200);
  const emptyPatchJson = await emptyPatchRes.json();
  assert.equal(emptyPatchJson.ok, true);
  assert.equal(emptyPatchJson.workerName, "w-patch");

  await detailRoute.DELETE(makeReq(`/api/swarm/${swarm.id}`, "DELETE"), {
    params: Promise.resolve({ id: swarm.id }),
  });
});

test("roleModels validation, ?conflictFile=..., resolve_conflict and rerun_worker endpoints", async () => {
  const badRoleRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "测试非法 roleModels",
      cwd: repoDir,
      autoPlan: false,
      roleModels: { admin: "x" },
      workers: [{ id: "w1", name: "w1", task: "noop" }],
    }),
  );
  assert.equal(badRoleRes.status, 400);

  const createRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "测试 API roleModels + rerun + conflict",
      cwd: repoDir,
      autoPlan: false,
      autoStart: true,
      roleModels: {
        planner: "openai/gpt-4o",
        worker: "anthropic/claude-sonnet-4-5",
      },
      workers: [
        { id: "api-w1", name: "api-w1", rolePreset: "worker", isolation: "shared", task: "initial task" },
      ],
    }),
  );
  assert.equal(createRes.status, 201);
  const createdJson = await createRes.json();
  const swarmId = createdJson.swarm.id;
  assert.equal(createdJson.swarm.roleModels?.worker, "anthropic/claude-sonnet-4-5");
  assert.equal(createdJson.swarm.workers[0].model, "anthropic/claude-sonnet-4-5");

  await mockOrchestrator.waitForSwarm(swarmId);

  const conflictTraversalRes = await detailRoute.GET(
    makeReq(`/api/swarm/${swarmId}?conflictFile=../outside.txt`),
    { params: Promise.resolve({ id: swarmId }) },
  );
  assert.equal(conflictTraversalRes.status, 400);

  const conflictDetailRes = await detailRoute.GET(
    makeReq(`/api/swarm/${swarmId}?conflictFile=index.txt`),
    { params: Promise.resolve({ id: swarmId }) },
  );
  assert.equal(conflictDetailRes.status, 200);
  const conflictDetailJson = await conflictDetailRes.json();
  assert.equal(conflictDetailJson.ok, true);
  assert.equal(conflictDetailJson.conflict.filePath, "index.txt");

  const resolveBadRes = await detailRoute.POST(
    makeReq(`/api/swarm/${swarmId}`, "POST", {
      action: "resolve_conflict",
      filePath: "index.txt",
      strategy: "invalid_mode",
    }),
    { params: Promise.resolve({ id: swarmId }) },
  );
  assert.equal(resolveBadRes.status, 400);

  const resolveManualRes = await detailRoute.POST(
    makeReq(`/api/swarm/${swarmId}`, "POST", {
      action: "resolve_conflict",
      filePath: "index.txt",
      strategy: "manual",
      content: "resolved-via-api\n",
    }),
    { params: Promise.resolve({ id: swarmId }) },
  );
  assert.equal(resolveManualRes.status, 200);
  const resolvedJson = await resolveManualRes.json();
  assert.equal(resolvedJson.resolution.strategy, "manual");
  assert.equal(await readFile(path.join(repoDir, "index.txt"), "utf8"), "resolved-via-api\n");

  const rerunMissingWorkerRes = await detailRoute.POST(
    makeReq(`/api/swarm/${swarmId}`, "POST", {
      action: "rerun_worker",
    }),
    { params: Promise.resolve({ id: swarmId }) },
  );
  assert.equal(rerunMissingWorkerRes.status, 400);

  const rerunRes = await detailRoute.POST(
    makeReq(`/api/swarm/${swarmId}`, "POST", {
      action: "rerun_worker",
      worker: "api-w1",
      model: "openai/gpt-4o-mini",
      instruction: "re-run with new model",
      cascadeDownstream: true,
    }),
    { params: Promise.resolve({ id: swarmId }) },
  );
  assert.equal(rerunRes.status, 200);
  const rerunJson = await rerunRes.json();
  assert.equal(rerunJson.ok, true);
  assert.equal(rerunJson.worker.model, "openai/gpt-4o-mini");
  await mockOrchestrator.waitForSwarm(swarmId);

  await detailRoute.DELETE(makeReq(`/api/swarm/${swarmId}`, "DELETE"), {
    params: Promise.resolve({ id: swarmId }) },
  );
});

test("v1.19 POST /api/swarm validates budget fields and /api/swarm/[id] handles action=rollback_checkpoint", async () => {
  const invalidCost = await listRoute.POST(
    makeReq("/api/swarm", "POST", { goal: "bad cost", cwd: repoDir, maxTotalCostUsd: -1 }),
  );
  assert.equal(invalidCost.status, 400);

  const invalidTok = await listRoute.POST(
    makeReq("/api/swarm", "POST", { goal: "bad tokens", cwd: repoDir, maxTotalTokens: 1.5 }),
  );
  assert.equal(invalidTok.status, 400);

  const featurePath = path.join(repoDir, "feature.txt");
  await writeFile(featurePath, "before-v119-rollback\n", "utf8");
  runGitSync(repoDir, ["add", "feature.txt"]);
  runGitSync(repoDir, ["commit", "-m", "reset feature.txt baseline"]);

  const createRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "rollback API test",
      cwd: repoDir,
      autoPlan: false,
      maxTotalCostUsd: 2.5,
      maxTotalTokens: 50000,
      workers: [{ id: "writer", name: "writer", role: "Worker", task: "write feature", isolation: "worktree" }],
    }),
  );
  assert.equal(createRes.status, 201);
  const { swarm } = await createRes.json();
  assert.equal(swarm.maxTotalCostUsd, 2.5);
  assert.equal(swarm.maxTotalTokens, 50000);
  await mockOrchestrator.waitForSwarm(swarm.id);

  const mergeRes = await detailRoute.POST(
    makeReq(`/api/swarm/${swarm.id}`, "POST", { action: "merge", cleanup: false }),
    { params: Promise.resolve({ id: swarm.id }) },
  );
  assert.equal(mergeRes.status, 200);
  const mergeJson = await mergeRes.json();
  assert.ok(mergeJson.checkpointRef);
  assert.match(await readFile(featurePath, "utf8"), /written by writer/);

  const rbRes = await detailRoute.POST(
    makeReq(`/api/swarm/${swarm.id}`, "POST", { action: "rollback_checkpoint", checkpointRef: mergeJson.checkpointRef }),
    { params: Promise.resolve({ id: swarm.id }) },
  );
  assert.equal(rbRes.status, 200);
  const rbJson = await rbRes.json();
  assert.equal(rbJson.ok, true);
  assert.equal(rbJson.restoredRef, mergeJson.checkpointRef);
  assert.equal(await readFile(featurePath, "utf8"), "before-v119-rollback\n");

  await detailRoute.DELETE(makeReq(`/api/swarm/${swarm.id}`, "DELETE"), {
    params: Promise.resolve({ id: swarm.id }),
  });
});

test("POST /api/swarm validates executionEngine, autoResume, and maxAutoResumes", async () => {
  const badEngine = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "Invalid engine",
      cwd: repoDir,
      workers: [{ name: "w1", task: "t1", executionEngine: "unknown" }],
    }),
  );
  assert.equal(badEngine.status, 400);

  const badCap = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "Invalid maxAutoResumes",
      cwd: repoDir,
      maxAutoResumes: 99,
      workers: [{ name: "w1", task: "t1" }],
    }),
  );
  assert.equal(badCap.status, 400);

  const okRes = await listRoute.POST(
    makeReq("/api/swarm", "POST", {
      goal: "Valid Codex + autoResume board",
      cwd: repoDir,
      executionEngine: "codex",
      autoResume: true,
      maxAutoResumes: 2,
      autoPlan: false,
      autoStart: false,
      workers: [
        { name: "cx1", task: "task 1", isolation: "shared", executionEngine: "codex" },
        { name: "pi1", task: "task 2", isolation: "shared", executionEngine: "pi" },
      ],
    }),
  );
  assert.equal(okRes.status, 201);
  const okJson = await okRes.json();
  assert.equal(okJson.swarm.executionEngine, "codex");
  assert.equal(okJson.swarm.autoResume, true);
  assert.equal(okJson.swarm.maxAutoResumes, 2);
  assert.equal(okJson.swarm.workers[0].executionEngine, "codex");
  assert.equal(okJson.swarm.workers[1].executionEngine, "pi");

  await detailRoute.DELETE(makeReq(`/api/swarm/${okJson.swarm.id}`, "DELETE"), {
    params: Promise.resolve({ id: okJson.swarm.id }),
  });
});
