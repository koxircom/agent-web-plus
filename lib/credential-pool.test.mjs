import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const cfgMod = jiti("./omp-features-config.ts");
const poolMod = jiti("./credential-pool.ts");

test("credential pool maintains session affinity and rotates on failure", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-cred-pool-"));
  try {
    poolMod.resetCredentialPoolStateForTests();
    cfgMod.updateOmpFeaturesConfig({
      resilience: {
        credentialPoolEnabled: true,
        keyCooldownMs: 60_000,
        credentialPools: {
          openai: [
            { id: "key-a", label: "Alpha", apiKey: "sk-alpha-1111", enabled: true },
            { id: "key-b", label: "Bravo", apiKey: "sk-bravo-2222", enabled: true },
          ],
        },
      },
    }, dir);

    const first = poolMod.selectCredentialForSession("openai", "sess-1", { agentDir: dir, now: 1_000 });
    assert.ok(first);
    assert.equal(first.entryId, "key-a");
    assert.equal(first.rotated, false);

    // Subsequent call for same session keeps sticky pin
    const second = poolMod.selectCredentialForSession("openai", "sess-1", { agentDir: dir, now: 2_000 });
    assert.equal(second.entryId, "key-a");

    // Failure rotates session pin to key-b
    const rotated = poolMod.rotateCredentialAfterFailure("openai", "sess-1", { agentDir: dir, now: 3_000, error: "429" });
    assert.ok(rotated);
    assert.equal(rotated.entryId, "key-b");
    assert.equal(rotated.rotated, true);

    // If all keys cool down, returns null
    poolMod.markCredentialFailure("openai", "key-b", { agentDir: dir, now: 3_000, cooldownMs: 60_000 });
    assert.equal(poolMod.selectCredentialForSession("openai", "sess-1", { agentDir: dir, now: 4_000 }), null);

    // markCredentialSuccess immediately clears cooldown
    poolMod.markCredentialSuccess("openai", "key-a");
    const recovered = poolMod.selectCredentialForSession("openai", "sess-1", { agentDir: dir, now: 4_100 });
    assert.equal(recovered.entryId, "key-a");
  } finally {
    poolMod.resetCredentialPoolStateForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
