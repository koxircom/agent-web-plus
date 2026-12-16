import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { buildChatRenderPlanState } = await jiti.import("./chat-render-plans.ts");

function makeStep(text, tools, stopReason = "toolUse") {
  const content = [];
  if (text) content.push({ type: "text", text });
  for (const t of tools) {
    content.push({ type: "toolCall", toolCallId: t.id, toolName: t.name, arguments: {} });
  }
  const msg = {
    role: "assistant",
    content,
    stopReason,
    timestamp: Date.now(),
  };
  const results = tools.map((t) => ({
    role: "toolResult",
    toolCallId: t.id,
    toolName: t.name,
    content: [{ type: "text", text: t.isError ? "error output" : "ok" }],
    isError: Boolean(t.isError),
    timestamp: Date.now(),
  }));
  return { msg, results };
}

function buildPlan(messages, results, opts = {}) {
  const toolResultsMap = new Map(results.map((r) => [r.toolCallId, r]));
  const entryIds = messages.map((_, i) => `e-${i}`);
  const visibleRefIndexByMessage = new Map([[0, 0]]);
  return buildChatRenderPlanState({
    displayMessages: messages,
    messagesLength: messages.length,
    entryIds,
    toolResultsMap,
    visibleRefIndexByMessage,
    lastUserIdx: 0,
    sessionActive: opts.sessionActive ?? false,
    isStreaming: false,
    pendingSearchScroll: opts.pendingSearchScroll ?? null,
    searchBlock: opts.searchBlock,
    pendingScrollRestore: null,
    visibleStartKey: null,
    visibleCount: 100,
    hasEarlierMessages: false,
    searchTargetEntryId: null,
    quotedSourceEntryId: null,
    selectionPinnedKeys: new Set(),
  });
}

test("Codex-style grouping: every intermediate commentary joins the tool group above its tools, only the final answer stands alone", () => {
  const user = { role: "user", content: "30140 更新与检查", timestamp: Date.now() };
  const s1 = makeStep("我先查看容器配置和当前版本。", [{ id: "t1", name: "bash" }, { id: "t2", name: "read" }]);
  const s2 = makeStep(null, [{ id: "t3", name: "bash" }]);
  const s3 = makeStep("已完成兼容性和基线检查，接下来开始执行升级流程。", [{ id: "t4", name: "bash" }]);
  const finalMsg = {
    role: "assistant",
    content: [{ type: "text", text: "全部更新并验证完成。" }],
    stopReason: "stop",
    timestamp: Date.now(),
  };

  const state = buildPlan(
    [user, s1.msg, s2.msg, s3.msg, finalMsg],
    [...s1.results, ...s2.results, ...s3.results],
  );

  // User, Process(commentary 1 + tools + commentary 2 + tools), Final answer.
  assert.deepEqual(state.plans.map((p) => p.kind), ["message", "process", "message"]);

  const group = state.plans[1];
  assert.equal(group.kind, "process");
  // Commentary runs are marked so they render as bulleted paragraphs inside the group.
  const commentary = group.parts.filter((part) => part.commentary === true);
  const technical = group.parts.filter((part) => part.commentary !== true);
  assert.equal(commentary.length, 2, "both intermediate commentary runs live in the group");
  assert.equal(technical.length, 3, "every tool-only run stays technical");
  const commentaryTexts = commentary.flatMap((part) => part.messageOverride.content)
    .filter((b) => b.type === "text").map((b) => b.text);
  assert.deepEqual(commentaryTexts, [
    "我先查看容器配置和当前版本。",
    "已完成兼容性和基线检查，接下来开始执行升级流程。",
  ]);
  // Intermediate commentary never repeats the model header.
  assert.equal(commentary.every((part) => part.compactProgress === false), true);
  // The tool summary counts all four tool calls from the merged group (2 + 1 + 1).
  assert.equal(group.toolStates.success + group.toolStates.running + group.toolStates.failure, 4);

  // Only the turn's final answer is a standalone message with its own footer.
  const finalPlan = state.plans[2];
  assert.equal(finalPlan.kind, "message");
  assert.equal(finalPlan.showTimestamp, true);
  assert.equal(finalPlan.hideRepeatedHeader, false);
  assert.match(JSON.stringify(finalPlan.messageOverride.content), /全部更新并验证完成/);
});

test("pure multi-step silent tool exploration collapses into one ProcessPlan before final reply", () => {
  const user = { role: "user", content: "检查目录", timestamp: Date.now() };
  const s1 = makeStep(null, [{ id: "a1", name: "bash" }]);
  const s2 = makeStep(null, [{ id: "a2", name: "read" }]);
  const s3 = makeStep(null, [{ id: "a3", name: "read" }]);
  const finalMsg = {
    role: "assistant",
    content: [{ type: "text", text: "全部配置检查完毕，一切正常。" }],
    stopReason: "stop",
    timestamp: Date.now(),
  };

  const state = buildPlan([user, s1.msg, s2.msg, s3.msg, finalMsg], [...s1.results, ...s2.results, ...s3.results]);
  assert.deepEqual(state.plans.map((p) => p.kind), ["message", "process", "message"]);
  assert.equal(state.plans[1].parts.length, 3);
  assert.equal(state.plans[2].hideRepeatedHeader, false);
});

test("active trailing commentary joins its running tool group and a search match still reveals the group", () => {
  const user = { role: "user", content: "执行任务", timestamp: Date.now() };
  const s1 = makeStep("常规探测阶段说明。", [{ id: "r1", name: "bash" }]);
  const trailingActive = makeStep("仍在继续扫描下一个文件。", [{ id: "x1", name: "read" }], "toolUse");

  const stateActive = buildPlan(
    [user, s1.msg, trailingActive.msg],
    [...s1.results],
    { sessionActive: true },
  );
  // User, one merged group (two commentary runs + two tool runs).
  assert.deepEqual(stateActive.plans.map((p) => p.kind), ["message", "process"]);
  const group = stateActive.plans[1];
  assert.equal(group.parts.filter((part) => part.commentary === true).length, 2);
  const texts = group.parts.filter((part) => part.commentary === true)
    .flatMap((part) => part.messageOverride.content).filter((b) => b.type === "text").map((b) => b.text);
  assert.deepEqual(texts, ["常规探测阶段说明。", "仍在继续扫描下一个文件。"]);

  // Search target inside the folded technical tools still sets reveal=true.
  const silentTool = makeStep(null, [{ id: "z1", name: "bash" }]);
  const searchState = buildPlan([user, silentTool.msg], [...silentTool.results], {
    sessionActive: true,
    pendingSearchScroll: { entryId: "e-1" },
  });
  const proc = searchState.plans.find((p) => p.kind === "process");
  assert.equal(proc?.kind === "process" && proc.reveal, true);
});
