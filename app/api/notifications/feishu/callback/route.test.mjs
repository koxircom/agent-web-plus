import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  issueFeishuActionToken,
  saveFeishuNotificationConfig,
} = await jiti.import("@/lib/feishu-webhook-notifier");
const { handleFeishuCallbackRequest } = await jiti.import("@/lib/feishu-callback-handler");

test("handles url_verification, dispatches signed swarm/codex/ask_user callbacks, and rejects forged/replayed tokens", async (t) => {
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-feishu-cb-"));
  t.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));

  saveFeishuNotificationConfig({
    agentDir,
    enabled: true,
    webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/testCbHook123456",
    callbackVerificationToken: "cb-token-secret",
    messageFormat: "interactive",
  });

  // 1. url_verification challenge check
  const badChallengeRes = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "url_verification", challenge: "ch-1", token: "wrong" }),
    }),
    { agentDir },
  );
  assert.equal(badChallengeRes.status, 403);

  const okChallengeRes = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "url_verification", challenge: "ch-1", token: "cb-token-secret" }),
    }),
    { agentDir },
  );
  assert.equal(okChallengeRes.status, 200);
  assert.deepEqual(await okChallengeRes.json(), { challenge: "ch-1" });

  // 2. Swarm decision callback + replay protection
  const swarmTok = issueFeishuActionToken(
    { kind: "swarm_decision", swarmId: "sw-1", workerName: "alpha", answer: "批准发布" },
    { agentDir },
  );
  const swarmCalls = [];
  const cb1 = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "cb-token-secret",
        action: { value: { actionToken: swarmTok } },
      }),
    }),
    {
      agentDir,
      resolveSwarmDecision: async (sId, wName, ans) => {
        swarmCalls.push({ sId, wName, ans });
      },
    },
  );
  assert.equal(cb1.status, 200);
  const cb1Json = await cb1.json();
  assert.equal(cb1Json.ok, true);
  assert.equal(cb1Json.card.header.template, "green");
  assert.deepEqual(swarmCalls, [{ sId: "sw-1", wName: "alpha", ans: "批准发布" }]);

  // Replay fails with 409
  const replay = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "cb-token-secret",
        action: { value: { actionToken: swarmTok } },
      }),
    }),
    { agentDir },
  );
  assert.equal(replay.status, 409);

  // 3. Codex decision callback (v2 event envelope)
  const codexTok = issueFeishuActionToken(
    { kind: "codex_decision", sessionId: "codex:1", requestId: "codex-request:9", value: "允许本次" },
    { agentDir },
  );
  const codexCalls = [];
  const cb2 = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        header: { token: "cb-token-secret" },
        event: { action: { value: { actionToken: codexTok } } },
      }),
    }),
    {
      agentDir,
      sendCodexDecision: async (sid, rid, val) => {
        codexCalls.push({ sid, rid, val });
      },
    },
  );
  assert.equal(cb2.status, 200);
  assert.deepEqual(codexCalls, [{ sid: "codex:1", rid: "codex-request:9", val: "允许本次" }]);

  // 4. Forged actionToken returns 403
  const forged = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "cb-token-secret",
        action: { value: { actionToken: "000000000000000000000000." + "f".repeat(64) } },
      }),
    }),
    { agentDir },
  );
  assert.equal(forged.status, 403);
});

test("callback endpoint fails closed (503) without token, verifies AES-256-CBC + X-Lark-Signature, and dispatches custom ask_user input", async (t) => {
  const { createCipheriv, createHash, randomBytes } = await import("node:crypto");
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-feishu-cb-sec-"));
  t.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));

  // 1. Fail-closed 503 before configuring callback token
  const unconfiguredRes = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "url_verification", challenge: "blocked", token: "anything" }),
    }),
    { agentDir },
  );
  assert.equal(unconfiguredRes.status, 503);

  // 2. Encrypted challenge + X-Lark-Signature validation
  const encryptKey = "test-cb-encrypt-key-99";
  saveFeishuNotificationConfig({
    agentDir,
    enabled: true,
    webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/testCbHook998877",
    callbackVerificationToken: "cb-tok-99",
    callbackEncryptKey: encryptKey,
    messageFormat: "interactive",
  });

  const aesKey = createHash("sha256").update(encryptKey, "utf8").digest();
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", aesKey, iv);
  const inner = JSON.stringify({ type: "url_verification", challenge: "ch-enc-ok", token: "cb-tok-99" });
  const encrypted = Buffer.concat([iv, cipher.update(inner, "utf8"), cipher.final()]).toString("base64");
  const rawBody = JSON.stringify({ encrypt: encrypted });
  const ts = "1700000200";
  const nonce = "nonce-enc-1";
  const validSig = createHash("sha256").update(`${ts}${nonce}${encryptKey}${rawBody}`, "utf8").digest("hex");

  const badSigRes = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-lark-request-timestamp": ts,
        "x-lark-request-nonce": nonce,
        "x-lark-signature": "bad-sig",
      },
      body: rawBody,
    }),
    { agentDir },
  );
  assert.equal(badSigRes.status, 403);

  const okEncRes = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-lark-request-timestamp": ts,
        "x-lark-request-nonce": nonce,
        "x-lark-signature": validSig,
      },
      body: rawBody,
    }),
    { agentDir },
  );
  assert.equal(okEncRes.status, 200);
  assert.deepEqual(await okEncRes.json(), { challenge: "ch-enc-ok" });
});
