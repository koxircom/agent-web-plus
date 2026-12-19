import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });

const MOCK_AGY_STREAM = [
  "#!/usr/bin/env node",
  'import readline from "node:readline";',
  'if (process.argv.includes("--version")) { process.stdout.write("1.5.30\\n"); process.exit(0); }',
  "let activePromptId = null;",
  "let activeTimer = null;",
  "let turnCount = 0;",
  'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
  "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });",
  'rl.on("line", (line) => {',
  "  if (!line.trim()) return;",
  "  const msg = JSON.parse(line);",
  '  if (msg.method === "initialize") {',
  '    return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "Antigravity ACP Server", version: "1.5.30" }, authMethods: [] } });',
  "  }",
  '  if (msg.method === "session/list") return send({ jsonrpc: "2.0", id: msg.id, result: { sessions: [] } });',
  '  if (msg.method === "session/new") {',
  "    return send({",
  '      jsonrpc: "2.0", id: msg.id, result: {',
  '        sessionId: "mock-stream-sess",',
  "        configOptions: [",
  '          { id: "model", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] },',
  '          { id: "thought_level", category: "thought_level", currentValue: "high", options: [{ value: "high", name: "High" }] },',
  "        ],",
  "      },",
  "    });",
  "  }",
  '  if (msg.method === "session/cancel") {',
  "    if (activePromptId !== null) {",
  "      if (activeTimer) clearTimeout(activeTimer);",
  "      const id = activePromptId; activePromptId = null; activeTimer = null;",
  '      send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });',
  "    }",
  "    return;",
  "  }",
  '  if (msg.method === "session/prompt") {',
  "    turnCount += 1;",
  "    const myTurn = turnCount;",
  '    const text = (msg.params.prompt || []).map((b) => b.text || "").join(" ");',
  '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text } } } });',
  '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Reply#" + myTurn + ":" + text } } } });',
  "    activePromptId = msg.id;",
  "    activeTimer = setTimeout(() => {",
  "      if (activePromptId === msg.id) {",
  "        activePromptId = null; activeTimer = null;",
  '        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150 } } });',
  "      }",
  "    }, myTurn === 1 ? 450 : 40);",
  "    return;",
  "  }",
  '  if (msg.method === "session/close") return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
  '  if (msg.id !== undefined) return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
  "});",
].join("\n") + "\n";

test("ACP prompt propagates requestId (preventing duplicate bubbles), ignores live user_message_chunk echoes, and supports mid-run steer & followUp without bouncing", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-steer-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });

  const mockBin = join(dir, "mock-agy-stream.mjs");
  writeFileSync(mockBin, MOCK_AGY_STREAM, "utf8");
  chmodSync(mockBin, 0o755);
  writeFileSync(join(dir, "acp-settings.json"), JSON.stringify({
    enabled: true,
    binaryPath: mockBin,
    homeDir: join(dir, "acp-home"),
    permissionPolicy: "ask",
    sandbox: false,
    defaultModel: "",
  }), "utf8");
  process.env.PI_CODING_AGENT_DIR = dir;

  const { createAcpSession, getAcpRuntime, getAcpProjectStatusSnapshot, searchAcpSessions, resetAcpDiscoveryCaches } = await jiti.import("./acp-engine.ts");
  resetAcpDiscoveryCaches();

  const created = await createAcpSession(dir, {});
  const runtime = await getAcpRuntime(created.sessionId);
  t.after(async () => { await runtime.dispose(); });

  const events = [];
  let settledResolve;
  const settledPromise = new Promise((resolve) => { settledResolve = resolve; });
  runtime.onEvent((ev) => {
    events.push(ev);
    if (ev.type === "agent_settled") settledResolve();
  });

  const first = await runtime.send({ type: "prompt", message: "first task", requestId: "req-1" });
  assert.equal(first.accepted, true);
  const midRunSnap = getAcpProjectStatusSnapshot();
  assert.equal(midRunSnap.statusSnapshot.version, 1);
  assert.equal(midRunSnap.interactionState.version, 1);
  assert.equal(midRunSnap.statusSnapshot.executions.some((e) => e.sessionId === created.sessionId && e.state === "running"), true);

  const dup = await runtime.send({ type: "prompt", message: "first task", requestId: "req-1" });
  assert.equal(dup.duplicate, true);

  const steerRes = await runtime.send({ type: "prompt", message: "先改到30140里", streamingBehavior: "steer", requestId: "req-2" });
  assert.equal(steerRes.accepted, true);
  assert.equal(steerRes.queued, true);

  const followRes = await runtime.send({ type: "prompt", message: "然后再验证", streamingBehavior: "followUp", requestId: "req-3" });
  assert.equal(followRes.accepted, true);
  assert.equal(followRes.queued, true);

  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("timed out waiting for agent_settled")), 5000))]);

  const userEndEvents = events.filter((e) => e.type === "message_end" && e.message?.role === "user");
  assert.deepEqual(userEndEvents.map((e) => e.requestId), ["req-1", "req-2", "req-3"]);
  const userMsgs = runtime.getMessages().filter((m) => m.role === "user");
  assert.deepEqual(userMsgs.map((m) => m.content), ["first task", "先改到30140里", "然后再验证"]);
  assert.equal(events.some((e) => e.type === "queue_update"), true);
  assert.equal(events.some((e) => e.type === "agent_settled"), true);
  assert.equal(events.some((e) => e.type === "prompt_done"), true);
  const settledSnap = getAcpProjectStatusSnapshot();
  assert.equal(settledSnap.statusSnapshot.executions.some((e) => e.sessionId === created.sessionId && e.state === "ended"), true);
});

test("ACP queue v2 RPCs support snapshot, detail, promote, reorder, delete, recall and recall_all", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-queue-v2-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });

  const mockBin = join(dir, "mock-agy-stream.mjs");
  writeFileSync(mockBin, MOCK_AGY_STREAM, "utf8");
  chmodSync(mockBin, 0o755);
  writeFileSync(join(dir, "acp-settings.json"), JSON.stringify({
    enabled: true,
    binaryPath: mockBin,
    homeDir: join(dir, "acp-home"),
    permissionPolicy: "ask",
    sandbox: false,
    defaultModel: "",
  }), "utf8");
  process.env.PI_CODING_AGENT_DIR = dir;

  const { createAcpSession, getAcpRuntime, resetAcpDiscoveryCaches } = await jiti.import("./acp-engine.ts");
  resetAcpDiscoveryCaches();

  const created = await createAcpSession(dir, {});
  const runtime = await getAcpRuntime(created.sessionId);
  t.after(async () => { await runtime.dispose(); });

  let settledResolve;
  const settledPromise = new Promise((resolve) => { settledResolve = resolve; });
  runtime.onEvent((ev) => {
    if (ev.type === "agent_settled") settledResolve();
  });

  await runtime.send({ type: "prompt", message: "active turn", requestId: "q-0" });
  await runtime.send({ type: "prompt", message: "follow one", streamingBehavior: "followUp", requestId: "q-1" });
  await runtime.send({
    type: "prompt",
    message: "follow two",
    images: [{ mimeType: "image/png", data: "aW1n" }],
    streamingBehavior: "followUp",
    requestId: "q-2",
  });
  await runtime.send({ type: "prompt", message: "follow three", streamingBehavior: "followUp", requestId: "q-3" });

  const snap1 = await runtime.send({ type: "get_queue_actions" });
  assert.equal(snap1.version, 2);
  assert.equal(snap1.reorder, true);
  assert.equal(snap1.steering.length, 0);
  assert.equal(snap1.followUp.length, 3);
  assert.equal(snap1.followUp[1].imageCount, 1);

  const [t1, t2, t3] = snap1.followUp.map((item) => item.token);
  const detail = await runtime.send({ type: "get_queued_message", token: t2 });
  assert.equal(detail.token, t2);
  assert.equal(detail.kind, "followUp");
  assert.equal(detail.text, "follow two");
  assert.equal(detail.images.length, 1);
  assert.equal(detail.requestId, "q-2");

  const reordered = await runtime.send({
    type: "reorder_queued_message",
    tokens: [t1, t2, t3],
    token: t3,
    targetToken: t1,
  });
  assert.equal(reordered.version, 2);
  assert.deepEqual(reordered.queuedMessages.followUp, ["follow three", "follow one", "follow two"]);

  const deleted = await runtime.send({ type: "delete_queued_message", token: t1 });
  assert.equal(deleted.version, 2);
  assert.equal(deleted.success, true);
  assert.deepEqual(deleted.cancelledPromptRequestIds, ["q-1"]);

  const recalledOne = await runtime.send({ type: "recall_queued_message", token: t3 });
  assert.equal(recalledOne.version, 2);
  assert.equal(recalledOne.text, "follow three");
  assert.equal(recalledOne.kind, "followUp");
  assert.deepEqual(recalledOne.recalledPromptRequestIds, ["q-3"]);

  const promoted = await runtime.send({ type: "promote_queued_message", token: t2 });
  assert.equal(promoted.version, 2);
  assert.deepEqual(promoted.queuedMessages.steering, ["follow two"]);
  assert.deepEqual(promoted.queuedMessages.followUp, []);

  const snap2 = await runtime.send({ type: "get_queue_actions" });
  const recalledAll = await runtime.send({
    type: "recall_all_queued_messages",
    tokens: snap2.steering.map((i) => i.token),
  });
  assert.equal(recalledAll.version, 2);
  assert.equal(recalledAll.entries.length, 1);
  assert.equal(recalledAll.entries[0].token, t2);
  assert.equal(recalledAll.entries[0].kind, "steering");
  assert.equal(recalledAll.entries[0].images.length, 1);

  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 5000))]);
});

test("ACP supports get_last_assistant_text, stats/session_usage, contextUsage null state, and live searchAcpSessions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-daily-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });

  const mockBin = join(dir, "mock-agy-stream.mjs");
  writeFileSync(mockBin, MOCK_AGY_STREAM, "utf8");
  chmodSync(mockBin, 0o755);
  writeFileSync(join(dir, "acp-settings.json"), JSON.stringify({
    enabled: true,
    binaryPath: mockBin,
    homeDir: join(dir, "acp-home"),
    permissionPolicy: "ask",
    sandbox: false,
    defaultModel: "",
  }), "utf8");
  process.env.PI_CODING_AGENT_DIR = dir;

  const { createAcpSession, getAcpRuntime, readAcpSession, searchAcpSessions, resetAcpDiscoveryCaches } = await jiti.import("./acp-engine.ts");
  resetAcpDiscoveryCaches();

  const created = await createAcpSession(dir, {});
  const runtime = await getAcpRuntime(created.sessionId);
  t.after(async () => { await runtime.dispose(); });

  const usageEvents = [];
  let settled;
  const settledPromise = new Promise((resolve) => { settled = resolve; });
  runtime.onEvent((ev) => {
    if (ev.type === "session_usage") usageEvents.push(ev);
    if (ev.type === "agent_settled") settled();
  });

  assert.equal(runtime.getState().contextUsage, null);

  await runtime.send({ type: "prompt", message: "alphaSearchNeedle", requestId: "req-search-1" });
  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 5000))]);

  const state = runtime.getState();
  assert.equal(state.contextUsage?.tokens, 150);
  assert.ok((state.contextUsage?.percent ?? 0) > 0);

  const lastText = await runtime.send({ type: "get_last_assistant_text" });
  assert.match(lastText.text, /Reply#1:alphaSearchNeedle/);

  const stats = await runtime.send({ type: "get_session_stats" });
  assert.equal(stats.tokens.input, 120);
  assert.equal(stats.tokens.output, 30);
  assert.equal(stats.tokens.total, 150);
  assert.equal(usageEvents.length, 1);
  assert.equal(usageEvents[0].usage.tokens.total, 150);

  const snapshot = await readAcpSession(created.sessionId);
  assert.equal(snapshot.stats.tokens.total, 150);
  assert.equal(snapshot.usage.tokens.total, 150);

  const searchRes = await searchAcpSessions("alphaSearchNeedle");
  assert.equal(searchRes.truncated, false);
  assert.ok(searchRes.results.some((r) => r.session.id === created.sessionId && r.match.toLowerCase() === "alphasearchneedle"));
});
