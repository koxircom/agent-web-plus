import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-dur-rpc-"));
const prevEnv = {
  PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
  PI_AGENT_DIR: process.env.PI_AGENT_DIR,
  PI_WEB_DURABLE_DATA_DIR: process.env.PI_WEB_DURABLE_DATA_DIR,
  PI_WEB_DURABLE_FAUX_PROVIDER: process.env.PI_WEB_DURABLE_FAUX_PROVIDER,
  PI_WEB_DURABLE_FAUX_DELAY_MS: process.env.PI_WEB_DURABLE_FAUX_DELAY_MS,
  PI_WEB_DURABLE_TRANSPORT: process.env.PI_WEB_DURABLE_TRANSPORT,
  PI_WEB_DURABLE_BACKEND: process.env.PI_WEB_DURABLE_BACKEND,
  PI_WEB_DURABLE_EXTERNAL: process.env.PI_WEB_DURABLE_EXTERNAL,
  PI_WEB_DURABLE_URL: process.env.PI_WEB_DURABLE_URL,
  PI_WEB_DURABLE_TOKEN: process.env.PI_WEB_DURABLE_TOKEN,
};

process.env.PI_CODING_AGENT_DIR = isolatedDir;
process.env.PI_AGENT_DIR = isolatedDir;
process.env.PI_WEB_DURABLE_DATA_DIR = isolatedDir;
process.env.PI_WEB_DURABLE_FAUX_PROVIDER = "1";
process.env.PI_WEB_DURABLE_FAUX_DELAY_MS = "150";
process.env.PI_WEB_DURABLE_TRANSPORT = "tcp";
delete process.env.PI_WEB_DURABLE_BACKEND;
delete process.env.PI_WEB_DURABLE_EXTERNAL;
delete process.env.PI_WEB_DURABLE_URL;
delete process.env.PI_WEB_DURABLE_TOKEN;

function killWorkerIfRunning() {
  for (const name of ["worker-runtime.json", "worker.lock"]) {
    const file = path.join(isolatedDir, "durable", name);
    if (!fs.existsSync(file)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (typeof parsed?.pid === "number" && parsed.pid > 0) {
        try {
          process.kill(parsed.pid, "SIGTERM");
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }
}

after(async () => {
  killWorkerIfRunning();
  await new Promise((r) => setTimeout(r, 150));
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(isolatedDir, { recursive: true, force: true });
});

const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { getDurableWorkerClient, resetDurableWorkerClientForTests } = await jiti.import("./durable-worker-client.ts");
const { resetDurableRunJournalForTests } = await jiti.import("./durable-run-journal.ts");
const { readLatestDurableSync } = await jiti.import("./durable-event-bridge.ts");
const { runPromptDelivery, getPromptReceipt } = await jiti.import("./prompt-delivery.ts");

function createMockInner(sessionManager, overrides = {}) {
  const promptCalls = [];
  const steerCalls = [];
  const followUpCalls = [];
  const abortCalls = [];
  const inner = {
    sessionId: sessionManager.getSessionId(),
    sessionFile: sessionManager.getSessionFile(),
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    model: { provider: "faux-durable", id: "faux-durable-1" },
    modelRuntime: {
      getModel: () => ({ provider: "faux-durable", id: "faux-durable-1" }),
      refresh: async () => ({}),
    },
    sessionManager,
    settingsManager: {
      getSteeringMode: () => "one-at-a-time",
      getFollowUpMode: () => "one-at-a-time",
      getShellPath: () => undefined,
      getDefaultTools: () => [],
    },
    agent: {
      state: {
        systemPrompt: "",
        thinkingLevel: "medium",
        messages: [],
      },
    },
    extensionRunner: {
      getRegisteredCommands: () => [],
      setUIContext: () => {},
    },
    promptTemplates: [],
    resourceLoader: {
      getSkills: () => ({ skills: [] }),
      getAgentsFiles: () => ({ agentsFiles: [] }),
    },
    subscribe: () => () => {},
    prompt: async (msg, opts) => {
      promptCalls.push({ msg, opts });
      opts?.preflightResult?.("started");
    },
    steer: async (msg) => {
      steerCalls.push(msg);
    },
    followUp: async (msg) => {
      followUpCalls.push(msg);
    },
    abort: async () => {
      abortCalls.push(true);
    },
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    getAllTools: () => [],
    getActiveToolNames: () => [],
    setActiveToolsByName: () => {},
    getContextUsage: () => undefined,
    dispose: () => {},
    ...overrides,
  };
  return { inner, promptCalls, steerCalls, followUpCalls, abortCalls };
}

async function waitUntil(fn, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

test("AgentSessionWrapper hands /durable exclusively to Sidecar (no inner.prompt double-run), streams events, and mirrors JSONL", async (t) => {
  resetDurableWorkerClientForTests();
  const cwd = fs.mkdtempSync(path.join(isolatedDir, "proj-"));
  const sm = SessionManager.create(cwd, path.join(isolatedDir, "sessions"));
  // Seed one prior turn before /durable so seedEntries is also exercised.
  sm.appendMessage({ role: "user", content: "先前的普通对话", timestamp: 900 });
  sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "之前的普通回复" }],
    api: "openai-completions",
    provider: "faux-durable",
    model: "faux-durable-1",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: 901,
  });

  const { inner, promptCalls } = createMockInner(sm);
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  wrapper.start();
  t.after(() => wrapper.destroy());

  const events = [];
  wrapper.onEvent((ev) => events.push(ev));

  const res = await wrapper.send({
    type: "prompt",
    message: "/durable 执行持久化任务",
    requestId: "req-durable-no-double-run-1",
  });

  assert.equal(res?.handled, true);
  assert.equal(res?.durable?.effectiveBackend, "pi-durable-worker");
  assert.equal(res?.durable?.fallbackUsed, false);
  assert.equal(promptCalls.length, 0, "inner.prompt MUST NOT be called when Sidecar succeeds");

  await waitUntil(() =>
    events.some((e) => e.type === "agent_settled")
    && events.some((e) => e.type === "prompt_done")
    && !wrapper.isRunning(),
  );

  assert.ok(events.some((e) => e.type === "agent_start"));
  assert.ok(events.some((e) => e.type === "message_end" && e.message?.role === "assistant"));
  assert.ok(events.some((e) => e.type === "agent_end"));

  // Verify JSONL contains seeded turn + new user + mirrored assistant + awp-durable-sync.
  const msgEntries = sm.getEntries().filter((e) => e.type === "message");
  assert.equal(msgEntries.length, 4);
  assert.equal(msgEntries[2].message.role, "user");
  assert.equal(msgEntries[2].message.content, "执行持久化任务");
  assert.equal(msgEntries[3].message.role, "assistant");
  assert.ok(JSON.stringify(msgEntries[3].message.content).includes("durable-sidecar-faux-ok"));

  const sync = readLatestDurableSync(sm);
  assert.ok(sync && sync.lastMirroredEntryId > 0);
  assert.equal(sync.lastSeededEntryId, msgEntries[3].id);

  // Explicit --backend=journal-rpc MUST fall back to inner.prompt.
  const fbRes = await wrapper.send({
    type: "prompt",
    message: "/durable --backend=journal-rpc 走本地轨道",
    requestId: "req-durable-journal-fallback-1",
  });
  assert.equal(fbRes, null);
  assert.equal(promptCalls.length, 1);
  assert.equal(promptCalls[0].msg, "走本地轨道");
});

test("AgentSessionWrapper routes steer/follow_up/abort to Sidecar while running and emits swarm_panel_open on /swarm", async (t) => {
  killWorkerIfRunning();
  await new Promise((r) => setTimeout(r, 150));
  resetDurableWorkerClientForTests();
  process.env.PI_WEB_DURABLE_FAUX_DELAY_MS = "4000";

  const cwd = fs.mkdtempSync(path.join(isolatedDir, "proj-abort-"));
  const sm = SessionManager.create(cwd, path.join(isolatedDir, "sessions"));
  const { inner, promptCalls, steerCalls, followUpCalls } = createMockInner(sm);
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  wrapper.start();
  t.after(() => wrapper.destroy());

  const events = [];
  wrapper.onEvent((ev) => events.push(ev));

  // Bare /swarm emits swarm_panel_open and prompt_done without touching inner.prompt.
  const swarmRes = await wrapper.send({ type: "prompt", message: "/swarm" });
  assert.equal(swarmRes?.handled, true);
  assert.ok(events.some((e) => e.type === "swarm_panel_open"));
  assert.equal(promptCalls.length, 0);

  // Start slow Sidecar run.
  await wrapper.send({
    type: "prompt",
    message: "/durable 长时间任务测试",
    requestId: "req-slow-1",
  });
  assert.equal(wrapper.isRunning(), true);
  const state = await wrapper.send({ type: "get_state" });
  assert.equal(state.isStreaming, true);
  assert.equal(state.isPromptRunning, true);

  // Steer & follow_up must route to Sidecar, not inner.
  await wrapper.send({ type: "steer", message: "请调整方向", requestId: "req-steer-1" });
  await wrapper.send({ type: "follow_up", message: "完成后汇报", requestId: "req-follow-1" });
  assert.equal(steerCalls.length, 0);
  assert.equal(followUpCalls.length, 0);

  // Abort must stop Sidecar and settle UI.
  await wrapper.send({ type: "abort" });
  await waitUntil(() => !wrapper.isRunning() && events.some((e) => e.type === "agent_settled" && e.aborted === true));
});

test("reconcileDurableStateOnStartup backfills missing Sidecar entries on session reopen without duplicates", async (t) => {
  process.env.PI_WEB_DURABLE_FAUX_DELAY_MS = "50";
  const cwd = fs.mkdtempSync(path.join(isolatedDir, "proj-reopen-"));
  const sessionsDir = path.join(isolatedDir, "sessions");
  const sm = SessionManager.create(cwd, sessionsDir);
  const sid = sm.getSessionId();
  const userId = sm.appendMessage({ role: "user", content: "崩溃前提问", timestamp: 5000 });
  const sessionFile = sm.getSessionFile();

  // Submit directly to Sidecar so Sidecar generates an assistant reply while AWP wrapper isn't listening.
  const client = getDurableWorkerClient();
  const sub = await client.submit({
    sessionId: sid,
    prompt: "崩溃前提问",
    requestId: "req-reopen-1",
  });
  assert.equal(sub.ok, true);

  // Record awp-durable-sync marker before assistant entry arrived (simulating restart gap).
  sm.appendCustomEntry("awp-durable-sync", {
    conversationId: sub.conversationId,
    lastMirroredEntryId: 0,
    lastSeededEntryId: userId,
  });

  await waitUntil(async () => {
    const st = await client.getConversationState(sid, 0);
    return Boolean(st?.exists && !st.active && st.entries.some((e) => e.kind === "pi.assistant"));
  });

  // Reopen session from disk and reconcile.
  const reopenedSm = SessionManager.open(sessionFile, sessionsDir);
  const { inner } = createMockInner(reopenedSm);
  const wrapper2 = new AgentSessionWrapper(inner);
  t.after(() => wrapper2.destroy());

  await wrapper2.reconcileDurableStateOnStartup();
  const messagesAfter = reopenedSm.getEntries().filter((e) => e.type === "message");
  assert.equal(messagesAfter.length, 2, "missing assistant message must be backfilled on startup");
  assert.equal(messagesAfter[1].message.role, "assistant");

  // Reconciling a second time must be a strict no-op.
  await wrapper2.reconcileDurableStateOnStartup();
  assert.equal(reopenedSm.getEntries().filter((e) => e.type === "message").length, 2);
});

test("AgentSessionWrapper commits prompt delivery receipt and persists visible transcript reply for /durable status and bare /swarm", async (t) => {
  resetDurableWorkerClientForTests();
  const cwd = fs.mkdtempSync(path.join(isolatedDir, "proj-slash-"));
  const sm = SessionManager.create(cwd, path.join(isolatedDir, "sessions-slash"));
  const { inner } = createMockInner(sm);
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.start();
  t.after(() => wrapper.destroy());

  const events = [];
  wrapper.onEvent((ev) => events.push(ev));

  const statusReqId = "req-durable-status-visible-1001";
  const statusRes = await runPromptDelivery(
    sm.getSessionId(),
    statusReqId,
    { message: "/durable status", images: [] },
    () => wrapper.send({
      type: "prompt",
      message: "/durable status",
      requestId: statusReqId,
    }),
  );
  assert.equal(statusRes?.handled, true);
  assert.equal(statusRes?.durable?.action, "respond");
  await wrapper.waitForDeliveryCommits();

  const statusReceipt = getPromptReceipt(sm.getSessionId(), statusReqId);
  assert.equal(statusReceipt.status, "committed", "/durable status must confirm durable prompt receipt");
  assert.ok(events.some((e) => e.type === "prompt_done"), "/durable status must emit prompt_done");

  const entries = sm.getEntries().filter((e) => e.type === "message");
  assert.equal(entries.length, 2, "/durable status must append both user command and assistant capability reply");
  assert.equal(entries[0].message.role, "user");
  assert.equal(entries[1].message.role, "assistant");
  assert.match(JSON.stringify(entries[1].message.content), /能力对齐|Durable Sidecar/);
  assert.equal(fs.existsSync(sm.getSessionFile()), true, "persisted session JSONL must exist after /durable status");

  const bareReqId = "req-swarm-bare-1001";
  const bareRes = await runPromptDelivery(
    sm.getSessionId(),
    bareReqId,
    { message: "/swarm", images: [] },
    () => wrapper.send({
      type: "prompt",
      message: "/swarm",
      requestId: bareReqId,
    }),
  );
  assert.equal(bareRes?.handled, true);
  await wrapper.waitForDeliveryCommits();
  assert.equal(getPromptReceipt(sm.getSessionId(), bareReqId).status, "committed");
});


test("[synthetic] AgentSessionWrapper + real HTTP disconnect/delayed-reconcile server: remote accept=1, local prompt=0, requestId reused across Web restart, and not_sent degrades", async (t) => {
  killWorkerIfRunning();
  await new Promise((r) => setTimeout(r, 150));
  resetDurableWorkerClientForTests();
  resetDurableRunJournalForTests();

  const savedExt = process.env.PI_WEB_DURABLE_EXTERNAL;
  const savedUrl = process.env.PI_WEB_DURABLE_URL;
  const savedToken = process.env.PI_WEB_DURABLE_TOKEN;
  t.after(() => {
    if (savedExt === undefined) delete process.env.PI_WEB_DURABLE_EXTERNAL;
    else process.env.PI_WEB_DURABLE_EXTERNAL = savedExt;
    if (savedUrl === undefined) delete process.env.PI_WEB_DURABLE_URL;
    else process.env.PI_WEB_DURABLE_URL = savedUrl;
    if (savedToken === undefined) delete process.env.PI_WEB_DURABLE_TOKEN;
    else process.env.PI_WEB_DURABLE_TOKEN = savedToken;
    resetDurableWorkerClientForTests();
    resetDurableRunJournalForTests();
  });

  const token = "rpc-reconcile-test-token";
  const acceptedByRequestId = new Map();
  let remoteAcceptCount = 0;
  let statusQueryCount = 0;
  let visibilityMode = "miss_always"; // "miss_always" | "miss_once_then_hit" | "hit_immediately"

  const mockServer = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, instanceId: "mock-ext-1", pid: 4321, storage: "sqlite-wal", transport: "loopback-http" }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/submissions") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const reqId = String(body.requestId || "");
        if (!acceptedByRequestId.has(reqId)) {
          remoteAcceptCount += 1;
          acceptedByRequestId.set(reqId, {
            requestId: reqId,
            sessionId: String(body.sessionId || ""),
            conversationId: 11,
            submissionId: 100 + remoteAcceptCount,
            status: "placed",
          });
        }
        // Immediately drop TCP socket after receiving /submissions!
        req.socket.destroy();
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/submissions/status") {
      statusQueryCount += 1;
      const reqId = url.searchParams.get("requestId") || "";
      const rec = acceptedByRequestId.get(reqId);
      const shouldHit =
        Boolean(rec)
        && (visibilityMode === "hit_immediately"
          || (visibilityMode === "miss_once_then_hit" && statusQueryCount >= 2));
      res.writeHead(200, { "Content-Type": "application/json" });
      if (!shouldHit) {
        res.end(JSON.stringify({
          ok: true,
          found: false,
          requestId: reqId,
          sessionId: url.searchParams.get("sessionId") || null,
          conversationId: null,
          submissionId: null,
          taskId: null,
          status: null,
          active: false,
          latestEntryId: 0,
          settled: false,
        }));
        return;
      }
      res.end(JSON.stringify({
        ok: true,
        found: true,
        requestId: reqId,
        sessionId: rec.sessionId,
        conversationId: rec.conversationId,
        submissionId: rec.submissionId,
        taskId: null,
        status: "done",
        active: false,
        latestEntryId: 2,
        settled: true,
        assistantText: "reconciled-ok",
      }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/conversations/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      res.write(`event: view\ndata: ${JSON.stringify({
        sessionId: url.searchParams.get("sessionId"),
        conversationId: 11,
        active: false,
        live: {},
        entries: [{
          id: 2,
          conversationId: 11,
          kind: "pi.assistant",
          model: [{ role: "assistant", content: [{ type: "text", text: "reconciled-ok" }], stopReason: "stop", timestamp: Date.now() }],
        }],
        latestEntryId: 2,
        runFailure: null,
      })}\n\n`);
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/conversations/state") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        exists: true,
        sessionId: url.searchParams.get("sessionId"),
        conversationId: 11,
        active: false,
        live: {},
        entries: [],
        latestEntryId: 2,
        runFailure: null,
      }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((r) => mockServer.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => mockServer.close(r)));
  const port = mockServer.address().port;

  process.env.PI_WEB_DURABLE_EXTERNAL = "1";
  process.env.PI_WEB_DURABLE_URL = `http://127.0.0.1:${port}`;
  process.env.PI_WEB_DURABLE_TOKEN = token;

  const cwd = fs.mkdtempSync(path.join(isolatedDir, "proj-reconcile-"));
  const sessionsDir = path.join(isolatedDir, "sessions-reconcile");
  const sm = SessionManager.create(cwd, sessionsDir);
  sm.appendMessage({ role: "user", content: "initial history message", timestamp: 1000 });
  const { inner, promptCalls } = createMockInner(sm);
  const wrapper1 = new AgentSessionWrapper(inner);
  wrapper1.start();

  // Phase 1: Drop connection + miss reconciliation -> pending_confirmation, local prompt = 0, remote accept = 1
  visibilityMode = "miss_always";
  const res1 = await wrapper1.send({
    type: "prompt",
    message: "/durable 断连幂等守护任务",
    requestId: "req-disconnect-init-1",
  });
  assert.equal(res1?.handled, true);
  assert.equal(res1?.durable?.action, "pending_confirmation");
  assert.equal(res1?.durable?.effectiveBackend, "pi-durable-worker");
  assert.equal(res1?.durable?.fallbackUsed, false);
  assert.equal(remoteAcceptCount, 1);
  assert.equal(promptCalls.length, 0);

  // Phase 2: Retry with a NEW requestId -> MUST reuse req-disconnect-init-1, remoteAcceptCount stays 1, local prompt stays 0
  const res2 = await wrapper1.send({
    type: "prompt",
    message: "/durable 断连幂等守护任务",
    requestId: "req-disconnect-retry-2",
  });
  assert.equal(res2?.durable?.action, "pending_confirmation");
  assert.equal(res2?.durable?.requestId, "req-disconnect-init-1");
  assert.equal(remoteAcceptCount, 1);
  assert.equal(promptCalls.length, 0);

  // Phase 3: Simulate Web restart (destroy wrapper1, reset Client & Journal singletons), server now reports found: true
  wrapper1.destroy();
  resetDurableWorkerClientForTests();
  resetDurableRunJournalForTests();
  visibilityMode = "hit_immediately";

  const smRestarted = SessionManager.open(sm.getSessionFile(), sessionsDir);
  assert.equal(smRestarted.getSessionId(), sm.getSessionId());
  const { inner: inner2, promptCalls: promptCalls2 } = createMockInner(smRestarted);
  const wrapper2 = new AgentSessionWrapper(inner2);
  wrapper2.start();
  t.after(() => wrapper2.destroy());

  const res3 = await wrapper2.send({
    type: "prompt",
    message: "/durable 断连幂等守护任务",
    requestId: "req-web-restart-3",
  });
  assert.equal(res3?.handled, true);
  assert.equal(res3?.durable?.action, "start_durable_run");
  assert.equal(res3?.durable?.effectiveBackend, "pi-durable-worker");
  assert.equal(res3?.durable?.fallbackUsed, false);
  assert.equal(res3?.durable?.sidecarSubmission?.requestId, "req-disconnect-init-1");
  assert.equal(remoteAcceptCount, 1, "Remote accept count must remain 1 across retry and Web restart");
  assert.equal(promptCalls.length, 0);
  assert.equal(promptCalls2.length, 0);

  // Phase 4: Immediate drop followed by 1st status miss -> 2nd status hit -> reconciles in-flight with local prompt = 0
  statusQueryCount = 0;
  visibilityMode = "miss_once_then_hit";
  const res4 = await wrapper2.send({
    type: "prompt",
    message: "/durable 首次未命中第二次命中任务",
    requestId: "req-miss-then-hit-4",
  });
  assert.equal(res4?.handled, true);
  assert.equal(res4?.durable?.action, "start_durable_run");
  assert.equal(res4?.durable?.effectiveBackend, "pi-durable-worker");
  assert.equal(res4?.durable?.fallbackUsed, false);
  assert.equal(res4?.durable?.sidecarSubmission?.requestId, "req-miss-then-hit-4");
  assert.equal(remoteAcceptCount, 2);
  assert.equal(promptCalls2.length, 0);

  // Phase 5: Explicit not_sent (closed port before socket write) cleanly degrades to local Pi
  const deadSrv = http.createServer();
  await new Promise((r) => deadSrv.listen(0, "127.0.0.1", r));
  const deadPort = deadSrv.address().port;
  await new Promise((r) => deadSrv.close(r));
  resetDurableWorkerClientForTests();
  process.env.PI_WEB_DURABLE_URL = `http://127.0.0.1:${deadPort}`;

  const res5 = await wrapper2.send({
    type: "prompt",
    message: "/durable 明确未发出允许降级",
    requestId: "req-not-sent-5",
  });
  assert.equal(res5, null);
  assert.equal(promptCalls2.length, 1);
  assert.equal(promptCalls2[0].msg, "明确未发出允许降级");
});

test("[real-subprocess] AgentSessionWrapper with real awp-durable-worker.mjs settles /durable once and confirms via getSubmissionStatus", async (t) => {
  killWorkerIfRunning();
  await new Promise((r) => setTimeout(r, 150));
  resetDurableWorkerClientForTests();
  resetDurableRunJournalForTests();
  delete process.env.PI_WEB_DURABLE_EXTERNAL;
  delete process.env.PI_WEB_DURABLE_URL;
  delete process.env.PI_WEB_DURABLE_TOKEN;
  process.env.PI_WEB_DURABLE_FAUX_DELAY_MS = "100";

  const cwd = fs.mkdtempSync(path.join(isolatedDir, "proj-real-t2-"));
  const sm = SessionManager.create(cwd, path.join(isolatedDir, "sessions-real-t2"));
  const { inner, promptCalls } = createMockInner(sm);
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.start();
  t.after(() => wrapper.destroy());

  const events = [];
  wrapper.onEvent((ev) => events.push(ev));

  const res = await wrapper.send({
    type: "prompt",
    message: "/durable 真实Worker进程防重验收",
    requestId: "req-real-worker-t2-1",
  });
  assert.equal(res?.handled, true);
  assert.equal(res?.durable?.action, "start_durable_run");
  assert.equal(res?.durable?.effectiveBackend, "pi-durable-worker");
  assert.equal(res?.durable?.fallbackUsed, false);
  assert.equal(promptCalls.length, 0);

  await waitUntil(() => events.some((e) => e.type === "agent_settled") && !wrapper.isRunning());
  const status = await getDurableWorkerClient().getSubmissionStatus("req-real-worker-t2-1", sm.getSessionId());
  assert.equal(status.ok, true);
  assert.equal(status.found, true);
  assert.equal(status.settled, true);
  assert.equal(promptCalls.length, 0);
});
