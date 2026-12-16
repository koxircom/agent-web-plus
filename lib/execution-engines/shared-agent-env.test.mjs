import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});
const {
  AWP_SHARED_RULES_MARKER,
  AWP_TOML_BEGIN_MARKER,
  AWP_TOML_END_MARKER,
  ensureAcpSharedEnvironment,
  ensureCodexSharedEnvironment,
  readPiSharedMcpServers,
} = await jiti.import("./shared-agent-env.ts");

test("ensureCodexSharedEnvironment symlinks Pi skills, generates <48KB AGENTS.md with memory/SSH aliases, syncs stdio+HTTP MCP to config.toml, and is idempotent", async () => {
  const root = await mkdtemp(join(tmpdir(), "awp-codex-shared-"));
  try {
    const realHome = join(root, "real-home");
    const agentDir = join(realHome, ".pi", "agent");
    const codexHome = join(agentDir, "codex-native-home");
    const piSkills = join(realHome, ".pi", "skills");
    const agentSkills = join(agentDir, "skills");
    const sshDir = join(realHome, ".ssh");

    await mkdir(join(piSkills, "odoo-deploy"), { recursive: true });
    await mkdir(join(agentSkills, "local-helper"), { recursive: true });
    await mkdir(sshDir, { recursive: true });
    await mkdir(join(agentDir, "learning"), { recursive: true });

    await writeFile(join(piSkills, "odoo-deploy", "SKILL.md"), "---\nname: odoo-deploy\n---\n# Odoo\n", "utf8");
    await writeFile(join(agentSkills, "local-helper", "SKILL.md"), "---\nname: local-helper\n---\n# Helper\n", "utf8");
    await writeFile(join(sshDir, "config"), "Host haier 10.0.0.22\n  User root\nHost nas 10.0.0.2\n", "utf8");
    await writeFile(join(sshDir, "id_ed25519_secret"), "PRIVATE-KEY-MUST-NOT-LEAK\n", "utf8");
    await writeFile(join(realHome, ".gitconfig"), "[user]\n  name = Koxir\n", "utf8");
    await writeFile(join(agentDir, "APPEND_SYSTEM.md"), "# Core Policy\n- Think in Chinese.\n", "utf8");
    await writeFile(
      join(agentDir, "AGENTS.md"),
      "# Global Operational Rules\n" + "Detail line padding.\n".repeat(1200) + "\n### Odoo Release Pipeline\n",
      "utf8",
    );
    await writeFile(
      join(agentDir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "n8n-local": {
            url: "http://10.0.0.2:5678/mcp",
            bearerTokenEnv: "N8N_MCP_BEARER_TOKEN",
            headers: { "X-Env": "lan", "Authorization": "${SECRET_TOKEN}" },
          },
          "rea": {
            type: "stdio",
            command: "/usr/local/bin/rea",
            args: ["mcp"],
            env: { REA_MODE: "mcp", REA_SECRET: "${UNRESOLVED_SECRET}" },
          },
          "broken-stdio": {
            type: "stdio",
            command: "/usr/bin/tool",
            args: ["--token=${MISSING_TOKEN}"],
          },
          "disabled-srv": { url: "http://10.0.0.2:9999/mcp", disabled: true },
          "enabled-false-srv": { type: "http", url: "http://10.0.0.2:8888/mcp", enabled: false },
        },
      }),
      "utf8",
    );

    // Pre-existing user custom TOML outside managed block must be preserved!
    await mkdir(codexHome, { recursive: true });
    await writeFile(
      join(codexHome, "config.toml"),
      'personality = "pragmatic"\n\n[projects."/workspace/work"]\ntrust_level = "trusted"\n\n[mcp_servers.user-custom]\ncommand = "/usr/local/bin/custom-mcp"\n',
      "utf8",
    );

    const first = await ensureCodexSharedEnvironment({
      codexHomeDir: codexHome,
      agentDir,
      realHomeDir: realHome,
      baseUrl: "http://10.0.0.2:8317/v1",
      permissionPolicy: "bypass",
    });

    assert.equal(first.linkedSkillCount, 2);
    assert.equal(first.skillsChanged, true);
    assert.equal(first.rulesWritten, true);
    assert.equal(first.configWritten, true);
    assert.deepEqual(first.mcpServerNames, ["n8n-local", "rea"]);
    assert.deepEqual(first.sshHostAliases, ["haier", "10.0.0.22", "nas", "10.0.0.2"]);

    assert.equal((await lstat(join(codexHome, "skills", "odoo-deploy"))).isSymbolicLink(), true);
    assert.equal(resolve(await readlink(join(codexHome, "skills", "odoo-deploy"))), resolve(join(piSkills, "odoo-deploy")));
    assert.equal((await lstat(join(codexHome, "skills", "local-helper"))).isSymbolicLink(), true);

    const agentsMd = await readFile(join(codexHome, "AGENTS.md"), "utf8");
    assert.ok(agentsMd.includes(AWP_SHARED_RULES_MARKER));
    assert.ok(agentsMd.includes("Think in Chinese."));
    assert.ok(agentsMd.includes("Odoo Release Pipeline"));
    assert.ok(agentsMd.includes(".llm-wiki/wiki/index.md"));
    assert.ok(agentsMd.includes("`haier`"));
    assert.ok(!agentsMd.includes("PRIVATE-KEY-MUST-NOT-LEAK"));

    const configToml = await readFile(join(codexHome, "config.toml"), "utf8");
    assert.ok(configToml.includes('personality = "pragmatic"'));
    assert.ok(configToml.includes('[projects."/workspace/work"]'));
    assert.ok(configToml.includes('[mcp_servers.user-custom]'));
    assert.ok(configToml.includes(AWP_TOML_BEGIN_MARKER));
    assert.ok(configToml.includes(AWP_TOML_END_MARKER));
    assert.ok(configToml.includes("project_doc_max_bytes = 65536"));
    assert.ok(configToml.includes('model_provider = "awp_custom"'));
    assert.ok(configToml.includes('base_url = "http://10.0.0.2:8317/v1"'));
    assert.ok(configToml.includes('[mcp_servers.n8n-local]'));
    assert.ok(configToml.includes('url = "http://10.0.0.2:5678/mcp"'));
    assert.ok(configToml.includes('bearer_token_env_var = "N8N_MCP_BEARER_TOKEN"'));
    assert.ok(configToml.includes('[mcp_servers.rea]'));
    assert.ok(configToml.includes('command = "/usr/local/bin/rea"'));
    assert.ok(configToml.includes('args = ["mcp"]'));
    assert.ok(configToml.includes('[mcp_servers.rea.env]'));
    assert.ok(configToml.includes('REA_MODE = "mcp"'));
    assert.ok(!configToml.includes("SECRET_TOKEN"));
    assert.ok(!configToml.includes("UNRESOLVED_SECRET"));
    assert.ok(!configToml.includes("broken-stdio"));
    assert.ok(!configToml.includes("disabled-srv"));
    assert.ok(!configToml.includes("enabled-false-srv"));

    // Verify TOML top-level keys come BEFORE any [table] header!
    const firstTableIdx = configToml.search(/^\s*\[/m);
    assert.ok(configToml.indexOf("project_doc_max_bytes = 65536") < firstTableIdx);

    // Second run must be completely idempotent (zero writes!)
    const second = await ensureCodexSharedEnvironment({
      codexHomeDir: codexHome,
      agentDir,
      realHomeDir: realHome,
      baseUrl: "http://10.0.0.2:8317/v1",
      permissionPolicy: "bypass",
    });
    assert.equal(second.skillsChanged, false);
    assert.equal(second.rulesWritten, false);
    assert.equal(second.configWritten, false);

    // Deleting a source Pi skill cleans up its managed symlink on next sync
    await rm(join(agentSkills, "local-helper"), { recursive: true, force: true });
    const third = await ensureCodexSharedEnvironment({
      codexHomeDir: codexHome,
      agentDir,
      realHomeDir: realHome,
      baseUrl: "http://10.0.0.2:8317/v1",
      permissionPolicy: "bypass",
    });
    assert.equal(third.linkedSkillCount, 1);
    assert.equal(third.skillsChanged, true);

    // Antigravity sync: handles 0-byte mcp_config.json, syncs stdio+HTTP MCP, and cross-references Codex memories!
    const acpHome = join(agentDir, "antigravity-home");
    await mkdir(join(acpHome, ".gemini", "config"), { recursive: true });
    await writeFile(join(acpHome, ".gemini", "config", "mcp_config.json"), "", "utf8");
    const acpFirst = await ensureAcpSharedEnvironment({ acpHomeDir: acpHome, agentDir, realHomeDir: realHome });
    assert.equal(acpFirst.mcpConfigWritten, true);
    assert.deepEqual(acpFirst.mcpServerNames, ["n8n-local", "rea"]);

    const acpMcp = JSON.parse(await readFile(join(acpHome, ".gemini", "config", "mcp_config.json"), "utf8"));
    assert.deepEqual(acpMcp.mcpServers.rea, {
      command: "/usr/local/bin/rea",
      args: ["mcp"],
      env: { REA_MODE: "mcp" },
      disabled: false,
    });
    assert.deepEqual(acpMcp.mcpServers["n8n-local"], {
      serverUrl: "http://10.0.0.2:5678/mcp",
      headers: { "X-Env": "lan" },
      disabled: false,
    });
    assert.equal(acpMcp.mcpServers["broken-stdio"], undefined);
    assert.equal(acpMcp.mcpServers["disabled-srv"], undefined);
    assert.equal(acpMcp.mcpServers["enabled-false-srv"], undefined);

    const acpSecond = await ensureAcpSharedEnvironment({ acpHomeDir: acpHome, agentDir, realHomeDir: realHome });
    assert.equal(acpSecond.mcpConfigWritten, false);

    const geminiMd = await readFile(join(acpHome, ".gemini", "config", "GEMINI.md"), "utf8");
    assert.ok(geminiMd.includes("codex-native-home/memories"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ensureAcpSharedEnvironment preserves user-owned MCP servers in mcp_config.json and removes disabled managed Pi MCP servers", async () => {
  const root = await mkdtemp(join(tmpdir(), "awp-acp-mcp-merge-"));
  try {
    const realHome = join(root, "real-home");
    const agentDir = join(realHome, ".pi", "agent");
    const acpHome = join(agentDir, "antigravity-home");
    const geminiCfg = join(acpHome, ".gemini", "config");
    await mkdir(agentDir, { recursive: true });
    await mkdir(geminiCfg, { recursive: true });

    // Pre-existing user custom MCPs: one unique ("user-local") and one colliding with Pi ("collide-srv")
    await writeFile(
      join(geminiCfg, "mcp_config.json"),
      JSON.stringify(
        {
          mcpServers: {
            "user-local": { command: "/opt/user-mcp", args: ["--serve"] },
            "collide-srv": { command: "/opt/my-own-collide", args: [] },
          },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );

    await writeFile(
      join(agentDir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "rea": { type: "stdio", command: "/usr/local/bin/rea", args: ["mcp"] },
          "collide-srv": { type: "stdio", command: "/usr/local/bin/pi-collide", args: [] },
        },
      }),
      "utf8",
    );

    const parsed = await readPiSharedMcpServers(agentDir);
    assert.equal(parsed.length, 2);

    const first = await ensureAcpSharedEnvironment({ acpHomeDir: acpHome, agentDir, realHomeDir: realHome });
    assert.equal(first.mcpConfigWritten, true);
    assert.deepEqual(first.mcpServerNames, ["rea"]);

    const afterFirst = JSON.parse(await readFile(join(geminiCfg, "mcp_config.json"), "utf8"));
    assert.deepEqual(afterFirst.mcpServers["user-local"], { command: "/opt/user-mcp", args: ["--serve"] });
    assert.deepEqual(afterFirst.mcpServers["collide-srv"], { command: "/opt/my-own-collide", args: [] });
    assert.deepEqual(afterFirst.mcpServers.rea, { command: "/usr/local/bin/rea", args: ["mcp"], disabled: false });

    // Disable "rea" in Pi mcp.json -> managed entry is cleanly removed while user entries survive untouched
    await writeFile(
      join(agentDir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "rea": { type: "stdio", command: "/usr/local/bin/rea", args: ["mcp"], enabled: false },
        },
      }),
      "utf8",
    );

    const second = await ensureAcpSharedEnvironment({ acpHomeDir: acpHome, agentDir, realHomeDir: realHome });
    assert.equal(second.mcpConfigWritten, true);
    assert.deepEqual(second.mcpServerNames, []);

    const afterSecond = JSON.parse(await readFile(join(geminiCfg, "mcp_config.json"), "utf8"));
    assert.equal(afterSecond.mcpServers.rea, undefined);
    assert.deepEqual(afterSecond.mcpServers["user-local"], { command: "/opt/user-mcp", args: ["--serve"] });
    assert.deepEqual(afterSecond.mcpServers["collide-srv"], { command: "/opt/my-own-collide", args: [] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
