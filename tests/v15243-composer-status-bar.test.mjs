import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const {
  resolveComposerRuntimeStatus,
  isInlineStatusBarNotice,
  selectInlineStatusBarNotice,
} = await jiti.import("../lib/composer-status-bar.ts");
const { ExtensionStatusBar } = await jiti.import("../components/ExtensionStatusBar.tsx");
const { NoticeShelf } = await jiti.import("../components/NoticeShelf.tsx");
const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");
const { zhCNLocale } = await jiti.import("../lib/i18n/messages/zh-CN.ts");
const zhMessages = zhCNLocale.messages;

const t = (key, params = {}) => {
  let msg = zhMessages[key] ?? key;
  for (const [k, v] of Object.entries(params)) {
    msg = msg.replace(`{${k}}`, String(v));
  }
  return msg;
};

const baseInput = () => ({
  historySyncing: false,
  showHistorySync: false,
  messageCount: 3,
  sustainedOfflineError: null,
  displayLoadError: null,
  retryInfo: null,
  isCompacting: false,
  canAbortCompaction: true,
  queueSyncStatus: "ready",
  modelSwitching: false,
  agentRunning: false,
  bashRunning: false,
  isStreaming: false,
  agentPhase: null,
  liveTurnSpeedTps: null,
  extensionUiWaiting: false,
  t,
});

function renderStatusBar(props) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ExtensionStatusBar, props),
    ),
  );
}

test("resolveComposerRuntimeStatus switches cleanly across operational priorities", () => {
  assert.equal(resolveComposerRuntimeStatus(baseInput()), null);

  const syncing = resolveComposerRuntimeStatus({
    ...baseInput(),
    historySyncing: true,
    showHistorySync: true,
    agentRunning: true,
  });
  assert.equal(syncing.kind, "syncing");
  assert.equal(syncing.syncAttr, "syncing");
  assert.equal(syncing.spin, true);
  assert.match(syncing.label, /正在同步最新内容/);

  const offline = resolveComposerRuntimeStatus({
    ...baseInput(),
    sustainedOfflineError: "network timeout",
    displayLoadError: "网络超时",
  });
  assert.equal(offline.kind, "offline-error");
  assert.equal(offline.syncAttr, "error");
  assert.equal(offline.actionId, "retry-sync");
  assert.match(offline.label, /网络超时/);

  const retrying = resolveComposerRuntimeStatus({
    ...baseInput(),
    retryInfo: { attempt: 2, maxAttempts: 3, errorMessage: "429 rate limit" },
  });
  assert.equal(retrying.kind, "retrying");
  assert.equal(retrying.spin, true);
  assert.equal(retrying.detail, "429 rate limit");

  const compacting = resolveComposerRuntimeStatus({
    ...baseInput(),
    isCompacting: true,
    canAbortCompaction: true,
  });
  assert.equal(compacting.kind, "compacting");
  assert.equal(compacting.actionId, "abort-compaction");

  const queueLoading = resolveComposerRuntimeStatus({
    ...baseInput(),
    queueSyncStatus: "loading",
  });
  assert.equal(queueLoading.kind, "queue-sync");
  assert.equal(queueLoading.spin, true);

  const queueError = resolveComposerRuntimeStatus({
    ...baseInput(),
    queueSyncStatus: "error",
  });
  assert.equal(queueError.kind, "queue-sync");
  assert.equal(queueError.tone, "warning");

  const modelSwitching = resolveComposerRuntimeStatus({
    ...baseInput(),
    modelSwitching: true,
  });
  assert.equal(modelSwitching.kind, "model-switching");
  assert.equal(modelSwitching.spin, true);

  // Routine running states & live speed stay above the composer and must not occupy the bottom bar.
  for (const runningCase of [
    { agentRunning: true, agentPhase: { kind: "stopping" } },
    { agentRunning: true, agentPhase: { kind: "running_tools" } },
    { bashRunning: true, agentPhase: { kind: "running_command" } },
    { agentRunning: true, agentPhase: { kind: "waiting_followup" } },
    { agentRunning: true, agentPhase: { kind: "waiting_model" } },
    { agentRunning: true, isStreaming: true, liveTurnSpeedTps: 48.26 },
    { agentRunning: true },
  ]) {
    assert.equal(
      resolveComposerRuntimeStatus({
        ...baseInput(),
        ...runningCase,
      }),
      null,
    );
  }

  const waiting = resolveComposerRuntimeStatus({
    ...baseInput(),
    agentRunning: true,
    extensionUiWaiting: true,
  });
  assert.equal(waiting.kind, "waiting-input");
  assert.equal(waiting.pulse, true);
});

test("selectInlineStatusBarNotice routes lightweight single-line notices while leaving errors/recovery to NoticeShelf", () => {
  assert.equal(isInlineStatusBarNotice({ message: "已切换到 DeepSeek", type: "info" }), true);
  assert.equal(isInlineStatusBarNotice({ message: "检查点已保存", type: "success" }), true);
  assert.equal(isInlineStatusBarNotice({ message: "[MCP] Could not connect", type: "warning" }), true);
  assert.equal(isInlineStatusBarNotice({ message: "401 Unauthorized", type: "error" }), false);
  assert.equal(isInlineStatusBarNotice({ message: "请检查网络", type: "warning", recovery: "connection" }), false);
  assert.equal(isInlineStatusBarNotice({ message: "第一行\n第二行", type: "info" }), false);
  assert.equal(isInlineStatusBarNotice({ message: "extension ctx is stale", type: "error" }), false);

  const selected = selectInlineStatusBarNotice([
    { id: "n1", message: "后台同步完成", type: "success" },
    { id: "n2", message: "API 密钥失效", type: "error" },
    { id: "n3", message: "已切换至快速模式", type: "info", count: 2 },
  ]);
  assert.deepEqual(selected, {
    id: "n3",
    message: "已切换至快速模式",
    tone: "info",
    count: 2,
    extraCount: 1,
    exiting: undefined,
  });
});

test("ExtensionStatusBar temporarily replaces extension status line with sync/notice content and restores it when cleared", () => {
  const syncHtml = renderStatusBar({
    statuses: [],
    widgets: [],
    renderSlot: true,
    runtimeStatus: {
      kind: "syncing",
      tone: "syncing",
      label: "正在同步最新内容…",
      spin: true,
      syncAttr: "syncing",
    },
  });
  assert.match(syncHtml, /chat-composer-status-slot has-runtime-status/);
  assert.match(syncHtml, /data-session-sync-status="syncing"/);
  assert.match(syncHtml, /composer-status-spinner/);
  assert.match(syncHtml, /正在同步最新内容/);
  assert.doesNotMatch(syncHtml, /extension-status-shelf/);

  // Slot switching: runtimeStatus + inlineNotice temporarily replace LSP status line (no side-by-side crowding).
  const replacedHtml = renderStatusBar({
    statuses: [{ key: "lsp", text: "LSP (auto-off)" }],
    widgets: [],
    runtimeStatus: {
      kind: "syncing",
      tone: "syncing",
      label: "正在同步最新内容…",
      spin: true,
      syncAttr: "syncing",
    },
    inlineNotice: {
      id: "notice-1",
      message: "已保存检查点",
      tone: "success",
      count: 2,
    },
    onDismissNotice() {},
  });
  assert.match(replacedHtml, /chat-composer-status-slot has-runtime-status/);
  assert.match(replacedHtml, /正在同步最新内容/);
  assert.match(replacedHtml, /已保存检查点/);
  assert.match(replacedHtml, /×2/);
  assert.doesNotMatch(replacedHtml, /LSP \(auto-off\)/);
  assert.doesNotMatch(replacedHtml, /extension-status-line/);

  // Lightweight inlineNotice alone also temporarily replaces LSP status line.
  const noticeOnlyHtml = renderStatusBar({
    statuses: [{ key: "lsp", text: "LSP (auto-off)" }],
    widgets: [],
    runtimeStatus: null,
    inlineNotice: {
      id: "notice-2",
      message: "已切换到 DeepSeek",
      tone: "info",
    },
    onDismissNotice() {},
  });
  assert.match(noticeOnlyHtml, /chat-composer-status-slot has-runtime-status/);
  assert.match(noticeOnlyHtml, /已切换到 DeepSeek/);
  assert.doesNotMatch(noticeOnlyHtml, /LSP \(auto-off\)/);
  assert.doesNotMatch(noticeOnlyHtml, /extension-status-line/);

  // Once runtimeStatus and inlineNotice clear, regular extension status line automatically returns.
  const restoredHtml = renderStatusBar({
    statuses: [{ key: "lsp", text: "LSP (auto-off)" }],
    widgets: [],
    runtimeStatus: null,
    inlineNotice: null,
  });
  assert.match(restoredHtml, /extension-status-shelf has-status/);
  assert.match(restoredHtml, /extension-status-line/);
  assert.match(restoredHtml, /LSP \(auto-off\)/);
  assert.doesNotMatch(restoredHtml, /has-runtime-status/);

  // When widgets exist, widgets remain rendered while runtimeStatus still hides the regular status line.
  const withWidgetsHtml = renderStatusBar({
    statuses: [{ key: "lsp", text: "LSP (auto-off)" }],
    widgets: [{ key: "usage", lines: ["42%"], placement: "aboveEditor" }],
    runtimeStatus: {
      kind: "compacting",
      tone: "syncing",
      label: "正在压缩上下文…",
      spin: true,
    },
  });
  assert.match(withWidgetsHtml, /extension-status-shelf has-widgets has-runtime-status/);
  assert.match(withWidgetsHtml, /extension-widget-triggers/);
  assert.match(withWidgetsHtml, /正在压缩上下文/);
  assert.doesNotMatch(withWidgetsHtml, /LSP \(auto-off\)/);
  assert.doesNotMatch(withWidgetsHtml, /extension-status-line/);

  const offlineHtml = renderStatusBar({
    statuses: [],
    widgets: [],
    runtimeStatus: {
      kind: "offline-error",
      tone: "warning",
      label: "会话同步失败，已保留缓存内容：网络超时",
      syncAttr: "error",
      actionLabel: "重试",
      actionId: "retry-sync",
    },
    onRuntimeAction() {},
  });
  assert.match(offlineHtml, /role="alert"/);
  assert.match(offlineHtml, /data-composer-status-action="retry-sync"/);
  assert.match(offlineHtml, />重试</);
});

test("ExtensionStatusBar filters stale Elapsed tps timer when isSessionRunning is false", () => {
  const statuses = [
    { key: "lsp", text: "LSP (auto-off)" },
    { key: "tps", text: "\x1b[2mElapsed 18.4s\x1b[0m" },
  ];

  // Defaults to isSessionRunning = true for backward compatibility.
  const defaultHtml = renderStatusBar({ statuses });
  assert.match(defaultHtml, /LSP \(auto-off\)/);
  assert.match(defaultHtml, /Elapsed 18\.4s/);

  const runningHtml = renderStatusBar({ statuses, isSessionRunning: true });
  assert.match(runningHtml, /LSP \(auto-off\)/);
  assert.match(runningHtml, /Elapsed 18\.4s/);

  const idleHtml = renderStatusBar({ statuses, isSessionRunning: false });
  assert.match(idleHtml, /LSP \(auto-off\)/);
  assert.doesNotMatch(idleHtml, /Elapsed 18\.4s/);

  // When stale Elapsed is the only status and session is idle, render empty slot (or null).
  const onlyElapsedSlotHtml = renderStatusBar({
    statuses: [{ key: "tps", text: "  elapsed 00:42" }],
    isSessionRunning: false,
    renderSlot: true,
  });
  assert.match(onlyElapsedSlotHtml, /chat-composer-status-slot/);
  assert.doesNotMatch(onlyElapsedSlotHtml, /extension-status-line|elapsed/i);

  assert.equal(
    renderStatusBar({
      statuses: [{ key: "tps", text: "Elapsed 5.1s" }],
      isSessionRunning: false,
      renderSlot: false,
    }),
    "",
  );

  // Non-Elapsed tps metrics remain visible when idle.
  const nonElapsedTpsHtml = renderStatusBar({
    statuses: [{ key: "tps", text: "36.2 tok/s" }],
    isSessionRunning: false,
  });
  assert.match(nonElapsedTpsHtml, /36\.2 tok\/s/);
});

test("NoticeShelf suppresses inline-handled notices only when inlineStatusBarHandled is true", () => {
  const notices = [
    { id: "info-1", type: "info", message: "已切换模型" },
    { id: "err-1", type: "error", message: "连接失败 502", recovery: "connection" },
  ];
  const handledHtml = renderToStaticMarkup(
    React.createElement(NoticeShelf, {
      notices,
      inlineStatusBarHandled: true,
      onDismiss() {},
    }),
  );
  assert.doesNotMatch(handledHtml, /已切换模型/);
  assert.match(handledHtml, /连接失败 502/);

  const defaultHtml = renderToStaticMarkup(
    React.createElement(NoticeShelf, {
      notices,
      onDismiss() {},
    }),
  );
  assert.match(defaultHtml, /已切换模型/);
  assert.match(defaultHtml, /连接失败 502/);
});

test("ChatWindow and enhancements.css no longer render fixed floating sync overlay over the composer", async () => {
  const chatWindow = await readFile(new URL("../components/ChatWindow.tsx", import.meta.url), "utf8");
  const enhCss = await readFile(new URL("../app/enhancements.css", import.meta.url), "utf8");
  assert.doesNotMatch(chatWindow, /<HistorySyncCapsule/);
  assert.match(chatWindow, /runtimeStatus={composerRuntimeStatus}/);
  assert.match(chatWindow, /inlineNotice={composerInlineNotice}/);
  assert.doesNotMatch(enhCss, /[data-session-sync-status="syncing"]s*{[sS]*?position:s*fixed/);
});
