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
const scratch=fs.mkdtempSync(path.join(root,'tmp','tag-live-browser-'));
const origin='http://127.0.0.1:31374',password=crypto.randomUUID();
const sid='codex:01901234-5678-7000-8000-000000000001',id='codex-request:fixture:question';
const model={provider:'codex',modelId:'gpt-6.1-sol',id:'gpt-6.1-sol'};
let kind="input",active=true,allowDefer=true,answerPosts=0,dismissPosts=0,child,browser,log='';
 let lastPage; const errors=[];const liveAssets=new Set();
function question(){if(kind==='select')return {type:'extension_ui_request',id,method:'select',title:'隔离测试问题',options:['继续','取消']};if(kind==='custom')return {type:'extension_ui_request',id,method:'custom',lines:['隔离测试问题','第一行','第二行']};return {type:'extension_ui_request',id,method:'input',title:'隔离测试问题',allowDefer,askUser:{toolCallId:'fixture',question:'隔离测试问题',options:[],allowFreeform:true,allowMultiple:false,allowComment:false}};}
const pending=()=>active?[question()]:[];

const ids=['master','worker','ordinary'];
const sessions=ids.map((id,i)=>({id:'codex:'+id,path:'/fixture/'+id+'.jsonl',cwd:'/workspace/work',name:i===0?'合成主控长标题验证位置':i===1?'合成被控标题':'合成普通标签任务',created:'2026-11-15T00:00:00Z',modified:'2026-11-15T0'+(3-i)+':00:00Z',messageCount:4,firstMessage:'synthetic fixture'}));
const state={sessionTagsDefinitions:[{id:'role-m',name:'主控 A',color:'#a855f7'},{id:'role-w',name:'被控 A1',color:'#3b82f6'},{id:'todo',name:'待完成',color:'#3b82f6'}],sessionTagMappings:{'codex:master':['role-m','todo'],'codex:worker':['role-w'],'codex:ordinary':['todo']},sessionColors:{},enhancementSettingsByClient:{},workgroups:{A:{groupId:'A',groupCode:'A',masterSessionId:'codex:master',masterTagId:'role-m',rootTagId:'role-m',nextWorkerIndex:2,workers:[{sessionId:'codex:worker',tagId:'role-w',workerIndex:1}]}}};
async function fixture(route){
 const req=route.request(),u=new URL(req.url());
 if(u.origin!==origin)return route.abort('blockedbyclient');
 const json=(data,status=200)=>route.fulfill({status,json:data});
 if(!u.pathname.startsWith('/api/')){
   if(u.pathname.startsWith('/_next/static/')||u.pathname.startsWith('/pi-web-assets/')||u.pathname==='/pi-web-enhancements.js'){
    assert.equal(req.method(),'GET');
    const response=await route.fetch({url:'http://10.0.0.2:30140'+u.pathname+u.search,maxRedirects:0});
    assert.equal(response.status(),200);
    const body=await response.body();
    const file=u.pathname.startsWith('/_next/static/')?path.join(root,'.next',u.pathname.slice('/_next/'.length)):path.join(root,'public',u.pathname);
    assert.equal(crypto.createHash('sha256').update(body).digest('hex'),crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
    liveAssets.add(u.pathname);return route.fulfill({response,body});
   }
   return route.continue();
 }
 if(u.pathname==='/api/sessions')return json({sessions,sessionListVersion:1,runningSessionIds:[],completionNotificationSuppressedSessionIds:[]});
 if(u.pathname==='/api/enhancement-state')return json({ok:true,revision:1,state});
 if(u.pathname==='/api/agent/running')return json({runningSessionIds:[],completionNotificationSuppressedSessionIds:[],interactionState:{version:1,sessions:[]}});
 if(u.pathname==='/api/models')return json({models:{},modelList:[],defaultModel:model});
 if(u.pathname==='/api/execution-engines')return json({defaultEngine:'codex',codex:{enabled:true,url:origin+'/fixture'}});
 if(u.pathname==='/api/execution-engines/check')return json({connected:true,projects:[{cwd:'/workspace/work'}]});
 if(u.pathname.startsWith('/api/sessions/'))return json({sessionId:'codex:master',tree:[],leafId:null,totalActiveMs:0,context:{messages:[],entryIds:[],oldestEntryId:null,hasMore:false,thinkingLevel:'high',model}});
 if(u.pathname.includes('/events'))return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({type:'connected',isStreaming:false,pendingExtensionUiIds:[]})+'\n\n'});
 return json({success:true,data:{},running:false,runtimeAlive:false,state:{isStreaming:false,isPromptRunning:false},pendingExtensionUiRequests:[],uncommittedPrompts:[],skills:[],tools:[],models:[],sessions:[],projects:[]});
}
try{
 await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(31374,'127.0.0.1',()=>s.close(resolve));});
 child=spawn(process.execPath,[require.resolve('next/dist/bin/next'),'start','-H','127.0.0.1','-p','31374'],{cwd:root,env:{...process.env,PI_CODING_AGENT_DIR:scratch,PI_AGENT_DIR:scratch,PI_WEB_PASSWORD:password,NEXT_TELEMETRY_DISABLED:'1',PI_WEB_MAINTENANCE_HOLD:'1',PI_WEB_LOCAL_CODEX_AUTOSTART:'0'},stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',x=>log+=x);child.stderr.on('data',x=>log+=x);
 for(let i=0;i<80;i++){if(child.exitCode!==null)throw Error(log);try{if((await fetch(origin+'/login')).ok)break}catch{}await new Promise(r=>setTimeout(r,250));}
 browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox']});
 for(const width of [1440,768,390]){
  const context=await browser.newContext({viewport:{width,height:800},hasTouch:width===390,locale:'zh-CN',serviceWorkers:'block'});
  const token='v1.'+(Math.floor(Date.now()/1000)+3600)+'.'+crypto.randomBytes(16).toString('hex');
  await context.addCookies([{name:'pi_web_session',value:token+'.'+crypto.createHmac('sha256',password).update('pi-web-session:'+token).digest('hex'),url:origin}]);
  await context.route('**/*',fixture);const page=await context.newPage();lastPage=page;page.on('pageerror',e=>errors.push(e.stack||e.message));

  await page.goto(origin+'/?session='+encodeURIComponent('codex:master'));
  const master=page.locator('[data-pi-enh-session-id="codex:master"]');
  await master.locator('[data-pi-native-workgroup-role]').waitFor({timeout:25000});
  const showSidebar=page.getByRole('button',{name:'显示侧边栏',exact:true});
  if(await showSidebar.isVisible()) { await showSidebar.click(); await page.waitForTimeout(400); }
  assert((await master.boundingBox()).x>=-1,'sidebar is actually visible in viewport');
  const rows=page.locator('[data-pi-enh-session-id]');
  const positions=await rows.evaluateAll(nodes=>nodes.map(row=>{
    const box=row.getBoundingClientRect(),title=row.querySelector('.pi-native-session-title')?.getBoundingClientRect(),tag=row.querySelector('[data-pi-native-workgroup-role]')?.getBoundingClientRect();
    return {id:row.dataset.piEnhSessionId,y:box.y,bottom:box.bottom,width:box.width,titleBottom:title?.bottom,tagY:tag?.y,tagBottom:tag?.bottom,inline:!!row.querySelector('.pi-native-session-title [data-pi-native-workgroup-role]')};
  }).filter(r=>r.width>0).sort((a,b)=>a.y-b.y));
  assert.equal(positions.length,3);
  for(const row of positions){assert.equal(row.inline,false);if(row.tagY!==undefined){assert(row.tagY>=row.titleBottom);assert(row.tagBottom<=row.bottom+1)}}
  for(let i=1;i<positions.length;i++)assert(positions[i].y>=positions[i-1].bottom-1);
  fs.mkdirSync(path.join(root,'..','live-tag-qa'),{recursive:true});
  await page.screenshot({path:path.join(root,'..','live-tag-qa','tags-'+width+'.png'),fullPage:true});
  await context.close();
 }
 assert.deepEqual(errors,[]);assert.ok(liveAssets.size>5);
 fs.writeFileSync(path.join(root,'..','LIVE_TAG_ACCEPTANCE.json'),JSON.stringify({status:'passed',version:'1.5.34',buildId:fs.readFileSync(path.join(root,'.next/BUILD_ID'),'utf8').trim(),liveAssetCount:liveAssets.size,assets:[...liveAssets],widths:[1440,768,390],realApiCalls:0,realWrites:0},null,2));
 console.log('PASS live static assets, synthetic sessions, 3 widths, role tag below title, no overlap');
}catch(error){if(lastPage){await lastPage.screenshot({path:'/mnt/c/Users/KOXIR/awp-tag-qa/live-failure.png'});console.error((await lastPage.locator('body').innerText()).slice(0,3000));}console.error(errors);console.error(error);console.error(log.slice(-2000));process.exitCode=1;}
finally{if(browser)await browser.close();if(child){child.kill('SIGTERM');await new Promise(r=>setTimeout(r,500));}}
