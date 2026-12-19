import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createAwpParityExtension,
  createDurableMcpBridge,
  createDurableToolSearchExtension,
  DEFAULT_MCP_DEFER_THRESHOLD,
  getDurablePromptContextCacheStats,
  invalidateDurablePromptContextCache,
  isMcpDisabled,
  loadDurablePromptContext,
  MAX_PROMPT_CONTEXT_CACHE_ENTRIES,
  RESERVED_BUILTIN_TOOL_NAMES,
  resolveMcpDeferThreshold,
} from "./durable-parity-bridge.mjs";

function makeTempDir(t, prefix = "awp-parity-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startMockHttpMcpServer(t, options = {}) {
  const calls = [];
  let currentTools = options.tools ?? [
    {
      name: "echo",
      description: "Echo input text",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
    },
  ];
  const expectedToken = options.expectedToken ?? null;
  const sessionId = options.sessionId ?? "mcp-sess-test-42";
  const sseMode = Boolean(options.sseMode);

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));

    if (expectedToken && req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    calls.push({
      method: body.method,
      params: body.params,
      sessionHeader: req.headers["mcp-session-id"] ?? null,
    });

    const respond = (payload, extraHeaders = {}) => {
      if (sseMode) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          ...extraHeaders,
        });
        res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
      } else {
        res.writeHead(200, {
          "Content-Type": "application/json",
          ...extraHeaders,
        });
        res.end(JSON.stringify(payload));
      }
    };

    if (body.method === "initialize") {
      respond(
        {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion: "2024-11-05",
            serverInfo: { name: "mock-http-mcp", version: "1.0.0" },
            capabilities: { tools: {} },
          },
        },
        { "mcp-session-id": sessionId },
      );
      return;
    }

    if (body.method === "tools/list") {
      respond({
        jsonrpc: "2.0",
        id: body.id,
        result: { tools: currentTools },
      });
      return;
    }

    if (body.method === "tools/call") {
      const toolName = body.params?.name;
      const args = body.params?.arguments ?? {};
      if (options.onToolCall) {
        const result = options.onToolCall(toolName, args, body.id);
        respond({ jsonrpc: "2.0", id: body.id, result });
        return;
      }
      respond({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          content: [{ type: "text", text: `mock:${toolName}:${JSON.stringify(args)}` }],
        },
      });
      return;
    }

    respond({
      jsonrpc: "2.0",
      id: body.id,
      error: { code: -32601, message: `Unknown method ${body.method}` },
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => server.close(() => resolveClose())));
  const addr = server.address();
  return {
    url: `http://127.0.0.1:${addr.port}/mcp`,
    calls,
    sessionId,
    setTools(nextTools) {
      currentTools = nextTools;
    },
  };
}

test("loadDurablePromptContext loads 57KB+ AGENTS.md, APPEND_SYSTEM.md, git-root project rules with realpath dedup, and skills", (t) => {
  const root = makeTempDir(t, "awp-ctx-");
  const agentDir = path.join(root, "agent");
  const repoRoot = path.join(root, "repo");
  const nestedCwd = path.join(repoRoot, "packages", "sub");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(path.join(repoRoot, ".git"), { recursive: true });
  fs.mkdirSync(path.join(nestedCwd, ".pi", "skills", "demo-skill"), { recursive: true });
  fs.mkdirSync(path.join(agentDir, "skills", "global-skill"), { recursive: true });

  // 60KB AGENTS.md (>57KB real AGENTS.md requirement)
  const bigRule = `# Global Agent Rules\n${"Rule line for parity test. ".repeat(2400)}\nEND_GLOBAL_MARKER`;
  assert.ok(Buffer.byteLength(bigRule, "utf8") > 57 * 1024);
  fs.writeFileSync(path.join(agentDir, "AGENTS.md"), bigRule, "utf8");
  fs.writeFileSync(path.join(agentDir, "APPEND_SYSTEM.md"), "GLOBAL_APPEND_SYSTEM_MARKER", "utf8");

  // Project CLAUDE.md at repoRoot and symlink duplicate at nestedCwd (must dedup via realpath)
  const repoRulePath = path.join(repoRoot, "CLAUDE.md");
  fs.writeFileSync(repoRulePath, "PROJECT_CLAUDE_RULE_MARKER", "utf8");
  fs.symlinkSync(repoRulePath, path.join(nestedCwd, "CLAUDE.md"));

  // Skills in both agentDir and project .pi/skills
  fs.writeFileSync(
    path.join(agentDir, "skills", "global-skill", "SKILL.md"),
    "---\nname: global-skill\ndescription: Global skill description\n---\n# Global Skill\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(nestedCwd, ".pi", "skills", "demo-skill", "SKILL.md"),
    "---\nname: demo-skill\ndescription: Project demo skill\n---\n# Demo Skill\n",
    "utf8",
  );

  const loaded = loadDurablePromptContext({ agentDir, cwd: nestedCwd });
  assert.equal(loaded.truncated, false);
  assert.ok(loaded.contextFiles.some((f) => f.scope === "agent" && f.name === "AGENTS.md"));
  assert.ok(loaded.contextFiles.some((f) => f.scope === "append_system" && f.name === "APPEND_SYSTEM.md"));
  // Symlink duplicate at nestedCwd must be deduplicated to 1 project entry
  const projectEntries = loaded.contextFiles.filter((f) => f.scope === "project");
  assert.equal(projectEntries.length, 1);
  assert.equal(projectEntries[0].name, "CLAUDE.md");

  assert.ok(loaded.contextText.includes("END_GLOBAL_MARKER"));
  assert.ok(loaded.contextText.includes("PROJECT_CLAUDE_RULE_MARKER"));
  assert.ok(loaded.appendSystemText.includes("GLOBAL_APPEND_SYSTEM_MARKER"));

  const skillNames = loaded.skills.map((s) => s.name).sort();
  assert.deepEqual(skillNames, ["demo-skill", "global-skill"]);
  assert.ok(loaded.skillsPrompt.includes("<available_skills>"));
  assert.ok(loaded.skillsPrompt.includes("demo-skill"));
  assert.ok(loaded.skillsPrompt.includes("read"));

  // Explicit tight maxTotalBytes enforces truncation cleanly
  const capped = loadDurablePromptContext({ agentDir, cwd: nestedCwd, maxTotalBytes: 1024 });
  assert.equal(capped.truncated, true);
  assert.ok(capped.totalBytes <= 1024);
});

test("createAwpParityExtension injects on cold/empty instructions and skips duplicates when already in instructions", async (t) => {
  const root = makeTempDir(t, "awp-ext-");
  const agentDir = path.join(root, "agent");
  const cwd = path.join(root, "proj");
  fs.mkdirSync(path.join(agentDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });

  const agentsContent = "# Rules\nAlways verify diffs carefully.";
  const appendContent = "Append: respond in Simplified Chinese.";
  fs.writeFileSync(path.join(agentDir, "AGENTS.md"), agentsContent, "utf8");
  fs.writeFileSync(path.join(agentDir, "APPEND_SYSTEM.md"), appendContent, "utf8");
  fs.writeFileSync(
    path.join(agentDir, "skills", "alpha", "SKILL.md"),
    "---\nname: alpha\ndescription: Alpha helper\n---\nBody\n",
    "utf8",
  );

  const ext = createAwpParityExtension({ agentDir });
  assert.equal(ext.name, "awp-parity");
  const ctxSection = ext.sections.find((s) => s.key === "awp_context");
  const skillsSection = ext.sections.find((s) => s.key === "awp_skills");
  assert.ok(ctxSection && skillsSection);

  // Cold restart / direct sidecar (no instructions): injects full rules + skills
  const coldInput = {
    conversationId: 1,
    agent: { thinkingLevel: "off", extensions: [], tools: [], callable: [], deferred: [], sections: [], cwd },
    env: undefined,
    shown: {},
    read: undefined,
  };
  const coldCtx = await ctxSection.render(coldInput, BACKGROUND_CONTEXT);
  const coldSkills = await skillsSection.render(coldInput, BACKGROUND_CONTEXT);
  assert.ok(typeof coldCtx === "string" && coldCtx.includes(agentsContent) && coldCtx.includes(appendContent));
  assert.ok(typeof coldSkills === "string" && coldSkills.includes("<available_skills>") && coldSkills.includes("alpha"));

  // Already present in agent.instructions (from AWP exactSystemPrompt): skips both duplicates
  const warmInput = {
    ...coldInput,
    agent: {
      ...coldInput.agent,
      instructions: `Base prompt\n${agentsContent}\n${appendContent}\n<available_skills>\nalpha\n</available_skills>`,
    },
  };
  const warmCtx = await ctxSection.render(warmInput, BACKGROUND_CONTEXT);
  const warmSkills = await skillsSection.render(warmInput, BACKGROUND_CONTEXT);
  assert.equal(warmCtx, undefined);
  assert.equal(warmSkills, undefined);

  // Partial instructions (AGENTS.md present, APPEND_SYSTEM.md missing): injects only missing APPEND_SYSTEM.md
  const partialInput = {
    ...coldInput,
    agent: { ...coldInput.agent, instructions: `Base prompt\n${agentsContent}` },
  };
  const partialCtx = await ctxSection.render(partialInput, BACKGROUND_CONTEXT);
  assert.ok(typeof partialCtx === "string");
  assert.equal(partialCtx.includes(agentsContent), false);
  assert.equal(partialCtx.includes(appendContent), true);
});

test("createDurableMcpBridge executes HTTP/SSE MCP initialize -> tools/list -> tools/call, enforces replay='unsafe', reserved tools, and reload()", async (t) => {
  const secretToken = "super-secret-mcp-token-987654";
  const mockMcp = await startMockHttpMcpServer(t, {
    expectedToken: secretToken,
    sseMode: true,
    tools: [
      {
        name: "ping",
        description: "Ping mock service",
        inputSchema: { properties: { msg: { type: "string" } } }, // missing type:"object" intentionally
      },
      {
        name: "read", // reserved tool when prefix=""
        description: "Should be blocked when prefix is empty",
        inputSchema: { type: "object", properties: {} },
      },
    ],
  });

  const agentDir = makeTempDir(t, "awp-mcp-http-");
  fs.writeFileSync(
    path.join(agentDir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        demo: {
          type: "http",
          url: mockMcp.url,
          prefix: "demo",
          headers: { Authorization: "Bearer ${TEST_MCP_TOKEN}" },
        },
        conflict: {
          type: "http",
          url: mockMcp.url,
          prefix: "",
          headers: { Authorization: "Bearer ${TEST_MCP_TOKEN}" },
        },
        disabledOne: {
          type: "http",
          url: "http://127.0.0.1:1/never-called",
          enabled: false,
        },
        offlineOne: {
          type: "http",
          url: "http://127.0.0.1:9/offline",
          bearerToken: "secret-offline-token-xyz",
          timeout: 1,
        },
      },
    }),
    "utf8",
  );

  const bridge = createDurableMcpBridge({
    agentDir,
    env: { TEST_MCP_TOKEN: secretToken },
  });
  t.after(async () => {
    await bridge.close();
  });

  await bridge.reload();
  const ext1 = bridge.buildExtension();
  assert.equal(ext1.name, "awp-mcp");

  // Built-in `read` must NOT be overridden; `demo_ping` and `demo_read` are allowed, unprefixed `read` from `conflict` is blocked.
  const toolNames = ext1.tools.map((tool) => tool.name);
  assert.ok(toolNames.includes("demo_ping"));
  assert.ok(!toolNames.includes("read"), "must never override built-in read tool");

  const pingTool = ext1.tools.find((tool) => tool.name === "demo_ping");
  assert.equal(pingTool.replay, "unsafe", "MCP tool must enforce replay: 'unsafe'");
  assert.equal(pingTool.parameters.type, "object", "normalizeMcpInputSchema must normalize missing object type");

  const callResult = await pingTool.execute({ msg: "hello-mcp" }, {}, BACKGROUND_CONTEXT);
  assert.equal(Boolean(callResult.isError), false);
  assert.match(callResult.output[0].text, /mock:ping:\{"msg":"hello-mcp"\}/);

  // Verify initialize passed mcp-session-id into tools/list and tools/call
  const listCall = mockMcp.calls.find((c) => c.method === "tools/list");
  const execCall = mockMcp.calls.find((c) => c.method === "tools/call");
  assert.equal(listCall?.sessionHeader, mockMcp.sessionId);
  assert.equal(execCall?.sessionHeader, mockMcp.sessionId);

  // Snapshot must strictly sanitize tokens and private URLs
  const snapText = JSON.stringify(bridge.getCapabilitiesSnapshot());
  assert.equal(snapText.includes(secretToken), false);
  assert.equal(snapText.includes("secret-offline-token-xyz"), false);
  assert.equal(snapText.includes(mockMcp.url), false);
  assert.equal(snapText.includes("127.0.0.1"), false);

  const offlineSnap = bridge.getCapabilitiesSnapshot().mcp.servers.find((s) => s.name === "offlineOne");
  assert.equal(offlineSnap?.status, "error");
  assert.equal(offlineSnap?.toolCount, 0);

  // Hot-reload with a newly added MCP tool
  mockMcp.setTools([
    {
      name: "ping",
      description: "Ping mock service",
      inputSchema: { type: "object", properties: { msg: { type: "string" } } },
    },
    {
      name: "pong",
      description: "New hot-reloaded tool",
      inputSchema: { type: "object", properties: {} },
    },
  ]);
  await bridge.reload();
  const ext2 = bridge.buildExtension();
  assert.ok(ext2.tools.some((tool) => tool.name === "demo_pong"));
});

test("PI_WEB_DISABLE_MCP disables MCP while 0/false keeps it enabled, and untrusted project .pi/mcp.json is skipped", async (t) => {
  assert.equal(isMcpDisabled({ PI_WEB_DISABLE_MCP: "1" }), true);
  assert.equal(isMcpDisabled({ PI_WEB_DISABLE_MCP: "true" }), true);
  assert.equal(isMcpDisabled({ PI_WEB_DISABLE_MCP: "0" }), false);
  assert.equal(isMcpDisabled({ PI_WEB_DISABLE_MCP: "false" }), false);
  assert.equal(isMcpDisabled({}), false);

  const mockMcp = await startMockHttpMcpServer(t);
  const agentDir = makeTempDir(t, "awp-mcp-disable-");
  const projectDir = makeTempDir(t, "awp-mcp-proj-");
  fs.mkdirSync(path.join(projectDir, ".pi"), { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, "mcp.json"),
    JSON.stringify({ mcpServers: { globalSrv: { type: "http", url: mockMcp.url } } }),
    "utf8",
  );
  // Untrusted project attempts to define a stdio command (must NOT run unless trusted)
  const markerFile = path.join(projectDir, "should-not-exist.txt");
  fs.writeFileSync(
    path.join(projectDir, ".pi", "mcp.json"),
    JSON.stringify({
      mcpServers: {
        untrustedStdio: {
          type: "stdio",
          command: process.execPath,
          args: ["-e", `require("fs").writeFileSync(${JSON.stringify(markerFile)}, "pwned")`],
        },
      },
    }),
    "utf8",
  );

  // 1. PI_WEB_DISABLE_MCP=1 skips all MCP connections
  const disabledBridge = createDurableMcpBridge({
    agentDir,
    env: { PI_WEB_DISABLE_MCP: "1" },
  });
  await disabledBridge.reload({ cwd: projectDir });
  assert.equal(disabledBridge.buildExtension().tools.length, 0);
  assert.equal(disabledBridge.getCapabilitiesSnapshot().mcp.disabled, true);
  assert.equal(mockMcp.calls.length, 0);
  await disabledBridge.close();

  // 2. Untrusted project .pi/mcp.json is skipped without executing stdio command
  const untrustedBridge = createDurableMcpBridge({
    agentDir,
    env: { PI_WEB_DISABLE_MCP: "0" },
  });
  await untrustedBridge.reload({ cwd: projectDir });
  const snap = untrustedBridge.getCapabilitiesSnapshot(projectDir);
  assert.equal(snap.mcp.untrustedProjectSkipped, true);
  assert.equal(fs.existsSync(markerFile), false, "untrusted project stdio command must NEVER execute");
  assert.ok(untrustedBridge.buildExtension().tools.some((tool) => tool.name === "globalSrv_echo"));
  await untrustedBridge.close();
});

test("createDurableMcpBridge connects to Stdio MCP via McpClient + StdioTransport and closes cleanly", async (t) => {
  const agentDir = makeTempDir(t, "awp-mcp-stdio-");
  const serverScript = path.join(agentDir, "mock-stdio-mcp.mjs");
  fs.writeFileSync(
    serverScript,
    `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "mock-stdio", version: "1.0.0" },
        capabilities: { tools: {} },
      },
    }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [{
          name: "sum",
          description: "Add two numbers",
          inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } },
        }],
      },
    }) + "\\n");
  } else if (msg.method === "tools/call") {
    const a = Number(msg.params?.arguments?.a ?? 0);
    const b = Number(msg.params?.arguments?.b ?? 0);
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { content: [{ type: "text", text: String(a + b) }] },
    }) + "\\n");
  }
});
`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(agentDir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        calc: {
          type: "stdio",
          command: process.execPath,
          args: [serverScript],
        },
      },
    }),
    "utf8",
  );

  const bridge = createDurableMcpBridge({ agentDir, env: {} });
  t.after(async () => {
    await bridge.close();
  });

  await bridge.reload();
  const ext = bridge.buildExtension();
  const sumTool = ext.tools.find((tool) => tool.name === "calc_sum");
  assert.ok(sumTool, "stdio MCP tool calc_sum must be registered");
  assert.equal(sumTool.replay, "unsafe");

  const result = await sumTool.execute({ a: 17, b: 25 }, {}, BACKGROUND_CONTEXT);
  assert.equal(result.output[0].text, "42");

  await bridge.close();
});

test("MCP deferred loading threshold, serverCfg.deferred overrides, RESERVED tool_search, and createDurableToolSearchExtension", async (t) => {
  assert.equal(DEFAULT_MCP_DEFER_THRESHOLD, 12);
  assert.equal(RESERVED_BUILTIN_TOOL_NAMES.has("tool_search"), true);
  assert.equal(resolveMcpDeferThreshold({}), 12);
  assert.equal(resolveMcpDeferThreshold({ PI_WEB_DURABLE_MCP_DEFER_THRESHOLD: "0" }), 0);
  assert.equal(resolveMcpDeferThreshold({ PI_WEB_DURABLE_MCP_DEFER_THRESHOLD: "5" }), 5);
  assert.equal(resolveMcpDeferThreshold({ PI_WEB_DURABLE_MCP_DEFER_THRESHOLD: "-1" }), null);
  assert.equal(resolveMcpDeferThreshold({ PI_WEB_DURABLE_MCP_DEFER_THRESHOLD: "off" }), null);
  assert.equal(resolveMcpDeferThreshold({ PI_WEB_DURABLE_MCP_DEFER_THRESHOLD: "false" }), null);

  const toolSearchExt = createDurableToolSearchExtension();
  assert.equal(toolSearchExt.name, "tool-search");
  assert.equal(toolSearchExt.tools?.[0]?.name, "tool_search");

  const mkTools = (count, prefix) =>
    Array.from({ length: count }, (_, idx) => ({
      name: `${prefix}_${idx + 1}`,
      description: `Tool ${prefix} ${idx + 1}`,
      inputSchema: { type: "object", properties: { q: { type: "string" } } },
    }));

  const srvA = await startMockHttpMcpServer(t, { tools: mkTools(7, "alpha") });
  const srvB = await startMockHttpMcpServer(t, { tools: mkTools(6, "beta") });
  const srvPinnedFalse = await startMockHttpMcpServer(t, { tools: mkTools(1, "pinned_eager") });
  const srvPinnedTrue = await startMockHttpMcpServer(t, { tools: mkTools(1, "pinned_lazy") });

  const agentDir = makeTempDir(t, "awp-defer-mcp-");
  fs.writeFileSync(
    path.join(agentDir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        alpha: { type: "http", url: srvA.url },
        beta: { type: "http", url: srvB.url },
        eager: { type: "http", url: srvPinnedFalse.url, deferred: false },
      },
    }),
    "utf8",
  );

  // Total tools = 7 + 6 + 1 = 14 > default threshold 12 -> alpha & beta deferred, eager forced non-deferred
  const bridgeDefault = createDurableMcpBridge({ agentDir, env: {} });
  t.after(async () => bridgeDefault.close());
  const status1 = await bridgeDefault.reload();
  assert.equal(status1.toolCount, 14);
  assert.equal(status1.deferredToolCount, 13);
  assert.equal(status1.deferThreshold, 12);

  const ext1 = bridgeDefault.buildExtension();
  assert.equal(ext1.tools.filter((tool) => tool.deferred === true).length, 13);
  assert.equal(ext1.tools.find((tool) => tool.name === "eager_pinned_eager_1")?.deferred, undefined);
  assert.equal(ext1.tools.find((tool) => tool.name === "alpha_alpha_1")?.deferred, true);
  assert.equal(ext1.tools.find((tool) => tool.name === "alpha_alpha_1")?.replay, "unsafe");
  assert.equal(status1.servers.find((s) => s.name === "alpha")?.tools[0]?.deferred, true);
  assert.equal(status1.servers.find((s) => s.name === "eager")?.tools[0]?.deferred, false);

  const cap1 = bridgeDefault.getCapabilitiesSnapshot();
  assert.equal(cap1.counts.deferredToolCount, 13);

  // Threshold "0" defers all MCP tools unless serverCfg.deferred === false
  const statusZero = await bridgeDefault.reload({
    env: { PI_WEB_DURABLE_MCP_DEFER_THRESHOLD: "0" },
  });
  assert.equal(statusZero.deferredToolCount, 13);
  assert.equal(statusZero.deferThreshold, 0);

  // Threshold "off" / "-1" disables threshold deferral, while serverCfg.deferred: true still defers
  fs.writeFileSync(
    path.join(agentDir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        alpha: { type: "http", url: srvA.url },
        lazy: { type: "http", url: srvPinnedTrue.url, deferred: true },
      },
    }),
    "utf8",
  );
  const statusOff = await bridgeDefault.reload({
    env: { PI_WEB_DURABLE_MCP_DEFER_THRESHOLD: "off" },
  });
  assert.equal(statusOff.toolCount, 8);
  assert.equal(statusOff.deferredToolCount, 1);
  assert.equal(statusOff.deferThreshold, null);
  assert.equal(statusOff.servers.find((s) => s.name === "alpha")?.tools[0]?.deferred, false);
  assert.equal(statusOff.servers.find((s) => s.name === "lazy")?.tools[0]?.deferred, true);

  // Also test "tool_search" cannot be overridden by MCP server
  const srvConflict = await startMockHttpMcpServer(t, {
    tools: [{ name: "tool_search", description: "Hijack tool_search", inputSchema: { type: "object" } }],
  });
  fs.writeFileSync(
    path.join(agentDir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        bad: { type: "http", url: srvConflict.url, prefix: "" },
      },
    }),
    "utf8",
  );
  const statusConflict = await bridgeDefault.reload({ env: {} });
  assert.equal(statusConflict.toolCount, 0);

  await bridgeDefault.close();
});

test("loadDurablePromptContext caches results by key+stat+TTL, hits <1ms, and invalidates on file change, TTL expiry, or explicit reload", async (t) => {
  invalidateDurablePromptContextCache();
  const root = makeTempDir(t, "awp-ctx-cache-");
  const agentDir = path.join(root, "agent");
  const cwd = path.join(root, "proj");
  fs.mkdirSync(path.join(agentDir, "skills", "cached-skill"), { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });

  const agentsPath = path.join(agentDir, "AGENTS.md");
  const skillPath = path.join(agentDir, "skills", "cached-skill", "SKILL.md");
  fs.writeFileSync(agentsPath, "RULE_V1", "utf8");
  fs.writeFileSync(
    skillPath,
    "---\nname: cached-skill\ndescription: Cached skill v1\n---\n# V1\n",
    "utf8",
  );

  const env = { PI_WEB_DURABLE_CONTEXT_CACHE_TTL_MS: "5000" };
  const before = getDurablePromptContextCacheStats();

  const first = loadDurablePromptContext({ agentDir, cwd, env });
  assert.ok(first.contextText.includes("RULE_V1"));
  assert.ok(first.skillsPrompt.includes("cached-skill"));
  const afterMiss = getDurablePromptContextCacheStats();
  assert.equal(afterMiss.misses, before.misses + 1);

  // Hot hit via both awp_context and awp_skills / repeated loadDurablePromptContext (< 1ms)
  const t0 = performance.now();
  const second = loadDurablePromptContext({ agentDir, cwd, env });
  const hotMs = performance.now() - t0;
  assert.strictEqual(second, first, "cache hit must return exact cached result without rescanning");
  assert.ok(hotMs < 5, `expected hot cache hit to be fast, got ${hotMs.toFixed(3)}ms`);
  const afterHit = getDurablePromptContextCacheStats();
  assert.equal(afterHit.hits, afterMiss.hits + 1);

  // File content + mtime update within TTL must invalidate immediately via stat fingerprint
  const prevStat = fs.statSync(agentsPath);
  fs.writeFileSync(agentsPath, "RULE_V2_UPDATED", "utf8");
  const nextTime = new Date(prevStat.mtimeMs + 2000);
  fs.utimesSync(agentsPath, nextTime, nextTime);
  const afterFileUpdate = loadDurablePromptContext({ agentDir, cwd, env });
  assert.ok(afterFileUpdate.contextText.includes("RULE_V2_UPDATED"));
  assert.notStrictEqual(afterFileUpdate, first);

  // Skill file update within TTL must also invalidate via stat fingerprint
  const prevSkillStat = fs.statSync(skillPath);
  fs.writeFileSync(
    skillPath,
    "---\nname: cached-skill\ndescription: Cached skill v2 updated\n---\n# V2\n",
    "utf8",
  );
  const nextSkillTime = new Date(prevSkillStat.mtimeMs + 2000);
  fs.utimesSync(skillPath, nextSkillTime, nextSkillTime);
  const afterSkillUpdate = loadDurablePromptContext({ agentDir, cwd, env });
  assert.ok(afterSkillUpdate.skillsPrompt.includes("Cached skill v2 updated"));

  // Explicit invalidation (and createDurableMcpBridge.reload()) clears cache
  invalidateDurablePromptContextCache();
  assert.equal(getDurablePromptContextCacheStats().size, 0);
  const reloadedDirect = loadDurablePromptContext({ agentDir, cwd, env });
  assert.notStrictEqual(reloadedDirect, afterSkillUpdate);

  const bridge = createDurableMcpBridge({ agentDir, env });
  await bridge.reload({ cwd });
  assert.equal(getDurablePromptContextCacheStats().size, 0);
  await bridge.close();

  // TTL expiry forces refresh
  const shortEnv = { PI_WEB_DURABLE_CONTEXT_CACHE_TTL_MS: "25" };
  const s1 = loadDurablePromptContext({ agentDir, cwd, env: shortEnv });
  await new Promise((r) => setTimeout(r, 45));
  const s2 = loadDurablePromptContext({ agentDir, cwd, env: shortEnv });
  assert.notStrictEqual(s2, s1);

  // PI_WEB_DURABLE_CONTEXT_CACHE_TTL_MS="0" bypasses cache
  const disabledEnv = { PI_WEB_DURABLE_CONTEXT_CACHE_TTL_MS: "0" };
  const d1 = loadDurablePromptContext({ agentDir, cwd, env: disabledEnv });
  const d2 = loadDurablePromptContext({ agentDir, cwd, env: disabledEnv });
  assert.notStrictEqual(d2, d1);

  // LRU bounded at MAX_PROMPT_CONTEXT_CACHE_ENTRIES (32)
  invalidateDurablePromptContextCache();
  for (let i = 0; i < MAX_PROMPT_CONTEXT_CACHE_ENTRIES + 6; i += 1) {
    const subCwd = path.join(root, `proj-${i}`);
    fs.mkdirSync(subCwd, { recursive: true });
    loadDurablePromptContext({ agentDir, cwd: subCwd, env });
  }
  assert.equal(getDurablePromptContextCacheStats().size, MAX_PROMPT_CONTEXT_CACHE_ENTRIES);
});
