// Actual Next app/AppShell flow with a synthetic-only browser API fixture.
// Holds the real IndexedDB outbox writer during a new-session send, clicks Stop,
// and checks no prompt POST and the same synthetic original after refresh.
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
const expectedBuildId = "EHWnezNgtswdSNHWJDq7o";
const buildId = fs.readFileSync(path.join(runtimeRoot, ".next", "BUILD_ID"), "utf8").trim();
const verifiedSourceFiles = [
  "app/page.tsx",
  "components/AppShell.tsx",
  "components/ChatWindow.tsx",
  "components/ChatInput.tsx",
  "hooks/useAgentSession.ts",
  "lib/prompt-recovery.ts",
  "lib/draft-recovery-transaction.ts",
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
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "awp-137-stop-"));
const agentDir = path.join(scratch, "agent");
const promptText = "合成停止测试原文 137";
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
let distinctEventSent = false;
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
    snapshotRevision: messages.length ? "synthetic-revision-1" : "synthetic-revision-0",
    context: {
      messages,
      entryIds: ids,
      oldestEntryId: ids[0] ?? null,
      hasMore: false,
      thinkingLevel: "off",
      model,
    },
    promptEntryIds: messages.length ? { [promptPosts[0].requestId]: entryId } : {},
    observedPromptEntryIds: {},
  };
}
function pageEvent(requestId, eventEntryId = entryId) {
  return {
    type: "message_end",
    message: { role: "user", content: promptText, timestamp: 1795456800000 },
    requestId,
    entryId: eventEntryId,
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
        pageEvent(promptPosts[0].requestId),
        pageEvent(promptPosts[0].requestId),
      ]);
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
  // Constrain Node itself to loopback; API calls are additionally intercepted in Chromium.
  const guard = path.join(scratch, "loopback-only.cjs");
  fs.writeFileSync(guard, `const net=require('node:net');const dns=require('node:dns');
const connect=net.Socket.prototype.connect;net.Socket.prototype.connect=function(...args){let x=args[0];let host=typeof x==='object'?x.host:typeof args[1]==='string'?args[1]:'localhost';if(host&&!['127.0.0.1','::1','localhost'].includes(host))throw Error('blocked non-loopback connection');return connect.apply(this,args)};
const lookup=dns.lookup;dns.lookup=function(host,...args){if(!['localhost','127.0.0.1','::1'].includes(host))throw Error('blocked DNS');return lookup.call(this,host,...args)};`);
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  const password = crypto.randomUUID();
  child = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: runtimeRoot,
    env: {
      ...process.env,
      NODE_OPTIONS: `--require=${guard}`,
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
    args: ["--no-sandbox", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 820 }, serviceWorkers: "block" });
  await context.addCookies([{ name: "pi_web_session", value: signedCookie(password), url: origin }]);
  await context.route("**/*", fixture);
  const page = await context.newPage();
  diagnosticPage = page;
  page.on("pageerror", error => pageErrors.push(error.stack || error.message));
  page.on("request", request => { if (new URL(request.url()).origin !== origin) externalRequests.push(new URL(request.url()).origin); });
  await page.goto(`${origin}/?engine=pi&cwd=${encodeURIComponent("/isolated")}`, { waitUntil: "domcontentloaded" });
  const composer = page.locator(".chat-composer-card textarea.chat-input-textarea").first();
  await composer.waitFor({ state: "visible", timeout: 25000 });
  await composer.fill(promptText);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==", "base64");
  await page.locator('[data-pi-media-picker="true"]').first().setInputFiles({name:"synthetic.png",mimeType:"image/png",buffer:png});
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-composer-card img')].some(x => x.src.startsWith('blob:')), null, {timeout:10000});
  // Hold the real IDB store and count the application's queued writer, not merely a synthetic delay.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('pi-web-prompt-submissions-v1', 2);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db=open.result, tx=db.transaction('submissions','readwrite'), store=tx.objectStore('submissions');
      let hold=true, ready=false; window.__release137=()=>{hold=false};
      tx.oncomplete=()=>db.close(); tx.onerror=()=>reject(tx.error);
      const keep=()=>{if(!hold)return; const r=store.get('synthetic-lock');r.onsuccess=()=>{if(!ready){ready=true;resolve()} keep()};r.onerror=()=>reject(r.error)};keep();
    };
  }));
  await page.evaluate(() => {
    window.__outboxWriteAttempts137=0;
    const native=IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction=function(stores, mode, ...rest) {
      if(this.name==='pi-web-prompt-submissions-v1' && mode==='readwrite' && (stores==='submissions'||Array.from(stores).includes('submissions'))) window.__outboxWriteAttempts137++;
      return native.call(this,stores,mode,...rest);
    };
  });
  const send = page.locator('.chat-composer-card button.chat-composer-send').first();
  assert.equal(await send.isEnabled(),true);
  await send.click();
  await page.waitForFunction(() => window.__outboxWriteAttempts137 > 0, null, {timeout:15000});
  assert.equal(promptPosts.length,0,'prompt must not be dispatched while its outbox write is blocked');
  const stop=page.getByRole('button',{name:'停止 Agent'}).first();
  await stop.waitFor({state:'visible',timeout:10000});
  // The UI intentionally ignores a second pointer tap within 500 ms.
  await page.waitForTimeout(650);
  await stop.click();
  await page.evaluate(() => window.__release137());
  await page.waitForFunction(() => ![...document.querySelectorAll('button')].some(x => x.getAttribute('aria-label')==='停止 Agent'), null, {timeout:15000});
  await page.waitForFunction(() => /原文已保留|原文状态尚未确认/.test(document.body.innerText), null, {timeout:10000});
  const notice = await page.locator('body').innerText();
  const stored = await page.evaluate(() => new Promise((resolve,reject)=>{
    const o=indexedDB.open('pi-web-prompt-submissions-v1',2);o.onerror=()=>reject(o.error);o.onsuccess=()=>{const db=o.result,tx=db.transaction('submissions','readonly'),r=tx.objectStore('submissions').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);tx.oncomplete=()=>db.close()};
  }));
  const rows=stored.filter(row=>row.sessionId===sessionId && row.message===promptText);
  assert.equal(rows.length,1,'exactly one submitted original must be in the real IndexedDB');
  assert.equal(rows[0].images?.[0]?.data,png.toString('base64'),'synthetic image bytes must remain in the retained original');
  const outboxWriteAttempts = await page.evaluate(() => window.__outboxWriteAttempts137);
  const requestId=rows[0].requestId;
  assert.match(requestId,/^[0-9a-f]{32}$/,'the retained original must have its actual request identity');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.chat-composer-card textarea.chat-input-textarea').first().waitFor({state:'visible',timeout:25000});
  const afterReload = await page.evaluate(() => new Promise((resolve,reject)=>{const o=indexedDB.open('pi-web-prompt-submissions-v1',2);o.onerror=()=>reject(o.error);o.onsuccess=()=>{const db=o.result,tx=db.transaction('submissions','readonly'),r=tx.objectStore('submissions').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);tx.oncomplete=()=>db.close()}}));
  const same=afterReload.filter(row=>row.sessionId===sessionId && row.requestId===requestId);
  assert.equal(same.length,1,'same session and request identity must survive reload');
  assert.equal(same[0].message,promptText,'original text must survive reload');
  assert.equal(same[0].images?.[0]?.data,png.toString('base64'),'synthetic image data must survive reload');
  assert.equal(promptPosts.length,0,'Stop and refresh must prevent any prompt POST');
  assert.equal(apiCalls.filter(x=>x.method==='POST'&&x.type==='abort').length,0,'undispatched request must not abort an unrelated run');
  assert.deepEqual(externalRequests,[]);
  assert.deepEqual(pageErrors,[]);
  console.log(JSON.stringify({status:'passed',buildId,scope:'real Next AppShell ChatInput with synthetic API and blocked real IndexedDB',promptPosts:promptPosts.length,outboxWriteAttempts,originalRows:rows.length,requestId,imageRetained:true,reloaded:true,notice:notice.includes('原文状态尚未确认')?'unknown':'confirmed',apiCalls},null,2));
} catch (error) {
  console.error(JSON.stringify({status:'failed',buildId,error:String(error?.stack||error),apiCalls,promptPosts,externalRequests,pageErrors,pageDiagnostics:diagnosticPage?await diagnosticPage.evaluate(()=>({href:location.href,body:document.body.innerText.slice(0,2000)})).catch(()=>null):null,serverLog},null,2));
  process.exitCode=1;
} finally {
  if(browser) await browser.close().catch(()=>{});
  if(child && child.exitCode===null){child.kill('SIGTERM');await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,3000))]);if(child.exitCode===null)child.kill('SIGKILL')}
  fs.rmSync(scratch,{recursive:true,force:true});
}
