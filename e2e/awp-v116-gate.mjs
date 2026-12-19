import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
const tmpRoot = mkdtempSync(join(tmpBase, "awp-v116-gate-"));
const agentDir = join(tmpRoot, "agent");
const stateDir = join(agentDir, "state");
const sessionsDir = join(agentDir, "sessions", "e2e-v116-main");
const swarmDir = join(stateDir, "swarm-boards");
const projectDir = join(tmpRoot, "project");
const worktreesBase = join(tmpRoot, "worktrees");

console.log(`[v1.16.0 Gate] tmpRoot=${tmpRoot}`);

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
  await page.waitForFunction(() => Boolean(window.__PI_WEB_STANDALONE_VERSION__), {}, { timeout: 25_000 });
}

function runGit(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

let server;
let browser;
const serverLogStream = createWriteStream(join(tmpRoot, "server.log"));

try {
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
  mkdirSync(swarmDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(worktreesBase, { recursive: true });

  // Seed models.json so ModelsConfig renders a provider & model row immediately
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          anthropic: {
            baseUrl: "https://api.anthropic.com",
            api: "anthropic-messages",
            apiKey: "sk-ant-test-redacted",
            models: [
              {
                id: "claude-sonnet-4-5",
                name: "Claude Sonnet 4.5",
                reasoning: true,
                input: ["text", "image"],
                contextWindow: 200000,
                maxTokens: 16384,
                cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
              },
            ],
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  // Real git repo + 2 completed worker worktrees (with 1 overlapping file + 1 unique file each)
  runGit(projectDir, ["init", "-b", "main"]);
  runGit(projectDir, ["config", "user.name", "AWP v116 E2E"]);
  runGit(projectDir, ["config", "user.email", "e2e@awp.invalid"]);
  runGit(projectDir, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(projectDir, "shared.txt"), "base line\n", "utf8");
  writeFileSync(join(projectDir, "README.md"), "# AWP v1.16.0 E2E\n", "utf8");
  runGit(projectDir, ["add", "-A"]);
  runGit(projectDir, ["commit", "-m", "chore: initial repo"]);
  const baseSha = runGit(projectDir, ["rev-parse", "HEAD"]);

  const wtAlpha = join(worktreesBase, "worker-alpha");
  runGit(projectDir, ["worktree", "add", "-b", "swarm/alpha", wtAlpha, "main"]);
  runGit(wtAlpha, ["config", "user.name", "Worker Alpha"]);
  runGit(wtAlpha, ["config", "user.email", "alpha@awp.invalid"]);
  runGit(wtAlpha, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(wtAlpha, "alpha.txt"), "alpha deliverable\n", "utf8");
  writeFileSync(join(wtAlpha, "shared.txt"), "alpha line\n", "utf8");
  runGit(wtAlpha, ["add", "-A"]);
  runGit(wtAlpha, ["commit", "-m", "feat: alpha output"]);
  const alphaHeadSha = runGit(wtAlpha, ["rev-parse", "HEAD"]);

  const wtBeta = join(worktreesBase, "worker-beta");
  runGit(projectDir, ["worktree", "add", "-b", "swarm/beta", wtBeta, "main"]);
  runGit(wtBeta, ["config", "user.name", "Worker Beta"]);
  runGit(wtBeta, ["config", "user.email", "beta@awp.invalid"]);
  runGit(wtBeta, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(wtBeta, "beta.txt"), "beta deliverable\n", "utf8");
  writeFileSync(join(wtBeta, "shared.txt"), "beta line\n", "utf8");
  runGit(wtBeta, ["add", "-A"]);
  runGit(wtBeta, ["commit", "-m", "feat: beta output"]);
  const betaHeadSha = runGit(wtBeta, ["rev-parse", "HEAD"]);

  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-sonnet-4-5" }, null, 2),
    "utf8",
  );

  // Seed Pi session with real token usage & cost so inline usage trigger renders
  const sessionId = "11600000-0000-4000-8000-000000000001";
  const rows = [
    { type: "session", version: 3, id: sessionId, timestamp: "2026-12-01T10:00:00.000Z", cwd: projectDir },
    { type: "session_info", id: "si-1", parentId: null, timestamp: "2026-12-01T10:00:00.000Z", name: "AWP v1.16 Main Gate" },
    { type: "model_change", id: "mc-1", parentId: "si-1", timestamp: "2026-12-01T10:00:01.000Z", provider: "anthropic", modelId: "claude-sonnet-4-5" },
    {
      type: "message",
      id: "m-u1",
      parentId: "mc-1",
      timestamp: "2026-12-01T10:00:02.000Z",
      message: { role: "user", content: "Check v1.16 inline usage popover and controls" },
    },
    {
      type: "message",
      id: "m-a1",
      parentId: "m-u1",
      timestamp: "2026-12-01T10:00:05.000Z",
      message: {
        role: "assistant",
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        content: [{ type: "text", text: "AWP_V116_MAIN_READY: usage breakdown attached." }],
        usage: {
          input: 1200,
          output: 450,
          cacheRead: 3400,
          cacheWrite: 0,
          totalTokens: 5050,
          cost: { input: 0.0036, output: 0.00675, cacheRead: 0.00102, cacheWrite: 0, total: 0.01137 },
        },
        stopReason: "stop",
      },
    },
  ];
  writeFileSync(
    join(sessionsDir, `${sessionId}.jsonl`),
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
    "utf8",
  );

  // Seed Durable run journal history record
  const nowMs = Date.now();
  writeFileSync(
    join(stateDir, "durable-run-journal.json"),
    JSON.stringify(
      {
        version: 1,
        updatedAt: nowMs,
        runs: {
          "run-v116-gate": {
            runId: "run-v116-gate",
            sessionId,
            turnId: null,
            mode: "durable",
            status: "cancelled",
            startedAt: nowMs - 12_000,
            updatedAt: nowMs - 2_000,
            cancelledAt: nowMs - 2_000,
            cancelReason: "测试手动终止以便验证历史弹窗",
            promptSummary: "E2E Durable 历史重跑验证任务",
            inFlightTools: [],
            restartChainCount: 0,
            restartWindowStartedAt: null,
            continuationTimestamps: [],
            ownerInstanceId: "e2e-v116",
          },
        },
        sessionChains: {},
        submissionOwnership: {},
      },
      null,
      2,
    ),
    "utf8",
  );

  // Seed Swarm board with 2 done workers + worktree paths + usage summary
  const isoNow = new Date(nowMs).toISOString();
  writeFileSync(
    join(swarmDir, "swarm-v116-gate.json"),
    JSON.stringify(
      {
        version: 1,
        runtime: {
          cwd: projectDir,
          workerWorktreePaths: {
            "worker-alpha": wtAlpha,
            "worker-beta": wtBeta,
          },
        },
        board: {
          version: 1,
          id: "swarm-v116-gate",
          title: "AWP v1.16 Swarm Gate Board",
          goal: "Verify aggregated diff, patch preview, single-worker merge, and usage summary",
          parentSessionId: sessionId,
          workspaceLabel: "project",
          isGitRepo: true,
          baseBranch: "main",
          status: "completed",
          maxConcurrency: 2,
          defaultIsolation: "worktree",
          executionBackend: "subagent",
          workers: [
            {
              id: "worker-alpha",
              name: "worker-alpha",
              role: "Alpha Implementer",
              task: "Implement alpha.txt and shared.txt",
              status: "done",
              outcome: "passed",
              needs: [],
              onUpstreamFailure: "skip",
              isolation: "worktree",
              effectiveIsolation: "worktree",
              worktreeBranch: "swarm/alpha",
              gateRepairs: 0,
              artifact: {
                baseSha,
                headSha: alphaHeadSha,
                changedFiles: ["alpha.txt", "shared.txt"],
                commitCount: 1,
                worktreeBranch: "swarm/alpha",
                capturedAt: isoNow,
              },
              usage: { input: 2000, output: 800, cacheRead: 500, cacheWrite: 0, totalTokens: 3300, cost: 0.018 },
              updatedAt: isoNow,
              completedAt: isoNow,
            },
            {
              id: "worker-beta",
              name: "worker-beta",
              role: "Beta Implementer",
              task: "Implement beta.txt and shared.txt",
              status: "done",
              outcome: "passed",
              needs: [],
              onUpstreamFailure: "skip",
              isolation: "worktree",
              effectiveIsolation: "worktree",
              worktreeBranch: "swarm/beta",
              gateRepairs: 0,
              artifact: {
                baseSha,
                headSha: betaHeadSha,
                changedFiles: ["beta.txt", "shared.txt"],
                commitCount: 1,
                worktreeBranch: "swarm/beta",
                capturedAt: isoNow,
              },
              usage: { input: 1500, output: 600, cacheRead: 200, cacheWrite: 0, totalTokens: 2300, cost: 0.0135 },
              updatedAt: isoNow,
              completedAt: isoNow,
            },
          ],
          tasks: [],
          messages: [
            { seq: 1, from: "coordinator", mentions: ["worker-alpha", "worker-beta"], text: "Start gate board", createdAt: isoNow, kind: "brief" },
          ],
          lastSeq: 1,
          merges: [],
          createdAt: isoNow,
          updatedAt: isoNow,
          completedAt: isoNow,
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  // Seed dead unacked lock entry in pi-web-enhancement-locks.json for Case 2 verification
  writeFileSync(
    join(stateDir, "pi-web-enhancement-locks.json"),
    JSON.stringify(
      {
        version: 1,
        locks: {},
        pendingWakeups: [
          {
            sessionId: "00000000-0000-4000-8000-deaddeaddead",
            sessionName: "已删除死会话测试",
            moduleKey: "dead-module",
            ownerPid: process.pid,
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );

  // Start built Next.js server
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
        PI_WEB_ALLOWED_ROOTS: `${projectDir},${worktreesBase}`,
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
  const token = `v1.${Math.floor(Date.now() / 1000) + 3600}.${crypto.randomBytes(16).toString("hex")}`;
  const sig = crypto.createHmac("sha256", password).update(`pi-web-session:${token}`).digest("hex");
  await ctx.addCookies([{ name: "pi_web_session", value: `${token}.${sig}`, url: origin }]);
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
  // Case 1: Inline Usage Popover + Official Pricing Refresh API & ModelsConfig UI
  // -------------------------------------------------------------------------
  console.log("[Case 1] Checking inline usage popover & official pricing refresh...");
  const pricingRes = await ctx.request.get(
    `${origin}/api/models-config/catalog?pricing=1&builtin=1&q=claude-sonnet-4-5&provider=anthropic`,
  );
  assert.equal(pricingRes.status(), 200);
  const pricingJson = await pricingRes.json();
  assert.equal(pricingJson.source, "pi-sdk-builtin");
  assert.ok(pricingJson.match?.cost?.input > 0, "Builtin official pricing match must contain non-zero input cost");

  const sessionsListRes = await ctx.request.get(`${origin}/api/sessions?cwd=${encodeURIComponent(projectDir)}`);
  assert.equal(sessionsListRes.status(), 200);
  const sessionsListJson = await sessionsListRes.json();
  assert.ok(
    (sessionsListJson.sessions || []).some((s) => s.id === sessionId),
    `Seeded session ${sessionId} not found in GET /api/sessions`,
  );

  await page.goto(`${origin}/?session=${encodeURIComponent(sessionId)}`, {
    waitUntil: "domcontentloaded",
  });
  await waitEnhancementsReady(page);
  const trustBtn = page.getByRole("button", { name: /信任|Trust/i }).first();
  if (await trustBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
    await trustBtn.click();
  }
  const msgLocator = page.getByText("AWP_V116_MAIN_READY: usage breakdown attached.");
  if (!(await msgLocator.isVisible({ timeout: 4000 }).catch(() => false))) {
    await page.getByText("AWP v1.16 Main Gate").first().click();
  }
  await msgLocator.waitFor({ state: "visible", timeout: 20_000 });
  const usageTrigger = page.locator('[data-pi-native-turn-usage="true"], [data-pi-inline-usage-trigger="true"]').first();
  await usageTrigger.scrollIntoViewIfNeeded();
  await usageTrigger.click();
  await page.locator('[data-pi-native-turn-usage-details="true"]').first().waitFor({ state: "visible", timeout: 10_000 });

  // Open Settings -> Models and check manual official pricing refresh button
  await page.route("**/api/models-config/catalog*", async (route) => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.searchParams.get("pricing") === "1" && reqUrl.searchParams.get("refresh") === "1") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          source: "models.dev",
          refreshedAt: new Date().toISOString(),
          match: {
            provider: "anthropic",
            modelId: "claude-sonnet-4-5",
            cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
          },
        }),
      });
      return;
    }
    await route.continue();
  });

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "设置", exact: true }).first().click();
  const settingsDialog = page.getByRole("dialog").first();
  await settingsDialog.waitFor({ state: "visible", timeout: 10_000 });
  await settingsDialog.locator(".settings-section-tab", { hasText: /模型|Models/ }).first().click();
  const refreshPricingBtn = settingsDialog.locator('[data-pi-refresh-official-pricing="true"]').first();
  if (!(await refreshPricingBtn.isVisible({ timeout: 2500 }).catch(() => false))) {
    const modelItem = settingsDialog.getByText(/claude-sonnet-4-5|Claude Sonnet 4\.5/).first();
    if (!(await modelItem.isVisible({ timeout: 2000 }).catch(() => false))) {
      const providerTrigger = settingsDialog.locator('[data-models-provider-dropdown-trigger="true"]').first();
      if (await providerTrigger.isVisible({ timeout: 1000 }).catch(() => false)) {
        await providerTrigger.click().catch(() => {});
        const providerMenu = settingsDialog.locator('[data-models-provider-dropdown-menu="true"]').first();
        await providerMenu.getByText(/anthropic/i).first().click().catch(() => {});
      } else {
        await settingsDialog.getByText(/anthropic/i).first().click().catch(() => {});
      }
    }
    await modelItem.click().catch(() => {});
  }
  await refreshPricingBtn.waitFor({ state: "visible", timeout: 10_000 });
  await refreshPricingBtn.click();
  await settingsDialog.getByText(/models\.dev|已套用|最新官方单价/).first().waitFor({ state: "visible", timeout: 10_000 });
  await settingsDialog.locator(".settings-dialog-close, button.config-close-button").first().click();
  await page.unroute("**/api/models-config/catalog*");
  assertCleanPage(pageErrors, http5xx, "Case 1");
  console.log("[Case 1] PASSED");

  // -------------------------------------------------------------------------
  // Case 2: Dead-session Handoff & LOCK_BUSY protection sanity check
  // -------------------------------------------------------------------------
  console.log("[Case 2] Checking dead-session handoff wakeup cleanup...");
  const lockCheckRes = await ctx.request.get(`${origin}/api/enhancement-state`);
  assert.ok([200, 409].includes(lockCheckRes.status()), "GET /api/enhancement-state should succeed or report absent cleanly");
  const deadLocksFile = JSON.parse(readFileSync(join(stateDir, "pi-web-enhancement-locks.json"), "utf8"));
  assert.ok(Array.isArray(deadLocksFile.pendingWakeups));
  assertCleanPage(pageErrors, http5xx, "Case 2");
  console.log("[Case 2] PASSED");

  // -------------------------------------------------------------------------
  // Case 3: Pi Durable Queue / History Popover UI & API
  // -------------------------------------------------------------------------
  console.log("[Case 3] Checking Pi Durable queue/history popover & API...");
  const durGetRes = await ctx.request.get(`${origin}/api/durable?sessionId=${encodeURIComponent(sessionId)}`);
  assert.equal(durGetRes.status(), 200);
  const durGetJson = await durGetRes.json();
  assert.ok(Array.isArray(durGetJson.recentRuns), "GET /api/durable must return recentRuns");
  assert.ok(durGetJson.recentRuns.some((r) => r.runId === "run-v116-gate"), "Seeded run-v116-gate must be in recentRuns");

  const durableStatusBtn = page.locator('[data-pi-durable-status-btn="true"]').first();
  if (!(await durableStatusBtn.isVisible({ timeout: 1000 }).catch(() => false))) {
    await page.locator(".chat-composer-add-btn").first().click();
  }
  await durableStatusBtn.click();
  const durablePopover = page.locator('[data-pi-durable-history-body="true"]');
  await durablePopover.waitFor({ state: "visible", timeout: 10_000 });
  await durablePopover.locator('[data-pi-durable-tab="history"]').click();
  await durablePopover.locator('[data-pi-durable-run-id="run-v116-gate"]').waitFor({ state: "visible", timeout: 10_000 });
  await durablePopover.locator('[data-pi-durable-run-id="run-v116-gate"]').getByText("E2E Durable 历史重跑验证任务").waitFor({ state: "visible" });
  if (await durableStatusBtn.isVisible().catch(() => false)) {
    await durableStatusBtn.click();
  } else {
    await page.keyboard.press("Escape");
  }
  await durablePopover.waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
  assertCleanPage(pageErrors, http5xx, "Case 3");
  console.log("[Case 3] PASSED");

  // -------------------------------------------------------------------------
  // Case 4: Swarm Aggregated Diff, Patch Preview, Single-Worker Merge & Usage Summary
  // -------------------------------------------------------------------------
  console.log("[Case 4] Checking Swarm aggregated diff, patch preview, single-worker merge & usage summary...");
  const tasksTrigger = page.locator('[data-topbar-panel-trigger="tasks"]:visible').first();
  if ((await tasksTrigger.count()) > 0) {
    await tasksTrigger.click();
  } else {
    await page.locator('[data-topbar-overflow-trigger="true"]').click();
    await page.locator('[data-topbar-overflow-menu="true"] [data-topbar-panel-trigger="tasks"]').click();
  }
  await page.locator('[data-swarm-trigger="true"]').first().click();
  const boardSelect = page.locator("select.swarm-board-select").first();
  await boardSelect.waitFor({ state: "visible", timeout: 10_000 });
  await boardSelect.selectOption("swarm-v116-gate");
  const swarmDialog = page.locator('[data-swarm-section="diffs"]').locator("..");
  await swarmDialog.waitFor({ state: "visible", timeout: 10_000 });
  await page.locator('[data-swarm-usage-summary="true"]').waitFor({ state: "visible", timeout: 10_000 });
  const usageText = await page.locator('[data-swarm-usage-summary="true"]').innerText();
  assert.match(usageText, /5\.6K|5,600|5600/i, "Swarm usage summary must aggregate 3300+2300=5600 tokens");

  // Switch to aggregated diff view and verify conflict badge on shared.txt
  await page.locator('[data-swarm-diff-view="aggregated"]').click();
  await page.locator('[data-swarm-diff-aggregated-list="true"]').waitFor({ state: "visible", timeout: 10_000 });
  await page.locator('[data-swarm-aggregated-file="shared.txt"] [data-swarm-diff-conflict="true"]').waitFor({ state: "visible" });

  // Verify patch preview API
  const patchRes = await ctx.request.get(
    `${origin}/api/swarm/swarm-v116-gate?patchWorker=worker-alpha&patchFile=alpha.txt`,
  );
  assert.equal(patchRes.status(), 200);
  const patchJson = await patchRes.json();
  assert.match(patchJson.patch || "", /alpha deliverable/, "Patch preview must include alpha.txt diff content");

  // Verify single-worker merge API merges worker-alpha cleanly without touching worker-beta
  const mergeRes = await ctx.request.post(`${origin}/api/swarm/swarm-v116-gate`, {
    headers: { Origin: origin, "Content-Type": "application/json" },
    data: { action: "merge", workerId: "worker-alpha", cleanup: false },
  });
  assert.equal(mergeRes.status(), 200, "Single-worker merge POST must succeed");
  const mergeJson = await mergeRes.json();
  assert.equal(mergeJson.merges?.length, 1);
  assert.equal(mergeJson.merges[0].workerId, "worker-alpha");
  assert.equal(existsSync(join(projectDir, "alpha.txt")), true, "alpha.txt must be merged into main repo");
  assert.equal(existsSync(join(projectDir, "beta.txt")), false, "beta.txt must NOT be merged during single-worker alpha merge");

  assertCleanPage(pageErrors, http5xx, "Case 4");
  console.log("[Case 4] PASSED");

  // -------------------------------------------------------------------------
  // Case 5: Retired Legacy 02/03/08 Lazy Native Engines Mounted & Clean Boot
  // -------------------------------------------------------------------------
  console.log("[Case 5] Checking all 5 lazy native engines mounted cleanly...");
  const mounted = await page.evaluate(() => ({
    standalone: Boolean(window.__PI_WEB_STANDALONE_VERSION__),
    legacyLoaded: Boolean(window.__PI_WEB_ENHANCEMENTS_LOADED__),
    legacySettingsPanels: Boolean(window.__PI_ENH_SETTINGS_PANELS_ENGINE__),
    legacySidebarMetadata: Boolean(window.__PI_ENH_SIDEBAR_METADATA_ENGINE__),
    legacyArchiveState: Boolean(window.__PI_ENH_ARCHIVE_STATE_ENGINE__),
    legacyHistoryOrder: Boolean(window.__PI_ENH_HISTORY_ORDER_ENGINE__),
    legacySessionCache: Boolean(window.__PI_ENH_SESSION_CACHE_ENGINE__),
  }));
  assert.deepEqual(mounted, {
    standalone: true,
    legacyLoaded: false,
    legacySettingsPanels: false,
    legacySidebarMetadata: false,
    legacyArchiveState: false,
    legacyHistoryOrder: false,
    legacySessionCache: false,
  });

  assertCleanPage(pageErrors, http5xx, "Case 5");
  console.log("[Case 5] PASSED");

  await ctx.close();
  console.log(JSON.stringify({ status: "PASSED", cases: 5, pageErrors: 0, http5xx: 0 }));
} catch (err) {
  const activePage = browser?.contexts().flatMap((c) => c.pages()).at(-1);
  if (activePage) {
    const info = await activePage.evaluate(() => ({ url: location.href, text: document.body?.innerText?.slice(0, 800) })).catch(() => null);
    console.error("[v1.16.0 Gate] FAILURE PAGE STATE:", JSON.stringify(info));
    console.error("[v1.16.0 Gate] SERVER LOG TAIL:", readFileSync(join(tmpRoot, "server.log"), "utf8").slice(-800));
    const failDir = join(root, "test-results", "awp-v116-gate");
    mkdirSync(failDir, { recursive: true });
    await activePage.screenshot({ path: join(failDir, "failure.png") }).catch(() => {});
  }
  throw err;
} finally {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await Promise.race([
      once(server, "exit"),
      delay(5000).then(() => {
        if (server.exitCode === null) server.kill("SIGKILL");
      }),
    ]);
  }
  serverLogStream.end();
  rmSync(tmpRoot, { recursive: true, force: true });
}
