import test,{after} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';import {join} from 'node:path';import {createJiti} from 'jiti';
const dir=mkdtempSync(join(process.cwd(),'tmp/archive-fence-api-'));const original=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=dir;
const {POST,GET}=await createJiti(import.meta.url,{alias:{'@':process.cwd()},interopDefault:true,moduleCache:false}).import('./route.ts');
const originalGate=process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED;
const originalAllowed=process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ID,originalAt=process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ARCHIVED_AT;
after(()=>{if(original===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=original;if(originalGate===undefined)delete process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED;else process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED=originalGate;if(originalAllowed===undefined)delete process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ID;else process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ID=originalAllowed;if(originalAt===undefined)delete process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ARCHIVED_AT;else process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ARCHIVED_AT=originalAt;rmSync(dir,{recursive:true,force:true})});
const file=join(dir,'models.json');const request=(body,origin='http://localhost')=>new Request('http://localhost/api/archive-intent-fence',{method:'POST',headers:{host:'localhost',origin,'content-type':'application/json'},body:JSON.stringify(body)});
test('fence API validates trust and creates an idempotent durable target fence',async()=>{
 writeFileSync(file,JSON.stringify({providers:{},archivedSessions:[],archivedRevision:3}));
 assert.equal((await POST(request({id:'target',archivedAt:123},'http://bad.test'))).status,403);
 delete process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED;
 const capability=(id,at)=>new Request(`http://localhost/api/archive-intent-fence?id=${id}&archivedAt=${at}`,{headers:{host:'localhost',origin:'http://localhost'}});
 let available=await GET(capability('target',123));assert.deepEqual(await available.json(),{available:false});assert.equal(available.headers.get('cache-control'),'no-store');
 assert.equal((await POST(request({id:'target',archivedAt:123}))).status,503);
 process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED='1';
 assert.equal((await POST(request({id:'target',archivedAt:123}))).status,403);
 process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ID='target';process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ARCHIVED_AT='123';
 available=await GET(capability('other',123));assert.deepEqual(await available.json(),{available:false});
 available=await GET(capability('target',124));assert.deepEqual(await available.json(),{available:false});
 available=await GET(capability('target',123));assert.deepEqual(await available.json(),{available:true});
 assert.equal((await POST(request({id:'target',archivedAt:0}))).status,403);
 assert.equal((await POST(request({id:'other',archivedAt:123}))).status,403);
 for(let i=0;i<2;i++){const r=await POST(request({id:'target',archivedAt:123}));assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,id:'target',archivedAt:123,current:null,revision:3})}
 assert.deepEqual(JSON.parse(readFileSync(join(dir,'archive-intent-fences-v1.json'))),{version:1,fences:[{id:'target',archivedAt:123}]});
});
