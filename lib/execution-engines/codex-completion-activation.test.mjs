import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJiti} from 'jiti';
const dir=mkdtempSync(join(tmpdir(),'codex-completion-activation-'));
process.env.PI_CODING_AGENT_DIR=dir;
const j=createJiti(import.meta.url,{alias:{'server-only':'next/dist/compiled/server-only/empty.js'}});
const {CodexRuntime}=await j.import('./codex-engine.ts');
test.after(()=>rmSync(dir,{recursive:true,force:true}));
for(const shouldFail of [false,true])test(`prompt activates its source first and remains sendable when activation ${shouldFail?'fails':'succeeds'}`,async()=>{
 const id='codex:'+crypto.randomUUID(),source='cc_'+crypto.randomUUID(),requestId=crypto.randomUUID();
 const meta={id:id.slice(6),cwd:'/fixture',title:'fixture',status:'running',connected:true,sequence:1,submissions:[]};
 const runtime=new CodexRuntime(id,'isolated',{epoch:'e',sequence:1,rows:[],meta},source),calls=[];
 runtime.json=async(path,body,options)=>{
  calls.push({path,body,options});
  if(path==='/api/completion/snapshot'){assert.deepEqual(body,{source,threads:[]});assert.equal(options.timeout,750);if(shouldFail)throw Error('unavailable');return {available:false};}
  assert.match(path,/\/send$/);assert.equal(body.clientRequestId,requestId);return {status:'queued'};
 };
 const result=await runtime.send({type:'prompt',message:'合成消息',requestId,streamingBehavior:'followUp'});
 assert.equal(result.status,'queued');assert.equal(calls.length,2);assert.equal(calls[0].path,'/api/completion/snapshot');
});
