import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});

const { getEngineCapabilities } = await jiti.import("../lib/execution-engine-capabilities.ts");
const { authorizeRpcCommand } = await jiti.import("../lib/rpc/rpc-command-policy.ts");
const { parseCodexReviewTarget, projectCodexTurnsToMessages, DEFAULT_CODEX_MODES } = await jiti.import("../lib/execution-engines/codex-native-engine.ts");
const { encodeNativeCodexSessionId } = await jiti.import("../lib/codex-connection-session-id.ts");

test("v1.50.0 capabilities & RPC policy unlock compact, mode, serviceTier, revert, and review", () => {
  const codexCaps = getEngineCapabilities("codex");
  const acpCaps = getEngineCapabilities("acp");
  assert.equal(codexCaps.supportsCompact, true);
  assert.equal(acpCaps.supportsCompact, true);

  for (const type of ["set_mode", "set_service_tier", "revert", "review", "compact", "fork"]) {
    const decision = authorizeRpcCommand({ type }, { role: "admin", effectivePermissions: null });
    assert.equal(decision.allowed, true, `expected ${type} to be allowed`);
  }

  assert.deepEqual(parseCodexReviewTarget({}), { type: "uncommittedChanges" });
  assert.deepEqual(parseCodexReviewTarget({ instructions: "--base main" }), { type: "baseBranch", branch: "main" });
  assert.deepEqual(parseCodexReviewTarget({ instructions: "--commit deadbeef fix auth" }), { type: "commit", sha: "deadbeef", title: "fix auth" });
  assert.deepEqual(parseCodexReviewTarget({ instructions: "check SQL injection" }), { type: "custom", instructions: "check SQL injection" });
  assert.deepEqual(DEFAULT_CODEX_MODES.map((m) => m.id), ["default", "plan"]);
});

test("v1.50.0 projectCodexTurnsToMessages projects collabAgentToolCall, subAgentActivity, and review mode items", () => {
  const msgs = projectCodexTurnsToMessages([
    {
      id: "turn-1",
      startedAt: 1700000000,
      completedAt: 1700000010,
      items: [
        { id: "u1", type: "userMessage", content: [{ type: "text", text: "Review & delegate" }] },
        {
          id: "c1",
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          status: "completed",
          senderThreadId: "t-main",
          receiverThreadIds: ["t-sub-1"],
          prompt: "Audit auth",
          model: "gpt-5.4",
          reasoningEffort: "high",
          agentsStates: { "t-sub-1": { status: "completed", message: "No critical bugs" } },
        },
        {
          id: "sa1",
          type: "subAgentActivity",
          agentPath: "reviewer-1",
          agentThreadId: "t-sub-1",
          kind: "completed",
          model: "gpt-5.4",
        },
        { id: "r1", type: "enteredReviewMode", review: "uncommittedChanges" },
        { id: "r2", type: "exitedReviewMode", review: "uncommittedChanges" },
        { id: "a1", type: "agentMessage", text: "All checks done." },
      ],
    },
  ], "gpt-5.4");

  const toolCalls = msgs.flatMap((m) => Array.isArray(m.content) ? m.content.filter((b) => b.type === "toolCall") : []);
  assert.deepEqual(toolCalls.map((b) => b.name), ["subagent:spawnAgent", "subagent:reviewer-1", "code_review", "code_review"]);
  const toolResults = msgs.filter((m) => m.role === "toolResult");
  assert.equal(toolResults.length, 4);
  assert.match(toolResults[0].content[0].text, /No critical bugs/);
  assert.match(toolResults[1].content[0].text, /reviewer-1/);
  assert.match(toolResults[2].content[0].text, /开始代码审查/);
  assert.match(toolResults[3].content[0].text, /代码审查完成/);
});

test("v1.50.0 ACP mode switching, /compact compaction, and capabilities.compact=true work end-to-end", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-v150-acp-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PI_CODING_AGENT_DIR = dir;

  const mockAgy = [
    "#!/usr/bin/env node",
    'import readline from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("1.5.32\\n"); process.exit(0); }',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'let currentMode = "default";',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, resume: {} } }, agentInfo: { name: "Antigravity", version: "1.5.32" } } });',
    '  }',
    '  if (msg.method === "session/new") {',
    '    return send({',
    '      jsonrpc: "2.0", id: msg.id, result: {',
    '        sessionId: "raw-v150-acp-1",',
    '        modes: { currentModeId: currentMode, availableModes: [{ id: "default", name: "Default" }, { id: "accept-edits", name: "Accept edits" }, { id: "plan", name: "Plan" }] },',
    '        configOptions: [{ id: "model", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] }],',
    '      },',
    '    });',
    '  }',
    '  if (msg.method === "session/set_mode") {',
    '    currentMode = msg.params.modeId;',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: currentMode } } });',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '  }',
    '  if (msg.method === "session/prompt") {',
    '    const text = (msg.params?.prompt || []).map((b) => b.text || "").join(" ");',
    '    if (text.startsWith("/compact")) {',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Compacted history summary" } } } });',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "usage_update", used: 1200, size: 1000000 } } });',
    '      return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });',
    '    }',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Mode=" + currentMode } } } });',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });',
    '  }',
    '  if (msg.id !== undefined) return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  const mockBin = join(dir, "mock-agy-v150.mjs");
  writeFileSync(mockBin, mockAgy, "utf8");
  chmodSync(mockBin, 0o755);
  writeFileSync(join(dir, "acp-settings.json"), JSON.stringify({
    enabled: true,
    binaryPath: mockBin,
    homeDir: join(dir, "acp-home"),
    permissionPolicy: "bypass",
    sandbox: false,
    defaultModel: "",
  }), "utf8");

  const { createAcpSession, getAcpRuntime, readAcpSession, resetAcpDiscoveryCaches } = await jiti.import("../lib/execution-engines/acp-engine.ts");
  resetAcpDiscoveryCaches();

  const created = await createAcpSession(dir, { modeId: "plan" });
  assert.equal(created.modeId, "plan");
  assert.equal(Array.isArray(created.availableModes), true);
  assert.equal(created.availableModes.length, 3);

  const runtime = await getAcpRuntime(created.sessionId);
  t.after(async () => { await runtime.dispose().catch(() => {}); });

  const events = [];
  runtime.onEvent((ev) => events.push(ev));

  const modeRes = await runtime.send({ type: "set_mode", modeId: "accept-edits" });
  assert.equal(modeRes.modeId, "accept-edits");
  assert.equal(events.some((e) => e.type === "session_settings" && e.modeId === "accept-edits"), true);

  const compactRes = await runtime.send({ type: "compact", customInstructions: "focus on tests" });
  assert.equal(compactRes.ok, true);
  assert.match(compactRes.summary || "", /Compacted history summary/);
  assert.equal(events.some((e) => e.type === "compaction_start"), true);
  assert.equal(events.some((e) => e.type === "compaction_end"), true);

  const snap = await readAcpSession(created.sessionId);
  assert.equal(snap.capabilities.compact, true);
  assert.equal(snap.capabilities.branch, true);
});

test("v1.50.0 Native Codex mode/serviceTier/fork/revert/review/skills/queue/subagents work end-to-end", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-v150-codex-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PI_CODING_AGENT_DIR = dir;

  const mockCodex = [
    "#!/usr/bin/env node",
    'import readline from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.178.0\\n"); process.exit(0); }',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'const turns = [];',
    'let turnSeq = 0;',
    'let holdTurn = null;',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "codex/0.178.0" } });',
    '  }',
    '  if (msg.method === "thread/start") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr-v150-1" }, model: msg.params?.model || "gpt-5.4", reasoningEffort: "high", serviceTier: msg.params?.serviceTier ?? null, cwd: msg.params?.cwd || process.cwd() } });',
    '  }',
    '  if (msg.method === "skills/list") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { data: [{ cwd: process.cwd(), skills: [{ name: "deploy-helper", shortDescription: "Deploy helper skill", enabled: true }] }] } });',
    '  }',
    '  if (msg.method === "turn/start") {',
    '    turnSeq += 1;',
    '    const tid = "turn-" + turnSeq;',
    '    const userText = (msg.params?.input || []).map((i) => i.text || "").join(" ");',
    '    send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } });',
    '    send({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "thr-v150-1", turn: { id: tid } } });',
    '    if (userText.includes("HOLD_STREAM")) {',
    '      holdTurn = { tid, userText };',
    '      return;',
    '    }',
    '    const summary = JSON.stringify({ collab: msg.params?.collaborationMode?.mode || null, tier: msg.params?.serviceTier === undefined ? "unset" : msg.params.serviceTier });',
    '    send({ jsonrpc: "2.0", method: "item/started", params: { threadId: "thr-v150-1", item: { id: "sub-" + turnSeq, type: "collabAgentToolCall", tool: "spawnAgent", status: "inProgress", senderThreadId: "thr-v150-1", receiverThreadIds: ["thr-child-1"], agentsStates: {} } } });',
    '    send({ jsonrpc: "2.0", method: "item/completed", params: { threadId: "thr-v150-1", item: { id: "sub-" + turnSeq, type: "collabAgentToolCall", tool: "spawnAgent", status: "completed", senderThreadId: "thr-v150-1", receiverThreadIds: ["thr-child-1"], agentsStates: { "thr-child-1": { status: "completed", message: "child ok" } } } } });',
    '    send({ jsonrpc: "2.0", method: "item/started", params: { threadId: "thr-v150-1", item: { id: "am-" + turnSeq, type: "agentMessage" } } });',
    '    send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "thr-v150-1", itemId: "am-" + turnSeq, delta: summary } });',
    '    send({ jsonrpc: "2.0", method: "item/completed", params: { threadId: "thr-v150-1", item: { id: "am-" + turnSeq, type: "agentMessage", text: summary } } });',
    '    turns.push({ id: tid, items: [{ id: "u-" + turnSeq, type: "userMessage", content: [{ type: "text", text: userText }] }, { id: "a-" + turnSeq, type: "agentMessage", text: summary }] });',
    '    send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr-v150-1", turn: { id: tid, status: "completed" } } });',
    '    return;',
    '  }',
    '  if (msg.method === "turn/steer") {',
    '    const txt = (msg.params?.input || []).map((i) => i.text || "").join(" ");',
    '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '    if (holdTurn) {',
    '      const { tid } = holdTurn;',
    '      holdTurn = null;',
    '      send({ jsonrpc: "2.0", method: "item/started", params: { threadId: "thr-v150-1", item: { id: "am-steer", type: "agentMessage" } } });',
    '      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "thr-v150-1", itemId: "am-steer", delta: "STEERED:" + txt } });',
    '      send({ jsonrpc: "2.0", method: "item/completed", params: { threadId: "thr-v150-1", item: { id: "am-steer", type: "agentMessage", text: "STEERED:" + txt } } });',
    '      send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr-v150-1", turn: { id: tid, status: "completed" } } });',
    '    }',
    '    return;',
    '  }',
    '  if (msg.method === "thread/fork") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr-v150-forked" }, model: "gpt-5.4", serviceTier: msg.params?.serviceTier ?? null } });',
    '  }',
    '  if (msg.method === "thread/revert") {',
    '    const idx = turns.findIndex((t) => t.id === msg.params?.beforeTurnId);',
    '    if (idx >= 0) turns.splice(idx);',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr-v150-1", turns: [] } } });',
    '  }',
    '  if (msg.method === "thread/read") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr-v150-1", cwd: process.cwd(), model: "gpt-5.4", turns } } });',
    '  }',
    '  if (msg.method === "review/start") {',
    '    turnSeq += 1;',
    '    const tid = "review-turn-" + turnSeq;',
    '    send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } });',
    '    send({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "thr-v150-1", turn: { id: tid } } });',
    '    send({ jsonrpc: "2.0", method: "item/started", params: { threadId: "thr-v150-1", item: { id: "rv-1", type: "enteredReviewMode", review: msg.params?.target?.type || "uncommittedChanges" } } });',
    '    send({ jsonrpc: "2.0", method: "item/completed", params: { threadId: "thr-v150-1", item: { id: "rv-1", type: "enteredReviewMode", review: msg.params?.target?.type || "uncommittedChanges" } } });',
    '    send({ jsonrpc: "2.0", method: "item/started", params: { threadId: "thr-v150-1", item: { id: "am-rv", type: "agentMessage" } } });',
    '    send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "thr-v150-1", itemId: "am-rv", delta: "Review target=" + JSON.stringify(msg.params?.target) } });',
    '    send({ jsonrpc: "2.0", method: "item/completed", params: { threadId: "thr-v150-1", item: { id: "am-rv", type: "agentMessage", text: "Review target=" + JSON.stringify(msg.params?.target) } } });',
    '    send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr-v150-1", turn: { id: tid, status: "completed" } } });',
    '    return;',
    '  }',
    '  if (msg.id !== undefined) return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  const mockBin = join(dir, "mock-codex-v150.mjs");
  writeFileSync(mockBin, mockCodex, "utf8");
  chmodSync(mockBin, 0o755);
  writeFileSync(join(dir, "codex-native-settings.json"), JSON.stringify({
    enabled: true,
    binaryPath: mockBin,
    homeDir: join(dir, "codex-home"),
    permissionPolicy: "bypass",
    defaultModel: "gpt-5.4",
    defaultReasoningEffort: "high",
  }), "utf8");

  const {
    createNativeCodexSession,
    getNativeCodexRuntime,
    readNativeCodexSession,
    resetNativeCodexDiscoveryCaches,
    disposeAllNativeCodexRuntimes,
  } = await jiti.import("../lib/execution-engines/codex-native-engine.ts");
  resetNativeCodexDiscoveryCaches();
  t.after(async () => { await disposeAllNativeCodexRuntimes(); });

  const created = await createNativeCodexSession(dir, { modeId: "plan", serviceTier: "fast" });
  assert.equal(created.modeId, "plan");
  assert.equal(created.serviceTier, "fast");
  const runtime = await getNativeCodexRuntime(created.sessionId);

  const waitEnd = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { unsub(); reject(new Error("codex turn timeout")); }, 6000);
    const unsub = runtime.onEvent((ev) => {
      if (ev.type === "agent_end") { clearTimeout(timer); unsub(); resolve(); }
    });
  });

  // Turn 1: plan + fast + collabAgentToolCall
  const p1 = waitEnd();
  await runtime.send({ type: "prompt", message: "Turn 1 plan fast" });
  await p1;
  const msgs1 = runtime.getMessages();
  assert.equal(msgs1.some((m) => m.role === "toolResult" && m.toolName === "subagent:spawnAgent"), true);
  assert.match(msgs1.at(-1).content[0].text, /"collab":"plan"/);
  assert.match(msgs1.at(-1).content[0].text, /"tier":"fast"/);

  // Turn 2: switch back to default + standard (serviceTier: null)
  await runtime.send({ type: "set_mode", modeId: "default" });
  await runtime.send({ type: "set_service_tier", serviceTier: "default" });
  const p2 = waitEnd();
  await runtime.send({ type: "prompt", message: "Turn 2 default std" });
  await p2;
  assert.match(runtime.getMessages().at(-1).content[0].text, /"collab":"default"/);
  assert.match(runtime.getMessages().at(-1).content[0].text, /"tier":null/);

  // get_commands merges native commands + skills/list
  const cmds = await runtime.send({ type: "get_commands", forceReload: true });
  const cmdNames = cmds.commands.map((c) => c.name);
  assert.equal(cmdNames.includes("review"), true);
  assert.equal(cmdNames.includes("plan"), true);
  assert.equal(cmdNames.includes("fast"), true);
  assert.equal(cmdNames.includes("revert"), true);
  assert.equal(cmdNames.includes("deploy-helper"), true);

  // review/start
  const pRev = waitEnd();
  await runtime.send({ type: "review", instructions: "--base main" });
  await pRev;
  assert.match(runtime.getMessages().at(-1).content[0].text, /"type":"baseBranch","branch":"main"/);

  // fork & capabilities.branch
  const forkRes = await runtime.send({ type: "fork" });
  assert.equal(forkRes.cancelled, false);
  assert.equal(forkRes.newSessionId, encodeNativeCodexSessionId("thr-v150-forked"));
  const snap = await readNativeCodexSession(created.sessionId);
  assert.equal(snap.capabilities.branch, true);
  assert.equal(snap.capabilities.compact, true);

  // revert
  const revEvents = [];
  const unsubRev = runtime.onEvent((ev) => revEvents.push(ev));
  const revRes = await runtime.send({ type: "revert", beforeTurnId: "turn-2" });
  unsubRev();
  assert.equal(revRes.ok, true);
  assert.equal(revRes.beforeTurnId, "turn-2");
  assert.equal(revEvents.some((e) => e.type === "session_history_changed"), true);
  assert.equal(runtime.getMessages().filter((m) => m.role === "user").length, 1);

  // Queue actions parity: hold turn, queue 3 followUps, reorder, recall, delete, promote -> turn/steer
  const pHold = waitEnd();
  await runtime.send({ type: "prompt", message: "HOLD_STREAM" });
  const q1 = await runtime.send({ type: "prompt", message: "Queued A" });
  const q2 = await runtime.send({ type: "prompt", message: "Queued B" });
  const q3 = await runtime.send({ type: "prompt", message: "Queued C" });
  const actions1 = await runtime.send({ type: "get_queue_actions" });
  assert.equal(actions1.version, 2);
  assert.equal(actions1.followUp.length, 3);
  assert.deepEqual(actions1.followUp.map((i) => i.text), ["Queued A", "Queued B", "Queued C"]);

  await runtime.send({
    type: "reorder_queued_message",
    tokens: [q1.queueToken, q2.queueToken, q3.queueToken],
    token: q3.queueToken,
    targetToken: q1.queueToken,
  });
  const actions2 = await runtime.send({ type: "get_queue_actions" });
  assert.deepEqual(actions2.followUp.map((i) => i.text), ["Queued C", "Queued A", "Queued B"]);

  const recalled = await runtime.send({ type: "recall_queued_message", token: q1.queueToken });
  assert.equal(recalled.text, "Queued A");

  const deleted = await runtime.send({ type: "delete_queued_message", token: q2.queueToken });
  assert.equal(deleted.success, true);

  await runtime.send({ type: "promote_queued_message", token: q3.queueToken });
  await pHold;
  assert.match(runtime.getMessages().at(-1).content[0].text, /STEERED:Queued C/);
});

test("v1.50.0 SwarmBoardStore persists acp worker executionEngine cleanly", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-v150-swarm-"));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); });

  const { createSwarmBoardStore } = await jiti.import("../lib/swarm-board-store.ts");
  const store = createSwarmBoardStore({ boardsDir: dir });
  const board = store.createBoard({
    title: "Three Engine Swarm",
    goal: "Coordinate Pi + Codex + ACP",
    cwd: dir,
    workers: [
      { name: "Pi Dev", role: "Coder", task: "Build", executionEngine: "pi" },
      { name: "Codex Dev", role: "Reviewer", task: "Review", executionEngine: "codex" },
      { name: "AGY Architect", role: "Planner", task: "Plan", executionEngine: "acp" },
    ],
  });
  const loaded = store.getBoard(board.id);
  assert.ok(loaded);
  assert.deepEqual(loaded.workers.map((w) => w.executionEngine), ["pi", "codex", "acp"]);
});
