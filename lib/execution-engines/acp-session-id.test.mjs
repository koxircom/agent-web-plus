import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "@": process.cwd() } });
const { isAcpSessionId, encodeAcpSessionId, decodeAcpSessionId } = await jiti.import("./acp-session-id.ts");

test("acp session id round-trip and validation", () => {
  assert.equal(isAcpSessionId("acp:abc-12345"), true);
  assert.equal(isAcpSessionId("acp"), true);
  assert.equal(isAcpSessionId("codex:abc"), false);

  const encoded = encodeAcpSessionId("sess-42-abc");
  assert.equal(encoded, "acp:sess-42-abc");
  assert.equal(decodeAcpSessionId(encoded), "sess-42-abc");

  assert.throws(() => encodeAcpSessionId("acp:nested"), /格式不正确/);
  assert.throws(() => encodeAcpSessionId("bad\nid"), /格式不正确/);
  assert.throws(() => decodeAcpSessionId("codex:12345678"), /格式不正确/);
  assert.throws(() => decodeAcpSessionId("acp:a/b/c/d/e"), /格式不正确/);
  assert.throws(() => decodeAcpSessionId("acp:"), /格式不正确/);
});
