// Actual Next app/AppShell flow with a synthetic-only browser API fixture.
// Verifies the first prompt in a new session survives a hard refresh and that
// the exact same requestId arriving from history and event batches renders once.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const expectedBuildId = process.env.AWP_EXPECTED_REFRESH_BUILD_ID;
const buildId = fs.readFileSync(path.join(root, ".next", "BUILD_ID"), "utf8").trim();
const scratchRoot = path.join(root, "tmp");
fs.mkdirSync(scratchRoot, {recursive:true});
const scratch = fs.mkdtempSync(path.join(scratchRoot, "awp-98-refresh-"));
const agentDir = path.join(scratch, "agent");
const promptText = "合成首条提问：强刷新后安全保留原文";
const scenario = process.env.AWP_RECEIPT_SCENARIO || "unknown";
if (!["unknown", "accepted"].includes(scenario)) throw Error("invalid scenario");
const sessionId = "synthetic-session-98-refresh";
const entryId = "synthetic-user-entry-98-refresh";
const otherSessionId = "synthetic-other-session-98";
const twinId = "synthetic-same-text-other-request";
const otherId = "synthetic-other-session-request";
let historyArrived = false;
let viewMode = "normal";
const targetMode = process.env.AWP_PAGE_STATE;
if (!["loading","error"].includes(targetMode)) throw Error("AWP_PAGE_STATE must be loading or error");
const releaseHistory = deferred();
const longOriginal = Array.from({length:120}, (_,i) => `合成长原文第${i + 1}行`).join("\n") + "\n长原文末尾标记";
const longRequestId = "synthetic-long-image-request";
const targetSessionId = "synthetic-scroll-session";
const model = null;
const pageErrors = [];
const externalRequests = [];
const apiCalls = [];
const promptPosts = [];
let sessionInfo = null;
let eventStreamCount = 0;
let reloading = false;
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

function jsonResponse(data, status = 200) {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(data) };
}
function currentHistory() {
  return historyArrived ? [{role:"user", content:promptText, timestamp:1795456800000}] : [];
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
function pageEvent(requestId) {
  return {
    type: "message_end",
    message: { role: "user", content: promptText, timestamp: 1795456800000 },
    requestId,
    entryId,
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
    return reply({ cwd: typeof cwd === "string" ? cwd : "/workspace/work", exists: true });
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
    return reply({ sessions: [], runningSessionIds: [] });
  }
  if (url.pathname === `/api/sessions/${sessionId}/state`) {
    return reply({ running: false, runtimeAlive: true, state: { isStreaming: false, isPromptRunning: false, thinkingLevel: "off", model, queuedMessages: { steering: [], followUp: [] } } });
  }
  if (url.pathname === `/api/sessions/${targetSessionId}` && method === "GET") {
    historyReads++;
    if (viewMode === "loading") { await releaseHistory.promise; return reply(sessionPayload()).catch(() => {}); }
    return reply({error:"synthetic read error"}, 404);
  }
  if (url.pathname === `/api/sessions/${sessionId}` && method === "GET") {
    historyReads++;
    if (url.searchParams.has("sync") || url.searchParams.has("tree")) {
      committedHistoryReads++;
      return reply(sessionPayload());
    }
    return reply({ sessionId, info: sessionInfo, tree: [], leafId: null, totalActiveMs: 0, context: { messages: [], entryIds: [] } });
  }
  if (url.pathname === "/api/agent/running") {
    return reply({ runningSessionIds: [], completionNotificationSuppressedSessionIds: [], interactionState: { version: 1, sessions: [] } });
  }
  if (url.pathname === `/api/sessions/${otherSessionId}` && method === "GET") {
    return reply({sessionId:otherSessionId, info:null, filePath:"", tree:[], leafId:null, totalActiveMs:0, context:{messages:[],entryIds:[],oldestEntryId:null,hasMore:false,thinkingLevel:"off",model}});
  }
  if (url.pathname === `/api/agent/${otherSessionId}` && method === "GET") {
    if (url.searchParams.has("requestId")) return reply({status:"unknown",inFlight:false});
    if (url.searchParams.has("interactions") || url.searchParams.has("inbox")) return reply({pendingExtensionUiRequests:[],uncommittedPrompts:[]});
    return reply({running:false,state:{isStreaming:false,isPromptRunning:false,model,queuedMessages:{steering:[],followUp:[]}}});
  }
  if (url.pathname === `/api/agent/${otherSessionId}/events`) return reply({reset:false,epoch:"fixture",cursor:"fixture:1",events:[]});
  if (url.pathname === "/api/agent/new" && method === "POST") {
    assert.equal(body?.type, "ensure_session", "the first prompt must create one session through AppShell/ChatWindow");
    sessionInfo = {
      id: sessionId,
      path: "/workspace/work/.pi/agent/sessions/synthetic-session-98-refresh.jsonl",
      cwd: body.cwd ?? "/workspace/work",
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
    return reply({ reset: false, epoch: "fixture", cursor: `fixture:${eventStreamCount}`, events: [] });
  }
  if (url.pathname === `/api/agent/${sessionId}/lease`) return reply({ success: true, data: {} });
  if (url.pathname === `/api/agent/${sessionId}` && method === "GET") {
    if (url.searchParams.has("requestId")) return reply(scenario === "unknown" ? { status: "unknown", inFlight: false } : { status: "accepted", inFlight: true });
    if (url.searchParams.has("interactions")) return reply({ pendingExtensionUiRequests: [], uncommittedPrompts: [] });
    if (url.searchParams.has("inbox")) return reply({ uncommittedPrompts: [] });
    return reply({ running: false, runtimeAlive: true, state: { isStreaming: false, isPromptRunning: false, thinkingLevel: "off", model, queuedMessages: { steering: [], followUp: [] } } });
  }
  if (url.pathname === `/api/agent/${sessionId}` && method === "POST") {
    if (body?.type === "prompt") {
      promptPosts.push({ requestId: body.requestId, message: body.message });
      assert.match(body.requestId ?? "", /^[0-9a-f]{32}$/, "the UI must assign one stable requestId before sending");
      assert.equal(body.message, promptText);
      promptAccepted.resolve();
      await releaseSecondEventStream.promise;
      return reply({ success: true, data: {}, requestId: body.requestId, receipt: { status: "accepted" } }).catch(() => {});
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
function requestPromptPost(item) {
  if (item.method !== "POST") return false;
  if (item.path === "/api/agent/new") return item.type === "ensure_session";
  if (item.path === `/api/agent/${sessionId}`) return item.type === "prompt";
  return false;
}
function userBubbleCount(page) {
  return page.locator('[data-message-role="user"]').evaluateAll(nodes =>
    nodes.filter(node => node.textContent?.includes("合成首条提问：强刷新后只显示一次")).length);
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
    cwd: root,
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
  await context.addInitScript(message => {
    window.__awp98PromptText = message;
    window.__awp98StreamEvents = [];
    const nativeFetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await nativeFetch(...args);
      const requestUrl = typeof args[0] === "string" ? args[0] : args[0].url;
      if (requestUrl.includes("/events?format=batch")) {
        try { const batch = await response.clone().json(); window.__awp98StreamEvents.push(...batch.events); } catch { /* Let the real client report invalid responses. */ }
      }
      return response;
    };
  }, promptText);
  await context.route("**/*", fixture);
  const page = await context.newPage();
  diagnosticPage = page;
  page.on("pageerror", error => pageErrors.push(error.stack || error.message));
  page.on("request", request => {
    if (new URL(request.url()).origin !== origin) externalRequests.push(new URL(request.url()).origin);
  });

  await page.goto(`${origin}/?engine=pi&cwd=${encodeURIComponent("/workspace/work")}`, { waitUntil: "domcontentloaded" });
  const composer = page.locator(".chat-composer-card textarea.chat-input-textarea").first();
  await composer.waitFor({ state: "visible", timeout: 25000 });
  await composer.fill(promptText);
  const sendButton = page.locator(".chat-composer-card button.chat-composer-send").first();
  await sendButton.waitFor({ state: "visible" });
  assert.equal(await sendButton.isEnabled(), true, "the real AppShell composer must admit the first prompt");

  await sendButton.click();
  await Promise.race([promptAccepted.promise, new Promise((_, reject) => setTimeout(() => reject(Error("no prompt POST")), 15000))]);
  const requestId = promptPosts[0].requestId;
  await page.waitForFunction(id => new URLSearchParams(location.search).get("session") === id, sessionId, { timeout: 10000 });
  const saved = await page.evaluate(async ({sid,rid}) => new Promise((resolve,reject) => {
    const q = indexedDB.open("pi-web-prompt-submissions-v1"); q.onerror = () => reject(q.error);
    q.onsuccess = () => { const db=q.result, tab=sessionStorage.getItem("pi-web:prompt-submissions-tab-v1"); const tx=db.transaction("submissions","readonly"), get=tx.objectStore("submissions").get(JSON.stringify([tab,sid,rid])); get.onsuccess=()=>resolve(get.result); tx.oncomplete=()=>db.close(); };
  }), {sid:sessionId,rid:requestId});
  assert.equal(saved.message, promptText, "durable exact original must precede the prompt POST");
  await page.evaluate(async ({sid,rid,longId,text,other,target}) => new Promise((resolve,reject) => {
    const q=indexedDB.open("pi-web-prompt-submissions-v1");q.onerror=()=>reject(q.error);
    q.onsuccess=()=>{const db=q.result,tab=sessionStorage.getItem("pi-web:prompt-submissions-tab-v1"),tx=db.transaction("submissions","readwrite"),store=tx.objectStore("submissions");const get=store.get(JSON.stringify([tab,sid,rid]));
      get.onsuccess=()=>{const original=get.result;store.put({...original,sessionId:target,requestId:longId,message:text,status:"uncertain",images:[{data:"aGVsbG8=",mimeType:"image/png"}],key:JSON.stringify([tab,target,longId])});store.put({...original,sessionId:other,requestId:"other-private-row",message:"其他会话不可显示",key:JSON.stringify([tab,other,"other-private-row"])});};tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error);};
  }),{sid:sessionId,rid:requestId,longId:longRequestId,text:longOriginal,other:otherSessionId,target:targetSessionId});
  await page.setViewportSize({width:390,height:480});
  viewMode = targetMode;
  await page.goto(`${origin}/?session=${encodeURIComponent(targetSessionId)}`, {waitUntil:"domcontentloaded"});
  const container=page.locator(`[data-session-load-state="${targetMode}"]`);
  await container.waitFor({state:"visible",timeout:15000});
  const row=container.locator(`[data-pi-saved-prompt="${longRequestId}"][data-pi-saved-prompt-session-id="${targetSessionId}"]`);
  await row.waitFor({state:"visible",timeout:10000});
  assert.equal(await row.getByText(longOriginal,{exact:true}).count(),1);
  assert.equal(await page.getByText("其他会话不可显示",{exact:true}).count(),0);
  const before=await container.evaluate(el=>({top:el.scrollTop,height:el.clientHeight,scrollHeight:el.scrollHeight,overflow:getComputedStyle(el).overflowY}));
  assert.ok(["auto","scroll"].includes(before.overflow), "the user must be able to scroll the long original");
  assert.ok(before.scrollHeight > before.height,"long original must have a scrollable viewport");
  const link=row.getByRole("link",{name:"下载图片 1"});
  const bounds=await container.boundingBox();
  assert.ok(bounds);
  await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
  await page.mouse.wheel(0,10000);
  await page.waitForFunction(el=>el.scrollTop>0,await container.elementHandle(),{timeout:5000});
  const reached=await container.evaluate(el=>({top:el.scrollTop,height:el.clientHeight,scrollHeight:el.scrollHeight}));
  assert.ok(reached.top > 0,"image must be reachable by scrolling its owning viewport");
  assert.equal(await link.getAttribute("href"),"data:application/octet-stream;base64,aGVsbG8=");
  const box=await link.boundingBox();
  assert.ok(box && bounds && box.y >= bounds.y && box.y + box.height <= bounds.y + bounds.height,"image download is inside the visible viewport");
  const tail = await row.locator("details > div").first().evaluate(el=>{const n=el.firstChild;const range=document.createRange();range.setStart(n,n.textContent.length-6);range.setEnd(n,n.textContent.length);const r=range.getBoundingClientRect();return {top:r.top,bottom:r.bottom};});
  assert.ok(tail.top >= bounds.y && tail.bottom <= bounds.y+bounds.height,"the original text end is visible");
  const downloadEvent = page.waitForEvent("download");
  await link.click();
  const download = await downloadEvent;
  assert.equal((await fs.promises.readFile(await download.path())).toString(),"hello");
  if(targetMode === "error") {
    const retry=container.getByRole("button",{name:"重新加载会话"});
    const rect=await retry.boundingBox();
    assert.ok(rect && rect.y >= bounds.y && rect.y + rect.height <= bounds.y + bounds.height,"error retry is reachable");
    const newChat=container.getByRole("button",{name:"新建",exact:true});
    const newRect=await newChat.boundingBox();
    assert.ok(newRect && newRect.y >= bounds.y && newRect.y + newRect.height <= bounds.y + bounds.height,"new-session action is reachable");
    const previous=historyReads;await retry.click();await page.waitForTimeout(300);assert.ok(historyReads>previous,"retry still performs a session read");
    await container.waitFor({state:"visible",timeout:10000});
    await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);await page.mouse.wheel(0,10000);
    await newChat.click();await page.waitForURL(url=>url.search==="",{timeout:10000});
  }
  assert.equal(promptPosts.length,1,"loading/error recovery must not resend the prompt");
  assert.deepEqual(externalRequests,[]);assert.deepEqual(pageErrors,[]);
  console.log(JSON.stringify({status:"passed",mode:targetMode,buildId,sessionScoped:true,longOriginalVisible:true,imageReached:true,errorRetry:targetMode==="error",scrollTop:reached.top,promptPosts:promptPosts.length,viewport:[390,480]}));

} catch (error) {
  console.error(JSON.stringify({
    status: "failed",
    scope: "actual-next-app-page-appshell-chatwindow-synthetic-api",
    buildId,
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
  releaseHistory.resolve();
  releaseSecondEventStream.resolve();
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
