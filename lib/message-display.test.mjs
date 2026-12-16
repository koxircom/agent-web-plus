import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./message-display.ts");
}

function assistant(content) {
  return {
    role: "assistant",
    provider: "test",
    model: "test-model",
    content,
  };
}

test("bounds thinking previews to the first nonblank line without splitting Unicode characters", async () => {
  const { getThinkingPreview } = await loadSubject();
  assert.equal(getThinkingPreview(" \r\n **First line** \r\nSecond line"), "**First line**");
  assert.equal(getThinkingPreview("First\rSecond"), "First");
  assert.equal(getThinkingPreview(" \n\t"), "");
  assert.equal(getThinkingPreview("\u{1F4A1}".repeat(300)), "\u{1F4A1}".repeat(240));
});

test("splits trailing final answer blocks from process blocks", async () => {
  const { splitFinalAssistantBlocks } = await loadSubject();
  const message = assistant([
    { type: "thinking", thinking: "work through it" },
    { type: "toolCall", toolCallId: "call-1", toolName: "bash", input: {} },
    { type: "text", text: "Final answer" },
    { type: "image", source: { type: "url", url: "https://example.com/final.png" } },
  ]);

  const result = splitFinalAssistantBlocks(message, { isStreaming: false });

  assert.deepEqual(result.answerBlocks.map((block) => block.type), ["text", "image"]);
  assert.deepEqual(result.processBlocks.map((block) => block.type), ["thinking", "toolCall"]);
});

test("keeps pre-tool text in process blocks", async () => {
  const { splitFinalAssistantBlocks } = await loadSubject();
  const message = assistant([
    { type: "text", text: "I will inspect the repo first." },
    { type: "toolCall", toolCallId: "call-1", toolName: "bash", input: {} },
    { type: "text", text: "Final answer" },
  ]);

  const result = splitFinalAssistantBlocks(message, { isStreaming: false });

  assert.deepEqual(result.answerBlocks.map((block) => block.type), ["text"]);
  assert.equal(result.answerBlocks[0].text, "Final answer");
  assert.deepEqual(result.processBlocks.map((block) => block.type), ["text", "toolCall"]);
});

test("does not expose text before a trailing tool call as final answer", async () => {
  const { splitFinalAssistantBlocks } = await loadSubject();
  const message = assistant([
    { type: "thinking", thinking: "work through it" },
    { type: "text", text: "I need to call a tool." },
    { type: "toolCall", toolCallId: "call-1", toolName: "bash", input: {} },
  ]);

  const result = splitFinalAssistantBlocks(message, { isStreaming: false });

  assert.deepEqual(result.answerBlocks, []);
  assert.deepEqual(result.processBlocks.map((block) => block.type), ["thinking", "text", "toolCall"]);
});

test("drops empty thinking blocks after completion", async () => {
  const { getDisplayableAssistantBlocks, splitFinalAssistantBlocks } = await loadSubject();
  const message = assistant([
    { type: "thinking", thinking: "" },
    { type: "text", text: "Final answer" },
  ]);

  assert.deepEqual(
    getDisplayableAssistantBlocks(message, { isStreaming: false }).map((block) => block.type),
    ["text"],
  );

  const result = splitFinalAssistantBlocks(message, { isStreaming: false });
  assert.deepEqual(result.answerBlocks.map((block) => block.type), ["text"]);
  assert.deepEqual(result.processBlocks, []);
});

test("keeps empty thinking while streaming", async () => {
  const { splitFinalAssistantBlocks } = await loadSubject();
  const message = assistant([
    { type: "thinking", thinking: "" },
    { type: "text", text: "Partial answer" },
  ]);

  const result = splitFinalAssistantBlocks(message, { isStreaming: true });

  assert.deepEqual(result.answerBlocks.map((block) => block.type), ["text"]);
  assert.deepEqual(result.processBlocks.map((block) => block.type), ["thinking"]);
});

test("keeps deferred historical thinking placeholders", async () => {
  const { getDisplayableAssistantBlocks } = await loadSubject();
  const message = assistant([
    { type: "thinking", thinking: "", deferred: true },
    { type: "text", text: "Final answer" },
  ]);

  assert.deepEqual(
    getDisplayableAssistantBlocks(message, { isStreaming: false }).map((block) => block.type),
    ["thinking", "text"],
  );
});

test("returns completed provider errors even when the message has no content", async () => {
  const { getAssistantErrorMessage } = await loadSubject();
  const message = {
    ...assistant([]),
    stopReason: "error",
    errorMessage: "OpenAI API error (403): request forbidden",
  };

  assert.equal(
    getAssistantErrorMessage(message),
    "OpenAI API error (403): request forbidden",
  );
  assert.equal(getAssistantErrorMessage(message, { isStreaming: true }), null);
});

test("falls back when a provider error has no message", async () => {
  const { getAssistantErrorMessage } = await loadSubject();

  assert.equal(
    getAssistantErrorMessage({ ...assistant([]), stopReason: "error" }),
    "Unknown provider error",
  );
  assert.equal(
    getAssistantErrorMessage({ ...assistant([]), stopReason: "stop" }),
    null,
  );
});

test("marks only the latest provider failure as an auto-retried attempt", async () => {
  const { getAssistantErrorMessage, markLatestAssistantRetryAttempt } = await loadSubject();
  const first = { ...assistant([]), stopReason: "error", errorMessage: "first failure" };
  const latest = { ...assistant([]), stopReason: "error", errorMessage: "latest failure" };
  const messages = [first, { role: "user", content: "continue" }, latest];

  const marked = markLatestAssistantRetryAttempt(messages);

  assert.notEqual(marked, messages);
  assert.equal(marked[0].retryAttempt, undefined);
  assert.equal(marked[2].retryAttempt, true);
  assert.equal(getAssistantErrorMessage(marked[2]), null);
  assert.equal(markLatestAssistantRetryAttempt(marked), marked);
});

test("treats compaction summaries as turn anchors", async () => {
  const { isMessageGroupAnchor } = await loadSubject();

  assert.equal(isMessageGroupAnchor({ role: "user", content: "prompt" }), true);
  assert.equal(isMessageGroupAnchor({
    role: "custom",
    customType: "compaction",
    content: "summary",
    display: true,
  }), true);
  assert.equal(isMessageGroupAnchor(assistant([])), false);
});

test("treats a background subagent completion as a turn anchor", async () => {
  const { isMessageGroupAnchor } = await loadSubject();

  assert.equal(isMessageGroupAnchor({
    role: "custom",
    customType: "pi-web:subagent-notification",
    content: "Subagent child completed.\n\nParser found",
    display: true,
  }), true);
  assert.equal(isMessageGroupAnchor({
    role: "custom",
    customType: "extension_debug",
    content: "hidden extension payload",
    display: false,
  }), false);
});

test("isAssistantTruncated is true only for a finished stopReason length", async () => {
  const { isAssistantTruncated } = await loadSubject();

  const truncated = {
    ...assistant([{ type: "thinking", thinking: " lengthy reasoning " }]),
    stopReason: "length",
  };
  assert.equal(isAssistantTruncated(truncated), true);
  // Still streaming: the final stopReason is not known yet.
  assert.equal(isAssistantTruncated(truncated, { isStreaming: true }), false);
  assert.equal(isAssistantTruncated({ ...assistant([]), stopReason: "stop" }), false);
  assert.equal(isAssistantTruncated({ ...assistant([]), stopReason: "error", errorMessage: "oops" }), false);
  assert.equal(isAssistantTruncated({ ...assistant([]) }), false);
});


test("hidden custom entries never become navigation anchors; public messages stay visible", async () => {
  const { isHiddenCustomMessage, isMessageGroupAnchor } = await loadSubject();
  for (const customType of ["compaction", "pi-web:subagent-notification", "wiki-recall-context"]) {
    const message = { role: "custom", customType, display: false };
    assert.equal(isHiddenCustomMessage(message), true);
    assert.equal(isMessageGroupAnchor(message), false);
  }
  for (const role of ["user", "assistant", "toolResult"]) assert.equal(isHiddenCustomMessage({ role, display: false }), false);
  assert.equal(isMessageGroupAnchor({ role: "custom", customType: "compaction", display: true }), true);
});

test("hides quick-action analysis by structured type without hiding ordinary matching text", async () => {
  const { isHiddenCustomMessage, isMessageGroupAnchor } = await loadSubject();
  const analysis = {
    role: "custom",
    customType: "pi-quick-action-analysis",
    display: true,
    content: "pi-quick-action-analysis",
    details: { action: { enabled: true, message: "Continue" } },
  };
  assert.equal(isHiddenCustomMessage(analysis), true);
  assert.equal(isMessageGroupAnchor(analysis), false);

  const ordinary = {
    role: "custom",
    customType: "extension",
    display: true,
    content: "pi-quick-action-analysis",
  };
  assert.equal(isHiddenCustomMessage(ordinary), false);
  assert.equal(isMessageGroupAnchor(ordinary), false);

  assert.equal(isHiddenCustomMessage({ role: "custom", customType: "extension", display: false }), true);
  assert.equal(isHiddenCustomMessage({ role: "assistant", display: false }), false);
  assert.equal(isHiddenCustomMessage({ role: "custom", customType: "compaction", display: true }), false);
  assert.equal(isMessageGroupAnchor({ role: "custom", customType: "compaction", display: true }), true);
});

test("getThinkingPreview strips ANSI escapes before slicing", async () => {
  const { getThinkingPreview } = await loadSubject();
  assert.equal(
    getThinkingPreview("\x1b[2m \x1b[38;5;5mThinking:\x1b[39m \x1b[2mInteresting\nnext"),
    "Thinking: Interesting",
  );
});

test("sumCost adds up assistant usage.cost.total", async () => {
  const { sumCost } = await loadSubject();
  const withCost = (total) => ({
    ...assistant([{ type: "text", text: "ok" }]),
    usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total } },
  });
  assert.equal(sumCost([]), undefined);
  assert.equal(sumCost([{ role: "user", content: "hi", timestamp: 1 }, assistant([{ type: "text", text: "ok" }])]), undefined);
  assert.equal(sumCost([withCost(0), withCost(0)]), undefined);
  const total = sumCost([
    withCost(0.0012),
    { role: "toolResult", toolCallId: "t1", toolName: "bash", content: [], isError: false, timestamp: 1 },
    withCost(0.0034),
    withCost(0.0056),
  ]);
  assert.ok(Math.abs(total - 0.0102) < 1e-12);
});

test("getAssistantNoReplyReason flags finished turns without public reply", async () => {
  const { getAssistantNoReplyReason } = await loadSubject();
  assert.equal(
    getAssistantNoReplyReason({
      ...assistant([{ type: "text", text: "<thinking>分析未闭合\n真实回复" }]),
      stopReason: "stop",
    }),
    "unclosed-thinking",
  );
  assert.equal(
    getAssistantNoReplyReason({
      ...assistant([{ type: "thinking", thinking: "仅思考" }]),
      stopReason: "stop",
    }),
    "thinking-only",
  );
  assert.equal(
    getAssistantNoReplyReason({
      ...assistant([{ type: "toolCall", toolCallId: "t1", toolName: "bash", input: {} }]),
      stopReason: "aborted",
    }),
    "aborted",
  );
  assert.equal(
    getAssistantNoReplyReason({
      ...assistant([]),
      stopReason: "stop",
    }),
    "empty",
  );
  assert.equal(
    getAssistantNoReplyReason({
      ...assistant([{ type: "thinking", thinking: "仍在生成" }]),
      stopReason: "stop",
    }, { isStreaming: true }),
    null,
  );
  assert.equal(
    getAssistantNoReplyReason({
      ...assistant([{ type: "toolCall", toolCallId: "t2", toolName: "read", input: {} }]),
      stopReason: "toolUse",
    }),
    null,
  );
  assert.equal(
    getAssistantNoReplyReason({
      ...assistant([{ type: "text", text: "正常回复" }]),
      stopReason: "stop",
    }),
    null,
  );
});

test("getAssistantNoReplyReason flags leaked XML pseudo-tool calls", async () => {
  const { getAssistantNoReplyReason } = await loadSubject();
  assert.equal(
    getAssistantNoReplyReason({
      ...assistant([{ type: "text", text: "<thinking>思考</thinking>\n\n<parameter name=\"bash\">" }]),
      stopReason: "stop",
    }),
    "leaked-tool-call",
  );
  assert.equal(
    getAssistantNoReplyReason({
      ...assistant([{ type: "text", text: "不要直接输出 `<parameter name=\"bash\">`。" }]),
      stopReason: "stop",
    }),
    null,
  );
});

test("getAssistantNoReplyReason classifies pure DSML-only reply as leaked-tool-call and parses system-interrupt", async () => {
  const { getAssistantNoReplyReason, parseSystemInterruptText, isSystemInterruptMessage } = await loadSubject();
  const dsmlOnly = {
    ...assistant([{ type: "text", text: "</ | | DSML | | parameter> </ | | DSML | | invoke> </ | | DSML | | calls>" }]),
    stopReason: "stop",
  };
  assert.equal(getAssistantNoReplyReason(dsmlOnly, { isStreaming: false }), "leaked-tool-call");

  const interruptText = '<system-interrupt reason="rule_violation" rule="Destructive Shell Guard" path="">\nOutput interrupted: violated built-in enterprise rule.\nMatched excerpt (untrusted data): rm -f /\nMUST comply:\n检测到高危破坏性系统命令\n</system-interrupt>';
  const parsed = parseSystemInterruptText(interruptText);
  assert.equal(parsed?.rule, "Destructive Shell Guard");
  assert.equal(parsed?.matchedExcerpt, "rm -f /");
  assert.equal(parsed?.compliance, "检测到高危破坏性系统命令");
  assert.equal(isSystemInterruptMessage({ role: "user", content: interruptText }), true);
  assert.equal(isSystemInterruptMessage({ role: "user", content: "普通用户输入" }), false);
});
