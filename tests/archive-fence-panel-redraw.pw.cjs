'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { createJiti } = require('jiti');
const root = path.resolve(__dirname, '..');
const runRoot = process.env.HOME;
assert(runRoot && runRoot.startsWith(path.join(root, 'tmp/archive-fence-browser-check/')), 'set HOME to a new isolated directory under tmp/archive-fence-browser-check');
assert(process.env.CI_BROWSER_PATH, 'set CI_BROWSER_PATH to the approved Chromium executable');
const mod02 = fs.readFileSync(path.join(root,'enhancements/modules/02-plugin-registry-and-settings-schema.js'),'utf8');
const mod08 = fs.readFileSync(path.join(root,'enhancements/modules/08-settings-panels-and-lifecycle.js'),'utf8');
function part(source, start, end) { const a=source.indexOf(start),b=source.indexOf(end,a+start.length); assert(a>=0&&b>a,'missing source boundary'); return source.slice(a,b); }
const archiveRuntime = part(mod02,'  function normalizeArchivedEntry(item) {','  let pendingPersistArchivedTimer = null;').replace('  void refreshArchiveStateCache();','');
const panelMarkup = part(mod08,'    const archiveStore = typeof window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__','    const needsTitleSync =');
const panelControls = part(mod08,'    const fenceControls = panel.querySelector("[data-archive-fence-controls]");','    panel.querySelector(\'[data-action="check-archive-snapshots"]\')');
const fixtureJs = `
const knownSessionTitles = new Map();
const ARCHIVED_SESSION_STORAGE_KEY='pi-enh-session-archived';
const ARCHIVED_REVISION_STORAGE_KEY='pi-enh-session-archived-rev';
function requestSessionListRefresh(){} function markSessionAsRecentlyArchived(){} function unmarkSessionAsRecentlyArchived(){}
function markSessionAsRecentlyRestored(){} function unmarkSessionAsRecentlyRestored(){} function getRecentlyRestoredArchivedIds(){return new Set()}
function escapeHtml(s){return String(s).replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]));}
const archiveFenceCapabilities = new WeakMap();
const sessionArchiveIcon='';function showToast(msg){document.querySelector('#toast').textContent=msg;}
${archiveRuntime}
function renderArchivedPanel(panel,nav) { ${panelMarkup} panel.innerHTML=archiveReviewMarkup; ${panelControls} }
window.fixture={render(){renderArchivedPanel(document.querySelector('.pi-enh-archived-panel'),document.querySelector('.settings-section-tabs'))},
 async seed(){localStorage.setItem(ARCHIVED_SESSION_STORAGE_KEY,JSON.stringify([{id:'synthetic-existing',name:'既有归档',cwd:'/fixture',archivedAt:50}]));
 const state=await readArchiveStateFresh(); const specs=[{id:'synthetic-target',action:'archive',entry:{id:'synthetic-target',name:'目标会话',cwd:'/fixture',archivedAt:123}}, {id:'synthetic-other',action:'archive',entry:{id:'synthetic-other',name:'其他会话',cwd:'/fixture',archivedAt:124}}];
 const begin=await beginPendingArchiveIntents(specs,state.generation); await setPendingArchiveOutcome(begin.versions,'unknown');return readArchiveStateFresh()},
 async state(){return readArchiveStateFresh()} };
`;
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><div class="settings-section-tabs"></div><div class="pi-enh-archived-panel"></div><div id="toast"></div></body></html>';
(async()=>{
 process.env.PI_WEB_ALLOWED_HOSTS='fixture.invalid';
 const j=createJiti(__filename,{alias:{'@':root},interopDefault:true,moduleCache:false});
 const handler=await j.import(path.join(root,'app/api/archive-intent-fence/route.ts'));
 const results=[];
 async function scenario(name,{gate,allowedId='synthetic-target',allowedAt='123',serverCurrent=null,expectButton,execute,churn=false}){
   const dir=path.join(runRoot,'server-'+name),profile=path.join(runRoot,'profile-'+name);
   assert(!fs.existsSync(dir)&&!fs.existsSync(profile),'fixture state must be fresh');fs.mkdirSync(dir,{recursive:true,mode:0o700});
   process.env.PI_CODING_AGENT_DIR=dir;
   if(gate)process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED='1'; else delete process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED;
   process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ID=allowedId;process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ARCHIVED_AT=allowedAt;
   const existing={id:'synthetic-existing',name:'既有归档',cwd:'/fixture',archivedAt:50};
   const serverEntries=serverCurrent?[existing,serverCurrent]:[existing];
   fs.writeFileSync(path.join(dir,'models.json'),JSON.stringify({providers:{},archivedSessions:serverEntries,archivedRevision:10}),{mode:0o600});
   const ctx=await chromium.launchPersistentContext(profile,{headless:true,executablePath:process.env.CI_BROWSER_PATH,viewport:{width:1000,height:700},serviceWorkers:'block',args:['--host-resolver-rules=MAP * ~NOTFOUND']});
   const requests=[],errors=[];
   try{
     await ctx.route('**/*',async route=>{const q=route.request(),u=new URL(q.url());requests.push({method:q.method(),path:u.pathname});
       if(u.hostname!=='fixture.invalid')return route.abort('blockedbyclient');
       if(u.pathname==='/'&&q.method()==='GET')return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:html});
       if(u.pathname==='/api/archive-intent-fence'&&['GET','POST'].includes(q.method())){
         if(churn && q.method()==='GET') await new Promise(resolve=>setTimeout(resolve,120));
         const req=new Request(q.url(),{method:q.method(),headers:{host:'fixture.invalid',origin:'http://fixture.invalid',...(q.method()==='POST'?{'content-type':'application/json'}:{})},...(q.method()==='POST'?{body:q.postData()}:{})});
         const res=await handler[q.method()](req);return route.fulfill({status:res.status,headers:{'content-type':'application/json','cache-control':'no-store'},body:await res.text()});
       }
       return route.abort('blockedbyclient');
     });
     const page=await ctx.newPage();page.on('pageerror',error=>errors.push(error.message));
     await page.goto('http://fixture.invalid/',{waitUntil:'domcontentloaded'});await page.addScriptTag({content:fixtureJs});
     const before=await page.evaluate(()=>window.fixture.seed());assert.equal(before.operations.length,2);assert.equal(before.snapshot.entries[0].id,'synthetic-existing');
     const responses=[];page.on('response',r=>{if(r.url().includes('/api/archive-intent-fence?'))responses.push(r.status())});
     await page.evaluate((stress)=>{window.fixture.render();if(stress)window.__churn=setInterval(()=>window.fixture.render(),20)},churn);
     await page.waitForFunction(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/api/archive-intent-fence?')).length>=2,null,{timeout:5000});
     const buttons=page.locator('[data-action="fence-pending-archive"]');
     if(expectButton){await buttons.waitFor({state:'visible',timeout:churn?1500:5000});assert.equal(await buttons.count(),1);assert.match(await buttons.first().innerText(),/目标会话/);}
     else {assert.equal(await buttons.count(),0);}
     if(churn){await page.waitForTimeout(250);assert.equal(await buttons.count(),1);await page.evaluate(()=>clearInterval(window.__churn));assert(requests.filter(x=>x.path==='/api/archive-intent-fence').length<=4,'capability request count exceeded');}
     if(execute){await buttons.first().click();await page.waitForFunction(()=>document.querySelector('#toast').textContent.length>0,null,{timeout:5000});
       const after=await page.evaluate(()=>window.fixture.state());const toast=await page.locator('#toast').innerText();
       const otherBefore=before.operations.find(o=>o.sessionId==='synthetic-other'),otherAfter=after.operations.find(o=>o.sessionId==='synthetic-other');
       assert.deepEqual(otherAfter,otherBefore);assert.deepEqual(after.snapshot,before.snapshot);assert.deepEqual(after.base,before.base);
       const fenceFile=path.join(dir,'archive-intent-fences-v1.json');assert.deepEqual(JSON.parse(fs.readFileSync(fenceFile,'utf8')),{version:1,fences:[{id:'synthetic-target',archivedAt:123}]});
       assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'models.json'),'utf8')).archivedSessions,serverEntries);
       if(serverCurrent){assert.equal(after.operations.length,2);assert.deepEqual(after.operations,before.operations);assert.equal(after.generation,before.generation);assert.match(toast,/意图和快照继续保留/);}
       else {assert.equal(after.operations.length,1);assert.equal(after.operations[0].sessionId,'synthetic-other');assert.equal(after.generation,before.generation+1);assert.match(toast,/已解除本条意图/);}
       assert.equal(requests.filter(x=>x.method==='POST'&&x.path==='/api/archive-intent-fence').length,1);
     }
     assert(!requests.some(x=>x.path==='/api/archive-operations'));assert.equal(errors.length,0,errors.join('; '));
     results.push({scenario:name,pass:true,buttonCount:expectButton?1:0,realIndexedDB:true,realFenceRoute:true,syntheticOnly:true});
   } finally {await ctx.close();}
 }
 await scenario('continuous-redraw',{gate:true,expectButton:true,churn:true});
 const sha = text=>require('node:crypto').createHash('sha256').update(text).digest('hex');
 console.log(JSON.stringify({head:require('node:child_process').execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',cwd:root}).trim(),sourceSha256:{archiveState:sha(mod02),archivePanel:sha(mod08)},results},null,2));
})().catch(e=>{console.error(e.stack||e);process.exitCode=1});
