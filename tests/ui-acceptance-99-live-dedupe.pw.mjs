// Actual Next app/AppShell flow with a synthetic-only browser API fixture.
// Verifies exact receipt identity transfers to unmapped history across refresh
// before same-request replay, while distinct same-text requests remain separate.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const runtimeRoot = path.resolve(process.env.AWP_REFRESH_RUNTIME_ROOT || root);
const require = createRequire(path.join(runtimeRoot, "package.json"));
const { chromium } = require("playwright");
const expectedBuildId = process.env.AWP_EXPECTED_REFRESH_BUILD_ID;
const buildId = fs.readFileSync(path.join(runtimeRoot, ".next", "BUILD_ID"), "utf8").trim();
const verifiedSourceFiles = [
  "app/page.tsx",
  "components/AppShell.tsx",
  "components/ChatWindow.tsx",
  "components/ChatInput.tsx",
  "hooks/useAgentSession.ts",
  "lib/prompt-recovery.ts",
  "lib/agent-client.ts",
  "lib/prompt-submissions.ts",
  "lib/agent-event-connection.ts",
  "lib/native-event-batch-client.ts",
  "lib/agent-event-wire.ts",
  "lib/session-sync-client.ts",
  "lib/session-sync-storage.ts",
];
const sourceHashes = Object.fromEntries(verifiedSourceFiles.map(file => {
  const worktreeSource = fs.readFileSync(path.join(root, file));
  const runtimeSource = fs.readFileSync(path.join(runtimeRoot, file));
  const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
  const worktreeHash = digest(worktreeSource);
  const runtimeHash = digest(runtimeSource);
  if (worktreeHash !== runtimeHash) {
    throw new Error(`Runtime source differs from the candidate worktree: ${file} (${worktreeHash} != ${runtimeHash})`);
  }
  return [file, worktreeHash];
}));
const scratchRoot = process.env.AWP_TEST_SCRATCH_ROOT || path.join(root, "tmp");
fs.mkdirSync(scratchRoot, { recursive: true });
const scratch = fs.mkdtempSync(path.join(scratchRoot, "awp-99-live-dedupe-"));
const preciseEvent = process.env.AWP99_PRECISE_EVENT === "1";
const agentDir = path.join(scratch, "agent");
const promptText = "合成执行中提问：相同 requestId 只显示一次";
const sessionId = "synthetic-session-99-live-dedupe";
const entryId = "synthetic-user-entry-99-live-dedupe";
const distinctRequestId = "00000000000000000000000000000002";
const distinctEntryId = "synthetic-user-entry-99-distinct";
const model = null;
const pageErrors = [];
const externalRequests = [];
const apiCalls = [];
const promptPosts = [];
let sessionInfo = null;
let eventStreamCount = 0;
let initialEventSent = false;
let refreshEventSent = false;
let receiptSent = false;
let replaySent = false;
let distinctEventSent = false;
let historyWithoutMapping = false;
let historyReads = 0;
let committedHistoryReads = 0;
let child;
let browser;
let serverLog = "";
let origin;
let diagnosticPage;

if (!process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
  throw new Error("PLAYWRIGHT_CHROMIUM_EXECUTABLE must point to the isolated Chromium wrapper");
}
if (expectedBuildId && expectedBuildId !== buildId) {
  throw new Error(`Unexpected Next build ID: expected ${expectedBuildId}, got ${buildId}`);
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
const promptAccepted = deferred();
const postCommitHistoryRequested = deferred();
const releasePostCommitHistory = deferred();
const secondEventStreamRequested = deferred();
const releaseSecondEventStream = deferred();
const receiptRequested = deferred();
const releaseReceipt = deferred();
const replayRequested = deferred();
const releaseReplay = deferred();
const distinctEventRequested = deferred();
const releaseDistinctEvent = deferred();

function jsonResponse(data, status = 200) {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(data) };
}
function currentHistory() {
  if (!promptPosts.length) return [];
  return [{ role: "user", content: promptText, timestamp: 1795456800000 }];
}
function sessionPayload() {
  const messages = currentHistory();
  const ids = messages.length ? [entryId] : [];
  return {
    sessionId,
    info: sessionInfo,
    filePath: sessionInfo?.path ?? "",
    tree: [],
    treeFormat: "summary",
    leafId: null,
    totalActiveMs: 0,
    snapshotRevision: messages.length ? (historyWithoutMapping ? "synthetic-revision-2" : "synthetic-revision-1") : "synthetic-revision-0",
    context: {
      messages,
      entryIds: ids,
      oldestEntryId: ids[0] ?? null,
      hasMore: false,
      thinkingLevel: "off",
      model,
    },
    promptEntryIds: messages.length && !historyWithoutMapping ? { [promptPosts[0].requestId]: entryId } : {},
    observedPromptEntryIds: {},
  };
}
function pageEvent(requestId, eventEntryId = entryId) {
  return {
    type: "message_end",
    message: { role: "user", content: promptText, timestamp: 1795456800000 },
    requestId,
    ...(eventEntryId ? { entryId: eventEntryId } : {}),
  };
}

async function fixture(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin) {
    externalRequests.push(url.origin);
    await route.abort("blockedbyclient");
    return;
  }
  if (!url.pathname.startsWith("/api/")) {
    await route.continue();
    return;
  }

  const method = request.method();
  const body = method === "GET" || method === "HEAD" ? null : (request.postDataJSON() ?? {});
  apiCalls.push({ method, path: url.pathname, type: body?.type ?? null });
  const reply = async (data, status = 200) => route.fulfill(jsonResponse(data, status));

  if (url.pathname === "/api/cwd/validate" && method === "POST") {
    const cwd = body?.cwd;
    return reply({ cwd: typeof cwd === "string" ? cwd : "/isolated", exists: true });
  }
  if (url.pathname === "/api/execution-engines") {
    return reply({ defaultEngine: "pi", pi: { enabled: true }, codex: { enabled: false } });
  }
  if (url.pathname === "/api/execution-engines/connections") return reply({ registry: { revision: 0, connections: [], selectedConnectionId: null } });
  if (url.pathname === "/api/models") {
    return reply({ models: {}, modelList: [], defaultModel: null, defaultThinkingLevel: null, skills: [], tools: [] });
  }
  if (url.pathname === "/api/enhancement-state") {
    return route.fulfill({ status: 200, headers: { "x-pi-enhancement-state": "absent", "content-type": "application/json" }, body: "{}" });
  }
  if (url.pathname === "/api/sessions" && method === "GET") {
    return reply({ sessions: sessionInfo ? [sessionInfo] : [], runningSessionIds: promptPosts.length ? [sessionId] : [] });
  }
  if (url.pathname === `/api/sessions/${sessionId}/state`) {
    return reply({ running: promptPosts.length > 0, runtimeAlive: true, state: { isStreaming: promptPosts.length > 0, isPromptRunning: false, thinkingLevel: "off", model, queuedMessages: { steering: [], followUp: [] } } });
  }
  if (url.pathname === `/api/sessions/${sessionId}` && method === "GET") {
    historyReads++;
    if (url.searchParams.has("sync") || url.searchParams.has("tree")) {
      if (promptPosts.length && committedHistoryReads++ === 0) {
        postCommitHistoryRequested.resolve();
        await releasePostCommitHistory.promise;
      }
      return reply(sessionPayload());
    }
    return reply({ sessionId, info: sessionInfo, tree: [], leafId: null, totalActiveMs: 0, context: { messages: [], entryIds: [] } });
  }
  if (url.pathname === "/api/agent/running") {
    return reply({ runningSessionIds: [], completionNotificationSuppressedSessionIds: [], interactionState: { version: 1, sessions: [] } });
  }
  if (url.pathname === "/api/agent/new" && method === "POST") {
    assert.equal(body?.type, "ensure_session", "the first prompt must create one session through AppShell/ChatWindow");
    sessionInfo = {
      id: sessionId,
      path: "/isolated/.pi/agent/sessions/synthetic-session-99-live-dedupe.jsonl",
      cwd: body.cwd ?? "/isolated",
      name: undefined,
      created: "2026-11-23T00:00:00.000Z",
      modified: "2026-11-23T00:00:00.000Z",
      messageCount: 0,
      firstMessage: "",
    };
    return reply({ success: true, sessionId, data: null, model, thinkingLevel: "off" });
  }
  if (url.pathname === `/api/agent/${sessionId}/events` && method === "GET") {
    ++eventStreamCount;
    const batch = events => reply({ reset: false, epoch: "fixture", cursor: `fixture:${eventStreamCount}`, events });
    const generation = Number(request.headers()["x-awp-test-generation"] ?? "1");
    if (generation === 1) {
      await promptAccepted.promise;
      if (initialEventSent) return batch([]);
      initialEventSent = true;
      return batch([
        { type: "connected", isStreaming: true, pendingExtensionUiIds: [] },
        pageEvent(promptPosts[0].requestId),
        pageEvent(promptPosts[0].requestId),
      ]);
    }
    if (generation === 2 && !refreshEventSent) {
      secondEventStreamRequested.resolve();
      await releaseSecondEventStream.promise;
      refreshEventSent = true;
      return batch([
        { type: "connected", isStreaming: true, pendingExtensionUiIds: [] },
        pageEvent(promptPosts[0].requestId, preciseEvent ? entryId : null),
      ]);
    }
    if (generation === 2 && !receiptSent) {
      receiptRequested.resolve();
      await releaseReceipt.promise;
      receiptSent = true;
      return batch([{ type: "prompt_delivery", requestId: promptPosts[0].requestId,
        receipt: { status: "committed", entryId } }]);
    }
    if (generation === 2 && !replaySent) {
      replayRequested.resolve();
      await releaseReplay.promise;
      replaySent = true;
      return batch([pageEvent(promptPosts[0].requestId, null)]);
    }
    if (generation === 2 && !distinctEventSent) {
      distinctEventRequested.resolve();
      await releaseDistinctEvent.promise;
      distinctEventSent = true;
      return batch([pageEvent(distinctRequestId, distinctEntryId)]);
    }
    return batch([]);
  }
  if (url.pathname === `/api/agent/${sessionId}/lease`) return reply({ success: true, data: {} });
  if (url.pathname === `/api/agent/${sessionId}` && method === "GET") {
    if (url.searchParams.has("requestId")) return reply({ status: "accepted", inFlight: true });
    if (url.searchParams.has("interactions")) return reply({ pendingExtensionUiRequests: [], uncommittedPrompts: [] });
    if (url.searchParams.has("inbox")) return reply({ uncommittedPrompts: [] });
    return reply({ running: promptPosts.length > 0, runtimeAlive: true, state: { isStreaming: promptPosts.length > 0, isPromptRunning: false, thinkingLevel: "off", model, queuedMessages: { steering: [], followUp: [] } } });
  }
  if (url.pathname === `/api/agent/${sessionId}` && method === "POST") {
    if (body?.type === "prompt") {
      promptPosts.push({ requestId: body.requestId, message: body.message });
      assert.match(body.requestId ?? "", /^[0-9a-f]{32}$/, "the UI must assign one stable requestId before sending");
      assert.equal(body.message, promptText);
      promptAccepted.resolve();
      sessionInfo = { ...sessionInfo, messageCount: 1, firstMessage: promptText };
      return reply({ success: true, data: { isStreaming: true }, requestId: body.requestId, receipt: { status: "accepted" } });
    }
    return reply({ success: true, data: {} });
  }

  // All other API calls remain synthetic and read-only. Unknown writes are
  // reported at the final gate instead of being allowed to reach Next routes.
  return reply({ success: true, data: {}, sessions: [], models: {}, modelList: [], skills: [], tools: [], projects: [], worktrees: [], runningSessionIds: [] });
}

function signedCookie(password) {
  const payload = `v1.${Math.floor(Date.now() / 1000) + 3600}.${crypto.randomBytes(16).toString("hex")}`;
  const signature = crypto.createHmac("sha256", password).update(`pi-web-session:${payload}`).digest("hex");
  return `${payload}.${signature}`;
}
function userBubbleCount(page) {
  return page.locator('[data-message-role="user"]').evaluateAll((nodes, text) =>
    nodes.filter(node => node.textContent?.includes(text)).length, promptText);
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

try {
  fs.mkdirSync(agentDir, { recursive: true });
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  const password = crypto.randomUUID();
  child = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: runtimeRoot,
    env: {
      ...process.env,
      HOME: scratch,
      USERPROFILE: scratch,
      PI_CODING_AGENT_DIR: agentDir,
      PI_AGENT_DIR: agentDir,
      PI_WEB_PASSWORD: password,
      PI_OFFLINE: "1",
      PI_WEB_MAINTENANCE_HOLD: "1",
      PI_WEB_LOCAL_CODEX_AUTOSTART: "0",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", chunk => { serverLog = (serverLog + chunk).slice(-12000); });
  child.stderr.on("data", chunk => { serverLog = (serverLog + chunk).slice(-12000); });

  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) throw new Error(`Next exited before ready (build ${buildId}):\n${serverLog}`);
    try {
      const response = await fetch(`${origin}/login`);
      if (response.ok) { ready = true; break; }
    } catch { /* Next is still starting. */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(ready, true, `Next did not become ready (build ${buildId}):\n${serverLog}`);

  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });
  const context = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 1280, height: 820 },
    serviceWorkers: "block",
  });
  await context.addCookies([{ name: "pi_web_session", value: signedCookie(password), url: origin }]);
  await context.addInitScript(() => {
    window.__awp99Generation = Number(sessionStorage.getItem("awp99-generation") ?? "0") + 1;
    sessionStorage.setItem("awp99-generation", String(window.__awp99Generation));
    window.__awp99StreamEvents = [];
    const nativeFetch = window.fetch;
    window.fetch = async (...args) => {
      const requestUrl = typeof args[0] === "string" ? args[0] : args[0].url;
      if (requestUrl.includes("/events?format=batch")) {
        const options = { ...(args[1] ?? {}) };
        const headers = new Headers(options.headers ?? (args[0] instanceof Request ? args[0].headers : undefined));
        headers.set("x-awp-test-generation", String(window.__awp99Generation));
        options.headers = headers;
        args[1] = options;
      }
      const response = await nativeFetch(...args);
      if (requestUrl.includes("/events?format=batch")) {
        try { const batch = await response.clone().json(); window.__awp99StreamEvents.push(...batch.events); } catch { /* Let the real client report invalid responses. */ }
      }
      return response;
    };
  });
  await context.route("**/*", fixture);
  const page = await context.newPage();
  diagnosticPage = page;
  page.on("pageerror", error => pageErrors.push(error.stack || error.message));
  page.on("request", request => {
    if (new URL(request.url()).origin !== origin) externalRequests.push(new URL(request.url()).origin);
  });

  await page.goto(`${origin}/?engine=pi&cwd=${encodeURIComponent("/isolated")}`, { waitUntil: "domcontentloaded" });
  const composer = page.locator(".chat-composer-card textarea.chat-input-textarea").first();
  await composer.waitFor({ state: "visible", timeout: 25000 });
  await composer.fill(promptText);
  const sendButton = page.locator(".chat-composer-card button.chat-composer-send").first();
  await sendButton.waitFor({ state: "visible" });
  assert.equal(await sendButton.isEnabled(), true, "the real AppShell composer must admit the first prompt");

  const promptResponse = page.waitForResponse(response => {
    const req = response.request();
    if (response.url() !== `${origin}/api/agent/${sessionId}` || req.method() !== "POST") return false;
    try { return req.postDataJSON()?.type === "prompt"; } catch { return false; }
  }, { timeout: 15000 });
  await sendButton.click();
  await promptResponse;
  await page.waitForFunction(id => new URLSearchParams(location.search).get("session") === id, sessionId, { timeout: 10000 });
  const waitSignal = async (promise, label, timeoutMs = 15000) => {
    let timer;
    try {
      await Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeoutMs); }),
      ]);
    } finally { clearTimeout(timer); }
  };

  const requestId = promptPosts[0]?.requestId;
  assert.match(requestId ?? "", /^[0-9a-f]{32}$/, "one synthetic request identity must be registered before the POST");
  assert.notEqual(requestId, distinctRequestId, "the synthetic second identity must differ from the one UI-submitted request");
  await page.waitForFunction(id => window.__awp99StreamEvents?.filter(event => event.type === "message_end" && event.requestId === id).length >= 2,
    requestId, { timeout: 10000 });
  await page.waitForFunction(text => [...document.querySelectorAll('[data-message-role="user"]')]
    .filter(node => node.textContent?.includes(text)).length === 1, promptText, { timeout: 10000 });
  await page.locator("[data-pi-native-agent-status]").waitFor({ state: "visible", timeout: 10000 });
  await waitSignal(postCommitHistoryRequested.promise, "in-flight history request");
  const initialHistoryResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === `/api/sessions/${sessionId}` && url.searchParams.has("sync");
  }, { timeout: 10000 });
  releasePostCommitHistory.resolve();
  await initialHistoryResponse;
  await page.waitForFunction(text => [...document.querySelectorAll('[data-message-role="user"]')]
    .filter(node => node.textContent?.includes(text)).length === 1, promptText, { timeout: 10000 });
  assert.equal(await userBubbleCount(page), 1, "repeated same-requestId message_end events plus matching in-flight history must render one user message");
  assert.equal(await page.locator("[data-pi-native-agent-status]").count(), 1, "the synthetic runtime must still be executing after history reconciliation");

  const historyBeforeReload = historyReads;
  historyWithoutMapping = true;
  const reloadHistoryResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === `/api/sessions/${sessionId}` && url.searchParams.has("sync");
  }, { timeout: 20000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await reloadHistoryResponse;
  assert.ok(historyReads > historyBeforeReload, "hard refresh must perform an authoritative synthetic history read");
  await page.waitForFunction(text => [...document.querySelectorAll('[data-message-role="user"]')]
    .filter(node => node.textContent?.includes(text)).length === 1, promptText, { timeout: 20000 });
  await waitSignal(secondEventStreamRequested.promise, "post-refresh event batch", 20000);
  assert.equal(await userBubbleCount(page), 1, "hard refresh must restore exactly one matching prompt from synthetic history while the request remains in flight");
  assert.equal(await page.evaluate(() => window.__awp99StreamEvents?.some(event => event.type === "message_end")), false,
    "the post-refresh duplicate event is held until the history row is visible");

  await page.evaluate(text => {
    const count = () => [...document.querySelectorAll('[data-message-role="user"]')].filter(node => node.textContent?.includes(text)).length;
    window.__awp99MaxUserBubbles = count();
    window.__awp99BubbleObserver = new MutationObserver(() => { window.__awp99MaxUserBubbles = Math.max(window.__awp99MaxUserBubbles, count()); });
    window.__awp99BubbleObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  }, promptText);
  releaseSecondEventStream.resolve();
  await page.waitForFunction(({ id, precise }) => window.__awp99StreamEvents?.some(event => event.type === "message_end" && event.requestId === id && (precise ? event.entryId === "synthetic-user-entry-99-live-dedupe" : !event.entryId)),
    { id: requestId, precise: preciseEvent }, { timeout: 10000 });
  await waitSignal(receiptRequested.promise, "committed receipt batch");
  await page.waitForFunction(({ text, count }) => [...document.querySelectorAll('[data-message-role="user"]')]
    .filter(node => node.textContent?.includes(text)).length === count, { text: promptText, count: preciseEvent ? 1 : 2 }, { timeout: 10000 });
  // Keep the receipt blocked long enough for the event consumer and React to settle.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)));
  const beforeReceiptBubbles = await userBubbleCount(page);
  const maxBeforeReceiptBubbles = await page.evaluate(() => { window.__awp99BubbleObserver.disconnect(); return window.__awp99MaxUserBubbles; });
  assert.equal(beforeReceiptBubbles, preciseEvent ? 1 : 2);
  assert.equal(maxBeforeReceiptBubbles, preciseEvent ? 1 : 2, "no transient duplicate with exact event identity");
  releaseReceipt.resolve();
  await waitSignal(replayRequested.promise, "same-request replay batch");
  await page.waitForFunction(text => [...document.querySelectorAll('[data-message-role="user"]')]
    .filter(node => node.textContent?.includes(text)).length === 1, promptText, { timeout: 10000 });
  const afterReceiptBubbles = await userBubbleCount(page);
  assert.equal(await page.evaluate(({ requestId, entryId }) => window.__awp99StreamEvents.some(event =>
    event.type === "prompt_delivery" && event.requestId === requestId && event.receipt?.status === "committed" && event.receipt.entryId === entryId),
    { requestId, entryId }), true, "the exact committed receipt must reach the actual event consumer");
  releaseReplay.resolve();
  await waitSignal(distinctEventRequested.promise, "distinct same-text event batch", 10000);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const afterReplayBubbles = await userBubbleCount(page);
  assert.equal(afterReplayBubbles, 1, "same-requestId replay after exact receipt must remain one bubble");

  releaseDistinctEvent.resolve();
  await page.waitForFunction(id => window.__awp99StreamEvents?.some(event => event.type === "message_end" && event.requestId === id),
    distinctRequestId, { timeout: 10000 });
  await page.waitForFunction(text => [...document.querySelectorAll('[data-message-role="user"]')]
    .filter(node => node.textContent?.includes(text)).length === 2, promptText, { timeout: 10000 });
  assert.equal(await userBubbleCount(page), 2, "identical text under a different requestId must remain a separate user message");

  assert.equal(promptPosts.length, 1, "hard refresh must not resubmit the first prompt");
  assert.equal(apiCalls.filter(call => call.method === "POST" && call.path === `/api/agent/${sessionId}` && call.type === "prompt").length,
    1, "the browser must POST the single UI-submitted prompt exactly once");
  assert.equal(promptPosts[0].requestId, requestId, "replayed events must use the original requestId");
  assert.equal(promptPosts[0].message, promptText);
  assert.ok(eventStreamCount >= 3, "hard refresh and the distinct identity case must use the real event batch connection");
  assert.equal(await page.locator("[data-pi-native-agent-status]").count(), 1, "the synthetic request remains in-flight through the distinct-identity event");
  assert.deepEqual(externalRequests, [], "all browser traffic must remain on the isolated local Next origin");
  assert.deepEqual(pageErrors, [], "the actual AppShell/ChatWindow path must not raise browser exceptions");
  console.log(JSON.stringify({
    status: "passed",
    scope: "actual-next-app-page-appshell-chatwindow-synthetic-api",
    buildId,
    runtimeRoot,
    preciseEvent,
    verifiedSourceFiles: Object.keys(sourceHashes),
    promptText,
    sessionId,
    requestId,
    promptPosts: promptPosts.length,
    distinctSyntheticRequestId: distinctRequestId,
    sessionCreateCalls: apiCalls.filter(call => call.method === "POST" && call.path === "/api/agent/new").length,
    historyReads,
    eventStreams: eventStreamCount,
    identityHandoffBubbles: { beforeReceipt: beforeReceiptBubbles, maxBeforeReceipt: maxBeforeReceiptBubbles, afterReceipt: afterReceiptBubbles, afterReplay: afterReplayBubbles },
    userBubblesAfterDistinctIdentityEvent: await userBubbleCount(page),
    apiCalls,
    externalRequests,
    pageErrors,
    persistentUserDataTouched: false,
    realSessionOrBackendAccess: false,
  }, null, 2));
} catch (error) {
  console.error(JSON.stringify({
    status: "failed",
    scope: "actual-next-app-page-appshell-chatwindow-synthetic-api",
    buildId,
    runtimeRoot,
    verifiedSourceFiles: Object.keys(sourceHashes),
    error: String(error?.stack || error),
    promptPosts,
    historyReads,
    committedHistoryReads,
    eventStreamCount,
    apiCalls,
    externalRequests,
    pageErrors,
    pageDiagnostics: diagnosticPage ? await diagnosticPage.evaluate(() => ({ href: location.href, body: document.body.innerText.slice(0, 1600), composerCount: document.querySelectorAll("textarea.chat-input-textarea").length })).catch(() => null) : null,
    serverLog,
    persistentUserDataTouched: false,
    realSessionOrBackendAccess: false,
  }, null, 2));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise(resolve => child.once("exit", resolve)),
      new Promise(resolve => setTimeout(resolve, 3000)),
    ]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  fs.rmSync(scratch, { recursive: true, force: true });
}
