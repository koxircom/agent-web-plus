import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJiti} from 'jiti';
const dir=mkdtempSync(join(tmpdir(),'codex-receipt-'));process.env.PI_CODING_AGENT_DIR=dir;
const jiti=createJiti(import.meta.url,{alias:{'server-only':'next/dist/compiled/server-only/empty.js'}});
const engine=await jiti.import('./codex-engine.ts');
const inbox=await jiti.import('../prompt-delivery.ts');
const settings=await jiti.import('../execution-engine-settings.ts');
await settings.saveExecutionEngineSettings({codex:{enabled:true,url:'http://127.0.0.1:1'}});
test.after(()=>rmSync(dir,{recursive:true,force:true}));
const token=()=>crypto.randomUUID().replaceAll('-','');
test('persisted native receipt commits without a recent timeline, admission or text matching',async t=>{
 const oldFetch=globalThis.fetch;t.after(()=>globalThis.fetch=oldFetch);
 const id='codex:'+crypto.randomUUID(),requestId=crypto.randomUUID(),other=crypto.randomUUID(),text='identical input';
 for(const rid of [requestId,other])await inbox.runPromptDelivery(id,rid,{message:text,clientAttemptId:token(),images:[{data:'eA==',mimeType:'image/png'}]},async()=>({}));
 const native=inbox.getNativePromptAttempt(id,requestId),otherNative=inbox.getNativePromptAttempt(id,other);
 let receipt={status:'accepted',deliveryConfirmed:false},calls=[];
 globalThis.fetch=async(url,init)=>{const path=new URL(url).pathname;calls.push([path,init.method]);
  if(path==='/api/login')return Response.json({});if(path==='/api/auth')return Response.json({csrf:'fixture'});
  assert(path.includes('/submissions/'+native),'receipt reads must not attach/read a runtime');return Response.json({id:native,...receipt});};
 await engine.reconcileCodexDelivery(id,requestId);assert.equal(inbox.getPromptReceipt(id,requestId).status,'accepted');
 receipt={status:'unknown',deliveryConfirmed:false};await engine.reconcileCodexDelivery(id,requestId);assert.equal(inbox.getPromptReceipt(id,requestId).status,'unconfirmed');
 receipt={id:otherNative,status:'accepted',deliveryConfirmed:true};await engine.reconcileCodexDelivery(id,requestId);assert.equal(inbox.getPromptReceipt(id,requestId).status,'unconfirmed','a different native ID cannot release this original');
 receipt={status:'unknown',deliveryConfirmed:true};assert.equal(await engine.reconcileCodexDelivery(id,requestId),'committed');
 assert.equal(inbox.getPromptReceipt(id,requestId).status,'committed');
 assert.equal(inbox.getPromptReceipt(id,other).status,'accepted');assert.equal(inbox.getUncommittedPromptSubmissions(id)[0].images[0].data,'eA==');
 assert.equal(inbox.createPromptDeliveryStore(dir).receipt(id,requestId).status,'committed');
 assert.equal(calls.filter(([p,m])=>m==='POST'&&p!=='/api/login').length,0);
});
test('foreign terminal receipts never discard an old accepted original or allow replay',async t=>{
 const oldFetch=globalThis.fetch;t.after(()=>globalThis.fetch=oldFetch);
 const id='codex:'+crypto.randomUUID();let receipt;let dispatches=0;
 globalThis.fetch=async(url,init)=>{const path=new URL(url).pathname;
  if(path==='/api/login')return Response.json({});if(path==='/api/auth')return Response.json({csrf:'fixture'});
  assert(path.includes('/submissions/'));assert.equal(init.method,'GET');return Response.json(receipt);};
 for(const status of ['recalled','cancelled','failed','accepted','queued']){
  const rid=crypto.randomUUID();const command={message:'synthetic original '+status,clientAttemptId:token(),images:[{data:'eA==',mimeType:'image/png'}]};
  await inbox.runPromptDelivery(id,rid,command,async()=>{dispatches++;return {};});
  receipt={id:engine.submissionUuid(crypto.randomUUID()),status,nativeQueueRejected:true,deliveryConfirmed:true};
  assert.equal(await engine.reconcileCodexDelivery(id,rid),'unknown');
  assert.equal(inbox.getPromptReceipt(id,rid).status,'unconfirmed');
  assert(inbox.getUncommittedPromptSubmissions(id).some(x=>x.requestId===rid && x.message===command.message && x.images[0].data==='eA=='));
  const before=dispatches;await inbox.runPromptDelivery(id,rid,command,async()=>{dispatches++;return {};});assert.equal(dispatches,before);
 }
});
test('partial and future receipts remain uncertain; exact late native receipt converges without resend',async t=>{
 const oldFetch=globalThis.fetch;t.after(()=>globalThis.fetch=oldFetch);let receipt;
 const id='codex:'+crypto.randomUUID(),rid=crypto.randomUUID(),command={message:'synthetic disconnected original',clientAttemptId:token()};
 await inbox.runPromptDelivery(id,rid,command,async()=>({}));const native=inbox.getNativePromptAttempt(id,rid);
 globalThis.fetch=async(url,init)=>{const path=new URL(url).pathname;if(path==='/api/login')return Response.json({});if(path==='/api/auth')return Response.json({csrf:'fixture'});assert(path.includes('/submissions/'));assert.equal(init.method,'GET');return Response.json(receipt);};
 for(receipt of [{status:'cancelled'},{id:native,status:'future'},{id:native},{id:native,status:42}]){
  assert.equal(await engine.reconcileCodexDelivery(id,rid),'unknown');assert.equal(inbox.getPromptReceipt(id,rid).status,'unconfirmed');
  assert.equal(inbox.createPromptDeliveryStore(dir).pending(id)[0].message,command.message);
 }
 receipt={id:native,status:'unknown',deliveryConfirmed:true};assert.equal(await engine.reconcileCodexDelivery(id,rid),'committed');
 assert.equal(inbox.createPromptDeliveryStore(dir).receipt(id,rid).status,'committed');
});
test('persisted-user proof is scoped to exact native identity and never mutates the retained original',async t=>{
 const oldFetch=globalThis.fetch;t.after(()=>globalThis.fetch=oldFetch);
 const id='codex:'+crypto.randomUUID(),rid=crypto.randomUUID(),other=crypto.randomUUID();
 await inbox.runPromptDelivery(id,rid,{message:'synthetic original',clientAttemptId:token(),images:[{data:'eA==',mimeType:'image/png'}]},async()=>({}));
 const native=inbox.getNativePromptAttempt(id,rid);let proof={id:native,nativeQueueConfirmed:true,deliveryConfirmed:true};
 globalThis.fetch=async(url,init)=>{const path=new URL(url).pathname;if(path==='/api/login')return Response.json({});if(path==='/api/auth')return Response.json({csrf:'fixture'});assert(path.endsWith('/submissions/'+native));assert.equal(init.method,'GET');return Response.json(proof)};
 assert.equal(await engine.hasCodexPersistedUser(id,rid),false,'queue confirmation is not a persisted user item');
 proof={id:engine.submissionUuid(other),persistedUserConfirmed:true};assert.equal(await engine.hasCodexPersistedUser(id,rid),false,'foreign proof is rejected');
 proof={id:native,persistedUserConfirmed:true};assert.equal(await engine.hasCodexPersistedUser(id,rid),true);
 const pending=inbox.getUncommittedPromptSubmissions(id).find(x=>x.requestId===rid);assert.equal(pending.message,'synthetic original');assert.equal(pending.images[0].data,'eA==');
});
