import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

// Stub CSS imports when loading Next.js client components inside Node tests.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      return { format: "module", source: "export default {};", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { SwarmPanelView } = await jiti.import("./SwarmPanel.tsx");
const { createSwarmTranslator } = await jiti.import("./swarm-messages.ts");
const { createDefaultSwarmDraft, normalizeSwarmBoard, summarizeSwarmBoard } = await jiti.import("./swarm-panel-state.ts");

const panelSource = [
  await readFile(new URL("./SwarmPanel.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./swarm-panel/SwarmWorkerAndDiffCards.tsx", import.meta.url), "utf8"),
].join("\n");
const cssSource = await readFile(new URL("../app/swarm.css", import.meta.url), "utf8");

const h = React.createElement;
const NOW = Date.UTC(2026, 10, 29, 6, 10, 0);

function sampleBoard() {
  return normalizeSwarmBoard({
    swarm: {
      version: 1,
      id: "sw-demo-1",
      title: "协作看板联调",
      goal: "并行交付接口引擎与前端看板并完成门禁验收",
      isGitRepo: true,
      baseBranch: "release/v1.8.0",
      status: "running",
      maxConcurrency: 4,
      defaultIsolation: "worktree",
      lastSeq: 4,
      createdAt: NOW - 120_000,
      updatedAt: NOW - 5_000,
      lastCheckpointRef: "refs/awp/checkpoints/cp-001",
      workers: [
        {
          id: "w-api",
          name: "api-worker",
          role: "后端编排",
          task: "实现 /api/swarm 路由",
          status: "done",
          outcome: "passed",
          needs: [],
          onUpstreamFailure: "skip",
          isolation: "worktree",
          effectiveIsolation: "worktree",
          worktreeBranch: "swarm/sw-demo-1/api-worker",
          gateCommand: "npm run typecheck",
          gateRepairs: 0,
          gateResult: { status: "passed", passed: true, command: "npm run typecheck", exitCode: 0, attempt: 1, checkedAt: NOW - 30_000 },
          summary: "已完成路由与单元测试",
        },
        {
          id: "w-ui",
          name: "ui-worker",
          role: "前端看板",
          task: "构建三端自适应协作看板",
          status: "working",
          outcome: "pending",
          needs: ["api-worker"],
          onUpstreamFailure: "skip",
          isolation: "worktree",
          effectiveIsolation: "worktree",
          worktreeBranch: "swarm/sw-demo-1/ui-worker",
          gateCommand: "npm run typecheck",
          gateRepairs: 1,
          gateResult: { status: "repairing", passed: false, command: "npm run typecheck", exitCode: 1, attempt: 1, errorSummary: "修复类型对齐中", checkedAt: NOW - 10_000 },
        },
        {
          id: "w-qa",
          name: "qa-worker",
          role: "门禁验收",
          task: "执行回归门禁",
          status: "waiting",
          outcome: "pending",
          needs: ["api-worker", "ui-worker"],
          onUpstreamFailure: "skip",
          isolation: "shared",
          effectiveIsolation: "shared",
          gateCommand: "npm test",
          gateRepairs: 0,
        },
        {
          id: "w-blocked",
          name: "doc-worker",
          role: "文档整理",
          task: "更新发布说明",
          status: "blocked",
          outcome: "blocked",
          needs: ["ui-worker"],
          onUpstreamFailure: "continue",
          isolation: "shared",
          gateRepairs: 0,
        },
        {
          id: "w-failed",
          name: "lint-worker",
          role: "静态检查",
          task: "校验代码风格",
          status: "done",
          outcome: "failed",
          needs: [],
          onUpstreamFailure: "skip",
          isolation: "worktree",
          gateCommand: "npm run lint",
          gateRepairs: 1,
          gateResult: { status: "failed", passed: false, command: "npm run lint", exitCode: 2, attempt: 2, errorSummary: "存在未清理的语法警告", checkedAt: NOW - 20_000 },
        },
      ],
      messages: [
        { seq: 1, from: "coordinator", mentions: ["all"], text: "@all 请按文件边界并行推进", kind: "brief", createdAt: NOW - 110_000 },
        { seq: 2, from: "api-worker", mentions: ["ui-worker"], text: "@ui-worker 契约已锁定，可以开始联调", kind: "update", createdAt: NOW - 40_000 },
        { seq: 3, from: "user", mentions: ["ui-worker"], text: "@ui-worker 注意保证按钮等高对齐", kind: "steer", createdAt: NOW - 15_000 },
        { seq: 4, from: "lint-worker", mentions: ["all"], text: "@all 门禁检查发现 1 项待处理", kind: "gate", createdAt: NOW - 5_000 },
      ],
    },
    diffs: [
      {
        workerId: "w-api",
        workerName: "api-worker",
        branch: "swarm/sw-demo-1/api-worker",
        baseBranch: "release/v1.8.0",
        isolation: "worktree",
        hasChanges: true,
        filesChanged: 2,
        insertions: 145,
        deletions: 12,
        files: [
          { path: "lib/swarm-types.ts", status: "A", additions: 95, deletions: 0 },
          { path: "app/api/swarm/route.ts", status: "M", additions: 50, deletions: 12 },
        ],
        diffStatText: "2 files changed, 145 insertions(+), 12 deletions(-)",
        merged: false,
        cleanedUp: false,
        canMerge: true,
      },
    ],
  });
}

function baseProps(locale = "zh-CN", overrides = {}) {
  const t = createSwarmTranslator(locale);
  const board = sampleBoard();
  const noop = () => {};
  return {
    boards: [summarizeSwarmBoard(board)],
    selectedBoardId: board.id,
    board,
    loadingList: false,
    loadingBoard: false,
    refreshing: false,
    syncIndicator: "live",
    mode: "drawer",
    createOpen: false,
    createDraft: createDefaultSwarmDraft(t),
    createError: null,
    creating: false,
    stopping: false,
    steerWorkerName: null,
    steerText: "",
    steering: false,
    messageTarget: "all",
    messageText: "",
    sendingMessage: false,
    expandedDiffWorkers: new Set(["w-api"]),
    confirmAction: null,
    mergeBusy: false,
    cleanupBusy: false,
    feedback: null,
    nowMs: NOW,
    t,
    onSelectBoard: noop,
    onRefresh: noop,
    onToggleCreate: noop,
    onUpdateCreateDraft: noop,
    onSubmitCreate: noop,
    onStopSwarm: noop,
    onClose: noop,
    onOpenSteer: noop,
    onCancelSteer: noop,
    onSteerTextChange: noop,
    onSubmitSteer: noop,
    onPickMessageTarget: noop,
    onMessageTextChange: noop,
    onSubmitMessage: noop,
    onToggleDiffWorker: noop,
    onRequestConfirm: noop,
    onConfirmMerge: noop,
    onConfirmCleanup: noop,
    onDismissFeedback: noop,
    ...overrides,
  };
}

function visibleText(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

test("renders full zh-CN SwarmPanelView with all 4 sections, separated status/outcome, @mentions, and zero untranslated English labels", () => {
  const html = renderToStaticMarkup(h(SwarmPanelView, baseProps("zh-CN", { messagesExpanded: true })));
  const text = visibleText(html);

  // 1. Top control bar
  for (const label of ["多代理协作", "协作看板联调", "实时同步", "新建协作", "刷新", "停止协作", "关闭"]) {
    assert.ok(text.includes(label), `missing topbar Chinese label: ${label}`);
  }

  // 2. Fleet view: statuses, outcomes, DAG needs, worktree branch, gate states, steer button
  for (const label of [
    "成员舰队状态",
    "运行中",
    "等待中",
    "已完成",
    "已阻断",
    "验收通过",
    "验收失败",
    "待验收",
    "门禁通过",
    "自动修复中",
    "门禁失败",
    "已自动修复 1 次",
    "依赖: @api-worker",
    "swarm/sw-demo-1/api-worker",
    "中途纠偏",
    "发消息",
  ]) {
    assert.ok(text.includes(label), `missing fleet label: ${label}`);
  }

  // Active worker card rendered before passed done worker card
  assert.ok(
    html.indexOf('data-swarm-worker="ui-worker"') < html.indexOf('data-swarm-worker="api-worker"'),
    "working worker should sort ahead of passed done worker",
  );

  // 3. Shared message board timeline & @mention highlighting
  assert.ok(text.includes("内部协同日志 (4)"));
  assert.ok(text.includes("#1") && text.includes("#4"));
  assert.ok(text.includes("全体成员 (@all)"));
  assert.match(html, /class="swarm-mention is-all">@all<\/span>/);
  assert.match(html, /class="swarm-mention">@ui-worker<\/span>/);

  // 4. Worktree Diff & Controlled Merge
  assert.ok(text.includes("工作区变更摘要与合入"));
  assert.ok(text.includes("lib/swarm-types.ts"));
  assert.ok(text.includes("+145") && text.includes("-12"));
  assert.ok(text.includes("收起变更"));
  assert.ok(text.includes("快照并合并"));
  assert.ok(text.includes("清理工作区"));

  // Check zero untranslated English UI words leaked into zh-CN chrome
  const strippedData = text
    .replace(/swarm\/[\w/-]+/g, "")
    .replace(/refs\/[\w/-]+/g, "")
    .replace(/release\/[\w.-]+/g, "")
    .replace(/(?:lib|app)\/[\w/.-]+/g, "")
    .replace(/npm run (?:typecheck|lint)|npm test/g, "")
    .replace(/2 files changed, 145 insertions\(\+\), 12 deletions\(-\)/g, "")
    .replace(/@[\w-]+/g, "")
    .replace(/\b(?:coordinator|api-worker|ui-worker|qa-worker|doc-worker|lint-worker|user)\b/g, "");

  for (const leaked of ["Waiting", "Working", "Passed", "Failed", "Blocked", "Steer", "Refresh", "Merge", "Cleanup", "Close", "New Swarm", "Send"]) {
    assert.ok(!strippedData.includes(leaked), `unexpected English UI leak in zh-CN: ${leaked}`);
  }
});

test("renders inline steer form, create swarm form, and checkpoint merge confirmation dialog", () => {
  const html = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("zh-CN", {
        createOpen: true,
        createAdvancedOpen: true,
        steerWorkerName: "ui-worker",
        steerText: "请先对齐类型字段",
        confirmAction: "merge",
      }),
    ),
  );
  const text = visibleText(html);

  assert.match(html, /data-swarm-create-form="true"/);
  assert.ok(text.includes("新建多代理协作任务"));
  assert.ok(text.includes("最大并发数（1–6）"));
  assert.ok(text.includes("创建并启动"));

  assert.match(html, /data-swarm-steer-box="ui-worker"/);
  assert.ok(text.includes("向 @ui-worker 发送中途纠偏指令"));
  assert.ok(text.includes("发送纠偏"));

  assert.match(html, /role="alertdialog"/);
  assert.match(html, /data-swarm-confirm="merge"/);
  assert.ok(text.includes("确认拍摄快照并合并变更？"));
  assert.ok(text.includes("自动拍摄代码安全快照"));
  assert.ok(text.includes("确认快照并合并"));
});

test("renders empty state, zh-TW, and en locales cleanly", () => {
  const emptyHtml = renderToStaticMarkup(
    h(SwarmPanelView, baseProps("zh-CN", { boards: [], selectedBoardId: null, board: null })),
  );
  assert.ok(visibleText(emptyHtml).includes("尚未发起多代理协作"));

  const twHtml = renderToStaticMarkup(h(SwarmPanelView, baseProps("zh-TW")));
  const twText = visibleText(twHtml);
  assert.ok(twText.includes("多代理協作"));
  assert.ok(twText.includes("快照並合併"));
  assert.ok(twText.includes("中途糾偏"));

  const enHtml = renderToStaticMarkup(h(SwarmPanelView, baseProps("en")));
  const enText = visibleText(enHtml);
  assert.ok(enText.includes("Agent Swarm"));
  assert.ok(enText.includes("Checkpoint &amp; Merge") || enText.includes("Checkpoint & Merge"));
  assert.ok(enText.includes("Gate passed"));
});

test("enforces lazy CSS import, theme tokens, responsive breakpoints, equal-height buttons, and zero standalone SSE", () => {
  assert.match(panelSource, /import\s+["']\.\.\/app\/swarm\.css["']/);
  assert.doesNotMatch(panelSource, /new\s+EventSource\b/);
  assert.match(panelSource, /subscribeSwarmBoardChannel/);

  // Theme tokens & pure black theme compatibility
  for (const token of ["--bg", "--bg-panel", "--border", "--text", "--accent", '[data-theme="dark"]', '[data-theme="black"]']) {
    assert.ok(cssSource.includes(token), `swarm.css missing theme token/selector: ${token}`);
  }

  // Equal-height sibling button rules
  assert.match(cssSource, /\.swarm-btn\s*\{[\s\S]*?height:\s*30px;[\s\S]*?min-height:\s*30px;/);
  assert.match(cssSource, /\.swarm-btn\.is-sm\s*\{[\s\S]*?height:\s*28px;[\s\S]*?min-height:\s*28px;/);

  // Desktop drawer + tablet + mobile breakpoints with overflow-x guard
  assert.match(cssSource, /@media\s*\(max-width:\s*1023px\)/);
  assert.match(cssSource, /@media\s*\(max-width:\s*640px\)/);
  assert.match(cssSource, /overflow-x:\s*hidden/);
  assert.match(cssSource, /max-width:\s*100vw/);
});

test("renders neutral idle indicator when no board is selected, and wires blank-page session creation & bare /swarm opening", async () => {
  const idleZhHtml = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("zh-CN", {
        boards: [],
        selectedBoardId: null,
        board: null,
        syncIndicator: "idle",
      }),
    ),
  );
  const idleZhText = visibleText(idleZhHtml);
  assert.ok(idleZhText.includes("待命"), "zh-CN empty panel should show 待命");
  assert.ok(!idleZhText.includes("离线"), "zh-CN empty panel must not show 离线");
  assert.match(idleZhHtml, /data-swarm-sync="idle"/);
  assert.match(idleZhHtml, /class="swarm-sync-pill is-idle"/);

  const idleTwHtml = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("zh-TW", {
        boards: [],
        selectedBoardId: null,
        board: null,
        syncIndicator: "idle",
      }),
    ),
  );
  assert.ok(visibleText(idleTwHtml).includes("待命"));

  const idleEnHtml = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("en", {
        boards: [],
        selectedBoardId: null,
        board: null,
        syncIndicator: "idle",
      }),
    ),
  );
  assert.ok(visibleText(idleEnHtml).includes("Idle"));

  assert.match(cssSource, /\.swarm-sync-pill\.is-idle\s+\.swarm-sync-dot/);
  assert.match(cssSource, /\.swarm-sync-pill\.is-offline\s+\.swarm-sync-dot/);
  assert.match(panelSource, /useState<SwarmSyncIndicator>\("idle"\)/);
  assert.match(panelSource, /setSyncIndicator\("idle"\)/);
  assert.match(panelSource, /onEnsureSession\?: \(\) => Promise<string \| null>/);
  assert.match(panelSource, /if \(!parentSessionId && onEnsureSession\)/);

  const appShellSource = (
    await Promise.all([
      readFile(new URL("./AppShell.tsx", import.meta.url), "utf8"),
      readFile(new URL("./app-shell/AppShellModals.tsx", import.meta.url), "utf8"),
      readFile(new URL("./app-shell/AppShellChatWindowArea.tsx", import.meta.url), "utf8"),
      readFile(new URL("./app-shell/AppShellToolbar.tsx", import.meta.url), "utf8"),
      readFile(new URL("./app-shell/AppShellTopBar.tsx", import.meta.url), "utf8"),
    ])
  ).join("\n");
  assert.match(appShellSource, /ensureActiveSessionForSwarm/);
  assert.match(appShellSource, /onEnsureSession=\{ensureActiveSessionForSwarm\}/);
  assert.match(appShellSource, /onOpenSwarm=\{openSwarmPanel\}/);

  const chatWindowSource = (await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("./chat-window/useChatWindowSwarmAndStats.ts", import.meta.url), "utf8"));
  assert.match(chatWindowSource, /isBareSwarmCommandText\(text\)/);
  assert.match(chatWindowSource, /record\.type !== "swarm_panel_open"/);
  assert.match(chatWindowSource, /openSwarmForStartedCommand/);
});

test("renders Chain selector, Role Preset selector, and waiting_decision prompt card across locales without English leaks in zh-CN", () => {
  const createHtml = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("zh-CN", {
        createOpen: true,
        createAdvancedOpen: true,
      }),
    ),
  );
  const createText = visibleText(createHtml);
  assert.match(createHtml, /data-swarm-chain-select="true"/);
  assert.match(createHtml, /data-swarm-role-select="0"/);
  assert.ok(createText.includes("流水线模板（Chain）"));
  assert.ok(createText.includes("角色预设"));

  const boardWithDecision = normalizeSwarmBoard({
    swarm: {
      version: 1,
      id: "sw-dec-ui",
      title: "拍板卡片测试",
      goal: "验证待拍板请示卡片",
      status: "running",
      workers: [
        {
          id: "w-scout",
          name: "scout",
          role: "只读代码侦察",
          task: "侦察鉴权逻辑",
          status: "waiting_decision",
          outcome: "pending",
          needs: [],
          isolation: "shared",
          gateRepairs: 0,
          pendingDecision: {
            question: "是否启用严格模式校验？",
            options: ["启用严格模式", "保持兼容模式"],
            requestedAt: new Date(NOW - 5_000).toISOString(),
          },
        },
      ],
      messages: [],
    },
    diffs: [],
  });

  const zhHtml = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("zh-CN", {
        board: boardWithDecision,
        selectedBoardId: boardWithDecision.id,
      }),
    ),
  );
  const zhText = visibleText(zhHtml);
  assert.match(zhHtml, /data-swarm-decision-box="scout"/);
  assert.match(zhHtml, /data-swarm-decision-option="启用严格模式"/);
  assert.match(zhHtml, /data-swarm-action="resolve-decision"/);
  assert.ok(zhText.includes("待拍板"));
  assert.ok(zhText.includes("待拍板请示"));
  assert.ok(zhText.includes("是否启用严格模式校验？"));
  assert.ok(zhText.includes("提交决策"));

  const enHtml = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("en", {
        board: boardWithDecision,
        selectedBoardId: boardWithDecision.id,
      }),
    ),
  );
  const enText = visibleText(enHtml);
  assert.ok(enText.includes("Needs decision"));
  assert.ok(enText.includes("Decision requested"));
  assert.ok(enText.includes("Resolve decision"));
});

test("renders Durable Sidecar toggle in create form and Chinese Durable/spawned badges on board and worker cards", () => {
  const t = createSwarmTranslator("zh-CN");
  const createHtml = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("zh-CN", {
        createOpen: true,
        createAdvancedOpen: true,
        createDraft: { ...createDefaultSwarmDraft(t), executionBackend: "durable" },
      }),
    ),
  );
  assert.match(createHtml, /data-swarm-durable-toggle="true"/);
  assert.ok(visibleText(createHtml).includes("持久侧车执行 (Durable)"));

  const durableBoard = normalizeSwarmBoard({
    swarm: {
      version: 1,
      id: "sw-dur-panel",
      title: "持久侧车看板",
      goal: "验证 Durable 徽标与派生标记",
      status: "running",
      executionBackend: "durable",
      workers: [
        {
          id: "impl",
          name: "impl",
          role: "实现者",
          task: "写代码",
          status: "working",
          outcome: "pending",
          isolation: "worktree",
          executionBackend: "durable",
          durableConversationId: 7,
          durableSessionId: "swarm:sw-dur-panel:impl",
          gateRepairs: 0,
        },
        {
          id: "helper",
          name: "helper",
          role: "辅助节点",
          task: "补充单测",
          status: "waiting",
          outcome: "pending",
          isolation: "shared",
          spawnedByWorkerId: "impl",
          gateRepairs: 0,
        },
      ],
      messages: [],
    },
    diffs: [],
  });

  const boardHtml = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("zh-CN", {
        board: durableBoard,
        selectedBoardId: durableBoard.id,
      }),
    ),
  );
  const boardText = visibleText(boardHtml);
  assert.match(boardHtml, /data-swarm-board-backend="durable"/);
  assert.match(boardHtml, /data-swarm-worker-backend="durable"/);
  assert.match(boardHtml, /data-swarm-durable-conv="7"/);
  assert.match(boardHtml, /data-swarm-spawned-by="impl"/);
  assert.ok(boardText.includes("持久侧车"));
  assert.ok(boardText.includes("侧车会话 #7"));
  assert.ok(boardText.includes("派生自 @impl"));
});

test("T5 UI: renders 已客观验证, 未配置门禁（待验证）, 验证已过期, and artifact SHA/changed count in zh-CN", () => {
  const t5Board = normalizeSwarmBoard({
    swarm: {
      version: 1,
      id: "sw-t5-panel",
      title: "产物绑定面板",
      goal: "展示产物与验证状态",
      status: "partial",
      workers: [
        {
          id: "w-ok",
          name: "impl-ok",
          role: "已验证",
          task: "交付并验证",
          status: "done",
          outcome: "passed",
          verificationState: "verified",
          verificationEvidence: "objective_gate",
          verifiedArtifactShas: { "w-ok": "abc123456789" },
          artifact: {
            headSha: "abc123456789",
            changedFiles: ["lib/a.ts", "lib/b.ts"],
            commitCount: 1,
            capturedAt: new Date(NOW).toISOString(),
          },
          gateCommand: "npm test",
          gateRepairs: 0,
          gateResult: { status: "passed", passed: true, command: "npm test", exitCode: 0, attempt: 1, checkedAt: NOW },
        },
        {
          id: "w-unv",
          name: "impl-nogate",
          role: "未配置门禁",
          task: "无门禁交付",
          status: "done",
          outcome: "unverified",
          verificationState: "unverified",
          verificationEvidence: "none",
          artifact: {
            headSha: "def987654321",
            changedFiles: ["lib/c.ts"],
            commitCount: 1,
            capturedAt: new Date(NOW).toISOString(),
          },
          gateRepairs: 0,
        },
        {
          id: "w-stale",
          name: "impl-stale",
          role: "已过期",
          task: "提交推进",
          status: "done",
          outcome: "passed",
          verificationState: "verified",
          verifiedArtifactShas: { "w-stale": "1111111" },
          artifact: {
            headSha: "9999999aaaaa",
            changedFiles: ["lib/d.ts", "lib/e.ts", "lib/f.ts"],
            commitCount: 2,
            capturedAt: new Date(NOW).toISOString(),
          },
          gateRepairs: 0,
        },
      ],
      messages: [],
    },
    diffs: [],
  });

  const html = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("zh-CN", {
        board: t5Board,
        selectedBoardId: t5Board.id,
      }),
    ),
  );
  const text = visibleText(html);
  assert.ok(text.includes("已客观验证"));
  assert.ok(text.includes("未配置门禁（待验证）"));
  assert.ok(text.includes("验证已过期"));
  assert.ok(text.includes("产物 abc1234 · 2 个变更文件"));
  assert.ok(text.includes("产物 def9876 · 1 个变更文件"));
  assert.ok(text.includes("产物 9999999 · 3 个变更文件"));
});

test("renders aggregated file diffs with potential conflict badge, usage bar, patch preview, and per-worker merge", () => {
  const t = createSwarmTranslator("zh-CN");
  const board = sampleBoard();
  board.diffSummaries = [
    {
      workerId: "w-api",
      workerName: "api-worker",
      branch: "swarm/sw-demo-1/api-worker",
      isolation: "worktree",
      hasChanges: true,
      filesChanged: 2,
      insertions: 12,
      deletions: 3,
      files: [
        { path: "shared.ts", status: "modified", additions: 5, deletions: 2 },
        { path: "api.ts", status: "added", additions: 7, deletions: 1 },
      ],
      merged: false,
      cleanedUp: false,
      canMerge: true,
    },
    {
      workerId: "w-ui",
      workerName: "ui-worker",
      branch: "swarm/sw-demo-1/ui-worker",
      isolation: "worktree",
      hasChanges: true,
      filesChanged: 1,
      insertions: 4,
      deletions: 1,
      files: [{ path: "shared.ts", status: "modified", additions: 4, deletions: 1 }],
      merged: false,
      cleanedUp: false,
      canMerge: true,
    },
  ];
  const aggHtml = renderToStaticMarkup(
    h(SwarmPanelView, {
      boards: [summarizeSwarmBoard(board)],
      selectedBoardId: board.id,
      board,
      loadingList: false,
      loadingBoard: false,
      refreshing: false,
      syncIndicator: "live",
      mode: "drawer",
      createOpen: false,
      createDraft: createDefaultSwarmDraft(t),
      createError: null,
      creating: false,
      stopping: false,
      steerWorkerName: null,
      steerText: "",
      steering: false,
      messageTarget: "all",
      messageText: "",
      sendingMessage: false,
      expandedDiffWorkers: new Set(["w-api"]),
      diffViewMode: "aggregated",
      onChangeDiffViewMode() {},
      expandedPatchKeys: new Set(["w-api\0shared.ts"]),
      patchCache: {
        "w-api\0shared.ts": { patch: "@@ -1,2 +1,2 @@\n-old\n+new", truncated: false },
      },
      onTogglePatch() {},
      onRequestMergeWorker() {},
      usageSummary: {
        totalInput: 1000,
        totalOutput: 250,
        totalCacheRead: 500,
        totalCacheWrite: 0,
        totalTokens: 1750,
        totalCost: 0.0125,
        workerCountWithUsage: 1,
        byWorker: {},
      },
      confirmAction: null,
      mergeBusy: false,
      cleanupBusy: false,
      feedback: null,
      nowMs: NOW,
      t,
      onSelectBoard() {},
      onRefresh() {},
      onToggleCreate() {},
      onUpdateCreateDraft() {},
      onSubmitCreate() {},
      onStopSwarm() {},
      onOpenSteer() {},
      onCancelSteer() {},
      onSteerTextChange() {},
      onSubmitSteer() {},
      onPickMessageTarget() {},
      onMessageTextChange() {},
      onSubmitMessage() {},
      onToggleDiffWorker() {},
      onRequestConfirm() {},
      onConfirmMerge() {},
      onConfirmCleanup() {},
      onDismissFeedback() {},
    }),
  );

  assert.match(aggHtml, /data-swarm-usage-summary="true"/);
  assert.match(aggHtml, /1\.8K tokens/);
  assert.match(aggHtml, /\$0\.0125/);
  assert.match(aggHtml, /data-swarm-diff-conflict="true"/);
  assert.match(aggHtml, /data-swarm-patch-preview="true"/);
  assert.match(aggHtml, /is-add/);

  const byWorkerHtml = renderToStaticMarkup(
    h(SwarmPanelView, {
      boards: [summarizeSwarmBoard(board)],
      selectedBoardId: board.id,
      board,
      loadingList: false,
      loadingBoard: false,
      refreshing: false,
      syncIndicator: "live",
      mode: "drawer",
      createOpen: false,
      createDraft: createDefaultSwarmDraft(t),
      createError: null,
      creating: false,
      stopping: false,
      steerWorkerName: null,
      steerText: "",
      steering: false,
      messageTarget: "all",
      messageText: "",
      sendingMessage: false,
      expandedDiffWorkers: new Set(["w-api"]),
      diffViewMode: "by_worker",
      onChangeDiffViewMode() {},
      onTogglePatch() {},
      onRequestMergeWorker() {},
      confirmAction: null,
      mergeBusy: false,
      cleanupBusy: false,
      feedback: null,
      nowMs: NOW,
      t,
      onSelectBoard() {},
      onRefresh() {},
      onToggleCreate() {},
      onUpdateCreateDraft() {},
      onSubmitCreate() {},
      onStopSwarm() {},
      onOpenSteer() {},
      onCancelSteer() {},
      onSteerTextChange() {},
      onSubmitSteer() {},
      onPickMessageTarget() {},
      onMessageTextChange() {},
      onSubmitMessage() {},
      onToggleDiffWorker() {},
      onRequestConfirm() {},
      onConfirmMerge() {},
      onConfirmCleanup() {},
      onDismissFeedback() {},
    }),
  );
  assert.match(byWorkerHtml, /data-swarm-action="merge-worker"/);
});

test("SwarmPanelView renders roleModels inputs, worker model badges, rerun button, and 3-way conflict resolver", () => {
  const t = createSwarmTranslator("zh-CN");
  const board = normalizeSwarmBoard({
    swarm: {
      id: "sw-m2-ui",
      title: "M2 协作测试",
      goal: "验证角色模型、局部重跑与三方冲突解决",
      status: "completed",
      roleModels: { planner: "openai/gpt-4o", worker: "anthropic/claude-sonnet-4-5" },
      resolvedConflicts: {
        "src/done.ts": {
          filePath: "src/done.ts",
          strategy: "manual",
          resolvedAt: "2026-12-02T00:00:00Z",
          resolvedBy: "user",
        },
      },
      workers: [
        {
          id: "w-a",
          name: "w-a",
          role: "Worker A",
          task: "task a",
          status: "done",
          outcome: "passed",
          needs: [],
          isolation: "worktree",
          model: "anthropic/claude-sonnet-4-5",
        },
        {
          id: "w-b",
          name: "w-b",
          role: "Worker B",
          task: "task b",
          status: "done",
          outcome: "passed",
          needs: [],
          isolation: "worktree",
          model: "openai/gpt-4o-mini",
        },
      ],
      diffs: [
        {
          workerId: "w-a",
          workerName: "w-a",
          hasChanges: true,
          filesChanged: 1,
          insertions: 3,
          deletions: 1,
          files: [{ path: "src/shared.ts", status: "modified", additions: 3, deletions: 1 }],
        },
        {
          workerId: "w-b",
          workerName: "w-b",
          hasChanges: true,
          filesChanged: 1,
          insertions: 2,
          deletions: 1,
          files: [{ path: "src/shared.ts", status: "modified", additions: 2, deletions: 1 }],
        },
      ],
    },
  });

  const draft = createDefaultSwarmDraft(t);
  draft.roleModels = { planner: "openai/gpt-4o" };

  const html = renderToStaticMarkup(
    h(SwarmPanelView, {
      boards: [summarizeSwarmBoard(board)],
      selectedBoardId: board.id,
      board,
      loadingList: false,
      loadingBoard: false,
      refreshing: false,
      syncIndicator: "live",
      mode: "drawer",
      createOpen: true,
      createAdvancedOpen: true,
      createDraft: draft,
      createError: null,
      creating: false,
      stopping: false,
      steerWorkerName: null,
      steerText: "",
      steering: false,
      messageTarget: "all",
      messageText: "",
      sendingMessage: false,
      expandedDiffWorkers: new Set(),
      diffViewMode: "aggregated",
      conflictFile: "src/shared.ts",
      conflictDetail: {
        filePath: "src/shared.ts",
        baseRef: "abcdef123456",
        base: { exists: true, binary: false, content: "base line", truncated: false, byteSize: 9 },
        current: { exists: true, binary: false, content: "curr line", truncated: false, byteSize: 9 },
        workers: [
          { workerId: "w-a", workerName: "w-a", role: "Worker A", status: "done", exists: true, binary: false, content: "w-a line", truncated: false, byteSize: 8 },
          { workerId: "w-b", workerName: "w-b", role: "Worker B", status: "done", exists: true, binary: false, content: "w-b line", truncated: false, byteSize: 8 },
        ],
        mergedPreview: "<<<<<<< @w-a\nw-a line\n=======\nw-b line\n>>>>>>> @w-b",
      },
      conflictManualContent: "resolved line",
      onOpenConflictResolver() {},
      onCloseConflictResolver() {},
      onConflictManualContentChange() {},
      onResolveConflict() {},
      onRerunWorker() {},
      confirmAction: null,
      mergeBusy: false,
      cleanupBusy: false,
      feedback: null,
      nowMs: NOW,
      t,
      onSelectBoard() {},
      onRefresh() {},
      onToggleCreate() {},
      onUpdateCreateDraft() {},
      onSubmitCreate() {},
      onStopSwarm() {},
      onOpenSteer() {},
      onCancelSteer() {},
      onSteerTextChange() {},
      onSubmitSteer() {},
      onPickMessageTarget() {},
      onMessageTextChange() {},
      onSubmitMessage() {},
      onToggleDiffWorker() {},
      onRequestConfirm() {},
      onConfirmMerge() {},
      onConfirmCleanup() {},
      onDismissFeedback() {},
    }),
  );

  assert.match(html, /data-swarm-role-model="planner"/);
  assert.match(html, /data-swarm-worker-model="anthropic\/claude-sonnet-4-5"/);
  assert.match(html, /data-swarm-action="rerun-worker"/);
  assert.match(html, /data-swarm-action="open-conflict-resolver"/);
  assert.match(html, /data-swarm-conflict-resolver="true"/);
  assert.match(html, /data-swarm-action="pick-conflict-worker"/);
  assert.match(html, /data-swarm-action="apply-manual-conflict"/);
});

test("SwarmPanelView renders inspect live session button and rollback checkpoint button", () => {
  const t = createSwarmTranslator("zh-CN");
  const board = normalizeSwarmBoard({
    swarm: {
      id: "sw-v119-ui",
      title: "v1.19 UI",
      goal: "inspect session and rollback checkpoint",
      status: "completed",
      lastCheckpointRef: "refs/awp/checkpoints/test/cp-1",
      workers: [
        {
          id: "w-sub",
          name: "w-sub",
          role: "Worker",
          task: "work",
          status: "done",
          outcome: "passed",
          needs: [],
          isolation: "worktree",
          subagentSessionId: "sub-sess-123",
        },
      ],
    },
  });
  const html = renderToStaticMarkup(
    h(SwarmPanelView, {
      ...baseProps("zh-CN", { board }),
      confirmRollbackRef: null,
      rollingBackCheckpoint: false,
      onInspectWorkerSession() {},
      onRequestRollbackConfirm() {},
      onConfirmRollbackCheckpoint() {},
    }),
  );
  assert.match(html, /data-swarm-action="open-worker-session"/);
  assert.match(html, /data-swarm-action="rollback-checkpoint"/);
});

test("v1.31.0 SwarmPanelView defaults to minimal 3-step create form, collapsed collab log, back button, and Git Diff shortcut", () => {
  const minimalCreateHtml = renderToStaticMarkup(
    h(
      SwarmPanelView,
      baseProps("zh-CN", {
        createOpen: true,
        createAdvancedOpen: false,
        messagesExpanded: false,
        onBackToTasks: () => {},
        onOpenGitDiffReview: () => {},
      }),
    ),
  );
  const minimalText = visibleText(minimalCreateHtml);

  assert.match(minimalCreateHtml, /data-swarm-action="back-to-tasks"/);
  assert.match(minimalCreateHtml, /data-swarm-goal-input="true"/);
  assert.match(minimalCreateHtml, /data-swarm-strategy="research"/);
  assert.match(minimalCreateHtml, /data-swarm-strategy="pipeline"/);
  assert.match(minimalCreateHtml, /data-swarm-strategy="parallel"/);
  assert.match(minimalCreateHtml, /data-swarm-worktree-toggle="true"/);
  assert.match(minimalCreateHtml, /data-swarm-action="toggle-create-advanced"/);

  // Advanced controls & draft worker matrix stay lazy-unmounted when collapsed
  assert.doesNotMatch(minimalCreateHtml, /data-swarm-create-advanced="true"/);
  assert.doesNotMatch(minimalCreateHtml, /data-swarm-chain-select="true"/);
  assert.doesNotMatch(minimalCreateHtml, /data-swarm-durable-toggle="true"/);
  assert.doesNotMatch(minimalCreateHtml, /data-swarm-role-models-section="true"/);
  assert.doesNotMatch(minimalCreateHtml, /swarm-draft-worker-item/);

  // Collab message log defaults collapsed without mounting DOM list until expanded
  assert.match(minimalCreateHtml, /data-swarm-action="toggle-messages"/);
  assert.ok(minimalText.includes("内部协同日志 (4)"));
  assert.doesNotMatch(minimalCreateHtml, /class="swarm-messages-card"/);

  // Worktree diffs expose shortcut into workspace Git Diff Review
  assert.match(minimalCreateHtml, /data-swarm-action="open-git-diff"/);
  assert.ok(minimalText.includes("Git 交付 / Diff 审阅"));
});

test("SwarmPanel syncs board changes, protects confirmRollback and busy states on Escape, and locks submit/Enter handlers", () => {
  assert.match(panelSource, /const publishBoards = useCallback/);
  assert.match(panelSource, /onBoardsChange\?\.\(nextList\)/);
  assert.match(panelSource, /onActiveCountChange\?\.\(activeCount\)/);
  assert.match(panelSource, /notifySwarmBoardsChanged\(\{ boards: nextList, activeCount \}\)/);
  assert.match(panelSource, /if \(confirmBusyRef\.current\) return;\s*if \(confirmRollbackRefState\.current\)/);
  assert.match(panelSource, /if \(!board \|\| mergeBusy \|\| cleanupBusy\) return;/);
  assert.match(panelSource, /!event\.nativeEvent\.isComposing && !resolvingDecision && decisionInput\.trim\(\)/);
  assert.match(panelSource, /!event\.nativeEvent\.isComposing && !steering && steerText\.trim\(\)/);
});
