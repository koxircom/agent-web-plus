import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const cssStubPath = fileURLToPath(new URL("./checkpoint-messages.ts", import.meta.url));

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: {
    "../app/checkpoint-ui.css": cssStubPath,
    "@/app/checkpoint-ui.css": cssStubPath,
  },
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n.tsx");
const {
  DurableStatusBannerView,
  createDurablePollController,
  deriveDurableBannerModel,
  fetchDurableStatus,
  hasActiveDurableWork,
  parseDurableApiSnapshot,
  postDurableAction,
} = await jiti.import("./DurableStatusBanner.tsx");

const h = React.createElement;
const bannerSource = await readFile(new URL("./DurableStatusBanner.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("../app/checkpoint-ui.css", import.meta.url), "utf8");

function renderBanner(props, locale = "zh-CN") {
  return renderToStaticMarkup(
    h(
      I18nProvider,
      { initialLocale: locale },
      h(DurableStatusBannerView, {
        model: null,
        busyAction: null,
        feedbackError: null,
        onResume() {},
        onCancelOrDismiss() {},
        onOpenCheckpoints() {},
        ...props,
      }),
    ),
  );
}

test("returns null and renders zero markup when no active durable or interrupted task exists", () => {
  assert.equal(parseDurableApiSnapshot(null), null);
  assert.equal(parseDurableApiSnapshot({ ok: false }), null);

  const idleSnapshot = parseDurableApiSnapshot({
    ok: true,
    sessionId: "sess-1",
    backend: "pi-durable-worker",
    worker: {
      enabled: true,
      backend: "pi-durable-worker",
      running: true,
      healthy: true,
      pid: 1234,
      uptimeSeconds: 100,
      storage: "sqlite-wal",
      transport: "unix-socket",
      activeRuns: 0,
      resumedCount: 0,
      fallbackActive: false,
    },
    taskGraph: { totalTasks: 0, activeTasks: 0, sessionTasks: [] },
    session: {
      sessionId: "sess-1",
      activeRun: {
        runId: "run-std",
        sessionId: "sess-1",
        turnId: "t1",
        mode: "standard",
        status: "active",
        startedAt: 1000,
        updatedAt: 1000,
        restartChainCount: 0,
      },
      interrupted: null,
      recentContinuationCount: 0,
      maxRestartChain: 3,
      windowMs: 300000,
      circuitOpen: false,
    },
  });

  // Standard (non-durable) active runs must NOT trigger the durable banner.
  assert.equal(deriveDurableBannerModel(idleSnapshot, "sess-1"), null);
  assert.equal(renderBanner({ model: null }), "");
});

test("derives and renders active Sidecar durable task banner with equal-height action buttons", () => {
  const snapshot = parseDurableApiSnapshot({
    ok: true,
    sessionId: "sess-1",
    backend: "pi-durable-worker",
    worker: {
      enabled: true,
      backend: "pi-durable-worker",
      running: true,
      healthy: true,
      pid: 2048,
      uptimeSeconds: 42,
      storage: "sqlite-wal",
      transport: "unix-socket",
      activeRuns: 1,
      resumedCount: 0,
      fallbackActive: false,
    },
    taskGraph: {
      totalTasks: 1,
      activeTasks: 1,
      sessionTasks: [
        {
          id: 9,
          kind: "root-turn",
          sessionId: "sess-1",
          conversationId: 1,
          status: "running",
          phase: "execute",
          abortRequested: false,
        },
      ],
    },
    session: {
      sessionId: "sess-1",
      activeRun: {
        runId: "run-dur-1",
        sessionId: "sess-1",
        turnId: "turn-9",
        mode: "durable",
        status: "active",
        startedAt: 1000,
        updatedAt: 2000,
        promptSummary: "全量回归构建并验证产物",
        restartChainCount: 0,
      },
      interrupted: null,
      recentContinuationCount: 0,
      maxRestartChain: 3,
      windowMs: 300000,
      circuitOpen: false,
    },
  });

  const model = deriveDurableBannerModel(snapshot, "sess-1");
  assert.ok(model);
  assert.equal(model.kind, "active");
  assert.equal(model.primaryTaskId, 9);
  assert.equal(model.canResume, false);
  assert.equal(model.dismissOnCancel, false);

  const html = renderBanner({ model });
  assert.match(html, /data-durable-status-banner="true"/);
  assert.match(html, /data-durable-banner-kind="active"/);
  assert.match(html, /长任务状态/);
  assert.match(html, /长任务后台运行中/);
  assert.match(html, /全量回归构建并验证产物/);
  assert.match(html, /独立工作进程/);
  assert.match(html, /查看快照/);
  assert.match(html, /取消任务/);
  assert.doesNotMatch(html, /继续执行/);
});

test("derives and renders interrupted and circuit_open banners with resume, checkpoints, and dismiss controls", () => {
  const interruptedSnap = parseDurableApiSnapshot({
    ok: true,
    sessionId: "sess-2",
    backend: "journal-rpc",
    session: {
      sessionId: "sess-2",
      activeRun: null,
      interrupted: {
        runId: "run-2",
        sessionId: "sess-2",
        mode: "durable",
        status: "interrupted",
        action: "manual_review",
        canAutoContinue: false,
        canManualResume: true,
        nextRestartChainCount: 1,
        remainingAutoContinues: 2,
        hasSideEffectTools: true,
        unsafeToolNames: ["bash", "edit"],
        promptSummary: "重构发布脚本并运行验证",
        reason: "服务重启中断",
        updatedAt: 5000,
      },
      recentContinuationCount: 1,
      maxRestartChain: 3,
      windowMs: 300000,
      circuitOpen: false,
    },
  });

  const interruptedModel = deriveDurableBannerModel(interruptedSnap, "sess-2");
  assert.ok(interruptedModel);
  assert.equal(interruptedModel.kind, "interrupted");
  assert.equal(interruptedModel.canResume, true);
  assert.equal(interruptedModel.unsafeToolCount, 2);
  assert.equal(interruptedModel.dismissOnCancel, true);

  const html1 = renderBanner({ model: interruptedModel });
  assert.match(html1, /data-durable-banner-kind="interrupted"/);
  assert.match(html1, /发现待续跑的中断长任务/);
  assert.match(html1, /含 2 项副作用工具待核对/);
  assert.match(html1, /继续执行/);
  assert.match(html1, /查看快照/);
  assert.match(html1, /忽略/);

  const circuitSnap = parseDurableApiSnapshot({
    ok: true,
    sessionId: "sess-3",
    backend: "journal-rpc",
    session: {
      sessionId: "sess-3",
      activeRun: null,
      interrupted: {
        runId: "run-3",
        sessionId: "sess-3",
        mode: "durable",
        status: "circuit_open",
        action: "circuit_open",
        canAutoContinue: false,
        canManualResume: true,
        nextRestartChainCount: 4,
        remainingAutoContinues: 0,
        hasSideEffectTools: false,
        promptSummary: "夜间巡检任务",
        reason: "5 分钟内自动续跑达到上限",
        updatedAt: 6000,
      },
      recentContinuationCount: 3,
      maxRestartChain: 3,
      windowMs: 300000,
      circuitOpen: true,
    },
  });

  const circuitModel = deriveDurableBannerModel(circuitSnap, "sess-3");
  assert.ok(circuitModel);
  assert.equal(circuitModel.kind, "circuit_open");

  const html2 = renderBanner({ model: circuitModel });
  assert.match(html2, /data-durable-banner-kind="circuit_open"/);
  assert.match(html2, /长任务自动续跑已熔断，等待人工确认/);
  assert.match(html2, /已续跑 3\/3 次/);
  assert.match(html2, /继续执行/);
});

test("suppresses cancelled or dismissed interrupted entries and keeps silent 404/uniform button CSS", () => {
  const dismissedSnap = parseDurableApiSnapshot({
    ok: true,
    sessionId: "sess-4",
    backend: "journal-rpc",
    session: {
      sessionId: "sess-4",
      activeRun: null,
      interrupted: {
        runId: "run-4",
        sessionId: "sess-4",
        mode: "durable",
        status: "dismissed",
        action: "dismissed",
        canAutoContinue: false,
        canManualResume: false,
        nextRestartChainCount: 0,
        remainingAutoContinues: 3,
        hasSideEffectTools: false,
        reason: "user dismissed",
        updatedAt: 7000,
      },
      recentContinuationCount: 0,
      maxRestartChain: 3,
      windowMs: 300000,
      circuitOpen: false,
    },
  });
  assert.equal(deriveDurableBannerModel(dismissedSnap, "sess-4"), null);

  assert.match(bannerSource, /response\.status === 404 \|\| response\.status === 405 \|\| response\.status === 501/);
  assert.match(bannerSource, /endpointUnavailableRef\.current = true/);
  assert.match(bannerSource, /action:\s*"resume"/);
  assert.match(bannerSource, /action:\s*"abort"/);
  assert.match(cssSource, /\.durable-banner-btn\s*\{[^}]*height:\s*28px;/s);
});

test("fetchDurableStatus silently degrades on 404/501 and postDurableAction sends exact /api/durable payloads", async () => {
  const notFoundRes = await fetchDurableStatus("sess-1", {
    fetchImpl: async () => ({ ok: false, status: 404, async json() { return {}; } }),
  });
  assert.deepEqual(notFoundRes, { status: "unavailable" });

  const serverErrRes = await fetchDurableStatus("sess-1", {
    fetchImpl: async () => ({ ok: false, status: 500, async json() { return {}; } }),
  });
  assert.deepEqual(serverErrRes, { status: "ignored" });

  const postCalls = [];
  const mockPost = async (url, init) => {
    postCalls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async json() {
        return { ok: true, dispatched: true, notice: "ok" };
      },
    };
  };

  const resumeRes = await postDurableAction(
    { sessionId: "sess-1", dismissOnCancel: true },
    "resume",
    "操作失败",
    { fetchImpl: mockPost },
  );
  assert.equal(resumeRes.status, "ok");
  assert.equal(postCalls[0].url, "/api/durable");
  assert.deepEqual(JSON.parse(postCalls[0].init.body), {
    action: "resume",
    sessionId: "sess-1",
  });

  const cancelRes = await postDurableAction(
    { sessionId: "sess-1", dismissOnCancel: false, primaryTaskId: 12 },
    "abort",
    "操作失败",
    { fetchImpl: mockPost },
  );
  assert.equal(cancelRes.status, "ok");
  assert.deepEqual(JSON.parse(postCalls[1].init.body), {
    action: "abort",
    sessionId: "sess-1",
    dismiss: false,
    taskId: 12,
  });

  const enHtml = renderBanner({
    model: {
      kind: "interrupted",
      sessionId: "sess-1",
      backend: "pi-durable-worker",
      summary: "Nightly check",
      activeTaskCount: 0,
      canResume: true,
      dismissOnCancel: true,
      unsafeToolCount: 0,
      restartCount: 1,
      maxRestartChain: 3,
    },
  }, "en");
  assert.match(enHtml, /Durable task/);
  assert.match(enHtml, /Resume/);
  assert.match(enHtml, /Checkpoints/);
  assert.match(enHtml, /Dismiss/);
});

test("hasActiveDurableWork and createDurablePollController do zero idle polling and stop timer when work completes", async () => {
  const idleSnapshot = parseDurableApiSnapshot({
    ok: true,
    sessionId: "sess-idle",
    backend: "pi-durable-worker",
    worker: {
      enabled: true,
      backend: "pi-durable-worker",
      running: true,
      healthy: true,
      external: true,
      pid: 4321,
      uptimeSeconds: 10,
      storage: "sqlite-wal",
      transport: "tcp-http",
      activeRuns: 0,
      resumedCount: 0,
      fallbackActive: false,
    },
    taskGraph: { totalTasks: 0, activeTasks: 0, sessionTasks: [] },
    session: {
      sessionId: "sess-idle",
      activeRun: {
        runId: "run-std",
        sessionId: "sess-idle",
        turnId: "t1",
        mode: "standard",
        status: "active",
        startedAt: 1000,
        updatedAt: 1000,
        restartChainCount: 0,
      },
      interrupted: null,
      recentContinuationCount: 0,
      maxRestartChain: 3,
      windowMs: 300000,
      circuitOpen: false,
    },
  });

  assert.equal(hasActiveDurableWork(idleSnapshot), false);
  for (const status of ["pending", "running", "waiting", "sleeping", "completing"]) {
    assert.equal(
      hasActiveDurableWork({
        ok: true,
        sessionId: "sess-task",
        backend: "pi-durable-worker",
        taskGraph: {
          totalTasks: 1,
          activeTasks: 1,
          sessionTasks: [{ id: 1, kind: "root", sessionId: "sess-task", conversationId: 1, status, abortRequested: false }],
        },
      }),
      true,
    );
  }
  assert.equal(
    hasActiveDurableWork({
      ok: true,
      sessionId: "sess-run",
      backend: "journal-rpc",
      session: {
        sessionId: "sess-run",
        activeRun: {
          runId: "r-1",
          sessionId: "sess-run",
          turnId: null,
          mode: "standard",
          status: "running",
          startedAt: 1,
          updatedAt: 1,
          restartChainCount: 0,
        },
        interrupted: null,
        recentContinuationCount: 0,
        maxRestartChain: 3,
        windowMs: 300000,
        circuitOpen: false,
      },
    }),
    true,
  );

  // Case A: Idle snapshot -> 1 initial fetch, 0 intervals armed, 0 extra polls.
  let intervalCalls = 0;
  let clearCalls = 0;
  let idleFetchCount = 0;
  const idleController = createDurablePollController({
    sessionId: "sess-idle",
    pollIntervalMs: 15_000,
    fetchImpl: async () => {
      idleFetchCount += 1;
      return { ok: true, status: 200, async json() { return idleSnapshot; } };
    },
    onSnapshot() {},
    setIntervalFn: () => {
      intervalCalls += 1;
      return 1;
    },
    clearIntervalFn: () => {
      clearCalls += 1;
    },
  });
  await idleController.start();
  assert.equal(idleFetchCount, 1);
  assert.equal(intervalCalls, 0);
  assert.equal(idleController.isPolling(), false);
  idleController.stop();

  // Case B: Active -> Active -> Idle transition arms interval once, polls, then clears immediately when idle.
  const activeSnap1 = {
    ok: true,
    sessionId: "sess-active",
    backend: "pi-durable-worker",
    worker: {
      enabled: true,
      backend: "pi-durable-worker",
      running: true,
      healthy: true,
      external: true,
      pid: 99,
      uptimeSeconds: 5,
      storage: "sqlite-wal",
      transport: "tcp-http",
      activeRuns: 1,
      resumedCount: 0,
      fallbackActive: false,
    },
    taskGraph: { totalTasks: 1, activeTasks: 1, sessionTasks: [] },
    session: null,
  };
  const activeSnap2 = {
    ok: true,
    sessionId: "sess-active",
    backend: "pi-durable-worker",
    worker: { ...activeSnap1.worker, activeRuns: 0 },
    taskGraph: {
      totalTasks: 1,
      activeTasks: 1,
      sessionTasks: [{ id: 8, kind: "root", sessionId: "sess-active", conversationId: 1, status: "running", abortRequested: false }],
    },
    session: null,
  };
  const finishedSnap = {
    ok: true,
    sessionId: "sess-active",
    backend: "pi-durable-worker",
    worker: { ...activeSnap1.worker, activeRuns: 0 },
    taskGraph: { totalTasks: 1, activeTasks: 0, sessionTasks: [] },
    session: null,
  };

  const responses = [activeSnap1, activeSnap2, finishedSnap];
  let fetchIndex = 0;
  let scheduledCb = null;
  let armedCount = 0;
  let clearedCount = 0;
  let visibility = "visible";

  const activeController = createDurablePollController({
    sessionId: "sess-active",
    pollIntervalMs: 15_000,
    fetchImpl: async () => {
      const payload = responses[Math.min(fetchIndex, responses.length - 1)];
      fetchIndex += 1;
      return { ok: true, status: 200, async json() { return payload; } };
    },
    onSnapshot() {},
    setIntervalFn: (fn) => {
      armedCount += 1;
      scheduledCb = fn;
      return 42;
    },
    clearIntervalFn: (id) => {
      assert.equal(id, 42);
      clearedCount += 1;
      scheduledCb = null;
    },
    getVisibilityState: () => visibility,
  });

  await activeController.start();
  assert.equal(fetchIndex, 1);
  assert.equal(armedCount, 1);
  assert.equal(activeController.isPolling(), true);

  // Tick 1: still active via sessionTasks -> stays polling.
  await scheduledCb();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetchIndex, 2);
  assert.equal(clearedCount, 0);
  assert.equal(activeController.isPolling(), true);

  // Tick while hidden: skipped.
  visibility = "hidden";
  await scheduledCb();
  assert.equal(fetchIndex, 2);

  // Tick 2 while visible: returns finishedSnap -> clears interval immediately.
  visibility = "visible";
  await scheduledCb();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetchIndex, 3);
  assert.equal(clearedCount, 1);
  assert.equal(activeController.isPolling(), false);

  // Visibility restore triggers one explicit refresh without re-arming interval while idle.
  await activeController.handleVisibilityChange();
  assert.equal(fetchIndex, 4);
  assert.equal(armedCount, 1);
  assert.equal(activeController.isPolling(), false);
  activeController.stop();
});

test("renders Simplified Chinese external sidecar, extension tools, and deferred tool badges when present", () => {
  const snapshot = parseDurableApiSnapshot({
    ok: true,
    sessionId: "sess-caps",
    backend: "pi-durable-worker",
    worker: {
      enabled: true,
      backend: "pi-durable-worker",
      running: true,
      healthy: true,
      external: true,
      pid: 3141,
      uptimeSeconds: 120,
      storage: "sqlite-wal",
      transport: "tcp-http",
      activeRuns: 1,
      resumedCount: 0,
      fallbackActive: false,
      capabilities: {
        contextFilesCount: 2,
        skillCount: 5,
        mcpServersCount: 1,
        mcpToolCount: 4,
        extensionCount: 2,
        extensionToolCount: 3,
        deferredToolCount: 12,
        toolSearchEnabled: true,
      },
    },
    taskGraph: {
      totalTasks: 1,
      activeTasks: 1,
      sessionTasks: [
        {
          id: 21,
          kind: "root-turn",
          sessionId: "sess-caps",
          conversationId: 2,
          status: "running",
          abortRequested: false,
        },
      ],
    },
    session: null,
  });

  const model = deriveDurableBannerModel(snapshot, "sess-caps");
  assert.ok(model);
  assert.equal(model.external, true);
  assert.equal(model.extensionToolCount, 3);
  assert.equal(model.deferredToolCount, 12);
  assert.equal(model.toolSearchEnabled, true);

  const html = renderBanner({ model });
  assert.match(html, /独立侧车/);
  assert.match(html, /扩展 3 工具/);
  assert.match(html, /按需延迟 12/);

  // Without toolSearchEnabled, deferred badge is omitted.
  const noSearchHtml = renderBanner({
    model: { ...model, toolSearchEnabled: false },
  });
  assert.match(noSearchHtml, /独立侧车/);
  assert.match(noSearchHtml, /扩展 3 工具/);
  assert.doesNotMatch(noSearchHtml, /按需延迟/);
});

test("suppresses standard interrupted/circuit_open runs and isolates local journal-rpc from global sidecar badges", async () => {
  const stdInterrupted = parseDurableApiSnapshot({
    ok: true,
    sessionId: "sess-std-int",
    backend: "pi-durable-worker",
    worker: {
      enabled: true,
      backend: "pi-durable-worker",
      running: true,
      healthy: true,
      external: true,
      pid: 99,
      uptimeSeconds: 100,
      storage: "sqlite-wal",
      transport: "tcp-http",
      activeRuns: 0,
      resumedCount: 0,
      fallbackActive: false,
      capabilities: {
        contextFilesCount: 1,
        skillCount: 1,
        mcpServersCount: 1,
        mcpToolCount: 1,
        extensionCount: 1,
        extensionToolCount: 7,
        deferredToolCount: 229,
        toolSearchEnabled: true,
      },
    },
    taskGraph: { totalTasks: 0, activeTasks: 0, sessionTasks: [] },
    conversationState: { exists: false, conversationId: null, active: false, latestEntryId: 0 },
    session: {
      sessionId: "sess-std-int",
      activeRun: null,
      interrupted: {
        runId: "run-std-1",
        sessionId: "sess-std-int",
        mode: "standard",
        status: "active",
        action: "manual_review",
        canAutoContinue: false,
        canManualResume: true,
        nextRestartChainCount: 1,
        remainingAutoContinues: 2,
        hasSideEffectTools: false,
        reason: "检测到中断的标准任务",
        updatedAt: 1000,
      },
      recentContinuationCount: 0,
      maxRestartChain: 3,
      windowMs: 300000,
      circuitOpen: false,
    },
  });
  assert.equal(deriveDurableBannerModel(stdInterrupted, "sess-std-int"), null);
  assert.equal(renderBanner({ model: deriveDurableBannerModel(stdInterrupted, "sess-std-int") }), "");

  const stdCircuit = parseDurableApiSnapshot({
    ok: true,
    sessionId: "sess-std-circuit",
    backend: "journal-rpc",
    session: {
      sessionId: "sess-std-circuit",
      activeRun: null,
      interrupted: null,
      latestRun: {
        runId: "run-std-c",
        sessionId: "sess-std-circuit",
        turnId: null,
        mode: "standard",
        status: "circuit_open",
        startedAt: 1000,
        updatedAt: 2000,
        restartChainCount: 3,
      },
      recentContinuationCount: 3,
      maxRestartChain: 3,
      windowMs: 300000,
      circuitOpen: true,
    },
  });
  assert.equal(deriveDurableBannerModel(stdCircuit, "sess-std-circuit"), null);

  // Explicit durable run running on local journal-rpc while global external sidecar exists:
  // must keep backend="journal-rpc" and omit false Sidecar/extension/deferred badges.
  const localDurableWithGlobalSidecar = parseDurableApiSnapshot({
    ...stdInterrupted,
    sessionId: "sess-dur-local",
    session: {
      ...stdInterrupted.session,
      sessionId: "sess-dur-local",
      interrupted: {
        ...stdInterrupted.session.interrupted,
        runId: "run-dur-local",
        sessionId: "sess-dur-local",
        mode: "durable",
        status: "interrupted",
        promptSummary: "修复订单门户回归",
      },
    },
  });
  const localModel = deriveDurableBannerModel(localDurableWithGlobalSidecar, "sess-dur-local");
  assert.ok(localModel);
  assert.equal(localModel.backend, "journal-rpc");
  assert.equal(localModel.external, undefined);
  assert.equal(localModel.extensionToolCount, undefined);
  const localHtml = renderBanner({ model: localModel });
  assert.match(localHtml, /日志恢复轨道/);
  assert.doesNotMatch(localHtml, /独立工作进程|独立侧车|扩展 7 工具|按需延迟 229/);

  const appShellSource = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
  assert.match(appShellSource, /setDurableRefreshKey/);
  assert.match(appShellSource, /onActionComplete=/);
});
