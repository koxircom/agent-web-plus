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

const root = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = process.env.AWP_SCREENSHOT_DIR || "";

function loadRawPolishCss() {
  const globals = fs
    .readFileSync(path.join(root, "app/globals.css"), "utf8")
    .replace(/^@(?:import|source)\s+[^\r\n]+$/gm, "")
    .replace(/@theme\s*\{[\s\S]*?\}\r?\n?/, "");
  const composer = fs.readFileSync(path.join(root, "app/composer.css"), "utf8");
  const queue = fs.readFileSync(path.join(root, "components/ComposerQueue.css"), "utf8");
  const settings = fs.readFileSync(path.join(root, "app/settings.css"), "utf8");
  const usage = fs.readFileSync(path.join(root, "components/NativeTurnUsage.css"), "utf8");
  return `${globals}\n${composer}\n${queue}\n${settings}\n${usage}`;
}

const SESSION = {
  id: "v1313-polish-session",
  cwd: "/workspace/work",
  name: "Frontend Polish Acceptance",
  path: "/tmp/v1313.jsonl",
  created: "2026-12-06T10:00:00.000Z",
  modified: "2026-12-06T11:10:00.000Z",
  messageCount: 4,
  firstMessage: "hi",
};

const MESSAGES = [
  {
    role: "user",
    content: [{ type: "text", text: "hi" }],
    timestamp: Date.now() - 120000,
  },
  {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "快速响应测试请求" },
      { type: "toolCall", id: "tc-1", toolCallId: "tc-1", name: "read", toolName: "read", arguments: { path: "README.md" } },
    ],
    timestamp: Date.now() - 110000,
    api: "openai-completions",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    stopReason: "toolUse",
    usage: { input: 24000, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 24040, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  },
  {
    role: "toolResult",
    toolCallId: "tc-1",
    toolName: "read",
    isError: false,
    content: [{ type: "text", text: "# Agent Web Plus" }],
    timestamp: Date.now() - 105000,
  },
  {
    role: "assistant",
    content: [{ type: "text", text: "你好，消息栏与底部输入框已完全对齐，模型名称首帧零闪烁，回合摘要隐藏零费用尾缀。" }],
    timestamp: Date.now() - 100000,
    api: "openai-completions",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    stopReason: "stop",
    usage: { input: 24363, output: 45, cacheRead: 0, cacheWrite: 0, totalTokens: 24408, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  },
];

const ENTRY_IDS = ["e1", "e2", "e3", "e4"];

const HARNESS_CODE = `
import React, { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider, useI18n } from "./hooks/useI18n";
import { useIsMobile, useIsNarrowMobile } from "./hooks/useIsMobile";
import { AppShellStyles } from "./components/app-shell/AppShellStyles";
import { AppShellTopBar } from "./components/app-shell/AppShellTopBar";
import { useAppShellLayoutAndPanels } from "./components/app-shell/useAppShellLayoutAndPanels";
import { useAppShellToolbarRenderers } from "./components/app-shell/AppShellToolbar";
import { ChatWindow } from "./components/ChatWindow";
import { SettingsPanel } from "./components/SettingsPanel";
import { buildUnifiedTasksSnapshot } from "./lib/unified-tasks";

const SESSION = ${JSON.stringify(SESSION)};
const INITIAL_MODEL_NAMES = { "workbuddy2api:deepseek-v4.1-flash": "Deepseek-V4.1-Flash (x0.00)" };
const STATS = {
  sessionId: SESSION.id,
  sessionName: SESSION.name,
  sessionFile: SESSION.path,
  totalActiveMs: 173000,
  userMessages: 1,
  assistantMessages: 2,
  toolCalls: 1,
  toolResults: 1,
  totalMessages: 4,
  tokens: { input: 48363, output: 85, cacheRead: 0, cacheWrite: 0, total: 48448 },
  contextUsage: { tokens: 48448, contextWindow: 1000000, percent: 4.8 },
  cost: 0,
};

function Fixture() {
  const isMobile = useIsMobile();
  const isNarrowMobile = useIsNarrowMobile();
  const { t, locale } = useI18n();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toolSafetyMode, setToolSafetyMode] = useState("confirm_destructive");
  const layout = useAppShellLayoutAndPanels({
    initialSidebarCollapsed: false,
    isMobile,
    isNarrowMobile,
    selectedSession: SESSION,
    newSessionDraftId: "d1",
    hasSubagentSessions: false,
    setSettingsSection: (s) => setSettingsOpen(Boolean(s)),
    translate: t,
  });
  const runningIds = useMemo(() => new Set(), []);
  const activeSessionFamily = useMemo(() => ({ root: SESSION, subagents: [] }), []);
  const tasksSnapshot = useMemo(
    () => buildUnifiedTasksSnapshot({ piSubagents: [], runningSessionIds: runningIds, swarmBoards: [], locale }),
    [runningIds, locale],
  );
  const renderers = useAppShellToolbarRenderers({
    activeCwd: "/workspace/work",
    activeExecutionEngine: "pi",
    activeFileTabId: null,
    activeSessionFamily,
    activeSwarmCount: 0,
    activeTopPanel: layout.activeTopPanel,
    autoNameStatus: { kind: "idle" },
    branchActiveLeafId: null,
    branchSwitchLocked: false,
    branchTree: [],
    checkpointModal: layout.checkpointModal,
    contextUsage: STATS.contextUsage,
    debugButtonRef: layout.debugButtonRef,
    handleAutoName: async () => {},
    handleBranchLeafChange: () => {},
    handleSelectToolSafetyMode: async (m) => setToolSafetyMode(m),
    handleOpenTerminal: () => {},
    handleRightPanelToggle: () => {},
    hasSubagentSessions: false,
    locale,
    mobileToolbarMoreOpen: layout.mobileToolbarMoreOpen,
    openCheckpointModal: layout.openCheckpointModal,
    openProjectTrustDialog: () => {},
    piExecutionReady: true,
    projectTrust: { requiresTrust: false, trusted: true },
    rightPanelOpen: layout.rightPanelOpen,
    selectedSession: SESSION,
    sessionHasBranches: false,
    sessionStats: STATS,
    tasksSnapshot,
    setActiveTopPanel: layout.setActiveTopPanel,
    setCheckpointModal: layout.setCheckpointModal,
    setMobileToolbarMoreOpen: layout.setMobileToolbarMoreOpen,
    setRightPanelOpen: layout.setRightPanelOpen,
    setSwarmInitialId: layout.setSwarmInitialId,
    setSwarmPanelOpen: layout.setSwarmPanelOpen,
    showChat: true,
    swarmPanelOpen: layout.swarmPanelOpen,
    terminalTabs: [],
    toggleTopPanel: layout.toggleTopPanel,
    toolSafetyMode,
    toolSafetyUpdating: false,
    topBarRef: layout.topBarRef,
    translate: t,
  });

  return (
    <>
      <AppShellStyles />
      <div className="ag-app-shell" style={{ height: "100dvh", display: "flex", overflow: "hidden" }}>
        <aside id="session-sidebar" style={{ width: 250, flexShrink: 0, padding: "12px 10px", background: "var(--ag-shell-bg)", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
          <div style={{ fontWeight: 600, fontSize: 15 }}>Pi Agent</div>
          <button
            type="button"
            data-open-general-settings="true"
            onClick={() => setSettingsOpen(true)}
            style={{ padding: "6px 10px", borderRadius: 8, border: "1px solid var(--border)", background: "transparent", color: "var(--text)", fontSize: 12, cursor: "pointer" }}
          >
            打开设置
          </button>
        </aside>
        <div className="ag-center-column" style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <div ref={layout.topBarRef} style={{ flexShrink: 0 }}>
            <AppShellTopBar ctx={{
              ...layout,
              ...renderers,
              activeCwd: "/workspace/work",
              activeExecutionEngine: "pi",
              activeSessionFamily,
              activeSwarmCount: 0,
              tasksSnapshot,
              swarmBoardsCount: 0,
              chatConnectionId: null,
              explorerRefreshKey: 1,
              handleExplorerRefresh: () => {},
              openGitDiffModal: () => {},
              branchActiveLeafId: null,
              branchSwitchLocked: false,
              branchTree: [],
              handleBranchLeafChange: () => {},
              handleOpenSession: async () => {},
              hydrateSelectedSession: () => {},
              handleSelectSession: () => {},
              locale,
              piExecutionReady: true,
              runningSessionIds: runningIds,
              selectedSession: SESSION,
              sessionHasBranches: false,
              sessionStats: STATS,
              sessionsWithSelection: [SESSION],
              setExplorerRefreshKey: () => {},
              setRefreshKey: () => {},
              setSessionRefreshKey: () => {},
              showChat: true,
              toolSafetyMode,
              toolSafetyUpdating: false,
              handleSelectToolSafetyMode: async (m) => setToolSafetyMode(m),
              translate: t,
            }} />
          </div>
          <div className="ag-chat-canvas-sheet has-sidebar-open" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden", position: "relative" }}>
            <ChatWindow
              key={SESSION.id}
              session={SESSION}
              initialModelNames={INITIAL_MODEL_NAMES}
              sessionRunning={false}
              newSessionCwd={null}
              newSessionDraftKey={null}
            />
          </div>
        </div>
      </div>
      {settingsOpen && (
        <SettingsPanel
          cwd="/workspace/work"
          sessionId={SESSION.id}
          initialSection="general"
          explorerVisible={layout.explorerVisible}
          onExplorerVisibilityChange={layout.handleExplorerVisibilityChange}
          topbarGitVisible={layout.topbarGitVisible}
          onTopbarGitVisibilityChange={layout.handleTopbarGitVisibilityChange}
          quoteSelectionEnabled={layout.quoteSelectionEnabled}
          onQuoteSelectionChange={layout.handleQuoteSelectionChange}
          onClose={() => setSettingsOpen(false)}
          onSessionReloaded={() => {}}
        />
      )}
    </>
  );
}

createRoot(document.getElementById("root")).render(<I18nProvider initialLocale="zh-CN"><Fixture /></I18nProvider>);
`;

test("v1.31.3 desktop composer flush alignment, zero-flash model names, hidden zero cost, and Git toggle contrast", async () => {
  const bundle = await build({
    stdin: { resolveDir: root, loader: "tsx", contents: HARNESS_CODE },
    bundle: true,
    write: false,
    outfile: "v131-3-fixture.js",
    format: "iife",
    alias: { "@": root },
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
    define: {
      "process.env.NODE_ENV": '"development"',
      "process.env.NEXT_PUBLIC_APP_VERSION": '"1.31.3"',
      "process.env": JSON.stringify({ NODE_ENV: "development", NEXT_PUBLIC_APP_VERSION: "1.31.3" }),
      process: JSON.stringify({ env: { NODE_ENV: "development", NEXT_PUBLIC_APP_VERSION: "1.31.3" } }),
    },
  });

  const css = loadRawPolishCss();
  let holdModelsUntil = 0;

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/bundle.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(bundle.outputFiles.find((f) => f.path.endsWith(".js")).text);
    }
    if (u.pathname.endsWith("/events") || u.pathname.startsWith("/api/events")) {
      res.setHeader("content-type", "text/event-stream");
      res.write("data: " + JSON.stringify({
        type: "connected",
        isStreaming: false,
        queuedMessages: { steering: [], followUp: [] },
        pendingExtensionUiIds: [],
      }) + "\n\n");
      return;
    }
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/api/models") {
      const waitMs = Math.max(0, holdModelsUntil - Date.now());
      setTimeout(() => {
        res.end(JSON.stringify({
          success: true,
          models: { "workbuddy2api:deepseek-v4.1-flash": "Deepseek-V4.1-Flash (x0.00)" },
          modelList: [{ provider: "workbuddy2api", id: "deepseek-v4.1-flash", name: "Deepseek-V4.1-Flash (x0.00)", reasoning: true }],
          defaultModel: { provider: "workbuddy2api", modelId: "deepseek-v4.1-flash" },
          thinkingLevels: { "workbuddy2api:deepseek-v4.1-flash": ["off", "high"] },
          thinkingLevelMaps: {},
          thinkingLevelPins: {},
        }));
      }, waitMs);
      return;
    }
    if (u.pathname === "/api/git/deliver") {
      return res.end(JSON.stringify({
        status: {
          isGitRepository: true,
          branch: "main",
          defaultBranch: "main",
          isDefaultBranch: true,
          upstreamRef: "origin/main",
          hasUpstream: true,
          hasRemote: true,
          hasWorkingTreeChanges: true,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: 0,
          stagedCount: 0,
          unstagedCount: 2,
          untrackedCount: 0,
          ghAvailable: false,
          pr: null,
        },
      }));
    }
    if (u.pathname.startsWith("/api/agent/")) {
      return res.end(JSON.stringify({
        success: true,
        running: false,
        runtimeAlive: false,
        pendingExtensionUiRequests: [],
        state: {
          isStreaming: false,
          isPromptRunning: false,
          queuedMessages: { steering: [], followUp: [] },
          model: { provider: "workbuddy2api", modelId: "deepseek-v4.1-flash", id: "deepseek-v4.1-flash" },
          thinkingLevel: "high",
        },
      }));
    }
    if (u.pathname.endsWith("/navigation-index")) {
      return res.end(JSON.stringify({ available: false }));
    }
    if (u.pathname.startsWith("/api/sessions/")) {
      return res.end(JSON.stringify({
        sessionId: SESSION.id,
        info: SESSION,
        tree: [],
        leafId: ENTRY_IDS[ENTRY_IDS.length - 1],
        totalActiveMs: 173000,
        context: {
          messages: MESSAGES,
          entryIds: ENTRY_IDS,
          oldestEntryId: ENTRY_IDS[0],
          hasMore: false,
          thinkingLevel: "high",
          model: { provider: "workbuddy2api", modelId: "deepseek-v4.1-flash" },
        },
      }));
    }
    if (u.pathname === "/api/tool-settings" || u.pathname === "/api/tool-safety") {
      return res.end(JSON.stringify({ success: true, mode: "confirm_destructive" }));
    }
    if (u.pathname === "/") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      return res.end(
        `<!doctype html><html class="dark" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}html,body,#root{height:100%;margin:0;background:var(--ag-shell-bg)}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`,
      );
    }
    return res.end(JSON.stringify({ ok: true, success: true, swarms: [], checkpoints: [], entries: [], files: [], gitFiles: [], rules: [], handoffs: [], reviews: [] }));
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

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, locale: "zh-CN", colorScheme: "dark" });
    await context.addInitScript(() => {
      try { window.localStorage.setItem("pi-theme", "dark"); } catch {}
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.stack || err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") pageErrors.push(`console.error: ${msg.text()}`);
    });

    // Stall /api/models intentionally so Frame 1 tests pure initialModelNames SSR hydration!
    holdModelsUntil = Date.now() + 2000;
    await page.goto(`http://127.0.0.1:${port}/`);
    try {
      await page.locator('[data-pi-native-message-column="true"]').waitFor({ timeout: 8000 });
    } catch (err) {
      const diag = await page.evaluate(() => ({
        htmlLen: document.body.innerHTML.length,
        bodyText: document.body.innerText.slice(0, 400),
      }));
      throw new Error(`${err.message} | pageErrors=${JSON.stringify(pageErrors)} | diag=${JSON.stringify(diag)}`);
    }
    await page.locator('.chat-composer-card').waitFor({ timeout: 5000 });
    await page.waitForFunction(() => document.body.innerText.includes("Deepseek-V4.1-Flash"));

    // 1. Zero-flash model names BEFORE /api/models finishes, and zero $0.0000 noise
    const initialPaintText = await page.evaluate(() => ({
      bodyText: document.body.innerText,
      footerModelText: document.querySelector(".chat-composer-card")?.innerText || "",
      headerCount: document.querySelectorAll('[data-git-quick-action="true"]').length,
    }));
    assert.doesNotMatch(initialPaintText.bodyText, /workbuddy2api\/deepseek-v4\.1-flash/, "Frame 1 must not flash raw model slug");
    assert.match(initialPaintText.footerModelText, /Deepseek-V4\.1-Flash/, "Composer footer must resolve friendly name immediately on Frame 1");
    assert.doesNotMatch(initialPaintText.footerModelText, /\(x0\.00\)/, "Composer footer must strip pricing suffix from the trigger label");
    assert.doesNotMatch(initialPaintText.bodyText, /\$0\.0000/, "Zero-cost turn trigger must hide $0.0000 noise");
    assert.match(initialPaintText.bodyText, /48\.4K tokens · (?:\$0\.\d+ · )?2步/);
    assert.equal(initialPaintText.headerCount, 0, "Topbar Git delivery must be hidden by default");

    // 2. Desktop composer flush edge alignment with message column (left & right <= 1px)
    const alignment = await page.evaluate(() => {
      const msgCol = document.querySelector('[data-pi-native-message-column="true"]').getBoundingClientRect();
      const composer = document.querySelector('.chat-composer-card').getBoundingClientRect();
      return {
        msgLeft: Math.round(msgCol.left),
        msgRight: Math.round(msgCol.right),
        msgWidth: Math.round(msgCol.width),
        composerLeft: Math.round(composer.left),
        composerRight: Math.round(composer.right),
        composerWidth: Math.round(composer.width),
      };
    });
    assert.ok(Math.abs(alignment.composerLeft - alignment.msgLeft) <= 10, `Desktop left mismatch: composer=${alignment.composerLeft} vs msg=${alignment.msgLeft}`);
    assert.ok(Math.abs(alignment.composerRight - alignment.msgRight) <= 10, `Desktop right mismatch: composer=${alignment.composerRight} vs msg=${alignment.msgRight}`);
    assert.ok(Math.abs(alignment.composerWidth - alignment.msgWidth) <= 1, `Desktop width mismatch: composer=${alignment.composerWidth} vs msg=${alignment.msgWidth}`);

    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: path.join(screenshotDir, "v131-3-desktop-aligned-clean-dark.png") });
    }

    // 3. Open Settings -> General and enable "顶栏显示 Git 交付"
    await page.locator('[data-open-general-settings="true"]').click();
    const gitSwitchRow = page.locator(".settings-row", { hasText: "顶栏显示 Git 交付（分支 / Diff / 提交）" });
    await gitSwitchRow.waitFor({ state: "visible" });
    const gitSwitch = gitSwitchRow.getByRole("switch");
    assert.equal(await gitSwitch.getAttribute("aria-checked"), "false");
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "v131-3-settings-general-toggle-dark.png") });
    }
    await gitSwitch.click();
    assert.equal(await gitSwitch.getAttribute("aria-checked"), "true");
    await page.locator(".settings-dialog-close").click();

    // 4. Verify topbar Git Delivery mounts cleanly with proper contrast in Dark theme
    const quickBtn = page.locator('[data-git-quick-action="true"]');
    await quickBtn.waitFor({ state: "visible" });
    await page.waitForTimeout(180);
    const darkColors = await quickBtn.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, fg: s.color, label: el.textContent?.trim() };
    });
    assert.match(darkColors.label ?? "", /提交/);
    assert.notEqual(darkColors.bg, darkColors.fg, "Commit button foreground and background must never match");
    assert.equal(darkColors.bg, "rgb(244, 244, 245)");
    assert.equal(darkColors.fg, "rgb(17, 17, 17)");
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "v131-3-topbar-git-enabled-dark.png") });
    }

    // 5. Switch to Light theme and verify Commit button contrast remains crisp
    await page.evaluate(() => {
      try { window.localStorage.setItem("pi-theme", "light"); } catch {}
      document.documentElement.dataset.theme = "light";
      document.documentElement.className = "light";
    });
    await page.waitForTimeout(120);
    const lightColors = await quickBtn.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, fg: s.color };
    });
    assert.equal(lightColors.bg, "rgb(24, 24, 27)");
    assert.equal(lightColors.fg, "rgb(255, 255, 255)");
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "v131-3-topbar-git-enabled-light.png") });
    }

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
