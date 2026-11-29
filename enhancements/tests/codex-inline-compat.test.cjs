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

test('empty-send continue is owned natively by ChatInput and excludes inline suggestion composition without disabling ordinary empty continue',()=>{
 const m05=fs.readFileSync(path.join(modules,'05-composer-and-input-workflow.js'),'utf8');
 const chatInput=fs.readFileSync(path.resolve(__dirname,'../../components/ChatInput.tsx'),'utf8');
 assert.doesNotMatch(m05,/function\s+canUseEmptySendContinue\s*\(/);
 assert.match(chatInput,/const allowEmptyContinue = !displayedQuickReply && !compact && hasConversation && !isLoading && emptyContinueEnabled && !isStreaming && !suggestionComposing/);
 assert.match(chatInput,/data-pi-inline-suggestion=\{visibleSuggestion \? suggestionKey : undefined\}/);
 assert.match(chatInput,/event\?\.type === "click" && allowEmptyContinue && currentImageCount === 0 && readyFiles\.length === 0 \? "继续" : ""/);
});
