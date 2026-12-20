import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.ok(existsSync(join(root, ".next/BUILD_ID")), "Missing .next/BUILD_ID — run npm run build first");

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const enhManifest = JSON.parse(readFileSync(join(root, "enhancements", "modules", "manifest.json"), "utf8"));
assert.equal(enhManifest.retired, true);
assert.equal(enhManifest.runtimeMode, "native-ts");

const tmpBase = process.platform === "linux" && tmpdir() === "/tmp" ? "/var/tmp" : tmpdir();
const tmpRoot = mkdtempSync(join(tmpBase, "awp-v119-gate-"));
const agentDir = join(tmpRoot, "agent");
const projectDir = join(tmpRoot, "pi-cwd-20261203");
mkdirSync(agentDir, { recursive: true });
mkdirSync(projectDir, { recursive: true });

async function getFreePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((err) => (err ? reject(err) : resolve())));
  return port;
}

let server;
let browser;
const serverLogStream = createWriteStream(join(tmpRoot, "server.log"));

try {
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
        HOME: tmpRoot,
        PI_CODING_AGENT_DIR: agentDir,
        PI_AGENT_DIR: agentDir,
        PI_WEB_DURABLE_DATA_DIR: agentDir,
        PI_WEB_PASSWORD: password,
        NEXT_TELEMETRY_DISABLED: "1",
        PI_WEB_DISABLE_FEISHU_NOTIFICATIONS: "1",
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

  // Case 1: /api/health returns 1.19.0
  const healthRes = await fetch(`${origin}/api/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.version, pkg.version);

  // Case 2: fail-closed 503 when Feishu callbackVerificationToken is unconfigured
  const cbRes503 = await fetch(`${origin}/api/notifications/feishu/callback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "url_verification", challenge: "test-ch", token: "any" }),
  });
  assert.equal(cbRes503.status, 503);

  // Authenticated browser & API context
  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN", serviceWorkers: "block" });
  const token = `v1.${Math.floor(Date.now() / 1000) + 3600}.${crypto.randomBytes(16).toString("hex")}`;
  const sig = crypto.createHmac("sha256", password).update(`pi-web-session:${token}`).digest("hex");
  await ctx.addCookies([{ name: "pi_web_session", value: `${token}.${sig}`, url: origin }]);
  await ctx.addInitScript(() => {
    localStorage.setItem("pi-locale", "zh-CN");
    localStorage.setItem("pi-theme", "dark");
  });

  // Case 3: Swarm budget validation + rollback_checkpoint 404 + /api/durable?includeEntries=1
  const badBudgetRes = await ctx.request.post(`${origin}/api/swarm`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: {
      goal: "budget check",
      cwd: projectDir,
      maxTotalCostUsd: -1,
      workers: [{ name: "coder", role: "Coder", task: "noop" }],
    },
  });
  assert.equal(badBudgetRes.status(), 400);

  const badTokensRes = await ctx.request.post(`${origin}/api/swarm`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: {
      goal: "token budget check",
      cwd: projectDir,
      maxTotalTokens: 0,
      workers: [{ name: "coder", role: "Coder", task: "noop" }],
    },
  });
  assert.equal(badTokensRes.status(), 400);

  const validBudgetRes = await ctx.request.post(`${origin}/api/swarm`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: {
      goal: "valid budget board",
      cwd: projectDir,
      autoStart: false,
      maxTotalCostUsd: 5,
      maxTotalTokens: 100000,
      workers: [{ name: "coder", role: "Coder", task: "noop" }],
    },
  });
  assert.equal(validBudgetRes.status(), 201);
  const validBudgetJson = await validBudgetRes.json();
  assert.equal(validBudgetJson.swarm.maxTotalCostUsd, 5);
  assert.equal(validBudgetJson.swarm.maxTotalTokens, 100000);
  await ctx.request.post(`${origin}/api/swarm/${encodeURIComponent(validBudgetJson.swarm.id)}`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: { action: "cleanup", force: true, deleteBoard: true },
  });

  const rollback404Res = await ctx.request.post(`${origin}/api/swarm/nonexistent-v119-board`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: { action: "rollback_checkpoint", checkpointRef: "refs/heads/nonexistent" },
  });
  assert.equal(rollback404Res.status(), 404);

  const durableRes = await ctx.request.get(`${origin}/api/durable?includeEntries=1`);
  assert.ok(durableRes.status() < 500, `Unexpected durable status ${durableRes.status()}`);

  // Case 4: Real browser homepage + # input + Settings (Models + 增强插件) + Swarm panel with 0 errors
  const page = await ctx.newPage();
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  const http5xx = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("response", (res) => { if (res.status() >= 500) http5xx.push(`${res.status()} ${res.url()}`); });

  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__PI_WEB_STANDALONE_VERSION__), {}, { timeout: 25_000 });
  await page.waitForFunction((v) => document.body.innerText.includes(v), `v${pkg.version}`, { timeout: 15_000 });
  const bodyText = await page.locator("body").innerText();
  assert.match(bodyText, new RegExp(`v${pkg.version.replace(/\./g, "\\.")}`));

  // Exercise # reference trigger in composer without runtime errors
  const composer = page.locator('[data-pi-native-composer-host] textarea, textarea').first();
  if (await composer.count()) {
    await composer.click();
    await composer.fill("#");
    await delay(150);
    await composer.fill("");
  }

  // Open Settings -> Models tab & 增强插件 tab
  await page.locator('[data-pi-element="open-settings"], button[title*="设置"], button[aria-label*="设置"], [data-shortcut-id="general"]').first().click();
  const dialog = page.locator('[role="dialog"], .settings-modal').first();
  await dialog.waitFor({ state: "visible", timeout: 10_000 });
  const modelsTab = page.locator(".settings-section-tab").filter({ hasText: "模型" }).first();
  if (await modelsTab.count()) {
    await modelsTab.click();
    await delay(150);
  }
  await page.locator(".settings-section-tab").filter({ hasText: "增强插件" }).click();
  await page.locator("[data-module-row]").first().waitFor({ state: "visible", timeout: 15_000 });
  await page.keyboard.press("Escape").catch(() => {});

  // Open Swarm panel cleanly via unified Tasks & Collab popover or direct trigger if present
  const tasksTrigger = page.locator('[data-topbar-panel-trigger="tasks"]:visible').first();
  if ((await tasksTrigger.count()) > 0) {
    await tasksTrigger.click();
    await page.locator('[data-swarm-trigger="true"]').first().waitFor({ state: "visible", timeout: 10_000 });
  } else {
    await page.locator('[data-topbar-overflow-trigger="true"]').click();
    await page.locator('[data-topbar-overflow-menu="true"] [data-topbar-panel-trigger="tasks"]').click();
    await page.locator('[data-swarm-trigger="true"]').first().waitFor({ state: "visible", timeout: 10_000 });
  }
  const swarmTrigger = page.locator('[data-swarm-trigger="true"]').first();
  if ((await swarmTrigger.count()) > 0) {
    await swarmTrigger.click();
    await page.locator('[data-swarm-panel="true"]').first().waitFor({ state: "visible", timeout: 10_000 });
  }

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(http5xx, []);

  await ctx.close();
  console.log(JSON.stringify({ status: "PASSED", version: pkg.version, runtimeMode: enhManifest.runtimeMode }));
} finally {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await Promise.race([once(server, "exit"), delay(5000).then(() => { if (server.exitCode === null) server.kill("SIGKILL"); })]);
  }
  serverLogStream.end();
  rmSync(tmpRoot, { recursive: true, force: true });
}
