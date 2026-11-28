// Actual Next app/AppShell flow with a synthetic-only browser API fixture.
// Holds the real IndexedDB two-owner draft move after outbox admission, clicks
// Stop, and checks the same synthetic original without a prompt POST after refresh.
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
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "awp-137-draft-stop-"));
const agentDir = path.join(scratch, "agent");
const promptText = "合成停止测试原文 137";
const sessionId = "synthetic-session-137-draft-stop";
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
      path: "/isolated/.pi/agent/sessions/synthetic-session-137-draft-stop.jsonl",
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
  // Activate both draft owners normally. Once their seed commits complete,
  // insert a real writer before the next draft writer, then identify that
  // queued transaction by its two exact source and destination get requests.
  await page.evaluate(sessionId => {
    const dbTransaction=IDBDatabase.prototype.transaction, put=IDBObjectStore.prototype.put, get=IDBObjectStore.prototype.get;
    window.__migration137={seeded:[],keys:[],locked:false,finished:false,created:false};
    IDBObjectStore.prototype.put=function(value,...rest){
      if(this.transaction.db.name==='pi-web-draft-recovery-v1' && value?.key && (value.key.startsWith('new:')||value.key===sessionId)) {
        const key=value.key;this.transaction.addEventListener('complete',()=>{if(!window.__migration137.seeded.includes(key))window.__migration137.seeded.push(key)});
      }
      return put.call(this,value,...rest);
    };
    IDBObjectStore.prototype.get=function(key,...rest){
      if(this.transaction===window.__migration137.tx)window.__migration137.keys.push(key);
      return get.call(this,key,...rest);
    };
    IDBDatabase.prototype.transaction=function(stores,mode,...rest){
      const m=window.__migration137;
      if(this.name==='pi-web-draft-recovery-v1' && mode==='readwrite' && !m.created && m.seeded.some(k=>k.startsWith('new:')) && m.seeded.includes(sessionId)){
        m.created=true;
        const lock=dbTransaction.call(this,'drafts','readwrite'), store=lock.objectStore('drafts');
        let hold=true;window.__releaseDraft137=()=>{hold=false};
        lock.addEventListener('complete',()=>{m.lockReleased=true});
        const keep=()=>{if(!hold)return;const r=get.call(store,'synthetic-lock');r.onsuccess=()=>{m.locked=true;keep()};r.onerror=()=>{m.lockError=String(r.error)}};keep();
        const tx=dbTransaction.call(this,stores,mode,...rest);m.tx=tx;
        tx.addEventListener('complete',()=>{m.finished=true});tx.addEventListener('abort',()=>{m.aborted=true});return tx;
      }
      return dbTransaction.call(this,stores,mode,...rest);
    };
  },sessionId);
  const send = page.locator('.chat-composer-card button.chat-composer-send').first();
  assert.equal(await send.isEnabled(),true);
  await send.click();
  await page.waitForFunction(id => {
    const m=window.__migration137;
    return m.locked && m.keys.length===2 && m.keys.some(k=>k.startsWith('new:')) && m.keys.includes(id);
  },sessionId,{timeout:15000});
  const migrationBeforeStop=await page.evaluate(()=>({seeded:window.__migration137.seeded,keys:window.__migration137.keys,locked:window.__migration137.locked,finished:window.__migration137.finished,aborted:window.__migration137.aborted??false}));
  assert.equal(migrationBeforeStop.finished,false,'the actual two-key move must be waiting behind the real lock');
  assert.equal(migrationBeforeStop.aborted,false);
  const readOutbox = () => page.evaluate(() => new Promise((resolve,reject)=>{
    const o=indexedDB.open('pi-web-prompt-submissions-v1',2);o.onerror=()=>reject(o.error);o.onsuccess=()=>{const db=o.result,tx=db.transaction('submissions','readonly'),r=tx.objectStore('submissions').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);tx.oncomplete=()=>db.close()};
  }));
  const before=await readOutbox();
  const admitted=before.filter(row=>row.sessionId===sessionId && row.message===promptText);
  assert.equal(admitted.length,1,'the exact outbox original must already be committed while the migration is blocked');
  assert.equal(admitted[0].images?.[0]?.data,png.toString('base64'));
  const requestId=admitted[0].requestId;
  assert.match(requestId,/^[0-9a-f]{32}$/);
  assert.equal(promptPosts.length,0,'prompt must not be dispatched during the blocked migration');
  const stop=page.getByRole('button',{name:'停止 Agent'}).first();
  await stop.waitFor({state:'visible',timeout:10000});
  await page.waitForTimeout(650);
  await stop.click();
  await page.waitForFunction(() => document.body.innerText.includes('正在停止'), null, {timeout:5000});
  assert.equal(await page.evaluate(()=>window.__migration137.finished),false,'migration remains blocked at Stop');
  await page.evaluate(() => window.__releaseDraft137());
  await page.waitForFunction(()=>window.__migration137.finished || window.__migration137.aborted, null, {timeout:15000});
  assert.equal(await page.evaluate(()=>window.__migration137.aborted??false),false,'real move transaction must finish after release');
  await page.waitForFunction(() => ![...document.querySelectorAll('button')].some(x => x.getAttribute('aria-label')==='停止 Agent'), null, {timeout:15000});
  await page.waitForFunction(() => /原文已保留|原文状态尚未确认/.test(document.body.innerText), null, {timeout:10000});
  const notice = await page.locator('body').innerText();
  const stored = await page.evaluate(() => new Promise((resolve,reject)=>{
    const o=indexedDB.open('pi-web-prompt-submissions-v1',2);o.onerror=()=>reject(o.error);o.onsuccess=()=>{const db=o.result,tx=db.transaction('submissions','readonly'),r=tx.objectStore('submissions').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);tx.oncomplete=()=>db.close()};
  }));
  const rows=stored.filter(row=>row.sessionId===sessionId && row.message===promptText);
  assert.equal(rows.length,1,'exactly one submitted original must be in the real IndexedDB');
  assert.equal(rows[0].images?.[0]?.data,png.toString('base64'),'synthetic image bytes must remain in the retained original');
  assert.equal(rows[0].requestId,requestId,'the retained request identity must not change');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.chat-composer-card textarea.chat-input-textarea').first().waitFor({state:'visible',timeout:25000});
  const afterReload = await page.evaluate(() => new Promise((resolve,reject)=>{const o=indexedDB.open('pi-web-prompt-submissions-v1',2);o.onerror=()=>reject(o.error);o.onsuccess=()=>{const db=o.result,tx=db.transaction('submissions','readonly'),r=tx.objectStore('submissions').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);tx.oncomplete=()=>db.close()}}));
  const same=afterReload.filter(row=>row.sessionId===sessionId && row.requestId===requestId);
  assert.equal(same.length,1,'same session and request identity must survive reload');
  assert.equal(same[0].message,promptText,'original text must survive reload');
  assert.equal(same[0].images?.[0]?.data,png.toString('base64'),'synthetic image data must survive reload');
  assert.equal(promptPosts.length,0,'Stop and refresh must prevent any prompt POST');
  assert.equal(apiCalls.filter(x=>x.method==='POST'&&x.type==='prompt').length,0,'no synthetic API endpoint may receive a prompt POST');
  assert.equal(apiCalls.filter(x=>x.method==='POST'&&x.type==='abort').length,0,'undispatched request must not abort an unrelated run');
  assert.deepEqual(externalRequests,[]);
  assert.deepEqual(pageErrors,[]);
  console.log(JSON.stringify({status:'passed',buildId,scope:'real Next AppShell ChatInput with blocked two-owner IndexedDB draft move',sourceFiles:verifiedSourceFiles.length,sourceFingerprint,migrationBeforeStop,promptPosts:promptPosts.length,originalRows:rows.length,requestId,imageRetained:true,reloaded:true,notice:notice.includes('原文状态尚未确认')?'unknown':'confirmed',apiCalls},null,2));
} catch (error) {
  console.error(JSON.stringify({status:'failed',buildId,error:String(error?.stack||error),apiCalls,promptPosts,externalRequests,pageErrors,migration:diagnosticPage?await diagnosticPage.evaluate(()=>window.__migration137 ? {seeded:window.__migration137.seeded,keys:window.__migration137.keys,locked:window.__migration137.locked,finished:window.__migration137.finished,aborted:window.__migration137.aborted}:null).catch(()=>null):null,pageDiagnostics:diagnosticPage?await diagnosticPage.evaluate(()=>({href:location.href,body:document.body.innerText.slice(0,2000)})).catch(()=>null):null,serverLog},null,2));
  process.exitCode=1;
} finally {
  if(browser) await browser.close().catch(()=>{});
  if(child && child.exitCode===null){child.kill('SIGTERM');await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,3000))]);if(child.exitCode===null)child.kill('SIGKILL')}
  fs.rmSync(scratch,{recursive:true,force:true});
}
