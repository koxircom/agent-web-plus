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
  selectInlineStatusBarNotice,
} = await jiti.import("../lib/composer-status-bar.ts");
const { ExtensionStatusBar } = await jiti.import("../components/ExtensionStatusBar.tsx");
const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");
const { zhCNLocale } = await jiti.import("../lib/i18n/messages/zh-CN.ts");
const {
  MAX_INLINE_QUEUE_ACTIONS,
  isRunningQueueRow,
  resolveQueueRowActions,
  splitQueueRowActions,
} = await jiti.import("../lib/composer-queue-actions.ts");
const { selectVisibleRetainedSubmissions } = await jiti.import("../lib/composer-queue-identity.ts");
const { ComposerQueue } = await jiti.import("../components/ComposerQueue.tsx");
const { NativeLiveStopwatch } = await jiti.import("../components/NativeLiveStopwatch.tsx");
const { NativeTurnDuration } = await jiti.import("../components/NativeTurnDuration.tsx");

const zhMessages = zhCNLocale.messages;
const t = (key, params = {}) => {
  let msg = zhMessages[key] ?? key;
  for (const [k, v] of Object.entries(params)) {
    msg = msg.replace(`{${k}}`, String(v));
  }
  return msg;
};

const baseStatusInput = () => ({
  historySyncing: false,
  showHistorySync: false,
  messageCount: 4,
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

test("status bar hides routine running/speed states and keeps only sync/transient system states + lightweight notices", () => {
  assert.equal(resolveComposerRuntimeStatus(baseStatusInput()), null);

  // Routine running / streaming / speed / tool / bash / stopping states must NOT occupy the bottom bar
  for (const overrides of [
    { agentRunning: true },
    { bashRunning: true },
    { agentRunning: true, isStreaming: true, liveTurnSpeedTps: 62.8 },
    { agentRunning: true, agentPhase: { kind: "stopping" } },
    { agentRunning: true, agentPhase: { kind: "running_tools" } },
    { agentRunning: true, agentPhase: { kind: "running_command" } },
    { agentRunning: true, agentPhase: { kind: "waiting_followup" } },
    { agentRunning: true, agentPhase: { kind: "waiting_model" } },
  ]) {
    assert.equal(
      resolveComposerRuntimeStatus({ ...baseStatusInput(), ...overrides }),
      null,
      `expected null runtime status for ${JSON.stringify(overrides)}`,
    );
  }

  // Sync / transient system states remain supported
  assert.equal(
    resolveComposerRuntimeStatus({ ...baseStatusInput(), sustainedOfflineError: "offline", displayLoadError: "离线" })?.kind,
    "offline-error",
  );
  assert.equal(
    resolveComposerRuntimeStatus({ ...baseStatusInput(), historySyncing: true, showHistorySync: true })?.kind,
    "syncing",
  );
  assert.equal(
    resolveComposerRuntimeStatus({ ...baseStatusInput(), retryInfo: { attempt: 1, maxAttempts: 3, errorMessage: "429" } })?.kind,
    "retrying",
  );
  assert.equal(
    resolveComposerRuntimeStatus({ ...baseStatusInput(), isCompacting: true })?.kind,
    "compacting",
  );
  assert.equal(
    resolveComposerRuntimeStatus({ ...baseStatusInput(), queueSyncStatus: "loading" })?.kind,
    "queue-sync",
  );
  assert.equal(
    resolveComposerRuntimeStatus({ ...baseStatusInput(), modelSwitching: true })?.kind,
    "model-switching",
  );
  assert.equal(
    resolveComposerRuntimeStatus({ ...baseStatusInput(), extensionUiWaiting: true })?.kind,
    "waiting-input",
  );

  // Lightweight inline notice still routes to the bottom bar
  const notice = selectInlineStatusBarNotice([
    { id: "n-info", message: "已切换模型", type: "info" },
    { id: "n-err", message: "500 Internal Error", type: "error" },
  ]);
  assert.equal(notice?.id, "n-info");
  assert.equal(notice?.message, "已切换模型");
});

test("sync status or lightweight notice temporarily replaces LSP row and restores LSP once cleared", () => {
  const lspStatuses = [{ key: "lsp", text: "LSP (auto-off)" }];

  // 1. Sync status replaces LSP row
  const syncingHtml = renderStatusBar({
    statuses: lspStatuses,
    widgets: [],
    runtimeStatus: {
      kind: "syncing",
      tone: "syncing",
      label: "正在同步最新内容…",
      spin: true,
      syncAttr: "syncing",
    },
  });
  assert.match(syncingHtml, /正在同步最新内容/);
  assert.doesNotMatch(syncingHtml, /LSP \(auto-off\)/);
  assert.doesNotMatch(syncingHtml, /extension-status-line/);

  // 2. Lightweight notice alone replaces LSP row
  const noticeHtml = renderStatusBar({
    statuses: lspStatuses,
    widgets: [],
    inlineNotice: {
      id: "notice-1",
      message: "检查点已保存",
      tone: "success",
    },
    onDismissNotice() {},
  });
  assert.match(noticeHtml, /检查点已保存/);
  assert.doesNotMatch(noticeHtml, /LSP \(auto-off\)/);
  assert.doesNotMatch(noticeHtml, /extension-status-line/);

  // 3. Once sync status and notice clear, LSP row is restored automatically
  const restoredHtml = renderStatusBar({
    statuses: lspStatuses,
    widgets: [],
    runtimeStatus: null,
    inlineNotice: null,
  });
  assert.match(restoredHtml, /extension-status-line/);
  assert.match(restoredHtml, /LSP \(auto-off\)/);
});

test("isSessionRunning={false} filters stale Elapsed timer while preserving LSP and active-session timers", () => {
  const statuses = [
    { key: "lsp", text: "LSP (auto-off)" },
    { key: "tps", text: "\x1b[2mElapsed 12.4s\x1b[0m" },
  ];

  const idleHtml = renderStatusBar({
    statuses,
    widgets: [],
    isSessionRunning: false,
  });
  assert.match(idleHtml, /LSP \(auto-off\)/);
  assert.doesNotMatch(idleHtml, /Elapsed 12\.4s/);

  const runningHtml = renderStatusBar({
    statuses,
    widgets: [],
    isSessionRunning: true,
  });
  assert.match(runningHtml, /LSP \(auto-off\)/);
  assert.match(runningHtml, /Elapsed 12\.4s/);
});

test("follow-up row renders 3 icon-only inline actions (promote/undo/delete) with hover tooltips and no overflow menu", () => {
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "v1531-followup",
    isStreaming: true,
    queuedMessages: {
      steering: [],
      followUp: ["等待后续执行的任务"],
      queueTokens: { steering: [], followUp: ["tok-fu-1"] },
      requestIds: { steering: [], followUp: ["req-fu-1"] },
    },
  }));
  // Pure icon-only buttons: no persistent inline label text, no native title attr, hover tooltip via data-tooltip
  assert.match(html, /<button[^>]*class="pi-enh-queue-promote"[^>]*data-tooltip="引导"[^>]*><svg[^>]*data-queue-icon="promote"[\s\S]*?<\/svg><\/button>/);
  assert.match(html, /<button[^>]*class="pi-enh-queue-undo"[^>]*data-tooltip="撤销"[^>]*><svg[^>]*data-queue-icon="undo"[\s\S]*?<\/svg><\/button>/);
  assert.match(html, /<button[^>]*class="pi-enh-queue-delete"[^>]*data-tooltip="删除"[^>]*><svg[^>]*data-queue-icon="delete"[\s\S]*?<\/svg><\/button>/);
  assert.doesNotMatch(html, />引导<|>撤销<|>删除</);
  assert.doesNotMatch(html, /<button[^>]*class="pi-enh-queue-(?:promote|undo|delete|send-now|stop)"[^>]*\stitle="/);
  assert.doesNotMatch(html, /pi-enh-queue-more/);
  // Promote uses clean right arrow; undo uses curved back arrow (never pencil icon)
  assert.match(html, /M5 12h14/);
  assert.match(html, /M9 14 4 9l5-5/);
  assert.doesNotMatch(html, /data-queue-icon="edit"/);
  assert.doesNotMatch(html, /m15 4 5 5/);
});

test("steer row renders 2 icon-only inline actions (undo/delete) without promote or overflow menu", () => {
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "v1531-steer",
    isStreaming: true,
    queuedMessages: {
      steering: ["插入引导消息"],
      followUp: [],
    },
  }));
  assert.match(html, /<button[^>]*class="pi-enh-queue-undo"[^>]*data-tooltip="撤销"[^>]*><svg[^>]*data-queue-icon="undo"[\s\S]*?<\/svg><\/button>/);
  assert.match(html, /<button[^>]*class="pi-enh-queue-delete"[^>]*data-tooltip="删除"[^>]*><svg[^>]*data-queue-icon="delete"[\s\S]*?<\/svg><\/button>/);
  assert.doesNotMatch(html, /pi-enh-queue-promote|>引导<|>撤销<|>删除</);
  assert.doesNotMatch(html, /pi-enh-queue-more/);
});

test("idle stranded row displays 待发送 badge and 3 icon-only inline actions (send-now/undo/delete) without overflow", () => {
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "v1531-idle",
    isStreaming: false,
    onSendNow: () => {},
    queuedMessages: {
      steering: [],
      followUp: ["空闲滞留待发消息"],
    },
  }));
  assert.match(html, /class="pi-enh-queue-idle-badge"[^>]*>待发送</);
  assert.doesNotMatch(html, /pi-enh-queue-processing|等待 agent 处理中/);
  assert.match(html, /<button[^>]*class="pi-enh-queue-send-now"[^>]*data-tooltip="立即发送"[^>]*><svg[^>]*data-queue-icon="send"[\s\S]*?<\/svg><\/button>/);
  assert.match(html, /M5 12h14/);
  assert.match(html, /<button[^>]*class="pi-enh-queue-undo"[^>]*data-tooltip="撤销"[^>]*><svg[^>]*data-queue-icon="undo"[\s\S]*?<\/svg><\/button>/);
  assert.match(html, /<button[^>]*class="pi-enh-queue-delete"[^>]*data-tooltip="删除"[^>]*><svg[^>]*data-queue-icon="delete"[\s\S]*?<\/svg><\/button>/);
  assert.doesNotMatch(html, />立即发送<|>撤销<|>删除</);
  assert.doesNotMatch(html, /pi-enh-queue-more|pi-enh-queue-promote/);
});

test("running row exposes only icon-only stop action with hover tooltip and renders non-clickable text", () => {
  assert.equal(isRunningQueueRow({ deliveryStatus: "running" }), true);
  assert.equal(isRunningQueueRow({ deliveryStatus: "executing" }), true);
  assert.equal(isRunningQueueRow({ backupStatus: "in_progress" }), true);

  const actions = resolveQueueRowActions({ kind: "follow-up", isStreaming: true, deliveryStatus: "running" });
  assert.deepEqual(actions.map((a) => a.id), ["stop"]);
  assert.deepEqual(splitQueueRowActions(actions).overflow, []);

  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "v1531-running",
    isStreaming: true,
    onStop: () => {},
    queuedMessages: {
      steering: ["正在执行中的消息"],
      followUp: [],
      deliveryStates: [{ status: "running" }],
    },
  }));
  assert.match(html, /<button[^>]*class="pi-enh-queue-stop"[^>]*data-tooltip="停止"[^>]*><svg[^>]*data-queue-icon="stop"[\s\S]*?<\/svg><\/button>/);
  assert.doesNotMatch(html, />停止</);
  assert.match(html, /<span class="pi-enh-queue-text"/);
  assert.doesNotMatch(html, /<button[^>]*class="pi-enh-queue-text"/);
  assert.doesNotMatch(html, /pi-enh-queue-undo|pi-enh-queue-delete|pi-enh-queue-promote|pi-enh-queue-more/);
});

test("live stopwatch and turn duration render monochrome SVG stopwatch icon instead of colored emoji", () => {
  const liveHtml = renderToStaticMarkup(React.createElement(NativeLiveStopwatch, {
    timing: { taskId: "v1532-live", startedAt: 1000 },
  }));
  assert.match(liveHtml, /data-pi-stopwatch-icon="true"/);
  assert.match(liveHtml, /stroke="currentColor"/);
  assert.doesNotMatch(liveHtml, /⏱/);

  const turnHtml = renderToStaticMarkup(React.createElement(NativeTurnDuration, {
    metric: { totalSec: 6, approximate: false, toolCounts: {} },
  }));
  assert.match(turnHtml, /data-pi-stopwatch-icon="true"/);
  assert.doesNotMatch(turnHtml, /⏱/);
});

test("splitQueueRowActions splits overflow cleanly only when actions exceed MAX_INLINE_QUEUE_ACTIONS (3)", () => {
  assert.equal(MAX_INLINE_QUEUE_ACTIONS, 3);
  assert.deepEqual(splitQueueRowActions(["a", "b", "c"]), {
    inline: ["a", "b", "c"],
    overflow: [],
  });
  assert.deepEqual(splitQueueRowActions(["promote", "send-now", "undo", "delete"]), {
    inline: ["promote", "send-now"],
    overflow: ["undo", "delete"],
  });
  assert.deepEqual(splitQueueRowActions(["a", "b", "c", "d", "e"], 3), {
    inline: ["a", "b"],
    overflow: ["c", "d", "e"],
  });
});

test("delivered retained backups without requestId auto-reconcile by normalized text + time window", () => {
  const sid = "v1531-reconcile";
  const deliveredBackup = {
    requestId: "req-no-server-id",
    sessionId: sid,
    message: "注意是正品\r\n请核对批次",
    streamingBehavior: "followUp",
    status: "accepted",
    createdAt: 100_000,
  };
  const tooOldHistoryBackup = {
    requestId: "req-newer-same-text",
    sessionId: sid,
    message: "重复指令",
    streamingBehavior: "steer",
    status: "sending",
    createdAt: 200_000,
  };

  const remaining = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [deliveredBackup, tooOldHistoryBackup],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [
      { text: " 注意是正品\n请核对批次 ", timestamp: 95_000 }, // within -5000ms skew window
      { text: "重复指令", timestamp: 194_999 }, // outside -5000ms window -> must remain visible
    ],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(remaining.map((r) => r.requestId), ["req-newer-same-text"]);

  // 1:1 consumption: sending two identical short prompts within 2s must NOT over-reconcile the 2nd pending row
  const dupVisible = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [
      {
        requestId: "req-dup-1",
        sessionId: sid,
        message: "继续",
        streamingBehavior: "followUp",
        status: "accepted",
        createdAt: 1000,
      },
      {
        requestId: "req-dup-2",
        sessionId: sid,
        message: "继续",
        streamingBehavior: "followUp",
        status: "sending",
        createdAt: 3000,
      },
    ],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "继续", timestamp: 1050 }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(dupVisible.map((r) => r.requestId), ["req-dup-2"]);

  // Normal (non-queued) "继续" already answered (hasAssistantReplyAfter: true) at T=1000 must NOT swallow a new queued "继续" at T=3000
  const afterNormalReply = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [
      {
        requestId: "req-queued-after-normal",
        sessionId: sid,
        message: "继续",
        streamingBehavior: "followUp",
        status: "accepted",
        createdAt: 3000,
      },
    ],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "继续", timestamp: 1000, hasAssistantReplyAfter: true }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(afterNormalReply.map((r) => r.requestId), ["req-queued-after-normal"]);

  // Queued first (createdAt=3000), then delivered (timestamp=3400) & answered (hasAssistantReplyAfter: true) still auto-reconciles
  const queuedThenAnswered = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [
      {
        requestId: "req-queued-then-answered",
        sessionId: sid,
        message: "注意是正品",
        streamingBehavior: "followUp",
        status: "accepted",
        createdAt: 3000,
      },
    ],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "注意是正品", timestamp: 3400, hasAssistantReplyAfter: true }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(queuedThenAnswered, []);

  // Cross-host clock skew (browser +1s ahead of NAS): Stage A (unanswered) -> Stage B (hasAssistantReplyAfter: true) must NOT resurrect ghost row when clientObservedAt is recorded
  const skewBackup = {
    requestId: "req-clock-skew-1",
    sessionId: sid,
    message: "跨机时钟偏斜消息",
    streamingBehavior: "followUp",
    status: "accepted",
    createdAt: 10_000,
  };
  const stageA = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [skewBackup],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "跨机时钟偏斜消息", timestamp: 9_100, clientObservedAt: 10_100, hasAssistantReplyAfter: false }],
    optimistic: [],
    isRecalled: () => false,
  });
  const stageB = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [skewBackup],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "跨机时钟偏斜消息", timestamp: 9_100, clientObservedAt: 10_100, hasAssistantReplyAfter: true }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(stageA, []);
  assert.deepEqual(stageB, []);

  // SSR render of ComposerQueue hides delivered backup completely (panel hidden, zero rows)
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: sid,
    isStreaming: false,
    queuedMessages: { steering: [], followUp: [] },
    retainedSubmissions: [deliveredBackup],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "注意是正品\n请核对批次", timestamp: 100_200 }],
  }));
  assert.match(html, /\bhidden=""/);
  assert.doesNotMatch(html, /pi-enh-queue-row|data-retained-request-id|注意是正品/);
});

test("ChatWindow, ChatInput, chat-input-types wiring and SemVer release metadata stay aligned", async () => {
  const [chatWindow, chatInput, chatInputTypes, composerQueue, topbarIndicators, pkgRaw, manifestRaw, changelog] = await Promise.all([
    readFile(new URL("../components/ChatWindow.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/ChatInput.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/chat-input/chat-input-types.ts", import.meta.url), "utf8"),
    readFile(new URL("../components/ComposerQueue.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/app-shell/TopbarLiveWorkIndicators.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../enhancements/modules/manifest.json", import.meta.url), "utf8"),
    readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8"),
  ]);

  // ChatWindow passes isSessionRunning to both ExtensionStatusBar instances
  assert.match(chatWindow, /const isSessionRunning = Boolean\(agentRunning \|\| bashRunning \|\| streamState\.isStreaming\);/);
  const statusBarRunningProps = chatWindow.match(/isSessionRunning=\{isSessionRunning\}/g) ?? [];
  assert.equal(statusBarRunningProps.length, 2);

  // ChatWindow extracts deliveredUserMessages with structural ref stabilization, hasAssistantReplyAfter & clientObservedAt
  assert.match(chatWindow, /const userMessageObservedAtRef = useRef</);
  assert.match(chatWindow, /const deliveredUserMessagesRef = useRef<DeliveredUserMessage\[\]>\(\[\]\);/);
  assert.match(chatWindow, /const deliveredUserMessages = useMemo<DeliveredUserMessage\[\]>/);
  assert.match(chatWindow, /hasAssistantReplyAfter:\s*i < lastAssistantIdx/);
  assert.match(chatWindow, /clientObservedAt,/);
  assert.match(chatWindow, /typeof msg\.content === "string"/);
  assert.match(chatWindow, /Array\.isArray\(msg\.content\)/);
  assert.match(chatWindow, /deliveredUserMessages=\{deliveredUserMessages\}/);
  assert.match(chatWindow, /onSendNow=\{handleSendQueuedNow\}/);

  // TopbarLiveWorkIndicators uses real .ag-topbar-bar selector and MutationObserver guard against sibling shift
  assert.match(topbarIndicators, /\.ag-topbar-bar/);
  assert.doesNotMatch(topbarIndicators, /\.app-topbar/);
  assert.match(topbarIndicators, /typeof MutationObserver === "function"/);

  // Delete confirmation state suppresses redundant hover tooltip in ComposerQueue
  assert.match(composerQueue, /const deleteTip = confirming \? undefined : action\.label;/);
  assert.match(composerQueue, /data-tooltip=\{deleteTip\}/);
  assert.match(composerQueue, /\.\.\.\(deleteTip \? tooltipHandlers\(deleteTip\) : \{\}\)/);

  // ChatInput & chat-input-types declare and forward props to LazyComposerQueue with full optimistic/reconciled guard
  assert.match(chatInputTypes, /deliveredUserMessages\?: ReadonlyArray<DeliveredUserMessage>;/);
  assert.match(chatInputTypes, /onSendNow\?: \(text: string, images\?: ComposerQueueImageAttachment\[\]\) => void \| Promise<void>;/);
  assert.match(chatInput, /hasVisibleRetainedSubmissions[\s\S]*?nativeRequestIds:\s*nativeQueueRequestIds[\s\S]*?optimistic:\s*\[\][\s\S]*?isReconciled:\s*\(requestId\)\s*=>/);
  assert.match(chatInput, /<LazyComposerQueue[\s\S]*?isStreaming=\{isStreaming\}[\s\S]*?onStop=\{onAbort\}[\s\S]*?onSendNow=\{handleQueueSendNow\}[\s\S]*?deliveredUserMessages=\{deliveredUserMessages\}/);

  // SemVer metadata stays synchronized across all 4 release files (package.json, manifest.json, CHANGELOG.md, docs/releases/vX.Y.Z.md)
  const pkg = JSON.parse(pkgRaw);
  const manifest = JSON.parse(manifestRaw);
  assert.match(pkg.version, /^1\.53\.[1-9]\d*$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.edition, `koxir-standalone-${pkg.version}`);
  const escapedVersion = pkg.version.replace(/\./g, "\\.");
  assert.match(changelog, new RegExp(`^## \\[${escapedVersion}\\]`, "m"));
  const releaseNotes = await readFile(new URL(`../docs/releases/v${pkg.version}.md`, import.meta.url), "utf8");
  assert.match(releaseNotes, new RegExp(`^# Release v${escapedVersion}`, "m"));
});
