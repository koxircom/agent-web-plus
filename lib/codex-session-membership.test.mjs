import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const { reconcileOmittedCodexSession } = await createJiti(import.meta.url).import('./codex-session-membership.ts');
const id='codex:cc_11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const session={id,cwd:'/demo'}, other={id:'codex:33333333-3333-4333-8333-333333333333'};
test('only authoritative active state retains an omitted open session',async()=>{
 for (const [state,expected] of [['active','active'],['archived','absent'],['missing','absent'],['unknown','unknown']]) {
  const result=await reconcileOmittedCodexSession([other],session,async actual=>({sessionId:actual,membership:state}));
  assert.equal(result.status,expected);assert.deepEqual(result.sessions.map(row=>row.id),state==='active'?[id,other.id]:[other.id]);
 }
});
test('mismatched identity, unavailable authority and unsupported results remain unknown',async()=>{
 for(const query of [async()=>({sessionId:other.id,membership:'active'}),async()=>({sessionId:id,membership:'maybe'}),async()=>{throw new Error('private')},async()=>null]) {
  const result=await reconcileOmittedCodexSession([other],session,query);assert.equal(result.status,'unknown');assert.deepEqual(result.sessions,[other]);
 }
});
test('listed and Pi sessions need no membership request',async()=>{
 let calls=0;const read=async()=>{calls++;throw new Error('unexpected')};
 assert.equal((await reconcileOmittedCodexSession([session],session,read)).status,'listed');
 assert.equal((await reconcileOmittedCodexSession([], {id:'pi-id'},read)).status,'listed');assert.equal(calls,0);
});
