import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJiti} from 'jiti';
const {createPromptDeliveryStore}=await createJiti(import.meta.url).import('./prompt-delivery.ts');
test('only a committed exact original matches its durable request fingerprint',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'awp-original-match-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const store=createPromptDeliveryStore(dir),sid='codex:'+crypto.randomUUID(),id=crypto.randomUUID();
 const original={clientAttemptId:crypto.randomUUID().replaceAll('-',''),message:'合成原文',images:[{data:'eA==',mimeType:'image/png'}],streamingBehavior:'followUp',toolNames:['tool']};
 await store.run(sid,id,{type:'prompt',...original},async()=>({}));
 assert.equal(store.matchesCommittedOriginal(sid,id,original),false,'admission is not completion');
 await store.commit(sid,id,{handled:true,nativeAttemptId:store.nativeAttempt(sid,id),clientAttemptId:original.clientAttemptId});
 assert.equal(store.matchesCommittedOriginal(sid,id,original),true);
 for(const bad of [{...original,message:'其他原文'},{...original,images:[{data:'eQ==',mimeType:'image/png'}]},{...original,streamingBehavior:'steer'},{...original,toolNames:['other']}])assert.equal(store.matchesCommittedOriginal(sid,id,bad),false);
 assert.equal(store.matchesCommittedOriginal('codex:'+crypto.randomUUID(),id,original),false);
 assert.equal(store.matchesCommittedOriginal(sid,crypto.randomUUID(),original),false);
 assert.equal(store.receipt(sid,id).status,'committed','verification leaves the receipt untouched');
 const reopened=createPromptDeliveryStore(dir);assert.equal(reopened.matchesCommittedOriginal(sid,id,original),true,'verification survives server restart');
});

test('durable original identity remains verifiable after recall without rewriting it',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'awp-original-terminal-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const store=createPromptDeliveryStore(dir),sid='codex:'+crypto.randomUUID(),id=crypto.randomUUID();
 const original={clientAttemptId:crypto.randomUUID().replaceAll('-',''),message:'synthetic',images:[{data:'eA==',mimeType:'image/png'}],streamingBehavior:'followUp'};
 await store.run(sid,id,{type:'prompt',...original},async()=>({}));store.recall(sid,id,undefined,store.nativeAttempt(sid,id),original.clientAttemptId);
 assert.equal(store.matchesDurableOriginal(sid,id,original),true);
 assert.equal(store.matchesDurableOriginal(sid,id,{...original,message:'different'}),false);
 assert.equal(store.receipt(sid,id).status,'recalled');
 assert.equal(store.pending(sid)[0].images[0].data,'eA==');
});
