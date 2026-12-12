import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import React from "react";
globalThis.React = React;
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { ensureQueueRetryErrorGuard } = await jiti.import("../lib/rpc/rpc-command-handler.ts");
const {
  clearQueueRecalledIdentities,
  isQueueIdentityRecalled,
  markQueueIdentityRecalled,
} = await jiti.import("../lib/queue-recall-client.ts");
const { ComposerQueue } = await jiti.import("../components/ComposerQueue.tsx");
const { ChatInput } = await jiti.import("../components/ChatInput.tsx");
const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");

function extractHandleKeyDown(overrides = {}) {
  const source = ts.createSourceFile(
    "ChatInput.tsx",
    readFileSync(new URL("../components/ChatInput.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let callback = null;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "handleKeyDown") {
      callback = node.initializer.arguments[0];
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(callback, "handleKeyDown callback must exist");
  const script = new Script(
    ts.transpileModule(callback.getText(source), {
      compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText,
  );
  return script.runInNewContext({
    Date: { now: () => 1000 },
    COMPOSITION_END_ENTER_GRACE_MS: 100,
    isComposingRef: { current: false },
    lastCompositionEndAtRef: { current: 0 },
    isMobile: false,
    isStreaming: true,
    retryInfo: null,
    awaitingContinuation: false,
    onSteer: () => {},
    onFollowUp: () => {},
    onAbort: () => {},
    extensionUiOpen: false,
    extensionUiWaiting: false,
    argumentCompletions: [],
    argumentCompletionIndex: 0,
    applyArgumentCompletion: () => {},
    onGetArgumentCompletions: undefined,
    slashCommands: [],
    invalidateArgumentCompletion: () => {},
    slashMenuOpen: false,
    slashQuery: null,
    displayedSlashCommands: [],
    slashActiveIndex: 0,
    applySlashCommand: () => {},
    getNextSlashIndex: () => 0,
    atPluginEnabled: false,
    atPluginMenuOpen: false,
    atPluginMatch: null,
    atPluginMatches: [],
    atPluginActiveIndex: 0,
    applyAtPluginCompletion: () => {},
    setAtPluginMenuOpen: () => {},
    atMenuOpen: false,
    atQuery: null,
    atMatches: [],
    atActiveIndex: 0,
    applyAtCompletion: () => {},
    hashMenuOpen: false,
    hashQuery: null,
    hashMatches: [],
    hashActiveIndex: 0,
    applyHashCompletion: () => {},
    historyMenuOpen: false,
    inputHistory: [],
    historyActiveIndex: 0,
    applyHistoryInput: () => {},
    value: "queued task",
    acceptInlineSuggestion: () => false,
    visibleSuggestion: null,
    suggestionKey: null,
    cancelSuggestionTouch: () => {},
    handleUndoRedoShortcut: () => false,
    ...overrides,
  });
}

test("1a. ensureQueueRetryErrorGuard blocks followUp drain during auto_retry and terminal error until turn succeeds", () => {
  const listeners = new Set();
  const followUpMessages = [{ role: "user", content: [{ type: "text", text: "queued-followup" }] }];
  const steeringMessages = [];
  const fakeHost = {
    queuePausedByStop: false,
    inner: {
      isRetrying: false,
      retryAttempt: 0,
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      agent: {
        state: { messages: [] },
        followUpQueue: {
          hasItems: () => followUpMessages.length > 0,
          drain: () => followUpMessages.splice(0, followUpMessages.length),
        },
        steeringQueue: {
          hasItems: () => steeringMessages.length > 0,
          drain: () => steeringMessages.splice(0, steeringMessages.length),
        },
        hasQueuedMessages() {
          return this.steeringQueue.hasItems() || this.followUpQueue.hasItems();
        },
      },
    },
  };
  const emit = (event) => {
    for (const fn of listeners) fn(event);
  };

  ensureQueueRetryErrorGuard(fakeHost);

  // Normal idle/running turn without error/retry can drain follow-up
  assert.equal(fakeHost.inner.agent.hasQueuedMessages(), true);

  // Upstream error -> auto_retry_start ("上游服务暂时异常，已自动重试")
  emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "503" } });
  emit({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, errorMessage: "503" });
  fakeHost.inner.isRetrying = true;
  assert.deepEqual(fakeHost.inner.agent.followUpQueue.drain(), []);
  assert.equal(followUpMessages.length, 1, "followUp message must remain intact during auto-retry");
  assert.equal(fakeHost.inner.agent.hasQueuedMessages(), false, "hasQueuedMessages must block followUp during retry");

  // Manual promote ("引导") puts item into steeringQueue during active retry -> allowed to steer
  steeringMessages.push(followUpMessages.pop());
  assert.equal(fakeHost.inner.agent.hasQueuedMessages(), true, "manual steer during active retry remains allowed");
  followUpMessages.push(steeringMessages.pop());

  // Terminal retry failure (auto_retry_end success=false while stopReason=error)
  fakeHost.inner.isRetrying = false;
  emit({ type: "auto_retry_end", success: false, attempt: 3, finalError: "503" });
  emit({ type: "agent_end", messages: [{ role: "assistant", stopReason: "error", errorMessage: "503" }], willRetry: false });
  assert.deepEqual(fakeHost.inner.agent.followUpQueue.drain(), []);
  assert.equal(fakeHost.inner.agent.hasQueuedMessages(), false, "terminal error must not drain queued followUp");

  // Later successful turn clears error state and allows drain
  emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
  assert.equal(fakeHost.inner.agent.hasQueuedMessages(), true);
  assert.equal(fakeHost.inner.agent.followUpQueue.drain().length, 1);
});

test("1b. ChatInput handleKeyDown forces followup (never steer or direct send) while retryInfo is active", () => {
  const calls = [];
  const handler = extractHandleKeyDown({
    isStreaming: true,
    retryInfo: { attempt: 1, maxAttempts: 3, errorMessage: "upstream 502" },
    sendQueued: (mode) => calls.push(["queue", mode]),
    handleSend: () => calls.push(["send"]),
  });
  handler({ key: "Enter", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, nativeEvent: { isComposing: false }, preventDefault() {} });
  handler({ key: "Enter", shiftKey: false, altKey: false, ctrlKey: true, metaKey: false, nativeEvent: { isComposing: false }, preventDefault() {} });
  assert.deepEqual(calls, [["queue", "followup"], ["queue", "followup"]]);

  const flickeredCalls = [];
  const flickeredHandler = extractHandleKeyDown({
    isStreaming: false,
    retryInfo: { attempt: 1, maxAttempts: 3, errorMessage: "upstream 502" },
    sendQueued: (mode) => flickeredCalls.push(["queue", mode]),
    handleSend: () => flickeredCalls.push(["send"]),
  });
  flickeredHandler({ key: "Enter", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, nativeEvent: { isComposing: false }, preventDefault() {} });
  assert.deepEqual(flickeredCalls, [["queue", "followup"]]);
});

test("2. Recalled queue item (with images) stays suppressed from stale snapshots and un-acked retained backups", () => {
  clearQueueRecalledIdentities();
  const sessionId = "sess-recall-ghost";
  const img = { data: "QUJDRA==", mimeType: "image/png", alt: "图1" };

  markQueueIdentityRecalled(sessionId, "tok-ghost", "req-ghost");
  assert.equal(isQueueIdentityRecalled(sessionId, "tok-ghost", null), true);
  assert.equal(isQueueIdentityRecalled(sessionId, null, "req-ghost"), true);

  const html = renderToStaticMarkup(
    React.createElement(ComposerQueue, {
      sessionId,
      queuedMessages: {
        steering: [],
        followUp: ["幽灵任务", "正常保留任务"],
        queueTokens: { steering: [], followUp: ["tok-ghost", "tok-live"] },
        requestIds: { steering: [], followUp: ["req-ghost", "req-live"] },
      },
      retainedSubmissions: [
        {
          requestId: "req-ghost",
          sessionId,
          message: "幽灵任务",
          streamingBehavior: "followUp",
          status: "accepted",
          createdAt: 1,
          images: [img],
        },
      ],
      pending: {
        previewKey: "p-ghost",
        kind: "followUp",
        text: "幽灵任务",
        images: [img],
        identity: { requestId: "req-ghost" },
      },
    }),
  );

  assert.doesNotMatch(html, /幽灵任务/);
  assert.match(html, /正常保留任务/);
  clearQueueRecalledIdentities();
});

test("3 & 5. ComposerQueue row height & ChatInput focus/preload + resizer locked line opacity & auto-grow rounding", () => {
  const css = readFileSync(new URL("../app/composer.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.chat-composer-resizer\.chat-composer-height-locked\s+\.chat-composer-resizer-line\s*\{[^}]*opacity:\s*1;/,
    "locked resizer line must stay opacity: 1 even when unhovered",
  );
  assert.match(
    css,
    /\.pi-enh-queue-panel\s+\.pi-enh-queue-row\s*\{[^}]*height:\s*35px;/,
    "queue row must maintain constant 35px height",
  );

  const chatInputSrc = readFileSync(new URL("../components/ChatInput.tsx", import.meta.url), "utf8");
  assert.match(chatInputSrc, /preloadComposerQueue\(\)/);
  assert.match(chatInputSrc, /focusEditable\(ta,\s*\{\s*preventScroll:\s*true\s*\}\)/);

  // Verify resizeChatInputTextarea rounds up fractional line-heights (e.g. 14 * 1.6 = 22.4 * 4 + 4 = 93.6 -> 94px)
  const helperSource = ts.createSourceFile(
    "chat-input-helpers.tsx",
    readFileSync(new URL("../components/chat-input/chat-input-helpers.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const decl = helperSource.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === "resizeChatInputTextarea");
  const script = new Script(
    ts.transpileModule(decl.getText(helperSource), {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    }).outputText,
  );
  const ctx = {
    exports: {},
    getComputedStyle: () => ({
      paddingTop: "0px",
      paddingBottom: "4px",
      borderTopWidth: "0px",
      borderBottomWidth: "0px",
      lineHeight: "22.4px",
      fontSize: "14px",
    }),
  };
  script.runInNewContext(ctx);
  const card = { dataset: {} };
  const ta = {
    value: "line1\nline2\nline3\nline4",
    style: { height: "auto" },
    scrollHeight: 94,
    closest: (sel) => (sel === ".chat-composer-card" ? card : null),
  };
  ctx.exports.resizeChatInputTextarea(ta);
  assert.equal(ta.style.height, "94px", "4 full lines at 14px/1.6 fit cleanly without 0.4px rounding scrollbar");
});

test("4. ChatInput omits queue steer/count placeholder text during streaming", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { initialLocale: "zh-CN" },
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onSteer() {},
        onFollowUp() {},
        isStreaming: true,
        queuedMessages: { steering: [], followUp: ["任务1", "任务2"] },
      }),
    ),
  );
  assert.doesNotMatch(html, /立即引导/);
  assert.doesNotMatch(html, /排队后续消息/);
  assert.doesNotMatch(html, /\(排队/);
});
