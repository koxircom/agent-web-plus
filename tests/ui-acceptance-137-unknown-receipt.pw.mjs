// Actual Next app/AppShell flow with a synthetic-only browser API fixture.
// Records one synthetic prompt POST, drops its response, and returns unknown
// read-only receipts; refresh must preserve the original without resending.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const runtimeRoot = path.resolve(process.env.AWP_REFRESH_RUNTIME_ROOT || root);
const require = createRequire(path.join(runtimeRoot, "package.json"));
const { chromium } = require("playwright");
const expectedBuildId = "EHWnezNgtswdSNHWJDq7o";
const buildId = fs.readFileSync(path.join(runtimeRoot, ".next", "BUILD_ID"), "utf8").trim();
// Compare every tracked source/build input, excluding tests, documentation and deployment.
const excluded = new Set(['tests','test','e2e','docs','deployment']);
const tracked = execFileSync('git',['ls-files','-z'],{cwd:root}).toString().split('\0').filter(Boolean);
const verifiedSourceFiles = tracked.filter(file => !excluded.has(file.split('/')[0]) && !['.gitignore','AGENTS.md','LICENSE','THIRD_PARTY_NOTICES.md','tsconfig.tsbuildinfo'].includes(file));
const sourceDigest = crypto.createHash('sha256');
for (const file of verifiedSourceFiles) {
  const source = fs.readFileSync(path.join(root,file)), runtime = fs.readFileSync(path.join(runtimeRoot,file));
  assert.equal(crypto.createHash('sha256').update(source).digest('hex'),crypto.createHash('sha256').update(runtime).digest('hex'),`runtime source differs: ${file}`);
  sourceDigest.update(file).update('\0').update(crypto.createHash('sha256').update(source).digest());
}
const sourceFingerprint = sourceDigest.digest('hex');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "awp-137-unknown-"));
const agentDir = path.join(scratch, "agent");
const promptText = "合成未知回执原文 137";
const sessionId = "synthetic-session-137-unknown";
const entryId = "synthetic-user-entry-99-live-dedupe";
const distinctRequestId = "00000000000000000000000000000002";
const distinctEntryId = "synthetic-user-entry-99-distinct";
const model = null;
const pageErrors = [];
const externalRequests = [];
const apiCalls = [];
const promptPosts = [];
const receiptReads = [];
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
const preReloadReceipt = deferred();
const postReloadReceipt = deferred();
const postCommitHistoryRequested = deferred();
const releasePostCommitHistory = deferred();
const secondEventStreamRequested = deferred();
const releaseSecondEventStream = deferred();
const distinctEventRequested = deferred();
const releaseDistinctEvent = deferred();

function jsonResponse(data, status = 200) {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(data) };
}
function currentHistory() { return []; }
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
    return reply({ sessions: sessionInfo ? [sessionInfo] : [], runningSessionIds: [] });
  }
  if (url.pathname === `/api/sessions/${sessionId}/state`) {
    return reply({ running: false, runtimeAlive: true, state: { isStreaming: false, isPromptRunning: false, thinkingLevel: "off", model, queuedMessages: { steering: [], followUp: [] } } });
  }
  if (url.pathname === `/api/sessions/${sessionId}` && method === "GET") {
    historyReads++;
    if (url.searchParams.has("sync") || url.searchParams.has("tree")) {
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
      path: "/isolated/.pi/agent/sessions/synthetic-session-137-unknown.jsonl",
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
    return reply({reset:false,epoch:'fixture',cursor:`fixture:${eventStreamCount}`,events:[]});
  }
  if (url.pathname === `/api/agent/${sessionId}/lease`) return reply({ success: true, data: {} });
  if (url.pathname === `/api/agent/${sessionId}` && method === "GET") {
    if (url.searchParams.has("requestId")) {
      const receipt={requestId:url.searchParams.get("requestId"), generation:Number(request.headers()["x-awp-unknown-generation"]||0)};
      receiptReads.push(receipt); if(receipt.generation===1)preReloadReceipt.resolve(); if(receipt.generation===2)postReloadReceipt.resolve();
      return reply({status:"unknown",inFlight:false});
    }
    if (url.searchParams.has("interactions")) return reply({ pendingExtensionUiRequests: [], uncommittedPrompts: [] });
    if (url.searchParams.has("inbox")) return reply({ uncommittedPrompts: [] });
    return reply({ running: false, runtimeAlive: true, state: { isStreaming: false, isPromptRunning: false, thinkingLevel: "off", model, queuedMessages: { steering: [], followUp: [] } } });
  }
  if (url.pathname === `/api/agent/${sessionId}` && method === "POST") {
    if (body?.type === "prompt") {
      promptPosts.push({ requestId: body.requestId, message: body.message, images:body.images });
      assert.match(body.requestId ?? "", /^[0-9a-f]{32}$/, "the UI must assign one stable requestId before sending");
      assert.equal(body.message, promptText);
      promptAccepted.resolve();
      return route.abort("connectionreset");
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
  // Tag only receipt GETs with the page generation; never alter their result.
  await context.addInitScript(() => {
    const generation=Number(sessionStorage.getItem('awp137-unknown-generation')||0)+1;
    sessionStorage.setItem('awp137-unknown-generation',String(generation));
    const original=window.fetch;
    window.fetch=(...args)=>{const url=typeof args[0]==='string'?args[0]:args[0].url;
      if(url.includes('/api/agent/') && url.includes('requestId=')){
        const options={...(args[1]??{})};const headers=new Headers(options.headers??(args[0] instanceof Request?args[0].headers:undefined));
        headers.set('x-awp-unknown-generation',String(generation));options.headers=headers;args[1]=options;
      }return original(...args);
    };
  });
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
  const send=page.locator('.chat-composer-card button.chat-composer-send').first();
  assert.equal(await send.isEnabled(),true);
  await send.click();
  const waitSignal = async (p,label) => { let timer; try {await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(`Timed out: ${label}`)),20000)})]);}finally{clearTimeout(timer)} };
  await waitSignal(promptAccepted.promise,'synthetic service first prompt');
  await waitSignal(preReloadReceipt.promise,'read-only unknown receipt before refresh');
  assert.equal(promptPosts.length,1,'one prompt must have reached the synthetic service');
  assert.equal(promptPosts[0].message,promptText);
  assert.equal(promptPosts[0].images?.[0]?.data,png.toString('base64'),'the dispatched original must include the synthetic image data');
  const requestId=promptPosts[0].requestId;
  assert.match(requestId,/^[0-9a-f]{32}$/);
  assert(receiptReads.some(r=>r.generation===1 && r.requestId===requestId),'the read-only receipt must query the same request before refresh');
  const readOutbox=()=>page.evaluate(()=>new Promise((resolve,reject)=>{const o=indexedDB.open('pi-web-prompt-submissions-v1',2);o.onerror=()=>reject(o.error);o.onsuccess=()=>{const db=o.result,tx=db.transaction('submissions','readonly'),r=tx.objectStore('submissions').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);tx.oncomplete=()=>db.close()}}));
  await page.waitForFunction(id=>new Promise(resolve=>{const o=indexedDB.open('pi-web-prompt-submissions-v1',2);o.onsuccess=()=>{const db=o.result,tx=db.transaction('submissions','readonly'),r=tx.objectStore('submissions').getAll();r.onsuccess=()=>resolve(r.result.some(row=>row.requestId===id && ['uncertain','unconfirmed'].includes(row.status)));tx.oncomplete=()=>db.close()};o.onerror=()=>resolve(false)}),requestId,{timeout:15000});
  let rows=(await readOutbox()).filter(row=>row.sessionId===sessionId&&row.requestId===requestId);
  assert.equal(rows.length,1);assert.equal(rows[0].message,promptText);assert.equal(rows[0].images?.[0]?.data,png.toString('base64'));
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.chat-composer-card textarea.chat-input-textarea').first().waitFor({state:'visible',timeout:25000});
  await waitSignal(postReloadReceipt.promise,'read-only unknown receipt after refresh');
  assert(receiptReads.some(r=>r.generation===2 && r.requestId===requestId),'the fresh page must query the same request');
  rows=(await readOutbox()).filter(row=>row.sessionId===sessionId&&row.requestId===requestId);
  assert.equal(rows.length,1,'same request original remains after refresh');
  assert.equal(rows[0].message,promptText);assert.equal(rows[0].images?.[0]?.data,png.toString('base64'));
  assert(['uncertain','unconfirmed'].includes(rows[0].status),'the stored request must remain unresolved');
  const savedButton=page.getByRole('button',{name:'已保留消息'}).first();
  await savedButton.waitFor({state:'visible',timeout:15000});
  await savedButton.click();
  const entry=page.locator(`[data-pi-saved-prompt="${requestId}"]`);
  await entry.waitFor({state:'visible'});
  assert.match(await entry.innerText(),/消息发送结果待确认|消息状态待确认，原文已保留/,'the UI must not label the lost response as successful');
  await entry.locator('summary').click();
  assert.equal(await entry.getByText(promptText,{exact:true}).count(),1,'the original must be readable in the UI');
  const imageLink=entry.getByRole('link',{name:'下载图片 1'});
  assert.equal(await imageLink.getAttribute('href'),`data:application/octet-stream;base64,${png.toString('base64')}`,'the UI must expose the retained image data');
  assert.equal(promptPosts.length,1,'refresh and unknown receipt must never replay the prompt');
  assert.equal(apiCalls.filter(x=>x.method==='POST'&&x.type==='prompt').length,1,'all synthetic endpoints together must see exactly one prompt');
  assert.deepEqual(externalRequests,[]);assert.deepEqual(pageErrors,[]);
  console.log(JSON.stringify({status:'passed',buildId,scope:'real Next AppShell ChatInput; fixture records synthetic prompt then drops response',sourceFiles:verifiedSourceFiles.length,sourceFingerprint,promptPosts:promptPosts.length,requestId,receiptReads,statusAfterRefresh:rows[0].status,imageRetained:true,reloaded:true},null,2));
} catch (error) {
  console.error(JSON.stringify({status:'failed',buildId,error:String(error?.stack||error),apiCalls,promptPosts,receiptReads,externalRequests,pageErrors,pageDiagnostics:diagnosticPage?await diagnosticPage.evaluate(()=>({href:location.href,body:document.body.innerText.slice(0,2000)})).catch(()=>null):null,serverLog},null,2));
  process.exitCode=1;
} finally {
  if(browser) await browser.close().catch(()=>{});
  if(child && child.exitCode===null){child.kill('SIGTERM');await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,3000))]);if(child.exitCode===null)child.kill('SIGKILL')}
  fs.rmSync(scratch,{recursive:true,force:true});
}
