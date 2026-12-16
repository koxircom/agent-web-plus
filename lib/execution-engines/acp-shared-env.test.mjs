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
  ensureAcpSharedEnvironment,
  extractMarkdownHeadingIndex,
  extractSshHostAliases,
} = await jiti.import("./acp-shared-env.ts");

test("extractSshHostAliases extracts only non-wildcard Host names and never leaks directives or secrets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "awp-acp-ssh-"));
  try {
    await writeFile(
      join(dir, "config"),
      [
        "# Commented Host fake-host",
        "Host haier haier-server 10.0.0.22 # inline comment",
        "  HostName 10.0.0.22",
        "  User root",
        "  IdentityFile ~/.ssh/id_ed25519_secret_name",
        "Host *",
        "  ServerAliveInterval 15",
        "Host nas synology 10.0.0.2",
        "  Port 2222",
        "Host *.internal !bastion",
      ].join("\n"),
      "utf8",
    );
    const aliases = await extractSshHostAliases(dir);
    assert.deepEqual(aliases, ["haier", "haier-server", "10.0.0.22", "nas", "synology", "10.0.0.2"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("extractMarkdownHeadingIndex captures h1-h3 with line numbers and skips fenced code blocks", () => {
  const md = [
    "# Global Rules",
    "intro",
    "```md",
    "# Not A Heading Inside Fence",
    "```",
    "## Deployment Pipeline",
    "### Odoo Five-Step Release",
    "#### Too Deep",
  ].join("\n");
  assert.deepEqual(extractMarkdownHeadingIndex(md), [
    "- L1: # Global Rules",
    "- L6: ## Deployment Pipeline",
    "- L7: ### Odoo Five-Step Release",
  ]);
});

test("ensureAcpSharedEnvironment links SSH/Git/GH, merges skills.json, writes <20KB GEMINI.md, and is idempotent", async () => {
  const root = await mkdtemp(join(tmpdir(), "awp-acp-shared-"));
  try {
    const realHome = join(root, "real-home");
    const agentDir = join(realHome, ".pi", "agent");
    const acpHome = join(agentDir, "antigravity-home");
    const realSsh = join(realHome, ".ssh");
    const piSkills = join(realHome, ".pi", "skills");
    const agentSkills = join(agentDir, "skills");
    const ghConfig = join(realHome, ".config", "gh");

    await mkdir(realSsh, { recursive: true });
    await mkdir(piSkills, { recursive: true });
    await mkdir(agentSkills, { recursive: true });
    await mkdir(ghConfig, { recursive: true });
    await mkdir(join(agentDir, "learning"), { recursive: true });
    await mkdir(join(acpHome, ".gemini", "config"), { recursive: true });

    await writeFile(join(realSsh, "config"), "Host haier 10.0.0.22\n  User root\nHost nas 10.0.0.2\n", "utf8");
    await writeFile(join(realSsh, "id_ed25519_test"), "DUMMY-KEY-CONTENT-MUST-NOT-LEAK\n", "utf8");
    await writeFile(join(realHome, ".gitconfig"), "[user]\n  name = Koxir\n", "utf8");
    await writeFile(join(agentDir, "APPEND_SYSTEM.md"), "# Core Policy\n- Always think in Chinese.\n", "utf8");
    const filler = Array.from({ length: 420 }, (_, i) => `Line ${i}: operational detail padding for testing large rules.`).join("\n");
    await writeFile(
      join(agentDir, "AGENTS.md"),
      `# Global Response & Execution Rules\n${filler}\n# Core Project & Operational Memory\n### Odoo Addon Deployment\n### Managed Network Devices\n`,
      "utf8",
    );

    await writeFile(
      join(acpHome, ".gemini", "config", "skills.json"),
      JSON.stringify({ inherits: [{ path: "/custom/inherited.json" }], entries: [{ path: "/custom/skills", exclude: ["demo"] }] }, null, 2),
      "utf8",
    );

    await mkdir(join(acpHome, ".ssh"), { recursive: true });
    await writeFile(join(acpHome, ".ssh", "known_hosts"), "10.0.0.22 ssh-ed25519 AAAATEST\n", "utf8");

    const first = await ensureAcpSharedEnvironment({
      acpHomeDir: acpHome,
      agentDir,
      realHomeDir: realHome,
    });

    assert.equal(first.sshLinked, true);
    assert.equal(first.sshTarget, resolve(realSsh));
    assert.equal(first.gitconfigLinked, true);
    assert.equal(first.ghConfigLinked, true);
    assert.equal(first.skillsConfigWritten, true);
    assert.equal(first.rulesWritten, true);
    assert.equal(first.pointerWritten, true);

    assert.equal((await lstat(join(acpHome, ".ssh"))).isSymbolicLink(), true);
    assert.equal(resolve(await readlink(join(acpHome, ".ssh"))), resolve(realSsh));
    assert.equal((await lstat(join(acpHome, ".gitconfig"))).isSymbolicLink(), true);
    assert.equal((await lstat(join(acpHome, ".config", "gh"))).isSymbolicLink(), true);

    const mergedKnownHosts = await readFile(join(realSsh, "known_hosts"), "utf8");
    assert.match(mergedKnownHosts, /10\.0\.0\.22 ssh-ed25519 AAAATEST/);

    const rawSkillsJson = await readFile(join(acpHome, ".gemini", "config", "skills.json"), "utf8");
    assert.notEqual(rawSkillsJson.charCodeAt(0), 0xfeff);
    const parsedSkills = JSON.parse(rawSkillsJson);
    assert.deepEqual(parsedSkills.inherits, [{ path: "/custom/inherited.json" }]);
    const entryPaths = parsedSkills.entries.map((e) => e.path);
    assert.ok(entryPaths.includes("/custom/skills"));
    assert.ok(entryPaths.includes(piSkills.replace(/\\/g, "/")));
    assert.ok(entryPaths.includes(agentSkills.replace(/\\/g, "/")));
    assert.ok(entryPaths.includes(".pi/skills"));

    const geminiMd = await readFile(join(acpHome, ".gemini", "config", "GEMINI.md"), "utf8");
    assert.ok(Buffer.byteLength(geminiMd, "utf8") <= 18_000);
    assert.ok(geminiMd.includes(AWP_SHARED_RULES_MARKER));
    assert.ok(geminiMd.includes("Always think in Chinese."));
    assert.ok(geminiMd.includes("Core Project & Operational Memory"));
    assert.ok(geminiMd.includes("Odoo Addon Deployment"));
    assert.ok(geminiMd.includes(".llm-wiki/wiki/index.md"));
    assert.ok(geminiMd.includes("`haier`"));
    assert.ok(geminiMd.includes("`10.0.0.22`"));
    assert.ok(!geminiMd.includes("DUMMY-KEY-CONTENT-MUST-NOT-LEAK"));

    const second = await ensureAcpSharedEnvironment({
      acpHomeDir: acpHome,
      agentDir,
      realHomeDir: realHome,
    });
    assert.equal(second.skillsConfigWritten, false);
    assert.equal(second.rulesWritten, false);
    assert.equal(second.pointerWritten, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ensureAcpSharedEnvironment falls back to agentDir/ssh when realHome/.ssh has no keys, and preserves user-owned GEMINI.md and .ssh keys", async () => {
  const root = await mkdtemp(join(tmpdir(), "awp-acp-fallback-"));
  try {
    const realHome = join(root, "real-home");
    const agentDir = join(realHome, ".pi", "agent");
    const acpHome = join(agentDir, "antigravity-home");

    await mkdir(join(realHome, ".ssh"), { recursive: true });
    await writeFile(join(realHome, ".ssh", "known_hosts"), "10.0.0.2 ssh-rsa AAAA\n", "utf8");
    await mkdir(join(agentDir, "ssh"), { recursive: true });
    await writeFile(join(agentDir, "ssh", "id_rsa_odoo_codex"), "FAKE-KEY\n", "utf8");

    await mkdir(join(acpHome, ".gemini", "config"), { recursive: true });
    await writeFile(join(acpHome, ".gemini", "config", "GEMINI.md"), "# My Custom Manual Rules\n", "utf8");

    const res = await ensureAcpSharedEnvironment({
      acpHomeDir: acpHome,
      agentDir,
      realHomeDir: realHome,
    });
    assert.equal(res.sshTarget, resolve(join(agentDir, "ssh")));
    assert.equal(res.sshLinked, true);
    assert.equal(res.rulesWritten, false);
    assert.equal(
      await readFile(join(acpHome, ".gemini", "config", "GEMINI.md"), "utf8"),
      "# My Custom Manual Rules\n",
    );

    await writeFile(join(realHome, ".ssh", "config"), "Host haier 10.0.0.22\n", "utf8");
    const upgraded = await ensureAcpSharedEnvironment({
      acpHomeDir: acpHome,
      agentDir,
      realHomeDir: realHome,
    });
    assert.equal(upgraded.sshTarget, resolve(join(realHome, ".ssh")));
    assert.equal(resolve(await readlink(join(acpHome, ".ssh"))), resolve(join(realHome, ".ssh")));

    const acpHomeCustom = join(agentDir, "antigravity-custom");
    await mkdir(join(acpHomeCustom, ".ssh"), { recursive: true });
    await writeFile(join(acpHomeCustom, ".ssh", "id_ed25519_custom"), "CUSTOM-KEY\n", "utf8");
    const customRes = await ensureAcpSharedEnvironment({
      acpHomeDir: acpHomeCustom,
      agentDir,
      realHomeDir: realHome,
    });
    assert.equal(customRes.sshLinked, false);
    assert.equal((await lstat(join(acpHomeCustom, ".ssh"))).isSymbolicLink(), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
