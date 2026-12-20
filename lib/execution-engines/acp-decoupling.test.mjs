import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });

const MOCK_AGY_SOURCE = `#!/usr/bin/env node
import readline from "node:readline";
import fs from "node:fs";

if (process.argv.includes("--version")) {
  process.stdout.write("1.5.30\\n");
  process.exit(0);
}

const logFile = process.env.MOCK_AGY_LOG;
const record = (entry) => {
  if (logFile) fs.appendFileSync(logFile, JSON.stringify(entry) + "\\n");
};

let currentModel = "gemini-4-neon";
let currentThought = "high";
const currentMode = "default";

const baseModels = [
  { value: "gemini-4-neon", name: "Gemini 4 Neon" },
  { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
  { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
];

const levelsFor = (modelId) => {
  if (modelId === "gemini-pro-orchestrator") return [];
  if (modelId === "claude-opus-5-5") return [
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" },
  ];
  return [
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" },
    { value: "xhigh", name: "Extra" },
  ];
};

const configOptions = () => {
  const opts = [{ id: "model", name: "Model", category: "model", type: "select", currentValue: currentModel, options: baseModels }];
  const tOpts = levelsFor(currentModel);
  if (tOpts.length > 0) {
    if (!tOpts.some((o) => o.value === currentThought)) currentThought = "high";
    opts.push({ id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: currentThought, options: tOpts });
  }
  opts.push({ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: currentMode, options: [{ value: "default", name: "Default" }] });
  return opts;
};

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  record({ method: msg.method, params: msg.params });
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  if (msg.method === "initialize") {
    return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "Antigravity ACP Server", version: "1.5.30" }, authMethods: [] });
  }
  if (msg.method === "session/list") return reply({ sessions: [] });
  if (msg.method === "session/new") {
    return reply({
      sessionId: "mock-acp-sess-1",
      models: {
        currentModelId: "gemini-4-neon-high",
        availableModels: [
          { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
          { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
          { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
          { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (Extra)" },
          { modelId: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
          { modelId: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
          { modelId: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
          { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
        ],
      },
      modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
      configOptions: configOptions(),
    });
  }
  if (msg.method === "session/set_config_option") {
    if (msg.params.configId === "model") currentModel = msg.params.value;
    if (msg.params.configId === "thought_level") currentThought = msg.params.value;
    return reply({ configOptions: configOptions() });
  }
  if (msg.method === "session/close") return reply({});
  return reply({});
});
`;

test("acpModels, createAcpSession, set_model and set_thinking_level decouple model and thought_level via session/set_config_option", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awp-acp-decouple-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const prevLog = process.env.MOCK_AGY_LOG;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevLog === undefined) delete process.env.MOCK_AGY_LOG;
    else process.env.MOCK_AGY_LOG = prevLog;
    rmSync(dir, { recursive: true, force: true });
  });

  const mockBin = join(dir, "mock-agy.mjs");
  const mockHome = join(dir, "acp-home");
  const mockLog = join(dir, "rpc.log");
  writeFileSync(mockBin, MOCK_AGY_SOURCE, "utf8");
  chmodSync(mockBin, 0o755);
  writeFileSync(join(dir, "acp-settings.json"), JSON.stringify({
    enabled: true,
    binaryPath: mockBin,
    homeDir: mockHome,
    permissionPolicy: "ask",
    sandbox: false,
    defaultModel: "",
  }), "utf8");

  process.env.PI_CODING_AGENT_DIR = dir;
  process.env.MOCK_AGY_LOG = mockLog;

  const { acpModels, createAcpSession, getAcpRuntime, resetAcpDiscoveryCaches } = await jiti.import("./acp-engine.ts");
  resetAcpDiscoveryCaches();

  const catalog = await acpModels("/workspace");
  assert.deepEqual(catalog.modelList.map((m) => m.id), ["gemini-4-neon", "gemini-pro-orchestrator", "claude-opus-5-5"]);
  assert.deepEqual(catalog.defaultModel, { provider: "antigravity-acp", modelId: "gemini-4-neon" });
  assert.equal(catalog.defaultThinkingLevel, "high");
  assert.deepEqual(catalog.thinkingLevels["antigravity-acp:gemini-4-neon"], ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(catalog.thinkingLevels["antigravity-acp:claude-opus-5-5"], ["low", "medium", "high"]);
  assert.deepEqual(catalog.thinkingLevels["antigravity-acp:gemini-pro-orchestrator"], ["off"]);

  const created = await createAcpSession(dir, { modelId: "claude-opus-5-5", thinkingLevel: "low" });
  assert.equal(created.model.modelId, "claude-opus-5-5");
  assert.equal(created.thinkingLevel, "low");

  const runtime = await getAcpRuntime(created.sessionId);
  t.after(async () => { await runtime.dispose(); });

  const thinkRes = await runtime.send({ type: "set_thinking_level", level: "medium" });
  assert.equal(thinkRes.thinkingLevel, "medium");
  assert.equal(runtime.getState().thinkingLevel, "medium");
  assert.equal(runtime.getState().model.id, "claude-opus-5-5");

  const orchRes = await runtime.send({ type: "set_model", modelId: "gemini-pro-orchestrator" });
  assert.equal(orchRes.id, "gemini-pro-orchestrator");
  assert.equal(orchRes.thinkingLevel, "off");
  const orchThink = await runtime.send({ type: "set_thinking_level", level: "high" });
  assert.equal(orchThink.thinkingLevel, "off");
});
