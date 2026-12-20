import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {createJiti} from 'jiti';
const {writeModelsConfig,readModelsConfig,mutateArchivedSessions,fenceUncertainArchiveIntent}=await createJiti(import.meta.url).import('./models-config-store.ts');
const mutex=createRequire(import.meta.url)('./agent-state-mutex.cjs');
const a={id:'synthetic-a',name:'A',cwd:'/a',archivedAt:123};
test('fencing blocks a late old request and permits unrelated archives',t=>{
 const root=mkdtempSync(join(process.cwd(),'tmp/archive-fence-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const file=join(root,'models.json');
 writeModelsConfig({providers:{},archivedSessions:[],archivedRevision:1},file);
 const receipt=fenceUncertainArchiveIntent(a.id,a.archivedAt,file);assert.equal(receipt.current,null);
 const original={id:a.id,expected:null,desired:a};
 // A separate SDK writer may rewrite models.json without preserving unknown keys.
 writeFileSync(file,JSON.stringify({providers:{},archivedSessions:[],archivedRevision:1}));
 assert.equal(mutateArchivedSessions([original],file).ok,false);
 assert.equal(mutateArchivedSessions([{...original,desired:{...a,name:'Changed name'}}],file).ok,false);
 assert.equal(mutateArchivedSessions([original,{id:'synthetic-b',expected:null,desired:{...a,id:'synthetic-b'}}],file).ok,false);
 assert.deepEqual(readModelsConfig(file).archivedSessions,[]);
 assert.equal(mutateArchivedSessions([{id:'synthetic-b',expected:null,desired:{...a,id:'synthetic-b'}}],file).ok,true);
 assert.equal(mutateArchivedSessions([{id:a.id,expected:null,desired:{...a,archivedAt:124}}],file).ok,true);
 writeModelsConfig(readModelsConfig(file),file,{protectArchive:true});
 assert.equal(mutateArchivedSessions([{id:a.id,expected:{...a,archivedAt:124},desired:null}],file).ok,true);
 assert.equal(mutateArchivedSessions([original],file).ok,false);
 const saved=readModelsConfig(file);assert(saved.archivedSessions.some(x=>x.id==='synthetic-b'));assert(!saved.archivedSessions.some(x=>x.id===a.id));
 assert.equal(Object.hasOwn(saved,'archiveIntentFences'),false);
 assert.equal(statSync(join(root,'archive-intent-fences-v1.json')).mode & 0o777,0o600);
 const script=`const {createJiti}=require('jiti');(async()=>{const m=await createJiti(process.cwd()+'/worker.cjs').import('./lib/models-config-store.ts');console.log(JSON.stringify(m.mutateArchivedSessions([JSON.parse(process.argv[2])],process.argv[1])))})().catch(e=>{console.error(e);process.exit(1)})`;
 const child=spawnSync(process.execPath,['-e',script,file,JSON.stringify(original)],{cwd:process.cwd(),encoding:'utf8'});
 assert.equal(child.status,0,child.stderr);assert.equal(JSON.parse(child.stdout).ok,false);
});
test('corrupt fence file fails closed and does not change archive history',t=>{
 const root=mkdtempSync(join(process.cwd(),'tmp/archive-fence-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const file=join(root,'models.json');
 writeModelsConfig({providers:{},archivedSessions:[],archivedRevision:1},file);fenceUncertainArchiveIntent(a.id,a.archivedAt,file);
 writeFileSync(join(root,'archive-intent-fences-v1.json'),'{broken');const before=readFileSync(file,'utf8');
 assert.throws(()=>mutateArchivedSessions([{id:a.id,expected:null,desired:a}],file),/栅栏/);assert.equal(readFileSync(file,'utf8'),before);
});
test('fence and archive mutation both use the same agent state lock',t=>{
 const root=mkdtempSync(join(process.cwd(),'tmp/archive-fence-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const file=join(root,'models.json');
 writeModelsConfig({providers:{},archivedSessions:[],archivedRevision:1},file);const held=mutex.tryAcquireLockSync(root);assert(held);
 try{assert.throws(()=>fenceUncertainArchiveIntent(a.id,a.archivedAt,file),/LOCK_BUSY/);assert.throws(()=>mutateArchivedSessions([{id:a.id,expected:null,desired:a}],file),/LOCK_BUSY/)}finally{mutex.releaseLockSync(held)}
 assert.equal(fenceUncertainArchiveIntent(a.id,a.archivedAt,file).current,null);
});
test('fence atomically observes already-applied old request and does not undo it',t=>{
 const root=mkdtempSync(join(process.cwd(),'tmp/archive-fence-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const file=join(root,'models.json');
 writeModelsConfig({providers:{},archivedSessions:[],archivedRevision:1},file);
 assert.equal(mutateArchivedSessions([{id:a.id,expected:null,desired:a}],file).ok,true);
 assert.deepEqual(fenceUncertainArchiveIntent(a.id,a.archivedAt,file).current,a);
 assert.equal(mutateArchivedSessions([{id:a.id,expected:a,desired:null}],file).ok,true);
 assert.equal(mutateArchivedSessions([{id:a.id,expected:null,desired:a}],file).ok,false);
});
