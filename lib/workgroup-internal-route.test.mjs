import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';

const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url)),'server-only':'next/dist/compiled/server-only/empty.js'},moduleCache:false,interopDefault:true});
const {POST}=await jiti.import('../app/api/agent/[id]/route.ts');
const {POST:postNew}=await jiti.import('../app/api/agent/new/route.ts');
test('raw HTTP cannot invoke internal handoff primitives or create a runtime',async()=>{
 for(const type of ['get_queue_handoff_candidates','recall_queued_for_handoff']){
  const req=new Request('http://127.0.0.1/api/agent/absent',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type,token:'synthetic-token',expectedRequestId:'synthetic-request-id'})});
  const res=await POST(req,{params:Promise.resolve({id:'absent-session'})});
  assert.equal(res.status,403);
  assert.match((await res.json()).error,/requires a coordinator/);
  const newReq=new Request('http://127.0.0.1/api/agent/new',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type,cwd:'/workspace/work'})});
  const newRes=await postNew(newReq);
  assert.equal(newRes.status,403);
  assert.match((await newRes.json()).error,/requires a coordinator/);
 }
});
