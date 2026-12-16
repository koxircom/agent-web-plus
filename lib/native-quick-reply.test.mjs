import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
const {
  parseQuickActionTurnMessages,
  refreshQuickActionSelection,
  getQuickActionState,
  getActiveQuickReplySnapshot,
  getNativeComposerSubmissionState,
  setQuickActionSelectionForTest,
} = await jiti.import("./native-quick-reply.ts");

test("parseQuickActionTurnMessages parses select_quick_action toolResult and conservative fallback", () => {
  const toolSelection = parseQuickActionTurnMessages(
    [
      { role: "user", content: "ready?" },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "tc-1", name: "select_quick_action" }],
      },
      {
        role: "toolResult",
        toolCallId: "tc-1",
        toolName: "select_quick_action",
        details: {
          ok: true,
          revision: 3,
          reason: "plan approved",
          action: {
            id: "start-implementation",
            label: "开始实施",
            message: "开始实施",
            condition: "方案已经明确并等待用户批准，可以开始实施。",
            mode: "send",
            priority: 50,
            enabled: true,
          },
        },
      },
    ],
    ["e-u", "e-a1", "e-tr"],
    undefined,
    "sess-1",
  );
  assert.equal(toolSelection?.assistantEntryId, "e-a1");
  assert.equal(toolSelection?.action.id, "start-implementation");
  assert.equal(toolSelection?.revision, 3);

  const fallback = parseQuickActionTurnMessages(
    [
      { role: "user", content: "review" },
      { role: "assistant", content: "测试环境已验证通过，建议直接发布到正式版。", stopReason: "stop" },
    ],
    ["e-u2", "e-a2"],
  );
  assert.equal(fallback?.assistantEntryId, "e-a2");
  assert.equal(fallback?.action.id, "install-production");
});

test("refreshQuickActionSelection updates native quick reply snapshot and submission state", async (t) => {
  const prevWindow = globalThis.window;
  const events = [];
  const storage = new Map([
    ["pi-enh-settings-v1", JSON.stringify({ features: { "quick-action-buttons": { enabled: true }, "empty-send-continue": { enabled: true } } })],
  ]);
  globalThis.window = {
    localStorage: { getItem: (k) => storage.get(k) ?? null },
    dispatchEvent: (ev) => { events.push(ev.type); return true; },
    Event: globalThis.Event,
  };
  t.after(() => {
    setQuickActionSelectionForTest(null, null);
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  const selection = await refreshQuickActionSelection({
    sessionId: "sess-qr",
    assistantEntryId: "entry-9",
    isBusy: false,
    force: true,
    fetchFn: async () => new Response(JSON.stringify({
      context: {
        messages: [
          { role: "user", content: "ok?" },
          { role: "assistant", content: "方案已明确，请确认是否开始实施？", stopReason: "stop" },
        ],
        entryIds: ["u-1", "entry-9"],
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } }),
  });

  assert.equal(selection?.action.id, "start-implementation");
  assert.equal(getQuickActionState().sessionId, "sess-qr");
  assert.equal(events.includes("pi-enh-composer-submission-state-change"), true);

  const snap = getActiveQuickReplySnapshot({ sessionId: "sess-qr", assistantEntryId: "entry-9", isBusy: false });
  assert.equal(snap?.id, "start-implementation");

  const sub = getNativeComposerSubmissionState({
    sessionId: "sess-qr",
    assistantEntryId: "entry-9",
    isBusy: false,
    hasText: false,
    hasAttachments: false,
  });
  assert.equal(sub.hasQuickReply, true);
  assert.equal(sub.emptyContinueEnabled, true);
  assert.equal(sub.quickReply?.assistantEntryId, "entry-9");
});
