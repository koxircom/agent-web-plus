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
const freezeBudget = JSON.parse(readFileSync(join(root, "enhancements", "modules", "freeze-budget.json"), "utf8"));
assert.ok(freezeBudget.maxTotalLines < 1800, `Expected freeze budget < 1800, got ${freezeBudget.maxTotalLines}`);

const tmpBase = process.platform === "linux" && tmpdir() === "/tmp" ? "/var/tmp" : tmpdir();
const tmpRoot = mkdtempSync(join(tmpBase, "awp-v118-gate-"));
const agentDir = join(tmpRoot, "agent");
mkdirSync(agentDir, { recursive: true });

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

  // Case 1: /api/health returns 1.18.0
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

  // Case 3: deliveryMode: "app" save & strict masking
  const saveAppRes = await ctx.request.post(`${origin}/api/notifications/feishu`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: {
      action: "save",
      enabled: true,
      deliveryMode: "app",
      appId: "cli_test_v118_placeholder",
      appSecret: "v118-app-secret-never-leak",
      receiveId: "oc_test_chat_placeholder",
      receiveIdType: "chat_id",
      callbackEncryptKey: "v118-encrypt-key-never-leak",
      callbackVerificationToken: "v118-cb-token-never-leak",
      messageFormat: "interactive",
    },
  });
  assert.equal(saveAppRes.status(), 200);
  const saveAppJson = await saveAppRes.json();
  assert.equal(saveAppJson.ok, true);
  assert.equal(saveAppJson.summary.deliveryMode, "app");
  assert.equal(saveAppJson.summary.hasAppSecret, true);
  assert.equal(saveAppJson.summary.hasCallbackEncryptKey, true);
  assert.equal(saveAppJson.summary.hasCallbackToken, true);
  assert.doesNotMatch(JSON.stringify(saveAppJson), /v118-app-secret-never-leak|v118-encrypt-key-never-leak|v118-cb-token-never-leak/);

  const getAfterRes = await ctx.request.get(`${origin}/api/notifications/feishu`);
  assert.equal(getAfterRes.status(), 200);
  const getAfterText = await getAfterRes.text();
  assert.doesNotMatch(getAfterText, /v118-app-secret-never-leak|v118-encrypt-key-never-leak|v118-cb-token-never-leak/);

  // Case 4: Real browser homepage + Settings -> "增强插件" panel renders cleanly with 0 errors
  const page = await ctx.newPage();
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  const consoleErrors = [];
  const http5xx = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("response", (res) => { if (res.status() >= 500) http5xx.push(`${res.status()} ${res.url()}`); });

  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__PI_WEB_ENHANCEMENTS_LOADED__), {}, { timeout: 25_000 });
  await page.waitForFunction((v) => document.body.innerText.includes(v), `v${pkg.version}`, { timeout: 15_000 });
  const bodyText = await page.locator("body").innerText();
  assert.match(bodyText, new RegExp(`v${pkg.version.replace(/\./g, "\\.")}`));

  await page.locator('[data-pi-element="open-settings"], button[title*="设置"], button[aria-label*="设置"], [data-shortcut-id="general"]').first().click();
  const dialog = page.locator('[role="dialog"], .settings-modal').first();
  await dialog.waitFor({ state: "visible", timeout: 10_000 });
  await page.locator('.settings-section-tab').filter({ hasText: '增强插件' }).click();
  await page.locator('.pi-enh-plugins-panel [data-module-row]').first().waitFor({ state: "visible", timeout: 15_000 });

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors.filter((t) => t.includes("Error mounting settings host")), []);
  assert.deepEqual(http5xx, []);

  await ctx.close();
  console.log(JSON.stringify({ status: "PASSED", version: pkg.version, freezeMaxTotalLines: freezeBudget.maxTotalLines }));
} finally {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await Promise.race([once(server, "exit"), delay(5000).then(() => { if (server.exitCode === null) server.kill("SIGKILL"); })]);
  }
  serverLogStream.end();
  rmSync(tmpRoot, { recursive: true, force: true });
}
