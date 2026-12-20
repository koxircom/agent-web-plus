import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  createSessionShare,
  isValidShareToken,
  listSessionShares,
  readSessionShare,
  revokeSessionShare,
  sanitizeShareText,
} = await jiti.import("./session-share-store.ts");

test("sanitizeShareText thoroughly redacts API keys, Bearer tokens, Cookies, passwords, URLs, and private keys while keeping placeholders", () => {
  const sample = [
    "OPENAI_API_KEY=sk-proj-abc1234567890xyz987654",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.signature12345",
    "Cookie: pi_web_session=super_secret_cookie_value_123",
    "url: https://alice:MyPassw0rd!@10.0.0.2:8443/hook?token=secret_query_token_99&ok=1",
    '{"apiKey": "ghp_1234567890abcdefghijklmnop", "password": "hunter2_password"}',
    "curl --api-key=lin_api_abcdef1234567890xyz https://api.example.com",
    ["-----BEGIN " + "PRIVATE KEY-----", "MIIEvQIBADANBgkqhkiG", "-----END " + "PRIVATE KEY-----"].join("\n"),
    "SAFE_ENV=${MY_OPENAI_KEY}",
  ].join("\n");

  const { text, count } = sanitizeShareText(sample);
  assert.ok(count >= 8, `expected >= 8 redactions, got ${count}`);
  assert.doesNotMatch(text, /sk-proj-abc1234567890xyz/);
  assert.doesNotMatch(text, /eyJhbGciOi/);
  assert.doesNotMatch(text, /super_secret_cookie_value_123/);
  assert.doesNotMatch(text, /MyPassw0rd!/);
  assert.doesNotMatch(text, /secret_query_token_99/);
  assert.doesNotMatch(text, /ghp_1234567890/);
  assert.doesNotMatch(text, /hunter2_password/);
  assert.doesNotMatch(text, /lin_api_abcdef/);
  assert.doesNotMatch(text, /MIIEvQIBADANBgkqhkiG/);
  assert.match(text, /\[REDACTED\]/);
  assert.match(text, /\[REDACTED PRIVATE KEY\]/);
  assert.match(text, /SAFE_ENV=\$\{MY_OPENAI_KEY\}/);
});

test("session-share-store persists snapshots under PI_CODING_AGENT_DIR, enforces expiry, lists by owner, and returns null after revoke", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "awp-share-store-"));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    await rm(dir, { recursive: true, force: true });
  });

  const baseNow = Date.parse("2026-12-10T10:00:00.000Z");
  const entries = [
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "2026-12-10T10:00:00.000Z",
      message: { role: "user", content: "请调试接口，TOKEN=my_secret_token_999" },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: "2026-12-10T10:00:05.000Z",
      message: {
        role: "assistant",
        provider: "workbuddy2api",
        model: "deepseek-v4.1-flash",
        content: [
          { type: "thinking", thinking: "检查 Authorization: Bearer secret_think_tok" },
          { type: "toolCall", toolCallId: "tc1", toolName: "bash", input: { command: "echo Bearer abcdef123456" } },
          { type: "text", text: "已完成排查。" },
        ],
      },
    },
    {
      type: "message",
      id: "tr1",
      parentId: "a1",
      timestamp: "2026-12-10T10:00:06.000Z",
      message: {
        role: "toolResult",
        toolCallId: "tc1",
        toolName: "bash",
        content: [{ type: "text", text: "Cookie: session=abc12345678" }],
      },
    },
  ];

  const share24h = createSessionShare({
    sessionId: "sess-share-1",
    title: "分享测试",
    cwd: "/workspace/app",
    entries,
    leafId: "tr1",
    expiresIn: "24h",
    createdBy: "alice",
    nowMs: baseNow,
  });

  assert.ok(isValidShareToken(share24h.token));
  assert.ok(share24h.token.length >= 24);
  assert.ok(share24h.redactedCount >= 4);
  const serialized = JSON.stringify(share24h);
  assert.doesNotMatch(serialized, /my_secret_token_999/);
  assert.doesNotMatch(serialized, /secret_think_tok/);
  assert.doesNotMatch(serialized, /abcdef123456/);
  assert.doesNotMatch(serialized, /abc12345678/);

  // Active before expiry
  assert.ok(readSessionShare(share24h.token, { nowMs: baseNow + 1000 }));
  // Expired after 24h
  assert.equal(readSessionShare(share24h.token, { nowMs: baseNow + 24 * 3600 * 1000 + 1 }), null);
  // Path traversal or malformed tokens rejected
  assert.equal(readSessionShare("../etc/passwd"), null);
  assert.equal(readSessionShare("short"), null);

  const listed = listSessionShares({ sessionId: "sess-share-1", createdBy: "alice", nowMs: baseNow + 1000 });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].token, share24h.token);

  assert.equal(listSessionShares({ sessionId: "sess-share-1", createdBy: "bob", nowMs: baseNow + 1000 }).length, 0);

  // Revoke hides snapshot immediately
  const revoked = revokeSessionShare(share24h.token, baseNow + 2000);
  assert.ok(revoked?.revokedAt);
  assert.equal(readSessionShare(share24h.token, { nowMs: baseNow + 3000 }), null);
  assert.equal(listSessionShares({ sessionId: "sess-share-1", nowMs: baseNow + 3000 }).length, 0);

  // Never expiry stays valid far in the future
  const shareNever = createSessionShare({
    sessionId: "sess-share-1",
    title: "永久快照",
    cwd: "/workspace/app",
    entries,
    leafId: "tr1",
    expiresIn: "never",
    createdBy: "alice",
    nowMs: baseNow,
  });
  assert.equal(shareNever.expiresAt, null);
  assert.ok(readSessionShare(shareNever.token, { nowMs: baseNow + 365 * 24 * 3600 * 1000 }));
});
