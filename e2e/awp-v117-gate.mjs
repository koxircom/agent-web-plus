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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { chromium } from "playwright";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { issueFeishuActionToken } = await jiti.import("@/lib/feishu-webhook-notifier");

const root = fileURLToPath(new URL("../", import.meta.url));
assert.ok(existsSync(join(root, ".next/BUILD_ID")), "Missing .next/BUILD_ID — run npm run build first");

const tmpBase = process.platform === "linux" && tmpdir() === "/tmp" ? "/var/tmp" : tmpdir();
const tmpRoot = mkdtempSync(join(tmpBase, "awp-v117-gate-"));
const agentDir = join(tmpRoot, "agent");
const stateDir = join(agentDir, "state");
const sessionsDir = join(agentDir, "sessions", "e2e-v117-main");
const swarmDir = join(stateDir, "swarm-boards");
const projectDir = join(tmpRoot, "project");
const worktreesBase = join(tmpRoot, "worktrees");

console.log(`[v1.17.0 Gate] tmpRoot=${tmpRoot}`);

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
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-sonnet-4-5" }, null, 2),
    "utf8",
  );

  // Real git repo + 2 conflicting worker worktrees + downstream verifier
  runGit(projectDir, ["init", "-b", "main"]);
  runGit(projectDir, ["config", "user.name", "AWP v117 E2E"]);
  runGit(projectDir, ["config", "user.email", "e2e@awp.invalid"]);
  runGit(projectDir, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(projectDir, "shared.txt"), "line1\nbase\nline3\n", "utf8");
  writeFileSync(join(projectDir, "README.md"), "# AWP v1.17.0 E2E\n", "utf8");
  runGit(projectDir, ["add", "-A"]);
  runGit(projectDir, ["commit", "-m", "chore: initial repo"]);
  const baseSha = runGit(projectDir, ["rev-parse", "HEAD"]);

  // Outside file & symlink inside repo to verify symlink traversal rejection
  const outsideFile = join(tmpRoot, "outside-secret.txt");
  writeFileSync(outsideFile, "untouched-secret\n", "utf8");
  symlinkSync(outsideFile, join(projectDir, "escape-link.txt"));

  const wtAlpha = join(worktreesBase, "worker-alpha");
  runGit(projectDir, ["worktree", "add", "-b", "swarm/alpha", wtAlpha, "main"]);
  runGit(wtAlpha, ["config", "user.name", "Worker Alpha"]);
  runGit(wtAlpha, ["config", "user.email", "alpha@awp.invalid"]);
  runGit(wtAlpha, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(wtAlpha, "alpha.txt"), "alpha deliverable\n", "utf8");
  writeFileSync(join(wtAlpha, "shared.txt"), "line1\nalpha-change\nline3\n", "utf8");
  runGit(wtAlpha, ["add", "-A"]);
  runGit(wtAlpha, ["commit", "-m", "feat: alpha output"]);
  const alphaHeadSha = runGit(wtAlpha, ["rev-parse", "HEAD"]);

  const wtBeta = join(worktreesBase, "worker-beta");
  runGit(projectDir, ["worktree", "add", "-b", "swarm/beta", wtBeta, "main"]);
  runGit(wtBeta, ["config", "user.name", "Worker Beta"]);
  runGit(wtBeta, ["config", "user.email", "beta@awp.invalid"]);
  runGit(wtBeta, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(wtBeta, "beta.txt"), "beta deliverable\n", "utf8");
  writeFileSync(join(wtBeta, "shared.txt"), "line1\nbeta-change\nline3\n", "utf8");
  runGit(wtBeta, ["add", "-A"]);
  runGit(wtBeta, ["commit", "-m", "feat: beta output"]);
  const betaHeadSha = runGit(wtBeta, ["rev-parse", "HEAD"]);

  const isoNow = new Date().toISOString();
  writeFileSync(
    join(swarmDir, "swarm-v117-gate.json"),
    JSON.stringify(
      {
        version: 1,
        runtime: {
          cwd: projectDir,
          workerWorktreePaths: {
            alpha: wtAlpha,
            beta: wtBeta,
          },
        },
        board: {
          version: 1,
          id: "swarm-v117-gate",
          title: "AWP v1.17.0 Swarm Gate",
          goal: "Verify roleModels, 3-way conflict resolver & single-worker rerun",
          parentSessionId: "11700000-0000-4000-8000-000000000001",
          workspaceLabel: "project",
          isGitRepo: true,
          baseBranch: "main",
          status: "completed",
          maxConcurrency: 2,
          defaultIsolation: "worktree",
          executionBackend: "subagent",
          roleModels: {
            worker: "anthropic/claude-sonnet-4-5",
            verifier: "openai/gpt-4o",
          },
          workers: [
            {
              id: "alpha",
              name: "alpha",
              role: "Worker Alpha",
              rolePreset: "worker",
              model: "anthropic/claude-sonnet-4-5",
              isolation: "worktree",
              effectiveIsolation: "worktree",
              worktreeBranch: "swarm/alpha",
              task: "Write alpha output",
              status: "done",
              outcome: "passed",
              needs: [],
              onUpstreamFailure: "skip",
              gateRepairs: 0,
              artifact: {
                baseSha,
                headSha: alphaHeadSha,
                changedFiles: ["alpha.txt", "shared.txt"],
                commitCount: 1,
                worktreeBranch: "swarm/alpha",
                capturedAt: isoNow,
              },
              updatedAt: isoNow,
              completedAt: isoNow,
            },
            {
              id: "beta",
              name: "beta",
              role: "Worker Beta",
              rolePreset: "worker",
              model: "anthropic/claude-sonnet-4-5",
              isolation: "worktree",
              effectiveIsolation: "worktree",
              worktreeBranch: "swarm/beta",
              task: "Write beta output",
              status: "done",
              outcome: "passed",
              needs: [],
              onUpstreamFailure: "skip",
              gateRepairs: 0,
              artifact: {
                baseSha,
                headSha: betaHeadSha,
                changedFiles: ["beta.txt", "shared.txt"],
                commitCount: 1,
                worktreeBranch: "swarm/beta",
                capturedAt: isoNow,
              },
              updatedAt: isoNow,
              completedAt: isoNow,
            },
            {
              id: "verify",
              name: "verify",
              role: "Verifier",
              rolePreset: "verifier",
              model: "openai/gpt-4o",
              isolation: "shared",
              effectiveIsolation: "shared",
              task: "Verify outputs",
              status: "done",
              outcome: "passed",
              needs: ["alpha"],
              onUpstreamFailure: "skip",
              gateRepairs: 0,
              updatedAt: isoNow,
              completedAt: isoNow,
            },
          ],
          tasks: [],
          messages: [
            { seq: 1, from: "coordinator", mentions: ["alpha", "beta"], text: "Start gate board", createdAt: isoNow, kind: "brief" },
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

  writeFileSync(
    join(swarmDir, "swarm-v117-cb.json"),
    JSON.stringify(
      {
        version: 1,
        runtime: { cwd: projectDir, workerWorktreePaths: {} },
        board: {
          version: 1,
          id: "swarm-v117-cb",
          title: "AWP v1.17.0 Feishu Callback Decision",
          goal: "Verify signed Feishu interactive card decision callback",
          parentSessionId: "11700000-0000-4000-8000-000000000002",
          workspaceLabel: "project",
          isGitRepo: true,
          baseBranch: "main",
          status: "waiting_decision",
          maxConcurrency: 1,
          defaultIsolation: "worktree",
          executionBackend: "subagent",
          workers: [
            {
              id: "decider",
              name: "decider",
              role: "Decision Worker",
              rolePreset: "worker",
              isolation: "shared",
              effectiveIsolation: "shared",
              task: "Await interactive approval",
              status: "waiting_decision",
              outcome: "running",
              needs: [],
              onUpstreamFailure: "skip",
              gateRepairs: 0,
              pendingDecision: {
                question: "Proceed with v1.17 callback?",
                options: ["Proceed", "Abort"],
                requestedAt: isoNow,
              },
              updatedAt: isoNow,
            },
          ],
          tasks: [
            {
              id: "decider",
              workerId: "decider",
              title: "Await interactive approval",
              status: "waiting_decision",
              needs: [],
              updatedAt: isoNow,
            },
          ],
          messages: [
            { seq: 1, from: "decider", mentions: [], text: "Decision needed", createdAt: isoNow, kind: "question" },
          ],
          lastSeq: 1,
          merges: [],
          createdAt: isoNow,
          updatedAt: isoNow,
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  // Start Next.js production server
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
  // Case 1: Durable Version Badge + /api/durable-update Contract
  // -------------------------------------------------------------------------
  console.log("[Case 1] Checking /api/durable-update & brand header Durable version badge...");
  const durUpdRes = await ctx.request.get(`${origin}/api/durable-update?cachedOnly=1`);
  assert.equal(durUpdRes.status(), 200);
  const durUpdJson = await durUpdRes.json();
  assert.equal(typeof durUpdJson.installedVersion, "string");
  assert.ok(durUpdJson.installedVersion.length > 0, "installedVersion must be non-empty");
  assert.equal(typeof durUpdJson.updateAvailable, "boolean");

  await page.goto(`${origin}/?cwd=${encodeURIComponent(projectDir)}`, { waitUntil: "domcontentloaded" });
  await waitEnhancementsReady(page);

  await page.locator('[data-pi-element="web-version"]').waitFor({ state: "visible", timeout: 15_000 });
  const webVerText = await page.locator('[data-pi-element="web-version"]').innerText();
  const pkgVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  assert.match(webVerText, new RegExp(`v${pkgVersion.replace(/\./g, "\\.")}`));

  await page.locator('[data-pi-element="durable-version"]').waitFor({ state: "visible", timeout: 15_000 });
  const durableVerText = await page.locator('[data-pi-element="durable-version"]').innerText();
  assert.match(durableVerText, new RegExp(`durable\\s+v${durUpdJson.installedVersion.replace(/\./g, "\\.")}`));
  assertCleanPage(pageErrors, http5xx, "Case 1");
  console.log("[Case 1] PASSED");

  // -------------------------------------------------------------------------
  // Case 2: Native Feishu Webhook Notifications API (SSRF + masking) & Settings UI
  // -------------------------------------------------------------------------
  console.log("[Case 2] Checking Feishu webhook API & Notifications Settings UI...");
  const feishuGet0 = await ctx.request.get(`${origin}/api/notifications/feishu`);
  assert.equal(feishuGet0.status(), 200);

  // Reject non-Feishu SSRF target
  const feishuBad = await ctx.request.post(`${origin}/api/notifications/feishu`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: { action: "save", enabled: true, webhookUrl: "http://127.0.0.1:18080/hook" },
  });
  assert.equal(feishuBad.status(), 400);

  // Save valid Feishu placeholder webhook + secret + interactive callback token & verify masked redaction
  const feishuSave = await ctx.request.post(`${origin}/api/notifications/feishu`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: {
      action: "save",
      enabled: true,
      webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/testV117Placeholder99",
      secret: "v117-secret-never-leak",
      callbackVerificationToken: "v117-cb-verify-token",
      messageFormat: "interactive",
      events: { durableCompleted: true, swarmDecisionNeeded: true, codexAttention: true },
    },
  });
  assert.equal(feishuSave.status(), 200);
  const feishuSaveJson = await feishuSave.json();
  assert.equal(feishuSaveJson.ok, true);
  assert.equal(feishuSaveJson.summary.configured, true);
  assert.equal(feishuSaveJson.summary.hasSecret, true);
  assert.equal(feishuSaveJson.summary.hasCallbackToken, true);
  assert.equal(feishuSaveJson.summary.messageFormat, "interactive");
  assert.doesNotMatch(JSON.stringify(feishuSaveJson), /testV117Placeholder99|v117-secret-never-leak|v117-cb-verify-token/);

  // Verify Feishu callback URL verification & forged/valid/replay action tokens
  const badChallengeRes = await ctx.request.post(`${origin}/api/notifications/feishu/callback`, {
    headers: { "Content-Type": "application/json" },
    data: { type: "url_verification", challenge: "v117-challenge", token: "wrong-cb-token" },
  });
  assert.equal(badChallengeRes.status(), 403);

  const challengeRes = await ctx.request.post(`${origin}/api/notifications/feishu/callback`, {
    headers: { "Content-Type": "application/json" },
    data: { type: "url_verification", challenge: "v117-challenge", token: "v117-cb-verify-token" },
  });
  assert.equal(challengeRes.status(), 200);
  assert.equal((await challengeRes.json()).challenge, "v117-challenge");

  const issuedActionToken = issueFeishuActionToken(
    { kind: "swarm_decision", swarmId: "swarm-v117-cb", workerName: "decider", answer: "Proceed" },
    { agentDir },
  );
  const forgedCbRes = await ctx.request.post(`${origin}/api/notifications/feishu/callback`, {
    headers: { "Content-Type": "application/json" },
    data: { token: "wrong-cb-token", action: { value: { actionToken: issuedActionToken } } },
  });
  assert.equal(forgedCbRes.status(), 403);

  const validCbRes = await ctx.request.post(`${origin}/api/notifications/feishu/callback`, {
    headers: { "Content-Type": "application/json" },
    data: { token: "v117-cb-verify-token", action: { value: { actionToken: issuedActionToken } } },
  });
  // Static seed has no live in-memory suspended waiter: token is verified & consumed, and resolveDecision fails closed (409) without corrupting disk state.
  assert.equal(validCbRes.status(), 409);
  const validCbJson = await validCbRes.json();
  assert.match(String(validCbJson.error || ""), /待拍板执行挂起/);

  const resolvedSwarmRes = await ctx.request.get(`${origin}/api/swarm/swarm-v117-cb`);
  assert.equal(resolvedSwarmRes.status(), 200);
  const resolvedSwarmJson = await resolvedSwarmRes.json();
  const deciderWorker = resolvedSwarmJson.swarm.workers.find((w) => w.id === "decider");
  assert.equal(deciderWorker?.status, "waiting_decision");
  assert.ok(deciderWorker?.pendingDecision);

  const replayCbRes = await ctx.request.post(`${origin}/api/notifications/feishu/callback`, {
    headers: { "Content-Type": "application/json" },
    data: { token: "v117-cb-verify-token", action: { value: { actionToken: issuedActionToken } } },
  });
  assert.equal(replayCbRes.status(), 409);
  const replayCbJson = await replayCbRes.json();
  assert.equal(replayCbJson.reason, "replayed");

  // Zero live webhook sends allowed during test suite
  const feishuAfterRes = await ctx.request.get(`${origin}/api/notifications/feishu`);
  assert.equal(feishuAfterRes.status(), 200);
  const feishuAfterJson = await feishuAfterRes.json();
  assert.ok(Array.isArray(feishuAfterJson.recentDeliveries));
  assert.equal(feishuAfterJson.recentDeliveries.filter((d) => String(d.eventType || "").startsWith("live.")).length, 0);

  // Open Settings -> Notifications tab and confirm Feishu settings controls render cleanly
  await page.locator('[data-pi-element="open-settings"], button[title*="设置"], button[aria-label*="设置"]').first().click();
  const settingsDialog = page.locator('[role="dialog"], .settings-modal').first();
  await settingsDialog.waitFor({ state: "visible", timeout: 10_000 });
  await settingsDialog.getByRole("button", { name: /通知|Notifications/i }).first().click();
  await page.locator('[data-pi-feishu-settings="true"]').waitFor({ state: "visible", timeout: 10_000 });
  await page.locator('[data-pi-feishu-save="true"]').waitFor({ state: "visible" });
  await page.locator('[data-pi-feishu-test="true"]').waitFor({ state: "visible" });
  await settingsDialog.locator(".settings-dialog-close, button.config-close-button").first().click();
  assertCleanPage(pageErrors, http5xx, "Case 2");
  console.log("[Case 2] PASSED");

  // -------------------------------------------------------------------------
  // Case 3: Swarm roleModels, 3-Way Conflict Resolver (Symlink Guard), & Rerun UI
  // -------------------------------------------------------------------------
  console.log("[Case 3] Checking Swarm roleModels, 3-way conflict resolver, symlink defense & SwarmPanel...");
  const createRes = await ctx.request.post(`${origin}/api/swarm`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: {
      title: "RoleModel Persistence Check",
      goal: "Verify per-role model map",
      cwd: projectDir,
      autoStart: false,
      roleModels: { worker: "anthropic/claude-sonnet-4-5", verifier: "openai/gpt-4o" },
      workers: [{ name: "w1", rolePreset: "worker", task: "Check" }],
    },
  });
  assert.equal(createRes.status(), 201);
  const createdJson = await createRes.json();
  assert.equal(createdJson.swarm.roleModels?.verifier, "openai/gpt-4o");
  await ctx.request.post(`${origin}/api/swarm/${encodeURIComponent(createdJson.swarm.id)}`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: { action: "cleanup", force: true, deleteBoard: true },
  });

  // 3-way conflict detail + path traversal + symlink escape defense
  const detailRes = await ctx.request.get(`${origin}/api/swarm/swarm-v117-gate?conflictFile=shared.txt`);
  assert.equal(detailRes.status(), 200);
  const detailJson = await detailRes.json();
  assert.equal(detailJson.ok, true);
  assert.equal(detailJson.conflict.workers.length, 2);
  assert.equal(detailJson.conflict.mergedHasConflictMarkers, true);

  const traversalRes = await ctx.request.get(`${origin}/api/swarm/swarm-v117-gate?conflictFile=../outside-secret.txt`);
  assert.equal(traversalRes.status(), 400);

  const symlinkRes = await ctx.request.post(`${origin}/api/swarm/swarm-v117-gate`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: { action: "resolve_conflict", filePath: "escape-link.txt", strategy: "manual", content: "pwnd" },
  });
  assert.equal(symlinkRes.status(), 403);
  assert.equal(readFileSync(outsideFile, "utf8"), "untouched-secret\n");

  const resolveRes = await ctx.request.post(`${origin}/api/swarm/swarm-v117-gate`, {
    headers: { "Content-Type": "application/json", Origin: origin },
    data: { action: "resolve_conflict", filePath: "shared.txt", strategy: "manual", content: "line1\nresolved-v117\nline3\n" },
  });
  assert.equal(resolveRes.status(), 200);
  assert.match(readFileSync(join(projectDir, "shared.txt"), "utf8"), /resolved-v117/);

  // Open SwarmPanel and verify v1.17 controls render with 0 errors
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
  await boardSelect.selectOption("swarm-v117-gate");
  await page.locator('[data-swarm-action="rerun-worker"]').first().waitFor({ state: "visible", timeout: 10_000 });
  await page.locator('[data-swarm-action="rerun-worker"]').first().click();
  await page.locator('[data-swarm-rerun-box]').first().waitFor({ state: "visible", timeout: 10_000 });
  assertCleanPage(pageErrors, http5xx, "Case 3");
  console.log("[Case 3] PASSED");

  // -------------------------------------------------------------------------
  // Case 4: All M4 Lazy Native TS Engines Mounted Cleanly
  // -------------------------------------------------------------------------
  console.log("[Case 4] Checking all lazy native TS engines mounted cleanly...");
  const mounted = await page.evaluate(() => ({
    standalone: Boolean(window.__PI_WEB_STANDALONE_VERSION__),
    legacyLoaded: Boolean(window.__PI_WEB_ENHANCEMENTS_LOADED__),
    legacySettingsUi: Boolean(window.__PI_ENH_SETTINGS_UI_ENGINE__),
    legacyArchiveIdb: Boolean(window.__PI_ENH_ARCHIVE_IDB_ENGINE__),
    legacySidebarGroups: Boolean(window.__PI_ENH_SIDEBAR_GROUPS_ENGINE__),
    legacySessionSearch: Boolean(window.__PI_ENH_SESSION_SEARCH_ENGINE__),
    legacySessionNav: Boolean(window.__PI_ENH_SESSION_NAVIGATION_ENGINE__),
    legacyProjectStatus: Boolean(window.__PI_ENH_PROJECT_STATUS_ENGINE__),
    legacyChatView: Boolean(window.__PI_ENH_CHAT_VIEW_ENGINE__),
    legacyCoreUi: Boolean(window.__PI_ENH_CORE_UI_ENGINE__),
    legacyBatchDelete: Boolean(window.__PI_ENH_BATCH_DELETE_ENGINE__),
    legacyComposerWf: Boolean(window.__PI_ENH_COMPOSER_WORKFLOW_ENGINE__),
    legacyRegHelpers: Boolean(window.__PI_ENH_REGISTRY_HELPERS_ENGINE__),
    legacyModelMetadata: Boolean(window.__PI_ENH_MODEL_METADATA_ENGINE__),
    legacyQuickActions: Boolean(window.__PI_ENH_QUICK_ACTIONS_ENGINE__),
  }));
  assert.deepEqual(mounted, {
    standalone: true,
    legacyLoaded: false,
    legacySettingsUi: false,
    legacyArchiveIdb: false,
    legacySidebarGroups: false,
    legacySessionSearch: false,
    legacySessionNav: false,
    legacyProjectStatus: false,
    legacyChatView: false,
    legacyCoreUi: false,
    legacyBatchDelete: false,
    legacyComposerWf: false,
    legacyRegHelpers: false,
    legacyModelMetadata: false,
    legacyQuickActions: false,
  });

  assertCleanPage(pageErrors, http5xx, "Case 4");
  console.log("[Case 4] PASSED");
  await ctx.close();
  console.log(JSON.stringify({ status: "PASSED", cases: 4, pageErrors: 0, http5xx: 0 }));
} catch (err) {
  const activePage = browser?.contexts().flatMap((c) => c.pages()).at(-1);
  if (activePage) {
    const info = await activePage.evaluate(() => ({ url: location.href, text: document.body?.innerText?.slice(0, 800) })).catch(() => null);
    console.error("[v1.17.0 Gate] FAILURE PAGE STATE:", JSON.stringify(info));
    console.error("[v1.17.0 Gate] SERVER LOG TAIL:", readFileSync(join(tmpRoot, "server.log"), "utf8").slice(-800));
    const failDir = join(root, "test-results", "awp-v117-gate");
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
