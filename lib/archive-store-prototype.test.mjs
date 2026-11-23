import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJiti} from 'jiti';
const {writeModelsConfig,readModelsConfig,mutateArchivedSessions}=await createJiti(import.meta.url).import('./models-config-store.ts');
const a={id:'synthetic-a',name:'甲',archivedAt:10}, b={id:'synthetic-b',name:'乙',archivedAt:20}, c={id:'synthetic-c',name:'丙',archivedAt:30};
test('archive mutations preserve unrelated concurrent metadata and reject same-record conflicts',t=>{
 const root=mkdtempSync(join(tmpdir(),'awp-archive-store-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const file=join(root,'models.json');
 writeModelsConfig({providers:{},archivedSessions:[a,b],archivedRevision:100,unknown:{kept:true}},file);
 let r=mutateArchivedSessions([{id:a.id,expected:a,desired:null}],file);assert.equal(r.ok,true);
 r=mutateArchivedSessions([{id:c.id,expected:null,desired:c}],file);assert.equal(r.ok,true);
 let x=readModelsConfig(file);assert.deepEqual(x.archivedSessions,[c,b]);assert.deepEqual(x.unknown,{kept:true});assert(x.archivedRevision>100);
 const conflict=mutateArchivedSessions([{id:a.id,expected:a,desired:{...a,name:'新名'}},{id:b.id,expected:b,desired:null}],file);
 assert.equal(conflict.ok,false);assert.deepEqual(conflict.conflicts,[a.id]);x=readModelsConfig(file);assert.deepEqual(x.archivedSessions,[c,b]);
});
test('two processes serialize unrelated archive changes and retain both',async t=>{
 const {fork}=await import('node:child_process');const {fileURLToPath}=await import('node:url');
 const root=mkdtempSync(join(tmpdir(),'awp-archive-parallel-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const file=join(root,'models.json');
 writeModelsConfig({providers:{},archivedSessions:[a,b],archivedRevision:100},file);
 const worker=fileURLToPath(new URL('./archive-store-worker.cjs',import.meta.url));
 const ops=[{id:a.id,expected:a,desired:null},{id:c.id,expected:null,desired:c}];
 const children=ops.map(op=>fork(worker,[file,JSON.stringify(op)],{cwd:'/workspace/work',stdio:['ignore','ignore','ignore','ipc']}));
 t.after(()=>children.forEach(p=>{if(p.exitCode===null)p.kill()}));
 const readMessage=p=>new Promise((resolve,reject)=>{p.once('message',resolve);p.once('error',reject);setTimeout(()=>reject(new Error('worker timeout')),10000).unref()});
 const ready=await Promise.all(children.map(readMessage));assert(ready.every(x=>x.ready));
 const results=children.map(readMessage);children.forEach(p=>p.send('go'));const messages=await Promise.all(results);
 for(let i=0;i<messages.length;i++){const message=messages[i];if(message.error){assert.match(message.error,/LOCK_BUSY/);assert.equal(mutateArchivedSessions([ops[i]],file).ok,true)}else assert.equal(message.result?.ok,true)}
 const x=readModelsConfig(file);assert.deepEqual(x.archivedSessions,[c,b]);
});
test('same item competing across processes cannot silently overwrite the winner',async t=>{
 const {fork}=await import('node:child_process');const {fileURLToPath}=await import('node:url');
 const root=mkdtempSync(join(tmpdir(),'awp-archive-conflict-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const file=join(root,'models.json');
 writeModelsConfig({providers:{},archivedSessions:[a,b],archivedRevision:100},file);
 const worker=fileURLToPath(new URL('./archive-store-worker.cjs',import.meta.url));
 const ops=[{id:a.id,expected:a,desired:null},{id:a.id,expected:a,desired:{...a,name:'新名'}}];
 const children=ops.map(op=>fork(worker,[file,JSON.stringify(op)],{cwd:'/workspace/work',stdio:['ignore','ignore','ignore','ipc']}));
 t.after(()=>children.forEach(p=>{if(p.exitCode===null)p.kill()}));
 const msg=p=>new Promise((resolve,reject)=>{p.once('message',resolve);p.once('error',reject);setTimeout(()=>reject(new Error('worker timeout')),10000).unref()});
 const ready=await Promise.all(children.map(msg));assert(ready.every(x=>x.ready));const result=children.map(msg);children.forEach(p=>p.send('go'));const responses=await Promise.all(result);
 const settled=responses.map((v,i)=>{if(v.error){assert.match(v.error,/LOCK_BUSY/);return mutateArchivedSessions([ops[i]],file)}return v.result});
 assert.equal(settled.filter(v=>v.ok===true).length,1);assert.equal(settled.filter(v=>v.ok===false).length,1);
 const saved=readModelsConfig(file).archivedSessions;assert(saved.some(e=>e.id===b.id));assert(saved.some(e=>e.id===a.id&&e.name==='新名')||!saved.some(e=>e.id===a.id));
});
test('legacy whole-config stale snapshot cannot restore archived entries',t=>{
 const root=mkdtempSync(join(tmpdir(),'awp-archive-legacy-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const file=join(root,'models.json');
 const base={providers:{},archivedSessions:[a],archivedRevision:100,pinnedSessions:[]};writeModelsConfig(base,file);
 assert.equal(mutateArchivedSessions([{id:a.id,expected:a,desired:null}],file).ok,true);
 assert.throws(()=>writeModelsConfig({...base,pinnedSessions:[{id:b.id}]},file,{protectArchive:true}),/归档/);
 const current=readModelsConfig(file);assert.deepEqual(current.archivedSessions,[]);assert.deepEqual(current.pinnedSessions,[]);
});

test('initial-archive-init only accepts empty archive and protects subsequent changes',t=>{
 const root=mkdtempSync(join(tmpdir(),'awp-archive-init-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const file=join(root,'models.json');
 writeModelsConfig({providers:{},unknown:{kept:true}},file);
 assert.throws(()=>writeModelsConfig({providers:{},archivedSessions:[a],archivedRevision:2},file,{protectArchive:true}),/归档/);
 writeModelsConfig({providers:{},archivedSessions:[],archivedRevision:101},file,{protectArchive:true});
 let current=readModelsConfig(file);assert.deepEqual(current.archivedSessions,[]);assert.equal(current.archivedRevision,101);assert.deepEqual(current.unknown,{kept:true});
 assert.equal(mutateArchivedSessions([{id:a.id,expected:null,desired:a}],file).ok,true);
 assert.throws(()=>writeModelsConfig({providers:{},archivedSessions:[],archivedRevision:102},file,{protectArchive:true}),/归档/);
 current=readModelsConfig(file);assert.deepEqual(current.archivedSessions,[a]);
});
