'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const { createJiti } = require('jiti');
const jiti = createJiti(__filename, { tsconfigPaths: true });
const { cachedSessionFetch } = jiti(path.join(__dirname,'../../lib/native-session-navigation-engine.ts'));
function fixture(url){
  const calls=[],entry={immutableAssets:new Map([[url,{data:{thinking:42}}]])};
  const deps={window:{location:{href:'http://localhost/'}},baseFetch:async(input,init)=>{calls.push({input,init});return {live:true,ok:true,clone(){return {json:async()=>({thinking:'fresh'})}}}},isPluginEnabled:()=>true,isPrimarySessionDetailUrl:()=>false,extractSessionIdFromUrl:()=>'session',getOrCreateSessionEntry:()=>entry,createCachedResponse:data=>({cached:true,data}),knownSessionsMap:new Map(),isChatSessionRunning:()=>false,hasAuthoritativeContextState:()=>false};
  return {read:(input,init)=>cachedSessionFetch(input,init,deps),calls,entry};
}
test('native thinking read bypasses stale legacy data without modifying it',async()=>{const url='/api/sessions/session/entries/entry/thinking?blockIndex=0',f=fixture(url),init={headers:{'X-Pi-Native-Thinking':'1'}};assert.equal((await f.read(url,init)).live,true);assert.equal(f.calls.length,1);assert.equal(f.calls[0].init,init);assert.equal(f.entry.immutableAssets.get(url).data.thinking,42);assert.equal((await f.read(url,{})).cached,true)});
test('marker only bypasses same-origin exact thinking endpoint',async()=>{for(const url of ['/api/sessions/session/entries/entry/tool-result-image?index=0','https://elsewhere.invalid/api/sessions/session/entries/entry/thinking?blockIndex=0','/api/sessions/session/entries/entry/thinking/other']){const f=fixture(url);assert.equal((await f.read(url,{headers:{'X-Pi-Native-Thinking':'1'}})).cached,true,url);assert.equal(f.calls.length,0)}});
test('native Request objects preserve the original request',async()=>{const url='http://localhost/api/sessions/session/entries/entry/thinking?blockIndex=0',f=fixture(url),req=new Request(url,{headers:{'X-Pi-Native-Thinking':'1'}});assert.equal((await f.read(req)).live,true);assert.equal(f.calls[0].input,req);assert.equal(f.calls[0].init,undefined)});
