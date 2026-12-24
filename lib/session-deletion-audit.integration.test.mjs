import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createJiti} from 'jiti';
const jiti=createJiti(import.meta.url,{alias:{'@':process.cwd(),'server-only':'next/dist/compiled/server-only/empty.js'}});
const {POST}=await jiti.import('../app/api/sessions/batch-delete/route.ts');
const {GET:GET_SESSION,DELETE:DELETE_SESSION}=await jiti.import('../app/api/sessions/[id]/route.ts');
const {GET:GET_AGENT}=await jiti.import('../app/api/agent/[id]/route.ts');
const {findSessionDeletionTombstone}=await jiti.import('./session-deletion-audit.ts');
const {loadUsageDeleteGuard}=await jiti.import('./usage-delete-guard.ts');
const {cacheSessionPath,invalidateSessionListCache}=await jiti.import('./session-reader.ts');
const {resetSessionScanIndexForTests}=await jiti.import('./session-list-scanner.ts');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pi-delete-audit-api-')),dir=path.join(root,'sessions','p');fs.mkdirSync(dir,{recursive:true});
 const before=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=root;resetSessionScanIndexForTests();invalidateSessionListCache();
 const id='audit-target',file=path.join(dir,id+'.jsonl');fs.writeFileSync(file,JSON.stringify({type:'session',version:3,id,cwd:dir,timestamp:'2026-10-14T00:00:00Z'})+'\n');cacheSessionPath(id,file);
 const guard=loadUsageDeleteGuard(),originalSync=guard.sealAndDeleteSync,originalAsync=guard.sealAndDelete;let calls=0;
 const auditFile=path.join(root,'state','session-deletions-v1.jsonl');
 const stubImpl=async(targets,onDeleted)=>{calls++;const plan=JSON.parse(fs.readFileSync(auditFile,'utf8').trim().split('\n')[0]);assert.equal(plan.phase,'planned');for(const[sid,p]of targets){fs.unlinkSync(p);onDeleted?.(sid,p);}return{ok:true,deletedCount:targets.size};};
 guard.sealAndDelete=stubImpl;
 guard.sealAndDeleteSync=(targets,onDeleted)=>{calls++;const plan=JSON.parse(fs.readFileSync(auditFile,'utf8').trim().split('\n')[0]);assert.equal(plan.phase,'planned');for(const[sid,p]of targets){fs.unlinkSync(p);onDeleted?.(sid,p);}return{ok:true,deletedCount:targets.size};};
 t.after(()=>{guard.sealAndDeleteSync=originalSync;guard.sealAndDelete=originalAsync;if(before===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=before;resetSessionScanIndexForTests();invalidateSessionListCache();globalThis.__piSessionPathCache=undefined;globalThis.__piPathToSessionIdCache=undefined;fs.rmSync(root,{recursive:true,force:true});});
 return{root,dir,id,file,auditFile,calls:()=>calls};
}
const request=id=>new Request('http://fixture/api/sessions/batch-delete',{method:'POST',body:JSON.stringify({ids:[id]})});
test('API audit precedes the mutator and completed deletion remains attributable',async t=>{
 const f=fixture(t),response=await POST(request(f.id)),body=await response.json();assert.equal(response.status,200);assert.equal(body.results[0].ok,true);assert.equal(f.calls(),1);assert.equal(fs.existsSync(f.file),false);
 const rows=fs.readFileSync(f.auditFile,'utf8').trim().split('\n').map(JSON.parse);assert.equal(rows.length,2);assert.equal(rows[1].phase,'completed');assert.equal(rows[1].origin,'api-batch');assert.deepEqual(rows[1].deletedIds,[f.id]);
});
test('audit-plan failure prevents every destructive call and preserves original data',async t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.root,'state'),'blocked');const body=await(await POST(request(f.id))).json();assert.equal(body.results[0].ok,false);assert.equal(f.calls(),0);assert.equal(fs.existsSync(f.file),true);
});

test('single delete returns cascaded deletedSessionIds, cleans prompt deliveries, and exposes 410 session_deleted tombstone',async t=>{
 const f=fixture(t);
 const childId='audit-child';
 const childFile=path.join(f.dir,childId+'.jsonl');
 fs.writeFileSync(childFile,
  JSON.stringify({type:'session',version:3,id:childId,cwd:f.dir,timestamp:'2026-10-14T00:00:01Z',parentSession:f.file})+'\n'+
  JSON.stringify({type:'custom',id:'meta-1',parentId:null,timestamp:'2026-10-14T00:00:01Z',customType:'pi-web:subagent',data:{version:1,parentSessionId:f.id,parentSessionPath:f.file,profile:'Explore',description:'child'}})+'\n'
 );
 cacheSessionPath(childId,childFile);
 const hashed=crypto.createHash('sha256').update(f.id).digest('hex');
 const deliveryDir=path.join(f.root,'state','prompt-deliveries-v1',hashed);
 fs.mkdirSync(deliveryDir,{recursive:true});
 fs.writeFileSync(path.join(deliveryDir,'dummy.json'),'{}');
 const legacyDeliveryDir=path.join(f.root,'prompt-delivery',f.id);
 fs.mkdirSync(legacyDeliveryDir,{recursive:true});
 fs.writeFileSync(path.join(legacyDeliveryDir,'dummy.json'),'{}');

 const delRes=await DELETE_SESSION(new Request('http://fixture/api/sessions/'+f.id,{method:'DELETE'}),{params:Promise.resolve({id:f.id})});
 assert.equal(delRes.status,200);
 const delBody=await delRes.json();
 assert.equal(delBody.ok,true);
 assert.deepEqual(new Set(delBody.deletedSessionIds),new Set([f.id,childId]));
 assert.equal(fs.existsSync(deliveryDir),false);
 assert.equal(fs.existsSync(legacyDeliveryDir),false);

 assert.ok(findSessionDeletionTombstone(f.id,f.root));
 assert.ok(findSessionDeletionTombstone(childId,f.root));
 assert.equal(findSessionDeletionTombstone('never-created-id',f.root),null);

 const getDeleted=await GET_SESSION(new Request('http://fixture/api/sessions/'+f.id),{params:Promise.resolve({id:f.id})});
 assert.equal(getDeleted.status,410);
 const deletedJson=await getDeleted.json();
 assert.equal(deletedJson.code,'session_deleted');
 assert.equal(deletedJson.error,'Session deleted');
 assert.ok(typeof deletedJson.deletedAt==='string'&&deletedJson.deletedAt.length>0);

 const getUnknown=await GET_SESSION(new Request('http://fixture/api/sessions/never-created-id'),{params:Promise.resolve({id:'never-created-id'})});
 assert.equal(getUnknown.status,404);

 const getAgentReceipt=await GET_AGENT(new Request('http://fixture/api/agent/'+f.id+'?requestId=1234567890abcdef'),{params:Promise.resolve({id:f.id})});
 assert.equal(getAgentReceipt.status,410);
 const receiptJson=await getAgentReceipt.json();
 assert.equal(receiptJson.code,'session_deleted');
});
