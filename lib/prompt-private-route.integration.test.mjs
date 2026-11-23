import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {createJiti} from "jiti";

test("migrated unverified prompt stays visible but cannot be replayed through the real route", async t => {
  const dir=fs.mkdtempSync(join(tmpdir(),"awp-private-route-agent-"));
  const root=fs.mkdtempSync(join(process.env.AWP_TEST_PRIVATE_ROOT,"awp-private-route-"));fs.chmodSync(root,0o700);
  const oldAgent=process.env.PI_CODING_AGENT_DIR,oldRoot=process.env.PI_WEB_PROMPT_STATE_DIR,oldSessions=globalThis.__piSessions;
  process.env.PI_CODING_AGENT_DIR=dir;process.env.PI_WEB_PROMPT_STATE_DIR=root;
  delete globalThis[Symbol.for("pi-web:durable-prompt-delivery-v1")];
  t.after(()=>{if(oldAgent===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=oldAgent;if(oldRoot===undefined)delete process.env.PI_WEB_PROMPT_STATE_DIR;else process.env.PI_WEB_PROMPT_STATE_DIR=oldRoot;globalThis.__piSessions=oldSessions;delete globalThis[Symbol.for("pi-web:durable-prompt-delivery-v1")];fs.rmSync(dir,{recursive:true,force:true});fs.rmSync(root,{recursive:true,force:true})});
  const j=createJiti(import.meta.url,{tsconfigPaths:true,alias:{"server-only":"next/dist/compiled/server-only/empty.js"}});
  const {createPromptDeliveryStore}=await j.import("./prompt-delivery.ts"),{migrateLegacyPromptReceipts}=await j.import("./prompt-private-migration.ts");
  const sid=randomUUID(),id=randomUUID(),command={type:"prompt",requestId:id,message:"仅供隔离验收的原文",images:[{type:"image",data:"eA==",mimeType:"image/png"}]};
  const original=createPromptDeliveryStore(dir);original.stage(sid,id,command);
  const dry=migrateLegacyPromptReceipts(dir,root,{dryRun:true});assert.equal(dry.count,1);
  let offline=0;const migrated=migrateLegacyPromptReceipts(dir,root,{dryRun:false,assertOffline:()=>{offline++}});assert.equal(offline,2);assert.equal(migrated.sourceDigest,dry.sourceDigest);
  let executions=0;globalThis.__piSessions=new Map([[sid,{isAlive:()=>true,isPromptRequestActive:()=>false,persistPromptRecoverySession:()=>{},send:async()=>{executions++}}]]);
  const {POST,GET}=await j.import("../app/api/agent/[id]/route.ts"),url="http://fixture/api/agent/"+sid,params={params:Promise.resolve({id:sid})};
  const inbox=await(await GET(new Request(url+"?inbox=1"),params)).json();assert.equal(inbox.uncommittedPrompts.length,1);assert.equal(inbox.uncommittedPrompts[0].status,"unconfirmed");assert.equal(inbox.uncommittedPrompts[0].message,command.message);assert.deepEqual(inbox.uncommittedPrompts[0].images,command.images);
  const response=await POST(new Request(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(command)}),params),result=await response.json();
  assert.equal(response.status,200);assert.equal(result.receipt.status,"unconfirmed");assert.equal(executions,0);assert.equal(original.receipt(sid,id).status,"staged");
  const check=await(await GET(new Request(url+"?requestId="+id),params)).json();assert.equal(check.status,"unconfirmed");
});
