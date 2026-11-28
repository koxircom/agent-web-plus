import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { createJiti } from 'jiti';

const dir = mkdtempSync(resolve('synthetic/generation-reuse-'));
process.env.PI_CODING_AGENT_DIR = dir;
process.env.PI_WEB_LOCAL_CODEX_AUTOSTART = '0';
const jiti = createJiti(import.meta.url, { alias: { '@': process.cwd(), 'server-only': 'next/dist/compiled/server-only/empty.js' } });
const { GET, POST } = await jiti.import('../app/api/agent/[id]/route.ts');
const store = await jiti.import('../lib/prompt-delivery.ts');
const engine = await jiti.import('../lib/execution-engines/codex-engine.ts');
const settings = await jiti.import('../lib/execution-engine-settings.ts');
await settings.saveExecutionEngineSettings({ codex: { enabled: true, url: 'http://127.0.0.1:1' } });
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('an old native item with a reused client request ID cannot settle a new durable attempt', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  const sid = 'codex:' + crypto.randomUUID(), requestId = crypto.randomUUID();
  const oldNativeId = engine.submissionUuid(requestId);
  const original = { clientAttemptId: crypto.randomUUID().replaceAll('-', ''), message: 'synthetic repeated content', images: [{ type: 'image', data: 'eA==', mimeType: 'image/png' }] };
  // A fresh durable row models an old receipt disappearing before a new writer
  // reused the same client ID. The gateway fixture only knows the old item.
  await store.runPromptDelivery(sid, requestId, original, async () => ({}));
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/api/login') return Response.json({});
    if (path === '/api/auth') return Response.json({ csrf: 'fixture' });
    return Response.json({ id: oldNativeId, status: 'unknown', persistedUserConfirmed: true, deliveryConfirmed: true });
  };
  const response = await GET(new Request('http://localhost/api/agent/' + sid + '?requestId=' + requestId), { params: Promise.resolve({ id: sid }) });
  assert.equal(response.status, 200);
  const observed = await response.json();
  assert.notEqual(observed.status, 'committed', 'an old native item must not commit the new attempt');
  const pending = store.getUncommittedPromptSubmissions(sid);
  assert.equal(pending.length, 1, 'the new original must remain recoverable');
  assert.deepEqual(pending[0].images, original.images);
});
test('staged recall and acknowledgement do not cross browser attempts', async () => {
 const sid='codex:'+crypto.randomUUID(),requestId=crypto.randomUUID(),clientAttemptId=crypto.randomUUID().replaceAll('-',''),foreign=crypto.randomUUID().replaceAll('-','');const params={params:Promise.resolve({id:sid})};const command={type:'prompt',message:'synthetic staged',clientAttemptId};store.stagePromptDelivery(sid,requestId,command);
 const post=async body=>{const r=await POST(new Request('http://localhost/api/agent/'+sid,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),params);return{http:r.status,body:await r.json()}};
 assert.notEqual((await post({type:'recall_staged_prompt',requestId,clientAttemptId:foreign})).http,200);assert.equal(store.getPromptReceipt(sid,requestId).status,'staged');assert.equal((await post({type:'recall_staged_prompt',requestId,clientAttemptId})).body.data.status,'recalled');
 const ack=token=>post({type:'acknowledge_recalled_prompts',requestIds:[requestId],clientAttempts:[{requestId,clientAttemptId:token}]});assert.notEqual((await ack(foreign)).http,200);assert.equal(store.getPromptReceipt(sid,requestId).status,'recalled');const ok=await ack(clientAttemptId);assert.equal(ok.http,200);assert.deepEqual(ok.body.data.acknowledgedClientAttempts,[{requestId,clientAttemptId}]);assert.equal(store.getPromptReceipt(sid,requestId).status,'cancelled');
});
test('matching attempt settles and verifies through the real API without replay', async t => {
 const previousFetch=globalThis.fetch;t.after(()=>globalThis.fetch=previousFetch);const sid='codex:'+crypto.randomUUID(),requestId=crypto.randomUUID(),clientAttemptId=crypto.randomUUID().replaceAll('-','');const original={message:'synthetic full chain',clientAttemptId,images:[{type:'image',data:'eA==',mimeType:'image/png'}]};const params={params:Promise.resolve({id:sid})};let dispatch=0;await store.runPromptDelivery(sid,requestId,original,async()=>{dispatch++});const native=store.getNativePromptAttempt(sid,requestId);let verification=0;globalThis.fetch=async(url,init)=>{const path=new URL(url).pathname;if(path==='/api/login')return Response.json({});if(path==='/api/auth')return Response.json({csrf:'fixture'});assert(path.includes('/submissions/'+native));if(path.endsWith('/verify-original')){verification++;const body=JSON.parse(init.body);assert.equal(body.proofVersion,2);return Response.json({id:native,proofVersion:2,verified:true})}return Response.json({id:native,status:'accepted',persistedUserConfirmed:true})};
 const receipt=await(await GET(new Request('http://localhost/api/agent/'+sid+'?requestId='+requestId),params)).json();assert.equal(receipt.status,'committed');assert.equal(receipt.clientAttemptId,clientAttemptId);assert.equal(receipt.persistedUserConfirmed,true);assert.equal(store.getUncommittedPromptSubmissions(sid).length,0);
 const verify=async candidate=>(await(await POST(new Request('http://localhost/api/agent/'+sid,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'verify_delivered_original',requestId,original:candidate})}),params)).json()).verified;
 assert.equal(await verify(original),true);assert.equal(await verify({...original,clientAttemptId:crypto.randomUUID().replaceAll('-','')}),false);assert.equal(await verify({...original,clientAttemptId:undefined}),false);assert.equal(verification,1);assert.equal(dispatch,1);
});
test('a delayed old receipt cannot settle a record replaced while the gateway is responding', async t => {
 const oldFetch=globalThis.fetch;t.after(()=>globalThis.fetch=oldFetch);const sid='codex:'+crypto.randomUUID(),requestId=crypto.randomUUID(),clientAttemptId=crypto.randomUUID().replaceAll('-','');const command={message:'synthetic racing delivery',clientAttemptId};await store.runPromptDelivery(sid,requestId,command,async()=>({}));const oldNative=store.getNativePromptAttempt(sid,requestId);const hash=x=>createHash('sha256').update(x).digest('hex');const path=resolve(dir,'state','prompt-deliveries-v1',hash(sid),hash(requestId)+'.json');const replacement=JSON.parse(readFileSync(path,'utf8'));replacement.nativeAttemptId=crypto.randomUUID();replacement.clientAttemptId=crypto.randomUUID().replaceAll('-','');replacement.command.clientAttemptId=replacement.clientAttemptId;replacement.receipt={status:'pending'};
 globalThis.fetch=async(url,init)=>{const p=new URL(url).pathname;if(p==='/api/login')return Response.json({});if(p==='/api/auth')return Response.json({csrf:'fixture'});writeFileSync(path,JSON.stringify(replacement));return Response.json({id:oldNative,status:'accepted',persistedUserConfirmed:true})};
 const result=await(await GET(new Request('http://localhost/api/agent/'+sid+'?requestId='+requestId),{params:Promise.resolve({id:sid})})).json();assert.equal(result.status,'pending');assert.equal(result.persistedUserConfirmed,undefined);assert.equal(result.clientAttemptId,undefined);assert.equal(store.getUncommittedPromptSubmissions(sid)[0].clientAttemptId,replacement.clientAttemptId);
});
test('an unchanged pre-attempt record retains read-only content verification without replay or removal', async t => {
 const oldFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=oldFetch});const sid='codex:'+crypto.randomUUID(),requestId=crypto.randomUUID(),clientAttemptId=crypto.randomUUID().replaceAll('-','');const command={message:'synthetic legacy original',clientAttemptId};await store.runPromptDelivery(sid,requestId,command,async()=>{});const hash=x=>createHash('sha256').update(x).digest('hex');const path=resolve(dir,'state','prompt-deliveries-v1',hash(sid),hash(requestId)+'.json');const row=JSON.parse(readFileSync(path,'utf8'));delete row.clientAttemptId;delete row.nativeAttemptId;delete row.command.clientAttemptId;row.receipt={status:'unconfirmed'};writeFileSync(path,JSON.stringify(row));const legacyNative=engine.submissionUuid(requestId);let verifyCount=0;
 globalThis.fetch=async(url,init)=>{const p=new URL(url).pathname;if(p==='/api/login')return Response.json({});if(p==='/api/auth')return Response.json({csrf:'fixture'});assert(p.includes('/submissions/'+legacyNative));if(p.endsWith('/verify-original')){verifyCount++;assert.equal(JSON.parse(init.body).proofVersion,undefined);return Response.json({id:legacyNative,proofVersion:1,verified:true})}return Response.json({id:legacyNative,status:'unknown',persistedUserConfirmed:true})};
 const params={params:Promise.resolve({id:sid})};const receipt=await(await GET(new Request('http://localhost/api/agent/'+sid+'?requestId='+requestId),params)).json();assert.equal(receipt.persistedUserConfirmed,true);assert.equal(receipt.status,'unconfirmed');const original={message:command.message};const check=async orig=>(await(await POST(new Request('http://localhost/api/agent/'+sid,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'verify_delivered_original',requestId,original:orig})}),params)).json()).verified;assert.equal(await check(original),true);assert.equal(await check({message:'different'}),false);assert.equal(verifyCount,1);assert.equal(store.getUncommittedPromptSubmissions(sid).length,1);
});
test('a legacy content check cannot authenticate a new attempt installed during gateway verification', async t => {
 const oldFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=oldFetch});const sid='codex:'+crypto.randomUUID(),requestId=crypto.randomUUID(),clientAttemptId=crypto.randomUUID().replaceAll('-','');const command={message:'synthetic cross-generation original',clientAttemptId};await store.runPromptDelivery(sid,requestId,command,async()=>{});const hash=x=>createHash('sha256').update(x).digest('hex');const path=resolve(dir,'state','prompt-deliveries-v1',hash(sid),hash(requestId)+'.json');const replacement=JSON.parse(readFileSync(path,'utf8'));const old=structuredClone(replacement);delete old.clientAttemptId;delete old.nativeAttemptId;delete old.command.clientAttemptId;writeFileSync(path,JSON.stringify(old));const legacyNative=engine.submissionUuid(requestId);globalThis.fetch=async(url)=>{const p=new URL(url).pathname;if(p==='/api/login')return Response.json({});if(p==='/api/auth')return Response.json({csrf:'fixture'});assert(p.endsWith('/submissions/'+legacyNative+'/verify-original'));writeFileSync(path,JSON.stringify(replacement));return Response.json({id:legacyNative,proofVersion:1,verified:true})};
 const response=await POST(new Request('http://localhost/api/agent/'+sid,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'verify_delivered_original',requestId,original:{message:command.message}})}),{params:Promise.resolve({id:sid})});assert.equal((await response.json()).verified,false);assert.equal(store.getClientPromptAttempt(sid,requestId),clientAttemptId);assert.equal(store.getUncommittedPromptSubmissions(sid).length,1);
});
