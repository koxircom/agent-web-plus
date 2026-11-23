import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: true });
const { sendAgentCommand, isPromptRejectedError } = await jiti.import("./agent-client.ts");
const { retainPromptSubmission, releasePromptSubmission } = await jiti.import("./prompt-submissions.ts");
const entries = new Map(); let denyWrite = false;
const sessionStorage = { getItem:key => entries.get(key) ?? null, setItem(key,value) { if (denyWrite) throw new Error("sensitive raw browser detail"); entries.set(key,value); }, removeItem:key => entries.delete(key) };
globalThis.window = { sessionStorage }; delete globalThis.indexedDB;
let calls = 0; globalThis.fetch = async () => { calls++; throw new Error("must not POST"); };
test("full unresolved queue reports the recoverable cause and never dispatches", async () => {
 for (let i=0;i<20;i++) await retainPromptSubmission({ requestId:`pending-${i}`, sessionId:`session-${i}`, message:"synthetic", status:"uncertain", createdAt:i });
 await assert.rejects(sendAgentCommand("current",{type:"prompt",message:"synthetic new"}), error => {
  assert(isPromptRejectedError(error)); assert.match(error.message,/待确认消息已达上限/); assert.match(error.message,/已保留消息/); return true;
 });
 assert.equal(calls,0);
 for (let i=0;i<20;i++) releasePromptSubmission(`pending-${i}`,`session-${i}`);
});
test("unavailable storage preserves rejection and does not leak browser errors", async () => {
 denyWrite=true;
 await assert.rejects(sendAgentCommand("current",{type:"prompt",message:"synthetic new"}), error => {
  assert(isPromptRejectedError(error)); assert.match(error.message,/浏览器本地存储不可用/); assert.doesNotMatch(error.message,/sensitive raw browser detail/); return true;
 });
 assert.equal(calls,0); denyWrite=false;
});
