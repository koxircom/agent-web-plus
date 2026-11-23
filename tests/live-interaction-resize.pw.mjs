import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const require=createRequire(import.meta.url),{chromium}=require('playwright');
const scratch=fs.mkdtempSync(path.join(root,'tmp','ask-dismiss-browser-'));
const origin='http://127.0.0.1:31372',password=crypto.randomUUID();
const sid='codex:01901234-5678-7000-8000-000000000001',id='codex-request:fixture:question';
const model={provider:'codex',modelId:'gpt-6.1-sol',id:'gpt-6.1-sol'};
let kind="input",active=true,allowDefer=true,answerPosts=0,dismissPosts=0,child,browser,log='';
 const errors=[];const liveAssets=new Set();
function question(){if(kind==='select')return {type:'extension_ui_request',id,method:'select',title:'隔离测试问题',options:['继续','取消']};if(kind==='custom')return {type:'extension_ui_request',id,method:'custom',lines:['隔离测试问题','第一行','第二行']};return {type:'extension_ui_request',id,method:'input',title:'隔离测试问题',allowDefer,askUser:{toolCallId:'fixture',question:'隔离测试问题',options:[],allowFreeform:true,allowMultiple:false,allowComment:false}};}
const pending=()=>active?[question()]:[];
async function fixture(route){
 const req=route.request(),u=new URL(req.url());
 if(u.origin!==origin)return route.abort('blockedbyclient');
 const json=(data,status=200)=>route.fulfill({status,json:data});
 const success=data=>json({success:true,data});
 if(!u.pathname.startsWith('/api/')){
   if(u.pathname.startsWith('/_next/static/')||u.pathname.startsWith('/pi-web-assets/')){
    assert.equal(req.method(),'GET');
    const response=await route.fetch({url:'http://10.0.0.2:30140'+u.pathname+u.search,maxRedirects:0});
    assert.equal(response.status(),200,'live asset available '+u.pathname);
    const body=await response.body();
    const file=u.pathname.startsWith('/_next/static/')?path.join(root,'.next',u.pathname.slice('/_next/'.length)):path.join(root,'public',u.pathname);
    assert.equal(crypto.createHash('sha256').update(body).digest('hex'),crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),'exact deployed asset '+u.pathname);
    liveAssets.add(u.pathname);return route.fulfill({response,body});
   }
   return route.continue();
 }
 const a=u.pathname.match(/^\/api\/agent\/([^/]+)(\/events|\/lease)?$/);
 if(a){
  if(a[2]==='/lease')return success({});
  if(a[2]==='/events')return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({type:'connected',isStreaming:false,pendingExtensionUiIds:pending().map(x=>x.id)})+'\n\n'});
  if(req.method()==='GET'){
   if(u.searchParams.has('interactions'))return json({pendingExtensionUiRequests:pending(),uncommittedPrompts:[]});
   if(u.searchParams.has('inbox'))return json({uncommittedPrompts:[]});
   return json({running:false,runtimeAlive:true,state:{isStreaming:false,isPromptRunning:false,model,thinkingLevel:'high',queuedMessages:{steering:[],followUp:[]}}});
  }
  const body=req.postDataJSON()||{};
  if(body.type==='extension_ui_response'){answerPosts++;return json({error:'reply outcome unknown'},503);}
  if(body.type==='extension_ui_dismiss'){dismissPosts++;assert.equal(body.id,id);active=false;return success({id,status:'closed'});}
  if(body.type==='get_tools'||body.type==='get_commands')return success([]);
  return success({});
 }
 if(u.pathname.startsWith('/api/sessions/')&&u.pathname.endsWith('/state'))return json({runtimeAlive:true,pendingExtensionUiRequests:pending()});
 if(u.pathname.startsWith('/api/sessions/'))return json({sessionId:sid,tree:[],leafId:null,totalActiveMs:0,context:{messages:[],entryIds:[],oldestEntryId:null,hasMore:false,thinkingLevel:'high',model}});
 if(u.pathname==='/api/sessions')return json({sessions:[{id:sid,path:'/fixture',cwd:'/fixture',name:'隔离会话',firstMessage:'隔离验收',created:'2026-01-01',modified:'2026-01-01',messageCount:0}]});
 if(u.pathname==='/api/agent/running')return json({runningSessionIds:[],completionNotificationSuppressedSessionIds:[],interactionState:{version:1,sessions:active?[{sessionId:sid,pendingRequests:[{id,method:'input'}]}]:[]}});
 if(u.pathname==='/api/models')return json({models:{},modelList:[],defaultModel:model});
 if(u.pathname==='/api/execution-engines')return json({defaultEngine:'codex',codex:{enabled:true,url:origin+'/fixture'}});
 if(u.pathname==='/api/execution-engines/check')return json({connected:true,projects:[{cwd:'/fixture'}]});
 if(u.pathname==='/api/enhancement-state')return route.fulfill({status:200,headers:{'x-pi-enhancement-state':'absent'}});
 return json({success:true,data:{},skills:[],tools:[],models:[],sessions:[],projects:[]});
}
try{
 await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(31372,'127.0.0.1',()=>s.close(resolve));});
 child=spawn(process.execPath,[require.resolve('next/dist/bin/next'),'start','-H','127.0.0.1','-p','31372'],{cwd:root,env:{...process.env,PI_CODING_AGENT_DIR:scratch,PI_AGENT_DIR:scratch,PI_WEB_PASSWORD:password,NEXT_TELEMETRY_DISABLED:'1',PI_WEB_MAINTENANCE_HOLD:'1',PI_WEB_LOCAL_CODEX_AUTOSTART:'0'},stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',x=>log+=x);child.stderr.on('data',x=>log+=x);
 for(let i=0;i<80;i++){if(child.exitCode!==null)throw Error(log);try{if((await fetch(origin+'/login')).ok)break}catch{}await new Promise(r=>setTimeout(r,250));}
 browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox']});
 for(const width of [1440,768,390]){
  const context=await browser.newContext({viewport:{width,height:800},hasTouch:width===390,locale:'zh-CN',serviceWorkers:'block'});
  const token='v1.'+(Math.floor(Date.now()/1000)+3600)+'.'+crypto.randomBytes(16).toString('hex');
  await context.addCookies([{name:'pi_web_session',value:token+'.'+crypto.createHmac('sha256',password).update('pi-web-session:'+token).digest('hex'),url:origin}]);
  await context.route('**/*',fixture);const page=await context.newPage();page.on('pageerror',e=>errors.push(e.stack||e.message));
  kind="input";active=true;allowDefer=true;answerPosts=0;dismissPosts=0;
  await page.goto(origin+'/?session='+encodeURIComponent(sid));
  const dialog=page.getByRole('dialog',{name:'隔离测试问题'});await dialog.waitFor({timeout:20000});
  fs.mkdirSync(path.join(root,'..','qa'),{recursive:true});await page.screenshot({path:path.join(root,'..','qa','dialog-'+width+'.png'),fullPage:true});
  await dialog.getByRole('textbox',{name:'自定义回答'}).fill('保留的回答');await dialog.getByRole('button',{name:'发送',exact:true}).click();
  await page.getByText('结果待确认，未重复发送',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'关闭交互提示'}).count(),0);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(answerPosts,1);assert.equal(dismissPosts,1);
  await page.reload();await page.locator('textarea').last().waitFor({timeout:20000});assert.equal(await dialog.count(),0);
  active=true;allowDefer=false;await page.reload();await dialog.waitFor({timeout:20000});
  await page.getByRole('textbox',{name:'自定义回答'}).fill('需要保留的草稿');
  const handle=page.getByRole('button',{name:'调整交互弹窗高度，双击最小化'});
  const box=await handle.boundingBox();
  const content=page.locator('.pi-interaction-content');
  const before=(await content.boundingBox()).height;
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2-90,{steps:8});await page.mouse.up();
  assert.ok((await content.boundingBox()).height>before+20,'upward drag grows');
  await page.waitForTimeout(450);
  await handle.dblclick();await dialog.waitFor({state:'hidden'});
  assert.equal(answerPosts,1);assert.equal(dismissPosts,1);
  await page.getByRole('button',{name:'展开交互弹窗'}).click();await dialog.waitFor();
  assert.equal(await page.getByRole('textbox',{name:'自定义回答'}).inputValue(),'需要保留的草稿');
  assert.equal(await page.getByRole('button',{name:'暂时隐藏',exact:true}).count(),0);
  await page.waitForTimeout(450);
  if(width===390){
    const b=await handle.boundingBox();
    await page.touchscreen.tap(b.x+b.width/2,b.y+b.height/2);await page.waitForTimeout(80);await page.touchscreen.tap(b.x+b.width/2,b.y+b.height/2);
    await dialog.waitFor({state:'hidden'});await page.getByRole('button',{name:'展开交互弹窗'}).tap();await dialog.waitFor();
  }
  await handle.focus();await page.keyboard.press('Enter');await dialog.waitFor({state:'hidden'});
  await page.keyboard.press('Enter');await dialog.waitFor();
  assert.equal(await page.getByRole('textbox',{name:'自定义回答'}).inputValue(),'需要保留的草稿');
  assert.equal(answerPosts,1);assert.equal(dismissPosts,1);
  await page.screenshot({path:path.join(root,'..','qa','drag-'+width+'.png'),fullPage:true});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  for(const variant of ['select','custom']){
    kind=variant;await page.reload();const card=page.locator('.pi-interaction-content [role="dialog"]');await card.waitFor();
    const bar=page.getByRole('button',{name:'调整交互弹窗高度，双击最小化'}), bb=await bar.boundingBox();
    const initial=(await card.boundingBox()).height;
    await page.mouse.move(bb.x+bb.width/2,bb.y+bb.height/2);await page.mouse.down();await page.mouse.move(bb.x+bb.width/2,bb.y+bb.height/2-100,{steps:8});await page.mouse.up();
    assert.ok((await card.boundingBox()).height>initial+20,variant+' inner card expands');
    await page.waitForTimeout(450);await bar.dblclick();await card.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'展开交互弹窗'}).click();await card.waitFor();
    assert.equal(answerPosts,1);assert.equal(dismissPosts,1);
  }
  await context.close();
 }
 assert.deepEqual(errors,[]);assert.ok(liveAssets.size>5);fs.writeFileSync(path.join(root,'..','LIVE_ASSET_ACCEPTANCE.json'),JSON.stringify({status:'passed',buildId:'nMqbo2PjGdmckAv2Jck9e',version:'1.5.32',liveAssetCount:liveAssets.size,assets:[...liveAssets],realApiCalls:0,realWrites:0,widths:[1440,768,390],methods:['input','select','custom']},null,2));console.log(JSON.stringify({status:'passed',liveAssetCount:liveAssets.size,viewports:[1440,768,390],checks:['uncertain-close','no-repeat-answer','reload','resize','doubleclick','touch-doubletap','keyboard-toggle','minimized-draft','no-overflow']}));
}catch(error){
 if(browser)for(const context of browser.contexts())for(const page of context.pages()){
  console.error('FIXTURE PAGE',await page.locator('body').innerText().catch(()=>''));
  console.error('FIXTURE ERRORS',JSON.stringify(errors));
 }
 throw error;
}finally{if(browser)await browser.close();if(child&&child.exitCode===null){child.kill('SIGTERM');await new Promise(r=>child.once('exit',r));}fs.rmSync(scratch,{recursive:true,force:true});}
