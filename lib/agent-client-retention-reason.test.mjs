import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: true });
const { sendAgentCommand, isPromptRejectedError } = await jiti.import("./agent-client.ts");
const { getPendingPromptSubmissions, retainPromptSubmission, releasePromptSubmission } = await jiti.import("./prompt-submissions.ts");
const entries = new Map(); let denyWrite = false;
const sessionStorage = { getItem:key => entries.get(key) ?? null, setItem(key,value) { if (denyWrite) throw new Error("sensitive raw browser detail"); entries.set(key,value); }, removeItem:key => entries.delete(key) };
globalThis.window = { sessionStorage }; delete globalThis.indexedDB;
let calls = 0, stageCalls = 0, promptCalls = 0;
const unavailableFetch = async (_url, init) => {
 calls++;const command=JSON.parse(init.body);if(command.type==='stage_prompt')stageCalls++;if(command.type==='prompt')promptCalls++;
 throw new Error("synthetic unavailable server");
};
globalThis.fetch = unavailableFetch;
test("more than 20 unresolved originals do not block a new prompt", async () => {
 const originals=[];
 for (let i=0;i<24;i++) {
  const row={requestId:`pending-${i}`,sessionId:`session-${i}`,message:`synthetic original ${i}`,status:"uncertain",createdAt:i};
  await retainPromptSubmission(row); originals.push(row);
 }
 const callsBefore=calls, stagesBefore=stageCalls, promptsBefore=promptCalls;
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(_url,init)=>{
  calls++;const command=JSON.parse(init.body);
  if(command.type==='stage_prompt')stageCalls++;
  if(command.type==='prompt'){
   promptCalls++;
   assert.equal(command.message,"synthetic new");
   return new Response(JSON.stringify({success:true,receipt:{status:"committed"}}),{headers:{"Content-Type":"application/json"}});
  }
  throw new Error(`unexpected synthetic request: ${command.type}`);
 };
 try {
  await sendAgentCommand("current",{type:"prompt",message:"synthetic new"});
  assert.equal(calls-callsBefore,1);
  assert.equal(stageCalls-stagesBefore,0);
  assert.equal(promptCalls-promptsBefore,1);
  const retained=getPendingPromptSubmissions();
  assert.deepEqual(retained.map(row=>row.requestId).sort(),originals.map(row=>row.requestId).sort());
  assert.deepEqual(retained.map(row=>row.message).sort(),originals.map(row=>row.message).sort());
 } finally {
  globalThis.fetch=originalFetch;
  for(const row of originals) releasePromptSubmission(row.requestId,row.sessionId);
 }
});
test("storage failure leaves the submitted draft intact and never sends without a confirmed backup", async () => {
 denyWrite=true;
 const draft={message:"synthetic draft with attachment",images:[{data:"eA==",mimeType:"image/png"}]};
 const command={type:"prompt",...draft};
 const original=structuredClone(command);
 const callsBefore=calls, stagesBefore=stageCalls, promptsBefore=promptCalls;
 try {
  await assert.rejects(sendAgentCommand("current",command), error => {
   assert(isPromptRejectedError(error));
   assert.match(error.message,/本地存储和服务端备份均未确认/);
   assert.doesNotMatch(error.message,/sensitive raw browser detail/);
   assert.doesNotMatch(error.message,/已达上限|Prompt queue is full/);
   return true;
  });
  // sendAgentCommand leaves the caller's original intact so the composer can restore it.
  assert.deepEqual(command,original);
  assert.equal(stageCalls-stagesBefore,2);
  assert.equal(promptCalls-promptsBefore,0);
  assert.equal(calls-callsBefore,2);
 } finally { denyWrite=false; }
});
