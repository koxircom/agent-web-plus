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
