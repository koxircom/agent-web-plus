import test from "node:test";
import assert from "node:assert/strict";
import {
  expandInlineThinkingBlocks,
  hasInlineThinkingCandidate,
  hasUnclosedInlineThinking,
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

test("hasUnclosedInlineThinking detects only genuine leading unclosed thinking tags", () => {
  assert.equal(hasUnclosedInlineThinking("<thinking>内部草稿\n最终回答也在里面"), true);
  assert.equal(hasUnclosedInlineThinking("<analysis>\n未闭合分析"), true);
  assert.equal(hasUnclosedInlineThinking("<thinking>内部</thinking>\n正常正文"), false);
  assert.equal(hasUnclosedInlineThinking("请在回答中不要输出 <thinking> 标签"), false);
  assert.equal(hasUnclosedInlineThinking("```xml\n<thinking>代码块内部\n```"), false);
});

test("malformed <thinking tags without '>' are folded into thinking blocks and stray closers are hidden", async () => {
  const { expandInlineThinkingBlocks, splitInlineThinkingText, isStrayThinkingTagText } = await import("./inline-thinking.ts");
  const { isHiddenAssistantTextBlock } = await import("./message-display.ts");

  // Provider leaked `<thinkingNow ...` (missing `>`) with a proper closer
  const leaked = splitInlineThinkingText("<thinkingNow let me check the code</thinking>");
  assert.deepEqual(leaked, [{ type: "thinking", thinking: "Now let me check the code" }]);

  // Malformed opener without closer still folds the whole draft
  const unclosed = splitInlineThinkingText("<thinkingThe screenshot shows a page");
  assert.deepEqual(unclosed, [{ type: "thinking", thinking: "The screenshot shows a page" }]);

  // Nested stray closers after a closed thinking block must not become visible text
  const expanded = expandInlineThinkingBlocks([
    { type: "text", text: "<thinking>分析</thinking></thinking></thinking>" },
  ], { isStreaming: false });
  const visibleText = expanded
    .map(({ block }) => block)
    .filter((block) => !isHiddenAssistantTextBlock(block, { isStreaming: false }));
  assert.deepEqual(visibleText, [{ type: "thinking", thinking: "分析" }]);
  assert.equal(isStrayThinkingTagText("</thinking></thinking>"), true);
  assert.equal(isStrayThinkingTagText("正文 </thinking>"), false);

  // Legitimate prose mentioning the tag name mid-sentence is untouched
  const prose = "Use <thinking> tags in your prompt.";
  assert.deepEqual(splitInlineThinkingText(prose), [{ type: "text", text: prose }]);
});

test("formatProviderError turns nested gateway JSON into a readable title, hint and detail", async () => {
  const { formatProviderError } = await import("./provider-error-display.ts");
  const inner = JSON.stringify({
    code: 11115,
    msg: "prompt is too long: 1295250 tokens > 1048576 maximum",
    requestId: "req-1",
    displayMsg: { en: "Content too long", zh: "内容过长，请精简或新建任务" },
    displayTips: { en: "Shorten the input", zh: "本次输入加上历史对话超过了模型上限。请精简内容、删掉大附件，或新建任务。" },
  });
  const raw = `502: ${JSON.stringify({ message: inner, type: "upstream_error" })}`;
  const formatted = formatProviderError(raw);
  assert.equal(formatted.structured, true);
  assert.equal(formatted.status, "502");
  assert.equal(formatted.title, "内容过长，请精简或新建任务");
  assert.equal(formatted.hint, "本次输入加上历史对话超过了模型上限。请精简内容、删掉大附件，或新建任务。");
  assert.equal(formatted.detail, "prompt is too long: 1295250 tokens > 1048576 maximum");
  assert.equal(formatted.code, 11115);

  // Plain text errors stay untouched (no structured fields)
  const plain = formatProviderError("OpenAI API error (403): request forbidden");
  assert.equal(plain.structured, false);
  assert.equal(plain.raw, "OpenAI API error (403): request forbidden");
});
test("skips backticked/fenced </thinking> inside leaked thinking and handles mismatched </think> and premature closers", async () => {
  const { splitInlineThinkingText, isLeakedPseudoToolCallText } = await import("./inline-thinking.ts");
  const { getDisplayableAssistantBlocks } = await import("./message-display.ts");

  // Backticked `</thinking>` inside leaked thinking must not terminate the thinking block early
  const withCodeMention = "<thinkingNow I see: `</thinking>` and\n```md\n</thinking>\n```\nStill reasoning in English.";
  assert.deepEqual(splitInlineThinkingText(withCodeMention), [
    { type: "thinking", thinking: "Now I see: `</thinking>` and\n```md\n</thinking>\n```\nStill reasoning in English." },
  ]);

  // Mismatched `<thinking>` closed by `</think>` preserves trailing visible answer
  const mismatched = "<thinkingHmm, check state first.</think>\n已完成核对。";
  assert.deepEqual(splitInlineThinkingText(mismatched), [
    { type: "thinking", thinking: "Hmm, check state first." },
    { type: "text", text: "已完成核对。" },
  ]);

  // Premature closer followed by another unmatched closer keeps intermediate leaked reasoning folded
  const premature = "<thinkingFirst thought.</thinking>Let me diff the two files.</thinking></thinking>";
  assert.deepEqual(splitInlineThinkingText(premature), [
    { type: "thinking", thinking: "First thought.</thinking>Let me diff the two files." },
  ]);

  // Fullwidth DeepSeek DSML pseudo-tool leak is hidden
  const dsml = "</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>";
  assert.equal(isLeakedPseudoToolCallText(dsml), true);
  assert.deepEqual(
    getDisplayableAssistantBlocks({ role: "assistant", content: [{ type: "text", text: dsml }], stopReason: "stop" }),
    [],
  );
});

test("folds leaked compaction <analysis>+<summary> dump while keeping normal <details><summary> intact", async () => {
  const { splitInlineThinkingText } = await import("./inline-thinking.ts");
  const leakedCompaction = [
    "<analysis>",
    "Let me reconstruct the whole conversation chronologically.",
    "</analysis>",
    "",
    "<summary>",
    "1. Primary Request and Intent:",
    "   - Fix refresh bug",
    "7. Pending Tasks:",
    "   - Deploy to 30141",
    "8. Current Work:",
    "   - Investigating loadSession",
    "</summary>",
  ].join("\n");
  const blocks = splitInlineThinkingText(leakedCompaction);
  assert.equal(blocks.every((b) => b.type === "thinking"), true);
  assert.equal(blocks.length, 2);

  const normalHtml = "<analysis>内部检查</analysis>\n\n<details><summary>展开详情</summary>\n正文内容\n</details>";
  const normalBlocks = splitInlineThinkingText(normalHtml);
  assert.equal(normalBlocks.length, 2);
  assert.equal(normalBlocks[0].type, "thinking");
  assert.equal(normalBlocks[1].type, "text");
  assert.match(normalBlocks[1].text, /<details><summary>展开详情<\/summary>/);
});

test("strips leaked DSML pseudo-tool tags from prose while preserving code examples", async () => {
  const { splitInlineThinkingText, stripLeakedPseudoToolTags, isLeakedPseudoToolCallText } = await import("./inline-thinking.ts");
  const { getDisplayableAssistantBlocks } = await import("./message-display.ts");

  // Trailing fullwidth DSML closer fragments after a normal sentence
  const trailing = "已完成修复。</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>";
  assert.equal(stripLeakedPseudoToolTags(trailing), "已完成修复。");
  assert.deepEqual(splitInlineThinkingText(trailing), [{ type: "text", text: "已完成修复。" }]);

  // Halfwidth / double-bar variants and paired pseudo-tool blocks
  assert.equal(stripLeakedPseudoToolTags("Done.</|DSML| parameter>"), "Done.");
  assert.equal(stripLeakedPseudoToolTags("Done.<｜｜DSML｜｜ invoke name=\"bash\"></｜｜DSML｜｜ invoke>"), "Done.");
  assert.equal(stripLeakedPseudoToolTags("前文<｜DSML｜parameter name=\"cmd\">ls</｜DSML｜parameter>后文"), "前文后文");
  assert.equal(stripLeakedPseudoToolTags("正文<｜DSML｜ invoke name=\"bash\"></parameter></invoke></calls>"), "正文");

  // Code blocks and inline code keep the literal markup for documentation/examples
  const fenced = "示例：\n```xml\n</｜DSML｜ parameter>\n```";
  assert.equal(stripLeakedPseudoToolTags(fenced), fenced);
  const inline = "标签 `</｜DSML｜ parameter>` 不要显示？";
  assert.equal(stripLeakedPseudoToolTags(inline), inline);

  // Display layer hides pure-tag blocks and shows cleaned prose for mixed blocks
  assert.deepEqual(
    getDisplayableAssistantBlocks({ role: "assistant", content: [{ type: "text", text: "</｜DSML｜ parameter>\n</｜DSML｜ invoke>" }], stopReason: "stop" }),
    [],
  );
  const mixed = getDisplayableAssistantBlocks({ role: "assistant", content: [{ type: "text", text: trailing }], stopReason: "stop" });
  assert.deepEqual(mixed, [{ type: "text", text: "已完成修复。" }]);
  assert.equal(isLeakedPseudoToolCallText("正文</｜DSML｜ parameter>"), false);
});

test("strips DSML fragments inside thinking and unclosed streaming tails", async () => {
  const { splitInlineThinkingText, stripLeakedPseudoToolTags } = await import("./inline-thinking.ts");
  const blocks = splitInlineThinkingText("<thinking>核对结果</｜DSML｜ parameter>\n</｜DSML｜ invoke></thinking>\n正文");
  assert.equal(blocks[0].type, "thinking");
  assert.equal(blocks[0].thinking, "核对结果");
  assert.equal(blocks[1].text, "正文");
  assert.equal(stripLeakedPseudoToolTags("正文</｜DSML｜ param", { isStreaming: true }), "正文");
});

test("strips DSML tags with spaces between pipes and cleans stripInlineThinkingText", async () => {
  const { splitInlineThinkingText, stripInlineThinkingText, isLeakedPseudoToolCallText } = await import("./inline-thinking.ts");
  const spacedPure = "</ | | DSML | | parameter> </ | | DSML | | invoke> </ | | DSML | | calls>";
  assert.equal(isLeakedPseudoToolCallText(spacedPure), true);
  assert.equal(stripInlineThinkingText(spacedPure), "");

  const spacedTail = "结论已核实。</ | | DSML | | parameter> </ | | DSML | | invoke> </ | | DSML | | calls>";
  assert.equal(stripInlineThinkingText(spacedTail), "结论已核实。");
  const blocks = splitInlineThinkingText(spacedTail);
  assert.deepEqual(blocks, [{ type: "text", text: "结论已核实。" }]);
});
