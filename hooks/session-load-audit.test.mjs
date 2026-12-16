import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {stripTypeScriptTypes} from 'node:module';import vm from 'node:vm';
import {createSessionLoadDeadline,SESSION_LOAD_TIMEOUT_ERROR,SESSION_LOAD_CHANGING_ERROR} from '../lib/session-load-deadline.ts';
import {preservePendingUserMessage,preserveLiveUserMessages,bindUserHistoryIdentities} from '../lib/prompt-recovery.ts';
// Execute only the real loadSession callback, with controllable fetch/state.
const source=readFileSync(new URL('./useAgentSession.ts',import.meta.url),'utf8');
const code=stripTypeScriptTypes(source.slice(source.indexOf('  const loadSession = useCallback'),source.indexOf('  loadSessionBridgeRef.current = loadSession;')))+'\nloadSession';
const response=(sid,leaf)=>({ok:true,status:200,json:async()=>({sessionId:sid,leafId:leaf,context:{messages:[leaf],entryIds:[leaf],oldestEntryId:leaf,hasMore:false,thinkingLevel:'off'}})});
function harness(){let epoch=0;const pending=[],state={loading:false,error:null,history:null,messages:[]},ref=current=>({current});
  const scope={executionEngine:'pi',observeNativeTaskStart:()=>{},recordNativeTaskTiming:()=>{},NATIVE_STATE_HEADERS:{},agentRunningRef:ref(false),stopRequestedRef:ref(false),bashRunningRef:ref(false),sdkAgentActiveRef:ref(false),rpcPromptPendingRef:ref(false),eventStreamGraceTimerRef:ref(null),setAgentRunning:()=>{},setAgentPhase:()=>{},dispatch:()=>{},setContextUsageUnavailable:()=>{},setExtensionStatuses:()=>{},setExtensionWidgets:()=>{},setQueuedMessages:()=>{},normalizeQueuedMessages:q=>q,setAutoCompactionEnabled:()=>{},assistantRunIdentityFor:()=>null,historyNoticeViewRef:ref({generation:0}),setHistoryPageNotice:()=>{},loadFlightSignalsRef:ref(new WeakMap()),cancelBackgroundSessionPreload:()=>{},getSessionViewSnapshot:()=>null,queuedMessagesRef:ref({}),useCallback:f=>f,isSessionMemoryCacheEnabled:()=>false,getSessionEpoch:()=>epoch,bumpSessionEpoch:()=>++epoch,isEpochFresh:(_,e)=>e===epoch,
 sessionHookMountedRef:ref(true),sessionIdRef:ref('s'),latestLoadRequestRef:ref(null),loadFlightsRef:ref(new Map()),
 preservePendingUserMessage,preserveLiveUserMessages,bindUserHistoryIdentities,optimisticUserMessageRef:ref(null),getSessionWireBaseline:()=>null,dataRef:ref(null),messagesRef:ref([]),entryIdsRef:ref([]),historyCursorRef:ref(null),hasEarlierMessagesRef:ref(false),
 buildSessionSyncUrl:({sessionId})=>'/history/'+sessionId,fetch:(url,init)=>new Promise((resolve,reject)=>{pending.push({url,init,resolve,reject});if(init.signal.aborted)reject(init.signal.reason);else init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true})}),
 reconcileSyncResponse:({payload})=>({action:'legacy',data:payload}),preserveLoadedHistoryPrefix:d=>d,deleteSessionViewSnapshot:()=>{},setLoading:v=>state.loading=v,setData:d=>state.history=d,setMessages:m=>state.messages=m,setEntryIds:()=>{},setActiveLeafId:()=>{},setHistoryCursor:()=>{},setHasEarlierMessages:()=>{},
 sessionToolsPinnedRef:ref(false),CONFIGURED_TOOL_PRESET:'configured',setToolPresetState:()=>{},modelSwitchPendingRef:ref(false),setCurrentModelOverride:()=>{},setCurrentThinkingOverride:()=>{},setError:e=>state.error=e,syncLiveModel:()=>{},
 isAbortError:e=>e?.name==='AbortError',queueMicrotask,console,historySyncOwnerRef:ref(null),historyRecoveryTimerRef:ref(null),historyRecoveryPendingDirtySidRef:ref(null),setHistorySyncing:()=>{},beginConnectionAttempt:()=>({headers:{},success:()=>{},fail:()=>{}}),
 assistantRunIdentityRef:ref(null),activeLeafIdRef:ref(null),promptRunIdRef:ref(null),preserveLiveAssistantMessages:m=>m,currentModelOverrideRef:ref(null),getPresetFromToolNames:()=>'configured',eventConnectionRef:ref(null),asConcreteThinkingLevel:l=>l,setLiveThinkingLevel:()=>{},clearSessionViewCache:()=>{},setContextUsage:()=>{},setSessionViewSnapshot:()=>{},markSessionResidentFresh:()=>{},waitForSessionPreload:async()=>{},isSessionResidentFresh:()=>false,readSessionWireDisk:async()=>null,setSessionWireBaseline:()=>{},deleteSessionWireBaseline:()=>{},viewMatchesBaseline:()=>true,setQueueSyncStatus:()=>{},agentStateRevisionRef:ref(0),
 createSessionLoadDeadline:signal=>createSessionLoadDeadline(signal,50),SESSION_LOAD_TIMEOUT_ERROR,SESSION_LOAD_CHANGING_ERROR,clearTimeout,setTimeout,AbortController,AbortSignal,DOMException,TextDecoder};
 return{load:vm.runInNewContext(code,scope),pending,state,scope,invalidate:()=>epoch++};}

test('hanging real load callback times out with supplied caller signal, exposes error, then manual retry succeeds',async()=>{
 const h=harness(),caller=new AbortController();const first=h.load('s',true,false,{signal:caller.signal});assert.equal(h.pending.length,1);assert.equal(h.state.loading,true);await first;assert.equal(caller.signal.aborted,false);assert.equal(h.state.loading,false);assert.equal(h.state.error,SESSION_LOAD_TIMEOUT_ERROR);assert.equal(h.pending.length,1);
 const retry=h.load('s',true,false,{force:true});h.pending[1].resolve(response('s','new'));await retry;assert.equal(h.state.error,null);assert.equal(h.state.history.leafId,'new');assert.equal(h.state.loading,false);
});
test('a slow history read and subsequent state read each receive their own time budget',async()=>{
 const h=harness(),start=Date.now(),request=h.load('s',true,true,{force:true});await new Promise(r=>setTimeout(r,30));h.pending[0].resolve(response('s','history'));await new Promise(r=>setImmediate(r));assert.equal(h.pending.length,2);await new Promise(r=>setTimeout(r,30));h.pending[1].resolve({ok:true,status:200,json:async()=>({running:true,state:{}})});const result=await request;assert(Date.now()-start>=50);assert.equal(result.running,true);assert.equal(h.state.history.leafId,'history');assert.equal(h.state.error,null);
});
test('a changed history snapshot is retried once without clearing existing data',async()=>{
 const h=harness(),cached={sessionId:'s',leafId:'cached',context:{messages:['cached'],entryIds:['cached']}};h.scope.dataRef.current=cached;h.state.history=cached;
 const request=h.load('s',false,false,{force:true});h.pending[0].resolve({ok:false,status:409});await new Promise(r=>setImmediate(r));assert.equal(h.pending.length,2);assert.equal(h.state.history,cached);h.pending[1].resolve(response('s','settled'));await request;assert.equal(h.state.history.leafId,'settled');assert.equal(h.state.error,null);
});
test('a repeated snapshot conflict remains visible and never auto-replays without bound',async()=>{
 const h=harness(),request=h.load('s',true,false,{force:true});h.pending[0].resolve({ok:false,status:409});await new Promise(r=>setImmediate(r));h.pending[1].resolve({ok:false,status:409});await request;assert.equal(h.pending.length,2);assert.match(h.state.error,/HTTP 409/);assert.equal(h.state.loading,false);
});
test('explicit caller cancellation with a custom reason remains silent and is not retried',async()=>{
 const h=harness(),caller=new AbortController(),first=h.load('s',true,false,{signal:caller.signal});caller.abort(new Error('caller left'));await first;await new Promise(r=>setImmediate(r));assert.equal(h.state.error,null);assert.equal(h.state.loading,false);assert.equal(h.pending.length,1);
});
test('A to B to A ignores the late first A response',async()=>{
 const h=harness();h.scope.sessionIdRef.current='A';const first=h.load('A',true,false,{force:true});h.scope.sessionIdRef.current='B';const second=h.load('B',true,false,{force:true});h.scope.sessionIdRef.current='A';const third=h.load('A',true,false,{force:true});h.pending[2].resolve(response('A','new-A'));await third;h.pending[1].resolve(response('B','late-B'));h.pending[0].resolve(response('A','old-A'));await Promise.all([first,second]);assert.equal(h.state.history.leafId,'new-A');assert.equal(h.state.error,null);
});
test('exhausted stale-history retries expose an error rather than endless empty loading',async()=>{
 const h=harness(),request=h.load('s',true,false,{force:true,streamRetry:true,streamRetryCount:3});h.invalidate();h.pending[0].resolve(response('s','stale'));await request;assert.equal(h.state.loading,false);assert.equal(h.state.error,SESSION_LOAD_CHANGING_ERROR);assert.equal(h.state.history,null);assert.equal(h.scope.historyRecoveryPendingDirtySidRef.current,'s');
});

test('foreground resident read cancels preload and starts without waiting for it',async()=>{
 const h=harness(),cancelled=[];h.scope.isSessionMemoryCacheEnabled=()=>true;
 h.scope.cancelBackgroundSessionPreload=sid=>cancelled.push(sid);
 h.scope.waitForSessionPreload=()=>new Promise(()=>{});
 const request=h.load('s',true,false,{resident:true});await new Promise(r=>setImmediate(r));
 assert.deepEqual(cancelled,['s']);assert.equal(h.pending.length,1);h.pending[0].resolve(response('s','foreground'));await request;assert.equal(h.state.history.leafId,'foreground');
});
test('unmount cancellation stops a hanging read without retry or error',async()=>{
 const h=harness(),caller=new AbortController(),request=h.load('s',true,false,{resident:true,signal:caller.signal});
 h.scope.sessionHookMountedRef.current=false;caller.abort();await request;await new Promise(r=>setImmediate(r));
 assert.equal(h.pending[0].init.signal.aborted,true);assert.equal(h.pending.length,1);assert.equal(h.state.error,null);assert.equal(h.state.history,null);
});
test('StrictMode same-session remount does not share an aborted flight',async()=>{
 const h=harness(),caller=new AbortController(),first=h.load('s',true,false,{resident:true,signal:caller.signal});
 h.scope.sessionHookMountedRef.current=false;caller.abort();h.scope.sessionHookMountedRef.current=true;
 const second=h.load('s',true,false,{resident:true,signal:new AbortController().signal});
 assert.equal(h.pending.length,2);h.pending[1].resolve(response('s','remounted'));await Promise.all([first,second]);assert.equal(h.state.history.leafId,'remounted');assert.equal(h.state.error,null);
});

test('cancelled foreground fetch ignoring abort cannot paint or retry after epoch change',async()=>{
 const h=harness(),caller=new AbortController();h.scope.fetch=(url,init)=>new Promise((resolve,reject)=>h.pending.push({url,init,resolve,reject}));
 const request=h.load('s',true,false,{resident:true,signal:caller.signal});caller.abort();h.invalidate();h.pending[0].resolve(response('s','late-cancelled'));
 await request;await new Promise(r=>setImmediate(r));assert.equal(h.state.history,null);assert.equal(h.state.error,null);assert.equal(h.pending.length,1);assert.equal(h.state.loading,false);
});
test('a history fetch that ignores abort settles at the deadline and cannot paint its late response',async()=>{
 const h=harness();h.scope.fetch=(url,init)=>new Promise((resolve,reject)=>h.pending.push({url,init,resolve,reject}));
 const request=h.load('s',true,false,{force:true});await new Promise(r=>setTimeout(r,70));await request;
 assert.equal(h.state.error,SESSION_LOAD_TIMEOUT_ERROR);assert.equal(h.state.history,null);assert.equal(h.state.loading,false);assert.equal(h.pending.length,1);
 h.pending[0].resolve(response('s','late'));await new Promise(r=>setImmediate(r));
 assert.equal(h.state.history,null);assert.equal(h.state.error,SESSION_LOAD_TIMEOUT_ERROR);
});
test('a history JSON body that ignores abort cannot commit after its deadline',async()=>{
 const h=harness(),body={};h.scope.fetch=(url,init)=>new Promise((resolve,reject)=>h.pending.push({url,init,resolve,reject}));
 const request=h.load('s',true,false,{force:true});await new Promise(r=>setImmediate(r));
 h.pending[0].resolve({ok:true,status:200,json:()=>new Promise((resolve,reject)=>{body.resolve=resolve;body.reject=reject;})});
 await new Promise(r=>setTimeout(r,70));await request;assert.equal(h.state.error,SESSION_LOAD_TIMEOUT_ERROR);assert.equal(h.state.history,null);assert.equal(h.state.loading,false);
 body.resolve({sessionId:'s',leafId:'late',context:{messages:['late'],entryIds:['late'],oldestEntryId:'late',hasMore:false,thinkingLevel:'off'}});await new Promise(r=>setImmediate(r));
 assert.equal(h.state.history,null);assert.equal(h.state.error,SESSION_LOAD_TIMEOUT_ERROR);
});
test('a state fetch that ignores abort cannot update state after its independent deadline',async()=>{
 const h=harness();h.scope.fetch=(url,init)=>new Promise((resolve,reject)=>h.pending.push({url,init,resolve,reject}));
 const request=h.load('s',true,true,{force:true});await new Promise(r=>setImmediate(r));
 h.pending[0].resolve(response('s','history'));await new Promise(r=>setImmediate(r));assert.equal(h.pending.length,2);
 await new Promise(r=>setTimeout(r,70));await request;assert.equal(h.state.history.leafId,'history');
 h.pending[1].resolve({ok:true,status:200,json:async()=>({running:true,state:{extensionStatuses:['late']}})});await new Promise(r=>setImmediate(r));
 assert.equal(h.state.history.leafId,'history');assert.equal(h.state.error,null);
});

test('a repeated history conflict displays the server reason without losing the retry', async()=>{
 const h=harness(),request=h.load('s',true,false,{force:true});
 h.pending[0].resolve({ok:false,status:409,json:async()=>({error:'snapshot changed'})});
 await new Promise(r=>setImmediate(r));
 h.pending[1].resolve(new Response(JSON.stringify({error:'找不到会话历史文件，请检查原始记录或备份'}),{status:409}));
 await request;
 assert.equal(h.pending.length,2);assert.match(h.state.error,/找不到会话历史文件，请检查原始记录或备份$/);
});

test('a non-JSON error response falls back to its HTTP status', async()=>{
 const h=harness(),request=h.load('s',true,false,{force:true});
 h.pending[0].resolve(new Response('not json',{status:502}));
 await request;assert.match(h.state.error,/HTTP 502$/);
});

test('an oversized error response falls back without displaying its contents', async()=>{
 const h=harness(),request=h.load('s',true,false,{force:true});
 h.pending[0].resolve(new Response(JSON.stringify({error:'x'.repeat(10000)}),{status:502}));
 await request;assert.match(h.state.error,/HTTP 502$/);
});
