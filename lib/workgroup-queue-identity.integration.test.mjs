// Actual Pi SDK queue + local faux provider; all sessions/inbox are isolated.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {mkdtemp,rm,rename,readFile,writeFile,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {createJiti} from 'jiti';
import {fauxProvider,fauxAssistantMessage,fauxText} from '@earendil-works/pi-ai';
import {createAgentSession,ModelRuntime,SessionManager,SettingsManager,DefaultResourceLoader} from '@earendil-works/pi-coding-agent';
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}};
const waitFor=async fn=>{const end=Date.now()+3000;while(!fn()){if(Date.now()>end)throw Error('bounded receipt wait expired');await new Promise(r=>setTimeout(r,5));}};

test('guarded handoff parks only the exact queued request and retains full image bytes', {timeout:15000},async t=>{
 const dir=await mkdtemp('/workspace/work/tmp/workgroup-queue-');const old=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=dir;delete globalThis[Symbol.for('pi-web:durable-prompt-delivery-v1')];
 t.after(async()=>{if(old===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=old;await rm(dir,{recursive:true,force:true})});
 const j=createJiti(import.meta.url,{tsconfigPaths:true});
 const {runPromptDelivery,getPromptReceipt,createPromptDeliveryStore}=await j.import('./prompt-delivery.ts');
 const mutex=await j.import('./agent-state-mutex.cjs');
 const {AgentSessionWrapper}=await j.import('./rpc-manager.ts');
 const faux=fauxProvider({models:[{id:'fixture'}]});const runtime=await ModelRuntime.create({authPath:join(dir,'auth.json'),modelsPath:null,refreshOnCreate:false});runtime.registerNativeProvider(faux.provider);
 const settingsManager=SettingsManager.inMemory(),cwd='/workspace/work';
 const loader=new DefaultResourceLoader({cwd,agentDir:dir,settingsManager,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});await loader.reload();
 const manager=SessionManager.create(cwd,join(dir,'sessions'));
 const {session}=await createAgentSession({cwd,agentDir:dir,resourceLoader:loader,modelRuntime:runtime,model:faux.getModel('fixture'),tools:[],sessionManager:manager,settingsManager});
 const wrapper=new AgentSessionWrapper(session);wrapper.beginExtensionBinding();await wrapper.waitUntilReady();wrapper.start();t.after(()=>wrapper.destroy());
 const gate=deferred(),entered=deferred(),settled=deferred();t.after(()=>gate.resolve());session.subscribe(e=>{if(e.type==='agent_settled')settled.resolve()});
 let calls=0;const stream=session.agent.streamFunction;session.agent.streamFunction=(...a)=>{calls++;return stream(...a)};
 faux.setResponses([async()=>{entered.resolve();await gate.promise;return fauxAssistantMessage([fauxText('first done')])},fauxAssistantMessage([fauxText('remaining done')])]);
 const send=(requestId,message,streamingBehavior,images)=>{const cmd={type:'prompt',requestId,message,...(streamingBehavior?{streamingBehavior}:{}),...(images?{images}:{})};return runPromptDelivery(session.sessionId,requestId,cmd,()=>wrapper.send(cmd))};
 const first=crypto.randomUUID(),a=crypto.randomUUID(),b=crypto.randomUUID(),steer=crypto.randomUUID();
 const png={type:'image',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5K0AAAAASUVORK5CYII=',mimeType:'image/png'};
 await send(first,'initial running');await entered.promise;await send(a,'same text','followUp',[png]);await send(b,'same text','followUp',[png,png]);await send(steer,'steering cannot be delegated','steer');
 const before=await wrapper.send({type:'get_queue_handoff_candidates'});assert.equal(before.followUp.length,2);assert.deepEqual(before.followUp.map(x=>x.requestId),[a,b]);
 assert.equal(before.steering[0].requestId,steer);
 const sessionDir=join(dir,'state','prompt-deliveries-v1',crypto.createHash('sha256').update(session.sessionId).digest('hex')),held=mutex.tryAcquireLockSync(sessionDir);assert(held);
 try{await assert.rejects(wrapper.send({type:'delete_queued_message',token:before.followUp[0].token}),/LOCK_BUSY/)}finally{mutex.releaseLockSync(held)}
 assert.deepEqual((await wrapper.send({type:'get_queue_handoff_candidates'})).followUp.map(x=>x.requestId),[a,b],'busy store must fail before mutating the real SDK queue');
 const lostIdentity=wrapper.inner.agent.followUpQueue.messages.find(message=>wrapper.promptReceiptMessages.get(message)===a);assert(lostIdentity);wrapper.promptReceiptMessages.delete(lostIdentity);
 try{await assert.rejects(wrapper.send({type:'delete_queued_message',token:before.followUp[0].token}),/identity is unavailable/)}finally{wrapper.promptReceiptMessages.set(lostIdentity,a)}
 assert.deepEqual((await wrapper.send({type:'get_queue_handoff_candidates'})).followUp.map(x=>x.requestId),[a,b],'unknown identity must preserve the SDK queue');
 const originalFile=join(sessionDir,crypto.createHash('sha256').update(a).digest('hex')+'.json'),savedBytes=await readFile(originalFile);const damaged=JSON.parse(savedBytes);damaged.command.images[0].data='different synthetic image';await writeFile(originalFile,JSON.stringify(damaged));
 try{await assert.rejects(wrapper.send({type:'recall_queued_message',token:before.followUp[0].token}),/payload does not match/)}finally{await writeFile(originalFile,savedBytes)}
 assert.deepEqual((await wrapper.send({type:'get_queue_handoff_candidates'})).followUp.map(x=>x.requestId),[a,b],'mismatched image must preserve the SDK queue');
 await assert.rejects(wrapper.send({type:'recall_queued_for_handoff',token:before.steering[0].token,expectedRequestId:steer}),/Only follow-up/);
 assert.equal(getPromptReceipt(session.sessionId,steer).status,'accepted');
 await wrapper.send({type:'delete_queued_message',token:before.steering[0].token});
 await assert.rejects(wrapper.send({type:'recall_queued_for_handoff',token:before.followUp[0].token,expectedRequestId:b}),/do not match/);
 assert.equal((await wrapper.send({type:'get_queue_handoff_candidates'})).followUp.length,2);assert.equal(getPromptReceipt(session.sessionId,a).status,'accepted');
 const parked=await wrapper.send({type:'recall_queued_for_handoff',token:before.followUp[1].token,expectedRequestId:b});
 assert.equal(parked.requestId,b);assert.deepEqual(parked.handoffPromptRequestIds,[b]);assert.equal(parked.recalledPromptRequestIds,undefined);assert.equal(parked.images.length,2);assert.equal(parked.images[0].data,png.data);
 const reopened=createPromptDeliveryStore(dir);assert.equal(reopened.pending(session.sessionId).some(x=>x.requestId===b),false);
 const saved=reopened.handoffPayload(session.sessionId,b,{message:'same text',images:[png,png]});assert.equal(saved.message,'same text');assert.deepEqual(saved.images,[png,png].map(({data,mimeType})=>({data,mimeType})));
 await assert.rejects(wrapper.send({type:'recall_queued_for_handoff',token:before.followUp[1].token,expectedRequestId:b}),/no longer in queue/);
 const left=await wrapper.send({type:'get_queue_handoff_candidates'});assert.deepEqual(left.followUp.map(x=>x.requestId),[a]);assert.equal(calls,1);
 gate.resolve();await settled.promise;await waitFor(()=>getPromptReceipt(session.sessionId,a).status==='committed');assert.equal(calls,2,'only the still-queued request executes');assert.equal(reopened.receipt(session.sessionId,b).status,'handoff');
});

test('unavailable receipt store fails before SDK removal and keeps original intact', {timeout:15000},async t=>{
 const dir=await mkdtemp('/workspace/work/tmp/workgroup-queue-fault-');const old=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=dir;delete globalThis[Symbol.for('pi-web:durable-prompt-delivery-v1')];
 t.after(async()=>{if(old===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=old;await rm(dir,{recursive:true,force:true})});
 const j=createJiti(import.meta.url,{tsconfigPaths:true});
 const {runPromptDelivery,getPromptReceipt,createPromptDeliveryStore}=await j.import('./prompt-delivery.ts');const {AgentSessionWrapper}=await j.import('./rpc-manager.ts');
 const faux=fauxProvider({models:[{id:'fixture'}]});const runtime=await ModelRuntime.create({authPath:join(dir,'auth.json'),modelsPath:null,refreshOnCreate:false});runtime.registerNativeProvider(faux.provider);
 const settingsManager=SettingsManager.inMemory(),cwd='/workspace/work';const loader=new DefaultResourceLoader({cwd,agentDir:dir,settingsManager,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});await loader.reload();
 const manager=SessionManager.create(cwd,join(dir,'sessions'));const {session}=await createAgentSession({cwd,agentDir:dir,resourceLoader:loader,modelRuntime:runtime,model:faux.getModel('fixture'),tools:[],sessionManager:manager,settingsManager});
 const wrapper=new AgentSessionWrapper(session);wrapper.beginExtensionBinding();await wrapper.waitUntilReady();wrapper.start();t.after(()=>wrapper.destroy());
 const gate=deferred(),entered=deferred(),settled=deferred();t.after(()=>gate.resolve());session.subscribe(e=>{if(e.type==='agent_settled')settled.resolve()});let calls=0;const stream=session.agent.streamFunction;session.agent.streamFunction=(...args)=>{calls++;return stream(...args)};
 faux.setResponses([async()=>{entered.resolve();await gate.promise;return fauxAssistantMessage([fauxText('first done')])}]);
 const send=(requestId,message,streamingBehavior,images)=>{const cmd={type:'prompt',requestId,message,...(streamingBehavior?{streamingBehavior}:{}),...(images?{images}:{})};return runPromptDelivery(session.sessionId,requestId,cmd,()=>wrapper.send(cmd))};
 const first=crypto.randomUUID(),queued=crypto.randomUUID(),png={type:'image',data:'aGVsbG8=',mimeType:'image/png'};
 await send(first,'first running');await entered.promise;await send(queued,'must remain recoverable','followUp',[png]);
 const candidate=(await wrapper.send({type:'get_queue_handoff_candidates'})).followUp[0];assert.equal(candidate.requestId,queued);
 const hash=s=>crypto.createHash('sha256').update(s).digest('hex');const inboxDir=join(dir,'state','prompt-deliveries-v1',hash(session.sessionId)),held=inboxDir+'-test-held';
 // Replace only this test's inbox directory with a regular file, preserving all bytes.
 await rename(inboxDir,held);await writeFile(inboxDir,'fixture EEXIST');
 try { await assert.rejects(wrapper.send({type:'recall_queued_for_handoff',token:candidate.token,expectedRequestId:queued})); }
 finally {await unlink(inboxDir);await rename(held,inboxDir)}
 assert.equal(calls,1,'failure must never trigger peer or model dispatch');assert.equal(wrapper.isPromptRequestActive(queued),true,'failed authority read must not remove SDK queue item');
 assert.equal((await wrapper.send({type:'get_queue_handoff_candidates'})).followUp[0].requestId,queued);
 const fresh=createPromptDeliveryStore(dir);assert.equal(fresh.receipt(session.sessionId,queued).status,'accepted');
 const saved=fresh.pending(session.sessionId).find(x=>x.requestId===queued);assert.equal(saved.message,'must remain recoverable');assert.deepEqual(saved.images,[png]);
 const remaining=(await wrapper.send({type:'get_queue_handoff_candidates'})).followUp[0];await wrapper.send({type:'delete_queued_message',token:remaining.token});
 gate.resolve();await settled.promise;await waitFor(()=>getPromptReceipt(session.sessionId,first).status==='committed');
});
