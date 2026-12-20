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

test("v1.30.20 collapses overflowing topbar buttons into Antigravity 3-dot menu on foldable/mobile/narrow widths with zero clipping", async () => {
  const clientLines = [
    'import React, { useMemo, useState } from "react";',
    'import { createRoot } from "react-dom/client";',
    'import { I18nProvider, useI18n } from "./hooks/useI18n";',
    'import { useIsMobile, useIsNarrowMobile } from "./hooks/useIsMobile";',
    'import { AppShellStyles } from "./components/app-shell/AppShellStyles";',
    'import { AppShellTopBar } from "./components/app-shell/AppShellTopBar";',
    'import { useAppShellLayoutAndPanels } from "./components/app-shell/useAppShellLayoutAndPanels";',
    'import { useAppShellToolbarRenderers } from "./components/app-shell/AppShellToolbar";',
    'const ROOT_SESSION = { id: "sess-v13020", path: "/tmp/s.jsonl", cwd: "/workspace/work", name: "Frontend Bug Review And Optimization", created: "2026-12-06T00:00:00.000Z", modified: "2026-12-06T01:00:00.000Z", messageCount: 6, firstMessage: "顶栏按钮自动折叠成三点菜单" };',
    'const SUBAGENT = { id: "sub-v13020-1", path: "/tmp/sub.jsonl", cwd: "/workspace/work", name: "核查顶栏溢出", created: "2026-12-06T00:10:00.000Z", modified: "2026-12-06T00:55:00.000Z", messageCount: 3, relation: { kind: "subagent", parentSessionId: "sess-v13020", profile: "scout", description: "核查顶栏溢出状态", status: "completed" } };',
    'const BRANCH_TREE = [{ entry: { type: "message", id: "u1", parentId: null, timestamp: "t1", message: { role: "user", content: [{ type: "text", text: "方案对比" }] } }, children: [{ entry: { type: "message", id: "a1", parentId: "u1", timestamp: "t2", message: { role: "assistant", content: [{ type: "text", text: "主分支" }] } }, children: [] }, { entry: { type: "message", id: "a2", parentId: "u1", timestamp: "t3", message: { role: "assistant", content: [{ type: "text", text: "备选分支" }] } }, children: [] }] }];',
    'const STATS = { sessionId: "sess-v13020", sessionName: "Frontend Bug Review And Optimization", sessionFile: "/root/.pi/agent/sessions/s.jsonl", totalActiveMs: 1250000, userMessages: 58, assistantMessages: 1519, toolCalls: 1723, toolResults: 1720, totalMessages: 3310, tokens: { input: 45206009, output: 929581, cacheRead: 588536912, cacheWrite: 0, total: 634672502 }, contextUsage: { tokens: 217900, contextWindow: 500000, percent: 43.6 }, cost: 16.0739 };',
    "function InnerFixture() {",
    "  const isMobile = useIsMobile();",
    "  const isNarrowMobile = useIsNarrowMobile();",
    "  const { t, locale } = useI18n();",
    "  const [, setSettingsSection] = useState(null);",
    '  const [toolSafetyMode, setToolSafetyMode] = useState("confirm_destructive");',
    '  const layout = useAppShellLayoutAndPanels({ initialSidebarCollapsed: false, isMobile, isNarrowMobile, selectedSession: ROOT_SESSION, newSessionDraftId: "d1", hasSubagentSessions: true, setSettingsSection, translate: t });',
    "  const branchTree = useMemo(() => BRANCH_TREE, []);",
    "  const activeSessionFamily = useMemo(() => ({ root: ROOT_SESSION, subagents: [SUBAGENT] }), []);",
    "  const runningIds = useMemo(() => new Set(), []);",
    "  const renderers = useAppShellToolbarRenderers({",
    '    activeCwd: "/workspace/work", activeExecutionEngine: "pi", activeFileTabId: null, activeSessionFamily,',
    '    activeSwarmCount: 2, activeTopPanel: layout.activeTopPanel, autoNameStatus: { kind: "idle" },',
    '    branchActiveLeafId: "a1", branchSwitchLocked: false, branchTree, checkpointModal: layout.checkpointModal,',
    '    contextUsage: STATS.contextUsage, debugButtonRef: layout.debugButtonRef, handleAutoName: async () => {},',
    '    handleBranchLeafChange: () => {}, handleSelectToolSafetyMode: async (m) => setToolSafetyMode(m),',
    '    handleOpenTerminal: () => {}, handleRightPanelToggle: layout.handleRightPanelToggle, hasSubagentSessions: true,',
    '    locale, mobileToolbarMoreOpen: layout.mobileToolbarMoreOpen, openCheckpointModal: layout.openCheckpointModal,',
    '    openProjectTrustDialog: () => {}, piExecutionReady: true, projectTrust: { requiresTrust: false, trusted: true }, rightPanelOpen: layout.rightPanelOpen,',
    '    selectedSession: ROOT_SESSION, sessionHasBranches: true, sessionStats: STATS, setActiveTopPanel: layout.setActiveTopPanel,',
    '    setCheckpointModal: layout.setCheckpointModal, setMobileToolbarMoreOpen: layout.setMobileToolbarMoreOpen, setRightPanelOpen: layout.setRightPanelOpen,',
    '    setSwarmInitialId: layout.setSwarmInitialId, setSwarmPanelOpen: layout.setSwarmPanelOpen, showChat: true,',
    '    swarmPanelOpen: layout.swarmPanelOpen, terminalTabs: [], toggleTopPanel: layout.toggleTopPanel,',
    '    toolSafetyMode, toolSafetyUpdating: false, topBarRef: layout.topBarRef, translate: t,',
    "  });",
    "  const params = new URLSearchParams(window.location.search);",
    '  const withSidebar = params.get("sidebar") === "1";',
    "  return (",
    "    <>",
    "      <AppShellStyles />",
    '      <div className="ag-app-shell" style={{ height: "100dvh", display: "flex", overflow: "hidden" }}>',
    '        {withSidebar && !isMobile && <aside id="session-sidebar" style={{ width: 260, flexShrink: 0, padding: "12px 10px", background: "var(--ag-shell-bg)" }}><div style={{ fontWeight: 600, fontSize: 15 }}>Pi Agent</div></aside>}',
    '        <div className="ag-center-column" style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>',
    '          <div ref={layout.topBarRef} style={{ flexShrink: 0 }}>',
    '            <AppShellTopBar ctx={{',
    '              ...layout, ...renderers, topbarGitVisible: true, activeCwd: "/workspace/work", activeExecutionEngine: "pi",',
    '              chatConnectionId: null, explorerRefreshKey: 1, handleExplorerRefresh: () => {}, openGitDiffModal: () => {},',
    '              activeSessionFamily, branchActiveLeafId: "a1", branchSwitchLocked: false, branchTree, hasSubagentSessions: true,',
    '              projectTrust: { requiresTrust: false, trusted: true }, handleBranchLeafChange: () => {}, handleOpenSession: async () => {},',
    '              hydrateSelectedSession: () => {}, handleSelectSession: () => {}, locale, piExecutionReady: true, runningSessionIds: runningIds,',
    '              selectedSession: ROOT_SESSION, sessionHasBranches: true, sessionStats: STATS, sessionsWithSelection: [ROOT_SESSION],',
    '              setExplorerRefreshKey: () => {}, setRefreshKey: () => {}, setSessionRefreshKey: () => {}, showChat: true,',
    '              toolSafetyMode, toolSafetyUpdating: false, handleSelectToolSafetyMode: async (m) => setToolSafetyMode(m), translate: t,',
    '            }} />',
    "          </div>",
    '          <div className="ag-chat-canvas-sheet" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: 16 }}>',
    '            <div id="canvas-spacer" style={{ flex: 1, color: "var(--text-dim)", fontSize: 13 }}>工作区空白区域（用于验证点外自动关闭菜单）</div>',
    '            <div className="chat-composer-card" style={{ minHeight: 56, padding: "10px 14px", color: "var(--text-muted)", fontSize: 13 }}>Ask anything...</div>',
    "          </div>",
    "        </div>",
    "      </div>",
    "    </>",
    "  );",
    "}",
    'createRoot(document.getElementById("root")).render(<I18nProvider initialLocale="zh-CN"><InnerFixture /></I18nProvider>);',
  ];
  const clientCode = clientLines.join("\n");

  const bundle = await build({
    stdin: { resolveDir: root, loader: "tsx", contents: clientCode },
    bundle: true,
    write: false,
    outfile: "v130-20-fixture.js",
    format: "iife",
    alias: { "@": root },
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
    define: {
      "process.env.NODE_ENV": '"development"',
      "process.env.NEXT_PUBLIC_APP_VERSION": '"1.30.20"',
      "process.env": JSON.stringify({ NODE_ENV: "development", NEXT_PUBLIC_APP_VERSION: "1.30.20" }),
      process: JSON.stringify({ env: { NODE_ENV: "development", NEXT_PUBLIC_APP_VERSION: "1.30.20" } }),
    },
  });

  const css = [
    await compileSettingsCss(),
    fs.readFileSync(path.join(root, "app/composer.css"), "utf8"),
    fs.readFileSync(path.join(root, "app/swarm.css"), "utf8"),
    fs.readFileSync(path.join(root, "app/checkpoint-ui.css"), "utf8"),
    ...bundle.outputFiles.filter((f) => f.path.endsWith(".css")).map((f) => f.text),
  ].join("\n");

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/bundle.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(bundle.outputFiles.find((f) => f.path.endsWith(".js")).text);
    }
    if (u.pathname === "/api/git/deliver") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({
        status: {
          isGitRepository: true,
          branch: "release/v1.30.0",
          defaultBranch: "main",
          isDefaultBranch: false,
          upstreamRef: "origin/release/v1.30.0",
          hasUpstream: true,
          hasRemote: true,
          remoteName: "origin",
          remoteUrl: null,
          aheadCount: 1,
          behindCount: 0,
          aheadOfDefaultCount: 1,
          hasWorkingTreeChanges: true,
          stagedCount: 0,
          unstagedCount: 2,
          untrackedCount: 0,
          pr: null,
          ghAvailable: false,
          ghHint: null,
        },
      }));
    }
    if (u.pathname.startsWith("/api/")) {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ ok: true, swarms: [], checkpoints: [], entries: [], files: [], gitFiles: [] }));
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end('<!doctype html><html class="dark" data-theme="dark"><head><meta charset="utf-8"><style>' + css + '</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const pageErrors = [];

  try {
    if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true });

    // 1. Foldable 760x844 with 260px sidebar (500px topbar): overflows into ⋮ menu, zero off-screen clipping
    {
      const page = await browser.newPage({ viewport: { width: 760, height: 844 }, deviceScaleFactor: 2 });
      page.on("pageerror", (e) => pageErrors.push("foldable-760: " + e.message));
      await page.goto("http://127.0.0.1:" + port + "/?sidebar=1");
      const trigger = page.locator('[data-topbar-overflow-trigger="true"]');
      await trigger.waitFor();

      const barMetrics = await page.locator(".ag-topbar-bar").evaluate((el) => ({
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        fileToggleRight: el.querySelector(".desktop-file-panel-toggle")?.getBoundingClientRect().right ?? 0,
        barRight: el.getBoundingClientRect().right,
      }));
      assert.ok(barMetrics.scrollWidth <= barMetrics.clientWidth + 1, "Topbar must never clip horizontally: " + JSON.stringify(barMetrics));
      assert.ok(barMetrics.fileToggleRight <= barMetrics.barRight + 1, "Right file panel toggle must stay inside topbar bounds");

      await trigger.click();
      const menu = page.locator('[data-topbar-overflow-menu="true"]');
      await menu.waitFor();
      await page.waitForTimeout(240);
      const menuMetrics = await menu.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        const items = el.querySelectorAll(".ag-topbar-overflow-item");
        return { x: r.x, y: r.y, right: r.right, width: r.width, bg: s.backgroundColor, radius: s.borderRadius, count: items.length };
      });
      assert.equal(menuMetrics.bg, "rgb(23, 23, 27)");
      assert.equal(menuMetrics.radius, "14px");
      assert.ok(menuMetrics.count >= 4, "Overflow menu must list collapsed topbar items");
      assert.ok(menuMetrics.x >= 8 && menuMetrics.right <= 760 - 8, "Menu must stay inside viewport");

      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, "v130-20-overflow-menu-foldable-760.png") });
      }

      // Clicking Checkpoints inside ⋮ closes overflow menu and opens Checkpoints popover cleanly
      await menu.locator('[data-topbar-panel-trigger="checkpoints"]').click();
      assert.equal(await menu.count(), 0, "Clicking item inside ⋮ closes overflow menu");
      await page.locator('[data-checkpoint-modal="true"]').waitFor();

      // Resizing to 1440px & 1540px keeps git inline and bar overflow-free while secondary panels remain tucked inside ⋮
      await page.setViewportSize({ width: 1440, height: 844 });
      await page.locator('[data-topbar-slot="git"]').waitFor();
      await page.locator('[data-topbar-panel-trigger="git"]').click();
      await page.locator('[data-git-delivery-drawer="true"]').waitFor();
      await page.setViewportSize({ width: 1540, height: 844 });
      const wideBar = await page.locator(".ag-topbar-bar").evaluate((el) => ({
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
      }));
      assert.ok(wideBar.scrollWidth <= wideBar.clientWidth + 1, "Wide topbar must never overflow: " + JSON.stringify(wideBar));
      await page.close();
    }

    // 2. Mobile 390x844: vertical ⋮ menu with full labels & zero horizontal strip overlay
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 });
      const page = await context.newPage();
      page.on("pageerror", (e) => pageErrors.push("mobile-390: " + e.message));
      await page.goto("http://127.0.0.1:" + port + "/");
      const mobTrigger = page.locator('[data-mobile-toolbar-more="true"]');
      await mobTrigger.waitFor();

      const mobBar = await page.locator(".ag-topbar-bar").evaluate((el) => ({
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        statsVisible: getComputedStyle(el.querySelector('[data-mobile-toolbar-stats="true"]')).visibility === "visible",
      }));
      assert.ok(mobBar.scrollWidth <= mobBar.clientWidth + 1, "Mobile topbar must not overflow: " + JSON.stringify(mobBar));
      assert.equal(mobBar.statsVisible, true);

      await mobTrigger.click();
      const mobMenu = page.locator('#mobile-toolbar-actions[data-topbar-overflow-menu="true"]');
      await mobMenu.waitFor();
      await page.waitForTimeout(240);
      // Stats bar remains unobstructed horizontally beneath ⋮ icon
      const statsVisibleWhileOpen = await page.locator('[data-mobile-toolbar-stats="true"]').evaluate((el) => getComputedStyle(el).visibility);
      assert.equal(statsVisibleWhileOpen, "visible");
      assert.ok((await mobMenu.locator(".ag-topbar-overflow-item").count()) >= 8);

      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, "v130-20-overflow-menu-mobile-390.png") });
      }

      // Escape closes ⋮ menu cleanly
      await page.keyboard.press("Escape");
      assert.equal(await mobMenu.count(), 0);
      await context.close();
    }

    assert.deepEqual(pageErrors, []);
    console.log(JSON.stringify({ status: "passed", version: "1.30.20" }));
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
