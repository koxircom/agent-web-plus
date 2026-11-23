import test,{after} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createJiti} from 'jiti';
const dir=await mkdtemp(join(tmpdir(),'archive-api-'));const original=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=dir;
const {POST}=await createJiti(import.meta.url,{alias:{'@':'/workspace/work/tmp/awp-archive-store-prototype-20261110/source'},interopDefault:true,moduleCache:false}).import('./route.ts');
after(async()=>{if(original===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=original;await rm(dir,{recursive:true,force:true})});
const file=join(dir,'models.json'),a={id:'synthetic-a',name:'甲',archivedAt:10};
function request(body,origin='http://localhost'){return new Request('http://localhost/api/archive-operations',{method:'POST',headers:{host:'localhost',origin,'content-type':'application/json'},body:JSON.stringify(body)})}
test('API saves intentional operation, rejects conflicting or cross-origin writes',async()=>{
 await writeFile(file,JSON.stringify({providers:{},archivedSessions:[a],archivedRevision:1}));
 let r=await POST(request({operations:[{id:a.id,expected:a,desired:null}]}));assert.equal(r.status,200);assert.deepEqual((JSON.parse(await readFile(file,'utf8'))).archivedSessions,[]);
 r=await POST(request({operations:[{id:a.id,expected:a,desired:{...a,name:'乙'}}]}));assert.equal(r.status,409);assert.deepEqual((JSON.parse(await readFile(file,'utf8'))).archivedSessions,[]);
 r=await POST(request({operations:[{id:a.id,expected:null,desired:a}]},'http://untrusted.test'));assert.equal(r.status,403);assert.deepEqual((JSON.parse(await readFile(file,'utf8'))).archivedSessions,[]);
});
test('legacy PUT cannot overwrite a later archive operation',async()=>{
 const {PUT}=await createJiti(import.meta.url,{alias:{'@':'/workspace/work/tmp/awp-archive-store-prototype-20261110/source'},interopDefault:true,moduleCache:false}).import('../models-config/route.ts');
 const old={providers:{},archivedSessions:[a],archivedRevision:1,pinnedSessions:[]};await writeFile(file,JSON.stringify(old));
 let r=await POST(request({operations:[{id:a.id,expected:a,desired:null}]}));assert.equal(r.status,200);
 const put=new Request('http://localhost/api/models-config',{method:'PUT',headers:{host:'localhost',origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({...old,pinnedSessions:[{id:'synthetic-b'}]})});
 r=await PUT(put);assert.equal(r.status,409);const saved=JSON.parse(await readFile(file,'utf8'));assert.deepEqual(saved.archivedSessions,[]);assert.deepEqual(saved.pinnedSessions,[]);
});
test('legacy explicit revision reset preserves identical archive contents',async()=>{
 const {PUT}=await createJiti(import.meta.url,{alias:{'@':'/workspace/work/tmp/awp-archive-store-prototype-20261110/source'},interopDefault:true,moduleCache:false}).import('../models-config/route.ts');
 const old={providers:{},archivedSessions:[a],archivedRevision:100};await writeFile(file,JSON.stringify(old));
 const put=new Request('http://localhost/api/models-config',{method:'PUT',headers:{host:'localhost',origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({...old,archivedRevision:0})});
 const r=await PUT(put);assert.equal(r.status,200);const saved=JSON.parse(await readFile(file,'utf8'));assert.equal(saved.archivedRevision,0);assert.deepEqual(saved.archivedSessions,[a]);
});
test('oversized streaming body is rejected before full accumulation',async()=>{
 let pulls=0;const stream=new ReadableStream({pull(controller){pulls++;controller.enqueue(new Uint8Array(300000));if(pulls>=10)controller.close()}});
 const req=new Request('http://localhost/api/archive-operations',{method:'POST',headers:{host:'localhost',origin:'http://localhost','content-type':'application/json'},body:stream,duplex:'half'});
 const r=await POST(req);assert.equal(r.status,413);assert(pulls<10,'reader should stop early');
});
