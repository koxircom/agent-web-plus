import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {createJiti} from "jiti";

test("rollback preserves a post-migration receipt so an old runtime cannot execute the request twice", async t => {
  const agent=fs.mkdtempSync(join(tmpdir(),"awp-prompt-rollback-agent-"));
  const root=fs.mkdtempSync(join(process.env.AWP_TEST_PRIVATE_ROOT,"awp-prompt-rollback-"));fs.chmodSync(root,0o700);
  t.after(()=>{fs.rmSync(agent,{recursive:true,force:true});fs.rmSync(root,{recursive:true,force:true})});
  const j=createJiti(import.meta.url,{tsconfigPaths:true}),{createPromptDeliveryStore}=await j.import("./prompt-delivery.ts"),{migrateLegacyPromptReceipts,rollbackPrivatePromptReceipts}=await j.import("./prompt-private-migration.ts");
  assert.equal(typeof rollbackPrivatePromptReceipts,"function","offline rollback must preserve new private receipts");
  const sid=randomUUID(),oldId=randomUUID(),newId=randomUUID(),legacy=createPromptDeliveryStore(agent),original={type:"prompt",message:"原有待核对消息"};
  legacy.stage(sid,oldId,original);migrateLegacyPromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}});
  const current=createPromptDeliveryStore(agent,{privateRoot:root}),command={type:"prompt",message:"迁移后的消息",images:[{data:"eA==",mimeType:"image/png"}]};let executions=0;
  await current.run(sid,newId,command,async()=>{executions++});assert.equal(executions,1);
  let checks=0;const dry=rollbackPrivatePromptReceipts(agent,root,{dryRun:true});assert.equal(dry.newReceipts,1);assert.equal(legacy.receipt(sid,newId).status,"unknown");
  const out=rollbackPrivatePromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{checks++}});assert(checks>=2);assert.equal(out.newReceipts,1);
  rollbackPrivatePromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}});
  const oldRuntime=createPromptDeliveryStore(agent);await oldRuntime.run(sid,newId,command,async()=>{executions++});assert.equal(executions,1,"old runtime must not replay the already admitted private request");
  assert.equal(oldRuntime.receipt(sid,oldId).status,"staged");assert.equal(current.receipt(sid,oldId).status,"unconfirmed");
});

test("rollback is retryable and never overwrites a conflicting legacy receipt", async t => {
  const agent=fs.mkdtempSync(join(tmpdir(),"awp-prompt-rollback-agent-")),root=fs.mkdtempSync(join(process.env.AWP_TEST_PRIVATE_ROOT,"awp-prompt-rollback-"));fs.chmodSync(root,0o700);
  t.after(()=>{fs.rmSync(agent,{recursive:true,force:true});fs.rmSync(root,{recursive:true,force:true})});
  const j=createJiti(import.meta.url,{tsconfigPaths:true}),{createPromptDeliveryStore}=await j.import("./prompt-delivery.ts"),{migrateLegacyPromptReceipts,rollbackPrivatePromptReceipts}=await j.import("./prompt-private-migration.ts");
  const sid=randomUUID(),oldId=randomUUID(),freshId=randomUUID(),legacy=createPromptDeliveryStore(agent),old={type:"prompt",message:"旧任务"},fresh={type:"prompt",message:"私有任务"};
  legacy.stage(sid,oldId,old);migrateLegacyPromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}});const current=createPromptDeliveryStore(agent,{privateRoot:root});await current.run(sid,freshId,fresh,async()=>{});
  assert.throws(()=>rollbackPrivatePromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{throw Error("writer active")}}),/writer active/);assert.equal(legacy.receipt(sid,freshId).status,"unknown");
  await legacy.run(sid,freshId,{type:"prompt",message:"冲突的旧回执"},async()=>{});
  assert.throws(()=>rollbackPrivatePromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}}),/conflict|changed|mismatch/i);
  assert.equal(createPromptDeliveryStore(agent).receipt(sid,freshId).status,"accepted");assert.equal(current.receipt(sid,freshId).status,"accepted");
});

test("rollback rejects source tampering without changing either version", async t => {
  const agent=fs.mkdtempSync(join(tmpdir(),"awp-prompt-rollback-agent-")),root=fs.mkdtempSync(join(process.env.AWP_TEST_PRIVATE_ROOT,"awp-prompt-rollback-"));fs.chmodSync(root,0o700);
  t.after(()=>{fs.rmSync(agent,{recursive:true,force:true});fs.rmSync(root,{recursive:true,force:true})});
  const {createHash}=await import("node:crypto"),hash=s=>createHash("sha256").update(s).digest("hex"),j=createJiti(import.meta.url,{tsconfigPaths:true}),{createPromptDeliveryStore}=await j.import("./prompt-delivery.ts"),{migrateLegacyPromptReceipts,rollbackPrivatePromptReceipts}=await j.import("./prompt-private-migration.ts");
  const sid=randomUUID(),oldId=randomUUID(),legacy=createPromptDeliveryStore(agent),command={type:"prompt",message:"原始内容"};legacy.stage(sid,oldId,command);migrateLegacyPromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}});
  const path=join(agent,"state","prompt-deliveries-v1",hash(sid),hash(oldId)+".json"),row=JSON.parse(fs.readFileSync(path,"utf8"));row.receipt.status="accepted";fs.writeFileSync(path,JSON.stringify(row));
  assert.throws(()=>rollbackPrivatePromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}}),/conflict|changed|mismatch/i);
  assert.equal(JSON.parse(fs.readFileSync(path,"utf8")).receipt.status,"accepted");assert.equal(createPromptDeliveryStore(agent,{privateRoot:root}).receipt(sid,oldId).status,"unconfirmed");
});

test("rollback resumes after publication left a matching temporary hard link", async t => {
  const agent=fs.mkdtempSync(join(tmpdir(),"awp-prompt-rollback-agent-")),root=fs.mkdtempSync(join(process.env.AWP_TEST_PRIVATE_ROOT,"awp-prompt-rollback-"));fs.chmodSync(root,0o700);
  t.after(()=>{fs.rmSync(agent,{recursive:true,force:true});fs.rmSync(root,{recursive:true,force:true})});
  const {createHash}=await import("node:crypto"),hash=s=>createHash("sha256").update(s).digest("hex"),j=createJiti(import.meta.url,{tsconfigPaths:true}),{createPromptDeliveryStore}=await j.import("./prompt-delivery.ts"),{migrateLegacyPromptReceipts,rollbackPrivatePromptReceipts}=await j.import("./prompt-private-migration.ts"),{promptPrivateStoreName}=await j.import("./prompt-private-root.ts");
  const sid=randomUUID(),oldId=randomUUID(),freshId=randomUUID(),legacy=createPromptDeliveryStore(agent),command={type:"prompt",message:"原文"};legacy.stage(sid,oldId,command);migrateLegacyPromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}});
  const current=createPromptDeliveryStore(agent,{privateRoot:root});let runs=0;await current.run(sid,freshId,command,async()=>{runs++});
  const dir=hash(sid),name=hash(freshId)+'.json',source=join(root,promptPrivateStoreName(agent),dir,name),targetDir=join(agent,'state','prompt-deliveries-v1',dir),target=join(targetDir,name),tmp=join(targetDir,`.rollback-${name}.${randomUUID()}.tmp`);
  fs.copyFileSync(source,tmp,fs.constants.COPYFILE_EXCL);fs.chmodSync(tmp,0o600);fs.linkSync(tmp,target);assert.equal(fs.statSync(target).nlink,2);
  rollbackPrivatePromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}});
  assert.equal(fs.existsSync(tmp),false);assert.equal(fs.statSync(target).nlink,1);
  await createPromptDeliveryStore(agent).run(sid,freshId,command,async()=>{runs++});assert.equal(runs,1);
});

test("rollback rejects a legacy-only receipt created after the migration snapshot", async t => {
  const agent=fs.mkdtempSync(join(tmpdir(),"awp-prompt-rollback-agent-")),root=fs.mkdtempSync(join(process.env.AWP_TEST_PRIVATE_ROOT,"awp-prompt-rollback-"));fs.chmodSync(root,0o700);
  t.after(()=>{fs.rmSync(agent,{recursive:true,force:true});fs.rmSync(root,{recursive:true,force:true})});
  const j=createJiti(import.meta.url,{tsconfigPaths:true}),{createPromptDeliveryStore}=await j.import("./prompt-delivery.ts"),{migrateLegacyPromptReceipts,rollbackPrivatePromptReceipts}=await j.import("./prompt-private-migration.ts");
  const sid=randomUUID(),oldId=randomUUID(),freshId=randomUUID(),extraId=randomUUID(),legacy=createPromptDeliveryStore(agent),command={type:"prompt",message:"隔离任务"};
  legacy.stage(sid,oldId,command);migrateLegacyPromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}});const current=createPromptDeliveryStore(agent,{privateRoot:root});await current.run(sid,freshId,command,async()=>{});
  await legacy.run(sid,extraId,command,async()=>{});assert.throws(()=>rollbackPrivatePromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}}),/unexpected receipt/i);
  assert.equal(createPromptDeliveryStore(agent).receipt(sid,freshId).status,"unknown");assert.equal(legacy.receipt(sid,extraId).status,"accepted");
});

test("rollback survives real SIGKILL before and after publishing a new receipt", async t => {
  const {spawnSync}=await import('node:child_process'),{fileURLToPath}=await import('node:url');
  for(const phase of ['before','after']){
    const agent=fs.mkdtempSync(join(tmpdir(),"awp-prompt-rollback-kill-")),root=fs.mkdtempSync(join(process.env.AWP_TEST_PRIVATE_ROOT,"awp-prompt-rollback-kill-"));fs.chmodSync(root,0o700);
    try{
      const j=createJiti(import.meta.url,{tsconfigPaths:true}),{createPromptDeliveryStore}=await j.import('./prompt-delivery.ts'),{migrateLegacyPromptReceipts,rollbackPrivatePromptReceipts}=await j.import('./prompt-private-migration.ts');
      const sid=randomUUID(),oldId=randomUUID(),freshId=randomUUID(),cmd={type:'prompt',message:'中断前后不重发'},legacy=createPromptDeliveryStore(agent);legacy.stage(sid,oldId,cmd);migrateLegacyPromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}});const current=createPromptDeliveryStore(agent,{privateRoot:root});let calls=0;await current.run(sid,freshId,cmd,async()=>{calls++});
      const modulePath=fileURLToPath(new URL('./prompt-private-migration.ts',import.meta.url));
      const code=`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';import {createJiti} from 'jiti';const [modulePath,agent,root,phase]=process.argv.slice(1);const original=fs.linkSync;fs.linkSync=(...args)=>{if(phase==='after')original(...args);process.kill(process.pid,'SIGKILL')};syncBuiltinESMExports();const {rollbackPrivatePromptReceipts}=await createJiti(import.meta.url,{tsconfigPaths:true}).import(modulePath);rollbackPrivatePromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}})`;
      const child=spawnSync(process.execPath,['--input-type=module','-e',code,modulePath,agent,root,phase],{cwd:process.cwd(),encoding:'utf8',timeout:15000});assert.equal(child.signal,'SIGKILL',`child must be killed ${phase} link: exit=${child.status} ${child.stderr?.slice(-400)}`);
      rollbackPrivatePromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{}});await createPromptDeliveryStore(agent).run(sid,freshId,cmd,async()=>{calls++});assert.equal(calls,1,`no duplicate after kill ${phase} link`);
      const hash=(await import('node:crypto')).createHash('sha256').update(sid).digest('hex');assert.equal(fs.readdirSync(join(agent,'state','prompt-deliveries-v1',hash)).some(name=>name.startsWith('.rollback-')),false,'completed rollback removes its abandoned temp files');
    }finally{fs.rmSync(agent,{recursive:true,force:true});fs.rmSync(root,{recursive:true,force:true})}
  }
});
