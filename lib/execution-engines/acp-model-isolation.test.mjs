import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { buildEngineScopedModelOptions } = await jiti.import("../engine-scoped-model-options.ts");
const {
  AcpBridgeError,
  acpModels,
  probeAcpEnvironment,
  resetAcpDiscoveryCaches,
} = await jiti.import("./acp-engine.ts");
const { saveAcpSettings } = await jiti.import("./acp-settings.ts");

test("ACP model selector never leaks cached Pi Agent modelNames when modelList is empty", () => {
  const cachedPiModelNames = {
    "gpt-5.6-sol": "GPT-5.6-Sol",
    "openai-codex:gpt-6-astra": "GPT-6 Astra",
    "sub2api:gpt-6-luna": "GPT-6 Luna (Sub2API)",
  };
  const opts = buildEngineScopedModelOptions("acp", [], cachedPiModelNames, null);
  assert.deepEqual(opts, []);
});

test("ACP model selector keeps only antigravity-acp models and filters out foreign providers", () => {
  const mixed = [
    { provider: "openai-codex", id: "gpt-6-astra", name: "GPT-6 Astra" },
    { provider: "antigravity-acp", id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
    { provider: "antigravity-acp", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
    { provider: "sub2api", id: "gpt-6-luna", name: "GPT-6 Luna (Sub2API)" },
  ];
  const opts = buildEngineScopedModelOptions("acp", mixed, { "sub2api:gpt-6-luna": "GPT-6 Luna (Sub2API)" }, null);
  assert.deepEqual(
    opts.map((o) => `${o.provider}:${o.modelId}`),
    ["antigravity-acp:gemini-4-hydrogen", "antigravity-acp:claude-opus-5-5"],
  );
});

test("Pi/Codex model selectors never fall back to unfiltered modelNames before /api/models resolves", () => {
  const cachedNames = {
    "openai-codex:gpt-6-astra": "GPT-6 Astra",
    "antigravity-acp:gemini-4-neon": "Gemini 4 Neon",
    "openai:disabled-model": "Disabled Model",
  };
  assert.deepEqual(buildEngineScopedModelOptions("codex", [], cachedNames, null), []);
  // Bootstrap/cached modelNames include disabled models; only /api/models enabled scope is authoritative.
  assert.deepEqual(buildEngineScopedModelOptions("pi", [], cachedNames, null), []);

  const piEnabled = buildEngineScopedModelOptions("pi", [
    { provider: "openai-codex", id: "gpt-6-astra", name: "GPT-6 Astra" },
    { provider: "antigravity-acp", id: "gemini-4-neon", name: "Gemini 4 Neon" },
  ], cachedNames, null);
  assert.deepEqual(
    piEnabled.map((o) => `${o.provider}:${o.modelId}`),
    ["openai-codex:gpt-6-astra"],
  );
});

test("Server routes and SSR isolate ACP from Pi Agent models", () => {
  const routeSrc = readFileSync(join(process.cwd(), "app/api/models/route.ts"), "utf8");
  const resolvedIdx = routeSrc.indexOf("engine = resolveExecutionEngine(");
  assert.ok(resolvedIdx > 0);
  const afterResolve = routeSrc.slice(resolvedIdx);
  assert.match(afterResolve, /if \(engine === "acp"\)/, "defaultEngine === acp must route to acpModels instead of falling through to Pi");

  const pageSrc = readFileSync(join(process.cwd(), "app/page.tsx"), "utf8");
  assert.match(pageSrc, /defaultEngine === "codex" \|\| settings\?\.defaultEngine === "acp"/);

  const chatWindowSrc = readFileSync(join(process.cwd(), "components/ChatWindow.tsx"), "utf8");
  assert.match(
    chatWindowSrc,
    /<ChatInput[\s\S]{0,160}executionEngine=\{isCodexSession \? "codex" : isAcpSession \? "acp" : "pi"\}/,
    "ChatWindow must pass executionEngine=acp to ChatInput for Antigravity sessions",
  );
});

test("acpModels deduplicates concurrent probes and throws 503 on transient non-auth failures", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "awp-acp-model-iso-"));
  const prevPiDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = tempRoot;
  resetAcpDiscoveryCaches();

  const spawnLog = join(tempRoot, "spawns.log");
  const mockAgy = join(tempRoot, "mock-agy.mjs");
  const modeFile = join(tempRoot, "mode.txt");

  try {
    await writeFile(modeFile, "ok", "utf8");
    await writeFile(
      mockAgy,
      `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import readline from "node:readline";
if (process.argv.includes("--version")) {
  process.stdout.write("1.5.30\\n");
  process.exit(0);
}
appendFileSync(${JSON.stringify(spawnLog)}, "spawn\\n");
const mode = readFileSync(${JSON.stringify(modeFile)}, "utf8").trim();
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { protocolVersion: 1, agentInfo: { name: "agy", version: "1.5.30" }, authMethods: [] },
      }) + "\\n");
    }, 80);
    return;
  }
  if (msg.method === "session/new") {
    if (mode === "transient-error") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32603, message: "temporary backend unavailable" },
      }) + "\\n");
      return;
    }
    if (mode === "unauth") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32000, message: "Authentication required" },
      }) + "\\n");
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "acp-probe-1",
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "gemini-4-hydrogen",
            options: [
              { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
              { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
            ],
          },
          {
            id: "thought_level",
            name: "Thinking",
            category: "thought_level",
            type: "select",
            currentValue: "low",
            options: [
              { value: "low", name: "Low" },
              { value: "high", name: "High" },
            ],
          },
        ],
      },
    }) + "\\n");
    return;
  }
  if (msg.method === "session/list") {
    if (mode === "transient-error") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessions: [] } }) + "\\n");
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32000, message: "Authentication required" },
    }) + "\\n");
    return;
  }
  if (msg.method === "session/close") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
  }
});
`,
      "utf8",
    );
    await chmod(mockAgy, 0o755);
    await saveAcpSettings({
      enabled: true,
      binaryPath: mockAgy,
      homeDir: join(tempRoot, "home"),
      permissionPolicy: "bypass",
    });

    // 1) Concurrent probes deduplicate into ONE agy process spawn
    const [p1, p2, p3] = await Promise.all([
      probeAcpEnvironment(false),
      probeAcpEnvironment(false),
      acpModels(),
    ]);
    assert.equal(p1.models.length, 2);
    assert.equal(p2.models.length, 2);
    assert.equal(p3.modelList.length, 2);
    assert.equal(p3.modelList.every((m) => m.provider === "antigravity-acp"), true);
    const spawnCount = readFileSync(spawnLog, "utf8").trim().split(/\r?\n/).length;
    assert.equal(spawnCount, 1, `expected 1 deduplicated probe spawn, got ${spawnCount}`);

    // 2) Transient error throws 503 AcpBridgeError so frontend retries instead of locking empty
    resetAcpDiscoveryCaches();
    await writeFile(modeFile, "transient-error", "utf8");
    await assert.rejects(
      () => acpModels(),
      (err) => err instanceof AcpBridgeError && err.status === 503,
    );

    // 3) Genuine unauthenticated returns authRequired + modelError + empty modelList
    resetAcpDiscoveryCaches();
    await writeFile(modeFile, "unauth", "utf8");
    const unauth = await acpModels();
    assert.equal(unauth.modelList.length, 0);
    assert.equal(unauth.authRequired, true);
    assert.ok(typeof unauth.modelError === "string" && unauth.modelError.length > 0);
  } finally {
    resetAcpDiscoveryCaches();
    if (prevPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevPiDir;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
