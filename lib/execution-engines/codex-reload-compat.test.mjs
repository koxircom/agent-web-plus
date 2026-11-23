import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const j=createJiti(import.meta.url,{alias:{'server-only':'next/dist/compiled/server-only/empty.js'}});
const {CodexRuntime}=await j.import('./codex-engine.ts');
test('Codex reload compatibility returns an explicit no-op without touching the bridge',async()=>{
 const id='codex:00000000-0000-4000-8000-000000000001';const meta={id:id.slice(6),cwd:'/workspace/work',title:'Fixture',status:'idle',sequence:1,submissions:[],composerState:{version:1,mode:'normal',capabilities:{plan:true,goal:true}}};
 const runtime=new CodexRuntime(id,'fixture-identity',{epoch:'e',sequence:1,rows:[],meta});
 let calls=0;runtime.json=async()=>{calls++;throw Error('bridge must not be called')};
 const result=await runtime.send({type:'reload'});
 assert.deepEqual(result,{success:true,reloaded:false});assert.equal(calls,0);assert.equal(runtime.meta.status,'idle');
});
