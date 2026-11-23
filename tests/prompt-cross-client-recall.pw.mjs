// Browser IndexedDB regression, synthetic data and local-only server; not product E2E.
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require=createRequire(import.meta.url),esbuild=require('esbuild'),{chromium}=require('playwright');
const root=fileURLToPath(new URL('..',import.meta.url));
const bundle=await esbuild.build({stdin:{resolveDir:root,loader:'ts',contents:`import * as store from './lib/prompt-submissions'; window.fixture=store;`},bundle:true,write:false,format:'iife'});
const server=http.createServer((req,res)=>{
 if(req.url==='/bundle.js'){res.setHeader('content-type','text/javascript');res.end(bundle.outputFiles[0].text);return;}
 res.setHeader('content-type','text/html');res.end('<!doctype html><html><body><script src="/bundle.js"></script></body></html>');
});
let browser;
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 const context=await browser.newContext(),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(url);await page.waitForFunction(()=>window.fixture);
 const original={requestId:'cross-client-idb-recall',sessionId:'session-A',message:'original user content',images:[{data:'eA==',mimeType:'image/png'}],status:'accepted',streamingBehavior:'followUp',createdAt:1};
 await page.evaluate(async row=>{await fixture.retainPromptSubmission(row)},original);
 await page.reload();await page.waitForFunction(()=>window.fixture);
 // In one JavaScript task, start asynchronous IndexedDB restore and deliver an
 // authoritative server inbox snapshot before its onsuccess event can fire.
 await page.evaluate(row=>{fixture.getPendingPromptSubmissions();fixture.mergeServerPromptSubmissions([{...row,status:'recalled',message:'stale server copy',images:[]}]);},original);
 await page.evaluate(()=>fixture.waitForPromptSubmissionRestore());
 const restored=await page.evaluate(()=>fixture.getPendingPromptSubmissions());
 assert.equal(restored.length,1);assert.equal(restored[0].status,'recalled');assert.equal(restored[0].message,original.message);assert.deepEqual(restored[0].images,original.images);
 // The overlay must also be durable after the queued IndexedDB writes finish.
 await page.waitForFunction(()=>new Promise(resolve=>{const r=indexedDB.open('pi-web-prompt-submissions-v1',2);r.onsuccess=()=>{const db=r.result;const q=db.transaction('submissions').objectStore('submissions').getAll();q.onsuccess=()=>{const x=q.result.find(v=>v.requestId==='cross-client-idb-recall');db.close();resolve(x?.status==='recalled'&&x.message==='original user content'&&x.images?.[0]?.data==='eA==')};q.onerror=()=>{db.close();resolve(false)}};r.onerror=()=>resolve(false)}));
 await page.reload();await page.waitForFunction(()=>window.fixture);await page.evaluate(()=>fixture.waitForPromptSubmissionRestore());
 const afterReload=await page.evaluate(()=>fixture.getPendingPromptSubmissions());assert.equal(afterReload[0].status,'recalled');assert.equal(afterReload[0].message,original.message);assert.deepEqual(afterReload[0].images,original.images);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({status:'passed',realIndexedDB:true,restoreRace:true,imagesPreserved:true,productionRequests:0}));await context.close();
}finally{if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
