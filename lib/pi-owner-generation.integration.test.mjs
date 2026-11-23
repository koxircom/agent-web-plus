import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJiti} from 'jiti';
import {fauxProvider,fauxAssistantMessage,fauxText} from '@earendil-works/pi-ai';
import {createAgentSession,ModelRuntime,SessionManager,SettingsManager,DefaultResourceLoader} from '@earendil-works/pi-coding-agent';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
test('real SDK owner generation rejects stale tokens and exact recall retains image without replay',{timeout:20000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'awp-sdk-generation-')),old=process.env.PI_CODING_AGENT_DIR;
 process.env.PI_CODING_AGENT_DIR=dir;delete globalThis[Symbol.for('pi-web:durable-prompt-delivery-v1')];
 const j=createJiti(import.meta.url,{tsconfigPaths:true});
 const {runPromptDelivery,getPromptReceipt,createPromptDeliveryStore}=await j.import('./prompt-delivery.ts');
 const {AgentSessionWrapper}=await j.import('./rpc-manager.ts');
 const faux=fauxProvider({models:[{id:'fixture'}]}),runtime=await ModelRuntime.create({authPath:join(dir,'auth.json'),modelsPath:null,refreshOnCreate:false});runtime.registerNativeProvider(faux.provider);
 const wrappers=[];let calls=0;
 async function bind(manager){
  const settings=SettingsManager.inMemory({compaction:{enabled:false},retry:{enabled:false}});
  const loader=new DefaultResourceLoader({cwd:dir,agentDir:dir,settingsManager:settings,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});await loader.reload();
  const {session}=await createAgentSession({cwd:dir,agentDir:dir,resourceLoader:loader,modelRuntime:runtime,model:faux.getModel('fixture'),tools:[],sessionManager:manager,settingsManager:settings});
  const wrapper=new AgentSessionWrapper(session);wrapper.beginExtensionBinding();await wrapper.waitUntilReady();wrapper.start();wrappers.push(wrapper);
  const stream=session.agent.streamFunction;session.agent.streamFunction=(...args)=>{calls++;return stream(...args)};
  return {session,wrapper};
 }
 const gate=deferred(),entered=deferred(),settled=deferred();
 t.after(async()=>{gate.resolve();for(const w of wrappers)w.destroy();if(old===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=old;await rm(dir,{recursive:true,force:true})});
 const {session,wrapper}=await bind(SessionManager.create(dir,join(dir,'sessions')));
 session.subscribe(e=>{if(e.type==='agent_settled')settled.resolve()});
 faux.setResponses([async()=>{entered.resolve();await gate.promise;return fauxAssistantMessage([fauxText('done')])}]);
 const send=async(w,rid,message,images,streamingBehavior)=>{const cmd={type:'prompt',requestId:rid,message,...(images?{images}:{}),...(streamingBehavior?{streamingBehavior}:{})};return runPromptDelivery(w.sessionId,rid,cmd,()=>w.send(cmd))};
 await send(wrapper,crypto.randomUUID(),'synthetic running');await entered.promise;
 const rid=crypto.randomUUID(),png={type:'image',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5K0AAAAASUVORK5CYII=',mimeType:'image/png'};
 await send(wrapper,rid,'synthetic retained original',[png],'followUp');
 const before=(await wrapper.send({type:'get_queue_handoff_candidates'})).followUp[0];assert.equal(before.requestId,rid);
 // A second real SDK object loaded from the same native session is a new owner
 // generation. It has no authority to recall an old owner's ephemeral token.
 const second=await bind(SessionManager.open(session.sessionFile));
 await assert.rejects(second.wrapper.send({type:'recall_queued_message',token:before.token}),/no longer in queue/);
 assert.equal(getPromptReceipt(session.sessionId,rid).status,'accepted');
 assert.equal(wrapper.isPromptRequestActive(rid),true);
 assert.equal(calls,1);
 const recalled=await wrapper.send({type:'recall_queued_message',token:before.token});
 assert.deepEqual(recalled.recalledPromptRequestIds,[rid]);
 assert.equal(recalled.text,'synthetic retained original');assert.equal(recalled.images[0].data,png.data);
 const fresh=createPromptDeliveryStore(dir),row=fresh.pending(session.sessionId).find(r=>r.requestId===rid);
 assert.equal(row.status,'recalled');assert.equal(row.message,'synthetic retained original');assert.equal(row.images[0].data,png.data);
 await assert.rejects(wrapper.send({type:'recall_queued_message',token:before.token}),/no longer in queue/);
 await send(second.wrapper,rid,'synthetic retained original',[png],'followUp');
 assert.equal(calls,1,'same ID replay must not invoke the new generation');
 assert.equal(second.session.agent.followUpQueue.messages.length,0);
 gate.resolve();await settled.promise;
 assert.equal(calls,1,'recalled queued original must not execute after current turn settles');
 assert.equal(fresh.receipt(session.sessionId,rid).status,'recalled');
});

test('idle disk-ahead eviction must preserve real SDK unconsumed queue ownership',{timeout:15000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'awp-sdk-eviction-')),old=process.env.PI_CODING_AGENT_DIR;
 process.env.PI_CODING_AGENT_DIR=dir;delete globalThis[Symbol.for('pi-web:durable-prompt-delivery-v1')];
 const j=createJiti(import.meta.url,{tsconfigPaths:true});const {runPromptDelivery,createPromptDeliveryStore}=await j.import('./prompt-delivery.ts');const {AgentSessionWrapper}=await j.import('./rpc-manager.ts');
 const faux=fauxProvider({models:[{id:'fixture'}]}),runtime=await ModelRuntime.create({authPath:join(dir,'auth.json'),modelsPath:null,refreshOnCreate:false});runtime.registerNativeProvider(faux.provider);
 const settings=SettingsManager.inMemory({compaction:{enabled:false},retry:{enabled:false}}),loader=new DefaultResourceLoader({cwd:dir,agentDir:dir,settingsManager:settings,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});await loader.reload();
 const manager=SessionManager.create(dir,join(dir,'sessions'));const {session}=await createAgentSession({cwd:dir,agentDir:dir,resourceLoader:loader,modelRuntime:runtime,model:faux.getModel('fixture'),tools:[],sessionManager:manager,settingsManager:settings});
 const wrapper=new AgentSessionWrapper(session);wrapper.beginExtensionBinding();await wrapper.waitUntilReady();wrapper.start();
 t.after(async()=>{wrapper.destroy();if(old===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=old;await rm(dir,{recursive:true,force:true})});
 // The SDK permits idle queues (e.g. a stopped turn). Exercise that real queue,
 // without model requests, external services, or fake queue implementations.
 let calls=0;session.agent.streamFunction=()=>{calls++;throw Error('must not dispatch')};
 const rid=crypto.randomUUID(),message={role:'user',content:[{type:'text',text:'synthetic idle retained'}],timestamp:Date.now()};
 await runPromptDelivery(session.sessionId,rid,{message:'synthetic idle retained',streamingBehavior:'followUp'},async()=>{
  session.agent.followUp(message);session._followUpMessages.push('synthetic idle retained');wrapper.promptReceiptMessages.set(message,rid);wrapper.queuedDeliveries.set(message,'followUp');
 });
 // A different index writes a native informational entry to put disk ahead.
 // Ensure a physical file exists without dispatching a user prompt.
 const {appendFile,mkdir}=await import('node:fs/promises');const {dirname}=await import('node:path');
 await mkdir(dirname(session.sessionFile),{recursive:true});
 await appendFile(session.sessionFile,JSON.stringify({type:'session',version:3,id:session.sessionId,timestamp:new Date().toISOString(),cwd:dir})+'\n'+JSON.stringify({type:'session_info',id:'external-entry',name:'synthetic changed',timestamp:new Date().toISOString()})+'\n');
 assert.equal(wrapper.isRunning(),false);
 assert.equal(wrapper.evictIfDiskAhead(),false,'queued owner is not an empty idle wrapper');
 assert.equal(wrapper.isAlive(),true);assert.equal(session.agent.followUpQueue.messages[0],message);assert.equal(calls,0);
 const saved=createPromptDeliveryStore(dir).pending(session.sessionId)[0];assert.equal(saved.requestId,rid);assert.equal(saved.message,'synthetic idle retained');
 const exact=(await wrapper.send({type:'get_queue_handoff_candidates'})).followUp[0];await wrapper.send({type:'recall_queued_message',token:exact.token});
 assert.equal(wrapper.evictIfDiskAhead(),true,'a genuinely empty owner may still refresh disk-ahead history');
 assert.equal(createPromptDeliveryStore(dir).receipt(session.sessionId,rid).status,'recalled');
});
