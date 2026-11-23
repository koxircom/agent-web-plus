import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import {
  createWorkgroupReportStore,
  deriveReportId,
  REPORT_DELIVERY_DISCLAIMER,
  REPORT_LIMITS,
  REPORT_OUTCOMES,
} from "./workgroup-report-store.ts";
import mutex from "./agent-state-mutex.cjs";

const moduleUrl = new URL("./workgroup-report-store.ts", import.meta.url).href;
const sourceDir = "/workspace/work";
const sha = value => createHash("sha256").update(value).digest("hex");
const code = expected => error => error?.code === expected;

function fixture(t) {
  const agentDir = fs.mkdtempSync("/workspace/work/tmp/report-v1-synthetic-");
  fs.chmodSync(agentDir, 0o700);
  fs.mkdirSync(path.join(agentDir, "state"), { mode: 0o700 });
  fs.chmodSync(path.join(agentDir, "state"), 0o700);
  t.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));
  return agentDir;
}

function params(overrides = {}) {
  return {
    groupCode: "GROUP-ALPHA",
    masterSessionId: "session-master-1",
    workerSessionId: "session-worker-1",
    taskId: "task-build-301",
    turnEntryId: "turn-entry-001",
    outcome: "settled",
    sessionTitle: "Subagent completed bounded task investigation",
    ...overrides,
  };
}

function deliveryEvidence(row, overrides = {}) {
  return {
    sessionId: row.masterSessionId,
    reportId: row.reportId,
    parentEntryId: "parent-entry-999",
    ...overrides,
  };
}

function file(store, reportId) {
  return path.join(store.storeDir, `record-${reportId}.json`);
}

function snapshot(store) {
  return fs.readdirSync(store.storeDir).sort().map(name => [
    name,
    fs.readFileSync(path.join(store.storeDir, name), "utf8"),
  ]);
}

function patchFs(t, patches) {
  const originals = Object.fromEntries(Object.keys(patches).map(key => [key, fs[key]]));
  Object.assign(fs, patches);
  syncBuiltinESMExports();
  const restore = () => {
    Object.assign(fs, originals);
    syncBuiltinESMExports();
  };
  t.after(restore);
  return restore;
}

test("基础幂等/稳定 reportId/重启持久化/对象隔离，返回值不共享内存引用", t => {
  const agentDir = fixture(t);
  const store = createWorkgroupReportStore({ agentDir });
  const input = params();

  const expectedReportId = deriveReportId(input);
  const row = store.createReport(input);

  assert.equal(row.reportId, expectedReportId);
  assert.equal(row.status, "pending");
  assert.equal(row.revision, 0);
  assert.equal(row.groupCode, input.groupCode);
  assert.equal(row.masterSessionId, input.masterSessionId);
  assert.equal(row.workerSessionId, input.workerSessionId);
  assert.equal(row.taskId, input.taskId);
  assert.equal(row.turnEntryId, input.turnEntryId);
  assert.equal(row.outcome, "settled");
  assert.equal(row.sessionTitle, input.sessionTitle);

  // 幂等重复创建完全相同条目
  const duplicate = store.createReport(input);
  assert.deepEqual(duplicate, row);

  // 重启/重新实例化
  const fresh = createWorkgroupReportStore({ agentDir });
  const fetched = fresh.getReport(row.reportId);
  assert.deepEqual(fetched, row);
  assert.deepEqual(fresh.listReports(), [row]);

  // 修改返回值不能污染内部状态
  row.sessionTitle = "MUTATED_TITLE";
  row.outcome = "failed";
  const refetched = store.getReport(expectedReportId);
  assert.equal(refetched.sessionTitle, input.sessionTitle);
  assert.equal(refetched.outcome, "settled");
});

test("同一 reportId 但 outcome/masterSessionId/sessionTitle 发生冲突，严厉拒绝且不改盘", t => {
  const store = createWorkgroupReportStore({ agentDir: fixture(t) });
  const original = params();
  const row = store.createReport(original);
  const before = snapshot(store);

  const conflicts = [
    { outcome: "failed" },
    { outcome: "aborted" },
    { outcome: "unknown" },
    { masterSessionId: "session-master-competitor" },
    { sessionTitle: "Different session summary" },
  ];

  for (const patch of conflicts) {
    assert.throws(
      () => store.createReport({ ...original, ...patch }),
      code("REPORT_CONFLICT")
    );
    assert.deepEqual(snapshot(store), before);
  }
  assert.deepEqual(store.getReport(row.reportId), row);
});

test("预留落盘后写记录失败，重试不得替换负责人、结果或标题", t => {
  const store = createWorkgroupReportStore({ agentDir: fixture(t) });
  const input = params();
  const reportId = deriveReportId(input);
  const rename = fs.renameSync;
  const restore = patchFs(t, { renameSync(from, to) {
    if (String(to) === file(store, reportId)) throw Object.assign(new Error("fixture write failure"), { code: "EIO" });
    return rename(from, to);
  } });
  try { assert.throws(() => store.createReport(input), /fixture write failure/); }
  finally { restore(); }
  const before = snapshot(store);
  for (const change of [{ masterSessionId: "other-master" }, { outcome: "failed" }, { sessionTitle: "other title" }]) {
    assert.throws(() => store.createReport({ ...input, ...change }), code("REPORT_CONFLICT"));
    assert.deepEqual(snapshot(store), before);
  }
  assert.equal(store.createReport(input).reportId, reportId, "only the exact reserved input may finish");
});

test("未发送的待审可恢复；发送结果未知不得回到待发送", t => {
  const store = createWorkgroupReportStore({ agentDir: fixture(t) });
  let pending = store.createReport(params());
  pending = store.markNeedsReview(pending.reportId, { expectedStatus: "pending", expectedRevision: 0, reviewReason: "manual" });
  pending = store.recoverNeedsReview(pending.reportId, { expectedStatus: "needs_review", expectedRevision: pending.revision, targetStatus: "pending" });
  assert.equal(store.getReport(pending.reportId).status, "pending");
  const sending = store.transitionState(pending.reportId, { expectedStatus: "pending", expectedRevision: pending.revision, newStatus: "sending" });
  const unknown = store.markNeedsReview(sending.reportId, { expectedStatus: "sending", expectedRevision: sending.revision, reviewReason: "unknown" });
  assert.throws(() => store.recoverNeedsReview(unknown.reportId, { expectedStatus: "needs_review", expectedRevision: unknown.revision, targetStatus: "pending" }), code("INVALID_RECOVERY"));
  assert.equal(store.getReport(unknown.reportId).status, "needs_review");
});

test("reportId 稳定由 (group, worker, task, turnEntry) SHA-256 规范派生，不受时间戳影响", () => {
  const a = params();
  const id1 = deriveReportId(a);
  const id2 = deriveReportId({ ...a });
  assert.equal(id1, id2);
  assert.equal(typeof id1, "string");
  assert.equal(id1.length, 64);
  assert.match(id1, /^[0-9a-f]{64}$/);

  // 任何身份要素不同产生不同的 reportId
  assert.notEqual(id1, deriveReportId({ ...a, groupCode: "GROUP-BETA" }));
  assert.notEqual(id1, deriveReportId({ ...a, workerSessionId: "session-worker-2" }));
  assert.notEqual(id1, deriveReportId({ ...a, taskId: "task-build-302" }));
  assert.notEqual(id1, deriveReportId({ ...a, turnEntryId: "turn-entry-002" }));
});

test("参数白名单：不接收正文/工具输出/密钥字段，自称业务完成或非法字符一律拦截", t => {
  const store = createWorkgroupReportStore({ agentDir: fixture(t) });

  // 严禁自称业务完成
  for (const forbidden of ["completed", "success", "done", "finished", "passed"]) {
    assert.throws(
      () => store.createReport(params({ outcome: forbidden })),
      code("INVALID_OUTCOME")
    );
  }

  // 严格属性白名单：绝不接受 payload, message, toolOutput, secret 等未授权字段
  const unapprovedPayloads = [
    { payload: "hello world" },
    { text: "raw text" },
    { message: "some chat output" },
    { toolOutput: "result from command" },
    { secret: "api-key-12345" },
    { token: "sensitive-token" },
  ];
  for (const extra of unapprovedPayloads) {
    assert.throws(
      () => store.createReport({ ...params(), ...extra }),
      code("INVALID_ARGUMENT")
    );
  }

  // sessionTitle 严格校验：禁止换行、空串或超长
  assert.throws(() => store.createReport(params({ sessionTitle: "" })), code("INVALID_TITLE"));
  assert.throws(() => store.createReport(params({ sessionTitle: "   " })), code("INVALID_TITLE"));
  assert.throws(() => store.createReport(params({ sessionTitle: "line1\nline2" })), code("INVALID_TITLE"));
  assert.throws(() => store.createReport(params({ sessionTitle: "line1\rline2" })), code("INVALID_TITLE"));
  assert.throws(() => store.createReport(params({ sessionTitle: "x\u001b[31m" })), code("INVALID_TITLE"));
  assert.throws(() => store.createReport(params({ sessionTitle: "x\u202eprivate" })), code("INVALID_TITLE"));
  assert.throws(() => store.createReport(params({ sessionTitle: "x".repeat(REPORT_LIMITS.titleMaxChars + 1) })), code("INVALID_TITLE"));

  // 无 target / 来源不可写：masterSessionId 与 workerSessionId 相同则拒绝
  assert.throws(
    () => store.createReport(params({ masterSessionId: "session-same", workerSessionId: "session-same" })),
    code("MASTER_AND_WORKER_MUST_DIFFER")
  );

  // 非法标识符拦截（原型污染、路径穿越等）
  for (const badId of ["", "../escape", "a/b", "a\\b", "__proto__", "constructor", "a\0b"]) {
    assert.throws(() => store.createReport(params({ groupCode: badId })), code("INVALID_ID"));
    assert.throws(() => store.createReport(params({ masterSessionId: badId })), code("INVALID_ID"));
    assert.throws(() => store.createReport(params({ workerSessionId: badId })), code("INVALID_ID"));
    assert.throws(() => store.createReport(params({ taskId: badId })), code("INVALID_ID"));
    assert.throws(() => store.createReport(params({ turnEntryId: badId })), code("INVALID_ID"));
  }
});

test("完整线性 CAS 正例与证据校验：pending -> sending -> delivered", t => {
  const store = createWorkgroupReportStore({ agentDir: fixture(t) });
  let row = store.createReport(params());
  assert.equal(row.status, "pending");
  assert.equal(row.revision, 0);

  // 非法跳转：pending 不能直接 delivered
  assert.throws(
    () => store.transitionState(row.reportId, {
      expectedStatus: "pending",
      expectedRevision: 0,
      newStatus: "delivered",
      evidence: deliveryEvidence(row),
    }),
    code("INVALID_TRANSITION")
  );

  // pending -> sending
  row = store.transitionState(row.reportId, {
    expectedStatus: "pending",
    expectedRevision: 0,
    newStatus: "sending",
  });
  assert.equal(row.status, "sending");
  assert.equal(row.revision, 1);

  // sending -> delivered 缺少证据或证据错误均拒绝
  const badProofs = [
    undefined,
    null,
    {},
    deliveryEvidence(row, { sessionId: "wrong-master-session" }),
    deliveryEvidence(row, { reportId: "wrong-report-id" }),
    deliveryEvidence(row, { parentEntryId: "" }),
    { ...deliveryEvidence(row), extraProperty: "not-allowed" },
  ];
  for (const bad of badProofs) {
    assert.throws(
      () => store.transitionState(row.reportId, {
        expectedStatus: "sending",
        expectedRevision: 1,
        newStatus: "delivered",
        evidence: bad,
      }),
      code("EVIDENCE_REJECTED")
    );
  }

  // sending -> delivered 合法证据
  const proof = deliveryEvidence(row);
  row = store.transitionState(row.reportId, {
    expectedStatus: "sending",
    expectedRevision: 1,
    newStatus: "delivered",
    evidence: proof,
  });
  assert.equal(row.status, "delivered");
  assert.equal(row.revision, 2);
  assert.deepEqual(row.deliveryEvidence, proof);

  // delivered 是终态，不允许任何后续流转
  assert.throws(
    () => store.transitionState(row.reportId, {
      expectedStatus: "delivered",
      expectedRevision: 2,
      newStatus: "sending",
    }),
    code("INVALID_TRANSITION")
  );
  assert.throws(
    () => store.markNeedsReview(row.reportId, {
      expectedStatus: "delivered",
      expectedRevision: 2,
      reviewReason: "conflict",
    }),
    code("INVALID_TRANSITION")
  );
});

test("CAS revision 严格校验，防止并发与 ABA 错乱", t => {
  const store = createWorkgroupReportStore({ agentDir: fixture(t) });
  let row = store.createReport(params());

  // 错误的 expectedRevision 必须报错 CAS_CONFLICT
  assert.throws(
    () => store.transitionState(row.reportId, {
      expectedStatus: "pending",
      expectedRevision: 99,
      newStatus: "sending",
    }),
    code("CAS_CONFLICT")
  );

  // 错误的 expectedStatus
  assert.throws(
    () => store.transitionState(row.reportId, {
      expectedStatus: "sending",
      expectedRevision: 0,
      newStatus: "delivered",
    }),
    code("CAS_CONFLICT")
  );

  // revision 必须是非负安全整数
  assert.throws(
    () => store.transitionState(row.reportId, {
      expectedStatus: "pending",
      expectedRevision: -1,
      newStatus: "sending",
    }),
    code("INVALID_CAS")
  );
});

test("sending 超时或重启后不能自动重发；父会话离线保留 pending；从 needs_review 精确恢复", t => {
  const agentDir = fixture(t);
  const store = createWorkgroupReportStore({ agentDir });
  let row = store.createReport(params());

  // 父会话离线保留 pending：重启后检查
  const fresh1 = createWorkgroupReportStore({ agentDir });
  assert.equal(fresh1.getReport(row.reportId).status, "pending");

  // 转入 sending
  row = fresh1.transitionState(row.reportId, {
    expectedStatus: "pending",
    expectedRevision: 0,
    newStatus: "sending",
  });

  // 模拟重启：重新实例化
  const fresh2 = createWorkgroupReportStore({ agentDir });
  const restartedRow = fresh2.getReport(row.reportId);
  // sending 超时/重启绝不自动重发，依然是 sending
  assert.equal(restartedRow.status, "sending");
  assert.equal(restartedRow.revision, 1);

  // 不能直接跳过 CAS 重新发或转 delivered
  assert.throws(
    () => fresh2.transitionState(row.reportId, {
      expectedStatus: "pending",
      expectedRevision: 0,
      newStatus: "sending",
    }),
    code("CAS_CONFLICT")
  );

  // 超时转 needs_review
  row = fresh2.markNeedsReview(row.reportId, {
    expectedStatus: "sending",
    expectedRevision: 1,
    reviewReason: "timeout",
  });
  assert.equal(row.status, "needs_review");
  assert.equal(row.reviewFrom, "sending");
  assert.equal(row.reviewReason, "timeout");

  // needs_review 绝不能自动恢复到 sending
  assert.throws(
    () => fresh2.recoverNeedsReview(row.reportId, {
      expectedStatus: "needs_review",
      expectedRevision: 2,
      targetStatus: "sending",
    }),
    code("INVALID_RECOVERY")
  );

  // 恢复为 delivered（外部证实送达）
  const proof = deliveryEvidence(row);
  const deliveredRow = fresh2.recoverNeedsReview(row.reportId, {
    expectedStatus: "needs_review",
    expectedRevision: 2,
    targetStatus: "delivered",
    evidence: proof,
  });
  assert.equal(deliveredRow.status, "delivered");
  assert.equal(deliveredRow.revision, 3);
  assert.deepEqual(deliveredRow.deliveryEvidence, proof);
  assert.equal(Object.hasOwn(deliveredRow, "reviewFrom"), false);
});

test("listForMaster 支持按 masterSessionId 严格隔离与过滤", t => {
  const store = createWorkgroupReportStore({ agentDir: fixture(t) });
  const r1 = store.createReport(params({
    turnEntryId: "turn-1",
    masterSessionId: "master-A",
    taskId: "task-100",
    groupCode: "GROUP-1",
  }));
  const r2 = store.createReport(params({
    turnEntryId: "turn-2",
    masterSessionId: "master-A",
    taskId: "task-200",
    groupCode: "GROUP-1",
  }));
  const r3 = store.createReport(params({
    turnEntryId: "turn-3",
    masterSessionId: "master-B",
    taskId: "task-100",
    groupCode: "GROUP-2",
  }));

  const listA = store.listForMaster("master-A");
  assert.equal(listA.length, 2);
  assert.deepEqual(listA.map(r => r.reportId).sort(), [r1.reportId, r2.reportId].sort());

  const listB = store.listForMaster("master-B");
  assert.equal(listB.length, 1);
  assert.equal(listB[0].reportId, r3.reportId);

  // 过滤 taskId
  const filteredTask = store.listForMaster("master-A", { taskId: "task-100" });
  assert.equal(filteredTask.length, 1);
  assert.equal(filteredTask[0].reportId, r1.reportId);

  // 过滤 status
  store.transitionState(r1.reportId, { expectedStatus: "pending", expectedRevision: 0, newStatus: "sending" });
  const filteredStatus = store.listForMaster("master-A", { status: "sending" });
  assert.equal(filteredStatus.length, 1);
  assert.equal(filteredStatus[0].reportId, r1.reportId);
});

test("严格文件系统权限：目录0700、文件0600、临时文件wx原子替换及fsync顺序", t => {
  const agentDir = fixture(t);
  const store = createWorkgroupReportStore({ agentDir });
  const events = [];
  const write = fs.writeFileSync, sync = fs.fsyncSync, rename = fs.renameSync;

  const restore = patchFs(t, {
    writeFileSync: (dest, contents, options) => {
      if (typeof dest === "string" && dest.startsWith(store.storeDir) && dest.endsWith(".tmp")) {
        assert.equal(options.flag, "wx");
        assert.equal(options.mode, 0o600);
        assert.equal(options.flush, true);
        events.push("wx");
      }
      return write(dest, contents, options);
    },
    fsyncSync: fd => {
      events.push(fs.fstatSync(fd).isDirectory() ? "directory-sync" : "file-sync");
      return sync(fd);
    },
    renameSync: (src, dest) => {
      if (dest.includes("record-")) {
        assert.equal(fs.statSync(src).mode & 0o777, 0o600);
        assert.equal(events.at(-1), "file-sync");
        events.push("record-publish");
      }
      return rename(src, dest);
    },
  });

  const row = store.createReport(params());
  assert.ok(events.includes("wx"));
  assert.equal(events[events.indexOf("record-publish") + 1], "directory-sync");

  // 权限检查
  assert.equal(fs.statSync(store.storeDir).mode & 0o777, 0o700);
  for (const name of fs.readdirSync(store.storeDir)) {
    assert.equal(fs.statSync(path.join(store.storeDir, name)).mode & 0o777, 0o600);
  }
  restore();

  // 模拟 rename 失败：原件不受损
  const before = snapshot(store);
  patchFs(t, {
    renameSync: (src, dest) => {
      if (dest.includes("record-")) {
        throw Object.assign(new Error("SYNTHETIC_EIO"), { code: "EIO" });
      }
      return rename(src, dest);
    },
  });
  assert.throws(
    () => store.transitionState(row.reportId, {
      expectedStatus: "pending",
      expectedRevision: 0,
      newStatus: "sending",
    }),
    code("EIO")
  );
  assert.deepEqual(snapshot(store), before);
  assert.deepEqual(store.getReport(row.reportId), row);
});

test("symlink 探测全面拒绝，防止外部符号链接跳出受信边界", t => {
  const agentDir = fixture(t), external = fixture(t);
  const sentinel = path.join(external, "sentinel");
  fs.writeFileSync(sentinel, "SYNTHETIC_EXTERNAL_SENTINEL");

  // agentDir 是 symlink
  const alias = path.join(agentDir, "alias");
  fs.symlinkSync(external, alias);
  assert.throws(() => createWorkgroupReportStore({ agentDir: alias }), code("PATH_REJECTED"));

  // state 是 symlink
  fs.rmdirSync(path.join(agentDir, "state"));
  fs.symlinkSync(path.join(external, "state"), path.join(agentDir, "state"));
  assert.throws(() => createWorkgroupReportStore({ agentDir }), code("PATH_REJECTED"));

  // 恢复 state 目录，测试 storeDir 为 symlink
  fs.unlinkSync(path.join(agentDir, "state"));
  fs.mkdirSync(path.join(agentDir, "state"));
  const taskDir = path.join(agentDir, "state", "workgroup-reports-v1");
  fs.symlinkSync(external, taskDir);
  assert.throws(() => createWorkgroupReportStore({ agentDir }), code("PRIVATE_PATH_REJECTED"));
  fs.unlinkSync(taskDir);

  // 锁目录为 symlink
  const store = createWorkgroupReportStore({ agentDir });
  fs.symlinkSync(external, path.join(store.storeDir, ".agent-state-mutex"));
  assert.throws(() => store.createReport(params()), code("PATH_REJECTED"));
  fs.unlinkSync(path.join(store.storeDir, ".agent-state-mutex"));
});

function runChild(t, script, args = [], ipc = false) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, ...args], {
    cwd: sourceDir,
    env: { ...process.env, NODE_OPTIONS: "" },
    stdio: ["ignore", "pipe", "pipe", ...(ipc ? ["ipc"] : [])],
    timeout: 5000,
  });
  let stderr = "";
  child.stderr.on("data", data => { stderr += data; });
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (exitCode, signal) => resolve({ exitCode, signal, stderr }));
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
  const ready = ipc ? new Promise((resolve, reject) => {
    child.once("message", message => message === "ready" ? resolve() : reject(new Error("BAD_WORKER_MESSAGE")));
    child.once("exit", () => reject(new Error("WORKER_EXIT_BEFORE_READY")));
  }) : Promise.resolve();
  return { child, done, ready };
}

const raceTransitionScript = `
import { createWorkgroupReportStore } from ${JSON.stringify(moduleUrl)};
const [agentDir, reportId] = process.argv.slice(1);
const store = createWorkgroupReportStore({agentDir});
process.send('ready');
process.once('message', async () => {
  const until = Date.now() + 2000;
  while (Date.now() < until) {
    try {
      store.transitionState(reportId, { expectedStatus: 'pending', expectedRevision: 0, newStatus: 'sending' });
      process.exit(0);
    } catch (error) {
      if (error.code === 'LOCK_BUSY') {
        await new Promise(r => setTimeout(r, 5));
        continue;
      }
      process.exit(error.code === 'CAS_CONFLICT' ? 42 : 99);
    }
  }
  process.exit(98);
});`;

test("双进程真实竞争 transitionState：一个成功(0)，另一个明确CAS冲突(42)", { timeout: 8000 }, async t => {
  const agentDir = fixture(t);
  const store = createWorkgroupReportStore({ agentDir });
  const row = store.createReport(params());

  const workers = [0, 1].map(() =>
    runChild(t, raceTransitionScript, [agentDir, row.reportId], true)
  );
  await Promise.all(workers.map(w => w.ready));
  workers.forEach(w => w.child.send("go"));
  const results = await Promise.all(workers.map(w => w.done));

  assert.deepEqual(results.map(r => r.exitCode).sort((a, b) => a - b), [0, 42]);
  const finalRow = store.getReport(row.reportId);
  assert.equal(finalRow.status, "sending");
  assert.equal(finalRow.revision, 1);
});

const raceConflictCreateScript = `
import { createWorkgroupReportStore } from ${JSON.stringify(moduleUrl)};
const [agentDir, inputStr] = process.argv.slice(1);
const store = createWorkgroupReportStore({agentDir});
process.send('ready');
process.once('message', async () => {
  const until = Date.now() + 2000;
  while (Date.now() < until) {
    try {
      store.createReport(JSON.parse(inputStr));
      process.exit(0);
    } catch (error) {
      if (error.code === 'LOCK_BUSY') {
        await new Promise(r => setTimeout(r, 5));
        continue;
      }
      process.exit(error.code === 'REPORT_CONFLICT' ? 42 : 99);
    }
  }
  process.exit(98);
});`;

test("双进程真实竞争创建同一 reportId 但不同 outcome：一个成功(0)，另一个明确报告冲突(42)", { timeout: 8000 }, async t => {
  const agentDir = fixture(t);
  const base = params();
  const inputA = JSON.stringify({ ...base, outcome: "settled" });
  const inputB = JSON.stringify({ ...base, outcome: "failed" });

  const workers = [
    runChild(t, raceConflictCreateScript, [agentDir, inputA], true),
    runChild(t, raceConflictCreateScript, [agentDir, inputB], true),
  ];
  await Promise.all(workers.map(w => w.ready));
  workers.forEach(w => w.child.send("go"));
  const results = await Promise.all(workers.map(w => w.done));

  assert.deepEqual(results.map(r => r.exitCode).sort((a, b) => a - b), [0, 42]);
  const store = createWorkgroupReportStore({ agentDir });
  const list = store.listReports();
  assert.equal(list.length, 1);
  assert.ok(["settled", "failed"].includes(list[0].outcome));
});
