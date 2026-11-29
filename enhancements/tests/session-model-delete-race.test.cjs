'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const src=fs.readFileSync(path.join(__dirname,'../modules/02-plugin-registry-and-settings-schema.js'),'utf8');
function part(a,b){const i=src.indexOf(a),j=src.indexOf(b,i+1);assert(i>=0&&j>i,'expected exact source boundary');return src.slice(i,j)}
test('tombstones initialize before the synchronous model-store-ready notification',()=>{
 const pending=src.indexOf('  const pendingDeletedSessionIds ='),confirmed=src.indexOf('  const confirmedDeletedSessionIds ='),publish=src.indexOf('    window.__PI_ENH_SESSION_MODEL_STORE__ = sessionModelStore;');
 assert(pending>=0&&confirmed>pending&&publish>confirmed);
});
test('deletion removes only that session from the queue, aborts its own read, and failure restoration re-notifies',()=>{
 const queue=['other','victim','victim','later'],pending=new Set(),confirmed=new Map(),aborted=[],published=[];
 const ctx={pendingDeletedSessionIds:pending,confirmedDeletedSessionIds:confirmed,pendingModelMetadataQueue:queue,sessionModelControllers:new Map([['victim',{abort:()=>aborted.push('victim')}],['other',{abort:()=>aborted.push('other')}]]),window:{__PI_ENH_RERENDER_SESSIONS__:()=>{}},publishSessionModelMetadata:id=>published.push(id),Date};
 vm.createContext(ctx);vm.runInContext(part('  function isSessionDeleted(sessionId)', '  function cleanupDeletedSessionEverywhere(sessionId)')+'\nthis.api={markSessionAsDeleted,restoreSessionDeleteState,isSessionDeleted};',ctx);
 ctx.api.markSessionAsDeleted('victim');assert.deepEqual(queue,['other','later']);assert.deepEqual(aborted,['victim']);assert.equal(ctx.api.isSessionDeleted('victim'),true);
 ctx.api.restoreSessionDeleteState('victim');assert.equal(ctx.api.isSessionDeleted('victim'),false);assert.deepEqual(published,['victim']);
});
test('worker skips tombstoned sessions while still servicing healthy queued entries',async()=>{
 const queue=['victim','other'],requested=[],timers=[];
 const ctx={pendingModelMetadataQueue:queue,activeModelMetadataWorkers:0,isDisposed:false,isPluginEnabled:()=>true,inFlightSessionDetailRequests:new Set(),sessionModelMetadata:new Map(),isSessionDeleted:id=>id==='victim',fetchSessionModelMetadata:async id=>requested.push(id),setTimeout:(fn,ms)=>{if(ms===600)timers.push(fn);else queueMicrotask(fn)},Date};
 vm.createContext(ctx);vm.runInContext(part('  function pumpSessionModelMetadataQueue()', '  const sessionModelStore =')+'\nthis.pump=pumpSessionModelMetadataQueue;',ctx);
 ctx.pump();assert.equal(timers.length,1);await timers[0]();assert.deepEqual(requested,['other']);
});
test('new model metadata requests ignore tombstoned sessions and accept restored sessions',()=>{
 const deleted=new Set(['victim']),requested=[];
 const ctx={isDisposed:false,isDraftSessionModelId:id=>typeof id==='string'&&id.startsWith('new:'),isPluginEnabled:()=>true,isSessionDeleted:id=>deleted.has(id),sessionModelMetadata:new Map(),enqueueSessionModelMetadata:id=>requested.push(id),Date};
 vm.createContext(ctx);vm.runInContext(part('  const sessionModelStore =', '  if (typeof window !== "undefined") {')+'\nthis.store=sessionModelStore;',ctx);
 ctx.store.request('victim');deleted.delete('victim');ctx.store.request('victim');assert.deepEqual(requested,['victim']);
});
