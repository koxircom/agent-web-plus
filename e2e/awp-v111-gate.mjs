import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.ok(existsSync(join(root, ".next/BUILD_ID")), "Missing .next/BUILD_ID — run npm run build first");

const jiti = createJiti(import.meta.url);
const { captureWorkspaceSnapshot } = await jiti.import(join(root, "lib/workspace-snapshot.ts"));

const tmpBase = process.platform === "linux" && tmpdir() === "/tmp" ? "/var/tmp" : tmpdir();
const tmpRoot = mkdtempSync(join(tmpBase, "awp-v111-gate-"));
const homeDir = join(tmpRoot, "home");
const agentDir = join(tmpRoot, "agent");
const projectDir = join(tmpRoot, "project");
const nonGitProjectDir = join(tmpRoot, "nongit-project");
const sessionsDir = join(agentDir, "sessions", "e2e-v111-git");
const nonGitSessionsDir = join(agentDir, "sessions", "e2e-v111-nongit");

console.log(`[v1.11.0 Gate] tmpRoot=${tmpRoot}`);

function git(args, envExtra = {}) {
  return execFileSync("git", args, {
    cwd: projectDir,
    env: { ...process.env, ...envExtra },
    encoding: "utf8",
  }).trim();
}

async function getFreePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((err) => (err ? reject(err) : resolve())));
  return port;
}

function isPidAlive(pid) {
  if (typeof pid !== "number" || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForCondition(fn, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(150);
  }
  throw new Error(lastError ? `${message}: ${lastError.message}` : message);
}

/**
 * Mock HTTP MCP server exposing 15 tools (> default defer threshold 12)
 * so Durable Sidecar enables deferred MCP loading + tool_search.
 */
async function startMockMcpServer() {
  const calls = [];
  const tools = [
    {
      name: "demo_echo_mcp",
      description: "Echo text through mock HTTP MCP server",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string", description: "Text to echo" } },
        required: ["text"],
      },
    },
    ...Array.from({ length: 14 }, (_, idx) => ({
      name: `demo_extra_tool_${String(idx + 1).padStart(2, "0")}`,
      description: `Synthetic deferred MCP tool #${idx + 1}`,
      inputSchema: {
        type: "object",
        properties: { value: { type: "string" } },
      },
    })),
  ];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname !== "/mcp") {
      res.writeHead(404).end("Not found");
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(200, { "Content-Type": "application/json", "mcp-session-id": "e2e-v111-mcp" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    calls.push({ method: payload.method, params: payload.params });

    const headers = {
      "Content-Type": "application/json",
      "mcp-session-id": "e2e-v111-mcp",
    };

    if (payload.method === "initialize") {
      res.writeHead(200, headers).end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "awp-v111-mock-mcp", version: "1.0.0" },
        },
      }));
      return;
    }

    if (payload.method === "notifications/initialized") {
      res.writeHead(202, headers).end("");
      return;
    }

    if (payload.method === "tools/list") {
      res.writeHead(200, headers).end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { tools },
      }));
      return;
    }

    if (payload.method === "tools/call") {
      const toolName = payload.params?.name;
      const inputText = String(payload.params?.arguments?.text ?? "");
      if (toolName === "demo_echo_mcp") {
        res.writeHead(200, headers).end(JSON.stringify({
          jsonrpc: "2.0",
          id: payload.id,
          result: { content: [{ type: "text", text: `MCP_ECHO_OK:${inputText}` }], isError: false },
        }));
        return;
      }
      res.writeHead(200, headers).end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      }));
      return;
    }

    res.writeHead(200, headers).end(JSON.stringify({
      jsonrpc: "2.0",
      id: payload.id ?? null,
      error: { code: -32601, message: `Unsupported method ${payload.method}` },
    }));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  return {
    port,
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * Local OpenAI-completions mock server supporting:
 * - Delayed streaming completions (`ZERO_INTERRUPT_E2E_OK`)
 * - Real OpenAI tool_calls for `swarm_post_message` and `swarm_spawn_worker`
 */
async function startMockOpenAiServer() {
  const requests = [];
  let inFlightZeroInterrupt = false;
  let zeroInterruptCount = 0;

  const sendSseCompletion = (res, { model, content, toolCalls }) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const baseChunk = {
      id: `chatcmpl-${Date.now()}`,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
    };
    if (toolCalls && toolCalls.length > 0) {
      res.write(`data: ${JSON.stringify({
        ...baseChunk,
        choices: [{ index: 0, delta: { role: "assistant", content: "", tool_calls: toolCalls }, finish_reason: null }],
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        ...baseChunk,
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      })}\n\n`);
    } else {
      res.write(`data: ${JSON.stringify({
        ...baseChunk,
        choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        ...baseChunk,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
      })}\n\n`);
    }
    res.write("data: [DONE]\n\n");
    res.end();
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (!url.pathname.endsWith("/chat/completions") || req.method !== "POST") {
      res.writeHead(404).end("Not found");
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const model = String(body.model || "faux-durable-1");
    const joinedText = messages
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")))
      .join("\n");
    const toolNames = (Array.isArray(body.tools) ? body.tools : [])
      .map((t) => t?.function?.name)
      .filter(Boolean);
    const hasToolResult = messages.some((m) => m.role === "tool");

    requests.push({ model, toolNames, hasToolResult, snippet: joinedText.slice(0, 200) });

    if (joinedText.includes("ZERO_INTERRUPT_TASK")) {
      inFlightZeroInterrupt = true;
      zeroInterruptCount += 1;
      await delay(4500);
      inFlightZeroInterrupt = false;
      if (body.stream === false) {
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          id: "chatcmpl-zero",
          object: "chat.completion",
          model,
          choices: [{ index: 0, message: { role: "assistant", content: "ZERO_INTERRUPT_E2E_OK" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }));
        return;
      }
      sendSseCompletion(res, { model, content: "ZERO_INTERRUPT_E2E_OK" });
      return;
    }

    if (
      !hasToolResult
      && toolNames.includes("swarm_post_message")
      && toolNames.includes("swarm_spawn_worker")
      && joinedText.includes("E2E_SPAWN_HELPER")
      && !joinedText.includes("Complete spawned helper subtask")
    ) {
      const toolCalls = [
        {
          index: 0,
          id: "call_swarm_post_1",
          type: "function",
          function: {
            name: "swarm_post_message",
            arguments: JSON.stringify({
              body: "AWP_V111_TOOL_POST_OK @all",
              kind: "status",
            }),
          },
        },
        {
          index: 1,
          id: "call_swarm_spawn_1",
          type: "function",
          function: {
            name: "swarm_spawn_worker",
            arguments: JSON.stringify({
              name: "helper-node",
              role: "helper",
              prompt: "Complete spawned helper subtask",
              isolation: "shared",
            }),
          },
        },
      ];
      sendSseCompletion(res, { model, toolCalls });
      return;
    }

    const replyText = joinedText.includes("Complete spawned helper subtask")
      ? "SWARM_SPAWNED_HELPER_OK"
      : joinedText.includes("E2E_SPAWN_HELPER")
        ? "SWARM_LEAD_TOOLS_DONE"
        : "AWP_V111_DURABLE_SWARM_OK";

    if (body.stream === false) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        id: "chatcmpl-ok",
        object: "chat.completion",
        model,
        choices: [{ index: 0, message: { role: "assistant", content: replyText }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }));
      return;
    }
    sendSseCompletion(res, { model, content: replyText });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    isZeroInterruptInFlight: () => inFlightZeroInterrupt,
    getZeroInterruptCount: () => zeroInterruptCount,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

const workerLogPath = join(tmpRoot, "durable-worker.log");
const workerLogStream = createWriteStream(workerLogPath, { flags: "a" });
const serverLogPath = join(tmpRoot, "next-server.log");
const serverLogStream = createWriteStream(serverLogPath, { flags: "a" });

let mcpServer;
let llmServer;
let externalWorker = null;
let server = null;
let browser = null;

async function startExternalDurableWorker({ useFauxProvider }) {
  const env = {
    ...process.env,
    HOME: homeDir,
    PI_CODING_AGENT_DIR: agentDir,
    PI_AGENT_DIR: agentDir,
    PI_WEB_DURABLE_DATA_DIR: agentDir,
    PI_WEB_DURABLE_TRANSPORT: "tcp",
    NEXT_TELEMETRY_DISABLED: "1",
    HISTFILE: "/dev/null",
    SHELL: "/bin/bash",
  };
  if (useFauxProvider) {
    env.PI_WEB_DURABLE_FAUX_PROVIDER = "1";
    env.PI_WEB_DURABLE_FAUX_DELAY_MS = "150";
  } else {
    delete env.PI_WEB_DURABLE_FAUX_PROVIDER;
    delete env.PI_WEB_DURABLE_FAUX_DELAY_MS;
  }

  const runtimeFile = join(agentDir, "durable", "worker-runtime.json");
  rmSync(runtimeFile, { force: true });

  const child = spawn(
    process.execPath,
    [join(root, "bin/awp-durable-worker.mjs"), "--data-dir", agentDir, "--transport", "tcp"],
    { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout.pipe(workerLogStream, { end: false });
  child.stderr.pipe(workerLogStream, { end: false });

  const runtime = await waitForCondition(async () => {
    if (child.exitCode !== null) {
      throw new Error(`awp-durable-worker exited prematurely with code ${child.exitCode}`);
    }
    if (!existsSync(runtimeFile)) return null;
    const desc = JSON.parse(readFileSync(runtimeFile, "utf8"));
    const host = desc?.host === "0.0.0.0" ? "127.0.0.1" : (desc?.host || "127.0.0.1");
    const baseUrl = desc?.url || (Number.isInteger(desc?.port) && desc.port > 0 ? `http://${host}:${desc.port}` : null);
    if (!baseUrl || !desc?.token) return null;
    const res = await fetch(`${baseUrl}/health`, {
      headers: { Authorization: `Bearer ${desc.token}` },
    }).catch(() => null);
    if (!res?.ok) return null;
    return desc;
  }, 20_000, "Timed out waiting for external awp-durable-worker readiness");

  return { child, pid: child.pid, runtime };
}

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await Promise.race([
    exited,
    delay(6_000).then(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      return exited;
    }),
  ]);
}

async function startNextServer(port) {
  const child = spawn(
    process.execPath,
    [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: root,
      env: {
        ...process.env,
        HOME: homeDir,
        PI_CODING_AGENT_DIR: agentDir,
        PI_AGENT_DIR: agentDir,
        PI_WEB_DURABLE_DATA_DIR: agentDir,
        PI_WEB_DURABLE_EXTERNAL: "1",
        PI_WEB_PASSWORD: "",
        PI_WEB_ALLOWED_ROOTS: `${projectDir},${nonGitProjectDir}`,
        NEXT_TELEMETRY_DISABLED: "1",
        HISTFILE: "/dev/null",
        SHELL: "/bin/bash",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout.pipe(serverLogStream, { end: false });
  child.stderr.pipe(serverLogStream, { end: false });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i += 1) {
    if (child.exitCode !== null) {
      throw new Error(`next start exited prematurely with code ${child.exitCode}`);
    }
    const res = await fetch(`${base}/api/sessions`).catch(() => null);
    if (res?.ok) return child;
    await delay(300);
  }
  throw new Error("Timed out waiting for next start readiness");
}

async function createSeedFiles(mcpUrl, llmBaseUrl) {
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
  mkdirSync(nonGitSessionsDir, { recursive: true });
  mkdirSync(join(agentDir, "skills", "e2e-v111-skill"), { recursive: true });
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(nonGitProjectDir, { recursive: true });

  writeFileSync(join(agentDir, "AGENTS.md"), "# E2E v1.11 Rules\nAWP_V111_AGENTS_SENTINEL\n");
  writeFileSync(join(agentDir, "APPEND_SYSTEM.md"), "# E2E v1.11 Append\nAWP_V111_APPEND_SENTINEL\n");
  writeFileSync(
    join(agentDir, "skills", "e2e-v111-skill", "SKILL.md"),
    "---\nname: e2e-v111-skill\ndescription: AWP v1.11.0 E2E skill\n---\n# e2e-v111-skill\n",
  );

  // Custom Pi extension bridging `custom_probe` tool
  writeFileSync(
    join(agentDir, "extensions", "custom-probe.ts"),
    [
      'import { Type } from "@sinclair/typebox";',
      "export default function (pi: any) {",
      "  pi.registerTool({",
      '    name: "custom_probe",',
      '    label: "Custom Probe",',
      '    description: "v1.11 E2E extension probe tool",',
      '    parameters: Type.Object({ input: Type.Optional(Type.String()) }),',
      "    async execute(_callId: string, params: { input?: string }) {",
      '      return { content: [{ type: "text", text: `CUSTOM_PROBE_OK:${params?.input ?? ""}` }], isError: false };',
      "    },",
      "  });",
      "}",
    ].join("\n") + "\n",
  );

  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          "faux-durable": {
            baseUrl: llmBaseUrl,
            apiKey: "faux-e2e-key",
            api: "openai-completions",
            models: [{ id: "faux-durable-1", name: "Faux Durable Test Model" }],
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "faux-durable", defaultModel: "faux-durable-1" }, null, 2),
  );
  writeFileSync(
    join(agentDir, "mcp.json"),
    JSON.stringify(
      {
        mcpServers: {
          demo: {
            type: "http",
            url: mcpUrl,
            prefix: "",
          },
        },
      },
      null,
      2,
    ),
  );

  // Seed Git repo in projectDir with 1 file having two far-apart modified hunks for Scenario 4
  git(["init", "-b", "main"]);
  git(["config", "user.name", "AWP E2E"]);
  git(["config", "user.email", "e2e@awp.invalid"]);
  writeFileSync(join(projectDir, "README.md"), "AWP v1.11.0 E2E Git workspace\n");

  const baseLines = Array.from({ length: 40 }, (_, i) => `export const line_${i + 1} = ${i + 1};`);
  writeFileSync(join(projectDir, "diff-target.ts"), baseLines.join("\n") + "\n");
  git(["add", "-A"]);
  git(["commit", "-m", "chore: initial v111 repo"]);

  // Modify line 3 (Hunk #0) and line 36 (Hunk #1)
  const modifiedLines = [...baseLines];
  modifiedLines[2] = "export const line_3 = 300; // HUNK_ZERO_MOD";
  modifiedLines[35] = "export const line_36 = 3600; // HUNK_ONE_MOD";
  writeFileSync(join(projectDir, "diff-target.ts"), modifiedLines.join("\n") + "\n");

  // Seed non-Git workspace snapshots for Scenario 3
  const ngEnv = { ...process.env, HOME: homeDir, PI_CODING_AGENT_DIR: agentDir, PI_AGENT_DIR: agentDir };
  writeFileSync(join(nonGitProjectDir, "alpha.txt"), "NONGIT_ALPHA_V1\n");
  const snap1 = await captureWorkspaceSnapshot({
    cwd: nonGitProjectDir,
    sessionId: "e2e-nongit-cp-session",
    turnId: "turn-1",
    summary: "Non-git Turn 1 snapshot",
    leafEntryId: "ng-a1",
    userEntryId: "ng-u1",
    env: ngEnv,
  });
  assert.equal(snap1.captured, true, "Non-git snapshot 1 must be captured");

  writeFileSync(join(nonGitProjectDir, "alpha.txt"), "NONGIT_ALPHA_V2\n");
  writeFileSync(join(nonGitProjectDir, "beta.txt"), "NONGIT_BETA_V2\n");
  const snap2 = await captureWorkspaceSnapshot({
    cwd: nonGitProjectDir,
    sessionId: "e2e-nongit-cp-session",
    turnId: "turn-2",
    summary: "Non-git Turn 2 snapshot",
    leafEntryId: "ng-a2",
    userEntryId: "ng-u2",
    env: ngEnv,
  });
  assert.equal(snap2.captured, true, "Non-git snapshot 2 must be captured");

  const zeroUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };

  const writeSessionFile = (dir, id, cwd, name, turns) => {
    const baseTs = "2026-11-29T11:00:00.000Z";
    const rows = [
      { type: "session", version: 3, id, timestamp: baseTs, cwd },
      { type: "session_info", id: "name", parentId: null, timestamp: baseTs, name },
      { type: "model_change", id: "mc1", parentId: "name", timestamp: baseTs, provider: "faux-durable", modelId: "faux-durable-1" },
    ];
    let parentId = "mc1";
    for (const turn of turns) {
      rows.push({
        type: "message",
        id: turn.userId,
        parentId,
        timestamp: turn.ts,
        message: { role: "user", content: turn.userText },
      });
      rows.push({
        type: "message",
        id: turn.assistantId,
        parentId: turn.userId,
        timestamp: turn.ts,
        message: { role: "assistant", content: [{ type: "text", text: turn.assistantText }], usage: zeroUsage },
      });
      parentId = turn.assistantId;
    }
    writeFileSync(join(dir, `${id}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  };

  writeSessionFile(sessionsDir, "e2e-v111-main", projectDir, "AWP v1.11 Main E2E", [
    { userId: "m1", assistantId: "m2", ts: "2026-11-29T11:00:05.000Z", userText: "Baseline prompt", assistantText: "E2E v1.11 baseline ready" },
  ]);

  writeSessionFile(sessionsDir, "e2e-v111-restart", projectDir, "AWP v1.11 Zero-Interrupt Restart", [
    { userId: "r1", assistantId: "r2", ts: "2026-11-29T11:01:00.000Z", userText: "Init restart session", assistantText: "Restart session ready" },
  ]);

  writeSessionFile(nonGitSessionsDir, "e2e-nongit-cp-session", nonGitProjectDir, "AWP v1.11 Non-Git Snapshot", [
    { userId: "ng-u1", assistantId: "ng-a1", ts: "2026-11-29T11:02:00.000Z", userText: "Non-git Turn 1", assistantText: "NONGIT_TURN1_MSG" },
    { userId: "ng-u2", assistantId: "ng-a2", ts: "2026-11-29T11:02:10.000Z", userText: "Non-git Turn 2", assistantText: "NONGIT_TURN2_MSG" },
  ]);
}

async function openContext(b, origin) {
  const context = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addInitScript(() => {
    localStorage.setItem("pi-locale", "zh-CN");
    localStorage.setItem("pi-theme", "dark");
    localStorage.setItem("pi-web:file-explorer:visible", "true");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const pageErrors = [];
  const http5xx = [];
  const apiErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("response", (res) => {
    const status = res.status();
    const urlObj = new URL(res.url());
    if (status >= 500) {
      const isExpectedProofNoAuth = status === 503 && urlObj.pathname.endsWith("/proof");
      if (!isExpectedProofNoAuth) {
        http5xx.push(`${status} ${res.url()}`);
      }
      return;
    }
    if (status >= 400 && urlObj.pathname.startsWith("/api/")) {
      const isExpectedCasOrSync409 =
        status === 409
        && (urlObj.pathname === "/api/enhancement-state" || urlObj.pathname.startsWith("/api/sessions/"));
      if (!isExpectedCasOrSync409) {
        apiErrors.push(`${status} ${res.url()}`);
      }
    }
  });
  return { context, page, pageErrors, http5xx, apiErrors, origin };
}

async function waitEnhancementsReady(page) {
  await page.waitForFunction(() => Boolean(window.__PI_WEB_STANDALONE_VERSION__), {}, { timeout: 25_000 });
}

function assertCleanPage(pageErrors, http5xx, apiErrors, label) {
  assert.deepEqual(pageErrors, [], `${label}: unexpected pageerror: ${pageErrors.join(" | ")}`);
  assert.deepEqual(http5xx, [], `${label}: unexpected 5xx response: ${http5xx.join(" | ")}`);
  assert.deepEqual(apiErrors, [], `${label}: unexpected 4xx API response: ${apiErrors.join(" | ")}`);
}

try {
  mcpServer = await startMockMcpServer();
  llmServer = await startMockOpenAiServer();
  await createSeedFiles(mcpServer.url, llmServer.baseUrl);

  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;

  // -------------------------------------------------------------------------
  // Scenario 1: External Sidecar + /durable status --verbose (deferred MCP + custom_probe)
  // -------------------------------------------------------------------------
  console.log("[Scenario 1] External Sidecar + /durable status --verbose...");
  externalWorker = await startExternalDurableWorker({ useFauxProvider: true });
  const scenario1WorkerPid = externalWorker.pid;
  assert.ok(isPidAlive(scenario1WorkerPid), "External durable worker PID must be alive");

  server = await startNextServer(port);
  browser = await chromium.launch();
  const { context, page, pageErrors, http5xx, apiErrors } = await openContext(browser, base);

  await page.goto(`${base}/?session=e2e-v111-main`, { waitUntil: "domcontentloaded" });
  await page.getByText("E2E v1.11 baseline ready").waitFor();
  await waitEnhancementsReady(page);

  const durableApiRes = await page.request.get(`${base}/api/durable?sessionId=e2e-v111-main`);
  assert.ok(durableApiRes.ok(), `GET /api/durable failed: ${durableApiRes.status()}`);
  const durableApiJson = await durableApiRes.json();
  assert.equal(durableApiJson.worker?.running, true);
  assert.equal(durableApiJson.worker?.healthy, true);
  assert.equal(durableApiJson.worker?.pid, scenario1WorkerPid, "Web must connect to pre-started external worker PID");
  assert.ok((durableApiJson.capabilities?.extensionToolCount ?? 0) >= 1, "Must load custom_probe extension tool");
  assert.ok((durableApiJson.capabilities?.deferredToolCount ?? 0) >= 15, "Must defer >=15 MCP tools");
  assert.equal(durableApiJson.capabilities?.toolSearchEnabled, true, "Must enable tool_search");

  const composer = page.locator("textarea.chat-input-textarea");
  await composer.click();
  await composer.fill("/durable status --verbose");
  await composer.press("Enter");

  await page.getByText("独立侧车容器 (External)").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByText(/扩展\s+1\s+个\s+\(1\s+工具\)/).waitFor({ state: "visible", timeout: 15_000 });
  await page.getByText(/按需延迟\s+15\s+个\s+\(tool_search 已启用\)/).waitFor({ state: "visible", timeout: 15_000 });
  await page.getByText(/custom_probe|custom-probe/).first().waitFor({ state: "visible", timeout: 15_000 });
  assertCleanPage(pageErrors, http5xx, apiErrors, "Scenario 1");
  console.log("[Scenario 1] PASSED");

  // -------------------------------------------------------------------------
  // Scenario 2: Zero-Interruption Web Restart (kill & restart ONLY next start)
  // -------------------------------------------------------------------------
  console.log("[Scenario 2] Zero-interruption Web restart while external Sidecar executes...");
  await stopChildProcess(externalWorker.child);
  externalWorker = await startExternalDurableWorker({ useFauxProvider: false });
  const persistedWorkerPid = externalWorker.pid;
  assert.ok(isPidAlive(persistedWorkerPid), "Scenario 2 external worker PID must be alive");

  await page.goto(`${base}/?session=e2e-v111-restart`, { waitUntil: "domcontentloaded" });
  await page.getByText("Restart session ready").waitFor();
  await waitEnhancementsReady(page);

  await composer.click();
  await composer.fill("/durable ZERO_INTERRUPT_TASK run 4.5s delayed job");
  await composer.press("Enter");

  await waitForCondition(
    () => llmServer.isZeroInterruptInFlight() && llmServer.getZeroInterruptCount() >= 1,
    15_000,
    "Mock LLM did not receive in-flight ZERO_INTERRUPT_TASK request",
  );
  assert.ok(isPidAlive(persistedWorkerPid), "External worker must be alive before killing Web");

  // Kill ONLY next start while the durable task is still executing in the external worker
  await stopChildProcess(server);
  server = null;
  assert.ok(isPidAlive(persistedWorkerPid), "External worker PID MUST stay alive after killing Web");

  // Start a fresh next start process on the same port and reload the browser page
  server = await startNextServer(port);
  assert.ok(isPidAlive(persistedWorkerPid), "External worker PID MUST remain unchanged after Web restart");

  await page.reload({ waitUntil: "domcontentloaded" });
  await waitEnhancementsReady(page);

  await page.getByText("ZERO_INTERRUPT_E2E_OK", { exact: true }).waitFor({ state: "visible", timeout: 25_000 });
  assert.equal(await page.getByText("待核实的提交").count(), 0, "No stale '待核实的提交' should remain after reconnect");

  await waitForCondition(() => {
    const content = readFileSync(join(sessionsDir, "e2e-v111-restart.jsonl"), "utf8");
    return content.includes("ZERO_INTERRUPT_E2E_OK") && content.includes("awp-durable-sync");
  }, 15_000, "Restarted Web did not reconcile ZERO_INTERRUPT_E2E_OK and awp-durable-sync into JSONL");

  assertCleanPage(pageErrors, http5xx, apiErrors, "Scenario 2");
  console.log("[Scenario 2] PASSED");

  // -------------------------------------------------------------------------
  // Scenario 3: Non-Git workspace lightweight atomic snapshot & joint rollback
  // -------------------------------------------------------------------------
  console.log("[Scenario 3] Non-Git workspace snapshot & atomic joint rollback + undo...");
  await page.goto(`${base}/?session=e2e-nongit-cp-session`, { waitUntil: "domcontentloaded" });
  await page.getByText("NONGIT_TURN1_MSG").waitFor({ state: "visible" });
  await page.getByText("NONGIT_TURN2_MSG").waitFor({ state: "visible" });
  assert.equal(existsSync(join(nonGitProjectDir, ".git")), false, "Workspace must NOT contain .git");
  assert.equal(readFileSync(join(nonGitProjectDir, "alpha.txt"), "utf8"), "NONGIT_ALPHA_V2\n");
  assert.equal(existsSync(join(nonGitProjectDir, "beta.txt")), true);

  {
    const directCp = page.locator('[data-checkpoint-trigger="true"]:visible');
    if ((await directCp.count()) > 0) {
      await directCp.first().click();
    } else {
      await page.locator('[data-topbar-overflow-trigger="true"]').click();
      await page.locator('[data-topbar-overflow-menu="true"] [data-topbar-panel-trigger="checkpoints"]').click();
    }
  }
  const cpModal = page.locator('[data-checkpoint-modal="true"]');
  await cpModal.waitFor({ state: "visible" });
  await cpModal.getByText("目录快照（非 Git）").first().waitFor({ state: "visible" });

  const turn1Snap = cpModal.locator('[data-checkpoint-item="true"]', { hasText: "Non-git Turn 1 snapshot" });
  await turn1Snap.waitFor({ state: "visible" });
  await turn1Snap.locator('[data-checkpoint-action-group="row"] button').click();

  const confirmCard = cpModal.locator('[data-checkpoint-confirm="true"]');
  await confirmCard.waitFor({ state: "visible" });
  assert.equal(await confirmCard.locator('input[name="cp-rollback-mode"][value="atomic"]').isChecked(), true);
  await confirmCard.locator(".cp-confirm-actions button.cp-btn-danger").click();

  const restoredBanner = cpModal.locator('[data-checkpoint-restored-banner="true"]');
  await restoredBanner.waitFor({ state: "visible", timeout: 15_000 });

  assert.equal(readFileSync(join(nonGitProjectDir, "alpha.txt"), "utf8"), "NONGIT_ALPHA_V1\n", "alpha.txt must revert to V1");
  assert.equal(existsSync(join(nonGitProjectDir, "beta.txt")), false, "beta.txt must be removed on rollback to Turn 1");
  await page.getByText("NONGIT_TURN1_MSG").waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.body.innerText.includes("NONGIT_TURN2_MSG"), {}, { timeout: 15_000 });

  const undoBtn = restoredBanner.locator('[data-checkpoint-action-group="restored"] button');
  await undoBtn.click();
  await undoBtn.waitFor({ state: "hidden", timeout: 15_000 });

  assert.equal(readFileSync(join(nonGitProjectDir, "alpha.txt"), "utf8"), "NONGIT_ALPHA_V2\n", "alpha.txt must restore to V2 after undo");
  assert.equal(readFileSync(join(nonGitProjectDir, "beta.txt"), "utf8"), "NONGIT_BETA_V2\n", "beta.txt must restore after undo");
  await page.getByText("NONGIT_TURN2_MSG").waitFor({ state: "visible", timeout: 15_000 });

  await cpModal.getByRole("button", { name: "关闭" }).first().click().catch(async () => {
    await page.keyboard.press("Escape");
  });
  await cpModal.waitFor({ state: "hidden" });
  assertCleanPage(pageErrors, http5xx, apiErrors, "Scenario 3");
  console.log("[Scenario 3] PASSED");

  // -------------------------------------------------------------------------
  // Scenario 4: Diff inline review annotations + Hunk-level reject
  // -------------------------------------------------------------------------
  console.log("[Scenario 4] Diff inline review comments & Hunk-level reject...");
  await page.goto(`${base}/?session=e2e-v111-main`, { waitUntil: "domcontentloaded" });
  await page.getByText("E2E v1.11 baseline ready").waitFor();
  await waitEnhancementsReady(page);

  const revealSidebar = page.getByRole("button", { name: "显示侧边栏", exact: true });
  if (await revealSidebar.isVisible()) await revealSidebar.click();

  const changesBtn = page.locator('button[title*="个变更文件"]');
  await changesBtn.waitFor({ state: "visible", timeout: 15_000 });
  if ((await changesBtn.getAttribute("aria-pressed")) !== "true") {
    await changesBtn.click();
  }

  const diffTargetRow = page.locator('[data-file-open="true"]', { hasText: "diff-target.ts" }).first();
  await diffTargetRow.waitFor({ state: "visible", timeout: 15_000 });
  await diffTargetRow.click();

  const hunk0 = page.locator('[data-diff-hunk-index="0"]');
  const hunk1 = page.locator('[data-diff-hunk-index="1"]');
  await hunk0.waitFor({ state: "visible", timeout: 15_000 });
  await hunk1.waitFor({ state: "visible", timeout: 15_000 });

  // Add inline review comment on Hunk #0 modified line
  const commentTrigger = page.locator('[data-diff-comment-trigger="true"]').first();
  await commentTrigger.click();
  const commentEditor = page.locator('[data-diff-comment-editor="true"]');
  await commentEditor.waitFor({ state: "visible" });
  await commentEditor.locator("textarea").fill("请保持常量命名并补充注释");
  await commentEditor.getByRole("button", { name: "保存批注", exact: true }).click();

  const reviewBar = page.locator('[data-diff-review-bar="true"]');
  await reviewBar.waitFor({ state: "visible" });
  await reviewBar.getByText("已添加 1 条批注").waitFor({ state: "visible" });

  await reviewBar.getByRole("button", { name: "插入到输入框", exact: true }).click();
  const composerValue = await composer.inputValue();
  assert.ok(composerValue.includes("diff-target.ts"), `Expected composer value to include diff-target.ts, got: ${composerValue}`);
  assert.ok(/:(?:旧版 )?L\d+/.test(composerValue), `Expected composer value to include line number, got: ${composerValue}`);
  assert.ok(composerValue.includes("请保持常量命名并补充注释"), `Expected composer value to include comment text, got: ${composerValue}`);

  // Reject Hunk #1 and verify only Hunk #1 is reverted on disk while Hunk #0 remains
  const hunk1RejectResp = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/git/hunk" && res.request().method() === "POST",
    { timeout: 15_000 },
  );
  await page.locator('[data-diff-hunk-reject="1"]').click();
  const hunkResp = await hunk1RejectResp;
  assert.ok(hunkResp.ok(), `POST /api/git/hunk failed: ${hunkResp.status()}`);
  await hunk1.waitFor({ state: "hidden", timeout: 15_000 });
  await hunk0.waitFor({ state: "visible" });

  const diskDiffTarget = readFileSync(join(projectDir, "diff-target.ts"), "utf8");
  assert.ok(diskDiffTarget.includes("HUNK_ZERO_MOD"), "Hunk #0 modification must remain on disk");
  assert.ok(!diskDiffTarget.includes("HUNK_ONE_MOD"), "Hunk #1 modification must be reverted on disk");
  assert.ok(diskDiffTarget.includes("export const line_36 = 36;"), "Line 36 must revert to original committed content");

  await composer.fill("");
  assertCleanPage(pageErrors, http5xx, apiErrors, "Scenario 4");
  console.log("[Scenario 4] PASSED");

  // -------------------------------------------------------------------------
  // Scenario 5: Swarm --durable backend + dynamic collaboration tools & cleanup
  // -------------------------------------------------------------------------
  console.log("[Scenario 5] Swarm --durable backend & dynamic collaboration UI/tools...");
  await composer.fill("/swarm");
  await composer.press("Enter");
  const swarmPanel = page.locator('[data-swarm-panel="true"]');
  await swarmPanel.waitFor({ state: "visible" });

  const createForm = swarmPanel.locator('[data-swarm-create-form="true"]');
  if (!(await createForm.isVisible())) {
    await swarmPanel.locator('[data-swarm-action="toggle-create"]').click();
  }
  await createForm.waitFor({ state: "visible" });
  const advToggle = createForm.locator('[data-swarm-action="toggle-create-advanced"]');
  if ((await advToggle.count()) > 0 && (await advToggle.getAttribute("aria-expanded")) !== "true") {
    await advToggle.click();
  }
  await createForm.locator('[data-swarm-create-advanced="true"]').waitFor({ state: "visible" });

  const durableToggle = createForm.locator('[data-swarm-durable-toggle="true"]');
  await durableToggle.waitFor({ state: "visible" });
  assert.equal(await durableToggle.isEnabled(), true, "Swarm durable toggle must be enabled");
  await durableToggle.check();
  assert.equal(await durableToggle.isChecked(), true, "Swarm durable toggle must check ON");

  await createForm.locator('input[type="text"]').first().fill("AWP_V111_DURABLE_SWARM");
  await createForm.locator("textarea").first().fill("Verify --durable Swarm backend execution");
  await createForm.locator(".swarm-draft-worker-item input[type='text']").nth(2).fill("Run durable worker task");

  const createDurableRespPromise = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/swarm" && res.request().method() === "POST",
    { timeout: 15_000 },
  );
  await createForm.locator('[data-swarm-action="submit-create"]').click();
  const createDurableResp = await createDurableRespPromise;
  assert.equal(createDurableResp.status(), 201, "POST /api/swarm (durable) must return 201");
  const durableSwarmData = await createDurableResp.json();
  const durableSwarmId = durableSwarmData.swarm?.id;
  assert.ok(durableSwarmId, "Durable swarm must return an id");
  assert.equal(durableSwarmData.swarm?.executionBackend, "durable");

  await swarmPanel.locator('[data-swarm-board-backend="durable"]').waitFor({ state: "visible", timeout: 15_000 });
  await swarmPanel.locator('[data-swarm-worker-backend="durable"]').first().waitFor({ state: "visible", timeout: 15_000 });
  await swarmPanel.locator('[data-swarm-durable-conv]').first().waitFor({ state: "visible", timeout: 20_000 });

  await waitForCondition(async () => {
    const r = await page.request.get(`${base}/api/swarm/${encodeURIComponent(durableSwarmId)}`);
    if (!r.ok()) return false;
    const payload = await r.json();
    return payload.swarm?.status === "completed";
  }, 25_000, "Durable Swarm board did not converge to completed");

  // Verify real dynamic worker collaboration tools (`swarm_post_message` + `swarm_spawn_worker`) via /swarm
  await swarmPanel.locator('[data-swarm-action="close"]').click();
  await swarmPanel.waitFor({ state: "hidden" });

  await composer.fill('/swarm --isolation shared --workers "lead" E2E_SPAWN_HELPER');
  await composer.press("Enter");
  await delay(300);

  if (!(await swarmPanel.isVisible())) {
    await composer.fill("/swarm");
    await composer.press("Enter");
    await swarmPanel.waitFor({ state: "visible", timeout: 15_000 });
  }

  const boardsListRes = await waitForCondition(async () => {
    const r = await page.request.get(`${base}/api/swarm`);
    if (!r.ok()) return null;
    const json = await r.json();
    const found = (json.swarms ?? []).find((b) =>
      String(b.title || b.goal || "").includes("E2E_SPAWN_HELPER"),
    );
    return found ? { json, found } : null;
  }, 15_000, "Slash /swarm board did not appear in GET /api/swarm");
  const spawnedBoard = boardsListRes.found;

  await swarmPanel.locator("select.swarm-board-select").selectOption(spawnedBoard.id).catch(() => {});
  const msgToggle = swarmPanel.locator('[data-swarm-action="toggle-messages"]');
  await msgToggle.waitFor({ state: "visible", timeout: 25_000 });
  if ((await msgToggle.getAttribute("aria-expanded")) !== "true") {
    await msgToggle.click();
  }
  await swarmPanel.getByText("AWP_V111_TOOL_POST_OK").first().waitFor({ state: "visible", timeout: 25_000 });
  await swarmPanel.locator('[data-swarm-worker="helper-node"]').waitFor({ state: "visible", timeout: 25_000 });
  await swarmPanel.locator('[data-swarm-spawned-by]').first().waitFor({ state: "visible", timeout: 25_000 });

  await waitForCondition(async () => {
    const r = await page.request.get(`${base}/api/swarm/${encodeURIComponent(spawnedBoard.id)}`);
    if (!r.ok()) return false;
    const payload = await r.json();
    const helper = payload.swarm?.workers?.find((w) => w.name === "helper-node");
    return payload.swarm?.status === "completed" && helper?.status === "done";
  }, 25_000, "Dynamic spawned Swarm board did not converge to completed");

  // Verify cleanup/delete convergence of Swarm boards
  for (const boardId of [durableSwarmId, spawnedBoard.id]) {
    const delRes = await page.request.delete(`${base}/api/swarm/${encodeURIComponent(boardId)}`);
    assert.ok(delRes.ok(), `DELETE /api/swarm/${boardId} failed: ${delRes.status()}`);
  }
  await swarmPanel.locator('[data-swarm-action="close"]').click();
  await swarmPanel.waitFor({ state: "hidden" });

  assertCleanPage(pageErrors, http5xx, apiErrors, "Scenario 5");
  console.log("[Scenario 5] PASSED");

  await context.close();
  console.log(JSON.stringify({ status: "PASSED", scenarios: 5, pageErrors: 0, http5xx: 0, apiErrors: 0 }));
} catch (error) {
  const activePage = browser?.contexts().flatMap((c) => c.pages()).at(-1);
  if (activePage) {
    const failDir = join(root, "test-results", "awp-v111-gate");
    mkdirSync(failDir, { recursive: true });
    await activePage.screenshot({ path: join(failDir, "failure.png") }).catch(() => {});
    writeFileSync(join(failDir, "failure-dom.txt"), await activePage.locator("body").innerText().catch(() => ""));
    if (existsSync(serverLogPath)) {
      writeFileSync(join(failDir, "server.log"), readFileSync(serverLogPath, "utf8"));
    }
    if (existsSync(workerLogPath)) {
      writeFileSync(join(failDir, "worker.log"), readFileSync(workerLogPath, "utf8"));
    }
    console.error(`[v1.11.0 Gate] Failure artifacts saved to ${failDir}`);
  }
  throw error;
} finally {
  await browser?.close().catch(() => {});
  await stopChildProcess(server).catch(() => {});
  await stopChildProcess(externalWorker?.child).catch(() => {});
  await mcpServer?.close().catch(() => {});
  await llmServer?.close().catch(() => {});
  serverLogStream.end();
  workerLogStream.end();
  rmSync(tmpRoot, { recursive: true, force: true });
}

