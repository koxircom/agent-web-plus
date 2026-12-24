import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const state = await jiti.import("./swarm-panel-state.ts");
const { SWARM_MESSAGES, createSwarmTranslator, resolveSwarmLocale } = await jiti.import("./swarm-messages.ts");

const tZh = createSwarmTranslator("zh-CN");
const tEn = createSwarmTranslator("en");

test("trilingual swarm messages maintain full key parity and clean Simplified Chinese copy", () => {
  const zhKeys = Object.keys(SWARM_MESSAGES["zh-CN"]).sort();
  const twKeys = Object.keys(SWARM_MESSAGES["zh-TW"]).sort();
  const enKeys = Object.keys(SWARM_MESSAGES.en).sort();

  assert.deepEqual(twKeys, zhKeys, "zh-TW must match zh-CN keys");
  assert.deepEqual(enKeys, zhKeys, "en must match zh-CN keys");

  for (const locale of ["zh-CN", "zh-TW", "en"]) {
    for (const key of zhKeys) {
      const value = SWARM_MESSAGES[locale][key];
      assert.equal(typeof value, "string", `${locale}:${key} must be string`);
      assert.ok(value.trim().length > 0, `${locale}:${key} must not be empty`);
    }
  }

  // Verify mandatory Simplified Chinese status, gate, and action labels
  assert.equal(tZh("swarm.status.waiting"), "等待中");
  assert.equal(tZh("swarm.status.working"), "运行中");
  assert.equal(tZh("swarm.status.done"), "已完成");
  assert.equal(tZh("swarm.status.blocked"), "已阻断");
  assert.equal(tZh("swarm.status.failed"), "失败");
  assert.equal(tZh("swarm.status.aborted"), "已中止");
  assert.equal(tZh("swarm.status.skipped"), "已跳过");
  assert.equal(tZh("swarm.gate.passed"), "门禁通过");
  assert.equal(tZh("swarm.gate.repairing"), "自动修复中");
  assert.equal(tZh("swarm.gate.failed"), "门禁失败");
  assert.equal(tZh("swarm.newSwarm"), "新建协作");
  assert.equal(tZh("swarm.fleet.steer"), "中途纠偏");
  assert.equal(tZh("swarm.stopSwarm"), "停止协作");
  assert.equal(tZh("swarm.diff.viewDiff"), "查看变更");
  assert.equal(tZh("swarm.diff.mergeButton"), "快照并合并");
  assert.equal(tZh("swarm.diff.cleanupButton"), "清理工作区");
  assert.equal(tZh("swarm.boardStatus.partial"), "部分完成");

  assert.equal(resolveSwarmLocale("zh-CN"), "zh-CN");
  assert.equal(resolveSwarmLocale("zh"), "zh-CN");
  assert.equal(resolveSwarmLocale("zh-TW"), "zh-TW");
  assert.equal(resolveSwarmLocale("zh-HK"), "zh-TW");
  assert.equal(resolveSwarmLocale("en-US"), "en");
  assert.equal(tEn("swarm.diff.mergeButton"), "Checkpoint & Merge");
});

test("normalizeSwarmBoard and normalizeSwarmListResponse align 100% with /api/swarm contract", () => {
  const board = state.normalizeSwarmBoard({
    swarm: {
      version: 1,
      id: "sw-101",
      title: "v1.8.0 并行交付",
      goal: "拆分前后端并行推进",
      parentSessionId: "sess-root",
      workspaceLabel: "agent-web-plus",
      isGitRepo: true,
      baseBranch: "release/v1.8.0",
      status: "running",
      maxConcurrency: 4,
      defaultIsolation: "worktree",
      lastSeq: 2,
      createdAt: "2026-11-29T06:00:00Z",
      updatedAt: "2026-11-29T06:02:00Z",
      workers: [
        {
          id: "w1",
          name: "backend",
          role: "后端接口",
          task: "实现 /api/swarm",
          status: "working",
          outcome: "pending",
          needs: [],
          onUpstreamFailure: "skip",
          isolation: "worktree",
          effectiveIsolation: "worktree",
          worktreeBranch: "swarm/sw-101/backend",
          gateCommand: "npm run typecheck",
          gateRepairs: 0,
        },
      ],
      messages: [
        { seq: 2, from: "backend", mentions: ["all"], text: "@all 接口草稿完成", kind: "update", createdAt: "2026-11-29T06:01:00Z" },
        { seq: 1, from: "coordinator", mentions: ["backend"], text: "@backend 请实现 /api/swarm", kind: "brief", createdAt: "2026-11-29T06:00:00Z" },
      ],
    },
    diffs: [
      {
        workerId: "w1",
        workerName: "backend",
        branch: "swarm/sw-101/backend",
        baseBranch: "release/v1.8.0",
        isolation: "worktree",
        hasChanges: true,
        filesChanged: 2,
        insertions: 120,
        deletions: 8,
        files: [
          { path: "lib/swarm-types.ts", status: "A", additions: 80, deletions: 0 },
          { path: "app/api/swarm/route.ts", status: "A", additions: 40, deletions: 8 },
        ],
        diffStatText: "2 files changed, 120 insertions(+), 8 deletions(-)",
        merged: false,
        cleanedUp: false,
        canMerge: true,
      },
    ],
  });

  assert.ok(board);
  assert.equal(board.id, "sw-101");
  assert.equal(board.maxConcurrency, 4);
  assert.equal(board.defaultIsolation, "worktree");
  assert.equal(board.baseBranch, "release/v1.8.0");
  assert.equal(board.workers.length, 1);
  assert.equal(board.workers[0].task, "实现 /api/swarm");
  assert.equal(board.workers[0].worktreeBranch, "swarm/sw-101/backend");
  assert.deepEqual(board.messages.map((m) => m.seq), [1, 2], "messages sorted ascending by seq");
  assert.deepEqual(board.messages[0].mentions, ["backend"]);
  assert.equal(board.diffSummaries.length, 1);
  assert.equal(board.diffSummaries[0].insertions, 120);
  assert.equal(board.diffSummaries[0].files[0].additions, 80);
  assert.equal(board.diffSummaries[0].canMerge, true);

  const list = state.normalizeSwarmListResponse({
    swarms: [
      {
        id: "older",
        title: "旧任务",
        goal: "旧目标",
        isGitRepo: true,
        status: "completed",
        maxConcurrency: 2,
        defaultIsolation: "worktree",
        workerCount: 2,
        activeWorkers: 0,
        completedWorkers: 2,
        failedWorkers: 0,
        messageCount: 4,
        lastSeq: 4,
        createdAt: "2026-11-29T04:00:00Z",
        updatedAt: "2026-11-29T05:00:00Z",
      },
      board,
    ],
    activeCount: 1,
  });
  assert.deepEqual(list.map((b) => b.id), ["sw-101", "older"], "list sorted newest updatedAt first");
  assert.equal(list[0].activeWorkers, 1);
  assert.equal(list[1].completedWorkers, 2);
});

test("sortSwarmWorkers orders active, attention-needed, ready-waiting, passed-done, skipped, aborted", () => {
  const workers = [
    state.normalizeSwarmWorker({ id: "w-aborted", name: "aborted-one", status: "aborted", outcome: "pending" }),
    state.normalizeSwarmWorker({ id: "w-done-ok", name: "done-ok", status: "done", outcome: "passed" }),
    state.normalizeSwarmWorker({ id: "w-wait-2", name: "wait-deep", status: "waiting", outcome: "pending", needs: ["active-one", "blocked-one"] }),
    state.normalizeSwarmWorker({ id: "w-wait-1", name: "wait-ready", status: "waiting", outcome: "pending", needs: ["done-ok"] }),
    state.normalizeSwarmWorker({ id: "w-done-fail", name: "gate-failed", status: "done", outcome: "failed" }),
    state.normalizeSwarmWorker({ id: "w-blocked", name: "blocked-one", status: "blocked", outcome: "blocked" }),
    state.normalizeSwarmWorker({ id: "w-working", name: "active-one", status: "working", outcome: "pending" }),
    state.normalizeSwarmWorker({ id: "w-skipped", name: "skipped-one", status: "skipped", outcome: "skipped" }),
  ];

  const sorted = state.sortSwarmWorkers(workers);
  assert.deepEqual(
    sorted.map((w) => w.name),
    [
      "active-one",
      "blocked-one",
      "gate-failed",
      "wait-ready",
      "wait-deep",
      "done-ok",
      "skipped-one",
      "aborted-one",
    ],
  );
});

test("mergeSwarmMessages deduplicates by seq and parses @mentions without matching emails", () => {
  const merged = state.mergeSwarmMessages(
    [
      { seq: 2, from: "ui", mentions: ["backend"], text: "old draft", createdAt: 2000, kind: "update" },
      { seq: 1, from: "coordinator", mentions: ["all"], text: "@all 开始", createdAt: 1000, kind: "brief" },
    ],
    [
      { seq: 2, from: "ui", mentions: ["backend"], text: "updated @backend 契约已对齐", createdAt: 2050, kind: "update" },
      { seq: 3, from: "verifier", mentions: [], text: "联系 dev@example.com，同时通知 @ui-worker 和 @all！", createdAt: 3000, kind: "gate" },
    ],
  );

  assert.deepEqual(merged.map((m) => m.seq), [1, 2, 3]);
  assert.equal(merged[1].text, "updated @backend 契约已对齐");

  const segs = state.parseMessageMentionSegments(
    "请 @ui-worker 查看（@all 同步），勿匹配 dev@example.com。",
    ["ui-worker", "backend"],
  );
  const mentions = segs.filter((s) => s.type === "mention");
  assert.deepEqual(
    mentions.map((m) => ({ target: m.target, isAll: m.isAll, isKnownWorker: m.isKnownWorker })),
    [
      { target: "ui-worker", isAll: false, isKnownWorker: true },
      { target: "all", isAll: true, isKnownWorker: true },
    ],
  );

  assert.equal(state.composeTargetedMessage("all", "开始验收"), "@all 开始验收");
  assert.equal(state.composeTargetedMessage("backend", "@backend 已收到"), "@backend 已收到");
});

test("applySwarmRealtimeEvent handles SwarmBoardEvent types including board_snapshot, worker_updated, message_posted, board_deleted", () => {
  const initial = state.normalizeSwarmBoard({
    id: "sw-rt",
    title: "实时同步测试",
    goal: "测试多路复用合入",
    status: "running",
    maxConcurrency: 2,
    defaultIsolation: "worktree",
    workers: [
      { id: "w1", name: "api", role: "接口", task: "写路由", status: "working", outcome: "pending", gateRepairs: 0 },
    ],
    messages: [{ seq: 1, from: "coordinator", text: "@api 开始", kind: "brief", createdAt: 1000 }],
    diffs: [
      { workerId: "w1", workerName: "api", branch: "swarm/sw-rt/api", hasChanges: true, filesChanged: 1, insertions: 10, deletions: 2, files: [], merged: false, cleanedUp: false, canMerge: true },
    ],
  });

  const afterMsg = state.applySwarmRealtimeEvent(initial, {
    type: "message_posted",
    swarmId: "sw-rt",
    seq: 2,
    timestamp: 2000,
    message: { seq: 2, from: "api", mentions: ["all"], text: "@all 编译中", kind: "update", createdAt: 2000 },
  });
  assert.equal(afterMsg.messages.length, 2);
  assert.equal(initial.messages.length, 1, "original board untouched");

  const afterGate = state.applySwarmRealtimeEvent(afterMsg, {
    type: "worker_updated",
    swarmId: "sw-rt",
    seq: 3,
    timestamp: 2500,
    worker: {
      id: "w1",
      name: "api",
      role: "接口",
      task: "写路由",
      status: "working",
      outcome: "pending",
      gateRepairs: 1,
      gateResult: { status: "repairing", passed: false, command: "npm run typecheck", exitCode: 1, attempt: 1, errorSummary: "typecheck 失败，正在自动修复", checkedAt: 2500 },
    },
  });
  assert.equal(state.deriveWorkerGateDisplayState(afterGate.workers[0]), "repairing");
  assert.equal(afterGate.workers[0].gateRepairs, 1);

  const afterSnapshot = state.applySwarmRealtimeEvent(afterGate, {
    type: "board_snapshot",
    swarmId: "sw-rt",
    seq: 4,
    timestamp: 3000,
    board: {
      id: "sw-rt",
      title: "实时同步测试",
      goal: "测试多路复用合入",
      status: "completed",
      workers: [{ id: "w1", name: "api", role: "接口", task: "写路由", status: "done", outcome: "passed", gateRepairs: 1, gateResult: { status: "passed", passed: true, command: "npm run typecheck", exitCode: 0, attempt: 2, checkedAt: 3000 } }],
      messages: [{ seq: 3, from: "api", mentions: ["all"], text: "@all 完成", kind: "done", createdAt: 3000 }],
    },
  });
  assert.equal(afterSnapshot.status, "completed");
  assert.deepEqual(afterSnapshot.messages.map((m) => m.seq), [1, 2, 3]);
  assert.equal(afterSnapshot.diffSummaries.length, 1, "preserves prior diff summaries when omitted");

  // Unrelated swarmId ignored
  const ignored = state.applySwarmRealtimeEvent(afterSnapshot, {
    type: "message_posted",
    swarmId: "other-swarm",
    message: { seq: 99, from: "x", text: "nope", kind: "system", createdAt: 9000 },
  });
  assert.equal(ignored.messages.length, 3);

  // board_deleted clears active board
  const deleted = state.applySwarmRealtimeEvent(afterSnapshot, {
    type: "board_deleted",
    swarmId: "sw-rt",
  });
  assert.equal(deleted, null);
});

test("validateCreateSwarmDraft builds POST /api/swarm payload and detects DAG cycles", () => {
  const base = state.createDefaultSwarmDraft(tZh);
  assert.equal(state.validateCreateSwarmDraft(base)?.code, "goal_required");

  const valid = { ...base, goal: "完成协作看板" };
  assert.equal(state.validateCreateSwarmDraft(valid), null);

  const dup = {
    ...valid,
    workers: [
      { ...valid.workers[0], name: "a" },
      { ...valid.workers[1], name: "a", needsText: "" },
    ],
  };
  assert.equal(state.validateCreateSwarmDraft(dup)?.code, "duplicate_name");

  const unknownNeed = {
    ...valid,
    workers: [{ ...valid.workers[0], name: "a", needsText: "missing-worker" }],
  };
  assert.equal(state.validateCreateSwarmDraft(unknownNeed)?.code, "unknown_need");

  const cycle = {
    ...valid,
    workers: [
      { ...valid.workers[0], name: "a", needsText: "b" },
      { ...valid.workers[1], name: "b", needsText: "a" },
    ],
  };
  assert.equal(state.validateCreateSwarmDraft(cycle)?.code, "cycle");

  const payload = state.buildCreateSwarmPayload(
    { ...valid, maxConcurrency: 99 },
    { sessionId: "sess-1", cwd: "/workspace/demo" },
  );
  assert.equal(payload.maxConcurrency, 6, "maxConcurrency clamped to 1..6");
  assert.equal(payload.parentSessionId, "sess-1");
  assert.equal(payload.autoStart, true);
  assert.equal(payload.workers[0].task, "完成协作看板");
  assert.deepEqual(payload.workers[1].needs, ["worker-1"]);
});

test("subscribeSwarmBoardChannel uses shared multiplex channel, resyncs on gap, and falls back to polling", async () => {
  let capturedChannel = "";
  let capturedSubscriber = null;
  let unsubscribed = false;

  const fakeMux = {
    subscribe(channel, subscriber) {
      capturedChannel = channel;
      capturedSubscriber = subscriber;
      return () => {
        unsubscribed = true;
      };
    },
  };

  let fetchCalls = 0;
  const fakeFetch = async (url) => {
    fetchCalls += 1;
    assert.equal(url, "/api/swarm/sw-mux");
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          swarm: {
            id: "sw-mux",
            title: "多路复用验证",
            goal: "测试降级与恢复",
            status: "running",
            workers: [],
            messages: [],
          },
          diffs: [],
        };
      },
    };
  };

  const events = [];
  const snapshots = [];
  const modes = [];

  const handle = state.subscribeSwarmBoardChannel({
    swarmId: "sw-mux",
    mux: fakeMux,
    fetchImpl: fakeFetch,
    pollIntervalMs: 5000,
    fallbackAfterErrors: 2,
    isVisible: () => true,
    onEvent: (data) => events.push(data),
    onSnapshot: (board) => snapshots.push(board),
    onTransportChange: (mode, indicator) => modes.push({ mode, indicator }),
  });

  assert.equal(capturedChannel, "swarm:sw-mux");
  assert.equal(handle.getTransportMode(), "multiplex");

  capturedSubscriber.onStatusChange?.("connected");
  capturedSubscriber.onEvent({ seq: 1, channel: "swarm:sw-mux", data: { type: "message_posted" }, timestamp: Date.now() });
  assert.equal(events.length, 1);

  capturedSubscriber.onGap?.({ channel: "swarm:sw-mux", afterSeq: 1, earliestSeq: 5, latestSeq: 6, reason: "evicted", timestamp: Date.now() });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(fetchCalls, 1);
  assert.equal(snapshots.length, 1);

  capturedSubscriber.onError?.({ message: "disconnect 1" });
  assert.equal(handle.getTransportMode(), "multiplex");
  capturedSubscriber.onError?.({ message: "disconnect 2" });
  assert.equal(handle.getTransportMode(), "polling");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(fetchCalls, 2);

  capturedSubscriber.onEvent({ seq: 7, channel: "swarm:sw-mux", data: { type: "board_updated" }, timestamp: Date.now() });
  assert.equal(handle.getTransportMode(), "multiplex");
  assert.equal(events.length, 2);

  handle.unsubscribe();
  assert.equal(unsubscribed, true);
  assert.equal(handle.getTransportMode(), "closed");
  assert.ok(modes.some((m) => m.indicator === "live"));
  assert.ok(modes.some((m) => m.indicator === "polling"));
});

test("swarm-panel-state never instantiates standalone EventSource connections", async () => {
  const src = await readFile(new URL("./swarm-panel-state.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /new\s+EventSource\b/, "must reuse ClientEventMux instead of creating standalone EventSource");
  assert.match(src, /getSharedClientEventMux/, "must bind to shared ClientEventMux");
});

test("subscribeSwarmBoardChannel marks offline only after multiplex fallback and polling both fail, and recovers on poll success", async () => {
  let subscriberRef = null;
  const fakeMux = {
    subscribe(_channel, subscriber) {
      subscriberRef = subscriber;
      return () => {};
    },
  };

  let pollMode = "fail";
  const fakeFetch = async () => {
    if (pollMode === "fail") {
      return { ok: false, status: 503, async json() { return { error: "unavailable" }; } };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          swarm: {
            id: "sw-offline-check",
            title: "双端失败检测",
            goal: "验证离线与恢复",
            status: "running",
            workers: [],
            messages: [],
          },
          diffs: [],
        };
      },
    };
  };

  const indicators = [];
  const handle = state.subscribeSwarmBoardChannel({
    swarmId: "sw-offline-check",
    mux: fakeMux,
    fetchImpl: fakeFetch,
    pollIntervalMs: 5000,
    fallbackAfterErrors: 1,
    isVisible: () => true,
    onEvent: () => {},
    onSnapshot: () => {},
    onTransportChange: (_mode, indicator) => indicators.push(indicator),
  });

  assert.equal(indicators[0], "connecting");

  subscriberRef.onError({ message: "mux down" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(handle.getTransportMode(), "polling");
  assert.equal(indicators.at(-1), "offline", "indicator becomes offline when multiplex and polling both fail");

  pollMode = "ok";
  await handle.resyncNow();
  assert.equal(indicators.at(-1), "polling", "indicator recovers to polling once polling succeeds");

  handle.unsubscribe();
});

test("applyChainTemplateToDraft, applyRolePresetToWorkerDraft, and waiting_decision worker state normalize cleanly", () => {
  const t = createSwarmTranslator("zh-CN");
  const draft = { ...state.createDefaultSwarmDraft(t), goal: "重构权限中心" };
  const chained = state.applyChainTemplateToDraft(draft, "feature");
  assert.equal(chained.chain, "feature");
  assert.deepEqual(chained.workers.map((w) => w.name), ["scout", "worker", "verifier"]);
  assert.equal(chained.workers[0].isolation, "shared");
  assert.equal(chained.workers[1].needsText, "scout");
  assert.equal(chained.workers[1].isolation, "worktree");

  const switched = state.applyRolePresetToWorkerDraft(chained.workers[1], "researcher");
  assert.equal(switched.rolePreset, "researcher");
  assert.equal(switched.isolation, "shared");

  const payload = state.buildCreateSwarmPayload(chained, { sessionId: "sess-chain", cwd: "/tmp/repo" });
  assert.equal(payload.chain, "feature");
  assert.equal(payload.workers[0].rolePreset, "scout");

  const normalized = state.normalizeSwarmBoard({
    swarm: {
      id: "sw-dec-1",
      title: "待拍板测试",
      goal: "验证 waiting_decision",
      status: "running",
      workers: [
        {
          id: "w-1",
          name: "scout",
          role: "只读代码侦察",
          task: "侦察",
          status: "waiting_decision",
          outcome: "pending",
          pendingDecision: {
            question: "选择方案 A 还是 B？",
            options: ["方案 A", "方案 B"],
            requestedAt: "2026-11-29T08:00:00.000Z",
          },
        },
      ],
      messages: [],
    },
    diffs: [],
  });
  assert.equal(normalized.workers[0].status, "waiting_decision");
  assert.equal(normalized.workers[0].pendingDecision?.question, "选择方案 A 还是 B？");
  assert.equal(state.workerStatusTone("waiting_decision"), "warning");
});

test("BUG-1 regression: task_updated, worker_updated (no worker), and merge_completed with board replace without stack overflow", () => {
  const initial = state.normalizeSwarmBoard({
    swarm: {
      id: "sw-rt-1",
      title: "实时事件回归",
      goal: "防止 board_updated 递归溢出",
      status: "running",
      workers: [
        { id: "scout", name: "scout", role: "侦察", task: "扫描", status: "queued", outcome: "pending" },
      ],
      messages: [{ seq: 1, from: "coordinator", text: "开始", ts: "2026-11-29T08:00:00.000Z" }],
    },
    diffs: [{ workerId: "scout", worktreePath: "/tmp/wt", branch: "b1", hasChanges: false, filesChanged: 0, insertions: 0, deletions: 0 }],
  });

  const afterTask = state.applySwarmRealtimeEvent(initial, {
    type: "task_updated",
    swarmId: "sw-rt-1",
    task: { workerId: "scout", status: "working" },
    board: {
      id: "sw-rt-1",
      title: "实时事件回归",
      goal: "防止 board_updated 递归溢出",
      status: "running",
      workers: [
        { id: "scout", name: "scout", role: "侦察", task: "扫描", status: "working", outcome: "pending" },
      ],
      messages: [],
    },
  });
  assert.equal(afterTask?.workers[0]?.status, "working");
  assert.equal(afterTask?.messages.length, 1);
  assert.equal(afterTask?.diffSummaries.length, 1);

  const afterWorkerBoardOnly = state.applySwarmRealtimeEvent(afterTask, {
    type: "worker_updated",
    swarmId: "sw-rt-1",
    board: {
      id: "sw-rt-1",
      title: "实时事件回归",
      goal: "防止 board_updated 递归溢出",
      status: "running",
      workers: [
        { id: "scout", name: "scout", role: "侦察", task: "扫描", status: "done", outcome: "passed", summary: "侦察完成" },
      ],
      messages: [{ seq: 2, from: "scout", text: "[done] 侦察完成", ts: "2026-11-29T08:01:00.000Z" }],
    },
  });
  assert.equal(afterWorkerBoardOnly?.workers[0]?.status, "done");
  assert.equal(afterWorkerBoardOnly?.messages.length, 2);
  assert.equal(afterWorkerBoardOnly?.diffSummaries.length, 1);

  const afterMerge = state.applySwarmRealtimeEvent(afterWorkerBoardOnly, {
    type: "merge_completed",
    swarmId: "sw-rt-1",
    board: {
      id: "sw-rt-1",
      title: "实时事件回归",
      goal: "防止 board_updated 递归溢出",
      status: "completed",
      workers: [
        { id: "scout", name: "scout", role: "侦察", task: "扫描", status: "done", outcome: "passed", summary: "侦察完成" },
      ],
      messages: [],
    },
  });
  assert.equal(afterMerge?.status, "completed");
  assert.equal(afterMerge?.messages.length, 2);
  assert.equal(afterMerge?.diffSummaries.length, 1);
});

test("supports planning/interrupted statuses, applyPlannedDagToDraft, autoPlan payloads, and resume UI wiring", async () => {
  assert.equal(tZh("swarm.boardStatus.planning"), "规划中");
  assert.equal(tZh("swarm.boardStatus.interrupted"), "已中断·可恢复");
  assert.equal(tZh("swarm.create.autoPlanToggle"), "自动只读侦察拆解 DAG");
  assert.equal(tZh("swarm.create.autoPlanButton"), "自动侦察并拆解");
  assert.equal(tZh("swarm.resume.button"), "恢复执行");

  assert.equal(state.boardStatusTone("planning"), "accent");
  assert.equal(state.boardStatusTone("interrupted"), "warning");
  assert.equal(state.canResumeSwarmBoard({ status: "interrupted" }), true);
  assert.equal(state.canResumeSwarmBoard({ status: "partial" }), true);
  assert.equal(state.canResumeSwarmBoard({ status: "failed" }), true);
  assert.equal(state.canResumeSwarmBoard({ status: "aborted" }), true);
  assert.equal(state.canResumeSwarmBoard({ status: "running" }), false);
  assert.equal(state.canResumeSwarmBoard({ status: "completed" }), false);

  const defaultDraft = state.createDefaultSwarmDraft(tZh);
  assert.equal(defaultDraft.autoPlan, true);

  const autoPayload = state.buildCreateSwarmPayload(
    { ...defaultDraft, goal: "自动只读侦察拆解测试" },
    { sessionId: "sess-auto-1", cwd: "/tmp/ws", omitWorkersForAutoPlan: true },
  );
  assert.equal(autoPayload.autoPlan, true);
  assert.equal(autoPayload.workers, undefined);

  const plannedDraft = state.applyPlannedDagToDraft(
    { ...defaultDraft, goal: "拆分前后端" },
    {
      workers: [
        { id: "scout", name: "scout", rolePreset: "scout", role: "侦察", task: "扫描文件", needs: [], isolation: "shared" },
        { id: "api", name: "api", rolePreset: "worker", role: "接口", task: "实现接口", needs: ["scout"], isolation: "worktree", gateCommand: "npm run typecheck" },
      ],
    },
  );
  assert.equal(plannedDraft.workers.length, 2);
  assert.equal(plannedDraft.workers[0].isolation, "shared");
  assert.equal(plannedDraft.workers[1].needsText, "scout");
  assert.equal(plannedDraft.workers[1].gateCommand, "npm run typecheck");

  const interruptedBoard = state.normalizeSwarmBoard({
    swarm: {
      id: "sw-int-1",
      title: "中断看板",
      goal: "恢复测试",
      status: "interrupted",
      planMode: "auto",
      planSummary: "scout -> worker",
      interruptedReason: "服务重启导致执行中断",
      resumeCount: 1,
      workers: [],
      messages: [],
    },
  });
  assert.equal(interruptedBoard?.status, "interrupted");
  assert.equal(interruptedBoard?.planMode, "auto");
  assert.equal(interruptedBoard?.resumeCount, 1);

  const panelSource = await readFile(new URL("./SwarmPanel.tsx", import.meta.url), "utf8");
  assert.match(panelSource, /data-swarm-action="auto-plan"/);
  assert.match(panelSource, /data-swarm-auto-plan-toggle="true"/);
  assert.match(panelSource, /data-swarm-resume-banner="true"/);
  assert.match(panelSource, /data-swarm-action="resume"/);
  assert.match(panelSource, /data-swarm-durable-toggle="true"/);

  const durablePayload = state.buildCreateSwarmPayload(
    { ...defaultDraft, goal: "侧车协作", executionBackend: "durable" },
    { sessionId: "sess-dur-ui", cwd: "/tmp/ws" },
  );
  assert.equal(durablePayload.executionBackend, "durable");

  const normalizedDurable = state.normalizeSwarmBoard({
    swarm: {
      id: "sw-dur-ui",
      title: "侧车看板",
      goal: "测试 Durable 元数据规范化",
      status: "running",
      executionBackend: "durable",
      workers: [
        {
          id: "impl",
          name: "impl",
          role: "实现",
          task: "执行",
          status: "working",
          outcome: "pending",
          executionBackend: "durable",
          durableConversationId: 42,
          durableSessionId: "swarm:sw-dur-ui:impl",
          spawnedByWorkerId: "planner",
        },
      ],
      messages: [],
    },
  });
  assert.equal(normalizedDurable?.executionBackend, "durable");
  assert.equal(normalizedDurable?.workers[0]?.executionBackend, "durable");
  assert.equal(normalizedDurable?.workers[0]?.durableConversationId, 42);
  assert.equal(normalizedDurable?.workers[0]?.durableSessionId, "swarm:sw-dur-ui:impl");
  assert.equal(normalizedDurable?.workers[0]?.spawnedByWorkerId, "planner");
});

test("T5 state: normalizes artifact, verificationState, unverified outcome, stale detection, and stats", () => {
  const board = state.normalizeSwarmBoard({
    swarm: {
      id: "sw-t5-ui",
      title: "T5 校验",
      goal: "验证产物与门禁状态",
      status: "running",
      workers: [
        {
          id: "w-unverified",
          name: "w-unverified",
          role: "实现",
          task: "写代码",
          status: "done",
          outcome: "unverified",
          verificationState: "unverified",
          verificationEvidence: "none",
          artifact: {
            headSha: "abcdef1234567",
            changedFiles: ["a.ts", "b.ts"],
            commitCount: 1,
            capturedAt: "2026-11-30T00:00:00.000Z",
          },
          gateRepairs: 0,
        },
        {
          id: "w-stale",
          name: "w-stale",
          role: "自测",
          task: "跑门禁",
          status: "done",
          outcome: "passed",
          verificationState: "verified",
          verifiedArtifactShas: { "w-stale": "1111111" },
          artifact: {
            headSha: "2222222",
            changedFiles: ["c.ts"],
            commitCount: 2,
            capturedAt: "2026-11-30T00:00:00.000Z",
          },
          gateRepairs: 0,
        },
      ],
      messages: [],
    },
    diffs: [],
  });

  const w1 = board.workers[0];
  const w2 = board.workers[1];
  assert.equal(w1.outcome, "unverified");
  assert.equal(state.deriveWorkerVerificationState(w1), "unverified");
  assert.equal(state.workerVerificationLabel("unverified", "zh-CN"), "未配置门禁（待验证）");
  assert.equal(state.workerVerificationLabel("verified", "zh-CN"), "已客观验证");
  assert.equal(state.workerVerificationLabel("stale", "zh-CN"), "验证已过期");
  assert.equal(state.deriveWorkerVerificationState(w2), "stale");

  const stats = state.computeSwarmStats(board);
  assert.equal(stats.outcomeUnverified, 1);
  assert.equal(stats.verificationStale, 1);
  assert.equal(stats.outcomePassed, 0);
});

test("aggregateSwarmWorktreeDiffs merges overlapping paths and flags potential conflicts", () => {
  const result = state.aggregateSwarmWorktreeDiffs([
    {
      workerId: "w1",
      workerName: "alpha",
      hasChanges: true,
      filesChanged: 2,
      insertions: 10,
      deletions: 2,
      files: [
        { path: "a.ts", status: "modified", additions: 6, deletions: 1 },
        { path: "b.ts", status: "added", additions: 4, deletions: 1 },
      ],
      merged: false,
      cleanedUp: false,
      canMerge: true,
    },
    {
      workerId: "w2",
      workerName: "beta",
      hasChanges: true,
      filesChanged: 1,
      insertions: 3,
      deletions: 1,
      files: [{ path: "a.ts", status: "modified", additions: 3, deletions: 1 }],
      merged: false,
      cleanedUp: false,
      canMerge: true,
    },
  ]);

  assert.equal(result.length, 2);
  assert.equal(result[0].path, "a.ts");
  assert.equal(result[0].potentialConflict, true);
  assert.equal(result[0].totalAdditions, 9);
  assert.equal(result[0].totalDeletions, 2);
  assert.equal(result[0].workers.length, 2);
  assert.equal(result[1].path, "b.ts");
  assert.equal(result[1].potentialConflict, false);

  const usage = state.normalizeSwarmUsageSummary({
    usageSummary: {
      totalInput: 100,
      totalOutput: 50,
      totalCacheRead: 20,
      totalCacheWrite: 0,
      totalTokens: 170,
      totalCost: 0.005,
      workerCountWithUsage: 1,
      byWorker: { w1: { input: 100, output: 50, cacheRead: 20, cacheWrite: 0, totalTokens: 170, cost: 0.005 } },
    },
  });
  assert.equal(usage?.totalTokens, 170);
  assert.equal(usage?.byWorker.w1.cost, 0.005);
});

test("normalizes roleModels, worker.model, resolvedConflicts and builds roleModels payload", () => {
  const board = state.normalizeSwarmBoard({
    id: "sw-role-1",
    goal: "Role models board",
    status: "completed",
    roleModels: {
      planner: "anthropic/claude-sonnet-4-5",
      worker: "openai/gpt-4o",
      invalidKey: "ignored",
    },
    resolvedConflicts: {
      "src/app.ts": {
        filePath: "src/app.ts",
        strategy: "manual",
        resolvedAt: "2026-12-02T00:00:00Z",
        resolvedBy: "user",
      },
    },
    workers: [
      { id: "w1", name: "w1", role: "Impl", task: "code", status: "done", outcome: "passed", model: "openai/gpt-4o" },
    ],
  });
  assert.equal(board?.roleModels?.planner, "anthropic/claude-sonnet-4-5");
  assert.equal(board?.roleModels?.worker, "openai/gpt-4o");
  assert.equal(board?.workers[0]?.model, "openai/gpt-4o");
  assert.equal(board?.resolvedConflicts?.["src/app.ts"]?.strategy, "manual");

  const draft = state.createDefaultSwarmDraft(tZh);
  draft.goal = "Test role models payload";
  draft.roleModels = { planner: "openai/gpt-4o", verifier: "anthropic/claude-sonnet-4-5", scout: "  " };
  draft.workers[0].model = "openai/gpt-4.1";
  const payload = state.buildCreateSwarmPayload(draft, { sessionId: "sess-1" });
  assert.deepEqual(payload.roleModels, {
    planner: "openai/gpt-4o",
    verifier: "anthropic/claude-sonnet-4-5",
  });
  assert.equal(payload.workers?.[0]?.model, "openai/gpt-4.1");
});

test("swarm-panel-state preserves executionEngine and autoResume across draft, payload, and board normalization", () => {
  const draft = state.createDefaultSwarmDraft(tZh);
  assert.equal(draft.executionEngine, "pi");
  assert.equal(draft.autoResume, true);

  draft.goal = "Test Codex + autoResume draft";
  draft.executionEngine = "codex";
  draft.autoResume = false;
  draft.workers[0].executionEngine = "pi";

  const payload = state.buildCreateSwarmPayload(draft, { sessionId: "sess-v121" });
  assert.equal(payload.executionEngine, "codex");
  assert.equal(payload.autoResume, false);
  assert.equal(payload.workers?.[0]?.executionEngine, "pi");

  const board = state.normalizeSwarmBoard({
    id: "sw-panel-v121",
    title: "Codex Swarm",
    goal: "Codex Swarm Goal",
    status: "running",
    executionEngine: "codex",
    autoResume: true,
    autoResumeCount: 2,
    workers: [
      { id: "w1", name: "w1", role: "Impl", task: "code", status: "working", outcome: "pending", executionEngine: "codex" },
    ],
  });
  assert.equal(board?.executionEngine, "codex");
  assert.equal(board?.autoResume, true);
  assert.equal(board?.autoResumeCount, 2);
  assert.equal(board?.workers[0]?.executionEngine, "codex");
});

test("subscribeSwarmBoardChannel heals stuck connecting indicator when a live event arrives", async () => {
  let capturedSubscriber = null;
  const fakeMux = {
    subscribe(_channel, subscriber) {
      capturedSubscriber = subscriber;
      return () => {};
    },
  };
  const statuses = [];
  const events = [];
  const sub = state.subscribeSwarmBoardChannel({
    swarmId: "sw-heal",
    mux: fakeMux,
    fetchImpl: async () => ({ ok: true, status: 200, async json() { return { swarm: { id: "sw-heal", status: "running", workers: [] } }; } }),
    isVisible: () => true,
    onEvent(evt) {
      events.push(evt);
    },
    onTransportChange(mode, indicator) {
      statuses.push({ mode, indicator });
    },
  });
  assert.equal(statuses[statuses.length - 1].indicator, "connecting");
  capturedSubscriber.onEvent({ seq: 1, channel: "swarm:sw-heal", data: { type: "heartbeat" }, timestamp: Date.now() });
  assert.equal(events.length, 1);
  assert.equal(statuses[statuses.length - 1].mode, "multiplex");
  assert.equal(statuses[statuses.length - 1].indicator, "live");
  sub.unsubscribe();
});
