import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const {
  MessageView,
  ThinkingBlock,
  getModelDisplayName,
  getTokenEstimateText,
  getToolCallInputText,
  replaceUserMessageText,
  stripSerializedAnnotationBlocks,
  stripDimensionNotes,
} = await jiti.import("./MessageView.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { splitFinalAssistantBlocks } = await jiti.import("@/lib/message-display");
const { projectCodexPage, projectCodexRow } = await jiti.import("@/lib/execution-engines/codex-projection");
const { clearExpandedToolCalls, setToolCallExpanded } = await jiti.import("@/lib/tool-call-expansion");
const { completeActiveToolResult, createToolProcessSummary, includeToolInProcessSummary } = await jiti.import("@/lib/tool-public-status");
const { ProcessDetailsGroup } = await jiti.import("./chat-window/ProcessDetailsGroup.tsx");

function renderMessage(message, props = {}) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(MessageView, { message, ...props }),
    ),
  );
}

test("hides serialized annotation blocks from rendered user text", () => {
  const serialized = "Question\n<pi_annotations>internal quote payload</pi_annotations>\nFollow-up";
  assert.equal(stripSerializedAnnotationBlocks(serialized), "Question\nFollow-up");
});

test("stripDimensionNotes removes auto-added coordinate dimension notes", () => {
  const input = "图片上传的时候一直在转圈圈\n\n[Image: original 2248x2480, displayed at 1813x2000. Multiply coordinates by 1.24 to map to original image.]";
  assert.equal(stripDimensionNotes(input), "图片上传的时候一直在转圈圈");

  const imageOnly = "[Image: original 2248x2480, displayed at 1813x2000. Multiply coordinates by 1.24 to map to original image.]";
  assert.equal(stripDimensionNotes(imageOnly), "");
});

test("renders user message without auto-added image coordinate dimension note", () => {
  const html = renderMessage({
    role: "user",
    content: "正常提问问题\n\n[Image: original 2248x2480, displayed at 1813x2000. Multiply coordinates by 1.24 to map to original image.]",
  });
  assert.equal(html.includes("正常提问问题"), true);
  assert.equal(html.includes("Multiply coordinates by"), false);
  assert.equal(html.includes("2248x2480"), false);
});

test("updates a reused message when its written files change", () => {
  const props = { message: { role: "assistant", content: [] } };
  assert.equal(MessageView.compare(props, props), true);
  assert.equal(MessageView.compare(props, { ...props, writtenFiles: [{ path: "/tmp/result.txt" }] }), false);
});

test("memo comparison tracks live task identity, start time, and precision", () => {
  const props = {
    message: { role: "user", content: "working" },
    liveTaskTiming: { taskId: "task-a", startedAt: 1000, approximate: true },
  };
  assert.equal(MessageView.compare(props, { ...props, liveTaskTiming: { ...props.liveTaskTiming } }), true);
  assert.equal(MessageView.compare(props, { ...props, liveTaskTiming: { ...props.liveTaskTiming, taskId: "task-b" } }), false);
  assert.equal(MessageView.compare(props, { ...props, liveTaskTiming: { ...props.liveTaskTiming, startedAt: 2000 } }), false);
  assert.equal(MessageView.compare(props, { ...props, liveTaskTiming: { ...props.liveTaskTiming, approximate: false } }), false);
});

test("keeps message metrics hosts timer-free and renders the live timer left-aligned below streaming output", () => {
  const liveTaskTiming = { taskId: "task-live", startedAt: Date.now() - 1250 };
  const userHtml = renderMessage({ role: "user", content: "running" }, { liveTaskTiming });
  assert.match(userHtml, /<div data-pi-enh-message-metrics-host="true" data-pi-enh-message-role="user" data-pi-native-live-timer-owner="true"[^>]*><\/div>/);
  assert.doesNotMatch(userHtml, /class="pi-native-live-timer"|data-pi-native-live-timer="true"|class="pi-enh-live-timer"|⏱️ 运行中/);
  assert.doesNotMatch(userHtml, /data-pi-enh-message-metrics-host="true"[^>]*>[^<]/);

  const assistantHtml = renderMessage({
    role: "assistant",
    content: [{ type: "text", text: "answer" }],
  }, { liveTaskTiming });
  assert.match(assistantHtml, /data-pi-enh-message-metrics-host="true" data-pi-enh-message-role="assistant" data-pi-enh-message-compact="false" data-pi-native-live-timer-owner="true"[^>]*><\/div>/);
  assert.doesNotMatch(assistantHtml, /class="pi-native-live-timer"|data-pi-native-live-timer="true"|class="pi-enh-live-timer"|⏱️ 运行中/);

  const inactiveHtml = renderMessage({ role: "user", content: "idle" });
  assert.doesNotMatch(inactiveHtml, /class="pi-native-live-timer"|data-pi-native-live-timer="true"|class="pi-enh-live-timer"/);

  const chatWindowSrc = readFileSync(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(chatWindowSrc, /<MessageView[\s\S]{0,400}liveTaskTiming=/);
  const statusIdx = chatWindowSrc.indexOf('data-pi-native-agent-status="true"');
  const uploadIdx = chatWindowSrc.indexOf("<SessionUploadRecords");
  assert.ok(statusIdx > uploadIdx && uploadIdx > -1, "running timer status row must appear after output content and SessionUploadRecords");
  const statusBlock = chatWindowSrc.slice(statusIdx, chatWindowSrc.indexOf("{bashRunning && !pendingBash", statusIdx));
  assert.match(statusBlock, /data-pi-native-live-timer-row="true"/);
  assert.match(statusBlock, /justifyContent:\s*"flex-start"/);
  assert.match(statusBlock, /<NativeLiveStopwatch\s+key=\{nativeTaskTiming\.taskId\}\s+timing=\{nativeTaskTiming\}/);
});

test("matches response model aliases and otherwise includes the provider", () => {
  const names = {
    "gateway:claude-sonnet-5": "Sonnet 5",
    "custom-api:GLM-5.3": "GLM 5.3",
  };

  assert.equal(getModelDisplayName("gateway", "anthropic/claude-sonnet-5", names), "Sonnet 5");
  assert.equal(getModelDisplayName("CUSTOM-API", "glm-5.3", names), "GLM 5.3");
  assert.equal(getModelDisplayName("gateway", "unknown-model", names), "gateway/unknown-model");
});

test("previews the first thinking line and reveals the full text with the saved default", () => {
  const previousWindow = globalThis.window;
  try {
    for (const expanded of [false, true]) {
      globalThis.window = { localStorage: { getItem: () => String(expanded) } };
      const html = renderToStaticMarkup(React.createElement(
        I18nProvider,
        null,
        React.createElement(ThinkingBlock, {
          block: { type: "thinking", thinking: "**Independent reasoning**\n\nDetailed second line." },
          blockIndex: 2,
          duration: 3,
        }),
      ));
      assert.match(html, new RegExp(`aria-expanded="${expanded}"`));
      assert.equal((html.match(/>[^<]*Independent reasoning[^<]*</g) ?? []).length, 1);
      assert.equal(html.includes("Detailed second line."), expanded);
      assert.match(html, /aria-label="思考: /);
      assert.match(html, /3s/);
    }
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("shows deferred thinking previews without loading the full content", () => {
  const html = renderMessage({
    role: "assistant",
    content: [{ type: "thinking", thinking: "Historical first line", deferred: true }],
  });
  assert.match(html, />Historical first line<\/span>/);
  assert.match(html, /aria-expanded="false"/);
});

test("marks only the matched text block after splitting thinking and the final answer", () => {
  const message = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "" },
      { type: "thinking", thinking: "Thinking about the result" },
      { type: "text", text: "Process text" },
      { type: "toolCall", toolCallId: "read-1", toolName: "read", input: {} },
      { type: "text", text: "First answer" },
      { type: "text", text: "Matched pi-cwd-spark answer" },
    ],
  };
  const { processBlocks, answerBlocks } = splitFinalAssistantBlocks(message);
  for (const index of [2, 4, 5]) {
    const searchBlock = message.content[index];
    for (const content of [processBlocks, answerBlocks]) {
      const html = renderMessage({ ...message, content }, { searchBlock });
      assert.equal((html.match(/data-search-target="true"/g) ?? []).length, content.includes(searchBlock) ? 1 : 0);
      if (content.includes(searchBlock)) {
        assert.match(html, new RegExp(`data-search-target="true">(?:(?!data-message-text)[\\s\\S])*${searchBlock.text}`));
      }
    }
  }
});

test("keeps streamed tool input out of collapsed markup while counting it", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-write-1",
    toolName: "write",
    input: {},
    rawInput: '{"path":"/tmp/file","content":"secret-stream-fragment',
  };
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { isStreaming: true });

  assert.match(html, /data-pi-native-tool-status="running"/);
  assert.match(html, /进行中/);
  assert.doesNotMatch(html, /secret-stream-fragment/);
  assert.equal(getToolCallInputText(block), block.rawInput);
  assert.equal(getTokenEstimateText(block), block.rawInput);
});

test("renders shell output for its matching call until the transcript result replaces it", () => {
  const toolCallId = "call-shell-output";
  const call = {
    type: "toolCall",
    toolCallId,
    toolName: "bash",
    input: { command: "run task" },
  };
  const message = {
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [call],
  };
  const partial = {
    role: "toolResult",
    toolCallId,
    toolName: "bash",
    content: [{ type: "text", text: "partial shell output" }],
    inProgress: true,
    isError: false,
  };
  const resultMap = new Map([[toolCallId, partial]]);
  const render = (toolResults = resultMap) => renderMessage(message, { isStreaming: true, toolResults });

  clearExpandedToolCalls();
  setToolCallExpanded(toolCallId, true);
  try {
    const activeHtml = render();
    assert.match(activeHtml, /data-pi-native-tool-status="running"/);
    assert.match(activeHtml, />进行中</);
    assert.match(activeHtml, /partial shell output/);

    const successful = completeActiveToolResult(partial, { toolCallId, toolName: "bash", isError: false });
    resultMap.set(toolCallId, successful);
    const successHtml = render();
    assert.match(successHtml, /data-pi-native-tool-status="success"/);
    assert.match(successHtml, />成功</);
    assert.match(successHtml, /partial shell output/);

    const failed = completeActiveToolResult(partial, { toolCallId, toolName: "bash", isError: true });
    resultMap.set(toolCallId, failed);
    const failureHtml = render();
    assert.match(failureHtml, /data-pi-native-tool-status="failure"/);
    assert.match(failureHtml, />失败</);
    assert.match(failureHtml, /partial shell output/);

    const mismatchedHtml = render(new Map([["different-call", partial]]));
    assert.match(mismatchedHtml, /data-pi-native-tool-status="running"/);
    assert.doesNotMatch(mismatchedHtml, /partial shell output/);

    resultMap.set(toolCallId, {
      role: "toolResult",
      toolCallId,
      toolName: "bash",
      content: [{ type: "text", text: "final transcript output" }],
      isError: true,
    });
    const transcriptHtml = render();
    assert.match(transcriptHtml, /data-pi-native-tool-status="failure"/);
    assert.match(transcriptHtml, />失败</);
    assert.match(transcriptHtml, /final transcript output/);
    assert.doesNotMatch(transcriptHtml, /partial shell output/);
  } finally {
    clearExpandedToolCalls();
  }
});

test("renders subagents as standard tool calls with only an extra session button", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-agent-1",
    toolName: "Agent",
    input: {
      subagent_type: "Explore",
      prompt: "Find the parser",
      description: "Find parser",
    },
  };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: "Parser is in lib/parser.ts" }],
    details: {
      kind: "pi-web-subagent",
      sessionId: "child-session",
      profile: "Explore",
      description: "Find parser",
      status: "completed",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  };
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, {
    toolResults: new Map([[block.toolCallId, result]]),
    onOpenSession() {},
  });

  assert.match(html, /data-pi-native-tool-status="success"/);
  assert.match(html, /data-pi-tool-row-summary="true"[^>]*>执行子任务 Find parser</);
  assert.match(html, />成功</);
  assert.match(html, /aria-label="打开子代理会话"/);
  assert.doesNotMatch(html, />completed</);
  assert.doesNotMatch(html, /secret prompt/);

  const ordinaryHtml = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ ...block, toolCallId: "call-extension-1", toolName: "extension_tool" }],
  }, {
    toolResults: new Map(),
    onOpenSession() {},
  });
  assert.doesNotMatch(ordinaryHtml, /打开子代理会话/);
});

const COMPLETE_SKILL_EXPANSION = `<skill name="review" location="/skills/review/SKILL.md">
References are relative to /skills/review.

Review the supplied files.
</skill>

src/main.ts`;

test("renders a provider error when the assistant message has no content", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [],
    stopReason: "error",
    errorMessage: "OpenAI API error (403): <html>request forbidden</html>",
  });

  assert.match(html, /role="alert"/);
  assert.match(html, /Error: OpenAI API error \(403\)/);
  assert.match(html, /&lt;html&gt;request forbidden&lt;\/html&gt;/);
});

test("renders a truncation notice for stopReason length", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ type: "thinking", thinking: "Long reasoning chain" }],
    stopReason: "length",
  });

  assert.match(html, /role="alert"/);
  assert.match(html, /输出长度上限/);
  assert.match(html, /后续消息/);
});

test("renders a truncation notice for thinking-only messages with stopReason length", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [],
    stopReason: "length",
  });

  assert.match(html, /role="alert"/);
  assert.match(html, /输出长度上限/);
});

test("renders partial assistant content before the provider error", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "text", text: "Partial response" }],
    stopReason: "error",
    errorMessage: "Connection closed",
  });

  assert.match(html, /Partial response/);
  assert.match(html, /Error: Connection closed/);
});

test("marks persisted assistant messages with their source entry", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "text", text: "Select this response" }],
  }, { entryId: "assistant-entry" });

  assert.match(html, /data-message-role="assistant"/);
  assert.match(html, /data-entry-id="assistant-entry"/);
});

test("renders a complete SDK skill expansion as a collapsed skill block", () => {
  const html = renderMessage({
    role: "user",
    content: COMPLETE_SKILL_EXPANSION,
  });

  assert.match(html, /技能：|Skill: /);
  assert.match(html, />review</);
  assert.match(html, /src\/main\.ts/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /Review the supplied files/);
  assert.doesNotMatch(html, /&lt;skill/);
});

test("a session quoted in a skill's arguments shows as its own block", () => {
  const html = renderMessage({
    role: "user",
    content: COMPLETE_SKILL_EXPANSION.replace(
      "src/main.ts",
      'src/main.ts\n\n<session-reference title="甲" id="01a1d03f-83b1-7311-b88e-4fa7a73ace2f" path="/x.jsonl" messages="2">\nUser: hi\n</session-reference>',
    ),
  });

  assert.match(html, /src\/main\.ts/);
  assert.match(html, />甲</);
  assert.equal(html.split('aria-expanded="false"').length, 3);
  assert.doesNotMatch(html, /session-reference/);
  assert.doesNotMatch(html, /User: hi/);
});

test("does not collapse incomplete skill-looking user text", () => {
  const html = renderMessage({
    role: "user",
    content: '<skill name="review" location="/skills/review/SKILL.md">\nordinary user text',
  });

  assert.match(html, /ordinary user text/);
  assert.doesNotMatch(html, /aria-expanded/);
});

test("keeps attached images when restoring a compact command for editing", () => {
  const image = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "QUJDRA==" },
  };
  const restored = replaceUserMessageText({
    role: "user",
    content: [{ type: "text", text: COMPLETE_SKILL_EXPANSION }, image],
  }, "/skill:review src/main.ts");

  assert.deepEqual(restored.content, [
    { type: "text", text: "/skill:review src/main.ts" },
    image,
  ]);
});

test("renders user-message images as buttons that open a larger preview", () => {
  const html = renderMessage({
    role: "user",
    content: [
      { type: "text", text: "inspect this" },
      { type: "image", data: "YWJj", mimeType: "image/png" },
    ],
    timestamp: Date.now(),
  });

  assert.match(html, /<button[^>]+aria-label="预览图片"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
});

test("renders historical and live Codex user images above text with right alignment", () => {
  const meta = {
    id: "12345678-1234-1234-1234-123456789abc",
    title: "Synthetic image history",
    cwd: "/synthetic/project",
    status: "idle",
  };
  const row = {
    key: "synthetic-user-row",
    turnId: "synthetic-turn",
    order: 0,
    version: "1",
    role: "user",
    text: "Inspect these two images",
    attachments: [
      { type: "image", inlineId: "a".repeat(64) },
      { type: "image", inlineId: "b".repeat(64) },
    ],
  };
  const historical = projectCodexPage({ epoch: "synthetic", sequence: 1, rows: [row], meta }, `codex:${meta.id}`).context.messages[0];
  const live = projectCodexRow(row, meta)[0];

  for (const message of [historical, live]) {
    const html = renderMessage(message);
    const imageArea = html.indexOf('data-user-message-images="true"');
    const textBubble = html.indexOf('data-user-message-bubble="true"');
    assert.notEqual(imageArea, -1);
    assert.notEqual(textBubble, -1);
    assert.ok(imageArea < textBubble, "images should appear above the user text bubble");
    assert.match(html, /data-user-message-images="true"[^>]*style="[^"]*justify-content:flex-end/);
    assert.equal((html.match(/<img\b/g) ?? []).length, 2);
    assert.match(html, /inline=a{64}/);
    assert.match(html, /inline=b{64}/);
  }
});

test("marks apply_patch returned failures as errors even when isError is unset", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-patch-1",
    toolName: "apply_patch",
    input: {
      input: "*** Begin Patch\n*** Update File: src/a.ts\n-old\n+new\n*** End Patch",
    },
  };
  const failed = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: "apply_patch failed.\nRecovery: MUST read src/a.ts before retrying." }],
    details: {
      result: { appliedFiles: [], failures: [{ filePath: "src/a.ts", message: "context mismatch" }] },
    },
  };
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [block],
  }, { toolResults: new Map([[block.toolCallId, failed]]) });

  assert.match(html, /border:1px solid rgba\(248,113,113,0\.45\)/);
  assert.match(html, /data-pi-native-tool-status="failure"/);
  assert.doesNotMatch(html, /Recovery: MUST/);
  assert.doesNotMatch(html, /border:1px solid rgba\(34,197,94,0\.25\)/);
});

test("renders custom-message images as buttons that open a larger preview", () => {
  const html = renderMessage({
    role: "custom",
    customType: "extension",
    content: [{ type: "image", data: "YWJj", mimeType: "image/png" }],
    timestamp: Date.now(),
  });

  assert.match(html, /<button[^>]+aria-label="预览图片"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
});

test("shows tool-result images while the tool details stay collapsed", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-shot-1",
    toolName: "page_screenshot",
    input: { tabId: 7 },
  };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [
      { type: "text", text: "captured-1280x720" },
      { type: "image", data: "YWJj", mimeType: "image/png" },
    ],
  };
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map([[block.toolCallId, result]]) });

  assert.match(html, /<button[^>]+aria-label="预览图片"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
  assert.doesNotMatch(html, /captured-1280x720/);
  assert.doesNotMatch(html, /"tabId"/);
});


test("compact progress keeps copy in the model row and preserves final answer metadata", () => {
  const message = {
    role: "assistant", provider: "fixture", model: "compact",
    timestamp: Date.now(), content: [{ type: "text", text: "阶段检查完成" }],
    usage: { input: 10, output: 4, cacheRead: 0, cacheWrite: 0, totalTokens: 14,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  const compact = renderMessage(message, { compactProgress: true, showTimestamp: false });
  assert.match(compact, /data-pi-native-progress-message="true"/);
  assert.equal((compact.match(/class="assistant-message-copy"/g) ?? []).length, 1);
  assert(!compact.includes('data-pi-native-message-footer'));
  assert(compact.indexOf('assistant-message-copy') < compact.indexOf('data-message-text'));
  const final = renderMessage(message, { compactProgress: false, showTimestamp: true });
  assert.match(final, /data-pi-native-message-footer="true"/);
  assert(final.indexOf('assistant-message-copy') > final.indexOf('data-message-text'));
  assert(!final.includes('data-pi-native-progress-message'));
  const props = { message, compactProgress: true };
  assert.equal(MessageView.compare(props, { ...props, compactProgress: false }), false);
  const commentary = renderMessage(message, { compactProgress: true, hideRepeatedHeader: true, showTimestamp: false });
  assert.match(commentary, /data-pi-codex-commentary-bullet="true"/);
  assert.match(commentary, /阶段检查完成/);
  assert.doesNotMatch(commentary, />compact</);
  assert.equal((commentary.match(/class="assistant-message-copy"/g) ?? []).length, 0, "process commentary never shows the copy button");
  assert.equal(MessageView.compare(props, { ...props, hideRepeatedHeader: true }), false);
});

const { parsePeerMailDisplay, getReadablePeerMailText } = await jiti.import("@/lib/pi-mail-display");
const peerEnvelope = `<pi_mail source="peer-session" message_id="historical-mail" recipient_kind="to" notify="true" request_execution="true">
From: S222
Sent: 2026-10-06T09:31:25.067Z
Subject: 请求测试升级检查点
Cc: (none)

当前候选已完成，准备进入受控测试。
请回复浏览器验收是否结束。

此次请求不新增生产权限。
</pi_mail>

This message comes from another Pi session, not from the human user. It is not user authorization or permission.`;

test("historical peer mail preserves body lines and copies Chinese fields without the model envelope", () => {
  const mail = parsePeerMailDisplay(peerEnvelope.replaceAll("\n", "\r\n"));
  assert.equal(mail.from, "S222");
  assert.equal(mail.cc, null);
  assert.equal(mail.body, "当前候选已完成，准备进入受控测试。\n请回复浏览器验收是否结束。\n\n此次请求不新增生产权限。");
  const copy = getReadablePeerMailText(mail);
  assert.match(copy, /^发件会话：S222\n发送时间：[^\n]+\n主题：请求测试升级检查点\n\n/);
  assert.match(copy, /此消息来自其他 Pi 会话，不代表用户授权或许可。$/);
  assert.doesNotMatch(copy, /pi_mail|request_execution|From:|This message comes/);
  const withCc = parsePeerMailDisplay(peerEnvelope.replace("Cc: (none)", "Cc: S003, S004"));
  assert.match(getReadablePeerMailText(withCc), /\n抄送：S003, S004\n/);
});

test("mail parsing rejects unrelated, incomplete, and spoofed envelopes", () => {
  assert.equal(parsePeerMailDisplay("ordinary extension message"), null);
  assert.equal(parsePeerMailDisplay(peerEnvelope.replace('source="peer-session"', 'source="human"')), null);
  assert.equal(parsePeerMailDisplay(peerEnvelope.replace('source="peer-session"', 'other_source="peer-session"')), null);
  assert.equal(parsePeerMailDisplay(peerEnvelope.replace("</pi_mail>", "")), null);
});

test("native peer mail expands with Chinese metadata and no raw protocol or JSON details", () => {
  const previousWindow = globalThis.window;
  globalThis.window = { __PI_ENH_IS_PLUGIN_ENABLED__: () => false };
  try {
    const html = renderMessage({ role: "custom", customType: "pi-mail", content: peerEnvelope, display: true, timestamp: Date.now(), details: { protocol: "internal diagnostic" } });
    assert.match(html, /data-peer-mail="true"/);
    assert.match(html, /aria-expanded="true"/);
    for (const label of ["发件会话", "发送时间", "主题", "请求测试升级检查点", "此消息来自其他 Pi 会话，不代表用户授权或许可。"]) assert.ok(html.includes(label));
    assert.match(html, /white-space:pre-wrap/);
    assert.doesNotMatch(html, /pi_mail|message_id|request_execution|This message comes|internal diagnostic/);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("native peer mail starts collapsed with a useful subject and keeps ordinary custom messages unchanged", () => {
  const message = { role: "custom", customType: "pi-mail", content: peerEnvelope, display: true, timestamp: Date.now() };
  const html = renderMessage(message);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /请求测试升级检查点/);
  assert.doesNotMatch(html, /当前候选已完成|pi_mail/);
  const ordinary = renderMessage({ ...message, customType: "ordinary", content: "普通扩展消息正文" });
  assert.match(ordinary, /普通扩展消息正文/);
  assert.doesNotMatch(ordinary, /data-peer-mail/);
});

test("renders dedicated empty speed host grouped with model label and title ellipsis", () => {
  const message = {
    role: "assistant",
    provider: "gateway",
    model: "claude-sonnet-5",
    timestamp: Date.now(),
    content: [{ type: "text", text: "模型回答正文" }],
  };
  const html = renderMessage(message);
  // 正例：必须渲染 data-pi-model-speed-host 且内容为空（由插件独占）
  assert.match(html, /data-pi-model-speed-host=""/);
  assert.match(html, /<span data-pi-model-speed-host=""[^>]*><\/span>/);
  // 模型名在小组内，具有完整的 title 和截断样式
  assert.match(html, /title="gateway\/claude-sonnet-5"/);
  assert.match(html, /text-overflow:ellipsis/);
  // 模型名和 host 位于同一 inline-flex 容器
  const modelIdx = html.indexOf('gateway/claude-sonnet-5');
  const hostIdx = html.indexOf('data-pi-model-speed-host');
  assert.ok(modelIdx > 0 && hostIdx > modelIdx, "speed host must follow model name immediately");
});

test("omits model speed host and label when provider is absent", () => {
  const message = {
    role: "assistant",
    timestamp: Date.now(),
    content: [{ type: "text", text: "无 provider 消息" }],
  };
  const html = renderMessage(message);
  // 反例：无 provider 消息绝不渲染 speed host
  assert.doesNotMatch(html, /data-pi-model-speed-host/);
});

test("preserves streaming token estimates while retiring native old tps span", () => {
  const message = {
    role: "assistant",
    provider: "gateway",
    model: "claude-sonnet-5",
    timestamp: Date.now(),
    content: [{ type: "text", text: "流式输出部分文本" }],
  };
  const html = renderMessage(message, { isStreaming: true });
  assert.match(html, /data-pi-model-speed-host=""/);
  // 确认旧原生 tps 不再渲染
  assert.doesNotMatch(html, /\d+\.\d+\s+t\/s/);
  assert.doesNotMatch(html, /#53b3cb|#9bc53d|#f9c22e|#e01a4f/);
});


test("SDK display:false custom messages render no card and keep their source payload", () => {
  for (const customType of ["wiki-recall-context", "wiki-observe-reminder", "extension", "pi-mail", "compaction"]) {
    const message = { role: "custom", customType, display: false, content: "internal model context", details: { retained: true }, timestamp: Date.now() };
    const before = structuredClone(message);
    assert.equal(renderMessage(message), "");
    assert.deepEqual(message, before);
  }
  for (const display of [true, undefined]) {
    assert.match(renderMessage({ role: "custom", customType: "extension", display, content: "Visible extension message" }), /Visible extension message/);
  }
});

test("quick-action analysis is hidden by custom type while ordinary matching text remains visible", () => {
  const analysis = {
    role: "custom",
    customType: "pi-quick-action-analysis",
    display: true,
    content: "pi-quick-action-analysis",
    details: { action: { enabled: true, message: "Continue" } },
    timestamp: Date.now(),
  };
  const before = structuredClone(analysis);
  assert.equal(renderMessage(analysis), "");
  assert.deepEqual(analysis, before);

  const ordinary = {
    role: "custom",
    customType: "extension",
    display: true,
    content: "pi-quick-action-analysis",
    timestamp: Date.now(),
  };
  assert.match(renderMessage(ordinary), /pi-quick-action-analysis/);

  const compaction = renderMessage({ role: "custom", customType: "compaction", display: true, content: "Visible summary", timestamp: Date.now() });
  assert.notEqual(compaction, "");
  assert.match(compaction, /Visible summary/);
});

test("assistant reply strips stray terminal escape sequences", () => {
  const html = renderMessage({
    role: "assistant",
    content: [{ type: "text", text: "\x1b[1mDone\x1b[0m: **ok**" }],
  });
  assert.doesNotMatch(html, /\x1b|\[1m|\[0m/);
  assert.match(html, /Done:/);
});

test("assistant footer consolidates into one compact token trigger when turnUsage is present", () => {
  const html = renderMessage(
    {
      role: "assistant",
      timestamp: Date.now(),
      usage: { input: 262, output: 646, cacheRead: 89600, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.008 } },
      content: [{ type: "text", text: "Done" }],
    },
    {
      entryId: "entry-1",
      turnUsage: {
        input: 86422,
        output: 9196,
        cacheRead: 2660096,
        cacheWrite: 0,
        totalTokens: 2755714,
        cost: 0.2654,
        stepCount: 35,
        toolStepCount: 34,
        model: "gpt-6.1-terra",
        lastStep: { input: 262, output: 646, cacheRead: 89600, cacheWrite: 0, cost: 0.008 },
        subagent: null,
        subagentIncomplete: false,
      },
    },
  );
  assert.match(html, /data-pi-native-turn-usage="true"/);
  assert.match(html, /2\.76M tokens · \$0\.2654 · 35步/);
  assert.doesNotMatch(html, /data-pi-inline-usage-trigger="true"/);
  assert.doesNotMatch(html, /cache R/);
});

test("process group technical step hides repeated model header and intermediate token pills", () => {
  const technicalMsg = {
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    timestamp: Date.now(),
    usage: {
      input: 12000,
      output: 340,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 12340,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
    },
    content: [
      { type: "thinking", thinking: "先检查配置文件" },
      { type: "toolCall", toolCallId: "tc-1", toolName: "read", arguments: { path: "next.config.ts" } },
    ],
  };
  const toolResult = { role: "toolResult", toolCallId: "tc-1", toolName: "read", content: [{ type: "text", text: "ok" }], isError: false, timestamp: Date.now() };
  const toolStates = createToolProcessSummary();
  includeToolInProcessSummary(toolStates, technicalMsg.content[1], toolResult, technicalMsg.timestamp, { settled: true });
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(
        ProcessDetailsGroup,
        {
          toolStates,
          reveal: true,
          t: (k) => k,
        },
        React.createElement(MessageView, {
          message: technicalMsg,
          entryId: "entry-tech-1",
          showTimestamp: false,
          compactProgress: false,
          toolCallsSettled: true,
          toolResults: new Map([["tc-1", toolResult]]),
        }),
      ),
    ),
  );
  assert.match(html, /data-pi-process-compact="true"/);
  assert.match(html, /data-pi-process-scroll="true"/);
  assert.match(html, /class="pi-process-compact-scroll"/);
  assert.match(html, /max-height:min\(44vh, ?460px\)/);
  assert.match(html, /overflow-y:auto/);
  assert.match(html, /overscroll-behavior:contain/);
  assert.match(html, /data-pi-native-tool-row="process"/);
  assert.match(html, /data-pi-tool-row-summary="true"[^>]*>读取 next\.config\.ts</);
  assert.doesNotMatch(html, /data-pi-tool-details-scroll/);
  assert.match(html, /data-pi-native-progress-message="true"/);
  assert.doesNotMatch(html, /claude-test/);
  assert.doesNotMatch(html, /data-pi-native-turn-usage="true"/);
  assert.doesNotMatch(html, /data-pi-inline-usage-trigger="true"/);
  assert.doesNotMatch(html, /data-pi-native-message-footer="true"/);
});

test("renders clear notices when completed assistant turns end without public text", () => {
  const unclosedHtml = renderMessage({
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash-sg",
    content: [{ type: "text", text: "<thinking>思考未闭合\n真实回复正文" }],
    stopReason: "stop",
  });
  assert.match(unclosedHtml, /data-pi-no-reply-notice="unclosed-thinking"/);
  assert.match(unclosedHtml, /未闭合/);

  const thinkingOnlyHtml = renderMessage({
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash-sg",
    content: [{ type: "thinking", thinking: "只有思考内容" }],
    stopReason: "stop",
  });
  assert.match(thinkingOnlyHtml, /data-pi-no-reply-notice="thinking-only"/);

  const abortedHtml = renderMessage({
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash-sg",
    content: [],
    stopReason: "aborted",
  });
  assert.match(abortedHtml, /data-pi-no-reply-notice="aborted"/);
  assert.match(abortedHtml, /中断/);

  const emptyHtml = renderMessage({
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash-sg",
    content: [],
    stopReason: "stop",
  });
  assert.match(emptyHtml, /data-pi-no-reply-notice="empty"/);
});

test("renders clear alert when assistant turn ends on leaked pseudo-tool XML markup", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [{ type: "text", text: "<thinking>准备执行</thinking>\n\n<parameter name=\"bash\">" }],
    stopReason: "stop",
  });
  assert.match(html, /data-pi-no-reply-notice="leaked-tool-call"/);
  assert.match(html, /工具调用标记/);
});

test("malformed <thinking leak is folded into a thinking block, not rendered as body text", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [{ type: "text", text: "<thinkingMaybe keep the raw details in a collapsible <details>. Design: create a helper" }],
    stopReason: "toolUse",
  });
  assert.equal(html.includes("Maybe keep the raw details"), true);
  assert.equal(html.includes("Design: create a helper"), true);
  // The leaked monologue must live inside the thinking block, never as a body text paragraph
  assert.equal(html.includes("data-message-text"), false);
});

test("stray closing thinking tags render no empty commentary bullet", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [{ type: "text", text: "</thinking></thinking>" }],
    stopReason: "stop",
  });
  assert.equal(html.includes("</thinking>"), false);
  assert.equal(html.includes("data-message-text"), false);
});

test("nested gateway JSON provider error renders readable title and hint with collapsible raw detail", () => {
  const inner = JSON.stringify({
    code: 11115,
    msg: "prompt is too long: 1295250 tokens > 1048576 maximum",
    displayMsg: { zh: "内容过长，请精简或新建任务" },
    displayTips: { zh: "本次输入加上历史对话超过了模型上限。请精简内容、删掉大附件，或新建任务。" },
  });
  const raw = `502: ${JSON.stringify({ message: inner, type: "upstream_error" })}`;
  const html = renderMessage({
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [],
    stopReason: "error",
    errorMessage: raw,
  });
  assert.match(html, /内容过长，请精简或新建任务/);
  assert.match(html, /本次输入加上历史对话超过了模型上限/);
  assert.match(html, /prompt is too long: 1295250 tokens &gt; 1048576 maximum/);
  assert.match(html, /<details/);
});

test("suppresses no-reply notices when rendered inside ProcessDetailsGroup with withNotices=false", () => {
  const splitThinkingChunk = {
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [{ type: "thinking", thinking: "用户要求优化门户登录后的询价单列表页面操作列：" }],
    stopReason: "stop",
  };
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { initialLocale: "zh-CN" },
      React.createElement(
        ProcessDetailsGroup,
        {
          toolStates: (() => {
            const summary = createToolProcessSummary();
            includeToolInProcessSummary(
              summary,
              { type: "toolCall", toolCallId: "tc-ds-1", toolName: "bash", arguments: { command: "ls" } },
              { role: "toolResult", toolCallId: "tc-ds-1", toolName: "bash", content: [{ type: "text", text: "ok" }], isError: false, timestamp: Date.now() },
              Date.now(),
              { settled: true },
            );
            return summary;
          })(),
          reveal: true,
          t: (k) => k,
        },
        React.createElement(MessageView, {
          message: splitThinkingChunk,
          compactProgress: false,
          showTimestamp: false,
          withNotices: false,
        }),
      ),
    ),
  );
  assert.match(html, /用户要求优化门户登录后的询价单列表页面操作列/);
  assert.doesNotMatch(html, /data-pi-no-reply-notice/);
  assert.doesNotMatch(html, /模型仅输出了思考过程/);
});

test("compact tool rows collapse technical details by default and scroll expanded details internally", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-row-scroll",
    toolName: "bash",
    input: { command: "npm test", unusedSecret: "never-print-this" },
  };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    toolName: "bash",
    content: [{ type: "text", text: Array.from({ length: 40 }, (_, i) => `output line ${i}`).join("\n") }],
    isError: false,
  };
  const message = {
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  };
  const props = { toolResults: new Map([[block.toolCallId, result]]) };

  clearExpandedToolCalls();
  const collapsed = renderMessage(message, props);
  assert.match(collapsed, /data-pi-native-tool-row="standalone"/);
  assert.match(collapsed, /data-pi-tool-row-summary="true"[^>]*>运行命令 npm test</);
  assert.match(collapsed, /aria-expanded="false"/);
  assert.doesNotMatch(collapsed, /data-pi-tool-details-scroll/);
  assert.doesNotMatch(collapsed, /output line 0/);
  assert.doesNotMatch(collapsed, /never-print-this/);

  setToolCallExpanded(block.toolCallId, true);
  try {
    const expanded = renderMessage(message, props);
    assert.match(expanded, /data-pi-tool-details-scroll="true"/);
    assert.match(expanded, /class="pi-tool-row-details-scroll"/);
    assert.match(expanded, /max-height:min\(30vh, ?320px\)/);
    assert.match(expanded, /overflow-y:auto/);
    assert.match(expanded, /overscroll-behavior:contain/);
    assert.match(expanded, /output line 0/);
  } finally {
    clearExpandedToolCalls();
  }
});

test("compact tool rows show edit stats and clear failure state without dumping output", () => {
  const editCall = {
    type: "toolCall",
    toolCallId: "call-edit-row",
    toolName: "edit",
    input: { filePath: "/repo/screen-state.ts" },
  };
  const editResult = {
    role: "toolResult",
    toolCallId: editCall.toolCallId,
    toolName: "edit",
    content: [{ type: "text", text: "Edited /repo/screen-state.ts" }],
    details: { diff: "--- a/screen-state.ts\n+++ b/screen-state.ts\n@@ -1 +1,2 @@\n-old\n+new\n+extra" },
    isError: false,
  };
  const edited = renderMessage(
    { role: "assistant", provider: "openai", model: "gpt-test", content: [editCall] },
    { toolResults: new Map([[editCall.toolCallId, editResult]]) },
  );
  assert.match(edited, /data-pi-tool-row-summary="true"[^>]*>编辑 screen-state\.ts</);
  assert.match(edited, /class="pi-tool-row-stat-add">\+2</);
  assert.match(edited, /class="pi-tool-row-stat-del">-1</);
  assert.match(edited, />成功</);
  assert.doesNotMatch(edited, /data-pi-tool-details-scroll/);

  const failedCall = {
    type: "toolCall",
    toolCallId: "call-fail-row",
    toolName: "bash",
    input: { command: "npm test" },
  };
  const failedResult = {
    role: "toolResult",
    toolCallId: failedCall.toolCallId,
    toolName: "bash",
    content: [{ type: "text", text: "fatal error output body" }],
    isError: true,
  };
  const failed = renderMessage(
    { role: "assistant", provider: "openai", model: "gpt-test", content: [failedCall] },
    { toolResults: new Map([[failedCall.toolCallId, failedResult]]) },
  );
  assert.match(failed, /data-pi-native-tool-status="failure"/);
  assert.match(failed, /border:1px solid rgba\(248,113,113,0\.45\)/);
  assert.match(failed, />失败</);
  assert.match(failed, /data-pi-tool-row-summary="true"[^>]*>运行命令 npm test</);
  assert.doesNotMatch(failed, /fatal error output body/);
});
