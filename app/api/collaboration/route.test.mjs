import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
});
const { GET, POST } = await jiti.import("./route.ts");
const { CollaborationStore } = await jiti.import("@/lib/collaboration-store");
const { getCollaborationSessionConsumers } = await import("../../../lib/collaboration-runtime.ts");
const { setOdooLanClientStub } = await import("../../../lib/odoo-lan-service.ts");
const { getOdooLanSessionConsumers } = await import("../../../lib/odoo-lan-runtime.ts");

const FORBIDDEN_SECRET_KEYS = [
  "sessionId",
  "token",
  "generation",
  "ownerPid",
  "handoffId",
  "queueId",
];

function assertNoSecretsInPayload(payload) {
  const serialized = JSON.stringify(payload);
  for (const key of FORBIDDEN_SECRET_KEYS) {
    assert.equal(serialized.includes(`"${key}"`), false, `Public payload must never expose "${key}"`);
  }
}

function makePostRequest(body, headers = {}) {
  return new Request("http://127.0.0.1:30141/api/collaboration", {
    method: "POST",
    headers: {
      host: "127.0.0.1:30141",
      origin: "http://127.0.0.1:30141",
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("GET /api/collaboration: returns UI contract without internal tokens or UUIDs", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-api-test-"));
  const origAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = tmpDir;
  setOdooLanClientStub(null);

  try {
    const store = new CollaborationStore({ agentDir: tmpDir });
    await store.acquire({
      sessionId: "session-secret-999",
      sessionName: "Odoo 模块升级",
      ownerPid: process.pid,
      scope: "project",
      cwd: "/workspace/odoo",
      resources: ["odoo_pos"],
    });

    await store.acquire({
      sessionId: "session-waiter-888",
      ownerPid: process.pid,
      scope: "project",
      cwd: "/workspace/odoo",
      resources: ["odoo_pos"],
      reason: "等待前序测试完成",
      resumeTask: "继续自动化单测验收",
    });

    const response = await GET();
    assert.equal(response.status, 200);

    const body = await response.json();
    assert.deepEqual(body.capabilities, {
      piAutoResume: true,
      codexAutoResume: false,
      scope: "instance",
      enforcement: "cooperative",
      leaseTtlSeconds: 900,
      idleAutoReleaseSeconds: 120,
      odooTransport: "unconfigured",
      manualReleaseSupported: true,
    });
    assert.ok(body.updatedAt);
    assert.ok(body.instanceLabel);
    assertNoSecretsInPayload(body);

    assert.equal(body.resources.length, 1);
    const r = body.resources[0];
    assert.equal(r.label, "odoo_pos");
    assert.equal(r.status, "held");
    assert.equal(r.owner.title, "Odoo 模块升级");
    assert.equal(r.owner.token, undefined);
    assert.equal(r.owner.sessionId, undefined);

    assert.equal(r.queue.length, 1);
    const q = r.queue[0];
    assert.equal(q.title, "未命名会话（标题尚未生成）");
    assert.equal(q.reason, "等待前序测试完成");
    assert.equal(q.resumeTask, "继续自动化单测验收");
    assert.equal(q.sessionId, undefined);
  } finally {
    setOdooLanClientStub(null);
    if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = origAgentDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("GET /api/collaboration: fail-closed HTTP 503 on corrupt store state", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-api-corrupt-"));
  const origAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = tmpDir;
  setOdooLanClientStub(null);

  try {
    const stateFile = path.join(tmpDir, "state", "collaboration-locks.json");
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, "{ broken json content");

    const response = await GET();
    assert.equal(response.status, 503);

    const body = await response.json();
    assert.match(body.error, /损坏或不可用/);
    assert.equal(body.stack, undefined, "Must not leak error stack");
  } finally {
    setOdooLanClientStub(null);
    if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = origAgentDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("GET /api/collaboration: sanitizes UUID and S-number titles into fallback and does not leak internal tokens or sessions", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-api-sanitize-"));
  const origAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = tmpDir;
  setOdooLanClientStub(null);

  try {
    const store = new CollaborationStore({ agentDir: tmpDir });
    await store.acquire({
      sessionId: "c18f92bd-1234-4567-8901-abcdefabcdef",
      sessionName: "c18f92bd-1234-4567-8901-abcdefabcdef",
      ownerPid: process.pid,
      scope: "instance",
      resources: ["sanitize_res"],
    });

    await store.acquire({
      sessionId: "session-s865",
      sessionName: "S865",
      ownerPid: process.pid,
      scope: "instance",
      resources: ["sanitize_res"],
      reason: "排队中",
    });

    const response = await GET();
    assert.equal(response.status, 200);

    const body = await response.json();
    assertNoSecretsInPayload(body);
    assert.equal(body.resources.length, 1);
    const r = body.resources[0];

    assert.equal(r.owner.title, "未命名会话（标题尚未生成）");
    assert.equal(r.owner.token, undefined);
    assert.equal(r.owner.generation, undefined);
    assert.equal(r.owner.sessionId, undefined);

    assert.equal(r.queue.length, 1);
    assert.equal(r.queue[0].title, "未命名会话（标题尚未生成）");
    assert.equal(r.queue[0].sessionId, undefined);
  } finally {
    setOdooLanClientStub(null);
    if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = origAgentDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("GET /api/collaboration: projects Odoo HTTP transport, active session status, and lease timings without leaking secrets", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-api-odoo-"));
  const origAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = tmpDir;

  const origSessions = globalThis.__piSessions;
  const sessionMap = origSessions instanceof Map ? origSessions : new Map();
  globalThis.__piSessions = sessionMap;
  sessionMap.set("active-odoo-sess-1", {
    isAlive: () => true,
    isRunning: () => true,
  });

  const expiresAt = new Date(Date.now() + 600_000).toISOString();
  const acquiredAt = new Date(Date.now() - 120_000).toISOString();
  const lastHeartbeatAt = new Date(Date.now() - 10_000).toISOString();

  setOdooLanClientStub({
    isConfigured: () => true,
    instanceId: "synology:30141",
    instanceLabel: "群晖30141",
    transportMode: "http",
    getCachedSnapshot: () => ({
      protocol: "odoo-addon-lan-v1",
      version: 1,
      revision: 3,
      updatedAt: new Date().toISOString(),
      resources: [
        {
          resource: "kx_srm",
          status: "held",
          owner: {
            sessionId: "active-odoo-sess-1",
            sessionName: "供应商门户调试",
            ownerPid: 12345,
            instanceId: "synology:30141",
            instanceLabel: "群晖30141",
            token: "secret-tok-1",
            generation: 4,
            acquiredAt,
            expiresAt,
            lastHeartbeatAt,
            autoReleaseOnIdle: true,
          },
          queue: [
            {
              sessionId: "wait-sess-2",
              sessionName: "采购单验证",
              ownerPid: 23456,
              instanceId: "mac:30141",
              instanceLabel: "MacBook",
              queueId: "q-secret-1",
              sequence: 2,
              resumeTask: "验证采购单报表",
              reason: "等待部署完成",
              enqueuedAt: acquiredAt,
            },
          ],
        },
      ],
    }),
    status: async () => {
      throw new Error("should use cached snapshot");
    },
    request: async () => {
      throw new Error("not expected");
    },
    subscribe: () => () => {},
    close: async () => {},
  });

  try {
    const response = await GET();
    assert.equal(response.status, 200);
    const body = await response.json();
    assertNoSecretsInPayload(body);
    assert.equal(body.capabilities.odooTransport, "http");

    const odooItem = body.resources.find((item) => item.key === "odoo:kx_srm");
    assert.ok(odooItem);
    assert.equal(odooItem.status, "held");
    assert.equal(odooItem.owner.title, "供应商门户调试");
    assert.equal(odooItem.ownerActive, true);
    assert.equal(odooItem.transportMode, "http");
    assert.equal(odooItem.autoReleaseOnIdle, true);
    assert.equal(odooItem.expired, false);
    assert.ok(typeof odooItem.remainingSeconds === "number" && odooItem.remainingSeconds > 0);
  } finally {
    sessionMap.delete("active-odoo-sess-1");
    if (origSessions === undefined) delete globalThis.__piSessions;
    else globalThis.__piSessions = origSessions;
    setOdooLanClientStub(null);
    if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = origAgentDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("POST /api/collaboration: enforces origin, content-type, and input validation", async () => {
  const badOrigin = await POST(
    makePostRequest({ action: "reap_expired" }, { origin: "https://evil.example" }),
  );
  assert.equal(badOrigin.status, 403);

  const badType = await POST(
    makePostRequest({ action: "reap_expired" }, { "content-type": "text/plain" }),
  );
  assert.equal(badType.status, 415);

  const badJson = await POST(makePostRequest("{not-json"));
  assert.equal(badJson.status, 400);

  const badAction = await POST(makePostRequest({ action: "delete_all" }));
  assert.equal(badAction.status, 400);

  const missingKey = await POST(makePostRequest({ action: "force_release", key: "   " }));
  assert.equal(missingKey.status, 400);

  const virtualKey = await POST(makePostRequest({ action: "force_release", key: "odoo:authority_status" }));
  assert.equal(virtualKey.status, 400);
});

test("POST /api/collaboration: handles force_release and reap_expired for local and Odoo resources and drains consumers", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-api-post-"));
  const origAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = tmpDir;

  const store = new CollaborationStore({ agentDir: tmpDir });
  const localConsumers = getCollaborationSessionConsumers(store.stateFile);
  const odooConsumers = getOdooLanSessionConsumers();
  let localDrained = 0;
  let odooDrained = 0;
  localConsumers.set("local-waiter-1", {
    drain: () => {
      localDrained += 1;
    },
  });
  odooConsumers.set("odoo-waiter-1", {
    sessionId: "odoo-waiter-1",
    drain: () => {
      odooDrained += 1;
    },
    cancel: () => {},
    resetCancellation: () => {},
  });

  const origForceRelease = CollaborationStore.prototype.forceRelease;
  const origReapExpired = CollaborationStore.prototype.reapExpired;
  const calls = [];
  let localHeld = true;

  CollaborationStore.prototype.forceRelease = async function ({ resourceKey, reason }) {
    calls.push({ op: "localForceRelease", resourceKey, reason });
    localHeld = false;
    return { status: "released", freedResources: [resourceKey] };
  };
  CollaborationStore.prototype.reapExpired = async function () {
    calls.push({ op: "localReapExpired" });
    return { reapedResources: ["project:/repo:stale_lock"], handoffs: [] };
  };

  let odooHeld = true;
  setOdooLanClientStub({
    isConfigured: () => true,
    instanceId: "synology:30141",
    instanceLabel: "群晖30141",
    transportMode: "shared-dir",
    getCachedSnapshot: () => ({
      protocol: "odoo-addon-lan-v1",
      version: 1,
      revision: 1,
      updatedAt: new Date().toISOString(),
      resources: odooHeld
        ? [
            {
              resource: "kx_wms",
              status: "held",
              owner: {
                sessionId: "s-1",
                sessionName: "WMS 升级",
                ownerPid: 100,
                instanceId: "synology:30141",
                instanceLabel: "群晖30141",
                token: "tok-1",
                generation: 1,
              },
              queue: [],
            },
          ]
        : [],
    }),
    status: async () => ({
      protocol: "odoo-addon-lan-v1",
      version: 1,
      revision: 2,
      updatedAt: new Date().toISOString(),
      resources: odooHeld
        ? [
            {
              resource: "kx_wms",
              status: "held",
              owner: {
                sessionId: "s-1",
                sessionName: "WMS 升级",
                ownerPid: 100,
                instanceId: "synology:30141",
                instanceLabel: "群晖30141",
                token: "tok-1",
                generation: 1,
              },
              queue: [],
            },
          ]
        : [],
    }),
    request: async (cmd) => {
      calls.push({ op: "odooRequest", cmd });
      if (cmd.action === "force_release") {
        odooHeld = false;
        return { status: "released", resource: cmd.resource };
      }
      if (cmd.action === "reap_expired") {
        return { reapedResources: ["kx_old"] };
      }
      throw new Error(`Unexpected command ${cmd.action}`);
    },
    subscribe: () => () => {},
    close: async () => {},
  });

  t.after(() => {
    localConsumers.delete("local-waiter-1");
    odooConsumers.delete("odoo-waiter-1");
    if (origForceRelease === undefined) delete CollaborationStore.prototype.forceRelease;
    else CollaborationStore.prototype.forceRelease = origForceRelease;
    if (origReapExpired === undefined) delete CollaborationStore.prototype.reapExpired;
    else CollaborationStore.prototype.reapExpired = origReapExpired;
    setOdooLanClientStub(null);
    if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = origAgentDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. reap_expired
  const reapRes = await POST(makePostRequest({ action: "reap_expired" }));
  assert.equal(reapRes.status, 200);
  const reapBody = await reapRes.json();
  assert.equal(reapBody.ok, true);
  assert.equal(reapBody.action, "reap_expired");
  assert.deepEqual(reapBody.freedResources, ["project:/repo:stale_lock", "odoo:kx_old"]);
  assert.equal(reapBody.status.capabilities.odooTransport, "shared-dir");
  assertNoSecretsInPayload(reapBody);
  assert.equal(localDrained, 1);
  assert.equal(odooDrained, 1);

  // 2. force_release on Odoo resource
  const odooReleaseRes = await POST(
    makePostRequest({ action: "force_release", key: "odoo:kx_wms", reason: "运维接管" }),
  );
  assert.equal(odooReleaseRes.status, 200);
  const odooReleaseBody = await odooReleaseRes.json();
  assert.equal(odooReleaseBody.ok, true);
  assert.equal(odooReleaseBody.action, "force_release");
  assert.deepEqual(odooReleaseBody.freedResources, ["odoo:kx_wms"]);
  assert.equal(odooReleaseBody.status.resources.some((r) => r.key === "odoo:kx_wms"), false);
  assert.equal(odooDrained, 2);
  assertNoSecretsInPayload(odooReleaseBody);

  // 3. force_release on local resource
  const localReleaseRes = await POST(
    makePostRequest({ action: "force_release", key: "instance:deploy_lock", reason: "手工释放" }),
  );
  assert.equal(localReleaseRes.status, 200);
  const localReleaseBody = await localReleaseRes.json();
  assert.equal(localReleaseBody.ok, true);
  assert.deepEqual(localReleaseBody.freedResources, ["instance:deploy_lock"]);
  assert.equal(localDrained, 2);
  assert.equal(localHeld, false);
  assertNoSecretsInPayload(localReleaseBody);
  assert.ok(calls.some((c) => c.op === "localForceRelease" && c.resourceKey === "instance:deploy_lock"));
});
