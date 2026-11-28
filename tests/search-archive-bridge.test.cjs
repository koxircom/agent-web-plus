const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('enhancements/modules/04-sidebar-and-session-management.js','utf8');
const start=source.indexOf('  async function restoreSearchResult(sessionId) {');
const end=source.indexOf('\n  window.__PI_ENH_RESTORE_SEARCH_RESULT__',start);
assert.ok(start>=0&&end>start);
function harness(restore){const calls={refresh:0,toasts:[],ids:[]};const scope={restoreArchivedSession:async id=>{calls.ids.push(id);return restore()},requestSessionListRefresh:()=>calls.refresh++,showToast:(...args)=>calls.toasts.push(args),sessionArchiveIcon:'icon'};vm.createContext(scope);vm.runInContext(source.slice(start,end),scope);return {scope,calls};}
test('confirmed restore uses one authority call and refreshes with a success notice',async()=>{const h=harness(()=>({ok:true}));assert.equal((await h.scope.restoreSearchResult('fixture')).ok,true);assert.deepEqual(h.calls.ids,['fixture']);assert.equal(h.calls.refresh,1);assert.match(h.calls.toasts[0][0],/已确认还原/)});
test('unconfirmed or failed restore stays unconfirmed and surfaces its error',async()=>{for(const [restore,message] of [[()=>({ok:false,error:'待核对'}),'待核对'],[()=>{throw Error('连接异常')},'连接异常']]){const h=harness(restore);assert.equal((await h.scope.restoreSearchResult('fixture')).ok,false);assert.equal(h.calls.refresh,1);assert.equal(h.calls.toasts[0][0],message);}});
test('archive plugin toggles notify native search immediately',()=>{
 const registry=fs.readFileSync('enhancements/modules/02-plugin-registry-and-settings-schema.js','utf8');
 const start=registry.indexOf('} else if (id === "session-pin-archive") {');
 const end=registry.indexOf('} else if (id === "session-section-headers") {',start);
 assert.ok(start>=0&&end>start);
 const body=registry.slice(start,end).split('{').slice(1).join('{');
 const events=[];const noop=()=>{};const scope={window:{dispatchEvent:e=>events.push(e.type)},Event,removeSessionSectionHeaders:noop,reconcileUnreadSessions:noop,syncManifestPinnedEntries:async()=>{},syncManifestArchivedEntries:async()=>{},syncSessionSectionHeaders:noop,requestSessionListRefresh:noop};
 vm.createContext(scope);vm.runInContext(`function toggle(enabled){${body}}`,scope);
 scope.toggle(false);scope.toggle(true);
 assert.deepEqual(events,['pi:session-search-preferences-change','pi:session-search-preferences-change']);
});
test('native search snapshot reflects archive owner readiness and effective ids',()=>{
 const registry=fs.readFileSync('enhancements/modules/02-plugin-registry-and-settings-schema.js','utf8');
 const start=registry.indexOf('  window.__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__ =');
 const end=registry.indexOf('\n  window.__PI_ENH_PROCESS_SEARCH_RESULTS__',start);
 assert.ok(start>=0&&end>start);
 const scope={window:{},archiveStateCache:null,ARCHIVED_SESSION_STORAGE_KEY:'archive',enabled:true,ids:['confirmed'],isPluginEnabled:()=>scope.enabled,readStoredSessionIds:()=>scope.ids};
 vm.createContext(scope);vm.runInContext(registry.slice(start,end),scope);
 assert.equal(scope.window.__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__().ready,false);
 scope.archiveStateCache={generation:5,legacy:{blocked:false}};
 let snapshot=scope.window.__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__();
 assert.equal(snapshot.ready,true);assert.equal(snapshot.blocked,false);assert.equal(snapshot.generation,5);assert.deepEqual(Array.from(snapshot.ids),['confirmed']);
 scope.enabled=false;snapshot=scope.window.__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__();assert.equal(snapshot.enabled,false);assert.equal(snapshot.ids.length,0);
 scope.enabled=true;scope.archiveStateCache.legacy.blocked=true;assert.equal(scope.window.__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__().blocked,true);
});
