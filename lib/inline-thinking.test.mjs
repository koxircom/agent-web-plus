import test from "node:test";
import assert from "node:assert/strict";
import {
  expandInlineThinkingBlocks,
  hasInlineThinkingCandidate,
  splitInlineThinkingText,
  stripInlineThinkingText,
} from "./inline-thinking.ts";
import { splitAssistantDisplayRuns } from "./enhancement-chat-bridge.ts";
import { getDisplayableAssistantBlocks, splitFinalAssistantBlocks } from "./message-display.ts";

test("splits closed <thinking> and <think> tags case-insensitively while preserving surrounding text", () => {
  const input = [
    "<THINKING>\n先检查目录结构与密钥。\n</thinking>",
    "",
    "我先核实容器内的 SSH 密钥和挂载路径。",
    "",
    "<Think>第二次内部核对</Think>",
    "",
    "核对完成。",
  ].join("\n");

  const blocks = splitInlineThinkingText(input);
  assert.deepEqual(blocks, [
    { type: "thinking", thinking: "先检查目录结构与密钥。" },
    { type: "text", text: "我先核实容器内的 SSH 密钥和挂载路径。" },
    { type: "thinking", thinking: "第二次内部核对" },
    { type: "text", text: "核对完成。" },
  ]);
  assert.equal(
    stripInlineThinkingText(input),
    "我先核实容器内的 SSH 密钥和挂载路径。\n\n核对完成。",
  );
});

test("ignores <thinking> and <think> tags inside fenced code blocks and inline code spans", () => {
  const input = [
    "示例行内标签：`<thinking>示例内联</thinking>` 与 ``<think>双反引号</think>``。",
    "",
    "```xml",
    "<thinking>代码块内部不拆</thinking>",
    "```",
    "",
    "~~~markdown",
    "<think>波浪线围栏也不拆</think>",
    "~~~",
  ].join("\n");

  const blocks = splitInlineThinkingText(input);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, "text");
  assert.equal(blocks[0].text, input);
  assert.equal(stripInlineThinkingText(input), input);
});

test("handles unclosed <thinking> blocks for streaming vs completed messages", () => {
  assert.deepEqual(
    splitInlineThinkingText("前导提示\n<thinking>正在流式思考...", { isStreaming: true }),
    [
      { type: "text", text: "前导提示" },
      { type: "thinking", thinking: "正在流式思考..." },
    ],
  );

  assert.deepEqual(
    splitInlineThinkingText("<thinking>流式刚开头", { isStreaming: false }),
    [{ type: "thinking", thinking: "流式刚开头" }],
  );

  const mention = "请在回复中禁止直接输出 <thinking> 标签。";
  assert.deepEqual(splitInlineThinkingText(mention, { isStreaming: false }), [
    { type: "text", text: mention },
  ]);
});

test("Dec 7 DeepSeek leak shape folds leaked monologue into process run and drops 1-space placeholder", () => {
  const messageWithProgress = {
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [
      { type: "thinking", thinking: " " },
      {
        type: "text",
        text: "<thinking>确认：当前容器没有私钥，需要检查持久卷挂载与网络连通性……</thinking>\n我先核实容器 SSH 密钥与目录挂载情况。",
      },
      { type: "toolCall", toolCallId: "tc1", toolName: "bash", input: { command: "ls -la" } },
    ],
    stopReason: "toolUse",
  };

  const runs = splitAssistantDisplayRuns(messageWithProgress);
  assert.deepEqual(runs.map((run) => run.kind), ["process", "public", "process"]);
  assert.deepEqual(runs[0].message.content, [
    { type: "thinking", thinking: "确认：当前容器没有私钥，需要检查持久卷挂载与网络连通性……" },
  ]);
  assert.deepEqual(runs[1].message.content, [
    { type: "text", text: "我先核实容器 SSH 密钥与目录挂载情况。" },
  ]);
  assert.equal(runs[2].message.content[0].type, "toolCall");

  const thinkingOnlyMessage = {
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [
      { type: "thinking", thinking: " " },
      { type: "text", text: "<thinking>纯内部推演，无公开正文</thinking>" },
      { type: "toolCall", toolCallId: "tc2", toolName: "read", input: { path: "a.txt" } },
    ],
    stopReason: "toolUse",
  };
  const thinkingOnlyRuns = splitAssistantDisplayRuns(thinkingOnlyMessage);
  assert.deepEqual(thinkingOnlyRuns.map((run) => run.kind), ["process"]);
  assert.equal(thinkingOnlyRuns[0].message.content.length, 2);
  assert.equal(thinkingOnlyRuns[0].message.content[0].type, "thinking");
  assert.equal(thinkingOnlyRuns[0].message.content[1].type, "toolCall");
});

test("preserves object identity on fast-path miss and assigns unique subIndex on split blocks", () => {
  const cleanBlock = { type: "text", text: "普通回复内容" };
  const toolBlock = { type: "toolCall", toolCallId: "t1", toolName: "read", input: {} };
  assert.equal(hasInlineThinkingCandidate(cleanBlock.text), false);

  const unchanged = expandInlineThinkingBlocks([cleanBlock, toolBlock]);
  assert.equal(unchanged[0].block, cleanBlock);
  assert.equal(unchanged[1].block, toolBlock);
  assert.equal(unchanged[0].subIndex, 0);

  const leakMessage = {
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [
      { type: "text", text: "<thinking>思考片段</thinking>\n最终答案" },
      { type: "thinking", thinking: "延迟摘要", deferred: true },
    ],
  };
  const expanded = expandInlineThinkingBlocks(leakMessage.content);
  assert.deepEqual(
    expanded.map((item) => ({ type: item.block.type, originalIndex: item.originalIndex, subIndex: item.subIndex })),
    [
      { type: "thinking", originalIndex: 0, subIndex: 0 },
      { type: "text", originalIndex: 0, subIndex: 1 },
      { type: "thinking", originalIndex: 1, subIndex: 0 },
    ],
  );

  assert.deepEqual(
    getDisplayableAssistantBlocks(leakMessage).map((block) => block.type),
    ["thinking", "text", "thinking"],
  );
  const finalSplit = splitFinalAssistantBlocks({
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [{ type: "text", text: "<thinking>内部分析</thinking>\n精简结论" }],
  });
  assert.deepEqual(finalSplit.processBlocks, [{ type: "thinking", thinking: "内部分析" }]);
  assert.deepEqual(finalSplit.answerBlocks, [{ type: "text", text: "精简结论" }]);
});

test("folds closed and unclosed <analysis> reasoning tags while preserving code spans", () => {
  const closed = "<analysis>\n先比对两份日志。\n</analysis>\n\n结论如下。";
  assert.deepEqual(splitInlineThinkingText(closed), [
    { type: "thinking", thinking: "先比对两份日志。" },
    { type: "text", text: "结论如下。" },
  ]);
  const unclosed = "<analysis>\n还在分析对话上下文";
  assert.deepEqual(splitInlineThinkingText(unclosed), [
    { type: "thinking", thinking: "还在分析对话上下文" },
  ]);
  const code = "示例标签 `<analysis>` 不应被折叠。";
  assert.deepEqual(splitInlineThinkingText(code), [
    { type: "text", text: code },
  ]);
});
