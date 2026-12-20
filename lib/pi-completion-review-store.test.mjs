import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm,readFile,writeFile,stat,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createJiti} from 'jiti';
const j=createJiti(import.meta.url,{alias:{'server-only':'next/dist/compiled/server-only/empty.js'}});
const {createPiCompletionReviewStore}=await j.import('./pi-completion-review-store.ts');
const {ProjectStatusLedger}=await j.import('./project-status-ledger.ts');
const a='01901234-5678-7000-8000-000000000001',b='01901234-5678-7000-8000-000000000002';
const r1='01901234-5678-7000-8000-000000000011',r2='01901234-5678-7000-8000-000000000012',r3='01901234-5678-7000-8000-000000000013';
async function fixture(t){const dir=await mkdtemp(join(tmpdir(),'pi-review-fixture-'));t.after(()=>rm(dir,{recursive:true,force:true}));return {dir,store:createPiCompletionReviewStore(dir)};}

test('finished pending remains visible while a separate verified run is active',async t=>{
 const {dir,store}=await fixture(t);store.recordStartedRun(a,r1,1);await store.settleRun(a,r1,1,'pending','stop');store.recordStartedRun(b,r2,2);
 assert.deepEqual(store.snapshot(),{version:1,available:true,sessions:[{sessionId:a,pendingTurnIds:[r1]}],unknownSessionIds:[b]},'orphan run remains unknown without hiding confirmed completions');
 assert.deepEqual(store.snapshot([{sessionId:b,runId:r2}]),{version:1,available:true,sessions:[{sessionId:a,pendingTurnIds:[r1]}]});
 assert.deepEqual(store.snapshot([{sessionId:a,runId:r2}]),{version:1,available:true,sessions:[{sessionId:a,pendingTurnIds:[r1]}],unknownSessionIds:[b]},'running identity is bound to session');
 assert.deepEqual(createPiCompletionReviewStore(dir).snapshot(),{version:1,available:true,sessions:[{sessionId:a,pendingTurnIds:[r1]}],unknownSessionIds:[b]},'restart does not infer stale running as complete');
 await store.settleRun(b,r2,2,'stopped','aborted');assert.equal(store.snapshot().available,true);
});
test('mark viewed affects exact runs and never erases a newer completion',async t=>{
 const {store}=await fixture(t);store.recordStartedRun(a,r1,1);await store.settleRun(a,r1,1,'pending','stop');
 store.recordStartedRun(a,r2,2);await store.settleRun(a,r2,2,'pending','stop');
 await store.markViewed(a,[r1]);await store.markViewed(a,[r1]);
 assert.deepEqual(store.snapshot().sessions,[{sessionId:a,pendingTurnIds:[r2]}]);
 await assert.rejects(store.markViewed(a,[r2,r3]));
 assert.deepEqual(store.snapshot().sessions,[{sessionId:a,pendingTurnIds:[r2]}]);
});
test('failures and interruptions are not counted as completed',async t=>{
 const {store}=await fixture(t);
 for(const [id,state,reason] of [[r1,'failed','error'],[r2,'stopped','aborted'],[r3,'suppressed','stop']]){
  store.recordStartedRun(a,id,1);await store.settleRun(a,id,1,state,reason);
 }
 assert.deepEqual(store.snapshot(),{version:1,available:true,sessions:[]});
});
test('known live runs require both matching ledger identity and running list',()=>{
 const ledger=new ProjectStatusLedger();ledger.begin(a,r1);
 assert.deepEqual(ledger.knownRunning([a]),[{sessionId:a,runId:r1}]);
 assert.deepEqual(ledger.knownRunning([b]),[]);
 ledger.finish(a,'stop',false,r1);assert.deepEqual(ledger.knownRunning([a]),[]);
});


test('same session preserves known completion while an orphan run remains unknown',async t=>{
 const {store}=await fixture(t);store.recordStartedRun(a,r1,1);await store.settleRun(a,r1,1,'pending','stop');store.recordStartedRun(a,r2,2);
 assert.deepEqual(store.snapshot(),{version:1,available:true,sessions:[{sessionId:a,pendingTurnIds:[r1]}],unknownSessionIds:[a]});
 await store.markViewed(a,[r1]);assert.deepEqual(store.snapshot(),{version:1,available:true,sessions:[],unknownSessionIds:[a]});
});

test('tampered receipt identity is not attributed to an unrelated session',async t=>{
 const {dir,store}=await fixture(t);store.recordStartedRun(a,r1,1);await store.settleRun(a,r1,1,'pending','stop');
 const hash=createHash('sha256').update(a).digest('hex');const path=join(dir,'state','pi-completion-review-v1',hash,'run-'+r1+'.json');
 const row=JSON.parse(await readFile(path,'utf8'));row.sessionId=b;await writeFile(path,JSON.stringify(row));
 assert.equal(store.snapshot().available,false);
});

test('snapshot performs zero disk lock mutations on state and session directories',async t=>{
 const {dir,store}=await fixture(t);store.recordStartedRun(a,r1,1);await store.settleRun(a,r1,1,'pending','stop');
 const stateDir=join(dir,'state');
 const hash=createHash('sha256').update(a).digest('hex');
 const sessDir=join(stateDir,'pi-completion-review-v1',hash);
 const m1=(await stat(stateDir)).mtimeMs;
 const m2=(await stat(sessDir)).mtimeMs;
 await new Promise(r=>setTimeout(r,20));
 for(let i=0;i<20;i++){
  const snap=store.snapshot();
  assert.equal(snap.available,true);
  assert.deepEqual(snap.sessions,[{sessionId:a,pendingTurnIds:[r1]}]);
 }
 assert.equal((await stat(stateDir)).mtimeMs,m1);
 assert.equal((await stat(sessDir)).mtimeMs,m2);
 await assert.rejects(access(join(stateDir,'.agent-state-mutex')));
 await assert.rejects(access(join(sessDir,'.agent-state-mutex')));
});
