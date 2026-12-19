import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});

const { AcpTranscriptAssembler, mapAcpUsageUpdate, extractAcpPromptUsage } = await jiti.import("./acp-projection.ts");
const { readAcpSessionJournal, recordAcpUserTurn, recordAcpTurnMetrics, recordAcpViewedTurns } = await jiti.import("./acp-session-journal.ts");
const { observedPromptRequestIds } = await jiti.import("../prompt-observation.ts");
const { piOriginalMatchesMessage } = await jiti.import("../prompt-recovery.ts");
const { readAcpUsageSnapshot } = await jiti.import("./acp-usage-ledger.ts");
const { encodeAcpSessionId } = await jiti.import("./acp-session-id.ts");
const { saveFeishuNotificationConfig, issueFeishuActionToken } = await jiti.import("../feishu-webhook-notifier.ts");
const { handleFeishuCallbackRequest } = await jiti.import("../feishu-callback-handler.ts");

test("P0 AcpTranscriptAssembler splits steps around tool calls and excludes tool wait from speed/metrics", () => {
  const assembler = new AcpTranscriptAssembler("gemini-4-neon");
  const uEv = assembler.beginUserTurn("Analyze file", [{ mimeType: "image/png", data: "ZmFrZQ==" }], true, { timestamp: 1000 });
  assert.equal(uEv.length, 2);
  assembler.applyUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checking file first." } }, true);
  assembler.applyUpdate({ sessionUpdate: "tool_call", toolCallId: "tc-1", title: "read_file", kind: "read", rawInput: { path: "a.txt" } }, true);
  assembler.applyUpdate({ sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed", content: [{ type: "content", content: { type: "text", text: "ok" } }] }, true);
  assembler.applyUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done checking." } }, true);
  assembler.finalizeTurn("stop", { inputTokens: 100, outputTokens: 40 }, undefined, true);

  const msgs = assembler.messages;
  assert.equal(msgs.length, 4);
  assert.equal(msgs[0].role, "user");
  assert.equal(msgs[1].role, "assistant");
  assert.equal(msgs[2].role, "toolResult");
  assert.equal(msgs[3].role, "assistant");
  assert.equal(msgs[1].content[0].text, "Checking file first.");
  assert.equal(msgs[3].content[0].text, "Done checking.");
  assert.equal(msgs[3].usage.input + msgs[3].usage.output, 140);
});

test("P0 ACP sidecar journal persists images/metrics, rehydrates after replay, and allowMissingReplayImages reconciles stranded image submissions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-journal-"));
  const prev = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  });

  const rawId = "sess-journal-1";
  await recordAcpUserTurn(rawId, dir, {
    requestId: "req-img-1",
    turnIndex: 0,
    text: "Look at this screenshot",
    images: [{ mimeType: "image/png", data: "aVZCT1I=" }],
    createdAt: 1700000000000,
    modelId: "gemini-4-neon",
    thinkingLevel: "high",
  });
  await recordAcpTurnMetrics(rawId, dir, {
    turnIndex: 0,
    modelId: "gemini-4-neon",
    thinkingLevel: "high",
    usage: { input: 80, output: 20, cacheRead: 0, cacheWrite: 0, cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 } },
    contextUsage: { tokens: 100, contextWindow: 1000000, percent: 0.01 },
    startedAt: 1700000000000,
    completedAt: 1700000002000,
  });
  await recordAcpViewedTurns(rawId, ["req-img-1"]);

  const loadedJournal = await readAcpSessionJournal(rawId);
  assert.ok(loadedJournal);
  assert.equal(loadedJournal.userTurns.length, 1);
  assert.equal(loadedJournal.userTurns[0].images.length, 1);
  assert.deepEqual(loadedJournal.viewedTurnIds, ["req-img-1"]);

  const assembler = new AcpTranscriptAssembler("gemini-4-neon");
  assembler.applyUpdate({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Look at this screenshot" } }, false);
  assembler.applyUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Looks good" } }, false);
  assembler.finishReplay();
  const reqMap = assembler.rehydrateFromJournal(loadedJournal);
  assert.equal(reqMap["req-img-1"], "acp-0");
  assert.equal(assembler.messages[0].content.some((b) => b.type === "image"), true);
  assert.equal(assembler.messages[1].usage.input + assembler.messages[1].usage.output, 100);

  // Legacy ACP replay without sidecar image still matches when allowMissingReplayImages: true
  const acpSid = encodeAcpSessionId(rawId);
  const sub = {
    requestId: "req-legacy-img",
    sessionId: acpSid,
    message: "Legacy question",
    images: [{ mimeType: "image/png", data: "ZmFrZQ==" }],
    status: "unconfirmed",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  const replayUserMsg = { role: "user", content: [{ type: "text", text: "Legacy question" }] };
  assert.equal(piOriginalMatchesMessage(sub, replayUserMsg), false);
  assert.equal(piOriginalMatchesMessage(sub, replayUserMsg, { allowMissingReplayImages: true }), true);
  assert.deepEqual(
    observedPromptRequestIds(
      [sub],
      {
        sessionId: acpSid,
        observedPromptEntryIds: { "req-legacy-img": "acp-0" },
        context: { messages: [replayUserMsg], entryIds: ["acp-0"] },
      },
      acpSid,
    ),
    ["req-legacy-img"],
  );

  const ledgerSnap = await readAcpUsageSnapshot();
  assert.equal(ledgerSnap.engine, "acp");
  assert.equal(ledgerSnap.totals.turns, 1);
  assert.equal(ledgerSnap.totals.totalTokens, 100);

  const uUpdate = mapAcpUsageUpdate({ used: 50000, size: 1000000, cost: { amount: 0.12 } }, "gemini-4-neon");
  assert.equal(uUpdate.contextUsage.tokens, 50000);
  assert.equal(uUpdate.contextUsage.percent, 5);
  assert.equal(uUpdate.costTotal, 0.12);

  const metaUsage = extractAcpPromptUsage({ _meta: { antigravity: { turnUsage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2 } } } });
  assert.equal(metaUsage.input + metaUsage.output + metaUsage.cacheRead, 17);
});

const MOCK_FULL_PROTOCOL_CLI = [
  "#!/usr/bin/env node",
  'import readline from "node:readline";',
  'if (process.argv.includes("--version")) { process.stdout.write("1.5.30\\n"); process.exit(0); }',
  'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
  "const pendingTermWait = new Map();",
  "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });",
  'rl.on("line", (line) => {',
  "  if (!line.trim()) return;",
  "  const msg = JSON.parse(line);",
  '  if (msg.method === "initialize") {',
  "    return send({",
  '      jsonrpc: "2.0", id: msg.id, result: {',
  "        protocolVersion: 1,",
  '        agentCapabilities: {',
  "          loadSession: true,",
  '          mcpCapabilities: { http: true },',
  '          sessionCapabilities: { fork: {}, resume: {} },',
  "        },",
  '        agentInfo: { name: "Antigravity ACP Mock", version: "1.5.30" },',
  "      },",
  "    });",
  "  }",
  '  if (msg.method === "session/list") {',
  '    return send({ jsonrpc: "2.0", id: msg.id, result: { sessions: [{ sessionId: "raw-p1-1", cwd: process.cwd(), title: "Protocol Test", updatedAt: new Date().toISOString() }] } });',
  "  }",
  '  if (msg.method === "session/new") {',
  '    return send({',
  '      jsonrpc: "2.0", id: msg.id, result: {',
  '        sessionId: "raw-p1-1",',
  '        availableCommands: [{ name: "plan", description: "Plan mode", input: { hint: "goal" } }],',
  "        configOptions: [",
  '          { id: "model", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] },',
  "        ],",
  "      },",
  "    });",
  "  }",
  '  if (msg.method === "session/fork") {',
  '    return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "raw-p1-forked" } });',
  "  }",
  '  if (msg.method === "session/prompt") {',
  "    // Send available_commands_update + usage_update + elicitation + terminal + subagent updates",
  '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "plan", description: "Plan work" }, { name: "review", description: "Code review" }] } } });',
  '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "usage_update", used: 4200, size: 1000000 } } });',
  '    send({ jsonrpc: "2.0", id: "req-elicit-1", method: "elicitation/create", params: { sessionId: msg.params.sessionId, message: "Enter API host", mode: "form", requestedSchema: { type: "object", properties: { host: { type: "string" } } } } });',
  '    send({ jsonrpc: "2.0", id: "req-term-create", method: "terminal/create", params: { sessionId: msg.params.sessionId, command: process.execPath, args: ["-e", "console.log(\'hello-term\')"] } });',
  '    pendingTermWait.set("promptId", msg.id);',
  "    return;",
  "  }",
  '  if (msg.id === "req-term-create" && msg.result?.terminalId) {',
  '    send({ jsonrpc: "2.0", id: "req-term-wait", method: "terminal/wait_for_exit", params: { sessionId: "raw-p1-1", terminalId: msg.result.terminalId } });',
  '    pendingTermWait.set("termId", msg.result.terminalId);',
  "    return;",
  "  }",
  '  if (msg.id === "req-term-wait") {',
  '    const termId = pendingTermWait.get("termId");',
  '    send({ jsonrpc: "2.0", id: "req-term-out", method: "terminal/output", params: { sessionId: "raw-p1-1", terminalId: termId } });',
  "    return;",
  "  }",
  '  if (msg.id === "req-term-out") {',
  '    const promptId = pendingTermWait.get("promptId");',
  '    const out = msg.result?.output || "";',
  '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "raw-p1-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "TERM=" + out.trim() } } } });',
  '    send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn", usage: { inputTokens: 200, outputTokens: 50, totalTokens: 250 } } });',
  "    return;",
  "  }",
  '  if (msg.id !== undefined) return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
  "});",
].join("\n") + "\n";

test("P1 + P2 end-to-end ACP terminal/*, elicitation, fork, commands, navigation, subagents, Feishu & share", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-full-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });

  const mockBin = join(dir, "mock-agy-full.mjs");
  writeFileSync(mockBin, MOCK_FULL_PROTOCOL_CLI, "utf8");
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

  const {
    createAcpSession,
    getAcpRuntime,
    readAcpSession,
    acpNavigationIndex,
    getAcpSubagents,
    markAcpCompletionsViewed,
    hasAcpPersistedRequest,
    resetAcpDiscoveryCaches,
  } = await jiti.import("./acp-engine.ts");
  resetAcpDiscoveryCaches();

  const created = await createAcpSession(dir, {});
  const runtime = await getAcpRuntime(created.sessionId);
  t.after(async () => { await runtime.dispose(); });

  let settledResolve;
  const settledPromise = new Promise((resolve) => { settledResolve = resolve; });
  const uiEvents = [];
  runtime.onEvent((ev) => {
    if (ev.type === "extension_ui_request") {
      uiEvents.push(ev);
      void runtime.send({ type: "extension_ui_response", id: ev.id, value: JSON.stringify({ host: "localhost" }) });
    }
    if (ev.type === "agent_settled") settledResolve();
  });

  await runtime.send({ type: "prompt", message: "Run protocol probe", requestId: "req-p1-1" });
  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 6000))]);

  assert.equal(uiEvents.length, 1);
  const lastText = await runtime.send({ type: "get_last_assistant_text" });
  assert.match(lastText.text, /TERM=hello-term/);

  const cmds = await runtime.send({ type: "get_commands" });
  assert.equal(cmds.commands.length, 2);

  const nav = await acpNavigationIndex(created.sessionId);
  assert.equal(nav.totalTurns, 1);
  assert.equal(nav.turns[0].number, 1);
  assert.match(nav.turns[0].preview, /Run protocol probe/);

  const subs = await getAcpSubagents(created.sessionId);
  assert.deepEqual(subs, { agents: [], limited: false });

  await markAcpCompletionsViewed(created.sessionId, ["req-p1-1"]);
  assert.equal(await hasAcpPersistedRequest(created.sessionId, "req-p1-1"), true);

  const snap = await readAcpSession(created.sessionId);
  assert.equal(snap.capabilities.branch, true);
  assert.equal(snap.usage.contextUsage.tokens, 4200);
  assert.equal(snap.promptEntryIds["req-p1-1"], "acp-0");

  const forkRes = await runtime.send({ type: "fork", entryId: "acp-0" });
  assert.equal(forkRes.newSessionId, encodeAcpSessionId("raw-p1-forked"));
});


test("P2 Feishu callback dispatches ask_user_reply cleanly for acp: sessions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-feishu-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  saveFeishuNotificationConfig({
    agentDir: dir,
    enabled: true,
    webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/testAcpCbHook1234",
    callbackVerificationToken: "cb-acp-secret",
    messageFormat: "interactive",
  });

  const acpSid = encodeAcpSessionId("raw-feishu-sess-1");
  const tok = issueFeishuActionToken(
    { kind: "ask_user_reply", sessionId: acpSid, requestId: "acp-perm-1", value: "allow" },
    { agentDir: dir },
  );

  const dispatched = [];
  const res = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "cb-acp-secret", action: { value: { actionToken: tok } } }),
    }),
    {
      agentDir: dir,
      sendAskUserReply: async (sid, reqId, value) => {
        dispatched.push({ sid, reqId, value });
      },
    },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.card.header.title.content, "Antigravity 请求已在飞书侧处理");
  assert.deepEqual(dispatched, [{ sid: acpSid, reqId: "acp-perm-1", value: "allow" }]);
});

test("v1.47.1 ACP steer interrupt seals without noReplyAborted warning and preserves usage", async () => {
  const { getAssistantNoReplyReason } = await jiti.import("../message-display.ts");
  const assembler = new AcpTranscriptAssembler("gemini-4-hydrogen");
  assembler.beginUserTurn("Inspect workspace files", [], true, { timestamp: 1000, requestId: "req-s-1" });
  assembler.applyUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "tc-steer-1",
    title: "run_command",
    kind: "execute",
    rawInput: { cmd: "sleep 1" },
  }, true);
  assembler.applyUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "tc-steer-1",
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: "ok" } }],
  }, true);
  const finEvents = assembler.finalizeTurn("end_turn", { inputTokens: 120, outputTokens: 15 }, undefined, true, { steered: true });
  assert.equal(finEvents.length, 1);
  assert.equal(finEvents[0].message.stopReason, "toolUse");
  const msgs = assembler.messages;
  assert.equal(msgs.some((m) => m.role === "assistant" && m.stopReason === "aborted"), false);
  for (const m of msgs) {
    if (m.role === "assistant") {
      assert.equal(getAssistantNoReplyReason(m, { isStreaming: false }), null);
    }
  }
  const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
  assert.ok(lastAssistant);
  assert.equal(lastAssistant.usage.input + lastAssistant.usage.output, 135);

  const assembler2 = new AcpTranscriptAssembler("gemini-4-hydrogen");
  assembler2.beginUserTurn("Second turn", [], true, { timestamp: 2000 });
  assembler2.applyUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking..." } }, true);
  assembler2.finalizeTurn("end_turn", undefined, undefined, true, { steered: true });
  const thoughtOnly = assembler2.messages.find((m) => m.role === "assistant");
  assert.ok(thoughtOnly);
  assert.equal(thoughtOnly.stopReason, "toolUse");
  assert.equal(getAssistantNoReplyReason(thoughtOnly, { isStreaming: false }), null);
});

test("v1.47.1 ACP reload recovers stranded prompt-delivery images and commits accepted receipts + incremental journal index", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-recover-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const storeKey = Symbol.for("pi-web:durable-prompt-delivery-v1");
  delete globalThis[storeKey];
  t.after(() => {
    delete globalThis[storeKey];
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PI_CODING_AGENT_DIR = dir;

  const { runPromptDelivery, getPromptReceipt, getUncommittedPromptSubmissions } = await jiti.import("../prompt-delivery.ts");
  const { resetAcpDiscoveryCaches, getAcpRuntime, readAcpSession } = await jiti.import("./acp-engine.ts");
  const { encodeAcpSessionId } = await jiti.import("./acp-session-id.ts");
  resetAcpDiscoveryCaches();

  const rawId = "raw-recover-img-1";
  const acpSid = encodeAcpSessionId(rawId);
  const sampleImg = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

  const mockCli = [
    '#!/usr/bin/env node',
    'import readline from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("1.5.30\\n"); process.exit(0); }',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });',
    '  if (msg.method === "session/list") return send({ jsonrpc: "2.0", id: msg.id, result: { sessions: [{ sessionId: "raw-recover-img-1", cwd: process.cwd(), title: "Recover Test", updatedAt: new Date().toISOString() }] } });',
    '  if (msg.method === "session/load") {',
    '    const sid = msg.params.sessionId;',
    '    const turns = [',
    '      ["Old turn 0", "Reply 0"],',
    '      ["Old turn 1", "Reply 1"],',
    '      ["Old turn 2", "Reply 2"],',
    '      ["Stranded image prompt\\nwith newline", "Reply 3"],',
    '    ];',
    '    for (const [u, a] of turns) {',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: u } } } });',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: a } } } });',
    '    }',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [{ id: "model", category: "model", currentValue: "gemini-4-hydrogen", options: [{ value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }] }] } });',
    '  }',
    '  if (msg.method === "session/prompt") {',
    '    const sid = msg.params.sessionId;',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Reply 4" } } } });',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });',
    '  }',
    '  if (msg.id !== undefined) return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  const mockBin = join(dir, "mock-agy-recover.mjs");
  writeFileSync(mockBin, mockCli, "utf8");
  chmodSync(mockBin, 0o755);
  writeFileSync(join(dir, "acp-settings.json"), JSON.stringify({
    enabled: true,
    binaryPath: mockBin,
    homeDir: join(dir, "acp-home"),
    permissionPolicy: "bypass",
    sandbox: false,
    defaultModel: "",
  }), "utf8");

  await runPromptDelivery(acpSid, "req-test-stranded-img-1", {
    type: "prompt",
    requestId: "req-test-stranded-img-1",
    message: "Stranded image prompt with newline",
    images: [{ mimeType: "image/png", data: sampleImg }],
  }, async () => ({ success: true }));
  assert.equal(getPromptReceipt(acpSid, "req-test-stranded-img-1").status, "accepted");
  assert.equal(getUncommittedPromptSubmissions(acpSid).length, 1);

  const runtime = await getAcpRuntime(acpSid, dir);
  t.after(async () => { await runtime.dispose(); });
  await runtime.send({ type: "get_messages" });

  const loadedMsgs = runtime.getMessages();
  const userMsgs = loadedMsgs.filter((m) => m.role === "user");
  assert.equal(userMsgs.length, 4);
  assert.equal(Array.isArray(userMsgs[3].content) && userMsgs[3].content.some((b) => b.type === "image"), true);
  assert.equal(getPromptReceipt(acpSid, "req-test-stranded-img-1").status, "committed");
  assert.equal(getUncommittedPromptSubmissions(acpSid).length, 0);

  const journalAfterLoad = await readAcpSessionJournal(rawId);
  assert.ok(journalAfterLoad);
  assert.equal(journalAfterLoad.userTurns.some((u) => u.turnIndex === 3 && u.images?.length === 1), true);

  await runtime.forceDiskReload();
  const reloadedUsers = runtime.getMessages().filter((m) => m.role === "user");
  assert.equal(Array.isArray(reloadedUsers[3].content) && reloadedUsers[3].content.some((b) => b.type === "image"), true);

  let settled;
  const settledPromise = new Promise((r) => { settled = r; });
  runtime.onEvent((ev) => { if (ev.type === "agent_settled") settled(); });
  await runPromptDelivery(acpSid, "req-test-new-img-4001", {
    type: "prompt",
    requestId: "req-test-new-img-4001",
    message: "New follow-up with image",
    images: [{ mimeType: "image/png", data: sampleImg }],
  }, async () => runtime.send({
    type: "prompt",
    requestId: "req-test-new-img-4001",
    message: "New follow-up with image",
    images: [{ mimeType: "image/png", data: sampleImg }],
  }));
  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("prompt timeout")), 5000))]);
  assert.equal(getPromptReceipt(acpSid, "req-test-new-img-4001").status, "committed");
  assert.equal(getUncommittedPromptSubmissions(acpSid).length, 0);
  const snap = await readAcpSession(acpSid);
  assert.equal(snap.promptEntryIds["req-test-new-img-4001"]?.startsWith("acp-"), true);
});
test("v1.47.2 ACP set_session_name degrades gracefully on -32601, delete tombstones block zombies, fork clones images, peekAcpRuntime & auto-name work", async (t) => {
  const { existsSync } = await import("node:fs");
  const {
    deriveAcpSessionTitle,
  } = await jiti.import("./acp-projection.ts");
  assert.equal(deriveAcpSessionTitle([{ role: "user", content: "  帮我排查下为什么 30141 会话删除又重现  " }]), "帮我排查下为什么 30141 会话删除又重现");
  assert.equal(deriveAcpSessionTitle([{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } }] }]), "图片对话分析");

  const dir = mkdtempSync(join(tmpdir(), "awp-acp-1472-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PI_CODING_AGENT_DIR = dir;

  const sampleImg = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const mockCli = [
    '#!/usr/bin/env node',
    'import readline from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("1.5.30\\n"); process.exit(0); }',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } } } });',
    '  if (msg.method === "session/list") return send({ jsonrpc: "2.0", id: msg.id, result: { sessions: [{ sessionId: "raw-1472-1", cwd: process.cwd(), title: "Default AGY Title", updatedAt: new Date().toISOString() }] } });',
    '  if (msg.method === "session/load") {',
    '    const sid = msg.params.sessionId;',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Image turn one" } } } });',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answer one" } } } });',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [{ id: "model", category: "model", currentValue: "gemini-4-hydrogen", options: [{ value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }] }] } });',
    '  }',
    '  if (msg.method === "session/prompt") {',
    '    const sid = msg.params.sessionId;',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done prompt" } } } });',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });',
    '  }',
    '  if (msg.method === "session/set_title") return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found: session/set_title" } });',
    '  if (msg.method === "session/fork") return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "raw-1472-forked" } });',
    '  if (msg.id !== undefined) return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  const mockBin = join(dir, "mock-agy-1472.mjs");
  const acpHome = join(dir, "acp-home");
  mkdirSync(join(acpHome, ".gemini", "antigravity-cli", "brain", "raw-1472-1"), { recursive: true });
  mkdirSync(join(acpHome, ".gemini", "antigravity-cli", "annotations"), { recursive: true });
  writeFileSync(join(acpHome, ".gemini", "antigravity-cli", "annotations", "raw-1472-1.pbtxt"), "note", "utf8");
  writeFileSync(mockBin, mockCli, "utf8");
  chmodSync(mockBin, 0o755);
  writeFileSync(join(dir, "acp-settings.json"), JSON.stringify({
    enabled: true,
    binaryPath: mockBin,
    homeDir: acpHome,
    permissionPolicy: "bypass",
    sandbox: false,
    defaultModel: "",
  }), "utf8");

  const {
    resetAcpDiscoveryCaches,
    peekAcpRuntime,
    getAcpRuntime,
    listAcpSessions,
    searchAcpSessions,
    readAcpSession,
    deleteAcpSession,
  } = await jiti.import("./acp-engine.ts");
  const { recordConfirmedExternalSessionDeletions } = await jiti.import("../session-deletion-audit.ts");
  resetAcpDiscoveryCaches();

  const sid = encodeAcpSessionId("raw-1472-1");
  assert.equal(peekAcpRuntime(sid), undefined);

  const runtime = await getAcpRuntime(sid, dir);
  t.after(async () => { await runtime.dispose().catch(() => {}); });
  assert.equal(peekAcpRuntime(sid), runtime);

  // Send image turn so journal contains an image
  let settled;
  const settledPromise = new Promise((r) => { settled = r; });
  runtime.onEvent((ev) => { if (ev.type === "agent_settled") settled(); });
  await runtime.send({ type: "prompt", message: "Turn with img", images: [{ mimeType: "image/png", data: sampleImg }] });
  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 5000))]);

  // set_session_name degrades cleanly on -32601 and persists across reload & list
  const renameRes = await runtime.send({ type: "set_session_name", name: "自定义持久化标题" });
  assert.deepEqual(renameRes, { ok: true, name: "自定义持久化标题" });
  await runtime.forceDiskReload();
  assert.equal(runtime.getState().sessionName, "自定义持久化标题");
  const listedRenamed = await listAcpSessions(true);
  assert.equal(listedRenamed.find((s) => s.id === sid)?.name, "自定义持久化标题");

  // fork clones parent user images to forked session's journal
  const fk = await runtime.send({ type: "fork", entryId: "acp-0" });
  assert.equal(fk.newSessionId, encodeAcpSessionId("raw-1472-forked"));
  const forkedJournal = await readAcpSessionJournal("raw-1472-forked");
  assert.ok(forkedJournal);
  assert.equal(forkedJournal.userTurns.some((u) => (u.images?.length ?? 0) > 0), true);
  assert.equal(forkedJournal.title, "自定义持久化标题 (分支)");

  // deleteAcpSession + tombstone filters listAcpSessions, searchAcpSessions, and readAcpSession returns 404
  await deleteAcpSession(sid);
  recordConfirmedExternalSessionDeletions([sid], "api-single");
  assert.equal(existsSync(join(acpHome, ".gemini", "antigravity-cli", "brain", "raw-1472-1")), false);
  assert.equal(existsSync(join(acpHome, ".gemini", "antigravity-cli", "annotations", "raw-1472-1.pbtxt")), false);

  const listedAfterDel = await listAcpSessions(true);
  assert.equal(listedAfterDel.some((s) => s.id === sid), false);
  const searchedAfterDel = await searchAcpSessions("Image turn one");
  assert.equal(searchedAfterDel.results.some((r) => r.session.id === sid), false);
  await assert.rejects(() => readAcpSession(sid), /Session deleted/);
});
test("v1.47.3 ACP titleLock protects user rename from async session_info_update & session/load replay", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-1473-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PI_CODING_AGENT_DIR = dir;

  const mockCli = [
    "#!/usr/bin/env node",
    'import readline from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("1.5.30\\n"); process.exit(0); }',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });',
    '  if (msg.method === "session/list") return send({ jsonrpc: "2.0", id: msg.id, result: { sessions: [{ sessionId: "raw-1473-1", cwd: process.cwd(), title: "Auto Overwrite", updatedAt: new Date().toISOString() }] } });',
    '  if (msg.method === "session/load") {',
    '    const sid = msg.params.sessionId;',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Hello" } } } });',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "World" } } } });',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "session_info_update", title: "Auto Overwrite" } } });',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [{ id: "model", category: "model", currentValue: "gemini-4-hydrogen", options: [{ value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }] }] } });',
    '  }',
    '  if (msg.method === "session/prompt") {',
    '    const sid = msg.params.sessionId;',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done" } } } });',
    '    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });',
    '    setTimeout(() => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "session_info_update", title: "Auto Overwrite" } } }), 80);',
    '    return;',
    '  }',
    '  if (msg.method === "session/set_title") return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found: session/set_title" } });',
    '  if (msg.id !== undefined) return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  const mockBin = join(dir, "mock-agy-1473.mjs");
  const acpHome = join(dir, "acp-home");
  mkdirSync(acpHome, { recursive: true });
  writeFileSync(mockBin, mockCli, "utf8");
  chmodSync(mockBin, 0o755);
  writeFileSync(join(dir, "acp-settings.json"), JSON.stringify({
    enabled: true,
    binaryPath: mockBin,
    homeDir: acpHome,
    permissionPolicy: "bypass",
    sandbox: false,
    defaultModel: "",
  }), "utf8");

  const { resetAcpDiscoveryCaches, getAcpRuntime } = await jiti.import("./acp-engine.ts");
  const { updateAcpSessionJournalMeta } = await jiti.import("./acp-session-journal.ts");
  resetAcpDiscoveryCaches();

  const sid = encodeAcpSessionId("raw-1473-1");
  const runtime = await getAcpRuntime(sid, dir);
  t.after(async () => { await runtime.dispose().catch(() => {}); });

  let settled;
  const settledPromise = new Promise((r) => { settled = r; });
  runtime.onEvent((ev) => { if (ev.type === "agent_settled") settled(); });
  await runtime.send({ type: "prompt", message: "Trigger delayed title update" });
  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 5000))]);

  const renameRes = await runtime.send({ type: "set_session_name", name: "Pinned User Title" });
  assert.deepEqual(renameRes, { ok: true, name: "Pinned User Title" });

  // Wait past delayed live session_info_update
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(runtime.getState().sessionName, "Pinned User Title");

  // Un-locked journal meta update must not overwrite locked title
  await updateAcpSessionJournalMeta("raw-1473-1", dir, { title: "Auto Overwrite" });
  const journal = await readAcpSessionJournal("raw-1473-1");
  assert.equal(journal?.titleLocked, true);
  assert.equal(journal?.title, "Pinned User Title");

  // Reloading from disk with replayed session_info_update keeps Pinned User Title
  await runtime.forceDiskReload();
  assert.equal(runtime.getState().sessionName, "Pinned User Title");
});

test("v1.47.4 ACP SQLite history usage, pricing enrichment, live usage_update fallback & client computeSessionStats", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-1474-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PI_CODING_AGENT_DIR = dir;

  mkdirSync(join(dir, "state"), { recursive: true });
  writeFileSync(join(dir, "state", "model-pricing-catalog.json"), JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    nextUpdateAt: new Date(Date.now() + 86400000).toISOString(),
    source: "test",
    models: {
      "gemini-4-hydrogen": {
        input: 1.5,
        output: 7.5,
        cacheRead: 0.075,
        cacheWrite: 0,
        provider: "antigravity-acp",
        modelId: "gemini-4-hydrogen",
        source: "curated",
      },
    },
  }), "utf8");

  const { DatabaseSync } = await import("node:sqlite");
  const { readAcpConversationDbUsage, enrichAcpUsageWithCost } = await jiti.import("./acp-history-usage.ts");
  const { AcpTranscriptAssembler } = await jiti.import("./acp-projection.ts");
  const { buildNativeTurnUsages } = await jiti.import("../native-turn-usage.ts");
  const { computeSessionStats } = await jiti.import("../../hooks/use-agent-session/session-stats-and-cache.ts");
  const { resetAcpDiscoveryCaches, getAcpRuntime } = await jiti.import("./acp-engine.ts");
  resetAcpDiscoveryCaches();

  // Helper to encode protobuf varints & fields
  const encVarint = (n) => {
    const out = [];
    let v = n >>> 0;
    while (v >= 0x80) {
      out.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(v);
    return Buffer.from(out);
  };
  const encTag = (fn, wt) => encVarint(fn * 8 + wt);
  const encBytes = (fn, buf) => Buffer.concat([encTag(fn, 2), encVarint(buf.length), buf]);
  const encInt = (fn, val) => Buffer.concat([encTag(fn, 0), encVarint(val)]);

  const acpHome = join(dir, "acp-home");
  const convDir = join(acpHome, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(convDir, { recursive: true });
  const dbPath = join(convDir, "raw-1474-db.db");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE gen_metadata (idx integer primary key, data blob); CREATE TABLE steps (idx integer primary key, step_type integer, metadata blob);");
  const genInner = Buffer.concat([
    encBytes(17, encBytes(2, encInt(1, 1525))),
    encBytes(19, Buffer.from("gemini-4-hydrogen", "utf8")),
  ]);
  db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, encBytes(1, genInner));
  db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 14, Buffer.alloc(0));
  const stepUsage = Buffer.concat([
    encInt(1, 1525),
    encInt(2, 208454),
    encInt(3, 50000),
    encInt(4, 0),
    encInt(5, 7851579),
  ]);
  db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encBytes(9, stepUsage));
  db.close();

  const decoded = readAcpConversationDbUsage(acpHome, "raw-1474-db");
  assert.ok(decoded);
  assert.equal(decoded.turns.length, 1);
  assert.equal(decoded.turns[0].modelId, "gemini-4-hydrogen");
  assert.equal(decoded.turns[0].usage.input, 208454);
  assert.equal(decoded.turns[0].usage.output, 50000);
  assert.equal(decoded.turns[0].usage.cacheRead, 7851579);
  assert.ok(Math.abs(decoded.turns[0].usage.cost.total - 1.276549425) < 1e-6);

  // Mock agy CLI replaying multi-step turn without usage frames in session/load, but DB has usage
  const mockCli = [
    "#!/usr/bin/env node",
    'import readline from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("1.5.30\\n"); process.exit(0); }',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });',
    '  if (msg.method === "session/list") return send({ jsonrpc: "2.0", id: msg.id, result: { sessions: [{ sessionId: "raw-1474-db", cwd: process.cwd(), title: "DB Hist Test", updatedAt: new Date().toISOString() }] } });',
    '  if (msg.method === "session/load") {',
    '    const sid = msg.params.sessionId;',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Multi-step Q" } } } });',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc1", name: "read_file", status: "completed" } } });',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Final Answer" } } } });',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [{ id: "model", category: "model", currentValue: "gemini-4-hydrogen", options: [{ value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }] }] } });',
    '  }',
    '  if (msg.method === "session/prompt") {',
    '    const sid = msg.params.sessionId;',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Cancelled stream" } } } });',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "usage_update", used: 21000, size: 1048576, _meta: { antigravity: { turnUsage: { inputTokens: 10000, outputTokens: 200, cachedReadTokens: 100000 } } } } } });',
    '    return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32800, message: "Cancelled" } });',
    '  }',
    '  if (msg.id !== undefined) return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  const mockBin = join(dir, "mock-agy-1474.mjs");
  writeFileSync(mockBin, mockCli, "utf8");
  chmodSync(mockBin, 0o755);
  writeFileSync(join(dir, "acp-settings.json"), JSON.stringify({
    enabled: true,
    binaryPath: mockBin,
    homeDir: acpHome,
    permissionPolicy: "bypass",
    sandbox: false,
    defaultModel: "",
  }), "utf8");

  const sid = encodeAcpSessionId("raw-1474-db");
  const runtime = await getAcpRuntime(sid, dir);
  t.after(async () => { await runtime.dispose().catch(() => {}); });

  const msgs = runtime.getMessages();
  const entryIds = msgs.map((_, idx) => `acp-${idx}`);
  const turnUsages = buildNativeTurnUsages(msgs, entryIds, { hasEarlier: false, isRunning: false });
  assert.equal(turnUsages.size, 1);

  const usageSnap = runtime.buildSessionUsageSnapshot();
  assert.ok(usageSnap.tokens && usageSnap.tokens.total === 8110033);

  // Client computeSessionStats must NOT wipe tokens/cost when data.usage.tokens === null
  const clientStats = computeSessionStats({
    sessionId: sid,
    executionEngine: "acp",
    data: {
      sessionId: sid,
      filePath: sid,
      context: { messages: msgs, entryIds, thinkingLevel: "low", model: { provider: "antigravity-acp", modelId: "gemini-4-hydrogen" } },
      stats: { userMessages: 1, assistantMessages: 2, toolCalls: 1, toolResults: 1, totalMessages: 4, tokens: { input: 208454, output: 50000, cacheRead: 7851579, cacheWrite: 0, total: 8110033 }, cost: 0 },
      usage: { contextUsage: usageSnap.contextUsage, tokens: null },
    },
    messages: msgs,
    sessionStatsOverride: null,
    contextUsage: usageSnap.contextUsage,
    contextUsageUnavailable: null,
    resolveRate: () => ({ input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 }),
  });
  assert.ok(clientStats);
  assert.equal(clientStats.tokenUsageAvailable, true);
  assert.equal(clientStats.tokens.total, 8110033);
  assert.ok(Math.abs(clientStats.cost - 1.276549425) < 1e-6);

  // Trigger a cancelled prompt that emits live usage_update._meta.antigravity.turnUsage
  let settled;
  const settledPromise = new Promise((r) => { settled = r; });
  runtime.onEvent((ev) => { if (ev.type === "agent_settled") settled(); });
  await runtime.send({ type: "prompt", message: "Aborted turn with live usage_update" });
  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 5000))]);
  const updatedSnap = runtime.buildSessionUsageSnapshot();
  assert.ok(updatedSnap.tokens && updatedSnap.tokens.total > 8110033);
  void AcpTranscriptAssembler;
  void enrichAcpUsageWithCost;
});
