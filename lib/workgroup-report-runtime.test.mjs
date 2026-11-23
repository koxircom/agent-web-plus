import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  createWorkgroupReportStore,
} from "./workgroup-report-store.ts";
import {
  createWorkgroupReportRuntime,
  findDeliveredBranchEntry,
  formatReportMessageContent,
  readWorkgroupReportWakeCandidates,
  WORKGROUP_REPORT_CUSTOM_TYPE,
  REPORT_MESSAGE_DISCLAIMER,
  WorkgroupReportRuntimeError,
} from "./workgroup-report-runtime.ts";

function fixture(t) {
  const agentDir = fs.mkdtempSync("/workspace/work/tmp/runtime-report-synthetic-");
  fs.chmodSync(agentDir, 0o700);
  fs.mkdirSync(path.join(agentDir, "state"), { mode: 0o700 });
  fs.chmodSync(path.join(agentDir, "state"), 0o700);
  t.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));
  const store = createWorkgroupReportStore({ agentDir });
  return { agentDir, store };
}

function createMockParent(options = {}) {
  const sessionId = options.sessionId || "session-master-1";
  let busy = options.busy ?? false;
  const branch = [...(options.initialBranch || [])];
  const sendCalls = [];
  const settledListeners = new Set();

  const registration = {
    sessionId,
    isBusy: () => busy,
    getActiveBranch: () => [...branch],
    // Synthetic callback only; these tests do not prove real file fsync.
    confirmPersistedEntry: async (entry) => options.persisted !== false && branch.includes(entry),
    sendMessage: async (message, sendOptions) => {
      sendCalls.push({ message, sendOptions });
      if (options.failSendMessage) {
        throw new Error("SEND_MESSAGE_NETWORK_ERROR");
      }
      if (options.autoCommitBranch !== false) {
        const entryId = `entry-msg-${branch.length + 1}`;
        branch.push({
          id: entryId,
          type: "custom_message",
          customType: message.customType,
          details: message.details,
        });
      }
      return { ok: true };
    },
    onSettled: (cb) => {
      settledListeners.add(cb);
      return () => settledListeners.delete(cb);
    },
  };

  return {
    registration,
    branch,
    sendCalls,
    setBusy: (v) => {
      busy = v;
    },
    emitSettled: () => {
      busy = false;
      for (const cb of [...settledListeners]) {
        cb();
      }
    },
  };
}

test("1. 幂等性：同一工作轮多次结算，reportId 稳定且不重复落盘与发送", async (t) => {
  const { store } = fixture(t);
  const authoritativeGroup = {
    groupCode: "GROUP-ALPHA",
    masterSessionId: "session-master-1",
    workerSessionId: "session-worker-1",
  };

  const runtime = createWorkgroupReportRuntime({
    store,
    resolveGroup: async (workerId) => {
      assert.equal(workerId, authoritativeGroup.workerSessionId);
      return authoritativeGroup;
    },
  });

  const parent = createMockParent({ sessionId: "session-master-1" });
  runtime.registerParentSession(parent.registration);

  const settleInput = {
    workerId: "session-worker-1",
    taskId: "task-idempotent-01",
    turnEntryId: "turn-entry-01",
    outcome: "settled",
    title: "单元测试：幂等结算",
  };

  const firstRecord = await runtime.recordWorkerSettle(settleInput);
  assert.equal(typeof firstRecord.reportId, "string");
  assert.equal(firstRecord.status, "pending");

  // 等待异步 drain
  await runtime.drain();

  const recordAfterDrain = store.getReport(firstRecord.reportId);
  assert.equal(recordAfterDrain.status, "delivered");
  assert.equal(parent.sendCalls.length, 1);

  // 第二次以相同参数调用 recordWorkerSettle
  const secondRecord = await runtime.recordWorkerSettle(settleInput);
  assert.equal(secondRecord.reportId, firstRecord.reportId);

  // 再次 drain
  await runtime.drain();

  // 绝不重复发送
  assert.equal(parent.sendCalls.length, 1);
  const allReports = store.listForMaster("session-master-1");
  assert.equal(allReports.length, 1);
  assert.equal(allReports[0].status, "delivered");
});

test("2. 离线状态：父会话离线时保留 pending，稍后注册并空闲时安全送达", async (t) => {
  const { store } = fixture(t);
  const authoritativeGroup = {
    groupCode: "GROUP-BETA",
    masterSessionId: "session-master-offline",
    workerSessionId: "session-worker-offline",
  };

  const runtime = createWorkgroupReportRuntime({
    store,
    resolveGroup: () => authoritativeGroup,
  });

  // 此时无任何注册父会话
  const record = await runtime.recordWorkerSettle({
    workerId: "session-worker-offline",
    taskId: "task-offline-01",
    turnEntryId: "turn-offline-01",
    outcome: "aborted",
    title: "离线测试",
  });

  assert.equal(record.status, "pending");
  assert.equal(store.getReport(record.reportId).status, "pending");

  // 检查只读唤醒候选
  const candidates = readWorkgroupReportWakeCandidates({ store });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].sessionId, "session-master-offline");
  assert.equal(candidates[0].messageId, record.reportId);

  // 父会话上线并注册
  const parent = createMockParent({ sessionId: "session-master-offline" });
  const unregister = runtime.registerParentSession(parent.registration);

  // 等待注册触发的 drain 完成
  await runtime.drain("session-master-offline");

  assert.equal(parent.sendCalls.length, 1);
  const deliveredRecord = store.getReport(record.reportId);
  assert.equal(deliveredRecord.status, "delivered");
  assert.equal(deliveredRecord.deliveryEvidence.sessionId, "session-master-offline");
  assert.equal(deliveredRecord.deliveryEvidence.reportId, record.reportId);

  unregister();
});

test("3. 忙转空闲：父会话忙时只排队等待 onSettled，不打断任务；空闲后自动 drain 送达", async (t) => {
  const { store } = fixture(t);
  const authoritativeGroup = {
    groupCode: "GROUP-GAMMA",
    masterSessionId: "session-master-busy",
    workerSessionId: "session-worker-busy",
  };

  const runtime = createWorkgroupReportRuntime({
    store,
    resolveGroup: () => authoritativeGroup,
  });

  const parent = createMockParent({
    sessionId: "session-master-busy",
    busy: true, // 初始忙碌
  });

  runtime.registerParentSession(parent.registration);

  const record = await runtime.recordWorkerSettle({
    workerId: "session-worker-busy",
    taskId: "task-busy-01",
    turnEntryId: "turn-busy-01",
    outcome: "settled",
    title: "忙碌等待测试",
  });

  // 因为忙，sendMessage 严禁调用，依然 pending
  assert.equal(parent.sendCalls.length, 0);
  assert.equal(store.getReport(record.reportId).status, "pending");

  // 手动调用 drain 也必须遵守 isBusy
  await runtime.drain("session-master-busy");
  assert.equal(parent.sendCalls.length, 0);
  assert.equal(store.getReport(record.reportId).status, "pending");

  // 触发父会话 settled（转为空闲）
  parent.emitSettled();

  // 等待异步 drain
  await runtime.drain("session-master-busy");

  assert.equal(parent.sendCalls.length, 1);
  assert.equal(store.getReport(record.reportId).status, "delivered");
});

test("4. 重复 drain：并发与连续多次 drain 绝对不重复发送同一 reportId", async (t) => {
  const { store } = fixture(t);
  const authoritativeGroup = {
    groupCode: "GROUP-DELTA",
    masterSessionId: "session-master-drain",
    workerSessionId: "session-worker-drain",
  };

  const runtime = createWorkgroupReportRuntime({
    store,
    resolveGroup: () => authoritativeGroup,
  });

  const parent = createMockParent({ sessionId: "session-master-drain" });
  runtime.registerParentSession(parent.registration);

  const record = await runtime.recordWorkerSettle({
    workerId: "session-worker-drain",
    taskId: "task-drain-01",
    turnEntryId: "turn-drain-01",
    outcome: "settled",
    title: "重复 drain 测试",
  });

  // 并发触发 5 次 drain
  await Promise.all([
    runtime.drain("session-master-drain"),
    runtime.drain("session-master-drain"),
    runtime.drain("session-master-drain"),
    runtime.drain("session-master-drain"),
    runtime.drain("session-master-drain"),
  ]);

  // 再顺序执行多次 drain
  await runtime.drain("session-master-drain");
  await runtime.drain("session-master-drain");

  // 严格只发了一次
  assert.equal(parent.sendCalls.length, 1);
  assert.equal(store.getReport(record.reportId).status, "delivered");
});

test("5. 断线重启后处于 sending 的记录绝不自动重发，保留待核", async (t) => {
  const { store } = fixture(t);
  const authoritativeGroup = {
    groupCode: "GROUP-EPSILON",
    masterSessionId: "session-master-restart",
    workerSessionId: "session-worker-restart",
  };

  // 先在 store 中手动准备一条已进入 sending 状态的记录（模拟上一进程在网络未决时中断或崩溃）
  const created = store.createReport({
    groupCode: authoritativeGroup.groupCode,
    masterSessionId: authoritativeGroup.masterSessionId,
    workerSessionId: authoritativeGroup.workerSessionId,
    taskId: "task-restart-01",
    turnEntryId: "turn-restart-01",
    outcome: "settled",
    sessionTitle: "重启无重发测试",
  });
  const sendingRecord = store.transitionState(created.reportId, {
    expectedStatus: "pending",
    expectedRevision: created.revision,
    newStatus: "sending",
  });
  assert.equal(sendingRecord.status, "sending");

  // 启动全新的 Runtime 实例（模拟重启）
  const restartedRuntime = createWorkgroupReportRuntime({
    store,
    resolveGroup: () => authoritativeGroup,
  });

  // 父会话在线，但活动分支中没有该 reportId 的 entry
  const parent = createMockParent({ sessionId: "session-master-restart" });
  restartedRuntime.registerParentSession(parent.registration);

  // 执行 drain
  await restartedRuntime.drain("session-master-restart");

  // 契约红线：绝不自动重发！sendMessage 调用次数必须为 0
  assert.equal(parent.sendCalls.length, 0);

  // 状态依然保留在 sending
  const currentRecord = store.getReport(created.reportId);
  assert.equal(currentRecord.status, "sending");
  assert.equal(currentRecord.revision, sendingRecord.revision);
});

test("6. 分支持久确认：处于 sending 的记录在分支出现真实 entry 时以证据 CAS 到 delivered", async (t) => {
  const { store } = fixture(t);
  const authoritativeGroup = {
    groupCode: "GROUP-ZETA",
    masterSessionId: "session-master-confirm",
    workerSessionId: "session-worker-confirm",
  };

  // 创建并置于 sending
  const created = store.createReport({
    groupCode: authoritativeGroup.groupCode,
    masterSessionId: authoritativeGroup.masterSessionId,
    workerSessionId: authoritativeGroup.workerSessionId,
    taskId: "task-confirm-01",
    turnEntryId: "turn-confirm-01",
    outcome: "failed",
    sessionTitle: "分支持久确认测试",
  });
  store.transitionState(created.reportId, {
    expectedStatus: "pending",
    expectedRevision: created.revision,
    newStatus: "sending",
  });

  // 模拟父分支上存在此前已落地的 custom_message entry
  const mockParent = createMockParent({
    sessionId: "session-master-confirm",
    busy: true, // 保持忙碌以阻止注册时自启动 drain，专测 checkSendingConfirmations
    initialBranch: [
      {
        id: "persisted-branch-entry-99",
        type: "custom_message",
        customType: WORKGROUP_REPORT_CUSTOM_TYPE,
        details: { reportId: created.reportId },
      },
    ],
  });

  const runtime = createWorkgroupReportRuntime({
    store,
    resolveGroup: () => authoritativeGroup,
  });
  runtime.registerParentSession(mockParent.registration);

  // 执行确认检查或 drain
  const confirmed = await runtime.checkSendingConfirmations("session-master-confirm");
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].reportId, created.reportId);
  assert.equal(confirmed[0].status, "delivered");
  assert.equal(confirmed[0].deliveryEvidence.parentEntryId, "persisted-branch-entry-99");

  // 确认 store 也是 delivered
  const inStore = store.getReport(created.reportId);
  assert.equal(inStore.status, "delivered");

  // sendMessage 从未被调用
  assert.equal(mockParent.sendCalls.length, 0);
});

test("7. 权威关系变更阻断：发送前 resolveGroup 发现变更或失败，必须 fail-closed 阻断发送", async (t) => {
  const { store } = fixture(t);
  let resolveOutcome = "normal";

  const runtime = createWorkgroupReportRuntime({
    store,
    resolveGroup: async (workerId) => {
      if (resolveOutcome === "throw") {
        throw new Error("AUTHORITATIVE_JOURNAL_UNAVAILABLE");
      }
      if (resolveOutcome === "null") {
        return null;
      }
      if (resolveOutcome === "changed") {
        return {
          groupCode: "GROUP-CHANGED",
          masterSessionId: "session-master-DIFFERENT",
          workerSessionId: workerId,
        };
      }
      return {
        groupCode: "GROUP-SECURITY",
        masterSessionId: "session-master-sec",
        workerSessionId: workerId,
      };
    },
  });

  const parent = createMockParent({ sessionId: "session-master-sec", busy: true });
  runtime.registerParentSession(parent.registration);

  const record = await runtime.recordWorkerSettle({
    workerId: "session-worker-sec",
    taskId: "task-sec-01",
    turnEntryId: "turn-sec-01",
    outcome: "settled",
    title: "权威变更阻断测试",
  });
  assert.equal(record.status, "pending");

  // 场景 7a: 发送前权威期刊读取异常 (fail-closed)
  resolveOutcome = "throw";
  parent.setBusy(false);
  await runtime.drain("session-master-sec");
  assert.equal(parent.sendCalls.length, 0);
  assert.equal(store.getReport(record.reportId).status, "pending");

  // 场景 7b: 发送前主从关系被撤销 (返回 null)
  resolveOutcome = "null";
  await runtime.drain("session-master-sec");
  assert.equal(parent.sendCalls.length, 0);
  assert.equal(store.getReport(record.reportId).status, "pending");

  // 场景 7c: 发送前主从关系被重定向到其他主控
  resolveOutcome = "changed";
  await runtime.drain("session-master-sec");
  assert.equal(parent.sendCalls.length, 0);
  assert.equal(store.getReport(record.reportId).status, "pending");

  // 场景 7d: 恢复权威一致，允许发送并送达
  resolveOutcome = "normal";
  await runtime.drain("session-master-sec");
  assert.equal(parent.sendCalls.length, 1);
  assert.equal(store.getReport(record.reportId).status, "delivered");
});

test("8. 不同工作轮区别：相同 worker/task 但不同 turnEntryId 派生不同 reportId，独立互不干扰", async (t) => {
  const { store } = fixture(t);
  const authoritativeGroup = {
    groupCode: "GROUP-TURNS",
    masterSessionId: "session-master-turns",
    workerSessionId: "session-worker-turns",
  };

  const runtime = createWorkgroupReportRuntime({
    store,
    resolveGroup: () => authoritativeGroup,
  });

  const parent = createMockParent({ sessionId: "session-master-turns" });
  runtime.registerParentSession(parent.registration);

  // 第一轮：turn-1
  const turn1 = await runtime.recordWorkerSettle({
    workerId: "session-worker-turns",
    taskId: "task-common",
    turnEntryId: "turn-entry-1",
    outcome: "settled",
    title: "第 1 轮报告",
  });

  // 第二轮：turn-2
  const turn2 = await runtime.recordWorkerSettle({
    workerId: "session-worker-turns",
    taskId: "task-common",
    turnEntryId: "turn-entry-2",
    outcome: "failed",
    title: "第 2 轮报告",
  });

  assert.notEqual(turn1.reportId, turn2.reportId);

  await runtime.drain("session-master-turns");

  assert.equal(parent.sendCalls.length, 2);
  const r1 = store.getReport(turn1.reportId);
  const r2 = store.getReport(turn2.reportId);

  assert.equal(r1.status, "delivered");
  assert.equal(r1.outcome, "settled");
  assert.equal(r2.status, "delivered");
  assert.equal(r2.outcome, "failed");
});

test("仅内存分支出现消息但磁盘未确认时，不得宣称送达或重发", async (t) => {
  const { store } = fixture(t);
  const group = { groupCode: "GROUP-FSYNC", masterSessionId: "master-fsync", workerSessionId: "worker-fsync" };
  const runtime = createWorkgroupReportRuntime({ store, resolveGroup: () => group });
  const options = { sessionId: group.masterSessionId, persisted: false };
  const parent = createMockParent(options);
  runtime.registerParentSession(parent.registration);
  const row = await runtime.recordWorkerSettle({ workerId: group.workerSessionId, taskId: "task-fsync", turnEntryId: "turn-fsync", outcome: "settled", title: "文件持久性待核" });
  await runtime.drain(group.masterSessionId);
  assert.equal(parent.sendCalls.length, 1);
  assert.equal(store.getReport(row.reportId).status, "sending");
  await runtime.drain(group.masterSessionId);
  assert.equal(parent.sendCalls.length, 1, "uncertain delivery must never auto-resend");
  options.persisted = true;
  await runtime.checkSendingConfirmations(group.masterSessionId);
  assert.equal(store.getReport(row.reportId).status, "delivered");
});

test("9. 用户可见消息隐藏会话ID，携带精确会话链接与明确免责声明", async (t) => {
  const { store } = fixture(t);
  const authoritativeGroup = {
    groupCode: "GROUP-DESENSITIZE",
    masterSessionId: "session-master-secret-id-999",
    workerSessionId: "session-worker-secret-id-888",
  };

  const runtime = createWorkgroupReportRuntime({
    store,
    resolveGroup: () => authoritativeGroup,
  });

  const parent = createMockParent({ sessionId: "session-master-secret-id-999" });
  runtime.registerParentSession(parent.registration);

  const record = await runtime.recordWorkerSettle({
    workerId: "session-worker-secret-id-888",
    taskId: "task-secret-01",
    turnEntryId: "turn-secret-01",
    outcome: "settled",
    title: "安全脱敏合规校验",
  });

  await runtime.drain("session-master-secret-id-999");
  assert.equal(parent.sendCalls.length, 1);

  const payload = parent.sendCalls[0].message;
  assert.equal(payload.customType, WORKGROUP_REPORT_CUSTOM_TYPE);

  // 验证正文合规与脱敏
  assert.ok(payload.content.includes("仅代表被控工作轮已结束"));
  assert.ok(payload.content.includes("主控需独立检查结果证据后决定后续处理"));
  assert.ok(payload.content.includes("不代表业务完成或新授权"));

  // No master ID is displayed; the worker identity appears only inside the
  // link target so the master can open the exact session even for duplicate titles.
  assert.ok(!payload.content.includes("session-master-secret-id-999"));
  assert.ok(payload.content.includes("[查看工作会话](/?session=session-worker-secret-id-888)"));
  assert.ok(!payload.content.replace(/\]\([^)]*\)/g, "]").includes("session-worker-secret-id-888"));

  // 详情中包含安全字段与稳定 reportId
  assert.equal(payload.details.reportId, record.reportId);
  assert.equal(payload.details.taskId, "task-secret-01");
  assert.equal(payload.details.turnEntryId, "turn-secret-01");
});

test("Stop fence persists over runtime restart; fresh resume allows one delivery", async t => {
  const { agentDir, store } = fixture(t);
  const group = { groupCode: "GROUP-STOP", masterSessionId: "master-stop", workerSessionId: "worker-stop" };
  const first = createWorkgroupReportRuntime({ store, resolveGroup: () => group });
  first.pauseMaster(group.masterSessionId);
  const report = await first.recordWorkerSettle({ workerId: group.workerSessionId, taskId: "task-stop", turnEntryId: "turn-stop", outcome: "settled", title: "停止保护" });
  assert.equal(store.getReport(report.reportId).status, "pending");
  assert.deepEqual(first.getPendingWakeCandidates(), []);
  const restartedStore = createWorkgroupReportStore({ agentDir });
  const restarted = createWorkgroupReportRuntime({ store: restartedStore, resolveGroup: () => group });
  const parent = createMockParent({ sessionId: group.masterSessionId });
  restarted.registerParentSession(parent.registration);
  await restarted.drain(group.masterSessionId);
  assert.equal(parent.sendCalls.length, 0);
  assert.equal(restartedStore.getReport(report.reportId).status, "pending");
  restarted.resumeMaster(group.masterSessionId);
  await restarted.drain(group.masterSessionId);
  assert.equal(parent.sendCalls.length, 1);
  assert.equal(restartedStore.getReport(report.reportId).status, "delivered");
});
