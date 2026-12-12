import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
assert.match(pkg.version, /^1\.(?:2[0-9]|[3-9]\d)\.\d+$/);
assert.match(freezeBudget.baselineVersion, /^1\.(?:2\d|[3-9]\d)\.\d+$/);
assert.ok(freezeBudget.maxTotalLines <= 1769, `Expected freeze budget <= 1769, got ${freezeBudget.maxTotalLines}`);

const tmpBase = process.platform === "linux" && tmpdir() === "/tmp" ? "/var/tmp" : tmpdir();
const tmpRoot = mkdtempSync(join(tmpBase, "awp-v120-gate-"));
const agentDir = join(tmpRoot, "agent");
const projectDir = join(tmpRoot, "pi-cwd-20261203");
mkdirSync(join(agentDir, "sessions", "gate-project"), { recursive: true });
mkdirSync(projectDir, { recursive: true });

// Register projectDir in a minimal session file so /api/files recognizes it as an allowed root.
const seedSessionId = "12000000-0000-4000-8000-000000000001";
writeFileSync(
  join(agentDir, "sessions", "gate-project", `${seedSessionId}.jsonl`),
  JSON.stringify({ type: "session", version: 3, id: seedSessionId, timestamp: "2026-12-03T02:00:00.000Z", cwd: projectDir }) + "\n",
  "utf8",
);
writeFileSync(join(projectDir, "seed.txt"), "hello v1.20.0", "utf8");

async function getFreePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((err) => (err ? reject(err) : resolve())));
  return port;
}

function encodeApiSegments(targetPath) {
  return targetPath
    .split(/[\\/]+/)
    .filter((seg, i) => !(i === 0 && seg === ""))
    .map(encodeURIComponent)
    .join("/");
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

  // Case 1: /api/health returns pkg.version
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

  // Case 3: GET /api/web-plugins returns 200 { cards: [] } cleanly without error
  const webPluginsRes = await ctx.request.get(
    `${origin}/api/web-plugins?session=nonexistent&cwd=${encodeURIComponent(projectDir)}`,
  );
  assert.equal(webPluginsRes.status(), 200);
  const webPluginsJson = await webPluginsRes.json();
  assert.deepEqual(webPluginsJson, { cards: [] });

  // Case 4: /api/files mkdir -> move -> delete round-trip & cleanup
  const rootSegs = encodeApiSegments(projectDir);
  const mkdirRes = await ctx.request.post(`${origin}/api/files/${rootSegs}?type=mkdir`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: { name: "v120-docs" },
  });
  assert.equal(mkdirRes.status(), 200);
  assert.ok(existsSync(join(projectDir, "v120-docs")));

  const seedSegs = encodeApiSegments(join(projectDir, "seed.txt"));
  const moveRes = await ctx.request.post(`${origin}/api/files/${seedSegs}?type=move`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: { destination: join(projectDir, "v120-docs"), name: "moved.txt" },
  });
  assert.equal(moveRes.status(), 200);
  assert.ok(existsSync(join(projectDir, "v120-docs", "moved.txt")));

  const dirSegs = encodeApiSegments(join(projectDir, "v120-docs"));
  const deleteRes = await ctx.request.post(`${origin}/api/files/${dirSegs}?type=delete`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: {},
  });
  assert.equal(deleteRes.status(), 200);
  assert.equal(existsSync(join(projectDir, "v120-docs")), false);

  // Case 5: Real browser homepage displays pkg.version and loads enhancements + Settings cleanly with 0 errors
  const versionLabel = `v${pkg.version}`;
  const page = await ctx.newPage();
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  const http5xx = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("response", (res) => { if (res.status() >= 500) http5xx.push(`${res.status()} ${res.url()}`); });

  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__PI_WEB_ENHANCEMENTS_LOADED__), {}, { timeout: 25_000 });
  await page.waitForFunction((v) => document.body.innerText.includes(v), versionLabel, { timeout: 15_000 });
  const bodyText = await page.locator("body").innerText();
  assert.ok(bodyText.includes(versionLabel), `Expected homepage to display ${versionLabel}`);

  await page.locator('[data-pi-element="open-settings"], button[title*="设置"], button[aria-label*="设置"], [data-shortcut-id="general"]').first().click();
  const dialog = page.locator('[role="dialog"], .settings-modal').first();
  await dialog.waitFor({ state: "visible", timeout: 10_000 });
  await page.locator(".settings-section-tab").filter({ hasText: "增强插件" }).click();
  await page.locator(".pi-enh-plugins-panel [data-module-row]").first().waitFor({ state: "visible", timeout: 15_000 });
  await page.keyboard.press("Escape").catch(() => {});

  assert.deepEqual(pageErrors, []);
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
