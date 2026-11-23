import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createWorkgroupHandoffStore } from './workgroup-handoff-store.ts';
import { createHandoffCoordinator } from './workgroup-handoff-coordinator.ts';

const src='11111111-1111-4111-8111-111111111111',rid='22222222-2222-4222-8222-222222222222',token='synthetic-queue-token';
const input={sourceSessionId:src,sourceRequestId:rid,token,title:'独立任务'};
const original={text:'合成请求全文',images:[{mimeType:'image/png',data:Buffer.from('synthetic-image').toString('base64')}]};
function fixture(t, overrides={}){
 const dir=fs.mkdtempSync('/workspace/work/tmp/workgroup-coordinator-');fs.chmodSync(dir,0o700);fs.mkdirSync(path.join(dir,'state'),{mode:0o700});t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const store=createWorkgroupHandoffStore({agentDir:dir}),state={queued:true,prepare:0,park:0,deliver:0,received:null};
 const ports={
  async readCandidate(s,r,k){assert.equal(s,src);assert.equal(r,rid);assert.equal(k,token);assert(state.queued);return structuredClone(original)},
  async prepareWorker(){state.prepare++},
  async parkCandidate(s,r,k){assert.equal(s,src);assert.equal(r,rid);assert.equal(k,token);assert(state.queued);state.park++;state.queued=false},
  async verifyParked(){return !state.queued},
  async deliver(record,payload){state.deliver++;state.received=structuredClone(payload);assert.notEqual(record.targetRequestId,record.sourceRequestId)},
  async verifyDelivered(){return 'accepted'},
  ...overrides,
 };
 return {dir,store,state,ports,controller:createHandoffCoordinator(store,ports)};
}

test('exact queued text and images are parked before one delivery and remain idempotent across controller restart',async t=>{
 const f=fixture(t);const row=await f.controller.delegate(input);assert.equal(row.state,'delivered');assert.equal(f.state.queued,false);assert.deepEqual(f.state.received,original);assert.deepEqual([f.state.prepare,f.state.park,f.state.deliver],[1,1,1]);
 const again=await createHandoffCoordinator(createWorkgroupHandoffStore({agentDir:f.dir}),f.ports).delegate(input);assert.equal(again.state,'delivered');assert.deepEqual([f.state.prepare,f.state.park,f.state.deliver],[1,1,1]);
});

test('two coordinators cannot both claim the same source request',async t=>{
 let unblock,entered;const gate=new Promise(r=>{unblock=r}),ready=new Promise(r=>{entered=r});let f;
 f=fixture(t,{async prepareWorker(){f.state.prepare++;entered();await gate}});
 const a=f.controller.delegate(input);await ready;const b=await createHandoffCoordinator(createWorkgroupHandoffStore({agentDir:f.dir}),f.ports).delegate(input);assert.equal(b.state,'parking');assert.equal(f.state.queued,true);unblock();assert.equal((await a).state,'delivered');assert.deepEqual([f.state.prepare,f.state.park,f.state.deliver],[1,1,1]);
});

test('worker creation failure leaves original queued and never sends',async t=>{
 let f;f=fixture(t,{async prepareWorker(){f.state.prepare++;throw Error('unavailable')}});const row=await f.controller.delegate(input);assert.equal(row.state,'needs_review');assert.equal(f.state.queued,true);assert.equal(f.state.park,0);assert.equal(f.state.deliver,0);
});

test('missing authoritative source proof cannot deliver, even after queue removal',async t=>{
 const f=fixture(t,{async verifyParked(){return false}});const row=await f.controller.delegate(input);assert.equal(row.state,'needs_review');assert.equal(f.state.queued,false);assert.equal(f.state.deliver,0);assert.deepEqual(f.store.readPayload(row.operationId),original);
});

test('lost delivery result is retained for review and never resent on restart',async t=>{
 let f;f=fixture(t,{async deliver(record,payload){f.state.deliver++;f.state.received=structuredClone(payload);throw Error('reply lost')}});const row=await f.controller.delegate(input);assert.equal(row.state,'needs_review');assert.equal(row.reviewFrom,'delivering');assert.equal(f.state.deliver,1);const retry=await createHandoffCoordinator(createWorkgroupHandoffStore({agentDir:f.dir}),f.ports).delegate(input);assert.equal(retry.state,'needs_review');assert.equal(f.state.deliver,1);assert.deepEqual(f.store.readPayload(row.operationId),original);
});

test('changed token or request identity is rejected before creating a worker',async t=>{
 const f=fixture(t);await assert.rejects(f.controller.delegate({...input,token:'wrong-token'}));assert.equal(f.state.prepare,0);assert.equal(f.state.queued,true);assert.deepEqual(f.store.listHandoffs(),[]);
});

test('separate processes contend for one durable handoff without duplicating queue removal or target delivery',async t=>{
 const {spawn}=await import('node:child_process'),{pathToFileURL}=await import('node:url');const f=fixture(t);const worker=path.join(f.dir,'race.mjs'),source=pathToFileURL(path.join(process.cwd(),'lib/workgroup-handoff-coordinator.ts')).href,store=pathToFileURL(path.join(process.cwd(),'lib/workgroup-handoff-store.ts')).href;fs.writeFileSync(path.join(f.dir,'queued'),'present');
 const script=`import fs from 'node:fs';import path from 'node:path';import {createHandoffCoordinator} from ${JSON.stringify(source)};import {createWorkgroupHandoffStore} from ${JSON.stringify(store)};const dir=process.argv[2],write=n=>fs.appendFileSync(path.join(dir,n),'1\\n');const ports={async readCandidate(){return ${JSON.stringify(original)}},async prepareWorker(){write('prepare');await new Promise(r=>setTimeout(r,150))},async parkCandidate(){write('park');fs.unlinkSync(path.join(dir,'queued'))},async verifyParked(){return !fs.existsSync(path.join(dir,'queued'))},async deliver(){write('deliver')},async verifyDelivered(){return 'accepted'}};try{const r=await createHandoffCoordinator(createWorkgroupHandoffStore({agentDir:dir}),ports).delegate(${JSON.stringify(input)});console.log(r.state)}catch(e){console.log(e.code||'failed')}`;
 fs.writeFileSync(worker,script);const run=()=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,['--experimental-strip-types',worker,f.dir],{cwd:process.cwd(),stdio:['ignore','pipe','pipe']}),chunks=[];p.stdout.on('data',x=>chunks.push(x));p.on('error',reject);p.on('exit',code=>code===0?resolve(Buffer.concat(chunks).toString().trim()):reject(Error('child exit '+code)))});
 const result=await Promise.all([run(),run()]);assert(result.includes('delivered'));for(const name of ['prepare','park','deliver'])assert.equal(fs.readFileSync(path.join(f.dir,name),'utf8').trim().split('\n').length,1,name);assert.equal(fs.existsSync(path.join(f.dir,'queued')),false);
});
