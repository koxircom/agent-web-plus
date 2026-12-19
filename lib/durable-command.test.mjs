import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_DURABLE_MAX_RESTARTS,
  DEFAULT_DURABLE_WINDOW_MS,
  DURABLE_COMMAND_NAME,
  createJournalCommandAdapter,
  executeDurableSlashCommand,
  executeDurableSlashCommandWithSidecar,
  formatDurableStatusText,
  isDurableCommandText,
  parseDurableCommand,
  resolveDurableExecutionOptions,
} from "./durable-command.ts";
import { createDurableRunJournal } from "./durable-run-journal.ts";

function makeJournalPath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-durable-cmd-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "state", "durable-run-journal.json");
}

test("isDurableCommandText matches only exact /durable command tokens", () => {
  assert.equal(DURABLE_COMMAND_NAME, "durable");
  assert.equal(isDurableCommandText("/durable"), true);
  assert.equal(isDurableCommandText("  /durable status"), true);
  assert.equal(isDurableCommandText("/durable\n执行回归测试"), true);
  assert.equal(isDurableCommandText("/durable2 test"), false);
  assert.equal(isDurableCommandText("/durables"), false);
  assert.equal(isDurableCommandText("durable status"), false);
});

test("parseDurableCommand defaults to pi-durable-worker and honors journal-rpc fallback flags", () => {
  assert.equal(parseDurableCommand("普通对话消息", {}), null);

  // Default in v1.8.0 prefers pi-durable-worker + sqlite-node.
  const runCmd = parseDurableCommand("/durable 迁移数据库并跑完全部单测", {});
  assert.equal(runCmd?.kind, "run");
  assert.equal(runCmd.task, "迁移数据库并跑完全部单测");
  assert.equal(runCmd.options.mode, "durable");
  assert.equal(runCmd.options.checkpoint.enabled, true);
  assert.equal(runCmd.options.journalEnabled, true);
  assert.equal(runCmd.options.autoResume.enabled, true);
  assert.equal(runCmd.options.autoResume.maxRestartsInWindow, DEFAULT_DURABLE_MAX_RESTARTS);
  assert.equal(runCmd.options.autoResume.windowMs, DEFAULT_DURABLE_WINDOW_MS);
  assert.equal(runCmd.options.autoResume.forbidUnsafeToolReplay, true);
  assert.equal(runCmd.options.worker.backend, "pi-durable-worker");
  assert.equal(runCmd.options.worker.storage, "sqlite-node");

  // Explicit CLI fallback flag --backend=journal-rpc.
  const fallbackFlag = parseDurableCommand(
    "/durable --backend=journal-rpc --no-checkpoint --max-restarts=2 长时间构建",
    {},
  );
  assert.equal(fallbackFlag?.kind, "run");
  assert.equal(fallbackFlag.task, "长时间构建");
  assert.equal(fallbackFlag.options.checkpoint.enabled, false);
  assert.equal(fallbackFlag.options.autoResume.maxRestartsInWindow, 2);
  assert.equal(fallbackFlag.options.worker.backend, "journal-rpc");
  assert.equal(fallbackFlag.options.worker.storage, "json-journal");

  // Escaped `--` lets a task start with reserved words like `status`.
  const escaped = parseDurableCommand("/durable -- status 页面重构", {});
  assert.equal(escaped?.kind, "run");
  assert.equal(escaped.task, "status 页面重构");

  assert.deepEqual(parseDurableCommand("/durable status"), {
    kind: "status",
    raw: "/durable status",
    verbose: false,
  });
  assert.deepEqual(parseDurableCommand("/durable status --verbose"), {
    kind: "status",
    raw: "/durable status --verbose",
    verbose: true,
  });

  assert.deepEqual(parseDurableCommand("/durable resume"), {
    kind: "resume",
    raw: "/durable resume",
  });
  assert.deepEqual(parseDurableCommand("/durable resume 先确认 git status"), {
    kind: "resume",
    raw: "/durable resume 先确认 git status",
    note: "先确认 git status",
  });

  assert.deepEqual(parseDurableCommand("/durable cancel"), {
    kind: "cancel",
    raw: "/durable cancel",
    dismiss: false,
  });
  assert.deepEqual(parseDurableCommand("/durable cancel --dismiss 不再需要"), {
    kind: "cancel",
    raw: "/durable cancel --dismiss 不再需要",
    dismiss: true,
    reason: "不再需要",
  });
  assert.deepEqual(parseDurableCommand("/durable dismiss 忽略旧任务"), {
    kind: "cancel",
    raw: "/durable dismiss 忽略旧任务",
    dismiss: true,
    reason: "忽略旧任务",
  });

  const helpBare = parseDurableCommand("/durable");
  assert.equal(helpBare?.kind, "help");
  assert.equal(helpBare.error, undefined);

  const badFlag = parseDurableCommand("/durable --backend=unknown-engine 测试");
  assert.equal(badFlag?.kind, "help");
  assert.match(badFlag.error ?? "", /不支持的 durable 后端/);
});

test("resolveDurableExecutionOptions supports default pi-durable-worker and PI_WEB_DURABLE_BACKEND=journal-rpc", () => {
  const defaultOpts = resolveDurableExecutionOptions({ requestId: "req-default" }, {});
  assert.equal(defaultOpts.worker.backend, "pi-durable-worker");
  assert.equal(defaultOpts.worker.storage, "sqlite-node");
  assert.equal(defaultOpts.worker.requestId, "req-default");
  assert.equal(defaultOpts.autoResume.forbidUnsafeToolReplay, true);

  const fallbackOpts = resolveDurableExecutionOptions(
    { requestId: "req-fallback" },
    { PI_WEB_DURABLE_BACKEND: "journal-rpc" },
  );
  assert.equal(fallbackOpts.worker.backend, "journal-rpc");
  assert.equal(fallbackOpts.worker.storage, "json-journal");

  const explicitEndpointOpts = resolveDurableExecutionOptions(
    { requestId: "req-123" },
    {
      PI_WEB_DURABLE_BACKEND: "pi-durable-worker",
      PI_WEB_DURABLE_WORKER_ENDPOINT: "unix:///var/run/awp-durable.sock",
    },
  );
  assert.equal(explicitEndpointOpts.worker.backend, "pi-durable-worker");
  assert.equal(explicitEndpointOpts.worker.storage, "sqlite-node");
  assert.equal(explicitEndpointOpts.worker.workerEndpoint, "unix:///var/run/awp-durable.sock");
});

test("executeDurableSlashCommand integrates end-to-end with DurableRunJournal", (t) => {
  const journalFile = makeJournalPath(t);
  let now = Date.parse("2026-11-29T09:00:00.000Z");

  // Process 1 starts a durable task and crashes while bash is running.
  const p1 = createDurableRunJournal({ journalFile, instanceId: "p1", nowFn: () => now });
  const adapter1 = createJournalCommandAdapter(p1);

  assert.deepEqual(executeDurableSlashCommand("sess-1", "你好", adapter1), { handled: false });

  const startRes = executeDurableSlashCommand("sess-1", "/durable 执行全量巡检", adapter1, {
    requestId: "req-start-1",
    env: {},
  });
  assert.equal(startRes.handled, true);
  assert.equal(startRes.action, "start_durable_run");
  assert.equal(startRes.promptMessage, "执行全量巡检");
  assert.equal(startRes.options.worker.backend, "pi-durable-worker");
  assert.equal(startRes.options.worker.requestId, "req-start-1");
  assert.equal(startRes.options.checkpoint.enabled, true);

  p1.beginRun({
    runId: "run-durable-1",
    sessionId: "sess-1",
    mode: "durable",
    promptSummary: startRes.task,
  });
  p1.recordToolStart("sess-1", { toolCallId: "call-1", toolName: "bash", summary: "npm test" });

  // Process 2 restarts and inspects `/durable status`, then `/durable resume`.
  now += 20_000;
  const p2 = createDurableRunJournal({ journalFile, instanceId: "p2", nowFn: () => now });
  const adapter2 = createJournalCommandAdapter(p2);

  const statusRes = executeDurableSlashCommand("sess-1", "/durable status --verbose", adapter2);
  assert.equal(statusRes.handled, true);
  assert.equal(statusRes.action, "respond");
  assert.equal(statusRes.subcommand, "status");
  assert.equal(statusRes.ok, true);
  assert.match(statusRes.text, /run-durable-1/);
  assert.match(statusRes.text, /bash/);

  const resumeRes = executeDurableSlashCommand("sess-1", "/durable resume 核对日志后继续", adapter2);
  assert.equal(resumeRes.handled, true);
  assert.equal(resumeRes.action, "dispatch_resume");
  assert.equal(resumeRes.continuationId, "continue:run-durable-1:1");
  assert.match(resumeRes.continuePrompt, /DO NOT BLINDLY RE-EXECUTE/);
  assert.match(resumeRes.continuePrompt, /核对日志后继续/);

  // A second crash can be cancelled via `/durable cancel`.
  p2.beginRun({ runId: "run-durable-2", sessionId: "sess-1", mode: "durable" });
  now += 15_000;
  const p3 = createDurableRunJournal({ journalFile, instanceId: "p3", nowFn: () => now });
  const adapter3 = createJournalCommandAdapter(p3);

  const cancelRes = executeDurableSlashCommand("sess-1", "/durable cancel 不再续跑", adapter3);
  assert.equal(cancelRes.handled, true);
  assert.equal(cancelRes.action, "respond");
  assert.equal(cancelRes.subcommand, "cancel");
  assert.equal(cancelRes.ok, true);
  assert.match(cancelRes.text, /已取消持久化任务 run-durable-2/);

  const afterCancel = executeDurableSlashCommand("sess-1", "/durable resume", adapter3);
  assert.equal(afterCancel.handled, true);
  assert.equal(afterCancel.action, "respond");
  assert.equal(afterCancel.ok, false);
});

test("executeDurableSlashCommandWithSidecar routes /durable to Sidecar, reports combined status, and falls back gracefully", async (t) => {
  const journalFile = makeJournalPath(t);
  let now = Date.parse("2026-11-29T10:00:00.000Z");

  const p1 = createDurableRunJournal({ journalFile, instanceId: "p1", nowFn: () => now });
  p1.beginRun({ runId: "run-j-1", sessionId: "sess-sc", mode: "durable", promptSummary: "历史中断任务" });
  now += 10_000;
  const p2 = createDurableRunJournal({ journalFile, instanceId: "p2", nowFn: () => now });
  const adapter = createJournalCommandAdapter(p2);

  const submittedPayloads = [];
  let abortCalled = false;

  const healthySidecar = {
    async getStatus() {
      return {
        enabled: true,
        backend: "pi-durable-worker",
        running: true,
        healthy: true,
        pid: 43210,
        uptimeSeconds: 120,
        storage: "sqlite-wal",
        transport: "unix-socket",
        activeRuns: 1,
        resumedCount: 2,
        fallbackActive: false,
      };
    },
    async getTaskGraph(sessionId) {
      return {
        ok: true,
        scheduling: "running",
        resumedCount: 2,
        activeRuns: 1,
        tasks: [
          {
            id: 77,
            kind: "pi.generation",
            conversationId: 3,
            sessionId: sessionId ?? "sess-sc",
            abortRequested: false,
            status: "running",
            phase: "generate",
          },
        ],
        submissions: [],
        recentSubmissions: [],
      };
    },
    async submit(input) {
      submittedPayloads.push(input);
      return {
        ok: true,
        fallback: false,
        backend: "pi-durable-worker",
        deduplicated: false,
        requestId: input.requestId ?? "req-gen-1",
        sessionId: input.sessionId,
        conversationId: 3,
        submissionId: 19,
        taskId: 77,
        status: "placed",
        baselineEntryId: 12,
        worker: await this.getStatus(),
      };
    },
    async abort() {
      abortCalled = true;
      return { ok: true, aborted: true, workerRunning: true };
    },
    async resume() {
      return { ok: true, scheduling: "running", activeRuns: 1, resumedCount: 2 };
    },
  };

  // `/durable status` combines Sidecar liveness, SQLite task graph, and Journal interrupted record.
  const statusRes = await executeDurableSlashCommandWithSidecar(
    "sess-sc",
    "/durable status --verbose",
    adapter,
    healthySidecar,
  );
  assert.equal(statusRes.handled, true);
  assert.equal(statusRes.action, "respond");
  assert.match(statusRes.text, /PID=43210/);
  assert.match(statusRes.text, /sqlite-wal/);
  assert.match(statusRes.text, /重启恢复=2/);
  assert.match(statusRes.text, /task#77/);
  assert.match(statusRes.text, /run-j-1/);

  // `/durable <task>` routes to Sidecar by default and forwards model/thinking/instructions/seedEntries.
  const runRes = await executeDurableSlashCommandWithSidecar(
    "sess-sc",
    "/durable 执行完整构建与回归",
    adapter,
    healthySidecar,
    {
      requestId: "req-sc-1",
      env: {},
      cwd: "/tmp/proj",
      model: { provider: "deepseek", modelId: "deepseek-flash" },
      thinkingLevel: "medium",
      instructions: "Use strict verification",
      seedEntries: [{ entryId: "e-1", role: "user", message: { role: "user", content: "hi", timestamp: 1 } }],
      seedWatermarkId: "e-1",
    },
  );
  assert.equal(runRes.handled, true);
  assert.equal(runRes.action, "start_durable_run");
  assert.equal(runRes.effectiveBackend, "pi-durable-worker");
  assert.equal(runRes.fallbackUsed, false);
  assert.equal(runRes.sidecarSubmission?.submissionId, 19);
  assert.equal(runRes.sidecarSubmission?.baselineEntryId, 12);
  assert.equal(submittedPayloads.length, 1);
  assert.equal(submittedPayloads[0].requestId, "req-sc-1");
  assert.equal(submittedPayloads[0].instructions, "Use strict verification");
  assert.equal(submittedPayloads[0].seedWatermarkId, "e-1");
  assert.equal(submittedPayloads[0].seedEntries?.length, 1);

  // `/durable cancel` aborts Sidecar + cancels Journal record.
  const cancelRes = await executeDurableSlashCommandWithSidecar(
    "sess-sc",
    "/durable cancel",
    adapter,
    healthySidecar,
  );
  assert.equal(cancelRes.handled, true);
  assert.equal(cancelRes.action, "respond");
  assert.equal(cancelRes.ok, true);
  assert.equal(abortCalled, true);
  assert.equal(cancelRes.workerAborted, true);

  // When Sidecar fails, `/durable <task>` falls back cleanly to journal-rpc without throwing.
  const failingSidecar = {
    ...healthySidecar,
    async submit() {
      return {
        ok: false,
        fallback: true,
        backend: "journal-rpc",
        deliveryState: "not_sent",
        fallbackAllowed: true,
        reason: "Sidecar 启动超时",
        worker: {
          enabled: true,
          backend: "pi-durable-worker",
          running: false,
          healthy: false,
          pid: null,
          uptimeSeconds: null,
          storage: "json-journal",
          transport: "none",
          activeRuns: 0,
          resumedCount: 0,
          fallbackActive: true,
          reason: "Sidecar 启动超时",
        },
      };
    },
  };

  const fallbackRes = await executeDurableSlashCommandWithSidecar(
    "sess-sc",
    "/durable 降级安全验证",
    adapter,
    failingSidecar,
    { env: {} },
  );
  assert.equal(fallbackRes.handled, true);
  assert.equal(fallbackRes.action, "start_durable_run");
  assert.equal(fallbackRes.effectiveBackend, "journal-rpc");
  assert.equal(fallbackRes.fallbackUsed, true);
  assert.match(fallbackRes.notice, /自动回退至 journal-rpc/);

  // Explicit formatDurableStatusText works cleanly when Sidecar is disabled.
  const disabledText = formatDurableStatusText(p2.inspectSession("sess-sc"), false, {
    worker: {
      enabled: false,
      backend: "journal-rpc",
      running: false,
      healthy: false,
      pid: null,
      uptimeSeconds: null,
      storage: "json-journal",
      transport: "none",
      activeRuns: 0,
      resumedCount: 0,
      fallbackActive: false,
    },
  });
  assert.match(disabledText, /journal-rpc/);
});

test("parseDurableCommand and executeDurableSlashCommandWithSidecar support capability status summary and /durable reload", async (t) => {
  assert.deepEqual(parseDurableCommand("/durable reload"), {
    kind: "reload",
    raw: "/durable reload",
  });

  const journal = createDurableRunJournal({ filePath: makeJournalPath(t) });
  const adapter = createJournalCommandAdapter(journal);

  let reloadCalled = 0;
  const mockSidecar = {
    async getStatus() {
      return {
        enabled: true,
        backend: "pi-durable-worker",
        running: true,
        healthy: true,
        pid: 4321,
        uptimeSeconds: 12,
        storage: "sqlite-wal",
        transport: "unix-socket",
        activeRuns: 0,
        resumedCount: 0,
        fallbackActive: false,
        capabilities: {
          contextFilesCount: 2,
          skillCount: 3,
          mcpServersCount: 1,
          mcpToolCount: 5,
        },
      };
    },
    async getTaskGraph() {
      return { ok: true, scheduling: "running", resumedCount: 0, activeRuns: 0, tasks: [], submissions: [], recentSubmissions: [] };
    },
    async getCapabilities() {
      return {
        ok: true,
        contextFiles: [
          { name: "AGENTS.md", scope: "agent", bytes: 100, truncated: false },
          { name: "APPEND_SYSTEM.md", scope: "append_system", bytes: 50, truncated: false },
        ],
        skills: [
          { name: "s1", description: "d1" },
          { name: "s2", description: "d2" },
          { name: "s3", description: "d3" },
        ],
        mcp: {
          disabled: false,
          serverCount: 1,
          toolCount: 5,
          servers: [{ name: "n8n", type: "http", enabled: true, status: "connected", toolCount: 5 }],
        },
        capabilities: {
          contextFilesCount: 2,
          skillCount: 3,
          mcpServersCount: 1,
          mcpToolCount: 5,
        },
      };
    },
    async reloadCapabilities() {
      reloadCalled += 1;
      return {
        ok: true,
        reloaded: true,
        capabilities: {
          contextFilesCount: 2,
          skillCount: 3,
          mcpServersCount: 1,
          mcpToolCount: 6,
        },
      };
    },
    async submit() {
      throw new Error("unused");
    },
    async abort() {
      return { ok: true, aborted: false, workerRunning: true };
    },
    async resume() {
      return { ok: true };
    },
  };

  const statusRes = await executeDurableSlashCommandWithSidecar(
    "sess-cap",
    "/durable status --verbose",
    adapter,
    mockSidecar,
    { verbose: true, env: {} },
  );
  assert.equal(statusRes.handled, true);
  assert.equal(statusRes.action, "respond");
  assert.match(statusRes.text, /能力对齐：规则文档 2 份 · 技能 3 个 · MCP 工具 5 个/);
  assert.match(statusRes.text, /AGENTS.md/);

  const reloadRes = await executeDurableSlashCommandWithSidecar(
    "sess-cap",
    "/durable reload",
    adapter,
    mockSidecar,
    { env: {} },
  );
  assert.equal(reloadCalled, 1);
  assert.equal(reloadRes.handled, true);
  assert.equal(reloadRes.action, "respond");
  assert.equal(reloadRes.subcommand, "reload");
  assert.equal(reloadRes.ok, true);
  assert.match(reloadRes.text, /能力对齐：规则文档 2 份 · 技能 3 个 · MCP 工具 6 个/);
});


test("formatDurableStatusText includes external mode, extension tools, deferred MCP count, and tool_search flag", async (t) => {
  const journal = createDurableRunJournal({ filePath: makeJournalPath(t) });
  const adapter = createJournalCommandAdapter(journal);
  const mockSidecar = {
    isEnabled() { return true; },
    getStatus() {
      return {
        enabled: true,
        backend: "pi-durable-worker",
        running: true,
        healthy: true,
        external: true,
        pid: 1,
        uptimeSeconds: 42,
        storage: "sqlite-wal",
        transport: "unix-socket",
        activeRuns: 1,
        resumedCount: 0,
        fallbackActive: false,
      };
    },
    async ensureRunning() { return this.getStatus(); },
    async getTaskGraph() {
      return { ok: true, scheduling: "running", resumedCount: 0, activeRuns: 1, tasks: [], submissions: [], recentSubmissions: [] };
    },
    async getCapabilities() {
      return {
        ok: true,
        contextFiles: [{ name: "AGENTS.md", scope: "agent", bytes: 100, truncated: false }],
        skills: [{ name: "my-skill", description: "Skill" }],
        mcp: {
          disabled: false,
          serverCount: 1,
          connectedServerCount: 1,
          toolCount: 20,
          deferredToolCount: 20,
          servers: [{ name: "rea", type: "http", enabled: true, status: "connected", toolCount: 20, deferredToolCount: 20 }],
        },
        extensions: {
          disabled: false,
          extensionCount: 1,
          toolCount: 3,
          deferredToolCount: 0,
          extensions: [{ name: "pc-bridge.ts", status: "loaded", toolCount: 3 }],
        },
        capabilities: {
          contextFilesCount: 1,
          skillCount: 1,
          mcpServersCount: 1,
          mcpToolCount: 20,
          extensionCount: 1,
          extensionToolCount: 3,
          deferredToolCount: 20,
          toolSearchEnabled: true,
        },
      };
    },
    async reloadCapabilities() {
      return { ok: true };
    },
    async submit() { throw new Error("unused"); },
    async abort() { return { ok: true, aborted: false, workerRunning: true }; },
    async resume() { return { ok: true }; },
  };

  const res = await executeDurableSlashCommandWithSidecar(
    "sess-ext",
    "/durable status --verbose",
    adapter,
    mockSidecar,
    { verbose: true, env: {} },
  );
  assert.equal(res.handled, true);
  assert.ok(res.text.includes("独立侧车容器 (External)"));
  assert.ok(res.text.includes("扩展 1 个 (3 工具)"));
  assert.ok(res.text.includes("按需延迟 20 个 (tool_search 已启用)"));
  assert.ok(res.text.includes("桥接扩展：pc-bridge.ts(loaded, 3工具)"));
  assert.ok(res.text.includes("MCP 服务：rea(connected, 20工具, 延迟20)"));
});


test("[synthetic] enrichDurableDispatchWithSidecar reconciles unknown delivery, blocks fallback on pending_confirmation/rejected, and reuses requestId across restarts", async (t) => {
  const journalFile = makeJournalPath(t);
  const j1 = createDurableRunJournal({ journalFile, instanceId: "web-1" });
  const adapter1 = createJournalCommandAdapter(j1);

  // 1. Unknown submit -> 1st status check misses, 2nd status check hits -> promotes to accepted without fallback
  let statusChecks = 0;
  let submitCalls = 0;
  const reconcileSidecar = {
    async getStatus() {
      return { enabled: true, backend: "pi-durable-worker", running: true, healthy: true, pid: 100, uptimeSeconds: 1, storage: "sqlite-wal", transport: "loopback-http", activeRuns: 0, resumedCount: 0, fallbackActive: false };
    },
    async getTaskGraph() {
      return { ok: true, scheduling: "running", resumedCount: 0, activeRuns: 0, tasks: [], submissions: [], recentSubmissions: [] };
    },
    async submit(input) {
      submitCalls += 1;
      return {
        ok: false,
        fallback: false,
        backend: "pi-durable-worker",
        deliveryState: "unknown",
        fallbackAllowed: false,
        requestId: input.requestId,
        reason: "socket hang up",
        worker: await this.getStatus(),
      };
    },
    async getSubmissionStatus(requestId, sessionId) {
      statusChecks += 1;
      if (statusChecks === 1) {
        return { ok: true, found: false, requestId, sessionId: sessionId ?? null, conversationId: null, submissionId: null, taskId: null, status: null, active: false, latestEntryId: 0, settled: false };
      }
      return { ok: true, found: true, requestId, sessionId: sessionId ?? null, conversationId: 5, submissionId: 88, taskId: null, status: "placed", active: true, latestEntryId: 1, settled: false };
    },
    async abort() { return { ok: true, aborted: false, workerRunning: true }; },
    async resume() { return { ok: true }; },
  };

  const reconciledRes = await executeDurableSlashCommandWithSidecar(
    "sess-reconcile",
    "/durable 幂等对账任务",
    adapter1,
    reconcileSidecar,
    { requestId: "req-reconcile-1", reconcileDelayMs: 10, env: {} },
  );
  assert.equal(reconciledRes.handled, true);
  assert.equal(reconciledRes.action, "start_durable_run");
  assert.equal(reconciledRes.effectiveBackend, "pi-durable-worker");
  assert.equal(reconciledRes.fallbackUsed, false);
  assert.equal(reconciledRes.sidecarSubmission?.submissionId, 88);
  assert.equal(submitCalls, 1);
  assert.equal(statusChecks, 2);

  // 2. Unknown submit + still missing after reconciliation -> pending_confirmation (never falls back!)
  const sentRequestIds = [];
  const neverFoundSidecar = {
    ...reconcileSidecar,
    async submit(input) {
      sentRequestIds.push(input.requestId);
      return {
        ok: false,
        fallback: false,
        backend: "pi-durable-worker",
        deliveryState: "unknown",
        fallbackAllowed: false,
        requestId: input.requestId,
        reason: "request timed out",
        worker: await this.getStatus(),
      };
    },
    async getSubmissionStatus(requestId, sessionId) {
      return { ok: true, found: false, requestId, sessionId: sessionId ?? null, conversationId: null, submissionId: null, taskId: null, status: null, active: false, latestEntryId: 0, settled: false };
    },
  };

  const pendingRes = await executeDurableSlashCommandWithSidecar(
    "sess-pending",
    "/durable 防止重复执行",
    adapter1,
    neverFoundSidecar,
    { requestId: "req-sticky-1", reconcileDelayMs: 10, env: {} },
  );
  assert.equal(pendingRes.handled, true);
  assert.equal(pendingRes.action, "pending_confirmation");
  assert.equal(pendingRes.effectiveBackend, "pi-durable-worker");
  assert.equal(pendingRes.fallbackUsed, false);
  assert.equal(pendingRes.deliveryState, "unknown");
  assert.equal(pendingRes.notice, "正在确认任务状态（请求 req-sticky-1），已暂停本地回退以防止重复执行");

  // Rebuild Journal (simulating Web restart) and retry with a brand new requestId -> MUST reuse req-sticky-1
  const j2 = createDurableRunJournal({ journalFile, instanceId: "web-2" });
  const adapter2 = createJournalCommandAdapter(j2);
  const retryRes = await executeDurableSlashCommandWithSidecar(
    "sess-pending",
    "/durable 防止重复执行",
    adapter2,
    neverFoundSidecar,
    { requestId: "req-new-ignored-999", reconcileDelayMs: 10, env: {} },
  );
  assert.equal(retryRes.action, "pending_confirmation");
  assert.equal(retryRes.requestId, "req-sticky-1");
  assert.deepEqual(sentRequestIds, ["req-sticky-1", "req-sticky-1"]);

  // 3. HTTP 4xx rejected -> action: "respond", ok: false, fallbackUsed: false (NO fallback)
  const rejectedSidecar = {
    ...reconcileSidecar,
    async submit(input) {
      return {
        ok: false,
        fallback: false,
        backend: "pi-durable-worker",
        deliveryState: "rejected",
        fallbackAllowed: false,
        statusCode: 409,
        requestId: input.requestId,
        reason: "Conversation is busy",
        worker: await this.getStatus(),
      };
    },
  };
  const rejectedRes = await executeDurableSlashCommandWithSidecar(
    "sess-rej",
    "/durable 冲突拒绝测试",
    adapter2,
    rejectedSidecar,
    { requestId: "req-rej-1", env: {} },
  );
  assert.equal(rejectedRes.action, "respond");
  assert.equal(rejectedRes.ok, false);
  assert.equal(rejectedRes.fallbackUsed, false);
  assert.equal(rejectedRes.deliveryState, "rejected");
});
