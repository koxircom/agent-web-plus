import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  consumeFeishuActionToken,
  flushFeishuWebhookNotifications,
  generateFeishuSign,
  getFeishuNotificationSummary,
  issueFeishuActionToken,
  isTestRunnerProcess,
  maskWebhookUrl,
  notifyAskUserInteractive,
  notifyCodexAttentionNative,
  notifyDurableRunTerminal,
  notifySwarmEvent,
  resetFeishuRateLimitForTests,
  saveFeishuNotificationConfig,
  sendFeishuTestNotification,
  verifyFeishuCallbackToken,
  verifyFeishuLarkSignature,
  decryptFeishuEncryptedPayload,
  getFeishuTenantAccessToken,
} from "./feishu-webhook-notifier.ts";

test("saves masked config, validates URL, and preserves existing webhook/secret when omitted", (t) => {
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-feishu-cfg-"));
  t.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));

  assert.throws(() => saveFeishuNotificationConfig({
    agentDir,
    enabled: true,
    webhookUrl: "https://example.invalid/hook/123",
  }));

  const fakeHook = "https://open.feishu.cn/open-apis/bot/v2/hook/abcdef1234567890";
  const s1 = saveFeishuNotificationConfig({
    agentDir,
    enabled: true,
    webhookUrl: fakeHook,
    secret: "test-secret-xyz",
    baseUrl: "https://awp.example.invalid/?foo=bar",
  });
  assert.equal(s1.enabled, true);
  assert.equal(s1.configured, true);
  assert.equal(s1.webhookMasked, "https://open.feishu.cn/open-apis/bot/v2/hook/abcd****7890");
  assert.equal(s1.hasSecret, true);
  assert.equal(s1.baseUrl, "https://awp.example.invalid/");
  assert.doesNotMatch(JSON.stringify(s1), /abcdef1234567890|test-secret-xyz/);

  const s2 = saveFeishuNotificationConfig({
    agentDir,
    enabled: false,
  });
  assert.equal(s2.enabled, false);
  assert.equal(s2.hasSecret, true);
  assert.equal(maskWebhookUrl(fakeHook), s2.webhookMasked);
});

test("delivers signed privacy-safe notifications and deduplicates identical terminal events", async (t) => {
  const prevDisable = process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  t.after(() => { if (prevDisable === undefined) delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS; else process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS = prevDisable; });
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-feishu-send-"));
  t.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));

  const fakeHook = "https://open.feishu.cn/open-apis/bot/v2/hook/testtoken99887766";
  saveFeishuNotificationConfig({
    agentDir,
    enabled: true,
    webhookUrl: fakeHook,
    secret: "my-bot-secret",
    baseUrl: "https://awp.example.invalid",
  });

  const sentBodies = [];
  const fetchImpl = async (_url, init) => {
    sentBodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ code: 0 }), { status: 200 });
  };

  assert.equal(notifyDurableRunTerminal({
    agentDir,
    runId: "run-1",
    sessionId: "sess-abc",
    status: "completed",
    durationMs: 12_400,
    fetchImpl,
  }), true);
  assert.equal(notifyDurableRunTerminal({
    agentDir,
    runId: "run-1",
    sessionId: "sess-abc",
    status: "completed",
    durationMs: 12_400,
    fetchImpl,
  }), false);

  assert.equal(notifySwarmEvent({
    agentDir,
    swarmId: "swarm-1",
    event: "decision_needed",
    status: "waiting_decision",
    sessionId: "sess-abc",
    workerName: "worker-alpha",
    fetchImpl,
  }), true);

  const testOutcome = await sendFeishuTestNotification({ agentDir, fetchImpl });
  assert.equal(testOutcome.ok, true);
  await flushFeishuWebhookNotifications();

  assert.equal(sentBodies.length, 3);
  for (const body of sentBodies) {
    assert.equal(body.msg_type, "text");
    assert.ok(body.timestamp);
    assert.equal(body.sign, generateFeishuSign("my-bot-secret", body.timestamp));
    assert.doesNotMatch(body.content.text, /my-bot-secret|testtoken99887766/);
  }
  const summary = getFeishuNotificationSummary(agentDir);
  assert.ok(summary.recentDeliveries.length >= 3);
});

test("fails closed in test runner without fetchImpl and enforces per-minute live rate limit", async (t) => {
  const prevDisable = process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  t.after(() => { if (prevDisable === undefined) delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS; else process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS = prevDisable; });
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-feishu-guard-"));
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    resetFeishuRateLimitForTests();
    fs.rmSync(agentDir, { recursive: true, force: true });
  });

  assert.equal(isTestRunnerProcess(), true);
  saveFeishuNotificationConfig({
    agentDir,
    enabled: true,
    webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/testGuardHook001122",
  });

  let liveCalls = 0;
  globalThis.fetch = async () => {
    liveCalls += 1;
    return new Response(JSON.stringify({ code: 0 }), { status: 200 });
  };

  assert.equal(notifyDurableRunTerminal({
    agentDir,
    runId: "guard-run-1",
    sessionId: "sess-guard",
    status: "completed",
  }), false);
  assert.equal(notifySwarmEvent({
    agentDir,
    swarmId: "guard-swarm-1",
    event: "completed",
    status: "completed",
  }), false);
  const blockedTest = await sendFeishuTestNotification({ agentDir });
  assert.deepEqual(blockedTest, { ok: false, status: "rejected", reason: "blocked_in_test_env" });
  assert.equal(liveCalls, 0);
  assert.equal(getFeishuNotificationSummary(agentDir).recentDeliveries.length, 0);

  resetFeishuRateLimitForTests();
  let accepted = 0;
  for (let i = 0; i < 25; i += 1) {
    if (notifySwarmEvent({
      agentDir,
      swarmId: `burst-${i}`,
      event: "completed",
      status: "completed",
      allowInTests: true,
    })) {
      accepted += 1;
    }
  }
  await flushFeishuWebhookNotifications();
  assert.equal(accepted, 20);
  assert.equal(liveCalls, 20);
});

test("builds interactive cards with one-time action tokens, preserves Codex privacy, and blocks token replay/expiry", async (t) => {
  const prevDisable = process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  t.after(() => { if (prevDisable === undefined) delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS; else process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS = prevDisable; });
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-feishu-card-"));
  t.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));

  const fakeHook = "https://open.feishu.cn/open-apis/bot/v2/hook/testInteractive001";
  const saved = saveFeishuNotificationConfig({
    agentDir,
    enabled: true,
    webhookUrl: fakeHook,
    secret: "card-secret-1",
    callbackVerificationToken: "verify-tok-xyz",
    messageFormat: "interactive",
    baseUrl: "https://awp.example.invalid",
  });
  assert.equal(saved.messageFormat, "interactive");
  assert.equal(saved.hasCallbackToken, true);
  assert.doesNotMatch(JSON.stringify(saved), /verify-tok-xyz/);
  assert.equal(verifyFeishuCallbackToken("verify-tok-xyz", agentDir), true);
  assert.equal(verifyFeishuCallbackToken("wrong-tok", agentDir), false);

  const payloads = [];
  const fetchImpl = async (_url, init) => {
    payloads.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ code: 0 }), { status: 200 });
  };

  assert.equal(notifySwarmEvent({
    agentDir,
    swarmId: "swarm-card-1",
    event: "decision_needed",
    status: "waiting_decision",
    sessionId: "sess-card-1",
    workerName: "alpha",
    options: ["继续合并", "回退重跑"],
    fetchImpl,
  }), true);

  assert.equal(notifyCodexAttentionNative({
    agentDir,
    sessionId: "codex:0190-card",
    requestId: "codex-request:req-1",
    kind: "manual-action",
    fetchImpl,
  }), true);

  assert.equal(notifyAskUserInteractive({
    agentDir,
    sessionId: "sess-pi-1",
    requestId: "req-ask-1",
    options: ["方案A", "方案B"],
    fetchImpl,
  }), true);

  await flushFeishuWebhookNotifications();
  assert.equal(payloads.length, 3);
  for (const p of payloads) {
    assert.equal(p.msg_type, "interactive");
    assert.ok(p.card?.header?.title?.content);
  }

  // Extract first swarm decision action token and verify single-use + replay defense
  const swarmActions = payloads[0].card.elements.find((e) => e.tag === "action").actions;
  assert.equal(swarmActions[0].text.content, "继续合并");
  const tok = swarmActions[0].value.actionToken;
  const firstUse = consumeFeishuActionToken(tok, { agentDir });
  assert.equal(firstUse.ok, true);
  assert.deepEqual(firstUse.payload, {
    kind: "swarm_decision",
    swarmId: "swarm-card-1",
    workerName: "alpha",
    answer: "继续合并",
  });
  assert.deepEqual(consumeFeishuActionToken(tok, { agentDir }), { ok: false, reason: "replayed" });

  // Expired token is rejected
  const expTok = issueFeishuActionToken(
    { kind: "ask_user_reply", sessionId: "s1", requestId: "r1", value: "yes" },
    { agentDir, ttlMs: 1_000, nowMs: 1_000_000 },
  );
  assert.deepEqual(consumeFeishuActionToken(expTok, { agentDir, nowMs: 2_000_000 }), { ok: false, reason: "expired" });
  assert.deepEqual(consumeFeishuActionToken("bad.token", { agentDir }), { ok: false, reason: "invalid" });
});

test("verifyFeishuCallbackToken fails closed when unconfigured and App mode caches tenant tokens & verifies AES-256-CBC + X-Lark-Signature", async (t) => {
  const { createCipheriv, createHash, randomBytes } = await import("node:crypto");
  const prevDisable = process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  t.after(() => {
    if (prevDisable === undefined) delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
    else process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS = prevDisable;
    resetFeishuRateLimitForTests();
  });

  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-feishu-app-"));
  t.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));

  // Fail-closed when callback token is not configured
  assert.equal(verifyFeishuCallbackToken(undefined, agentDir), false);
  assert.equal(verifyFeishuCallbackToken("any-token", agentDir), false);

  const saved = saveFeishuNotificationConfig({
    agentDir,
    enabled: true,
    deliveryMode: "app",
    appId: "test_app_id_001",
    appSecret: "test-app-secret-001",
    receiveIdType: "chat_id",
    receiveId: "oc_test_chat_998877",
    callbackVerificationToken: "verify-tok-app",
    callbackEncryptKey: "test-encrypt-key-001",
    messageFormat: "interactive",
    baseUrl: "https://awp.example.invalid",
  });
  assert.equal(saved.configured, true);
  assert.equal(saved.deliveryMode, "app");
  assert.equal(saved.hasAppSecret, true);
  assert.equal(saved.hasCallbackEncryptKey, true);
  assert.doesNotMatch(JSON.stringify(saved), /test_app_id_001|test-app-secret-001|oc_test_chat_998877|test-encrypt-key-001/);

  // Test AES-256-CBC + X-Lark-Signature verification
  const key = createHash("sha256").update("test-encrypt-key-001", "utf8").digest();
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  const plainJson = JSON.stringify({ type: "url_verification", challenge: "enc-ch-1", token: "verify-tok-app" });
  const encryptedBase64 = Buffer.concat([iv, cipher.update(plainJson, "utf8"), cipher.final()]).toString("base64");
  const decrypted = decryptFeishuEncryptedPayload(encryptedBase64, agentDir);
  assert.deepEqual(decrypted, { type: "url_verification", challenge: "enc-ch-1", token: "verify-tok-app" });

  const rawBody = JSON.stringify({ encrypt: encryptedBase64 });
  const ts = "1700000100";
  const nonce = "nonce-123";
  const sig = createHash("sha256").update(`${ts}${nonce}test-encrypt-key-001${rawBody}`, "utf8").digest("hex");
  assert.equal(verifyFeishuLarkSignature(rawBody, { timestamp: ts, nonce, signature: sig }, agentDir), true);
  assert.equal(verifyFeishuLarkSignature(rawBody, { timestamp: ts, nonce, signature: "0".repeat(64) }, agentDir), false);

  // Test App mode token caching & IM message dispatch
  let authCalls = 0;
  const msgCalls = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.includes("tenant_access_token")) {
      authCalls += 1;
      return new Response(JSON.stringify({ code: 0, tenant_access_token: `t-tok-${authCalls}`, expire: 7200 }), { status: 200 });
    }
    msgCalls.push({ url: u, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ code: 0 }), { status: 200 });
  };

  const t1 = await getFeishuTenantAccessToken("test_app_id_001", "test-app-secret-001", { fetchImpl });
  const t2 = await getFeishuTenantAccessToken("test_app_id_001", "test-app-secret-001", { fetchImpl });
  assert.equal(t1, "t-tok-1");
  assert.equal(t2, "t-tok-1");
  assert.equal(authCalls, 1);

  assert.equal(notifyAskUserInteractive({
    agentDir,
    sessionId: "sess-app-1",
    requestId: "req-app-1",
    question: "请选择发布策略",
    method: "custom",
    options: ["灰度验证", "暂缓"],
    fetchImpl,
  }), true);
  await flushFeishuWebhookNotifications();

  assert.equal(msgCalls.length, 1);
  assert.match(msgCalls[0].url, /receive_id_type=chat_id/);
  assert.equal(msgCalls[0].headers.Authorization, "Bearer t-tok-1");
  assert.equal(msgCalls[0].body.receive_id, "oc_test_chat_998877");
  assert.equal(msgCalls[0].body.msg_type, "interactive");
  const cardObj = JSON.parse(msgCalls[0].body.content);
  assert.match(cardObj.elements[0].text.content, /请选择发布策略/);

  // Event toggle askUserPending = false blocks notice
  saveFeishuNotificationConfig({ agentDir, events: { askUserPending: false } });
  assert.equal(notifyAskUserInteractive({
    agentDir,
    sessionId: "sess-app-1",
    requestId: "req-app-2",
    question: "disabled",
    options: ["Yes"],
    fetchImpl,
  }), false);
});

test("engine-aware headings, session title, queue batch summary, and configurable minDurationSeconds gating", async () => {
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-feishu-v1484-"));
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ code: 0 }), { status: 200 });
  };

  const prevDisableFeishu = process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  try {
    const saved = saveFeishuNotificationConfig({
      agentDir,
      enabled: true,
      webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test-v1484-token",
      baseUrl: "https://awp.koxir.com:30141/",
      minDurationSeconds: 15,
    });
    assert.equal(saved.minDurationSeconds, 15);
    assert.equal(saved.baseUrl, "https://awp.koxir.com:30141/");

    // Completed turn below 15s threshold is skipped when enforceMinDuration is true
    assert.equal(notifyDurableRunTerminal({
      agentDir,
      runId: "r-short",
      sessionId: "acp:short-1",
      source: "antigravity",
      sessionTitle: "短任务测试",
      status: "completed",
      durationMs: 8_000,
      stopReason: "stop",
      enforceMinDuration: true,
      allowInTests: true,
      fetchImpl,
    }), false);
    await flushFeishuWebhookNotifications();
    assert.equal(sent.length, 0);

    // Failed turn below 15s threshold STILL notifies immediately with accurate engine title
    assert.equal(notifyDurableRunTerminal({
      agentDir,
      runId: "r-fail-fast",
      sessionId: "codex:native:thread-1",
      source: "codex",
      sessionTitle: "优化登录鉴权",
      status: "failed",
      durationMs: 2_000,
      stopReason: "error",
      enforceMinDuration: true,
      allowInTests: true,
      fetchImpl,
    }), true);
    await flushFeishuWebhookNotifications();
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.content.text, /^Codex 任务执行失败 · 优化登录鉴权\n/);
    assert.match(sent[0].body.content.text, /https:\/\/awp\.koxir\.com:30141\/\?session=codex%3Anative%3Athread-1/);

    // Drained multi-task queue batch >= 15s emits ONE Antigravity summary with title + queue count
    assert.equal(notifyDurableRunTerminal({
      agentDir,
      runId: "r-batch-final",
      sessionId: "acp:4a1c94e8-7c8d-4d2b-85fb-579338c1209f",
      source: "antigravity",
      sessionTitle: "  修复 2023-05-23 汇率倒挂\n与毛利核对  ",
      status: "completed",
      durationMs: 301_000,
      stopReason: "stop",
      queuedTaskCount: 3,
      enforceMinDuration: true,
      allowInTests: true,
      fetchImpl,
    }), true);
    await flushFeishuWebhookNotifications();
    assert.equal(sent.length, 2);
    const text2 = sent[1].body.content.text;
    assert.match(text2, /^Antigravity 任务已完成 · 修复 2023-05-23 汇率倒挂 与毛利核对\n/);
    assert.match(text2, /耗时 5m1s · 共完成 3 个队列任务 · 原因 stop/);
    assert.match(text2, /https:\/\/awp\.koxir\.com:30141\/\?session=acp%3A4a1c94e8/);

    // Generic placeholder title is omitted cleanly without trailing separator
    assert.equal(notifyDurableRunTerminal({
      agentDir,
      runId: "r-placeholder",
      sessionId: "acp:placeholder-1",
      sessionTitle: "New chat",
      status: "completed",
      durationMs: 20_000,
      stopReason: "stop",
      enforceMinDuration: true,
      allowInTests: true,
      fetchImpl,
    }), true);
    await flushFeishuWebhookNotifications();
    assert.equal(sent.length, 3);
    assert.match(sent[2].body.content.text, /^Antigravity 任务已完成\n/);
    assert.equal(sent[2].body.content.text.includes("New chat"), false);
  } finally {
    if (prevDisableFeishu === undefined) delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
    else process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS = prevDisableFeishu;
    fs.rmSync(agentDir, { recursive: true, force: true });
  }
});
