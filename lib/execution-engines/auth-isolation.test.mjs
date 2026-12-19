import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});
const {
  ensureAcpSharedEnvironment,
  ensureCodexSharedEnvironment,
} = await jiti.import("./shared-agent-env.ts");
const { defaultNativeCodexHomeDir } = await jiti.import("./codex-native-settings.ts");
const { defaultAcpHomeDir } = await jiti.import("./acp-settings.ts");
const { buildNativeCodexChildEnv } = await jiti.import("./codex-native-engine.ts");
const { buildAcpChildEnv } = await jiti.import("./acp-engine.ts");

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

test("Pi / Codex / Antigravity login homes and credential files stay isolated", async () => {
  const root = await mkdtemp(join(tmpdir(), "awp-engine-auth-isolation-"));
  try {
    const realHome = join(root, "real-home");
    const agentDir = join(realHome, ".pi", "agent");
    const codexHome = defaultNativeCodexHomeDir(agentDir);
    const acpHome = defaultAcpHomeDir(agentDir);
    await mkdir(join(realHome, ".ssh"), { recursive: true });
    await mkdir(agentDir, { recursive: true });
    await mkdir(join(agentDir, "learning"), { recursive: true });

    // Distinct homes: neither engine may share the Pi agent root or each other.
    assert.notEqual(codexHome, agentDir);
    assert.notEqual(acpHome, agentDir);
    assert.notEqual(codexHome, acpHome);
    assert.ok(codexHome.startsWith(agentDir));
    assert.ok(acpHome.startsWith(agentDir));

    // Pi's own credential file must never be copied or linked into another engine home.
    const piAuth = join(agentDir, "auth.json");
    const sentinel = JSON.stringify({ "openai-codex": { type: "oauth", access: "PI-ONLY-SENTINEL" } });
    await writeFile(piAuth, sentinel, "utf8");

    await ensureCodexSharedEnvironment({
      codexHomeDir: codexHome,
      agentDir,
      realHomeDir: realHome,
      permissionPolicy: "bypass",
    });
    await ensureAcpSharedEnvironment({
      acpHomeDir: acpHome,
      agentDir,
      realHomeDir: realHome,
    });

    assert.equal(await exists(join(codexHome, "auth.json")), false);
    assert.equal(await exists(join(codexHome, ".credentials.json")), false);
    assert.equal(await exists(join(acpHome, ".gemini", "antigravity-cli", "oauth_creds.json")), false);
    assert.equal(await exists(join(acpHome, ".gemini", "antigravity-cli", "google_accounts.json")), false);
    assert.equal(await exists(join(acpHome, "auth.json")), false);
    assert.equal(await readFile(piAuth, "utf8"), sentinel);

    const codexRules = await readFile(join(codexHome, "AGENTS.md"), "utf8");
    const acpRules = await readFile(join(acpHome, ".gemini", "config", "GEMINI.md"), "utf8");
    for (const rules of [codexRules, acpRules]) {
      assert.match(rules, /Engine Login Isolation/);
      assert.match(rules, /严禁跨引擎读取、复制、同步或复用登录凭据/);
      assert.match(rules, new RegExp(join(agentDir, "auth.json").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.match(rules, new RegExp(join(codexHome, "auth.json").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.match(rules, /antigravity-cli/);
      assert.doesNotMatch(rules, /shared `credentials\/`/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Codex and Antigravity child processes receive their own engine home, not Pi's", () => {
  const piDir = "/pi/agent";
  const codexSettings = {
    enabled: true,
    mode: "native",
    binaryPath: "/bin/codex",
    homeDir: "/pi/agent/codex-native-home",
    permissionPolicy: "bypass",
    defaultModel: "",
    defaultReasoningEffort: "high",
    baseUrl: "",
    apiKey: "",
  };
  const acpSettings = {
    enabled: true,
    binaryPath: "/bin/agy",
    homeDir: "/pi/agent/antigravity-home",
    permissionPolicy: "bypass",
    sandbox: false,
    defaultModel: "",
    apiKey: "",
  };
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = piDir;
  try {
    const codexEnv = buildNativeCodexChildEnv(codexSettings);
    assert.equal(codexEnv.CODEX_HOME, codexSettings.homeDir);
    assert.notEqual(codexEnv.CODEX_HOME, piDir);

    const acpEnv = buildAcpChildEnv(acpSettings);
    assert.equal(acpEnv.HOME, acpSettings.homeDir);
    assert.notEqual(acpEnv.HOME, piDir);
  } finally {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  }
});
