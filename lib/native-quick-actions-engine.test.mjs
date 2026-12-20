import test from "node:test";
import assert from "node:assert/strict";
import {
  isAgentStopButton,
  isRunningPlaceholderText,
  createQuickActionsController,
  installNativeQuickActionsEngine,
} from "./native-quick-actions-engine.ts";

test("isAgentStopButton identifies stop controls and excludes file preview buttons", () => {
  assert.equal(isAgentStopButton({ disabled: false, getAttribute: (k) => (k === "title" ? "停止 Agent" : ""), textContent: "", closest: () => null, classList: { contains: () => false } }), true);
  assert.equal(isAgentStopButton({ disabled: false, getAttribute: (k) => (k === "title" ? "打开 app.ts" : ""), textContent: "", closest: () => null, classList: { contains: () => false } }), false);
  assert.equal(isRunningPlaceholderText("Agent 正在运行..."), true);
  assert.equal(isRunningPlaceholderText("输入消息..."), false);
});

test("quick actions controller manages selection, await-reply state, and summary", () => {
  const storage = new Map();
  const doc = {
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel.includes("data-message-role")) return [{ getAttribute: (k) => (k === "data-message-role" ? "assistant" : "entry-9") }];
      return [];
    },
  };
  const ctrl = createQuickActionsController({
    document: doc,
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    isPluginEnabled: () => true,
    getCurrentSessionId: () => "sess-qa",
    readNativeComposerDraft: () => null,
  });

  assert.equal(ctrl.latestAssistantAwaitsUserReply(), true);
  assert.equal(ctrl.getLatestAssistantEntryId(), "entry-9");
  ctrl.setSelectionForTest(
    { assistantEntryId: "entry-9", revision: 1, action: { id: "install-production", label: "安装到正式版", message: "安装到正式版", mode: "send" }, source: "tool" },
    "sess-qa",
  );
  assert.equal(ctrl.getActiveQuickReply()?.id, "install-production");
  assert.equal(ctrl.getStateSummary().architecture, "post-turn-v2");
});

test("installNativeQuickActionsEngine registers idempotent singleton", () => {
  const prevWin = globalThis.window;
  const fakeWin = { dispatchEvent() {} };
  globalThis.window = fakeWin;
  try {
    const api = installNativeQuickActionsEngine();
    assert.ok(api);
    assert.equal(fakeWin.__PI_ENH_QUICK_ACTIONS_ENGINE__, api);
    assert.equal(installNativeQuickActionsEngine(), api);
  } finally {
    globalThis.window = prevWin;
  }
});

test("refreshQuickActionSelection fetches session context, parses fallback reply, and notifies listener", async () => {
  const storage = new Map();
  const doc = {
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel.includes("data-message-role")) {
        return [{ getAttribute: (k) => (k === "data-message-role" ? "assistant" : "entry-11") }];
      }
      return [];
    },
  };
  let enabled = false;
  let fetchCalls = 0;
  let lastUrl = "";
  let changeNotifications = 0;
  const ctrl = createQuickActionsController({
    window: {},
    document: doc,
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    isPluginEnabled: (id) => id === "quick-action-buttons" && enabled,
    getCurrentSessionId: () => "sess-qa",
    readNativeComposerDraft: () => null,
    onSelectionChanged: () => { changeNotifications += 1; },
    fetch: async (url) => {
      fetchCalls += 1;
      lastUrl = String(url);
      return new Response(JSON.stringify({
        context: {
          entryIds: ["entry-10", "entry-11"],
          messages: [
            { role: "user", content: "E2E_QUICK_REPLY_PROMPT" },
            { role: "assistant", content: "测试环境已验证通过，所有测试全部通过。确认无误后建议直接安装到正式环境。", stopReason: "stop" },
          ],
        },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });

  const disabledRes = await ctrl.refreshQuickActionSelection(true);
  assert.equal(disabledRes, null);
  assert.equal(fetchCalls, 0);

  enabled = true;
  const sel = await ctrl.refreshQuickActionSelection(true);
  assert.equal(fetchCalls, 1);
  assert.equal(lastUrl, "/api/sessions/sess-qa/context?deferThinking=1&deferMedia=1&tail=24");
  assert.equal(sel?.action?.id, "install-production");
  assert.equal(sel?.action?.label, "安装到正式版");
  assert.equal(ctrl.getActiveQuickReply()?.id, "install-production");
  assert.equal(ctrl.getActiveQuickReply()?.text, "安装到正式版");
  assert.equal(changeNotifications, 1);
});
