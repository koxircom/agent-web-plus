import { resolveExecutionEngine } from "./execution-engine-context.ts";
import { authorizeRpcCommand } from "./rpc/rpc-command-policy.ts";
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createJiti} from 'jiti';
const {createPromptDeliveryStore,validPromptRequestId,isPromptCoordinationUncertain}=await createJiti(import.meta.url).import('./prompt-delivery.ts');
import {stripTypeScriptTypes} from 'node:module';
const source=readFileSync(new URL('../app/api/agent/new/route.ts',import.meta.url),'utf8').replace(/^import[\s\S]*?from\s+["'][^"']+["'];\r?\n/gm,'').replace(/^import\s+["'][^"']+["'];\r?\n/gm,'').replace('export async function POST','async function POST').replace('await (await import("@/lib/execution-engines/codex-engine")).createCodexSession', 'await createCodexFixture');
class CodexBridgeError extends Error { constructor(message,status,code) { super(message);this.status=status;this.code=code; } }
function harness(t,defaultEngine="pi",codexError=null,lockError=null){
 const root=mkdtempSync(join(tmpdir(),'new-prompt-route-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const store=createPromptDeliveryStore(root);
 const calls=[];const created=[];let release;
 const ready=new Promise(r=>release=r);
 const session={inner:{model:{id:'fixture',provider:'fixture'},agent:{state:{thinkingLevel:'high'}}},send:async c=>{calls.push(c.type);if(c.type==='prompt')assert.equal(store.receipt('real',c.requestId).status,'pending');await ready;return {model:session.inner.model,thinkingLevel:'high'};}};
 const POST=vm.runInNewContext(stripTypeScriptTypes(source)+'\nPOST',{CodexBridgeError,resolveExecutionEngine,authorizeRpcCommand,RangeError,readExecutionEngineSettings:async()=>({defaultEngine}),Response:{json:body=>({body,status:200})},createCodexFixture:async(cwd,command)=>{if(codexError)throw codexError;created.push({engine:"codex",cwd,command});return {sessionId:"codex:fixture"};},NextResponse:{json:(body,options)=>({body,status:options?.status??200})},existsSync:()=>true,randomUUID,validPromptRequestId,isPromptCoordinationUncertain,runPromptDelivery:lockError?()=>Promise.reject(lockError):store.run,getPromptReceipt:store.receipt,allowFileRoot:()=>{},resolveRequestWebUser:()=>null,isCwdAllowedForUser:()=>true,isModelAllowedByPermissions:()=>true,READ_ONLY_AGENT_TOOLS:[],WRITE_AGENT_TOOLS:new Set(),resolveEffectiveUserPermissionsForUser:async()=>null,recordSessionOwner:()=>{},invalidateSessionListCache:()=>{},startRpcSession:async(...args)=>{created.push({engine:'pi',args});return {session,realSessionId:'real'};},Error,Set,String});
 return {POST,calls,release,created};
}
test('ensure_session returns identity and initial model without waiting for extension-bound get_state',async(t)=>{
 const h=harness(t);const result=await h.POST({json:async()=>({cwd:'/fixture',type:'ensure_session'})});
 assert.equal(result.body.sessionId,'real');assert.deepEqual(JSON.parse(JSON.stringify(result.body.model)),{provider:'fixture',modelId:'fixture'});assert.equal(result.body.thinkingLevel,'high');assert.deepEqual(h.calls,[]);
});
test('a direct first prompt still waits for readiness and dispatches once',async(t)=>{
 const h=harness(t);let settled=false;const request=h.POST({json:async()=>({cwd:'/fixture',type:'prompt',message:'hello'})}).then(r=>{settled=true;return r;});
 await new Promise(r=>setImmediate(r));assert.equal(settled,false);assert.deepEqual(h.calls,['get_state']);h.release();const result=await request;assert.equal(result.body.success,true);assert.ok(validPromptRequestId(result.body.requestId));assert.equal(result.body.receipt.status,'accepted');assert.deepEqual(h.calls,['get_state','prompt']);
});
test('new-session lock uncertainty is not reported as rejection or accepted fact',async t=>{
 const h=harness(t,'pi',null,Object.assign(new Error('busy'),{code:'LOCK_BUSY'}));h.release();const r=await h.POST({json:async()=>({cwd:'/fixture',type:'prompt',message:'hello'})});assert.equal(r.status,500);assert.equal(r.body.code,'prompt_uncertain');assert.equal('accepted' in r.body,false);assert.deepEqual(h.calls,['get_state']);
});
test('invalid initial model is rejected before runtime creation',async(t)=>{
 const h=harness(t);const result=await h.POST({json:async()=>({cwd:'/fixture',type:'ensure_session',provider:'fixture'})});assert.equal(result.status,500);assert.deepEqual(h.calls,[]);
});

test('an invalid prompt identity is rejected before creating or dispatching a session',async(t)=>{
 const h=harness(t);const result=await h.POST({json:async()=>({cwd:'/fixture',type:'prompt',message:'hello',requestId:'bad'})});assert.equal(result.body.code,'prompt_rejected');assert.equal(result.body.accepted,false);assert.deepEqual(h.calls,[]);
});

test('an explicit Pi new request stays Pi when the shared default is Codex',async(t)=>{
 const h=harness(t,'codex');const result=await h.POST({json:async()=>({cwd:'/fixture',engine:'pi',type:'ensure_session'})});
 assert.equal(result.body.sessionId,'real');assert.equal(h.created[0].engine,'pi');
});
test('an explicit Codex new request stays Codex when the shared default is Pi',async(t)=>{
 const h=harness(t,'pi');const result=await h.POST({json:async()=>({cwd:'/fixture',engine:'codex',type:'ensure_session'})});
 assert.equal(result.body.sessionId,'codex:fixture');assert.equal(h.created[0].engine,'codex');assert.equal(h.created[0].command.engine,undefined);
});

test('invalid engine rejects before creating either runtime',async(t)=>{
 const h=harness(t,'codex');const result=await h.POST({json:async()=>({cwd:'/fixture',engine:'other',type:'ensure_session'})});assert.equal(result.status,400);assert.equal(h.created.length,0);
});

test('Codex creation preserves a native rejection and does not present it as an internal failure',async t=>{
 const reason='Windows 桌面基础接入尚不支持此操作，请在 Codex 桌面处理；没有启动替代执行端。';
 const h=harness(t,'codex',new CodexBridgeError(reason,400,'submission_rejected'));
 const result=await h.POST({json:async()=>({cwd:'D:\\CODEX',engine:'codex',type:'ensure_session'})});
 assert.equal(result.status,400);assert.equal(result.body.error,reason);assert.equal(result.body.code,'submission_rejected');assert.deepEqual(h.calls,[]);
});
test('Codex creation preserves an unavailable connector status without replay',async t=>{
 const h=harness(t,'codex',new CodexBridgeError('执行端暂时不可达',502,'codex_connection_required'));
 const result=await h.POST({json:async()=>({cwd:'/fixture',engine:'codex',type:'ensure_session'})});
 assert.equal(result.status,502);assert.equal(result.body.code,'codex_connection_required');assert.equal(h.created.length,0);
});
