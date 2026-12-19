import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const mutexPath = join(projectRoot, "lib", "agent-state-mutex.cjs");
const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const originalFenceVerified = process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED;
const originalFenceId = process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ID;
const originalFenceAt = process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ARCHIVED_AT;

const jiti = createJiti(import.meta.url, {
  alias: { "@": projectRoot },
  interopDefault: true,
  moduleCache: false,
});

const { isLockBusyError, retryOnLockBusy } = await jiti.import("./lock-busy-retry.ts");
const { createStateStore } = await jiti.import("./enhancement-state-store.cjs");
const { GET: enhGet } = await jiti.import("../app/api/enhancement-state/route.ts");
const { POST: fencePost } = await jiti.import("../app/api/archive-intent-fence/route.ts");

const tempDirs = [];
function makeAgentDir(prefix = "pi-lock-retry-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  writeFileSync(
    join(dir, "models.json"),
    JSON.stringify({ providers: {}, archivedSessions: [] }),
    "utf8",
  );
  const store = createStateStore({ agentDir: dir });
  store.initializeFromLegacy({ modelsConfigPath: join(dir, "models.json") });
  return dir;
}

async function spawnLockHolder(agentDir, holdMs) {
  const script = `
const { tryAcquireLockSync, releaseLockSync } = require(${JSON.stringify(mutexPath)});
const h = tryAcquireLockSync(${JSON.stringify(agentDir)});
if (!h) process.exit(2);
process.stdout.write("LOCKED");
setTimeout(() => { releaseLockSync(h); process.exit(0); }, ${Math.max(10, holdMs)});
`;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
  const closed = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("close", resolve);
  });
  await new Promise((resolve, reject) => {
    let out = "";
    let errOut = "";
    child.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
      if (out.includes("LOCKED")) resolve();
    });
    child.stderr.on("data", (chunk) => { errOut += chunk.toString("utf8"); });
    child.once("exit", (code) => {
      if (!out.includes("LOCKED")) reject(new Error(`lock holder exited early: ${code}; stderr=${errOut}`));
    });
  });
  return { child, closed };
}

after(() => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  if (originalFenceVerified === undefined) delete process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED;
  else process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED = originalFenceVerified;
  if (originalFenceId === undefined) delete process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ID;
  else process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ID = originalFenceId;
  if (originalFenceAt === undefined) delete process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ARCHIVED_AT;
  else process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ARCHIVED_AT = originalFenceAt;
  for (const dir of tempDirs) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

test("retryOnLockBusy retries transient LOCK_BUSY and fails closed on stale or non-lock errors", async () => {
  assert.equal(isLockBusyError(Object.assign(new Error("busy"), { code: "LOCK_BUSY" })), true);
  assert.equal(isLockBusyError(Object.assign(new Error("LOCK_STALE_REQUIRES_RECOVERY"), { code: "LOCK_STALE_REQUIRES_RECOVERY" })), false);

  let attempts = 0;
  const recovered = await retryOnLockBusy(
    () => {
      attempts += 1;
      if (attempts < 4) {
        const err = new Error("LOCK_BUSY: temporary");
        err.code = "LOCK_BUSY";
        throw err;
      }
      return "ok";
    },
    { timeoutMs: 600, intervalMs: 10 },
  );
  assert.equal(recovered, "ok");
  assert.equal(attempts, 4);

  let staleAttempts = 0;
  const start = performance.now();
  await assert.rejects(
    () =>
      retryOnLockBusy(
        () => {
          staleAttempts += 1;
          const err = new Error("LOCK_STALE_REQUIRES_RECOVERY: stale");
          err.code = "LOCK_STALE_REQUIRES_RECOVERY";
          throw err;
        },
        { timeoutMs: 600, intervalMs: 20 },
      ),
    (err) => err?.code === "LOCK_STALE_REQUIRES_RECOVERY",
  );
  assert.equal(staleAttempts, 1);
  assert.ok(performance.now() - start < 150, "stale lock must fail fast without retrying");
});

test("GET /api/enhancement-state recovers from transient <200ms cross-process LOCK_BUSY and stays 503 on >600ms hold", async () => {
  const agentDir = makeAgentDir("pi-enh-get-retry-");
  process.env.PI_CODING_AGENT_DIR = agentDir;

  // 1. Transient cross-process lock cleared within ~140ms -> 200 OK
  const holder1 = await spawnLockHolder(agentDir, 140);
  const resOk = await enhGet(new NextRequest("http://127.0.0.1:30141/api/enhancement-state"));
  await holder1.closed;
  assert.equal(resOk.status, 200);
  const bodyOk = await resOk.json();
  assert.equal(bodyOk.ok, true);

  // 2. Sustained cross-process lock (>600ms) -> 503 LOCK_BUSY with Retry-After: 1
  const holder2 = await spawnLockHolder(agentDir, 1500);
  try {
    const start = performance.now();
    const resBusy = await enhGet(new NextRequest("http://127.0.0.1:30141/api/enhancement-state"));
    const elapsed = performance.now() - start;
    assert.equal(resBusy.status, 503);
    assert.equal(resBusy.headers.get("Retry-After"), "1");
    assert.ok(elapsed >= 500, `expected bounded retry wait, got ${elapsed}ms`);
    const bodyBusy = await resBusy.json();
    assert.equal(bodyBusy.error, "LOCK_BUSY");
  } finally {
    holder2.child.kill("SIGTERM");
    await holder2.closed;
  }

  // 3. Stale lock -> immediate 503 LOCK_STALE_REQUIRES_RECOVERY
  const crashScript = `require(${JSON.stringify(mutexPath)}).withAgentStateLockSync(${JSON.stringify(agentDir)}, () => process.kill(process.pid, 'SIGKILL'));`;
  const child = spawn(process.execPath, ["-e", crashScript]);
  await new Promise((resolve) => child.on("close", resolve));

  const staleStart = performance.now();
  const resStale = await enhGet(new NextRequest("http://127.0.0.1:30141/api/enhancement-state"));
  assert.equal(resStale.status, 503);
  assert.ok(performance.now() - staleStart < 200, "stale lock should fail closed immediately");
  const bodyStale = await resStale.json();
  assert.equal(bodyStale.error, "LOCK_STALE_REQUIRES_RECOVERY");
});

test("POST /api/archive-intent-fence retries transient <200ms cross-process LOCK_BUSY and returns 503 Retry-After on sustained lock", async () => {
  const agentDir = makeAgentDir("pi-fence-retry-");
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED = "1";
  process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ID = "sess-fence-1";
  process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ARCHIVED_AT = "1700000000000";

  const makeReq = () =>
    new NextRequest("http://127.0.0.1:30141/api/archive-intent-fence", {
      method: "POST",
      headers: { "Content-Type": "application/json", host: "127.0.0.1:30141" },
      body: JSON.stringify({ id: "sess-fence-1", archivedAt: 1700000000000 }),
    });

  // 1. Transient lock cleared in ~140ms
  const holder1 = await spawnLockHolder(agentDir, 140);
  const resOk = await fencePost(makeReq());
  await holder1.closed;
  assert.equal(resOk.status, 200);
  const bodyOk = await resOk.json();
  assert.equal(bodyOk.ok, true);

  // 2. Sustained lock >600ms
  const holder2 = await spawnLockHolder(agentDir, 1500);
  try {
    const resBusy = await fencePost(makeReq());
    assert.equal(resBusy.status, 503);
    assert.equal(resBusy.headers.get("Retry-After"), "1");
  } finally {
    holder2.child.kill("SIGTERM");
    await holder2.closed;
  }
});
