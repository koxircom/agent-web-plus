import assert from "node:assert/strict";
import fs from "node:fs";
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
