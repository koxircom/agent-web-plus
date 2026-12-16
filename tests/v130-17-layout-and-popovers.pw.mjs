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

const sampleSession = {
  id: "v13017-active-session",
  cwd: "/workspace/work",
  name: "WireGuard代理分流与出海网络配置优化",
  path: "/tmp/v13017-active.jsonl",
  created: "2026-12-06T00:00:00.000Z",
  modified: "2026-12-06T00:05:00.000Z",
  messageCount: 2,
  firstMessage: "目标：只读排查 WireGuard 状态",
};

const sampleMessages = [
  {
    role: "user",
    content: [{ type: "text", text: "检查公司 WireGuard 与家庭路由器连通性。" }],
    timestamp: Date.now() - 120000,
  },
  {
    role: "assistant",
    content: [{ type: "text", text: "已完成检查：隧道最近握手时间正常，已确认代理规则生效。" }],
    timestamp: Date.now() - 60000,
    api: "openai-responses",
    provider: "deepseek",
    model: "deepseek-v4.1-flash",
    stopReason: "stop",
    usage: { input: 100, output: 80, cacheRead: 0, cacheWrite: 0, totalTokens: 180, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  },
];

const durablePayload = {
  worker: {
    running: true,
    healthy: true,
    transport: "unix-socket",
    storage: "sqlite-wal",
    capabilities: { mcpServersCount: 4, mcpToolCount: 229, skillCount: 3, extensionCount: 20 },
  },
  capabilities: { summary: "规则文档 2 份 · 技能 3 个 · MCP 工具 229 个 · 扩展 20 个" },
  taskGraph: { tasks: [], activeTasks: 0 },
  recentRuns: [
    {
      runId: "run-v13017-1",
      sessionId: "v13017-active-session",
      turnId: "turn-1",
      mode: "durable",
      status: "completed",
      startedAt: Date.now() - 300000,
      updatedAt: Date.now() - 240000,
      completedAt: Date.now() - 240000,
      promptSummary: "检查公司 WireGuard 路由分流状态",
      restartChainCount: 0,
      inFlightToolCount: 0,
    },
  ],
  globalRecentRuns: [],
};

test("v1.30.17 pure-white logo, bottom dark composer, folded Durable in add menu, and clamped popovers", async () => {
  const clientCode = [
    'import React, { useState } from "react";',
    'import { createRoot } from "react-dom/client";',
    'import { I18nProvider } from "./hooks/useI18n";',
    'import { ChatWindow } from "./components/ChatWindow";',
    "const ACTIVE_SESSION = " + JSON.stringify(sampleSession) + ";",
    "function Fixture() {",
    "  const params = new URLSearchParams(window.location.search);",
    '  const initialView = params.get("view") || "empty";',
    '  const withSidebar = params.get("sidebar") === "1";',
    "  const [view, setView] = useState(initialView);",
    "  return (",
    '    <I18nProvider initialLocale="zh-CN">',
    '      <div className="ag-app-shell" style={{ height: "100dvh", display: "flex", minWidth: 0, overflow: "hidden" }}>',
    "        {withSidebar && (",
    '          <aside id="session-sidebar" className="sidebar-container sidebar-open" style={{ width: 260, minWidth: 260, flexShrink: 0, display: "flex", flexDirection: "column", padding: "12px 10px", gap: 10, background: "var(--ag-shell-bg)", boxSizing: "border-box" }}>',
    '            <div style={{ fontWeight: 600, fontSize: 15, color: "var(--text)" }}>Pi Agent</div>',
    '            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>已连接 · v1.30.17</div>',
    '            <div style={{ padding: "8px 10px", borderRadius: 10, background: "var(--pi-session-selected-bg)", color: "var(--pi-session-selected-text)", fontSize: 13 }}>WireGuard代理分流优化</div>',
    "          </aside>",
    "        )}",
    '        <div className="ag-center-column" style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>',
    '          <div className="ag-topbar-bar" style={{ height: 40, display: "flex", alignItems: "center", gap: 8, paddingInline: 10, flexShrink: 0 }}>',
    '            <button type="button" onClick={() => setView("empty")} style={{ color: "var(--text-muted)", fontSize: 12 }}>新建对话</button>',
    '            <button type="button" onClick={() => setView("active")} style={{ color: "var(--text-muted)", fontSize: 12 }}>活跃对话</button>',
    '            <span style={{ color: "var(--text-dim)", fontSize: 12, whiteSpace: "nowrap" }}>Agents 15 · 协作 · 快照 · 终端</span>',
    "          </div>",
    '          <div className={"ag-chat-canvas-sheet " + (withSidebar ? "has-sidebar-open" : "is-sidebar-closed")} style={{ flex: 1, minHeight: 0, overflow: "hidden", position: "relative" }}>',
    '            <ChatWindow key={view} session={view === "active" ? ACTIVE_SESSION : null} sessionRunning={false} newSessionCwd="/workspace/work" newSessionDraftKey="v13017-empty" />',
    "          </div>",
    "        </div>",
    "      </div>",
    "    </I18nProvider>",
    "  );",
    "}",
    'createRoot(document.getElementById("root")).render(<Fixture />);',
  ].join("\n");

  const bundle = await build({
    stdin: { resolveDir: root, loader: "tsx", contents: clientCode },
    bundle: true,
    write: false,
    outfile: "v130-17-fixture.js",
    format: "iife",
    alias: { "@": root },
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
    define: {
      "process.env.NODE_ENV": '"development"',
      "process.env.NEXT_PUBLIC_APP_VERSION": '"1.30.17"',
      "process.env": JSON.stringify({
        NODE_ENV: "development",
        NEXT_PUBLIC_APP_VERSION: "1.30.17",
      }),
      process: JSON.stringify({
        env: {
          NODE_ENV: "development",
          NEXT_PUBLIC_APP_VERSION: "1.30.17",
        },
      }),
    },
  });

  const css = [
    await compileSettingsCss(),
    fs.readFileSync(path.join(root, "app/composer.css"), "utf8"),
    fs.readFileSync(path.join(root, "components/ComposerQueue.css"), "utf8"),
    ...bundle.outputFiles.filter((f) => f.path.endsWith(".css")).map((f) => f.text),
  ].join("\n");

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/bundle.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(bundle.outputFiles.find((f) => f.path.endsWith(".js")).text);
    }
    if (u.pathname === "/api/durable") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify(durablePayload));
    }
    if (u.pathname.endsWith("/events")) {
      res.setHeader("content-type", "text/event-stream");
      res.write("data: " + JSON.stringify({ type: "connected", isStreaming: false, queuedMessages: { steering: [], followUp: [] }, pendingExtensionUiIds: [] }) + "\n\n");
      return;
    }
    if (u.pathname.startsWith("/api/agent/")) {
      res.setHeader("content-type", "application/json");
      if (u.searchParams.get("handoffReview") === "1") {
        return res.end(JSON.stringify({ handoffs: [] }));
      }
      return res.end(JSON.stringify({
        success: true,
        running: false,
        runtimeAlive: false,
        pendingExtensionUiRequests: [],
        state: {
          isStreaming: false,
          isPromptRunning: false,
          queuedMessages: { steering: [], followUp: [] },
          model: { provider: "deepseek", modelId: "deepseek-v4.1-flash", id: "deepseek-v4.1-flash" },
          thinkingLevel: "high",
        },
      }));
    }
    if (u.pathname.startsWith("/api/sessions/")) {
      const eIds = sampleMessages.map((_, i) => "e" + i);
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({
        sessionId: sampleSession.id,
        info: sampleSession,
        tree: [],
        leafId: eIds[eIds.length - 1],
        totalActiveMs: 0,
        context: {
          messages: sampleMessages,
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
        models: {
          "deepseek:deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
          "anthropic:claude-sonnet-4-6": "Claude Sonnet 4.6",
          "google:gemini-3-pro": "Gemini 3 Pro",
        },
        modelList: [
          { provider: "deepseek", id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", reasoning: true },
          { provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", reasoning: true },
          { provider: "google", id: "gemini-3-pro", name: "Gemini 3 Pro", reasoning: true },
        ],
        commands: [{ name: "compact", description: "压缩上下文", source: "builtin" }],
        skills: [],
        data: {},
        tools: [],
      }));
    }
    res.setHeader("content-type", "text/html");
    res.end([
      '<!DOCTYPE html><html class="dark" data-theme="dark"><head><meta name="viewport" content="width=device-width,initial-scale=1">',
      "<style>" + css + "html,body,#root{height:100%;margin:0;background:var(--ag-shell-bg)}</style>",
      "<script>",
      'localStorage.setItem("pi-enh-settings-v1", JSON.stringify({ features: { "composer-modes": { enabled: true }, "codex-composer-layout": { enabled: true } } }));',
      "window.__PI_ENH_GET_COMPOSER_SUBMISSION_STATE__ = () => ({ emptyContinueEnabled: true });",
      "</script></head><body><div id=\"root\"></div><script src=\"/bundle.js\"></script></body></html>",
    ].join(""));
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

    const pageErrors = [];
    for (const cfg of [
      { name: "desktop-1280", width: 1280, height: 800, sidebar: "1", file: "v130-17-empty-desktop-1280.png" },
      { name: "foldable-760", width: 760, height: 844, sidebar: "1", file: "v130-17-empty-foldable-760.png" },
      { name: "mobile-390", width: 390, height: 844, sidebar: "0", file: "v130-17-empty-mobile-390.png" },
    ]) {
      const page = await browser.newPage({ viewport: { width: cfg.width, height: cfg.height } });
      page.on("pageerror", (e) => pageErrors.push(cfg.name + ": " + e.message));
      await page.goto("http://127.0.0.1:" + port + "/?view=empty&sidebar=" + cfg.sidebar);
      await page.locator('[data-pi-element="new-session-brand-header"]').waitFor();
      await page.locator(".chat-composer-card").waitFor();

      const emptyMetrics = await page.evaluate(() => {
        const wordmarkEl = document.querySelector('[data-pi-element="hero-ambient-wordmark"]') || document.querySelector('[data-pi-element="new-session-brand-header"]');
        const hero = wordmarkEl.getBoundingClientRect();
        const card = document.querySelector(".chat-composer-card").getBoundingClientRect();
        const cardBg = getComputedStyle(document.querySelector(".chat-composer-card")).backgroundColor;
        return {
          heroBottom: hero.bottom,
          wordmarkText: (wordmarkEl.textContent || "").replace(/\s+/g, ""),
          cardTop: card.top,
          cardBottom: card.bottom,
          vh: window.innerHeight,
          vw: window.innerWidth,
          overflow: document.documentElement.scrollWidth > window.innerWidth,
          cardBg,
        };
      });

      assert.equal(emptyMetrics.overflow, false, cfg.name + " must not overflow horizontally");
      assert.ok(emptyMetrics.heroBottom < emptyMetrics.cardTop, cfg.name + " centered ambient hero must sit above composer");
      assert.ok(emptyMetrics.cardBottom > emptyMetrics.vh * 0.72, cfg.name + " composer must anchor near bottom (got " + emptyMetrics.cardBottom + "/" + emptyMetrics.vh + ")");
      assert.match(emptyMetrics.wordmarkText, /AgentWebPlus/, cfg.name + " ambient wordmark must render AgentWebPlus");
      assert.equal(emptyMetrics.cardBg, "rgb(22, 22, 26)", cfg.name + " composer background must be #16161a dark obsidian");

      if (screenshotDir) {
        fs.mkdirSync(screenshotDir, { recursive: true });
        await page.screenshot({ path: path.join(screenshotDir, cfg.file) });
      }
      await page.close();
    }

    for (const cfg of [
      { name: "foldable-760", width: 760, height: 844, sidebar: "1", durableShot: "v130-17-durable-popover-foldable-760.png", modelShot: "v130-17-model-menu-foldable-760.png" },
      { name: "mobile-390", width: 390, height: 844, sidebar: "0", addShot: "v130-17-add-menu-mobile-390.png", durableShot: "v130-17-durable-popover-mobile-390.png" },
    ]) {
      const context = await browser.newContext({ viewport: { width: cfg.width, height: cfg.height }, hasTouch: true });
      const page = await context.newPage();
      page.on("pageerror", (e) => pageErrors.push(cfg.name + "-active: " + e.message));
      await page.goto("http://127.0.0.1:" + port + "/?view=active&sidebar=" + cfg.sidebar);
      await page.locator(".chat-composer-card").waitFor();

      assert.equal(await page.locator(".chat-composer-durable-control").count(), 0, cfg.name + " should hide idle Durable toolbar control");

      await page.getByRole("button", { name: "打开附件与模式菜单" }).click();
      const addMenu = page.locator('[data-pi-native-composer-add-menu="true"]');
      await addMenu.waitFor();
      await addMenu.locator('[data-pi-durable-toggle="true"]').waitFor();
      await addMenu.locator('[data-pi-durable-status-btn="true"]').waitFor();
      await page.waitForTimeout(260);
      const addStyle = await addMenu.evaluate((el) => ({ opacity: getComputedStyle(el).opacity, bg: getComputedStyle(el).backgroundColor }));
      assert.equal(addStyle.opacity, "1", cfg.name + " + menu must settle opaque");
      assert.equal(addStyle.bg, "rgb(23, 23, 27)", cfg.name + " + menu must keep solid dark background");
      const addBox = await addMenu.boundingBox();
      assert.ok(addBox.x >= 8 && addBox.x + addBox.width <= cfg.width - 8, cfg.name + " + menu clipped horizontally: " + JSON.stringify(addBox));

      if (screenshotDir && cfg.addShot) {
        await page.screenshot({ path: path.join(screenshotDir, cfg.addShot) });
      }

      await addMenu.locator('[data-pi-durable-status-btn="true"]').click();
      const durablePop = page.locator('[data-pi-durable-popover="true"]');
      await durablePop.waitFor();
      await page.waitForTimeout(260);
      const popBox = await durablePop.boundingBox();
      assert.ok(popBox.x >= 8 && popBox.x + popBox.width <= cfg.width - 8, cfg.name + " Durable popover clipped horizontally: " + JSON.stringify(popBox));
      assert.ok(popBox.y >= 8 && popBox.y + popBox.height <= cfg.height - 8, cfg.name + " Durable popover clipped vertically: " + JSON.stringify(popBox));

      if (screenshotDir && cfg.durableShot) {
        await page.screenshot({ path: path.join(screenshotDir, cfg.durableShot) });
      }

      await page.getByRole("button", { name: "关闭 Durable 状态面板" }).click();
      await durablePop.waitFor({ state: "detached" });

      await page.locator(".model-selector > button").click();
      const modelMenu = page.locator('[data-pi-native-model-menu="true"]');
      await modelMenu.waitFor();
      await page.waitForTimeout(260);
      const modelStyle = await modelMenu.evaluate((el) => ({ opacity: getComputedStyle(el).opacity, bg: getComputedStyle(el).backgroundColor }));
      assert.equal(modelStyle.opacity, "1", cfg.name + " ModelSelector must settle opaque");
      assert.equal(modelStyle.bg, "rgb(23, 23, 27)", cfg.name + " ModelSelector must keep solid dark background");
      const modelBox = await modelMenu.boundingBox();
      assert.ok(modelBox.x >= 8 && modelBox.x + modelBox.width <= cfg.width - 8, cfg.name + " ModelSelector clipped: " + JSON.stringify(modelBox));
      assert.ok(modelBox.width >= 220, cfg.name + " ModelSelector squeezed below 220px (got " + modelBox.width + ")");

      if (screenshotDir && cfg.modelShot) {
        await page.screenshot({ path: path.join(screenshotDir, cfg.modelShot) });
      }

      await page.keyboard.press("Escape");
      await context.close();
    }

    assert.deepEqual(pageErrors, []);
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
