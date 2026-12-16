import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");
const { compileSettingsCss } = require("./native-settings-css.cjs");

const root = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = process.env.AWP_SCREENSHOT_DIR || "";

const shortSession = {
  id: "v13016-short-session",
  cwd: "/workspace/work",
  name: "WireGuard 排查",
  path: "/tmp/v13016-short.jsonl",
  created: "2026-12-06T00:00:00.000Z",
  modified: "2026-12-06T00:05:00.000Z",
  messageCount: 2,
  firstMessage: "目标：只读排查 WireGuard 状态",
};

const shortMessages = [
  {
    role: "user",
    content: [{
      type: "text",
      text: "目标：只读排查公司 NAS 到家庭 J1900 的 WireGuard 当前状态。\n\n" +
        "补充上下文：检查容器运行、peer 最近握手、AllowedIPs 与端口映射是否一致。".repeat(28),
    }],
    timestamp: Date.now() - 120000,
  },
  {
    role: "assistant",
    content: [{
      type: "text",
      text: "已完成排查：\n\n" + "- 隧道Peer最近握手正常。\n".repeat(45),
    }],
    timestamp: Date.now() - 60000,
    api: "openai-responses",
    provider: "deepseek",
    model: "deepseek-v4.1-flash",
    stopReason: "stop",
    usage: { input: 100, output: 120, cacheRead: 0, cacheWrite: 0, totalTokens: 220, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  },
];

const longSession = {
  id: "v13016-long-queued-session",
  cwd: "/workspace/work",
  name: "Queue & Scrollable Minimap",
  path: "/tmp/v13016-long.jsonl",
  created: "2026-12-06T00:00:00.000Z",
  modified: "2026-12-06T00:10:00.000Z",
  messageCount: 84,
  firstMessage: "Round 1",
};

const longMessages = [];
for (let i = 1; i <= 42; i++) {
  longMessages.push({
    role: "user",
    content: [{ type: "text", text: `第 ${i} 轮：检查多轮导航滚动与队列避让优先级` }],
    timestamp: Date.now() - (50 - i) * 60000,
  });
  longMessages.push({
    role: "assistant",
    content: [{ type: "text", text: `第 ${i} 轮恢复结果：` + "内容填充。".repeat(8) }],
    timestamp: Date.now() - (50 - i) * 60000 + 5000,
    api: "openai-responses",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    stopReason: "stop",
    usage: { input: 50, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 100, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });
}

test("v1.30.16 compact minimap, queue priority avoidance, wheel/touch rail scroll, wide composer, icon-only continue, and subagent reconciliation", async () => {
  const bundle = await build({
    stdin: {
      resolveDir: root,
      loader: "tsx",
      contents: `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "./hooks/useI18n";
import { ChatWindow } from "./components/ChatWindow";
import { AgentSessionPanel } from "./components/AgentSessionPanel";

const SHORT_SESSION = ${JSON.stringify(shortSession)};
const LONG_SESSION = ${JSON.stringify(longSession)};

const AGENT_ROOT = {
  id: "root-wg",
  path: "/tmp/root-wg.jsonl",
  cwd: "/workspace/work",
  name: "WireGuard代理分流与出海网络配置优化",
  created: "2026-11-10T10:00:00.000Z",
  modified: "2026-11-26T10:00:00.000Z",
  messageCount: 20,
  firstMessage: "WireGuard优化",
};

const AGENT_SUBAGENTS = [
  {
    id: "sub-completed",
    path: "/tmp/sub-completed.jsonl",
    cwd: "/workspace/work",
    created: "2026-11-11T10:00:00.000Z",
    modified: "2026-11-11T10:05:00.000Z",
    messageCount: 6,
    firstMessage: "核查 OpenAI 出口错误",
    parentSessionId: "root-wg",
    relation: { kind: "subagent", parentSessionId: "root-wg", profile: "gemini-flash-scout", description: "核查 OpenAI 出口错误", status: "completed" },
  },
  {
    id: "sub-stale-interrupted",
    path: "/tmp/sub-stale.jsonl",
    cwd: "/workspace/work",
    created: "2026-11-10T15:22:00.000Z",
    modified: "2026-11-10T15:28:00.000Z",
    messageCount: 6,
    firstMessage: "检查公司 WireGuard",
    parentSessionId: "root-wg",
    relation: { kind: "subagent", parentSessionId: "root-wg", profile: "gemini-flash-scout", description: "检查公司 WireGuard", status: "interrupted" },
  },
];

function Fixture() {
  const [mode, setMode] = useState("short");
  const session = mode === "long" ? LONG_SESSION : SHORT_SESSION;

  if (mode === "agents") {
    return (
      <I18nProvider>
        <div style={{ padding: 24, maxWidth: 420, margin: "0 auto", background: "var(--bg)", minHeight: "100vh" }}>
          <AgentSessionPanel
            rootSession={AGENT_ROOT}
            subagents={AGENT_SUBAGENTS}
            selectedSessionId="root-wg"
            runningSessionIds={new Set()}
            onSelectSession={() => {}}
          />
        </div>
      </I18nProvider>
    );
  }

  return (
    <I18nProvider>
      <div className="ag-app-shell" style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", gap: 8, padding: "6px 12px", background: "var(--bg-panel)", fontSize: 12 }}>
          <button id="btn-short" onClick={() => setMode("short")}>short</button>
          <button id="btn-long" onClick={() => setMode("long")}>long+queue</button>
          <button id="btn-agents" onClick={() => setMode("agents")}>agents</button>
        </div>
        <div className="ag-center-column" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <div className="ag-chat-canvas-sheet has-sidebar-open" style={{ flex: 1, minHeight: 0, overflow: "hidden", position: "relative" }}>
            <ChatWindow
              key={session.id}
              session={session}
              sessionRunning={mode === "long"}
              newSessionCwd={null}
              newSessionDraftKey={null}
            />
          </div>
        </div>
      </div>
    </I18nProvider>
  );
}

window.__SET_MODE__ = null;
createRoot(document.getElementById("root")).render(<Fixture />);
`,
    },
    bundle: true,
    write: false,
    outfile: "v130-16-fixture.js",
    format: "iife",
    alias: { "@": root },
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
    define: { "process.env.NODE_ENV": '"development"' },
  });

  const css = [
    await compileSettingsCss(),
    fs.readFileSync(path.join(root, "app/composer.css"), "utf8"),
    fs.readFileSync(path.join(root, "components/ComposerQueue.css"), "utf8"),
    ...bundle.outputFiles.filter((f) => f.path.endsWith(".css")).map((f) => f.text),
  ].join("\n");

  const promptsSent = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/bundle.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(bundle.outputFiles.find((f) => f.path.endsWith(".js")).text);
    }
    if (u.pathname.endsWith("/events")) {
      const isLong = u.pathname.includes("v13016-long");
      res.setHeader("content-type", "text/event-stream");
      res.write("data: " + JSON.stringify({
        type: "connected",
        isStreaming: isLong,
        queuedMessages: isLong
          ? { steering: ["优先队列消息：等待前序完成后核查网关路由"], followUp: ["队列第二条：导出验收报告"] }
          : { steering: [], followUp: [] },
        pendingExtensionUiIds: [],
      }) + "\n\n");
      return;
    }
    if (u.pathname.startsWith("/api/agent/")) {
      if (req.method === "POST") {
        let raw = "";
        req.on("data", (chunk) => { raw += chunk; });
        req.on("end", () => {
          try { promptsSent.push(JSON.parse(raw)); } catch {}
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ ok: true, success: true }));
        });
        return;
      }
      const isLong = u.pathname.includes("v13016-long");
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({
        success: true,
        running: isLong,
        runtimeAlive: isLong,
        pendingExtensionUiRequests: [],
        state: {
          isStreaming: isLong,
          isPromptRunning: isLong,
          queuedMessages: isLong
            ? { steering: ["优先队列消息：等待前序完成后核查网关路由"], followUp: ["队列第二条：导出验收报告"] }
            : { steering: [], followUp: [] },
          model: { provider: "deepseek", modelId: "deepseek-v4.1-flash", id: "deepseek-v4.1-flash" },
          thinkingLevel: "high",
        },
      }));
    }
    if (u.pathname.endsWith("/navigation-index")) {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ available: false }));
    }
    if (u.pathname.startsWith("/api/sessions/")) {
      const isLong = u.pathname.includes("v13016-long");
      const s = isLong ? longSession : shortSession;
      const msgs = isLong ? longMessages : shortMessages;
      const eIds = msgs.map((_, i) => `e${i}`);
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({
        sessionId: s.id,
        info: s,
        tree: [],
        leafId: eIds[eIds.length - 1],
        totalActiveMs: 0,
        context: {
          messages: msgs,
          entryIds: eIds,
          oldestEntryId: "e0",
          hasMore: false,
          thinkingLevel: "high",
          model: { provider: "deepseek", modelId: "deepseek-v4.1-flash", id: "deepseek-v4.1-flash" },
        },
      }));
    }
    if (u.pathname.startsWith("/api/")) {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({
        success: true,
        models: { "deepseek:deepseek-v4.1-flash": "DeepSeek V4.1 Flash" },
        modelList: [{ provider: "deepseek", id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", reasoning: true }],
        skills: [],
        data: {},
        tools: [],
      }));
    }
    res.setHeader("content-type", "text/html");
    res.end(`<!DOCTYPE html><html class="dark" data-theme="dark"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}html,body,#root{height:100%;margin:0;background:var(--ag-shell-bg)}</style><script>
try {
  localStorage.setItem("pi-enh-settings-v1", JSON.stringify({
    features: { "empty-send-continue": { enabled: true } },
    settings: { "minimap-full-nav": { initialTurns: 50, stepTurns: 10 } },
  }));
} catch {}
</script></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`);
  });

  let browser;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      args: ["--no-sandbox"],
    });

    const context = await browser.newContext({
      viewport: { width: 980, height: 760 },
      hasTouch: true,
      locale: "zh-CN",
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`http://127.0.0.1:${port}`);
    await page.locator("[data-minimap-node-index]").first().waitFor();
    await page.waitForTimeout(250);

    // 1. Short 1-turn session: compact minimap, icon-only continue button, flush message-column alignment
    const shortMetrics = await page.evaluate(() => {
      const railOwner = document.querySelector('[data-minimap-native-owner="true"]').getBoundingClientRect();
      const viewport = document.querySelector('[data-pi-native-scroll-owner]')?.parentElement?.getBoundingClientRect();
      const messageCol = document.querySelector('[data-pi-native-message-column="true"]').getBoundingClientRect();
      const composerHost = document.querySelector('[data-pi-native-composer-host="true"]').getBoundingClientRect();
      const composerCard = document.querySelector('.chat-composer-card').getBoundingClientRect();
      const continueBtn = document.querySelector('[data-pi-continue-button="true"]');
      const continueRect = continueBtn?.getBoundingClientRect();
      return {
        railHeight: Math.round(railOwner.height),
        railBottom: Math.round(railOwner.bottom),
        viewportHeight: Math.round(viewport?.height || 0),
        composerTop: Math.round(composerCard.top),
        composerWidth: Math.round(composerCard.width),
        composerLeft: Math.round(composerCard.left),
        composerRight: Math.round(composerCard.right),
        msgWidth: Math.round(messageCol.width),
        msgLeft: Math.round(messageCol.left),
        msgRight: Math.round(messageCol.right),
        hostWidth: Math.round(composerHost.width),
        continueText: continueBtn?.textContent?.trim() ?? null,
        continueWidth: Math.round(continueRect?.width || 0),
        continueHeight: Math.round(continueRect?.height || 0),
        continueAria: continueBtn?.getAttribute("aria-label") || null,
      };
    });

    assert.ok(shortMetrics.railHeight <= 48, `Sparse 1-turn minimap rail must stay compact (${shortMetrics.railHeight}px vs viewport ${shortMetrics.viewportHeight}px)`);
    assert.ok(shortMetrics.railBottom <= shortMetrics.composerTop - 10, `Minimap bottom ${shortMetrics.railBottom} must stay above composer top ${shortMetrics.composerTop}`);
    assert.equal(shortMetrics.continueText, "", `Continue button must omit visible text, got: ${JSON.stringify(shortMetrics.continueText)}`);
    assert.equal(shortMetrics.continueAria, "继续当前会话");
    assert.ok(shortMetrics.continueWidth <= 30 && shortMetrics.continueHeight <= 30, `Continue button should stay compact circle: ${shortMetrics.continueWidth}x${shortMetrics.continueHeight}`);
    assert.ok(Math.abs(shortMetrics.composerLeft - shortMetrics.msgLeft) <= 10, `Composer left (${shortMetrics.composerLeft}) must stay aligned within minimap gutter offset of message column (${shortMetrics.msgLeft})`);
    assert.ok(Math.abs(shortMetrics.composerRight - shortMetrics.msgRight) <= 10, `Composer right (${shortMetrics.composerRight}) must stay aligned within minimap gutter offset of message column (${shortMetrics.msgRight})`);
    assert.ok(Math.abs(shortMetrics.composerWidth - shortMetrics.msgWidth) <= 1, `Composer width (${shortMetrics.composerWidth}) must match message column (${shortMetrics.msgWidth})`);

    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: path.join(screenshotDir, "v130-16-compact-minimap-continue.png") });
    }

    // Click continue icon button and confirm it still triggers "继续" prompt action!
    await page.locator('[data-pi-continue-button="true"]').click();
    await page.waitForTimeout(120);
    assert.ok(promptsSent.some((p) => p?.type === "prompt" && p?.message === "继续"), `Clicking icon-only continue button must submit "继续", got: ${JSON.stringify(promptsSent)}`);

    // 2. Long 42-turn session + visible queue stack panel: queue priority clearance & wheel/touch rail scroll
    await page.locator("#btn-long").click();
    await page.locator("[data-minimap-rail-scroll='true']").waitFor();
    await page.locator(".chat-composer-stack-frame").waitFor();
    await page.waitForTimeout(250);

    const longMetricsBefore = await page.evaluate(() => {
      const railOwner = document.querySelector('[data-minimap-native-owner="true"]').getBoundingClientRect();
      const railScroll = document.querySelector('[data-minimap-rail-scroll="true"]');
      const queueFrame = document.querySelector('.chat-composer-stack-frame').getBoundingClientRect();
      const composerCard = document.querySelector('.chat-composer-card').getBoundingClientRect();
      return {
        railBottom: Math.round(railOwner.bottom),
        queueTop: Math.round(queueFrame.top),
        composerTop: Math.round(composerCard.top),
        scrollHeight: railScroll.scrollHeight,
        clientHeight: railScroll.clientHeight,
        scrollTop: railScroll.scrollTop,
        scrollableAttr: railScroll.getAttribute("data-minimap-rail-scrollable"),
        railRect: {
          x: Math.round(railOwner.left + railOwner.width / 2),
          y: Math.round(railOwner.top + railOwner.height / 2),
        },
      };
    });

    assert.equal(longMetricsBefore.scrollableAttr, "true");
    assert.ok(longMetricsBefore.scrollHeight > longMetricsBefore.clientHeight + 80, `42-turn minimap rail must overflow internally (${longMetricsBefore.scrollHeight} vs ${longMetricsBefore.clientHeight})`);
    assert.ok(longMetricsBefore.railBottom <= longMetricsBefore.queueTop - 24, `Queue priority must push minimap bottom (${longMetricsBefore.railBottom}) well above queue top (${longMetricsBefore.queueTop})`);
    assert.ok(longMetricsBefore.queueTop < longMetricsBefore.composerTop);

    // Move rail scroll to middle and test mouse wheel upward + CDP touch vertical swipe downward/upward
    await page.evaluate(() => {
      const el = document.querySelector('[data-minimap-rail-scroll="true"]');
      el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2);
    });
    const midScrollTop = await page.evaluate(() => document.querySelector('[data-minimap-rail-scroll="true"]').scrollTop);
    await page.mouse.move(longMetricsBefore.railRect.x, longMetricsBefore.railRect.y);
    await page.mouse.wheel(0, -140);
    await page.waitForTimeout(100);
    const afterWheelUp = await page.evaluate(() => document.querySelector('[data-minimap-rail-scroll="true"]').scrollTop);
    assert.ok(afterWheelUp < midScrollTop, `Mouse wheel up on minimap rail must scroll upward: ${afterWheelUp} < ${midScrollTop}`);

    // Real CDP touch swipe on the scrollable minimap rail (finger pulls downward -> scrollTop decreases; finger pushes up -> increases)
    const client = await page.context().newCDPSession(page);
    const { x: rx, y: ry } = longMetricsBefore.railRect;
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: rx, y: ry, id: 1 }] });
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: rx, y: ry - 45, id: 1 }] });
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: rx, y: ry - 110, id: 1 }] });
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(150);
    const afterTouchUp = await page.evaluate(() => document.querySelector('[data-minimap-rail-scroll="true"]').scrollTop);
    assert.ok(afterTouchUp > afterWheelUp, `Touch drag on minimap rail must scroll smoothly: ${afterTouchUp} > ${afterWheelUp}`);

    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "v130-16-scrollable-minimap-queue.png") });
    }

    // 3. Reconciled Subagent status in AgentSessionPanel
    await page.locator("#btn-agents").click();
    await page.getByRole("listbox").waitFor();
    const panelText = await page.getByRole("listbox").innerText();
    assert.match(panelText, /检查公司 WireGuard/);
    assert.match(panelText, /(?:已中断|Interrupted)/);
    assert.doesNotMatch(panelText, /(?:运行中|Running)/);

    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "v130-16-subagent-reconciled.png") });
    }

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
