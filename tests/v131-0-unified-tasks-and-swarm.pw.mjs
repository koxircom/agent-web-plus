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

test("v1.31.0 unified tasks & collab entry, truthful badge, minimal/advanced Swarm create, collapsed log, and subagent return bar across 1280/760/390", async () => {
  const clientLines = [
    'import React, { useMemo, useState } from "react";',
    'import { createRoot } from "react-dom/client";',
    'import { I18nProvider, useI18n } from "./hooks/useI18n";',
    'import { useIsMobile, useIsNarrowMobile } from "./hooks/useIsMobile";',
    'import { AppShellStyles } from "./components/app-shell/AppShellStyles";',
    'import { AppShellTopBar } from "./components/app-shell/AppShellTopBar";',
    'import { useAppShellLayoutAndPanels } from "./components/app-shell/useAppShellLayoutAndPanels";',
    'import { useAppShellToolbarRenderers } from "./components/app-shell/AppShellToolbar";',
    'import { ChatWindow } from "./components/ChatWindow";',
    'import { buildUnifiedTasksSnapshot } from "./lib/unified-tasks";',
    'const ROOT_SESSION = { id: "root-v131", path: "/tmp/root-v131.jsonl", cwd: "/workspace/work", name: "主对话：架构重构与 UI 收口", created: "2026-12-06T00:00:00.000Z", modified: "2026-12-06T04:00:00.000Z", messageCount: 8, firstMessage: "主对话工作台" };',
    'const HISTORY_SUBS = Array.from({ length: 8 }, (_, i) => ({',
    '  id: "sub-hist-" + i,',
    '  path: "/tmp/sub-hist-" + i + ".jsonl",',
    '  cwd: "/workspace/work",',
    '  name: "历史子任务 " + (i + 1),',
    '  created: "2026-12-05T00:00:00.000Z",',
    '  modified: "2026-12-05T0" + i + ":00:00.000Z",',
    '  messageCount: 4,',
    '  relation: { kind: "subagent", parentSessionId: "root-v131", profile: "scout", description: "历史调研任务 " + (i + 1), status: i < 2 ? "running" : "completed" },',
    '}));',
    'const LIVE_SUB = {',
    '  id: "sub-live-v131",',
    '  path: "/tmp/sub-live-v131.jsonl",',
    '  cwd: "/workspace/work",',
    '  name: "实时排查接口耗时",',
    '  created: "2026-12-06T03:00:00.000Z",',
    '  modified: "2026-12-06T03:55:00.000Z",',
    '  messageCount: 3,',
    '  relation: { kind: "subagent", parentSessionId: "root-v131", profile: "worker", description: "排查顶栏接口耗时并定位冗余轮询", status: "running" },',
    '};',
    'const IDLE_SWARM = { id: "sw-idle", title: "历史已合并任务", goal: "已完成并合入", status: "completed", createdAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-05T02:00:00.000Z", workerCount: 2, completedWorkers: 2, activeWorkers: 0, workingWorkers: 0, waitingDecisionWorkers: 0, failedWorkers: 0, unmergedWorkers: 0, unverifiedWorkers: 0, messageCount: 2 };',
    'const ACTIVE_SWARMS = [',
    '  { id: "sw-wait", title: "等待确认重构方案", goal: "等待用户拍板 Worktree 策略", status: "running", createdAt: "2026-12-06T03:10:00.000Z", updatedAt: "2026-12-06T03:58:00.000Z", workerCount: 2, completedWorkers: 1, activeWorkers: 1, workingWorkers: 0, waitingDecisionWorkers: 1, failedWorkers: 0, unmergedWorkers: 0, unverifiedWorkers: 0, messageCount: 3 },',
    '  { id: "sw-review", title: "待合入 Worktree 分支", goal: "完成代码并生成 Diff 待审阅", status: "completed", createdAt: "2026-12-06T02:00:00.000Z", updatedAt: "2026-12-06T03:40:00.000Z", workerCount: 2, completedWorkers: 2, activeWorkers: 0, workingWorkers: 0, waitingDecisionWorkers: 0, failedWorkers: 0, unmergedWorkers: 1, unverifiedWorkers: 0, messageCount: 2 },',
    '];',
    'const BRANCH_TREE = [{ entry: { type: "message", id: "u1", parentId: null, timestamp: "t1", message: { role: "user", content: [{ type: "text", text: "分支" }] } }, children: [] }];',
    'const STATS = { sessionId: "root-v131", sessionName: ROOT_SESSION.name, sessionFile: ROOT_SESSION.path, totalActiveMs: 120000, userMessages: 4, assistantMessages: 4, toolCalls: 2, toolResults: 2, totalMessages: 10, tokens: { input: 2000, output: 800, cacheRead: 1000, cacheWrite: 0, total: 3800 }, contextUsage: { tokens: 12000, contextWindow: 200000, percent: 6.0 }, cost: 0.05 };',
    'function Fixture() {',
    '  const isMobile = useIsMobile();',
    '  const isNarrowMobile = useIsNarrowMobile();',
    '  const { t, locale } = useI18n();',
    '  const params = new URLSearchParams(window.location.search);',
    '  const mode = params.get("mode") || "idle";',
    '  const withSidebar = params.get("sidebar") === "1";',
    '  const [, setSettingsSection] = useState(null);',
    '  const [toolSafetyMode, setToolSafetyMode] = useState("confirm_destructive");',
    '  const [selectedId, setSelectedId] = useState(mode === "subagent" ? "sub-live-v131" : "root-v131");',
    '  const allSessions = useMemo(() => [ROOT_SESSION, LIVE_SUB, ...HISTORY_SUBS], []);',
    '  const selectedSession = useMemo(() => allSessions.find((s) => s.id === selectedId) || ROOT_SESSION, [allSessions, selectedId]);',
    '  const subagents = useMemo(() => (mode === "idle" ? HISTORY_SUBS : [LIVE_SUB, ...HISTORY_SUBS]), [mode]);',
    '  const activeSessionFamily = useMemo(() => ({ root: ROOT_SESSION, subagents }), [subagents]);',
    '  const runningIds = useMemo(() => (mode === "idle" ? new Set() : new Set(["sub-live-v131"])), [mode]);',
    '  const swarmBoards = useMemo(() => (mode === "idle" ? [IDLE_SWARM] : ACTIVE_SWARMS), [mode]);',
    '  const tasksSnapshot = useMemo(() => buildUnifiedTasksSnapshot({ piSubagents: subagents, runningSessionIds: runningIds, swarmBoards, locale }), [subagents, runningIds, swarmBoards, locale]);',
    '  const layout = useAppShellLayoutAndPanels({ initialSidebarCollapsed: false, isMobile, isNarrowMobile, selectedSession, newSessionDraftId: "d1", hasSubagentSessions: true, setSettingsSection, translate: t });',
    '  const branchTree = useMemo(() => BRANCH_TREE, []);',
    '  const parentSession = selectedSession.relation?.kind === "subagent" ? { id: ROOT_SESSION.id, title: ROOT_SESSION.name } : null;',
    '  const renderers = useAppShellToolbarRenderers({',
    '    activeCwd: "/workspace/work", activeExecutionEngine: "pi", activeFileTabId: null, activeSessionFamily,',
    '    activeSwarmCount: tasksSnapshot.badgeCount, activeTopPanel: layout.activeTopPanel, autoNameStatus: { kind: "idle" },',
    '    branchActiveLeafId: "u1", branchSwitchLocked: false, branchTree, checkpointModal: layout.checkpointModal,',
    '    contextUsage: STATS.contextUsage, debugButtonRef: layout.debugButtonRef, handleAutoName: async () => {},',
    '    handleBranchLeafChange: () => {}, handleSelectToolSafetyMode: async (m) => setToolSafetyMode(m),',
    '    handleOpenTerminal: () => {}, handleRightPanelToggle: () => {}, hasSubagentSessions: true, locale,',
    '    mobileToolbarMoreOpen: layout.mobileToolbarMoreOpen, openCheckpointModal: layout.openCheckpointModal,',
    '    openProjectTrustDialog: () => {}, piExecutionReady: true, projectTrust: null, rightPanelOpen: layout.rightPanelOpen,',
    '    selectedSession, sessionHasBranches: true, sessionStats: STATS, tasksSnapshot,',
    '    setActiveTopPanel: layout.setActiveTopPanel, setCheckpointModal: layout.setCheckpointModal,',
    '    setMobileToolbarMoreOpen: layout.setMobileToolbarMoreOpen, setRightPanelOpen: layout.setRightPanelOpen,',
    '    setSwarmInitialId: layout.setSwarmInitialId, setSwarmPanelOpen: layout.setSwarmPanelOpen,',
    '    showChat: true, swarmPanelOpen: layout.swarmPanelOpen, terminalTabs: [], toggleTopPanel: layout.toggleTopPanel,',
    '    toolSafetyMode, toolSafetyUpdating: false, topBarRef: layout.topBarRef, translate: t,',
    '  });',
    '  return (',
    '    <>',
    '      <AppShellStyles />',
    '      <div className="ag-app-shell" style={{ height: "100dvh", display: "flex", overflow: "hidden" }}>',
    '        {withSidebar && !isMobile && <aside id="session-sidebar" style={{ width: 260, flexShrink: 0, padding: "12px 10px", background: "var(--ag-shell-bg)" }}><div style={{ fontWeight: 600 }}>Pi Agent</div></aside>}',
    '        <div className="ag-center-column" style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>',
    '          <div ref={layout.topBarRef} style={{ flexShrink: 0 }}>',
    '            <AppShellTopBar ctx={{',
    '              ...layout, ...renderers, activeCwd: "/workspace/work", activeExecutionEngine: "pi",',
    '              activeSessionFamily, activeSwarmCount: tasksSnapshot.badgeCount, tasksSnapshot, swarmBoardsCount: swarmBoards.length, parentSession,',
    '              chatConnectionId: null, explorerRefreshKey: 1, handleExplorerRefresh: () => {}, openGitDiffModal: () => {},',
    '              branchActiveLeafId: "u1", branchSwitchLocked: false, branchTree,',
    '              handleBranchLeafChange: () => {}, handleOpenSession: async (id) => setSelectedId(id), hydrateSelectedSession: () => {},',
    '              handleSelectSession: (s) => setSelectedId(s.id), locale, piExecutionReady: true, runningSessionIds: runningIds,',
    '              selectedSession, sessionHasBranches: true, sessionStats: STATS, sessionsWithSelection: allSessions,',
    '              setExplorerRefreshKey: () => {}, setRefreshKey: () => {}, setSessionRefreshKey: () => {}, showChat: true,',
    '              toolSafetyMode, toolSafetyUpdating: false, handleSelectToolSafetyMode: async (m) => setToolSafetyMode(m), translate: t,',
    '            }} />',
    '          </div>',
    '          <div className="ag-chat-canvas-sheet" data-active-session-id={selectedSession.id} style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden", position: "relative" }}>',
    '            {mode === "subagent" ? (',
    '              <ChatWindow key={selectedSession.id} session={selectedSession} sessionRunning={runningIds.has(selectedSession.id)} newSessionCwd={null} newSessionDraftKey={null} parentSession={parentSession} onReturnToParent={(pid) => setSelectedId(pid)} />',
    '            ) : (',
    '              <div id="canvas-spacer" style={{ flex: 1, padding: 16, color: "var(--text-dim)", fontSize: 13 }}>当前对话：{selectedSession.name}</div>',
    '            )}',
    '          </div>',
    '        </div>',
    '      </div>',
    '    </>',
    '  );',
    '}',
    'createRoot(document.getElementById("root")).render(<I18nProvider initialLocale="zh-CN"><Fixture /></I18nProvider>);',
  ];

  const bundle = await build({
    stdin: { resolveDir: root, loader: "tsx", contents: clientLines.join("\n") },
    bundle: true,
    write: false,
    outfile: "v131-0-fixture.js",
    format: "iife",
    alias: { "@": root },
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
    define: {
      "process.env.NODE_ENV": '"development"',
      "process.env.NEXT_PUBLIC_APP_VERSION": '"1.31.0"',
      "process.env": JSON.stringify({ NODE_ENV: "development", NEXT_PUBLIC_APP_VERSION: "1.31.0" }),
      process: JSON.stringify({ env: { NODE_ENV: "development", NEXT_PUBLIC_APP_VERSION: "1.31.0" } }),
    },
  });

  const css = [
    await compileSettingsCss(),
    fs.readFileSync(path.join(root, "app/composer.css"), "utf8"),
    fs.readFileSync(path.join(root, "app/swarm.css"), "utf8"),
    fs.readFileSync(path.join(root, "app/checkpoint-ui.css"), "utf8"),
    ...bundle.outputFiles.filter((f) => f.path.endsWith(".css")).map((f) => f.text),
  ].join("\n");

  const activeBoardDetail = {
    version: 1,
    id: "sw-wait",
    title: "等待确认重构方案",
    goal: "等待用户拍板 Worktree 策略",
    status: "running",
    createdAt: "2026-12-06T03:10:00.000Z",
    updatedAt: "2026-12-06T03:58:00.000Z",
    workers: [
      {
        id: "w-1",
        name: "scout-1",
        role: "架构分析",
        task: "排查顶栏三入口架构与状态真值",
        status: "waiting_decision",
        outcome: "pending",
        needs: [],
        isolation: "worktree",
        worktreeBranch: "swarm/sw-wait/scout-1",
        gateRepairs: 0,
        pendingDecision: {
          question: "是否保留 Worktree diff 到主分支交付弹窗联动？",
          options: ["保留直达交付弹窗", "仅在面板展示"],
          requestedAt: new Date().toISOString(),
        },
      },
      {
        id: "w-2",
        name: "ui-worker",
        role: "前端收口",
        task: "收口 UnifiedTasksPopover 与子会话返回条",
        status: "working",
        outcome: "pending",
        needs: [],
        isolation: "worktree",
        worktreeBranch: "swarm/sw-wait/ui-worker",
        gateRepairs: 0,
      },
    ],
    messages: [
      { seq: 1, from: "coordinator", mentions: ["all"], text: "协同已启动，开始并行排查 @all", createdAt: new Date(Date.now() - 40000).toISOString(), kind: "update" },
      { seq: 2, from: "scout-1", mentions: ["ui-worker"], text: "请 @ui-worker 对齐 420px compact 浮层规范", createdAt: new Date(Date.now() - 20000).toISOString(), kind: "update" },
      { seq: 3, from: "scout-1", mentions: [], text: "等待人工拍板交付联动策略", createdAt: new Date(Date.now() - 5000).toISOString(), kind: "decision" },
    ],
    diffSummaries: [
      {
        workerId: "w-1",
        workerName: "scout-1",
        branch: "swarm/sw-wait/scout-1",
        isolation: "worktree",
        hasChanges: true,
        filesChanged: 2,
        insertions: 48,
        deletions: 12,
        files: [{ path: "components/app-shell/AppShellTopBar.tsx", status: "modified", additions: 48, deletions: 12 }],
        merged: false,
        cleanedUp: false,
        canMerge: true,
      },
    ],
  };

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
          branch: "release/v1.31.0",
          defaultBranch: "main",
          isDefaultBranch: false,
          upstreamRef: "origin/release/v1.31.0",
          hasUpstream: true,
          hasRemote: true,
          hasWorkingTreeChanges: true,
          aheadCount: 1,
          behindCount: 0,
          aheadOfDefaultCount: 1,
          stagedCount: 0,
          unstagedCount: 2,
          untrackedCount: 0,
          ghAvailable: false,
          pr: null,
        },
      }));
    }
    if (u.pathname === "/api/swarm") {
      return res.end(JSON.stringify({
        swarms: [
          {
            id: "sw-wait",
            title: activeBoardDetail.title,
            goal: activeBoardDetail.goal,
            status: "running",
            createdAt: activeBoardDetail.createdAt,
            updatedAt: activeBoardDetail.updatedAt,
            workerCount: 2,
            doneWorkers: 0,
            activeWorkers: 1,
            waitingDecisionWorkers: 1,
            workingWorkers: 1,
            unmergedWorkers: 1,
            failedWorkers: 0,
            messageCount: 3,
          },
        ],
        activeCount: 1,
      }));
    }
    if (u.pathname === "/api/swarm/sw-wait") {
      return res.end(JSON.stringify({ swarm: activeBoardDetail, diffs: activeBoardDetail.diffSummaries }));
    }
    if (u.pathname.endsWith("/events")) {
      res.setHeader("content-type", "text/event-stream");
      res.write("data: " + JSON.stringify({
        type: "connected",
        isStreaming: false,
        queuedMessages: { steering: [], followUp: [] },
        pendingExtensionUiIds: [],
      }) + "\n\n");
      return;
    }
    if (u.pathname.startsWith("/api/agent/")) {
      return res.end(JSON.stringify({
        success: true,
        running: u.pathname.includes("sub-live-v131"),
        runtimeAlive: u.pathname.includes("sub-live-v131"),
        pendingExtensionUiRequests: [],
        state: {
          isStreaming: false,
          isPromptRunning: u.pathname.includes("sub-live-v131"),
          queuedMessages: { steering: [], followUp: [] },
          model: { provider: "openai", modelId: "gpt-5", id: "gpt-5" },
          thinkingLevel: "medium",
        },
      }));
    }
    if (u.pathname.endsWith("/navigation-index")) {
      return res.end(JSON.stringify({ available: false }));
    }
    if (u.pathname.startsWith("/api/sessions/")) {
      const isSub = u.pathname.includes("sub-live-v131");
      const sessInfo = isSub
        ? {
            id: "sub-live-v131",
            path: "/tmp/sub-live-v131.jsonl",
            cwd: "/workspace/work",
            name: "实时排查接口耗时",
            created: "2026-12-06T03:00:00.000Z",
            modified: "2026-12-06T03:55:00.000Z",
            messageCount: 2,
            relation: { kind: "subagent", parentSessionId: "root-v131", profile: "worker", description: "排查顶栏接口耗时并定位冗余轮询", status: "running" },
          }
        : {
            id: "root-v131",
            path: "/tmp/root-v131.jsonl",
            cwd: "/workspace/work",
            name: "主对话：架构重构与 UI 收口",
            created: "2026-12-06T00:00:00.000Z",
            modified: "2026-12-06T04:00:00.000Z",
            messageCount: 2,
          };
      const msgs = [
        { role: "user", content: [{ type: "text", text: isSub ? "排查顶栏接口耗时并定位冗余轮询" : "开始架构收口" }], timestamp: Date.now() - 20000 },
        { role: "assistant", content: [{ type: "text", text: isSub ? "已移除无意义空闲轮询，改为按需事件刷新与互斥激活。" : "主对话已收到子任务进展。" }], timestamp: Date.now() - 5000, model: "gpt-5", provider: "openai", stopReason: "stop" },
      ];
      const entryIds = ["e1", "e2"];
      return res.end(JSON.stringify({
        sessionId: sessInfo.id,
        sessionFile: sessInfo.path,
        info: sessInfo,
        tree: [],
        entryIds,
        entries: msgs.map((m, i) => ({ type: "message", id: entryIds[i], message: m })),
        messages: msgs,
      }));
    }
    if (u.pathname === "/api/models-config/catalog") {
      return res.end(JSON.stringify({ providers: [], defaultProvider: "", defaultModel: "" }));
    }
    if (u.pathname === "/") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      return res.end('<!doctype html><html class="dark" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + css + 'html,body,#root{height:100%;margin:0;background:var(--ag-shell-bg)}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
    }
    return res.end(JSON.stringify({ ok: true, swarms: [], checkpoints: [], entries: [], files: [], gitFiles: [], running: false }));
  });

  let browser;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      args: ["--no-sandbox"],
    });
    const pageErrors = [];
    if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true });

    // A. Desktop 1280x800: Idle quietness (excludes 8 historical sessions!) vs Active truthful badge & Swarm UX
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
      page.on("pageerror", (e) => pageErrors.push("desktop-idle: " + e.message));
      await page.goto(`http://127.0.0.1:${port}/?mode=idle`);

      // Only single unified tasks trigger present; old separate 3 buttons are gone
      assert.equal(await page.locator('[data-topbar-panel-trigger="agents"]').count(), 0);
      assert.equal(await page.locator('[data-topbar-panel-trigger="codex-subagents"]').count(), 0);
      assert.equal(await page.locator('[data-topbar-panel-trigger="swarm"]').count(), 0);
      const openDesktopTasksOverflow = async () => {
        const direct = page.locator('[data-topbar-panel-trigger="tasks"]:visible');
        if ((await direct.count()) > 0) return direct.first();
        await page.locator('[data-topbar-overflow-trigger="true"]').click();
        const item = page.locator('[data-topbar-overflow-menu="true"] [data-topbar-panel-trigger="tasks"]');
        await item.waitFor({ state: "visible" });
        return item;
      };
      await page.locator(".ag-topbar-bar").waitFor({ state: "visible" });
      assert.equal(await page.locator('[data-topbar-tasks-badge="true"]').count(), 0, "Idle state with historical tasks must show 0 badge");
      const idleTasksItem = await openDesktopTasksOverflow();
      assert.equal(await idleTasksItem.locator(".ag-topbar-overflow-badge, [data-topbar-tasks-badge='true']").count(), 0, "Idle tasks menu item must show 0 badge");

      // Switch to active mode: waiting_decision (1) + live Pi running (1) + needs_review (1) = badge 3
      await page.goto(`http://127.0.0.1:${port}/?mode=active`);
      await page.locator(".ag-topbar-bar").waitFor({ state: "visible" });
      const activeTasksItem = await openDesktopTasksOverflow();
      assert.match((await activeTasksItem.innerText()).trim(), /3/, "Badge must strictly count waiting_decision + running + needs_review");

      // Open UnifiedTasksPopover
      await activeTasksItem.click();
      const popover = page.locator('[data-unified-tasks-popover="true"]');
      await popover.waitFor({ state: "visible" });
      await page.waitForTimeout(180);
      assert.equal(await popover.locator('[data-unified-tasks-section="active"] [data-unified-task-id]').count(), 3);
      assert.equal(await popover.locator('[data-unified-tasks-section="history"] [data-unified-task-id]').count(), 5);
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, "v131-desktop-1280-unified-tasks-popover.png") });
      }

      // Expand remaining history items (5 -> 8)
      await popover.locator('[data-unified-tasks-toggle-history="true"]').click();
      assert.equal(await popover.locator('[data-unified-tasks-section="history"] [data-unified-task-id]').count(), 8);

      // Launch minimal 3-step Swarm Create form
      await popover.locator('[data-swarm-action="launch-create"]').click();
      const swarmPanel = page.locator('[data-swarm-panel="true"]');
      await swarmPanel.waitFor({ state: "visible" });
      await page.locator('[data-swarm-create-form="true"]').waitFor({ state: "visible" });
      await page.locator('[data-swarm-goal-input="true"]').waitFor({ state: "visible" });
      assert.equal(await page.locator('[data-swarm-strategy]').count(), 3);
      await page.locator('[data-swarm-worktree-toggle="true"]').waitFor({ state: "visible" });
      assert.equal(await page.locator('[data-swarm-create-advanced="true"]').count(), 0, "Advanced params must stay collapsed initially");
      await page.waitForTimeout(180);
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, "v131-desktop-1280-swarm-minimal-create.png") });
      }

      // Expand advanced parameters (DAG, Durable, Role Models, Chain)
      await page.locator('[data-swarm-action="toggle-create-advanced"]').click();
      await page.locator('[data-swarm-create-advanced="true"]').waitFor({ state: "visible" });
      await page.locator('[data-swarm-durable-toggle="true"]').waitFor({ state: "visible" });
      await page.locator('[data-swarm-role-models-section="true"]').waitFor({ state: "visible" });
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, "v131-desktop-1280-swarm-advanced-expanded.png") });
      }

      // Navigate back to UnifiedTasksPopover, then open running Swarm board (log collapsed + Diff shortcut)
      await page.locator('[data-swarm-action="back-to-tasks"]').click();
      await popover.waitFor({ state: "visible" });
      await popover.locator('[data-unified-task-kind="swarm_board"]').first().click();
      await swarmPanel.waitFor({ state: "visible" });
      await page.locator('[data-swarm-worker="scout-1"]').waitFor({ state: "visible" });
      assert.equal(await page.locator(".swarm-messages-card").count(), 0, "Internal collab log must stay collapsed by default");
      await page.locator('[data-swarm-action="open-git-diff"]').waitFor({ state: "visible" });
      await page.waitForTimeout(180);
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, "v131-desktop-1280-swarm-running-collapsed-log.png") });
      }

      // Expand collab log on demand
      await page.locator('[data-swarm-action="toggle-messages"]').click();
      await page.locator(".swarm-messages-card").waitFor({ state: "visible" });
      await page.close();
    }

    // B. Foldable 760x844 with 260px sidebar (500px topbar): Idle tasks collapses into ⋮, active promotes inline
    {
      const page = await browser.newPage({ viewport: { width: 760, height: 844 }, deviceScaleFactor: 2 });
      page.on("pageerror", (e) => pageErrors.push("foldable-760: " + e.message));
      await page.goto(`http://127.0.0.1:${port}/?mode=idle&sidebar=1`);
      const overflowTrigger = page.locator('[data-topbar-overflow-trigger="true"]');
      await overflowTrigger.waitFor({ state: "visible" });

      const metrics = await page.locator(".ag-topbar-bar").evaluate((el) => ({
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
      }));
      assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, "Foldable 760 topbar must not overflow horizontally");

      await overflowTrigger.click();
      const menu = page.locator('[data-topbar-overflow-menu="true"]');
      await menu.waitFor({ state: "visible" });
      await menu.locator('[data-topbar-panel-trigger="tasks"]').waitFor({ state: "visible" });
      await page.waitForTimeout(180);
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, "v131-foldable-760-overflow-idle.png") });
      }

      // Active tasks on same 760x844 foldable pane keep tasks accessible via ⋮ (or inline if mobile) with badge 3
      await page.goto(`http://127.0.0.1:${port}/?mode=active&sidebar=1`);
      const foldableInlineBadge = page.locator('[data-topbar-panel-trigger="tasks"] [data-topbar-tasks-badge="true"]');
      if ((await foldableInlineBadge.count()) > 0) {
        await foldableInlineBadge.waitFor({ state: "visible" });
      } else {
        await page.locator('[data-topbar-overflow-trigger="true"]').click();
        const foldableTasksItem = page.locator('[data-topbar-overflow-menu="true"] [data-topbar-panel-trigger="tasks"]');
        await foldableTasksItem.waitFor({ state: "visible" });
        assert.match((await foldableTasksItem.innerText()).trim(), /3/);
      }
      await page.close();
    }

    // C. Mobile 390x844: Pi subagent sticky return bar + Abort button + Swarm strategy stacking
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 });
      const page = await context.newPage();
      page.on("pageerror", (e) => pageErrors.push("mobile-390: " + e.message));
      await page.goto(`http://127.0.0.1:${port}/?mode=subagent`);

      const returnBar = page.locator('[data-subagent-return-bar="true"]');
      await returnBar.waitFor({ state: "visible" });
      await page.locator('[data-subagent-abort-button="true"]').waitFor({ state: "visible" });

      const mobileFit = await page.evaluate(() => ({
        docScrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        barRight: document.querySelector('[data-subagent-return-bar="true"]').getBoundingClientRect().right,
      }));
      assert.ok(mobileFit.docScrollW <= mobileFit.clientW + 1, "Mobile subagent view must not overflow horizontally");
      assert.ok(mobileFit.barRight <= 391);
      await page.waitForTimeout(180);
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, "v131-mobile-390-subagent-return.png") });
      }

      // Click return bar button -> navigates smoothly back to root session
      await page.locator('[data-subagent-return-button="true"]').click();
      await page.waitForFunction(() => document.querySelector('[data-active-session-id="root-v131"]') !== null);

      // Open Swarm create on mobile 390px and verify strategy cards fit without horizontal overflow
      const mobileTasksDirect = page.locator('[data-topbar-panel-trigger="tasks"]:visible');
      if ((await mobileTasksDirect.count()) > 0) {
        await mobileTasksDirect.first().click();
      } else {
        await page.locator('[data-mobile-toolbar-more="true"]').click();
        await page.locator('[data-topbar-overflow-menu="true"] [data-topbar-panel-trigger="tasks"]').click();
      }
      await page.locator('[data-swarm-action="launch-create"]').click();
      await page.locator('[data-swarm-create-form="true"]').waitFor({ state: "visible" });
      const cardsLayout = await page.locator(".swarm-strategy-grid").evaluate((el) => {
        const rects = Array.from(el.querySelectorAll(".swarm-strategy-card")).map((c) => c.getBoundingClientRect());
        return {
          clientW: document.documentElement.clientWidth,
          scrollW: document.documentElement.scrollWidth,
          stackedVertically: rects.length === 3 && rects[1].top >= rects[0].bottom - 1,
        };
      });
      assert.equal(cardsLayout.stackedVertically, true, "Mobile 390px strategy cards must stack cleanly in 1 column");
      assert.ok(cardsLayout.scrollW <= cardsLayout.clientW + 1);
      await page.waitForTimeout(180);
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, "v131-mobile-390-swarm-minimal.png") });
      }
      await context.close();
    }

    assert.deepEqual(pageErrors, []);
    console.log(JSON.stringify({ status: "passed", spec: "v131-0-unified-tasks-and-swarm" }));
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
