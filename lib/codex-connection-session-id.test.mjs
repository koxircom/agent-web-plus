import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const api = await jiti.import("./codex-connection-session-id.ts");

const threadId = "11111111-2222-4333-8444-555555555555";
const otherThreadId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const connectionA = "cc_12345678-1234-4234-8234-123456789abc";
const connectionB = "cc_87654321-4321-4321-8321-cba987654321";

test("旧格式始终映射 legacy，且可按旧格式往返", () => {
  const oldId = "codex:" + threadId;
  const decoded = api.decodeCodexSessionId(oldId);

  assert.deepEqual(decoded, {
    kind: "codex",
    format: "legacy",
    connectionId: "legacy",
    threadId,
  });
  assert.equal(api.encodeLegacyCodexSessionId(decoded.threadId), oldId);
  assert.deepEqual(api.classifySessionId(oldId), decoded);
});

test("新格式携带稳定连接来源，同 thread 在不同连接上不会碰撞", () => {
  const first = api.encodeCodexSessionId(connectionA, threadId);
  const second = api.encodeCodexSessionId(connectionB, threadId);

  assert.equal(first, "codex:" + connectionA + ":" + threadId);
  assert.equal(second, "codex:" + connectionB + ":" + threadId);
  assert.notEqual(first, second);
  assert.notEqual(first, api.encodeLegacyCodexSessionId(threadId));
  assert.deepEqual(api.decodeCodexSessionId(first), {
    kind: "codex",
    format: "connection",
    connectionId: connectionA,
    threadId,
  });
  assert.deepEqual(api.decodeCodexSessionId(second), {
    kind: "codex",
    format: "connection",
    connectionId: connectionB,
    threadId,
  });
  assert.equal(api.classifySessionId(first).kind, "codex");
  assert.equal(api.encodeCodexSessionId(connectionA, otherThreadId), "codex:" + connectionA + ":" + otherThreadId);
  assert.throws(
    () => api.encodeCodexSessionId("legacy", threadId),
    (error) => error.code === "INVALID_SESSION_ID",
  );
  assert.throws(
    () => api.encodeCodexSessionId(connectionA + ":extra", threadId),
    (error) => error.code === "INVALID_SESSION_ID",
  );
});

test("畸形 Codex 命名空间拒绝解析且不会被分类为 Pi", () => {
  const malformed = [
    "codex",
    "codex:",
    "codex:not-a-thread",
    "codex:" + threadId + ":" + otherThreadId,
    "codex:" + connectionA,
    "codex:" + connectionA + ":" + threadId + ":extra",
    "codex:" + connectionA.toUpperCase() + ":" + threadId,
    "codex:" + connectionA + ":" + otherThreadId.toUpperCase(),
  ];

  for (const value of malformed) {
    assert.throws(
      () => api.decodeCodexSessionId(value),
      (error) => error.code === "INVALID_SESSION_ID",
    );
    assert.deepEqual(api.classifySessionId(value), {
      kind: "invalid-codex",
      sessionId: value,
    });
  }

  assert.deepEqual(api.classifySessionId("pi:" + threadId), {
    kind: "pi",
    sessionId: "pi:" + threadId,
  });
  assert.equal(api.classifySessionId(null).kind, "invalid");
});

test("来源必须精确存在；旧会话只解析到 legacy，不回退到其他连接", () => {
  const newId = api.encodeCodexSessionId(connectionA, threadId);
  const oldId = api.encodeLegacyCodexSessionId(threadId);

  assert.equal(api.resolveCodexSessionConnectionId(newId, [connectionA, connectionB]), connectionA);
  assert.throws(
    () => api.resolveCodexSessionConnectionId(newId, [connectionB]),
    (error) => error.code === "CONNECTION_SOURCE_MISSING",
  );
  assert.equal(api.resolveCodexSessionConnectionId(oldId, ["legacy"]), "legacy");
  assert.throws(
    () => api.resolveCodexSessionConnectionId(oldId, [connectionA]),
    (error) => error.code === "CONNECTION_SOURCE_MISSING",
  );
});
