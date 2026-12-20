import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "@": process.cwd() } });
const { readAcpSettings, saveAcpSettings, toPublicAcpSettings } = await jiti.import("./acp-settings.ts");

test("acp settings persist privately with masked public output", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-settings-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const initial = await readAcpSettings({ agentDir: dir });
  assert.equal(initial.enabled, true);
  assert.equal(initial.permissionPolicy, "ask");
  assert.equal(toPublicAcpSettings(initial).hasApiKey, false);

  const saved = await saveAcpSettings(
    {
      enabled: false,
      permissionPolicy: "accept-edits",
      sandbox: true,
      defaultModel: "gemini-4-neon-high",
      apiKey: "AIza-test-secret",
    },
    { agentDir: dir },
  );
  assert.equal(saved.enabled, false);
  assert.equal(saved.permissionPolicy, "accept-edits");
  assert.equal(saved.sandbox, true);
  assert.equal(saved.hasApiKey, true);
  assert.equal("apiKey" in saved, false);

  const fileMode = statSync(join(dir, "acp-settings.json")).mode & 0o777;
  assert.equal(fileMode, 0o600);

  const cleared = await saveAcpSettings({ clearApiKey: true }, { agentDir: dir });
  assert.equal(cleared.hasApiKey, false);
  await assert.rejects(() => saveAcpSettings({ permissionPolicy: "invalid" }, { agentDir: dir }), /permissionPolicy/);
});

test("acp dual profiles switch cleanly and preserve per-profile edits without clobbering", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-profiles-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const seeded = await saveAcpSettings(
    {
      profiles: [
        {
          id: "local-container",
          name: "Antigravity 容器",
          binaryPath: "/root/.pi/agent/bin/agy",
          homeDir: join(dir, "home-container"),
          permissionPolicy: "bypass",
          sandbox: false,
          defaultModel: "",
        },
        {
          id: "windows-pc",
          name: "Antigravity Windows 本机",
          binaryPath: "/root/.pi/agent/bin/agy-win-ssh",
          homeDir: join(dir, "home-win"),
          permissionPolicy: "ask",
          sandbox: true,
          defaultModel: "gemini-4-neon-high",
        },
      ],
    },
    { agentDir: dir },
  );
  assert.equal(seeded.activeProfileId, "local-container");
  assert.equal(seeded.binaryPath, "/root/.pi/agent/bin/agy");
  assert.equal(seeded.permissionPolicy, "bypass");

  // Edit active profile's model, then switch to Windows profile and back.
  await saveAcpSettings({ defaultModel: "gemini-4-carbon-high" }, { agentDir: dir });
  const switched = await saveAcpSettings({ activeProfileId: "windows-pc" }, { agentDir: dir });
  assert.equal(switched.activeProfileId, "windows-pc");
  assert.equal(switched.binaryPath, "/root/.pi/agent/bin/agy-win-ssh");
  assert.equal(switched.permissionPolicy, "ask");
  assert.equal(switched.sandbox, true);
  assert.equal(switched.defaultModel, "gemini-4-neon-high");

  const back = await saveAcpSettings({ activeProfileId: "local-container" }, { agentDir: dir });
  assert.equal(back.activeProfileId, "local-container");
  assert.equal(back.defaultModel, "gemini-4-carbon-high");
  assert.equal(back.permissionPolicy, "bypass");

  await assert.rejects(() => saveAcpSettings({ activeProfileId: "nonexistent" }, { agentDir: dir }), /未找到/);
});
