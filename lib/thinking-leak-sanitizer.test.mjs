import test from "node:test";
import assert from "node:assert/strict";
import {
  createThinkingLeakSanitizerExtension,
  sanitizeLeakedThinkingInMessages,
} from "./thinking-leak-sanitizer.ts";

test("clean conversations trigger zero mutations and keep exact array reference", () => {
  const messages = [
    { role: "user", content: "请帮我查下日志" },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "正常推理过程", thinkingSignature: "reasoning_content" },
        { type: "text", text: "我先查看最近 50 行日志。" },
        { type: "toolCall", id: "tc1", name: "bash", arguments: { command: "tail -n 50 app.log" } },
      ],
    },
  ];

  const res = sanitizeLeakedThinkingInMessages(messages);
  assert.equal(res.changed, false);
  assert.equal(res.messages, messages);

  let handler;
  createThinkingLeakSanitizerExtension().factory({
    on: (name, fn) => {
      if (name === "context") handler = fn;
    },
  });
  assert.equal(handler({ messages }), undefined);
});

test("moves leaked <thinking> and <think> from assistant text to structured thinking and drops blank placeholders", () => {
  const messages = [
    { role: "user", content: "请解释一下 <thinking> 标签的用法" },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: " " },
        {
          type: "text",
          text: "<thinking>第一步内部推理，不应进入 content</thinking>\n先检查工作区状态。",
        },
        { type: "toolCall", id: "tc1", name: "read", arguments: { path: "README.md" } },
      ],
    },
    {
      role: "assistant",
      content: [
        {
          type: "text",
          text: "代码示例：`<thinking>code</thinking>`\n```xml\n<think>fence</think>\n```\n不要修改上面那两行。",
        },
      ],
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "<think>纯标签思考内容</think>" },
      ],
    },
  ];

  const res = sanitizeLeakedThinkingInMessages(messages);
  assert.equal(res.changed, true);

  // User message untouched
  assert.equal(res.messages[0], messages[0]);

  // First assistant message sanitized, blank placeholder removed, signature populated
  assert.deepEqual(res.messages[1].content, [
    {
      type: "thinking",
      thinking: "第一步内部推理，不应进入 content",
      thinkingSignature: "reasoning_content",
    },
    { type: "text", text: "先检查工作区状态。" },
    { type: "toolCall", id: "tc1", name: "read", arguments: { path: "README.md" } },
  ]);

  // Code fence & inline code assistant message untouched
  assert.equal(res.messages[2], messages[2]);

  // Pure leaked thinking text converted to structured thinking block
  assert.deepEqual(res.messages[3].content, [
    {
      type: "thinking",
      thinking: "纯标签思考内容",
      thinkingSignature: "reasoning_content",
    },
  ]);

  let handler;
  createThinkingLeakSanitizerExtension().factory({
    on: (name, fn) => {
      if (name === "context") handler = fn;
    },
  });
  const hookResult = handler({ messages });
  assert.ok(hookResult && Array.isArray(hookResult.messages));
  assert.deepEqual(hookResult.messages, res.messages);
});
