import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createJiti} from 'jiti';
import {execFileSync} from 'node:child_process';
const jiti=createJiti(import.meta.url,{moduleCache:false});
import {mkdtempSync,rmSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {after} from 'node:test';
const dir=mkdtempSync(join(tmpdir(),'pi-prompt-durable-'));
const origFsync=fs.fsyncSync;
let syntheticFsyncError=null;
fs.fsyncSync=(fd)=>{
  if(syntheticFsyncError&&fs.fstatSync(fd).isDirectory()){
    throw syntheticFsyncError;
  }
  return origFsync(fd);
};
syncBuiltinESMExports();
after(()=>{
  fs.fsyncSync=origFsync;
  syncBuiltinESMExports();
  rmSync(dir,{recursive:true,force:true});
});
const {createPromptDeliveryStore,handoffPromptDelivery,getPromptDeliveryHandoffPayload}=await jiti.import('./prompt-delivery.ts');
const delivery=createPromptDeliveryStore(dir),runPromptDelivery=delivery.run,getPromptReceipt=delivery.receipt;
const id=()=>crypto.randomUUID();
const recordPath=(sid,requestId)=>join(dir,'state','prompt-deliveries-v1',createHash('sha256').update(sid).digest('hex'),`${createHash('sha256').update(requestId).digest('hex')}.json`);
const command={type:'prompt',message:'同一段引导',streamingBehavior:'steer'};
test('receipt exists before preflight; simultaneous same-ID POST is admitted once',async()=>{
 const requestId=id();let count=0,finish;const wait=new Promise(r=>finish=r);
 const a=runPromptDelivery('A',requestId,command,async()=>{count++;await wait;return null;});
 const b=runPromptDelivery('A',requestId,command,async()=>{count++;});
 assert.equal(getPromptReceipt('A',requestId).status,'pending');await Promise.resolve();assert.equal(count,1);
 finish();await Promise.all([a,b]);assert.equal(getPromptReceipt('A',requestId).status,'accepted');
});
test('failed preflight has an explicit negative receipt; duplicate is not executed',async()=>{
 const requestId=id();let count=0;const execute=async()=>{count++;throw Error('invalid model');};
 await assert.rejects(runPromptDelivery('A',requestId,command,execute),/invalid model/);
 assert.deepEqual(getPromptReceipt('A',requestId),{status:'rejected',error:'invalid model'});
 await assert.rejects(runPromptDelivery('A',requestId,command,execute),/invalid model/);assert.equal(count,1);
});
test('same text with distinct request IDs is not suppressed; receipts are session scoped',async()=>{
 let count=0;const execute=async()=>{count++;};const requestId=id();
 await runPromptDelivery('A',requestId,command,execute);await runPromptDelivery('B',requestId,command,execute);
 await runPromptDelivery('A',id(),command,execute);assert.equal(count,3);
 assert.equal(getPromptReceipt('other',requestId).status,'unknown');
});
test('reusing an ID with different text or attachments fails closed',async()=>{
 const requestId=id();await runPromptDelivery('A',requestId,command,async()=>null);
 await assert.rejects(runPromptDelivery('A',requestId,{...command,message:'different'},async()=>null),/another submission/);
 await assert.rejects(runPromptDelivery('A',requestId,{...command,images:[{data:'eA==',mimeType:'image/png'}]},async()=>null),/another submission/);
 assert.equal(getPromptReceipt('A',requestId).status,'accepted');
});

test('saved inbox and same-ID deduplication survive a fresh store before transcript persistence',async()=>{
 const sid=id(),requestId=id();let runs=0;
 await delivery.run(sid,requestId,{message:'SSD writes',images:[{data:'eA==',mimeType:'image/png'}]},async()=>{runs++;assert.equal(createPromptDeliveryStore(dir).pending(sid)[0].message,'SSD writes')});
 const restarted=createPromptDeliveryStore(dir);
 assert.equal(restarted.receipt(sid,requestId).status,'accepted');assert.equal(restarted.pending(sid)[0].images[0].data,'eA==');
 await restarted.run(sid,requestId,{message:'SSD writes',images:[{data:'eA==',mimeType:'image/png'}]},async()=>runs++);
 assert.equal(runs,1);
});
test('only an actual native user entry can commit; fsynced receipt survives restart without retaining payload',async()=>{
 const sid=id(),requestId=id(),file=join(dir,'native.jsonl');
 await delivery.run(sid,requestId,{message:'original'},async()=>null);
 writeFileSync(file,JSON.stringify({type:'message',id:'assistant-only',message:{role:'assistant'}})+'\n');
 await assert.rejects(delivery.commit(sid,requestId,{sessionFile:file,entryId:'assistant-only'}),/not reached/);
 assert.equal(delivery.isCommitting(sid,requestId),false,'failed confirmation cannot retain an active commit owner');
 assert.equal(delivery.receipt(sid,requestId).status,'accepted');
 writeFileSync(file,JSON.stringify({type:'message',id:'native-user-entry',message:{role:'user',content:'expanded original'}})+'\n');
 await delivery.commit(sid,requestId,{sessionFile:file,entryId:'native-user-entry'});
 assert.deepEqual(createPromptDeliveryStore(dir).receipt(sid,requestId),{status:'committed',entryId:'native-user-entry'});
 assert.deepEqual(createPromptDeliveryStore(dir).pending(sid),[]);
});
test('commit before preflight POST resolves never gets downgraded to accepted',async()=>{
 const sid=id(),requestId=id(),file=join(dir,'early.jsonl');
 await delivery.run(sid,requestId,{message:'early'},async()=>{
 writeFileSync(file,JSON.stringify({type:'message',id:'early-user',message:{role:'user'}})+'\n');
 await delivery.commit(sid,requestId,{sessionFile:file,entryId:'early-user'});
 });assert.equal(delivery.receipt(sid,requestId).status,'committed');
});
test('disk unavailable refuses execution before the model can run',async()=>{
 const blocked=join(dir,'not-a-directory');writeFileSync(blocked,'x');let runs=0;
 const broken=createPromptDeliveryStore(blocked);
 await assert.rejects(async()=>broken.run(id(),id(),{message:'retain me'},async()=>runs++));assert.equal(runs,0);
});

test('process exit during admission retains the original and blocks execution in a replacement process',()=>{
 const sid=id(),requestId=id();
 const child=`import {createJiti} from 'jiti';const {createPromptDeliveryStore}=await createJiti(import.meta.url).import(${JSON.stringify(fileURLToPath(new URL('./prompt-delivery.ts',import.meta.url)))});const store=createPromptDeliveryStore(${JSON.stringify(dir)});await store.run(${JSON.stringify(sid)},${JSON.stringify(requestId)},{message:'crash-proof original'},async()=>process.exit(0));`;
 execFileSync(process.execPath,['--input-type=module','-e',child],{cwd:new URL('..',import.meta.url),stdio:'pipe'});
 const restarted=createPromptDeliveryStore(dir);
 assert.equal(restarted.receipt(sid,requestId).status,'pending');assert.equal(restarted.pending(sid)[0].message,'crash-proof original');
 return restarted.run(sid,requestId,{message:'crash-proof original'},async()=>assert.fail('must not replay'));
});

test('large native entries crossing the tail window are confirmed without parsing the whole file at once',async()=>{
 const sid=id(),requestId=id(),file=join(dir,'large-entry.jsonl');
 await delivery.run(sid,requestId,{message:'large'},async()=>null);
 writeFileSync(file,JSON.stringify({type:'message',id:'large-user',message:{role:'user',content:'中文'.repeat(70000)}})+'\n');
 await delivery.commit(sid,requestId,{sessionFile:file,entryId:'large-user'});
 assert.equal(delivery.receipt(sid,requestId).status,'committed');
});
test('cancelled queue originals remain terminal after preflight resolution and restart',async()=>{
 const sid=id(),requestId=id();let finish;const gate=new Promise(r=>finish=r);
 const run=delivery.run(sid,requestId,{message:'removed'},async()=>gate);
 delivery.cancel(sid,requestId);finish();await run;
 const restarted=createPromptDeliveryStore(dir);
 assert.equal(restarted.receipt(sid,requestId).status,'cancelled');assert.deepEqual(restarted.pending(sid),[]);
 await restarted.run(sid,requestId,{message:'removed'},async()=>assert.fail('cannot replay'));
});

test('recall keeps the original recoverable across restart and beyond receipt retention',async()=>{
 const sid=id(),requestId=id(),original={message:'restore this original',images:[{data:'eA==',mimeType:'image/png'}]};
 await delivery.run(sid,requestId,original,async()=>null);
 delivery.recall(sid,requestId);
 assert.deepEqual(delivery.receipt(sid,requestId),{status:'recalled'});
 const recalled=delivery.pending(sid);
 assert.equal(recalled.length,1);
 assert.deepEqual({requestId:recalled[0].requestId,sessionId:recalled[0].sessionId,message:recalled[0].message,images:recalled[0].images,status:recalled[0].status},
  {requestId,sessionId:sid,message:original.message,images:original.images,status:'recalled'});

 const file=recordPath(sid,requestId),saved=JSON.parse(readFileSync(file,'utf8'));
 saved.at=Date.now()-48*60*60*1000;writeFileSync(file,JSON.stringify(saved));
 const restarted=createPromptDeliveryStore(dir);
 assert.deepEqual(restarted.receipt(sid,requestId),{status:'recalled'});
 assert.equal(restarted.pending(sid)[0].message,original.message);
 assert.deepEqual(restarted.pending(sid)[0].images,original.images);
 await restarted.run(sid,requestId,original,async()=>assert.fail('recalled request must not execute again'));
});

test('acknowledgeRecall only clears a recalled original and is idempotent',async()=>{
 const sid=id(),requestId=id(),original={message:'draft after recall'};
 await delivery.run(sid,requestId,original,async()=>null);
 await delivery.acknowledgeRecall(sid,requestId);
 assert.equal(delivery.receipt(sid,requestId).status,'accepted');
 assert.equal(delivery.pending(sid)[0].message,original.message);

 delivery.recall(sid,requestId);
 await delivery.acknowledgeRecall(sid,requestId);
 await delivery.acknowledgeRecall(sid,requestId);
 assert.equal(delivery.receipt(sid,requestId).status,'cancelled');
 assert.deepEqual(delivery.pending(sid),[]);
 assert.equal(JSON.parse(readFileSync(recordPath(sid,requestId),'utf8')).command,undefined);
 const restarted=createPromptDeliveryStore(dir);
 assert.equal(restarted.receipt(sid,requestId).status,'cancelled');
 assert.deepEqual(restarted.pending(sid),[]);
});

test('recall cannot cross an active native-entry fsync boundary',async()=>{
 const sid=id(),requestId=id(),file=join(dir,'recall-during-commit.jsonl');
 await delivery.run(sid,requestId,{message:'still recoverable'},async()=>null);
 writeFileSync(file,JSON.stringify({type:'message',id:'late-user-entry',message:{role:'user',content:'still recoverable'}})+'\n');
 const commit=delivery.commit(sid,requestId,{sessionFile:file,entryId:'late-user-entry'});
 assert.equal(delivery.isCommitting(sid,requestId),true,'a finished model run does not orphan an active disk confirmation');
 assert.equal(delivery.isCommitting(sid,id()),false,'commit ownership is request-scoped');
 assert.throws(()=>delivery.recall(sid,requestId),/LOCK_BUSY/);
 await commit;
 assert.equal(delivery.isCommitting(sid,requestId),false);
 assert.deepEqual(delivery.receipt(sid,requestId),{status:'committed',entryId:'late-user-entry'});
 assert.deepEqual(delivery.pending(sid),[]);
});

test('recalled queue originals remain recalled after late preflight resolution',async()=>{
 const sid=id(),requestId=id();let finish,signalStarted;const gate=new Promise(r=>finish=r),started=new Promise(r=>signalStarted=r);
 const run=delivery.run(sid,requestId,{message:'keep after recall'},async()=>{signalStarted();await gate;return null;});
 await started;
 delivery.recall(sid,requestId);
 finish();await run;
 assert.deepEqual(delivery.receipt(sid,requestId),{status:'recalled'});
 assert.equal(delivery.pending(sid)[0].message,'keep after recall');
});

test('a real persistence failure remains explicit across admission completion and process restart',async()=>{
 const sid=id(),requestId=id();await delivery.run(sid,requestId,{message:'keep after persistence failure'},async()=>delivery.unconfirmed(sid,requestId));
 const fresh=createPromptDeliveryStore(dir);assert.equal(fresh.receipt(sid,requestId).status,'unconfirmed');assert.equal(fresh.pending(sid)[0].message,'keep after persistence failure');assert.equal(fresh.pending(sid)[0].status,'unconfirmed');
 await fresh.run(sid,requestId,{message:'keep after persistence failure'},async()=>assert.fail('must not replay'));
});

test('remote uncertain delivery stays unconfirmed and cannot be replayed after restart',async()=>{
 const sid=id(),requestId=id();let sent=0;
 await assert.rejects(delivery.run(sid,requestId,command,async()=>{sent++;throw Object.assign(new Error('executor response lost'),{deliveryUncertain:true})}));
 const restarted=createPromptDeliveryStore(dir);assert.equal(restarted.receipt(sid,requestId).status,'unconfirmed');
 assert.equal(restarted.pending(sid)[0].requestId,requestId);
 await restarted.run(sid,requestId,command,async()=>{sent++});assert.equal(sent,1);
});

test('accepted followUp cleanly transitions to handoff and preserves full payload across restart',async()=>{
 const sid=id(),requestId=id();
 const png={data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5K0AAAAASUVORK5CYII=',mimeType:'image/png'};
 const origCmd={message:'交办原提示词',images:[png],streamingBehavior:'followUp'};
 await delivery.run(sid,requestId,origCmd,async()=>null);
 assert.equal(delivery.receipt(sid,requestId).status,'accepted');

 // 成功核验并转为 handoff
 delivery.handoff(sid,requestId,{message:'交办原提示词',images:[png]});
 assert.equal(delivery.receipt(sid,requestId).status,'handoff');

 // 受限只读原文函数成功取得深拷贝数据
 const payload=delivery.handoffPayload(sid,requestId,{message:'交办原提示词',images:[png]});
 assert.equal(payload.requestId,requestId);
 assert.equal(payload.sessionId,sid);
 assert.equal(payload.message,'交办原提示词');
 assert.deepEqual(payload.images,[png]);
 assert.equal(payload.streamingBehavior,'followUp');

 // 检查磁盘落盘文件保留完整 command
 const saved=JSON.parse(readFileSync(recordPath(sid,requestId),'utf8'));
 assert.equal(saved.receipt.status,'handoff');
 assert.equal(saved.command.message,'交办原提示词');
 assert.deepEqual(saved.command.images,[png]);

 // 重启后依然是 handoff，且完整保留 command
 const fresh=createPromptDeliveryStore(dir);
 assert.equal(fresh.receipt(sid,requestId).status,'handoff');
 const freshPayload=fresh.handoffPayload(sid,requestId,{message:'交办原提示词',images:[png]});
 assert.equal(freshPayload.message,'交办原提示词');
 assert.deepEqual(freshPayload.images,[png]);
});

test('handoff rejects invalid identities: wrong requestId, non-existent ID, or wrong session',async()=>{
 const sid=id(),requestId=id();
 await delivery.run(sid,requestId,{message:'身份测试',streamingBehavior:'followUp'},async()=>null);

 // 非法 requestId 格式
 assert.throws(()=>delivery.handoff(sid,'bad-id',{message:'身份测试'}),/Invalid prompt request ID/);
 assert.throws(()=>delivery.handoffPayload(sid,'bad-id',{message:'身份测试'}),/Invalid prompt request ID/);

 // 不存在的 requestId
 const missingId=id();
 assert.throws(()=>delivery.handoff(sid,missingId,{message:'身份测试'}),/Prompt submission not found/);
 assert.throws(()=>delivery.handoffPayload(sid,missingId,{message:'身份测试'}),/Prompt submission not found/);

 // 错误 sessionId
 const wrongSid=id();
 assert.throws(()=>delivery.handoff(wrongSid,requestId,{message:'身份测试'}),/Prompt submission not found/);
 assert.throws(()=>delivery.handoffPayload(wrongSid,requestId,{message:'身份测试'}),/Prompt submission not found/);
});

test('distinct request IDs with identical text and images are isolated during handoff',async()=>{
 const sid=id(),req1=id(),req2=id();
 const png={data:'aGVsbG8=',mimeType:'image/png'};
 const origCmd={message:'同一段内容',images:[png],streamingBehavior:'followUp'};
 await delivery.run(sid,req1,origCmd,async()=>null);
 await delivery.run(sid,req2,origCmd,async()=>null);
 assert.equal(delivery.receipt(sid,req1).status,'accepted');
 assert.equal(delivery.receipt(sid,req2).status,'accepted');

 // 对 req1 执行 handoff
 delivery.handoff(sid,req1,{message:'同一段内容',images:[png]});
 assert.equal(delivery.receipt(sid,req1).status,'handoff');
 assert.equal(delivery.receipt(sid,req2).status,'accepted');

 // req2 仍可正常 commit，二者互不影响
 const file=join(dir,'req2-commit.jsonl');
 writeFileSync(file,JSON.stringify({type:'message',id:'req2-native-entry',message:{role:'user',content:'同一段内容'}})+'\n');
 await delivery.commit(sid,req2,{sessionFile:file,entryId:'req2-native-entry'});
 assert.equal(delivery.receipt(sid,req2).status,'committed');
 assert.equal(delivery.receipt(sid,req1).status,'handoff');
});

test('image integrity: rejects mismatched counts, data, mimeType, or missing/extra images',async()=>{
 const sid=id(),requestId=id();
 const img1={data:'img1-base64',mimeType:'image/png'};
 const img2={data:'img2-base64',mimeType:'image/jpeg'};
 await delivery.run(sid,requestId,{message:'图片完整性测试',images:[img1,img2],streamingBehavior:'followUp'},async()=>null);

 // 数量不同
 assert.throws(()=>delivery.handoff(sid,requestId,{message:'图片完整性测试',images:[img1]}),/images length does not match/);
 assert.throws(()=>delivery.handoff(sid,requestId,{message:'图片完整性测试',images:[]}),/images length does not match/);
 assert.throws(()=>delivery.handoff(sid,requestId,{message:'图片完整性测试'}),/images length does not match/);

 // 数据不同
 assert.throws(()=>delivery.handoff(sid,requestId,{message:'图片完整性测试',images:[img1,{data:'corrupted',mimeType:'image/jpeg'}]}),/images do not match/);

 // mimeType 不同
 assert.throws(()=>delivery.handoff(sid,requestId,{message:'图片完整性测试',images:[img1,{data:'img2-base64',mimeType:'image/png'}]}),/images do not match/);

 // 消息文本不同
 assert.throws(()=>delivery.handoff(sid,requestId,{message:'错误文本',images:[img1,img2]}),/message does not match/);

 // 原消息无图片但期望提供图片
 const noImgId=id();
 await delivery.run(sid,noImgId,{message:'无图原消息',streamingBehavior:'followUp'},async()=>null);
 assert.throws(()=>delivery.handoff(sid,noImgId,{message:'无图原消息',images:[img1]}),/images length does not match/);

 // 匹配无图
 delivery.handoff(sid,noImgId,{message:'无图原消息'});
 assert.equal(delivery.receipt(sid,noImgId).status,'handoff');
});

test('handoff prevents auto-recall, orphan recovery to recalled, and duplicate execution',async()=>{
 const sid=id(),requestId=id();
 const origCmd={message:'防自动召回',streamingBehavior:'followUp'};
 await delivery.run(sid,requestId,origCmd,async()=>null);
 delivery.handoff(sid,requestId,{message:'防自动召回'});
 assert.equal(delivery.receipt(sid,requestId).status,'handoff');

 // 1. pending() 不包含 handoff 项（不进入普通恢复列表）
 assert.deepEqual(delivery.pending(sid).filter(r=>r.requestId===requestId),[]);

 // 2. 重启 orphan recovery 不会将 handoff 变成 recalled
 delivery.recoverInterrupted(sid,()=>false);
 assert.equal(delivery.receipt(sid,requestId).status,'handoff');
 assert.deepEqual(delivery.pending(sid).filter(r=>r.requestId===requestId),[]);

 // 3. 相同 ID 重投递不会再次执行 execute
 let executed=false;
 await delivery.run(sid,requestId,origCmd,async()=>{executed=true;});
 assert.equal(executed,false,'handoff ID must not execute again');
});

test('handoff rejects non-accepted states, steering, and active committing',async()=>{
 const sid=id();

 // 1. steer 拒绝 handoff
 const steerId=id();
 await delivery.run(sid,steerId,{message:'引导消息',streamingBehavior:'steer'},async()=>null);
 assert.throws(()=>delivery.handoff(sid,steerId,{message:'引导消息'}),/Only followUp prompts/);

 // 2. pending 状态拒绝 handoff
 const pendingId=id();let finishGate;
 const wait=new Promise(r=>finishGate=r);
 const flight=delivery.run(sid,pendingId,{message:'等待中',streamingBehavior:'followUp'},async()=>wait);
 assert.equal(delivery.receipt(sid,pendingId).status,'pending');
 assert.throws(()=>delivery.handoff(sid,pendingId,{message:'等待中'}),/status is pending/);
 finishGate();await flight;

 // 3. committed 状态拒绝 handoff
 const committedId=id(),file=join(dir,'committed-check.jsonl');
 await delivery.run(sid,committedId,{message:'已提交',streamingBehavior:'followUp'},async()=>null);
 writeFileSync(file,JSON.stringify({type:'message',id:'entry-c',message:{role:'user',content:'已提交'}})+'\n');
 await delivery.commit(sid,committedId,{sessionFile:file,entryId:'entry-c'});
 assert.throws(()=>delivery.handoff(sid,committedId,{message:'已提交'}),/status is committed/);

 // 4. recalled 状态拒绝 handoff
 const recalledId=id();
 await delivery.run(sid,recalledId,{message:'已召回',streamingBehavior:'followUp'},async()=>null);
 delivery.recall(sid,recalledId);
 assert.throws(()=>delivery.handoff(sid,recalledId,{message:'已召回'}),/status is recalled/);

 // 5. 正在 committing 期间拒绝 handoff
 const committingId=id(),committingFile=join(dir,'committing-check.jsonl');
 await delivery.run(sid,committingId,{message:'正在提交',streamingBehavior:'followUp'},async()=>null);
 writeFileSync(committingFile,JSON.stringify({type:'message',id:'entry-ing',message:{role:'user',content:'正在提交'}})+'\n');
 const commitPromise=delivery.commit(sid,committingId,{sessionFile:committingFile,entryId:'entry-ing'});
 assert.equal(delivery.isCommitting(sid,committingId),true);
 assert.throws(()=>delivery.handoff(sid,committingId,{message:'正在提交'}),/currently committing/);
 await commitPromise;
});

test('directory fsync failure reports unconfirmed without publishing a durable handoff',async()=>{
 const sid=id(),requestId=id();
 const origCmd={message:'fsync测试',streamingBehavior:'followUp'};
 await delivery.run(sid,requestId,origCmd,async()=>null);
 const events=[];const unsubscribe=delivery.subscribe(sid,(id,receipt)=>events.push({id,receipt}));

 syntheticFsyncError=Object.assign(new Error('SYNTHETIC_DIR_FSYNC_EIO'),{code:'EIO'});
 try {
   assert.throws(()=>delivery.handoff(sid,requestId,{message:'fsync测试'}),/SYNTHETIC_DIR_FSYNC_EIO/);
 } finally {
   syntheticFsyncError=null;
   unsubscribe();
 }

 // rename was visible, but the fsync failed: neither claim durability nor
 // notify clients to discard backups. The current file is not crash proof.
 assert.equal(delivery.receipt(sid,requestId).status,'unconfirmed');
 assert.deepEqual(events,[]);
 assert.throws(()=>delivery.handoffPayload(sid,requestId,{message:'fsync测试'}),/durability is unconfirmed/);
 assert.equal(JSON.parse(readFileSync(recordPath(sid,requestId),'utf8')).receipt.status,'handoff');
});

test('manual recall semantics and acknowledgeRecall remain completely regression-free',async()=>{
 const sid=id(),requestId=id(),original={message:'保留旧召回语义',images:[{data:'eA==',mimeType:'image/png'}],streamingBehavior:'followUp'};
 await delivery.run(sid,requestId,original,async()=>null);
 delivery.recall(sid,requestId);
 assert.equal(delivery.receipt(sid,requestId).status,'recalled');

 // pending 中依然包含 recalled 项
 const pendingList=delivery.pending(sid).filter(r=>r.requestId===requestId);
 assert.equal(pendingList.length,1);
 assert.equal(pendingList[0].status,'recalled');
 assert.equal(pendingList[0].message,original.message);

 // acknowledgeRecall 依然能正常将其置为 cancelled 并清空 command
 delivery.acknowledgeRecall(sid,requestId);
 assert.equal(delivery.receipt(sid,requestId).status,'cancelled');
 assert.deepEqual(delivery.pending(sid).filter(r=>r.requestId===requestId),[]);
});
