import test from 'node:test';import assert from 'node:assert/strict';import {createJiti} from 'jiti';
const {sessionCompletionView,markSessionCompletionsViewed}=await createJiti(import.meta.url).import('./session-completion-view.ts');
const envelope=()=>({engine:'codex',observedAt:100,payload:{completionReview:{version:1,available:true,sourceRevision:4,sessions:[{sessionId:'codex:one',pendingTurnIds:['turn-1']}]}}});
test('view action requires fresh exact source and pending identities',()=>{
 assert.deepEqual(sessionCompletionView(envelope(),'codex','codex:one',200),{turnIds:['turn-1'],sourceRevision:4});
 assert.equal(sessionCompletionView(envelope(),'pi','codex:one',200),null);
 assert.equal(sessionCompletionView(envelope(),'codex','codex:other',200),null);
 assert.deepEqual(sessionCompletionView(envelope(),'codex','codex:one',29000),{turnIds:['turn-1'],sourceRevision:4});
 assert.equal(sessionCompletionView(envelope(),'codex','codex:one',30100),null);
 let e=envelope();delete e.payload.completionReview.sourceRevision;assert.equal(sessionCompletionView(e,'codex','codex:one',200),null);
 e=envelope();e.payload.completionReview.available=false;assert.equal(sessionCompletionView(e,'codex','codex:one',200),null);
 e=envelope();e.payload.completionReview.sessions[0].pendingTurnIds=['same','same'];assert.equal(sessionCompletionView(e,'codex','codex:one',200),null);
});
test('view action posts only exact selected identities and does not replay failure',async()=>{
 const previous=globalThis.fetch;let calls=0;
 try{
  globalThis.fetch=async(url,opts)=>{calls++;assert.equal(url,'/api/session-completions/viewed');assert.deepEqual(JSON.parse(opts.body),{sessionId:'codex:one',turnIds:['turn-1'],sourceRevision:4});return new Response(JSON.stringify({ok:true}),{status:200});};
  await markSessionCompletionsViewed('codex:one',{turnIds:['turn-1'],sourceRevision:4});assert.equal(calls,1);
  globalThis.fetch=async()=>{calls++;throw Error('offline')};await assert.rejects(markSessionCompletionsViewed('codex:one',{turnIds:['turn-1'],sourceRevision:4}));assert.equal(calls,2);
 }finally{globalThis.fetch=previous;}
});
