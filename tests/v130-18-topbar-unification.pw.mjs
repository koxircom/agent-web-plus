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

test("v1.30.18 topbar menus share unified Antigravity popover chrome, mutual exclusion, two-tier sizing, and viewport bounds", async () => {
  const clientLines = [
    'import React, { useMemo, useState } from "react";',
    'import { createRoot } from "react-dom/client";',
    'import { I18nProvider, useI18n } from "./hooks/useI18n";',
    'import { useIsMobile, useIsNarrowMobile } from "./hooks/useIsMobile";',
    'import { AppShellStyles } from "./components/app-shell/AppShellStyles";',
    'import { AppShellTopBar } from "./components/app-shell/AppShellTopBar";',
    'import { useAppShellLayoutAndPanels } from "./components/app-shell/useAppShellLayoutAndPanels";',
    'import { useAppShellToolbarRenderers } from "./components/app-shell/AppShellToolbar";',
    'import { buildUnifiedTasksSnapshot } from "./lib/unified-tasks";',
    'const ROOT_SESSION = { id: "sess-v13018", path: "/tmp/s.jsonl", cwd: "/workspace/work", name: "顶栏统一回归会话", created: "2026-12-06T00:00:00.000Z", modified: "2026-12-06T01:00:00.000Z", messageCount: 6, firstMessage: "排查顶栏菜单统一样式" };',
    'const SUBAGENT = { id: "sub-v13018-1", path: "/tmp/sub.jsonl", cwd: "/workspace/work", name: "检查顶栏菜单", created: "2026-12-06T00:10:00.000Z", modified: "2026-12-06T00:55:00.000Z", messageCount: 3, relation: { kind: "subagent", parentSessionId: "sess-v13018", profile: "scout", description: "核查顶栏交互一致性", status: "completed" } };',
    'const BRANCH_TREE = [{ entry: { type: "message", id: "u1", parentId: null, timestamp: "t1", message: { role: "user", content: [{ type: "text", text: "方案A还是方案B" }] } }, children: [{ entry: { type: "message", id: "a1", parentId: "u1", timestamp: "t2", message: { role: "assistant", content: [{ type: "text", text: "分支一：全顶栏下滑浮层" }] } }, children: [] }, { entry: { type: "message", id: "a2", parentId: "u1", timestamp: "t3", message: { role: "assistant", content: [{ type: "text", text: "分支二：混排弹窗模式" }] } }, children: [] }] }];',
    'const STATS = { sessionId: "sess-v13018", sessionName: "WireGuard代理分流与出海网络配置优化", sessionFile: "/root/.pi/agent/sessions/--workspace-work--/2026-11-04T05-13-57_01a1a4fa.jsonl", totalActiveMs: 1250000, userMessages: 58, assistantMessages: 1519, toolCalls: 1723, toolResults: 1720, totalMessages: 3310, tokens: { input: 45206009, output: 929581, cacheRead: 588536912, cacheWrite: 0, total: 634672502 }, contextUsage: { tokens: 217900, contextWindow: 500000, percent: 43.6 }, cost: 16.0739 };',
    'function InnerFixture() {',
    '  const isMobile = useIsMobile();',
    '  const isNarrowMobile = useIsNarrowMobile();',
    '  const { t, locale } = useI18n();',
    '  const [, setSettingsSection] = useState(null);',
    '  const [toolSafetyMode, setToolSafetyMode] = useState("confirm_destructive");',
    '  const layout = useAppShellLayoutAndPanels({ initialSidebarCollapsed: false, isMobile, isNarrowMobile, selectedSession: ROOT_SESSION, newSessionDraftId: "d1", hasSubagentSessions: true, setSettingsSection, translate: t });',
    '  const branchTree = useMemo(() => BRANCH_TREE, []);',
    '  const activeSessionFamily = useMemo(() => ({ root: ROOT_SESSION, subagents: [SUBAGENT] }), []);',
    '  const runningIds = useMemo(() => new Set(), []);',
    '  const tasksSnapshot = useMemo(() => buildUnifiedTasksSnapshot({ piSubagents: [SUBAGENT], runningSessionIds: runningIds, swarmBoards: [{ id: "sw-1", title: "顶栏统一回归测试", goal: "验证协作下拉面板统一外观", status: "running", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), workerCount: 1, completedWorkers: 0, activeWorkers: 1, workingWorkers: 1, waitingDecisionWorkers: 0, failedWorkers: 0, unmergedWorkers: 0, unverifiedWorkers: 0, messageCount: 1 }], locale }), [runningIds, locale]);',
    '  const renderers = useAppShellToolbarRenderers({',
    '    activeCwd: "/workspace/work", activeExecutionEngine: "pi", activeFileTabId: null, activeSessionFamily,',
    '    activeSwarmCount: 1, activeTopPanel: layout.activeTopPanel, autoNameStatus: { kind: "idle" },',
    '    branchActiveLeafId: "a1", branchSwitchLocked: false, branchTree, checkpointModal: layout.checkpointModal,',
    '    contextUsage: STATS.contextUsage, debugButtonRef: layout.debugButtonRef, handleAutoName: async () => {},',
    '    handleBranchLeafChange: () => {}, handleSelectToolSafetyMode: async (m) => setToolSafetyMode(m),',
    '    handleOpenTerminal: () => {}, handleRightPanelToggle: () => {}, hasSubagentSessions: true, locale,',
    '    mobileToolbarMoreOpen: layout.mobileToolbarMoreOpen, openCheckpointModal: layout.openCheckpointModal,',
    '    openProjectTrustDialog: () => {}, piExecutionReady: true, projectTrust: null, rightPanelOpen: layout.rightPanelOpen,',
    '    selectedSession: ROOT_SESSION, sessionHasBranches: true, sessionStats: STATS, tasksSnapshot,',
    '    setActiveTopPanel: layout.setActiveTopPanel, setCheckpointModal: layout.setCheckpointModal,',
    '    setMobileToolbarMoreOpen: layout.setMobileToolbarMoreOpen, setRightPanelOpen: layout.setRightPanelOpen,',
    '    setSwarmInitialId: layout.setSwarmInitialId, setSwarmPanelOpen: layout.setSwarmPanelOpen,',
    '    showChat: true, swarmPanelOpen: layout.swarmPanelOpen, terminalTabs: [], toggleTopPanel: layout.toggleTopPanel,',
    '    toolSafetyMode, toolSafetyUpdating: false, topBarRef: layout.topBarRef, translate: t,',
    '  });',
    '  const params = new URLSearchParams(window.location.search);',
    '  const withSidebar = params.get("sidebar") === "1";',
    '  return (',
    '    <>',
    '      <AppShellStyles />',
    '      <div className="ag-app-shell" style={{ height: "100dvh", display: "flex", overflow: "hidden" }}>',
    '        {withSidebar && <aside id="session-sidebar" style={{ width: 260, flexShrink: 0, padding: "12px 10px", background: "var(--ag-shell-bg)" }}><div style={{ fontWeight: 600 }}>Pi Agent</div></aside>}',
    '        <div className="ag-center-column" style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>',
    '          <div ref={layout.topBarRef} style={{ flexShrink: 0 }}>',
    '            <AppShellTopBar ctx={{',
    '              ...layout, ...renderers, topbarGitVisible: true, activeCwd: "/workspace/work", activeExecutionEngine: "pi", tasksSnapshot, swarmBoardsCount: 1,',
    '              chatConnectionId: null, explorerRefreshKey: 1, handleExplorerRefresh: () => {}, openGitDiffModal: () => {},',
    '              activeSessionFamily, branchActiveLeafId: "a1", branchSwitchLocked: false, branchTree,',
    '              handleBranchLeafChange: () => {}, handleOpenSession: async () => {}, hydrateSelectedSession: () => {},',
    '              handleSelectSession: () => {}, locale, piExecutionReady: true, runningSessionIds: runningIds,',
    '              selectedSession: ROOT_SESSION, sessionHasBranches: true, sessionStats: STATS, sessionsWithSelection: [ROOT_SESSION],',
    '              setExplorerRefreshKey: () => {}, setRefreshKey: () => {}, setSessionRefreshKey: () => {}, showChat: true,',
    '              toolSafetyMode, toolSafetyUpdating: false, handleSelectToolSafetyMode: async (m) => setToolSafetyMode(m), translate: t,',
    '            }} />',
    '          </div>',
    '          <div className="ag-chat-canvas-sheet" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: 16 }}>',
    '            <div id="canvas-spacer" style={{ flex: 1, color: "var(--text-dim)", fontSize: 13 }}>主对话工作区（点空白应关闭已展开顶栏菜单）</div>',
    '            <div className="chat-composer-card" data-test-composer="true" style={{ minHeight: 56, padding: "10px 14px", color: "var(--text-muted)", fontSize: 13 }}>输入消息...</div>',
    '          </div>',
    '        </div>',
    '      </div>',
    '    </>',
    '  );',
    '}',
    'createRoot(document.getElementById("root")).render(<I18nProvider initialLocale="zh-CN"><InnerFixture /></I18nProvider>);',
  ];
  const clientCode = clientLines.join("\n");

  const bundle = await build({
    stdin: { resolveDir: root, loader: "tsx", contents: clientCode },
    bundle: true,
    write: false,
    outfile: "v130-18-fixture.js",
    format: "iife",
    alias: { "@": root },
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
    define: {
      "process.env.NODE_ENV": '"development"',
      "process.env.NEXT_PUBLIC_APP_VERSION": '"1.30.18"',
      "process.env": JSON.stringify({ NODE_ENV: "development", NEXT_PUBLIC_APP_VERSION: "1.30.18" }),
      process: JSON.stringify({ env: { NODE_ENV: "development", NEXT_PUBLIC_APP_VERSION: "1.30.18" } }),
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
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/api/git/deliver") {
      return res.end(JSON.stringify({
        status: {
          isGitRepository: true,
          branch: "release/v1.30.0",
          defaultBranch: "main",
          isDefaultBranch: false,
          upstreamRef: "origin/release/v1.30.0",
          hasUpstream: true,
          hasRemote: true,
          hasWorkingTreeChanges: true,
          aheadCount: 1,
          behindCount: 0,
          aheadOfDefaultCount: 1,
          ghAvailable: true,
          pr: null,
        },
      }));
    }
    if (u.pathname === "/api/swarm") {
      return res.end(JSON.stringify({
        swarms: [{ id: "sw-1", title: "顶栏统一回归测试", goal: "验证协作下拉面板统一外观", status: "running", workers: [], activeWorkers: 1 }],
        activeCount: 1,
      }));
    }
    if (u.pathname === "/api/swarm/sw-1") {
      return res.end(JSON.stringify({
        swarm: {
          version: 1,
          id: "sw-1",
          title: "顶栏统一回归测试",
          goal: "验证协作下拉面板统一外观",
          status: "running",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          workers: [
            { id: "w1", name: "ui-unified", role: "界面统合", task: "全部菜单统一为顶栏下拉", status: "running", outcome: "pending", needs: [], isolation: "shared", gateRepairs: 0 },
          ],
          messages: [
            { id: "m1", seq: 1, from: "coordinator", text: "全部顶栏浮层已收口统一", kind: "update", timestamp: new Date().toISOString() },
          ],
        },
        diffs: [],
      }));
    }
    if (u.pathname === "/api/sessions/sess-v13018/checkpoints") {
      return res.end(JSON.stringify({
        ok: true,
        isGitRepo: true,
        checkpoints: [
          {
            id: "000002-turn-2",
            ref: "refs/awp/checkpoints/sess-v13018/000002-turn-2",
            turnId: "turn-2",
            createdAt: new Date(Date.now() - 180000).toISOString(),
            summary: "顶栏交互与视觉规范统一",
            changedFilesCount: 5,
            hasConversationAnchor: true,
          },
        ],
      }));
    }
    if (u.pathname === "/api/agent/debug") {
      return res.end(JSON.stringify({
        now: Date.now(),
        server: { version: "1.30.18", uptimeMs: 120000, idleTimeoutMs: 0, heartbeatMs: 15000, wrappers: { active: 0, attached: 0 }, terminals: { active: 0 } },
        sessions: [{ sessionId: "sess-v13018", status: "idle", running: false, streamCount: 0 }],
      }));
    }
    if (u.pathname === "/") {
      res.setHeader("content-type", "text/html");
      return res.end('<!DOCTYPE html><html class="dark" data-theme="dark"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + css + 'html,body,#root{height:100%;margin:0;background:var(--ag-shell-bg)}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
    }
    return res.end(JSON.stringify({ success: true, mode: "confirm_destructive", handoffs: [] }));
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
    if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true });

    const assertPopoverContract = async (page, panelKind, vw, vh, expectedTier, expectedTop) => {
      await page.waitForTimeout(240);
      const popovers = page.locator('[data-ag-topbar-popover="true"]');
      assert.equal(await popovers.count(), 1, panelKind + ": strictly one popover must be visible at a time");
      const info = await popovers.first().evaluate((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          bg: s.backgroundColor,
          radius: s.borderRadius,
          opacity: s.opacity,
          anim: el.classList.contains("pi-native-menu-motion"),
        };
      });
      assert.equal(info.opacity, "1", panelKind + ": settled popover must be opaque");
      assert.equal(info.bg, "rgb(23, 23, 27)", panelKind + ": must use #17171b dark menu background");
      assert.equal(info.radius, "14px", panelKind + ": must use 14px rounded corners");
      assert.equal(info.anim, true, panelKind + ": must use shared pi-native-menu-motion");
      assert.ok(Math.abs(info.y - expectedTop) <= 2, panelKind + ": top (" + info.y + ") must align to " + expectedTop);
      assert.ok(info.x >= 8 && info.x + info.width <= vw - 8, panelKind + ": clipped horizontally: " + JSON.stringify(info));
      assert.ok(info.y + info.height <= vh - 8, panelKind + ": clipped vertically: " + JSON.stringify(info));
      if (vw > 640) {
        if (expectedTier === "compact") assert.ok(info.width <= 420, panelKind + ": compact tier exceeded 420px (" + info.width + ")");
        else assert.ok(info.width <= 860, panelKind + ": wide tier exceeded 860px (" + info.width + ")");
      }
      assert.equal(await page.locator('[data-test-composer="true"]').isVisible(), true, panelKind + ": bottom composer must stay visible");
      assert.equal(await page.locator(".swarm-panel-backdrop, .cp-backdrop").count(), 0, panelKind + ": must not render fullscreen dimming backdrop");
    };

    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      page.on("pageerror", (e) => pageErrors.push("desktop: " + e.message));
      await page.goto("http://127.0.0.1:" + port + "/?sidebar=1");
      await page.locator('[data-topbar-panel-trigger="tasks"]').waitFor();
      const expectedTop = 46;

      const openTopbarTrigger = async (kind) => {
        const direct = page.locator(`[data-topbar-panel-trigger="${kind}"]:visible`);
        if ((await direct.count()) > 0) {
          await direct.first().click();
          return;
        }
        await page.locator('[data-topbar-overflow-trigger="true"]').click();
        await page.locator(`[data-topbar-overflow-menu="true"] [data-topbar-panel-trigger="${kind}"]`).click();
      };

      await openTopbarTrigger("tasks");
      await page.locator('[data-unified-tasks-popover="true"]').waitFor();
      await assertPopoverContract(page, "tasks-1280", 1280, 800, "compact", expectedTop);
      if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "v130-18-topbar-tasks-desktop-1280.png") });

      await page.locator('[data-unified-tasks-popover="true"] [data-swarm-trigger="true"]').first().click();
      await page.locator('[data-swarm-panel="true"]').waitFor();
      await assertPopoverContract(page, "swarm-1280", 1280, 800, "wide", expectedTop);
      if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "v130-18-topbar-swarm-desktop-1280.png") });

      await openTopbarTrigger("checkpoints");
      await page.locator('[data-checkpoint-modal="true"]').waitFor();
      await assertPopoverContract(page, "checkpoints-1280", 1280, 800, "wide", expectedTop);
      if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "v130-18-topbar-checkpoints-desktop-1280.png") });

      await openTopbarTrigger("session");
      await page.locator(".session-info-popover").waitFor();
      await assertPopoverContract(page, "session-1280", 1280, 800, "wide", expectedTop);
      const afterContent = await page.locator(".session-info-popover").evaluate((el) => getComputedStyle(el, "::after").content);
      assert.equal(afterContent, "none", "session-info-popover must not render diagonal light-wash pseudo element");
      if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "v130-18-topbar-session-desktop-1280.png") });

      await openTopbarTrigger("branches");
      await assertPopoverContract(page, "branches-1280", 1280, 800, "compact", expectedTop);

      await openTopbarTrigger("safety");
      await page.locator('[data-safety-mode-menu="true"]').waitFor();
      await assertPopoverContract(page, "safety-1280", 1280, 800, "compact", expectedTop);

      // GitDeliveryPanel defers initial /api/git/deliver probe by 1200ms on boot; wait until it mounts inline or overflows into ⋮
      await page.locator('[data-topbar-panel-trigger="git"]:visible, [data-topbar-overflow-trigger="true"]:visible').first().waitFor();
      await openTopbarTrigger("git");
      await page.locator('[data-git-delivery-drawer="true"]').waitFor();
      await assertPopoverContract(page, "git-1280", 1280, 800, "compact", expectedTop);

      await page.locator("#canvas-spacer").click();
      assert.equal(await page.locator('[data-ag-topbar-popover="true"]').count(), 0, "Clicking canvas outside popover must close active topbar menu");

      await openTopbarTrigger("debug");
      await page.locator(".debug-panel").waitFor();
      await assertPopoverContract(page, "debug-1280", 1280, 800, "wide", expectedTop);
      await page.keyboard.press("Escape");
      assert.equal(await page.locator('[data-ag-topbar-popover="true"]').count(), 0, "Escape must close active topbar menu");

      await page.close();
    }

    {
      const page = await browser.newPage({ viewport: { width: 760, height: 844 } });
      page.on("pageerror", (e) => pageErrors.push("foldable: " + e.message));
      await page.goto("http://127.0.0.1:" + port + "/?sidebar=1");
      const directTasks = page.locator('[data-topbar-panel-trigger="tasks"]:visible');
      if ((await directTasks.count()) > 0) {
        await directTasks.first().click();
      } else {
        await page.locator('[data-topbar-overflow-trigger="true"]').click();
        await page.locator('[data-topbar-overflow-menu="true"] [data-topbar-panel-trigger="tasks"]').click();
      }
      await page.locator('[data-unified-tasks-popover="true"]').waitFor();
      await page.locator('[data-unified-tasks-popover="true"] [data-swarm-trigger="true"]').first().click();
      await page.locator('[data-swarm-panel="true"]').waitFor();
      await assertPopoverContract(page, "swarm-760", 760, 844, "wide", 46);
      if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "v130-18-topbar-swarm-foldable-760.png") });
      await page.close();
    }

    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
      const page = await context.newPage();
      page.on("pageerror", (e) => pageErrors.push("mobile: " + e.message));
      await page.goto("http://127.0.0.1:" + port + "/");
      await page.locator('[data-mobile-toolbar-more="true"]').click();
      const mobileSafetyBtn = page.locator('[data-topbar-overflow-menu="true"] [data-topbar-panel-trigger="safety"]');
      await mobileSafetyBtn.click();
      await page.locator('[data-safety-mode-menu="true"]').waitFor();
      await assertPopoverContract(page, "safety-mobile-390", 390, 844, "compact", 42);
      if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "v130-18-topbar-safety-mobile-390.png") });
      await context.close();
    }

    assert.deepEqual(pageErrors, []);
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
