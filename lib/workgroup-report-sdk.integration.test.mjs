// Real local Pi SDK, synthetic sessions and local faux models only; no network.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {join} from 'node:path';import {randomUUID} from 'node:crypto';import {createJiti} from 'jiti';
import {fauxProvider,fauxAssistantMessage,fauxText} from '@earendil-works/pi-ai';
import {createAgentSession,ModelRuntime,SessionManager,SettingsManager,DefaultResourceLoader} from '@earendil-works/pi-coding-agent';
const jiti=createJiti(import.meta.url,{tsconfigPaths:true});
const {createStateStore}=await jiti.import('./enhancement-state-store.cjs');
const {createWorkgroupReportExtension,createWorkgroupReportServices}=await jiti.import('./workgroup-report-extension.ts');
const {AgentSessionWrapper}=await jiti.import('./rpc-manager.ts');
const waitFor=async(fn,ms=6000)=>{const end=Date.now()+ms;while(!fn()){if(Date.now()>end)throw Error('bounded report wait expired');await new Promise(r=>setTimeout(r,10));}};
test('real SDK worker settlement notifies the associated real SDK master once with a durable branch entry',{timeout:12000},async t=>{
 const dir=fs.mkdtempSync(join(process.env.AWP_TEST_PRIVATE_ROOT,'report-sdk-'));fs.chmodSync(dir,0o700);fs.mkdirSync(join(dir,'state'));fs.chmodSync(join(dir,'state'),0o700);
 const oldPrivateRoot=process.env.PI_WEB_WORKGROUP_STATE_DIR;process.env.PI_WEB_WORKGROUP_STATE_DIR=join(dir,'private');fs.mkdirSync(process.env.PI_WEB_WORKGROUP_STATE_DIR,{mode:0o700});t.after(()=>{if(oldPrivateRoot===undefined)delete process.env.PI_WEB_WORKGROUP_STATE_DIR;else process.env.PI_WEB_WORKGROUP_STATE_DIR=oldPrivateRoot});
 const parentId=randomUUID(),workerId=randomUUID(),state=createStateStore({agentDir:dir});state.ensureInitializedFromLegacy();state.commitSync([{opId:'master-1',type:'workgroup_master_assign',sessionId:parentId},{opId:'worker-1',type:'workgroup_worker_assign',groupId:'A',sessionId:workerId}]);
 const services=createWorkgroupReportServices(dir),modelRuntime=await ModelRuntime.create({authPath:join(dir,'auth.json'),modelsPath:null,refreshOnCreate:false});const faux=fauxProvider({models:[{id:'report-fixture'}]});modelRuntime.registerNativeProvider(faux.provider);const model=faux.getModel('report-fixture');
 const parentManager=SessionManager.create('/workspace/work',join(dir,'parent-sessions'),{id:parentId});parentManager.appendSessionInfo('主控测试');parentManager.appendMessage({role:'user',content:[{type:'text',text:'等待被控测试回报'}],timestamp:Date.now()});
 const workerManager=SessionManager.create('/workspace/work',join(dir,'worker-sessions'),{id:workerId});workerManager.appendSessionInfo('被控测试');
 const wrappers=[],oldAgentDir=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=dir;t.after(()=>{for(const x of wrappers)x.destroy();if(oldAgentDir===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=oldAgentDir;fs.rmSync(dir,{recursive:true,force:true})});
 async function bind(manager){const settings=SettingsManager.inMemory({compaction:{enabled:false},retry:{enabled:false}}),ext=createWorkgroupReportExtension({agentDir:dir,services});const loader=new DefaultResourceLoader({cwd:'/workspace/work',agentDir:dir,settingsManager:settings,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true,extensionFactories:[pi=>ext.factory(pi)]});await loader.reload();const {session}=await createAgentSession({cwd:'/workspace/work',agentDir:dir,model,modelRuntime,tools:[],sessionManager:manager,resourceLoader:loader,settingsManager:settings});const wrapper=new AgentSessionWrapper(session,{suppressCompletionNotifications:true});wrapper.start();wrapper.beginExtensionBinding();await wrapper.waitUntilReady();wrappers.push(wrapper);return {session,wrapper}}
 const parent=await bind(parentManager),worker=await bind(workerManager);let parentRuns=0,workerRuns=0;parent.session.subscribe(e=>{if(e.type==='agent_start')parentRuns++});worker.session.subscribe(e=>{if(e.type==='agent_start')workerRuns++});
 faux.setResponses([fauxAssistantMessage([fauxText('被控隔离任务已结束。')]),fauxAssistantMessage([fauxText('主控将检查被控证据。')])]);
 await worker.wrapper.send({type:'prompt',requestId:randomUUID(),message:'执行隔离测试任务'});
 await waitFor(()=>services.store.listForMaster(parentId).some(r=>r.status==='delivered'));
 const reports=services.store.listForMaster(parentId);assert.equal(reports.length,1);assert.equal(reports[0].outcome,'settled');assert.equal(reports[0].workerSessionId,workerId);
 const messages=parentManager.getBranch().filter(e=>e.type==='custom_message'&&e.customType==='workgroup:worker_settled');assert.equal(messages.length,1);assert.equal(messages[0].details.reportId,reports[0].reportId);assert.match(messages[0].content,/查看工作会话/);
 assert.equal(workerRuns,1);assert.equal(parentRuns,1);assert.equal(fs.existsSync(parentManager.getSessionFile()),true);
 await services.runtime.drain(parentId);assert.equal(parentManager.getBranch().filter(e=>e.type==='custom_message'&&e.customType==='workgroup:worker_settled').length,1);
 // Exercise the real RPC Stop and fresh-prompt hooks, not only store methods.
 await waitFor(()=>!parent.session.isStreaming);await parent.wrapper.send({type:'abort'});assert.equal(services.store.isMasterPaused(parentId),true);
 faux.setResponses([fauxAssistantMessage([fauxText('第二个隔离工作轮结束')]),fauxAssistantMessage([fauxText('主控继续工作')]),fauxAssistantMessage([fauxText('主控审查新回报')])]);
 await worker.wrapper.send({type:'prompt',requestId:randomUUID(),message:'第二个隔离任务'});
 await waitFor(()=>services.store.listForMaster(parentId).length===2);
 assert.equal(services.store.listForMaster(parentId).filter(r=>r.status==='pending').length,1);assert.equal(parentRuns,1,'stopped master must not be awakened');
 await parent.wrapper.send({type:'prompt',requestId:randomUUID(),message:'主动继续主控工作'});
 await waitFor(()=>services.store.listForMaster(parentId).filter(r=>r.status==='delivered').length===2);
 assert.equal(services.store.isMasterPaused(parentId),false);assert.equal(parentManager.getBranch().filter(e=>e.type==='custom_message'&&e.customType==='workgroup:worker_settled').length,2);
});
