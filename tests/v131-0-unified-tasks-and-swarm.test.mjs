import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const root = process.cwd();
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });

const { createSwarmTranslator } = await jiti.import("../components/swarm-messages.ts");
const {
  applyDraftIsolationToggle,
  applyStrategyPresetToDraft,
  buildCreateSwarmPayload,
  createDefaultSwarmDraft,
  inferDraftStrategyId,
  summarizeSwarmBoard,
} = await jiti.import("../components/swarm-panel-state.ts");
const { summarizeSwarmBoard: summarizeBoardFromStore } = await jiti.import("../lib/swarm-board-store.ts");
const { buildUnifiedTasksSnapshot } = await jiti.import("../lib/unified-tasks.ts");
const { UnifiedTasksPopover } = await jiti.import("../components/app-shell/UnifiedTasksPopover.tsx");

function visibleText(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

test("v1.31.0 Swarm strategy presets map to audit/feature/parallel-fix and preserve {goal} rendering", () => {
  const t = createSwarmTranslator("zh-CN");
  const base = createDefaultSwarmDraft(t, { executionEngine: "codex" });
  assert.equal(base.executionEngine, "codex");
  assert.equal(inferDraftStrategyId(base), "custom");

  // 1. Read-only parallel research -> audit + shared isolation
  const research = applyStrategyPresetToDraft({ ...base, goal: "排查连接泄漏" }, "research");
  assert.equal(inferDraftStrategyId(research), "research");
  assert.equal(research.chain, "audit");
  assert.equal(research.isolation, "shared");
  assert.ok(research.workers.length >= 2);
  assert.ok(research.workers.every((w) => w.isolation === "shared"));

  // 2. Dev & verify pipeline -> feature + worktree for write workers
  const pipeline = applyStrategyPresetToDraft({ ...base, goal: "" }, "pipeline");
  assert.equal(inferDraftStrategyId(pipeline), "pipeline");
  assert.equal(pipeline.chain, "feature");
  assert.equal(pipeline.isolation, "worktree");

  // Even if goal is filled AFTER picking strategy card, payload replaces {goal}
  const payload = buildCreateSwarmPayload({ ...pipeline, goal: "重构顶栏菜单" }, { omitWorkersForAutoPlan: false });
  assert.ok(payload.workers.every((w) => !w.task.includes("{goal}")));
  assert.ok(payload.workers.some((w) => w.task.includes("重构顶栏菜单")));

  // 3. Parallel multi-branch comparison -> parallel-fix + worktree
  const parallel = applyStrategyPresetToDraft({ ...base, goal: "对比修复方案" }, "parallel");
  assert.equal(inferDraftStrategyId(parallel), "parallel");
  assert.equal(parallel.chain, "parallel-fix");
  assert.equal(parallel.isolation, "worktree");

  // Toggling worktree off forces all workers to shared
  const shared = applyDraftIsolationToggle(parallel, false);
  assert.equal(shared.isolation, "shared");
  assert.ok(shared.workers.every((w) => w.isolation === "shared"));
});

test("v1.31.0 swarm-board-store and swarm-panel-state populate truthful active/waitingDecision/unmerged summary counters", () => {
  const board = {
    version: 1,
    id: "sw-truth",
    title: "真相状态统计",
    goal: "统计待拍板与未合并产物",
    status: "completed",
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T02:00:00.000Z",
    workers: [
      {
        id: "w-1",
        name: "impl",
        role: "实现",
        task: "写代码",
        status: "done",
        outcome: "passed",
        needs: [],
        isolation: "worktree",
        gateRepairs: 0,
        merged: false,
        cleanedUp: false,
        artifact: {
          headSha: "abc1234",
          changedFiles: ["a.ts"],
          commitCount: 1,
          capturedAt: "2026-12-06T02:00:00.000Z",
        },
      },
    ],
    messages: [],
    diffSummaries: [],
  };
  const storeSummary = summarizeBoardFromStore(board);
  assert.equal(storeSummary.unmergedWorkers, 1);
  assert.equal(storeSummary.waitingDecisionWorkers, 0);
  assert.equal(storeSummary.workingWorkers, 0);

  const clientSummary = summarizeSwarmBoard(board);
  assert.equal(clientSummary.unmergedWorkers, 1);
});

test("v1.31.0 UnifiedTasksPopover renders empty state, active/history folding (>5), return banner, and shortcuts cleanly", () => {
  const emptySnap = buildUnifiedTasksSnapshot({ locale: "zh-CN" });
  const emptyHtml = renderToStaticMarkup(
    h(UnifiedTasksPopover, {
      snapshot: emptySnap,
      locale: "zh-CN",
      onOpenPiSession() {},
      onOpenCodexSubagent() {},
      onOpenSwarm() {},
      onCreateSwarm() {},
      onClose() {},
    }),
  );
  const emptyText = visibleText(emptyHtml);
  assert.match(emptyHtml, /data-unified-tasks-popover="true"/);
  assert.match(emptyHtml, /data-swarm-action="launch-create"/);
  assert.ok(emptyText.includes("当前无进行中或待处理任务"));

  // Populated snapshot with subagent view return banner & 8 history items
  const historySubs = Array.from({ length: 8 }, (_, i) => ({
    id: `sub-${i}`,
    path: `/tmp/sub-${i}.jsonl`,
    cwd: "/w",
    name: `历史子任务 ${i}`,
    created: "2026-12-06T00:00:00Z",
    modified: `2026-12-06T0${i}:00:00Z`,
    messageCount: 2,
    relation: { kind: "subagent", parentSessionId: "root", profile: "scout", description: `Desc ${i}`, status: "completed" },
  }));
  const snap = buildUnifiedTasksSnapshot({
    piSubagents: historySubs,
    runningSessionIds: new Set(),
    swarmBoards: [
      {
        id: "sw-dec",
        title: "等待拍板审批",
        goal: "检查是否允许修改 schema",
        status: "running",
        createdAt: "2026-12-06T01:00:00Z",
        updatedAt: "2026-12-06T09:00:00Z",
        workerCount: 2,
        completedWorkers: 0,
        activeWorkers: 1,
        waitingDecisionWorkers: 1,
        failedWorkers: 0,
        unmergedWorkers: 0,
        messageCount: 2,
      },
    ],
    locale: "zh-CN",
  });

  const fullHtml = renderToStaticMarkup(
    h(UnifiedTasksPopover, {
      snapshot: snap,
      locale: "zh-CN",
      selectedSessionId: "sub-0",
      isSubagentView: true,
      parentSessionTitle: "主对话工作台",
      hasCodexSession: true,
      hasSwarmBoards: true,
      onReturnToParent() {},
      onOpenPiSession() {},
      onOpenCodexSubagent() {},
      onOpenSwarm() {},
      onCreateSwarm() {},
      onRefresh() {},
      onClose() {},
    }),
  );
  const fullText = visibleText(fullHtml);
  assert.match(fullHtml, /data-unified-tasks-return="true"/);
  assert.ok(fullText.includes("← 返回主对话"));
  assert.ok(fullText.includes("待你拍板"));
  assert.match(fullHtml, /data-unified-tasks-toggle-history="true"/);
  assert.ok(fullText.includes("最近 5 条 / 8"));
  assert.match(fullHtml, /class="ag-unified-tasks-footer"/);
  assert.match(fullHtml, /data-unified-tasks-open-codex="true"/);
});

test("v1.31.0 enforces zero idle polling, status reconciliation, dynamic split, and sticky subagent return bar contracts", async () => {
  const [syncSrc, agentPanelSrc, dynamicSrc, chatWindowSrc, toolbarSrc, topBarSrc, globalsCss] = await Promise.all([
    readFile(path.join(root, "components/app-shell/useUnifiedTasksSync.ts"), "utf8"),
    readFile(path.join(root, "components/AgentSessionPanel.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellDynamicPanels.tsx"), "utf8"),
    readFile(path.join(root, "components/ChatWindow.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellToolbar.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellTopBar.tsx"), "utf8"),
    readFile(path.join(root, "app/globals.css"), "utf8"),
  ]);

  const intervalCount = (syncSrc.match(/\bsetInterval\s*\(/g) || []).length;
  assert.equal(intervalCount, 1, "useUnifiedTasksSync may only schedule the active Codex/ACP subagent refresh interval");
  const activeGuardIndex = syncSrc.indexOf("if (!codexSessionId || !parentCodexRunning) return;");
  const intervalIndex = syncSrc.indexOf("window.setInterval(");
  assert.ok(activeGuardIndex > -1 && intervalIndex > activeGuardIndex, "the subagent interval must be gated by parentCodexRunning");
  assert.match(syncSrc, /if \(!codexSessionId \|\| !parentCodexRunning\) return;[\s\S]{0,300}?window\.setInterval\(\(\) => \{[\s\S]{0,200}?document\.visibilityState === "visible"[\s\S]{0,200}?\}, 5000\);/, "the 5s refresh must stay inside the active parentCodexRunning guard and visibility check");
  assert.doesNotMatch(syncSrc, /server-only/, "useUnifiedTasksSync must NOT import server-only modules");
  assert.match(syncSrc, /getSharedClientEventMux/);
  assert.match(agentPanelSrc, /reconcileSubagentStatus/);
  assert.match(dynamicSrc, /UnifiedTasksPopover\s*=\s*dynamic\(/);
  assert.match(chatWindowSrc, /data-subagent-return-bar="true"/);
  assert.match(chatWindowSrc, /data-subagent-return-button="true"/);
  assert.match(toolbarSrc, /data-topbar-panel-trigger="tasks"/);
  assert.doesNotMatch(toolbarSrc, /data-topbar-panel-trigger="agents"/);
  assert.doesNotMatch(toolbarSrc, /data-topbar-panel-trigger="codex-subagents"/);
  assert.match(topBarSrc, /activeTopPanel === "tasks"/);
  assert.match(topBarSrc, /<UnifiedTasksPopover/);
  assert.match(topBarSrc, /onReturnToParent=/);
  assert.match(topBarSrc, /onOpenSwarm=/);
  assert.match(topBarSrc, /onOpenCodexSubagent=/);
  assert.match(globalsCss, /\.pi-subagent-return-bar/);
  assert.match(globalsCss, /\.ag-unified-tasks-popover/);
});
