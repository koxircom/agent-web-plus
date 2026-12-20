import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {createJiti} from 'jiti';

const jiti=createJiti(import.meta.url,{alias:{'@':process.cwd()},interopDefault:true,moduleCache:false});
const {POST}=await jiti.import('./route.ts');
const {writeAgentWebSettings}=await jiti.import('../../../lib/browser-tab-title.ts');
const {fenceUncertainArchiveIntent}=await jiti.import('../../../lib/models-config-store.ts');
const mutex=createRequire(import.meta.url)('../../../lib/agent-state-mutex.cjs');
const originalDir=process.env.PI_CODING_AGENT_DIR;
const a={id:'synthetic-a',name:'甲',cwd:'/fixture',archivedAt:123};
const req=(operation,signal)=>new Request('http://localhost/api/archive-operations',{method:'POST',headers:{host:'localhost',origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({operations:[operation]}),...(signal?{signal}:{})});
function setup(t){const dir=mkdtempSync(join(process.cwd(),'tmp/archive-route-contention-'));process.env.PI_CODING_AGENT_DIR=dir;t.after(()=>{if(originalDir===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=originalDir;rmSync(dir,{recursive:true,force:true})});const file=join(dir,'models.json');writeFileSync(file,JSON.stringify({providers:{},archivedSessions:[],archivedRevision:1,marker:'preserve'}));return {dir,file};}

test('one archive request waits for concurrent real title settings write',async t=>{
 const {dir,file}=setup(t);const title=writeAgentWebSettings({title:'fixture title',revision:0},dir);
 const response=await POST(req({id:a.id,expected:null,desired:a}));await title;
 assert.equal(response.status,200);assert.equal((await response.json()).ok,true);
 const model=JSON.parse(readFileSync(file,'utf8'));assert.deepEqual(model.archivedSessions,[a]);assert.equal(model.marker,'preserve');
 assert.equal(JSON.parse(readFileSync(join(dir,'agent-web-settings.json'),'utf8')).title,'fixture title');
});

test('lock timeout returns 503 and cannot write later after release',{timeout:14000},async t=>{
 const {dir,file}=setup(t);let ready,release;const acquired=new Promise(r=>{ready=r}),held=new Promise(r=>{release=r});
 const owner=mutex.withAgentStateLock(dir,async()=>{ready();await held});await acquired;
 try{const before=readFileSync(file,'utf8'),start=performance.now();const response=await POST(req({id:a.id,expected:null,desired:a}));const elapsed=performance.now()-start;
  assert.equal(response.status,503);assert(elapsed>=4500&&elapsed<12000,`bounded wait was ${elapsed} ms`);assert.equal(readFileSync(file,'utf8'),before);
  release();await owner;await new Promise(r=>setImmediate(r));assert.equal(readFileSync(file,'utf8'),before);
 }finally{release();await owner;}
});

test('a waiting archive reads and preserves the latest concurrent configuration',async t=>{
 const {dir,file}=setup(t);let ready,release;const acquired=new Promise(r=>{ready=r}),held=new Promise(r=>{release=r});
 const owner=mutex.withAgentStateLock(dir,async()=>{ready();await held;const data=JSON.parse(readFileSync(file,'utf8'));data.marker='updated-concurrently';writeFileSync(file,JSON.stringify(data))});await acquired;
 try{const pending=POST(req({id:a.id,expected:null,desired:a}));await new Promise(r=>setImmediate(r));release();await owner;
  const response=await pending;assert.equal(response.status,200);const current=JSON.parse(readFileSync(file,'utf8'));
  assert.equal(current.marker,'updated-concurrently');assert.deepEqual(current.archivedSessions,[a]);
 }finally{release();await owner;}
});

test('a fence created while an archive waits is respected under the lock',async t=>{
 const {dir,file}=setup(t);let ready,release;const acquired=new Promise(r=>{ready=r}),held=new Promise(r=>{release=r});
 const owner=mutex.withAgentStateLock(dir,async()=>{ready();await held});await acquired;
 try{const pending=POST(req({id:a.id,expected:null,desired:a}));await new Promise(r=>setImmediate(r));release();await owner;
  fenceUncertainArchiveIntent(a.id,a.archivedAt,file);const response=await pending;
  assert.equal(response.status,409);assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).archivedSessions,[]);
 }finally{release();await owner;}
});

test('client abort while waiting does not establish that the operation was cancelled',async t=>{
 const {dir,file}=setup(t);let ready,release;const acquired=new Promise(r=>{ready=r}),held=new Promise(r=>{release=r});
 const owner=mutex.withAgentStateLock(dir,async()=>{ready();await held});await acquired;
 try{const controller=new AbortController();const pending=POST(req({id:a.id,expected:null,desired:a},controller.signal));
  await new Promise(r=>setTimeout(r,30));controller.abort();release();await owner;
  const response=await pending;assert.equal(response.status,200);assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).archivedSessions,[a]);
 }finally{release();await owner;}
});

test('two competing requests preserve the per-session CAS contract',async t=>{
 const {file}=setup(t);const b={...a,name:'乙',archivedAt:124};
 const [first,second]=await Promise.all([POST(req({id:a.id,expected:null,desired:a})),POST(req({id:a.id,expected:null,desired:b}))]);
 assert.deepEqual([first.status,second.status].sort(),[200,409]);const entries=JSON.parse(readFileSync(file,'utf8')).archivedSessions;assert.equal(entries.length,1);assert([a.archivedAt,b.archivedAt].includes(entries[0].archivedAt));
});

test('a previously fenced old archive remains rejected',async t=>{
 const {dir,file}=setup(t);fenceUncertainArchiveIntent(a.id,a.archivedAt,file);
 const before=readFileSync(file,'utf8');const response=await POST(req({id:a.id,expected:null,desired:a}));
 assert.equal(response.status,409);assert.equal(readFileSync(file,'utf8'),before);
 const f=JSON.parse(readFileSync(join(dir,'archive-intent-fences-v1.json'),'utf8'));assert.deepEqual(f.fences,[{id:a.id,archivedAt:a.archivedAt}]);
});
