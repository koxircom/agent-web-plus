import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});
const {
  decodeCodexSessionId,
  encodeNativeCodexSessionId,
  isNativeCodexSessionId,
  NATIVE_CODEX_CONNECTION_ID,
} = await jiti.import("../codex-connection-session-id.ts");
const {
  isNativeCodexPreferred,
  readNativeCodexSettings,
  saveNativeCodexSettings,
} = await jiti.import("./codex-native-settings.ts");

test("native codex session IDs encode, decode, and never collide with bridge session IDs", () => {
  const threadId = "01950f40-1234-7abc-8def-1234567890ab";
  const encoded = encodeNativeCodexSessionId(threadId);
  assert.equal(encoded, `codex:native:${threadId}`);
  assert.equal(isNativeCodexSessionId(encoded), true);
  assert.equal(isNativeCodexSessionId(`codex:${threadId}`), false);
  assert.deepEqual(decodeCodexSessionId(encoded), {
    kind: "codex",
    format: "native",
    connectionId: NATIVE_CODEX_CONNECTION_ID,
    threadId,
  });
});

test("native codex settings default to native mode, mask apiKey, and respect explicit bridge connection IDs", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "awp-codex-native-cfg-"));
  try {
    const initial = await readNativeCodexSettings({ agentDir });
    assert.equal(initial.enabled, true);
    assert.equal(initial.mode, "native");
    assert.equal(initial.permissionPolicy, "bypass");

    assert.equal(await isNativeCodexPreferred(undefined, { agentDir }), true);
    assert.equal(await isNativeCodexPreferred("native", { agentDir }), true);
    assert.equal(await isNativeCodexPreferred("cc_123e4567-e89b-12d3-a456-426614174000", { agentDir }), false);
    assert.equal(await isNativeCodexPreferred("legacy", { agentDir }), false);

    const saved = await saveNativeCodexSettings(
      { apiKey: "sk-test-secret", baseUrl: "http://10.0.0.2:8317/v1/", permissionPolicy: "ask" },
      { agentDir },
    );
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.baseUrl, "http://10.0.0.2:8317/v1");
    assert.equal(saved.permissionPolicy, "ask");
    assert.equal(JSON.stringify(saved).includes("sk-test-secret"), false);

    const raw = JSON.parse(await readFile(join(agentDir, "codex-native-settings.json"), "utf8"));
    assert.equal(raw.apiKey, "sk-test-secret");

    await assert.rejects(
      () => saveNativeCodexSettings({ baseUrl: "ftp://invalid.example" }, { agentDir }),
      /仅支持 http:\/\/ 或 https:\/\//,
    );

    // Legacy bridge test isolation: when codex-native-settings.json does not exist and legacy url is enabled
    // WITHOUT a managed built-in Codex binary, implicit calls still fall back to legacy bridge.
    const legacyDir = await mkdtemp(join(tmpdir(), "awp-codex-legacy-only-"));
    try {
      await writeFile(
        join(legacyDir, "execution-engines.json"),
        JSON.stringify({ defaultEngine: "codex", codex: { enabled: true, url: "http://127.0.0.1:19099" } }),
        "utf8",
      );
      assert.equal(await isNativeCodexPreferred(undefined, { agentDir: legacyDir }), false);
      // Explicit "native" connection ID ALWAYS prefers built-in native Codex even when legacy config exists!
      assert.equal(await isNativeCodexPreferred("native", { agentDir: legacyDir }), true);

      // Once a managed built-in Codex binary is installed under <agentDir>/bin/codex, implicit calls prefer native!
      const { mkdir } = await import("node:fs/promises");
      await mkdir(join(legacyDir, "bin"), { recursive: true });
      await writeFile(join(legacyDir, "bin", process.platform === "win32" ? "codex.cmd" : "codex"), "#!/bin/sh\n", "utf8");
      assert.equal(await isNativeCodexPreferred(undefined, { agentDir: legacyDir }), true);
    } finally {
      await rm(legacyDir, { recursive: true, force: true });
    }
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});
