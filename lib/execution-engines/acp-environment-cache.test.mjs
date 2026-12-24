import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});

test("probeAcpEnvironment caches status between non-force loads and force/reset refresh it", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "awp-acp-env-cache-"));
  const agentDir = join(root, "agent");
  const acpHome = join(root, "acp-home");
  const spawnLog = join(root, "spawns.log");
  const fakeAgy = join(root, "fake-agy.mjs");

  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  t.after(async () => {
    const mod = await jiti.import("./acp-engine.ts");
    await mod.disposeAllAcpRuntimes().catch(() => {});
    mod.resetAcpDiscoveryCaches();
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    await rm(root, { recursive: true, force: true });
  });

  const mockScript = [
    "#!/usr/bin/env node",
    'import { appendFileSync } from "node:fs";',
    'import { createInterface } from "node:readline";',
    `const log = (entry) => appendFileSync(${JSON.stringify(spawnLog)}, JSON.stringify({ pid: process.pid, ...entry }) + "\\n");`,
    'log({ args: process.argv.slice(2) });',
    'if (process.argv.includes("--version")) { process.stdout.write("1.6.1\\n"); process.exit(0); }',
    'const rl = createInterface({ input: process.stdin });',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") {',
    '    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "agy", version: "1.6.1" }, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {}, fork: {} } }, authMethods: [] } });',
    '  } else if (msg.method === "session/new") {',
    '    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "probe-session-1", configOptions: [{ id: "model", category: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] }] } });',
    '  } else if (msg.method === "session/list") {',
    '    send({ jsonrpc: "2.0", id: msg.id, result: { sessions: [] } });',
    '  } else if (msg.id !== undefined) {',
    '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '  }',
    '});',
  ].join("\n") + "\n";

  await mkdir(agentDir, { recursive: true });
  await mkdir(acpHome, { recursive: true });
  await writeFile(fakeAgy, mockScript, "utf8");
  await chmod(fakeAgy, 0o755);
  await writeFile(
    join(agentDir, "acp-settings.json"),
    JSON.stringify({
      enabled: true,
      binaryPath: fakeAgy,
      homeDir: acpHome,
      permissionPolicy: "bypass",
      sandbox: false,
      defaultModel: "",
    }),
    "utf8",
  );

  const readLog = async () => {
    if (!existsSync(spawnLog)) return [];
    const text = await readFile(spawnLog, "utf8");
    return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  };
  const counts = async () => {
    const entries = await readLog();
    return {
      version: entries.filter((e) => Array.isArray(e.args) && e.args.includes("--version")).length,
      protocol: entries.filter((e) => Array.isArray(e.args) && e.args.includes("acp")).length,
    };
  };

  const engine = await jiti.import("./acp-engine.ts");
  engine.resetAcpDiscoveryCaches();

  const firstStarted = performance.now();
  const first = await engine.probeAcpEnvironment(false);
  const firstMs = performance.now() - firstStarted;
  assert.equal(first.installed, true);
  assert.equal(first.authenticated, true);
  assert.equal(first.version, "1.6.1");
  assert.deepEqual(await counts(), { version: 1, protocol: 1 }, "cold probe spawns one version check and one ACP connection");

  const secondStarted = performance.now();
  const second = await engine.probeAcpEnvironment(false);
  const secondMs = performance.now() - secondStarted;
  assert.equal(second.authenticated, true);
  assert.deepEqual(await counts(), { version: 1, protocol: 1 }, "non-force probe must be served from cache without spawning agy again");
  assert.ok(secondMs < 150 || secondMs < firstMs, `cached probe should be fast (first=${firstMs.toFixed(1)}ms, second=${secondMs.toFixed(1)}ms)`);

  const forced = await engine.probeAcpEnvironment(true);
  assert.equal(forced.authenticated, true);
  assert.deepEqual(await counts(), { version: 1, protocol: 2 }, "force probe reconnects but reuses cached CLI version");

  const afterForce = await engine.probeAcpEnvironment(false);
  assert.equal(afterForce.authenticated, true);
  assert.deepEqual(await counts(), { version: 1, protocol: 2 }, "non-force probe after force uses refreshed cache");

  engine.resetAcpDiscoveryCaches();
  const afterReset = await engine.probeAcpEnvironment(false);
  assert.equal(afterReset.authenticated, true);
  assert.deepEqual(await counts(), { version: 2, protocol: 3 }, "reset clears both environment and CLI version caches");

  // Settings change must invalidate the environment cache even without reset.
  const settingsPath = join(agentDir, "acp-settings.json");
  const current = JSON.parse(await readFile(settingsPath, "utf8"));
  current.permissionPolicy = "ask";
  await writeFile(settingsPath, JSON.stringify(current, null, 2) + "\n", "utf8");
  const afterSettingsChange = await engine.probeAcpEnvironment(false);
  assert.equal(afterSettingsChange.authenticated, true);
  assert.deepEqual(await counts(), { version: 2, protocol: 4 }, "settings changes invalidate the cached environment status");
});
