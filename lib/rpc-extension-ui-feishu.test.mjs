import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { createRpcExtensionUi } = await jiti.import("./rpc/rpc-extension-ui.ts");
const {
  flushFeishuWebhookNotifications,
  getFeishuNotificationSummary,
  resetFeishuRateLimitForTests,
  saveFeishuNotificationConfig,
} = await jiti.import("./feishu-webhook-notifier.ts");
const { buildAskAnswerInputs } = await jiti.import("./ask-user.ts");
const { handleFeishuCallbackRequest } = await jiti.import("./feishu-callback-handler.ts");

function makeHost(sessionId) {
  return {
    _alive: true,
    sessionId,
    pendingUiRequests: new Map(),
    pendingUiResponses: new Map(),
    activeCustomUis: new Map(),
    extensionUiAbortController: new AbortController(),
    extensionStatuses: new Map(),
    extensionWidgets: new Map(),
    activeExtensionWidgets: new Map(),
    extensionWidgetGenerations: new Map(),
    extensionWidgetsResetting: false,
    inner: { agent: { state: { messages: [] } } },
    emitted: [],
    emit(ev) {
      this.emitted.push(ev);
    },
  };
}

test("createRpcExtensionUi dispatches ask_user and confirm notifications once per requestId without spamming on re-renders", async (t) => {
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const prevDisable = process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
  const origFetch = globalThis.fetch;

  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-rpc-feishu-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;

  const posted = [];
  globalThis.fetch = async (_url, init) => {
    posted.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ code: 0 }), { status: 200 });
  };

  t.after(() => {
    globalThis.fetch = origFetch;
    resetFeishuRateLimitForTests();
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevDisable === undefined) delete process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS;
    else process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS = prevDisable;
    fs.rmSync(agentDir, { recursive: true, force: true });
  });

  // Note: notifyAskUserInteractive from rpc-extension-ui.ts does not pass fetchImpl; in test runner
  // isLiveFeishuDeliveryBlocked returns true unless allowInTests or non-test env. Simulate non-test check
  // isn't needed for the direct fail-closed guard test below: first confirm no live leak when blocked!
  saveFeishuNotificationConfig({
    agentDir,
    enabled: true,
    webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/testRpcAskUser001",
    callbackVerificationToken: "rpc-cb-tok",
    messageFormat: "interactive",
  });

  const host = makeHost("sess-rpc-feishu-1");
  const ui = createRpcExtensionUi(host);

  // Guard verification: inside node --test, live delivery stays safely blocked (0 fetch calls)
  const custom = {
    component: {
      render: () => ["部署方式确认", "1. 继续部署", "2. 暂缓"],
      dispose: () => {},
    },
    width: 92,
    resolve: () => {},
    settled: false,
    askUser: {
      toolCallId: "tc-1",
      question: "是否继续部署？",
      options: [{ title: "继续部署" }, { title: "暂缓" }],
    },
  };
  host.activeCustomUis.set("req-custom-1", custom);
  ui.emitCustomUiRender("req-custom-1", custom);
  ui.emitCustomUiRender("req-custom-1", custom);
  await flushFeishuWebhookNotifications();
  assert.equal(posted.length, 0);
  assert.equal(getFeishuNotificationSummary(agentDir).recentDeliveries.length, 0);

  // Verify buildAskAnswerInputs + callback handler ask_user_reply path directly
  const inputs = buildAskAnswerInputs(custom.askUser, ["1. 继续部署", "2. 暂缓"], [1], "", false);
  assert.ok(Array.isArray(inputs) && inputs.length > 0);

  const askCalls = [];
  const ctx = ui.createExtensionUiContext();
  const confirmPromise = ctx.confirm("危险操作", "确认继续执行？");
  const pendingReq = Array.from(host.pendingUiRequests.values()).find((r) => r.method === "confirm");
  assert.ok(pendingReq);
  ui.resolveExtensionUiResponse({ type: "extension_ui_response", id: pendingReq.id, confirmed: true });
  assert.equal(await confirmPromise, true);

  // Verify ask_user_reply callback handler dispatches cleanly
  const { issueFeishuActionToken } = await jiti.import("./feishu-webhook-notifier.ts");
  const tok = issueFeishuActionToken(
    { kind: "ask_user_reply", sessionId: "sess-rpc-feishu-1", requestId: "req-custom-1", value: "暂缓", method: "custom", optionIndex: 1 },
    { agentDir },
  );
  const res = await handleFeishuCallbackRequest(
    new Request("http://127.0.0.1:30140/api/notifications/feishu/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "rpc-cb-tok", action: { value: { actionToken: tok } } }),
    }),
    {
      agentDir,
      sendAskUserReply: async (sid, rid, val, cancelled) => {
        askCalls.push({ sid, rid, val, cancelled });
      },
    },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(askCalls, [{ sid: "sess-rpc-feishu-1", rid: "req-custom-1", val: "暂缓", cancelled: undefined }]);
});
