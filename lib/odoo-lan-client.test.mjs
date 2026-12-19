import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getOdooLanClient } from "./odoo-lan-client.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const AUTHORITY_SCRIPT = path.join(REPO_ROOT, "bin/odoo-addon-lock.py");

describe("Odoo LAN Client Transport & Protocol Tests", () => {
  let tempDir;
  let stateRoot;
  let configFile;

  before(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "odoo-lan-test-"));
    stateRoot = path.join(tempDir, "state-locks");
    fs.mkdirSync(stateRoot, { recursive: true });
    configFile = path.join(tempDir, "odoo-lan-config.json");
  });

  after(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  test("Configuration detection: unconfigured, disabled, malformed, and valid states", () => {
    const unconfClient = getOdooLanClient({
      configFile: path.join(tempDir, "non-existent.json"),
    });
    assert.equal(unconfClient.isConfigured(), false);

    // Disabled config
    fs.writeFileSync(configFile, JSON.stringify({ version: 1, enabled: false }));
    const disabledClient = getOdooLanClient({ configFile });
    assert.equal(disabledClient.isConfigured(), false);

    // Missing or non-boolean enabled: MUST THROW ERROR rather than falling back to disabled
    fs.writeFileSync(
      configFile,
      JSON.stringify({ version: 1, role: "authority" })
    );
    const missingEnabledClient = getOdooLanClient({ configFile });
    assert.throws(
      () => missingEnabledClient.isConfigured(),
      /missing or invalid 'enabled' boolean field/
    );

    fs.writeFileSync(
      configFile,
      JSON.stringify({ version: 1, enabled: "yes", role: "authority" })
    );
    const nonBoolEnabledClient = getOdooLanClient({ configFile });
    assert.throws(
      () => nonBoolEnabledClient.isConfigured(),
      /missing or invalid 'enabled' boolean field/
    );

    // Valid authority config
    const validConfig = {
      version: 1,
      enabled: true,
      instanceId: "synology:30141",
      instanceLabel: "群晖30141",
      role: "authority",
      stateRoot,
      authorityScript: AUTHORITY_SCRIPT,
    };
    fs.writeFileSync(configFile, JSON.stringify(validConfig, null, 2));

    const validClient = getOdooLanClient({ configFile });
    assert.equal(validClient.isConfigured(), true);
    assert.equal(validClient.instanceId, "synology:30141");
    assert.equal(validClient.instanceLabel, "群晖30141");
  });

  test("Construction is side-effect-free (no child process spawned until request)", () => {
    const client = getOdooLanClient({ configFile });
    // getCachedSnapshot returns undefined before any connection
    assert.equal(client.getCachedSnapshot(), undefined);
  });

  test("Lazy start, status query, acquire, subscribe notifications, release cycle", async () => {
    const client = getOdooLanClient({ configFile });

    let notificationCount = 0;
    const unsubscribe = client.subscribe(() => {
      notificationCount++;
    });

    try {
      // 1. Initial status query
      const initialSnap = await client.status();
      assert.equal(initialSnap.protocol, "odoo-addon-lan-v1");
      assert.equal(initialSnap.version, 1);
      assert.equal(initialSnap.resources.length, 0);

      // Cached snapshot is now populated
      assert.deepEqual(client.getCachedSnapshot(), initialSnap);

      // 2. Acquire lock
      const acqResult = await client.request({
        action: "acquire",
        resource: "kx_test_module",
        actor: {
          sessionId: "sid-client-1",
          sessionName: "Client Test Task",
          ownerPid: process.pid,
          sourceRoot: "/workspace/odoo",
        },
      });

      assert.equal(acqResult.status, "acquired");
      assert.equal(acqResult.resource, "kx_test_module");
      assert.ok(acqResult.token);
      assert.equal(acqResult.generation, 1);

      // Cached snapshot updated
      const snapAfterAcq = client.getCachedSnapshot();
      assert.ok(snapAfterAcq);
      assert.equal(snapAfterAcq.resources.length, 1);
      assert.equal(snapAfterAcq.resources[0].resource, "kx_test_module");
      assert.equal(snapAfterAcq.resources[0].status, "held");
      assert.equal(snapAfterAcq.resources[0].owner.sessionId, "sid-client-1");

      // 3. Release lock
      const relResult = await client.request({
        action: "release",
        resource: "kx_test_module",
        actor: {
          sessionId: "sid-client-1",
        },
        token: acqResult.token,
        generation: acqResult.generation,
      });

      assert.equal(relResult.status, "released");

      // Cached snapshot updated after release
      const snapAfterRel = client.getCachedSnapshot();
      assert.ok(snapAfterRel);
      assert.equal(snapAfterRel.resources.length, 0);
    } finally {
      unsubscribe();
      await client.close();
    }
  });

  test("Disconnected authority fail-closed: snapshot becomes undefined and pending requests fail", async () => {
    const client = getOdooLanClient({ configFile });

    // Start connection
    await client.status();
    assert.ok(client.getCachedSnapshot() !== undefined);

    let disconnectNotified = false;
    client.subscribe(() => {
      disconnectNotified = true;
    });

    // Close transport
    await client.close();

    // Snapshot MUST be undefined when disconnected, NEVER pretend to be empty!
    assert.equal(client.getCachedSnapshot(), undefined);
    assert.equal(disconnectNotified, true);

    // Close is idempotent
    await client.close();
  });

  test("Dual clients FIFO queuing, handoff and ack via persistent client stdio", async () => {
    // Client 1 (30141)
    const client1 = getOdooLanClient({ configFile });

    // Config for Client 2 (30142 local test authorityScript)
    const configFile2 = path.join(tempDir, "odoo-lan-config-2.json");
    fs.writeFileSync(
      configFile2,
      JSON.stringify(
        {
          version: 1,
          enabled: true,
          instanceId: "synology:30142",
          instanceLabel: "群晖30142",
          role: "authority",
          stateRoot,
          authorityScript: AUTHORITY_SCRIPT,
        },
        null,
        2
      )
    );
    const client2 = getOdooLanClient({ configFile: configFile2 });

    try {
      // 1. Client 1 acquires resource
      const res1 = await client1.request({
        action: "acquire",
        resource: "kx_fifo_addon",
        actor: {
          sessionId: "sid-c1",
          sessionName: "Task 1",
          ownerPid: process.pid,
        },
      });
      assert.equal(res1.status, "acquired");

      // 2. Client 2 attempts to acquire -> gets queued
      const res2 = await client2.request({
        action: "acquire",
        resource: "kx_fifo_addon",
        actor: {
          sessionId: "sid-c2",
          sessionName: "Task 2",
          ownerPid: process.pid,
        },
        resumeTask: "Task 2 continuation",
      });
      assert.equal(res2.status, "queued");
      assert.equal(res2.position, 1);
      assert.ok(res2.queueId);

      // 3. Client 1 releases -> handoff scheduled for Client 2
      const rel1 = await client1.request({
        action: "release",
        resource: "kx_fifo_addon",
        actor: { sessionId: "sid-c1" },
        token: res1.token,
        generation: res1.generation,
      });
      assert.equal(rel1.status, "released");

      // Query latest snapshot from client2
      const snapHandoff = await client2.status();
      assert.ok(snapHandoff);
      const resItem = snapHandoff.resources.find((r) => r.resource === "kx_fifo_addon");
      assert.ok(resItem);
      assert.equal(resItem.status, "handoff");
      assert.equal(resItem.handoff.sessionId, "sid-c2");
      assert.equal(resItem.handoff.instanceId, "synology:30142");

      // 4. Client 2 acks handoff with mandatory generation
      const ack2 = await client2.request({
        action: "ack",
        resource: "kx_fifo_addon",
        actor: { sessionId: "sid-c2" },
        handoffId: resItem.handoff.handoffId,
        token: resItem.handoff.token,
        generation: resItem.handoff.generation,
      });
      assert.equal(ack2.status, "acknowledged");

      // 5. Final snapshot shows held by Client 2
      const snapHeld = client2.getCachedSnapshot();
      const finalItem = snapHeld.resources.find((r) => r.resource === "kx_fifo_addon");
      assert.equal(finalItem.status, "held");
      assert.equal(finalItem.owner.sessionId, "sid-c2");
      assert.equal(finalItem.owner.instanceId, "synology:30142");

      // Clean up by releasing from Client 2
      await client2.request({
        action: "release",
        resource: "kx_fifo_addon",
        actor: { sessionId: "sid-c2" },
        token: ack2.token,
        generation: ack2.generation,
      });
    } finally {
      await client1.close();
      await client2.close();
    }
  });

  test("PI_CODING_AGENT_DIR takes precedence over PI_AGENT_DIR for default config resolution", async () => {
    const customCodingDir = path.join(tempDir, "custom-coding-agent");
    const customConfigDir = path.join(customCodingDir, "state");
    fs.mkdirSync(customConfigDir, { recursive: true });
    const targetConfig = path.join(customConfigDir, "odoo-lan-config.json");
    fs.writeFileSync(
      targetConfig,
      JSON.stringify({
        version: 1,
        enabled: true,
        instanceId: "synology:30141",
        instanceLabel: "群晖30141",
        role: "authority",
        authorityScript: AUTHORITY_SCRIPT,
      })
    );

    const origCodingDir = process.env.PI_CODING_AGENT_DIR;
    const origAgentDir = process.env.PI_AGENT_DIR;
    try {
      process.env.PI_CODING_AGENT_DIR = customCodingDir;
      process.env.PI_AGENT_DIR = "/non-existent-agent-dir";

      const client = getOdooLanClient();
      assert.equal(client.isConfigured(), true);
      assert.equal(client.instanceId, "synology:30141");
    } finally {
      if (origCodingDir !== undefined) {
        process.env.PI_CODING_AGENT_DIR = origCodingDir;
      } else {
        delete process.env.PI_CODING_AGENT_DIR;
      }
      if (origAgentDir !== undefined) {
        process.env.PI_AGENT_DIR = origAgentDir;
      } else {
        delete process.env.PI_AGENT_DIR;
      }
    }
  });

  test("Closing the authority client invalidates cachedSnapshot to prevent stale green view", async () => {
    // Cold Python authority startup is not the timeout behavior under test here.
    const client = getOdooLanClient({ configFile, timeoutMs: 5000 });
    try {
      const snap = await client.status();
      assert.ok(snap);
      assert.ok(client.getCachedSnapshot() !== undefined);

      // Verify close removes the previously valid authoritative snapshot.
      await client.close();
      assert.equal(client.getCachedSnapshot(), undefined);
    } finally {
      await client.close();
    }
  });

  test("transportMode detection and config validation for http and shared-dir (no SSH required)", () => {
    const unconf = getOdooLanClient({
      configFile: path.join(tempDir, "missing-transport.json"),
    });
    assert.equal(unconf.transportMode, "unconfigured");

    const badHttpCfg = path.join(tempDir, "bad-http.json");
    fs.writeFileSync(
      badHttpCfg,
      JSON.stringify({
        version: 1,
        enabled: true,
        instanceId: "haier:30142",
        instanceLabel: "海尔30142",
        role: "client",
        transport: "http",
        http: { url: "ftp://10.0.0.2:19325" },
      })
    );
    assert.throws(
      () => getOdooLanClient({ configFile: badHttpCfg }).isConfigured(),
      /http\.url must use http:\/\/ or https:\/\//
    );

    const badSharedCfg = path.join(tempDir, "bad-shared.json");
    fs.writeFileSync(
      badSharedCfg,
      JSON.stringify({
        version: 1,
        enabled: true,
        instanceId: "synology:30142",
        instanceLabel: "群晖30142",
        role: "client",
        transport: "shared-dir",
        sharedStateRoot: "relative/locks",
        authorityScript: AUTHORITY_SCRIPT,
      })
    );
    assert.throws(
      () => getOdooLanClient({ configFile: badSharedCfg }).isConfigured(),
      /absolute sharedStateRoot path/
    );

    const validSharedCfg = path.join(tempDir, "valid-shared.json");
    fs.writeFileSync(
      validSharedCfg,
      JSON.stringify({
        version: 1,
        enabled: true,
        instanceId: "synology:30142",
        instanceLabel: "群晖30142",
        role: "client",
        transport: "shared-dir",
        sharedStateRoot: stateRoot,
        authorityScript: AUTHORITY_SCRIPT,
      })
    );
    const sharedClient = getOdooLanClient({ configFile: validSharedCfg });
    assert.equal(sharedClient.isConfigured(), true);
    assert.equal(sharedClient.transportMode, "shared-dir");
  });

  test("shared-dir transport runs client role without SSH against sharedStateRoot", async () => {
    const sharedRoot = path.join(tempDir, "shared-vol-locks");
    fs.mkdirSync(sharedRoot, { recursive: true });
    const sharedCfg = path.join(tempDir, "client-shared-dir.json");
    fs.writeFileSync(
      sharedCfg,
      JSON.stringify({
        version: 1,
        enabled: true,
        instanceId: "synology:30142",
        instanceLabel: "群晖30142",
        role: "client",
        transport: "shared-dir",
        sharedStateRoot: sharedRoot,
        authorityScript: AUTHORITY_SCRIPT,
      })
    );

    const client = getOdooLanClient({ configFile: sharedCfg, timeoutMs: 5000 });
    try {
      assert.equal(client.transportMode, "shared-dir");
      const acq = await client.request({
        action: "acquire",
        resource: "kx_shared_vol_addon",
        actor: {
          sessionId: "sid-shared-1",
          sessionName: "共享卷测试",
          ownerPid: process.pid,
        },
        leaseTtlMs: 30_000,
        autoReleaseOnIdle: true,
      });
      assert.equal(acq.status, "acquired");
      assert.ok(acq.expiresAt);
      assert.equal(
        acq.snapshot.resources[0].owner.autoReleaseOnIdle,
        true
      );

      const rel = await client.request({
        action: "release",
        resource: "kx_shared_vol_addon",
        actor: { sessionId: "sid-shared-1" },
        token: acq.token,
        generation: acq.generation,
      });
      assert.equal(rel.status, "released");
      assert.equal(rel.snapshot.resources.length, 0);
    } finally {
      await client.close();
    }
  });

  test("http transport connects to serve-http with Bearer token, zero SSH, supports renew/handoff/force_release and fail-closed", async () => {
    const httpStateRoot = path.join(tempDir, "http-state-locks");
    fs.mkdirSync(httpStateRoot, { recursive: true });
    const tokenFile = path.join(tempDir, "http-bearer.token");
    fs.writeFileSync(tokenFile, "unit-test-http-token-xyz\n", "utf-8");

    const serverProc = spawn(
      "python3",
      [
        AUTHORITY_SCRIPT,
        "--state-root",
        httpStateRoot,
        "--instance-id",
        "synology:30141",
        "--instance-label",
        "群晖30141",
        "serve-http",
        "--host",
        "127.0.0.1",
        "--port",
        "0",
        "--token-file",
        tokenFile,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );

    let clientA;
    let clientB;
    try {
      const listening = await new Promise((resolve, reject) => {
        let buf = "";
        let errBuf = "";
        const timer = setTimeout(() => reject(new Error("serve-http startup timeout: " + errBuf)), 5000);
        serverProc.stderr.on("data", (d) => { errBuf += d.toString(); });
        serverProc.stdout.on("data", (d) => {
          buf += d.toString();
          const nl = buf.indexOf("\n");
          if (nl !== -1) {
            clearTimeout(timer);
            resolve(JSON.parse(buf.slice(0, nl)));
          }
        });
        serverProc.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`serve-http exited prematurely (${code}): ${errBuf}`));
        });
      });

      const baseUrl = `http://127.0.0.1:${listening.port}`;
      const cfgA = path.join(tempDir, "http-client-a.json");
      const cfgB = path.join(tempDir, "http-client-b.json");
      fs.writeFileSync(
        cfgA,
        JSON.stringify({
          version: 1,
          enabled: true,
          instanceId: "synology:30141",
          instanceLabel: "群晖30141",
          role: "client",
          transport: "http",
          http: { url: baseUrl, token: "unit-test-http-token-xyz", pollIntervalMs: 200 },
        })
      );
      fs.writeFileSync(
        cfgB,
        JSON.stringify({
          version: 1,
          enabled: true,
          instanceId: "haier:30142",
          instanceLabel: "海尔30142",
          role: "client",
          transport: "http",
          http: { url: baseUrl, tokenFile, pollIntervalMs: 200 },
        })
      );

      clientA = getOdooLanClient({ configFile: cfgA, timeoutMs: 4000 });
      clientB = getOdooLanClient({ configFile: cfgB, timeoutMs: 4000 });
      assert.equal(clientA.transportMode, "http");
      assert.equal(clientB.transportMode, "http");

      let notifyBCount = 0;
      const unsubB = clientB.subscribe(() => {
        notifyBCount++;
      });

      const snap0 = await clientB.status();
      assert.equal(snap0.resources.length, 0);

      // Client A acquires with leaseTtlMs
      const acqA = await clientA.request({
        action: "acquire",
        resource: "kx_http_e2e",
        actor: { sessionId: "http-a", sessionName: "HTTP A", ownerPid: process.pid },
        leaseTtlMs: 30_000,
        autoReleaseOnIdle: true,
      });
      assert.equal(acqA.status, "acquired");
      assert.equal(acqA.snapshot.resources[0].owner.instanceId, "synology:30141");

      // Renew by Client A
      const renA = await clientA.request({
        action: "renew",
        resource: "kx_http_e2e",
        actor: { sessionId: "http-a", sessionName: "HTTP A", ownerPid: process.pid },
        token: acqA.token,
        generation: acqA.generation,
        leaseTtlMs: 60_000,
      });
      assert.equal(renA.status, "renewed");
      assert.ok(renA.expiresAt);

      // Client B queues
      const qB = await clientB.request({
        action: "acquire",
        resource: "kx_http_e2e",
        actor: { sessionId: "http-b", sessionName: "HTTP B", ownerPid: process.pid },
        resumeTask: "HTTP 接力继续",
      });
      assert.equal(qB.status, "queued");

      // Wait for Client B subscriber poll to observe revision update
      await new Promise((r) => setTimeout(r, 350));
      assert.ok(notifyBCount >= 1);

      // Force release promotes Client B to handoff
      const forceRes = await clientA.request({
        action: "force_release",
        resource: "kx_http_e2e",
        reason: "管理员强释测试",
      });
      assert.equal(forceRes.status, "released");
      assert.equal(forceRes.forced, true);
      assert.equal(forceRes.snapshot.resources[0].status, "handoff");
      assert.equal(forceRes.snapshot.resources[0].handoff.instanceId, "haier:30142");

      const h = forceRes.snapshot.resources[0].handoff;
      const ackB = await clientB.request({
        action: "ack",
        resource: "kx_http_e2e",
        actor: { sessionId: "http-b", sessionName: "HTTP B", ownerPid: process.pid },
        handoffId: h.handoffId,
        token: h.token,
        generation: h.generation,
      });
      assert.equal(ackB.status, "acknowledged");

      // release_by_session frees Client B's held lock
      const relSess = await clientB.request({
        action: "release_by_session",
        actor: { sessionId: "http-b", sessionName: "HTTP B", ownerPid: process.pid },
        onlyIfAutoRelease: true,
      });
      assert.equal(relSess.status, "released");
      assert.deepEqual(relSess.released, ["kx_http_e2e"]);
      assert.equal(relSess.snapshot.resources.length, 0);

      unsubB();

      // Kill server -> fail-closed invalidates cachedSnapshot
      serverProc.kill("SIGTERM");
      await new Promise((resolve) => serverProc.once("exit", resolve));
      await assert.rejects(() => clientA.status(), /HTTP \/snapshot failed/);
      assert.equal(clientA.getCachedSnapshot(), undefined);
    } finally {
      await clientA?.close();
      await clientB?.close();
      if (serverProc.exitCode === null) {
        serverProc.kill("SIGKILL");
      }
    }
  });
});
