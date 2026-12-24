import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { ComposerQueue } = await jiti.import("./ComposerQueue.tsx");
const { addOptimisticSteer, removeOptimisticSteer } = await jiti.import("../lib/optimistic-steer-store.ts");
const { matchesOptimisticQueueIdentity, selectVisibleRetainedSubmissions } = await jiti.import("../lib/composer-queue-identity.ts");
const {
  MAX_INLINE_QUEUE_ACTIONS,
  isRunningQueueRow,
  resolveQueueRowActions,
  splitQueueRowActions,
} = await jiti.import("../lib/composer-queue-actions.ts");
const { recallPendingPrompt } = await jiti.import("../lib/composer-queue-client.ts");
const { queueBackupPresentation } = await jiti.import("../lib/queue-backup-presentation.ts");

test("streaming follow-up rows render icon-only promote/undo/delete with hover tooltips and zero inline text", () => {
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "s-ux",
    queuedMessages: { steering: [], followUp: ["排队任务"], queueTokens: { steering: [], followUp: ["tok-1"] }, requestIds: { steering: [], followUp: ["req-1"] } },
  }));
  assert.match(html, /class="pi-enh-queue-promote" aria-label="立即引导第 1 条排队消息" data-tooltip="引导"/);
  assert.match(html, /data-queue-icon="promote"/);
  assert.match(html, /M5 12h14/);
  assert.match(html, /pi-enh-queue-processing/);
  assert.match(html, /data-queue-processing="true"/);
  assert.match(html, /aria-label="已排队 · 本轮结束后发送（点 → 可提前引导）"/);
  assert.match(html, /data-status-glyph="running"/);
  assert.match(html, /class="pi-enh-queue-undo" aria-label="撤销第 1 条排队消息" data-tooltip="撤销"/);
  assert.match(html, /data-queue-icon="undo"/);
  assert.doesNotMatch(html, /m15 4 5 5/);
  assert.match(html, /class="pi-enh-queue-delete" aria-label="删除第 1 条排队消息" data-tooltip="删除"/);
  assert.doesNotMatch(html, /class="pi-enh-queue-(?:promote|undo|delete|send-now|stop)"[^>]*title=/);
  assert.doesNotMatch(html, /<span>(?:引导|撤销|立即发送|停止|删除)<\/span>/);
  assert.doesNotMatch(html, /pi-enh-queue-more/);
  const css = readFileSync(new URL("./ComposerQueue.css", import.meta.url), "utf8");
  assert.match(css, /\.pi-enh-queue-processing-dot[^}]*animation:\s*awp-queue-processing-pulse/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.pi-enh-queue-processing-dot\s*\{\s*animation:\s*none;/);
});

test("streaming steer rows show icon-only undo/delete inline without promote or overflow", () => {
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "s-steer",
    isStreaming: true,
    queuedMessages: { steering: ["立即插入任务"], followUp: [] },
  }));
  assert.doesNotMatch(html, /pi-enh-queue-promote|data-tooltip="引导"/);
  assert.match(html, /class="pi-enh-queue-undo"[^>]*data-tooltip="撤销"/);
  assert.match(html, /class="pi-enh-queue-delete"[^>]*data-tooltip="删除"/);
  assert.doesNotMatch(html, /<span>(?:引导|撤销|立即发送|停止|删除)<\/span>/);
  assert.doesNotMatch(html, /pi-enh-queue-more/);
});

test("running rows only expose icon-only stop action with tooltip and render non-clickable text", () => {
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "s-running",
    isStreaming: true,
    onStop: () => {},
    queuedMessages: {
      steering: ["正在执行中的消息"],
      followUp: [],
      deliveryStates: [{ status: "running" }],
    },
  }));
  assert.match(html, /class="pi-enh-queue-stop" aria-label="停止第 1 条正在执行的消息" data-tooltip="停止"/);
  assert.match(html, /data-queue-icon="stop"/);
  assert.doesNotMatch(html, /<span>停止<\/span>/);
  assert.match(html, /<span class="pi-enh-queue-text"/);
  assert.doesNotMatch(html, /<button[^>]*class="pi-enh-queue-text"/);
  assert.doesNotMatch(html, /pi-enh-queue-promote|pi-enh-queue-undo|pi-enh-queue-delete|pi-enh-queue-more/);
});

test("idle stranded rows replace processing dot with 待发送 badge and show icon-only send-now/undo/delete inline", () => {
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "s-idle",
    isStreaming: false,
    onSendNow: () => {},
    queuedMessages: { steering: [], followUp: ["会话空闲后的滞留消息"] },
  }));
  assert.doesNotMatch(html, /pi-enh-queue-processing|等待 agent 处理中/);
  assert.match(html, /class="pi-enh-queue-idle-badge"[^>]*>待发送</);
  assert.match(html, /class="pi-enh-queue-send-now" aria-label="立即发送第 1 条排队消息" data-tooltip="立即发送"/);
  assert.match(html, /data-queue-icon="send"/);
  assert.match(html, /M5 12h14/);
  assert.match(html, /class="pi-enh-queue-undo"[^>]*data-tooltip="撤销"/);
  assert.match(html, /class="pi-enh-queue-delete"[^>]*data-tooltip="删除"/);
  assert.doesNotMatch(html, /<span>(?:立即发送|撤销|引导|停止|删除)<\/span>/);
  assert.doesNotMatch(html, /pi-enh-queue-more|pi-enh-queue-promote/);
});

test("queue row action resolver and overflow splitter enforce <=3 inline rule and running isolation", () => {
  assert.equal(MAX_INLINE_QUEUE_ACTIONS, 3);
  assert.equal(isRunningQueueRow({ deliveryStatus: "running" }), true);
  assert.equal(isRunningQueueRow({ deliveryStatus: "executing" }), true);
  assert.equal(isRunningQueueRow({ backupStatus: "in_progress" }), true);
  assert.equal(isRunningQueueRow({ deliveryStatus: "queued", backupStatus: "accepted" }), false);

  const runningActions = resolveQueueRowActions({ kind: "follow-up", isStreaming: true, deliveryStatus: "running" });
  assert.deepEqual(runningActions.map((a) => a.id), ["stop"]);
  assert.deepEqual(splitQueueRowActions(runningActions).overflow, []);

  const followUpActions = resolveQueueRowActions({ kind: "follow-up", isStreaming: true });
  assert.deepEqual(followUpActions.map((a) => a.id), ["promote", "undo", "delete"]);
  assert.deepEqual(splitQueueRowActions(followUpActions).inline.map((a) => a.id), ["promote", "undo", "delete"]);
  assert.deepEqual(splitQueueRowActions(followUpActions).overflow, []);

  const steerActions = resolveQueueRowActions({ kind: "steer", isStreaming: true });
  assert.deepEqual(steerActions.map((a) => a.id), ["undo", "delete"]);
  assert.deepEqual(splitQueueRowActions(steerActions).overflow, []);

  const idleActions = resolveQueueRowActions({ kind: "follow-up", isStreaming: false });
  assert.deepEqual(idleActions.map((a) => a.id), ["send-now", "undo", "delete"]);
  assert.deepEqual(splitQueueRowActions(idleActions).overflow, []);

  const fourActions = ["promote", "send-now", "undo", "delete"];
  const split = splitQueueRowActions(fourActions, 3);
  assert.deepEqual(split.inline, ["promote", "send-now"]);
  assert.deepEqual(split.overflow, ["undo", "delete"]);
});

test("accepted/sending backup rows keep undo enabled, disable promote until bound, and hide waiting confirmation", () => {
  for (const status of ["accepted", "sending"]) {
    const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
      sessionId: "s-backup",
      queuedMessages: { steering: [], followUp: [] },
      retainedSubmissions: [{
        requestId: `req-${status}`,
        sessionId: "s-backup",
        message: "刚发送的后续消息",
        streamingBehavior: "followUp",
        status,
        createdAt: 1,
      }],
    }));
    assert.doesNotMatch(html, /等待队列确认|pi-enh-queue-more/);
    assert.match(html, /data-retained-request-id="req-/);
    assert.match(html, /pi-enh-queue-processing/);
    assert.match(html, /aria-label="已排队 · 本轮结束后发送（点 → 可提前引导）"/);
    assert.match(html, /class="pi-enh-queue-promote"[^>]*disabled/);
    assert.match(html, /class="pi-enh-queue-undo" aria-label="撤销第 1 条排队消息"/);
    assert.doesNotMatch(html, /class="pi-enh-queue-undo"[^>]*disabled/);
    assert.equal(queueBackupPresentation(status).label, "排队中");
  }
});

test("deliveredUserMessages 1:1 consumption prevents duplicate short messages sent within 2s from being swallowed", () => {
  const sid = "s-dup-short";
  // Case 1: Two identical "继续" queued 2s apart; only the 1st is delivered
  const row1 = {
    requestId: "req-cont-1",
    sessionId: sid,
    message: "继续",
    streamingBehavior: "followUp",
    status: "accepted",
    createdAt: 1000,
  };
  const row2 = {
    requestId: "req-cont-2",
    sessionId: sid,
    message: "继续",
    streamingBehavior: "followUp",
    status: "accepted",
    createdAt: 3000,
  };
  const visible1 = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [row1, row2],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "继续", timestamp: 1050 }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(visible1.map((r) => r.requestId), ["req-cont-2"]);

  // Case 2: 1st already matched by deliveredRequestIds, 2nd queued 2s later must stay visible
  const visible2 = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [row1, row2],
    nativeRequestIds: [],
    deliveredRequestIds: ["req-cont-1"],
    deliveredUserMessages: [{ text: "继续", timestamp: 1050 }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(visible2.map((r) => r.requestId), ["req-cont-2"]);

  // Case 3: Newly sending duplicate (status: "sending") is not swallowed by a replied message from 2s ago, a >3s older message, or a timeless message
  const rowSending = { ...row2, requestId: "req-cont-sending", status: "sending", createdAt: 5000 };
  const visible3 = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [rowSending],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [
      { text: "继续", timestamp: 3050, hasAssistantReplyAfter: true },
      { text: "继续", timestamp: 1500, hasAssistantReplyAfter: false },
      { text: "继续" },
    ],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(visible3.map((r) => r.requestId), ["req-cont-sending"]);
});

test("deliveredUserMessages auto-reconciles accepted/sending/uncertain/unconfirmed backups without requestId inside time window", () => {
  const sid = "s-delivered-text";
  const rows = [
    {
      requestId: "req-delivered-1",
      sessionId: sid,
      message: "注意是正品\r\n不要发错",
      streamingBehavior: "followUp",
      status: "accepted",
      createdAt: 10_000,
    },
    {
      requestId: "req-older-msg",
      sessionId: sid,
      message: "更早之前发过的同文消息",
      streamingBehavior: "followUp",
      status: "sending",
      createdAt: 20_000,
    },
    {
      requestId: "req-uncertain-delivered",
      sessionId: sid,
      message: "不确定状态但已送达项",
      streamingBehavior: "followUp",
      status: "uncertain",
      createdAt: 10_000,
    },
    {
      requestId: "req-uncertain-pending",
      sessionId: sid,
      message: "真正未送达的不确定项",
      streamingBehavior: "followUp",
      status: "uncertain",
      createdAt: 10_000,
    },
  ];
  const visible = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: rows,
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [
      { text: "  注意是正品\n不要发错 ", timestamp: 5_500 },
      { text: "更早之前发过的同文消息", timestamp: 14_999 },
      { text: "不确定状态但已送达项", timestamp: 12_000 },
    ],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(visible.map((r) => r.requestId), ["req-older-msg", "req-uncertain-pending"]);

  const visibleNoTimestamp = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [rows[0]],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "注意是正品\n不要发错" }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(visibleNoTimestamp, []);
});

test("promoted and steering rows stay visible in the queue tray (single source of truth) without fake chat bubbles", () => {
  const sid = "s-tray-single-source";
  const bridgeSrc = readFileSync(new URL("../hooks/useComposerQueueBridge.ts", import.meta.url), "utf8");
  assert.doesNotMatch(bridgeSrc, /addOptimisticSteer|markOptimisticSteerPromoted|removeOptimisticSteer/);
  assert.match(bridgeSrc, /promotedTokens/);

  const backup = {
    requestId: "req-promoted",
    sessionId: sid,
    message: "同一条排队消息",
    streamingBehavior: "steer",
    status: "accepted",
    createdAt: 1,
  };
  const other = { ...backup, requestId: "req-other", message: "另一条同文消息", streamingBehavior: "followUp" };
  addOptimisticSteer({ sessionId: sid, token: "tok-promoted", requestId: "req-promoted", text: "同一条排队消息", timestamp: 1 });
  try {
    // Even if legacy optimistic-steer-store has an entry, ComposerQueue keeps the authoritative steer row visible in tray
    // (and still deduplicates the matching retained backup via nativeRequestIds).
    const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
      sessionId: sid,
      isStreaming: true,
      isToolBusy: true,
      queuedMessages: {
        steering: ["同一条排队消息"],
        followUp: [],
        queueTokens: { steering: ["tok-promoted"], followUp: [] },
        requestIds: { steering: ["req-promoted"], followUp: [] },
      },
      retainedSubmissions: [backup, other],
    }));
    assert.match(html, /同一条排队消息/, "steer row must remain visible in queue tray");
    assert.match(html, /pi-enh-queue-steer-badge[^>]*>已引导</);
    assert.match(html, /data-queue-dot-kind="steer"/);
    assert.match(html, /data-tooltip="已加入引导队列 · 需等当前工具\/子任务结束后切入"/);
    assert.doesNotMatch(html, /data-retained-request-id="req-promoted"/, "nativeRequestIds still deduplicates matching backup");
    assert.match(html, /data-retained-request-id="req-other"/);
    assert.equal(matchesOptimisticQueueIdentity({ requestId: "a", text: "same" }, { requestId: "b", text: "same" }), false, "distinct same-text submissions stay visible");
  } finally {
    removeOptimisticSteer(sid, "tok-promoted");
  }
});

test("recallPendingPrompt restores server-confirmed original and never restores loaded turns", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init?.body ?? "{}");
      calls.push({ url: String(url), body });
      if (body.type === "recall_pending_prompt" && body.requestId === "req-undo") {
        return Response.json({
          success: true,
          data: {
            version: 2,
            recalled: true,
            status: "recalled",
            requestId: "req-undo",
            token: "req-undo",
            kind: "followUp",
            text: "可撤销内容",
            images: [{ data: "eA==", mimeType: "image/png" }],
          },
        });
      }
      if (body.type === "recall_pending_prompt" && body.requestId === "req-loaded") {
        return Response.json({
          success: true,
          data: { version: 2, recalled: false, status: "already_loaded", requestId: "req-loaded", reason: "消息已加载或完成，无法撤销" },
        });
      }
      throw new Error(`unexpected request ${body.type}`);
    };
    let restored = null;
    const ok = await recallPendingPrompt({
      sessionId: "s-client",
      requestId: "req-undo",
      onRestoreRecall: async (payload) => { restored = payload; return true; },
    });
    assert.equal(ok.recalled, true);
    assert.equal(calls[0].body.type, "recall_pending_prompt");
    assert.equal(calls[0].body.requestId, "req-undo");
    assert.equal(restored.entries[0].requestId, "req-undo");
    assert.equal(restored.entries[0].text, "可撤销内容");
    assert.deepEqual(restored.entries[0].images.map((img) => [img.data, img.mimeType]), [["eA==", "image/png"]]);

    let loadedRestore = false;
    const loaded = await recallPendingPrompt({
      sessionId: "s-client",
      requestId: "req-loaded",
      onRestoreRecall: async () => { loadedRestore = true; return true; },
    });
    assert.equal(loaded.recalled, false);
    assert.equal(loaded.status, "already_loaded");
    assert.equal(loadedRestore, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("reconciled optimistic steer requestId stays hidden from retained backups before deliveredRequestIds refreshes", async () => {
  const { reconcileOptimisticSteers, isOptimisticSteerReconciled } = await jiti.import("../lib/optimistic-steer-store.ts");
  const sid = "s-reconciled-dedupe";
  const reqId = "req-reconciled-1";
  addOptimisticSteer({ sessionId: sid, token: "tok-rec-1", requestId: reqId, text: "> **引用 [1]**: 排队原文", timestamp: 100 });
  const matched = reconcileOptimisticSteers(sid, [{ role: "user", content: "> **引用 [1]**: 排队原文", timestamp: 200 }]);
  assert.equal(matched, true);
  assert.equal(isOptimisticSteerReconciled(sid, reqId), true);
  const visible = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [{
      requestId: reqId,
      sessionId: sid,
      message: "> **引用 [1]**: 排队原文",
      streamingBehavior: "steer",
      status: "accepted",
      createdAt: 100,
    }],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    optimistic: [],
    isRecalled: () => false,
    isReconciled: (id) => isOptimisticSteerReconciled(sid, id),
  });
  assert.deepEqual(visible, []);
});

test("durable queue undo uses submissionOnly and never aborts the active conversation", () => {
  const workerSrc = readFileSync(new URL("../bin/awp-durable-worker.mjs", import.meta.url), "utf8");
  assert.match(workerSrc, /const submissionOnly = body\.submissionOnly === true;/);
  assert.match(workerSrc, /results\.aborted = results\.aborted \|\| results\.submissionResult === "aborted";/);
  assert.match(workerSrc, /if \(!submissionOnly && \(targetSessionId \|\|/);
  const wrapperSrc = readFileSync(new URL("../lib/rpc-manager/AgentSessionWrapper.ts", import.meta.url), "utf8");
  assert.match(wrapperSrc, /submissionOnly: true,/);
  assert.match(wrapperSrc, /if \(!submission \|\| !submission\.ok\)/);
  assert.match(wrapperSrc, /aborted\.submissionResult !== "aborted"/);
  const queueSrc = readFileSync(new URL("./ComposerQueue.tsx", import.meta.url), "utf8");
  assert.match(queueSrc, /isOptimisticSteerReconciled\(sessionId, requestId\)/);
  assert.match(queueSrc, /markQueueIdentityRecalled\(sessionId, null, backup\.requestId\)/);
});

test("normal sent message followed by same-text queued row within 5s is NOT mis-reconciled once assistant replied", () => {
  const sid = "s-repeat-normal-then-queue";
  const queuedRow = {
    requestId: "req-queued-2",
    sessionId: sid,
    message: "继续",
    streamingBehavior: "followUp",
    status: "accepted",
    createdAt: 3000,
  };
  // Case 1: T=1000 normal send "继续" already has assistant reply; T=3000 queued "继续" must stay visible.
  const visibleAfterNormal = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [queuedRow],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "继续", timestamp: 1000, hasAssistantReplyAfter: true }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(
    visibleAfterNormal.map((r) => r.requestId),
    ["req-queued-2"],
    "replied prior turn at T=1000 must not swallow newly queued row at T=3000",
  );

  // Case 2: historical timeless user message with assistant reply must NEVER swallow new queued row.
  const visibleWithTimelessHistory = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [queuedRow],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "继续", hasAssistantReplyAfter: true }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(
    visibleWithTimelessHistory.map((r) => r.requestId),
    ["req-queued-2"],
    "timeless replied historical message must never swallow accepted queued row",
  );

  // Case 3: queued first (T=10000), persisted later (T=15000) and answered (session 01a29851 pattern) -> auto-reconciles!
  const session01aRow = {
    requestId: "req-01a29851",
    sessionId: sid,
    message: "注意是正品",
    streamingBehavior: "followUp",
    status: "accepted",
    createdAt: 10000,
  };
  const visible01a = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [session01aRow],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "注意是正品", timestamp: 15000, hasAssistantReplyAfter: true }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(visible01a, [], "queued row delivered after createdAt and later answered must still reconcile");

  // Case 4: sending backup with 2500ms clock skew against unreplied tail user message still reconciles (3000ms skew window).
  const sendingSkewRow = {
    requestId: "req-sending-skew",
    sessionId: sid,
    message: "补发核对",
    streamingBehavior: "followUp",
    status: "sending",
    createdAt: 10000,
  };
  const visibleSendingSkew = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [sendingSkewRow],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [{ text: "补发核对", timestamp: 7500, hasAssistantReplyAfter: false }],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(visibleSendingSkew, [], "sending backup tolerates 2.5s client/NAS clock skew for unreplied tail message");
});

test("delete confirming pill suppresses redundant hover tooltip and tunes dark/light contrast", () => {
  const queueSrc = readFileSync(new URL("./ComposerQueue.tsx", import.meta.url), "utf8");
  const cssSrc = readFileSync(new URL("./ComposerQueue.css", import.meta.url), "utf8");
  assert.match(queueSrc, /const deleteTip = confirming \? undefined : action\.label;/);
  assert.match(queueSrc, /\{\.\.\.\(deleteTip \? tooltipHandlers\(deleteTip\) : \{\}\)\}/);
  assert.match(queueSrc, /if \(curr\.anchor\.classList\.contains\("pi-enh-queue-delete-confirming"\)\) return null;/);
  assert.match(cssSrc, /button\.pi-enh-queue-delete-confirming[^{]*\{[^}]*color: #f87171;/);
  assert.match(cssSrc, /:is\(\[data-theme="light"\], \[data-theme="mist"\], \[data-theme="rose"\]\)[^{]*button\.pi-enh-queue-delete-confirming[^{]*\{[^}]*color: #dc2626;/);
});

test("cross-host clock skew (client 1s ahead of NAS) never resurrects reconciled queued row when assistant reply arrives", async () => {
  const { markDeliveredTextReconciled, isDeliveredTextReconciled } = await jiti.import("../lib/composer-queue-identity.ts");
  const sid = "s-clock-skew-stage-ab";
  const queuedRow = {
    requestId: "req-skew-1",
    sessionId: sid,
    message: "继续",
    streamingBehavior: "followUp",
    status: "accepted",
    createdAt: 10_000,
  };

  // Stage A: NAS clock is 1s behind browser (timestamp: 9100), client observed live arrival at 10100, assistant not yet replied.
  const reconciledOutA = [];
  const stageA = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [queuedRow],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [
      { text: "继续", timestamp: 9_100, clientObservedAt: 10_100, hasAssistantReplyAfter: false },
    ],
    optimistic: [],
    isRecalled: () => false,
    reconciledOut: reconciledOutA,
  });
  assert.deepEqual(stageA, [], "Stage A reconciles delivered row");
  assert.deepEqual(reconciledOutA, ["req-skew-1"]);

  // Stage B (with clientObservedAt): assistant starts replying (hasAssistantReplyAfter flips to true) -> MUST stay hidden!
  const stageB = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [queuedRow],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [
      { text: "继续", timestamp: 9_100, clientObservedAt: 10_100, hasAssistantReplyAfter: true },
    ],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(stageB, [], "Stage B must NEVER resurrect row when clientObservedAt >= createdAt - 500");

  // Stage B fallback (even without clientObservedAt, monotonic lock prevents resurrection!)
  markDeliveredTextReconciled(sid, "req-skew-1");
  assert.equal(isDeliveredTextReconciled(sid, "req-skew-1"), true);
  const stageBMonotonic = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [queuedRow],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [
      { text: "继续", timestamp: 9_100, hasAssistantReplyAfter: true },
    ],
    optimistic: [],
    isRecalled: () => false,
    isReconciled: (id) => isDeliveredTextReconciled(sid, id),
  });
  assert.deepEqual(stageBMonotonic, [], "monotonic lock guarantees zero resurrection even without clientObservedAt");

  // Prior normal send observed at T=1000 (answered) must STILL never swallow new queued "继续" at T=3000.
  const newQueued = { ...queuedRow, requestId: "req-skew-2", createdAt: 3_000 };
  const visibleNew = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [newQueued],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [
      { text: "继续", timestamp: 500, clientObservedAt: 1_000, hasAssistantReplyAfter: true },
    ],
    optimistic: [],
    isRecalled: () => false,
  });
  assert.deepEqual(visibleNew.map((r) => r.requestId), ["req-skew-2"]);
});

test("queue keyboard focus-visible rings use box-shadow (bypassing globals outline:none) and light-theme stop/menu contrast are defined", () => {
  const cssSrc = readFileSync(new URL("./ComposerQueue.css", import.meta.url), "utf8");
  assert.match(cssSrc, /\.pi-enh-queue-panel :is\(\.pi-enh-queue-sort, \.pi-enh-queue-image-badge, \.pi-enh-queue-text\):focus-visible:not\(:disabled\) \{ box-shadow: inset 0 0 0 1\.5px/);
  assert.match(cssSrc, /:is\(\[data-theme="light"\], \[data-theme="mist"\], \[data-theme="rose"\]\) \.pi-enh-queue-panel \.pi-enh-queue-stop:hover:not\(:disabled\)/);
  assert.match(cssSrc, /:is\(\[data-theme="light"\], \[data-theme="mist"\], \[data-theme="rose"\]\) \.pi-enh-queue-menu button\.pi-enh-queue-delete-confirming/);
});

test("queue status dots and 已引导 badge differentiate steer (blue, tool-busy aware), follow-up (muted), and running with Portal hover tooltips", () => {
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "s-dot-semantics",
    isStreaming: true,
    isToolBusy: false,
    queuedMessages: {
      steering: ["立即切入的引导消息"],
      followUp: ["普通排队消息"],
      deliveryStates: [{ status: "queued" }, { status: "queued" }],
    },
  }));
  assert.match(html, /data-queue-dot-kind="steer"/);
  assert.match(html, /pi-enh-queue-steer-badge[^>]*>已引导</);
  assert.match(html, /data-tooltip="已加入引导队列 · 当前步骤结束后立即切入"/);
  assert.match(html, /data-queue-dot-kind="follow-up"/);
  assert.match(html, /data-tooltip="已排队 · 本轮结束后发送（点 → 可提前引导）"/);
  assert.doesNotMatch(html, /pi-enh-queue-processing[^>]*title=/);

  const busyHtml = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "s-dot-semantics-busy",
    isStreaming: true,
    isToolBusy: true,
    queuedMessages: {
      steering: ["等工具结束切入的消息"],
      followUp: [],
      deliveryStates: [{ status: "queued" }],
    },
  }));
  assert.match(busyHtml, /pi-enh-queue-steer-badge[^>]*>已引导</);
  assert.match(busyHtml, /data-tooltip="已加入引导队列 · 需等当前工具\/子任务结束后切入"/);
  assert.doesNotMatch(busyHtml, /pi-enh-queue-promote|pi-enh-queue-more/);

  const runningHtml = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "s-dot-running",
    isStreaming: true,
    queuedMessages: {
      steering: ["正在跑的任务"],
      followUp: [],
      deliveryStates: [{ status: "running" }],
    },
  }));
  assert.match(runningHtml, /data-queue-dot-kind="running"/);
  assert.match(runningHtml, /data-tooltip="正在执行中"/);

  const cssSrc = readFileSync(new URL("./ComposerQueue.css", import.meta.url), "utf8");
  assert.match(cssSrc, /\.pi-enh-queue-processing\[data-queue-dot-kind="steer"\] \.pi-enh-queue-processing-dot \{ background: #3b82f6;/);
  assert.match(cssSrc, /\.pi-enh-queue-processing\[data-queue-dot-kind="running"\] \.pi-enh-queue-processing-dot \{ background: #10b981;/);
  assert.doesNotMatch(cssSrc, /\.pi-enh-queue-processing \{[^}]*pointer-events: none/);
});

test("uncertain and unconfirmed backups auto-reconcile once delivered and answered (session 01a29851 pattern) while undelivered remain visible", () => {
  const sid = "01a29851-repro";
  const uncertainDelivered = {
    requestId: "req-01a-uncertain",
    sessionId: sid,
    message: "衣服一定是买全新的。",
    streamingBehavior: "followUp",
    status: "uncertain",
    createdAt: 1_700_000_000_000,
  };
  const unconfirmedDelivered = {
    requestId: "req-01a-unconfirmed",
    sessionId: sid,
    message: "只要纯棉面料",
    streamingBehavior: "steer",
    status: "unconfirmed",
    createdAt: 1_700_000_010_000,
  };
  const uncertainUndelivered = {
    requestId: "req-01a-still-pending",
    sessionId: sid,
    message: "这条确实还没发出去",
    streamingBehavior: "followUp",
    status: "uncertain",
    createdAt: 1_700_000_020_000,
  };
  const reconciledOut = [];
  const visible = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [uncertainDelivered, unconfirmedDelivered, uncertainUndelivered],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [
      { text: "衣服一定是买全新的。", timestamp: 1_700_000_500_000, hasAssistantReplyAfter: true },
      { text: "只要纯棉面料", timestamp: 1_700_000_510_000, hasAssistantReplyAfter: true },
    ],
    optimistic: [],
    isRecalled: () => false,
    reconciledOut,
  });
  assert.deepEqual(visible.map((r) => r.requestId), ["req-01a-still-pending"]);
  assert.deepEqual(reconciledOut, ["req-01a-uncertain", "req-01a-unconfirmed"]);

  const queueSrc = readFileSync(new URL("./ComposerQueue.tsx", import.meta.url), "utf8");
  assert.match(queueSrc, /releasePromptSubmission\(reqId, sessionId, matched\?\.clientAttemptId\)/);
});
