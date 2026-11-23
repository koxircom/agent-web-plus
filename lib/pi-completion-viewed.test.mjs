import assert from 'node:assert/strict';import test from 'node:test';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createJiti} from 'jiti';
test('Pi viewed route marks only the exact persisted run',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'pi-review-route-'));const old=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=dir;
 t.after(async()=>{if(old===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=old;await rm(dir,{recursive:true,force:true});});
 const j=createJiti(import.meta.url,{alias:{'@':process.cwd(),'server-only':'next/dist/compiled/server-only/empty.js'}});
 const store=await j.import('./pi-completion-review-store.ts');const {POST}=await j.import('../app/api/session-completions/viewed/route.ts');
 const sessionId='pi-fixture-session',run='01901234-5678-7000-8000-000000000011';
 store.recordPiRunStarted(sessionId,run,1);await store.recordPiRunSettled(sessionId,run,1,'pending','stop');
 const invoke=turnIds=>POST(new Request('http://localhost/api/session-completions/viewed',{method:'POST',headers:{Host:'localhost','Content-Type':'application/json'},body:JSON.stringify({sessionId,turnIds})}));
 let result=await invoke(['01901234-5678-7000-8000-000000000099']);assert.equal(result.status,409);
 assert.equal(store.getPiCompletionReviewSnapshot().sessions.length,1);
 result=await invoke([run]);assert.equal(result.status,200);assert.deepEqual(store.getPiCompletionReviewSnapshot().sessions,[]);
});
