import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
const j=createJiti(import.meta.url,{jsx:{runtime:'automatic'},tsconfigPaths:true});
const {
  completedModelSpeed,
  buildNativeTurnSpeeds,
  buildActiveTurnLiveSpeed,
  estimateStreamingAssistantTokens,
}=await j.import('../lib/native-model-speed.ts');
const {buildSessionContext}=await j.import('../lib/session-context.ts');
const {processAgentSessionEvent}=await j.import('../hooks/use-agent-session/processAgentEvent.ts');
const {INITIAL_STREAMING_STATE}=await j.import('../lib/streaming-message.ts');

const base={role:'assistant',timestamp:1_700_000_000_000,completedAt:1_700_000_010_000,usage:{output:120}};
const user=(timestamp,content='run commands')=>({role:'user',timestamp,content});
const assistantStep=(timestamp,completedAt,output,stopReason='toolUse',extra={})=>({
  role:'assistant',
  provider:'gateway',
  model:'gemini-4-neon',
  timestamp,
  ...(completedAt==null?{}:{completedAt}),
  stopReason,
  content:stopReason==='toolUse'?[{type:'toolCall',toolCallId:`call-${timestamp}`,toolName:'bash',input:{command:'echo ok'}}]:[{type:'text',text:'done'}],
  ...(output==null?{}:{usage:{input:100,output,cacheRead:0,cacheWrite:0,totalTokens:100+output}}),
  ...extra,
});
const toolResult=(toolCallId,timestamp)=>({
  role:'toolResult',
  toolCallId,
  toolName:'bash',
  timestamp,
  content:[{type:'text',text:'ok'}],
  isError:false,
});

test('computes the completed step from provider output and its own persisted timestamps',()=>{
 assert.deepEqual(completedModelSpeed(base),{tps:12,output:120});
 assert.deepEqual(completedModelSpeed({...base,completedAt:'2023-11-14T22:13:30.000Z'}),{tps:12,output:120});
});
test('rejects partial, malformed and unreasonably short measurements',()=>{
 for(const patch of [{completedAt:undefined},{completedAt:base.timestamp+99},{completedAt:base.timestamp-1},{timestamp:0},{usage:{output:0}},{usage:{output:Infinity}},{usage:{output:-1}},{usage:{output:'not-a-number'}}])assert.equal(completedModelSpeed({...base,...patch}),null);
});
test('an assistant split retains the original source usage for speed even when a displayed segment omits it',async()=>{
 const {splitAssistantDisplayRuns}=await j.import('../lib/enhancement-chat-bridge.ts');const source={...base,provider:'pi',model:'test',content:[{type:'text',text:'before'},{type:'thinking',thinking:'step'},{type:'text',text:'after'}]};const parts=splitAssistantDisplayRuns(source);assert.ok(parts.length>=2);assert.equal(parts[0].message.usage,undefined);assert.deepEqual(completedModelSpeed(source),{tps:12,output:120});assert.equal(completedModelSpeed(parts[0].message),null);
});

test('computes duration-weighted average speed across 16 tool-calling steps + final step, excluding tool execution time',()=>{
 const t0=1_700_000_000_000;
 const messages=[user(t0,'run 16 checks')];
 const entryIds=['u-1'];
 let cursor=t0+500;
 let expectedOutput=0;
 let expectedDurationMs=0;
 for(let i=1;i<=16;i++){
   const modelStart=cursor;
   const modelDur=2000; // 2s model generation
   const modelEnd=modelStart+modelDur;
   const stepOut=i%2===0?120:100; // 55 t/s average across tool steps
   messages.push(assistantStep(modelStart,modelEnd,stepOut,'toolUse'));
   entryIds.push(`a-${i}`);
   messages.push(toolResult(`call-${modelStart}`,modelEnd+10_000)); // 10s tool execution excluded!
   entryIds.push(`tr-${i}`);
   expectedOutput+=stepOut;
   expectedDurationMs+=modelDur;
   cursor=modelEnd+10_000;
 }
 // Final step alone is slower (33.4 t/s), which previously masked the earlier 16 steps
 const finalStart=cursor;
 const finalDur=10_000;
 const finalOut=334;
 messages.push(assistantStep(finalStart,finalStart+finalDur,finalOut,'stop'));
 entryIds.push('a-17');
 expectedOutput+=finalOut;
 expectedDurationMs+=finalDur;

 const speeds=buildNativeTurnSpeeds(messages,entryIds,{isRunning:false});
 assert.equal(speeds.size,1);
 const turnMetric=speeds.get('a-17');
 assert.ok(turnMetric);
 assert.equal(turnMetric.stepCount,17);
 assert.equal(turnMetric.output,expectedOutput);
 assert.equal(turnMetric.durationMs,expectedDurationMs);
 assert.equal(turnMetric.live,false);
 const expectedTps=expectedOutput/(expectedDurationMs/1000);
 assert.ok(Math.abs(turnMetric.tps-expectedTps)<1e-9);
 assert.notEqual(Number(turnMetric.tps.toFixed(1)),33.4);
});

test('excludes failed retry attempts and untimed steps from both numerator and denominator, and handles steering/resume',()=>{
 const t0=1_700_000_000_000;
 const messages=[
   user(t0,'task'),
   assistantStep(t0+100,t0+2100,100,'toolUse'), // 2s, 100 tok
   assistantStep(t0+2200,t0+2700,50,'error',{retryAttempt:true}), // superseded retry: excluded
   assistantStep(t0+3000,null,999,'toolUse'), // untimed: excluded from both numerator and denominator
   toolResult(`call-${t0+100}`,t0+15000),
   user(t0+15500,'steer note'),
   assistantStep(t0+16000,t0+17000,30,'aborted'), // 1s, 30 tok
   user(t0+25000,'继续'), // 8s pause excluded
   assistantStep(t0+25500,t0+27500,70,'stop'), // 2s, 70 tok
   user(t0+40000,'next turn'),
   assistantStep(t0+40500,t0+42500,80,'stop'), // 2s, 80 tok -> 40 t/s
 ];
 const entryIds=['u1','a1','a-retry','a-untimed','tr1','u2','a2','u3','a3','u4','a4'];
 const runningMap=buildNativeTurnSpeeds(messages,entryIds,{isRunning:true});
 assert.equal(runningMap.has('a3'),true);
 assert.equal(runningMap.has('a4'),false);

 const settledMap=buildNativeTurnSpeeds(messages,entryIds,{isRunning:false});
 const t1=settledMap.get('a3');
 assert.ok(t1);
 assert.equal(t1.stepCount,3);
 assert.equal(t1.output,200);
 assert.equal(t1.durationMs,5000);
 assert.equal(t1.tps,40);

 const t2=settledMap.get('a4');
 assert.ok(t2);
 assert.equal(t2.stepCount,1);
 assert.equal(t2.tps,40);
});

test('buildSessionContext attaches full-branch turnSpeeds when tail pagination omits earlier steps of a multi-step turn',()=>{
 const t0=1_700_000_000_000;
 const iso=(ms)=>new Date(ms).toISOString();
 const entries=[
   {type:'session',version:3,id:'s1',timestamp:iso(t0),cwd:'/tmp'},
   {type:'message',id:'u-1',parentId:null,timestamp:iso(t0+100),message:{role:'user',content:'go',timestamp:t0}},
   {type:'message',id:'a-1',parentId:'u-1',timestamp:iso(t0+3000),message:assistantStep(t0+1000,null,100,'toolUse')},
   {type:'message',id:'tr-1',parentId:'a-1',timestamp:iso(t0+15000),message:toolResult(`call-${t0+1000}`,t0+15000)},
   {type:'message',id:'a-2',parentId:'tr-1',timestamp:iso(t0+20000),message:assistantStep(t0+16000,null,100,'stop')},
 ];
 const ctx=buildSessionContext(entries,'a-2',{tail:2});
 assert.equal(ctx.hasMore,true);
 assert.ok(ctx.turnSpeeds?.['a-2']);
 assert.equal(ctx.turnSpeeds['a-2'].stepCount,2);
 assert.equal(ctx.turnSpeeds['a-2'].output,200);
 assert.equal(ctx.turnSpeeds['a-2'].durationMs,6000);
 assert.ok(Math.abs(ctx.turnSpeeds['a-2'].tps-(200/6))<1e-9);
});

test('buildActiveTurnLiveSpeed tracks streaming generation, holds steady across tool execution, and converges to final average',()=>{
 const t0=1_700_000_000_000;
 const messages=[user(t0,'check files')];
 const streaming1={
   role:'assistant',
   provider:'gateway',
   model:'gemini-4-neon',
   timestamp:t0+500,
   content:[{type:'text',text:'1234567890123456789012345678901234567890'}], // 40 ascii chars => 10 est tokens
 };
 assert.equal(estimateStreamingAssistantTokens(streaming1),10);

 // During step 1 streaming (1.0s elapsed)
 const live1=buildActiveTurnLiveSpeed(messages,streaming1,{now:t0+1500,isRunning:true});
 assert.ok(live1);
 assert.equal(live1.live,true);
 assert.equal(live1.estimated,true);
 assert.equal(live1.stepCount,1);
 assert.equal(live1.output,10);
 assert.equal(live1.durationMs,1000);
 assert.equal(live1.tps,10);

 // Step 1 finishes (authoritative 80 tokens in 2.0s), then tool executes for 12s (streamingMessage=null)
 messages.push(assistantStep(t0+500,t0+2500,80,'toolUse'));
 messages.push(toolResult(`call-${t0+500}`,t0+14500));
 const duringTool=buildActiveTurnLiveSpeed(messages,null,{now:t0+12500,isRunning:true});
 assert.ok(duringTool);
 assert.equal(duringTool.live,true);
 assert.equal(duringTool.stepCount,1);
 assert.equal(duringTool.output,80);
 assert.equal(duringTool.durationMs,2000);
 assert.equal(duringTool.tps,40); // unchanged during 12s tool wait!

 // Step 2 begins streaming (1.5s elapsed, 40 est tokens) -> weighted average (80+40)/(2.0+1.5)
 const streaming2={
   role:'assistant',
   provider:'gateway',
   model:'gemini-4-neon',
   timestamp:t0+14500,
   content:[{type:'text',text:'x'.repeat(160)}],
 };
 const live2=buildActiveTurnLiveSpeed(messages,streaming2,{now:t0+16000,isRunning:true});
 assert.ok(live2);
 assert.equal(live2.live,true);
 assert.equal(live2.stepCount,2);
 assert.equal(live2.output,120);
 assert.equal(live2.durationMs,3500);
 assert.ok(Math.abs(live2.tps-(120/3.5))<1e-9);
});

test('processAgentSessionEvent stamps completedAt on live assistant message_end when omitted by wire event',()=>{
 const messages=[];
 const nowBefore=Date.now();
 const ctx={
   sessionIdRef:{current:'s1'},
   nativeTaskClockRef:{current:null},
   executionEngine:'pi',
   optimisticUserMessageRef:{current:null},
   extensionUiRevisionRef:{current:0},
   agentStateRevisionRef:{current:0},
   rememberConsumedQueueRequest:()=>{},
   sessionPropIdRef:{current:'s1'},
   displayModelSnapshotRef:{current:null},
   lastThinkingRestoreRef:{current:null},
   lastPromptAttemptIdRef:{current:null},
   lastPromptRequestIdRef:{current:null},
   activeLeafIdRef:{current:null},
   promptRunIdRef:{current:1},
   assistantRunIdentityRef:{current:null},
   agentRunningRef:{current:true},
   messagesRef:{current:messages},
   setMessages:(updater)=>{
     const next=typeof updater==='function'?updater(messages):updater;
     messages.splice(0,messages.length,...next);
   },
   setActiveToolResults:()=>{},
   dispatch:()=>{},
   setAgentPhase:()=>{},
   recordNativeTaskTiming:()=>{},
   observeNativeTaskStart:()=>{},
   setQueuedMessages:()=>{},
   setRetryInfo:()=>{},
   setIsCompacting:()=>{},
   setCompactError:()=>{},
   setCompactResult:()=>{},
   setAgentRunning:()=>{},
   reconcileAgentState:async()=>{},
   stopRequestedRef:{current:false},
   settleUiStage:()=>false,
   scheduleEventStreamClose:()=>{},
   notifyPromptStage:()=>{},
   notifiedPromptRunIdRef:{current:0},
   addNotice:()=>{},
   pendingScrollToUserRef:{current:false},
   isNearBottomRef:{current:true},
   liveFollowFrameRef:{current:null},
   scrollContainerRef:{current:null},
   previousScrollTopRef:{current:0},
   scrollToBottom:()=>{},
   idleMessageReadsRef:{current:null},
   setPromptAnchorActive:()=>{},
   setPromptScrollRevision:()=>{},
   dispatchNotice:()=>{},
   handleExtensionUiRequest:()=>{},
   syncLiveModel:()=>{},
   loadSession:async()=>{},
   refreshPromptInbox:async()=>{},
   dataRef:{current:null},
   setData:()=>{},
   cancelEventStreamGrace:()=>{},
   sdkAgentActiveRef:{current:false},
   rpcPromptPendingRef:{current:false},
   setWebCardsRevision:()=>{},
   setExtensionDialogs:()=>{},
   setExtensionCustomUis:()=>{},
 };
 const startedAt=nowBefore-1200;
 processAgentSessionEvent({
   type:'message_end',
   entryId:'e-1',
   message:{role:'assistant',provider:'gateway',model:'gemini',timestamp:startedAt,stopReason:'toolUse',content:[{type:'toolCall',toolCallId:'c1',toolName:'bash',input:{}}],usage:{input:10,output:60,cacheRead:0,cacheWrite:0,totalTokens:70,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}},
 },ctx);
 assert.equal(messages.length,1);
 assert.equal(typeof messages[0].completedAt,'number');
 assert.ok(messages[0].completedAt>=nowBefore);
 const live=buildActiveTurnLiveSpeed([user(startedAt-100),messages[0]],null,{now:Date.now(),isRunning:true});
 assert.ok(live);
 assert.equal(live.output,60);
 assert.ok(live.tps>0);
});
