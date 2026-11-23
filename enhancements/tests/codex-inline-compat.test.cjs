'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const modules=path.resolve(__dirname,'../modules');
function extract(src,start,end){const a=src.indexOf(start),b=src.indexOf(end,a);assert(a>=0&&b>a,'target function boundary not found');return src.slice(a,b)}

test('Pi stop runtime checks exclude Codex sessions and active runtimes before reload',async()=>{
 const src=fs.readFileSync(path.join(modules,'03-session-cache-and-sync-engine.js'),'utf8');
 const fn=extract(src,'  async function prepareStopRuntimeForPrompt(', '\n  // 记录每个 DOM 按钮最初的属性');
 assert.match(src,/commandType === "prompt" && !agentTarget\?\.sessionId\?\.startsWith\?\.\("codex:"\)/);
 const calls=[];let state={};const baseFetch=async (_url,init)=>{const op=JSON.parse(init.body).type;calls.push(op);return {ok:true,json:async()=>({data:state})}};
 const ctx={pendingStopRuntimePreparations:new Map(),baseFetch,originalWindowFetch:null,window:{},Headers,DOMException};
 vm.runInNewContext(fn+'\nthis.prepare=prepareStopRuntimeForPrompt;',ctx);
 await ctx.prepare({sessionId:'codex:fixture',urlStr:'/api/agent/codex:fixture'},'/x',{});assert.deepEqual(calls,[]);
 state={model:{provider:'codex'},isStreaming:false};await ctx.prepare({sessionId:'ambiguous',urlStr:'/x'},'/x',{});assert.deepEqual(calls,['get_state']);calls.length=0;
 state={isStreaming:true};await ctx.prepare({sessionId:'pi-streaming',urlStr:'/x'},'/x',{});assert.deepEqual(calls,['get_state']);calls.length=0;
 state={isStreaming:false};await ctx.prepare({sessionId:'pi-idle',urlStr:'/x'},'/x',{});assert.deepEqual(calls,['get_state','reload']);assert.equal(ctx.pendingStopRuntimePreparations.size,0);
});

test('empty-send continue excludes visible inline suggestions without disabling ordinary empty continue',()=>{
 const src=fs.readFileSync(path.join(modules,'05-composer-and-input-workflow.js'),'utf8');
 const fn=extract(src,'  function canUseEmptySendContinue(', '\n  function restoreEmptySendContinueButton(');
 const ctx={isPluginEnabled:()=>true,emptySendContinueComposing:false,hasExistingConversation:()=>true,isChatSessionRunning:()=>false,composerHasAnySendPayload:()=>false};
 vm.runInNewContext(fn+'\nthis.allowed=canUseEmptySendContinue;',ctx);
 const plain={hasAttribute:()=>false,getAttribute:()=>null,closest:()=>({querySelector:()=>null})};
 assert.equal(ctx.allowed(plain),true);
 assert.equal(ctx.allowed({...plain,hasAttribute:n=>n==='data-pi-inline-suggestion'}),false);
 assert.equal(ctx.allowed({...plain,closest:()=>({querySelector:()=>({})})}),false);
 assert.match(src,/button\.hasAttribute\?\.\("data-pi-enh-quick-reply"\)[\s\S]{0,160}textarea\.hasAttribute\?\.\("data-pi-inline-suggestion"\)/);
});
