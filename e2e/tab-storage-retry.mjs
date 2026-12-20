import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const bundle=await build({stdin:{contents:`export {sendAgentCommand} from './lib/agent-client.ts'`,resolveDir:root,loader:'ts'},bundle:true,write:false,platform:'browser',format:'esm'});
const server=createServer((req,res)=>{res.setHeader('Cache-Control','no-store');if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].text)}else{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>isolated</title>')}});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));const origin=`http://127.0.0.1:${server.address().port}`;
const launchExecutable=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.AWP_TEST_CHROMIUM_PATH;
const browser=await chromium.launch({headless:true,...(launchExecutable?{executablePath:launchExecutable}:{}),args:['--no-sandbox']});
try{const context=await browser.newContext();const page=await context.newPage();await page.goto(origin);let posts=0,storedBeforePost=false;
await page.route('**/api/agent/**',async route=>{posts++;const req=route.request().postDataJSON();storedBeforePost=await page.evaluate(async id=>{const db=await new Promise((ok,bad)=>{const r=indexedDB.open('pi-web-prompt-submissions-v1',2);r.onsuccess=()=>ok(r.result);r.onerror=()=>bad(r.error)});const rows=await new Promise((ok,bad)=>{const r=db.transaction('submissions').objectStore('submissions').getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>bad(r.error)});db.close();return rows.some(x=>x.requestId===id&&x.message==='synthetic message')},req.requestId);await route.fulfill({status:200,json:{success:true,receipt:{status:'accepted'}}})});
const before=await page.evaluate(async()=>{const set=Storage.prototype.setItem;window.fixtureDenied=true;Storage.prototype.setItem=function(k,v){if(window.fixtureDenied&&k==='pi-web:prompt-submissions-tab-v1')throw new DOMException('fixture','QuotaExceededError');return set.call(this,k,v)};window.client=await import('/bundle.js');try{await client.sendAgentCommand('fixture',{type:'prompt',message:'synthetic message'});return 'unexpected'}catch(e){return e.code}});assert.equal(before,'prompt_rejected');assert.equal(posts,0);
await page.evaluate(()=>window.fixtureDenied=false);let after;try{await page.evaluate(()=>client.sendAgentCommand('fixture',{type:'prompt',message:'synthetic message'}));after='accepted'}catch(e){after='rejected'}assert.equal(after,'accepted','sending must recover once tab storage becomes available');assert.equal(posts,1);assert.equal(storedBeforePost,true);console.log(JSON.stringify({ok:true,checks:['initial storage failure sends zero requests','recovered storage sends once after durable backup']}));await context.close();
}finally{await browser.close();await new Promise(ok=>server.close(ok))}
