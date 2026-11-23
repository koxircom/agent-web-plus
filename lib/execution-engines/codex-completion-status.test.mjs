import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const { readCodexCompletionRows } = await createJiti(import.meta.url).import('./codex-completion-status.ts');
const ready = sessions => ({version:1,available:true,sessions});

test('all batches are scheduled and source identity is preserved', async () => {
  const ids=Array.from({length:205},(_,i)=>`thread-${i}`), calls=[];
  const out=await readCodexCompletionRows('cc-source',ids,async (source,part)=>{calls.push([source,part.length]);return ready([{sessionId:part[0],pendingTurnIds:['turn']}]);});
  assert.deepEqual(calls.map(x=>x[1]),[100,100,5]);assert(calls.every(x=>x[0]==='cc-source'));
  assert.equal(out.available,true);assert.equal(out.sessions.length,3);
});
test('unknown and malformed batches are never treated as complete', async () => {
  const ids=Array.from({length:101},(_,i)=>`thread-${i}`);let calls=0;
  const out=await readCodexCompletionRows('legacy',ids,async (_s,part)=>{calls++;return part.length===1?{version:1,available:false,sessions:[]}:ready([])});
  assert.equal(calls,2);assert.deepEqual(out,{version:1,available:false,sessions:[]});
  for (const rows of [[{sessionId:'other',pendingTurnIds:['x']}],[{sessionId:'thread-0',pendingTurnIds:['x','x']}],[{sessionId:'thread-0',pendingTurnIds:[]}]]) {
    assert.equal((await readCodexCompletionRows('legacy',['thread-0'],async()=>ready(rows))).available,false);
  }
});
test('empty catalog still starts activation and reader failure stays unknown',async()=>{
  let calls=0;const out=await readCodexCompletionRows('legacy',[],async(_s,ids)=>{calls++;assert.deepEqual(ids,[]);return ready([])});
  assert.equal(calls,1);assert.equal(out.available,true);
  assert.equal((await readCodexCompletionRows('legacy',['a'],async()=>{throw Error('offline')})).available,false);
});
test('unobservable threads remain explicit while known completions are retained',async()=>{
 const out=await readCodexCompletionRows('legacy',['a','b'],async()=>({version:1,available:true,sessions:[{sessionId:'a',pendingTurnIds:['turn']}],unknownThreads:['b']}));
 assert.deepEqual(out,{version:1,available:true,sessions:[{sessionId:'a',pendingTurnIds:['turn']}],unknownThreads:['b']});
 for(const unknownThreads of [['outside'],['b','b'],'invalid']){
  const invalid=await readCodexCompletionRows('legacy',['a','b'],async()=>({version:1,available:true,sessions:[],unknownThreads}));
  assert.equal(invalid.available,false);
 }
});
