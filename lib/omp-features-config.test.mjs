import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const mod = jiti("./omp-features-config.ts");

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "awp-omp-cfg-"));
}

test("getDefaultOmpFeaturesConfig returns safe enterprise defaults", () => {
  const cfg = mod.getDefaultOmpFeaturesConfig();
  assert.equal(cfg.version, 1);
  assert.equal(cfg.magicKeywords.enabled, true);
  assert.equal(cfg.gitSplitCommit.enabled, true);
  assert.equal(cfg.hashlineEdit.enabled, false);
  assert.equal(cfg.stagedEdits.enabled, false);
  assert.equal(cfg.watchdog.enabled, false);
  assert.equal(cfg.ttsr.enabled, true);
  assert.equal(cfg.ttsr.interruptMode, "always");
});

test("updateOmpFeaturesConfig preserves existing API keys on partial redacted updates and masks on read", () => {
  const dir = makeTmpDir();
  try {
    mod.updateOmpFeaturesConfig({
      resilience: {
        credentialPoolEnabled: true,
        credentialPools: {
          openai: [
            { id: "k1", label: "主 Key", apiKey: "sk-secret-alpha-1234", enabled: true },
            { id: "k2", label: "备 Key", apiKey: "sk-secret-bravo-5678", enabled: true },
          ],
        },
      },
    }, dir);

    // Partial update omits apiKey -> must preserve existing secret on disk
    const updated = mod.updateOmpFeaturesConfig({
      resilience: {
        credentialPools: {
          openai: [
            { id: "k1", label: "主 Key 改名", enabled: true },
            { id: "k2", label: "备 Key", enabled: false },
          ],
        },
      },
    }, dir);

    assert.equal(updated.resilience.credentialPools.openai.length, 2);
    assert.equal(updated.resilience.credentialPools.openai[0].apiKey, "sk-secret-alpha-1234");
    assert.equal(updated.resilience.credentialPools.openai[0].label, "主 Key 改名");
    assert.equal(updated.resilience.credentialPools.openai[1].enabled, false);

    const redacted = mod.redactOmpFeaturesConfig(updated);
    const entry = redacted.resilience.credentialPools.openai[0];
    assert.equal(entry.hasKey, true);
    assert.ok(!("apiKey" in entry));
    assert.equal(entry.keyPreview, "sk-s***1234");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
