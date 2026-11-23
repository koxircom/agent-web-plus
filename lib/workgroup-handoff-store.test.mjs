import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { createWorkgroupHandoffStore, HANDOFF_LIMITS } from "./workgroup-handoff-store.ts";
import mutex from "./agent-state-mutex.cjs";

const moduleUrl = new URL("./workgroup-handoff-store.ts", import.meta.url).href;
const sourceDir = "/workspace/work";
const sha = value => createHash("sha256").update(value).digest("hex");
const code = expected => error => error?.code === expected;
function fixture(t) {
  const agentDir = fs.mkdtempSync("/workspace/work/tmp/handoff-v1-synthetic-");
  fs.chmodSync(agentDir, 0o700);
  fs.mkdirSync(path.join(agentDir, "state"), { mode: 0o700 });
  fs.chmodSync(path.join(agentDir, "state"), 0o700);
  t.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));
  return agentDir;
}
function params(overrides = {}) {
  return {
    operationId: "operation-1", sourceSessionId: "source-session", sourceRequestId: "source-request",
    targetSessionId: "target-session", targetRequestId: "target-request-1", requestIdentity: "original-request-1",
    payload: { text: "  合成全文\r\n\u0000😀e\u0301\nEND  ", images: [
      { name: "synthetic-a.png", mimeType: "image/png", data: Buffer.from([0, 1, 255, 3]).toString("base64") },
      { mimeType: "image/jpeg", data: Buffer.from("SYNTHETIC_IMAGE_B").toString("base64") },
    ] },
    ...overrides,
  };
}
const sourceProof = row => ({ kind: "source_handoff", sessionId: row.sourceSessionId,
  requestId: row.sourceRequestId, status: "handoff", queueAbsent: true, payloadHash: row.payloadHash });
const targetProof = (row, status = "accepted") => ({ kind: "target_delivered", sessionId: row.targetSessionId,
  requestId: row.targetRequestId, status, payloadHash: row.payloadHash });
function step(store, row, newState, proof) {
  return store.transitionState(row.operationId, { expectedState: row.state, expectedRevision: row.revision,
    newState, ...(proof === undefined ? {} : { proof }) });
}
function review(store, row, reviewReason = "unknown") {
  return store.markNeedsReview(row.operationId, { expectedState: row.state, expectedRevision: row.revision, reviewReason });
}
function toDelivering(store, row) {
  row = step(store, row, "parking");
  row = step(store, row, "parked", sourceProof(row));
  return step(store, row, "delivering");
}
function file(store, kind, operationId = "operation-1") {
  return path.join(store.storeDir, `${kind}-${sha(operationId)}.json`);
}
function snapshot(store) {
  return fs.readdirSync(store.storeDir).sort().map(name => [name, fs.readFileSync(path.join(store.storeDir, name), "utf8")]);
}
// Patches actual Node filesystem bindings; never exposes injectable callbacks in the ledger API.
function patchFs(t, patches) {
  const originals = Object.fromEntries(Object.keys(patches).map(key => [key, fs[key]]));
  Object.assign(fs, patches); syncBuiltinESMExports();
  const restore = () => { Object.assign(fs, originals); syncBuiltinESMExports(); };
  t.after(restore);
  return restore;
}

test("幂等/重启/单份全文图片及所有指纹字段，返回值不共享引用", t => {
  const agentDir = fixture(t), store = createWorkgroupHandoffStore({ agentDir }), input = params();
  const row = store.createIntent(input);
  assert.equal(row.revision, 0);
  assert.equal(row.state, "intent");
  assert.equal(row.targetRequestId, input.targetRequestId);
  assert.equal(Object.hasOwn(row, "payload"), false);
  assert.deepEqual(store.readPayload(row.operationId), input.payload);
  assert.deepEqual(store.createIntent(input), row);
  const fresh = createWorkgroupHandoffStore({ agentDir });
  assert.deepEqual(fresh.getHandoff(row.operationId), row);
  assert.deepEqual(fresh.readPayload(row.operationId), input.payload);
  assert.deepEqual(fresh.listHandoffs(), [row]);
  assert.equal(fresh.getHandoff("absent"), null);
  assert.equal(sha(fs.readFileSync(file(store, "payload"))), row.payloadHash);
  const entries = fs.readdirSync(store.storeDir);
  assert.equal(entries.filter(name => name.startsWith("payload-")).length, 1);
  assert.equal(entries.length, 3); // index + metadata record + ONE payload, no attachments copy
  for (const name of entries.filter(name => !name.startsWith("payload-"))) {
    const disk = fs.readFileSync(path.join(store.storeDir, name), "utf8");
    for (const image of input.payload.images) assert.equal(disk.includes(image.data), false);
    assert.equal(disk.includes("合成全文"), false);
  }
  row.targetRequestId = "mutated";
  assert.equal(store.getHandoff(input.operationId).targetRequestId, input.targetRequestId);
});

test("图片倒序、MIME/name/正文/身份/目标请求变化均冲突，冲突前不落 payload", t => {
  const store = createWorkgroupHandoffStore({ agentDir: fixture(t) }), original = params();
  store.createIntent(original);
  const before = snapshot(store);
  const changed = [
    { payload: { ...original.payload, images: [...original.payload.images].reverse() } },
    { payload: { ...original.payload, images: original.payload.images.map((image, i) => i ? image : { ...image, mimeType: "image/webp" }) } },
    { payload: { ...original.payload, images: original.payload.images.map((image, i) => i ? image : { ...image, name: "different.png" }) } },
    { payload: { ...original.payload, text: "DIFFERENT_SYNTHETIC_TEXT" } },
    { requestIdentity: "different-request" }, { sourceSessionId: "other-source" },
    { sourceRequestId: "other-request" }, { targetSessionId: "other-target" }, { targetRequestId: "other-target-request" },
  ];
  for (const change of changed) {
    assert.throws(() => store.createIntent({ ...original, ...change }), code("OPERATION_CONFLICT"));
    assert.deepEqual(snapshot(store), before);
  }
});

test("operationId 与源(session,request)双重唯一，不以相同正文判断身份", t => {
  const store = createWorkgroupHandoffStore({ agentDir: fixture(t) });
  store.createIntent(params());
  const before = snapshot(store);
  assert.throws(() => store.createIntent(params({ operationId: "different-operation" })), code("SOURCE_CONFLICT"));
  assert.deepEqual(snapshot(store), before);
  const second = store.createIntent(params({ operationId: "operation-2", sourceRequestId: "source-request-2", targetRequestId: "target-request-2" }));
  assert.equal(second.state, "intent");
  assert.throws(() => store.createIntent(params({ operationId: "operation-3", sourceSessionId: "other-session", targetRequestId: "target-request-3" })), code("REQUEST_ID_CONFLICT"));
  assert.throws(() => store.createIntent(params({ operationId: "operation-4", sourceRequestId: "new-source", targetRequestId: "target-request-1" })), code("REQUEST_ID_CONFLICT"));
  const third = store.createIntent(params({ operationId: "operation-5", sourceSessionId: "other-session", sourceRequestId: "different-source", targetRequestId: "target-request-3" }));
  assert.equal(third.state, "intent");
  assert.equal(store.listHandoffs().length, 3);
});

test("严格参数与路径边界：只建固定任务目录，不创建 agentDir/state", t => {
  const agentDir = fixture(t);
  for (const options of [{}, { storeDir: agentDir }, { agentDir, storeDir: agentDir },
    { agentDir: "relative" }, { agentDir: "/tmp" }, { agentDir: `${agentDir}/../escape` },
    { agentDir: `${agentDir}/.` }, { agentDir: `${agentDir}//double` }]) {
    assert.throws(() => createWorkgroupHandoffStore(options));
  }
  assert.throws(() => createWorkgroupHandoffStore({ agentDir: path.join(agentDir, "missing") }));
  assert.equal(fs.existsSync(path.join(agentDir, "missing")), false);
  const store = createWorkgroupHandoffStore({ agentDir });
  assert.deepEqual(fs.readdirSync(agentDir), ["state"]);
  assert.deepEqual(fs.readdirSync(path.join(agentDir, "state")), ["workgroup-handoffs-v1"]);
  for (const field of ["operationId", "sourceSessionId", "sourceRequestId", "targetSessionId", "targetRequestId", "requestIdentity"]) {
    for (const value of ["", "  ", "../escape", "a/b", "a\\b", "__proto__", "a\u0000b", 12]) {
      assert.throws(() => store.createIntent(params({ [field]: value })), code("INVALID_ID"));
    }
  }
  assert.throws(() => store.createIntent(params({ targetRequestId: "source-request" })), code("TARGET_REQUEST_ID_MUST_DIFFER"));
  assert.throws(() => store.createIntent(params({ targetSessionId: "source-session" })), code("TARGET_SESSION_MUST_DIFFER"));
  assert.throws(() => store.createIntent(params({ payload: { text: "", images: [] } })), code("INVALID_PAYLOAD"));
  assert.throws(() => store.createIntent(params({ payload: { text: "x", images: [{data:"not-base64",mimeType:"image/png"}] } })), code("INVALID_PAYLOAD"));
  assert.throws(() => store.createIntent(params({ payload: { text: 12, images: [] } })));
  assert.throws(() => store.createIntent(params({ payload: { text: "", images: [], extra: "not-silently-dropped" } })));
  assert.throws(() => store.createIntent(params({ payload: { text: "", images: [{ data: "AA==", mimeType: "not-an-image" }] } })));
  assert.throws(() => store.createIntent(params({ payload: { text: "", images: Array(HANDOFF_LIMITS.images + 1).fill({ data: "AA==", mimeType: "image/png" }) } })));
  assert.equal(store.listHandoffs().length, 0);
});

test("完整线性 CAS 正例，源与目标证明精确绑定；accepted/committed均仅为交付", t => {
  const store = createWorkgroupHandoffStore({ agentDir: fixture(t) });
  for (const status of ["accepted", "committed"]) {
    let row = store.createIntent(params({ operationId: status, sourceRequestId: `source-${status}`, targetRequestId: `target-${status}` }));
    assert.throws(() => step(store, row, "delivering"), code("INVALID_TRANSITION"));
    row = toDelivering(store, row);
    assert.equal(row.revision, 3);
    row = step(store, row, "delivered", targetProof(row, status));
    assert.equal(row.state, "delivered");
    assert.equal(row.revision, 4);
    assert.equal(row.targetProof.status, status);
    assert.equal(row.sourceProof.queueAbsent, true);
    assert.throws(() => step(store, row, "delivering"), code("INVALID_TRANSITION"));
    assert.throws(() => review(store, row, "conflict"), code("INVALID_TRANSITION")); // delivered is terminal
  }
});

function invalidProofs(good) {
  return [undefined, null, "trusted", {}, { status: "accepted" }, { ...good, status: "" },
    { ...good, status: "unknown" }, { ...good, status: "unconfirmed" }, { ...good, status: "timeout" },
    { ...good, sessionId: "wrong-session" }, { ...good, requestId: "wrong-request" },
    { ...good, payloadHash: "0".repeat(64) }, { ...good, kind: "wrong-kind" },
    { ...good, trusted: true }, { ...good, contradictory: true }, { ...good, queueAbsent: false }];
}
test("空/unknown/错会话/错request/错hash/矛盾或任意字符串证明不能推进", t => {
  const store = createWorkgroupHandoffStore({ agentDir: fixture(t) });
  let row = step(store, store.createIntent(params()), "parking");
  const check = (next, proofs) => {
    const before = snapshot(store);
    for (const proof of proofs) {
      assert.throws(() => step(store, row, next, proof), code("PROOF_REJECTED"));
      assert.deepEqual(store.getHandoff(row.operationId), row);
      assert.deepEqual(snapshot(store), before);
    }
  };
  check("parked", [...invalidProofs(sourceProof(row)), { ...sourceProof(row), queueAbsent: undefined }, targetProof(row)]);
  row = step(store, row, "parked", sourceProof(row));
  row = step(store, row, "delivering");
  check("delivered", [...invalidProofs(targetProof(row)), sourceProof(row), { ...targetProof(row), requestId: row.sourceRequestId }]);
});

test("needs_review 只从 parking精确恢复parked / delivering精确恢复delivered，绝不回投递", t => {
  const agentDir = fixture(t), store = createWorkgroupHandoffStore({ agentDir });
  let row = step(store, store.createIntent(params()), "parking");
  row = review(store, row, "timeout");
  assert.equal(row.reviewFrom, "parking");
  const recover = (targetState, proof) => store.recoverNeedsReview(row.operationId, {
    expectedState: "needs_review", expectedRevision: row.revision, targetState, proof,
  });
  assert.throws(() => recover("delivered", targetProof(row)), code("INVALID_RECOVERY"));
  assert.throws(() => recover("delivering", sourceProof(row)), code("INVALID_RECOVERY"));
  for (const bad of invalidProofs(sourceProof(row))) assert.throws(() => recover("parked", bad), code("PROOF_REJECTED"));
  row = recover("parked", sourceProof(row));
  assert.equal(row.state, "parked");
  assert.equal(Object.hasOwn(row, "reviewFrom"), false);
  row = step(store, row, "delivering");
  row = review(store, row);
  assert.throws(() => step(store, row, "delivering"), code("INVALID_TRANSITION"));
  for (const bad of invalidProofs(targetProof(row))) assert.throws(() => recover("delivered", bad), code("PROOF_REJECTED"));
  assert.equal(createWorkgroupHandoffStore({ agentDir }).getHandoff(row.operationId).state, "needs_review");
  assert.throws(() => recover("parked", sourceProof(row)), code("INVALID_RECOVERY"));
  row = recover("delivered", targetProof(row));
  assert.equal(row.state, "delivered");
  assert.equal(row.revision, 6);
});

test("state+revision CAS 抵御 ABA，所有接口包括 review/recover 必须带 revision", t => {
  const store = createWorkgroupHandoffStore({ agentDir: fixture(t) });
  let row = step(store, store.createIntent(params()), "parking");
  const old = review(store, row);
  row = review(store, old, "conflict"); // review state unchanged but revision advanced
  assert.equal(row.revision, old.revision + 1);
  assert.throws(() => store.recoverNeedsReview(row.operationId, { expectedState: "needs_review", expectedRevision: old.revision,
    targetState: "parked", proof: sourceProof(row) }), code("CAS_CONFLICT"));
  assert.throws(() => store.markNeedsReview(row.operationId, { expectedState: "needs_review", reviewReason: "unknown" }));
  assert.throws(() => store.transitionState(row.operationId, { expectedState: "needs_review", newState: "needs_review", reviewReason: "unknown" }));
  assert.throws(() => store.recoverNeedsReview(row.operationId, { expectedState: "needs_review", targetState: "parked", proof: sourceProof(row) }));
  assert.throws(() => store.markNeedsReview(row.operationId, { expectedState: "parking", expectedRevision: row.revision, reviewReason: "unknown" }), code("CAS_CONFLICT"));
  assert.throws(() => store.markNeedsReview(row.operationId, { expectedState: "needs_review", expectedRevision: -1, reviewReason: "unknown" }), code("INVALID_CAS"));
  assert.deepEqual(store.getHandoff(row.operationId), row);
  row = store.recoverNeedsReview(row.operationId, { expectedState: "needs_review", expectedRevision: row.revision,
    targetState: "parked", proof: sourceProof(row) });
  row = review(store, row); // actual ABA: needs_review -> parked -> needs_review
  assert.throws(() => store.recoverNeedsReview(row.operationId, { expectedState: "needs_review", expectedRevision: old.revision,
    targetState: "parked", proof: sourceProof(row) }), code("CAS_CONFLICT"));
  assert.throws(() => store.recoverNeedsReview(row.operationId, { expectedState: "needs_review", expectedRevision: row.revision,
    targetState: "parked", proof: sourceProof(row) }), code("INVALID_RECOVERY"));
});

test("重启后 parking/delivering 保持 pending；读回绝不取得再次派发许可", t => {
  const agentDir = fixture(t), store = createWorkgroupHandoffStore({ agentDir });
  let row = toDelivering(store, store.createIntent(params()));
  const before = snapshot(store), fresh = createWorkgroupHandoffStore({ agentDir });
  assert.deepEqual(fresh.getHandoff(row.operationId), row);
  assert.deepEqual(snapshot(store), before);
  assert.throws(() => fresh.transitionState(row.operationId, { expectedState: "parked", expectedRevision: 2, newState: "delivering" }), code("CAS_CONFLICT"));
  row = review(fresh, row, "timeout");
  assert.equal(row.state, "needs_review");
  assert.throws(() => step(fresh, row, "delivering"), code("INVALID_TRANSITION"));
});

function runChild(t, script, args = [], ipc = false) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, ...args], {
    cwd: sourceDir, env: { ...process.env, NODE_OPTIONS: "" }, stdio: ["ignore", "pipe", "pipe", ...(ipc ? ["ipc"] : [])], timeout: 5000,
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
const raceScript = `
import { createWorkgroupHandoffStore } from ${JSON.stringify(moduleUrl)};
const [agentDir, action, input] = process.argv.slice(1);
const store = createWorkgroupHandoffStore({agentDir});
process.send('ready');
process.once('message', async () => {
  const until = Date.now() + 2000;
  while (Date.now() < until) {
    try {
      if (action === 'create') store.createIntent(JSON.parse(input));
      else store.transitionState('operation-1', {expectedState:'intent', expectedRevision:0, newState:'parking'});
      process.exit(0);
    } catch (error) {
      if (error.code === 'LOCK_BUSY') { await new Promise(r => setTimeout(r, 5)); continue; }
      process.exit(error.code === 'SOURCE_CONFLICT' || error.code === 'CAS_CONFLICT' ? 42 : 99);
    }
  }
  process.exit(98);
});`;
for (const action of ["transition", "create"]) test(`双进程真实竞争 ${action}：一个成功，一个明确CAS/源唯一冲突`, { timeout: 8000 }, async t => {
  const agentDir = fixture(t), store = createWorkgroupHandoffStore({ agentDir });
  if (action === "transition") store.createIntent(params());
  const workers = [0, 1].map(i => runChild(t, raceScript, [agentDir, action, JSON.stringify(params({ operationId: `operation-${i}` }))], true));
  await Promise.all(workers.map(w => w.ready));
  workers.forEach(w => w.child.send("go"));
  const results = await Promise.all(workers.map(w => w.done));
  assert.deepEqual(results.map(r => r.exitCode).sort((a, b) => a - b), [0, 42]);
  const rows = store.listHandoffs();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].revision, action === "transition" ? 1 : 0);
});

const crashScript = `
import fs from 'node:fs';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {createWorkgroupHandoffStore} from ${JSON.stringify(moduleUrl)};
const [agentDir, point, input] = process.argv.slice(1);
const store = createWorkgroupHandoffStore({agentDir});
const rename = fs.renameSync, sync = fs.fsyncSync;
let published = '';
fs.renameSync = (src, dest) => { const result = rename(src, dest); published = path.basename(dest); return result; };
fs.fsyncSync = fd => {
  sync(fd);
  if (fs.fstatSync(fd).isDirectory() && (point === 'index' ? published === 'index.json' : published.startsWith('payload-'))) process.exit(71);
};
syncBuiltinESMExports();
store.createIntent(JSON.parse(input));
process.exit(99);`;
for (const point of ["index", "payload"]) test(`进程崩溃于${point}已fsync后：保留双索引，精确输入恢复且不覆盖原文`, { timeout: 8000 }, async t => {
  const agentDir = fixture(t), store = createWorkgroupHandoffStore({ agentDir }), input = params();
  const result = await runChild(t, crashScript, [agentDir, point, JSON.stringify(input)]).done;
  assert.equal(result.exitCode, 71, result.stderr);
  const binding = JSON.parse(fs.readFileSync(path.join(store.storeDir, "index.json"), "utf8")).bindings[0];
  assert.equal(binding.sourceRequestId, input.sourceRequestId);
  assert.equal(binding.phase, "reserved");
  // The existing mutex intentionally does NOT reclaim even a dead process.
  assert.throws(() => store.getHandoff(input.operationId), code("LOCK_STALE_REQUIRES_RECOVERY"));
  const owner = JSON.parse(fs.readFileSync(path.join(store.storeDir, ".agent-state-mutex", "owner.json"), "utf8"));
  assert.equal(mutex.recoverStaleLock(store.storeDir, { offlineMaintenance: true, expectedToken: owner.token }).ok, true);
  const fresh = createWorkgroupHandoffStore({ agentDir });
  assert.throws(() => fresh.getHandoff(input.operationId), code("INTENT_PENDING"));
  assert.throws(() => fresh.listHandoffs(), code("INTENT_PENDING"));
  const before = snapshot(store);
  assert.throws(() => fresh.createIntent(params({ operationId: "competitor" })), code("SOURCE_CONFLICT"));
  assert.throws(() => fresh.createIntent(params({ payload: { text: "CHANGED", images: [] } })), code("OPERATION_CONFLICT"));
  assert.deepEqual(snapshot(store), before);
  const payloadPath = file(store, "payload");
  const inode = fs.existsSync(payloadPath) ? fs.statSync(payloadPath).ino : null;
  assert.equal(fresh.createIntent(input).state, "intent");
  assert.deepEqual(fresh.readPayload(input.operationId), input.payload);
  if (inode !== null) assert.equal(fs.statSync(payloadPath).ino, inode);
  assert.equal(fresh.listHandoffs().length, 1);
});

test("原子替换失败保留原件；检查真实wx临时文件、0600及文件/目录fsync顺序", t => {
  const agentDir = fixture(t), store = createWorkgroupHandoffStore({ agentDir });
  const events = [];
  const write = fs.writeFileSync, sync = fs.fsyncSync, rename = fs.renameSync;
  const restore = patchFs(t, {
    writeFileSync: (dest, contents, options) => {
      if (typeof dest === "string" && dest.startsWith(store.storeDir) && dest.endsWith(".tmp")) {
        assert.equal(options.flag, "wx"); assert.equal(options.mode, 0o600); assert.equal(options.flush, true);
        assert.equal(path.dirname(dest), store.storeDir); events.push("wx");
      }
      return write(dest, contents, options);
    },
    fsyncSync: fd => { events.push(fs.fstatSync(fd).isDirectory() ? "directory-sync" : "file-sync"); return sync(fd); },
    renameSync: (src, dest) => {
      if (dest === file(store, "record")) {
        assert.equal(fs.statSync(src).mode & 0o777, 0o600);
        assert.equal(events.at(-1), "file-sync"); events.push("record-publish");
      }
      return rename(src, dest);
    },
  });
  const row = store.createIntent(params());
  assert.ok(events.includes("wx"));
  assert.equal(events[events.indexOf("record-publish") + 1], "directory-sync");
  assert.equal(fs.statSync(store.storeDir).mode & 0o777, 0o700);
  for (const name of fs.readdirSync(store.storeDir)) assert.equal(fs.statSync(path.join(store.storeDir, name)).mode & 0o777, 0o600);
  restore();
  const before = snapshot(store);
  patchFs(t, { renameSync: (src, dest) => {
    if (dest === file(store, "record")) throw Object.assign(new Error("SYNTHETIC_EIO"), { code: "EIO" });
    return rename(src, dest);
  } });
  assert.throws(() => step(store, row, "parking"), code("EIO"));
  assert.deepEqual(snapshot(store), before);
  assert.deepEqual(store.getHandoff(row.operationId), row);
});

test("目录fsync失败不可伪成功，落盘状态需重新读取，不能盲目再次推进", t => {
  const store = createWorkgroupHandoffStore({ agentDir: fixture(t) });
  const row = store.createIntent(params()), original = fs.fsyncSync;
  const restore = patchFs(t, { fsyncSync: fd => {
    if (fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error("SYNTHETIC_EIO"), { code: "EIO" });
    return original(fd);
  } });
  assert.throws(() => step(store, row, "parking"), code("EIO"));
  restore();
  const current = store.getHandoff(row.operationId);
  assert.equal(current.state, "parking"); // rename happened, result was UNKNOWN, not reported success
  assert.throws(() => step(store, row, "parking"), code("CAS_CONFLICT"));
});

test("指向fixture外部的symlink：agentDir/祖先/state/任务目录/文件/锁均拒绝，不改目标", t => {
  const agentDir = fixture(t), external = fixture(t);
  const sentinel = path.join(external, "sentinel");
  fs.writeFileSync(sentinel, "SYNTHETIC_EXTERNAL_SENTINEL");
  const alias = path.join(agentDir, "alias"); fs.symlinkSync(external, alias);
  assert.throws(() => createWorkgroupHandoffStore({ agentDir: alias }), code("PATH_REJECTED"));
  assert.throws(() => createWorkgroupHandoffStore({ agentDir: path.join(alias, "nested") }), code("PATH_REJECTED"));
  fs.rmdirSync(path.join(agentDir, "state")); fs.symlinkSync(path.join(external, "state"), path.join(agentDir, "state"));
  assert.throws(() => createWorkgroupHandoffStore({ agentDir }), code("PATH_REJECTED"));
  fs.unlinkSync(path.join(agentDir, "state")); fs.mkdirSync(path.join(agentDir, "state"));
  const taskDir = path.join(agentDir, "state", "workgroup-handoffs-v1");
  fs.symlinkSync(external, taskDir);
  assert.throws(() => createWorkgroupHandoffStore({ agentDir }), code("PRIVATE_PATH_REJECTED"));
  fs.unlinkSync(taskDir);
  const store = createWorkgroupHandoffStore({ agentDir }); store.createIntent(params());
  for (const target of [file(store, "payload"), file(store, "record"), path.join(store.storeDir, "index.json")]) {
    const backup = `${target}.backup`; fs.renameSync(target, backup); fs.symlinkSync(sentinel, target);
    assert.throws(() => store.getHandoff("operation-1"));
    assert.throws(() => store.createIntent(params()));
    assert.throws(() => store.listHandoffs());
    fs.unlinkSync(target); fs.renameSync(backup, target);
  }
  fs.symlinkSync(external, path.join(store.storeDir, ".agent-state-mutex"));
  assert.throws(() => store.getHandoff("operation-1"), code("PATH_REJECTED"));
  fs.unlinkSync(path.join(store.storeDir, ".agent-state-mutex"));
  assert.equal(fs.readFileSync(sentinel, "utf8"), "SYNTHETIC_EXTERNAL_SENTINEL");
  assert.deepEqual(fs.readdirSync(external).sort(), ["sentinel", "state"]);
});

test("损坏JSON/未知状态/伪证明/删文件/索引重复显式报错，不静默跳过不自动修复", t => {
  const agentDir = fixture(t), store = createWorkgroupHandoffStore({ agentDir });
  const row = store.createIntent(params());
  const recordPath = file(store, "record"), indexPath = path.join(store.storeDir, "index.json"), payloadPath = file(store, "payload");
  const originalRecord = fs.readFileSync(recordPath, "utf8");
  for (const corrupted of ["{", "null", JSON.stringify({ ...row, state: "mystery" }),
    JSON.stringify({ ...row, state: "delivered", revision: 9 }), JSON.stringify({ ...row, revision: -1 })]) {
    fs.writeFileSync(recordPath, corrupted);
    for (const action of [() => store.getHandoff(row.operationId), () => store.listHandoffs(), () => store.createIntent(params())]) assert.throws(action);
    assert.equal(fs.readFileSync(recordPath, "utf8"), corrupted);
  }
  fs.writeFileSync(recordPath, originalRecord);
  const payload = fs.readFileSync(payloadPath, "utf8");
  fs.writeFileSync(payloadPath, payload.replace("END", "BAD"));
  assert.throws(() => store.readPayload(row.operationId), code("PAYLOAD_HASH_MISMATCH"));
  assert.throws(() => store.listHandoffs(), code("PAYLOAD_HASH_MISMATCH"));
  fs.writeFileSync(payloadPath, payload);
  const index = fs.readFileSync(indexPath, "utf8"), parsed = JSON.parse(index);
  for (const corrupted of ["null", "{", JSON.stringify({ ...parsed, bindings: [...parsed.bindings, parsed.bindings[0]] }),
    JSON.stringify({ version: 1, bindings: Array(HANDOFF_LIMITS.transactions + 1).fill(parsed.bindings[0]) })]) {
    fs.writeFileSync(indexPath, corrupted);
    assert.throws(() => store.listHandoffs());
    assert.throws(() => store.createIntent(params({ operationId: "new-operation" })));
  }
  fs.writeFileSync(indexPath, index);
  fs.renameSync(recordPath, `${recordPath}.backup`);
  assert.throws(() => store.createIntent(params()), code("RECORD_MISSING"));
  fs.renameSync(`${recordPath}.backup`, recordPath);
  fs.renameSync(indexPath, `${indexPath}.backup`);
  assert.throws(() => store.createIntent(params({ operationId: "new-operation" })), code("INDEX_MISSING"));
  fs.renameSync(`${indexPath}.backup`, indexPath);
  assert.deepEqual(store.getHandoff(row.operationId), row);
});
