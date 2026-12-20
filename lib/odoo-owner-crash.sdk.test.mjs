import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createJiti} from 'jiti';
import {createAssistantMessageEventStream} from '@earendil-works/pi-ai';
import {createAgentSession,DefaultResourceLoader,ModelRuntime,SessionManager,SettingsManager} from '@earendil-works/pi-coding-agent';
import {getOdooLanClient} from './odoo-lan-client.ts';
import {getOdooWakeJournal} from './odoo-lan-wake-journal.ts';

const directory=fs.mkdtempSync('/workspace/work/tmp/odoo-real-crash-sdk-');
const envKeys=['PI_CODING_AGENT_DIR','PI_AGENT_DIR','AGENT_WEB_DATA_DIR','ODOO_LAN_CONFIG_FILE'];
const previous=Object.fromEntries(envKeys.map(key=>[key,process.env[key]]));
for(const key of envKeys.slice(0,3))process.env[key]=directory;
process.env.ODOO_LAN_CONFIG_FILE=path.join(directory,'disabled.json');
fs.writeFileSync(process.env.ODOO_LAN_CONFIG_FILE,JSON.stringify({version:1,enabled:false}));
after(()=>{for(const key of envKeys){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}fs.rmSync(directory,{recursive:true,force:true});});
const jiti=createJiti(import.meta.url,{tsconfigPaths:true});
const {createOdooLanExtension}=await jiti.import('./odoo-lan-extension.ts');
const {createOdooLanDispatcher}=await jiti.import('./odoo-lan-runtime.ts');
const {AgentSessionWrapper}=await jiti.import('./rpc-manager.ts');
const cwd='/workspace/odoo';
const authority=fileURLToPath(new URL('../bin/odoo-addon-lock.py',import.meta.url));
const clientUrl=new URL('./odoo-lan-client.ts',import.meta.url).href;
const journalUrl=new URL('./odoo-lan-wake-journal.ts',import.meta.url).href;
const sdkUrl=new URL('../node_modules/@earendil-works/pi-coding-agent/dist/index.js',import.meta.url).href;
const wait=async predicate=>{const deadline=performance.now()+8000;while(!predicate()&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));assert.ok(predicate(),'isolated crash recovery did not reach its expected checkpoint');};
const persist=manager=>{const file=manager.getSessionFile();fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,[manager.getHeader(),...manager.getEntries()].map(row=>JSON.stringify(row)).join('\n')+'\n');return file;};

function config(instanceId){const file=path.join(directory,instanceId+'.json');fs.writeFileSync(file,JSON.stringify({version:1,enabled:true,role:'authority',instanceId,instanceLabel:instanceId,authorityScript:authority,stateRoot:path.join(directory,'authority')}));return file;}
function crash(code){const result=spawnSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',code],{cwd,env:process.env,encoding:'utf8',timeout:12000});assert.equal(result.status,17,result.stderr);return result.stdout.trim()?JSON.parse(result.stdout.trim()):undefined;}

test('real crashed owner recovers original SDK; crash after ACK still wakes next SDK with an empty queue',async t=>{
 const configA=config('qa-owner'),configB=config('qa-waiter');
 const original=crash(`import {SessionManager} from ${JSON.stringify(sdkUrl)};import {getOdooLanClient} from ${JSON.stringify(clientUrl)};import fs from 'node:fs';import path from 'node:path';
 const manager=SessionManager.create(${JSON.stringify(cwd)},${JSON.stringify(path.join(directory,'sessions'))});manager.appendMessage({role:'user',content:'Complete this isolated authorized task; do not touch real services',timestamp:Date.now()});
 const file=manager.getSessionFile();fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,[manager.getHeader(),...manager.getEntries()].map(row=>JSON.stringify(row)).join('\\n')+'\\n');
 const client=getOdooLanClient({configFile:${JSON.stringify(configA)}});const grant=await client.request({action:'acquire',resource:'qa_real_crash',actor:{sessionId:manager.getSessionId(),sessionName:'崩溃原持有者',ownerPid:process.pid}});
 console.log(JSON.stringify({sessionId:manager.getSessionId(),file,pid:process.pid}));process.exit(17);`);
 const a=getOdooLanClient({configFile:configA,timeoutMs:2500}),b=getOdooLanClient({configFile:configB,timeoutMs:2500});
 const modelsFile=path.join(directory,'models.json');fs.writeFileSync(modelsFile,'{}');
 const runtime=await ModelRuntime.create({authPath:path.join(directory,'auth.json'),modelsPath:modelsFile,allowNetwork:false});
 const model={id:'isolated',name:'isolated',api:'openai-completions',provider:'crash-fixture',baseUrl:'http://127.0.0.1:1',reasoning:false,input:['text'],contextWindow:10000,maxTokens:100,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
 runtime.registerProvider(model.provider,{api:model.api,baseUrl:model.baseUrl,apiKey:'isolated-no-network',models:[model]});
 let turns=0,restoredA=0,restoredB=0;const wrappers=[],sessions=[],dispatchers=[],errors=[];
 runtime.streamSimple=()=>{turns++;const stream=createAssistantMessageEventStream();queueMicrotask(()=>stream.push({type:'done',reason:'stop',message:{role:'assistant',content:[{type:'text',text:'Isolated original task resumed; ownership must be released explicitly.'}],api:model.api,provider:model.provider,model:model.id,timestamp:Date.now(),stopReason:'stop',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}}));return stream;};
 t.after(async()=>{for(const dispatcher of dispatchers)await dispatcher.stop();for(const wrapper of wrappers)await wrapper.shutdown();for(const session of sessions)session.dispose();await a.close();await b.close();});
 const bind=async(client,file)=>{
   const extension=createOdooLanExtension({client,agentDir:directory});const loader=new DefaultResourceLoader({cwd,agentDir:directory,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true,extensionFactories:[pi=>extension.factory(pi)]});await loader.reload();
   const {session}=await createAgentSession({cwd,agentDir:directory,model,modelRuntime:runtime,tools:[],sessionManager:SessionManager.open(file),resourceLoader:loader,settingsManager:SettingsManager.inMemory({compaction:{enabled:false},retry:{enabled:false}})});sessions.push(session);
   const wrapper=new AgentSessionWrapper(session,{suppressCompletionNotifications:true});wrappers.push(wrapper);wrapper.onEvent(event=>{if(event.type==='extension_error')errors.push(event);});wrapper.start();wrapper.beginExtensionBinding();await wrapper.waitUntilReady();return wrapper;
 };
 const waiter=SessionManager.create(cwd,path.join(directory,'sessions'));waiter.appendMessage({role:'user',content:'Continue the separate authorized isolated task after grant',timestamp:Date.now()});const waiterFile=persist(waiter),waiterId=waiter.getSessionId();
 await b.request({action:'acquire',resource:'qa_real_crash',actor:{sessionId:waiterId,sessionName:'后续等待会话',ownerPid:process.pid},resumeTask:'继续已授权的隔离接力任务'});
 const dispatcherA=createOdooLanDispatcher({client:a,ownerRecoveryIdleMs:0,ownerRecoveryRetryMs:60000,getRpcSession:()=>undefined,getInflightLock:()=>undefined,
   resolveSessionPath:async id=>id===original.sessionId?original.file:undefined,startSession:async(id,file)=>{assert.equal(id,original.sessionId);restoredA++;return{session:await bind(a,file)};}});dispatchers.push(dispatcherA);
 await dispatcherA.triggerScan();await wait(()=>turns===1&&sessions[0]&&!sessions[0].isStreaming);
 const held=(await a.status()).resources[0];assert.equal(held.status,'held');assert.equal(held.owner.sessionId,original.sessionId);assert.equal(restoredA,1);
 assert.equal(sessions[0].sessionId,original.sessionId);assert.equal(held.queue.length,1,'owner recovery must not silently release the business lock');
 assert.ok(sessions[0].sessionManager.getBranch().some(row=>row.type==='custom_message'&&row.customType==='odoo_lan:owner_recovery'));
 // Only the original actor explicitly releases after its isolated acceptance checkpoint.
 await a.request({action:'release',resource:'qa_real_crash',actor:{sessionId:original.sessionId,sessionName:'崩溃原持有者',ownerPid:process.pid},token:held.owner.token,generation:held.owner.generation});
 crash(`import {getOdooLanClient} from ${JSON.stringify(clientUrl)};import {getOdooWakeJournal} from ${JSON.stringify(journalUrl)};
 const client=getOdooLanClient({configFile:${JSON.stringify(configB)}});const row=(await client.status()).resources[0];const handoff=row.handoff;
 getOdooWakeJournal().put({...handoff,resource:row.resource});await client.request({action:'ack',resource:row.resource,handoffId:handoff.handoffId,token:handoff.token,generation:handoff.generation,actor:{sessionId:handoff.sessionId,sessionName:'后续等待会话',ownerPid:process.pid}});process.exit(17);`);
 const accepted=(await b.status()).resources[0];assert.equal(accepted.status,'held');assert.equal(accepted.queue.length,0);assert.equal(accepted.owner.sessionId,waiterId);
 assert.equal(getOdooWakeJournal().list('qa-waiter',waiterId).length,1,'crash after ACK retains durable activation intent');
 const dispatcherB=createOdooLanDispatcher({client:b,pollIntervalMs:500,getRpcSession:()=>undefined,getInflightLock:()=>undefined,
   resolveSessionPath:async id=>id===waiterId?waiterFile:undefined,startSession:async(id,file)=>{assert.equal(id,waiterId);restoredB++;return{session:await bind(b,file)};}});dispatchers.push(dispatcherB);dispatcherB.start();
 await wait(()=>turns===2&&sessions[1]&&!sessions[1].isStreaming);await wait(()=>getOdooWakeJournal().list('qa-waiter',waiterId).length===0);
 for(let i=0;i<3;i++)await dispatcherB.triggerScan();assert.equal(turns,2);assert.equal(restoredB,1);assert.equal(sessions[1].sessionId,waiterId);assert.deepEqual(errors,[]);
 assert.equal(sessions[1].sessionManager.getBranch().filter(row=>row.type==='custom_message'&&row.customType==='odoo_lan:handoff_wake').length,1);
 const final=(await b.status()).resources[0].owner;await b.request({action:'release',resource:'qa_real_crash',actor:{sessionId:waiterId,sessionName:'后续等待会话',ownerPid:process.pid},token:final.token,generation:final.generation});
});
