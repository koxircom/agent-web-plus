import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
function route(path, failure) {
 const source=readFileSync(new URL('../'+path,import.meta.url),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};const require=id=>{
  if(id==='next/server') return {NextResponse:{json:(...args)=>Response.json(...args)}};
  if(id==='node:crypto') return {randomUUID:()=> 'synthetic-id'};
  if(id.endsWith('/execution-engine-settings')) return {isCodexSessionId:id=>id.startsWith('codex:')};
  if(id.endsWith('/execution-engines/codex-engine')) return {getCodexRuntime:async()=>{throw failure}};
  if(id.endsWith('/notice-recovery')) return {noticeRecoveryFromError:()=>null};
  if(id.endsWith('/prompt-delivery')) return {isPromptCoordinationUncertain:()=>false,validPromptRequestId:()=>false};
  if(id.endsWith('/connection-diagnostics-server'))return {withConnectionDiagnostics:(_req,cb)=>cb()};
  return {};
 };
 vm.runInNewContext(code,{exports,require,Response,Request,URL,Error,Promise});return exports;
}
const context={params:Promise.resolve({id:'codex:01901234-5678-7000-8000-000000000001'})};
function paused(){return Object.assign(new Error('Synthetic safety pause'),{code:'codex_safety_paused',dispatched:false,retryable:false})}
async function check(response){assert.equal(response.status,409);assert.deepEqual(await response.json(),{error:'Synthetic safety pause',code:'codex_safety_paused',dispatched:false,retryable:false})}
test('state and extension UI state propagate only safety pause as structured 409',async()=>{
 const api=route('app/api/sessions/[id]/state/route.ts',paused());
 await check(await api.GET(new Request('http://fixture/state'),context));
 await check(await api.GET(new Request('http://fixture/state?extensionUi=1'),context));
});
test('queue read POST propagates safety pause instead of generic 500',async()=>{
 const api=route('app/api/agent/[id]/route.ts',paused());
 await check(await api.POST(new Request('http://fixture/agent',{method:'POST',body:JSON.stringify({type:'get_queue_actions'})}),context));
});
test('unrelated state errors still throw and unrelated agent errors retain 500',async()=>{
 const failure=new Error('other failure');
 await assert.rejects(route('app/api/sessions/[id]/state/route.ts',failure).GET(new Request('http://fixture/state'),context),/other failure/);
 const api=route('app/api/agent/[id]/route.ts',failure);
 const response=await api.POST(new Request('http://fixture/agent',{method:'POST',body:JSON.stringify({type:'get_queue_actions'})}),context);
 assert.equal(response.status,500);assert.equal((await response.json()).error,'other failure');
});
