// Actual Next app/AppShell flow with a synthetic-only browser API fixture.
// Verifies live assistant completion reconciles with persisted history by entry identity.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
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
  "components/MessageView.tsx",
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
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "awp-90-completion-"));
const agentDir = path.join(scratch, "agent");
const promptText = "合成任务：请给出唯一回复";
const responseText = "合成回复：完成事件和历史合并后只显示一次";
const sessionId = "synthetic-session-90-completion-event-first";
const userEntryId = "synthetic-user-entry-90-completion";
const assistantEntryId = "synthetic-assistant-entry-90-completion";
const sameTextAssistantEntryId = "synthetic-assistant-entry-90-distinct";
const model = null;
const pageErrors = [];
const externalRequests = [];
const apiCalls = [];
const promptPosts = [];
let sessionInfo = null;
let eventStreamCount = 0;
let initialEventsSent = false;
let agentEndSent = false;
let settledSent = false;
let historyFirstPhase = false;
let historyFirstMessagesSent = false;
let historyPersisted = false;
let includeSameTextIdentityCounterexample = false;
let holdNextPersistedHistoryRead = true;
let historyReads = 0;
let persistedHistoryReads = 0;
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
let agentEndBatchRequested = deferred();
let releaseAgentEndBatch = deferred();
let agentSettledBatchRequested = deferred();
let releaseAgentSettledBatch = deferred();
let persistedHistoryRequested = deferred();
let releasePersistedHistory = deferred();
let postSettledHistoryRequested = deferred();
let historyFirstMessageBatchRequested = deferred();
let releaseHistoryFirstMessageBatch = deferred();

function jsonResponse(data, status = 200) {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(data) };
}
function currentHistory() {
  if (!historyPersisted) return [];
  const messages = [
    { role: "user", content: promptText, timestamp: 1795456800000 },
    { role: "assistant", content: [{ type: "text", text: responseText }], timestamp: 1795456801000, stopReason: "stop" },
  ];
  if (includeSameTextIdentityCounterexample) {
    messages.push({ role: "assistant", content: [{ type: "text", text: responseText }], timestamp: 1795456802000, stopReason: "stop" });
  }
  return messages;
}
function sessionPayload() {
  const messages = currentHistory();
  const ids = messages.length ? [userEntryId, assistantEntryId, ...(includeSameTextIdentityCounterexample ? [sameTextAssistantEntryId] : [])] : [];
  return {
    sessionId,
    info: sessionInfo,
    filePath: sessionInfo?.path ?? "",
    tree: [],
    treeFormat: "summary",
    leafId: messages.length ? ids.at(-1) : null,
    totalActiveMs: 0,
    snapshotRevision: messages.length ? `synthetic-revision-${persistedHistoryReads}` : "synthetic-revision-0",
    context: {
      messages,
      entryIds: ids,
      oldestEntryId: ids[0] ?? null,
      hasMore: false,
      thinkingLevel: "off",
      model,
    },
    promptEntryIds: messages.length ? { [promptPosts[0].requestId]: userEntryId } : {},
    observedPromptEntryIds: {},
  };
}
function userMessageEnd(requestId) {
  return {
    type: "message_end",
    message: { role: "user", content: promptText, timestamp: 1795456800000 },
    requestId,
    entryId: userEntryId,
  };
}
function assistantMessageEnd() {
  return {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: responseText }], timestamp: 1795456801000, stopReason: "stop" },
    entryId: assistantEntryId,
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
    return reply({ sessions: sessionInfo ? [sessionInfo] : [], runningSessionIds: promptPosts.length && !settledSent ? [sessionId] : [] });
  }
  if (url.pathname === `/api/sessions/${sessionId}/state`) {
    return reply({ running: promptPosts.length > 0 && !settledSent, runtimeAlive: true, state: {
      isStreaming: promptPosts.length > 0 && !agentEndSent, isPromptRunning: agentEndSent && !settledSent,
      thinkingLevel: "off", model, queuedMessages: { steering: [], followUp: [] },
    } });
  }
  if (url.pathname === `/api/sessions/${sessionId}` && method === "GET") {
    historyReads++;
    if (url.searchParams.has("sync") || url.searchParams.has("tree")) {
      if (historyPersisted) {
        persistedHistoryReads++;
        if (agentEndSent && holdNextPersistedHistoryRead) {
          holdNextPersistedHistoryRead = false;
          persistedHistoryRequested.resolve();
          await releasePersistedHistory.promise;
        }
        if (settledSent) postSettledHistoryRequested.resolve();
      }
      return reply(sessionPayload());
    }
    return reply({ sessionId, info: sessionInfo, tree: [], leafId: null, totalActiveMs: 0, context: { messages: [], entryIds: [] } });
  }
  if (url.pathname === "/api/agent/running") {
    return reply({ runningSessionIds: promptPosts.length && !settledSent ? [sessionId] : [], completionNotificationSuppressedSessionIds: [], interactionState: { version: 1, sessions: [] } });
  }
  if (url.pathname === "/api/agent/new" && method === "POST") {
    assert.equal(body?.type, "ensure_session", "the first prompt must create one session through AppShell/ChatWindow");
    sessionInfo = {
      id: sessionId,
      path: "/isolated/.pi/agent/sessions/synthetic-session-90-completion-event-first.jsonl",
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
    await promptAccepted.promise;
    if (!initialEventsSent) {
      initialEventsSent = true;
      if (historyFirstPhase) return batch([{ type: "connected", isStreaming: true, pendingExtensionUiIds: [] }]);
      return batch([
        { type: "connected", isStreaming: true, pendingExtensionUiIds: [] },
        { type: "agent_start" },
        userMessageEnd(promptPosts[0].requestId),
        assistantMessageEnd(),
      ]);
    }
    if (historyFirstPhase && !historyFirstMessagesSent) {
      historyFirstMessageBatchRequested.resolve();
      await releaseHistoryFirstMessageBatch.promise;
      historyFirstMessagesSent = true;
      return batch([
        { type: "agent_start" },
        userMessageEnd(promptPosts[0].requestId),
        assistantMessageEnd(),
      ]);
    }
    if (!agentEndSent) {
      agentEndBatchRequested.resolve();
      await releaseAgentEndBatch.promise;
      agentEndSent = true;
      historyPersisted = true;
      sessionInfo = { ...sessionInfo, messageCount: 2, firstMessage: promptText };
      return batch([{ type: "agent_end" }]);
    }
    if (!settledSent) {
      agentSettledBatchRequested.resolve();
      await releaseAgentSettledBatch.promise;
      settledSent = true;
      return batch([{ type: "agent_settled" }, { type: "prompt_done" }]);
    }
    return batch([]);
  }
  if (url.pathname === `/api/agent/${sessionId}/lease`) return reply({ success: true, data: {} });
  if (url.pathname === `/api/agent/${sessionId}` && method === "GET") {
    if (url.searchParams.has("requestId")) return reply({ status: settledSent ? "committed" : "accepted", inFlight: !settledSent });
    if (url.searchParams.has("interactions")) return reply({ pendingExtensionUiRequests: [], uncommittedPrompts: [] });
    if (url.searchParams.has("inbox")) return reply({ uncommittedPrompts: [] });
    return reply({ running: promptPosts.length > 0 && !settledSent, runtimeAlive: true, state: {
      isStreaming: promptPosts.length > 0 && !agentEndSent, isPromptRunning: agentEndSent && !settledSent,
      thinkingLevel: "off", model, queuedMessages: { steering: [], followUp: [] },
    } });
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
function messageBubbleCount(page, role, text) {
  return page.locator(`[data-message-role="${role}"]`).evaluateAll((nodes, needle) =>
    nodes.filter(node => node.textContent?.includes(needle)).length, text);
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
    window.__awp90Events = [];
    const nativeFetch = window.fetch;
    window.fetch = async (...args) => {
      const requestUrl = new URL(typeof args[0] === "string" ? args[0] : args[0].url, location.href);
      const response = await nativeFetch(...args);
      if (requestUrl.pathname.endsWith("/events") && requestUrl.searchParams.get("format") === "batch") {
        try { const batch = await response.clone().json(); window.__awp90Events.push(...batch.events); } catch { /* Let the real client report invalid responses. */ }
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
  assert.match(requestId ?? "", /^[0-9a-f]{32}$/, "the actual AppShell prompt must have one request identity");
  await page.waitForFunction(({ requestId: id, assistantId }) => {
    const events = window.__awp90Events ?? [];
    return events.some(event => event.type === "message_end" && event.requestId === id)
      && events.some(event => event.type === "message_end" && event.entryId === assistantId)
      && events.some(event => event.type === "agent_start");
  }, { requestId, assistantId: assistantEntryId }, { timeout: 10000 });
  await page.waitForFunction(({ user, assistant }) => (
    [...document.querySelectorAll('[data-message-role="user"]')].filter(node => node.textContent?.includes(user)).length === 1
    && [...document.querySelectorAll('[data-message-role="assistant"]')].filter(node => node.textContent?.includes(assistant)).length === 1
  ), { user: promptText, assistant: responseText }, { timeout: 10000 });
  await page.locator("[data-pi-native-agent-status]").waitFor({ state: "visible", timeout: 10000 });
  assert.equal(historyPersisted, false, "the event-first phase must paint the live messages before history persistence");
  assert.equal(await messageBubbleCount(page, "user", promptText), 1, "live user request must display once before persistence");
  assert.equal(await messageBubbleCount(page, "assistant", responseText), 1, "assistant message_end must display once before persistence");

  await waitSignal(agentEndBatchRequested.promise, "agent_end event batch");
  releaseAgentEndBatch.resolve();
  await page.waitForFunction(() => window.__awp90Events?.some(event => event.type === "agent_end"), null, { timeout: 10000 });
  await waitSignal(persistedHistoryRequested.promise, "persisted history reread after agent_end");
  const persistedHistoryResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === `/api/sessions/${sessionId}` && url.searchParams.has("sync");
  }, { timeout: 10000 });
  releasePersistedHistory.resolve();
  await persistedHistoryResponse;
  await page.waitForFunction(({ user, assistant }) => (
    [...document.querySelectorAll('[data-message-role="user"]')].filter(node => node.textContent?.includes(user)).length === 1
    && [...document.querySelectorAll('[data-message-role="assistant"]')].filter(node => node.textContent?.includes(assistant)).length === 1
  ), { user: promptText, assistant: responseText }, { timeout: 10000 });
  assert.equal(await messageBubbleCount(page, "user", promptText), 1, "persisted history after agent_end must keep one user row");
  assert.equal(await messageBubbleCount(page, "assistant", responseText), 1, "same assistant entryId must merge to one row after agent_end history reread");

  await waitSignal(agentSettledBatchRequested.promise, "agent_settled event batch");
  const postSettledHistoryResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === `/api/sessions/${sessionId}` && url.searchParams.has("sync");
  }, { timeout: 10000 });
  releaseAgentSettledBatch.resolve();
  await page.waitForFunction(() => window.__awp90Events?.some(event => event.type === "agent_settled"), null, { timeout: 10000 });
  await waitSignal(postSettledHistoryRequested.promise, "history reread after agent_settled");
  await postSettledHistoryResponse;
  assert.equal(await messageBubbleCount(page, "user", promptText), 1, "after agent_settled history reread, user message remains once");
  assert.equal(await messageBubbleCount(page, "assistant", responseText), 1, "after agent_settled history reread, assistant reply remains once");

  // Reopen the same synthetic session with history already persisted. Hold
  // message_end until the actual page has painted that authoritative history.
  historyFirstPhase = true;
  initialEventsSent = false;
  historyFirstMessagesSent = false;
  agentEndSent = false;
  settledSent = false;
  holdNextPersistedHistoryRead = false;
  agentEndBatchRequested = deferred();
  releaseAgentEndBatch = deferred();
  agentSettledBatchRequested = deferred();
  releaseAgentSettledBatch = deferred();
  persistedHistoryRequested = deferred();
  releasePersistedHistory = deferred();
  postSettledHistoryRequested = deferred();
  historyFirstMessageBatchRequested = deferred();
  releaseHistoryFirstMessageBatch = deferred();
  const historyFirstReloadResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === `/api/sessions/${sessionId}` && url.searchParams.has("sync");
  }, { timeout: 15000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await historyFirstReloadResponse;
  await page.waitForFunction(({ user, assistant }) => (
    [...document.querySelectorAll('[data-message-role="user"]')].filter(node => node.textContent?.includes(user)).length === 1
    && [...document.querySelectorAll('[data-message-role="assistant"]')].filter(node => node.textContent?.includes(assistant)).length === 1
  ), { user: promptText, assistant: responseText }, { timeout: 15000 });
  await waitSignal(historyFirstMessageBatchRequested.promise, "delayed history-first message_end batch");
  assert.equal(await messageBubbleCount(page, "user", promptText), 1, "history-first baseline contains one user row before events");
  assert.equal(await messageBubbleCount(page, "assistant", responseText), 1, "history-first baseline contains one assistant row before events");
  assert.equal(await page.evaluate(() => window.__awp90Events?.some(event => event.type === "message_end")), false,
    "history-first assertion is made before replayed message_end events are released");
  holdNextPersistedHistoryRead = true;
  releaseHistoryFirstMessageBatch.resolve();
  await page.waitForFunction(({ requestId: id, assistantId }) => {
    const events = window.__awp90Events ?? [];
    return events.some(event => event.type === "message_end" && event.requestId === id)
      && events.some(event => event.type === "message_end" && event.entryId === assistantId);
  }, { requestId, assistantId: assistantEntryId }, { timeout: 10000 });

  await waitSignal(agentEndBatchRequested.promise, "history-first agent_end batch");
  releaseAgentEndBatch.resolve();
  await page.waitForFunction(() => window.__awp90Events?.some(event => event.type === "agent_end"), null, { timeout: 10000 });
  await waitSignal(persistedHistoryRequested.promise, "history-first persistence reread after agent_end");
  const historyFirstAgentEndHistoryResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === `/api/sessions/${sessionId}` && url.searchParams.has("sync");
  }, { timeout: 10000 });
  releasePersistedHistory.resolve();
  await historyFirstAgentEndHistoryResponse;
  await page.waitForFunction(({ user, assistant }) => (
    [...document.querySelectorAll('[data-message-role="user"]')].filter(node => node.textContent?.includes(user)).length === 1
    && [...document.querySelectorAll('[data-message-role="assistant"]')].filter(node => node.textContent?.includes(assistant)).length === 1
  ), { user: promptText, assistant: responseText }, { timeout: 10000 });

  await waitSignal(agentSettledBatchRequested.promise, "history-first agent_settled batch");
  const historyFirstSettledResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === `/api/sessions/${sessionId}` && url.searchParams.has("sync");
  }, { timeout: 10000 });
  releaseAgentSettledBatch.resolve();
  await page.waitForFunction(() => window.__awp90Events?.some(event => event.type === "agent_settled"), null, { timeout: 10000 });
  await waitSignal(postSettledHistoryRequested.promise, "history-first reread after agent_settled");
  await historyFirstSettledResponse;
  assert.equal(await messageBubbleCount(page, "user", promptText), 1, "history-first event replay and completion must leave one user row");
  assert.equal(await messageBubbleCount(page, "assistant", responseText), 1, "history-first event replay and completion must leave one assistant row");
  const primaryPairCountsAfterBothOrders = {
    user: await messageBubbleCount(page, "user", promptText),
    assistant: await messageBubbleCount(page, "assistant", responseText),
  };

  // A separate same-text row with its own native entryId must survive; this is
  // history-only synthetic data and does not submit another prompt.
  includeSameTextIdentityCounterexample = true;
  const distinctIdentityReloadResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === `/api/sessions/${sessionId}` && url.searchParams.has("sync");
  }, { timeout: 15000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await distinctIdentityReloadResponse;
  await page.waitForFunction(({ assistant, expected }) => (
    [...document.querySelectorAll('[data-message-role="assistant"]')]
      .filter(node => node.textContent?.includes(assistant)).length === expected
  ), { assistant: responseText, expected: 2 }, { timeout: 15000 });
  const sameTextAssistantEntryIds = await page.locator('[data-message-role="assistant"]').evaluateAll((nodes, needle) =>
    nodes.filter(node => node.textContent?.includes(needle)).map(node => node.getAttribute("data-entry-id")), responseText);
  assert.deepEqual(new Set(sameTextAssistantEntryIds), new Set([assistantEntryId, sameTextAssistantEntryId]),
    "same assistant text with different native entryIds must remain separate messages");
  assert.equal(await messageBubbleCount(page, "user", promptText), 1, "the identity counterexample must not duplicate or resubmit the user prompt");

  assert.equal(promptPosts.length, 1, "completion and history reconciliation must not resubmit the prompt");
  assert.equal(apiCalls.filter(call => call.method === "POST" && call.path === `/api/agent/${sessionId}` && call.type === "prompt").length,
    1, "AppShell must POST exactly one synthetic prompt");
  assert.equal(promptPosts[0].message, promptText);
  assert.ok(eventStreamCount >= 3, "message_end, agent_end, and agent_settled must use the real batch event connection");
  assert.ok(persistedHistoryReads >= 2, "agent_end and agent_settled must each re-read persisted history");
  assert.deepEqual(externalRequests, [], "all browser traffic must remain on the isolated local Next origin");
  assert.deepEqual(pageErrors, [], "the actual AppShell/ChatWindow path must not raise browser exceptions");
  console.log(JSON.stringify({
    status: "passed",
    scope: "actual-next-app-page-appshell-chatwindow-synthetic-api",
    buildId,
    runtimeRoot,
    verifiedSourceFiles: Object.keys(sourceHashes),
    promptText,
    responseText,
    sessionId,
    requestId,
    assistantEntryId,
    promptPosts: promptPosts.length,
    sessionCreateCalls: apiCalls.filter(call => call.method === "POST" && call.path === "/api/agent/new").length,
    primaryPairCountsAfterBothOrders,
    sameTextIdentityCounterexampleEntryIds: sameTextAssistantEntryIds,
    historyReads,
    persistedHistoryReads,
    eventStreams: eventStreamCount,
    finalUserBubbleCount: await messageBubbleCount(page, "user", promptText),
    finalAssistantBubbleCount: await messageBubbleCount(page, "assistant", responseText),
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
    persistedHistoryReads,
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
