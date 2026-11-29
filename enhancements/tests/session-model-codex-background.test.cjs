'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../modules/02-plugin-registry-and-settings-schema.js'),'utf8');
const snippet=source.slice(source.indexOf('  const sessionModelStore = {'),source.indexOf('  if (typeof window !== "undefined") {',source.indexOf('  const sessionModelStore = {')));
test('background labels never read unopened Codex history; Pi labels still request missing models',()=>{
  const queued=[],cached=new Map();
  const context={isDisposed:false,isDraftSessionModelId:id=>typeof id==='string'&&id.startsWith('new:'),isSessionDeleted:()=>false,isPluginEnabled:()=>true,sessionModelMetadata:cached,enqueueSessionModelMetadata:id=>queued.push(id),Date};
  vm.createContext(context);vm.runInContext(snippet+'\nthis.store=sessionModelStore;',context);
  context.store.request('codex:cc_123:abc');context.store.request('pi-session');
  assert.deepEqual(queued,['pi-session']);
  cached.set('codex:cc_123:abc',{modelId:'observed'});
  assert.equal(context.store.get('codex:cc_123:abc').modelId,'observed');
});
