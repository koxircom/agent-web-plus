import fs from 'node:fs';
import http from 'node:http';
import ts from 'typescript';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const store=ts.transpileModule(fs.readFileSync(new URL('./prompt-submissions.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const hook=fs.readFileSync(new URL('../hooks/useAgentSession.ts',import.meta.url),'utf8');
const marker='const checkOtherPendingSubmissions = useEffectEvent(async () => {';
const at=hook.indexOf(marker)+marker.length;
const body=hook.slice(at,hook.indexOf('\n  });',at)).replaceAll(': PendingPromptSubmission','');
const pageHtml=`<script type="module">import * as store from '/store.js'; window.store=store; window.ready=store.waitForPromptSubmissionRestore();</script>`;
const server=http.createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/store.js'?'text/javascript':'text/html');res.end(req.url==='/store.js'?store:pageHtml)});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
let browser;
try {
 browser=await chromium.launch({headless:true,executablePath:"/home/koxir/.cache/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell"});
 const results=[];
 for(const status of ['committed','accepted','recalled','unknown','network-failure']) {
  const context=await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
  const page=await context.newPage();await page.goto(origin);await page.waitForFunction(()=>!!window.store);await page.evaluate(()=>window.ready);
  await page.evaluate(async()=>{for(let i=0;i<20;i++)await window.store.retainPromptSubmission({sessionId:'old-'+i,requestId:'r-'+i,message:'synthetic-original-'+i,status:'uncertain',createdAt:20-i});});
  await page.reload();await page.waitForFunction(()=>!!window.store);await page.evaluate(()=>window.ready);
  const before=await page.evaluate(()=>window.store.getPendingPromptSubmissions().length);assert.equal(before,20);
  const result=await page.evaluate(async({body,status})=>{
   const store=window.store;const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
   const check=new AsyncFunction('getPendingPromptSubmissions','sessionIdRef','otherReceiptCursorRef','isPromptSubmissionDispatching','readPromptReceipt','reconcilePromptSubmission',body);
   const cursor={current:null};let reads=0;const visited=[];
   for(let pass=0;pass<5;pass++)await check(store.getPendingPromptSubmissions,{current:'current'},cursor,()=>false,async(s,r)=>{reads++;visited.push(r);if(status==='network-failure')throw Error('offline');return {status,inFlight:false}},store.reconcilePromptSubmission);
   const kept=store.getPendingPromptSubmissions().length;
   let admitted=false;try{await store.retainPromptSubmission({sessionId:'current',requestId:'fresh',message:'synthetic fresh',status:'sending',createdAt:100});admitted=true}catch{}
   const disk=await new Promise((resolve,reject)=>{const open=indexedDB.open('pi-web-prompt-submissions-v1',2);open.onsuccess=()=>{const db=open.result;const tx=db.transaction('submissions','readonly');const r=tx.objectStore('submissions').getAll();r.onsuccess=()=>resolve(r.result.length);r.onerror=()=>reject(r.error);tx.oncomplete=()=>db.close()};open.onerror=()=>reject(open.error)});
   return {reads,visited:new Set(visited).size,kept,admitted,disk};
  },{body,status});
  assert.equal(result.reads,20);assert.equal(result.visited,20);
  assert.equal(result.kept,status==='committed'?0:20);
  assert.equal(result.admitted,!['unknown','network-failure'].includes(status));
  assert.equal(result.disk,status==='committed'?1:result.admitted?21:20);
  results.push({status,...result});await context.close();
 }
 console.log(JSON.stringify({browser:browser.version(),passed:results.length,results},null,2));
} finally {await browser?.close();await new Promise(r=>server.close(r));}
