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
const { ComposerQueue } = await jiti.import("../components/ComposerQueue.tsx");
const { addOptimisticSteer, removeOptimisticSteer } = await jiti.import("../lib/optimistic-steer-store.ts");

test("ChatWindow removes fake optimistic steer blue bubble and forwards isToolBusy through ChatInput", async () => {
  const [chatWindow, chatInput, chatInputTypes, bridge] = await Promise.all([
    readFile(new URL("../components/ChatWindow.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/ChatInput.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/chat-input/chat-input-types.ts", import.meta.url), "utf8"),
    readFile(new URL("../hooks/useComposerQueueBridge.ts", import.meta.url), "utf8"),
  ]);

  // No fake blue optimistic steer bubble in ChatWindow
  assert.doesNotMatch(chatWindow, /data-awp-optimistic-steer/);
  assert.doesNotMatch(chatWindow, /已发送 · 等待回合切入/);
  assert.doesNotMatch(chatWindow, /data-awp-optimistic-steer-recall/);
  assert.doesNotMatch(chatWindow, /awp:optimistic-steer-added/);
  assert.doesNotMatch(chatWindow, /optimistic-steer-recall/);

  // isToolBusy computed in ChatWindow and forwarded through ChatInput -> LazyComposerQueue
  assert.match(chatWindow, /const isToolBusy = Boolean\([\s\S]*?bashRunning[\s\S]*?agentPhase\?\.kind === "running_tools"[\s\S]*?agentPhase\?\.kind === "running_command"[\s\S]*?hasInProgressToolCall/);
  assert.match(chatWindow, /isToolBusy=\{isToolBusy\}/);
  assert.match(chatInputTypes, /isToolBusy\?: boolean;/);
  assert.match(chatInput, /<LazyComposerQueue[\s\S]*?isToolBusy=\{isToolBusy\}/);
  assert.match(chatInput, /hasVisibleRetainedSubmissions[\s\S]*?optimistic:\s*\[\]/);

  // useComposerQueueBridge promote never creates fake chat bubble and uses tray-local promotedTokens
  assert.doesNotMatch(bridge, /addOptimisticSteer|markOptimisticSteerPromoted|removeOptimisticSteer/);
  assert.match(bridge, /promotedTokens/);
});

test("ComposerQueue keeps unconsumed steer rows in tray with 已引导 badge, blue dot, and isToolBusy tooltip", () => {
  const sid = "v1539-unified-steer";
  addOptimisticSteer({
    sessionId: sid,
    token: "tok-steer-1",
    requestId: "req-steer-1",
    text: "优先核对价格后再回复",
    timestamp: 1000,
  });
  try {
    // 1. Default (isToolBusy = false): stays visible in tray despite legacy optimistic steer store entry
    const defaultHtml = renderToStaticMarkup(React.createElement(ComposerQueue, {
      sessionId: sid,
      isStreaming: true,
      isToolBusy: false,
      queuedMessages: {
        steering: ["优先核对价格后再回复"],
        followUp: [],
        queueTokens: { steering: ["tok-steer-1"], followUp: [] },
        requestIds: { steering: ["req-steer-1"], followUp: [] },
      },
    }));
    assert.match(defaultHtml, /优先核对价格后再回复/);
    assert.match(defaultHtml, /data-queue-dot-kind="steer"[^>]*data-tooltip="已加入引导队列 · 当前步骤结束后立即切入"/);
    assert.match(defaultHtml, /class="pi-enh-queue-steer-badge"[^>]*data-queue-steer-badge="true"[^>]*data-tooltip="已加入引导队列 · 当前步骤结束后立即切入"[^>]*>已引导</);
    assert.match(defaultHtml, /class="pi-enh-queue-undo"/);
    assert.match(defaultHtml, /class="pi-enh-queue-delete"/);
    assert.doesNotMatch(defaultHtml, /pi-enh-queue-promote|pi-enh-queue-more/);

    // 2. isToolBusy = true: tooltip explicitly explains waiting for current tool/subagent
    const busyHtml = renderToStaticMarkup(React.createElement(ComposerQueue, {
      sessionId: sid,
      isStreaming: true,
      isToolBusy: true,
      queuedMessages: {
        steering: ["优先核对价格后再回复"],
        followUp: [],
        queueTokens: { steering: ["tok-steer-1"], followUp: [] },
        requestIds: { steering: ["req-steer-1"], followUp: [] },
      },
    }));
    assert.match(busyHtml, /data-queue-dot-kind="steer"[^>]*data-tooltip="已加入引导队列 · 需等当前工具\/子任务结束后切入"/);
    assert.match(busyHtml, /class="pi-enh-queue-steer-badge"[^>]*data-tooltip="已加入引导队列 · 需等当前工具\/子任务结束后切入"[^>]*>已引导</);
  } finally {
    removeOptimisticSteer(sid, "tok-steer-1");
  }
});

test("v1.53.9 SemVer metadata stays synchronized across all 4 release files", async () => {
  const [pkgRaw, manifestRaw, changelog, releaseDoc] = await Promise.all([
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../enhancements/modules/manifest.json", import.meta.url), "utf8"),
    readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8"),
    readFile(new URL("../docs/releases/v1.53.9.md", import.meta.url), "utf8"),
  ]);
  const pkg = JSON.parse(pkgRaw);
  const manifest = JSON.parse(manifestRaw);
  assert.match(pkg.version, /^1\.53\.9$|^1\.53\.\d{2,}$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.edition, `koxir-standalone-${pkg.version}`);
  assert.match(changelog, /^## \[1\.53\.9\]/m);
  assert.match(releaseDoc, /^# Release v1\.53\.9/m);
});
