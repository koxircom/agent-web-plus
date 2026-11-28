import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
const {hasExactPersistedUserEvidence,deliveryObservationKey,sameRetainedOriginal}=await createJiti(import.meta.url).import('./codex-persisted-delivery.ts');
const {verifyPersistedPromptOriginal}=await createJiti(import.meta.url).import('./prompt-delivery-proof-client.ts');
test('only the exact native submission id and persisted-user proof certify delivery',()=>{
 assert.equal(hasExactPersistedUserEvidence({id:'id-1',persistedUserConfirmed:true},'id-1'),true);
 for(const value of [null,{}, {id:'id-2',persistedUserConfirmed:true}, {id:'id-1',deliveryConfirmed:true,nativeQueueConfirmed:true}, {id:'id-1',persistedUserConfirmed:'true'}]) assert.equal(hasExactPersistedUserEvidence(value,'id-1'),false);
});
test('observation identity is scoped to session and request',()=>{
 assert.notEqual(deliveryObservationKey('session-a','id'),deliveryObservationKey('session-b','id'));
 assert.notEqual(deliveryObservationKey('session-a','id'),deliveryObservationKey('session-a','other'));
});
test('late proof cannot suppress a different retained text or attachment with the same request id',()=>{
 const row={sessionId:'s',requestId:'r',createdAt:1,message:'one',images:[{data:'a',mimeType:'image/png'}]};
 assert.equal(sameRetainedOriginal(structuredClone(row),row),true);
 for(const changed of [{...row,message:'two'},{...row,images:[{data:'b',mimeType:'image/png'}]},{...row,createdAt:2},{...row,sessionId:'other'},{...row,status:'recalled'},{...row,status:'staged'}]) assert.equal(sameRetainedOriginal(row,changed),false);
});

test('exact confirmed delivery can match recalled rows but never staged or changed originals',()=>{
 const row={sessionId:'s',requestId:'r',createdAt:1,message:'x',status:'recalled',images:[{data:'a',mimeType:'image/png'}]};
 assert.equal(sameRetainedOriginal(structuredClone(row),row,true),true);
 assert.equal(sameRetainedOriginal(row,{...row,status:'staged'},true),false);
 assert.equal(sameRetainedOriginal(row,{...row,images:[{data:'b',mimeType:'image/png'}]},true),false);
});

test('a delivery proof cannot be reused across Codex client attempt generations',()=>{
 const row={sessionId:'codex:s',requestId:'reused',clientAttemptId:'a'.repeat(32),createdAt:1,message:'same original',status:'accepted'};
 assert.equal(sameRetainedOriginal(structuredClone(row),row),true);
 assert.equal(sameRetainedOriginal(row,{...row,clientAttemptId:'b'.repeat(32)}),false);
 assert.equal(sameRetainedOriginal(row,{sessionId:row.sessionId,requestId:row.requestId,createdAt:1,message:row.message,status:'accepted'}),false);
 const legacy={sessionId:'codex:s',requestId:'legacy',createdAt:1,message:'old original',status:'accepted'};
 assert.equal(sameRetainedOriginal(legacy,legacy),true,'a previously verified unchanged legacy backup remains displayable');
});

test('Codex native-original verification retains existing legacy content proof while binding new attempts',async t=>{
 const old=globalThis.fetch;t.after(()=>globalThis.fetch=old);let calls=0,original;
 globalThis.fetch=async(_url,init)=>{calls++;original=JSON.parse(init.body).original;return Response.json({verified:true});};
 const row={sessionId:'codex:verify',requestId:'r',clientAttemptId:'c'.repeat(32),message:'synthetic original',createdAt:1};
 assert.equal(await verifyPersistedPromptOriginal(row),true);assert.equal(original.clientAttemptId,row.clientAttemptId);assert.equal(calls,1);
 assert.equal(await verifyPersistedPromptOriginal({...row,clientAttemptId:undefined}),true);assert.equal(calls,2);assert.equal(original.clientAttemptId,undefined);
});
test('late native echo can bind to the exact optimistic attempt after local receipt release', async()=>{
 const {matchesClientPromptAttempt}=await createJiti(import.meta.url).import('./codex-persisted-delivery.ts');const token='a'.repeat(32),other='b'.repeat(32),sid='codex:owner',rid='same';const optimistic={sessionId:sid,requestId:rid,clientAttemptId:token};
 assert.equal(matchesClientPromptAttempt(sid,rid,token,[],optimistic),true);assert.equal(matchesClientPromptAttempt(sid,rid,other,[],optimistic),false);assert.equal(matchesClientPromptAttempt('codex:foreign',rid,token,[],optimistic),false);assert.equal(matchesClientPromptAttempt(sid,rid,token,[{sessionId:sid,requestId:rid,clientAttemptId:other}],optimistic),false);assert.equal(matchesClientPromptAttempt(sid,rid,other,[{sessionId:sid,requestId:rid,clientAttemptId:other}],optimistic),true);
});
