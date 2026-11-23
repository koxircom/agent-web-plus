import assert from 'node:assert/strict';import test,{after} from 'node:test';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createJiti} from 'jiti';
const previous=process.env.PI_CODING_AGENT_DIR,dir=await mkdtemp(join(tmpdir(),'pi-review-lifecycle-'));process.env.PI_CODING_AGENT_DIR=dir;
const j=createJiti(import.meta.url,{alias:{'server-only':'next/dist/compiled/server-only/empty.js'}});
const {AgentSessionWrapper}=await j.import('./rpc-manager.ts');const {getPiCompletionReviewSnapshot}=await j.import('./pi-completion-review-store.ts');
after(async()=>{if(previous===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=previous;await rm(dir,{recursive:true,force:true});});
function fixture(id){let listener;const inner={sessionId:id,isStreaming:false,isCompacting:false,isBashRunning:false,
 sessionManager:{getBranch:()=>[],getSessionFile:()=>null},agent:{state:{messages:[]}},
 subscribe(fn){listener=fn;return()=>{}},dispose(){}};
 const wrapper=new AgentSessionWrapper(inner,{chatOnly:true});wrapper.start();return {inner,wrapper,emit:event=>listener(event)};}
async function waitFor(predicate){const end=Date.now()+3000;while(Date.now()<end){const x=predicate();if(x)return x;await new Promise(r=>setTimeout(r,10));}throw Error('completion receipt did not settle');}
test('Pi only records completion after successful end and settled idle',async()=>{
 const {wrapper,emit}=fixture('pi-lifecycle-success');
 try{
  emit({type:'agent_start'});emit({type:'agent_end',messages:[{role:'assistant',stopReason:'stop'}]});
  const unsettled=getPiCompletionReviewSnapshot();assert.equal(unsettled.available,true);assert.ok(unsettled.unknownSessionIds?.includes('pi-lifecycle-success'));assert.equal(unsettled.sessions.some(s=>s.sessionId==='pi-lifecycle-success'),false,'unsettled run is never a completed receipt');
  emit({type:'agent_settled'});
  const state=await waitFor(()=>{const x=getPiCompletionReviewSnapshot();return x.available&&x.sessions.find(s=>s.sessionId==='pi-lifecycle-success')?x:null});
  assert.equal(state.sessions.find(s=>s.sessionId==='pi-lifecycle-success').pendingTurnIds.length,1);
 }finally{wrapper.destroy();}
});
test('Pi error does not create a successful completion',async()=>{
 const {wrapper,emit}=fixture('pi-lifecycle-error');
 try{
  emit({type:'agent_start'});emit({type:'agent_end',messages:[{role:'assistant',stopReason:'error'}]});emit({type:'agent_settled'});
  const state=await waitFor(()=>{const x=getPiCompletionReviewSnapshot();return x.available?x:null});
  assert.equal(state.sessions.some(s=>s.sessionId==='pi-lifecycle-error'),false);
 }finally{wrapper.destroy();}
});
