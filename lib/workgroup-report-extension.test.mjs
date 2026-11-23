import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {confirmWorkgroupReportEntry,createWorkgroupReportServices,startWorkgroupReportDispatcher,setRegisteredWorkgroupReportPaused} from './workgroup-report-extension.ts';
import {createStateStore} from './enhancement-state-store.cjs';
const rid='report-123',sid='master-123',entry={id:'entry-123',type:'custom_message',customType:'workgroup:worker_settled',details:{reportId:rid}},record={masterSessionId:sid,reportId:rid};
test('file confirmation requires exact complete JSONL entry and rejects incomplete or wrong identity',async t=>{
 const dir=fs.mkdtempSync('/workspace/work/tmp/report-file-check-');fs.chmodSync(dir,0o700);t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'session.jsonl');
 const ctx={sessionManager:{getSessionId:()=>sid,getSessionFile:()=>file}};
 fs.writeFileSync(file,JSON.stringify(entry)+'\n',{mode:0o600});assert.equal(await confirmWorkgroupReportEntry(ctx,entry,record),true);
 assert.equal(await confirmWorkgroupReportEntry(ctx,entry,{...record,reportId:'other'}),false);
 assert.equal(await confirmWorkgroupReportEntry(ctx,{...entry,id:'other'},record),false);
 fs.writeFileSync(file,JSON.stringify(entry));assert.equal(await confirmWorkgroupReportEntry(ctx,entry,record),false,'no newline means no complete record');
 fs.writeFileSync(file,JSON.stringify({...entry,customType:'other'})+'\n');assert.equal(await confirmWorkgroupReportEntry(ctx,entry,record),false);
});
test('file confirmation rejects symlink rather than certifying a replacement target',async t=>{
 const dir=fs.mkdtempSync('/workspace/work/tmp/report-link-check-');fs.chmodSync(dir,0o700);t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const target=path.join(dir,'actual'),link=path.join(dir,'link');fs.writeFileSync(target,JSON.stringify(entry)+'\n');fs.symlinkSync(target,link);
 const ctx={sessionManager:{getSessionId:()=>sid,getSessionFile:()=>link}};assert.equal(await confirmWorkgroupReportEntry(ctx,entry,record),false);
});
test('offline master wake rechecks Stop across asynchronous restore, then resumes once',async t=>{
 const dir=fs.mkdtempSync('/workspace/work/tmp/report-wake-check-');fs.chmodSync(dir,0o700);fs.mkdirSync(path.join(dir,'state'),{mode:0o700});
 const state=createStateStore({agentDir:dir});state.ensureInitializedFromLegacy();state.commitSync([{opId:'assign-master',type:'workgroup_master_assign',sessionId:'master-wake'},{opId:'assign-worker',type:'workgroup_worker_assign',groupId:'A',sessionId:'worker-wake'}]);
 const service=createWorkgroupReportServices(dir),runtime=service.runtime;
 const report=await runtime.recordWorkerSettle({workerId:'worker-wake',taskId:'task-wake',turnEntryId:'turn-wake',outcome:'settled',title:'被控'});
 let continueResolve,startedResolve;const gate=new Promise(r=>continueResolve=r),started=new Promise(r=>startedResolve=r),branch=[];let starts=0,sends=0;
 const dispatcher=startWorkgroupReportDispatcher(dir,{pollIntervalMs:5000,resolveSessionPath:async()=>{startedResolve();await gate;return '/workspace/work/tmp/synthetic-session.jsonl'},startSession:async id=>{starts++;runtime.registerParentSession({sessionId:id,isBusy:()=>false,getActiveBranch:()=>branch,confirmPersistedEntry:()=>true,sendMessage:message=>{sends++;branch.push({id:'fixture-entry',type:'custom_message',customType:message.customType,details:message.details})}});return {session:{waitUntilReady:async()=>{}}}},getRpcSession:()=>undefined,getInflightLock:()=>undefined});
 t.after(async()=>{await dispatcher.stop();fs.rmSync(dir,{recursive:true,force:true})});
 await started;setRegisteredWorkgroupReportPaused('master-wake',true);continueResolve();await dispatcher.triggerScan();assert.equal(starts,0);assert.equal(service.store.getReport(report.reportId).status,'pending');
 setRegisteredWorkgroupReportPaused('master-wake',false);await dispatcher.triggerScan();await runtime.drain('master-wake');assert.equal(starts,1);assert.equal(sends,1);assert.equal(service.store.getReport(report.reportId).status,'delivered');
});
