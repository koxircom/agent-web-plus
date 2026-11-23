// Real isolated Pi SDK sessions and queues; no network or production data.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createJiti} from 'jiti';
import sharp from 'sharp';
import {fauxProvider,fauxAssistantMessage,fauxText} from '@earendil-works/pi-ai';
import {createAgentSession,ModelRuntime,SessionManager,SettingsManager,DefaultResourceLoader} from '@earendil-works/pi-coding-agent';
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}};
const waitFor=async fn=>{const end=Date.now()+5000;while(!fn()){if(Date.now()>end)throw Error('bounded commit wait expired');await new Promise(r=>setTimeout(r,10));}};

test('real Pi queued message and image are delivered once to a visible workgroup session',{timeout:25000},async t=>{
 const dir=await mkdtemp('/workspace/work/tmp/workgroup-adapter-');await mkdir(join(dir,'state'));
 const old=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=dir;delete globalThis[Symbol.for('pi-web:durable-prompt-delivery-v1')];
 const wrappers=new Map();t.after(async()=>{for(const w of wrappers.values())w.destroy();if(old===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=old;await rm(dir,{recursive:true,force:true})});
 const j=createJiti(import.meta.url,{tsconfigPaths:true});
 const {AgentSessionWrapper}=await j.import('./rpc-manager.ts');
 const {runPromptDelivery,getPromptReceipt}=await j.import('./prompt-delivery.ts');
 const {createPiHandoffPorts}=await j.import('./workgroup-handoff-adapter.ts');
 const {createWorkgroupHandoffStore}=await j.import('./workgroup-handoff-store.ts');
 const {createHandoffCoordinator}=await j.import('./workgroup-handoff-coordinator.ts');
 const {createStateStore}=await j.import('./enhancement-state-store.cjs');
 const faux=fauxProvider({models:[{id:'fixture'}]});const runtime=await ModelRuntime.create({authPath:join(dir,'auth.json'),modelsPath:null,refreshOnCreate:false});runtime.registerNativeProvider(faux.provider);
 const settings=SettingsManager.inMemory(),cwd='/workspace/work';
 const loader=new DefaultResourceLoader({cwd,agentDir:dir,settingsManager:settings,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});await loader.reload();
 async function makeSession(id){
  const manager=SessionManager.create(cwd,join(dir,'sessions'),id?{id}:undefined);
  const {session}=await createAgentSession({cwd,agentDir:dir,resourceLoader:loader,modelRuntime:runtime,model:faux.getModel('fixture'),tools:[],sessionManager:manager,settingsManager:settings});
  const wrapper=new AgentSessionWrapper(session);wrapper.beginExtensionBinding();await wrapper.waitUntilReady();wrapper.start();wrappers.set(wrapper.sessionId,wrapper);return wrapper;
 }
 const source=await makeSession(),gate=deferred(),entered=deferred(),settled=deferred();t.after(()=>gate.resolve());
 source.inner.subscribe(e=>{if(e.type==='agent_settled')settled.resolve()});
 let calls=0;const stream=source.inner.agent.streamFunction;source.inner.agent.streamFunction=(...args)=>{calls++;return stream(...args)};
 faux.setResponses([async()=>{entered.resolve();await gate.promise;return fauxAssistantMessage([fauxText('主任务结束')])},fauxAssistantMessage([fauxText('被控任务结束')])]);
 const send=(sid,text,behavior,images)=>{const cmd={type:'prompt',requestId:sid,message:text,...(behavior?{streamingBehavior:behavior}:{}),...(images?{images}:{})};return runPromptDelivery(source.sessionId,sid,cmd,()=>source.send(cmd))};
 const first=crypto.randomUUID(),rid=crypto.randomUUID(),image={type:'image',data:(await sharp({create:{width:4,height:4,channels:3,background:'#08aaff'}}).png().toBuffer()).toString('base64'),mimeType:'image/png'};
 await send(first,'主任务正在执行');await entered.promise;await send(rid,'独立工作完整内容','followUp',[image]);
 const deps={getSession:id=>wrappers.get(id),findSessionPath:async()=>null,startSession:async(id,file,workerCwd,opts)=>{assert.equal(file,'');assert.equal(workerCwd,cwd);assert.equal(opts.newSessionId,id);const worker=await makeSession(id);return {session:worker,realSessionId:id}}};
 const ports=createPiHandoffPorts(dir,source,deps),tasks=await ports.list();assert.equal(tasks.length,1);assert.equal(tasks[0].requestId,rid);
 const store=createWorkgroupHandoffStore({agentDir:dir}),coordinator=createHandoffCoordinator(store,ports);
 const input={sourceSessionId:source.sessionId,sourceRequestId:rid,token:tasks[0].token,title:'独立工作'};
 const record=await coordinator.delegate(input);assert.equal(record.state,'delivered');assert.equal(getPromptReceipt(source.sessionId,rid).status,'handoff');
 const child=wrappers.get(record.targetSessionId);assert(child);assert.equal(child.inner.sessionManager.getSessionName(),'独立工作');
 const group=Object.values(createStateStore({agentDir:dir}).read().state.workgroups).find(g=>g.masterSessionId===source.sessionId);assert(group);assert.equal(group.workers.filter(w=>w.sessionId===child.sessionId).length,1);
 await waitFor(()=>getPromptReceipt(child.sessionId,record.targetRequestId).status==='committed');
 const messages=child.inner.sessionManager.getEntries().filter(e=>e.type==='message'&&e.message.role==='user');assert.equal(messages.length,1);assert(messages[0].message.content.some(x=>x.type==='text'&&x.text==='独立工作完整内容'),JSON.stringify(messages[0].message.content));assert(messages[0].message.content.some(x=>x.type==='image'&&x.data===image.data));
 const again=await createHandoffCoordinator(store,ports).delegate(input);assert.equal(again.state,'delivered');assert.equal(child.inner.sessionManager.getEntries().filter(e=>e.type==='message'&&e.message.role==='user').length,1);
 gate.resolve();await settled.promise;assert.equal(calls,1,'original source must not execute delegated queue item');
});
