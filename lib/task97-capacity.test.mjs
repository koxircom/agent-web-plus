import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createJiti} from 'jiti';
import {IDBFactory} from '../../test-tools/node_modules/fake-indexeddb/build/esm/index.js';
const jiti=createJiti(import.meta.url,{moduleCache:false});
const {createPromptDeliveryStore}=await jiti.import('./prompt-delivery.ts');
const digest=x=>createHash('sha256').update(x).digest('hex');
const command={type:'prompt',message:'synthetic capacity full original',images:[{mimeType:'image/png',data:'eA=='}],streamingBehavior:'followUp',toolNames:['read']};
test('current writer proof is exact, read-only, and absent after restart or disk drift',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'awp97-proof-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const d=createPromptDeliveryStore(dir),sid='synthetic',rid=crypto.randomUUID();
 d.stage(sid,rid,command);const p=d.proofSnapshot(sid,rid);
 assert.equal(p.hash,digest(JSON.stringify([command.message,command.images,command.streamingBehavior,command.toolNames])));
 assert.equal(p.status,'staged');assert.equal(d.proofSnapshot('other',rid),null);
 assert.equal(createPromptDeliveryStore(dir).proofSnapshot(sid,rid),null);
 const path=join(dir,'state','prompt-deliveries-v1',digest(sid),digest(rid)+'.json');
 const before=readFileSync(path,'utf8');assert.deepEqual(d.proofSnapshot(sid,rid),p);assert.equal(readFileSync(path,'utf8'),before);
 writeFileSync(path,before+' ');assert.equal(d.proofSnapshot(sid,rid),null);
});
test('20 to 21 only with exact current proof and IDB readback, retains four unknown originals and all payloads',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'awp97-chain-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 globalThis.indexedDB=new IDBFactory();
 const data=new Map();globalThis.window={sessionStorage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}};
 const store=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 const server=createPromptDeliveryStore(dir),rows=[];let reads=0,mutations=0;
 const responses=new Map();globalThis.fetch=async(url,init)=>{assert.equal(init.credentials,'same-origin');assert.equal(init.cache,'no-store');if(init.method&&init.method!=='GET')mutations++;reads++;return new Response(JSON.stringify(responses.get(new URL(url,'http://local').searchParams.get('requestId'))??{state:'unknown'}));};
 t.after(()=>{delete globalThis.window;delete globalThis.indexedDB;delete globalThis.fetch;});
 for(let i=0;i<20;i++){const row={requestId:crypto.randomUUID(),sessionId:'synthetic',message:command.message+i,images:command.images,streamingBehavior:command.streamingBehavior,toolNames:command.toolNames,status:'accepted',createdAt:i};rows.push(row);await store.retainPromptSubmission(row);if(i>=4)server.stage(row.sessionId,row.requestId,{...command,message:row.message});}
 const next={...rows[19],requestId:crypto.randomUUID(),message:'21st'};
 await assert.rejects(store.retainPromptSubmission(next),/full/);
 for(const row of rows.slice(0,4))assert.equal(await store.reconcileDurableHandoff(row.sessionId,row.requestId),false);
 const row=rows[4],p=server.proofSnapshot(row.sessionId,row.requestId);
 const snapshot={state:'snapshot',server:p.server,epoch:p.epoch,session:p.session,revision:p.rev,entries:[p]};
 responses.set(row.requestId,{...snapshot,entries:[{...p,hash:'0'.repeat(64)}]});
 assert.equal(await store.reconcileDurableHandoff(row.sessionId,row.requestId),false);
 await assert.rejects(store.retainPromptSubmission(next),/full/);
 for (const invalid of [
   {...snapshot,session:'foreign'},
   {...snapshot,entries:[{...p,id:crypto.randomUUID()}]},
   {...snapshot,entries:[{...p,status:'committed'}]},
   {...snapshot,entries:[{...p,rev:0}]},
   {...snapshot,entries:[p,{...p,hash:'f'.repeat(64)}]},
   {state:'unknown'},
 ]) {responses.set(row.requestId,invalid);assert.equal(await store.reconcileDurableHandoff(row.sessionId,row.requestId),false);await assert.rejects(store.retainPromptSubmission(next),/full/);}
 responses.set(row.requestId,snapshot);assert.equal(await store.reconcileDurableHandoff(row.sessionId,row.requestId),true);
 await store.retainPromptSubmission(next);assert.equal(store.getPendingPromptSubmissions().length,21);
 for(const original of rows){const kept=store.getPendingPromptSubmissions().find(r=>r.requestId===original.requestId);for(const key of ['message','images','streamingBehavior','toolNames','createdAt'])assert.deepEqual(kept[key],original[key]);}
 for(const unknown of rows.slice(0,4))assert.equal(store.promptSubmissionOwnership(store.getPendingPromptSubmissions().find(r=>r.requestId===unknown.requestId)),'unconfirmed');
 assert.equal(mutations,0);assert.ok(reads>=6);
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');await fresh.waitForPromptSubmissionRestore();
 assert.equal(fresh.getPendingPromptSubmissions().length,21);
 assert.equal(fresh.promptSubmissionOwnership(fresh.getPendingPromptSubmissions().find(r=>r.requestId===row.requestId)),'unconfirmed');
 await assert.rejects(fresh.retainPromptSubmission({...next,requestId:crypto.randomUUID()}),/full/);
});
