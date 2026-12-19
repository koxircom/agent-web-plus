import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });

function encVarint(n) {
  const out = [];
  let v = BigInt(n);
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}
const encTag = (fn, wt) => encVarint(fn * 8 + wt);
const encBytes = (fn, buf) => Buffer.concat([encTag(fn, 2), encVarint(buf.length), buf]);
const encInt = (fn, val) => Buffer.concat([encTag(fn, 0), encVarint(val)]);
const encTs = (ms) => {
  const sec = Math.floor(ms / 1000);
  const nanos = (ms % 1000) * 1_000_000;
  return Buffer.concat([encInt(1, sec), ...(nanos > 0 ? [encInt(2, nanos)] : [])]);
};

test("readAcpConversationDbUsage extracts real protobuf startedAt/completedAt and prevents fake 14h replay durations", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-timing-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const { DatabaseSync } = await import("node:sqlite");
  const { readAcpConversationDbUsage } = await jiti.import("./acp-history-usage.ts");
  const { AcpTranscriptAssembler } = await jiti.import("./acp-projection.ts");
  const { buildNativeTurnDurations } = await jiti.import("../native-turn-duration.ts");

  const acpHome = join(dir, "acp-home");
  const convDir = join(acpHome, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(convDir, { recursive: true });
  const db = new DatabaseSync(join(convDir, "timing-session.db"));
  db.exec("CREATE TABLE gen_metadata (idx integer primary key, data blob); CREATE TABLE steps (idx integer primary key, step_type integer, metadata blob);");

  const t0Start = Date.UTC(2026, 11, 14, 10, 0, 0);
  const t0End = t0Start + 2400; // 2.4s
  const t1Start = Date.UTC(2026, 11, 14, 11, 0, 0);
  const t1End = t1Start + 91_000; // 1m31s

  // Turn 0: user step (14) + planner response with usage and completed_at (fn=8)
  db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 14, encBytes(1, encTs(t0Start)));
  const usage0 = Buffer.concat([encInt(2, 1000), encInt(3, 80), encInt(5, 5000)]);
  db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(
    1,
    15,
    Buffer.concat([encBytes(1, encTs(t0Start + 200)), encBytes(8, encTs(t0End)), encBytes(9, usage0)]),
  );

  // Turn 1: user step + intermediate tool step + final step (timestamps only, no usage)
  db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(2, 14, encBytes(1, encTs(t1Start)));
  db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(3, 21, encBytes(8, encTs(t1Start + 40_000)));
  db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(4, 15, encBytes(8, encTs(t1End)));
  db.close();

  const decoded = readAcpConversationDbUsage(acpHome, "timing-session");
  assert.ok(decoded);
  assert.equal(decoded.turns.length, 2);
  assert.equal(decoded.turns[0].startedAt, t0Start);
  assert.equal(decoded.turns[0].completedAt, t0End);
  assert.equal(decoded.turns[0].usage?.output, 80);
  assert.equal(decoded.turns[1].startedAt, t1Start);
  assert.equal(decoded.turns[1].completedAt, t1End);
  assert.equal(decoded.turns[1].usage, undefined);

  // Replay via session/load (emitLive = false) must NOT stamp Date.now()
  const asm = new AcpTranscriptAssembler("gemini-4-neon");
  asm.applyUpdate({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } }, false);
  asm.applyUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } }, false);
  asm.applyUpdate({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "second" } }, false);
  asm.applyUpdate({ sessionUpdate: "tool_call", toolCallId: "tc-old", name: "run_command", status: "in_progress" }, false);
  asm.applyUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } }, false);
  asm.finishReplay();

  // Before journal rehydration: replay timestamps are 0 / undefined, never Date.now()
  assert.equal(asm.messages[0].timestamp, 0);
  assert.equal(asm.messages[1].timestamp, 0);
  assert.equal(asm.messages[1].completedAt, undefined);
  // Prior tool_call must be marked done when next assistant text splits the step
  const tr = asm.messages.find((m) => m.role === "toolResult");
  assert.equal(tr.inProgress, false);

  // Rehydrate from DB-derived turnMetrics
  asm.rehydrateFromJournal({
    version: 1,
    rawSessionId: "timing-session",
    cwd: "/workspace",
    updatedAt: new Date().toISOString(),
    userTurns: [],
    turnMetrics: decoded.turns.map((turn) => ({
      turnIndex: turn.turnIndex,
      ...(turn.usage ? { usage: turn.usage } : {}),
      startedAt: turn.startedAt,
      completedAt: turn.completedAt,
    })),
  });

  const entryIds = asm.messages.map((_, i) => `acp-${i}`);
  const durations = buildNativeTurnDurations(asm.messages, entryIds, { engine: "acp", isRunning: false });
  assert.equal(durations.size, 2);
  const vals = [...durations.values()].map((d) => d.totalSec);
  assert.deepEqual(vals, [2, 91]);
});

test("AcpTranscriptAssembler closes pending tools on step split and freezes live generation speed during tool execution", async () => {
  const { AcpTranscriptAssembler } = await jiti.import("./acp-projection.ts");
  const { buildActiveTurnLiveSpeed } = await jiti.import("../native-model-speed.ts");

  const asm = new AcpTranscriptAssembler("gemini-4-neon");
  asm.beginUserTurn("run check", undefined, true, { timestamp: 1_700_000_000_000 });
  asm.applyUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "a".repeat(400) } }, true);
  // Backdate assistant start by 2s so generation rate is 50 t/s (100 est tokens / 2s)
  asm.activeAssistant.timestamp = Date.now() - 2000;

  asm.applyUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "tc-hang",
    name: "run_command",
    status: "in_progress",
    rawInput: { command: "sleep 30" },
  }, true);

  assert.equal(typeof asm.activeAssistant.completedAt, "number");
  assert.ok(asm.activeAssistant.completedAt >= asm.activeAssistant.timestamp);

  // Simulate 30 seconds passing while the tool executes: speed must stay frozen near 50 t/s, NOT drop to ~3 t/s
  const liveDuringTool = buildActiveTurnLiveSpeed(
    [asm.messages[0]],
    asm.activeAssistant,
    { now: asm.activeAssistant.completedAt + 30_000, isRunning: true },
  );
  assert.ok(liveDuringTool);
  assert.ok(liveDuringTool.tps > 20, `expected frozen speed > 20 t/s during 30s tool wait, got ${liveDuringTool.tps}`);

  // When model starts next thinking step without tool_call_update(completed), tc-hang must close cleanly
  const splitEvents = asm.applyUpdate({
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "next step" },
  }, true);
  const tr = asm.messages.find((m) => m.role === "toolResult" && m.toolCallId === "tc-hang");
  assert.equal(tr.inProgress, false);
  assert.equal(
    splitEvents.some((e) => e.type === "tool_execution_end" && e.toolCallId === "tc-hang"),
    true,
  );
});

test("AcpRuntime live snapshot excludes activeAssistant, exposes taskTiming, live cost/stats, real idle timestamps, and singleflight session list", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-live-snap-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });

  const spawnCounterPath = join(dir, "spawns.log");
  const mockCli = [
    "#!/usr/bin/env node",
    'import fs from "node:fs";',
    'import readline from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("1.5.30\\n"); process.exit(0); }',
    `fs.appendFileSync(${JSON.stringify(spawnCounterPath)}, "spawn\\n");`,
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "Mock ACP", version: "1.5.30" }, authMethods: [] } });',
    '  if (msg.method === "session/list") return setTimeout(() => send({ jsonrpc: "2.0", id: msg.id, result: { sessions: [{ sessionId: "live-snap-1", cwd: process.cwd(), title: "Live Snap" }] } }), 60);',
    '  if (msg.method === "session/new") return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "live-snap-1", configOptions: [{ id: "model", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] }] } });',
    '  if (msg.method === "session/prompt") {',
    '    const sid = msg.params.sessionId;',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking live..." } } } });',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc-live-1", name: "bash", status: "in_progress" } } });',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "usage_update", used: 12000, size: 1000000, _meta: { antigravity: { turnUsage: { inputTokens: 8000, outputTokens: 400, cachedReadTokens: 3600 } } } } } });',
    '    setTimeout(() => {',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "tc-live-1", status: "completed", rawOutput: { output: "ok" } } } });',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All done" } } } });',
    '      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 8000, outputTokens: 500, cachedReadTokens: 3600 } } });',
    '    }, 350);',
    '    return;',
    '  }',
    '  if (msg.id !== undefined) return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  const mockBin = join(dir, "mock-agy-live.mjs");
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
  process.env.PI_CODING_AGENT_DIR = dir;

  const { createAcpSession, getAcpRuntime, readAcpSession, listAcpSessions, resetAcpDiscoveryCaches } = await jiti.import("./acp-engine.ts");
  resetAcpDiscoveryCaches();

  const created = await createAcpSession(dir, {});
  const runtime = await getAcpRuntime(created.sessionId);
  t.after(async () => { await runtime.dispose(); });

  const startEvents = [];
  let settledResolve;
  const settledPromise = new Promise((resolve) => { settledResolve = resolve; });
  runtime.onEvent((ev) => {
    if (ev.type === "agent_start") startEvents.push(ev);
    if (ev.type === "agent_settled") settledResolve();
  });

  // 1. Concurrent listAcpSessions while idle should reuse alive runtime connection (no new spawn!)
  const spawnsBeforeList = readFileSync(spawnCounterPath, "utf8").trim().split("\n").length;
  const [listA, listB] = await Promise.all([listAcpSessions(true), listAcpSessions(true)]);
  assert.equal(listA.length, 1);
  assert.equal(listB.length, 1);
  const spawnsAfterList = readFileSync(spawnCounterPath, "utf8").trim().split("\n").length;
  assert.equal(spawnsAfterList, spawnsBeforeList, "listAcpSessions should reuse idle alive runtime without spawning");

  // 2. Start live turn and inspect mid-flight snapshot
  await runtime.send({ type: "prompt", message: "inspect live", requestId: "req-live-1" });
  await new Promise((r) => setTimeout(r, 120));

  assert.equal(startEvents.length, 1);
  assert.ok(startEvents[0].taskTiming?.startedAt > 0, "agent_start must include taskTiming");
  assert.ok(runtime.getCurrentTaskTiming()?.startedAt > 0, "getCurrentTaskTiming must return active timing");
  assert.ok(runtime.getState().taskTiming?.startedAt > 0, "getState must expose taskTiming");

  const midSnap = await readAcpSession(created.sessionId);
  // Active assistant (even followed by toolResult) must NOT be duplicated in context.messages
  assert.equal(
    midSnap.context.messages.some((m) => m === runtime.streamingMessage),
    false,
    "readAcpSession must exclude activeAssistant while streaming",
  );
  // Live stats must include activeTurnUsage tokens
  assert.equal(midSnap.stats.tokens.total, 12000);

  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 5000))]);
  assert.equal(runtime.getCurrentTaskTiming(), null, "idle runtime must clear taskTiming");

  // 3. Idle readAcpSession modified timestamp must remain stable across consecutive reads
  const idle1 = await readAcpSession(created.sessionId);
  await new Promise((r) => setTimeout(r, 30));
  const idle2 = await readAcpSession(created.sessionId);
  assert.equal(idle1.info.modified, idle2.info.modified, "idle ACP session modified timestamp must not advance on read");
  assert.equal(idle1.info.created, idle2.info.created);
});

test("frontend source contracts for v1.47.8 Markdown preload, ACP context preservation, layout non-overlap, and annotations", () => {
  const mdBody = readFileSync(new URL("../../components/MarkdownBody.tsx", import.meta.url), "utf8");
  const chatWin = readFileSync(new URL("../../components/ChatWindow.tsx", import.meta.url), "utf8");
  const useAgent = readFileSync(new URL("../../hooks/useAgentSession.ts", import.meta.url), "utf8");
  const portalCss = readFileSync(new URL("../../components/PortalPreviewBar.module.css", import.meta.url), "utf8");
  const sidebar = readFileSync(new URL("../../components/SessionSidebar.tsx", import.meta.url), "utf8");
  const annotations = readFileSync(new URL("../../components/NativeQuoteAnnotations.tsx", import.meta.url), "utf8");

  assert.match(mdBody, /export function preloadMarkdownRenderer/);
  assert.match(chatWin, /preloadMarkdownRenderer\(\)/);
  assert.match(chatWin, /CHAT_MINIMAP_RESTING_GUTTER/);
  assert.match(useAgent, /persistedAcpCtx/);
  assert.doesNotMatch(portalCss, /\.barContainer\s*\{[^}]*position:\s*absolute/s);
  assert.match(sidebar, /currentProjectStatus\.label \|\| "无运行或待回复任务"/);
  assert.match(annotations, /addEventListener\("storage"/);
});

test("sanitizeMarkdownHref preserves in-app bare file:line and Windows paths while blocking dangerous schemes", async () => {
  const { sanitizeMarkdownHref } = await jiti.import("../markdown-link-safety.ts");
  assert.equal(sanitizeMarkdownHref("app.ts:42", { allowFileScheme: true }), "app.ts:42");
  assert.equal(sanitizeMarkdownHref("src/app.ts:42:10", { allowFileScheme: true }), "src/app.ts:42:10");
  assert.equal(sanitizeMarkdownHref("C:/repo/app.ts", { allowFileScheme: true }), "C:/repo/app.ts");
  assert.equal(sanitizeMarkdownHref("app.ts:42", { allowFileScheme: false }), undefined);
  assert.equal(sanitizeMarkdownHref("javascript:alert(1)", { allowFileScheme: true }), undefined);
  assert.equal(sanitizeMarkdownHref("javascript:123", { allowFileScheme: true }), undefined);
  assert.equal(sanitizeMarkdownHref("data:123", { allowFileScheme: true }), undefined);
});

test("AcpRuntime pushes live turn_speed_metrics from the SQLite step DB while a turn is running", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-live-speed-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(dir, { recursive: true, force: true });
  });

  const acpHome = join(dir, "acp-home");
  const convDir = join(acpHome, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(convDir, { recursive: true });
  const rawSessionId = "live-speed-1";
  const dbPath = join(convDir, `${rawSessionId}.db`);

  const mockCli = [
    "#!/usr/bin/env node",
    'import fs from "node:fs";',
    'import readline from "node:readline";',
    'import { DatabaseSync } from "node:sqlite";',
    'if (process.argv.includes("--version")) { process.stdout.write("1.5.30\\n"); process.exit(0); }',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'const encVarint = (n) => { const out = []; let v = BigInt(n); while (v >= 0x80n) { out.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; } out.push(Number(v)); return Buffer.from(out); };',
    'const encTag = (fn, wt) => encVarint(fn * 8 + wt);',
    'const encBytes = (fn, buf) => Buffer.concat([encTag(fn, 2), encVarint(buf.length), buf]);',
    'const encInt = (fn, val) => Buffer.concat([encTag(fn, 0), encVarint(val)]);',
    'const encTs = (ms) => { const sec = Math.floor(ms / 1000); const nanos = (ms % 1000) * 1_000_000; return Buffer.concat([encInt(1, sec), ...(nanos > 0 ? [encInt(2, nanos)] : [])]); };',
    `const DB_PATH = ${JSON.stringify(dbPath)};`,
    'const writeDb = () => {',
    '  const db = new DatabaseSync(DB_PATH);',
    '  db.exec("CREATE TABLE IF NOT EXISTS gen_metadata (idx integer primary key, data blob); CREATE TABLE IF NOT EXISTS steps (idx integer primary key, step_type integer, metadata blob);");',
    '  const t0 = Date.now() - 1400;',
    '  const usage = Buffer.concat([encInt(2, 1000), encInt(3, 300), encInt(5, 5000)]);',
    '  const meta = Buffer.concat([encBytes(1, encTs(t0)), encBytes(6, encTs(t0 + 400)), encBytes(8, encTs(t0 + 1400)), encBytes(9, usage)]);',
    '  db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 14, encBytes(1, encTs(t0)));',
    '  db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, meta);',
    '  db.close();',
    '};',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "Mock ACP", version: "1.5.30" }, authMethods: [] } });',
    `  if (msg.method === "session/new") return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: ${JSON.stringify(rawSessionId)}, configOptions: [{ id: "model", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] }] } });`,
    '  if (msg.method === "session/prompt") {',
    '    const sid = msg.params.sessionId;',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "working" } } } });',
    '    writeDb();',
    '    setTimeout(() => {',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " done" } } } });',
    '      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 1000, outputTokens: 300, cachedReadTokens: 5000 } } });',
    '    }, 1500);',
    '    return;',
    '  }',
    '  if (msg.id !== undefined) return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  const mockBin = join(dir, "mock-agy-speed.mjs");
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
  process.env.PI_CODING_AGENT_DIR = dir;

  const { createAcpSession, getAcpRuntime, resetAcpDiscoveryCaches } = await jiti.import("./acp-engine.ts");
  resetAcpDiscoveryCaches();
  const created = await createAcpSession(dir, {});
  const runtime = await getAcpRuntime(created.sessionId);
  t.after(async () => { await runtime.dispose(); });

  const speedEvents = [];
  let settledResolve;
  const settledPromise = new Promise((resolve) => { settledResolve = resolve; });
  runtime.onEvent((ev) => {
    if (ev.type === "turn_speed_metrics") speedEvents.push(ev);
    if (ev.type === "agent_settled") settledResolve();
  });

  await runtime.send({ type: "prompt", message: "measure live speed", requestId: "req-speed-1" });
  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 8000))]);

  const authoritative = speedEvents.find((ev) => ev.metrics && ev.metrics.decodeOutputTokens === 300);
  assert.ok(authoritative, `expected a live turn_speed_metrics event with real DB tokens, got ${JSON.stringify(speedEvents)}`);
  assert.equal(authoritative.metrics.decodeDurationMs, 1000);
  assert.equal(authoritative.metrics.outputTokens, 300);
  assert.equal(authoritative.metrics.generationStepCount, 1);
  // Turn end resets the live metrics so the next turn never inherits stale numbers.
  assert.ok(speedEvents.some((ev) => ev.metrics === null));
});
