import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJiti } from 'jiti';

test('viewed action is scoped to the captured legacy connection and never replayed',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'codex-review-route-'));const oldDir=process.env.PI_CODING_AGENT_DIR,oldFetch=globalThis.fetch;
 process.env.PI_CODING_AGENT_DIR=dir;
 t.after(async()=>{globalThis.fetch=oldFetch;if(oldDir===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=oldDir;await rm(dir,{recursive:true,force:true});});
 const j=createJiti(import.meta.url,{alias:{'@':process.cwd(),'server-only':'next/dist/compiled/server-only/empty.js'}});
 const settings=await j.import('../execution-engine-settings.ts');
 const {POST}=await j.import('../../app/api/session-completions/viewed/route.ts');
 await settings.saveExecutionEngineSettings({codex:{enabled:true,url:'http://127.0.0.1:19123',username:'fixture',password:'fixture-only'}});
 const registry=await settings.migrateLegacyCodexSettings(0);let calls=0,mode='ok';
 globalThis.fetch=async(url,options)=>{
  if(url.endsWith('/api/login'))return new Response('{}',{headers:{'Set-Cookie':'fixture=owned'}});
  if(url.endsWith('/api/auth'))return Response.json({csrf:'fixture',authenticated:true});
  assert.equal(url,'http://127.0.0.1:19123/api/completion/viewed');
  assert.equal(options.method,'POST');assert.deepEqual(JSON.parse(options.body),{source:'legacy',thread:'01901234-5678-7000-8000-000000000001',turnIds:['turn-1']});
  calls++;if(mode==='offline')throw Error('sensitive internal detail');return Response.json({ok:true});
 };
 const id='codex:01901234-5678-7000-8000-000000000001';
 const invoke=(body,headers={})=>POST(new Request('http://localhost/api/session-completions/viewed',{method:'POST',headers:{Host:'localhost','Content-Type':'application/json',...headers},body:JSON.stringify(body)}));
 let out=await invoke({sessionId:id,turnIds:['turn-1'],sourceRevision:registry.revision});
 assert.equal(out.status,200);assert.equal(calls,1);
 out=await invoke({sessionId:id,turnIds:['turn-1'],sourceRevision:registry.revision+1});assert.equal(out.status,409);assert.equal(calls,1);
 out=await invoke({sessionId:id,turnIds:['turn-1','turn-1'],sourceRevision:registry.revision});assert.equal(out.status,400);assert.equal(calls,1);
 out=await invoke({sessionId:id,turnIds:['turn-1'],sourceRevision:registry.revision},{Origin:'http://attacker.invalid'});assert.equal(out.status,403);assert.equal(calls,1);
 mode='offline';out=await invoke({sessionId:id,turnIds:['turn-1'],sourceRevision:registry.revision});
 assert.equal(out.status,503);assert.equal(calls,2,'uncertain write is not automatically replayed');assert.doesNotMatch(JSON.stringify(await out.json()),/sensitive/);
});

test('named connection marks only its encoded source; stale revision stops dispatch',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'codex-review-named-'));const oldDir=process.env.PI_CODING_AGENT_DIR,oldFetch=globalThis.fetch;
 process.env.PI_CODING_AGENT_DIR=dir;
 t.after(async()=>{globalThis.fetch=oldFetch;if(oldDir===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=oldDir;await rm(dir,{recursive:true,force:true});});
 const j=createJiti(import.meta.url,{alias:{'@':process.cwd(),'server-only':'next/dist/compiled/server-only/empty.js'}});
 const settings=await j.import('../execution-engine-settings.ts');
 const {POST}=await j.import('../../app/api/session-completions/viewed/route.ts');
 await settings.saveExecutionEngineSettings({codex:{enabled:true,url:'http://127.0.0.1:19123',username:'legacy',password:'fixture-only'}});
 let reg=await settings.migrateLegacyCodexSettings(0);
 reg=await settings.createCodexConnectionWithLegacyGuard({name:'fixture WSL',url:'http://127.0.0.1:19124',username:'wsl',password:'fixture-only',enabled:true},reg.revision);
 const source=reg.connections.find(x=>x.id!=='legacy').id;let calls=0;
 globalThis.fetch=async(url,options)=>{
  assert(url.startsWith('http://127.0.0.1:19124/'),'never dispatch to legacy');
  if(url.endsWith('/api/login'))return new Response('{}',{headers:{'Set-Cookie':'fixture=owned'}});
  if(url.endsWith('/api/auth'))return Response.json({csrf:'fixture',authenticated:true});
  assert.equal(url,'http://127.0.0.1:19124/api/completion/viewed');
  assert.equal(JSON.parse(options.body).source,source);calls++;return Response.json({ok:true});
 };
 const sessionId=`codex:${source}:01901234-5678-7000-8000-000000000001`;
 const invoke=revision=>POST(new Request('http://localhost/api/session-completions/viewed',{method:'POST',headers:{Host:'localhost','Content-Type':'application/json'},body:JSON.stringify({sessionId,turnIds:['turn-1'],sourceRevision:revision})}));
 let result=await invoke(reg.revision+1);assert.equal(result.status,409);assert.equal(calls,0);
 result=await invoke(reg.revision);assert.equal(result.status,200);assert.equal(calls,1);
});
