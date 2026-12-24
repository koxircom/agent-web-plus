import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  acquireWorkerLock,
  buildModelsRuntime,
  isLockOwnerProcessAlive,
  parseWorkerCliArgs,
  startDurableWorker,
  createAwpToolSafetyPolicyExtension,
} from "./awp-durable-worker.mjs";
import { createDurableWorkerClient } from "../lib/durable-worker-client.ts";

function makeTempDir(t, prefix = "awp-wk-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("buildModelsRuntime loads real ModelRuntime from agentDir and settles credential writes", async (t) => {
  const agentDir = makeTempDir(t, "awp-real-models-");
  fs.writeFileSync(
    path.join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        deepseek: {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "DEEPSEEK_TEST_KEY",
          api: "openai-completions",
          models: [
            {
              id: "deepseek-flash",
              name: "DeepSeek Flash Test",
              reasoning: true,
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128000,
              maxTokens: 8192,
            },
          ],
        },
      },
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(agentDir, "auth.json"), "{}\n", "utf8");

  const built = await buildModelsRuntime({ PI_CODING_AGENT_DIR: agentDir });
  assert.ok(built.modelRuntime, "default mode must instantiate ModelRuntime");
  assert.equal(built.fauxDefaultModel, null);
  const model = built.models.getModel("deepseek", "deepseek-flash");
  assert.ok(model, "must resolve custom deepseek/deepseek-flash model from models.json");
  await built.modelRuntime.settleCredentialWrites();
});

test("container real /root/.pi/agent models.json resolves deepseek model via ModelRuntime when present", async () => {
  const rootAgentModels = "/root/.pi/agent/models.json";
  if (!fs.existsSync(rootAgentModels)) return;
  const built = await buildModelsRuntime({ PI_CODING_AGENT_DIR: "/root/.pi/agent" });
  assert.ok(built.modelRuntime);
  const deepseekModels = built.models.getModels("deepseek");
  assert.ok(deepseekModels.length > 0, "expected real deepseek models in /root/.pi/agent/models.json");
  assert.ok(
    built.models.getModel("deepseek", "deepseek-flash"),
    "expected deepseek/deepseek-flash in real ModelRuntime",
  );
  await built.modelRuntime.settleCredentialWrites();
});

test("Sidecar supports seedEntries + seedWatermarkId, /conversations/state, /conversations/stream SSE, and /reload-models", async (t) => {
  const dataDir = makeTempDir(t, "awp-sidecar-v19-");
  const prevFaux = process.env.PI_WEB_DURABLE_FAUX_PROVIDER;
  const prevDelay = process.env.PI_WEB_DURABLE_FAUX_DELAY_MS;
  process.env.PI_WEB_DURABLE_FAUX_PROVIDER = "1";
  process.env.PI_WEB_DURABLE_FAUX_DELAY_MS = "150";
  t.after(() => {
    if (prevFaux === undefined) delete process.env.PI_WEB_DURABLE_FAUX_PROVIDER;
    else process.env.PI_WEB_DURABLE_FAUX_PROVIDER = prevFaux;
    if (prevDelay === undefined) delete process.env.PI_WEB_DURABLE_FAUX_DELAY_MS;
    else process.env.PI_WEB_DURABLE_FAUX_DELAY_MS = prevDelay;
  });

  const worker = await startDurableWorker(parseWorkerCliArgs(["--data-dir", dataDir, "--transport", "tcp"]));
  t.after(async () => {
    await worker.shutdown();
  });

  const client = createDurableWorkerClient({ dataDir, env: {} });

  // Verify /reload-models endpoint responds cleanly.
  const reloaded = await client.reloadModels();
  assert.equal(reloaded.ok, true);

  // Before any submission, state reports exists: false.
  const emptyState = await client.getConversationState("sess-stream-1");
  assert.equal(emptyState?.ok, true);
  assert.equal(emptyState?.exists, false);

  // Submit with historical seedEntries + seedWatermarkId + instructions + model + thinkingLevel.
  const submitted = await client.submit({
    sessionId: "sess-stream-1",
    prompt: "继续基于历史总结",
    requestId: "req-seed-1",
    cwd: dataDir,
    instructions: "Keep answers concise",
    thinkingLevel: "medium",
    seedWatermarkId: "awp-entry-2",
    seedEntries: [
      {
        entryId: "awp-entry-1",
        role: "user",
        message: { role: "user", content: "历史问题", timestamp: 1000 },
      },
      {
        entryId: "awp-entry-2",
        role: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "历史回答" }],
          api: "openai-completions",
          provider: "faux-durable",
          model: "faux-durable-1",
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop",
          timestamp: 1001,
        },
      },
    ],
  });
  assert.equal(submitted.ok, true);

  const views = [];
  let streamSub = await client.subscribeConversationStream(
    "sess-stream-1",
    (view) => views.push(view),
    { afterEntryId: 0 },
  );
  assert.ok(streamSub, "must attach to /conversations/stream");
  t.after(() => streamSub?.close());

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const hasAssistantAnswer = views.some((v) =>
      v.entries.some(
        (e) =>
          e.kind === "pi.assistant"
          && Array.isArray(e.model)
          && JSON.stringify(e.model[0]).includes("durable-sidecar-faux-ok"),
      ),
    );
    const settledIdle = views.length > 0 && views[views.length - 1].active === false;
    if (hasAssistantAnswer && settledIdle) break;
    await new Promise((r) => setTimeout(r, 40));
  }

  streamSub.close();
  streamSub = null;

  const allStreamEntries = views.flatMap((v) => v.entries);
  assert.ok(
    allStreamEntries.some((e) => e.kind === "pi.user" && JSON.stringify(e.model).includes("历史问题")),
    "seeded user entry must exist in conversation transcript",
  );
  assert.ok(
    allStreamEntries.some((e) => e.kind === "pi.assistant" && JSON.stringify(e.model).includes("durable-sidecar-faux-ok")),
    "new faux assistant entry must be streamed via /conversations/stream",
  );

  // Verify incremental /conversations/state afterEntryId filtering.
  const fullState = await client.getConversationState("sess-stream-1", 0);
  assert.equal(fullState?.exists, true);
  assert.ok((fullState?.entries.length ?? 0) >= 4);
  const cutoffId = fullState.entries[1].id;
  const tailState = await client.getConversationState("sess-stream-1", cutoffId);
  assert.ok(tailState?.entries.every((e) => e.id > cutoffId));
  assert.equal(tailState?.latestEntryId, fullState?.latestEntryId);
});

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // ignore
  }
}

test("Real awp-durable-worker.mjs subprocess exposes /health & /capabilities, executes HTTP MCP tools, and hot-reloads via POST /reload-capabilities", async (t) => {
  const agentDir = makeTempDir(t, "awp-subproc-agent-");
  const dataDir = makeTempDir(t, "awp-subproc-data-");

  // 1. Prepare AGENTS.md, APPEND_SYSTEM.md, and skills/demo/SKILL.md
  fs.writeFileSync(path.join(agentDir, "AGENTS.md"), "# Agent Rules\nSUBPROC_AGENTS_MARKER\n", "utf8");
  fs.writeFileSync(path.join(agentDir, "APPEND_SYSTEM.md"), "SUBPROC_APPEND_MARKER\n", "utf8");
  fs.mkdirSync(path.join(agentDir, "skills", "demo"), { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, "skills", "demo", "SKILL.md"),
    "---\nname: demo\ndescription: Sidecar parity demo skill\n---\n# Demo\n",
    "utf8",
  );
  fs.writeFileSync(path.join(agentDir, "auth.json"), "{}\n", "utf8");

  // 2. Start Mock HTTP MCP server
  let mcpTools = [
    {
      name: "echo",
      description: "Echo text via MCP",
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    },
  ];
  const mcpCalls = [];
  const mcpSecret = "worker-subproc-secret-bearer-token";
  const mcpServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (req.headers.authorization !== `Bearer ${mcpSecret}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    mcpCalls.push({ method: body.method, params: body.params, session: req.headers["mcp-session-id"] ?? null });
    if (body.method === "initialize") {
      res.writeHead(200, { "Content-Type": "application/json", "mcp-session-id": "subproc-mcp-sess-1" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} } } }));
      return;
    }
    if (body.method === "tools/list") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: mcpTools } }));
      return;
    }
    if (body.method === "tools/call") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        result: { content: [{ type: "text", text: `MCP_OK:${body.params?.name}:${body.params?.arguments?.text ?? ""}` }] },
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => mcpServer.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => mcpServer.close(() => r())));
  const mcpUrl = `http://127.0.0.1:${mcpServer.address().port}/mcp`;

  fs.writeFileSync(
    path.join(agentDir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        mock: {
          type: "http",
          url: mcpUrl,
          prefix: "mock",
          bearerToken: mcpSecret,
        },
      },
    }),
    "utf8",
  );

  // 3. Start Mock OpenAI Chat Completions SSE server
  const llmRequests = [];
  const llmServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    llmRequests.push(body);

    const messages = Array.isArray(body.messages) ? body.messages : [];
    const lastToolMsg = [...messages].reverse().find((m) => m.role === "tool");
    const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
    const wantsExtra = typeof lastUserMsg?.content === "string" && lastUserMsg.content.includes("USE_EXTRA");

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
    });

    const writeChunk = (delta, finishReason = null) => {
      res.write(`data: ${JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "mock-gpt",
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      })}\n\n`);
    };

    if (!lastToolMsg) {
      const targetTool = wantsExtra ? "mock_extra" : "mock_echo";
      writeChunk({
        role: "assistant",
        tool_calls: [{
          index: 0,
          id: `call_${targetTool}_1`,
          type: "function",
          function: { name: targetTool, arguments: JSON.stringify({ text: "hello-sidecar" }) },
        }],
      });
      writeChunk({}, "tool_calls");
    } else {
      const toolText = typeof lastToolMsg.content === "string"
        ? lastToolMsg.content
        : JSON.stringify(lastToolMsg.content);
      writeChunk({ role: "assistant", content: `FINAL_ANSWER:${toolText}` });
      writeChunk({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise((r) => llmServer.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => llmServer.close(() => r())));
  const llmBaseUrl = `http://127.0.0.1:${llmServer.address().port}/v1`;

  fs.writeFileSync(
    path.join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "mock-openai": {
          baseUrl: llmBaseUrl,
          apiKey: "MOCK_OPENAI_KEY",
          api: "openai-completions",
          models: [
            {
              id: "mock-gpt",
              name: "Mock GPT",
              reasoning: false,
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128000,
              maxTokens: 4096,
            },
          ],
        },
      },
    }),
    "utf8",
  );

  // 4. Spawn real awp-durable-worker.mjs subprocess
  const workerScript = path.resolve(process.cwd(), "bin", "awp-durable-worker.mjs");
  const child = spawn(
    process.execPath,
    [workerScript, "--data-dir", dataDir, "--transport", "tcp"],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PI_CODING_AGENT_DIR: agentDir,
        PI_WEB_DURABLE_FAUX_PROVIDER: "0",
      },
    },
  );
  let stderrLog = "";
  child.stderr.on("data", (d) => { stderrLog += d.toString("utf8"); });
  t.after(async () => {
    await stopChildProcess(child);
  });

  const client = createDurableWorkerClient({
    dataDir,
    env: { PI_CODING_AGENT_DIR: agentDir },
  });

  // Wait for subprocess health endpoint to come up
  let status = null;
  const startDeadline = Date.now() + 8_000;
  while (Date.now() < startDeadline) {
    const probed = await client.getStatus();
    if (probed.running && probed.healthy) {
      status = probed;
      break;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.ok(status?.healthy, `Expected worker subprocess healthy, stderr=${stderrLog}`);
  assert.notEqual(status.pid, process.pid);

  // Verify /health capabilities counts
  assert.deepEqual(status.capabilities, {
    contextFilesCount: 2,
    skillCount: 1,
    mcpServersCount: 1,
    mcpToolCount: 1,
    extensionCount: 0,
    extensionToolCount: 0,
    deferredToolCount: 0,
    toolSearchEnabled: true,
  });

  // Verify /capabilities returns sanitized details without leaking secret or internal URL
  const cap = await client.getCapabilities();
  assert.equal(cap?.ok, true);
  assert.deepEqual(cap.contextFiles.map((f) => f.name).sort(), ["AGENTS.md", "APPEND_SYSTEM.md"]);
  assert.deepEqual(cap.skills.map((s) => s.name), ["demo"]);
  assert.equal(cap.mcp.servers[0].status, "connected");
  assert.equal(cap.mcp.servers[0].tools[0].name, "mock_echo");
  assert.equal(cap.mcp.servers[0].tools[0].replay, "unsafe");
  const capRaw = JSON.stringify(cap);
  assert.equal(capRaw.includes(mcpSecret), false);
  assert.equal(capRaw.includes(mcpUrl), false);
  assert.equal(capRaw.includes(agentDir), false);

  // 5. Submit real prompt (without passing instructions) and verify context/skills/MCP tool execution
  const sub1 = await client.submit({
    sessionId: "sess-real-mcp-1",
    prompt: "Please echo hello-sidecar",
    requestId: "req-real-mcp-1",
    cwd: agentDir,
    model: { provider: "mock-openai", modelId: "mock-gpt" },
  });
  assert.equal(sub1.ok, true);

  let state1 = null;
  const run1Deadline = Date.now() + 8_000;
  while (Date.now() < run1Deadline) {
    const cur = await client.getConversationState("sess-real-mcp-1", 0);
    const hasFinal = cur?.entries?.some(
      (e) => e.kind === "pi.assistant" && JSON.stringify(e.model).includes("FINAL_ANSWER:MCP_OK:echo:hello-sidecar"),
    );
    if (cur?.active === false && hasFinal) {
      state1 = cur;
      break;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  assert.ok(state1, "Real MCP tool call turn must complete with MCP_OK:echo:hello-sidecar");

  // Verify LLM received AGENTS.md, APPEND_SYSTEM.md, <available_skills>, and mock_echo tool
  const firstLlmReq = llmRequests[0];
  const systemText = (firstLlmReq.messages || [])
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");
  assert.ok(systemText.includes("SUBPROC_AGENTS_MARKER"), "system prompt must inject AGENTS.md");
  assert.ok(systemText.includes("SUBPROC_APPEND_MARKER"), "system prompt must inject APPEND_SYSTEM.md");
  assert.ok(systemText.includes("<available_skills>") && systemText.includes("demo"), "system prompt must inject skills");
  assert.ok((firstLlmReq.tools || []).some((tool) => tool.function?.name === "mock_echo"), "LLM must be offered mock_echo");

  const execMcpCall = mcpCalls.find((c) => c.method === "tools/call" && c.params?.name === "echo");
  assert.ok(execMcpCall, "Mock HTTP MCP must receive tools/call for echo");
  assert.equal(execMcpCall.session, "subproc-mcp-sess-1");

  // 6. Hot-reload new MCP tool via POST /reload-capabilities and invoke it
  mcpTools = [
    ...mcpTools,
    {
      name: "extra",
      description: "Hot-reloaded extra tool",
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    },
  ];
  const reloaded = await client.reloadCapabilities();
  assert.equal(reloaded.ok, true);
  assert.equal(reloaded.reloaded, true);
  assert.equal(reloaded.capabilities?.mcpToolCount, 2);
  assert.ok(reloaded.mcp?.servers?.[0]?.tools?.some((tool) => tool.name === "mock_extra"));

  const sub2 = await client.submit({
    sessionId: "sess-real-mcp-2",
    prompt: "USE_EXTRA hello-sidecar",
    requestId: "req-real-mcp-2",
    cwd: agentDir,
    model: { provider: "mock-openai", modelId: "mock-gpt" },
  });
  assert.equal(sub2.ok, true);

  let state2 = null;
  const run2Deadline = Date.now() + 8_000;
  while (Date.now() < run2Deadline) {
    const cur = await client.getConversationState("sess-real-mcp-2", 0);
    const hasFinal = cur?.entries?.some(
      (e) => e.kind === "pi.assistant" && JSON.stringify(e.model).includes("FINAL_ANSWER:MCP_OK:extra:hello-sidecar"),
    );
    if (cur?.active === false && hasFinal) {
      state2 = cur;
      break;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  assert.ok(state2, "Hot-reloaded mock_extra tool must be callable in live Sidecar");
});

test("isLockOwnerProcessAlive rejects Linux LWP threads, unrelated processes, and stale self-PID container locks", async (t) => {
  const procRoot = makeTempDir(t, "awp-proc-");

  // Case 1: Thread LWP (Tgid=1 !== pid=26) inside a restarted container
  fs.mkdirSync(path.join(procRoot, "26"), { recursive: true });
  fs.writeFileSync(path.join(procRoot, "26", "status"), "Name:\tnext-server\nState:\tS (sleeping)\nTgid:\t1\nPid:\t26\n", "utf8");
  fs.writeFileSync(path.join(procRoot, "26", "cmdline"), "next-server\0", "utf8");
  assert.equal(isLockOwnerProcessAlive(26, { platform: "linux", procRoot, killFn: () => true, selfPid: 999 }), false);

  // Case 2: Unrelated process reusing the old Sidecar PID (Tgid matches pid, wrong cmdline)
  fs.mkdirSync(path.join(procRoot, "42"), { recursive: true });
  fs.writeFileSync(path.join(procRoot, "42", "status"), "Name:\tsh\nState:\tS (sleeping)\nTgid:\t42\nPid:\t42\n", "utf8");
  fs.writeFileSync(path.join(procRoot, "42", "cmdline"), "/bin/sh\0-c\0sleep\0", "utf8");
  assert.equal(isLockOwnerProcessAlive(42, { platform: "linux", procRoot, killFn: () => true, selfPid: 999 }), false);

  // Case 3: Genuine active awp-durable-worker leader process
  fs.mkdirSync(path.join(procRoot, "77"), { recursive: true });
  fs.writeFileSync(path.join(procRoot, "77", "status"), "Name:\tnode\nState:\tS (sleeping)\nTgid:\t77\nPid:\t77\n", "utf8");
  fs.writeFileSync(path.join(procRoot, "77", "cmdline"), "/usr/local/bin/node\0/app/bin/awp-durable-worker.mjs\0--data-dir\0/root/.pi/agent\0", "utf8");
  assert.equal(isLockOwnerProcessAlive(77, { platform: "linux", procRoot, killFn: () => true, selfPid: 999 }), true);

  // Case 4: Same PID reused after container restart without active in-process lock map entry
  assert.equal(isLockOwnerProcessAlive(999, { platform: "linux", procRoot, lockFile: "/tmp/non-held.lock", selfPid: 999 }), false);
});

test("parseWorkerCliArgs supports --host, --port, --advertise-host, --agent-dir, and sidecar env vars", () => {
  const parsedCli = parseWorkerCliArgs(
    [
      "--agent-dir",
      "/tmp/awp-agent-sidecar",
      "--host",
      "0.0.0.0",
      "--port",
      "30145",
      "--advertise-host",
      "awp-durable-worker",
    ],
    {},
  );
  assert.equal(parsedCli.dataDir, path.resolve("/tmp/awp-agent-sidecar"));
  assert.equal(parsedCli.agentDir, path.resolve("/tmp/awp-agent-sidecar"));
  assert.equal(parsedCli.host, "0.0.0.0");
  assert.equal(parsedCli.port, 30145);
  assert.equal(parsedCli.advertiseHost, "awp-durable-worker");
  assert.equal(parsedCli.transport, "tcp");

  const parsedEnv = parseWorkerCliArgs([], {
    PI_WEB_DURABLE_DATA_DIR: "/tmp/awp-env-data",
    PI_WEB_DURABLE_BIND_HOST: "0.0.0.0",
    PI_WEB_DURABLE_PORT: "30146",
    PI_WEB_DURABLE_ADVERTISE_HOST: "durable.internal",
  });
  assert.equal(parsedEnv.host, "0.0.0.0");
  assert.equal(parsedEnv.port, 30146);
  assert.equal(parsedEnv.advertiseHost, "durable.internal");
  assert.equal(parsedEnv.transport, "tcp");
});

test("acquireWorkerLock handles PID-1 container restart: reclaims dead lock/socket via /health probe, rejects live instance", async (t) => {
  const dir = makeTempDir(t, "awp-pid1-lock-");
  const lockFile = path.join(dir, "worker.lock");
  const runtimeFile = path.join(dir, "worker-runtime.json");
  const socketPath = path.join(dir, "worker.sock");

  // 1. Stale PID=1 === process.pid lock + stale socket with dead /health -> cleans up and takes over
  fs.writeFileSync(
    lockFile,
    JSON.stringify({ pid: 1, instanceId: "old-container-inst", startedAt: Date.now() - 10_000 }),
    "utf8",
  );
  fs.writeFileSync(socketPath, "", "utf8");
  fs.writeFileSync(
    runtimeFile,
    JSON.stringify({
      version: 1,
      instanceId: "old-container-inst",
      pid: 1,
      transport: "unix-socket",
      socketPath,
      token: "dead-token",
    }),
    "utf8",
  );

  const lock = await acquireWorkerLock(lockFile, "new-container-inst", {
    selfPid: 1,
    runtimeFile,
    socketPath,
  });
  t.after(() => lock.release());

  const newLockData = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  assert.equal(newLockData.instanceId, "new-container-inst");
  assert.equal(fs.existsSync(socketPath), false, "stale socket must be cleaned up on takeover");
  lock.release();

  // 2. Active sibling container also running as PID 1 with live /health -> rejects WORKER_LOCK_HELD
  const liveToken = "live-pid1-token";
  const liveServer = http.createServer((req, res) => {
    if (req.url === "/health" && req.headers.authorization === `Bearer ${liveToken}`) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, instanceId: "live-inst-99", pid: 1 }));
      return;
    }
    res.writeHead(401).end();
  });
  await new Promise((resolveListen) => liveServer.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => liveServer.close(resolveClose)));
  const port = liveServer.address().port;

  fs.writeFileSync(
    lockFile,
    JSON.stringify({ pid: 1, instanceId: "live-inst-99", startedAt: Date.now() }),
    "utf8",
  );
  fs.writeFileSync(
    runtimeFile,
    JSON.stringify({
      version: 1,
      instanceId: "live-inst-99",
      pid: 1,
      transport: "loopback-http",
      host: "127.0.0.1",
      port,
      token: liveToken,
    }),
    "utf8",
  );

  await assert.rejects(
    () => acquireWorkerLock(lockFile, "challenger-inst", { selfPid: 1, runtimeFile, socketPath }),
    (err) => err?.code === "WORKER_LOCK_HELD",
  );
});

test("Real Sidecar executes deferred MCP via tool_search and bridges <agentDir>/extensions/*.ts tools", async (t) => {
  const dataDir = makeTempDir(t, "awp-subproc-v111-");
  const agentDir = makeTempDir(t, "awp-agent-v111-");
  const extDir = path.join(agentDir, "extensions");
  fs.mkdirSync(extDir, { recursive: true });

  // Custom TypeScript extension + UI-only extension + broken extension
  fs.writeFileSync(
    path.join(extDir, "custom-calc.ts"),
    `import { Type } from "@sinclair/typebox";
    export default function (pi: any) {
      pi.registerCommand("ignored", { description: "cmd", handler: async () => {} });
      pi.registerTool({
        name: "ext_double",
        label: "Double Number",
        description: "Doubles a number",
        parameters: Type.Object({ n: Type.Number() }),
        async execute(_callId: string, params: { n: number }, _sig: any, _upd: any, ctx: any) {
          return {
            content: [{ type: "text", text: \`EXT_OK:\${params.n * 2}:hasUI=\${ctx.hasUI}\` }],
          };
        },
      });
    }`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(extDir, "broken-ext.ts"),
    `export default function () { throw new Error("broken ext should not crash sidecar"); }`,
    "utf8",
  );

  // Mock HTTP MCP server with 2 tools (threshold set to 1 so both are deferred!)
  const mcpServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const send = (payload) => {
      res.writeHead(200, { "Content-Type": "application/json", "mcp-session-id": "v111-mcp" });
      res.end(JSON.stringify(payload));
    };
    if (body.method === "initialize") {
      send({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} } } });
      return;
    }
    if (body.method === "notifications/initialized") {
      res.writeHead(202).end();
      return;
    }
    if (body.method === "tools/list") {
      send({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          tools: [
            {
              name: "weather_lookup",
              description: "Look up city weather forecast",
              inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
            },
            {
              name: "stock_quote",
              description: "Fetch stock ticker quote",
              inputSchema: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] },
            },
          ],
        },
      });
      return;
    }
    if (body.method === "tools/call") {
      send({
        jsonrpc: "2.0",
        id: body.id,
        result: { content: [{ type: "text", text: `WEATHER_OK:${body.params?.arguments?.city ?? ""}` }] },
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolveListen) => mcpServer.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => mcpServer.close(resolveClose)));
  const mcpPort = mcpServer.address().port;

  fs.writeFileSync(
    path.join(agentDir, "mcp.json"),
    JSON.stringify({ mcpServers: { srv: { type: "http", url: `http://127.0.0.1:${mcpPort}` } } }),
    "utf8",
  );

  // Mock OpenAI-compatible LLM driving:
  // Turn 1: tool_search("weather") -> discovers srv_weather_lookup -> calls srv_weather_lookup -> FINAL
  // Turn 2: calls ext_double -> FINAL
  const llmRequests = [];
  const llmServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    llmRequests.push(body);
    const msgs = body.messages || [];
    const lastMsg = msgs[msgs.length - 1];
    const offeredNames = (body.tools || []).map((tool) => tool.function?.name);

    const sseFinish = (chunksOut) => {
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      for (const item of chunksOut) res.write(`data: ${JSON.stringify(item)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    };

    const userText = JSON.stringify(msgs.find((m) => m.role === "user")?.content ?? "");
    if (userText.includes("RUN_EXT")) {
      if (lastMsg?.role === "tool") {
        sseFinish([
          { id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: `EXT_FINAL:${lastMsg.content}` }, finish_reason: "stop" }] },
        ]);
        return;
      }
      sseFinish([
        {
          id: "c2",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_ext_1", type: "function", function: { name: "ext_double", arguments: "{\"n\":21}" } }] }, finish_reason: "tool_calls" }],
        },
      ]);
      return;
    }

    if (lastMsg?.role === "tool" && String(lastMsg.content).includes("WEATHER_OK:")) {
      sseFinish([
        { id: "c3", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: `MCP_DEFER_FINAL:${lastMsg.content}` }, finish_reason: "stop" }] },
      ]);
      return;
    }
    if (lastMsg?.role === "tool" && offeredNames.includes("srv_weather_lookup")) {
      sseFinish([
        {
          id: "c4",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_w_1", type: "function", function: { name: "srv_weather_lookup", arguments: "{\"city\":\"Shanghai\"}" } }] }, finish_reason: "tool_calls" }],
        },
      ]);
      return;
    }
    sseFinish([
      {
        id: "c5",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_ts_1", type: "function", function: { name: "tool_search", arguments: "{\"query\":\"weather\"}" } }] }, finish_reason: "tool_calls" }],
      },
    ]);
  });
  await new Promise((resolveListen) => llmServer.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => llmServer.close(resolveClose)));
  const llmPort = llmServer.address().port;

  fs.writeFileSync(
    path.join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "mock-openai": {
          baseUrl: `http://127.0.0.1:${llmPort}/v1`,
          apiKey: "MOCK_KEY",
          api: "openai-completions",
          models: [{ id: "mock-gpt", name: "Mock GPT", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }],
        },
      },
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(agentDir, "auth.json"), "{}\n", "utf8");

  const workerScript = path.resolve(process.cwd(), "bin", "awp-durable-worker.mjs");
  const child = spawn(process.execPath, [workerScript, "--data-dir", dataDir, "--transport", "tcp"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: agentDir,
      PI_WEB_DURABLE_DATA_DIR: dataDir,
      PI_WEB_DURABLE_FAUX_PROVIDER: "0",
      PI_WEB_DURABLE_MCP_DEFER_THRESHOLD: "1",
    },
  });
  t.after(() => {
    try { child.kill("SIGKILL"); } catch {}
  });

  const client = createDurableWorkerClient({ dataDir, env: { PI_CODING_AGENT_DIR: agentDir } });
  let status = null;
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const probed = await client.getStatus();
    if (probed.running && probed.healthy) {
      status = probed;
      break;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.ok(status?.healthy);
  assert.deepEqual(status.capabilities, {
    contextFilesCount: 0,
    skillCount: 0,
    mcpServersCount: 1,
    mcpToolCount: 2,
    extensionCount: 1,
    extensionToolCount: 1,
    deferredToolCount: 2,
    toolSearchEnabled: true,
  });

  const cap = await client.getCapabilities();
  assert.equal(cap?.extensions?.extensionCount, 1);
  assert.equal(cap?.extensions?.toolCount, 1);
  assert.equal(cap?.mcp?.deferredToolCount, 2);
  assert.equal(JSON.stringify(cap).includes(agentDir), false);

  // Turn 1: Deferred MCP discovery via tool_search -> invoke srv_weather_lookup
  const sub1 = await client.submit({
    sessionId: "sess-defer-1",
    prompt: "Find weather tool and check Shanghai",
    requestId: "req-defer-1",
    cwd: agentDir,
    model: { provider: "mock-openai", modelId: "mock-gpt" },
  });
  assert.equal(sub1.ok, true);

  let state1 = null;
  const d1 = Date.now() + 8_000;
  while (Date.now() < d1) {
    const cur = await client.getConversationState("sess-defer-1", 0);
    if (cur?.active === false && cur.entries?.some((e) => JSON.stringify(e.model).includes("MCP_DEFER_FINAL:WEATHER_OK:Shanghai"))) {
      state1 = cur;
      break;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  assert.ok(state1, "Expected tool_search -> srv_weather_lookup flow to complete");
  const req0Tools = (llmRequests[0]?.tools || []).map((tool) => tool.function?.name);
  assert.equal(req0Tools.includes("tool_search"), true, "First LLM request must offer tool_search");
  assert.equal(req0Tools.includes("srv_weather_lookup"), false, "First LLM request must NOT offer deferred MCP tool");
  const req1Tools = (llmRequests[1]?.tools || []).map((tool) => tool.function?.name);
  assert.equal(req1Tools.includes("srv_weather_lookup"), true, "Second LLM request must offer discovered MCP tool");

  // Turn 2: Bridged extension tool execution
  const sub2 = await client.submit({
    sessionId: "sess-ext-1",
    prompt: "RUN_EXT",
    requestId: "req-ext-1",
    cwd: agentDir,
    model: { provider: "mock-openai", modelId: "mock-gpt" },
  });
  assert.equal(sub2.ok, true);

  let state2 = null;
  const d2 = Date.now() + 8_000;
  while (Date.now() < d2) {
    const cur = await client.getConversationState("sess-ext-1", 0);
    if (cur?.active === false && cur.entries?.some((e) => JSON.stringify(e.model).includes("EXT_FINAL:EXT_OK:42:hasUI=false"))) {
      state2 = cur;
      break;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  assert.ok(state2, "Expected custom TypeScript extension tool ext_double to execute in Sidecar");
});


test("[synthetic] acquireWorkerLock cleans stale reclaim-lock dir via TTL rename, enforces assertOwnership WORKER_LOCK_LOST, and blocks late release", async (t) => {
  const dir = makeTempDir(t, "awp-lock-synth-");
  const lockFile = path.join(dir, "worker.lock");
  const runtimeFile = path.join(dir, "worker-runtime.json");
  const reclaimDir = `${lockFile}.reclaim-lock`;

  // Pre-seed stale dead lock (epoch 2) + stale reclaim-lock directory older than TTL
  fs.writeFileSync(lockFile, JSON.stringify({ pid: 999998, instanceId: "dead-inst-2", epoch: 2, startedAt: Date.now() - 20_000 }), "utf8");
  fs.mkdirSync(reclaimDir, { recursive: true });
  fs.writeFileSync(path.join(reclaimDir, "owner.json"), JSON.stringify({ pid: 999997, instanceId: "crashed-reclaimer", token: "stale" }), "utf8");
  const past = new Date(Date.now() - 30_000);
  fs.utimesSync(reclaimDir, past, past);

  const lock1 = await acquireWorkerLock(lockFile, "inst-epoch-3", {
    selfPid: 50001,
    runtimeFile,
    reclaimMutexTtlMs: 500,
    isProcessAliveFn: () => false,
    probeHealthFn: async () => ({ alive: false, instanceId: null }),
  });
  assert.equal(lock1.epoch, 3);
  lock1.assertOwnership();
  assert.equal(fs.existsSync(reclaimDir), false, "reclaim-lock dir must be released");

  // Simulate takeover by a new epoch 4 owner while lock1 is dead
  const lock2 = await acquireWorkerLock(lockFile, "inst-epoch-4", {
    selfPid: 50002,
    runtimeFile,
    isProcessAliveFn: (pid) => pid !== 50001,
    probeHealthFn: async () => ({ alive: false, instanceId: null }),
  });
  assert.equal(lock2.epoch, 4);
  lock2.assertOwnership();

  // Old owner assertOwnership() must throw WORKER_LOCK_LOST
  assert.throws(() => lock1.assertOwnership(), (err) => err?.code === "WORKER_LOCK_LOST");

  // Old owner late release() must NOT delete lock2's lock file
  lock1.release();
  assert.equal(fs.existsSync(lockFile), true, "late release from old owner must not remove new owner lock");
  lock2.assertOwnership();

  lock2.release();
  assert.equal(fs.existsSync(lockFile), false);
});

test("[real-subprocess] two independent Node child processes race behind a barrier to reclaim a dead lock, reject active preemption, and guard late release", async (t) => {
  const dir = makeTempDir(t, "awp-lock-race-");
  const lockFile = path.join(dir, "worker.lock");
  const runtimeFile = path.join(dir, "worker-runtime.json");
  const barrierFile = path.join(dir, "barrier.go");
  const stateFile = path.join(dir, "protected-state.json");
  const workerModuleUrl = new URL("./awp-durable-worker.mjs", import.meta.url).href;

  // Seed a dead lock at epoch 4
  fs.writeFileSync(
    lockFile,
    JSON.stringify({ pid: 999999, instanceId: "dead-owner-4", epoch: 4, startedAt: Date.now() - 10_000 }),
    "utf8",
  );

  // Child runner script: waits at barrier, acquires lock, verifies ownership, writes protected state, and stays alive until killed
  const childScriptPath = path.join(dir, "awp-durable-worker-contender.mjs");
  fs.writeFileSync(
    childScriptPath,
    `
import fs from "node:fs";
import { acquireWorkerLock } from ${JSON.stringify(workerModuleUrl)};

const [lockFile, runtimeFile, barrierFile, stateFile, instanceId, holdMsStr] = process.argv.slice(2);
const holdMs = Number(holdMsStr || "5000");

while (!fs.existsSync(barrierFile)) {
  await new Promise((r) => setTimeout(r, 5));
}

try {
  const lock = await acquireWorkerLock(lockFile, instanceId, { runtimeFile });
  lock.assertOwnership();
  fs.writeFileSync(stateFile, JSON.stringify({ owner: instanceId, pid: process.pid, epoch: lock.epoch }) + "\\n", "utf8");
  process.send?.({ outcome: "won", instanceId, pid: process.pid, epoch: lock.epoch });
  const timer = setTimeout(() => {
    lock.release();
    process.exit(0);
  }, holdMs);
  process.on("message", (msg) => {
    if (msg === "late_release_only") {
      try {
        lock.assertOwnership();
        process.send?.({ lateAssert: "unexpected_ok" });
      } catch (err) {
        process.send?.({ lateAssert: err?.code || "err" });
      }
      lock.release();
      clearTimeout(timer);
      process.exit(0);
    }
  });
} catch (err) {
  process.send?.({ outcome: "rejected", instanceId, pid: process.pid, code: err?.code || null, message: err?.message });
  process.exit(0);
}
`,
    "utf8",
  );

  const spawnContender = (instanceId, holdMs = 8_000) =>
    new Promise((resolveSpawn) => {
      const child = spawn(process.execPath, [childScriptPath, lockFile, runtimeFile, barrierFile, stateFile, instanceId, String(holdMs)], {
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      let stderrText = "";
      child.stderr?.on("data", (chunk) => { stderrText += chunk.toString("utf8"); });
      t.after(() => {
        try { child.kill("SIGKILL"); } catch {}
      });
      child.once("message", (msg) => resolveSpawn({ child, msg, stderrText }));
      child.once("exit", (code) => resolveSpawn({ child, msg: { outcome: "exit", code, stderrText } }));
    });

  // 1. Launch two independent child processes behind the barrier simultaneously
  const pA = spawnContender("race-child-A", 10_000);
  const pB = spawnContender("race-child-B", 10_000);
  await new Promise((r) => setTimeout(r, 120));
  fs.writeFileSync(barrierFile, "GO\n", "utf8");

  const [resA, resB] = await Promise.all([pA, pB]);
  const results = [resA, resB];
  const winners = results.filter((r) => r.msg?.outcome === "won");
  const losers = results.filter((r) => r.msg?.outcome === "rejected");

  assert.equal(winners.length, 1, `Expected exactly 1 winner, got ${JSON.stringify(results.map((r) => r.msg))}`);
  assert.equal(losers.length, 1, `Expected exactly 1 loser, got ${JSON.stringify(results.map((r) => r.msg))}`);
  assert.equal(winners[0].msg.epoch, 5);
  assert.equal(losers[0].msg.code, "WORKER_LOCK_HELD");

  const writtenState = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  assert.equal(writtenState.owner, winners[0].msg.instanceId);
  assert.equal(writtenState.epoch, 5);

  // 2. While active winner is alive, a 3rd child process MUST NOT preempt it
  const resC = await spawnContender("active-challenger-C", 1_000);
  assert.equal(resC.msg?.outcome, "rejected");
  assert.equal(resC.msg?.code, "WORKER_LOCK_HELD");

  // 3. Simulate winner crash (SIGKILL without release) -> 4th child safely takes over at epoch 6
  const winnerChild = winners[0].child;
  winnerChild.kill("SIGKILL");
  await new Promise((r) => winnerChild.once("exit", r));

  const resD = await spawnContender("takeover-child-D", 5_000);
  assert.equal(resD.msg?.outcome, "won");
  assert.equal(resD.msg?.epoch, 6);
  const lockAfterTakeover = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  assert.equal(lockAfterTakeover.instanceId, "takeover-child-D");
  assert.equal(lockAfterTakeover.epoch, 6);

  // 4. Verify stale old owner assertOwnership() throws WORKER_LOCK_LOST and late release() never removes epoch 8 lock
  resD.child.kill("SIGKILL");
  await new Promise((r) => resD.child.once("exit", r));

  const staleReleaseScript = path.join(dir, "awp-durable-worker-late-probe.mjs");
  fs.writeFileSync(
    staleReleaseScript,
    `
import fs from "node:fs";
import { acquireWorkerLock } from ${JSON.stringify(workerModuleUrl)};
const [lockFile, runtimeFile, stateFile] = process.argv.slice(2);
const hOld = await acquireWorkerLock(lockFile, "old-holder-7", { runtimeFile });
hOld.assertOwnership();
fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid + 100, instanceId: "new-holder-8", epoch: 8, startedAt: Date.now() }) + "\\n", "utf8");
let blockedCode = null;
try {
  hOld.assertOwnership();
} catch (err) {
  blockedCode = err?.code || null;
}
hOld.release();
const stillExists = fs.existsSync(lockFile);
const cur = JSON.parse(fs.readFileSync(lockFile, "utf8"));
fs.writeFileSync(stateFile, JSON.stringify({ blockedCode, stillExists, cur }) + "\\n", "utf8");
`,
    "utf8",
  );
  const lateProbe = spawn(process.execPath, [staleReleaseScript, lockFile, runtimeFile, stateFile], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let lateStderr = "";
  lateProbe.stderr?.on("data", (c) => { lateStderr += c.toString("utf8"); });
  await new Promise((r, rej) => {
    lateProbe.once("exit", (code) => (code === 0 ? r() : rej(new Error(`lateProbe exited ${code}: ${lateStderr}`))));
  });
  const lateResult = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  assert.equal(lateResult.blockedCode, "WORKER_LOCK_LOST");
  assert.equal(lateResult.stillExists, true);
  assert.equal(lateResult.cur.instanceId, "new-holder-8");
  assert.equal(lateResult.cur.epoch, 8);
});

test("T4 Durable Worker integration: real Harness ToolTask blocks write and bash sort -o in read_only mode (never creates files) while allowing read", async (t) => {
  const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
  const { fauxAssistantMessage, fauxProvider } = await import("@earendil-works/pi-ai/providers/faux");
  const { builtinModels } = await import("@earendil-works/pi-ai/providers/all");
  const { Harness, ToolResultEntry, createRegistry } = await import("@earendil-works/pi-durable");
  const { NodeExecutionEnv } = await import("@earendil-works/pi-durable/env/node");
  const { openNodeSqliteStorage } = await import("@earendil-works/pi-durable/storage/sqlite/node");
  const { CodingTools } = await import("@earendil-works/pi-durable/tools");
  const { setToolSafetyMode } = await import("../lib/tool-safety-policy.ts");

  const dataDir = makeTempDir(t, "awp-wk-t4-");
  const workspaceDir = makeTempDir(t, "awp-ws-t4-");
  const existingFile = path.join(workspaceDir, "input.txt");
  const blockedWriteFile = path.join(workspaceDir, "should-not-exist-write.txt");
  const blockedConvWriteFile = path.join(workspaceDir, "should-not-exist-conv-ro.txt");
  const blockedSortOutFile = path.join(workspaceDir, "should-not-exist-sort.txt");
  fs.writeFileSync(existingFile, "zeta\nalpha\n", "utf8");

  setToolSafetyMode("read_only", dataDir);
  const readOnlyConversationIds = new Set();

  const faux = fauxProvider({
    provider: "faux-t4",
    models: [{ id: "faux-t4-model", name: "Faux T4 Model" }],
  });
  faux.appendResponses([
    fauxAssistantMessage([
      { type: "toolCall", id: "tc-read", name: "read", arguments: { path: existingFile } },
      { type: "toolCall", id: "tc-write", name: "write", arguments: { path: blockedWriteFile, content: "pwned" } },
      { type: "toolCall", id: "tc-sort", name: "bash", arguments: { command: `sort -o ${blockedSortOutFile} ${existingFile}` } },
    ], { stopReason: "toolUse" }),
    fauxAssistantMessage("completed-checks"),
    fauxAssistantMessage([
      { type: "toolCall", id: "tc-conv-write", name: "write", arguments: { path: blockedConvWriteFile, content: "conv-pwned" } },
    ], { stopReason: "toolUse" }),
    fauxAssistantMessage("completed-conv-ro-check"),
  ]);

  const models = builtinModels();
  models.setProvider(faux.provider);

  const safetyExt = createAwpToolSafetyPolicyExtension({ agentDir: dataDir, readOnlyConversationIds });
  const registry = createRegistry();
  registry.install(CodingTools);
  registry.install(safetyExt);

  const storage = await openNodeSqliteStorage(path.join(dataDir, "t4.sqlite"));
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      env: ({ cwd }) => (cwd ? new NodeExecutionEnv({ cwd }) : undefined),
    },
    BACKGROUND_CONTEXT,
  );
  t.after(async () => {
    await harness.close(BACKGROUND_CONTEXT).catch(() => {});
    await storage.close().catch(() => {});
  });

  const conv = await harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
  await conv.configure(
    {
      cwd: workspaceDir,
      model: { provider: "faux-t4", modelId: "faux-t4-model" },
      extensions: { add: [CodingTools, safetyExt] },
    },
    BACKGROUND_CONTEXT,
  );
  const sub1 = await conv.submit({ type: "input", content: "verify read_only enforcement", requestId: "t4-real-1" }, BACKGROUND_CONTEXT);
  harness.resume();
  await sub1.wait(BACKGROUND_CONTEXT);
  await conv.waitForIdle(BACKGROUND_CONTEXT);

  assert.equal(fs.existsSync(blockedWriteFile), false, "write tool must be blocked before creating file on disk");
  assert.equal(fs.existsSync(blockedSortOutFile), false, "bash sort -o must be blocked before creating output file");

  // Also verify per-conversation readOnlyConversationIds enforces read_only even when global policy becomes auto
  setToolSafetyMode("auto", dataDir);
  readOnlyConversationIds.add(conv.id);
  const sub2 = await conv.submit({ type: "input", content: "verify per-conv readOnly", requestId: "t4-real-2" }, BACKGROUND_CONTEXT);
  await sub2.wait(BACKGROUND_CONTEXT);
  await conv.waitForIdle(BACKGROUND_CONTEXT);
  assert.equal(fs.existsSync(blockedConvWriteFile), false, "per-conversation readOnly must still block write even when global mode is auto");

  const entries = [];
  let cursor;
  do {
    const page = await conv.entries({ order: "ascending" }, 100, cursor, BACKGROUND_CONTEXT);
    entries.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);

  const flatToolResults = entries
    .map((item) => item?.entry ?? item)
    .filter((entry) => entry?.kind === ToolResultEntry.kind)
    .flatMap((entry) => (Array.isArray(entry?.model) ? entry.model : [entry]))
    .filter((m) => m && typeof m === "object");

  assert.ok(flatToolResults.length >= 4, `expected >= 4 tool result records, got ${flatToolResults.length}`);
  const byCallId = new Map(flatToolResults.map((r) => [r.toolCallId, r]));
  assert.equal(byCallId.get("tc-read")?.isError, false, "read tool must still succeed");
  assert.equal(byCallId.get("tc-write")?.isError, true, "write tool result must record block error");
  assert.equal(byCallId.get("tc-sort")?.isError, true, "sort -o bash result must record block error");
  assert.equal(byCallId.get("tc-conv-write")?.isError, true, "per-conv readOnly write must record block error");
});
