// Actual startRpcSession, native extension tool, Pi SDK, local fake model only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {createJiti} from 'jiti';
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}};
const waitFor=async fn=>{const end=Date.now()+10000;while(!fn()){if(Date.now()>end)throw Error('bounded wait expired');await new Promise(r=>setTimeout(r,20));}};
test('an existing forged target receipt cannot claim delivery without a real SDK send',{timeout:35000},async t=>{
 const root=fs.mkdtempSync(path.join(process.env.AWP_TEST_PRIVATE_ROOT, 'wg-product-')),agentDir=path.join(root,'agent'),project=path.join(root,'project');fs.mkdirSync(agentDir);fs.mkdirSync(project);
 const previous={agent:process.env.PI_CODING_AGENT_DIR};process.env.PI_CODING_AGENT_DIR=agentDir;delete globalThis[Symbol.for('pi-web:durable-prompt-delivery-v1')];
 const gate=deferred(),entered=deferred();let count=0,source,worker;
 const server=http.createServer((req,res)=>{req.resume();req.on('end',async()=>{if(req.url!=='/v1/chat/completions'){res.writeHead(404).end();return}const n=++count;if(n===1){entered.resolve();await gate.promise}res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});const chunk=(delta,finish_reason=null)=>`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]})}\n\n`;res.write(chunk({role:'assistant',content:n===1?'主任务完成':'被控任务完成'}));res.write(chunk({},'stop'));res.end('data: [DONE]\n\n')})});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
 fs.writeFileSync(path.join(agentDir,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:`http://127.0.0.1:${port}/v1`,api:'openai-completions',apiKey:'fixture-only',models:[{id:'fixture',input:['text','image']}]}}}));fs.writeFileSync(path.join(agentDir,'settings.json'),JSON.stringify({defaultProvider:'fixture',defaultModel:'fixture',defaultThinkingLevel:'off'}));
 const j=createJiti(import.meta.url,{tsconfigPaths:true}),rpc=await j.import('./rpc-manager.ts'),delivery=await j.import('./prompt-delivery.ts'),{createStateStore}=await j.import('./enhancement-state-store.cjs');
 t.after(async()=>{gate.resolve();if(worker)await worker.shutdown().catch(()=>{});if(source)await source.shutdown().catch(()=>{});await new Promise(r=>server.close(r));if(previous.agent===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=previous.agent;fs.rmSync(root,{recursive:true,force:true})});
 const id=crypto.randomUUID();source=(await rpc.startRpcSession(id,'',project,{newSessionId:id})).session;await source.waitUntilReady();assert.equal(source.sessionId,id);
 const runner=source.inner.extensionRunner,tool=runner.getToolDefinition('workgroup_dispatch');assert(tool,'native dispatch tool must be registered by actual session startup');
 const call=async params=>{const id=crypto.randomUUID(),result=await tool.execute(id,params,undefined,undefined,runner.createToolContext(id,undefined));return JSON.parse(result.content.find(x=>x.type==='text').text)};
 const prompt=async(rid,message,behavior,images)=>{const command={type:'prompt',requestId:rid,message,...(behavior?{streamingBehavior:behavior}:{}),...(images?{images}:{})};return delivery.runPromptDelivery(source.sessionId,rid,command,()=>source.send(command))};
 const mainRequestId=crypto.randomUUID();await prompt(mainRequestId,'主任务进行中');await entered.promise;
 const requestId=crypto.randomUUID(),image={type:'image',data:(await sharp({create:{width:4,height:4,channels:3,background:'#ff8800'}}).png().toBuffer()).toString('base64'),mimeType:'image/png'};
 await prompt(requestId,'需要独立处理的任务','followUp',[image]);const tasks=(await call({action:'list'})).tasks;assert.equal(tasks.length,1);assert.equal(tasks[0].requestId,requestId);
 const key=JSON.stringify([source.sessionId,requestId]);const stableUuid=value=>{const hex=crypto.createHash('sha256').update(value).digest('hex').slice(0,32).split('');hex[12]='5';hex[16]=((parseInt(hex[16],16)&3)|8).toString(16);return `${hex.slice(0,8).join('')}-${hex.slice(8,12).join('')}-${hex.slice(12,16).join('')}-${hex.slice(16,20).join('')}-${hex.slice(20).join('')}`};
 const target=stableUuid('workgroup-session:'+key),targetRequestId=stableUuid('workgroup-request:'+key);const forged={type:'prompt',requestId:targetRequestId,message:'需要独立处理的任务',images:[image]};
 await delivery.runPromptDelivery(target,targetRequestId,forged,async()=>null);assert.equal(delivery.getPromptReceipt(target,targetRequestId).status,'accepted');
 const input={action:'delegate',requestId,token:tasks[0].token,title:'隔离被控任务'},result=await call(input);worker=rpc.getRpcSession(result.targetSessionId);assert(worker);assert.equal(result.state,'needs_review','forged receipt must not prove real delivery');assert.equal(worker.inner.sessionManager.getEntries().filter(e=>e.type==='message'&&e.message.role==='user').length,0);assert.equal(count,1);gate.resolve();await waitFor(()=>!source.isRunning()&&delivery.getPromptReceipt(source.sessionId,mainRequestId).status==='committed');return;

 await waitFor(()=>worker.inner.sessionManager.getEntries().some(e=>e.type==='message'&&e.message.role==='user'));
 const messages=worker.inner.sessionManager.getEntries().filter(e=>e.type==='message'&&e.message.role==='user');assert.equal(messages.length,1);assert(messages[0].message.content.some(x=>x.type==='text'&&x.text==='需要独立处理的任务'));assert(messages[0].message.content.some(x=>x.type==='image'&&x.data===image.data));
 assert.equal((await call(input)).state,'delivered');assert.equal(delivery.getPromptReceipt(source.sessionId,requestId).status,'handoff');const groups=Object.values(createStateStore({agentDir}).read().state.workgroups);assert(groups.some(g=>g.masterSessionId===id&&g.workers.some(w=>w.sessionId===worker.sessionId)));
 const {createWorkgroupHandoffStore}=await j.import('./workgroup-handoff-store.ts');const handoff=createWorkgroupHandoffStore({agentDir}).getHandoff(result.operationId);assert(handoff?.targetRequestId);gate.resolve();await waitFor(()=>!source.isRunning()&&!worker.isRunning()&&delivery.getPromptReceipt(source.sessionId,mainRequestId).status==='committed'&&delivery.getPromptReceipt(worker.sessionId,handoff.targetRequestId).status==='committed');assert.equal(count,2,'source and worker each invoke the model exactly once');
});
