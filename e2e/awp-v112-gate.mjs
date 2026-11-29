import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
const tmpRoot = mkdtempSync(join(tmpBase, "awp-v112-gate-"));
const homeDir = join(tmpRoot, "home");
const agentDir = join(tmpRoot, "agent");
const projectDir = join(tmpRoot, "project");
const sessionsDir = join(agentDir, "sessions", "e2e-v112-main");

console.log(`[v1.12.0 Gate] tmpRoot=${tmpRoot}`);

function git(args, envExtra = {}) {
  return execFileSync("git", args, {
    cwd: projectDir,
    env: { ...process.env, ...envExtra },
    encoding: "utf8",
  }).trim();
}

async function getFreePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((err) => (err ? reject(err) : resolve())));
  return port;
}

async function waitForCondition(fn, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(150);
  }
  throw new Error(lastError ? `${message}: ${lastError.message}` : message);
}

function discoverLazyBuildChunks() {
  const chunksDir = join(root, ".next/static/chunks");
  const files = readdirSync(chunksDir).filter((name) => name.endsWith(".js") && !name.startsWith("webpack-"));
  const lazyCodeChunks = new Set();
  const prismChunks = new Set();
  const svgChunks = new Set();

  for (const file of files) {
    const content = readFileSync(join(chunksDir, file), "utf8");
    if (content.includes("LazyCodeHighlighter")) {
      lazyCodeChunks.add(file);
    }
    if (
      file.includes("react-syntax-highlighter")
      || (content.includes("react-syntax-highlighter") && !content.includes("FileViewer"))
      || content.includes("PrismAsyncLight")
    ) {
      prismChunks.add(file);
    }
    if (content.includes("SvgCodeBlock") && !file.startsWith("app/")) {
      svgChunks.add(file);
    }
  }

  assert.ok(lazyCodeChunks.size > 0, "Expected at least one LazyCodeHighlighter chunk in .next/static/chunks");
  assert.ok(prismChunks.size > 0, "Expected at least one Prism/react-syntax-highlighter chunk in .next/static/chunks");
  return { lazyCodeChunks, prismChunks, svgChunks };
}

function extractCurrentTurnInfo(messages) {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  const lastUserMsg = lastUserIdx >= 0 ? messages[lastUserIdx] : null;
  const lastUserText = typeof lastUserMsg?.content === "string"
    ? lastUserMsg.content
    : JSON.stringify(lastUserMsg?.content || "");
  const trailing = lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1) : [];
  const toolResults = trailing.filter((m) => m?.role === "tool");
  const toolResultText = toolResults
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")))
    .join("\n");
  return { lastUserText, toolResults, toolResultText };
}

async function startMockOpenAiServer() {
  const requests = [];

  const sendSseCompletion = (res, { model, content, toolCalls }) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    if (toolCalls && toolCalls.length > 0) {
      res.write(`data: ${JSON.stringify({
        id: "chatcmpl-tools",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: { role: "assistant", tool_calls: toolCalls }, finish_reason: null }],
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        id: "chatcmpl-tools",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 16, completion_tokens: 12, total_tokens: 28 },
      })}\n\n`);
    } else {
      res.write(`data: ${JSON.stringify({
        id: "chatcmpl-msg",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        id: "chatcmpl-msg",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 16, completion_tokens: 16, total_tokens: 32 },
      })}\n\n`);
    }
    res.write("data: [DONE]\n\n");
    res.end();
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (!url.pathname.endsWith("/chat/completions") || req.method !== "POST") {
      res.writeHead(404).end("Not found");
      return;
    }

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const model = String(body.model || "faux-v112-1");
    const { lastUserText, toolResults, toolResultText } = extractCurrentTurnInfo(messages);

    requests.push({
      model,
      lastUserText: lastUserText.slice(0, 160),
      toolResultCount: toolResults.length,
      toolResultText: toolResultText.slice(0, 300),
    });

    if (lastUserText.includes("E2E_CODE_BLOCK_PROMPT")) {
      const codeReply = [
        "Lazy code highlighter check:",
        "",
        "```typescript",
        "export const v112GateHighlight = (label: string): string => {",
        "  const count = 42;",
        "  return `${label}:${count}`;",
        "};",
        "```",
        "",
        "```svg",
        '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="24" viewBox="0 0 80 24">',
        '  <rect width="80" height="24" rx="4" fill="#2563eb" />',
        '  <text x="8" y="16" fill="#ffffff" font-size="11">SVG_OK</text>',
        "</svg>",
        "```",
        "",
        "AWP_V112_CODE_RENDER_OK",
      ].join("\n");
      sendSseCompletion(res, { model, content: codeReply });
      return;
    }

    if (lastUserText.includes("E2E_SAFETY_CONFIRM_BASH")) {
      if (toolResults.length === 0) {
        sendSseCompletion(res, {
          model,
          toolCalls: [
            {
              index: 0,
              id: "call_confirm_bash_1",
              type: "function",
              function: {
                name: "bash",
                arguments: JSON.stringify({ command: "rm -rf ./e2e-never-should-run" }),
              },
            },
          ],
        });
        return;
      }
      const replyText = toolResultText.includes("已拒绝高危操作")
        ? "E2E_CONFIRM_REJECTED_OK"
        : `E2E_CONFIRM_UNEXPECTED:${toolResultText}`;
      sendSseCompletion(res, { model, content: replyText });
      return;
    }

    if (lastUserText.includes("E2E_SAFETY_READONLY_BASH")) {
      if (toolResults.length === 0) {
        sendSseCompletion(res, {
          model,
          toolCalls: [
            {
              index: 0,
              id: "call_readonly_bash_1",
              type: "function",
              function: {
                name: "bash",
                arguments: JSON.stringify({ command: "touch ./e2e-readonly-blocked.txt" }),
              },
            },
          ],
        });
        return;
      }
      const replyText = toolResultText.includes("只读安全模式")
        ? "E2E_READONLY_BLOCKED_OK"
        : `E2E_READONLY_UNEXPECTED:${toolResultText}`;
      sendSseCompletion(res, { model, content: replyText });
      return;
    }

    sendSseCompletion(res, { model, content: "AWP_V112_GENERIC_OK" });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

const serverLogPath = join(tmpRoot, "next-server.log");
const serverLogStream = createWriteStream(serverLogPath, { flags: "a" });

let llmServer = null;
let server = null;
let browser = null;

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await Promise.race([
    exited,
    delay(6_000).then(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      return exited;
    }),
  ]);
}

async function startNextServer(port) {
  const childEnv = {
    ...process.env,
    HOME: homeDir,
    PI_CODING_AGENT_DIR: agentDir,
    PI_AGENT_DIR: agentDir,
    PI_WEB_DURABLE_DATA_DIR: agentDir,
    PI_WEB_DURABLE_EXTERNAL: "",
    PI_WEB_PASSWORD: "",
    PI_WEB_ALLOWED_ROOTS: projectDir,
    NEXT_TELEMETRY_DISABLED: "1",
    HISTFILE: "/dev/null",
    SHELL: "/bin/bash",
  };
  delete childEnv.PI_WEB_DURABLE_URL;
  delete childEnv.PI_WEB_DURABLE_TOKEN;
  delete childEnv.PI_WEB_DURABLE_SOCKET;

  const child = spawn(
    process.execPath,
    [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: root,
      env: childEnv,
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
    await delay(300);
  }
  throw new Error("Timed out waiting for next start readiness");
}

function createSeedFiles(llmBaseUrl) {
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });

  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          "faux-v112": {
            baseUrl: llmBaseUrl,
            apiKey: "faux-v112-key",
            api: "openai-completions",
            models: [{ id: "faux-v112-1", name: "Faux v1.12 Test Model" }],
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "faux-v112", defaultModel: "faux-v112-1" }, null, 2),
  );

  // Initialize Git repo with >=2 modified files and 1 untracked file for Gate 4
  git(["init", "-b", "main"]);
  git(["config", "user.name", "AWP E2E"]);
  git(["config", "user.email", "e2e@awp.invalid"]);
  writeFileSync(join(projectDir, "README.md"), "AWP v1.12.0 E2E Git workspace\n");
  writeFileSync(join(projectDir, "alpha.ts"), "export const alpha = 1;\nexport const alphaTag = 'orig';\n");
  writeFileSync(join(projectDir, "beta.ts"), "export const beta = 2;\nexport const betaTag = 'orig';\n");
  writeFileSync(join(projectDir, "gamma.ts"), "export const gamma = 3;\nexport const gammaTag = 'orig';\n");
  git(["add", "-A"]);
  git(["commit", "-m", "chore: initial v112 git repo"]);

  // Dirty workspace changes: 3 modified tracked files + 1 untracked file
  writeFileSync(join(projectDir, "alpha.ts"), "export const alpha = 101;\nexport const alphaTag = 'modified-alpha';\n");
  writeFileSync(join(projectDir, "beta.ts"), "export const beta = 202;\nexport const betaTag = 'modified-beta';\n");
  writeFileSync(join(projectDir, "gamma.ts"), "export const gamma = 303;\nexport const gammaTag = 'modified-gamma';\n");
  writeFileSync(join(projectDir, "untracked.txt"), "UNTRACKED_V112_CONTENT\n");

  const zeroUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };

  const writeSessionFile = (id, name, turns) => {
    const baseTs = "2026-11-30T01:00:00.000Z";
    const rows = [
      { type: "session", version: 3, id, timestamp: baseTs, cwd: projectDir },
      { type: "session_info", id: "name", parentId: null, timestamp: baseTs, name },
      { type: "model_change", id: "mc1", parentId: "name", timestamp: baseTs, provider: "faux-v112", modelId: "faux-v112-1" },
    ];
    let parentId = "mc1";
    for (const turn of turns) {
      rows.push({
        type: "message",
        id: turn.userId,
        parentId,
        timestamp: turn.ts,
        message: { role: "user", content: turn.userText },
      });
      rows.push({
        type: "message",
        id: turn.assistantId,
        parentId: turn.userId,
        timestamp: turn.ts,
        message: { role: "assistant", content: [{ type: "text", text: turn.assistantText }], usage: zeroUsage },
      });
      parentId = turn.assistantId;
    }
    writeFileSync(join(sessionsDir, `${id}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  };

  writeSessionFile("e2e-v112-idle", "AWP v1.12 Idle & Lazy Gate", [
    {
      userId: "i1",
      assistantId: "i2",
      ts: "2026-11-30T01:00:05.000Z",
      userText: "Plain text baseline prompt",
      assistantText: "AWP_V112_IDLE_PLAIN_READY",
    },
  ]);

  writeSessionFile("e2e-v112-safety", "AWP v1.12 Safety & Git Gate", [
    {
      userId: "s1",
      assistantId: "s2",
      ts: "2026-11-30T01:01:00.000Z",
      userText: "Safety baseline prompt",
      assistantText: "AWP_V112_SAFETY_READY",
    },
  ]);
}

async function openContext(b) {
  const context = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addInitScript(() => {
    localStorage.setItem("pi-locale", "zh-CN");
    localStorage.setItem("pi-theme", "dark");
    localStorage.setItem("pi-web:file-explorer:visible", "true");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);

  const pageErrors = [];
  const http5xx = [];
  const apiErrors = [];
  const chunkRequests = [];
  const durableRequests = [];

  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("request", (req) => {
    const urlObj = new URL(req.url());
    if (urlObj.pathname.startsWith("/_next/static/chunks/")) {
      chunkRequests.push({
        file: urlObj.pathname.slice("/_next/static/chunks/".length),
        pathname: urlObj.pathname,
        ts: Date.now(),
      });
    }
    if (urlObj.pathname === "/api/durable") {
      durableRequests.push({ method: req.method(), url: req.url(), ts: Date.now() });
    }
  });
  page.on("response", (res) => {
    const status = res.status();
    const urlObj = new URL(res.url());
    if (status >= 500) {
      const isExpectedProofNoAuth = status === 503 && urlObj.pathname.endsWith("/proof");
      if (!isExpectedProofNoAuth) {
        http5xx.push(`${status} ${res.url()}`);
      }
      return;
    }
    if (status >= 400 && urlObj.pathname.startsWith("/api/")) {
      const isExpectedCasOrSync409 =
        status === 409
        && (urlObj.pathname === "/api/enhancement-state" || urlObj.pathname.startsWith("/api/sessions/"));
      if (!isExpectedCasOrSync409) {
        apiErrors.push(`${status} ${res.url()}`);
      }
    }
  });

  return { context, page, pageErrors, http5xx, apiErrors, chunkRequests, durableRequests };
}

async function waitEnhancementsReady(page) {
  await page.waitForFunction(() => Boolean(window.__PI_WEB_ENHANCEMENTS_LOADED__), {}, { timeout: 25_000 });
}

function assertCleanPage(pageErrors, http5xx, apiErrors, label) {
  assert.deepEqual(pageErrors, [], `${label}: unexpected pageerror: ${pageErrors.join(" | ")}`);
  assert.deepEqual(http5xx, [], `${label}: unexpected 5xx response: ${http5xx.join(" | ")}`);
  assert.deepEqual(apiErrors, [], `${label}: unexpected 4xx API response: ${apiErrors.join(" | ")}`);
}

try {
  const { lazyCodeChunks, prismChunks, svgChunks } = discoverLazyBuildChunks();
  console.log(`[v1.12.0 Gate] SvgCodeBlock chunks: ${[...svgChunks].join(", ")}`);
  console.log(`[v1.12.0 Gate] LazyCode chunks: ${[...lazyCodeChunks].join(", ")}`);
  console.log(`[v1.12.0 Gate] Prism chunks: ${[...prismChunks].join(", ")}`);

  llmServer = await startMockOpenAiServer();
  createSeedFiles(llmServer.baseUrl);

  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  server = await startNextServer(port);
  browser = await chromium.launch();

  const { context, page, pageErrors, http5xx, apiErrors, chunkRequests, durableRequests } = await openContext(browser);

  // -------------------------------------------------------------------------
  // Gate 1 (Part A) & Gate 2: Initial load without code blocks + zero idle polling
  // -------------------------------------------------------------------------
  console.log("[Gate 1A & Gate 2] Loading /?session=e2e-v112-idle and observing lazy chunks + idle durable polling...");
  await page.goto(`${base}/?session=e2e-v112-idle`, { waitUntil: "domcontentloaded" });
  await page.getByText("AWP_V112_IDLE_PLAIN_READY").waitFor({ state: "visible" });
  await waitEnhancementsReady(page);

  // Wait t+1500ms for initial mount fetches to settle
  await delay(1500);

  const initialRequestedChunkFiles = new Set(chunkRequests.map((item) => item.file));
  for (const file of lazyCodeChunks) {
    assert.equal(
      initialRequestedChunkFiles.has(file),
      false,
      `Initial load of / without code blocks must NOT fetch LazyCodeHighlighter chunk (${file})`,
    );
  }
  for (const file of prismChunks) {
    assert.equal(
      initialRequestedChunkFiles.has(file),
      false,
      `Initial load of / without code blocks must NOT fetch Prism chunk (${file})`,
    );
  }
  console.log(`[Gate 1A] PASSED (initial chunks=${initialRequestedChunkFiles.size}, zero LazyCodeHighlighter/Prism chunks fetched)`);

  // Gate 2: Observe /api/durable for 6500ms continuously after t+1500ms settle
  const durableCountBeforeWindow = durableRequests.length;
  await delay(6500);
  const durableCountAfterWindow = durableRequests.length;
  const idlePolls = durableCountAfterWindow - durableCountBeforeWindow;
  assert.equal(
    idlePolls,
    0,
    `Expected 0 /api/durable periodic requests during 6500ms idle window, got ${idlePolls}`,
  );
  assertCleanPage(pageErrors, http5xx, apiErrors, "Gate 1A & Gate 2");
  console.log(`[Gate 2] PASSED (initial /api/durable=${durableCountBeforeWindow}, idle 6500ms window polls=${idlePolls})`);

  // -------------------------------------------------------------------------
  // Gate 1 (Part B): Trigger Markdown code block reply & verify on-demand highlight chunk + DOM
  // -------------------------------------------------------------------------
  console.log("[Gate 1B] Sending Markdown code-block prompt and verifying on-demand lazy chunk + highlighted DOM...");
  const composer = page.locator("textarea.chat-input-textarea");
  await composer.click();
  await composer.fill("E2E_CODE_BLOCK_PROMPT");
  await composer.press("Enter");

  await page.getByText("AWP_V112_CODE_RENDER_OK").waitFor({ state: "visible", timeout: 25_000 });

  await waitForCondition(() => {
    const requested = new Set(chunkRequests.map((item) => item.file));
    const hasLazy = [...lazyCodeChunks].some((f) => requested.has(f));
    const hasPrism = [...prismChunks].some((f) => requested.has(f));
    return hasLazy && hasPrism;
  }, 20_000, "LazyCodeHighlighter and Prism chunks were not loaded after Markdown code block rendered");

  await waitForCondition(async () => {
    return await page.evaluate(() => {
      const codeBlocks = Array.from(document.querySelectorAll("pre code"));
      const target = codeBlocks.find((el) => (el.textContent || "").includes("v112GateHighlight"));
      if (!target) return false;
      const lineNumbers = target.querySelectorAll(".linenumber, .react-syntax-highlighter-line-number");
      const tokenSpans = Array.from(target.querySelectorAll("span")).filter((sp) => Boolean(sp.getAttribute("style")));
      return lineNumbers.length >= 2 && tokenSpans.length >= 4;
    });
  }, 20_000, "Code block did not render PrismAsyncLight highlighted DOM tokens/line numbers");

  // Also verify SvgCodeBlock lazy chunk loaded and sanitized SVG blob preview rendered
  await waitForCondition(() => {
    const requested = new Set(chunkRequests.map((item) => item.file));
    return svgChunks.size === 0 || [...svgChunks].some((f) => requested.has(f));
  }, 15_000, "SvgCodeBlock chunk was not loaded after SVG block rendered");
  await page.locator("img[src^=\"blob:\"]").first().waitFor({ state: "visible", timeout: 15_000 });
  assertCleanPage(pageErrors, http5xx, apiErrors, "Gate 1B");
  console.log("[Gate 1B] PASSED");

  // -------------------------------------------------------------------------
  // Gate 3: Interactive Tool Safety Policy Gate
  // -------------------------------------------------------------------------
  console.log("[Gate 3] Testing interactive tool safety policy toggle, persistence, and tool interception...");
  await page.goto(`${base}/?session=e2e-v112-safety`, { waitUntil: "domcontentloaded" });
  await page.getByText("AWP_V112_SAFETY_READY").waitFor({ state: "visible" });
  await waitEnhancementsReady(page);

  const safetyBtn = page.locator('[data-safety-mode-trigger="true"]:visible').first();
  await safetyBtn.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await safetyBtn.getAttribute("data-safety-mode"), "auto");
  assert.ok((await safetyBtn.innerText()).includes("安全: 标准"));

  // Toggle auto -> confirm_destructive
  const confirmPolicyResp = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/tools/safety-policy" && res.request().method() === "POST",
    { timeout: 15_000 },
  );
  await safetyBtn.click();
  const confirmRes = await confirmPolicyResp;
  assert.ok(confirmRes.ok(), `POST /api/tools/safety-policy failed: ${confirmRes.status()}`);
  assert.equal((await confirmRes.json()).mode, "confirm_destructive");
  assert.equal(await safetyBtn.getAttribute("data-safety-mode"), "confirm_destructive");
  assert.ok((await safetyBtn.innerText()).includes("安全: 高危审批"));

  // Reload and verify persistence
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText("AWP_V112_SAFETY_READY").waitFor({ state: "visible" });
  await waitEnhancementsReady(page);
  await safetyBtn.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await safetyBtn.getAttribute("data-safety-mode"), "confirm_destructive");
  assert.ok((await safetyBtn.innerText()).includes("安全: 高危审批"));

  // Trigger destructive bash tool in confirm_destructive mode -> expect approval dialog -> reject
  await composer.click();
  await composer.fill("E2E_SAFETY_CONFIRM_BASH");
  await composer.press("Enter");

  const approvalDialog = page.locator('[role="dialog"]', { hasText: "高危操作审批" }).first();
  await approvalDialog.waitFor({ state: "visible", timeout: 20_000 });
  const rejectOption = approvalDialog.locator('[data-extension-option][aria-label="拒绝执行"]');
  await rejectOption.waitFor({ state: "visible" });
  await rejectOption.click();
  await approvalDialog.waitFor({ state: "hidden", timeout: 15_000 });
  await page.getByText("E2E_CONFIRM_REJECTED_OK").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(existsSync(join(projectDir, "e2e-never-should-run")), false);

  // Toggle confirm_destructive -> read_only
  const readOnlyPolicyResp = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/tools/safety-policy" && res.request().method() === "POST",
    { timeout: 15_000 },
  );
  await safetyBtn.click();
  const readOnlyRes = await readOnlyPolicyResp;
  assert.ok(readOnlyRes.ok(), `POST /api/tools/safety-policy failed: ${readOnlyRes.status()}`);
  assert.equal((await readOnlyRes.json()).mode, "read_only");
  assert.equal(await safetyBtn.getAttribute("data-safety-mode"), "read_only");
  assert.ok((await safetyBtn.innerText()).includes("安全: 只读"));

  // Reload and verify read_only persistence
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText("AWP_V112_SAFETY_READY").waitFor({ state: "visible" });
  await waitEnhancementsReady(page);
  await safetyBtn.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await safetyBtn.getAttribute("data-safety-mode"), "read_only");
  assert.ok((await safetyBtn.innerText()).includes("安全: 只读"));

  // Trigger mutating bash tool in read_only mode -> expect immediate block without dialog
  await composer.click();
  await composer.fill("E2E_SAFETY_READONLY_BASH");
  await composer.press("Enter");
  await page.getByText("E2E_READONLY_BLOCKED_OK").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(
    existsSync(join(projectDir, "e2e-readonly-blocked.txt")),
    false,
    "Mutating bash command must NOT execute in read_only mode",
  );

  // Restore safety mode back to auto
  const autoPolicyResp = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/tools/safety-policy" && res.request().method() === "POST",
    { timeout: 15_000 },
  );
  await safetyBtn.click();
  const autoRes = await autoPolicyResp;
  assert.ok(autoRes.ok(), `POST /api/tools/safety-policy failed: ${autoRes.status()}`);
  assert.equal((await autoRes.json()).mode, "auto");
  assert.equal(await safetyBtn.getAttribute("data-safety-mode"), "auto");
  assert.ok((await safetyBtn.innerText()).includes("安全: 标准"));

  assertCleanPage(pageErrors, http5xx, apiErrors, "Gate 3");
  console.log("[Gate 3] PASSED");

  // -------------------------------------------------------------------------
  // Gate 4: Multi-file Git Review Center (FileExplorer + FileViewer Diff)
  // -------------------------------------------------------------------------
  console.log("[Gate 4] Testing multi-file Git Review Center (review-all, stage/unstage, discard, diff prev/next)...");
  const revealSidebar = page.getByRole("button", { name: "显示侧边栏", exact: true });
  if (await revealSidebar.isVisible()) await revealSidebar.click();

  const changesBtn = page.locator('button[title*="个变更文件"]');
  await changesBtn.waitFor({ state: "visible", timeout: 15_000 });
  if ((await changesBtn.getAttribute("aria-pressed")) !== "true") {
    await changesBtn.click();
  }

  const alphaRow = page.locator('[data-file-open="true"]', { hasText: "alpha.ts" }).first();
  const betaRow = page.locator('[data-file-open="true"]', { hasText: "beta.ts" }).first();
  const gammaRow = page.locator('[data-file-open="true"]', { hasText: "gamma.ts" }).first();
  await alphaRow.waitFor({ state: "visible", timeout: 15_000 });
  await betaRow.waitFor({ state: "visible", timeout: 15_000 });
  await gammaRow.waitFor({ state: "visible", timeout: 15_000 });

  // 4.1 Click [data-git-review-all="true"] -> verify Chinese multi-file review prompt in composer
  const reviewAllBtn = page.locator('[data-git-review-all="true"]');
  await reviewAllBtn.waitFor({ state: "visible" });
  await reviewAllBtn.click();
  const reviewPrompt = await composer.inputValue();
  assert.ok(reviewPrompt.includes("alpha.ts"), `Review-all prompt must include alpha.ts: ${reviewPrompt}`);
  assert.ok(reviewPrompt.includes("beta.ts"), `Review-all prompt must include beta.ts: ${reviewPrompt}`);
  assert.ok(/审阅|变更/.test(reviewPrompt), `Review-all prompt must be Chinese review prompt: ${reviewPrompt}`);
  await composer.fill("");

  // 4.2 Stage & Unstage alpha.ts via inline [data-git-file-stage] / [data-git-file-unstage]
  const stageResp = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/git/file-action" && res.request().method() === "POST",
    { timeout: 15_000 },
  );
  await alphaRow.locator('[data-git-file-stage="true"]').click();
  assert.ok((await stageResp).ok(), "Stage action failed");
  await alphaRow.locator('[data-git-file-unstage="true"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.ok(git(["status", "--porcelain"]).includes("M  alpha.ts"), "alpha.ts must be staged in git status");

  const unstageResp = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/git/file-action" && res.request().method() === "POST",
    { timeout: 15_000 },
  );
  await alphaRow.locator('[data-git-file-unstage="true"]').click();
  assert.ok((await unstageResp).ok(), "Unstage action failed");
  await alphaRow.locator('[data-git-file-stage="true"]').waitFor({ state: "visible", timeout: 15_000 });

  // 4.3 Discard beta.ts with two-step UI confirmation ("确认放弃") and verify disk restore
  await betaRow.locator('[data-git-file-discard="true"]').click();
  const discardConfirmBtn = betaRow.locator('[data-git-file-discard-confirm="true"]');
  await discardConfirmBtn.waitFor({ state: "visible" });
  assert.ok((await discardConfirmBtn.innerText()).includes("确认放弃"));

  const discardResp = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/git/file-action" && res.request().method() === "POST",
    { timeout: 15_000 },
  );
  await discardConfirmBtn.click();
  assert.ok((await discardResp).ok(), "Discard action failed");
  await betaRow.waitFor({ state: "hidden", timeout: 15_000 });
  assert.equal(
    readFileSync(join(projectDir, "beta.ts"), "utf8"),
    "export const beta = 2;\nexport const betaTag = 'orig';\n",
    "beta.ts must be restored on disk after discard",
  );

  // 4.4 Open alpha.ts in Diff mode and navigate across changed files using [data-diff-next-file] / [data-diff-prev-file]
  await alphaRow.click();
  const diffNextBtn = page.locator('[data-diff-next-file="true"]');
  const diffPrevBtn = page.locator('[data-diff-prev-file="true"]');
  const diffIndexEl = page.locator('[data-diff-file-index="true"]');
  const viewerPathEl = page.locator(".file-viewer-path");

  await diffNextBtn.waitFor({ state: "visible", timeout: 15_000 });
  await diffPrevBtn.waitFor({ state: "visible", timeout: 15_000 });
  const initialPathText = (await viewerPathEl.innerText()).trim();
  const initialIndexText = (await diffIndexEl.innerText()).trim();
  assert.ok(initialPathText.includes("alpha.ts"), `Expected initial diff file alpha.ts, got ${initialPathText}`);
  assert.match(initialIndexText, /^1\/\d+$/);

  await diffNextBtn.click();
  await waitForCondition(async () => {
    const nextPath = (await viewerPathEl.innerText().catch(() => "")).trim();
    const nextIdx = (await diffIndexEl.innerText().catch(() => "")).trim();
    return nextPath && nextPath !== initialPathText && nextIdx.startsWith("2/");
  }, 15_000, "Diff next-file navigation did not switch to the second changed file");

  const secondPathText = (await viewerPathEl.innerText()).trim();
  assert.notEqual(secondPathText, initialPathText);

  await diffPrevBtn.click();
  await waitForCondition(async () => {
    const backPath = (await viewerPathEl.innerText().catch(() => "")).trim();
    const backIdx = (await diffIndexEl.innerText().catch(() => "")).trim();
    return backPath === initialPathText && backIdx === initialIndexText;
  }, 15_000, "Diff prev-file navigation did not return to the first changed file");

  // -------------------------------------------------------------------------
  // Gate 5: Zero runtime errors across all scenarios
  // -------------------------------------------------------------------------
  assertCleanPage(pageErrors, http5xx, apiErrors, "Gate 4 & Gate 5");
  console.log("[Gate 4] PASSED");
  console.log("[Gate 5] PASSED");

  await context.close();
  console.log(JSON.stringify({
    status: "PASSED",
    gates: 5,
    idleDurablesIn6500ms: idlePolls,
    pageErrors: 0,
    http5xx: 0,
    apiErrors: 0,
  }));
} catch (error) {
  const activePage = browser?.contexts().flatMap((c) => c.pages()).at(-1);
  if (activePage) {
    const failDir = join(root, "test-results", "awp-v112-gate");
    mkdirSync(failDir, { recursive: true });
    await activePage.screenshot({ path: join(failDir, "failure.png") }).catch(() => {});
    writeFileSync(join(failDir, "failure-dom.txt"), await activePage.locator("body").innerText().catch(() => ""));
    if (existsSync(serverLogPath)) {
      writeFileSync(join(failDir, "server.log"), readFileSync(serverLogPath, "utf8"));
    }
    console.error(`[v1.12.0 Gate] Failure artifacts saved to ${failDir}`);
  }
  throw error;
} finally {
  await browser?.close().catch(() => {});
  await stopChildProcess(server).catch(() => {});
  await llmServer?.close().catch(() => {});
  serverLogStream.end();
  rmSync(tmpRoot, { recursive: true, force: true });
}
