import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CollaborationStore,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_HANDOFF_TTL_MS,
  MIN_LEASE_TTL_MS,
  MAX_LEASE_TTL_MS,
  normalizeResourceKey,
  parseResourceKey,
} from "./collaboration-store.ts";

test("normalizeResourceKey & parseResourceKey: strict scopes and directory traversal protection", () => {
  const cwd = "/workspace/project-a";
  const projKey = normalizeResourceKey("src_addon", "project", cwd);
  assert.equal(projKey, "proj:/workspace/project-a#src_addon");

  const parsedProj = parseResourceKey(projKey);
  assert.equal(parsedProj.scope, "project");
  assert.equal(parsedProj.cwd, "/workspace/project-a");
  assert.equal(parsedProj.label, "src_addon");

  const instKey = normalizeResourceKey("gpu_device_0", "instance");
  assert.equal(instKey, "inst:#gpu_device_0");

  const parsedInst = parseResourceKey(instKey);
  assert.equal(parsedInst.scope, "instance");
  assert.equal(parsedInst.label, "gpu_device_0");

  // Rejections
  assert.throws(() => normalizeResourceKey("../bad", "project", cwd), /路径穿越/);
  assert.throws(() => normalizeResourceKey(":bad", "project", cwd), /非法前缀/);
  assert.throws(() => normalizeResourceKey(".bad", "project", cwd), /非法前缀/);
  assert.throws(() => normalizeResourceKey("", "project", cwd), /长度必须在/);
  assert.throws(() => normalizeResourceKey("a".repeat(65), "project", cwd), /长度必须在/);
  assert.throws(() => normalizeResourceKey("hello", "project", undefined), /有效的工作目录/);
});

test("CollaborationStore: fail-closed on corrupt store state", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-corrupt-"));
  const stateFile = path.join(tmpDir, "locks.json");
  fs.writeFileSync(stateFile, "{ broken json content");

  const store = new CollaborationStore({ stateFile });
  assert.throws(() => store.readState(), /fail-closed/);

  // Even acquire must fail closed and not overwrite broken state
  assert.rejects(
    () =>
      store.acquire({
        sessionId: "sess-1",
        ownerPid: process.pid,
        resources: ["res1"],
        scope: "instance",
      }),
    /fail-closed/,
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("CollaborationStore: atomic grant, idempotent re-acquire, and strict release tokens", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-grant-"));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  // 1. Initial acquire of 2 resources
  const res1 = await store.acquire({
    sessionId: "sess-1",
    sessionName: "任务会话 A",
    ownerPid: 1001,
    scope: "instance",
    resources: ["lock_source", "lock_test"],
  });

  assert.equal(res1.status, "acquired");
  assert.ok(res1.token);
  assert.equal(res1.generation, 2);
  assert.deepEqual(res1.resources, ["inst:#lock_source", "inst:#lock_test"]);

  // 2. Idempotent acquire by same session returns same token & generation
  const resIdempotent = await store.acquire({
    sessionId: "sess-1",
    ownerPid: 1001,
    scope: "instance",
    resources: ["lock_source", "lock_test"],
  });
  assert.equal(resIdempotent.status, "acquired");
  assert.equal(resIdempotent.token, res1.token);
  assert.equal(resIdempotent.generation, res1.generation);

  // 3. Release with invalid token is rejected
  await assert.rejects(
    () =>
      store.release({
        sessionId: "sess-1",
        token: "wrong-token",
        generation: res1.generation,
      }),
    /token\/generation mismatch/,
  );

  // 4. Release with stale generation is rejected
  await assert.rejects(
    () =>
      store.release({
        sessionId: "sess-1",
        token: res1.token,
        generation: 9999,
      }),
    /token\/generation mismatch/,
  );

  // 5. Successful release
  const rel = await store.release({
    sessionId: "sess-1",
    token: res1.token,
    generation: res1.generation,
  });
  assert.equal(rel.status, "released");
  assert.equal(rel.freedResources.length, 2);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("CollaborationStore: hold-and-wait deadlock prevention", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-deadlock-"));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  // Session 1 holds Resource A
  await store.acquire({
    sessionId: "sess-1",
    ownerPid: 1001,
    scope: "instance",
    resources: ["res_a"],
  });

  // Session 2 holds Resource B
  await store.acquire({
    sessionId: "sess-2",
    ownerPid: 1002,
    scope: "instance",
    resources: ["res_b"],
  });

  // Session 1 tries to acquire Resource B (currently held by Session 2).
  // Because Session 1 already holds Resource A and would have to wait,
  // hold-and-wait is strictly refused!
  await assert.rejects(
    () =>
      store.acquire({
        sessionId: "sess-1",
        ownerPid: 1001,
        scope: "instance",
        resources: ["res_b"],
      }),
    /拒绝保持并等待\(hold-and-wait\)/,
  );

  // Check that Session 1 still safely holds Resource A
  const state = store.readState();
  assert.equal(state.resources["inst:#res_a"]?.status, "held");
  assert.equal(state.resources["inst:#res_a"]?.owner?.sessionId, "sess-1");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("CollaborationStore: FIFO queuing, handoff scheduling, and consumer ack", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-fifo-"));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  // 1. Session 1 acquires lock
  const g1 = await store.acquire({
    sessionId: "sess-1",
    sessionName: "第一任务",
    ownerPid: 101,
    scope: "instance",
    resources: ["deploy_lock"],
  });
  assert.equal(g1.status, "acquired");

  // 2. Session 2 queues for deploy_lock with resumeTask
  const q2 = await store.acquire({
    sessionId: "sess-2",
    sessionName: "第二任务",
    ownerPid: 102,
    scope: "instance",
    resources: ["deploy_lock"],
    resumeTask: "部署完成后执行阶段验收",
  });
  assert.equal(q2.status, "queued");
  assert.equal(q2.position, 1);

  // 3. Session 3 queues for deploy_lock
  const q3 = await store.acquire({
    sessionId: "sess-3",
    sessionName: "第三任务",
    ownerPid: 103,
    scope: "instance",
    resources: ["deploy_lock"],
  });
  assert.equal(q3.status, "queued");
  assert.equal(q3.position, 2);

  // 4. Session 1 releases deploy_lock
  const rel1 = await store.release({
    sessionId: "sess-1",
    token: g1.token,
    generation: g1.generation,
  });

  assert.equal(rel1.status, "released");
  assert.ok(rel1.handoff);
  assert.equal(rel1.handoff.targetSessionId, "sess-2");
  assert.equal(rel1.handoff.resumeTask, "部署完成后执行阶段验收");
  assert.ok(rel1.handoff.token);

  // Check state: deploy_lock is in "handoff" state
  let state = store.readState();
  assert.equal(state.resources["inst:#deploy_lock"]?.status, "handoff");
  assert.equal(state.resources["inst:#deploy_lock"]?.handoff?.targetSessionId, "sess-2");

  // 5. Session 2 acks handoff
  const acked = await store.ackHandoff({
    sessionId: "sess-2",
    handoffId: rel1.handoff.handoffId,
    token: rel1.handoff.token,
  });
  assert.equal(acked, true);

  state = store.readState();
  assert.equal(state.resources["inst:#deploy_lock"]?.status, "held");
  assert.equal(state.resources["inst:#deploy_lock"]?.owner?.sessionId, "sess-2");
  assert.ok(state.consumedHandoffIds.includes(rel1.handoff.handoffId));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("CollaborationStore: queue cancellation and handoff rescheduling", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-cancel-"));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  const g1 = await store.acquire({
    sessionId: "sess-1",
    ownerPid: 101,
    scope: "instance",
    resources: ["shared_res"],
  });

  const q2 = await store.acquire({
    sessionId: "sess-2",
    ownerPid: 102,
    scope: "instance",
    resources: ["shared_res"],
  });

  const q3 = await store.acquire({
    sessionId: "sess-3",
    ownerPid: 103,
    scope: "instance",
    resources: ["shared_res"],
  });

  // Cancel sess-2
  const c2 = await store.cancel({ sessionId: "sess-2" });
  assert.equal(c2.cancelledCount, 1);

  // Release sess-1: should handoff directly to sess-3
  const rel1 = await store.release({
    sessionId: "sess-1",
    token: g1.token,
    generation: g1.generation,
  });
  assert.ok(rel1.handoff);
  assert.equal(rel1.handoff.targetSessionId, "sess-3");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("CollaborationStore: getPublicStatus UI contract masking", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-public-"));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  await store.acquire({
    sessionId: "sess-secret-1234",
    sessionName: "Odoo 升级与测试",
    ownerPid: 101,
    scope: "project",
    cwd: "/workspace/odoo",
    resources: ["addon_pos"],
  });

  await store.acquire({
    sessionId: "sess-waiter-5678",
    ownerPid: 102,
    scope: "project",
    cwd: "/workspace/odoo",
    resources: ["addon_pos"],
    reason: "等待前序测试完成",
    resumeTask: "继续执行报表验证",
  });

  const status = store.getPublicStatus("Agent Web Plus (30141)");
  assert.equal(status.instanceLabel, "Agent Web Plus (30141)");
  assert.equal(status.capabilities.piAutoResume, true);
  assert.equal(status.capabilities.codexAutoResume, false);
  assert.equal(status.capabilities.scope, "instance");
  assert.equal(status.capabilities.enforcement, "cooperative");

  assert.equal(status.resources.length, 1);
  const r = status.resources[0];
  assert.equal(r.label, "addon_pos");
  assert.equal(r.status, "held");
  assert.equal(r.owner.title, "Odoo 升级与测试");
  // Ensure no internal token or sessionId is leaked
  assert.equal(r.owner.token, undefined);
  assert.equal(r.owner.sessionId, undefined);

  assert.equal(r.queue.length, 1);
  const q = r.queue[0];
  assert.equal(q.title, "未命名会话（标题尚未生成）"); // fallback because sessionName was undefined
  assert.equal(q.reason, "等待前序测试完成");
  assert.equal(q.resumeTask, "继续执行报表验证");
  assert.equal(q.sessionId, undefined);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("REPRO RED: ackHandoff preserves generation so target session can release with received token & generation", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-ackgen-"));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  const g1 = await store.acquire({
    sessionId: "sess-1",
    ownerPid: 101,
    scope: "instance",
    resources: ["res_gen_test"],
  });

  await store.acquire({
    sessionId: "sess-2",
    ownerPid: 102,
    scope: "instance",
    resources: ["res_gen_test"],
    resumeTask: "继续任务",
  });

  const rel = await store.release({
    sessionId: "sess-1",
    token: g1.token,
    generation: g1.generation,
  });

  const handoff = rel.handoff;
  assert.ok(handoff);
  const receivedToken = handoff.token;
  const receivedGeneration = handoff.generation;

  const ackOk = await store.ackHandoff({
    sessionId: "sess-2",
    handoffId: handoff.handoffId,
    token: receivedToken,
  });
  assert.equal(ackOk, true);

  // In broken code, ackHandoff bumped generation, so receivedGeneration will fail with mismatch
  const rel2 = await store.release({
    sessionId: "sess-2",
    token: receivedToken,
    generation: receivedGeneration,
  });
  assert.equal(rel2.status, "released");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("REPRO RED: FIFO intersecting requests cannot barge in, non-intersecting can grant in parallel", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-fifo-"));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  // sess-0 holds R1, sess-hold holds R9
  const g0 = await store.acquire({
    sessionId: "sess-0",
    ownerPid: 100,
    scope: "instance",
    resources: ["R1"],
  });
  const gHold = await store.acquire({
    sessionId: "sess-hold",
    ownerPid: 105,
    scope: "instance",
    resources: ["R9"],
  });

  // sess-2 (EARLIER) queues for [R1, R2]
  await store.acquire({
    sessionId: "sess-2",
    ownerPid: 102,
    scope: "instance",
    resources: ["R1", "R2"],
  });

  // sess-3 (LATER) queues for [R2, R9] (intersects with sess-2 on R2!)
  await store.acquire({
    sessionId: "sess-3",
    ownerPid: 103,
    scope: "instance",
    resources: ["R2", "R9"],
  });

  // sess-4 (DISJOINT) queues for [R4] (completely disjoint)
  await store.acquire({
    sessionId: "sess-4",
    ownerPid: 104,
    scope: "instance",
    resources: ["R4"],
  });

  // Now sess-hold releases R9!
  // In broken code: scheduleNextQueueEntry skips sess-2 (because R1 is busy) and grants [R2, R9] to sess-3!
  // In correct code: sess-3 MUST NOT be granted because earlier sess-2 is waiting on intersecting R2!
  // Meanwhile, disjoint sess-4 [R4] SHOULD be granted!
  const relHold = await store.release({
    sessionId: "sess-hold",
    token: gHold.token,
    generation: gHold.generation,
  });

  // Check state: sess-3 must NOT be handoff!
  const stateAfterRelease = store.readState();
  assert.notEqual(
    stateAfterRelease.resources["inst:#R2"]?.status,
    "handoff",
    "sess-3 must NOT jump the queue to take intersecting R2 while sess-2 is waiting",
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("REPRO RED: cancelling queue head immediately reschedules blocked intersecting waiter", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-cancelhead-"));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  // sess-0 holds R1
  await store.acquire({
    sessionId: "sess-0",
    ownerPid: 100,
    scope: "instance",
    resources: ["R1"],
  });

  // sess-2 queues for [R1, R2] (head of queue)
  const q2 = await store.acquire({
    sessionId: "sess-2",
    ownerPid: 102,
    scope: "instance",
    resources: ["R1", "R2"],
  });

  // sess-3 queues for [R2] (blocked because intersecting with head sess-2)
  await store.acquire({
    sessionId: "sess-3",
    ownerPid: 103,
    scope: "instance",
    resources: ["R2"],
  });

  // Cancel sess-2 (the head)
  const cancelRes = await store.cancel({ sessionId: "sess-2", queueId: q2.queueId });
  assert.equal(cancelRes.cancelledCount, 1);

  // In broken code, cancel does NOT reschedule if it wasn't a handoff!
  // In correct code, cancelling queue head MUST reschedule and grant R2 to sess-3!
  assert.ok(cancelRes.rescheduledHandoff, "Cancelling queue head must reschedule blocked waiter");
  assert.equal(cancelRes.rescheduledHandoff?.targetSessionId, "sess-3");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("REPRO RED: normalizeResourceKey canonicalizes cwd eliminating symlink aliases", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-symlink-"));
  const realDir = path.join(tmpDir, "real_project");
  const symlinkDir = path.join(tmpDir, "symlink_project");
  fs.mkdirSync(realDir, { recursive: true });
  fs.symlinkSync(realDir, symlinkDir, "dir");

  const keyReal = normalizeResourceKey("mod_pos", "project", realDir);
  const keySym = normalizeResourceKey("mod_pos", "project", symlinkDir);

  assert.equal(keySym, keyReal, "Symlink project cwd must produce identical canonical key as realpath");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("REPRO RED: partial held group expansion and partial release are strictly rejected", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-partial-"));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  const g1 = await store.acquire({
    sessionId: "sess-1",
    ownerPid: 101,
    scope: "instance",
    resources: ["res_a", "res_b"],
  });

  // Attempt partial release (passing only one resource)
  await assert.rejects(
    () =>
      store.release({
        sessionId: "sess-1",
        token: g1.token,
        generation: g1.generation,
        resources: ["res_a"], // only one of two!
      }),
    /与获授资源组不一致|严禁部分释放/,
  );

  // Attempt expanding held lock
  await assert.rejects(
    () =>
      store.acquire({
        sessionId: "sess-1",
        ownerPid: 101,
        scope: "instance",
        resources: ["res_a", "res_b", "res_c"],
      }),
    /拒绝保持并等待|严禁扩组/,
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("CollaborationStore: strict schema validation, 2MiB size limit, and corrupt status rejection", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-schema-"));

  // 1. Over 2MiB file size
  const bigFile = path.join(tmpDir, "big_locks.json");
  const bigBuffer = Buffer.alloc(2 * 1024 * 1024 + 10, " ");
  fs.writeFileSync(bigFile, bigBuffer);
  const storeBig = new CollaborationStore({ stateFile: bigFile });
  assert.throws(() => storeBig.readState(), /超过2MiB上限/);

  // 2. Corrupt resources as array instead of object
  const badArrFile = path.join(tmpDir, "bad_arr.json");
  fs.writeFileSync(
    badArrFile,
    JSON.stringify({
      version: 1,
      generation: 1,
      resources: [],
      consumedHandoffIds: [],
      updatedAt: new Date().toISOString(),
    }),
  );
  const storeArr = new CollaborationStore({ stateFile: badArrFile });
  assert.throws(() => storeArr.readState(), /fail-closed/);

  // 3. Bad resource status undefined but owner attached
  const badStatusFile = path.join(tmpDir, "bad_status.json");
  fs.writeFileSync(
    badStatusFile,
    JSON.stringify({
      version: 1,
      generation: 1,
      resources: {
        "inst:#bad_res": {
          key: "inst:#bad_res",
          label: "bad_res",
          scope: "instance",
          queue: [],
          owner: { sessionId: "bad", token: "tok", generation: 1, acquiredAt: "", ownerPid: 1 },
        },
      },
      consumedHandoffIds: [],
      updatedAt: new Date().toISOString(),
    }),
  );
  const storeStatus = new CollaborationStore({ stateFile: badStatusFile });
  assert.throws(() => storeStatus.readState(), /fail-closed/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("CollaborationStore: lease TTL defaults, bounds clamping, and legacy v1 state fallback expiry", async (t) => {
  assert.equal(DEFAULT_LEASE_TTL_MS, 15 * 60 * 1000);
  assert.equal(DEFAULT_HANDOFF_TTL_MS, 10 * 60 * 1000);
  assert.equal(MIN_LEASE_TTL_MS, 5_000);
  assert.equal(MAX_LEASE_TTL_MS, 4 * 60 * 60 * 1000);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-ttl-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  // Acquire with sub-min TTL -> clamped to MIN_LEASE_TTL_MS
  const beforeMs = Date.now();
  const g1 = await store.acquire({
    sessionId: "sess-clamp-min",
    ownerPid: process.pid,
    scope: "instance",
    resources: ["res_min"],
    leaseTtlMs: 500,
  });
  assert.equal(g1.status, "acquired");
  assert.equal(g1.autoReleaseOnIdle, true);
  const s1 = store.readState().resources["inst:#res_min"]?.owner;
  assert.ok(s1?.expiresAt);
  assert.ok(s1?.lastHeartbeatAt);
  assert.equal(s1?.autoReleaseOnIdle, true);
  const ttlApplied = Date.parse(s1.expiresAt) - Date.parse(s1.acquiredAt);
  assert.equal(ttlApplied, MIN_LEASE_TTL_MS);

  // Release and acquire with over-max TTL -> clamped to MAX_LEASE_TTL_MS
  await store.release({ sessionId: "sess-clamp-min", token: g1.token, generation: g1.generation });
  const g2 = await store.acquire({
    sessionId: "sess-clamp-max",
    ownerPid: process.pid,
    scope: "instance",
    resources: ["res_max"],
    leaseTtlMs: MAX_LEASE_TTL_MS * 10,
    autoReleaseOnIdle: false,
  });
  assert.equal(g2.autoReleaseOnIdle, false);
  const s2 = store.readState().resources["inst:#res_max"]?.owner;
  assert.equal(Date.parse(s2.expiresAt) - Date.parse(s2.acquiredAt), MAX_LEASE_TTL_MS);
  assert.ok(Date.parse(s2.acquiredAt) >= beforeMs - 1000);

  // Legacy v1 state without expiresAt remains valid, but uses acquiredAt/createdAt + default TTL
  const legacyFile = path.join(tmpDir, "legacy.json");
  fs.writeFileSync(
    legacyFile,
    JSON.stringify({
      version: 1,
      generation: 3,
      nextSequence: 1,
      resources: {
        "inst:#legacy_res": {
          key: "inst:#legacy_res",
          label: "legacy_res",
          scope: "instance",
          status: "held",
          owner: {
            sessionId: "legacy-sess",
            sessionName: "旧版锁",
            token: "legacy-tok",
            generation: 3,
            acquiredAt: "2025-01-01T00:00:00.000Z",
            ownerPid: 999,
          },
          queue: [],
        },
        "inst:#legacy_handoff": {
          key: "inst:#legacy_handoff",
          label: "legacy_handoff",
          scope: "instance",
          status: "handoff",
          handoff: {
            handoffId: "legacy-handoff-1",
            targetSessionId: "legacy-target",
            token: "legacy-htok",
            generation: 3,
            createdAt: "2025-01-01T00:00:00.000Z",
            ownerPid: 999,
            resources: ["inst:#legacy_handoff"],
          },
          queue: [],
        },
      },
      consumedHandoffIds: [],
      updatedAt: "2025-01-01T00:00:00.000Z",
    }),
  );
  const legacyStore = new CollaborationStore({ stateFile: legacyFile });
  const reapedLegacy = await legacyStore.reapExpired(Date.now());
  assert.deepEqual(reapedLegacy.reapedResources, ["inst:#legacy_handoff", "inst:#legacy_res"]);
  const legacyAfter = legacyStore.readState();
  assert.equal(legacyAfter.resources["inst:#legacy_res"]?.status, undefined);
  assert.equal(legacyAfter.resources["inst:#legacy_handoff"]?.status, undefined);

  // A fresh legacy lock without expiresAt must survive until its fallback TTL elapses.
  const recentLegacyFile = path.join(tmpDir, "legacy-recent.json");
  const recentLegacyAt = new Date().toISOString();
  fs.writeFileSync(
    recentLegacyFile,
    JSON.stringify({
      version: 1,
      generation: 3,
      nextSequence: 1,
      resources: {
        "inst:#legacy_recent": {
          key: "inst:#legacy_recent",
          label: "legacy_recent",
          scope: "instance",
          status: "held",
          owner: {
            sessionId: "legacy-recent-sess",
            token: "legacy-recent-tok",
            generation: 3,
            acquiredAt: recentLegacyAt,
            ownerPid: 999,
          },
          queue: [],
        },
      },
      consumedHandoffIds: [],
      updatedAt: recentLegacyAt,
    }),
  );
  const recentLegacyStore = new CollaborationStore({ stateFile: recentLegacyFile });
  assert.deepEqual((await recentLegacyStore.reapExpired(Date.now())).reapedResources, []);
  assert.equal(recentLegacyStore.readState().resources["inst:#legacy_recent"]?.status, "held");
  const expiredLater = await recentLegacyStore.reapExpired(Date.now() + DEFAULT_LEASE_TTL_MS + 1000);
  assert.deepEqual(expiredLater.reapedResources, ["inst:#legacy_recent"]);
});

test("CollaborationStore: expired held group and expired handoff auto-reap & wake FIFO waiters", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-reap-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  // Session 1 holds atomic group [r1, r2]
  const g1 = await store.acquire({
    sessionId: "sess-1",
    sessionName: "持有者1",
    ownerPid: process.pid,
    scope: "instance",
    resources: ["r1", "r2"],
    leaseTtlMs: 10_000,
  });

  // Session 2 and Session 3 queue
  await store.acquire({
    sessionId: "sess-2",
    sessionName: "排队者2",
    ownerPid: process.pid,
    scope: "instance",
    resources: ["r1", "r2"],
    resumeTask: "接力任务2",
  });
  await store.acquire({
    sessionId: "sess-3",
    sessionName: "排队者3",
    ownerPid: process.pid,
    scope: "instance",
    resources: ["r2"],
    resumeTask: "接力任务3",
  });

  const heldExp = Date.parse(store.readState().resources["inst:#r1"].owner.expiresAt);
  // Before expiry: nothing reaped
  const notExpired = await store.reapExpired(heldExp - 1);
  assert.equal(notExpired.reapedResources.length, 0);

  // At expiry: entire atomic group [r1, r2] reaped and handed off to sess-2
  const reaped1 = await store.reapExpired(heldExp);
  assert.deepEqual(reaped1.reapedResources, ["inst:#r1", "inst:#r2"]);
  assert.equal(reaped1.handoffs.length, 1);
  assert.equal(reaped1.handoffs[0].targetSessionId, "sess-2");
  assert.ok(reaped1.handoffs[0].expiresAt);

  // Stale owner cannot release or renew after reap
  await assert.rejects(
    () => store.release({ sessionId: "sess-1", token: g1.token, generation: g1.generation }),
    /token\/generation mismatch/,
  );
  await assert.rejects(
    () => store.renew({ sessionId: "sess-1", token: g1.token, generation: g1.generation }),
    /renew failed/,
  );

  // Now expire the unclaimed handoff to sess-2 -> should auto-handoff to sess-3!
  const handoffExp = Date.parse(reaped1.handoffs[0].expiresAt);
  const reaped2 = await store.reapExpired(handoffExp);
  assert.deepEqual(reaped2.reapedResources, ["inst:#r1", "inst:#r2"]);
  assert.equal(reaped2.handoffs.length, 1);
  assert.equal(reaped2.handoffs[0].targetSessionId, "sess-3");

  const st = store.readState();
  assert.equal(st.resources["inst:#r1"]?.status, undefined);
  assert.equal(st.resources["inst:#r2"]?.status, "handoff");
  assert.equal(st.resources["inst:#r2"]?.handoff?.targetSessionId, "sess-3");
});

test("CollaborationStore: renew extends expiresAt & lastHeartbeatAt, rejects stale credentials or partial resources", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-renew-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  const g = await store.acquire({
    sessionId: "sess-renew",
    ownerPid: process.pid,
    scope: "instance",
    resources: ["ra", "rb"],
    leaseTtlMs: 6_000,
  });

  const before = store.readState().resources["inst:#ra"].owner;
  await new Promise((r) => setTimeout(r, 20));

  const renewed = await store.renew({
    sessionId: "sess-renew",
    token: g.token,
    generation: g.generation,
    leaseTtlMs: 30_000,
  });
  assert.equal(renewed.status, "renewed");
  assert.equal(renewed.token, g.token);
  assert.equal(renewed.generation, g.generation);
  assert.deepEqual(renewed.resources, ["inst:#ra", "inst:#rb"]);
  assert.ok(Date.parse(renewed.expiresAt) > Date.parse(before.expiresAt));
  assert.ok(Date.parse(renewed.lastHeartbeatAt) >= Date.parse(before.lastHeartbeatAt));

  // Wrong token / generation / partial resources fail
  await assert.rejects(() => store.renew({ sessionId: "sess-renew", token: "bad" }), /token mismatch/);
  await assert.rejects(() => store.renew({ sessionId: "sess-renew", generation: 9999 }), /generation mismatch/);
  await assert.rejects(
    () => store.renew({ sessionId: "sess-renew", resources: ["ra"] }),
    /严禁部分续租/,
  );
});

test("CollaborationStore: releaseBySession (onlyIfAutoRelease) & forceRelease atomic group + generation bump", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-force-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  // 1. autoReleaseOnIdle: false is skipped by releaseBySession({ onlyIfAutoRelease: true })
  const gNoAuto = await store.acquire({
    sessionId: "sess-noauto",
    sessionName: "手动持久锁",
    ownerPid: process.pid,
    scope: "instance",
    resources: ["r_keep"],
    autoReleaseOnIdle: false,
  });
  const skipped = await store.releaseBySession({ sessionId: "sess-noauto", onlyIfAutoRelease: true });
  assert.equal(skipped.releasedCount, 0);
  assert.equal(store.readState().resources["inst:#r_keep"]?.status, "held");

  // Force release without onlyIfAutoRelease (via releaseBySession onlyIfAutoRelease: false)
  const forcedBySess = await store.releaseBySession({ sessionId: "sess-noauto", onlyIfAutoRelease: false });
  assert.equal(forcedBySess.releasedCount, 1);
  assert.deepEqual(forcedBySess.freedResources, ["inst:#r_keep"]);
  assert.ok(gNoAuto.token);

  // 2. forceRelease atomically frees entire held group, bumps generation, prevents old token reuse, wakes waiter
  const g1 = await store.acquire({
    sessionId: "sess-hold",
    sessionName: "卡住的部署任务",
    ownerPid: process.pid,
    scope: "instance",
    resources: ["src_lock", "deploy_lock"],
  });
  await store.acquire({
    sessionId: "sess-wait",
    sessionName: "排队任务",
    ownerPid: process.pid,
    scope: "instance",
    resources: ["deploy_lock"],
    resumeTask: "继续部署",
  });

  const prevGen = store.readState().generation;
  const forced = await store.forceRelease({ resourceKey: "inst:#src_lock", reason: "operator_unlock" });
  assert.equal(forced.status, "released");
  assert.deepEqual(forced.freedResources, ["inst:#deploy_lock", "inst:#src_lock"]);
  assert.equal(forced.previousOwnerTitle, "卡住的部署任务");
  assert.ok(forced.handoff);
  assert.equal(forced.handoff.targetSessionId, "sess-wait");
  assert.ok(store.readState().generation > prevGen);

  // Old token/generation cannot be reused
  await assert.rejects(
    () => store.release({ sessionId: "sess-hold", token: g1.token, generation: g1.generation }),
    /token\/generation mismatch/,
  );

  // Idle or unknown resourceKey does not crash
  const idleRes = await store.forceRelease({ resourceKey: "inst:#nonexistent" });
  assert.deepEqual(idleRes.freedResources, []);
});

test("CollaborationStore: getPublicStatus projects lease metadata & active status with zero secret leakage", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-store-publease-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const stateFile = path.join(tmpDir, "locks.json");
  const store = new CollaborationStore({ stateFile });

  const g = await store.acquire({
    sessionId: "secret-sid-uuid-9999",
    sessionName: "租约公开视图测试",
    ownerPid: 54321,
    scope: "instance",
    resources: ["pub_lease_res"],
    leaseTtlMs: 30_000,
    autoReleaseOnIdle: true,
  });
  const q = await store.acquire({
    sessionId: "secret-waiter-8888",
    sessionName: "等待方",
    ownerPid: 54322,
    scope: "instance",
    resources: ["pub_lease_res"],
    resumeTask: "等待接力",
  });

  const ownerObj = store.readState().resources["inst:#pub_lease_res"].owner;
  const acqMs = Date.parse(ownerObj.acquiredAt);

  const pubLive = store.getPublicStatus("Agent Web Plus", {
    nowMs: acqMs + 10_000,
    isSessionActive: (sid) => sid === "secret-sid-uuid-9999",
  });
  assert.equal(pubLive.resources.length, 1);
  const item = pubLive.resources[0];
  assert.equal(item.acquiredAt, ownerObj.acquiredAt);
  assert.equal(item.expiresAt, ownerObj.expiresAt);
  assert.equal(item.lastHeartbeatAt, ownerObj.lastHeartbeatAt);
  assert.equal(item.remainingSeconds, 20);
  assert.equal(item.autoReleaseOnIdle, true);
  assert.equal(item.ownerActive, true);
  assert.equal(item.expired, false);

  // Read-only view when expired shows expired: true, remainingSeconds: 0
  const pubExpired = store.getPublicStatus("Agent Web Plus", {
    nowMs: Date.parse(ownerObj.expiresAt) + 1000,
    isSessionActive: () => false,
  });
  assert.equal(pubExpired.resources[0].expired, true);
  assert.equal(pubExpired.resources[0].remainingSeconds, 0);
  assert.equal(pubExpired.resources[0].ownerActive, false);

  // Strict zero-leakage check
  const serialized = JSON.stringify(pubLive);
  assert.ok(!serialized.includes("secret-sid-uuid-9999"));
  assert.ok(!serialized.includes("secret-waiter-8888"));
  assert.ok(!serialized.includes(g.token));
  assert.ok(!serialized.includes(q.queueId));
  assert.ok(!serialized.includes("54321"));
  assert.ok(!serialized.includes('"token"'));
  assert.ok(!serialized.includes('"generation"'));
  assert.ok(!serialized.includes('"sessionId"'));
  assert.ok(!serialized.includes('"ownerPid"'));
  assert.ok(!serialized.includes('"handoffId"'));
  assert.ok(!serialized.includes('"queueId"'));
});
