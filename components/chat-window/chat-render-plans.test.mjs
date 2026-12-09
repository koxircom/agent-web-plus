import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { buildChatRenderPlanState } = await jiti.import("./chat-render-plans.ts");

function makeStep(text, tools, stopReason = "toolUse") {
  const msg = {
    role: "assistant",
    content: [
      { type: "text", text },
      ...tools.map((t) => ({ type: "toolCall", toolCallId: t.id, toolName: t.name, arguments: {} })),
    ],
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

test("folds exploratory narration steps while surfacing WAF/403 blocker and final answer publicly", () => {
  const user = { role: "user", content: "找 325 回评书下载", timestamp: Date.now() };
  const s1 = makeStep("我先查看本地是否已有这套评书，同时搜索来源。", [{ id: "t1", name: "bash" }, { id: "t2", name: "search" }]);
  const s2 = makeStep("本地未发现现成评书目录，继续核对 NAS 卷结构。", [{ id: "t3", name: "read" }]);
  const s3 = makeStep("容器内没有挂载点，改为侦测候选站点。", [{ id: "t4", name: "bash" }]);
  const s4 = makeStep("两个站点都返回 403，说明有 WAF 拦截，我改用浏览器探测。", [{ id: "t5", name: "browser" }]);
  const s5 = makeStep("pingshu8.com 可访问，先定位页面。", [{ id: "t6", name: "browser" }]);
  const s6 = makeStep("拿到 328 回页面了，现在解析章节直链。", [{ id: "t7", name: "bash" }]);
  const finalMsg = {
    role: "assistant",
    content: [{ type: "text", text: "已完成下载并整理到 `/workspace/pingshu/`。" }],
    stopReason: "stop",
    timestamp: Date.now(),
  };

  const state = buildPlan(
    [user, s1.msg, s2.msg, s3.msg, s4.msg, s5.msg, s6.msg, finalMsg],
    [...s1.results, ...s2.results, ...s3.results, ...s4.results, ...s5.results, ...s6.results],
  );

  // User, Process(s1..s3), Message(s4 blocker), Process(s4 tool + s5 + s6), Message(final)
  assert.deepEqual(state.plans.map((p) => p.kind), ["message", "process", "message", "process", "message"]);
  const firstProcess = state.plans[1];
  assert.equal(firstProcess.kind, "process");
  const firstTexts = firstProcess.parts
    .flatMap((p) => p.messageOverride.content)
    .filter((b) => b.type === "text")
    .map((b) => b.text);
  assert.deepEqual(firstTexts, [
    "我先查看本地是否已有这套评书，同时搜索来源。",
    "本地未发现现成评书目录，继续核对 NAS 卷结构。",
    "容器内没有挂载点，改为侦测候选站点。",
  ]);

  const blockerPlan = state.plans[2];
  assert.equal(blockerPlan.kind, "message");
  assert.match(JSON.stringify(blockerPlan.messageOverride.content), /403.*WAF/);

  const finalPlan = state.plans[4];
  assert.equal(finalPlan.kind, "message");
  assert.match(JSON.stringify(finalPlan.messageOverride.content), /已完成下载/);
});

test("pure 5-step exploration without blockers collapses into one ProcessPlan before final reply", () => {
  const user = { role: "user", content: "检查目录", timestamp: Date.now() };
  const s1 = makeStep("先扫描配置目录。", [{ id: "a1", name: "bash" }]);
  const s2 = makeStep("继续读取环境变量。", [{ id: "a2", name: "read" }]);
  const s3 = makeStep("再查看依赖清单。", [{ id: "a3", name: "read" }]);
  const finalMsg = {
    role: "assistant",
    content: [{ type: "text", text: "全部配置检查完毕，一切正常。" }],
    stopReason: "stop",
    timestamp: Date.now(),
  };

  const state = buildPlan([user, s1.msg, s2.msg, s3.msg, finalMsg], [...s1.results, ...s2.results, ...s3.results]);
  assert.deepEqual(state.plans.map((p) => p.kind), ["message", "process", "message"]);
});

test("keeps failed tool step, ask_user step, structured markdown, active running trailing tool step handled accurately", () => {
  const user = { role: "user", content: "执行任务", timestamp: Date.now() };
  const routine = makeStep("常规探测。", [{ id: "r1", name: "bash" }]);
  const failed = makeStep("命令执行结果如下。", [{ id: "f1", name: "bash", isError: true }]);
  const askStep = makeStep("请确认目标目录。", [{ id: "q1", name: "ask_user" }]);
  const longStructured = makeStep("# 阶段清单\n\n" + "详细条目说明 ".repeat(35), [{ id: "l1", name: "bash" }]);
  const trailingActive = makeStep("仍在继续扫描下一个文件。", [{ id: "x1", name: "read" }], "toolUse");

  const stateActive = buildPlan(
    [user, routine.msg, failed.msg, askStep.msg, longStructured.msg, trailingActive.msg],
    [...routine.results, ...failed.results, ...askStep.results, ...longStructured.results],
    { sessionActive: true },
  );
  // routine -> process; failed -> message + process; askStep -> message + process; longStructured -> message + process; trailingActive -> folds into process while active
  const messageKinds = stateActive.plans.filter((p) => p.kind === "message").length;
  assert.equal(messageKinds, 4);

  // Search target inside folded narration sets reveal=true
  const searchState = buildPlan([user, routine.msg], [...routine.results], {
    sessionActive: true,
    pendingSearchScroll: { entryId: "e-1" },
  });
  const proc = searchState.plans.find((p) => p.kind === "process");
  assert.equal(proc?.kind === "process" && proc.reveal, true);
});
