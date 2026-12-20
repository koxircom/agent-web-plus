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
