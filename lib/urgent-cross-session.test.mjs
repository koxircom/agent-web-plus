import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createJiti} from "jiti";
const source=fs.readFileSync(new URL("../hooks/useAgentSession.ts",import.meta.url),"utf8");
const marker="const checkOtherPendingSubmissions = useEffectEvent(async () => {";
const start=source.indexOf(marker)+marker.length;
assert.ok(start>=marker.length);
const body=source.slice(start,source.indexOf("\n  });",start)).replaceAll(": PendingPromptSubmission", "");
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const {sameRetainedOriginal,deliveryObservationKey}=await createJiti(import.meta.url).import('./codex-persisted-delivery.ts');
const runCheck=new AsyncFunction("getPendingPromptSubmissions","sessionIdRef","otherReceiptCursorRef","isPromptSubmissionDispatching","readPromptReceipt","reconcilePromptSubmission","reconcileObservedPromptSubmission","persistedDeliveries","sameRetainedOriginal","deliveryObservationKey",body);
const check=(getRows,session,cursor,dispatching,read,reconcile,deliveries=new Map())=>runCheck(getRows,session,cursor,dispatching,read,reconcile,reconcile,deliveries,sameRetainedOriginal,deliveryObservationKey);
for(const status of ["committed","cancelled","handoff","accepted","pending","unconfirmed","recalled","unknown","rejected","staged","network-failure"]){
 test(`cross-session ${status}: only receipt reads, originals retained unless terminal`, async t=>{
  const oldWindow=globalThis.window,oldIdb=globalThis.indexedDB;
  const entries=new Map();globalThis.window={sessionStorage:{getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v),removeItem:k=>entries.delete(k)}};delete globalThis.indexedDB;
  t.after(()=>{globalThis.window=oldWindow;globalThis.indexedDB=oldIdb});
  const store=await createJiti(import.meta.url,{moduleCache:false}).import("./prompt-submissions.ts");
  for(let i=0;i<20;i++)await store.retainPromptSubmission({sessionId:"old-"+i,requestId:"r-"+i,message:"original-"+i,status:"uncertain",createdAt:i});
  let reads=0;
  const cursor={current:null};
  for(let pass=0;pass<5;pass++)await check(store.getPendingPromptSubmissions,{current:"current"},cursor,()=>false,async(s,r)=>{reads++;assert.match(s,/^old-/);assert.match(r,/^r-/);if(status==="network-failure")throw Error("offline");return {status,inFlight:false}},store.reconcilePromptSubmission);
  assert.equal(reads,20);
  const terminal=["committed","cancelled","handoff"].includes(status);
  assert.equal(store.getPendingPromptSubmissions().length,terminal?0:20);
  if(!terminal)assert.equal(store.getPendingPromptSubmissions()[19].message,"original-19");
  const newRow={sessionId:"current",requestId:"new",message:"new",status:"sending",createdAt:100};
  if(["unknown","rejected","staged","network-failure"].includes(status))await assert.rejects(store.retainPromptSubmission(newRow),/queue is full/);
  else await store.retainPromptSubmission(newRow);
 });
}
test("current session recovery is byte-for-byte unchanged including ordering",()=>{
 const baseline=fs.readFileSync(new URL("../../source/hooks/useAgentSession.ts",import.meta.url),"utf8");
 const m="  const confirmUncertainSubmission = useEffectEvent(";
 const original=baseline.slice(baseline.indexOf(m),baseline.indexOf("  const handleSteer",baseline.indexOf(m)));
 assert.ok(source.includes(original));
 const ordering=source.slice(source.indexOf("pendingSubmissions\n    .filter"),source.indexOf(", [pendingSubmissions, currentPromptSessionId]"));
 const select=new Function("pendingSubmissions","currentPromptSessionId","return "+ordering);
 const rows=[{sessionId:"A",createdAt:20},{sessionId:"A",createdAt:5},{sessionId:"B",createdAt:1},{sessionId:"A",createdAt:10}];
 assert.deepEqual([...select(rows,"A")].reverse().map(r=>r.createdAt),[20,10,5]);
 assert.deepEqual(rows.map(r=>r.createdAt),[20,5,1,10]);
});
test("separate cross-session clock skips current and visits 20 unknown rows fairly",async()=>{
 const rows=Array.from({length:20},(_,i)=>({sessionId:"old",requestId:String(i),createdAt:20-i}));
 const cursor={current:null},seen=[];
 for(let n=0;n<5;n++)await check(()=>[{sessionId:"current",requestId:"current",createdAt:0},...rows],{current:"current"},cursor,()=>false,async(s,r)=>{assert.equal(s,"old");seen.push(r);return {status:"unknown"}},()=>{});
 assert.equal(new Set(seen).size,20);assert.equal(seen.length,20);
});
test("a slow cross-session read does not enter current-session recovery clock",async()=>{
 let release;const blocked=new Promise(resolve=>release=resolve);let settled=false;
 const work=check(()=>[{sessionId:"old",requestId:"x",createdAt:1}],{current:"current"},{current:null},()=>false,async()=>{await blocked;return {status:"unknown"}},()=>{}).then(()=>settled=true);
 assert.equal(settled,false);
 assert.match(source,/const pending = unconfirmedSubmissions;/);
 assert.match(source,/\}, \[unconfirmedSubmissions\]\);/);
 assert.match(source,/\}, \[hasOtherPendingSubmissions\]\);/);
 release();await work;
});

test("verified other-session originals stop polling and changed originals are checked again",async()=>{
 const original={sessionId:"codex:old",requestId:"r",clientAttemptId:"a".repeat(32),message:"original",createdAt:1,status:"unconfirmed",images:[{data:"eA==",mimeType:"image/png"}]};
 const verified=new Map([[deliveryObservationKey(original.sessionId,original.requestId),structuredClone(original)]]),seen=[];
 const inspect=async row=>check(()=>[row],{current:"codex:current"},{current:null},()=>false,async(s,r)=>{seen.push([s,r]);return {status:"unknown"}},()=>{},verified);
 await inspect(original);assert.equal(seen.length,0);
 await inspect({...original,images:[{data:"eQ==",mimeType:"image/png"}]});assert.equal(seen.length,1);
});
