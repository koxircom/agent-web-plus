import test from "node:test";
import assert from "node:assert/strict";
import { registerSessionPreloadBridge, resetSessionPreloadStateForTests } from "./session-preload.ts";
const sid = "codex:11111111-1111-4111-8111-111111111111";
const fingerprint = "a".repeat(64);
const taskId = "_fixture_task_123456";
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
async function until(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate() && Date.now() < deadline) await tick();
  assert.ok(predicate(), "background result did not arrive");
}
function setup() {
  resetSessionPreloadStateForTests();
  const notices = [];
  globalThis.CustomEvent = class { constructor(type, input) { this.type=type; this.detail=input.detail; } };
  globalThis.window = {addEventListener(){}, removeEventListener(){}, dispatchEvent(event){notices.push(event.detail);}, __PI_WEB_RELOAD_SESSION__:async()=>({running:false})};
  const dispose=registerSessionPreloadBridge();
  window.__PI_WEB_SESSION_PRELOAD__.scheduleCandidates([], {activeSessionId:sid});
  return {notices,dispose};
}
test("disk reload consumes successful receipt once and refreshes current session",async()=>{
  const {notices,dispose}=setup(), old=globalThis.fetch, ops=[];
  globalThis.fetch=async (_url,options)=>{
    const body=JSON.parse(options.body);ops.push(body.operation);
    const value=body.operation==="start" ? {taskId,status:"complete",sourceFingerprint:fingerprint}
      : {taskId,status:"applied",sourceFingerprint:fingerprint,receipt:{applied:true,partial:false}};
    return {ok:true,status:200,json:async()=>value};
  };
  try {
    window.__PI_WEB_SESSION_PRELOAD__.startCodexDiskReload([sid]);
    await until(()=>notices.some(x=>x.status==="已完成"));
    assert.deepEqual(ops,["start","apply"]);
    assert.equal(notices.at(-1).type,"info");
  } finally {dispose();globalThis.fetch=old;delete globalThis.window;}
});
test("failed starts are reported without applying or retrying",async()=>{
  const {notices,dispose}=setup(), old=globalThis.fetch, ops=[];
  globalThis.fetch=async (_url,options)=>{ops.push(JSON.parse(options.body).operation);return {ok:true,status:200,json:async()=>({taskId:null,status:"failed",error:"后台重载繁忙",sourceFingerprint:fingerprint})};};
  try {
    window.__PI_WEB_SESSION_PRELOAD__.startCodexDiskReload([sid]);
    await until(()=>notices.some(x=>x.status==="失败"));
    assert.deepEqual(ops,["start"]);assert.match(notices.at(-1).message,/后台重载繁忙/);
  } finally {dispose();globalThis.fetch=old;delete globalThis.window;}
});

test("changed source while polling is rejected before apply",async()=>{
  const {notices,dispose}=setup(), old=globalThis.fetch, ops=[];
  globalThis.fetch=async (_url,options)=>{
    const body=JSON.parse(options.body);ops.push(body.operation);
    const value=body.operation==="start" ? {taskId,status:"pending",sourceFingerprint:fingerprint}
      : {taskId,status:"complete",sourceFingerprint:"b".repeat(64)};
    return {ok:true,status:200,json:async()=>value};
  };
  try {
    window.__PI_WEB_SESSION_PRELOAD__.startCodexDiskReload([sid]);
    await until(()=>notices.some(x=>x.status==="失败"));
    assert.deepEqual(ops,["start","status"]);assert.match(notices.at(-1).message,/来源已变化/);
  } finally {dispose();globalThis.fetch=old;delete globalThis.window;}
});

test("failed application reports a safe reason and does not refresh",async()=>{
  const {notices,dispose}=setup(), old=globalThis.fetch, ops=[];let refreshes=0;
  window.__PI_WEB_RELOAD_SESSION__=async()=>{refreshes++;return {running:false};};
  globalThis.fetch=async (_url,options)=>{
    const body=JSON.parse(options.body);ops.push(body.operation);
    const value=body.operation==="start" ? {taskId,status:"complete",sourceFingerprint:fingerprint}
      : {taskId,status:"failed",sourceFingerprint:fingerprint,error:"会话状态已改变，请重新打开后重试"};
    return {ok:true,status:200,json:async()=>value};
  };
  try {
    window.__PI_WEB_SESSION_PRELOAD__.startCodexDiskReload([sid]);
    await until(()=>notices.some(x=>x.status==="失败"));
    assert.deepEqual(ops,["start","apply"]);assert.equal(refreshes,0);assert.match(notices.at(-1).message,/会话状态已改变/);
  } finally {dispose();globalThis.fetch=old;delete globalThis.window;}
});
