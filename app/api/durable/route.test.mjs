import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "awp-dur-api-")));
const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
const prevDurableDir = process.env.PI_WEB_DURABLE_DATA_DIR;
const prevBackend = process.env.PI_WEB_DURABLE_BACKEND;
const prevPassword = process.env.PI_WEB_PASSWORD;
const prevExternal = process.env.PI_WEB_DURABLE_EXTERNAL;
const prevDurableUrl = process.env.PI_WEB_DURABLE_URL;
const prevDurableToken = process.env.PI_WEB_DURABLE_TOKEN;

process.env.PI_CODING_AGENT_DIR = root;
delete process.env.PI_WEB_DURABLE_DATA_DIR;
delete process.env.PI_WEB_DURABLE_BACKEND;
delete process.env.PI_WEB_PASSWORD;
delete process.env.PI_WEB_DURABLE_EXTERNAL;
delete process.env.PI_WEB_DURABLE_URL;
delete process.env.PI_WEB_DURABLE_TOKEN;

const jiti = createJiti(import.meta.url, {
  alias: {
    "@": process.cwd(),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
});

const { createDurableRunJournal, getDurableRunJournal, resetDurableRunJournalForTests } =
  await jiti.import("../../../lib/durable-run-journal.ts");
const { resetDurableWorkerClientForTests } =
  await jiti.import("../../../lib/durable-worker-client.ts");
const { startUsageLimitRecoveryWorker, stopUsageLimitRecoveryWorker } =
  await jiti.import("../../../lib/usage-limit-recovery.ts");
const { createWebSessionToken, PI_WEB_AUTH_USERNAME, PI_WEB_SESSION_COOKIE } =
  await jiti.import("../../../lib/web-auth.ts");
const { GET, POST } = await jiti.import("./route.ts");

const spawnedPids = new Set();

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

async function stopPid(pid) {
  if (!pid || !isPidAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // ignore
  }
}

after(async () => {
  stopUsageLimitRecoveryWorker();
  resetDurableRunJournalForTests();
  resetDurableWorkerClientForTests();

  for (const pid of spawnedPids) {
    await stopPid(pid);
  }
  for (const name of ["worker-runtime.json", "worker.lock"]) {
    const file = path.join(root, "durable", name);
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        if (typeof parsed?.pid === "number") await stopPid(parsed.pid);
      } catch {
        // ignore
      }
    }
  }

  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  if (prevDurableDir === undefined) delete process.env.PI_WEB_DURABLE_DATA_DIR;
  else process.env.PI_WEB_DURABLE_DATA_DIR = prevDurableDir;
  if (prevBackend === undefined) delete process.env.PI_WEB_DURABLE_BACKEND;
  else process.env.PI_WEB_DURABLE_BACKEND = prevBackend;
  if (prevPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = prevPassword;
  if (prevExternal === undefined) delete process.env.PI_WEB_DURABLE_EXTERNAL;
  else process.env.PI_WEB_DURABLE_EXTERNAL = prevExternal;
  if (prevDurableUrl === undefined) delete process.env.PI_WEB_DURABLE_URL;
  else process.env.PI_WEB_DURABLE_URL = prevDurableUrl;
  if (prevDurableToken === undefined) delete process.env.PI_WEB_DURABLE_TOKEN;
  else process.env.PI_WEB_DURABLE_TOKEN = prevDurableToken;

  fs.rmSync(root, { recursive: true, force: true });
});

function makeGet(query = "", headers = {}) {
  return new Request(`http://localhost:30141/api/durable${query}`, {
    method: "GET",
    headers: { host: "localhost:30141", ...headers },
  });
}

function makePost(body, headers = {}) {
  return new Request("http://localhost:30141/api/durable", {
    method: "POST",
    headers: {
      host: "localhost:30141",
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("enforces same-origin host checks and Web password authentication on GET and POST", async () => {
  // Cross-site Origin is rejected with 403.
  const crossSite = await GET(makeGet("", { origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
  assert.equal(crossSite.status, 403);

  const badHost = await POST(makePost({ action: "ensure-worker" }, { host: "attacker.example:80" }));
  assert.equal(badHost.status, 403);

  // Enable Web password protection and verify 401 without credentials, 200 with cookie or Basic auth.
  const fixtureSecret = "test-durable-route-pass";
  process.env.PI_WEB_PASSWORD = fixtureSecret;
  try {
    const noAuthGet = await GET(makeGet(""));
    assert.equal(noAuthGet.status, 401);

    const noAuthPost = await POST(makePost({ action: "ensure-worker" }));
    assert.equal(noAuthPost.status, 401);

    const cookieToken = createWebSessionToken(fixtureSecret);
    const cookieAuthed = await GET(makeGet("", { cookie: `${PI_WEB_SESSION_COOKIE}=${cookieToken}` }));
    assert.equal(cookieAuthed.status, 200);

    const basicCred = Buffer.from(`${PI_WEB_AUTH_USERNAME}:${fixtureSecret}`).toString("base64");
    const basicAuthed = await GET(makeGet("", { authorization: `Basic ${basicCred}` }));
    assert.equal(basicAuthed.status, 200);
  } finally {
    delete process.env.PI_WEB_PASSWORD;
  }

  // Non-JSON POST returns 415; invalid sessionId returns 400.
  const nonJson = await POST(
    new Request("http://localhost:30141/api/durable", {
      method: "POST",
      headers: { host: "localhost:30141", "content-type": "text/plain" },
      body: "hello",
    }),
  );
  assert.equal(nonJson.status, 415);

  const badSession = await GET(makeGet("?sessionId=../escape"));
  assert.equal(badSession.status, 400);

  const badAction = await POST(makePost({ action: "unknown-op" }));
  assert.equal(badAction.status, 400);
});

test("GET and POST /api/durable manage real Sidecar lifecycle, Journal interrupted runs, usage-limit recovery, and leak zero host paths", async () => {
  resetDurableRunJournalForTests();
  resetDurableWorkerClientForTests();

  const sessionId = "sess-durable-api-1";
  const journalFile = path.join(root, "state", "durable-run-journal.json");

  // Seed an interrupted run owned by a previous process instance with an unsafe in-flight tool.
  const priorJournal = createDurableRunJournal({ journalFile, instanceId: "old-proc-1" });
  priorJournal.beginRun({
    runId: "run-prev-1",
    sessionId,
    mode: "durable",
    promptSummary: `排查 ${root}/secret-file.txt 的构建报错`,
  });
  priorJournal.recordToolStart(sessionId, {
    toolCallId: "tc-bash-1",
    toolName: "bash",
    summary: "npm run build",
  });

  // Seed a pending usage-limit recovery plan containing a host sessionFile path.
  const recovery = startUsageLimitRecoveryWorker({
    stateFile: path.join(root, "state", "usage-limit-recovery.json"),
    enabled: true,
  });
  recovery.recordFailure({
    sessionId,
    sessionFile: path.join(root, "sessions", "2026-11-29_sess-durable-api-1.jsonl"),
    runId: "run-prev-1",
    error: "429 Too Many Requests; retry after 120 seconds",
  });

  // 1. Passive GET before Sidecar start shows interrupted run + usage-limit plan without spawning worker.
  const beforeRes = await GET(makeGet(`?sessionId=${encodeURIComponent(sessionId)}`));
  assert.equal(beforeRes.status, 200);
  const beforeRaw = await beforeRes.text();
  assert.equal(beforeRaw.includes(root), false, "Response must never leak host data directory path");
  assert.equal(beforeRaw.includes("sessions.sqlite"), false, "Response must never leak SQLite file path");
  assert.equal(beforeRaw.includes("worker.sock"), false, "Response must never leak socket path");
  assert.equal(beforeRaw.includes("sessionFile"), false, "Response must never expose sessionFile");

  const beforeData = JSON.parse(beforeRaw);
  assert.equal(beforeData.ok, true);
  assert.equal(beforeData.sessionId, sessionId);
  assert.equal(beforeData.worker.running, false);
  assert.equal(beforeData.session.interrupted.runId, "run-prev-1");
  assert.equal(beforeData.session.interrupted.hasSideEffectTools, true);
  assert.deepEqual(beforeData.session.interrupted.unsafeToolNames, ["bash"]);
  assert.equal(beforeData.usageLimitRecovery.hasPending, true);
  assert.equal(beforeData.usageLimitRecovery.plan.status, "scheduled");

  // 2. POST ensure-worker launches independent Sidecar process.
  const ensureRes = await POST(makePost({ action: "ensure-worker" }));
  assert.equal(ensureRes.status, 200);
  const ensureData = await ensureRes.json();
  assert.equal(ensureData.ok, true);
  assert.equal(ensureData.worker.running, true);
  assert.equal(ensureData.worker.healthy, true);
  assert.equal(ensureData.worker.storage, "sqlite-wal");
  assert.ok(ensureData.worker.pid && ensureData.worker.pid !== process.pid);
  spawnedPids.add(ensureData.worker.pid);

  // Verify runtime token is NEVER leaked in GET or POST responses.
  const runtimeDescriptor = JSON.parse(
    fs.readFileSync(path.join(root, "durable", "worker-runtime.json"), "utf8"),
  );
  assert.ok(typeof runtimeDescriptor.token === "string" && runtimeDescriptor.token.length >= 32);

  // 3. POST submit sends durable idempotent submission to Sidecar.
  const submitRes1 = await POST(
    makePost({
      action: "submit",
      sessionId,
      prompt: "执行全量持久化巡检",
      requestId: "req-api-idemp-1",
      whenBusy: "followUp",
      deferMs: 10_000,
    }),
  );
  assert.equal(submitRes1.status, 200);
  const submitData1 = await submitRes1.json();
  assert.equal(submitData1.ok, true);
  assert.equal(submitData1.backend, "pi-durable-worker");
  assert.equal(submitData1.deduplicated, false);
  assert.ok(submitData1.submissionId > 0);
  assert.ok(typeof submitData1.taskId === "number");

  // Duplicate requestId returns deduplicated=true and identical submissionId.
  const submitRes2 = await POST(
    makePost({
      action: "submit",
      sessionId,
      prompt: "执行全量持久化巡检",
      requestId: "req-api-idemp-1",
      whenBusy: "followUp",
      deferMs: 10_000,
    }),
  );
  assert.equal(submitRes2.status, 200);
  const submitData2 = await submitRes2.json();
  assert.equal(submitData2.deduplicated, true);
  assert.equal(submitData2.submissionId, submitData1.submissionId);

  // 4. GET now reflects active Sidecar task in taskGraph.sessionTasks without leaking token or paths.
  const liveRes = await GET(makeGet(`?sessionId=${encodeURIComponent(sessionId)}`));
  assert.equal(liveRes.status, 200);
  const liveRaw = await liveRes.text();
  assert.equal(liveRaw.includes(root), false);
  assert.equal(liveRaw.includes(runtimeDescriptor.token), false, "Response must never leak Sidecar bearer token");
  const liveData = JSON.parse(liveRaw);
  assert.equal(liveData.worker.running, true);
  assert.ok(
    liveData.taskGraph.sessionTasks.some((task) => task.id === submitData1.taskId),
    `Expected task ${submitData1.taskId} in sessionTasks`,
  );

  // 5. POST resume consumes interrupted run from Journal + wakes Sidecar.
  const resumeRes = await POST(makePost({ action: "resume", sessionId, note: "先检查日志" }));
  assert.equal(resumeRes.status, 200);
  const resumeData = await resumeRes.json();
  assert.equal(resumeData.ok, true);
  assert.equal(resumeData.continuationId, "continue:run-prev-1:1");
  assert.match(resumeData.continuePrompt, /DO NOT BLINDLY RE-EXECUTE/);
  assert.match(resumeData.continuePrompt, /先检查日志/);

  // 6. POST abort cancels Sidecar tasks, journal active run, and pending usage-limit recovery.
  getDurableRunJournal().beginRun({ runId: "run-active-2", sessionId, mode: "durable" });
  const abortRes = await POST(makePost({ action: "abort", sessionId, reason: "用户手动中止" }));
  assert.equal(abortRes.status, 200);
  const abortData = await abortRes.json();
  assert.equal(abortData.ok, true);
  assert.equal(abortData.workerAborted, true);
  assert.equal(abortData.journalUpdated, true);
  assert.equal(abortData.usageLimitCancelled, true);

  // 7. Backend fallback when PI_WEB_DURABLE_BACKEND=journal-rpc.
  process.env.PI_WEB_DURABLE_BACKEND = "journal-rpc";
  resetDurableWorkerClientForTests();
  try {
    const fbRes = await POST(
      makePost({
        action: "submit",
        sessionId,
        prompt: "测试回退轨道",
        requestId: "req-api-fb-1",
      }),
    );
    assert.equal(fbRes.status, 200);
    const fbData = await fbRes.json();
    assert.equal(fbData.ok, true);
    assert.equal(fbData.backend, "journal-rpc");
    assert.equal(fbData.fallback, true);
  } finally {
    delete process.env.PI_WEB_DURABLE_BACKEND;
    resetDurableWorkerClientForTests();
  }
});

test("GET /api/durable returns sanitized capabilities summary and POST reload-capabilities hot-reloads", async () => {
  fs.writeFileSync(path.join(root, "AGENTS.md"), "# API Route Rules\n", "utf8");
  fs.mkdirSync(path.join(root, "skills", "api-demo"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "skills", "api-demo", "SKILL.md"),
    "---\nname: api-demo\ndescription: API demo skill\n---\n",
    "utf8",
  );

  const reloadRes = await POST(makePost({ action: "reload-capabilities" }));
  assert.equal(reloadRes.status, 200);
  const reloadRaw = await reloadRes.text();
  assert.equal(reloadRaw.includes(root), false, "reload-capabilities must not leak root path");
  const reloadData = JSON.parse(reloadRaw);
  assert.equal(reloadData.ok, true);
  assert.equal(reloadData.action, "reload-capabilities");
  assert.equal(reloadData.capabilities.contextFilesCount, 1);
  assert.equal(reloadData.capabilities.skillCount, 1);
  assert.match(reloadData.capabilities.summary, /能力对齐：规则文档 1 份 · 技能 1 个 · MCP 工具 0 个/);

  const getRes = await GET(makeGet());
  assert.equal(getRes.status, 200);
  const getRaw = await getRes.text();
  assert.equal(getRaw.includes(root), false, "GET capabilities must not leak root path");
  const getData = JSON.parse(getRaw);
  assert.equal(getData.capabilities.contextFilesCount, 1);
  assert.equal(getData.capabilities.skillCount, 1);
  assert.match(getData.capabilities.summary, /能力对齐：规则文档 1 份 · 技能 1 个 · MCP 工具 0 个/);
});

test("GET /api/durable returns recentRuns and POST retry accepts failed run promptSummary", async () => {
  const prevBackend = process.env.PI_WEB_DURABLE_BACKEND;
  process.env.PI_WEB_DURABLE_BACKEND = "journal-rpc";
  resetDurableRunJournalForTests();
  resetDurableWorkerClientForTests();
  try {
    const journal = getDurableRunJournal();
    journal.beginRun({
      runId: "run-hist-1",
      sessionId: "sess-hist-1",
      mode: "durable",
      promptSummary: "继续重构测试模块",
    });
    journal.cancelRun("sess-hist-1", { runId: "run-hist-1", reason: "测试中止" });

    const getRes = await GET(
      new Request("http://127.0.0.1:30141/api/durable?sessionId=sess-hist-1", {
        headers: { host: "127.0.0.1:30141" },
      }),
    );
    assert.equal(getRes.status, 200);
    const getJson = await getRes.json();
    assert.equal(Array.isArray(getJson.recentRuns), true);
    const matched = getJson.recentRuns.find((r) => r.runId === "run-hist-1");
    assert.ok(matched, "expected recentRuns to contain run-hist-1");
    assert.equal(matched.promptSummary, "继续重构测试模块");
    assert.equal(matched.cancelReason, "测试中止");

    const retryRes = await POST(
      new Request("http://127.0.0.1:30141/api/durable", {
        method: "POST",
        headers: { "Content-Type": "application/json", host: "127.0.0.1:30141" },
        body: JSON.stringify({ action: "retry", sessionId: "sess-hist-1", runId: "run-hist-1" }),
      }),
    );
    assert.equal(retryRes.status, 200);
    const retryJson = await retryRes.json();
    assert.equal(retryJson.ok, true);
    assert.equal(retryJson.action, "retry");
  } finally {
    if (prevBackend === undefined) delete process.env.PI_WEB_DURABLE_BACKEND;
    else process.env.PI_WEB_DURABLE_BACKEND = prevBackend;
    resetDurableRunJournalForTests();
    resetDurableWorkerClientForTests();
  }
});
