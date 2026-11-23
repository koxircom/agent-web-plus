import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {createJiti} from 'jiti';
const j=createJiti(import.meta.url),{ensureWorkgroupAssignment}=await j.import('./workgroup-assignment.ts');
test('workgroup allocation is durable, idempotent, and forbids a worker becoming a master',async t=>{
 const agentDir=mkdtempSync('/workspace/work/tmp/wg-assign-');t.after(()=>rmSync(agentDir,{recursive:true,force:true}));
 const masterSessionId='11111111-1111-4111-8111-111111111111',a='22222222-2222-4222-8222-222222222222',b='33333333-3333-4333-8333-333333333333';
 const first=await ensureWorkgroupAssignment({agentDir,masterSessionId,workerSessionId:a});assert.deepEqual(first,{groupCode:'A',workerIndex:1});
 assert.deepEqual(await ensureWorkgroupAssignment({agentDir,masterSessionId,workerSessionId:a}),first);
 const second=await ensureWorkgroupAssignment({agentDir,masterSessionId,workerSessionId:b});assert.deepEqual(second,{groupCode:'A',workerIndex:2});
 await assert.rejects(ensureWorkgroupAssignment({agentDir,masterSessionId:a,workerSessionId:'44444444-4444-4444-8444-444444444444'}),e=>e.code==='MASTER_IS_WORKER');
});
