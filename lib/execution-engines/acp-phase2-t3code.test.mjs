import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});

test("ACP Phase-2 helpers: semver steer gate, _meta.antigravity builder, profile MCP dedupe & ConnectRPC readiness poll", async (t) => {
  const engine = await jiti.import("./acp-engine.ts");
  assert.equal(engine.acpSupportsNativePromptSteer("1.5.0"), true);
  assert.equal(engine.acpSupportsNativePromptSteer("v1.5.32"), true);
  assert.equal(engine.acpSupportsNativePromptSteer("agy_acp_server_1.5.30"), true);
  assert.equal(engine.acpSupportsNativePromptSteer("1.4.9"), false);
  assert.equal(engine.acpSupportsNativePromptSteer(null), false);

  const meta = engine.buildAcpSessionMeta({
    agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } },
    agentVersion: "1.5.32",
    cwd: "/workspace/work",
    mcpServers: [{ type: "http", name: "odoo-mcp", url: "http://127.0.0.1:9000", headers: [] }],
  });
  assert.ok(meta?.antigravity?.systemPrompt?.append.includes("/workspace/work"));
  assert.deepEqual(meta?.antigravity?.eagerMcpServers, ["odoo-mcp"]);

  const oldMeta = engine.buildAcpSessionMeta({
    agentCapabilities: {},
    agentVersion: "1.5.20",
    cwd: "/workspace/work",
    mcpServers: [{ type: "http", name: "odoo-mcp", url: "http://127.0.0.1:9000", headers: [] }],
  });
  assert.equal(oldMeta, undefined, "eagerMcpServers requires agy >= 1.5.26 and systemPrompt requires capability");

  // Profile MCP discovery (main + enabled plugin, skipping disabled)
  const root = await mkdtemp(join(tmpdir(), "awp-acp-p2-mcp-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  await mkdir(join(root, ".gemini", "config", "plugins", "chrome-dev", ".antigravity-plugin"), { recursive: true });
  await mkdir(join(root, ".gemini", "config", "plugins", "disabled-plug"), { recursive: true });
  await writeFile(
    join(root, ".gemini", "config", "mcp_config.json"),
    JSON.stringify({ mcpServers: { mainMcp: { command: "npx" }, offMcp: { disabled: true } } }),
    "utf8",
  );
  await writeFile(
    join(root, ".gemini", "config", "config.json"),
    JSON.stringify({ plugins: { "chrome-dev": { enabled: true }, "disabled-plug": { enabled: false } } }),
    "utf8",
  );
  await writeFile(join(root, ".gemini", "config", "plugins", "chrome-dev", ".antigravity-plugin", "plugin.json"), JSON.stringify({ name: "chrome-dev" }), "utf8");
  await writeFile(join(root, ".gemini", "config", "plugins", "chrome-dev", "mcp_config.json"), JSON.stringify({ mcpServers: { devtools: { command: "node" } } }), "utf8");
  await writeFile(join(root, ".gemini", "config", "plugins", "disabled-plug", "mcp_config.json"), JSON.stringify({ mcpServers: { hidden: { command: "node" } } }), "utf8");

  const profileNames = await engine.readAcpProfileMcpNames(root);
  assert.equal(profileNames.has("mainMcp"), true);
  assert.equal(profileNames.has("chrome-dev_devtools"), true);
  assert.equal(profileNames.has("offMcp"), false);
  assert.equal(profileNames.has("disabled-plug_hidden"), false);

  // ConnectRPC GetMcpServerStates readiness poll test
  let pollCalls = 0;
  const server = createServer((req, res) => {
    if (req.url === "/exa.language_server_pb.LanguageServerService/GetMcpServerStates" && req.method === "POST") {
      pollCalls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        states: [
          { spec: { serverName: "mainMcp" }, status: "MCP_SERVER_STATUS_READY" },
          { spec: { serverName: "chrome-dev_devtools" }, status: pollCalls >= 2 ? "MCP_SERVER_STATUS_READY" : "MCP_SERVER_STATUS_STARTING" },
        ],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const port = server.address().port;
  const logFile = join(root, "acp-server.log");
  await writeFile(logFile, `I1216 12:00:00.000000 123 server.go:99] Language server listening on random port at ${port} for HTTP\n`, "utf8");

  const ready = await engine.waitForAcpProfileMcpServersReady({
    logFile,
    profileMcpNames: profileNames,
    timeoutMs: 3000,
    pollIntervalMs: 30,
  });
  assert.equal(ready, true);
  assert.ok(pollCalls >= 2, `expected >= 2 polls until READY, got ${pollCalls}`);
});

test("ACP Phase-2 native concurrent session/prompt steering on agy >= 1.5.0 sends ZERO session/cancel and preserves _meta", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "awp-acp-p2-steer-"));
  const agentDir = join(root, "agent");
  const acpHome = join(root, "acp-home");
  const rpcLog = join(root, "rpc.log");
  const fakeAgy = join(root, "fake-agy-1532.mjs");
  await mkdir(agentDir, { recursive: true });
  await mkdir(acpHome, { recursive: true });

  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    const mod = await jiti.import("./acp-engine.ts");
    await mod.disposeAllAcpRuntimes().catch(() => {});
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    await rm(root, { recursive: true, force: true });
  });

  const mockCli = [
    "#!/usr/bin/env node",
    'import { appendFileSync } from "node:fs";',
    'import { createInterface } from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("1.5.32\\n"); process.exit(0); }',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'const rl = createInterface({ input: process.stdin });',
    'let firstPromptId = null;',
    'let promptNum = 0;',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    `  appendFileSync(${JSON.stringify(rpcLog)}, JSON.stringify({ method: msg.method, meta: msg.params?._meta ?? null }) + "\\n");`,
    '  if (msg.method === "initialize") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "agy", version: "1.5.32" }, agentCapabilities: { loadSession: true, _meta: { antigravity: { systemPrompt: { append: true } } } }, authMethods: [] } });',
    '  }',
    '  if (msg.method === "session/new") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "p2-steer-sess", configOptions: [{ id: "model", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] }] } });',
    '  }',
    '  if (msg.method === "session/prompt") {',
    '    promptNum += 1;',
    '    const text = (msg.params.prompt || []).map((b) => b.text || "").join(" ");',
    '    if (promptNum === 1) {',
    '      firstPromptId = msg.id;',
    '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working on task 1..." } } } });',
    '      return;',
    '    }',
    '    // Real agy >= 1.5.0: ends superseded prompt #1 with end_turn and answers steer prompt #2',
    '    if (firstPromptId !== null) {',
    '      send({ jsonrpc: "2.0", id: firstPromptId, result: { stopReason: "end_turn", usage: { inputTokens: 40, outputTokens: 10, totalTokens: 50 } } });',
    '      firstPromptId = null;',
    '    }',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Steered:" + text } } } });',
    '    setTimeout(() => send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 } } }), 30);',
    '    return;',
    '  }',
    '  if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  await writeFile(fakeAgy, mockCli, "utf8");
  await chmod(fakeAgy, 0o755);
  await writeFile(join(agentDir, "acp-settings.json"), JSON.stringify({
    enabled: true, binaryPath: fakeAgy, homeDir: acpHome, permissionPolicy: "bypass", sandbox: false, defaultModel: "",
  }), "utf8");

  const engine = await jiti.import("./acp-engine.ts");
  engine.resetAcpDiscoveryCaches();
  const created = await engine.createAcpSession(root, {});
  const runtime = await engine.getAcpRuntime(created.sessionId);

  let settledResolve;
  const settledPromise = new Promise((r) => { settledResolve = r; });
  runtime.onEvent((ev) => { if (ev.type === "agent_settled") settledResolve(); });

  await runtime.send({ type: "prompt", message: "long task", requestId: "r-1" });
  await new Promise((r) => setTimeout(r, 40));
  await runtime.send({ type: "prompt", message: "change direction now", streamingBehavior: "steer", requestId: "r-2" });
  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("steer timeout")), 5000))]);

  const logged = (await readFile(rpcLog, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(logged.some((e) => e.method === "session/cancel"), false, "agy >= 1.5.0 native steer must NOT send session/cancel");
  const newCall = logged.find((e) => e.method === "session/new");
  assert.ok(newCall?.meta?.antigravity?.systemPrompt?.append, "session/new must pass _meta.antigravity.systemPrompt.append when supported");
  assert.equal(logged.filter((e) => e.method === "session/prompt").length, 2);
});

test("ACP Phase-2 10s usage_update silent-prompt verification retires hung prompt after SQLite plannerFinal confirmation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "awp-acp-p2-silent-"));
  const agentDir = join(root, "agent");
  const acpHome = join(root, "acp-home");
  const convDir = join(acpHome, ".gemini", "antigravity-cli", "conversations");
  const fakeAgy = join(root, "fake-agy-silent.mjs");
  await mkdir(agentDir, { recursive: true });
  await mkdir(convDir, { recursive: true });

  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const prevSilentMs = process.env.AWP_ACP_SILENT_VERIFY_MS;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.AWP_ACP_SILENT_VERIFY_MS = "100";
  t.after(async () => {
    const mod = await jiti.import("./acp-engine.ts");
    await mod.disposeAllAcpRuntimes().catch(() => {});
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevSilentMs === undefined) delete process.env.AWP_ACP_SILENT_VERIFY_MS;
    else process.env.AWP_ACP_SILENT_VERIFY_MS = prevSilentMs;
    await rm(root, { recursive: true, force: true });
  });

  // Create SQLite DB that will record Cortex PlannerResponse DONE (step_type=15, status=3)
  const dbPath = join(convDir, "p2-silent-sess.db");
  const sqlite = process.getBuiltinModule("node:sqlite");
  assert.ok(sqlite?.DatabaseSync, "node:sqlite DatabaseSync must be available");
  const initDb = new sqlite.DatabaseSync(dbPath);
  initDb.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_format INTEGER, step_payload BLOB)");
  initDb.close();

  const mockCli = [
    "#!/usr/bin/env node",
    'import { createInterface } from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("1.5.32\\n"); process.exit(0); }',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'const rl = createInterface({ input: process.stdin });',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "agy", version: "1.5.32" }, agentCapabilities: { loadSession: true }, authMethods: [] } });',
    '  }',
    '  if (msg.method === "session/new") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "p2-silent-sess", configOptions: [{ id: "model", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] }] } });',
    '  }',
    '  if (msg.method === "session/prompt") {',
    '    // Emit answer + usage_update, write plannerFinal row to SQLite, and NEVER return RPC response (simulating hung prompt)!',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answer already finished in Cortex." } } } });',
    '    const sqlite = process.getBuiltinModule("node:sqlite");',
    `    const db = new sqlite.DatabaseSync(${JSON.stringify(dbPath)});`,
    '    db.prepare("INSERT INTO steps (idx, step_type, status, step_format, step_payload) VALUES (1, 15, 3, 0, ?)").run(Buffer.from("ok"));',
    '    db.close();',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "usage_update", used: 500, size: 1000000 } } });',
    '    return;',
    '  }',
    '  if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  await writeFile(fakeAgy, mockCli, "utf8");
  await chmod(fakeAgy, 0o755);
  await writeFile(join(agentDir, "acp-settings.json"), JSON.stringify({
    enabled: true, binaryPath: fakeAgy, homeDir: acpHome, permissionPolicy: "bypass", sandbox: false, defaultModel: "",
  }), "utf8");

  const engine = await jiti.import("./acp-engine.ts");
  engine.resetAcpDiscoveryCaches();
  const created = await engine.createAcpSession(root, {});
  const runtime = await engine.getAcpRuntime(created.sessionId);

  let settledResolve;
  const settledPromise = new Promise((r) => { settledResolve = r; });
  runtime.onEvent((ev) => { if (ev.type === "agent_settled") settledResolve(); });

  await runtime.send({ type: "prompt", message: "ping silent hang", requestId: "r-silent-1" });
  await Promise.race([settledPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("silent prompt watchdog did not retire hung prompt")), 4000))]);

  assert.equal(runtime.isRunning(), false, "runtime must settle cleanly");
  assert.equal(runtime.isAlive(), false, "hung agy child must be recycled after silent retire");
  const lastAssistant = runtime.getMessages().filter((m) => m.role === "assistant").pop();
  assert.ok(lastAssistant, "assistant answer must be preserved");
  assert.equal(lastAssistant.stopReason, "stop");
});
