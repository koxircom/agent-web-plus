import assert from 'node:assert/strict';
import test from 'node:test';
import { cancelBackgroundSessionPreload, registerSessionPreloadBridge, updateSessionPreloadCatalog, waitForSessionPreload, isSessionResidentFresh, resetSessionPreloadStateForTests } from './session-preload.ts';
import { resetSessionViewCacheForTests, getSessionViewSnapshot } from './session-view-cache.ts';
import { bumpSessionEpoch, resetSyncClientStateForTests } from './session-sync-client.ts';
const pause = () => new Promise(resolve => setImmediate(resolve));
const data = sid => ({ sessionId:sid, filePath:'/owned/'+sid, totalActiveMs:0, tree:[],leafId:'e1',toolNames:['read'],treeFormat:'summary',snapshotRevision:'rev-'+sid,context:{messages:[{role:'user',content:sid}],entryIds:['e1'],oldestEntryId:'e1',hasMore:false,thinkingLevel:'off',model:null} });
const catalog = ids => ids.map(id => ({id,path:'/owned/'+id,cwd:'/owned',created:'x',modified:'x',messageCount:1,firstMessage:id}));
function setup() {
  resetSessionViewCacheForTests(); resetSyncClientStateForTests(); resetSessionPreloadStateForTests();
  globalThis.window = {__PI_ENH_IS_PLUGIN_ENABLED__:()=>true,addEventListener(){},removeEventListener(){}};
  return registerSessionPreloadBridge();
}
test('notification preloads warm the native cache, share flights and preserve a changed session epoch', async()=>{
  const close=setup(), old=globalThis.fetch, calls=[], releases=[];
  globalThis.fetch=async url=>{ const sid=decodeURIComponent(url.split('/')[3].split('?')[0]); calls.push(sid); await new Promise(r=>releases.push(r)); return {ok:true,status:200,json:async()=>data(sid)}; };
  try {
    updateSessionPreloadCatalog(catalog(['active','ask','run','done']), new Set(['run']), new Set(['done']), 'active');
    window.__PI_WEB_SESSION_PRELOAD__.scheduleCandidates([{sessionId:'ask',hasAttention:true},{sessionId:'run',isRunning:true},{sessionId:'done',isCompleted:true,isUnread:true}],{activeSessionId:'active'});
    assert.equal(calls.length,2,'at most two background requests');
    window.__PI_WEB_SESSION_PRELOAD__.scheduleCandidates([{sessionId:'ask',hasAttention:true}],{activeSessionId:'active'});
    assert.equal(calls.length,2,'no duplicate flights');
    while (releases.length) releases.shift()(); await pause();
    while (releases.length) releases.shift()(); await pause();
    await Promise.all(['ask','run','done'].map(waitForSessionPreload));
    for(const sid of ['ask','run','done']) { assert(getSessionViewSnapshot(sid)); assert(isSessionResidentFresh(sid)); }
    const count=calls.length;
    updateSessionPreloadCatalog(catalog(['active','ask','run','done']), new Set(['run']), new Set(['done']), 'done');
    assert.equal(calls.length,count,'fresh resident opens without a second history read');
    bumpSessionEpoch('ask'); assert.equal(isSessionResidentFresh('ask'),false,'mutations invalidate resident reuse');
  } finally {close();globalThis.fetch=old;delete globalThis.window;}
});
test('old background responses cannot resurrect authenticated history after reset',async()=>{
  const close=setup(),old=globalThis.fetch;let release;
  globalThis.fetch=async()=>{await new Promise(r=>release=r);return {ok:true,status:200,json:async()=>data('ask')};};
  try {
    updateSessionPreloadCatalog(catalog(['ask']),new Set(),new Set(),null);
    window.__PI_WEB_SESSION_PRELOAD__.scheduleCandidates([{sessionId:'ask',hasAttention:true}]);
    resetSessionPreloadStateForTests();release();await waitForSessionPreload('ask');
    assert.equal(getSessionViewSnapshot('ask'),null);
  }finally {close();globalThis.fetch=old;delete globalThis.window;}
});

test('running unversioned previews preload into the same view cache without becoming delta baselines',async()=>{
 const close=setup(), old=globalThis.fetch;
 globalThis.fetch=async()=>({ok:true,status:200,json:async()=>({...data('run'),snapshotRevision:null})});
 try {
  updateSessionPreloadCatalog(catalog(['run']),new Set(['run']),new Set(),null);
  await waitForSessionPreload('run');
  assert.equal(getSessionViewSnapshot('run')?.livePreview,true);
  assert.equal(getSessionViewSnapshot('run')?.revision,null);
  assert(isSessionResidentFresh('run'));
 }finally {close();globalThis.fetch=old;delete globalThis.window;}
});

test('list detail hydration preserves resident freshness while file changes invalidate it',async()=>{
 const close=setup(),old=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return {ok:true,status:200,json:async()=>data('ask')};};
 try {
  const index={...catalog(['ask'])[0],detailsPending:true,messageCount:0};
  updateSessionPreloadCatalog([index],new Set(),new Set(),null);
  window.__PI_WEB_SESSION_PRELOAD__.scheduleCandidates([{sessionId:'ask',hasAttention:true}]);
  await waitForSessionPreload('ask');assert(isSessionResidentFresh('ask'));
  updateSessionPreloadCatalog(catalog(['ask']),new Set(),new Set(),'ask');
  assert(isSessionResidentFresh('ask'));assert.equal(calls,1);
  updateSessionPreloadCatalog([{...catalog(['ask'])[0],modified:'changed'}],new Set(),new Set(),'ask');
  assert.equal(isSessionResidentFresh('ask'),false);
 }finally{close();globalThis.fetch=old;delete globalThis.window;}
});

test('batch reload uses native owner for current session and forced independent reads for other sessions',async()=>{
 const close=setup(),old=globalThis.fetch,calls=[],activeCalls=[];globalThis.fetch=async url=>{const sid=decodeURIComponent(url.split('/')[3].split('?')[0]);calls.push({sid,force:new URL(url,'http://localhost').searchParams.get('force')});return {ok:true,status:200,json:async()=>data(sid)}};
 try{updateSessionPreloadCatalog(catalog(['active','first','second']),new Set(),new Set(),'active');await Promise.all(['first','second'].map(waitForSessionPreload));calls.length=0;window.__PI_WEB_RELOAD_SESSION__=async(sid,loading,includeState,options)=>{activeCalls.push({sid,loading,includeState,force:options.force});return {running:false}};
  const result=await window.__PI_WEB_SESSION_PRELOAD__.reloadSelected(['first','active','second']);assert.deepEqual(result,{confirmed:['first','active','second'],failed:null,remaining:[]});assert.deepEqual(calls.map(x=>x.sid),['first','second']);assert(calls.every(x=>x.force==='1'));assert.deepEqual(activeCalls,[{sid:'active',loading:false,includeState:true,force:true}]);
 }finally{close();globalThis.fetch=old;delete globalThis.window}
});
test('batch reload stops on failure without claiming or attempting later targets',async()=>{
 const close=setup(),old=globalThis.fetch,calls=[];globalThis.fetch=async url=>{const sid=decodeURIComponent(url.split('/')[3].split('?')[0]);calls.push(sid);return {ok:false,status:503}};
 try{updateSessionPreloadCatalog(catalog(['first','second']),new Set(),new Set(),'active');await Promise.all(['first','second'].map(waitForSessionPreload));calls.length=0;const result=await window.__PI_WEB_SESSION_PRELOAD__.reloadSelected(['first','second']);assert.deepEqual(result,{confirmed:[],failed:'first',remaining:['second']});assert.deepEqual(calls,['first']);}
 finally{close();globalThis.fetch=old;delete globalThis.window}
});
test('batch reload never writes an inactive result after it becomes the active session',async()=>{
 const close=setup(),old=globalThis.fetch;let release;globalThis.fetch=async url=>{const sid=decodeURIComponent(url.split('/')[3].split('?')[0]);await new Promise(r=>release=r);return {ok:true,status:200,json:async()=>data(sid)}};
 try{updateSessionPreloadCatalog(catalog(['target']),new Set(),new Set(),'other');const pending=window.__PI_WEB_SESSION_PRELOAD__.reloadSelected(['target']);while(!release)await pause();updateSessionPreloadCatalog(catalog(['target']),new Set(),new Set(),'target');release();const result=await pending;assert.deepEqual(result,{confirmed:[],failed:'target',remaining:[]});assert.equal(getSessionViewSnapshot('target'),null);}
 finally{close();globalThis.fetch=old;delete globalThis.window}
});

test('explicit batch reload reads disk even if optional memory cache is disabled',async()=>{
 const close=setup(),old=globalThis.fetch,calls=[];window.__PI_ENH_IS_PLUGIN_ENABLED__=()=>false;globalThis.fetch=async url=>{calls.push(url);return {ok:true,status:200,json:async()=>data('other')}};
 try{updateSessionPreloadCatalog(catalog(['other']),new Set(),new Set(),'active');const result=await window.__PI_WEB_SESSION_PRELOAD__.reloadSelected(['other']);assert.deepEqual(result,{confirmed:['other'],failed:null,remaining:[]});assert.equal(calls.length,1);const url=new URL(calls[0],'http://localhost');assert.equal(url.searchParams.get('force'),'1');assert.equal(url.searchParams.has('sync'),false);assert.equal(getSessionViewSnapshot('other'),null);}
 finally{close();globalThis.fetch=old;delete globalThis.window}
});

test('cache-disabled batch reload refuses mismatched session data',async()=>{
 const close=setup(),old=globalThis.fetch;window.__PI_ENH_IS_PLUGIN_ENABLED__=()=>false;globalThis.fetch=async()=>({ok:true,status:200,json:async()=>data('wrong')});
 try{updateSessionPreloadCatalog(catalog(['other']),new Set(),new Set(),'active');const result=await window.__PI_WEB_SESSION_PRELOAD__.reloadSelected(['other']);assert.deepEqual(result,{confirmed:[],failed:'other',remaining:[]});}
 finally{close();globalThis.fetch=old;delete globalThis.window}
});

test('concurrent explicit reloads for the same session do not overlap',async()=>{
 const close=setup(),old=globalThis.fetch,releases=[];let inflight=0,maxInflight=0;globalThis.fetch=async()=>{inflight++;maxInflight=Math.max(maxInflight,inflight);await new Promise(r=>releases.push(r));inflight--;return {ok:true,status:200,json:async()=>data('other')}};
 try{updateSessionPreloadCatalog(catalog(['other']),new Set(),new Set(),'active');const a=window.__PI_WEB_SESSION_PRELOAD__.reloadSelected(['other']);const b=window.__PI_WEB_SESSION_PRELOAD__.reloadSelected(['other']);while(!releases.length)await pause();await pause();assert.equal(maxInflight,1);releases.shift()();while(!releases.length)await pause();releases.shift()();const result=await Promise.all([a,b]);assert(result.every(x=>x.confirmed[0]==='other'));assert.equal(maxInflight,1);}
 finally{while(releases.length)releases.shift()();close();globalThis.fetch=old;delete globalThis.window}
});

for (const late of ['response','json']) test(`foreground cancellation rejects late ${late} even when fetch ignores abort`,async()=>{
 const close=setup(),old=globalThis.fetch;let signal,release,entered=false;
 globalThis.fetch=async(url,init)=>{signal=init.signal;if(late==='response')await new Promise(r=>release=r);return {ok:true,status:200,json:async()=>{entered=true;if(late==='json')await new Promise(r=>release=r);return data('ask')}}};
 try {updateSessionPreloadCatalog(catalog(['ask']),new Set(['ask']),new Set(),null);while(!release)await pause();
  const pending=waitForSessionPreload('ask');cancelBackgroundSessionPreload('ask');assert.equal(signal.aborted,true);release();await pending;
  assert.equal(getSessionViewSnapshot('ask'),null);assert.equal(isSessionResidentFresh('ask'),false);
  if(late==='response')assert.equal(entered,false,'do not parse aborted history');
  globalThis.fetch=async()=>({ok:true,status:200,json:async()=>data('ask')});
  updateSessionPreloadCatalog(catalog(['ask']),new Set(['ask']),new Set(),null);await waitForSessionPreload('ask');
  assert(getSessionViewSnapshot('ask'),'cancellation must not introduce failure backoff');
 }finally{close();globalThis.fetch=old;delete globalThis.window;}
});
test('foreground cancellation cannot cancel an explicit reload',async()=>{
 const close=setup(),old=globalThis.fetch;let release,signal;
 globalThis.fetch=async(url,init)=>{signal=init.signal;await new Promise(r=>release=r);return {ok:true,status:200,json:async()=>data('ask')}};
 try {updateSessionPreloadCatalog(catalog(['ask']),new Set(),new Set(),'other');const reload=window.__PI_WEB_SESSION_PRELOAD__.reloadSelected(['ask']);while(!release)await pause();cancelBackgroundSessionPreload('ask');assert.equal(signal.aborted,false);release();const result=await reload;assert.deepEqual(result.confirmed,['ask']);}
 finally{close();globalThis.fetch=old;delete globalThis.window;}
});
