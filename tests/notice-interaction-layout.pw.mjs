import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const scratch = fs.mkdtempSync(path.join(root, "tmp", "notice-interaction-"));
const password = crypto.randomUUID();
let sid = "pi-fixture-notice";
let engine = "pi";
const id = "codex-request:fixture:question";
const model = { provider: "codex", modelId: "gpt-6.1-sol", id: "gpt-6.1-sol" };
const cases = [
  { width: 320, height: 568, label: "narrow-mobile" },
  { width: 853, height: 595, label: "compact-desktop" },
];
let port;
let origin;
let active = false;
let allowDefer = true;
let answerPosts = 0;
let dismissPosts = 0;
let promptMessages = [];
let child;
let browser;
let serverLog = "";
const pageErrors = [];
const externalRequests = [];
const results = [];

function question() {
  return {type:"extension_ui_request",id,method:"custom",lines:["ask_user","Question","隔离测试问题","Filter:","→ 1. 合成选项一","2. 合成选项二","3. 合成选项三","4. 合成选项四","5. Type something."]};
}

const pending = () => active ? [question()] : [];

async function fixture(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin) {
    externalRequests.push(url.origin);
    return route.abort("blockedbyclient");
  }
  const json = (data, status = 200) => route.fulfill({ status, json: data });
  const success = data => json({ success: true, data });
  if (!url.pathname.startsWith("/api/")) return route.continue();

  const agent = url.pathname.match(/^\/api\/agent\/([^/]+)(\/events|\/lease)?$/);
  if (agent) {
    if (agent[2] === "/lease") return success({});
    if (agent[2] === "/events") {
      return route.fulfill({
        contentType: "text/event-stream",
        body: `data: ${JSON.stringify({ type: "connected", isStreaming: false, pendingExtensionUiIds: pending().map(item => item.id) })}\n\n` +
          `data: ${JSON.stringify({type:"extension_ui_request",id:"fixture-notice",method:"notify",notifyType:"warning",message:"发送结果待确认，原消息已保留，未重复发送。请查看待确认消息。"})}\n\n`,
      });
    }
    if (request.method() === "GET") {
      if (url.searchParams.has("interactions")) return json({ pendingExtensionUiRequests: pending(), uncommittedPrompts: [] });
      if (url.searchParams.has("inbox")) return json({ uncommittedPrompts: [] });
      return json({ running: false, runtimeAlive: true, state: { isStreaming: false, isPromptRunning: false, model, thinkingLevel: "high", queuedMessages: { steering: [], followUp: [] } } });
    }
    const body = request.postDataJSON() || {};
    if (body.type === "prompt") {
      promptMessages.push(body.message);
      return success({});
    }
    if (body.type === "extension_ui_input") { answerPosts++; active=false; return success({id:body.id,status:"closed"}); }
    if (body.type === "extension_ui_response") {
      answerPosts++;
      return json({ error: "reply outcome unknown" }, 503);
    }
    if (body.type === "extension_ui_dismiss") {
      dismissPosts++;
      assert.equal(body.id, id);
      active = false;
      return success({ id, status: "closed" });
    }
    if (body.type === "get_tools" || body.type === "get_commands") return success([]);
    return success({});
  }

  if (url.pathname.startsWith("/api/sessions/") && url.pathname.endsWith("/state")) {
    return json({ runtimeAlive: true, pendingExtensionUiRequests: pending() });
  }
  if (url.pathname.startsWith("/api/sessions/")) {
    return json({ sessionId: sid, tree: [], leafId: null, totalActiveMs: 0, context: { messages: [], entryIds: [], oldestEntryId: null, hasMore: false, thinkingLevel: "high", model } });
  }
  if (url.pathname === "/api/sessions") {
    return json({ sessions: [{ id: sid, path: "/fixture", cwd: "/fixture", name: "隔离会话", firstMessage: "隔离验收", created: "2026-01-01", modified: "2026-01-01", messageCount: 0 }] });
  }
  if (url.pathname === "/api/agent/running") {
    return json({ runningSessionIds: [], completionNotificationSuppressedSessionIds: [], interactionState: { version: 1, sessions: active ? [{ sessionId: sid, pendingRequests: [{ id, method: "input" }] }] : [] } });
  }
  if (url.pathname === "/api/models") return json({ models: {}, modelList: [], defaultModel: model });
  if (url.pathname === "/api/execution-engines") return json({ defaultEngine: engine, codex: { enabled: true, url: `${origin}/fixture` } });
  if (url.pathname === "/api/execution-engines/check") return json({ connected: true, projects: [{ cwd: "/fixture" }] });
  if (url.pathname === "/api/enhancement-state") return route.fulfill({ status: 200, headers: { "x-pi-enhancement-state": "absent" } });
  return json({ success: true, data: {}, skills: [], tools: [], models: [], sessions: [], projects: [] });
}

function signedCookie() {
  const token = `v1.${Math.floor(Date.now() / 1000) + 3600}.${crypto.randomBytes(16).toString("hex")}`;
  const signature = crypto.createHmac("sha256", password).update(`pi-web-session:${token}`).digest("hex");
  return `${token}.${signature}`;
}


try {
  port = await new Promise((resolve, reject) => { const s=net.createServer(); s.once("error",reject); s.listen(0,"127.0.0.1",()=>{const v=s.address().port;s.close(()=>resolve(v));}); });
  origin = `http://127.0.0.1:${port}`;
  child=spawn(process.execPath,[require.resolve("next/dist/bin/next"),"start","-H","127.0.0.1","-p",String(port)],{
    cwd:root, env:{...process.env,PI_CODING_AGENT_DIR:scratch,PI_AGENT_DIR:scratch,PI_WEB_PASSWORD:password,NEXT_TELEMETRY_DISABLED:"1",PI_WEB_MAINTENANCE_HOLD:"1",PI_WEB_LOCAL_CODEX_AUTOSTART:"0"},stdio:["ignore","pipe","pipe"]});
  child.stdout.on("data",v=>serverLog+=v);child.stderr.on("data",v=>serverLog+=v);
  for(let i=0;i<120;i++){if(child.exitCode!==null)throw Error(serverLog);try{if((await fetch(origin+"/login")).ok)break}catch{}await new Promise(r=>setTimeout(r,250));}
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:["--no-sandbox"]});
  for(engine of ["pi","codex"]) for(const item of [{width:853,height:596},{width:390,height:844},{width:320,height:568}]) for(const scenario of (process.env.NOTICE_SCENARIOS || "normal,long,no-notice,notice-only").split(",")) {
    sid=engine==="pi"?"pi-fixture-notice":"codex:01901234-5678-7000-8000-000000000001"; active=scenario!=="notice-only";allowDefer=false;answerPosts=0;dismissPosts=0;
    const context=await browser.newContext({viewport:item,locale:"zh-CN",serviceWorkers:"block"});
    await context.addCookies([{name:"pi_web_session",value:signedCookie(),url:origin}]);await context.route("**/*",fixture);
    const page=await context.newPage();page.on("pageerror",e=>pageErrors.push(e.message));await page.goto(`${origin}/?session=${encodeURIComponent(sid)}`);
    await page.locator('textarea.chat-input-textarea').waitFor({timeout:30000});
    if(active) await page.locator('[data-ask-user-picker]').waitFor({timeout:30000});
    const message=scenario==='long' ? '开头标记 '+('需要阅读的合成提示内容。'.repeat(90))+' 结尾标记' : '发送结果待确认，原消息已保留，未重复发送。请查看待确认消息。';
    if(scenario!=='no-notice') await page.evaluate(({sessionId,message})=>window.dispatchEvent(new CustomEvent('pi-web:codex-disk-reload-notice',{detail:{id:'fixture-notice',batchId:'fixture-batch',sessionId,status:'失败',type:'warning',message}})),{sessionId:sid,message});
    if(scenario!=='no-notice') await page.locator('.notice-shelf-item').waitFor({timeout:10000});
    await page.waitForTimeout(300);
    if(scenario==='notice-only') {
      const state=await page.evaluate(()=>{const n=document.querySelector('.notice-shelf-item'),r=n.getBoundingClientRect();return {position:getComputedStyle(n.parentElement.parentElement).position,top:r.top,bottom:r.bottom,visible:!!n.getClientRects().length};});
      assert.equal(state.position,'absolute','notice without interaction keeps floating layout');assert.ok(state.visible&&state.top>=0&&state.bottom<=item.height,'notice-only remains in viewport');
      await page.getByRole('button',{name:'关闭提示'}).click();await page.locator('.notice-shelf-item').waitFor({state:'hidden'});results.push({engine,viewport:item,scenario,legacyLayout:true});await context.close();continue;
    }
    if(scenario==='no-notice') {
      assert.equal(await page.locator('.notice-shelf-item').count(),0);const handle=page.locator('.pi-interaction-resizer');await handle.click();
      const input=page.locator('[data-ask-user-picker] input[aria-label="自定义回答"]');await input.fill('无提示草稿');assert.equal(await input.inputValue(),'无提示草稿');
      results.push({engine,viewport:item,scenario,noNotice:true});await context.close();continue;
    }
    const metrics=await page.evaluate(()=>{const handle=document.querySelector('.pi-interaction-resizer'),notice=document.querySelector('.notice-shelf-item'),rect=handle.getBoundingClientRect(),nr=notice.getBoundingClientRect(),content=document.querySelector('.pi-interaction-content');const samples=[.1,.3,.5,.7,.9].map(k=>{const x=rect.x+rect.width*k,y=rect.y+rect.height/2,e=document.elementFromPoint(x,y);return {x,y,hit:!!e&&(e===handle||handle.contains(e)),tag:e?.tagName||null};});return {samples,handle:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},notice:{x:nr.x,y:nr.y,width:nr.width,height:nr.height},height:content.getBoundingClientRect().height,scrollWidth:document.documentElement.scrollWidth,innerWidth,innerHeight};});
    const result={engine,viewport:item,scenario,metrics};results.push(result);console.log(JSON.stringify(result));
    assert.ok(metrics.samples.every(sample=>sample.hit), `${engine} ${item.width} ${scenario}: handle is covered`);
    assert.equal(metrics.scrollWidth,metrics.innerWidth,`${engine} ${item.width} ${scenario}: page overflows horizontally`);
    const notice=page.locator('.notice-shelf-item');
    assert.ok((await notice.innerText()).includes(scenario==='long'?'结尾标记':'未重复发送'), 'full notice content remains in the DOM');
    if(scenario==='long') {
      const scrollable=await notice.locator('div[tabindex="0"]').evaluate(e=>({scroll:e.scrollHeight,client:e.clientHeight}));
      assert.ok(scrollable.scroll>scrollable.client, 'long notice text has a scrollable container');
      const scrollTop=await notice.locator('div[tabindex="0"]').evaluate(e=>{e.scrollTop=e.scrollHeight;return e.scrollTop;});assert.ok(scrollTop>0,'long notice can be scrolled to its end');
    }
    const summary=notice.locator('summary');await summary.scrollIntoViewIfNeeded();await summary.click();
    assert.equal(await summary.evaluate(e=>e.parentElement.open),true,'notice recovery details remain usable');
    const close=notice.getByRole('button',{name:'关闭提示'});await close.scrollIntoViewIfNeeded();assert.equal(await close.isVisible(),true,'notice close remains reachable');
    const handle=page.locator('.pi-interaction-resizer');await handle.scrollIntoViewIfNeeded();const box=await handle.boundingBox();
    const initial=(await page.locator('.pi-interaction-content').boundingBox()).height;
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2,box.y+box.height/2-30,{steps:4});await page.mouse.up();
    const enlarged=(await page.locator('.pi-interaction-content').boundingBox()).height;
    assert.ok(enlarged>=initial+15,`drag increases panel height (${initial}->${enlarged})`);
    await page.waitForTimeout(450);await handle.scrollIntoViewIfNeeded();await handle.dblclick();
    assert.equal(await page.locator('.pi-interaction-content').isHidden(),true,'double click minimizes');
    await page.getByRole('button',{name:'展开交互弹窗'}).click();
    const input=page.locator('[data-ask-user-picker] input[aria-label="自定义回答"]');await input.fill('隔离答案');
    assert.equal(await input.inputValue(),'隔离答案');
    await page.locator('[data-ask-user-picker] .pi-native-ask-submit').click();
    await page.locator('[data-ask-user-picker]').waitFor({state:'hidden'});
    assert.equal(answerPosts,1,'exactly one synthetic answer request');
    assert.equal(await notice.count(),1,'notice remains visible while answering');
    await close.scrollIntoViewIfNeeded();await close.click();await notice.waitFor({state:'hidden'});
    await context.close();
  }
  assert.deepEqual(pageErrors,[]);assert.deepEqual(externalRequests,[]);assert.ok(results.every(x=>!x.metrics || x.metrics.samples.every(s=>s.hit)),"notice must not cover interaction handle");console.log(JSON.stringify({status:"passed",results}));
} catch(error){console.error('SERVER',serverLog.slice(-3000));console.error('PAGE ERRORS',JSON.stringify(pageErrors));throw error;}
finally {if(browser)await browser.close();if(child&&child.exitCode===null){child.kill("SIGTERM");await new Promise(r=>child.once("exit",r));}fs.rmSync(scratch,{recursive:true,force:true});}
