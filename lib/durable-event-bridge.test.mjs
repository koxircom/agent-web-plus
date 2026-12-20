import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  AWP_DURABLE_SYNC_CUSTOM_TYPE,
  collectUnseededEntries,
  DurableEventBridge,
  readLatestDurableSync,
} from "./durable-event-bridge.ts";

function makeSessionManager(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-bridge-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sm = SessionManager.create(dir, path.join(dir, "sessions"));
  return { dir, sm };
}

test("DurableEventBridge translates ConversationView snapshots into full AgentEvent lifecycle and mirrors idempotently", (t) => {
  const { sm } = makeSessionManager(t);
  const userId = sm.appendMessage({
    role: "user",
    content: "请检查代码",
    timestamp: 1000,
  });

  const events = [];
  const activeTransitions = [];
  const bridge = new DurableEventBridge({
    sessionId: sm.getSessionId(),
    sessionManager: sm,
    emit: (ev) => events.push(ev),
    onActiveStateChange: (active) => activeTransitions.push(active),
    conversationId: 7,
    lastSeededEntryId: userId,
  });

  // 1. Run becomes active and starts streaming thinking + text.
  bridge.applyView({
    sessionId: sm.getSessionId(),
    conversationId: 7,
    active: true,
    live: {
      run: { taskId: 10, inputs: [1], turns: 0 },
      generation: {
        attempt: 1,
        message: {
          role: "assistant",
          content: [{ type: "thinking", thinking: "思考中" }],
          timestamp: 1100,
        },
      },
    },
    entries: [],
    latestEntryId: 1,
    runFailure: null,
  });

  assert.deepEqual(activeTransitions, [true]);
  assert.equal(bridge.isRunActive(), true);
  assert.ok(events.some((e) => e.type === "agent_start"));
  assert.ok(events.some((e) => e.type === "turn_start"));
  assert.ok(events.some((e) => e.type === "message_start" && e.message?.role === "assistant"));
  assert.ok(
    events.some(
      (e) =>
        e.type === "message_update"
        && e.assistantMessageEvent?.type === "thinking_delta"
        && e.assistantMessageEvent?.delta === "思考中",
    ),
  );

  // 2. Partial extends thinking and adds text + toolCall delta.
  const beforeSecondIdx = events.length;
  bridge.applyView({
    sessionId: sm.getSessionId(),
    conversationId: 7,
    active: true,
    live: {
      run: { taskId: 10, inputs: [1], turns: 0 },
      generation: {
        attempt: 1,
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "思考中……完成" },
            { type: "text", text: "准备执行工具" },
            { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } },
          ],
          timestamp: 1100,
        },
      },
    },
    entries: [],
    latestEntryId: 1,
    runFailure: null,
  });

  const deltaEvents = events.slice(beforeSecondIdx);
  assert.ok(
    deltaEvents.some(
      (e) =>
        e.type === "message_update"
        && e.assistantMessageEvent?.type === "thinking_delta"
        && e.assistantMessageEvent?.delta === "……完成",
    ),
  );
  assert.ok(
    deltaEvents.some(
      (e) =>
        e.type === "message_update"
        && e.assistantMessageEvent?.type === "text_delta"
        && e.assistantMessageEvent?.delta === "准备执行工具",
    ),
  );
  assert.ok(
    deltaEvents.some(
      (e) =>
        e.type === "message_update"
        && e.assistantMessageEvent?.type === "toolcall_start"
        && e.assistantMessageEvent?.id === "call-1"
        && e.assistantMessageEvent?.toolName === "bash",
    ),
  );

  // 3. Tool-calling AssistantEntry commits and tool slot runs with nested tool.
  const assistantToolMsg = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "思考中……完成" },
      { type: "text", text: "准备执行工具" },
      { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } },
    ],
    api: "openai-completions",
    provider: "deepseek",
    model: "deepseek-flash",
    usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "toolUse",
    timestamp: 1100,
  };

  bridge.applyView({
    sessionId: sm.getSessionId(),
    conversationId: 7,
    active: true,
    live: {
      run: { taskId: 10, inputs: [1], turns: 1 },
      tools: [
        { callId: "call-1", name: "bash", status: "running", output: "README.md\n" },
      ],
      nestedTools: [
        {
          callId: "call-1/1",
          parentCallId: "call-1",
          parentTaskId: 11,
          taskId: 12,
          name: "read",
          status: "done",
          arguments: { path: "README.md" },
          summary: { isError: false, durationMs: 5 },
        },
      ],
    },
    entries: [
      { id: 3, conversationId: 7, kind: "pi.assistant", model: [assistantToolMsg] },
    ],
    latestEntryId: 3,
    runFailure: null,
  });

  assert.ok(events.some((e) => e.type === "tool_execution_start" && e.toolCallId === "call-1"));
  assert.ok(events.some((e) => e.type === "tool_execution_update" && e.toolCallId === "call-1"));
  assert.ok(events.some((e) => e.type === "tool_execution_start" && e.toolCallId === "call-1/1" && e.parentToolCallId === "call-1"));
  assert.ok(events.some((e) => e.type === "tool_execution_end" && e.toolCallId === "call-1/1" && e.parentToolCallId === "call-1"));

  // 4. ToolResult + final AssistantEntry commit, run becomes idle.
  const toolResultMsg = {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "bash",
    content: [{ type: "text", text: "README.md\n" }],
    isError: false,
    timestamp: 1200,
  };
  const finalAssistantMsg = {
    role: "assistant",
    content: [{ type: "text", text: "检查完成，共有 README.md。" }],
    api: "openai-completions",
    provider: "deepseek",
    model: "deepseek-flash",
    usage: { input: 20, output: 15, cacheRead: 0, cacheWrite: 0, totalTokens: 35, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: 1300,
  };

  bridge.applyView({
    sessionId: sm.getSessionId(),
    conversationId: 7,
    active: false,
    live: {},
    entries: [
      // Include already-mirrored entry #3 to verify strict idempotency!
      { id: 3, conversationId: 7, kind: "pi.assistant", model: [assistantToolMsg] },
      { id: 4, conversationId: 7, kind: "pi.tool-result", model: [toolResultMsg] },
      { id: 5, conversationId: 7, kind: "pi.assistant", model: [finalAssistantMsg] },
    ],
    latestEntryId: 5,
    runFailure: null,
  });

  assert.equal(bridge.isRunActive(), false);
  assert.deepEqual(activeTransitions, [true, false]);
  assert.ok(events.some((e) => e.type === "tool_execution_end" && e.toolCallId === "call-1"));
  assert.ok(events.some((e) => e.type === "turn_end"));
  assert.ok(events.some((e) => e.type === "agent_end"));
  assert.ok(events.some((e) => e.type === "agent_settled" && e.aborted === false));
  assert.ok(events.some((e) => e.type === "prompt_done"));

  // Verify AWP SessionManager persisted exact 4 messages (1 user + 2 assistant + 1 toolResult) with zero duplicates.
  const messages = sm.getEntries().filter((e) => e.type === "message");
  assert.equal(messages.length, 4);
  assert.equal(messages[0].message.role, "user");
  assert.equal(messages[1].message.role, "assistant");
  assert.equal(messages[2].message.role, "toolResult");
  assert.equal(messages[3].message.role, "assistant");

  const sync = readLatestDurableSync(sm);
  assert.equal(sync?.conversationId, 7);
  assert.equal(sync?.lastMirroredEntryId, 5);
  assert.equal(sync?.lastSeededEntryId, messages[3].id);

  // Re-applying identical entries or a fresh bridge must NOT duplicate JSONL messages.
  const bridge2 = new DurableEventBridge({
    sessionId: sm.getSessionId(),
    sessionManager: sm,
    emit: () => {},
  });
  bridge2.reconcileBackfill({
    ok: true,
    exists: true,
    sessionId: sm.getSessionId(),
    conversationId: 7,
    active: false,
    live: {},
    entries: [
      { id: 3, conversationId: 7, kind: "pi.assistant", model: [assistantToolMsg] },
      { id: 4, conversationId: 7, kind: "pi.tool-result", model: [toolResultMsg] },
      { id: 5, conversationId: 7, kind: "pi.assistant", model: [finalAssistantMsg] },
    ],
    latestEntryId: 5,
    runFailure: null,
  });
  assert.equal(sm.getEntries().filter((e) => e.type === "message").length, 4);

  // Adding a subsequent normal AWP turn must be picked up by collectUnseededEntries.
  const normalUserId = sm.appendMessage({ role: "user", content: "普通追问", timestamp: 2000 });
  const unseeded = collectUnseededEntries(sm);
  assert.equal(unseeded.seedEntries.length, 1);
  assert.equal(unseeded.seedEntries[0].entryId, normalUserId);
  assert.equal(unseeded.seedWatermarkId, normalUserId);

  // Also test crash-window dedup when message was written after sync marker without a marker update.
  const crashAssistant = { ...finalAssistantMsg, timestamp: 3000, content: [{ type: "text", text: "崩溃前已写入" }] };
  sm.appendMessage(crashAssistant);
  const countBeforeCrashReconcile = sm.getEntries().filter((e) => e.type === "message").length;
  bridge2.reconcileBackfill({
    ok: true,
    exists: true,
    sessionId: sm.getSessionId(),
    conversationId: 7,
    active: false,
    live: {},
    entries: [{ id: 6, conversationId: 7, kind: "pi.assistant", model: [crashAssistant] }],
    latestEntryId: 6,
    runFailure: null,
  });
  assert.equal(sm.getEntries().filter((e) => e.type === "message").length, countBeforeCrashReconcile);
  assert.equal(
    sm.getEntries().filter((e) => e.type === "custom" && e.customType === AWP_DURABLE_SYNC_CUSTOM_TYPE).at(-1)?.data?.lastMirroredEntryId,
    6,
  );
});
