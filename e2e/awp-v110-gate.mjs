import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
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
import http from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.ok(existsSync(join(root, ".next/BUILD_ID")), "Missing .next/BUILD_ID — run npm run build first");

const tmpBase = process.platform === "linux" && tmpdir() === "/tmp" ? "/var/tmp" : tmpdir();
const tmpRoot = mkdtempSync(join(tmpBase, "awp-v110-gate-"));
const agentDir = join(tmpRoot, "agent");
const projectDir = join(tmpRoot, "project");
const sessionsDir = join(agentDir, "sessions", "e2e-project");
const swarmBoardsDir = join(agentDir, "state", "swarm-boards");

console.log(`[v1.10.0 Gate] tmpRoot=${tmpRoot}`);

function git(args, envExtra = {}) {
  return execFileSync("git", args, {
    cwd: projectDir,
    env: { ...process.env, ...envExtra },
    encoding: "utf8",
  }).trim();
}

function createCleanGitIndexEnv(indexFile) {
  return {
    GIT_INDEX_FILE: indexFile,
    GIT_AUTHOR_NAME: "AWP E2E",
    GIT_AUTHOR_EMAIL: "e2e@awp.invalid",
    GIT_COMMITTER_NAME: "AWP E2E",
    GIT_COMMITTER_EMAIL: "e2e@awp.invalid",
  };
}

function createGitCheckpoint({ sessionId, seq, turnId, summary, leafEntryId, userEntryId, createdAt, changedFilesCount }) {
  const indexFile = join(tmpRoot, `cp-index-${seq}`);
  const gitEnv = createCleanGitIndexEnv(indexFile);
  try {
    git(["add", "-A"], gitEnv);
    const treeOid = git(["write-tree"], gitEnv);
    const seqStr = String(seq).padStart(6, "0");
    const id = `${seqStr}-${turnId}`;
    const ref = `refs/awp/checkpoints/${sessionId}/${id}`;
    const message = [
      summary,
      "",
      "AWP-Checkpoint-Version: 1",
      `AWP-Checkpoint-Id: ${id}`,
      `AWP-Session-Id: ${sessionId}`,
      `AWP-Turn-Id: ${turnId}`,
      "AWP-Kind: auto",
      `AWP-Created-At: ${createdAt}`,
      `AWP-Changed-Files: ${changedFilesCount}`,
      `AWP-Leaf-Entry-Id: ${leafEntryId}`,
      `AWP-User-Entry-Id: ${userEntryId}`,
    ].join("\n");
    const commitOid = execFileSync("git", ["commit-tree", treeOid], {
      cwd: projectDir,
      env: { ...process.env, ...gitEnv },
      input: message,
      encoding: "utf8",
    }).trim();
    git(["update-ref", ref, commitOid]);
    return { ref, commitOid };
  } finally {
    rmSync(indexFile, { force: true });
  }
}

async function getFreePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((err) => (err ? reject(err) : resolve())));
  return port;
}

async function startMockMcpServer() {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname !== "/mcp") {
      res.writeHead(404).end("Not found");
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(200, { "Content-Type": "application/json", "mcp-session-id": "e2e-mcp-session-1" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    const payload = JSON.parse(raw || "{}");
    calls.push({ method: payload.method, params: payload.params });

    const headers = {
      "Content-Type": "application/json",
      "mcp-session-id": "e2e-mcp-session-1",
    };

    if (payload.method === "initialize") {
      res.writeHead(200, headers).end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "awp-e2e-mock-mcp", version: "1.0.0" },
        },
      }));
      return;
    }

    if (payload.method === "notifications/initialized") {
      res.writeHead(202, headers).end("");
      return;
    }

    if (payload.method === "tools/list") {
      res.writeHead(200, headers).end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: {
          tools: [
            {
              name: "demo_echo_mcp",
              description: "Echo text through mock HTTP MCP server",
              inputSchema: {
                type: "object",
                properties: {
                  text: { type: "string", description: "Text to echo" },
                },
                required: ["text"],
              },
            },
          ],
        },
      }));
      return;
    }

    if (payload.method === "tools/call") {
      const toolName = payload.params?.name;
      const inputText = String(payload.params?.arguments?.text ?? "");
      if (toolName !== "demo_echo_mcp") {
        res.writeHead(200, headers).end(JSON.stringify({
          jsonrpc: "2.0",
          id: payload.id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` },
        }));
        return;
      }
      res.writeHead(200, headers).end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: {
          content: [{ type: "text", text: `MCP_ECHO_OK:${inputText}` }],
          isError: false,
        },
      }));
      return;
    }

    res.writeHead(200, headers).end(JSON.stringify({
      jsonrpc: "2.0",
      id: payload.id ?? null,
      error: { code: -32601, message: `Unsupported method ${payload.method}` },
    }));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  return {
    port,
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function killDurableWorkerIfRunning() {
  for (const fileName of ["worker-runtime.json", "worker.lock"]) {
    const filePath = join(agentDir, "durable", fileName);
    if (!existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (typeof parsed?.pid === "number" && parsed.pid > 0) {
        try {
          process.kill(parsed.pid, "SIGTERM");
        } catch {
          // Process already exited.
        }
      }
    } catch {
      // Ignore malformed runtime files during cleanup.
    }
  }
}

let mcpServer;
let server;
let browser;
const serverLogPath = join(tmpRoot, "next-server.log");
const serverLogStream = createWriteStream(serverLogPath, { flags: "a" });

async function startNextServer(port) {
  const childEnv = { ...process.env };
  delete childEnv.PI_WEB_DURABLE_EXTERNAL;
  delete childEnv.PI_WEB_DURABLE_URL;
  delete childEnv.PI_WEB_DURABLE_TOKEN;
  const child = spawn(
    process.execPath,
    [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: root,
      env: {
        ...childEnv,
        PI_CODING_AGENT_DIR: agentDir,
        PI_AGENT_DIR: agentDir,
        PI_WEB_DURABLE_DATA_DIR: agentDir,
        PI_WEB_PASSWORD: "",
        PI_WEB_ALLOWED_ROOTS: projectDir,
        PI_WEB_DURABLE_FAUX_PROVIDER: "1",
        PI_WEB_DURABLE_FAUX_DELAY_MS: "120",
        NEXT_TELEMETRY_DISABLED: "1",
        HISTFILE: "/dev/null",
        SHELL: "/bin/bash",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout.pipe(serverLogStream, { end: false });
  child.stderr.pipe(serverLogStream, { end: false });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i += 1) {
    if (child.exitCode !== null) {
      throw new Error(`next start exited prematurely with code ${child.exitCode}`);
    }
    const res = await fetch(`${base}/api/sessions`).catch(() => null);
    if (res?.ok) return child;
    await delay(350);
  }
  throw new Error("Timed out waiting for next start readiness");
}

async function stopNextServer(child) {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await Promise.race([
    exited,
    delay(6000).then(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      return exited;
    }),
  ]);
}

function createSeedFiles(mcpUrl) {
  mkdirSync(sessionsDir, { recursive: true });
  mkdirSync(join(agentDir, "skills", "e2e-skill"), { recursive: true });
  mkdirSync(projectDir, { recursive: true });

  writeFileSync(
    join(agentDir, "AGENTS.md"),
    "# E2E Agent Rules\nAWP_E2E_AGENTS_SENTINEL\n",
  );
  writeFileSync(
    join(agentDir, "APPEND_SYSTEM.md"),
    "# E2E Append System\nAWP_E2E_APPEND_SENTINEL\n",
  );
  writeFileSync(
    join(agentDir, "skills", "e2e-skill", "SKILL.md"),
    [
      "---",
      "name: e2e-skill",
      "description: AWP v1.10.0 E2E Durable Sidecar verification skill",
      "---",
      "# e2e-skill",
      "Used to verify Durable Sidecar skill discovery.",
    ].join("\n") + "\n",
  );
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          "faux-durable": {
            baseUrl: "http://127.0.0.1:1/v1",
            apiKey: "faux-e2e-key",
            api: "openai-completions",
            models: [{ id: "faux-durable-1", name: "Faux Durable Test Model" }],
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "faux-durable", defaultModel: "faux-durable-1" }, null, 2),
  );
  writeFileSync(
    join(agentDir, "mcp.json"),
    JSON.stringify(
      {
        mcpServers: {
          demo: {
            type: "http",
            url: mcpUrl,
            prefix: "",
          },
        },
      },
      null,
      2,
    ),
  );

  // Initialize Git repo in projectDir with 2 turns + 2 checkpoint refs.
  git(["init", "-b", "main"]);
  git(["config", "user.name", "AWP E2E"]);
  git(["config", "user.email", "e2e@awp.invalid"]);
  writeFileSync(join(projectDir, "README.md"), "AWP v1.10.0 E2E workspace\n");
  writeFileSync(join(projectDir, "work.txt"), "BASE_CONTENT\n");
  git(["add", "-A"]);
  git(["commit", "-m", "chore: initial repo"]);

  // Turn 1 state on disk + checkpoint 1 (with AWP-Leaf-Entry-Id: a1)
  writeFileSync(join(projectDir, "work.txt"), "TURN1_CONTENT\n");
  createGitCheckpoint({
    sessionId: "e2e-cp-session",
    seq: 1,
    turnId: "turn-1",
    summary: "Turn 1 checkpoint",
    leafEntryId: "a1",
    userEntryId: "u1",
    createdAt: "2026-11-29T10:01:00.000Z",
    changedFilesCount: 1,
  });

  // Turn 2 state on disk + checkpoint 2 (with AWP-Leaf-Entry-Id: a2)
  writeFileSync(join(projectDir, "work.txt"), "TURN2_CONTENT\n");
  writeFileSync(join(projectDir, "turn2-extra.txt"), "EXTRA_TURN2\n");
  createGitCheckpoint({
    sessionId: "e2e-cp-session",
    seq: 2,
    turnId: "turn-2",
    summary: "Turn 2 checkpoint",
    leafEntryId: "a2",
    userEntryId: "u2",
    createdAt: "2026-11-29T10:02:00.000Z",
    changedFilesCount: 2,
  });

  const zeroUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };

  // Main session (used in Cases 1-5)
  const mainTs = "2026-11-29T10:00:00.000Z";
  writeFileSync(
    join(sessionsDir, "e2e-main-session.jsonl"),
    [
      { type: "session", version: 3, id: "e2e-main-session", timestamp: mainTs, cwd: projectDir },
      { type: "session_info", id: "name", parentId: null, timestamp: mainTs, name: "AWP v1.10 Main E2E" },
      { type: "model_change", id: "mc1", parentId: "name", timestamp: mainTs, provider: "faux-durable", modelId: "faux-durable-1" },
      {
        type: "message",
        id: "m1",
        parentId: "mc1",
        timestamp: mainTs,
        message: { role: "user", content: "E2E baseline prompt" },
      },
      {
        type: "message",
        id: "m2",
        parentId: "m1",
        timestamp: mainTs,
        message: { role: "assistant", content: [{ type: "text", text: "E2E baseline reply" }], usage: zeroUsage },
      },
    ].map((e) => JSON.stringify(e)).join("\n") + "\n",
  );

  // Checkpoint session (used in Case 6)
  writeFileSync(
    join(sessionsDir, "e2e-cp-session.jsonl"),
    [
      { type: "session", version: 3, id: "e2e-cp-session", timestamp: "2026-11-29T10:00:30.000Z", cwd: projectDir },
      { type: "session_info", id: "cp-name", parentId: null, timestamp: "2026-11-29T10:00:30.000Z", name: "AWP v1.10 Checkpoint E2E" },
      {
        type: "message",
        id: "u1",
        parentId: "cp-name",
        timestamp: "2026-11-29T10:01:00.000Z",
        message: { role: "user", content: "Turn 1 user prompt" },
      },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: "2026-11-29T10:01:05.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "E2E_TURN1_MSG" }], usage: zeroUsage },
      },
      {
        type: "message",
        id: "u2",
        parentId: "a1",
        timestamp: "2026-11-29T10:02:00.000Z",
        message: { role: "user", content: "Turn 2 user prompt" },
      },
      {
        type: "message",
        id: "a2",
        parentId: "u2",
        timestamp: "2026-11-29T10:02:05.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "E2E_TURN2_MSG" }], usage: zeroUsage },
      },
    ].map((e) => JSON.stringify(e)).join("\n") + "\n",
  );
}

async function openContext(b, origin) {
  const context = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addInitScript(() => {
    localStorage.setItem("pi-locale", "zh-CN");
    localStorage.setItem("pi-theme", "dark");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const pageErrors = [];
  const http5xx = [];
  const requests = [];
  const responses = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("request", (req) => {
    requests.push({ url: req.url(), method: req.method() });
  });
  page.on("response", (res) => {
    responses.push({ url: res.url(), status: res.status() });
    if (res.status() >= 500) {
      // /api/agent/:id/proof intentionally returns 503 proof_auth_unavailable when PI_WEB_PASSWORD=""
      const isExpectedProofNoAuth = res.status() === 503 && new URL(res.url()).pathname.endsWith("/proof");
      if (!isExpectedProofNoAuth) {
        http5xx.push(`${res.status()} ${res.url()}`);
      }
    }
  });
  return { context, page, pageErrors, http5xx, requests, responses, origin };
}

async function waitEnhancementsReady(page) {
  await page.waitForFunction(() => Boolean(window.__PI_WEB_STANDALONE_VERSION__), {}, { timeout: 25_000 });
}

function assertCleanPage(pageErrors, http5xx, label) {
  assert.deepEqual(pageErrors, [], `${label}: unexpected pageerror: ${pageErrors.join(" | ")}`);
  assert.deepEqual(http5xx, [], `${label}: unexpected 5xx response: ${http5xx.join(" | ")}`);
}

try {
  mcpServer = await startMockMcpServer();
  createSeedFiles(mcpServer.url);
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  server = await startNextServer(port);

  browser = await chromium.launch();
  const { context, page, pageErrors, http5xx, requests, responses } = await openContext(browser, base);

  // -------------------------------------------------------------------------
  // Case 1: Native TS enhancements runtime + zero legacy enh-chunk-* requests
  // -------------------------------------------------------------------------
  console.log("[Case 1] Checking native TS enhancements runtime...");
  await page.goto(`${base}/?session=e2e-main-session`, { waitUntil: "domcontentloaded" });
  await page.getByText("E2E baseline reply").waitFor();
  await waitEnhancementsReady(page);
  await delay(300);

  const initialSettingsChunkReqs = requests.filter((r) => /enh-chunk-.*\.js/.test(r.url));
  assert.equal(initialSettingsChunkReqs.length, 0, "legacy enh-chunk-*.js must NOT load");

  const revealSidebar = page.getByRole("button", { name: "显示侧边栏", exact: true });
  if (await revealSidebar.isVisible()) await revealSidebar.click();

  await page.locator('button[data-shortcut-id="general"]').click();
  const dialog = page.locator('[role="dialog"].settings-dialog-backdrop');
  await dialog.waitFor({ state: "visible" });
  await dialog.getByRole("button", { name: "常规", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "增强插件", exact: true }).click();
  await dialog.locator("[data-module-row]").first().waitFor({ state: "visible" });
  const afterSettingsChunkReqs = requests.filter((r) => /enh-chunk-.*\.js/.test(r.url));
  assert.equal(afterSettingsChunkReqs.length, 0, "legacy enh-chunk-*.js must stay retired");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assertCleanPage(pageErrors, http5xx, "Case 1");
  console.log("[Case 1] PASSED");

  // -------------------------------------------------------------------------
  // Case 2: /durable and /swarm slash completion + bare /swarm opens panel
  // -------------------------------------------------------------------------
  console.log("[Case 2] Checking /durable & /swarm slash completion...");
  const composer = page.locator("textarea.chat-input-textarea");
  await composer.click();
  await composer.fill("/dur");
  const durMenuItem = page.locator("button", { hasText: "/durable" }).first();
  await durMenuItem.waitFor({ state: "visible" });
  assert.equal(await page.getByText("0 个匹配项").count(), 0, "/dur should match /durable, not 0 matches");

  await composer.fill("/swa");
  const swaMenuItem = page.locator("button", { hasText: "/swarm" }).first();
  await swaMenuItem.waitFor({ state: "visible" });
  assert.equal(await page.getByText("0 个匹配项").count(), 0, "/swa should match /swarm, not 0 matches");

  await composer.fill("/swarm");
  await composer.press("Enter");
  const swarmPanel = page.locator('[data-swarm-panel="true"]');
  await swarmPanel.waitFor({ state: "visible" });
  assertCleanPage(pageErrors, http5xx, "Case 2");
  console.log("[Case 2] PASSED");

  // -------------------------------------------------------------------------
  // Case 3: Swarm idle badge, create board, multiplex live sync, persistence & recovery
  // -------------------------------------------------------------------------
  console.log("[Case 3] Checking Swarm idle state, live multiplex sync, persistence & restart recovery...");
  const syncPill = swarmPanel.locator("[data-swarm-sync]");
  await syncPill.waitFor({ state: "visible" });
  assert.equal(await syncPill.getAttribute("data-swarm-sync"), "idle", "Empty Swarm panel sync state must be idle");
  const syncText = (await syncPill.innerText()).trim();
  assert.ok(syncText.includes("待命"), `Expected idle badge text '待命', got '${syncText}'`);
  assert.ok(!syncText.includes("离线"), `Empty Swarm panel must not show '离线', got '${syncText}'`);

  // Create board via UI (+ 新建协作)
  const createForm = swarmPanel.locator('[data-swarm-create-form="true"]');
  if (!(await createForm.isVisible())) {
    await swarmPanel.locator('[data-swarm-action="toggle-create"]').click();
  }
  await createForm.waitFor({ state: "visible" });
  const advToggle = createForm.locator('[data-swarm-action="toggle-create-advanced"]');
  if ((await advToggle.count()) > 0 && (await advToggle.getAttribute("aria-expanded")) !== "true") {
    await advToggle.click();
  }
  await createForm.locator('[data-swarm-create-advanced="true"]').waitFor({ state: "visible" });
  await createForm.locator('input[type="text"]').first().fill("AWP_E2E_SWARM_BOARD");
  await createForm.locator("textarea").first().fill("Verify multiplex live sync and persistence");
  await createForm.locator(".swarm-draft-worker-item input[type='text']").nth(2).fill("Inspect E2E workspace");

  const muxPromise = page.waitForRequest(
    (req) => req.url().includes("/api/events/multiplex") && req.url().includes("swarm"),
    { timeout: 15_000 },
  );
  const createRespPromise = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/swarm" && res.request().method() === "POST",
    { timeout: 15_000 },
  );
  await createForm.locator('[data-swarm-action="submit-create"]').click();
  const createResp = await createRespPromise;
  assert.equal(createResp.status(), 201, "POST /api/swarm should return 201");
  const createdData = await createResp.json();
  const createdBoardId = createdData.swarm?.id;
  assert.ok(createdBoardId, "Created swarm board must have an id");
  await muxPromise;

  await swarmPanel.locator("[data-swarm-worker]").first().waitFor({ state: "visible" });

  // Post a message via API and verify real-time update arrives on message board via multiplex
  const msgPostRes = await page.request.post(`${base}/api/swarm/${encodeURIComponent(createdBoardId)}`, {
    data: {
      action: "post_message",
      from: "worker-1",
      text: "AWP_E2E_SWARM_LIVE_MSG",
      kind: "update",
    },
  });
  assert.ok(msgPostRes.ok(), "POST /api/swarm/:id post_message should succeed");
  const msgToggle1 = swarmPanel.locator('[data-swarm-action="toggle-messages"]');
  if ((await msgToggle1.count()) > 0 && (await msgToggle1.getAttribute("aria-expanded")) !== "true") {
    await msgToggle1.click();
  }
  await swarmPanel.getByText("AWP_E2E_SWARM_LIVE_MSG").waitFor({ state: "visible", timeout: 15_000 });
  assertCleanPage(pageErrors, http5xx, "Case 3 (live sync)");

  // Reload page and confirm persisted board remains
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitEnhancementsReady(page);
  await page.locator("textarea.chat-input-textarea").fill("/swarm");
  await page.locator("textarea.chat-input-textarea").press("Enter");
  await swarmPanel.waitFor({ state: "visible" });
  const msgToggle2 = swarmPanel.locator('[data-swarm-action="toggle-messages"]');
  await msgToggle2.waitFor({ state: "visible", timeout: 15_000 });
  if ((await msgToggle2.getAttribute("aria-expanded")) !== "true") {
    await msgToggle2.click();
  }
  await swarmPanel.getByText("AWP_E2E_SWARM_LIVE_MSG").waitFor({ state: "visible", timeout: 15_000 });

  // Write a persisted `running` board with 1 completed worker & 1 working worker, then restart server to verify recovery + resume
  const resumeBoardId = "e2e-resume-board";
  const nowIso = new Date().toISOString();
  mkdirSync(swarmBoardsDir, { recursive: true });
  writeFileSync(
    join(swarmBoardsDir, `${resumeBoardId}.json`),
    JSON.stringify(
      {
        version: 1,
        board: {
          id: resumeBoardId,
          title: "AWP_E2E_RESUME_BOARD",
          goal: "Verify startup recovery preserves completed workers",
          parentSessionId: "e2e-main-session",
          status: "running",
          autoResume: false,
          maxConcurrency: 2,
          defaultIsolation: "shared",
          isGitRepo: true,
          baseBranch: "main",
          lastSeq: 1,
          workers: [
            {
              id: "w-alpha",
              name: "alpha",
              role: "implementer",
              task: "Already finished step",
              needs: [],
              isolation: "shared",
              effectiveIsolation: "shared",
              onUpstreamFailure: "skip",
              gateRepairs: 0,
              status: "done",
              outcome: "passed",
              summary: "ALPHA_DONE_OK",
              merged: false,
              cleanedUp: false,
              createdAt: nowIso,
              updatedAt: nowIso,
              completedAt: nowIso,
            },
            {
              id: "w-beta",
              name: "beta",
              role: "reviewer",
              task: "Interrupted mid-run step",
              needs: ["alpha"],
              isolation: "shared",
              effectiveIsolation: "shared",
              onUpstreamFailure: "skip",
              gateRepairs: 0,
              status: "working",
              outcome: "pending",
              merged: false,
              cleanedUp: false,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          ],
          tasks: [
            {
              id: "t-alpha",
              workerId: "w-alpha",
              title: "alpha: implementer",
              description: "Already finished step",
              status: "done",
              needs: [],
              assignee: "alpha",
              summary: "ALPHA_DONE_OK",
              createdAt: nowIso,
              updatedAt: nowIso,
            },
            {
              id: "t-beta",
              workerId: "w-beta",
              title: "beta: reviewer",
              description: "Interrupted mid-run step",
              status: "running",
              needs: ["w-alpha"],
              assignee: "beta",
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          ],
          messages: [
            {
              seq: 1,
              from: "alpha",
              kind: "result",
              text: "ALPHA_DONE_OK",
              workerId: "w-alpha",
              mentions: [],
              timestamp: nowIso,
            },
          ],
          diffSummaries: [],
          merges: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        runtime: { cwd: projectDir, workerWorktreePaths: {} },
      },
      null,
      2,
    ),
  );

  // Restart next start so instrumentation-node.ts recoverInterruptedBoards() runs on boot
  await stopNextServer(server);
  server = await startNextServer(port);

  // Poll GET /api/swarm/e2e-resume-board until startup recovery marks it interrupted
  let recoveredSwarm = null;
  for (let i = 0; i < 30; i += 1) {
    const r = await fetch(`${base}/api/swarm/${resumeBoardId}`).catch(() => null);
    if (r?.ok) {
      const payload = await r.json();
      if (payload?.swarm?.status === "interrupted") {
        recoveredSwarm = payload.swarm;
        break;
      }
    }
    await delay(200);
  }
  assert.ok(recoveredSwarm, "Startup recovery must transition persisted running board to interrupted");
  const recoveredAlpha = recoveredSwarm.workers.find((w) => w.name === "alpha");
  assert.equal(recoveredAlpha?.status, "done", "Completed worker alpha must remain done after recovery");
  assert.equal(recoveredAlpha?.outcome, "passed", "Completed worker alpha must remain passed after recovery");

  // Reload UI, select e2e-resume-board, click resume button, and assert completed node is preserved
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitEnhancementsReady(page);
  await page.locator("textarea.chat-input-textarea").fill("/swarm");
  await page.locator("textarea.chat-input-textarea").press("Enter");
  await swarmPanel.waitFor({ state: "visible" });
  await swarmPanel.locator("select.swarm-board-select").selectOption(resumeBoardId);
  await swarmPanel.locator('[data-swarm-resume-banner="true"]').waitFor({ state: "visible" });
  const resumeRespPromise = page.waitForResponse(
    (res) => new URL(res.url()).pathname === `/api/swarm/${resumeBoardId}` && res.request().method() === "POST",
    { timeout: 15_000 },
  );
  await swarmPanel.locator('[data-swarm-action="resume"]').click();
  const resumeResp = await resumeRespPromise;
  assert.ok(resumeResp.ok(), "POST /api/swarm/:id resume should succeed");
  const resumedJson = await resumeResp.json();
  assert.ok((resumedJson.swarm?.resumeCount ?? 0) >= 1, "resumeCount must increment");
  const resumedAlpha = resumedJson.swarm?.workers?.find((w) => w.name === "alpha");
  assert.equal(resumedAlpha?.status, "done", "Completed worker alpha must NOT be reset on resume");
  assert.equal(resumedAlpha?.outcome, "passed", "Completed worker alpha outcome must remain passed on resume");
  const resumeMsgToggle = swarmPanel.locator('[data-swarm-action="toggle-messages"]');
  await resumeMsgToggle.waitFor({ state: "visible", timeout: 10_000 });
  if ((await resumeMsgToggle.getAttribute("aria-expanded")) !== "true") {
    await resumeMsgToggle.click();
  }
  await swarmPanel.getByText("保留 1 个已完成节点").waitFor({ state: "visible", timeout: 10_000 });
  await swarmPanel.locator('[data-swarm-action="close"]').click();
  await swarmPanel.waitFor({ state: "hidden" });

  // Cleanly stop Case 3 Swarm boards so their shared workers finish unregistering before Case 6 rollback tests
  for (const boardId of [resumeBoardId, createdBoardId]) {
    const stopRes = await page.request.post(`${base}/api/swarm/${encodeURIComponent(boardId)}`, {
      data: { action: "stop", reason: "Case 3 cleanup before downstream cases" },
    });
    assert.ok(stopRes.status() < 500, `POST /api/swarm/${boardId} stop returned ${stopRes.status()}`);
    for (let i = 0; i < 25; i += 1) {
      const checkRes = await page.request.get(`${base}/api/swarm/${encodeURIComponent(boardId)}`).catch(() => null);
      if (!checkRes?.ok()) break;
      const checkJson = await checkRes.json().catch(() => null);
      const sw = checkJson?.swarm;
      const anyWorking = Array.isArray(sw?.workers) && sw.workers.some((w) => w.status === "working");
      if (sw?.status !== "running" && !anyWorking) break;
      await delay(200);
    }
  }
  assertCleanPage(pageErrors, http5xx, "Case 3");
  console.log("[Case 3] PASSED");

  // -------------------------------------------------------------------------
  // Case 4: Topbar Terminal button + Multiplex stream (0 batch requests)
  // -------------------------------------------------------------------------
  console.log("[Case 4] Checking topbar terminal trigger and multiplex stream...");
  const reqStartIdx = requests.length;
  const clickTerminalTrigger = async () => {
    const directTerm = page.locator('[data-terminal-trigger="true"]:visible');
    if ((await directTerm.count()) > 0) {
      await directTerm.first().click();
    } else {
      await page.locator('[data-topbar-overflow-trigger="true"]').click();
      await page.locator('[data-topbar-overflow-menu="true"] [data-terminal-trigger="true"]').click();
    }
  };
  await clickTerminalTrigger();
  await page.locator(".terminal-panel:visible .is-ready").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator(".terminal-panel:visible .xterm-helper-textarea").focus();
  await page.keyboard.type("echo AWP_E2E_TERM_OK");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => {
    const panel = [...document.querySelectorAll(".terminal-panel")].find((el) => el.getBoundingClientRect().width > 0);
    return /AWP_E2E_TERM_OK/.test(panel?.querySelector(".xterm-rows")?.textContent ?? "");
  }, {}, { timeout: 15_000 });

  const case4Reqs = requests.slice(reqStartIdx);
  const termMuxReqs = case4Reqs.filter((r) => r.url.includes("/api/events/multiplex") && r.url.includes("terminal"));
  const termBatchReqs = case4Reqs.filter((r) => /\/api\/terminal\/.+\/events\?.*format=batch/.test(r.url));
  assert.ok(termMuxReqs.length >= 1, "Terminal must subscribe via /api/events/multiplex");
  assert.equal(termBatchReqs.length, 0, `Expected 0 terminal batch-poll requests, got ${termBatchReqs.length}`);

  // Close terminal/file panel cleanly
  await clickTerminalTrigger();
  assertCleanPage(pageErrors, http5xx, "Case 4");
  console.log("[Case 4] PASSED");

  // -------------------------------------------------------------------------
  // Case 5: Durable Sidecar parity (AGENTS.md + APPEND_SYSTEM.md + Skills + MCP) & Faux execution
  // -------------------------------------------------------------------------
  console.log("[Case 5] Checking Durable Sidecar capabilities parity and Faux Provider execution...");
  const ensureRes = await page.request.post(`${base}/api/durable`, {
    data: { action: "ensure-worker" },
  });
  assert.ok(ensureRes.ok(), `POST /api/durable ensure-worker failed: ${ensureRes.status()}`);
  const ensureJson = await ensureRes.json();
  assert.equal(ensureJson.worker?.running, true, "Durable worker must be running");
  assert.equal(ensureJson.worker?.healthy, true, "Durable worker must be healthy");

  const reloadCapRes = await page.request.post(`${base}/api/durable`, {
    data: { action: "reload-capabilities" },
  });
  assert.ok(reloadCapRes.ok(), `POST /api/durable reload-capabilities failed: ${reloadCapRes.status()}`);

  const durableGetRes = await page.request.get(`${base}/api/durable?sessionId=e2e-main-session`);
  assert.ok(durableGetRes.ok(), `GET /api/durable failed: ${durableGetRes.status()}`);
  const durableText = await durableGetRes.text();
  const durableJson = JSON.parse(durableText);

  assert.equal(durableJson.worker?.running, true);
  assert.equal(durableJson.worker?.healthy, true);
  assert.ok((durableJson.capabilities?.contextFilesCount ?? 0) >= 2, `Expected >=2 context files (AGENTS.md + APPEND_SYSTEM.md), got ${durableJson.capabilities?.contextFilesCount}`);
  assert.ok((durableJson.capabilities?.skillCount ?? 0) >= 1, `Expected >=1 skill, got ${durableJson.capabilities?.skillCount}`);
  assert.ok((durableJson.capabilities?.mcpToolCount ?? 0) >= 1, `Expected >=1 MCP tool, got ${durableJson.capabilities?.mcpToolCount}`);

  const loadedTools = (durableJson.capabilities?.mcp?.servers ?? []).flatMap((s) => s.tools ?? []);
  assert.ok(loadedTools.some((t) => t.name === "demo_echo_mcp"), `Expected demo_echo_mcp in capabilities, got ${JSON.stringify(loadedTools)}`);

  // Verify Mock HTTP MCP actually received initialize & tools/list, and test tools/call directly as well
  assert.ok(mcpServer.calls.some((c) => c.method === "initialize"), "Mock MCP must receive initialize");
  assert.ok(mcpServer.calls.some((c) => c.method === "tools/list"), "Mock MCP must receive tools/list");
  const mcpCallTestRes = await fetch(mcpServer.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "mcp-session-id": "e2e-mcp-session-1" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 999, method: "tools/call", params: { name: "demo_echo_mcp", arguments: { text: "v110" } } }),
  });
  const mcpCallTestJson = await mcpCallTestRes.json();
  assert.equal(mcpCallTestJson?.result?.content?.[0]?.text, "MCP_ECHO_OK:v110");

  // Zero host path / credential leakage in /api/durable public projection
  assert.ok(!durableText.includes(tmpRoot), "GET /api/durable leaked tmpRoot path");
  assert.ok(!durableText.includes(agentDir), "GET /api/durable leaked agentDir path");
  assert.ok(!durableText.includes(projectDir), "GET /api/durable leaked projectDir path");
  assert.ok(!durableText.includes(String(mcpServer.port)), "GET /api/durable leaked internal MCP port");
  assert.ok(!durableText.includes("faux-e2e-key"), "GET /api/durable leaked provider API key");

  // Also run /durable status + /durable <task> via UI composer and verify Faux Provider completion & JSONL sync
  await composer.fill("/durable status");
  await composer.press("Enter");
  await delay(300);

  await composer.fill("/durable AWP_E2E_FAUX_TASK");
  await composer.press("Enter");
  await page.getByText("durable-sidecar-faux-ok").waitFor({ state: "visible", timeout: 25_000 });

  // Wait briefly for JSONL mirror flush and verify awp-durable-sync + assistant message in JSONL
  let jsonlSynced = false;
  for (let i = 0; i < 30; i += 1) {
    const content = readFileSync(join(sessionsDir, "e2e-main-session.jsonl"), "utf8");
    if (content.includes("awp-durable-sync") && content.includes("durable-sidecar-faux-ok")) {
      jsonlSynced = true;
      break;
    }
    await delay(200);
  }
  assert.ok(jsonlSynced, "Durable task completion must mirror durable-sidecar-faux-ok & awp-durable-sync into JSONL");
  assertCleanPage(pageErrors, http5xx, "Case 5");
  console.log("[Case 5] PASSED");

  // -------------------------------------------------------------------------
  // Case 6: Atomic joint rollback (files + conversation tree) + Undo rollback
  // -------------------------------------------------------------------------
  console.log("[Case 6] Checking atomic checkpoint rollback and undo rollback...");
  await page.goto(`${base}/?session=e2e-cp-session`, { waitUntil: "domcontentloaded" });
  await page.getByText("E2E_TURN1_MSG").waitFor({ state: "visible" });
  await page.getByText("E2E_TURN2_MSG").waitFor({ state: "visible" });
  assert.equal(readFileSync(join(projectDir, "work.txt"), "utf8"), "TURN2_CONTENT\n");
  assert.equal(existsSync(join(projectDir, "turn2-extra.txt")), true);

  {
    const directCp = page.locator('[data-checkpoint-trigger="true"]:visible');
    if ((await directCp.count()) > 0) {
      await directCp.first().click();
    } else {
      await page.locator('[data-topbar-overflow-trigger="true"]').click();
      await page.locator('[data-topbar-overflow-menu="true"] [data-topbar-panel-trigger="checkpoints"]').click();
    }
  }
  const cpModal = page.locator('[data-checkpoint-modal="true"]');
  await cpModal.waitFor({ state: "visible" });
  await cpModal.locator('[data-checkpoint-list="true"]').waitFor({ state: "visible" });

  const turn1Item = cpModal.locator('[data-checkpoint-item="true"]', { hasText: "Turn 1 checkpoint" });
  await turn1Item.waitFor({ state: "visible" });
  await turn1Item.locator('[data-checkpoint-anchor-badge="true"]').waitFor({ state: "visible" });
  const anchorText = (await turn1Item.locator('[data-checkpoint-anchor-badge="true"]').innerText()).trim();
  assert.ok(anchorText.includes("含对话锚点"), `Expected anchor badge '含对话锚点', got '${anchorText}'`);

  // Select Turn 1 rollback -> verify default mode is atomic -> confirm rollback
  await turn1Item.locator('[data-checkpoint-action-group="row"] button').click();
  const confirmCard = cpModal.locator('[data-checkpoint-confirm="true"]');
  await confirmCard.waitFor({ state: "visible" });
  const atomicRadio = confirmCard.locator('input[name="cp-rollback-mode"][value="atomic"]');
  assert.equal(await atomicRadio.isChecked(), true, "Default rollback mode must be atomic");
  await confirmCard.locator('.cp-confirm-actions button.cp-btn-danger').click();

  const restoredBanner = cpModal.locator('[data-checkpoint-restored-banner="true"]');
  await restoredBanner.waitFor({ state: "visible", timeout: 15_000 });

  // Verify disk files rolled back to Turn 1
  assert.equal(readFileSync(join(projectDir, "work.txt"), "utf8"), "TURN1_CONTENT\n", "Disk file work.txt must roll back to Turn 1");
  assert.equal(existsSync(join(projectDir, "turn2-extra.txt")), false, "Turn 2 extra file must be removed on rollback");

  // Verify UI chat messages synchronously rolled back to Turn 1 (Turn 2 message gone)
  await page.getByText("E2E_TURN1_MSG").waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.body.innerText.includes("E2E_TURN2_MSG"), {}, { timeout: 15_000 });

  // Click Undo Rollback in the restored banner
  const undoBtn = restoredBanner.locator('[data-checkpoint-action-group="restored"] button');
  await undoBtn.waitFor({ state: "visible" });
  await undoBtn.click();
  await undoBtn.waitFor({ state: "hidden", timeout: 15_000 });

  // Verify disk files AND UI chat messages atomically restored to Turn 2
  assert.equal(readFileSync(join(projectDir, "work.txt"), "utf8"), "TURN2_CONTENT\n", "Disk file work.txt must restore to Turn 2 after undo");
  assert.equal(existsSync(join(projectDir, "turn2-extra.txt")), true, "Turn 2 extra file must restore after undo");
  await page.getByText("E2E_TURN2_MSG").waitFor({ state: "visible", timeout: 15_000 });
  assertCleanPage(pageErrors, http5xx, "Case 6");
  console.log("[Case 6] PASSED");

  await context.close();
  console.log(JSON.stringify({ status: "PASSED", cases: 6, pageErrors: 0, http5xx: 0 }));
} catch (error) {
  const activePage = browser?.contexts().flatMap((c) => c.pages()).at(-1);
  if (activePage) {
    const failDir = join(root, "test-results", "awp-v110-gate");
    mkdirSync(failDir, { recursive: true });
    await activePage.screenshot({ path: join(failDir, "failure.png") }).catch(() => {});
    writeFileSync(join(failDir, "failure-dom.txt"), await activePage.locator("body").innerText().catch(() => ""));
    if (existsSync(serverLogPath)) {
      writeFileSync(join(failDir, "server.log"), readFileSync(serverLogPath, "utf8"));
    }
    console.error(`[v1.10.0 Gate] Failure artifacts saved to ${failDir}`);
  }
  throw error;
} finally {
  await browser?.close().catch(() => {});
  await stopNextServer(server).catch(() => {});
  killDurableWorkerIfRunning();
  await mcpServer?.close().catch(() => {});
  serverLogStream.end();
  rmSync(tmpRoot, { recursive: true, force: true });
}
