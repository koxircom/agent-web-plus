import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createDurableWorkerClient,
  isDurableWorkerBackendEnabled,
  isExternalDurableWorkerMode,
  resolveDurableRuntimePaths,
} from "./durable-worker-client.ts";

const WORKER_SCRIPT = path.resolve(process.cwd(), "bin", "awp-durable-worker.mjs");

function makeTempDataDir(t, prefix = "awp-dur-") {
  // Keep path short so POSIX Unix domain socket (<96 bytes) is exercised on Linux/macOS.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const agentDir = path.join(dir, "isolated-agent");
  fs.mkdirSync(agentDir, { recursive: true });
  const trackedPids = new Set();
  t.after(async () => {
    for (const pid of trackedPids) {
      await stopProcess(pid);
    }
    // Also clean any leftover pid referenced by runtime/lock files.
    for (const file of ["worker-runtime.json", "worker.lock"]) {
      const full = path.join(dir, "durable", file);
      if (fs.existsSync(full)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(full, "utf8"));
          if (typeof parsed?.pid === "number") {
            await stopProcess(parsed.pid);
          }
        } catch {
          // ignore
        }
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, agentDir, trackPid: (pid) => { if (typeof pid === "number" && pid > 0) trackedPids.add(pid); } };
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function stopProcess(pid, signal = "SIGTERM") {
  if (!pid || !isPidAlive(pid)) return;
  try {
    process.kill(pid, signal);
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

async function waitUntil(predicate, timeoutMs = 6_000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await predicate();
    if (lastValue) return lastValue;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not satisfied within ${timeoutMs}ms (last=${JSON.stringify(lastValue)})`);
}

function rawHttpGet(descriptor, reqPath, authHeader) {
  return new Promise((resolveReq, rejectReq) => {
    const headers = authHeader ? { Authorization: authHeader } : {};
    const opts =
      descriptor.transport === "unix-socket"
        ? { socketPath: descriptor.socketPath, path: reqPath, method: "GET", headers }
        : { host: "127.0.0.1", port: descriptor.port, path: reqPath, method: "GET", headers };
    const req = http.request(opts, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolveReq({
          statusCode: res.statusCode,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.on("error", rejectReq);
    req.end();
  });
}

test("real Sidecar worker lifecycle: SQLite WAL, 0o600 auth, single-writer PID lock, idempotent requestId, reconnect, and restart resume()", async (t) => {
  const { dir, agentDir, trackPid } = makeTempDataDir(t, "awp-d1-");
  const paths = resolveDurableRuntimePaths(dir, {});

  const client1 = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: WORKER_SCRIPT,
    env: {},
    extraWorkerEnv: { PI_CODING_AGENT_DIR: agentDir },
  });

  // Passive status before start does not spawn the worker.
  const beforeStart = await client1.getStatus();
  assert.equal(beforeStart.enabled, true);
  assert.equal(beforeStart.running, false);
  assert.equal(beforeStart.pid, null);

  // Start detached Sidecar on demand.
  const started = await client1.ensureRunning();
  assert.equal(started.running, true);
  assert.equal(started.healthy, true);
  assert.equal(started.storage, "sqlite-wal");
  assert.ok(started.pid && started.pid !== process.pid, "Sidecar must run in a separate OS process");
  trackPid(started.pid);

  if (process.platform !== "win32") {
    assert.equal(started.transport, "unix-socket");
    const runtimeMode = fs.statSync(paths.runtimeFile).mode & 0o777;
    assert.equal(runtimeMode, 0o600, "worker-runtime.json must have 0o600 permissions");
    const lockMode = fs.statSync(paths.lockFile).mode & 0o777;
    assert.equal(lockMode, 0o600, "worker.lock must have 0o600 permissions");
  }

  // Verify SQLite WAL artifacts exist on disk.
  assert.equal(fs.existsSync(paths.dbPath), true);
  const durableFiles = fs.readdirSync(paths.durableDir);
  assert.ok(
    durableFiles.some((f) => f === "sessions.sqlite-wal" || f === "sessions.sqlite"),
    `Expected SQLite WAL files in ${durableFiles.join(", ")}`,
  );

  // Verify Bearer auth enforcement (missing/wrong token rejected with 401).
  const descriptor = JSON.parse(fs.readFileSync(paths.runtimeFile, "utf8"));
  const unauth = await rawHttpGet(descriptor, "/health", undefined);
  assert.equal(unauth.statusCode, 401);
  const badAuth = await rawHttpGet(descriptor, "/health", "Bearer invalid-token-fixture");
  assert.equal(badAuth.statusCode, 401);

  // Verify single-writer PID lock prevents dual Sidecar instances on the same SQLite DB.
  const duplicateExitCode = await new Promise((resolveExit, rejectExit) => {
    const dup = spawn(process.execPath, [WORKER_SCRIPT, "--data-dir", dir], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    dup.on("error", rejectExit);
    dup.on("exit", (code) => resolveExit(code));
  });
  assert.equal(duplicateExitCode, 10, "Second Sidecar instance must exit with lock-conflict code 10");

  // Subscribe to SSE /events and verify initial snapshot + submission push.
  const receivedEvents = [];
  const subStream = await client1.subscribeEvents((frame) => {
    receivedEvents.push(frame);
  });
  assert.ok(subStream, "SSE subscription should connect to running Sidecar");
  await waitUntil(() => receivedEvents.some((e) => e.event === "snapshot"));

  // Submit durable task with requestId and deferMs so a sleeping task persists in SQLite.
  const firstSubmit = await client1.submit({
    sessionId: "sess-durable-e2e",
    prompt: "执行跨重启持久化任务验收",
    requestId: "req-durable-idempotent-1",
    whenBusy: "followUp",
    deferMs: 1_200,
  });
  assert.equal(firstSubmit.ok, true);
  assert.equal(firstSubmit.fallback, false);
  assert.equal(firstSubmit.deduplicated, false);
  assert.ok(firstSubmit.submissionId > 0);
  assert.ok(typeof firstSubmit.taskId === "number" && firstSubmit.taskId > 0);

  // Duplicate requestId must return the exact same submissionId and taskId.
  const dupSubmit = await client1.submit({
    sessionId: "sess-durable-e2e",
    prompt: "执行跨重启持久化任务验收",
    requestId: "req-durable-idempotent-1",
    whenBusy: "followUp",
    deferMs: 1_200,
  });
  assert.equal(dupSubmit.ok, true);
  assert.equal(dupSubmit.deduplicated, true);
  assert.equal(dupSubmit.submissionId, firstSubmit.submissionId);
  assert.equal(dupSubmit.taskId, firstSubmit.taskId);

  await waitUntil(() => receivedEvents.some((e) => e.event === "submission"));
  subStream.close();

  // Simulate control-plane disconnect & reconnect with a brand-new client instance.
  const clientReconnected = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: WORKER_SCRIPT,
    env: {},
    extraWorkerEnv: { PI_CODING_AGENT_DIR: agentDir },
  });
  const reconnStatus = await clientReconnected.getStatus();
  assert.equal(reconnStatus.running, true);
  assert.equal(reconnStatus.pid, started.pid);
  const graphBeforeRestart = await clientReconnected.getTaskGraph("sess-durable-e2e");
  assert.equal(graphBeforeRestart.ok, true);
  assert.ok(
    graphBeforeRestart.tasks.some((task) => task.id === firstSubmit.taskId && task.status === "sleeping"),
    `Expected sleeping task ${firstSubmit.taskId} in taskGraph before restart: ${JSON.stringify(graphBeforeRestart.tasks)}`,
  );

  // Restart the Sidecar process while the durable sleeping task is still persisted in SQLite!
  await stopProcess(started.pid, "SIGTERM");
  assert.equal(isPidAlive(started.pid), false);

  const restarted = await clientReconnected.ensureRunning();
  assert.equal(restarted.running, true);
  assert.equal(restarted.healthy, true);
  assert.notEqual(restarted.pid, started.pid, "Restarted Sidecar must have a fresh PID");
  trackPid(restarted.pid);
  assert.ok(
    restarted.resumedCount >= 1,
    `Restarted Sidecar must report resumedCount >= 1 from SQLite WAL, got ${restarted.resumedCount}`,
  );

  // Idempotent requestId must STILL resolve to the exact same submissionId after restart!
  const postRestartDup = await clientReconnected.submit({
    sessionId: "sess-durable-e2e",
    prompt: "执行跨重启持久化任务验收",
    requestId: "req-durable-idempotent-1",
    whenBusy: "followUp",
  });
  assert.equal(postRestartDup.ok, true);
  assert.equal(postRestartDup.deduplicated, true);
  assert.equal(postRestartDup.submissionId, firstSubmit.submissionId);

  // Wait for harness.resume() to wake and complete the sleeping durable task automatically!
  await waitUntil(async () => {
    const graph = await clientReconnected.getTaskGraph("sess-durable-e2e");
    return graph.ok && !graph.tasks.some((task) => task.id === firstSubmit.taskId);
  }, 5_000);
});

test("loopback HTTP transport (127.0.0.1 ephemeral port + Bearer token) and abort of live pi.generation run", async (t) => {
  const { dir, agentDir, trackPid } = makeTempDataDir(t, "awp-d2-");
  const paths = resolveDurableRuntimePaths(dir, {});

  const client = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: WORKER_SCRIPT,
    transport: "tcp",
    env: {},
    extraWorkerEnv: {
      PI_CODING_AGENT_DIR: agentDir,
      PI_WEB_DURABLE_FAUX_PROVIDER: "1",
      PI_WEB_DURABLE_FAUX_DELAY_MS: "4000",
    },
  });

  const started = await client.ensureRunning();
  assert.equal(started.running, true);
  assert.equal(started.transport, "loopback-http");
  trackPid(started.pid);

  const descriptor = JSON.parse(fs.readFileSync(paths.runtimeFile, "utf8"));
  assert.equal(descriptor.transport, "loopback-http");
  assert.equal(descriptor.host, "127.0.0.1");
  assert.ok(Number.isInteger(descriptor.port) && descriptor.port > 0);

  // Submit a live generation task via faux provider and verify it appears in task graph.
  const sub = await client.submit({
    sessionId: "sess-abort-test",
    prompt: "运行中的持久化生成任务",
    requestId: "req-abort-1",
    whenBusy: "followUp",
  });
  assert.equal(sub.ok, true);

  await waitUntil(async () => {
    const graph = await client.getTaskGraph("sess-abort-test");
    return graph.ok && graph.tasks.some((task) => task.kind === "pi.generation");
  }, 4_000);

  const abortRes = await client.abort({ sessionId: "sess-abort-test" });
  assert.equal(abortRes.ok, true);
  assert.equal(abortRes.aborted, true);

  await waitUntil(async () => {
    const graph = await client.getTaskGraph("sess-abort-test");
    return graph.ok && graph.tasks.length === 0;
  }, 4_000);
});

test("gracefully degrades to journal-rpc when disabled via PI_WEB_DURABLE_BACKEND or worker script unavailable", async (t) => {
  const { dir } = makeTempDataDir(t, "awp-d3-");

  assert.equal(isDurableWorkerBackendEnabled({}), true);
  assert.equal(isDurableWorkerBackendEnabled({ PI_WEB_DURABLE_BACKEND: "journal-rpc" }), false);
  assert.equal(isDurableWorkerBackendEnabled({ PI_WEB_DURABLE_BACKEND: "pi-durable-worker" }), true);

  const disabledClient = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: WORKER_SCRIPT,
    env: { PI_WEB_DURABLE_BACKEND: "journal-rpc" },
  });
  const disabledStatus = await disabledClient.getStatus();
  assert.equal(disabledStatus.enabled, false);
  assert.equal(disabledStatus.backend, "journal-rpc");
  assert.equal(disabledStatus.running, false);

  const disabledSubmit = await disabledClient.submit({
    sessionId: "sess-fallback-1",
    prompt: "回退测试",
    requestId: "req-fb-1",
  });
  assert.equal(disabledSubmit.ok, false);
  assert.equal(disabledSubmit.fallback, true);
  assert.equal(disabledSubmit.backend, "journal-rpc");

  // Missing worker script must never throw and must gracefully degrade to journal-rpc.
  const brokenClient = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: path.join(dir, "missing-worker.mjs"),
    env: {},
    startTimeoutMs: 1_000,
  });
  const fallbackSubmit = await brokenClient.submit({
    sessionId: "sess-fallback-2",
    prompt: "不可用自动回退测试",
    requestId: "req-fb-2",
  });
  assert.equal(fallbackSubmit.ok, false);
  assert.equal(fallbackSubmit.fallback, true);
  assert.equal(fallbackSubmit.backend, "journal-rpc");
  assert.equal(fallbackSubmit.worker.fallbackActive, true);
});

test("recovers from abrupt SIGKILL crash with stale PID lock and uncheckpointed SQLite WAL", async (t) => {
  const { dir, agentDir, trackPid } = makeTempDataDir(t, "awp-d4-");
  const paths = resolveDurableRuntimePaths(dir, {});

  const client = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: WORKER_SCRIPT,
    env: {},
    extraWorkerEnv: { PI_CODING_AGENT_DIR: agentDir },
  });

  const started = await client.ensureRunning();
  assert.equal(started.running, true);
  trackPid(started.pid);

  const submitted = await client.submit({
    sessionId: "sess-sigkill-recovery",
    prompt: "模拟硬崩溃后 WAL 自动恢复",
    requestId: "req-sigkill-1",
    deferMs: 900,
  });
  assert.equal(submitted.ok, true);
  assert.ok(typeof submitted.taskId === "number");

  // Hard-kill the Sidecar so worker.lock, worker-runtime.json, and WAL remain on disk.
  await stopProcess(started.pid, "SIGKILL");
  assert.equal(fs.existsSync(paths.lockFile), true, "Stale lock file remains after SIGKILL");

  // Re-launch must clean stale PID lock, replay WAL, and resume the sleeping task.
  const recovered = await client.ensureRunning();
  assert.equal(recovered.running, true);
  assert.equal(recovered.healthy, true);
  assert.notEqual(recovered.pid, started.pid);
  trackPid(recovered.pid);
  assert.ok(recovered.resumedCount >= 1);

  // Confirm idempotency still intact after hard crash recovery.
  const replay = await client.submit({
    sessionId: "sess-sigkill-recovery",
    prompt: "模拟硬崩溃后 WAL 自动恢复",
    requestId: "req-sigkill-1",
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.deduplicated, true);
  assert.equal(replay.submissionId, submitted.submissionId);

  // Confirm resumed task completes on schedule.
  await waitUntil(async () => {
    const graph = await client.getTaskGraph("sess-sigkill-recovery");
    return graph.ok && !graph.tasks.some((task) => task.id === submitted.taskId);
  }, 5_000);
});

test("client exposes getCapabilities(), reloadCapabilities(), and health capabilities counts", async (t) => {
  const { dir, trackPid } = makeTempDataDir(t, "awp-cap-cli-");
  const { dir: agentDir } = makeTempDataDir(t, "awp-cap-agent-");
  fs.writeFileSync(path.join(agentDir, "AGENTS.md"), "# Client Test Rules\n", "utf8");
  fs.mkdirSync(path.join(agentDir, "skills", "cli-skill"), { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, "skills", "cli-skill", "SKILL.md"),
    "---\nname: cli-skill\ndescription: Client capability test\n---\n",
    "utf8",
  );

  const client = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: WORKER_SCRIPT,
    env: { PI_CODING_AGENT_DIR: agentDir },
    extraWorkerEnv: { PI_CODING_AGENT_DIR: agentDir, PI_WEB_DURABLE_FAUX_PROVIDER: "1" },
  });

  const started = await client.ensureRunning();
  assert.equal(started.running, true);
  trackPid(started.pid);
  assert.deepEqual(started.capabilities, {
    contextFilesCount: 1,
    skillCount: 1,
    mcpServersCount: 0,
    mcpToolCount: 0,
    extensionCount: 0,
    extensionToolCount: 0,
    deferredToolCount: 0,
    toolSearchEnabled: true,
  });

  const cap = await client.getCapabilities();
  assert.equal(cap?.ok, true);
  assert.equal(cap?.contextFiles.length, 1);
  assert.equal(cap?.skills[0]?.name, "cli-skill");

  // Add APPEND_SYSTEM.md and hot-reload
  fs.writeFileSync(path.join(agentDir, "APPEND_SYSTEM.md"), "Append note\n", "utf8");
  const reloaded = await client.reloadCapabilities();
  assert.equal(reloaded.ok, true);
  assert.equal(reloaded.capabilities?.contextFilesCount, 2);

  // Disabled backend returns null / ok:false cleanly
  const disabledClient = createDurableWorkerClient({
    dataDir: dir,
    env: { PI_WEB_DURABLE_BACKEND: "journal-rpc" },
  });
  assert.equal(await disabledClient.getCapabilities(), null);
  const disabledReload = await disabledClient.reloadCapabilities();
  assert.equal(disabledReload.ok, false);
});

test("PI_WEB_DURABLE_EXTERNAL=1 connects via PI_WEB_DURABLE_URL+TOKEN or shared worker-runtime.json without spawning or process.kill", async (t) => {
  assert.equal(isExternalDurableWorkerMode({ PI_WEB_DURABLE_EXTERNAL: "1" }), true);
  assert.equal(isExternalDurableWorkerMode({ PI_WEB_DURABLE_EXTERNAL: "0" }), false);

  const expectedToken = "external-sidecar-secret-token";
  let healthCalls = 0;
  let failHealthUntilCall = 2; // Exercise short retry on first /health attempt

  const mockSidecar = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
      return;
    }
    if (req.url === "/health") {
      healthCalls += 1;
      if (healthCalls < failHealthUntilCall) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          instanceId: "ext-inst-1",
          pid: 1,
          uptimeSeconds: 12,
          storage: "sqlite-wal",
          transport: "tcp-http",
          scheduling: "running",
          activeRuns: 0,
          resumedCount: 0,
          capabilities: {
            contextFilesCount: 1,
            skillCount: 2,
            mcpServersCount: 1,
            mcpToolCount: 3,
            extensionCount: 1,
            extensionToolCount: 2,
            deferredToolCount: 3,
            toolSearchEnabled: true,
          },
        }),
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false }));
  });

  await new Promise((resolveListen) => mockSidecar.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => mockSidecar.close(resolveClose)));
  const addr = mockSidecar.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  const { dir } = makeTempDataDir(t, "awp-ext-mode-");
  const missingScript = path.join(dir, "does-not-exist-worker.mjs");

  // Guard: process.kill must NEVER be invoked to probe PID liveness in external mode
  const origKill = process.kill;
  let killCalls = 0;
  process.kill = (...args) => {
    killCalls += 1;
    return origKill.apply(process, args);
  };
  t.after(() => {
    process.kill = origKill;
  });

  // 1. Connect via PI_WEB_DURABLE_URL + PI_WEB_DURABLE_TOKEN (no worker-runtime.json on disk)
  const urlClient = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: missingScript,
    startTimeoutMs: 600,
    env: {
      PI_WEB_DURABLE_EXTERNAL: "1",
      PI_WEB_DURABLE_URL: `http://localhost:${port}`,
      PI_WEB_DURABLE_TOKEN: expectedToken,
    },
  });
  const urlStatus = await urlClient.ensureRunning();
  assert.equal(urlStatus.running, true);
  assert.equal(urlStatus.healthy, true);
  assert.equal(urlStatus.external, true);
  assert.equal(urlStatus.transport, "tcp-http");
  assert.equal(urlStatus.capabilities?.extensionCount, 1);
  assert.equal(urlStatus.capabilities?.deferredToolCount, 3);
  assert.equal(urlStatus.capabilities?.toolSearchEnabled, true);
  assert.equal(killCalls, 0);

  // 2. Shared worker-runtime.json with non-loopback host allowed ONLY in external mode
  fs.mkdirSync(path.join(dir, "durable"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "durable", "worker-runtime.json"),
    JSON.stringify({
      version: 1,
      instanceId: "ext-inst-2",
      pid: 9999999,
      startedAt: Date.now(),
      storage: "sqlite-wal",
      transport: "tcp-http",
      host: "127.0.0.1",
      port,
      token: expectedToken,
    }),
    "utf8",
  );
  failHealthUntilCall = 0;
  const runtimeClient = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: missingScript,
    env: { PI_WEB_DURABLE_EXTERNAL: "1" },
  });
  const rtStatus = await runtimeClient.getStatus();
  assert.equal(rtStatus.running, true);
  assert.equal(rtStatus.external, true);
  assert.equal(killCalls, 0);

  // Non-external mode rejects non-loopback host in worker-runtime.json
  fs.writeFileSync(
    path.join(dir, "durable", "worker-runtime.json"),
    JSON.stringify({
      version: 1,
      pid: 9999999,
      startedAt: Date.now(),
      storage: "sqlite-wal",
      transport: "tcp-http",
      host: "awp-durable-worker",
      port,
      token: expectedToken,
    }),
    "utf8",
  );
  const localRejectClient = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: missingScript,
    env: {},
  });
  assert.equal(await localRejectClient.probeHealth(), null);

  // External mode rejects invalid hostnames like 0.0.0.0 and degrades gracefully when unreachable
  const unreachableClient = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: missingScript,
    startTimeoutMs: 250,
    env: {
      PI_WEB_DURABLE_EXTERNAL: "1",
      PI_WEB_DURABLE_URL: "http://0.0.0.0:30145",
      PI_WEB_DURABLE_TOKEN: expectedToken,
    },
  });
  const fallback = await unreachableClient.ensureRunning();
  assert.equal(fallback.running, false);
  assert.equal(fallback.fallbackActive, true);
  assert.equal(fallback.external, true);
});


test("[synthetic] submit() classifies not_sent (pre-connect), rejected (4xx), and unknown (disconnect, timeout, 5xx, invalid JSON)", async (t) => {
  const { dir } = makeTempDataDir(t, "awp-deliv-");
  const token = "deliv-test-token";

  // 1a. ensureRunning() fails on unreachable external Sidecar -> not_sent (fallbackAllowed: true)
  const closedSrv = http.createServer();
  await new Promise((r) => closedSrv.listen(0, "127.0.0.1", r));
  const deadPort = closedSrv.address().port;
  await new Promise((r) => closedSrv.close(r));

  const refusedClient = createDurableWorkerClient({
    dataDir: dir,
    requestTimeoutMs: 500,
    startTimeoutMs: 1_000,
    env: {
      PI_WEB_DURABLE_EXTERNAL: "1",
      PI_WEB_DURABLE_URL: `http://127.0.0.1:${deadPort}`,
      PI_WEB_DURABLE_TOKEN: token,
    },
  });
  const refusedRes = await refusedClient.submit({
    sessionId: "s-refused",
    prompt: "hello",
    requestId: "req-refused-1",
  });
  assert.equal(refusedRes.ok, false);
  assert.equal(refusedRes.deliveryState, "not_sent");
  assert.equal(refusedRes.fallbackAllowed, true);
  assert.equal(refusedRes.fallback, true);

  // 1b. /health succeeds, then server closes before POST /submissions connects (socketWritten === false && ECONNREFUSED) -> not_sent
  const dropBeforePostSrv = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, instanceId: "dying-inst", pid: 2222, storage: "sqlite-wal", transport: "loopback-http" }));
      setImmediate(() => {
        dropBeforePostSrv.close();
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => dropBeforePostSrv.listen(0, "127.0.0.1", r));
  const dyingPort = dropBeforePostSrv.address().port;
  const dyingClient = createDurableWorkerClient({
    dataDir: dir,
    requestTimeoutMs: 500,
    startTimeoutMs: 1_000,
    env: {
      PI_WEB_DURABLE_EXTERNAL: "1",
      PI_WEB_DURABLE_URL: `http://127.0.0.1:${dyingPort}`,
      PI_WEB_DURABLE_TOKEN: token,
    },
  });
  const preConnRes = await dyingClient.submit({
    sessionId: "s-preconn",
    prompt: "hello",
    requestId: "req-preconn-1",
  });
  assert.equal(preConnRes.ok, false);
  assert.equal(preConnRes.deliveryState, "not_sent");
  assert.equal(preConnRes.fallbackAllowed, true);

  // 2. Live HTTP server returning controlled failures after connection
  let mode = "drop";
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, instanceId: "mock-inst", pid: 1234, storage: "sqlite-wal", transport: "loopback-http" }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/submissions") {
      req.on("data", () => {});
      req.on("end", () => {
        if (mode === "drop") {
          req.socket.destroy();
          return;
        }
        if (mode === "400" || mode === "403" || mode === "409") {
          res.writeHead(Number(mode), { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: `client error ${mode}` }));
          return;
        }
        if (mode === "500") {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "internal error" }));
          return;
        }
        if (mode === "badjson") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{not-valid-json");
          return;
        }
        if (mode === "timeout") {
          return;
        }
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => srv.close(r)));
  const port = srv.address().port;

  const mockClient = createDurableWorkerClient({
    dataDir: dir,
    requestTimeoutMs: 500,
    startTimeoutMs: 1_000,
    env: {
      PI_WEB_DURABLE_EXTERNAL: "1",
      PI_WEB_DURABLE_URL: `http://127.0.0.1:${port}`,
      PI_WEB_DURABLE_TOKEN: token,
    },
  });

  // Post-write socket disconnect -> unknown (fallbackAllowed: false)
  mode = "drop";
  const dropRes = await mockClient.submit({ sessionId: "s-drop", prompt: "hi", requestId: "req-drop-1" });
  assert.equal(dropRes.ok, false);
  assert.equal(dropRes.deliveryState, "unknown");
  assert.equal(dropRes.fallbackAllowed, false);
  assert.equal(dropRes.fallback, false);

  // HTTP 400 / 403 / 409 -> rejected (fallbackAllowed: false)
  for (const code of ["400", "403", "409"]) {
    mode = code;
    const rejRes = await mockClient.submit({ sessionId: "s-rej", prompt: "hi", requestId: `req-${code}` });
    assert.equal(rejRes.ok, false);
    assert.equal(rejRes.deliveryState, "rejected");
    assert.equal(rejRes.fallbackAllowed, false);
    assert.equal(rejRes.fallback, false);
  }

  // HTTP 500 -> unknown (fallbackAllowed: false)
  mode = "500";
  const err500 = await mockClient.submit({ sessionId: "s-500", prompt: "hi", requestId: "req-500" });
  assert.equal(err500.ok, false);
  assert.equal(err500.deliveryState, "unknown");
  assert.equal(err500.fallbackAllowed, false);

  // Invalid JSON -> unknown (fallbackAllowed: false)
  mode = "badjson";
  const badJson = await mockClient.submit({ sessionId: "s-badjson", prompt: "hi", requestId: "req-badjson" });
  assert.equal(badJson.ok, false);
  assert.equal(badJson.deliveryState, "unknown");
  assert.equal(badJson.fallbackAllowed, false);

  // Request timeout -> unknown (fallbackAllowed: false)
  mode = "timeout";
  const timedOut = await mockClient.submit({ sessionId: "s-to", prompt: "hi", requestId: "req-timeout" });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.deliveryState, "unknown");
  assert.equal(timedOut.fallbackAllowed, false);
});

test("[real-subprocess] real Sidecar worker exposes GET /submissions/status for missing, accepted, and settled submissions", async (t) => {
  const { dir, agentDir, trackPid } = makeTempDataDir(t, "awp-substatus-");
  const client = createDurableWorkerClient({
    dataDir: dir,
    workerScriptPath: WORKER_SCRIPT,
    env: {
      PI_WEB_DURABLE_FAUX_PROVIDER: "1",
      PI_WEB_DURABLE_FAUX_DELAY_MS: "120",
    },
    extraWorkerEnv: { PI_CODING_AGENT_DIR: agentDir },
  });

  const started = await client.ensureRunning();
  assert.equal(started.running, true);
  trackPid(started.pid);

  const missing = await client.getSubmissionStatus("req-does-not-exist", "sess-substatus-1");
  assert.equal(missing.ok, true);
  assert.equal(missing.found, false);
  assert.equal(missing.settled, false);

  const sub = await client.submit({
    sessionId: "sess-substatus-1",
    prompt: "check submission status endpoint",
    requestId: "req-substatus-real-1",
  });
  assert.equal(sub.ok, true);
  assert.equal(sub.deliveryState, "accepted");
  assert.equal(sub.fallbackAllowed, false);

  const settled = await waitUntil(async () => {
    const st = await client.getSubmissionStatus("req-substatus-real-1", "sess-substatus-1");
    return st.ok && st.found && st.settled && !st.active ? st : null;
  }, 8_000, 60);

  assert.equal(settled.found, true);
  assert.equal(settled.requestId, "req-substatus-real-1");
  assert.equal(settled.sessionId, "sess-substatus-1");
  assert.equal(settled.conversationId, sub.conversationId);
  assert.equal(settled.submissionId, sub.submissionId);
  assert.equal(settled.status, "done");
  assert.ok(settled.latestEntryId > 0);
  assert.ok(typeof settled.assistantText === "string" && settled.assistantText.length > 0);
});
