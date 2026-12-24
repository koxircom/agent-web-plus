import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const tmpAgentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-feishu-route-"));
const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
const prevPassword = process.env.PI_WEB_PASSWORD;
process.env.PI_CODING_AGENT_DIR = tmpAgentDir;
delete process.env.PI_WEB_PASSWORD;

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { GET, POST } = await jiti.import("./route.ts");

test("GET and POST /api/notifications/feishu store config and never expose raw webhook/secret", async (t) => {
  t.after(() => {
    fs.rmSync(tmpAgentDir, { recursive: true, force: true });
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevPassword === undefined) delete process.env.PI_WEB_PASSWORD;
    else process.env.PI_WEB_PASSWORD = prevPassword;
  });

  const postRes = await POST(
    new Request("http://127.0.0.1:30141/api/notifications/feishu", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:30141",
        Host: "127.0.0.1:30141",
      },
      body: JSON.stringify({
        action: "save",
        enabled: true,
        webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/secretHookValue9911",
        secret: "super-secret-value",
        callbackVerificationToken: "cb-verify-secret-42",
        messageFormat: "interactive",
        baseUrl: "https://awp.example.invalid",
      }),
    }),
  );
  assert.equal(postRes.status, 200);
  const postJson = await postRes.json();
  assert.equal(postJson.ok, true);
  assert.equal(postJson.summary.configured, true);
  assert.equal(postJson.summary.messageFormat, "interactive");
  assert.equal(postJson.summary.hasCallbackToken, true);
  assert.doesNotMatch(JSON.stringify(postJson), /secretHookValue9911|super-secret-value|cb-verify-secret-42/);

  const getRes = await GET(
    new Request("http://127.0.0.1:30141/api/notifications/feishu", {
      headers: { Host: "127.0.0.1:30141" },
    }),
  );
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.enabled, true);
  assert.equal(getJson.hasSecret, true);
  assert.equal(getJson.hasCallbackToken, true);
  assert.equal(getJson.messageFormat, "interactive");
  assert.doesNotMatch(JSON.stringify(getJson), /secretHookValue9911|super-secret-value|cb-verify-secret-42/);
});

test("POST /api/notifications/feishu saves App mode, encrypt key & askUserPending without exposing secrets", async (t) => {
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "awp-feishu-route-app-"));
  const pAgent = process.env.PI_CODING_AGENT_DIR;
  const pPass = process.env.PI_WEB_PASSWORD;
  process.env.PI_CODING_AGENT_DIR = dir2;
  delete process.env.PI_WEB_PASSWORD;
  t.after(() => {
    fs.rmSync(dir2, { recursive: true, force: true });
    if (pAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = pAgent;
    if (pPass === undefined) delete process.env.PI_WEB_PASSWORD;
    else process.env.PI_WEB_PASSWORD = pPass;
  });
  const postRes = await POST(
    new Request("http://127.0.0.1:30141/api/notifications/feishu", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:30141",
        Host: "127.0.0.1:30141",
      },
      body: JSON.stringify({
        action: "save",
        enabled: true,
        deliveryMode: "app",
        appId: "test_app_route_01",
        appSecret: "test-app-secret-route-01",
        receiveIdType: "open_id",
        receiveId: "ou_test_user_9911",
        callbackVerificationToken: "cb-verify-secret-42",
        callbackEncryptKey: "test-encrypt-route-01",
        messageFormat: "interactive",
        events: { askUserPending: false },
      }),
    }),
  );
  assert.equal(postRes.status, 200);
  const json = await postRes.json();
  assert.equal(json.ok, true);
  assert.equal(json.summary.deliveryMode, "app");
  assert.equal(json.summary.configured, true);
  assert.equal(json.summary.hasAppSecret, true);
  assert.equal(json.summary.hasCallbackEncryptKey, true);
  assert.equal(json.summary.receiveIdType, "open_id");
  assert.equal(json.summary.events.askUserPending, false);
  assert.doesNotMatch(
    JSON.stringify(json),
    /test_app_route_01|test-app-secret-route-01|ou_test_user_9911|test-encrypt-route-01|cb-verify-secret-42/,
  );
});
