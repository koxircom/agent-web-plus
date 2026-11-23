import fs from 'node:fs';import http from 'node:http';import assert from 'node:assert/strict';import {build} from 'esbuild';import {chromium} from 'playwright';
const bundle=await build({entryPoints:['lib/urgent-mounted-entry.tsx'],bundle:true,write:false,outfile:'/tmp/awp-mount-fixture.js',platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},tsconfig:'tsconfig.json',loader:{'.woff':'empty','.woff2':'empty','.ttf':'empty','.css':'empty'}});
const css=fs.readFileSync('.next/static/css/7a32555ad00782ae.css','utf8');
const server=http.createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/test.js'?'text/javascript':'text/html');res.end(req.url==='/test.js'?bundle.outputFiles.find(f=>f.path.endsWith('.js')).text:`<style>${css}html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}</style><div id="root"></div><script src="/test.js"></script>`)});await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
let browser;const results=[];
try{browser=await chromium.launch({headless:true,executablePath:'/home/koxir/.cache/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell'});
for(const scenario of ['unknown-fairness','accepted','committed','rejected-order','slow-other','send-cap','ui-new','ui-ready','ui-cap']){
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1440,height:900}});const writes=[],errors=[],reads=[],blocked=[];
 await context.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());if(!['GET','HEAD'].includes(req.method()))writes.push({method:req.method(),path:url.pathname,body:req.postData()});if(url.origin!==origin){blocked.push(req.url());return route.abort()};if(!url.pathname.startsWith('/api/'))return route.continue();let body={};
 if(url.searchParams.has('requestId')){reads.push({id:url.searchParams.get('requestId'),at:Date.now()});if(scenario==='slow-other'&&url.pathname.includes('old-'))await new Promise(r=>setTimeout(r,1500));body={status:scenario==='accepted'?'accepted':scenario==='committed'?'committed':url.pathname==='/api/agent/current'&&['rejected-order','slow-other'].includes(scenario)?'rejected':'unknown',inFlight:false};}
 else if(url.pathname.includes('/models'))body={models:[]};
 else if(url.pathname.endsWith('/state'))body={running:false,state:{isStreaming:false,isPromptRunning:false,extensionStatuses:[{key:'test',text:'ready'}],extensionWidgets:[]}};
 else if(url.pathname.includes('/sessions/'))body={sessionId:'current',filePath:'/synthetic',tree:[],leafId:null,context:{messages:[],entryIds:[],oldestEntryId:null,hasMore:false,thinkingLevel:'off',model:null}};
 else if(url.pathname.endsWith('/lease'))body={leaseId:'synthetic-lease'};
 else if(url.pathname.endsWith('/events'))body={reset:false,epoch:'synthetic',cursor:'synthetic:0',events:[]};
 else if(url.pathname==='/api/agent/current')body={running:false,state:{isStreaming:false,isPromptRunning:false,extensionStatuses:[{key:'test',text:'ready'}],extensionWidgets:[]}};
 return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});});
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(origin);await page.waitForFunction(()=>!!window.store);await page.evaluate(()=>window.ready);
 await page.evaluate(async scenario=>{
 if(scenario.startsWith('ui-')&&scenario!=='ui-cap'){window.mountUI(scenario==='ui-new');return;}
 const current=['rejected-order','slow-other'].includes(scenario);
 if(current){for(const i of [1,3,2])await window.store.retainPromptSubmission({sessionId:'current',requestId:'current-'+i,message:'original-'+i,status:'uncertain',createdAt:i});}
 for(let i=0;i<(current?4:20);i++)await window.store.retainPromptSubmission({sessionId:'old-'+i,requestId:'r-'+i,message:'synthetic-'+i,status:'uncertain',createdAt:100-i});if(scenario==='ui-cap')window.mountUI(false);else window.mount();
 },scenario);
 await page.waitForTimeout(scenario==='slow-other'?450:500);
 if(['rejected-order','slow-other'].includes(scenario)){
 const draft=await page.evaluate(()=>window.drafts.getDraft('current'));assert.equal(draft?.value,'original-1\n\noriginal-2\n\noriginal-3');results.push({scenario,draft:draft.value,currentReads:reads.filter(x=>x.id.startsWith('current')).map(x=>x.id)});
 }else if(scenario==='send-cap'){
 const original='  SYNTHETIC ORIGINAL\nsecond line  ';await page.evaluate(async original=>window.api.handleSend(original),original);
 const draft=await page.evaluate(()=>window.drafts.getDraft('current'));assert.equal(draft?.value,original);assert.equal(writes.some(x=>x.body?.includes('"type":"prompt"')),false);results.push({scenario,restoredExactly:true});
 }else if(scenario==='ui-cap'){
 const original='SYNTHETIC UI original';const input=page.locator('textarea').first();await input.fill(original);await input.press('Enter');await page.waitForTimeout(500);assert.equal(await input.inputValue(),original);assert.ok((await page.locator('body').innerText()).includes('上限'));results.push({scenario,visibleRestoredExactly:true});
 }else if(scenario.startsWith('ui-')){
 await page.waitForTimeout(500);const geometry=[];
 for(const width of [390,768,1440]){await page.setViewportSize({width,height:900});await page.waitForTimeout(100);geometry.push(await page.evaluate(()=>{const el=document.querySelector('.extension-status-line'),r=el?.getBoundingClientRect();return {width:innerWidth,status:el?.textContent,height:r?.height,top:r?.top,bottomBlank:r?innerHeight-r.bottom:null,textarea:!!document.querySelector('textarea')}}));}
 console.log('geometry',scenario,JSON.stringify(geometry));if(scenario==='ui-ready')assert.ok(geometry.every(x=>x.status?.includes('ready')&&x.height>0&&x.height<150));assert.ok(geometry.every(x=>x.textarea));
 results.push({scenario,geometry,body:(await page.locator('body').innerText()).slice(0,500)});
 }else{
 for(let i=0;i<4;i++){await page.evaluate(()=>window.dispatchEvent(new Event('online')));await page.waitForTimeout(150)}
 const state=await page.evaluate(async()=>{let admitted=false;try{await window.store.retainPromptSubmission({sessionId:'current',requestId:'new',message:'new synthetic',status:'sending',createdAt:200});admitted=true}catch{}return{admitted,originals:window.store.getPendingPromptSubmissions().filter(x=>x.requestId!=='new').length}});
 assert.equal(new Set(reads.filter(x=>x.id.startsWith('r-')).map(x=>x.id)).size,20);assert.equal(state.originals,scenario==='committed'?0:20);assert.equal(state.admitted,scenario!=='unknown-fairness');results.push({scenario,...state,unique:20});
 }
 console.log('scenario',scenario,JSON.stringify(results.at(-1)),JSON.stringify(errors));assert.deepEqual(errors,[]);assert.equal(writes.some(x=>x.body?.includes('"type":"prompt"')),false);results.at(-1).writes=writes;results.at(-1).blockedExternal=blocked.length;
 await page.evaluate(()=>window.unmount());await context.close();
}
console.log(JSON.stringify({browser:browser.version(),passed:results.length,results},null,2));
}finally{await browser?.close();await new Promise(r=>server.close(r))}
