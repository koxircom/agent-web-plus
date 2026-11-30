import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.ok(existsSync(join(root, ".next/BUILD_ID")), "Missing .next/BUILD_ID — run npm run build first");

const tmpBase = process.platform === "linux" && tmpdir() === "/tmp" ? "/var/tmp" : tmpdir();
const tmpRoot = mkdtempSync(join(tmpBase, "awp-v114-gate-"));
const agentDir = join(tmpRoot, "agent");
const stateDir = join(agentDir, "state");
const odooStateDir = join(tmpRoot, "odoo-locks");
const projectDir = join(tmpRoot, "project");
const nonGitDir = join(tmpRoot, "non-git");

console.log(`[v1.14.0 Gate] tmpRoot=${tmpRoot}`);

async function getFreePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((err) => (err ? reject(err) : resolve())));
  return port;
}

function assertCleanPage(pageErrors, http5xx, label) {
  assert.deepEqual(pageErrors, [], `${label}: unexpected pageerror: ${pageErrors.join("; ")}`);
  assert.deepEqual(http5xx, [], `${label}: unexpected HTTP 5xx: ${http5xx.join("; ")}`);
}

async function waitEnhancementsReady(page) {
  await page.waitForFunction(() => Boolean(window.__PI_WEB_ENHANCEMENTS_LOADED__), {}, { timeout: 25_000 });
}

let server;
let httpAuthority;
let browser;
const serverLogStream = createWriteStream(join(tmpRoot, "server.log"));

try {
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(odooStateDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(nonGitDir, { recursive: true });

  // Prepare real Git repo for /api/worktrees Case 4
  execFileSync("git", ["init", "-b", "main"], { cwd: projectDir });
  execFileSync("git", ["config", "user.name", "AWP E2E"], { cwd: projectDir });
  execFileSync("git", ["config", "user.email", "e2e@awp.invalid"], { cwd: projectDir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: projectDir });
  writeFileSync(join(projectDir, "README.md"), "# AWP v1.14.0 E2E\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: projectDir });
  execFileSync("git", ["commit", "-m", "chore: initial repo"], { cwd: projectDir });

  // 1. Start real Python zero-SSH serve-http authority subprocess
  const odooPort = await getFreePort();
  const odooToken = crypto.randomBytes(16).toString("hex");
  const odooBaseUrl = `http://127.0.0.1:${odooPort}`;

  let httpAuthorityStderr = "";
  httpAuthority = spawn(
    "python3",
    [
      join(root, "bin/odoo-addon-lock.py"),
      "--state-root",
      odooStateDir,
      "serve-http",
      "--host",
      "127.0.0.1",
      "--port",
      String(odooPort),
      "--token",
      odooToken,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        PI_CODING_AGENT_DIR: agentDir,
        PI_AGENT_DIR: agentDir,
        HOME: tmpRoot,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  httpAuthority.stdout.pipe(serverLogStream, { end: false });
  httpAuthority.stderr.pipe(serverLogStream, { end: false });
  httpAuthority.stderr.on("data", (chunk) => {
    if (httpAuthorityStderr.length < 4000) httpAuthorityStderr += chunk.toString("utf8");
  });

  for (let i = 0; i < 60; i += 1) {
    if (httpAuthority.exitCode !== null) {
      throw new Error(`serve-http exited early with code ${httpAuthority.exitCode}${httpAuthorityStderr ? `: ${httpAuthorityStderr.trim()}` : ""}`);
    }
    const h = await fetch(`${odooBaseUrl}/health`, {
      headers: { Authorization: `Bearer ${odooToken}` },
    }).catch(() => null);
    if (h?.ok) break;
    assert(i < 59, "Timed out waiting for odoo-addon-lock.py serve-http /health");
    await delay(100);
  }

  // Write client config pointing to zero-SSH HTTP endpoint
  writeFileSync(
    join(stateDir, "odoo-lan-config.json"),
    JSON.stringify(
      {
        version: 1,
        enabled: true,
        role: "client",
        transport: "http",
        instanceId: "e2e:30141",
        instanceLabel: "E2E节点30141",
        authorityScript: join(root, "bin/odoo-addon-lock.py"),
        http: {
          url: odooBaseUrl,
          token: odooToken,
          pollIntervalMs: 1000,
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  // 2. Start Next.js production server
  const port = await getFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const password = crypto.randomUUID();
  const childEnv = { ...process.env };
  delete childEnv.PI_WEB_DURABLE_EXTERNAL;

  server = spawn(
    process.execPath,
    [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: root,
      env: {
        ...childEnv,
        PI_CODING_AGENT_DIR: agentDir,
        PI_AGENT_DIR: agentDir,
        PI_WEB_DURABLE_DATA_DIR: agentDir,
        PI_WEB_PASSWORD: password,
        PI_WEB_ALLOWED_ROOTS: `${projectDir},${nonGitDir}`,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  server.stdout.pipe(serverLogStream, { end: false });
  server.stderr.pipe(serverLogStream, { end: false });

  for (let i = 0; i < 120; i += 1) {
    assert.equal(server.exitCode, null, `next start exited early with code ${server.exitCode}`);
    const r = await fetch(`${origin}/api/health`).catch(() => null);
    if (r?.ok) break;
    assert(i < 119, "Timed out waiting for Next server readiness");
    await delay(200);
  }

  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  const sessionToken = `v1.${Math.floor(Date.now() / 1000) + 3600}.${crypto.randomBytes(16).toString("hex")}`;
  const sig = crypto.createHmac("sha256", password).update(`pi-web-session:${sessionToken}`).digest("hex");
  await ctx.addCookies([{ name: "pi_web_session", value: `${sessionToken}.${sig}`, url: origin }]);
  await ctx.addInitScript(() => {
    localStorage.setItem("pi-locale", "zh-CN");
    localStorage.setItem("pi-theme", "dark");
  });

  const page = await ctx.newPage();
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  const http5xx = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("response", (res) => {
    if (res.status() >= 500) http5xx.push(`${res.status()} ${res.url()}`);
  });

  // -------------------------------------------------------------------------
  // Case 1: Zero-SSH serve-http lock acquisition & GET /api/collaboration DTO
  // -------------------------------------------------------------------------
  console.log("[Case 1] Checking HTTP zero-SSH lock projection & privacy boundary...");
  const acq1Res = await fetch(`${odooBaseUrl}/command`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${odooToken}`,
      "Content-Type": "application/json",
      "X-Odoo-Instance-Id": "e2e:30142",
      "X-Odoo-Instance-Label": encodeURIComponent("E2E权威端30142"),
    },
    body: JSON.stringify({
      action: "acquire",
      instanceId: "e2e:30142",
      instanceLabel: "E2E权威端30142",
      resource: "kx_customer_showcase",
      leaseTtlMs: 300_000,
      reason: "测试站门户部署验收",
      actor: {
        sessionId: "11111111-1111-4111-8111-111111111111",
        sessionName: "展单门户绿主题修复",
        ownerPid: process.pid,
      },
    }),
  });
  assert.equal(acq1Res.status, 200, "HTTP /command acquire must succeed");
  const acq1Json = await acq1Res.json();
  assert.equal(acq1Json.ok, true);
  assert.equal(acq1Json.result.status, "acquired");

  await page.goto(`${origin}/?cwd=${encodeURIComponent(projectDir)}`, { waitUntil: "domcontentloaded" });
  await waitEnhancementsReady(page);

  const collabApiRes = await ctx.request.get(`${origin}/api/collaboration`);
  assert.equal(collabApiRes.status(), 200);
  const collabText = await collabApiRes.text();
  const collabJson = JSON.parse(collabText);
  assert.equal(collabJson.capabilities.odooTransport, "http");
  const odooItem = collabJson.resources.find((r) => r.key === "odoo:kx_customer_showcase");
  assert.ok(odooItem, "Expected odoo:kx_customer_showcase in GET /api/collaboration");
  assert.equal(odooItem.transportMode, "http");
  assert.ok((odooItem.remainingSeconds ?? 0) > 0, "Expected positive remainingSeconds");
  assert.ok(!collabText.includes("11111111-1111"), "Must NOT leak internal session UUID");
  assert.ok(!collabText.includes(acq1Json.result.token), "Must NOT leak lock grant token");
  assert.ok(!collabText.includes('"generation"'), "Must NOT leak internal generation");

  const opener = page.locator('button[data-shortcut-id="general"]');
  await opener.click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible" });
  await dialog.getByRole("button", { name: "协作接力", exact: true }).click();
  const panel = dialog.locator('.settings-section-host[data-section-id="collaboration"]');
  await panel.getByText("HTTP 免 SSH", { exact: true }).first().waitFor({ state: "visible" });
  await panel.getByText("Odoo: kx_customer_showcase", { exact: true }).waitFor({ state: "visible" });
  assertCleanPage(pageErrors, http5xx, "Case 1");
  console.log("[Case 1] PASSED");

  // -------------------------------------------------------------------------
  // Case 2: TTL expiration auto-reaps stale lock & promotes queued FIFO waiter
  // -------------------------------------------------------------------------
  console.log("[Case 2] Checking TTL expiry auto-reap & FIFO waiter promotion...");
  const shortRes = await fetch(`${odooBaseUrl}/command`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${odooToken}`,
      "Content-Type": "application/json",
      "X-Odoo-Instance-Id": "e2e:30141",
      "X-Odoo-Instance-Label": encodeURIComponent("E2E节点30141"),
    },
    body: JSON.stringify({
      action: "acquire",
      instanceId: "e2e:30141",
      instanceLabel: "E2E节点30141",
      resource: "short_lease_mod",
      leaseTtlMs: 5000,
      actor: {
        sessionId: "22222222-2222-4222-8222-222222222222",
        sessionName: "短租约测试会话1",
        ownerPid: process.pid,
      },
    }),
  });
  assert.equal((await shortRes.json()).result.status, "acquired");

  const waitRes = await fetch(`${odooBaseUrl}/command`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${odooToken}`,
      "Content-Type": "application/json",
      "X-Odoo-Instance-Id": "e2e:30141",
      "X-Odoo-Instance-Label": encodeURIComponent("E2E节点30141"),
    },
    body: JSON.stringify({
      action: "acquire",
      instanceId: "e2e:30141",
      instanceLabel: "E2E节点30141",
      resource: "short_lease_mod",
      reason: "等待短租约到期接力",
      resumeTask: "接力部署 short_lease_mod",
      actor: {
        sessionId: "33333333-3333-4333-8333-333333333333",
        sessionName: "接力排队会话2",
        ownerPid: process.pid,
      },
    }),
  });
  assert.equal((await waitRes.json()).result.status, "queued");

  await delay(5400);
  const reapBtn = panel.getByRole("button", { name: "清理过期锁", exact: true });
  await reapBtn.click();
  await panel.getByText(/已清理 \d+ 项过期锁|当前没有已过期的协作锁需要清理/).waitFor({ state: "visible", timeout: 10_000 });

  const afterReapSnap = await (await fetch(`${odooBaseUrl}/snapshot`, {
    headers: { Authorization: `Bearer ${odooToken}` },
  })).json();
  const promoted = afterReapSnap.resources.find((r) => r.resource === "short_lease_mod");
  assert.equal(promoted?.status, "handoff", "Expired lock must auto-promote queued waiter into handoff");
  assert.equal(promoted?.handoff?.sessionName, "接力排队会话2");
  assertCleanPage(pageErrors, http5xx, "Case 2");
  console.log("[Case 2] PASSED");

  // -------------------------------------------------------------------------
  // Case 3: Two-step inline safe force release clears held locks cleanly
  // -------------------------------------------------------------------------
  console.log("[Case 3] Checking two-step UI inline force_release...");
  await panel.getByRole("button", { name: "刷新状态", exact: true }).click();
  const card = panel.locator(".settings-collaboration-card", { hasText: "Odoo: kx_customer_showcase" });
  await card.waitFor({ state: "visible" });
  await card.getByRole("button", { name: "释放锁", exact: true }).click();
  await card.getByText(/持有会话当前未在运行|该会话仍在运行/).waitFor({ state: "visible" });
  await card.getByRole("button", { name: "确认强制释放", exact: true }).click();
  await panel.getByText(/已强制释放资源锁/).waitFor({ state: "visible", timeout: 10_000 });
  await card.waitFor({ state: "hidden", timeout: 10_000 });
  assertCleanPage(pageErrors, http5xx, "Case 3");
  console.log("[Case 3] PASSED");

  // -------------------------------------------------------------------------
  // Case 4: /api/worktrees Git vs non-Git diagnostics
  // -------------------------------------------------------------------------
  console.log("[Case 4] Checking /api/worktrees gitAvailable & unavailableReason...");
  const wtGitRes = await ctx.request.get(`${origin}/api/worktrees?cwd=${encodeURIComponent(projectDir)}`);
  assert.equal(wtGitRes.status(), 200);
  const wtGitJson = await wtGitRes.json();
  assert.equal(wtGitJson.isGit, true);
  assert.equal(wtGitJson.gitAvailable, true);
  assert.equal(wtGitJson.unavailableReason, null);

  const valNonGitRes = await ctx.request.post(`${origin}/api/cwd/validate`, {
    headers: { Origin: origin, "Content-Type": "application/json" },
    data: { cwd: nonGitDir, engine: "pi" },
  });
  assert.equal(valNonGitRes.status(), 200, "POST /api/cwd/validate for nonGitDir must succeed");

  const wtNonGitRes = await ctx.request.get(`${origin}/api/worktrees?cwd=${encodeURIComponent(nonGitDir)}`);
  assert.equal(wtNonGitRes.status(), 200);
  const wtNonGitJson = await wtNonGitRes.json();
  assert.equal(wtNonGitJson.isGit, false);
  assert.equal(wtNonGitJson.gitAvailable, true);
  assert.equal(wtNonGitJson.unavailableReason, "not-git-repo");

  assertCleanPage(pageErrors, http5xx, "Case 4");
  console.log("[Case 4] PASSED");

  await ctx.close();
  console.log(JSON.stringify({ status: "PASSED", cases: 4, pageErrors: 0, http5xx: 0 }));
} catch (err) {
  const activePage = browser?.contexts().flatMap((c) => c.pages()).at(-1);
  if (activePage) {
    const failDir = join(root, "test-results", "awp-v114-gate");
    mkdirSync(failDir, { recursive: true });
    await activePage.screenshot({ path: join(failDir, "failure.png") }).catch(() => {});
  }
  throw err;
} finally {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await Promise.race([once(server, "exit"), delay(5000).then(() => { if (server.exitCode === null) server.kill("SIGKILL"); })]);
  }
  if (httpAuthority && httpAuthority.exitCode === null) {
    httpAuthority.kill("SIGTERM");
    await Promise.race([once(httpAuthority, "exit"), delay(3000).then(() => { if (httpAuthority.exitCode === null) httpAuthority.kill("SIGKILL"); })]);
  }
  serverLogStream.end();
  rmSync(tmpRoot, { recursive: true, force: true });
}
